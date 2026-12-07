import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  acquireMutationLock,
  acquireMutationLockOnHandle,
} from "./mutation-lock.mjs";

const context = new AsyncLocalStorage();
// flock operates on the shared open file description: close, never LOCK_UN,
// so descendants still holding fd 3 retain protection after parent death.
export async function acquireInheritedMutationLockForPath(
  path,
  { directory = false, shared = false, allowGroupWrite = false } = {},
) {
  const handle = await open(
    path,
    (directory
      ? constants.O_RDONLY | constants.O_DIRECTORY
      : constants.O_RDWR | constants.O_CREAT) |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK,
    0o660,
  );
  try {
    const info = await handle.stat();
    if (
      directory
        ? !info.isDirectory() || info.mode & (allowGroupWrite ? 0o002 : 0o022)
        : !info.isFile() || info.nlink !== 1 || info.mode & 0o002
    )
      throw new Error("Invalid mutation lock inode");
  } catch (error) {
    await handle.close();
    throw error;
  }
  return acquireMutationLockOnHandle(handle, { shared });
}

export const acquireInheritedMutationLock = acquireMutationLock;
export function withInheritedMutationLock(lock, action) {
  return context.run(lock?.fd, action);
}
export function inheritedMutationStdio(streams) {
  const fd = context.getStore();
  return fd === undefined ? streams : [...streams, fd];
}
