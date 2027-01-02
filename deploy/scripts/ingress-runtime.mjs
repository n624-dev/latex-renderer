import { randomInt } from "node:crypto";
import { EventEmitter } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { validateServerIngressReview } from "../../packages/server-setup-core/src/ingress-review.mjs";
import { withIngressCandidate } from "./ingress-candidate-host.mjs";
import {
  checkIngressAccount,
  checkIngressFlock,
  ingressRuntimeCommands,
} from "./ingress-runtime-commands.mjs";

const lockPath = "/run/latex-renderer-mutation/mutation.lock";
const metadata = { bigint: true };
const environment = () => ({ PATH: "/usr/bin:/bin", LANG: "C" });

function deny() {
  throw new Error("Denied ingress execution");
}

function commandOptions(timeout, maxBuffer) {
  return {
    env: environment(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout,
    killSignal: "SIGKILL",
    maxBuffer,
  };
}

// Match the original options from ingressCommandRunner, the LAN bridge and
// its direct account lookups. Never forward an options object from the caller.
function executionOptions(file, args, options) {
  const bridge = file === "/usr/bin/systemctl" && args[0] === "show";
  const identity = file === "/usr/bin/id" && options.cwd === undefined;
  const group = file === "/usr/bin/getent" && options.cwd === undefined;
  const timeout = bridge ? 1000 : identity || group ? 5000 : options.timeout;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 5000) deny();
  const fixed = commandOptions(
    timeout,
    bridge ? 16384 : identity ? 1024 : 65536,
  );
  const original = group
    ? { encoding: "utf8", timeout: 10000 }
    : bridge || identity
      ? fixed
      : { ...fixed, cwd: "/" };
  if (!isDeepStrictEqual(options, original)) deny();
  return { ...fixed, cwd: "/" };
}

// The trusted opener owns the handle until the operation settles. Snapshot
// its identity before loading any release code, then check both names again.
function protectedLock(
  { handle, fstatSync, lstatSync, heldMutationIdentity, verifyLoan },
  operation,
) {
  const fd = handle.fd;
  if (!Number.isSafeInteger(fd) || fd < 3) deny();
  const { dev, ino, gid } = fstatSync(fd, metadata);
  if (typeof dev !== "bigint" || typeof ino !== "bigint") deny();
  const matches = (info) => info?.dev === dev && info.ino === ino;
  function verify() {
    verifyLoan?.(operation);
    if (handle.fd !== fd) deny();
    const file = fstatSync(fd, metadata);
    if (
      !matches(file) ||
      !file.isFile() ||
      file.uid !== 0n ||
      file.gid !== gid ||
      file.nlink !== 1n ||
      (file.mode & 0o7777n) !== 0o440n ||
      !matches(lstatSync(lockPath, metadata))
    )
      deny();
  }
  verify();
  return {
    verify,
    stdio: () => ["ignore", "ignore", "ignore", fd],
    async held() {
      if (!matches(await heldMutationIdentity("self", fd))) deny();
      verify();
    },
  };
}

// Only the pinned host helper receives start, the filesystem and the real
// child handles. Release code can request one check of the admitted review.
function applyCandidate(
  source,
  { uid, gid, automatic },
  port,
  check,
  spawn,
  verify,
) {
  const { io, signals, checkRuntimeParent, probe } = source;
  const review = validateServerIngressReview(source.review);
  if (
    review.mode !== "standalone" ||
    (review.tlsProvider === "automatic") !== automatic ||
    typeof probe !== "function"
  )
    deny();
  const cwd = `/run/latex-renderer-ingress-candidate-${port}`;
  const revoke = new globalThis.AbortController();
  let pending,
    passed = false;

  async function run(input, signal) {
    verify();
    if (!isDeepStrictEqual(input, review)) deny();
    const cancellation =
      signal === undefined
        ? revoke.signal
        : globalThis.AbortSignal.any([revoke.signal, signal]);
    const result = await withIngressCandidate(
      review,
      (target) => probe(review, target),
      cancellation,
      {
        io,
        signals,
        port: () => port,
        identity: () => ({ uid, gid }),
        async checkRuntimeParent(directory, root) {
          if (directory !== cwd || root !== 0) deny();
          await checkRuntimeParent(cwd, 0);
          verify();
        },
        start(file, args, options) {
          verify();
          cancellation.throwIfAborted();
          if (file !== "/usr/bin/setpriv") deny();
          const fixed = check(file, args, options);
          return spawn(file, fixed, {
            uid,
            gid,
            cwd,
            env: environment(),
            stdio: "ignore",
          });
        },
      },
    );
    verify();
    cancellation.throwIfAborted();
    if (result !== undefined) deny();
    passed = true;
  }

  return {
    check(input, signal) {
      if (pending || revoke.signal.aborted) deny();
      verify();
      // Reserve the slot before calling any asynchronous dependency. Keep a
      // completion promise even if the caller drops or catches the request.
      const request = Promise.resolve()
        .then(() => run(input, signal))
        .catch(() => {
          throw new Error("Ingress candidate failed");
        });
      pending = request.catch(() => {});
      return request;
    },
    complete: () => passed || !pending,
    passed: () => passed,
    async close() {
      revoke.abort();
      await pending;
    },
  };
}

