import { constants } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  realpath,
  rm,
  type FileHandle,
} from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import yauzl, { type Entry, type ZipFile } from "yauzl";
import { AppError } from "@latex-renderer/shared";
export {
  reclaimZipIntake,
  withZipIntake,
  zipExtractionFootprint,
  zipIntakeFootprint,
} from "./intake.js";
export {
  captureValidatedSourceTree,
  hashValidatedSourceFile,
  verifyValidatedSourceTree,
  type VerifiedSourceTree,
} from "./verified-tree.js";

const allowedExtensions = new Set([
  ".tex",
  ".sty",
  ".cls",
  ".bib",
  ".bst",
  ".csv",
  ".dat",
  ".txt",
  ".png",
  ".jpg",
  ".jpeg",
  ".pdf",
]);
const windowsReserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export interface ZipLimits {
  maxExtractedBytes: number;
  maxFileBytes: number;
  maxEntries: number;
  maxFiles: number;
  maxDepth: number;
  maxNameLength: number;
}

export interface ExtractResult {
  files: number;
  bytes: number;
  paths: readonly string[];
}

export function isZipLimitError(error: unknown): error is AppError {
  return (
    error instanceof AppError &&
    [
      "ZIP_TOO_MANY_ENTRIES",
      "ZIP_TOO_MANY_FILES",
      "ZIP_FILE_TOO_LARGE",
      "ZIP_BOMB",
    ].includes(error.code)
  );
}

export async function validateAndExtract(
  zipPath: string,
  destination: string,
  limits: ZipLimits,
  requestedEntrypoint = "main.tex",
): Promise<ExtractResult> {
  await mkdir(destination, { recursive: true, mode: 0o775 });
  await chmod(destination, 0o775);
  const root = await realpath(destination);
  // The meter and the post-write check below compare each entry with its
  // declared size and report ZIP_SIZE_MISMATCH themselves.
  const zip = await openZip(zipPath, { validateEntrySizes: false });
  const zipHandle = await open(zipPath, "r");
  const seen = new Set<string>();
  const canonicalNames = new Map<
    string,
    { path: string; directory: boolean }
  >();
  const paths: string[] = [];
  let entries = 0;
  let files = 0;
  let bytes = 0;
  const entrypoint =
    requestedEntrypoint === ""
      ? undefined
      : validateEntrypointPath(requestedEntrypoint, limits);
  let entrypointFound = false;
  let texFound = false;
  try {
    for (;;) {
      const entry = await nextEntry(zip);
      if (entry === null) break;
      entries += 1;
      if (entries > limits.maxEntries)
        throw new AppError(
          "ZIP_TOO_MANY_ENTRIES",
          "ZIP entry count exceeds limit",
          422,
        );
      await assertLocalHeader(zipHandle, entry);
      const normalized = normalizeEntry(entry.fileName, limits);
      const duplicateKey = normalized.normalize("NFC").toLowerCase();
      if (seen.has(duplicateKey))
        throw new AppError(
          "ZIP_DUPLICATE_PATH",
          "ZIP contains duplicate normalized paths",
          422,
        );
      seen.add(duplicateKey);
      // Compare every path component canonically, but keep the ZIP spelling on
      // disk so TeX references written in NFD still resolve byte-for-byte.
      const components = normalized.replace(/\/$/, "").split("/");
      for (let index = 1; index <= components.length; index += 1) {
        const original = components.slice(0, index).join("/");
        const key = original.normalize("NFC").toLowerCase();
        const prior = canonicalNames.get(key);
        const directory = index < components.length || normalized.endsWith("/");
        if (
          prior !== undefined &&
          (prior.path !== original || prior.directory !== directory)
        )
          throw new AppError(
            "ZIP_DUPLICATE_PATH",
            "ZIP contains duplicate normalized paths",
            422,
          );
        canonicalNames.set(key, { path: original, directory });
      }
      assertEntryType(entry, normalized);
      if (normalized.endsWith("/")) continue;
      files += 1;
      if (files > limits.maxFiles)
        throw new AppError(
          "ZIP_TOO_MANY_FILES",
          "ZIP file count exceeds limit",
          422,
        );
      if (entry.uncompressedSize > limits.maxFileBytes)
        throw new AppError(
          "ZIP_FILE_TOO_LARGE",
          "ZIP entry exceeds per-file limit",
          422,
        );
      if (
        entry.uncompressedSize > 0 &&
        entry.compressedSize > 0 &&
        entry.uncompressedSize / entry.compressedSize > 10_000
      ) {
        throw new AppError(
          "ZIP_SUSPICIOUS_RATIO",
          "ZIP compression ratio is unsafe",
          422,
        );
      }
      const extension = extname(normalized).toLowerCase();
      if (!allowedExtensions.has(extension))
        throw new AppError(
          "ZIP_EXTENSION_REJECTED",
          `Extension is not allowed: ${extension}`,
          422,
        );
      if (normalized === entrypoint) entrypointFound = true;
      if (extension === ".tex") texFound = true;
      const target = resolve(root, normalized);
      if (!target.startsWith(`${root}${sep}`))
        throw new AppError("ZIP_SLIP", "ZIP path escapes extraction root", 422);
      await mkdir(dirname(target), { recursive: true, mode: 0o775 });
      await chmod(dirname(target), 0o775);
      const parent = await realpath(dirname(target));
      if (parent !== root && !parent.startsWith(`${root}${sep}`))
        throw new AppError(
          "ZIP_SYMLINK_ESCAPE",
          "ZIP parent escapes extraction root",
          422,
        );
      let fileBytes = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          fileBytes += chunk.length;
          bytes += chunk.length;
          if (fileBytes > entry.uncompressedSize)
            callback(
              new AppError(
                "ZIP_SIZE_MISMATCH",
                "ZIP entry size does not match header",
                422,
              ),
            );
          else if (
            fileBytes > limits.maxFileBytes ||
            bytes > limits.maxExtractedBytes
          ) {
            callback(
              new AppError("ZIP_BOMB", "Extracted data exceeds limit", 422),
            );
          } else callback(null, chunk);
        },
      });
      await writeEntry(zip, entry, target, {
        mode: 0o644,
        exactMode: true,
        through: meter,
      });
      if (fileBytes !== entry.uncompressedSize)
        throw new AppError(
          "ZIP_SIZE_MISMATCH",
          "ZIP entry size does not match header",
          422,
        );
      paths.push(normalized);
    }
    if (entrypoint !== undefined && !entrypointFound)
      throw new AppError(
        "ENTRYPOINT_MISSING",
        `ZIP does not contain the requested entrypoint: ${entrypoint}`,
        422,
      );
    if (entrypoint === undefined && !texFound)
      throw new AppError(
        "TEX_ENTRYPOINT_MISSING",
        "ZIP must contain at least one .tex file",
        422,
      );
    return { files, bytes, paths };
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  } finally {
    zip.close();
    await zipHandle.close();
  }
}

