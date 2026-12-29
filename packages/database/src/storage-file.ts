import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, type FileHandle } from "node:fs/promises";
import { resolve } from "node:path";

function validStoragePathPart(part: string) {
  return part !== "" && part !== "." && part !== ".." && !part.includes("/");
}

export async function openStorageFile(root: string, key: string) {
  const parts = key.split("/");
  const filename = parts.pop() ?? "";
  if (!validStoragePathPart(filename))
    throw new Error("Backup file path is invalid");
  const directory = await openStorageDirectory(root, parts);
  try {
    return await openDirectoryFile(directory, filename);
  } finally {
    await directory.close();
  }
}

// Pin each directory with an fd and open its child without following links.
// lstat/realpath followed by a pathname open alone would leave a parent-swap
// race. This requires Linux /proc/self/fd; if unavailable it
// fails closed instead of falling back to a symlink-following pathname open.
export async function openStorageDirectory(
  root: string,
  parts: readonly string[],
  visit?: (directory: FileHandle, depth: number) => Promise<void>,
): Promise<FileHandle> {
  if (resolve(root) !== root || !parts.every(validStoragePathPart))
    throw new Error("Backup file path is invalid");
  const flags =
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY;
  let directory = await open(root, flags);
  try {
    if ((await realpath(`/proc/self/fd/${directory.fd}`)) !== root)
      throw new Error("Backup root must not contain symbolic links");
    if (visit) await visit(directory, 0);
    for (const [index, part] of parts.entries()) {
      const parent = directory;
      directory = await open(`/proc/self/fd/${parent.fd}/${part}`, flags);
      await parent.close();
      if (visit) await visit(directory, index + 1);
    }
    return directory;
  } catch (error) {
    await directory.close();
    throw error;
  }
}

export async function openDirectoryFile(
  directory: FileHandle,
  filename: string,
) {
  if (!validStoragePathPart(filename))
    throw new Error("Backup file path is invalid");
  const file = await open(
    `/proc/self/fd/${directory.fd}/${filename}`,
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
}

export async function withStorageDirectory<T>(
  root: string,
  parts: readonly string[],
  use: (openFile: (filename: string) => Promise<FileHandle>) => Promise<T>,
): Promise<T> {
  const relativePath = parts.join("/") || ".";
  const identities: { dev: bigint; ino: bigint }[] = [];
  const directory = await openStorageDirectory(root, parts, async (handle) => {
    const { dev, ino } = await handle.stat({ bigint: true });
    identities.push({ dev, ino });
  }).catch((cause: unknown) => {
    throw new Error(
      `Could not open storage directory ${relativePath}: ${String(cause)}`,
      { cause },
    );
  });

  try {
    const result = await use((filename) =>
      openDirectoryFile(directory, filename),
    );
    try {
      const current = await openStorageDirectory(
        root,
        parts,
        async (handle, depth) => {
          const { dev, ino } = await handle.stat({ bigint: true });
          const expected = identities[depth];
          if (dev !== expected?.dev || ino !== expected.ino)
            throw new Error(
              `Directory identity differs at ${parts.slice(0, depth).join("/") || "."}`,
            );
        },
      );
      await current.close();
    } catch (cause) {
      throw new Error(
        `Storage directory changed during backup: ${relativePath}: ${String(cause)}`,
        { cause },
      );
    }
    return result;
  } finally {
    await directory.close();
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
