import {
  DEFAULT_RESOURCE_LIMITS,
  type ResourceLimits,
} from "@latex-renderer/shared/resource-limits";
import { UploadDiagnostic } from "../upload-messages.js";

export interface ZipInspection {
  entries: number;
  files: number;
  mainTex: true;
}

export interface ZipCandidateInspection {
  entries: number;
  files: number;
  texFiles: string[];
  hasMainTex: boolean;
}

export function inspectZip(bytes: Uint8Array): ZipInspection {
  const inspected = inspectZipCandidates(bytes);
  if (!inspected.hasMainTex) throw UploadDiagnostic.create("zipRootMain");
  return { entries: inspected.entries, files: inspected.files, mainTex: true };
}

export function inspectZipCandidates(
  bytes: Uint8Array,
  limits: Readonly<ResourceLimits> = DEFAULT_RESOURCE_LIMITS,
): ZipCandidateInspection {
  if (bytes.byteLength > limits.maxUploadBytes)
    throw UploadDiagnostic.create("zipSize", { limit: limits.maxUploadBytes });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const uint16 = (offset: number): number => {
    if (offset < 0 || offset + 2 > view.byteLength)
      throw UploadDiagnostic.create("zipTruncated");
    return view.getUint16(offset, true);
  };
  const uint32 = (offset: number): number => {
    if (offset < 0 || offset + 4 > view.byteLength)
      throw UploadDiagnostic.create("zipTruncated");
    return view.getUint32(offset, true);
  };
  const signature = (offset: number, expected: number): boolean =>
    offset >= 0 && offset + 4 <= view.byteLength && uint32(offset) === expected;

  if (bytes.byteLength < 22) throw UploadDiagnostic.create("zipInvalid");
  const minimum = Math.max(0, bytes.byteLength - 65_557);
  let eocd = -1;
  for (let offset = bytes.byteLength - 22; offset >= minimum; offset -= 1) {
    if (
      signature(offset, 0x06054b50) &&
      offset + 22 + uint16(offset + 20) === bytes.byteLength
    ) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw UploadDiagnostic.create("zipDirectory");

  const disk = uint16(eocd + 4);
  const directoryDisk = uint16(eocd + 6);
  const entriesOnDisk = uint16(eocd + 8);
  const entries = uint16(eocd + 10);
  const directorySize = uint32(eocd + 12);
  const directoryOffset = uint32(eocd + 16);
  if (disk !== 0 || directoryDisk !== 0 || entriesOnDisk !== entries) {
    throw UploadDiagnostic.create("zipSplit");
  }
  if (
    entries === 0xffff ||
    directorySize === 0xffffffff ||
    directoryOffset === 0xffffffff
  ) {
    throw UploadDiagnostic.create("zip64");
  }
  if (entries > limits.maxZipEntries)
    throw UploadDiagnostic.create("zipEntries", {
      limit: limits.maxZipEntries,
    });
  const directoryEnd = directoryOffset + directorySize;
  if (directoryEnd > eocd || directoryEnd > bytes.byteLength) {
    throw UploadDiagnostic.create("zipDirectory");
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let cursor = directoryOffset;
  let files = 0,
    extractedBytes = 0;
  let mainTex = false;
  const texFiles: string[] = [];
  for (let index = 0; index < entries; index += 1) {
    if (!signature(cursor, 0x02014b50) || cursor + 46 > directoryEnd) {
      throw UploadDiagnostic.create("zipEntryUnreadable");
    }
    const flags = uint16(cursor + 8);
    if ((flags & 0x1) !== 0) throw UploadDiagnostic.create("zipEncrypted");
    const nameLength = uint16(cursor + 28);
    const extraLength = uint16(cursor + 30);
    const commentLength = uint16(cursor + 32);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > directoryEnd) throw UploadDiagnostic.create("zipTruncated");
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    if ((flags & 0x800) === 0 && nameBytes.some((value) => value > 0x7f)) {
      throw UploadDiagnostic.create("zipNameEncoding");
    }
    let name: string;
    try {
      name = decoder.decode(nameBytes);
    } catch {
      throw UploadDiagnostic.create("zipNameEncoding");
    }
    if (!name.endsWith("/")) {
      files += 1;
      if (files > limits.maxFileCount)
        throw UploadDiagnostic.create("fileCount", {
          limit: limits.maxFileCount,
        });
      const fileBytes = uint32(cursor + 24);
      if (fileBytes > limits.maxUploadBytes)
        throw UploadDiagnostic.create("zipMemberSize", {
          limit: limits.maxUploadBytes,
        });
      extractedBytes += fileBytes;
      if (extractedBytes > limits.maxExtractedBytes)
        throw UploadDiagnostic.create("zipExpandedSize", {
          limit: limits.maxExtractedBytes,
        });
      if (name === "main.tex") mainTex = true;
      if (name.toLowerCase().endsWith(".tex"))
        // The extractor preserves ZIP spelling. Normalize only duplicate keys,
        // never an entrypoint subsequently sent back to the server.
        texFiles.push(name);
    }
    cursor = next;
  }
  if (cursor !== directoryEnd) throw UploadDiagnostic.create("zipDirectory");
  if (texFiles.length === 0) throw UploadDiagnostic.create("noTex");
  return { entries, files, texFiles, hasMainTex: mainTex };
}
