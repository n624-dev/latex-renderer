import { statfs } from "node:fs/promises";

export async function readFreeFilesystemBytes(path, readStatfs = statfs) {
  const { bavail, bsize } = await readStatfs(path, { bigint: true });
  return bavail * bsize;
}
