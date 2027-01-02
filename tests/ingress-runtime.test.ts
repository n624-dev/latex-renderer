import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { ingressCommandRunner } from "../deploy/scripts/ingress-reload-production.mjs";
import { runIngressRuntime } from "../deploy/scripts/ingress-runtime.mjs";
import { planIngressCandidate } from "../packages/server-setup-core/src/ingress-nginx.mjs";
import { ingressRuntimeHost } from "./fixtures/ingress-runtime.js";
import { custom, unit } from "./fixtures/online-ingress.js";

type Loader = Parameters<typeof runIngressRuntime>[3];
type Runtime = Parameters<Loader>[0];
const account = { uid: 901, gid: 902 };
const apply = { automatic: false, ...account };
const flock = "/usr/bin/flock";
const lockArgs = [
  "--exclusive",
  "--nonblock",
  "--conflict-exit-code",
  "75",
  "3",
];
const stdio = ["ignore", "ignore", "ignore", 17];
const env = { PATH: "/usr/bin:/bin", LANG: "C" };
const group = "/usr/bin/getent";
const groupArgs = ["group", "latex-renderer"];
const system = "/usr/bin/systemctl";
const reload = ["reload", unit];
const options = {
  cwd: "/",
  env,
  encoding: "utf8",
  timeout: 37,
  stdio: ["ignore", "pipe", "ignore"],
  maxBuffer: 65536,
  killSignal: "SIGKILL",
};
const lan = [
  "show",
  "--all",
  "latex-renderer-lan-https.service",
  "--property=Id,FragmentPath,LoadState,ActiveState,SubState,NeedDaemonReload,Transient,DropInPaths,ControlPID,User,Group,MainPID,InvocationID",
];

function fixture(inherited = true) {
  const { host, file, child } = ingressRuntimeHost(inherited);
  const transaction = {
    apply: vi.fn(() => Promise.resolve("unchanged")),
    recover: vi.fn((stopped: boolean) =>
      Promise.resolve(stopped ? "pending-health" : "idle"),
    ),
  };
  function run(
    action: (runtime: Runtime) => void | Promise<void>,
    operation = "recover-stopped",
    binding?: Parameters<typeof runIngressRuntime>[1],
  ) {
    return runIngressRuntime(operation, binding, host, async (runtime) => {
      await action(runtime);
      return transaction;
    });
  }
  return { file, host, child, run, transaction };
}

it.each(["recover-stopped", "recover-online", "apply"])(
  "binds %s before loading and revokes the adapter on return",
  async (operation) => {
    const { host, run, transaction } = fixture();
    const stopped = operation === "recover-stopped";
    const binding = stopped
      ? undefined
      : operation === "apply"
        ? { ...apply }
        : { automatic: false };
    let retained: Runtime | undefined;
    await run(
      (runtime) => {
        retained = runtime;
        expect(Object.isFrozen(runtime)).toBe(true);
        expect(host.heldMutationIdentity).toHaveBeenCalledWith("self", 17);
        if (binding) binding.automatic = true;
        const command = ingressCommandRunner(runtime.execFileSync);
        expect(command(group, groupArgs, { timeout: 37 })).toBe("ok");
        const request = () => command(system, reload, { timeout: 37 });
        if (stopped) expect(request).toThrow();
        else expect(request()).toBe("ok");
        expect(() => runtime.spawn(flock, lockArgs, { stdio })).toThrow();
        expect(() =>
          runtime.execFileSync(system, ["restart", unit], options),
        ).toThrow();
        expect(() =>
          runtime.execFileSync(system, lan, bridgeOptions),
        ).toThrow();
        expect(() => runtime.spawn(system, reload, options)).toThrow();
        expect(() =>
          runtime.execFileSync(flock, lockArgs, { stdio }),
        ).toThrow();
        expect(host.execFileSync).toHaveBeenCalledTimes(stopped ? 1 : 2);
        expect(host.spawn).not.toHaveBeenCalled();
        expect(Object.keys(runtime)).toEqual(
          operation === "apply"
            ? ["execFileSync", "spawn", "port"]
            : ["execFileSync", "spawn"],
        );
      },
      operation,
      binding,
    );
    if (operation === "apply") {
      expect(transaction.apply).toHaveBeenCalledExactlyOnceWith();
      expect(transaction.recover).not.toHaveBeenCalled();
    } else {
      expect(transaction.recover).toHaveBeenCalledExactlyOnceWith(stopped);
      expect(transaction.apply).not.toHaveBeenCalled();
    }
    expect(() => retained?.execFileSync(group, groupArgs, options)).toThrow();
  },
);

