import { constants } from "node:fs";
import { lstat, open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { syncDirectory, writeAtomic } from "./durable-storage.mjs";
import {
  ingressDigest,
  planManagedIngressMigration,
} from "./managed-ingress-layout.mjs";

export const managedIngressPath = "/etc/latex-renderer/ingress-nginx.conf";
export const managedIngressBackup = (path) => `${path}.pre-update`;
const journalPath = (path) => `${path}.update-pending`;

async function readPrivateFile(path, mode, gid, optional = false) {
  let handle;
  try {
    handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (optional && ["ENOENT", "ELOOP"].includes(error.code)) return null;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.uid !== process.getuid() ||
      (gid !== undefined && info.gid !== gid) ||
      (info.mode & 0o7777) !== mode ||
      info.nlink !== 1 ||
      info.size > 64 * 1024
    ) {
      if (optional) return null;
      throw new Error("Untrusted managed Nginx update file");
    }
    const buffer = Buffer.alloc(64 * 1024 + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        length,
        buffer.length - length,
        length,
      );
      if (!bytesRead) break;
      length += bytesRead;
    }
    const after = await handle.stat();
    const entry = await lstat(path);
    if (
      length !== info.size ||
      entry.dev !== info.dev ||
      entry.ino !== info.ino ||
      after.ctimeMs !== info.ctimeMs
    )
      throw new Error("Managed Nginx update file changed while reading");
    return { contents: buffer.subarray(0, length), info };
  } finally {
    await handle.close();
  }
}

async function forgetPending(path) {
  await rm(journalPath(path), { force: true });
  await syncDirectory(dirname(path));
}

export async function managedIngressPending(path = managedIngressPath) {
  return lstat(journalPath(path)).then(
    () => true,
    (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
}

// A durable journal precedes publication. Recovery replaces only the bytes
// published by that transaction, preserving any subsequent operator changes.
/** @param {{path: string, gid: number, activate?: () => Promise<void>}} options */
export async function recoverManagedIngress({ path, gid, activate }) {
  if (!(await managedIngressPending(path))) return false;
  const record = await readPrivateFile(journalPath(path), 0o600);
  const entries = /^([a-f0-9]{64})\n([a-f0-9]{64})\n$/.exec(
    record.contents.toString("utf8"),
  );
  if (!entries) throw new Error("Invalid managed Nginx update journal");
  const [, previous, candidate] = entries;
  const current = await readPrivateFile(path, 0o640, gid);
  const backup = await readPrivateFile(managedIngressBackup(path), 0o640, gid);
  if (ingressDigest(backup.contents) !== previous)
    throw new Error("Invalid managed Nginx update backup or journal");
  const actual = ingressDigest(current.contents);
  if (actual === candidate)
    await writeAtomic(path, backup.contents, 0o640, undefined, backup.info);
  else if (actual !== previous)
    throw new Error("Managed Nginx config changed after the update began");
  // The boot guard runs before the listener. Finish after the guard exits.
  if (activate) {
    await activate();
    const restored = await readPrivateFile(path, 0o640, gid);
    if (ingressDigest(restored.contents) !== previous)
      throw new Error("Managed Nginx config changed during recovery");
    await rm(`${path}.update-candidate`, { force: true });
    await forgetPending(path);
  }
  return true;
}

// Callers reconcile setup and migration journals under the host mutation lock.
export async function migrateManagedIngress({
  path,
  gid,
  ingress,
  validate,
  reload,
  verify,
  restore,
}) {
  if (await managedIngressPending(path))
    throw new Error("Managed Nginx update recovery is pending");
  if (!ingress) return { status: "manual-merge" };
  const previous = await readPrivateFile(path, 0o640, gid, true).catch(
    () => null,
  );
  if (!previous) return { status: "manual-merge" };
  const plan = planManagedIngressMigration(previous.contents, ingress);
  if (plan.status !== "migrated") return plan;
  const candidatePath = `${path}.update-candidate`;
  const previousDigest = ingressDigest(previous.contents);
  const journal = `${previousDigest}\n${ingressDigest(plan.contents)}\n`;
  let published = false;
  const recovery = { path, gid, activate: restore };
  try {
    await writeAtomic(
      managedIngressBackup(path),
      previous.contents,
      0o640,
      undefined,
      previous.info,
    );
    await writeAtomic(
      candidatePath,
      plan.contents,
      0o640,
      undefined,
      previous.info,
    );
    await validate(candidatePath);
    const current = await readPrivateFile(path, 0o640, gid, true).catch(
      () => null,
    );
    if (
      !current ||
      current.info.ino !== previous.info.ino ||
      current.info.ctimeMs !== previous.info.ctimeMs ||
      ingressDigest(current.contents) !== previousDigest
    )
      return { status: "manual-merge" };
    await writeAtomic(journalPath(path), journal, 0o600);
    await rename(candidatePath, path);
    published = true;
    await syncDirectory(dirname(path));
    await reload();
    await verify(plan);
    await forgetPending(path);
    return { status: "migrated", mode: plan.mode };
  } catch (error) {
    try {
      if (published && !(await managedIngressPending(path))) {
        // Commit unlinked the journal, but syncing the directory failed.
        await writeAtomic(journalPath(path), journal, 0o600);
      }
      await recoverManagedIngress(recovery);
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        "Managed Nginx update and restoration failed",
        { cause: rollbackError },
      );
    }
    throw error;
  } finally {
    await rm(candidatePath, { force: true }).catch(() => {});
  }
}
