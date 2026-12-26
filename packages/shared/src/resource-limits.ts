export interface ResourceLimits {
  maxUploadBytes: number;
  maxExtractedBytes: number;
  maxFileCount: number;
  maxZipEntries: number;
}

export const DEFAULT_RESOURCE_LIMITS: Readonly<ResourceLimits> = Object.freeze({
  maxUploadBytes: 20 * 1024 * 1024,
  maxExtractedBytes: 100 * 1024 * 1024,
  maxFileCount: 500,
  maxZipEntries: 1_000,
});

/** File types which a Source may contain. */
export const SOURCE_FILE_EXTENSIONS: readonly string[] = Object.freeze([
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

/** File and folder names which the server accepts inside a Source ZIP. */
export function isSourceZipName(name: string, maxLength = 200): boolean {
  return (
    Array.from(name).length <= maxLength &&
    // Linux filename components are byte-limited, not character-limited.
    new TextEncoder().encode(name).length <= 255 &&
    !/[ .]$/.test(name) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
  );
}

export const maxSourceZipDepth = 10;

export function effectiveResourceLimits(
  configured: Partial<ResourceLimits>,
): ResourceLimits {
  return {
    maxUploadBytes:
      configured.maxUploadBytes ?? DEFAULT_RESOURCE_LIMITS.maxUploadBytes,
    maxExtractedBytes:
      configured.maxExtractedBytes ?? DEFAULT_RESOURCE_LIMITS.maxExtractedBytes,
    maxFileCount:
      configured.maxFileCount ?? DEFAULT_RESOURCE_LIMITS.maxFileCount,
    maxZipEntries:
      configured.maxZipEntries ?? DEFAULT_RESOURCE_LIMITS.maxZipEntries,
  };
}
