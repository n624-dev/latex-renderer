import childProcess from "node:child_process";
import { isBuiltin, registerHooks, syncBuiltinESMExports } from "node:module";
import { isDeepStrictEqual } from "node:util";

// This process is disposable. Never restore a more permissive dispatcher,
// including while the trusted owner closes its lock.
let consumed = false;

function deny() {
  throw new Error("Denied ingress process operation");
}

const builtins = new Set([
  "assert",
  "assert/strict",
  "buffer",
  "child_process",
  "crypto",
  "events",
  "fs",
  "fs/promises",
  "http",
  "https",
  "net",
  "os",
  "path",
  "process",
  "timers/promises",
  "tls",
  "url",
  "util",
]);

function checkBuiltin(name) {
  if (typeof name !== "string" || !builtins.has(name.replace(/^node:/, "")))
    deny();
}

// Let the checked release rebuild options for one host-approved call.
// A retained executor cannot issue a second command or change its target.
function onlineRunner(create, execute) {
  let expected;
  const run = create((file, args, options) => {
    if (!isDeepStrictEqual(expected, [file, args])) deny();
    expected = undefined;
    return execute(file, args, options);
  });
  return (file, args, budget) => {
    if (expected) deny();
    expected = [file, [...args]];
    try {
      return run(file, args, budget);
    } finally {
      expected = undefined;
    }
  };
}

// Resolve the host verifiers while the snapshot loader still admits only
// server sources. Never hand a release the module namespaces or a loader.
async function onlineVerification(automatic, active) {
  if (typeof automatic !== "boolean") deny();
  const { verifyServingRoutes } = await import("./ingress-serving-routes.mjs");
  const { verifyIngressInterface } = await import("./ingress-transport.mjs");
  function bind(check) {
    if (typeof check !== "function") deny();
    return (review, ...args) => {
      if (
        !active() ||
        review?.mode !== "standalone" ||
        review.tlsProvider !== (automatic ? "automatic" : "custom")
      )
        deny();
      return check(review, ...args);
    };
  }
  const verification = {
    verifyIngressInterface: bind((review, interfaces) => {
      if (!interfaces) deny();
      return verifyIngressInterface(review, interfaces);
    }),
    verifyServingRoutes: bind(verifyServingRoutes),
  };
  if (automatic) {
    const { checkLanBridge } = await import("./ingress-lan-bridge.mjs");
    verification.checkLanBridge = bind(checkLanBridge);
  }
  return Object.freeze(verification);
}

// Called only by the one-shot host preload. Install the guards before
// importing even the host helpers that capture child_process exports.
export async function runIngressPreload(
  operation,
  prepare,
  load,
  generation,
  admission = null,
) {
  if (consumed) deny();
  consumed = true;
  const nested = admission !== null;
  if (
    nested &&
    (admission.operation !== operation || !Object.isFrozen(admission))
  )
    deny();
  const { execFileSync, spawn } = childProcess;
  const getBuiltinModule = process.getBuiltinModule.bind(process);
  let active;

  registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (isBuiltin(result.url)) checkBuiltin(result.url);
      return result;
    },
  });
  // Replace the public constructor too. The private native spawn still
  // constructs its own ChildProcess without an ambient bypass flag.
  for (const name of Object.getOwnPropertyNames(childProcess))
    childProcess[name] = deny;
  childProcess.execFileSync = (...args) => {
    if (!active?.execFileSync || args.length !== 3) deny();
    return active.execFileSync(...args);
  };
  childProcess.spawn = (...args) => {
    if (!active || args.length !== 3) deny();
    return active.spawn(...args);
  };
  Object.freeze(childProcess);
  for (const name of [
    "execve",
    "kill",
    "_kill",
    "exit",
    "reallyExit",
    "binding",
    "_linkedBinding",
    "dlopen",
    "_getActiveHandles",
    "_getActiveRequests",
    "_debugProcess",
    "abort",
    "setuid",
    "seteuid",
    "setgid",
    "setegid",
    "setgroups",
    "initgroups",
  ])
    process[name] = deny;
  process.getBuiltinModule = (name) => {
    checkBuiltin(name);
    return getBuiltinModule(name);
  };
  syncBuiltinESMExports();

  const { runIngressRuntime } = await import("./ingress-runtime.mjs");
  const { ingressRuntimeChecks } = await import("./ingress-runtime-checks.mjs");
  const context = await prepare();
  let proof;
  try {
    const { binding, host } = context;
    if (nested) {
      if (
        !host.inherited ||
        host.handle.fd !== 3 ||
        context.acquire ||
        typeof host.verifyLoan !== "function"
      )
        deny();
      host.verifyLoan(operation);
    } else if (host.verifyLoan) deny();
    let automatic = binding?.automatic;
    proof = ingressRuntimeChecks(
      host.handle,
      nested ? () => host.verifyLoan(operation) : undefined,
    );
    const { fd, checks } = proof;
    async function acquire(spawn) {
      active = { spawn };
      try {
        await context.acquire();
      } finally {
        active = undefined;
      }
    }
    const acquireOnline =
      context.selectOnline &&
      (async (spawn, lookup) => {
        if (!nested) await acquire(spawn);
        const selected = await context.selectOnline(checks, generation, lookup);
        automatic = selected.automatic;
        return selected;
      });
    return await runIngressRuntime(
      operation,
      binding,
      {
        ...host,
        acquireOnline,
        execFileSync,
        spawn,
        heldMutationIdentity: checks.heldMutationIdentity,
      },
      async (runtime) => {
        // The fresh stopped provider must finish acquiring the protected
        // lock before release evaluation. Only its guarded flock can run.
        if (context.acquire && !acquireOnline) await acquire(runtime.spawn);
        const verification =
          operation === "recover-stopped"
            ? undefined
            : await onlineVerification(
                automatic,
                () =>
                  (Boolean(acquireOnline) || active === runtime) &&
                  proof.ready(),
              );
        if (nested) host.verifyLoan(operation);
        const { createIngressReload, ingressCommandRunner } = await load();
        if (nested) host.verifyLoan(operation);
        if (
          typeof createIngressReload !== "function" ||
          typeof ingressCommandRunner !== "function"
        )
          deny();
        // Nested and fresh online operations use only the injected runner and
        // the private LAN reader. Leave public child_process calls disabled.
        if (!acquireOnline && !nested) active = runtime;
        return context.compose(
          (manualOverride, io) =>
            createIngressReload(manualOverride, { ...io, ...checks }, fd),
          acquireOnline || nested
            ? onlineRunner(ingressCommandRunner, runtime.execFileSync)
            : ingressCommandRunner(childProcess.execFileSync),
          runtime,
          verification,
          nested && operation === "recover-stopped"
            ? generation.ingressUnit
            : undefined,
          checks,
        );
      },
    );
  } finally {
    active = undefined;
    proof?.revoke();
    await context.close();
  }
}
