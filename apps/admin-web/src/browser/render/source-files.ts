import type { ResourceLimits } from "@latex-renderer/shared/resource-limits";
import {
  SourcePathIndex,
  sourcePathIssue,
} from "@latex-renderer/shared/source-path";
import { sortZipFiles } from "@latex-renderer/shared/source-zip";
import {
  type ArchiveLimit,
  browserZipWriter,
  checkZipEntryName,
  finishBrowserZip,
} from "./zip-writer.js";
import { isSupportedSourceFile } from "./source-selection.js";
import {
  archiveSpellings,
  canAddSourcePath,
  pathConflict,
} from "./missing-files.js";
import { inspectSourceZip } from "./zip-inspection.js";
import { UploadDiagnostic } from "../upload-messages.js";

// Compression runs on the main thread between two reads. Small reads keep the
// page responsive. The ZIP bytes do not depend on this size.
const sourceFileReadSize = 256 * 1024;

async function zipSelectedFiles(
  files: readonly { name: string; size: number; file: File }[],
  maxFiles: number,
  limit: ArchiveLimit,
  isCurrent: () => boolean,
  previous?: ReturnType<typeof inspectSourceZip>,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const writer = browserZipWriter(
    files.length + (previous?.entries ?? 0),
    maxFiles,
    limit,
    previous,
  );
  const chunks: Uint8Array[] = previous ? [previous.records] : [];
  for (const { file: entry, name } of sortZipFiles(
    files,
    (item) => item.name,
  )) {
    checkZipEntryName(name);
    const member = writer.member();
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
      !name ||
      name.includes("\\") ||
      sourcePathIssue(name) !== undefined ||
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

/** Lists what stays on the user's device, relative to the sent files. */
export function omittedFileList(
  heading: string,
  files: readonly SelectedSourceFile[],
  omitted: ReadonlySet<string>,
): HTMLDetailsElement {
  const prefix = `${commonSourceFolder(files) ?? ""}/`;
  return sourceFileList(
    heading,
    [...omitted]
      .map((path) =>
        path.startsWith(prefix) ? path.slice(prefix.length) : path,
      )
      .sort(),
  );
}

export function sourceFileList(
  heading: string,
  names: readonly string[],
): HTMLDetailsElement {
  const details = document.createElement("details"),
    summary = document.createElement("summary"),
    list = document.createElement("ul");
  summary.textContent = heading;
  list.className = "source-tree";
  for (const name of names) {
    const item = document.createElement("li"),
      code = document.createElement("code");
    code.textContent = name;
    item.append(code);
    list.append(item);
  }
  details.append(summary, list);
  return details;
}