type SourceArchive =
  string | { file: FileHandle; size: number; signal: AbortSignal };

/** Read the central directory of an already validated immutable Source. */
export async function listValidatedSourceFiles(
  archive: SourceArchive,
  limits: ZipLimits,
): Promise<{ path: string; size: number }[]> {
  const zip =
    typeof archive === "string"
      ? await openZip(archive)
      : await openZipReader(archive.file, archive.size);
  const files: { path: string; size: number }[] = [];
  try {
    for (let count = 0; ; count++) {
      if (typeof archive !== "string") archive.signal.throwIfAborted();
      const entry = await nextEntry(zip);
      if (entry === null) return files;
      if (count >= limits.maxEntries)
        throw new AppError(
          "ZIP_TOO_MANY_ENTRIES",
          "ZIP entry count exceeds limit",
          422,
        );
      const path = normalizeEntry(entry.fileName, limits);
      assertEntryType(entry, path);
      if (path.endsWith("/")) continue;
      if (
        files.length >= limits.maxFiles ||
        entry.uncompressedSize > limits.maxFileBytes
      )
        throw new AppError(
          "INVALID_SOURCE_ARCHIVE",
          "Source archive exceeds file limits",
          422,
        );
      files.push({ path, size: entry.uncompressedSize });
    }
  } finally {
    zip.close();
  }
}

