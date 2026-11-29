import { readFile } from "node:fs/promises";
import { buffer, text } from "node:stream/consumers";
import yauzl from "yauzl";

/** @param {string} path
 * @returns {Promise<Map<string, string>>}
 */
export async function readZipTextFiles(path) {
  return readZipFiles(await readFile(path), text);
}

/** @param {Buffer} bytes */
export function readZipBytes(bytes) {
  return readZipFiles(bytes, buffer);
}

/**
 * @template T
 * @param {Buffer} bytes
 * @param {(stream: import("node:stream").Readable) => Promise<T>} read
 * @returns {Promise<Map<string, T>>}
 */
async function readZipFiles(bytes, read) {
  const archive = await yauzl.fromBufferPromise(bytes, {
    lazyEntries: true,
    strictFileNames: true,
  });
  const files = new Map();
  try {
    for await (const entry of archive.eachEntry()) {
      files.set(
        entry.fileName,
        await read(await archive.openReadStreamPromise(entry)),
      );
    }
    return files;
  } finally {
    archive.close();
  }
}
