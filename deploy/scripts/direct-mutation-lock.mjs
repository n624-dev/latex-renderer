import { execFileSync, spawn } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { constants as osConstants } from "node:os";
import { join } from "node:path";
import { optionalStat } from "./host-mutation-boot.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { verifyDirectMutationLocks } from "./legacy-mutation-holder.mjs";
import {
  acquireMutationLockOnHandle,
  applicationRuntimeGroup,
  checkRuntimeParent,
  HOST_MUTATION_DIRECTORY,
  HOST_SOCKET_DIRECTORY,
  openHostMutationLockForPath,
  prepareRuntimeMutationLockForPath,
  sameInode,
} from "./mutation-lock.mjs";

const bits = { bigint: true };

async function openLegacyLock(directory, entry, rootUid) {
  await checkRuntimeParent(directory, rootUid);
  const socket = await lstat(directory, bits);
  const root = BigInt(rootUid);
  const updater =
    socket.uid === root && entry.uid === root
      ? root
      : BigInt(
          execFileSync("/usr/bin/id", ["-u", "latex-renderer-update"], {
            encoding: "utf8",
            timeout: 5_000,
          }).trim(),
        );
  const validOwner = (uid) => uid === root || uid === updater;
  const validEntry = (info) =>
    info.isFile() &&
    info.nlink === 1n &&
    !(info.mode & 0o002n) &&
    validOwner(info.uid) &&
    sameInode(info, entry);
  if (
    !socket.isDirectory() ||
    socket.mode & 0o002n ||
    !validOwner(socket.uid) ||
    !validEntry(entry)
  )
    throw new Error("Invalid legacy mutation lock");
  const path = join(directory, "mutation.lock");
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (
      !validEntry(await handle.stat(bits)) ||
      !validEntry(await lstat(path, bits)) ||
      !sameInode(socket, await lstat(directory, bits))
    )
      throw new Error("Legacy mutation lock identity changed");
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function acquireDirectMutationLocks({
  directory = HOST_MUTATION_DIRECTORY,
  socketDirectory = HOST_SOCKET_DIRECTORY,
  rootUid = 0,
  gid = applicationRuntimeGroup(),
} = {}) {
  let primary;
  let legacy;
  try {
    const compat = await optionalStat(join(socketDirectory, "mutation.lock"));
    const existing = await optionalStat(join(directory, "mutation.lock"));
    // A running legacy Updater may need to adopt its inode. Take the legacy
    // lock before creating a protected entry that would obstruct its adoption.
    if (compat && (!existing || !sameInode(compat, existing)))
      legacy = await acquireMutationLockOnHandle(
        await openLegacyLock(socketDirectory, compat, rootUid),
      );
    await prepareRuntimeMutationLockForPath(directory, { rootUid, gid });
    const handle = await openHostMutationLockForPath(directory, rootUid);
    if (legacy && sameInode(compat, await handle.stat(bits))) {
      // The previous holder finished adoption before we took the legacy lock.
      await handle.close();
      primary = legacy;
      legacy = undefined;
    } else primary = await acquireMutationLockOnHandle(handle);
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
