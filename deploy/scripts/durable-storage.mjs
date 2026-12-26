import { constants } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { DurableFileBatch } from "./durable-file-batch.mjs";

async function syncPath(path, flags) {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | flags,
  );
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export function syncFile(path) {
  return syncPath(path, constants.O_NONBLOCK);
}

let directorySyncWarned = false;

export async function syncDirectory(path) {
  try {
    await syncPath(path, constants.O_DIRECTORY);
  } catch (error) {
    // The filesystem has no directory sync, so there is nothing to retry.
    // Every other error means the entries may be lost and must be reported.
    if (
      error?.syscall !== "fsync" ||
      !["EINVAL", "ENOTSUP"].includes(error.code)
    )
      throw error;
    if (directorySyncWarned) return;
    directorySyncWarned = true;
    console.warn(
      JSON.stringify({
        event: "storage.directory_sync_unsupported",
        path,
        code: error.code,
      }),
    );
  }
}

export async function writeAtomic(
  path,
  content,
  mode = 0o640,
  onRename,
  owner,
  beforeRename,
) {
  const temporary = `${path}.part-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const handle = await open(temporary, "wx", mode);
    try {
      await handle.writeFile(content);
      if (owner) await handle.chown(owner.uid, owner.gid);
      await handle.chmod(mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (beforeRename) await beforeRename();
    await rename(temporary, path);
    onRename?.();
    await syncDirectory(dirname(path));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

function directoriesTo(parent, root) {
  const boundary = resolve(root);
  const path = relative(boundary, parent);
  if (isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`))
    throw new Error("Publication is outside its storage root");
  const directories = [];
  for (let current = resolve(parent); ; current = dirname(current)) {
    directories.push(current);
    if (current === boundary) return directories;
  }
}

export async function syncPublishedAncestors(path, root) {
  for (const directory of directoriesTo(dirname(path), root))
    await syncDirectory(directory);
}

export async function syncRemovedAncestors(path, root) {
  const boundary = resolve(root);
  for (const directory of directoriesTo(dirname(path), boundary)) {
    try {
      await syncDirectory(directory);
    } catch (error) {
      // If an intermediate directory is already gone, persist its absence
      // in the next existing ancestor. The provisioned root must be present.
      if (directory === boundary || error?.code !== "ENOENT") throw error;
    }
  }
}

// The caller supplies the validated artifact set, including any separately
// validated private checkpoint files. No discovery or hashing is needed.
export async function syncArtifactTree(root, files) {
  const dirs = new Set([resolve(root)]);
  const pending = new DurableFileBatch();
  try {
    for (const file of files) {
      const path = resolve(root, file);
      for (const directory of directoriesTo(dirname(path), root))
        dirs.add(directory);
      await pending.add(
        await open(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        ),
      );
    }
    await pending.flush();
    // Descendants precede ancestors. Absolute descendant paths are longer.
    for (const dir of [...dirs].sort((a, b) => b.length - a.length))
      await syncDirectory(dir);
  } catch (error) {
    await pending.discard();
    throw error;
  }
}