it("keeps commands scoped across an awaited operation and sanitizes a failed entry", async () => {
  const { host } = fixture();
  let retained: Runtime | undefined;
  const failure = runIngressRuntime(
    "recover-online",
    { automatic: false },
    host,
    (runtime) => {
      retained = runtime;
      return Promise.resolve({
        apply: vi.fn(),
        async recover() {
          await Promise.resolve();
          runtime.execFileSync(system, reload, options);
          throw new Error("private bytes");
        },
      });
    },
  );
  await expect(failure).rejects.toThrow(/^Ingress operation failed$/);
  expect(() => retained?.execFileSync(system, reload, options)).toThrow();
  expect(host.execFileSync).toHaveBeenCalledExactlyOnceWith(
    system,
    reload,
    options,
  );
});

it("rejects untrusted bindings and missing inherited proof before loading", async () => {
  const { host, run } = fixture();
  const load = vi.fn();
  const supplied = { ...apply, port: 50000 };
  await expect(run(load, "helper", apply)).rejects.toThrow();
  await expect(run(load, "recover-stopped", apply)).rejects.toThrow();
  await expect(run(load, "recover-online", apply)).rejects.toThrow();
  await expect(run(load, "apply", supplied)).rejects.toThrow();
  host.heldMutationIdentity.mockResolvedValue(null);
  await expect(run(load)).rejects.toThrow();
  expect(load).not.toHaveBeenCalled();
});

const bridgeOptions = {
  env,
  encoding: "utf8",
  timeout: 1000,
  stdio: options.stdio,
  maxBuffer: 16384,
  killSignal: "SIGKILL",
};

it("rebuilds the runner, LAN and direct account lookup options", async () => {
  const { host, run } = fixture();
  await run(
    ({ execFileSync: exec }) => {
      exec(system, reload, options);
      const first = host.execFileSync.mock.calls[0];
      expect(first).toEqual([system, reload, options]);
      expect(first?.[1]).not.toBe(reload);
      expect(first?.[2]).not.toBe(options);
      expect(first?.[2]).toHaveProperty("env", env);
      expect(first?.[2].env).not.toBe(env);
      exec(system, lan, bridgeOptions);
      expect(host.execFileSync).toHaveBeenLastCalledWith(system, lan, {
        ...bridgeOptions,
        cwd: "/",
      });
      const identity = { ...bridgeOptions, timeout: 5000, maxBuffer: 1024 };
      exec("/usr/bin/id", ["-u", "latex-renderer"], identity);
      expect(host.execFileSync).toHaveBeenLastCalledWith(
        "/usr/bin/id",
        ["-u", "latex-renderer"],
        { ...identity, cwd: "/" },
      );
      exec(group, groupArgs, { encoding: "utf8", timeout: 10000 });
      expect(host.execFileSync).toHaveBeenLastCalledWith(group, groupArgs, {
        ...options,
        timeout: 5000,
      });
      for (const change of [
        { shell: true },
        { argv0: system },
        { cwd: "/tmp" },
        { env: { ...env, EXTRA: "x" } },
        { stdio },
        { timeout: 0 },
        { timeout: 5001 },
        { timeout: 1.5 },
        { input: "secret" },
        { maxBuffer: 65537 },
        { uid: 0 },
        { killSignal: "SIGTERM" },
      ])
        expect(() => exec(system, reload, { ...options, ...change })).toThrow();
      expect(() => exec(system, lan, options)).toThrow();
      expect(() => exec(system, [...lan, "--all"], bridgeOptions)).toThrow();
      expect(host.execFileSync).toHaveBeenCalledTimes(4);
      host.execFileSync.mockImplementation(() => {
        throw new Error("private bytes");
      });
      expect(() => exec(system, reload, options)).toThrow(
        /^Ingress command failed$/,
      );
    },
    "recover-online",
    { automatic: true },
  );
});

