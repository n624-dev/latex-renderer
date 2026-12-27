import { once } from "node:events";
import {
  constants,
  createReadStream,
  createWriteStream,
  type BigIntStats,
  type WriteStream,
} from "node:fs";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rmdir,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { basename, dirname, join, parse, relative, sep } from "node:path";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  jobIdSchema,
  sourceDownloadTargetSchema,
  type SourceDownloadTarget,
} from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import { validateSourceFilePath } from "@latex-renderer/zip-validation";
import { assertOutputDirectory } from "./output-safety.js";
import { checkWindowsSourceDirectory } from "./windows-source-publication.js";

// Linux O_PATH pins a directory that may be traversed but not listed. Node does
// not export the flag; its value is the same on every architecture Node supports.
const LINUX_O_PATH = 0x200000;
const windowsErrors = { changedOutput, outputConflict };

interface Directory {
  // On Linux an entry is resolved relative to its parent's open descriptor.
  entry: string;
  anchor: string;
  identity: BigIntStats;
  parent: Directory | undefined;
}

interface SourceDestination {
  filename: string;
  path: string;
  save: (write: (output: Writable) => Promise<void>) => Promise<void>;
}

export async function withSourceDownloadDestination<T>(
  source: SourceDownloadTarget | { jobId: string },
  root: string,
  outputDirectory: string,
  signal: AbortSignal,
  use: (destination: SourceDestination) => Promise<T>,
): Promise<T> {
  const target =
    "jobId" in source
      ? { jobId: jobIdSchema.parse(source.jobId) }
      : sourceDownloadTargetSchema.parse(source);
  const path = "jobId" in target ? undefined : target.path;
  if (
    path !== undefined &&
    (validateSourceFilePath(path) !== path ||
      (process.platform === "win32" && /[<>:"|?*]/.test(path)))
  )
    throw new AppError(
      "INVALID_SOURCE_PATH",
      "Source path cannot be saved as supplied",
      422,
    );
  const archiveName =
    "jobId" in target
      ? `${target.jobId}-artifacts.zip`
      : `${target.sourceId}.zip`;
  const destination = join(outputDirectory, path ?? archiveName);
  const filename = basename(destination);
  const volume = parse(root).root;
  const outputParts = directoryParts(relative(root, dirname(destination)));
  if (outputParts.includes("..") || parse(dirname(destination)).root !== volume)
    throw new AppError(
      "OUTSIDE_ALLOWED_ROOT",
      "Source destination is outside the allowed root",
      403,
    );

  const handles: FileHandle[] = [];
  try {
    // Validate all ancestors of the configured root before preparing output.
    let directory = await pinDirectory(volume, undefined, handles);
    for (const name of directoryParts(relative(volume, root)))
      directory = await pinDirectory(
        join(directory.anchor, name),
        directory,
        handles,
      );
    const outputDepth = directoryParts(relative(root, outputDirectory)).length;
    if (outputDepth === 0) assertOutputDirectory(directory.identity);
    for (const [index, name] of outputParts.entries()) {
      signal.throwIfAborted();
      await verifyDirectories(directory);
      const entry = join(directory.anchor, name);
      const existing = await entryInfo(entry);
      if (existing === undefined) {
        await assertNoEquivalentName(directory, name);
        if (process.platform === "win32")
          await checkWindowsSourceDirectory(directory.anchor, windowsErrors);
        await verifyDirectories(directory);
        await mkdir(entry, { mode: 0o700 }).catch((error: unknown) => {
          if (errorCode(error) !== "EEXIST") throw error;
        });
      } else if (!existing.isDirectory() && !existing.isSymbolicLink()) {
        throw outputConflict();
      }
      directory = await pinDirectory(entry, directory, handles);
      if (index + 1 >= outputDepth) assertOutputDirectory(directory.identity);
    }
    await assertNoNameConflict(directory, filename);
    if (process.platform === "win32")
      await checkWindowsSourceDirectory(directory.anchor, windowsErrors);
    await verifyDirectories(directory);
    return await use({
      filename,
      path: destination,
      save: (write) => saveSource(directory, filename, signal, write),
    });
  } finally {
    for (const handle of handles.reverse()) await cleanup(() => handle.close());
  }
}

async function saveSource(
  directory: Directory,
  filename: string,
  signal: AbortSignal,
  write: (output: Writable) => Promise<void>,
): Promise<void> {
  const handles: FileHandle[] = [];
  const destination = join(directory.anchor, filename);
  let staging: Directory | undefined;
  let temporary: string | undefined;
  let identity: BigIntStats | undefined;
  let output: WriteStream | undefined;
  try {
    signal.throwIfAborted();
    if (process.platform === "win32")
      await checkWindowsSourceDirectory(directory.anchor, windowsErrors);
    await verifyDirectories(directory);
    const created = await mkdtemp(join(directory.anchor, ".source-"));
    staging = await pinDirectory(created, directory, handles);
    assertOutputDirectory(staging.identity);
    temporary = join(staging.anchor, "download.part");
    await verifyDirectories(staging);
    const file = await open(
      temporary,
      constants.O_RDWR |
        constants.O_CREAT |
        constants.O_EXCL |
        (process.platform === "win32" ? 0 : constants.O_NOFOLLOW),
      0o600,
    );
    handles.push(file);
    const opened = await file.stat({ bigint: true });
    identity = opened;
    await verifyDirectories(staging);
    output = file.createWriteStream({ autoClose: false });
    await write(output);
    await assertNoNameConflict(directory, filename);
    const staged = await entryInfo(temporary);
    if (staged?.nlink !== 1n || !sameEntry(staged, opened))
      throw changedOutput();
    await verifyDirectories(staging);
    signal.throwIfAborted();
    if (process.platform === "win32") {
      await checkWindowsSourceDirectory(staging.anchor, windowsErrors, {
        temporary,
        destination,
      });
      try {
        await verifyDirectories(staging);
        await checkWindowsSourceDirectory(directory.anchor, windowsErrors);
        await assertNoNameConflict(directory, filename, opened);
      } catch (error) {
        await cleanup(() => unlinkIfOwned(destination, opened));
        throw error;
      }
      return;
    }
    if (process.platform !== "linux") {
      await publishSourceFile(staging, directory, file, filename, signal);
      return;
    }
    // Linux links within the pinned directories. Keep the staging descriptor
    // open to check that the published name refers to the verified file.
    await link(temporary, destination).catch((error: unknown) => {
      if (errorCode(error) === "EEXIST") throw outputConflict();
      throw error;
    });
    // A successful exclusive link owns the newly created name. Record its
    // identity so rollback can remove it even if the staging name was replaced.
    const linked = await entryInfo(destination);
    try {
      await verifyDirectories(staging);
      if (!sameEntry(linked, opened)) throw changedOutput();
      await assertNoNameConflict(directory, filename, opened);
    } catch (error) {
      if (linked !== undefined)
        await cleanup(() =>
          removeOwnedEntry(directory, destination, linked, unlink),
        );
      throw error;
    }
  } finally {
    // Cleanup must preserve the result of a verified publication.
    if (output !== undefined && !output.closed) {
      const stream = output;
      await cleanup(async () => {
        // The stream still holds a reference to the verified FileHandle.
        const closed = once(stream, "close");
        stream.destroy();
        await closed;
      });
    }
    if (staging !== undefined) {
      const stage = staging;
      const filePath = temporary;
      const fileIdentity = identity;
      await cleanup(async () => {
        if (filePath !== undefined && fileIdentity !== undefined)
          await removeOwnedEntry(stage, filePath, fileIdentity, unlink);
        await removeOwnedEntry(directory, stage.entry, stage.identity, rmdir);
      });
    }
    for (const handle of handles.reverse()) await cleanup(() => handle.close());
  }
}

async function publishSourceFile(
  staging: Directory,
  directory: Directory,
  staged: FileHandle,
  filename: string,
  signal: AbortSignal,
): Promise<void> {
  const destination = join(directory.anchor, filename);
  const file = await open(
    destination,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  ).catch((error: unknown) => {
    if (errorCode(error) === "EEXIST") throw outputConflict();
    throw error;
  });
  try {
    const identity = await file.stat({ bigint: true });
    try {
      await verifyDirectories(staging);
      await assertNoNameConflict(directory, filename, identity);
      // Both descriptors stay open through the final identity check and rollback.
      await pipeline(
        createReadStream("", { fd: staged.fd, start: 0, autoClose: false }),
        createWriteStream("", { fd: file.fd, autoClose: false }),
        { signal },
      );
      await verifyDirectories(staging);
      await assertNoNameConflict(directory, filename, identity);
    } catch (error) {
      // The parent may have moved. Only unlink the file this open created.
      await cleanup(() => unlinkIfOwned(destination, identity));
      throw error;
    }
  } finally {
    await cleanup(() => file.close());
  }
}

async function pinDirectory(
  entry: string,
  parent: Directory | undefined,
  handles: FileHandle[],
): Promise<Directory> {
  if (parent !== undefined) await verifyDirectories(parent);
  const named = await entryInfo(entry);
  if (!named?.isDirectory()) throw changedOutput();
  if (process.platform === "win32") {
    const directory = { entry, anchor: entry, identity: named, parent };
    await verifyDirectories(directory);
    return directory;
  }
  const handle = await open(
    entry,
    (process.platform === "linux" ? LINUX_O_PATH : constants.O_RDONLY) |
      constants.O_DIRECTORY |
      constants.O_NOFOLLOW,
  ).catch((error: unknown) => {
    if (["ELOOP", "ENOENT", "ENOTDIR"].includes(errorCode(error) ?? ""))
      throw changedOutput();
    throw error;
  });
  handles.push(handle);
  const identity = await handle.stat({ bigint: true });
  if (!sameEntry(identity, named) || !identity.isDirectory())
    throw changedOutput();
  // Node has no openat-style APIs. Linux can resolve children through procfs.
  // Elsewhere, verify the full directory chain around path-based operations.
  const anchor =
    process.platform === "linux" ? `/proc/self/fd/${handle.fd}` : entry;
  const directory = { entry, anchor, identity, parent };
  await verifyDirectories(directory);
  return directory;
}

async function verifyDirectories(directory: Directory): Promise<void> {
  if (directory.parent !== undefined) await verifyDirectories(directory.parent);
  if (!sameEntry(await entryInfo(directory.entry), directory.identity))
    throw changedOutput();
}

async function unlinkIfOwned(
  path: string,
  identity: BigIntStats,
): Promise<void> {
  if (sameEntry(await entryInfo(path), identity)) await unlink(path);
}

async function removeOwnedEntry(
  directory: Directory,
  path: string,
  identity: BigIntStats,
  remove: (path: string) => Promise<void>,
): Promise<void> {
  // The Linux anchor remains safe even when the directory name was replaced.
  if (process.platform !== "linux") await verifyDirectories(directory);
  if (sameEntry(await entryInfo(path), identity)) await remove(path);
  if (process.platform !== "linux") await verifyDirectories(directory);
}

async function assertNoNameConflict(
  directory: Directory,
  name: string,
  published?: BigIntStats,
): Promise<void> {
  const exact = await entryInfo(join(directory.anchor, name));
  if (published === undefined && exact !== undefined) throw outputConflict();
  if (published !== undefined && !sameEntry(exact, published))
    throw changedOutput();
  await assertNoEquivalentName(directory, name, published);
}

async function assertNoEquivalentName(
  directory: Directory,
  name: string,
  published?: BigIntStats,
): Promise<void> {
  const key = comparisonName(name);
  for (const existing of await readdir(directory.anchor)) {
    if (existing === name || comparisonName(existing) !== key) continue;
    // A filesystem may report the published name in its own normalization.
    if (
      published === undefined ||
      !sameEntry(await entryInfo(join(directory.anchor, existing)), published)
    )
      throw outputConflict();
  }
}

function comparisonName(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

function directoryParts(path: string): string[] {
  return path === "" ? [] : path.split(sep);
}

function sameEntry(
  actual: BigIntStats | undefined,
  expected: BigIntStats,
): boolean {
  return (
    expected.ino !== 0n &&
    actual !== undefined &&
    actual.dev === expected.dev &&
    actual.ino === expected.ino
  );
}

function entryInfo(path: string): Promise<BigIntStats | undefined> {
  return lstat(path, { bigint: true }).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  });
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

export function outputConflict(): AppError {
  return new AppError(
    "OUTPUT_CONFLICT",
    "The Source destination already exists",
    409,
  );
}

function changedOutput(): AppError {
  return new AppError(
    "UNSAFE_OUTPUT_DIRECTORY",
    "Source output path changed or contains an unsafe directory",
    400,
  );
}

async function cleanup(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch {
    process.emitWarning("Source download temporary output cleanup failed");
  }
}