/** Read a bounded single file from an already validated immutable Source. */
export async function readValidatedSourceFile(
  archivePath: string,
  sourcePath: string,
  limits: ZipLimits,
): Promise<Buffer> {
  return withValidatedSourceFile(
    archivePath,
    sourcePath,
    limits,
    async (stream, size) => {
      const result = Buffer.alloc(size);
      let offset = 0;
      for await (const chunk of stream) {
        const bytes = chunk as Buffer;
        if (bytes.length > result.length - offset)
          throw new AppError(
            "ZIP_SIZE_MISMATCH",
            "Source file size differs from its archive",
            422,
          );
        bytes.copy(result, offset);
        offset += bytes.length;
      }
      if (offset !== result.length)
        throw new AppError(
          "ZIP_SIZE_MISMATCH",
          "Source file size differs from its archive",
          422,
        );
      return result;
    },
  );
}

export async function withValidatedSourceFile<T>(
  archivePath: string,
  sourcePath: string,
  limits: ZipLimits,
  read: (stream: Readable, size: number) => Promise<T>,
): Promise<T> {
  const entry = await openValidatedSourceEntry(archivePath, sourcePath, limits);
  try {
    const stream = await entry.openStream();
    try {
      return await read(stream, entry.size);
    } finally {
      stream.destroy();
    }
  } finally {
    entry.close();
  }
}

/** Read an entry from the same open archive descriptor that was hash-verified. */
export async function openValidatedSourceEntry(
  archive: SourceArchive,
  sourcePath: string,
  limits: ZipLimits,
): Promise<{
  size: number;
  openStream: () => Promise<Readable>;
  close: () => void;
}> {
  const path = validateSourceFilePath(sourcePath, limits);
  const verified = typeof archive !== "string";
  const zip = verified
    ? await openZipReader(archive.file, archive.size)
    : await openZip(archive);
  try {
    for (let count = 0; count < limits.maxEntries; count++) {
      if (verified) archive.signal.throwIfAborted();
      const entry = await nextEntry(zip);
      if (entry === null) break;
      if (normalizeEntry(entry.fileName, limits) !== path) continue;
      assertEntryType(entry, path);
      if (entry.uncompressedSize > limits.maxFileBytes)
        throw new AppError(
          "ZIP_FILE_TOO_LARGE",
          "Source file exceeds the file limit",
          422,
        );
      if (verified) await assertLocalHeader(archive.file, entry);
      return {
        size: entry.uncompressedSize,
        openStream: () => openEntry(zip, entry),
        close: () => zip.close(),
      };
    }
    throw new AppError(
      "SOURCE_FILE_NOT_FOUND",
      "Source file does not exist",
      404,
    );
  } catch (error) {
    zip.close();
    throw error;
  }
}

/** Copy selected files in one archive scan into a fresh worker-owned tree. */
export async function extractValidatedSourceFiles(
  archivePath: string,
  destination: string,
  selections: readonly { path: string; sourcePath: string }[],
  limits: ZipLimits,
): Promise<number> {
  const root = await realpath(destination),
    paths = new Map<string, string[]>();
  for (const selection of selections) {
    const sourcePath = validateSourceFilePath(selection.sourcePath, limits),
      path = validateSourceFilePath(selection.path, limits);
    const files = paths.get(sourcePath) ?? [];
    files.push(resolve(root, path));
    paths.set(sourcePath, files);
  }
  let bytes = 0;
  const zip = await openZip(archivePath);
  try {
    for (let count = 0; paths.size > 0 && count < limits.maxEntries; count++) {
      const entry = await nextEntry(zip);
      if (entry === null) break;
      const name = normalizeEntry(entry.fileName, limits);
      const targets = paths.get(name);
      if (targets === undefined) continue;
      assertEntryType(entry, name);
      if (entry.uncompressedSize > limits.maxFileBytes)
        throw new AppError(
          "ZIP_FILE_TOO_LARGE",
          "Source file exceeds the file limit",
          422,
        );
      bytes += entry.uncompressedSize * targets.length;
      if (bytes > limits.maxExtractedBytes)
        throw new AppError(
          "ZIP_TOO_LARGE",
          "Draft exceeds the extracted size limit",
          422,
        );
      const [first, ...aliases] = targets;
      if (first === undefined) throw new Error("Draft file has no output path");
      await mkdir(dirname(first), { recursive: true, mode: 0o770 });
      await writeEntry(zip, entry, first, { mode: 0o660 });
      if ((await lstat(first)).size !== entry.uncompressedSize)
        throw new AppError(
          "ZIP_SIZE_MISMATCH",
          "Source file size differs from its archive",
          422,
        );
      for (const alias of aliases) {
        await mkdir(dirname(alias), { recursive: true, mode: 0o770 });
        await link(first, alias);
      }
      paths.delete(name);
    }
    if (paths.size !== 0)
      throw new AppError(
        "SOURCE_FILE_NOT_FOUND",
        "A file is missing from the Draft Source",
        422,
      );
    return bytes;
  } finally {
    zip.close();
  }
}

