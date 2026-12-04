import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { isMainModule } from "./is-main-module.mjs";

export const managedIngressPath = "/etc/latex-renderer/ingress-nginx.conf";
export const managedIngressBackup = (path) => `${path}.pre-update`;
export const managedIngressJournalPath = (path) => `${path}.update-pending`;

export async function readManagedIngressFile(path, mode, gid, optional = false) {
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

export async function managedIngressPending(path = managedIngressPath) {
  return lstat(managedIngressJournalPath(path)).then(
    () => true,
    (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
}

export function ingressDigest(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

export async function readManagedIngressJournal(path) {
  if (!(await managedIngressPending(path))) return null;
  const record = await readManagedIngressFile(
    managedIngressJournalPath(path),
    0o600,
  );
  const entries = /^([a-f0-9]{64})\n([a-f0-9]{64})\n$/.exec(
    record.contents.toString("utf8"),
  );
  if (!entries) throw new Error("Invalid managed Nginx update journal");
  const [, previous, candidate] = entries;
  return { previous, candidate };
}

// With a pending transaction, only the predecessor is safe to start.
// The candidate is committed by the migration after its live HTTPS checks.
export async function assertManagedIngressRestored(path = managedIngressPath) {
  const record = await readManagedIngressJournal(path);
  if (!record) return;
  const current = await readManagedIngressFile(path, 0o640);
  if (ingressDigest(current.contents) !== record.previous)
    throw new Error("Managed Nginx config does not match the predecessor");
}

if (isMainModule(import.meta.url)) {
  try {
    await assertManagedIngressRestored();
  } catch (error) {
    console.error(`Cannot start managed ingress: ${error.message}`);
    process.exitCode = 1;
  }
}
