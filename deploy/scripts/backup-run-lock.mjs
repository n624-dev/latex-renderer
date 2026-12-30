import { constants, fstatSync, lstatSync } from "node:fs";
import { open } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  acquireMutationLockOnHandle,
  checkRuntimeParent,
  sameInode,
} from "./mutation-lock.mjs";

const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const metadata = { bigint: true };

function matches(directory, fd, expected) {
  const named = lstatSync(directory, metadata);
  return (
    named.isDirectory() &&
    sameInode(named, expected) &&
    sameInode(fstatSync(fd, metadata), expected)
  );
}

// Only creation waits. No snapshot guard, lease or database transaction is
// held here. Retry the existing nonblocking flock form on contention alone.
export async function acquireBackupRun(directory) {
  const expected = lstatSync(directory, metadata);
  for (;;) {
    let lock;
    try {
      lock = await acquireMutationLockOnHandle(await open(directory, flags), {
        shared: true,
      });
    } catch (error) {
      if (error.code !== "MUTATION_LOCK_BUSY") throw error;
      await delay(100);
      continue;
    }
    try {
      if (!matches(directory, lock.fd, expected))
        throw new Error("Backup coordination directory changed");
      return lock;
    } catch (error) {
      await lock.release();
      throw error;
    }
  }
}

// Internal exclusion only. The caller must already have pinned the trusted
// directory with old writers drained. Opening a fresh pin after replacement
// cannot account for writers still holding the previous inode.
export async function withExclusiveBackupRun(directory, trusted, use) {
  if (!directory || !trusted) return undefined;
  const { handle, rootUid, gid } = trusted;
  function trustedDirectory(fd) {
    const info = fstatSync(handle.fd, metadata);
    return (
      info.isDirectory() &&
      info.uid === BigInt(rootUid) &&
      info.gid === BigInt(gid) &&
      (info.mode & 0o7777n) === 0o2770n &&
      matches(directory, fd, info)
    );
  }
  let lock;
  try {
    await checkRuntimeParent(directory, rootUid);
    if (!trustedDirectory(handle.fd)) return undefined;
    // A separate open prevents converting or unlocking the caller's flock.
    lock = await acquireMutationLockOnHandle(await open(directory, flags));
  } catch {
    return undefined;
  }
  // A transaction can repeat this check synchronously immediately before
  // commit. Never let a saved callback validate a recycled descriptor.
  let active = true;
  function current() {
    if (!active) return false;
    try {
      return trustedDirectory(lock.fd);
    } catch {
      return false;
    }
  }
  try {
    if (!current()) return undefined;
    return await use(current);
  } finally {
    active = false;
    await lock.release();
  }
}
