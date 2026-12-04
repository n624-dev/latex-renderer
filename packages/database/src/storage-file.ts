import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { resolve } from "node:path";

// Pin each directory with an fd and open its child without following links.
// lstat/realpath followed by a pathname open alone would leave a parent-swap
// race. This requires Linux /proc/self/fd; if unavailable it
// fails closed instead of falling back to a symlink-following pathname open.
export async function openStorageFile(root: string, key: string) {
  const parts = key.split("/");
  if (
    resolve(root) !== root ||
    parts.some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Backup file path is invalid");
  const directories = [];
  try {
    const flags =
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY;
    let directory = await open(root, flags);
    directories.push(directory);
    if ((await realpath(`/proc/self/fd/${directory.fd}`)) !== root)
      throw new Error("Backup root must not contain symbolic links");
    for (const part of parts.slice(0, -1)) {
      directory = await open(`/proc/self/fd/${directory.fd}/${part}`, flags);
      directories.push(directory);
    }
    const file = await open(
      `/proc/self/fd/${directory.fd}/${parts[parts.length - 1]}`,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1)
        throw new Error("Backup input must be a single-link regular file");
      return file;
    } catch (error) {
      await file.close();
      throw error;
    }
  } finally {
    for (const directory of directories.reverse()) await directory.close();
  }
}

export class StorageFileMismatchError extends Error {}

export async function verifyStorageFile(
  root: string,
  key: string,
  expected: { size: number; sha256: string },
  label: string,
  onChunk?: (chunk: Buffer) => void,
): Promise<void> {
  const handle = await openStorageFile(root, key);
  try {
    const before = await handle.stat();
    const hash = createHash("sha256");
    if (before.size === expected.size && before.size > 0) {
      const contents = handle.createReadStream({
        autoClose: false,
        start: 0,
        end: before.size - 1,
      });
      for await (const chunk of contents as AsyncIterable<Buffer>) {
        hash.update(chunk);
        onChunk?.(chunk);
      }
    }
    const after = await handle.stat();
    if (
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs ||
      after.nlink !== 1
    )
      throw new Error(`${label} file is invalid: ${key}`);
    if (before.size !== expected.size)
      throw new StorageFileMismatchError(`${label} file size is invalid`);
    if (hash.digest("hex") !== expected.sha256)
      throw new StorageFileMismatchError(`${label} file is invalid: ${key}`);
  } finally {
    await handle.close();
  }
}