export function validateEntrypointPath(
  value: string,
  limits: Pick<ZipLimits, "maxDepth" | "maxNameLength"> = {
    maxDepth: 10,
    maxNameLength: 200,
  },
): string {
  if (value.endsWith("/") || value.includes("\\"))
    throw new AppError(
      "INVALID_ENTRYPOINT",
      "Entrypoint must be a relative POSIX .tex path",
      422,
    );
  const normalized = normalizeEntry(value, {
    ...limits,
    maxExtractedBytes: 1,
    maxFileBytes: 1,
    maxEntries: 1,
    maxFiles: 1,
  });
  if (extname(normalized).toLowerCase() !== ".tex")
    throw new AppError(
      "INVALID_ENTRYPOINT",
      "Entrypoint must end in .tex",
      422,
    );
  return normalized;
}

export function validateSourceFilePath(
  value: string,
  limits: Pick<ZipLimits, "maxDepth" | "maxNameLength"> = {
    maxDepth: 10,
    maxNameLength: 200,
  },
): string {
  if (value.endsWith("/"))
    throw new AppError(
      "INVALID_SOURCE_PATH",
      "Source path must name a file",
      422,
    );
  const normalized = normalizeEntry(value, {
    ...limits,
    maxExtractedBytes: 1,
    maxFileBytes: 1,
    maxEntries: 1,
    maxFiles: 1,
  });
  const extension = extname(normalized).toLowerCase();
  if (!allowedExtensions.has(extension))
    throw new AppError(
      "ZIP_EXTENSION_REJECTED",
      `Extension is not allowed: ${extension}`,
      422,
    );
  return normalized;
}

async function assertLocalHeader(
  handle: Awaited<ReturnType<typeof open>>,
  entry: Entry,
): Promise<void> {
  const fixed = Buffer.alloc(30);
  const fixedRead = await handle.read(
    fixed,
    0,
    fixed.length,
    entry.relativeOffsetOfLocalHeader,
  );
  if (
    fixedRead.bytesRead !== fixed.length ||
    fixed.readUInt32LE(0) !== 0x04034b50
  ) {
    throw new AppError(
      "ZIP_LOCAL_HEADER_INVALID",
      "ZIP local header is invalid",
      422,
    );
  }
  const flags = fixed.readUInt16LE(6);
  const method = fixed.readUInt16LE(8);
  const nameLength = fixed.readUInt16LE(26);
  const extraLength = fixed.readUInt16LE(28);
  if (
    flags !== entry.generalPurposeBitFlag ||
    method !== entry.compressionMethod ||
    nameLength > 4096 ||
    extraLength > 65_535
  ) {
    throw new AppError(
      "ZIP_HEADER_MISMATCH",
      "ZIP central and local headers do not match",
      422,
    );
  }
  const localName = Buffer.alloc(nameLength);
  const nameRead = await handle.read(
    localName,
    0,
    nameLength,
    entry.relativeOffsetOfLocalHeader + 30,
  );
  const expected = Buffer.from(entry.fileName, "utf8");
  const utf8 = (flags & 0x800) !== 0;
  if (
    nameRead.bytesRead !== nameLength ||
    (!utf8 && localName.some((value) => value > 0x7f)) ||
    !localName.equals(expected)
  ) {
    throw new AppError(
      "ZIP_HEADER_MISMATCH",
      "ZIP central and local file names do not match",
      422,
    );
  }
  if ((flags & 0x8) !== 0) return;
  const compressed = fixed.readUInt32LE(18);
  const uncompressed = fixed.readUInt32LE(22);
  let matchingSizes =
    compressed === entry.compressedSize &&
    uncompressed === entry.uncompressedSize;
  if (compressed === 0xffffffff || uncompressed === 0xffffffff) {
    const extra = Buffer.alloc(extraLength);
    const result = await handle.read(
      extra,
      0,
      extraLength,
      entry.relativeOffsetOfLocalHeader + 30 + nameLength,
    );
    let sizes: Buffer | undefined;
    try {
      if (result.bytesRead === extraLength)
        sizes = yauzl.parseExtraFields(extra).find(({ id }) => id === 1)?.data;
    } catch {
      // A malformed ZIP64 extra field cannot attest the local sizes.
    }
    matchingSizes =
      sizes !== undefined &&
      sizes.length >= 16 &&
      sizes.readBigUInt64LE(0) === BigInt(entry.uncompressedSize) &&
      sizes.readBigUInt64LE(8) === BigInt(entry.compressedSize) &&
      (uncompressed === 0xffffffff ||
        uncompressed === entry.uncompressedSize) &&
      (compressed === 0xffffffff || compressed === entry.compressedSize);
  }
  if (!matchingSizes) {
    throw new AppError(
      "ZIP_HEADER_MISMATCH",
      "ZIP central and local sizes do not match",
      422,
    );
  }
}

