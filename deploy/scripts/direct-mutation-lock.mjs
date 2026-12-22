import { constants } from "node:fs";
import { lstat, open, stat } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";
import { isMainModule } from "./is-main-module.mjs";
import {
  openLegacyLock,
  readDirectMutationLayout,
  verifyDirectMutationLocks,
} from "./legacy-mutation-holder.mjs";
import {
  acquireMutationLockOnHandle,
  applicationRuntimeGroup,
  HOST_MUTATION_DIRECTORY,
  HOST_SOCKET_DIRECTORY,
  openHostMutationLockForPath,
  prepareRuntimeMutationLockForPath,
  sameInode,
  restrictMutationAccess,
} from "./mutation-lock.mjs";

export async function acquireDirectMutationLocks({
  directory = HOST_MUTATION_DIRECTORY,
  socketDirectory = HOST_SOCKET_DIRECTORY,
  rootUid = 0,
  gid = applicationRuntimeGroup(),
} = {}) {
  let primary;
  let legacy;
  try {
    const { compat, protectedLock, legacyOnly } =
      await readDirectMutationLayout(directory, socketDirectory, rootUid);
    if (compat && (legacyOnly || !sameInode(compat, protectedLock)))
      legacy = await acquireMutationLockOnHandle(
        await openLegacyLock(socketDirectory, compat, rootUid),
      );

    if (legacyOnly) {
      // Policy installation adopts this inode after the build succeeds.
      primary = legacy;
      legacy = undefined;
    } else {
      await prepareRuntimeMutationLockForPath(directory, { rootUid, gid });
      const handle = await openHostMutationLockForPath(directory, rootUid);
      const info = await handle.stat({ bigint: true }).catch(async (error) => {
        await handle.close();
        throw error;
      });
      if (info.gid !== BigInt(gid)) {
        await handle.close();
        throw new Error("Invalid mutation lock group");
      }
      if (legacy && sameInode(compat, info)) {
        // The previous holder finished adoption before we took the legacy lock.
        await handle.close();
        primary = legacy;
        legacy = undefined;
      } else primary = await acquireMutationLockOnHandle(handle);
    }
    if (compat && (legacyOnly || legacy)) {
      const parent = await open(socketDirectory, constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try {
        const info = await parent.stat({ bigint: true });
        const entry = join(socketDirectory, "mutation.lock");
        if (!sameInode(info, await lstat(socketDirectory, { bigint: true })) ||
            !sameInode(compat, await lstat(entry, { bigint: true })))
          throw new Error("Legacy mutation lock identity changed");
        // Pin the compatibility name for the entire driver, including retries.
        let adopted = false;
        try {
          await parent.chown(rootUid, gid);
          await parent.chmod(0o750);
          const held = (legacy ?? primary).fd;
          const lock = await openLegacyLock(socketDirectory, compat, rootUid);
          try {
            if (!sameInode(await stat("/proc/self/fd/" + held, { bigint: true }), compat))
              throw new Error("Legacy mutation lock identity changed");
            await lock.chown(rootUid, gid);
            restrictMutationAccess(lock);
          } finally {
            await lock.close();
          }
          await parent.chmod(0o1770);
          adopted = true;
        } finally {
          if (!adopted) {
            try {
              await parent.chown(Number(info.uid), Number(info.gid));
            } finally {
              await parent.chmod(Number(info.mode & 0o7777n));
            }
          }
        }
      } finally {
        await parent.close();
      }
    }
    return {
      primaryFd: primary.fd,
      legacyFd: legacy?.fd,
      async release() {
        await Promise.all([primary.release(), legacy?.release()]);
      },
    };
  } catch (error) {
    await Promise.all([primary?.release(), legacy?.release()]);
    throw error;
  }
}

export async function runWithDirectMutationLocks(program, args, paths) {
  let locks;
  try {
    locks = await acquireDirectMutationLocks(paths);
  } catch (error) {
    if (error.code !== "MUTATION_LOCK_BUSY") throw error;
    console.error(error.message);
    return 75;
  }
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"];
  let child;
  const forward = (signal) => child?.kill(signal);
  try {
    for (const signal of signals) process.on(signal, forward);
    const exit = new Promise((resolve, reject) => {
      child = spawn(program, args, {
        stdio: [
          "inherit",
          "inherit",
          "inherit",
          "ignore",
          "ignore",
          "ignore",
          "ignore",
          "ignore",
          locks.legacyFd ?? "ignore",
          locks.primaryFd,
        ],
      });
      child.once("error", reject);
      child.once("exit", (code, signal) =>
        resolve(code ?? 128 + osConstants.signals[signal]),
      );
    });
    // The shell now owns these descriptions and releases them after cleanup.
    const [status] = await Promise.all([exit, locks.release()]);
    return status;
  } finally {
    for (const signal of signals) process.off(signal, forward);
  }
}

if (isMainModule(import.meta.url)) {
  if (process.geteuid() !== 0)
    throw new Error("Direct mutation lock acquisition requires root");
  const [program, ...args] = process.argv.slice(2);
  if (program === "--verify" && args.length === 0)
    await verifyDirectMutationLocks(
      HOST_MUTATION_DIRECTORY,
      HOST_SOCKET_DIRECTORY,
    );
  else if (program)
    process.exitCode = await runWithDirectMutationLocks(program, args);
  else throw new Error("A direct deployment command is required");
}
