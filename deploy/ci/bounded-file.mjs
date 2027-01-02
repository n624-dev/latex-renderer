import { constants } from "node:fs";
import { open } from "node:fs/promises";

export async function readBoundedFile(path, limit) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size <= 0 ||
      info.size > limit
    )
      throw new Error("Invalid runner file");
    const buffer = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(
        buffer,
        offset,
        buffer.length - offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new Error("Runner file size changed");
    return buffer.subarray(0, offset);
  } finally {
    await file.close();
  }
}
