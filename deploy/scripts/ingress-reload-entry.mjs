import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { ingressIdentity } from "./ingress-candidate-host.mjs";
import { ingressGroup, ingressPropertyArgs } from "./ingress-installation.mjs";
import { ingressReloadObserver } from "./ingress-reload-observer.mjs";
import { ingressReloadStore } from "./ingress-reload-store.mjs";
import { ingressReload } from "./ingress-reload.mjs";
import {
  guardHostMutation,
  HOST_MUTATION_DIRECTORY,
  sameInode,
} from "./mutation-lock.mjs";
import { setupIngressUnit } from "./server-setup-units.mjs";

const commands = new Map([
  ["/usr/bin/getent", [["group", "latex-renderer"]]],
  ["/usr/bin/id", [["-u", "latex-renderer"]]],
  ["/usr/bin/systemctl", [["reload", setupIngressUnit]]],
  [
    "/usr/bin/busctl",
    [
      ...[
        "Id",
        "LoadState",
        "ActiveState",
        "SubState",
        "FragmentPath",
        "DropInPaths",
        "Transient",
        "NeedDaemonReload",
        "InvocationID",
      ].map((name) => ingressPropertyArgs("Unit", name)),
      ...[
        "User",
        "Group",
        "MainPID",
        "ControlPID",
        "ExecStartPreEx",
        "ExecStartEx",
        "ExecReloadEx",
      ].map((name) => ingressPropertyArgs("Service", name)),
    ],
  ],
]);

/**
 * Execute the matched constant argv, never a caller-supplied option or path.
 * @param {(path: string, args: string[], options: import("node:child_process").ExecFileSyncOptionsWithStringEncoding) => string} [exec]
 * @returns {(path: string, args: string[], budget: {timeout: number}) => string}
 */
export function ingressCommandRunner(exec = execFileSync) {
  return (path, args, { timeout }) => {
    const fixed = commands
      .get(path)
      ?.find((form) => isDeepStrictEqual(args, form));
    if (
      !fixed ||
      !Number.isSafeInteger(timeout) ||
      timeout < 1 ||
      timeout > 5000
    )
      throw new Error("Invalid ingress command");
    try {
      return exec(path, [...fixed], {
        cwd: "/",
        env: { PATH: "/usr/bin:/bin", LANG: "C" },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout,
        killSignal: "SIGKILL",
        maxBuffer: 65536,
      });
    } catch {
      throw new Error("Ingress command failed");
    }
  };
}

// The dedicated preload binds the exact descriptor before release import.
// The provider lends it through acquisition for both fresh and inherited locks.
/** @returns {ReturnType<typeof ingressReload>} */
export function createIngressReload(manualOverride, io, fd) {
  if (!Number.isSafeInteger(fd) || fd < 3)
    throw new Error("Invalid protected ingress descriptor");
  return composeIngressReload(
    manualOverride,
    io,
    async () =>
      guardHostMutation(await io.acquireMutationLock(), undefined, true),
    (source) => ingressReloadObserver(source, io.transport ?? {}),
    fd,
  );
}

async function locked(io, acquire, expectedFd, action) {
  const lock = await acquire();
  try {
    const fd = lock.fd;
    if (
      !Number.isSafeInteger(fd) ||
      fd < 3 ||
      (expectedFd !== undefined && fd !== expectedFd)
    )
      throw new Error("Invalid ingress mutation descriptor");
    const handle = await io.openHostMutationLockForPath(
      HOST_MUTATION_DIRECTORY,
      0,
    );
    try {
      const held = await io.heldMutationIdentity("self", fd);
      if (
        !held ||
        !sameInode(held, await handle.stat({ bigint: true })) ||
        lock.fd !== fd
      )
        throw new Error("Missing exclusive ingress mutation lock");
    } finally {
      await handle.close();
    }
    return await action();
  } finally {
    await lock.release();
  }
}

// Both adapters share the same lock proof, transaction and journal guards.
/** @returns {ReturnType<typeof ingressReload>} */
export function composeIngressReload(
  manualOverride,
  io,
  acquire,
  observe,
  expectedFd = undefined,
) {
  async function operate(action) {
    if (io.euid() !== 0) throw new Error("Root required");
    return locked(io, acquire, expectedFd, async () => {
      if ((await io.authenticationChangeStatus()) !== null)
        throw new Error("Pending authentication transaction");
      const gid = ingressGroup((path, args) =>
        io.run(path, args, { timeout: 5000 }),
      );
      const openStore =
        io.openStoppedRecovery ?? io.openOnlineRecovery ?? io.openApply;
      const { store, read } =
        expectedFd !== undefined && openStore
          ? openStore(gid)
          : installation(io, gid);
      const host = observe({
        ...io.transport,
        manualOverride,
        journal: store.journal,
        read,
        run: io.run,
        identity: (run) => ingressIdentity(run, gid),
      });
      return action(
        ingressReload(store, {
          ...host,
          // Already locked above, including store construction and cleanup.
          lock: (run) => run(),
          checkCandidate: io.checkIngressCandidate,
          checkLanBridge: io.checkLanBridge,
        }),
      );
    });
  }
  return {
    apply: () => operate((transaction) => transaction.apply()),
    recover: async (beforeStart = false) => {
      if (typeof beforeStart !== "boolean")
        throw new Error("Invalid ingress recovery mode");
      return operate((transaction) => transaction.recover(beforeStart));
    },
  };
}

function installation(io, gid) {
  const setup = io.installationStore(gid);
  return {
    store: ingressReloadStore(gid, setup),
    read: setup.read.bind(setup),
  };
}
