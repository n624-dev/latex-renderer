import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";

export const buildReceiptName = ".host-build-source.json";

export async function buildFileDigest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function buildTreeDigest(root) {
  const hash = createHash("sha256");
  const device = (await lstat(root)).dev;
  let count = 0;
  async function walk(path, relative, depth) {
    const info = await lstat(path);
    if (++count > 200_000 || depth > 128 || info.dev !== device)
      throw new Error("Build tree exceeds its bounds");
    const add = (...fields) =>
      hash.update(`${JSON.stringify([relative, ...fields])}\n`);
    if (info.isDirectory()) {
      add("directory");
      for (const name of (await readdir(path)).sort()) {
        if (
          !relative &&
          [buildReceiptName, ".host-prepare-source-complete"].includes(name)
        )
          continue;
        await walk(
          join(path, name),
          relative ? `${relative}/${name}` : name,
          depth + 1,
        );
      }
    } else if (info.isSymbolicLink()) add("link", await readlink(path));
    else if (info.isFile())
      add("file", Boolean(info.mode & 0o111), await buildFileDigest(path));
    else throw new Error("Build tree contains a special entry");
  }
  await walk(root, "", 0);
  return hash.digest("hex");
}