/**
 * @typedef {{
 *   review: unknown, io: typeof import("node:fs"), signals: EventEmitter,
 *   checkRuntimeParent(directory: string, root: number): Promise<void>,
 *   probe(review: unknown, target: Readonly<{host: string, port: number, signal: AbortSignal, assertOwned(): void}>): Promise<void>
 * }} Candidate
 */

/**
 * Dedicated preload boundary. Only the trusted host supplies the binding,
 * protected handle, original primitives and loader. No ambient dispatcher.
 * @param {string} operation
 * @param {{automatic: boolean, uid?: number, gid?: number} | undefined} binding
 * @param {{
 *   handle: {readonly fd: number}, inherited: boolean,
 *   verifyLoan?: (operation: string) => void,
 *   acquireOnline?: (spawn: (file: string, args: string[], options: object) => EventEmitter, lookup?: (file: string, args: string[]) => string) => Promise<{automatic: boolean, uid?: number, gid?: number, candidate?: Candidate}>,
 *   candidate?: Candidate,
 *   fstatSync(fd: number, settings: {bigint: true}): {dev: bigint, ino: bigint, uid: bigint, gid: bigint, mode: bigint, nlink: bigint, isFile(): boolean},
 *   lstatSync(path: string, settings: {bigint: true}): {dev: bigint, ino: bigint},
 *   heldMutationIdentity(pid: string, fd: number): Promise<{dev: bigint, ino: bigint} | null>,
 *   execFileSync(file: string, args: string[], options: import("node:child_process").ExecFileSyncOptionsWithStringEncoding): string,
 *   spawn(file: string, args: string[], options: import("node:child_process").SpawnOptions): EventEmitter
 * }} host
 * @param {(runtime: Readonly<{
 *   execFileSync: (file: string, args: string[], options: object) => string,
 *   spawn: (file: string, args: string[], options: object) => EventEmitter,
 *   checkIngressCandidate?: (input: unknown, signal?: AbortSignal) => Promise<void>,
 *   port?: () => number
 * }>) => Promise<{apply(): Promise<string>, recover(stopped: boolean): Promise<string>}>} load
 * @returns {Promise<string>}
 */