it("passes only the protected handle as fd 3 and waits for exclusive lock evidence", async () => {
  const { host, child, run } = fixture(false);
  await run(async ({ spawn, execFileSync }) => {
    for (const changed of [
      { stdio: [...stdio.slice(0, 3), 18] },
      { stdio: [...stdio, 18] },
      { stdio, shell: true },
      { stdio, env },
      { stdio, detached: true },
    ])
      expect(() => spawn(flock, lockArgs, changed)).toThrow();
    expect(() => spawn(flock, [...lockArgs, "/bin/sh"], { stdio })).toThrow();
    const events = spawn(flock, lockArgs, { stdio });
    expect(events).not.toHaveProperty("kill");
    expect(host.spawn).toHaveBeenCalledExactlyOnceWith(flock, lockArgs, {
      cwd: "/",
      env,
      stdio,
    });
    expect(host.spawn.mock.calls[0]?.[1]).not.toBe(lockArgs);
    expect(() => execFileSync(group, groupArgs, options)).toThrow();
    const closed = once(events, "close");
    child.emit("close", 0);
    await expect(closed).resolves.toEqual([0]);
    expect(host.heldMutationIdentity).toHaveBeenCalledWith("self", 17);
    expect(execFileSync(group, groupArgs, options)).toBe("ok");
    expect(() => spawn(flock, lockArgs, { stdio })).toThrow();
    host.handle.fd = -1;
    expect(() => execFileSync(group, groupArgs, options)).toThrow();
    expect(child.kill).not.toHaveBeenCalled();
  });
});

it.each(["fd", "path", "closed", "busy", "error", "unheld"])(
  "fails closed on lock fault %s",
  async (fault) => {
    const { host, file, child, run, transaction } = fixture(false);
    let checked = false;
    const result = run(async ({ spawn, execFileSync }) => {
      const acquire = () => spawn(flock, lockArgs, { stdio });
      if (fault === "fd") host.fstatSync.mockReturnValue({ ...file, ino: 10n });
      if (fault === "path")
        host.lstatSync.mockReturnValue({ ...file, ino: 10n });
      if (fault === "closed") host.handle.fd = -1;
      if (["fd", "path", "closed"].includes(fault)) {
        expect(acquire).toThrow();
        expect(host.spawn).not.toHaveBeenCalled();
      } else {
        const closed = once(acquire(), "close");
        if (fault === "busy") {
          child.emit("close", 75);
          await expect(closed).resolves.toEqual([75]);
        } else {
          if (fault === "error")
            child.emit("error", new Error("private bytes"));
          else host.heldMutationIdentity.mockResolvedValue(null);
          child.emit("close", 0);
          await expect(closed).rejects.toThrow(/^Ingress lock failed$/);
        }
      }
      expect(() => execFileSync(group, groupArgs, options)).toThrow();
      checked = true;
    });
    await expect(result).rejects.toThrow(/^Ingress operation failed$/);
    expect(checked).toBe(true);
    expect(host.execFileSync).not.toHaveBeenCalled();
    expect(transaction.recover).not.toHaveBeenCalled();
  },
);

it.each(["recover-stopped", "recover-online", "apply"])(
  "denies raw candidate execution for %s",
  async (operation) => {
    const { run, host } = fixture();
    const applying = operation === "apply";
    await run(
      ({ port, spawn, execFileSync }) => {
        expect(typeof port).toBe(applying ? "function" : "undefined");
        const selected = port?.() ?? 50000;
        if (applying) expect(port?.()).toBe(selected);
        for (const number of [
          selected,
          selected === 65535 ? 49152 : selected + 1,
        ]) {
          const { directory: cwd } = planIngressCandidate(custom, number);
          const settings = { ...account, cwd, env, stdio: "ignore" };
          for (const syntax of [true, false]) {
            const args = [
              "--no-new-privs",
              "--pdeathsig",
              "KILL",
              "--",
              "/usr/sbin/nginx",
              ...(syntax ? ["-t"] : []),
              "-p",
              cwd + "/",
              "-e",
              "stderr",
              "-c",
              cwd + "/nginx.conf",
              "-g",
              "daemon off; master_process off;",
            ];
            expect(() => spawn("/usr/bin/setpriv", args, settings)).toThrow(
              applying && number === selected
                ? "Candidate launch unavailable"
                : "Denied ingress runtime command",
            );
            expect(() =>
              execFileSync("/usr/bin/setpriv", args, settings),
            ).toThrow();
          }
        }
      },
      operation,
      applying
        ? apply
        : operation === "recover-online"
          ? { automatic: false }
          : undefined,
    );
    expect(host.spawn).not.toHaveBeenCalled();
    expect(host.execFileSync).not.toHaveBeenCalled();
  },
);
