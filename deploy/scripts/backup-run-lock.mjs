import { constants, fstatSync, lstatSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readWorkRecords, saveWorkRecord } from "./management-work.mjs";
import {
  acquireMutationLockOnHandle,
  checkRuntimeParent,
  sameInode,
} from "./mutation-lock.mjs";

const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const metadata = { bigint: true };

// Creation is shared and the sender runs outside it. Serialize only the
// read/replace of the existing work file. A contender that opened the old
// inode must retry on the new one before checking who owns the record.
export async function saveBackupProgress(
  path,
  record,
  { claim = false, failure } = {},
) {
  const uid = process.geteuid?.();
  if (uid === undefined) return false;
  const mode =
    constants.O_RDONLY |
    constants.O_NOFOLLOW |
    constants.O_NONBLOCK |
    (claim ? constants.O_CREAT : 0);
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      let lock;
      try {
        lock = await acquireMutationLockOnHandle(await open(path, mode, 0o640));
      } catch (error) {
        if (error.code !== "MUTATION_LOCK_BUSY") throw error;
        await delay(25);
        continue;
      }
      try {
        const info = fstatSync(lock.fd, metadata);
        if (!sameInode(info, lstatSync(path, metadata))) continue;
        if (!info.isFile() || info.nlink !== 1n || info.uid !== BigInt(uid))
          return false;
        if (!claim) {
          const current = readWorkRecords(path, uid).backup;
          const owner = record.process;
          if (
            !owner?.start ||
            current?.process?.pid !== owner.pid ||
            current.process.start !== owner.start ||
            current.state !==
              (record.state === "waiting" ? "waiting" : "running")
          )
            return false;
        }
        return saveWorkRecord(path, "backup", record, failure);
      } finally {
        await lock.release();
      }
    }
  } catch {
    // A missing or busy work record cannot prevent a backup.
  }
  return false;
}

// Check the managed unit after the awaited snapshot, tar and encryption
// children exit, before starting any archive-only command. The service has
// KillMode=control-group. This also catches older children on another inode.
// The privileged backup launcher drops credentials and execs Node in place.
// Unrelated processes with the same UID are not evidence of live readers.
export async function creationReadersExited(
  group = "/sys/fs/cgroup/system.slice/latex-renderer-backup.service",
) {
  try {
    const stat = await readFile(join(group, "cgroup.stat"), "utf8");
    if (!/^nr_descendants 0$/m.test(stat)) return false;
    const members = await readFile(join(group, "cgroup.procs"), "utf8");
    return members.trim() === String(process.pid);
  } catch {
    // Incomplete evidence must not prevent the backup or upload.
    return false;
  }
}

// This describes the published archive, independently of the later
// service outcome. Bind the inode so replacing it invalidates verification.
export function backupCompletion(
  fd,
  invocationId,
  output,
  generation,
  readersExited,
  slotId,
) {
  try {
    const file = lstatSync(output, metadata);
    const directory = fstatSync(fd, metadata);
    const release = lstatSync(process.cwd(), metadata);
    if (
      !file.isFile() ||
      file.nlink !== 1n ||
      file.size <= 0n ||
      !directory.isDirectory() ||
      !release.isDirectory() ||
      typeof generation !== "string"
    )
      return;
    return {
      invocationId,
      archive: basename(output),
      published: [
        file.dev,
        file.ino,
        file.size,
        file.ctimeNs,
        file.mtimeNs,
      ].map(String),
      readyAt: new Date().toISOString(),
      generation,
      readersExited,
      slotId,
      directory: [String(directory.dev), String(directory.ino)],
      release: [
        String(release.dev),
        String(release.ino),
        String(release.ctimeNs),
      ],
    };
  } catch {
    return;
  }
}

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
