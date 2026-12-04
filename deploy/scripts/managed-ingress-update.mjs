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

async function readPrivateFile(path, mode, optional = false) {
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
    if (length !== info.size)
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

// A durable journal precedes publication of the candidate. Recovery only
// replaces bytes that this transaction published. It leaves subsequent
// operator edits alone, even if they kept the setup generator comment.
export async function recoverManagedIngress(
  path = managedIngressPath,
  reload = undefined,
) {
  const journal = await lstat(journalPath(path)).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!journal) return false;
  const record = await readPrivateFile(journalPath(path), 0o600);
  const [previous, candidate] = record.contents
    .toString("utf8")
    .trimEnd()
    .split("\n");
  const current = await readPrivateFile(path, 0o640);
  const backup = await readPrivateFile(managedIngressBackup(path), 0o640);
  if (
    !/^[a-f0-9]{64}$/.test(candidate) ||
    ingressDigest(backup.contents) !== previous
  )
    throw new Error("Invalid managed Nginx update backup or journal");
  const actual = ingressDigest(current.contents);
  if (actual === candidate)
    await writeAtomic(path, backup.contents, 0o640, undefined, backup.info);
  else if (actual !== previous)
    throw new Error("Managed Nginx config changed after the update began");
  await reload?.();
  await forgetPending(path);
  return true;
}

// Deployments already serialize with server setup under the host mutation
// lock. Boot recovery runs before the ingress starts and needs no reload.
export async function migrateManagedIngress({
  path,
  validate,
  reload,
  verify,
}) {
  await recoverManagedIngress(path, reload);
  const previous = await readPrivateFile(path, 0o640, true);
  if (!previous) return null;
  const contents = previous.contents.toString("utf8");
  const plan = planManagedIngressMigration(contents);
  if (!plan || plan.contents === contents) return null;
  const candidatePath = `${path}.update-candidate`;
  const previousDigest = ingressDigest(previous.contents);
  const journal = `${previousDigest}\n${ingressDigest(plan.contents)}\n`;
  let published = false;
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
    await writeAtomic(journalPath(path), journal, 0o600);
    const current = await readPrivateFile(path, 0o640, true);
    if (
      !current ||
      current.info.ino !== previous.info.ino ||
      current.info.ctimeMs !== previous.info.ctimeMs ||
      ingressDigest(current.contents) !== previousDigest
    )
      throw new Error("Managed Nginx config changed during validation");
    await rename(candidatePath, path);
    published = true;
    await syncDirectory(dirname(path));
    await reload();
    await verify(plan);
    await forgetPending(path);
    return plan.mode;
  } catch (error) {
    try {
      if (published) {
        if (!(await recoverManagedIngress(path, reload))) {
          // Commit unlinked the journal, but syncing the directory failed.
          await writeAtomic(journalPath(path), journal, 0o600);
          await recoverManagedIngress(path, reload);
        }
      } else {
        const current = await readPrivateFile(path, 0o640, true);
        if (current && ingressDigest(current.contents) === previousDigest)
          await reload();
        await forgetPending(path);
      }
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
