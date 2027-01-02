import type { PdfSyncQuery } from "@latex-renderer/contracts";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";

/** The most recorded spellings of one Source file that are queried. */
export const maxSyncInputSpellings = 4;
/** Bytes of SyncTeX output read; later output is dropped as truncated. */
export const maxSyncResultBytes = 32_768;
const maxSyncMapLineBytes = 8192;
// The 50 s inspection timer also covers creating, starting and removing the
// container. The lookup takes at most 5 s and the source_to_pdf queries
// share 32 s, at most 10 s each plus a 1 s kill grace, so every query
// finishes within 5 + 4 * (8 + 1) = 41 s, leaving the rest for the container.
const syncQuerySeconds = 32;
// Added to the answer when the map or a recorded spelling was not fully read.
const incompleteSearchLine = "SyncTeX search incomplete";

// Prints, in map order, each distinct original spelling of the SyncTeX input
// records whose canonical Source path equals SYNC_PATH. The path comes from
// the environment because awk -v rewrites backslash escapes. The canonical
// form matches canonicalSyncInputPath below.
export const syncInputLookupProgram = String.raw`
/^${incompleteSearchLine}$/ { exit 3 }
BEGIN { path = ENVIRON["SYNC_PATH"]; root = "/work/input/"; count = 0 }
/^Input:[0-9]+:/ {
  sub(/^Input:[0-9]+:/, "");
  candidate = $0;
  if (substr(candidate, 1, length(root)) == root) {
    candidate = substr(candidate, length(root) + 1);
    sub(/^\/+/, "", candidate);
  }
  while (candidate ~ /^\.\/+/) sub(/^\.\/+/, "", candidate);
  if (candidate == path && !($0 in seen)) {
    seen[$0] = 1;
    print;
    if (++count == ${maxSyncInputSpellings}) exit;
  }
}
`;

export const syncProgram = String.raw`
umask 0007
export LC_ALL=C.UTF-8
cd /work/input
case "$1" in
  pdf_to_source) timeout -k 2 10 synctex edit -o "$2:/mnt/pdf/result.pdf" ;;
  source_to_pdf)
    # The CLI can fall back to a basename. First require the selected exact
    # relative path in the map, so a similarly named file cannot stand in.
    # One file can be recorded under several equivalent spellings; query
    # each within a shared time budget. A failed query's output is dropped
    # without discarding the others; the lookup fails only when all fail.
    # A file is recorded where TeX first opens it, which can be anywhere in
    # the map, so the whole map is streamed within the time limit. cut bounds
    # the memory one line can take.
    incomplete=0
    recorded=$({
      timeout -k 1 4 gzip -cd /mnt/pdf/result.synctex.gz ||
        printf '\n%s\n' '${incompleteSearchLine}'
    } | LC_ALL=C cut -b 1-${maxSyncMapLineBytes} |
      SYNC_PATH="$3" awk '${syncInputLookupProgram}') || incomplete=1
    count=0
    while IFS= read -r input; do
      if [ -n "$input" ]; then count=$((count + 1)); fi
    done <<SPELLINGS
$recorded
SPELLINGS
    if [ "$count" -gt 0 ]; then
      seconds=$((${syncQuerySeconds} / count))
      if [ "$seconds" -gt 10 ]; then seconds=10; fi
      succeeded=0
      while IFS= read -r input; do
        if [ -n "$input" ] &&
          answer=$(timeout -k 1 "$seconds" synctex view -i "$2:0:$input" -o /mnt/pdf/result.pdf); then
          printf '%s\n' "$answer"
          succeeded=$((succeeded + 1))
        fi
      done <<SPELLINGS
$recorded
SPELLINGS
      if [ "$succeeded" -eq 0 ]; then exit 70; fi
      if [ "$succeeded" -lt "$count" ]; then incomplete=1; fi
    fi
    if [ "$incomplete" -eq 1 ]; then
      printf '%s\n' '${incompleteSearchLine}'
    fi
    ;;
  *) exit 64 ;;
esac > /work/output/source-map-result
`;

export function syncArguments(query: PdfSyncQuery): string[] {
  return query.direction === "pdf_to_source"
    ? [
        query.direction,
        `${query.page}:${query.x.toFixed(5)}:${query.y.toFixed(5)}`,
      ]
    : [query.direction, String(query.line), query.path];
}

