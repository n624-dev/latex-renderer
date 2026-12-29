import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { requestSignal } from "@latex-renderer/database";
import { AppError } from "@latex-renderer/shared";
import {
  sourceZipChunks,
  type SourceZipFile,
} from "@latex-renderer/shared/source-zip-node";
import {
  validateSourceFilePath,
  type ZipLimits,
} from "@latex-renderer/zip-validation";

export type SourceZipLimits = ZipLimits & { maxArchiveBytes: number };

export async function sha256File(
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, {
    signal: requestSignal(signal),
  }) as AsyncIterable<Buffer>)
    hash.update(chunk);
  return hash.digest("hex");
}

export async function zipFiles(
  files: readonly SourceZipFile[],
  limits: SourceZipLimits,
): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of checkedZipChunks(files, limits)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** Build a revision ZIP on disk, bounded by configured archive limits. */
export async function writeZipFiles(
  files: readonly SourceZipFile[],
  destination: string,
  limits: SourceZipLimits,
  signal?: AbortSignal,
): Promise<void> {
  const handle = await open(destination, "wx", 0o660);
  try {
    await pipeline(
      Readable.from(checkedZipChunks(files, limits, signal)),
      handle.createWriteStream(),
      { signal },
    );
  } catch (error) {
    await rm(destination, { force: true });
    throw error;
  } finally {
    await handle.close();
  }
}

function archiveTooLarge(maximum: number): AppError {
  return new AppError(
    "SOURCE_ARCHIVE_SIZE",
    `Source archive exceeds the configured ${maximum}-byte upload limit`,
    422,
  );
}

export function boundedArchiveStream(maximum: number) {
  let totalBytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      totalBytes += chunk.byteLength;
      if (totalBytes > maximum) {
        callback(archiveTooLarge(maximum));
        return;
      }
      callback(null, chunk);
    },
  });
}

function checkedZipChunks(
  files: readonly SourceZipFile[],
  limits: SourceZipLimits,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  if (files.length > Math.min(limits.maxFiles, limits.maxEntries))
    throw new AppError(
      "ZIP_TOO_MANY_FILES",
      "Source archive exceeds the configured entry count",
      422,
    );
  let totalBytes = 0;
  for (const file of files) {
    const size = file.bytes?.byteLength ?? file.size ?? -1;
    if (!Number.isSafeInteger(size) || size < 0)
      throw new AppError(
        "SOURCE_FILE_SIZE",
        "Source file size is invalid",
        422,
      );
    if (size > limits.maxFileBytes)
      throw new AppError(
        "ZIP_FILE_TOO_LARGE",
        "Source file exceeds limit",
        422,
      );
    totalBytes += size;
    if (totalBytes > limits.maxExtractedBytes)
      throw new AppError("ZIP_BOMB", "Source content exceeds limit", 422);
  }
  return sourceZipChunks(
    files,
    limits.maxArchiveBytes,
    () => archiveTooLarge(limits.maxArchiveBytes),
    signal,
  );
}

export async function readDirectoryFiles(
  root: string,
  relative: string,
  state: {
    files: number;
    bytes: number;
    maxFiles: number;
    maxBytes: number;
    maxFileBytes: number;
  },
): Promise<Array<{ path: string; absolutePath: string; size: number }>> {
  const directory = join(root, ...relative.split("/").filter(Boolean)),
    entries = await readdir(directory, { withFileTypes: true }),
    files: Array<{ path: string; absolutePath: string; size: number }> = [];
  for (const entry of entries) {
    const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory())
      files.push(...(await readDirectoryFiles(root, path, state)));
    else if (entry.isFile()) {
      const absolutePath = join(root, ...path.split("/")),
        metadata = await stat(absolutePath);
      if (!metadata.isFile())
        throw new AppError(
          "SOURCE_FILE_TYPE",
          "Source contains an unsupported file type",
          422,
        );
      if (!Number.isSafeInteger(metadata.size) || metadata.size < 0)
        throw new AppError(
          "SOURCE_FILE_SIZE",
          "Source file size is invalid",
          422,
        );
      state.files += 1;
      if (state.files > state.maxFiles)
        throw new AppError(
          "ZIP_TOO_MANY_FILES",
          "Source file count exceeds limit",
          422,
        );
      if (metadata.size > state.maxFileBytes)
        throw new AppError(
          "ZIP_FILE_TOO_LARGE",
          "Source file exceeds limit",
          422,
        );
      state.bytes += metadata.size;
      if (state.bytes > state.maxBytes)
        throw new AppError("ZIP_BOMB", "Source content exceeds limit", 422);
      files.push({
        path: validateSourceFilePath(path),
        absolutePath,
        size: metadata.size,
      });
    } else
      throw new AppError(
        "SOURCE_FILE_TYPE",
        "Source contains an unsupported file type",
        422,
      );
  }
  return files;
}
