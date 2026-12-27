import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { acquireMutationLockForPath } from "./mutation-lock.mjs";

const leaseName = /^lease-[a-f0-9-]{36}$/;
const sourceId = /^source_[a-f0-9]{32}$/;
const jobId = /^job_[a-f0-9]{32}$/;
const backupId = /^(?:(?:source|job)_[a-f0-9]{32}|font_[a-f0-9]{64})$/;

async function tryLock(path) {
  try {
    return await acquireMutationLockForPath(path);
  } catch (error) {
    if (error.code === "MUTATION_LOCK_BUSY") return null;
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
  while (!(registration = await tryLock(guard))) {
    if (Date.now() >= deadline)
      throw new Error(
        "Timed out coordinating the backup snapshot with Source cleanup",
      );
    await delay(100);
  }
  try {
    const files = await snapshot();
    const ids = [...new Set(fileIds(files))];
    if (!ids.every((id) => backupId.test(id)))
      throw new Error("Backup snapshot contains an invalid storage ID");
    if (ids.length === 0) return { files, release: async () => {} };

    const path = join(directory, `lease-${randomUUID()}`);
    const handle = await open(path, "wx", 0o640);
    try {
      try {
        await handle.writeFile(JSON.stringify(ids));
        await handle.chmod(0o640);
      } finally {
        await handle.close();
      }
      const lease = await acquireMutationLockForPath(path);
      return {
        files,
        async release() {
          await lease.release();
          await rm(path, { force: true });
        },
      };
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    }
  } finally {
    await registration.release();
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

// Read existing leases under the guard. Null means protection could not be observed.
export async function withBackupProtection(
  directory,
  use,
  removeStale = false,
) {
  if (!directory) return use(new Set());
  const guard = join(directory, "snapshot.lock");
  const registration = await (
    removeStale ? tryLock(guard) : tryReadOnlyLock(guard)
  ).catch((error) => {
    if (removeStale) throw error;
    return null;
  });
  if (!registration) return use(null);
  let scanning = true;
  try {
    const protectedIds = new Set();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!leaseName.test(entry.name)) continue;
      if (!entry.isFile())
        throw new Error("Unexpected backup Source lease entry");
      const path = join(directory, entry.name);
      let handle;
      try {
        handle = await open(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
      try {
        const info = await handle.stat();
        if (info.nlink === 0) continue; // Completed during our open/stat window.
        if (!info.isFile() || info.nlink !== 1)
          throw new Error("Unexpected backup Source lease file");
        // Use the pinned descriptor. If a backup releases its lease after
        // readdir, flock must never recreate the unlinked path.
        const stale = await tryLock(`/proc/${process.pid}/fd/${handle.fd}`);
        if (stale) {
          await stale.release();
          if (removeStale) await rm(path, { force: true });
          continue;
        }
        const ids = JSON.parse(await handle.readFile("utf8"));
        if (
          !Array.isArray(ids) ||
          !ids.every((id) => typeof id === "string" && backupId.test(id))
        )
          throw new Error("Invalid active backup Source lease");
        for (const id of ids) protectedIds.add(id);
      } finally {
        await handle.close();
      }
    }
    scanning = false;
    return use(protectedIds);
  } catch (error) {
    if (removeStale || !scanning) throw error;
    return use(null);
  } finally {
    await registration.release();
  }
}

async function tryReadOnlyLock(path) {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await handle.stat()).isFile()) return null;
    return await tryLock(`/proc/${process.pid}/fd/${handle.fd}`);
  } finally {
    await handle.close();
  }
}