export async function readSyncResult(
  directory: string,
  query: PdfSyncQuery,
  allowedPaths: ReadonlySet<string>,
) {
  const path = join(directory, "source-map-result");
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1)
    throw new Error("Invalid SyncTeX response");
  // Several spellings can each print a block. Read a bounded prefix and keep
  // its complete blocks rather than rejecting the whole answer.
  // O_NONBLOCK keeps a replaced FIFO from blocking the open; the opened
  // handle is then checked again, so only the regular file is read.
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const opened = await file.stat();
    if (!opened.isFile() || opened.nlink !== 1)
      throw new Error("Invalid SyncTeX response");
    const buffer = Buffer.alloc(maxSyncResultBytes + 1);
    let bytesRead = 0;
    // A read can return fewer bytes than asked; continue to the limit or EOF.
    while (bytesRead < buffer.length) {
      const { bytesRead: count } = await file.read(
        buffer,
        bytesRead,
        buffer.length - bytesRead,
        bytesRead,
      );
      if (count === 0) break;
      bytesRead += count;
    }
    const clipped = bytesRead > maxSyncResultBytes;
    return parseSyncResult(
      buffer
        .subarray(0, Math.min(bytesRead, maxSyncResultBytes))
        .toString("utf8"),
      query,
      allowedPaths,
      clipped,
    );
  } finally {
    await file.close();
  }
}

export function parseSyncResult(
  text: string,
  query: PdfSyncQuery,
  allowedPaths: ReadonlySet<string>,
  clipped = false,
) {
  // Each queried spelling prints its own block; merge them in order.
  const rows = Array.from(
    text.matchAll(
      /^SyncTeX result begin\r?\n([\s\S]*?)^SyncTeX result end\r?$/gm,
    ),
    (match) => match[1]?.split(/^Output:[^\n]*\n/m).slice(1) ?? [],
  ).flat();
  const sources: Array<{ path: string; line: number; column: number | null }> =
    [];
  const locations: Array<{ page: number; x: number; y: number }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const value = (key: string) =>
      row
        .split(/\r?\n/)
        .find((line) => line.startsWith(key + ":"))
        ?.slice(key.length + 1);
    if (query.direction === "pdf_to_source") {
      const input = value("Input");
      const path =
        input === undefined ? undefined : canonicalSyncInputPath(input);
      const line = numeric(value("Line"));
      const column = numeric(value("Column"));
      if (
        path === undefined ||
        !allowedPaths.has(path) ||
        !Number.isSafeInteger(line) ||
        line < 1
      )
        continue;
      const item = {
        path,
        line,
        column: Number.isSafeInteger(column) && column > 0 ? column : null,
      };
      const key = JSON.stringify(item);
      if (!seen.has(key)) sources.push(item);
      seen.add(key);
    } else {
      const page = numeric(value("Page")),
        x = numeric(value("x")),
        y = numeric(value("y"));
      if (
        !Number.isSafeInteger(page) ||
        page < 1 ||
        page > 100 ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        x < 0 ||
        y < 0 ||
        x > 12000 ||
        y > 12000
      )
        continue;
      const item = { page, x, y };
      const key = JSON.stringify(item);
      if (!seen.has(key)) locations.push(item);
      seen.add(key);
    }
  }
  return {
    evidence: "canonical_synctex" as const,
    state: seen.size > 0 ? ("candidate" as const) : ("unknown" as const),
    coordinateSystem: "unrotated_page_points_top_left" as const,
    sources: sources.slice(0, 16),
    locations: locations.slice(0, 16),
    truncated:
      clipped ||
      text.split("\n").includes(incompleteSearchLine) ||
      seen.size > 16,
  };
}

/**
 * Removes the equivalent leading spellings SyncTeX can record for a Source
 * file: one absolute `/work/input/` root, then any `./` segments. Other
 * segments are kept unchanged, so callers still need an exact allowed-path
 * match and a `..` or absolute remainder never names a Source file.
 */
export function canonicalSyncInputPath(input: string): string {
  let path = input;
  if (path.startsWith("/work/input/"))
    path = path.slice("/work/input/".length).replace(/^\/+/, "");
  return path.replace(/^(?:\.\/+)+/, "");
}

function numeric(value: string | undefined): number {
  if (value === undefined || !/^-?\d+(?:\.\d+)?$/.test(value)) return NaN;
  return Number(value);
}
