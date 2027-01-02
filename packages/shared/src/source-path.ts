/** Path rules for Source files, shared by ZIP producers and the server. */

export interface SourcePathLimits {
  maxDepth: number;
  maxNameLength: number;
}

// Shared by the file-backed ZIP validator and the isolated in-memory reader.
export function zipEntryTypeIssue(
  flags: number,
  attributes: number,
  directory: boolean,
) {
  if (flags & 1) return "ZIP_ENCRYPTED";
  const type = (attributes >>> 16) & 0o170000;
  if (type && type !== (directory ? 0o040000 : 0o100000))
    return "ZIP_SPECIAL_FILE";
  return undefined;
}

export const SOURCE_PATH_LIMITS: Readonly<SourcePathLimits> =
  /* @__PURE__ */ Object.freeze({
    maxDepth: 10,
    maxNameLength: 200,
  });

export type SourcePathIssue =
  | "ZIP_CONTROL_CHARACTER"
  | "ZIP_ABSOLUTE_PATH"
  | "ZIP_DEPTH"
  | "ZIP_DOT_PATH"
  | "ZIP_UNSAFE_NAME";

const windowsReserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const encoder = /* @__PURE__ */ new TextEncoder();

/** Checks a relative path. A trailing "/" marks a directory. */
export function sourcePathIssue(
  name: string,
  limits: Readonly<SourcePathLimits> = SOURCE_PATH_LIMITS,
): SourcePathIssue | undefined {
  // eslint-disable-next-line no-control-regex -- Paths must reject every C0/DEL control byte.
  if (/[\u0000-\u001f\u007f]/.test(name)) return "ZIP_CONTROL_CHARACTER";
  const path = name.replaceAll("\\", "/");
  if (/^(?:\/|[A-Za-z]:)/.test(path)) return "ZIP_ABSOLUTE_PATH";
  const parts = path.split("/");
  if (path.endsWith("/")) parts.pop();
  if (parts.length === 0 || parts.length > limits.maxDepth) return "ZIP_DEPTH";
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") return "ZIP_DOT_PATH";
    if (
      Array.from(part).length > limits.maxNameLength ||
      // Linux filename components are byte-limited, not character-limited.
      encoder.encode(part).length > 255 ||
      /[ .]$/.test(part) ||
      // UTF-8 cannot represent a lone surrogate. Encoding would rename the file.
      /\p{Surrogate}/u.test(part) ||
      windowsReserved.test(part)
    )
      return "ZIP_UNSAFE_NAME";
  }
  return undefined;
}

/**
 * Finds paths which name the same file, or a file and a folder, when letter
 * case and Unicode normalization are ignored. Keeps the original spelling.
 */
export class SourcePathIndex {
  private readonly entries = new Map<
    string,
    { path: string; directory: boolean; listed: boolean }
  >();

  /** The number of files and folders. */
  get size(): number {
    return this.entries.size;
  }

  /** Adds a valid relative path. Returns the path it conflicts with, if any. */
  add(name: string): string | undefined {
    const isDirectory = name.endsWith("/");
    const parts = name.split("/");
    if (isDirectory) parts.pop();
    for (let length = 1; length <= parts.length; length++) {
      const path = parts.slice(0, length).join("/");
      const key = path.normalize("NFC").toLowerCase();
      const listed = length === parts.length;
      const directory = isDirectory || !listed;
      const prior = this.entries.get(key);
      if (prior === undefined) {
        this.entries.set(key, { path, directory, listed });
        continue;
      }
      if (
        prior.path !== path ||
        !prior.directory ||
        !directory ||
        (prior.listed && listed)
      )
        return prior.path;
      prior.listed ||= listed;
    }
    return undefined;
  }
}