function normalizeEntry(name: string, limits: ZipLimits): string {
  // eslint-disable-next-line no-control-regex -- ZIP paths must reject every C0/DEL control byte.
  if (name.includes("\0") || /[\u0001-\u001f\u007f]/.test(name))
    throw new AppError(
      "ZIP_CONTROL_CHARACTER",
      "ZIP path contains control characters",
      422,
    );
  const replaced = name.replaceAll("\\", "/");
  if (
    replaced.startsWith("/") ||
    replaced.startsWith("//") ||
    /^[A-Za-z]:/.test(replaced)
  ) {
    throw new AppError(
      "ZIP_ABSOLUTE_PATH",
      "ZIP contains an absolute path",
      422,
    );
  }
  const directory = replaced.endsWith("/");
  const parts = replaced.split("/");
  if (directory) parts.pop();
  if (parts.length === 0 || parts.length > limits.maxDepth)
    throw new AppError("ZIP_DEPTH", "ZIP path depth is invalid", 422);
  for (const part of parts) {
    if (part.length === 0 || part === "." || part === "..")
      throw new AppError(
        "ZIP_DOT_PATH",
        "ZIP path has an unsafe component",
        422,
      );
    if (
      Array.from(part).length > limits.maxNameLength ||
      // Linux filename components are byte-limited, not character-limited.
      Buffer.byteLength(part, "utf8") > 255 ||
      /[ .]$/.test(part) ||
      windowsReserved.test(part)
    ) {
      throw new AppError(
        "ZIP_UNSAFE_NAME",
        "ZIP path contains an unsafe file name",
        422,
      );
    }
  }
  return `${parts.join("/")}${directory ? "/" : ""}`;
}

function assertEntryType(entry: Entry, normalized: string): void {
  if ((entry.generalPurposeBitFlag & 0x1) !== 0)
    throw new AppError(
      "ZIP_ENCRYPTED",
      "Encrypted ZIP entries are not allowed",
      422,
    );
  const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
  const type = mode & 0o170000;
  const directory = normalized.endsWith("/");
  if (type === 0) return;
  if (directory && type === 0o040000) return;
  if (!directory && type === 0o100000) return;
  throw new AppError(
    "ZIP_SPECIAL_FILE",
    "Links and special files are not allowed",
    422,
  );
}

function openZip(
  path: string,
  { validateEntrySizes = true }: { validateEntrySizes?: boolean } = {},
): Promise<ZipFile> {
  return new Promise((resolvePromise, reject) => {
    yauzl.open(
      path,
      { lazyEntries: true, strictFileNames: true, validateEntrySizes },
      (error, zip) => {
        if (error !== null)
          reject(new AppError("INVALID_ZIP", "ZIP could not be opened", 422));
        else resolvePromise(zip);
      },
    );
  });
}

