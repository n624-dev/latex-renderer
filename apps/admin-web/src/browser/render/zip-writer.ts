import {
  SourceZipWriter,
  sortZipFiles,
  zipPath,
} from "@latex-renderer/shared/source-zip";
import { UploadDiagnostic } from "../upload-messages.js";

type BrowserZipFile = { name: string; bytes: Uint8Array };

export type ArchiveLimit = { maxBytes: number; error: () => Error };

export function zipSingleTex(
  bytes: Uint8Array,
  limit?: ArchiveLimit,
): Uint8Array<ArrayBuffer> {
  return zipSourceFiles([{ name: "main.tex", bytes }], 1, limit);
}

export function zipSourceFiles(
  files: readonly BrowserZipFile[],
  maxFiles = 100,
  limit?: ArchiveLimit,
): Uint8Array<ArrayBuffer> {
  return zipBrowserFiles(files, maxFiles, true, limit);
}

export function zipStoredFiles(
  files: readonly BrowserZipFile[],
  maxFiles = 100,
): Uint8Array<ArrayBuffer> {
  return zipBrowserFiles(files, maxFiles, false);
}

function zipBrowserFiles(
  files: readonly BrowserZipFile[],
  maxFiles: number,
  compress: boolean,
  limit?: ArchiveLimit,
): Uint8Array<ArrayBuffer> {
  const writer = browserZipWriter(files.length, maxFiles, limit);
  const entries = compress
    ? sortZipFiles(files, (file) => file.name)
    : files.map((file) => ({ file, name: zipPath(file.name) }));
  const chunks: Uint8Array[] = [];
  for (const { file, name } of entries) {
    checkZipEntryName(name);
    const member = writer.member(compress);
    member.push(file.bytes);
    for (const chunk of writer.add(name, member)) chunks.push(chunk);
  }
  return finishBrowserZip(writer, chunks);
}

export function browserZipWriter(
  count: number,
  maxFiles: number,
  limit?: ArchiveLimit,
  previous?: { records: Uint8Array; directory: Uint8Array; entries: number },
): SourceZipWriter {
  const entryLimit = Math.min(maxFiles, 65_534);
  if (count === 0 || count > entryLimit)
    throw UploadDiagnostic.create("zipPackCount", { limit: entryLimit });
  return new SourceZipWriter(
    Math.min(limit?.maxBytes ?? 0xfffffffe, 0xfffffffe),
    limit?.error ?? (() => UploadDiagnostic.create("zipPackFile")),
    previous,
  );
}

export function checkZipEntryName(name: Uint8Array): void {
  if (name.length === 0 || name.length > 0xffff)
    throw UploadDiagnostic.create("zipPackFile");
}

export function finishBrowserZip(
  writer: SourceZipWriter,
  chunks: Uint8Array[],
): Uint8Array<ArrayBuffer> {
  for (const chunk of writer.finish()) chunks.push(chunk);
  const result = new Uint8Array(
    chunks.reduce((size, chunk) => size + chunk.length, 0),
  );
  let cursor = 0;
  for (const chunk of chunks) {
    result.set(chunk, cursor);
    cursor += chunk.length;
  }
  return result;
}
