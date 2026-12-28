import type { ResourceLimits } from "./resource-limits.js";
import { SourcePathIndex } from "./source-path.js";
import { compareZipPaths, sortZipFiles } from "./source-zip.js";
import {
  type ArchiveLimit,
  browserZipWriter,
  checkZipEntryName,
  finishBrowserZip,
} from "./zip-writer.js";
import {
  isSupportedSourceFile,
  archiveSpellings,
  canAddSourcePath,
  pathConflict,
} from "./missing-files.js";
import { inspectSourceZip } from "./zip-inspection.js";
import { UploadDiagnostic } from "./upload-messages.js";

// Compression runs on the main thread between two reads. Small reads keep the
// page responsive. The ZIP bytes do not depend on this size.
const sourceFileReadSize = 256 * 1024;

export type SourceZipOrigin = "generated" | "user";

async function zipSelectedFiles(
  files: readonly { name: string; size: number; file: File }[],
  maxFiles: number,
  limit: ArchiveLimit,
  isCurrent: () => boolean,
  previous?: ReturnType<typeof inspectSourceZip>,
  origin: SourceZipOrigin = "user",
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const prefix = origin === "user" ? previous : undefined;
  const writer = browserZipWriter(
    files.length + (previous?.entries ?? 0),
    maxFiles,
    limit,
    prefix,
  );
  const chunks: Uint8Array[] = prefix ? [prefix.records] : [];
  // Generated archives have contiguous local records in directory order.
  // Merge their compressed slices with the new files, reserving space for
  // the unread tail while compressing each addition.
  const generated = origin === "generated" ? previous : undefined;
  let remaining = generated
    ? generated.records.length + generated.directory.length
    : 0;
  let index = 0;
  function copyUntil(name?: Uint8Array) {
    if (!generated) return;
    while (index < generated.members.length) {
      const entry = generated.members[index];
      if (!entry || (name && compareZipPaths(entry.nameBytes, name) >= 0))
        break;
      index++;
      const local = generated.records.subarray(
        entry.offset,
        generated.members[index]?.offset,
      );
      writer.addExisting(local, entry.central);
      chunks.push(local);
      remaining -= local.length + entry.central.length;
    }
  }
  for (const { file: entry, name } of sortZipFiles(
    files,
    (item) => item.name,
  )) {
    checkZipEntryName(name);
    copyUntil(name);
    const member = writer.member(true, remaining);
    const { file, size } = entry;
    if (size === 0) {
      // Missing file metadata can also yield size zero. Read the original File.
      const reader = file.stream().getReader();
      try {
        const { done } = await reader.read();
        if (!done) {
          await reader.cancel();
          throw UploadDiagnostic.create("zipPackFile");
        }
      } finally {
        reader.releaseLock();
      }
      if (!isCurrent()) return;
    }
    for (let offset = 0; offset < size; offset += sourceFileReadSize) {
      // The writer splits these reads into the canonical 64 KiB DEFLATE blocks.
      const block = await file
        .slice(offset, offset + sourceFileReadSize)
        .arrayBuffer();
      if (!isCurrent()) return;
      member.push(new Uint8Array(block));
    }
    for (const chunk of writer.add(name, member)) chunks.push(chunk);
  }
  copyUntil();
  return finishBrowserZip(writer, chunks);
}

export interface SelectedSourceFile {
  /** Relative path with "/" separators. Files from a folder start with its name. */
  path: string;
  file: File;
}

/** Creates one Source ZIP from several selected files or a folder. */
export async function packSourceFiles(
  files: readonly SelectedSourceFile[],
  limits: Readonly<ResourceLimits>,
  invalidPath: (name: string) => Error,
  isCurrent: () => boolean,
): Promise<
  | { archive: Uint8Array<ArrayBuffer>; names: string[]; entrypoints: string[] }
  | undefined
> {
  const maxFiles = Math.min(limits.maxFileCount, limits.maxZipEntries, 65_534);
  if (files.length > maxFiles)
    throw UploadDiagnostic.create("fileCount", { limit: maxFiles });
  const root = commonSourceFolder(files);
  // Stop here if the server would refuse the ZIP after the upload.
  const paths = new SourcePathIndex();
  const entries = files.map(({ path, file }) => {
    const name = root === undefined ? path : path.slice(root.length + 1);
    if (
      !canAddSourcePath(name) ||
      !isSupportedSourceFile(name.slice(name.lastIndexOf("/") + 1)) ||
      paths.add(name) !== undefined
    )
      throw invalidPath(name || file.name);
    return { name, size: file.size, file };
  });
  if (entries.some(({ size }) => size > limits.maxUploadBytes))
    throw UploadDiagnostic.create("zipMemberSize", {
      limit: limits.maxUploadBytes,
    });
  if (
    entries.reduce((total, { size }) => total + size, 0) >
    limits.maxExtractedBytes
  )
    throw UploadDiagnostic.create("zipExpandedSize", {
      limit: limits.maxExtractedBytes,
    });
  const names = entries.map(({ name }) => name);
  const entrypoints = names.filter((name) =>
    name.toLowerCase().endsWith(".tex"),
  );
  if (entrypoints.length === 0) throw UploadDiagnostic.create("noTex");
  const archive = await zipSelectedFiles(
    entries,
    maxFiles,
    {
      maxBytes: limits.maxUploadBytes,
      error: () =>
        UploadDiagnostic.create("zipSize", { limit: limits.maxUploadBytes }),
    },
    isCurrent,
  );
  return archive === undefined ? undefined : { archive, names, entrypoints };
}

/** Keep the original paths, including any common directory in a user's ZIP. */
export async function addSourceFile(
  archive: Uint8Array,
  { path, file }: SelectedSourceFile,
  limits: Readonly<ResourceLimits>,
  isCurrent: () => boolean,
  origin: SourceZipOrigin = "user",
) {
  if (!isCurrent()) return;
  if (!canAddSourcePath(path)) throw UploadDiagnostic.create("zipPackFile");
  const previous = inspectSourceZip(archive, limits);
  // The server rejects paths which differ only in case or normalization.
  if (pathConflict(archiveSpellings(previous), path) !== undefined)
    throw UploadDiagnostic.create("zipPackFile");
  if (previous.files >= limits.maxFileCount)
    throw UploadDiagnostic.create("fileCount", { limit: limits.maxFileCount });
  if (file.size > limits.maxUploadBytes)
    throw UploadDiagnostic.create("zipMemberSize", {
      limit: limits.maxUploadBytes,
    });
  if (file.size + previous.extractedBytes > limits.maxExtractedBytes)
    throw UploadDiagnostic.create("zipExpandedSize", {
      limit: limits.maxExtractedBytes,
    });
  const updated = await zipSelectedFiles(
    [{ name: path, file, size: file.size }],
    limits.maxZipEntries,
    {
      maxBytes: limits.maxUploadBytes,
      error: () =>
        UploadDiagnostic.create("zipSize", { limit: limits.maxUploadBytes }),
    },
    isCurrent,
    previous,
    origin,
  );
  if (!updated) return;
  const names = previous.members.map((member) => member.name);
  names.push(path);
  return { archive: updated, names };
}

/** The folder which contains all selected files, if there is one. */
export function commonSourceFolder(
  files: readonly SelectedSourceFile[],
): string | undefined {
  const first = files[0]?.path ?? "";
  const root = first.slice(0, Math.max(first.indexOf("/"), 0));
  return root && files.every(({ path }) => path.startsWith(root + "/"))
    ? root
    : undefined;
}