export async function runIngressRuntime(operation, binding, host, load) {
  const stopped = operation === "recover-stopped";
  const apply = operation === "apply";
  const { execFileSync, spawn, inherited, acquireOnline } = host;
  if (stopped && binding !== undefined) deny();
  if (
    acquireOnline &&
    ((!apply && operation !== "recover-online") ||
      (inherited && !host.verifyLoan) ||
      binding !== undefined ||
      host.candidate !== undefined)
  )
    deny();
  if (typeof inherited !== "boolean") deny();
  const lock = protectedLock(host, operation);
  let state = "ready";
  let applying = false;
  let check = checkIngressFlock;
  let port, candidate;

  function bind(policy, source) {
    if (stopped) {
      check = ingressRuntimeCommands(operation);
    } else if (!apply) {
      check = ingressRuntimeCommands(operation, policy);
    } else {
      if (!policy) deny();
      const { automatic, uid, gid } = policy;
      if (!isDeepStrictEqual(policy, { automatic, uid, gid })) deny();
      port = randomInt(49152, 65536);
      check = ingressRuntimeCommands(operation, { automatic, uid, gid, port });
      if (source)
        candidate = applyCandidate(source, policy, port, check, spawn, () => {
          if (!applying || state !== "held") deny();
          lock.verify();
        });
    }
  }
  if (!acquireOnline) bind(binding, host.candidate);

  // Only the checked apply provider may resolve the account while the
  // admission policy still permits just flock. Never expose this to load.
  function lookup(file, args) {
    if (!apply || state !== "held" || check !== checkIngressFlock) deny();
    const fixed = checkIngressAccount(file, args);
    lock.verify();
    const result = execFileSync(file, fixed, {
      ...commandOptions(5000, file === "/usr/bin/id" ? 1024 : 65536),
      cwd: "/",
    });
    if (host.verifyLoan) lock.verify();
    return result;
  }

  function execute(file, args, options) {
    try {
      if (
        state !== "held" ||
        file === "/usr/bin/flock" ||
        file === "/usr/bin/setpriv"
      )
        deny();
      const fixed = check(file, args, options);
      const settings = executionOptions(file, fixed, options);
      lock.verify();
      const result = execFileSync(file, fixed, settings);
      if (host.verifyLoan) lock.verify();
      return result;
    } catch {
      // Child-process errors can carry stdout, stderr and the input command.
      throw new Error("Ingress command failed");
    }
  }

  function start(file, args, options) {
    if (state !== "ready" && state !== "held") deny();
    const fixed = check(file, args, options);
    // The public spawn surface remains exclusive to the lock helper.
    if (file === "/usr/bin/setpriv")
      throw new Error("Candidate launch unavailable");
    if (
      file !== "/usr/bin/flock" ||
      state !== "ready" ||
      !isDeepStrictEqual(options, { stdio: lock.stdio() })
    )
      deny();
    state = "acquiring";
    const events = new EventEmitter();
    const fail = () => {
      if (state !== "acquiring") return;
      state = "failed";
      events.emit("error", new Error("Ingress lock failed"));
    };
    try {
      lock.verify();
      const child = spawn(file, fixed, {
        cwd: "/",
        env: environment(),
        stdio: lock.stdio(),
      });
      // acquireMutationLockOnHandle consumes only error and close. Never
      // expose a process handle or a way to signal the helper.
      child.once("error", fail);
      child.once("close", async (code) => {
        if (state !== "acquiring") return;
        if (code === 0) {
          try {
            await lock.held();
          } catch {
            return fail();
          }
          if (state !== "acquiring") return;
        }
        state = code === 0 ? "held" : "failed";
        events.emit("close", code);
      });
    } catch {
      state = "failed";
      deny();
    }
    return events;
  }

  try {
    if (inherited) {
      await lock.held();
      state = "held";
    }
    if (acquireOnline) {
      const selected = await acquireOnline(start, apply ? lookup : undefined);
      if (state !== "held") deny();
      lock.verify();
      if (apply) {
        const { candidate: source, ...policy } = selected;
        if (!source) deny();
        bind(policy, source);
      } else bind(selected);
    }
    const runtime = { execFileSync: execute, spawn: start };
    if (apply)
      runtime.port = () => {
        if (state !== "held") deny();
        return port;
      };
    if (candidate) runtime.checkIngressCandidate = candidate.check;
    const transaction = await load(Object.freeze(runtime));
    if (state !== "ready" && state !== "held") deny();
    applying = apply;
    const result = await (apply
      ? transaction.apply()
      : transaction.recover(stopped));
    if (host.verifyLoan) lock.verify();
    if (state !== "held") deny();
    if (apply) {
      if (candidate && !candidate.complete()) deny();
      if (
        result !== "unchanged" &&
        !(result === "committed" && candidate?.passed())
      )
        deny();
    }
    return result;
  } catch {
    throw new Error("Ingress operation failed");
  } finally {
    applying = false;
    state = "closed";
    await candidate?.close();
  }
}
