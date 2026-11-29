import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import {
  lstat,
  mkdtemp,
  open,
  readdir,
  rm,
  rmdir,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";

const prefix = ".pending-backup-";
const stagingName = /^\.pending-backup-[a-zA-Z0-9]{6}$/;
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY;
const stagingFlags = directoryFlags | constants.O_NOFOLLOW;
export const encryptedCandidate = "encrypted.age";

function lock(handle, wait) {
  // The kernel lock stays with the open file description after flock exits.
  const result = spawnSync(
    "/usr/bin/flock",
    [
      "--conflict-exit-code",
      "75",
      ...(wait ? ["--timeout", "30"] : ["--nonblock"]),
      "3",
    ],
    { stdio: ["ignore", "ignore", "inherit", handle.fd] },
  );
  if (result.status === 0) return true;
  if (!wait && result.status === 75) return false;
  throw new Error("Could not lock backup staging directory", {
    cause: result.error,
  });
}

export async function openBackupStaging(destination) {
  const directory = await open(destination, directoryFlags);
  try {
    // Register the staging directory and its lock before a concurrent sweep can see it.
    lock(directory, true);
    const path = await mkdtemp(join(destination, prefix));
    let handle;
    try {
      handle = await open(path, stagingFlags);
      lock(handle, true);
      return { path, handle };
    } catch (error) {
      await handle?.close();
      await rmdir(path);
      throw error;
    }
  } finally {
    await directory.close();
  }
}

export async function reclaimBackupStaging(destination) {
  let directory;
  try {
    directory = await open(destination, directoryFlags);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  try {
    lock(directory, true);
    const pinned = `/proc/self/fd/${directory.fd}`;
    for (const entry of await readdir(pinned, { withFileTypes: true })) {
      if (entry.isDirectory() && stagingName.test(entry.name))
        await reclaim(join(pinned, entry.name));
    }
  } finally {
    await directory.close();
  }
}

async function reclaim(path) {
  let handle;
  try {
    if (!isPrivateStaging(await lstat(path))) return;
    handle = await open(path, stagingFlags);
    const info = await handle.stat();
    if (!isPrivateStaging(info) || !lock(handle, false)) return;

    const pinned = `/proc/self/fd/${handle.fd}`;
    const files = await readdir(pinned);
    if (files.length !== 0) {
      if (files.length !== 1 || files[0] !== encryptedCandidate) return;
      const candidate = join(pinned, encryptedCandidate);
      const cipher = await lstat(candidate);
      if (!cipher.isFile() || cipher.uid !== info.uid) return;
      // If publication happened before the kill, this unlinks only the staged name.
      await unlink(candidate);
    }
    await rmdir(path);
  } catch (error) {
    // A concurrent backup can finish and remove its staging during the scan.
    if (error.code !== "ENOENT") throw error;
  } finally {
    await handle?.close();
  }
}

function isPrivateStaging(info) {
  // A staging directory can inherit setgid from a shared destination.
  return (
    info.isDirectory() &&
    info.uid === process.getuid() &&
    (info.mode & 0o5777) === 0o700
  );
}

export async function closeBackupStaging({ path, handle }) {
  try {
    await rm(path, { recursive: true, force: true });
  } finally {
    await handle.close();
  }
}
