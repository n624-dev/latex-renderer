export interface PackageEntry {
  path: string;
  data: Buffer;
}
export const openAiCategories: readonly string[];
export const listingTranslationLocales: readonly string[];
export function checkArchiveEntries(
  entries: PackageEntry[],
  label: string,
): void;
export function checkChatGptPackage(entries: PackageEntry[]): void;
export function checkClaudePackage(entries: PackageEntry[]): void;
export function pngSize(
  data: Buffer,
): { width: number; height: number } | undefined;
export class PackageCheckError extends Error {}
export function checkAuthoringPackage(entries: PackageEntry[]): void;
export function checkSubmissionReady(listing: Record<string, unknown>): void;
export function verifyArchive(
  bytes: Buffer,
  entries: PackageEntry[],
): Promise<void>;
