import { randomUUID } from "node:crypto";
import { constants, fstatSync, lstatSync } from "node:fs";
import { link, lstat, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { acquireMutationLockOnHandle, sameInode } from "./mutation-lock.mjs";

const leaseName = /^lease-[a-f0-9-]{36}$/;
const pendingPrefix = ".pending-";
const pendingLease =
  /^\.pending-lease-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const sourceId = /^source_[a-f0-9]{32}$/;
const jobId = /^job_[a-f0-9]{32}$/;
const backupId = /^(?:(?:source|job)_[a-f0-9]{32}|font_[a-f0-9]{64})$/;

const readFlags =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
// Node does not expose O_PATH. Pin metadata without read access on Linux.
const pathOnly = 0o10000000;
const metadata = { bigint: true };

function validBackupIds(ids) {
  return (
    Array.isArray(ids) &&
    ids.every((id) => typeof id === "string" && backupId.test(id))
  );
}

async function tryLock(handle) {
  try {
    return await acquireMutationLockOnHandle(handle);
  } catch (error) {
    if (error.code === "MUTATION_LOCK_BUSY") return null;
    throw error;
  }
}

async function checkEntry(path, info, links = 1n) {
  const entry = await lstat(path, metadata);
  if (!entry.isFile() || entry.nlink !== links || !sameInode(info, entry))
    throw new Error("Backup coordination file changed");
  return entry;
}

async function tryGuard(path, create) {
  const handle = await open(
    path,
    readFlags | (create ? constants.O_CREAT : 0),
    0o660,
  );
  try {
    const info = await handle.stat(metadata);
    if (!info.isFile() || info.nlink !== 1n)
      throw new Error("Unexpected backup snapshot guard");
    // The short-lived flock helper shares the parent's open file description.
    const lock = await tryLock(handle);
    if (!lock) return null;
    const check = () => checkEntry(path, info);
    await check();
    return { check, release: lock.release, info, fd: lock.fd };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function removeLease(path, info, links = 1n) {
  try {
    await checkEntry(path, info, links);
    await unlink(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

// Only the holder of snapshot.lock creates pending names. Before scanning
// leases, undo an interrupted link/unlink pair so the public link is single.
async function reclaimPending(directory, entries) {
  for (const entry of entries) {
    if (!entry.isFile() || !pendingLease.test(entry.name)) continue;
    const pending = join(directory, entry.name);
    const handle = await open(pending, pathOnly | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat(metadata);
      const mode = info.mode & 0o7777n;
      if (
        !info.isFile() ||
        info.size !== 0n ||
        (mode !== 0o600n && mode !== 0o640n)
      )
        continue;
      if (info.nlink === 2n && mode === 0o640n) {
        const path = join(directory, entry.name.slice(pendingPrefix.length));
        const other = await lstat(path, metadata).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
        if (!other || !sameInode(info, other)) continue;
      } else if (info.nlink !== 1n) continue;
      await removeLease(pending, info, info.nlink);
    } finally {
      await handle.close();
    }
  }
}

async function registerLease(directory, ids) {
  const name = `lease-${randomUUID()}`;
  const path = join(directory, name);
  const pending = join(directory, pendingPrefix + name);
  const handle = await open(pending, "wx", 0o600);
  let info;
  let lock;
  let linked = false;
  let released = false;
  async function release() {
    if (released) return;
    released = true;
    try {
      if (linked) await removeLease(path, info);
    } finally {
      if (lock) await lock.release();
      else await handle.close();
    }
  }
  try {
    info = await handle.stat(metadata);
    // With UMask=0077, cleanup cannot open the new file until chmod.
    // Publish without replacing an existing lease, still under snapshot.lock.
    try {
      await handle.chmod(0o640);
      const entry = await checkEntry(pending, info);
      if ((entry.mode & 0o7777n) !== 0o640n || entry.size !== 0n)
        throw new Error("Unexpected pending backup lease");
      await link(pending, path);
      linked = true;
      await checkEntry(path, info, 2n);
    } finally {
      await removeLease(pending, info, linked ? 2n : 1n);
    }
    await checkEntry(path, info);
    await handle.writeFile(JSON.stringify(ids));
    lock = await acquireMutationLockOnHandle(handle);
    await checkEntry(path, info);
    return release;
  } catch (error) {
    await release();
    throw error;
  }
}

export async function protectBackupSources(directory, snapshot) {
  const { files: sources, release } = await protectBackupFiles(
    directory,
    snapshot,
    (rows) => rows.map(({ id }) => id),
  );
  return { sources, release };
}

export async function protectBackupFiles(directory, snapshot, fileIds) {
  // Standalone backup/cleanup fixtures do not have a managed host lifecycle.
  if (!directory) return { files: await snapshot(), release: async () => {} };
  const guard = join(directory, "snapshot.lock");
  let registration;
  const deadline = Date.now() + 30_000;
  while (!(registration = await tryGuard(guard, true))) {
    if (Date.now() >= deadline)
      throw new Error(
        "Timed out coordinating the backup snapshot with Source cleanup",
      );
    await delay(100);
  }
  let release = async () => {};
  try {
    try {
      await reclaimPending(
        directory,
        await readdir(directory, { withFileTypes: true }),
      );
      const files = await snapshot();
      const ids = [...new Set(fileIds(files))];
      if (!validBackupIds(ids))
        throw new Error("Backup snapshot contains an invalid storage ID");
      // Even an empty snapshot has a live owner. Keep the existing array format.
      release = await registerLease(directory, ids);
      await registration.check();
      return { files, release };
    } finally {
      await registration.release();
    }
  } catch (error) {
    await release();
    throw error;
  }
}

export function claimUnprotectedSources(directory, claim) {
  return withBackupSourceProtection(
    directory,
    (ids) => (ids === null ? [] : claim([...ids])),
    true,
  );
}

export function withBackupFontProtection(directory, use) {
  return withBackupProtection(
    directory,
    (ids) => (ids === null ? undefined : use(ids)),
    true,
  );
}

export function withBackupJobProtection(directory, use) {
  return withBackupProtection(
    directory,
    (ids) =>
      ids === null ? undefined : use([...ids].filter((id) => jobId.test(id))),
    true,
  );
}

export function withBackupSourceProtection(
  directory,
  use,
  removeStale = false,
) {
  return withBackupProtection(
    directory,
    (ids) =>
      use(
        ids === null
          ? null
          : new Set([...ids].filter((id) => sourceId.test(id))),
      ),
    removeStale,
  );
}

// Only a stale or completed lease returns null. A locked [] is active.
async function readLease(path, removeStale) {
  let handle;
  try {
    handle = await open(path, readFlags);
    const info = await handle.stat(metadata);
    if (!info.isFile() || info.nlink > 1n)
      throw new Error("Unexpected backup Source lease file");
    // A busy probe closes its handle. Keep the original pinned for reading
    // even if the owner finishes and unlinks the lease during the probe.
    const probe = await open(`/proc/self/fd/${handle.fd}`, "r");
    const stale = await tryLock(probe);
    if (stale) {
      try {
        await checkEntry(path, info);
        if (removeStale) await unlink(path);
        return null;
      } finally {
        await stale.release();
      }
    }
    const ids = JSON.parse(await handle.readFile("utf8"));
    if (!validBackupIds(ids))
      throw new Error("Invalid active backup Source lease");
    await checkEntry(path, info);
    return ids;
  } catch (error) {
    // A completed backup may unlink its lease at any point after readdir.
    if (
      error.code === "ENOENT" &&
      (!handle || (await handle.stat()).nlink === 0)
    )
      return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

// Read existing leases under the guard. Null means protection could not be observed.
export async function withBackupProtection(
  directory,
  use,
  removeStale = false,
) {
  if (!directory) return use(new Set());
  return scanBackupLeases(
    directory,
    (state) => use(state === null ? null : state.protectedIds),
    removeStale,
  );
}

// Read-only. Skip the callback unless a managed scan succeeds. The result
// only covers registered leases and is valid inside the guarded callback.
export async function withBackupLeaseState(directory, use, guardUnavailable) {
  if (!directory) return undefined;
  return scanBackupLeases(
    directory,
    async (state, registration) => {
      if (state === null) {
        if (!registration) guardUnavailable?.();
        return undefined;
      }
      // Revalidate the held guard synchronously inside a SQLite transaction.
      // No cooperating writer can register another lease until release.
      let active = true;
      function current() {
        if (!active) return false;
        try {
          const named = lstatSync(join(directory, "snapshot.lock"), metadata);
          return (
            named.isFile() &&
            named.nlink === 1n &&
            sameInode(named, registration.info) &&
            sameInode(fstatSync(registration.fd, metadata), registration.info)
          );
        } catch {
          return false;
        }
      }
      try {
        return await use(state, current);
      } finally {
        active = false;
      }
    },
    false,
  );
}

async function scanBackupLeases(directory, use, removeStale) {
  const guard = join(directory, "snapshot.lock");
  const registration = await tryGuard(guard, removeStale).catch((error) => {
    if (removeStale) throw error;
    return null;
  });
  if (!registration) return use(null);
  let scanning = true;
  try {
    const protectedIds = new Set();
    let hasActiveLease = false;
    const entries = await readdir(directory, { withFileTypes: true });
    if (removeStale) await reclaimPending(directory, entries);
    for (const entry of entries) {
      if (!leaseName.test(entry.name)) continue;
      if (!entry.isFile())
        throw new Error("Unexpected backup Source lease entry");
      const ids = await readLease(join(directory, entry.name), removeStale);
      if (ids === null) continue;
      hasActiveLease = true;
      for (const id of ids) protectedIds.add(id);
    }
    await registration.check();
    scanning = false;
    return await use({ protectedIds, hasActiveLease }, registration);
  } catch (error) {
    if (removeStale || !scanning) throw error;
    return await use(null, registration);
  } finally {
    await registration.release();
  }
}