function openZipReader(file: FileHandle, size: number): Promise<ZipFile> {
  // Keep ownership of the descriptor with the caller, including on cancellation.
  const reader = new (class extends yauzl.RandomAccessReader {
    override _readStreamForRange(start: number, end: number): Readable {
      return Readable.from(readRange(), { objectMode: false });
      async function* readRange() {
        while (start < end) {
          const bytes = Buffer.allocUnsafe(Math.min(64 * 1024, end - start));
          const { bytesRead } = await file.read(bytes, 0, bytes.length, start);
          if (bytesRead === 0) throw new Error("Unexpected end of Source ZIP");
          start += bytesRead;
          yield bytes.subarray(0, bytesRead);
        }
      }
    }
  })();
  return new Promise((resolvePromise, reject) => {
    yauzl.fromRandomAccessReader(
      reader,
      size,
      { lazyEntries: true, strictFileNames: true, validateEntrySizes: true },
      (error, zip) => {
        if (error !== null)
          reject(new AppError("INVALID_ZIP", "ZIP could not be opened", 422));
        else resolvePromise(zip);
      },
    );
  });
}

function nextEntry(zip: ZipFile): Promise<Entry | null> {
  return new Promise((resolvePromise, reject) => {
    const onEntry = (entry: Entry) => {
      cleanup();
      resolvePromise(entry);
    };
    const onEnd = () => {
      cleanup();
      resolvePromise(null);
    };
    const onError = () => {
      cleanup();
      reject(new AppError("INVALID_ZIP", "ZIP directory is invalid", 422));
    };
    const cleanup = () => {
      zip.off("entry", onEntry);
      zip.off("end", onEnd);
      zip.off("error", onError);
    };
    zip.once("entry", onEntry);
    zip.once("end", onEnd);
    zip.once("error", onError);
    zip.readEntry();
  });
}

/**
 * Open an entry stream that owns its own failures from the moment it exists.
 * A failure reported before a consumer is attached destroys the stream with
 * that error, so the consumer that attaches later rejects with it.
 */
function openEntry(zip: ZipFile, entry: Entry): Promise<Readable> {
  return new Promise((resolvePromise, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error !== null) {
        reject(
          new AppError("INVALID_ZIP_ENTRY", "ZIP entry cannot be read", 422),
        );
        return;
      }
      stream.on("error", (failure: Error) => {
        if (!stream.destroyed) stream.destroy(failure);
      });
      resolvePromise(stream);
    });
  });
}

/**
 * Copy one entry into a newly created file. The output is prepared first and
 * the entry stream is piped as soon as it is opened; a failure at any step
 * closes both ends and rejects the extraction.
 */
async function writeEntry(
  zip: ZipFile,
  entry: Entry,
  target: string,
  options: { mode: number; exactMode?: boolean; through?: Transform },
): Promise<void> {
  const handle = await open(
    target,
    constants.O_CREAT |
      constants.O_EXCL |
      constants.O_WRONLY |
      constants.O_NOFOLLOW,
    options.mode,
  );
  let input: Readable;
  try {
    if (options.exactMode === true) await handle.chmod(options.mode);
    input = await openEntry(zip, entry);
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
  const output = handle.createWriteStream({ autoClose: true });
  try {
    await pipeline(
      options.through === undefined
        ? [input, output]
        : [input, options.through, output],
    );
  } catch (error) {
    throw entryDataError(error) ?? error;
  }
}

// zlib codes for compressed input that is invalid, truncated or needs a preset
// dictionary. Other zlib codes (for example Z_MEM_ERROR or Z_STREAM_ERROR)
// report a server-side failure and stay server errors.
const invalidEntryDataCodes: ReadonlySet<string> = new Set([
  "Z_DATA_ERROR",
  "Z_BUF_ERROR",
  "Z_NEED_DICT",
]);

/**
 * Classify a failure raised while decoding entry data. Invalid compressed data
 * describes the archive itself, so it becomes a client error. Filesystem and
 * other infrastructure failures are returned unchanged by the caller.
 */
function entryDataError(error: unknown): AppError | undefined {
  if (!(error instanceof Error) || error instanceof AppError) return undefined;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === "string" && invalidEntryDataCodes.has(code)
    ? new AppError(
        "INVALID_ZIP_ENTRY",
        "ZIP entry data cannot be decompressed",
        422,
      )
    : undefined;
}
