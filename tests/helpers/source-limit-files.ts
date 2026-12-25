import type { ResourceLimits } from "@latex-renderer/shared";
import {
  zipStoredFiles,
} from "../../apps/admin-web/src/browser/render/zip-writer.js";

export const loweredSourceLimits = {
  maxUploadBytes: 1024,
  maxExtractedBytes: 2048,
  maxFileCount: 2,
  maxZipEntries: 3,
} satisfies ResourceLimits;

export const raisedSourceLimits = {
  maxUploadBytes: 24 * 1024 ** 2,
  maxExtractedBytes: 120 * 1024 ** 2,
  maxFileCount: 501,
  maxZipEntries: 1200,
} satisfies ResourceLimits;

export function sourceLimitFiles(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    path: index === 0 ? "main.tex" : `章/part-${index}.tex`,
    text: "% 日本語\n",
  }));
}

export function sourceLimitZip(count: number): Buffer {
  return Buffer.from(
    zipStoredFiles(
      sourceLimitFiles(count).map(({ path, text }) => ({
        name: path,
        bytes: Buffer.from(text),
      })),
      count,
    ),
  );
}
