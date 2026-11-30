import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { buffer } from "node:stream/consumers";
import yauzl from "yauzl";

export const sourceArchiveEntrypoint = "report/main.tex";

export const sourceArchiveFiles = [
  {
    path: "素材/𠮷.png",
    bytes: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRkQAAAAASUVORK5CYII=",
      "base64",
    ),
  },
  {
    path: sourceArchiveEntrypoint,
    // Cross multiple compression blocks with repeated, varying text.
    bytes: Buffer.from(
      Array.from(
        { length: 8192 },
        (_, index) => `% 日本語 ${index % 41} ${index % 13} ${index % 7}\n`,
      ).join(""),
    ),
  },
  { path: "report/notes.tex", bytes: Buffer.alloc(0) },
  { path: "report/Zebra.tex", bytes: Buffer.from("% Appendix\n") },
  { path: "素材/Ｑ.tex", bytes: Buffer.from("% Supplement\n") },
];

export const sourceArchiveBenchmarkFiles = [
  ...sourceArchiveFiles,
  {
    path: "素材/noise.dat",
    bytes: createHash("shake256", { outputLength: 256 * 1024 })
      .update("source-archive-benchmark-v1")
      .digest(),
  },
];

export const sourceArchiveBenchmarkSha256 =
  "746120c8afd7c53a3c7f301789d0e2a2429a780128ca5e91854e6d151ff5bf30";

/**
 * @typedef {{
 *   name: Buffer,
 *   utf8: boolean,
 *   dataDescriptor: boolean,
 *   compression: number,
 *   dosDate: number,
 *   dosTime: number,
 *   crc32: number,
 *   compressedSize: number,
 *   uncompressedSize: number,
 * }} SourceZipHeader
 * @typedef {{
 *   path: string,
 *   central: SourceZipHeader,
 *   local: SourceZipHeader,
 *   localOffset: number,
 *   unixMode: number,
 *   mtime: number,
 *   compressed: Buffer,
 * }} SourceZipEntry
 * @param {Buffer} bytes
 * @returns {Promise<SourceZipEntry[]>}
 */
export async function readSourceZipEntries(bytes) {
  const zip = await yauzl.fromBufferPromise(bytes, {
    lazyEntries: true,
    strictFileNames: true,
  });
  const entries = [];
  try {
    for await (const entry of zip.eachEntry()) {
      const local = await zip.readLocalFileHeaderPromise(entry);
      entries.push({
        path: entry.fileName,
        central: sourceZipHeader(entry, entry.fileNameRaw),
        local: sourceZipHeader(local, local.fileName),
        localOffset: entry.relativeOffsetOfLocalHeader,
        unixMode: entry.externalFileAttributes >>> 16,
        mtime: entry.getLastModDate({ timezone: "UTC" }).getTime(),
        compressed: await buffer(
          await zip.openReadStreamPromise(entry, { decodeFileData: false }),
        ),
      });
    }
    return entries;
  } finally {
    zip.close();
  }
}

/**
 * @param {{ generalPurposeBitFlag: number, compressionMethod: number, lastModFileDate: number, lastModFileTime: number, crc32: number, compressedSize: number, uncompressedSize: number }} header
 * @param {Buffer} name
 * @returns {SourceZipHeader}
 */
function sourceZipHeader(header, name) {
  return {
    name,
    utf8: (header.generalPurposeBitFlag & 0x0800) !== 0,
    dataDescriptor: (header.generalPurposeBitFlag & 0x0008) !== 0,
    compression: header.compressionMethod,
    dosDate: header.lastModFileDate,
    dosTime: header.lastModFileTime,
    crc32: header.crc32,
    compressedSize: header.compressedSize,
    uncompressedSize: header.uncompressedSize,
  };
}
