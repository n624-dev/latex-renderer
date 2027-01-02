import { AppError } from "@latex-renderer/shared";
import { createHash } from "node:crypto";
import type { FontBlob } from "@latex-renderer/contracts/font-supply";
import { sourcePathIssue } from "@latex-renderer/shared/source-path";

export interface DebianTarget {
  suite: string;
  codename: string;
  architecture: "amd64" | "arm64";
}

export interface DebianPackage {
  architecture: DebianTarget["architecture"] | "all";
  version: string;
  filename: string;
  artifact: FontBlob;
}

const invalid = () => new Error("Invalid Debian font metadata");
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// One LF-framed deb822 paragraph. A continuation never becomes a second
// field or the start of a new stanza. Never unfold a decision field.
function paragraph(bytes: Buffer, kind: "release" | "package") {
  const limit = kind === "release" ? 16384 : 256;
  const text = decoder.decode(bytes);
  if (/(?![\t\n])\p{Cc}/u.test(text)) throw invalid();
  const fields = new Map<string, string>();
  const hashes: string[] = [];
  let name = "";
  const lines = text.split("\n", limit + 1);
  if (lines.length > limit) throw invalid();
  for (const line of lines) {
    // Large metapackages can list many dependencies or virtual packages.
    // These ignored fields still have to fit in the bounded paragraph.
    if (
      !line ||
      (line.length > 16384 &&
        (kind !== "package" || !/^(?:Depends|Provides): /i.test(line)))
    )
      throw invalid();
    if (/^[ \t]/.test(line)) {
      if (!name || !line.trim()) throw invalid();
      if (name === "sha256") hashes.push(line);
      else fields.set(name, "");
      continue;
    }
    const match = /^([a-zA-Z0-9][a-zA-Z0-9-]{0,63}):(?: (.*))?$/.exec(line);
    if (!match?.[1]) throw invalid();
    name = match[1].toLowerCase();
    if (fields.has(name)) throw invalid();
    fields.set(name, match[2] ?? "");
  }
  function field(key: string) {
    const value = fields.get(key);
    if (!value || value.trim() !== value) throw invalid();
    return value;
  }
  return { field, fields, hashes };
}

function timestamp(value: string) {
  const time = Date.parse(value);
  if (
    !Number.isSafeInteger(time) ||
    new Date(time).toUTCString().replace(/GMT$/, "UTC") !== value
  )
    throw invalid();
  return time;
}

function uniqueToken(value: string, token: string) {
  const tokens = value.split(" ");
  return (
    !tokens.includes("") &&
    new Set(tokens).size === tokens.length &&
    tokens.includes(token)
  );
}

export function debianRelease(
  bytes: Buffer,
  target: DebianTarget,
  indexPath: string,
) {
  if (bytes.at(-1) !== 10) throw invalid();
  const { field, fields, hashes } = paragraph(bytes.subarray(0, -1), "release");
  if (
    field("origin") !== "Debian" ||
    field("label") !== "Debian" ||
    field("suite") !== target.suite ||
    field("codename") !== target.codename ||
    !uniqueToken(field("components"), "main") ||
    !uniqueToken(field("architectures"), target.architecture) ||
    fields.get("sha256") !== ""
  )
    throw invalid();
  const date = timestamp(field("date"));
  const validUntil = timestamp(field("valid-until"));
  const seen = new Set<string>();
  let index: FontBlob | undefined;
  for (const line of hashes) {
    const match =
      /^ +([a-f0-9]{64}) +(0|[1-9][0-9]{0,14}) +([A-Za-z0-9_.+~@-]+(?:\/[A-Za-z0-9_.+~@-]+)*)$/.exec(
        line,
      );
    const path = match?.[3];
    if (
      !match?.[1] ||
      !path ||
      path.length > 512 ||
      sourcePathIssue(path) ||
      seen.has(path)
    )
      throw invalid();
    seen.add(path);
    if (path === indexPath)
      index = { sha256: match[1], size: Number(match[2]) };
  }
  if (!index?.size) throw invalid();
  return { date, validUntil, index };
}

export type DebianIndex =
  { bytes: Uint8Array } | { chunks: Iterable<Uint8Array> };
export const maxBufferedIndex = 64 * 1024 ** 2;

// Hash and parse the same private bytes, even if the reader reuses its
// buffer. A yielded paragraph is valid only until the next iteration.
function* paragraphs(input: DebianIndex, pin: FontBlob) {
  const buffered = "bytes" in input;
  if (pin.size > (buffered ? maxBufferedIndex : 256 * 1024 ** 2))
    throw invalid();
  const hash = createHash("sha256");
  const window = Buffer.alloc(128 * 1024 + 2);
  let total = 0;
  let used = 0;
  let count = 0;
  for (const chunk of buffered ? [input.bytes] : input.chunks) {
    if (
      !(chunk instanceof Uint8Array) ||
      !chunk.length ||
      (!buffered && chunk.length > 1024 ** 2) ||
      ++count > 65536 ||
      chunk.length > pin.size - total
    )
      throw invalid();
    total += chunk.length;
    for (let offset = 0; offset < chunk.length;) {
      const length = Math.min(window.length - used, chunk.length - offset);
      window.set(chunk.subarray(offset, offset + length), used);
      hash.update(window.subarray(used, used + length));
      offset += length;
      // The two LFs can straddle reads. Only rescan the last old byte.
      let search = Math.max(0, used - 1);
      used += length;
      const bytes = window.subarray(0, used);
      let start = 0;
      for (;;) {
        const end = bytes.indexOf("\n\n", search);
        if (end < 0) break;
        yield bytes.subarray(start, end);
        start = search = end + 2;
      }
      if (start) window.copyWithin(0, start, used);
      used -= start;
      if (used === window.length) throw invalid();
    }
  }
  if (used || total !== pin.size || hash.digest("hex") !== pin.sha256)
    throw invalid();
}

function* scanPackages(
  input: DebianIndex,
  index: FontBlob,
  architecture: DebianTarget["architecture"],
) {
  let count = 0;
  for (const bytes of paragraphs(input, index)) {
    if (++count > 100_000) throw invalid();
    const { field, fields, hashes } = paragraph(bytes, "package");
    const name = field("package");
    const arch = field("architecture");
    if (arch !== "all" && arch !== "amd64" && arch !== "arm64") throw invalid();
    const filename = field("filename");
    const version = field("version");
    const size = field("size");
    const digest = field("sha256");
    if (
      !/^[a-z0-9][a-z0-9+.-]{1,254}$/.test(name) ||
      (arch !== architecture && arch !== "all") ||
      !filename.startsWith("pool/main/") ||
      filename.length > 512 ||
      !/^[a-zA-Z0-9+._~/-]+\.deb$/.test(filename) ||
      sourcePathIssue(filename) ||
      !/^[1-9][0-9]{0,14}$/.test(size) ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      hashes.length
    )
      throw invalid();
    function checkSource() {
      const source = fields.has("source") ? field("source") : name;
      const sourceName =
        /^([a-z0-9][a-z0-9+.-]{1,254})(?: \([0-9][a-zA-Z0-9.+:~-]*\))?$/.exec(
          source,
        )?.[1];
      if (!sourceName || field("section") !== "fonts") throw invalid();
      const prefix = sourceName.slice(0, sourceName.startsWith("lib") ? 4 : 1);
      const fileVersion = version.replace(/^[0-9]+:/, "");
      if (
        !/^(?:[1-9][0-9]*:)?[0-9][a-zA-Z0-9.+~-]{0,126}$/.test(version) ||
        filename !==
          `pool/main/${prefix}/${sourceName}/${name}_${fileVersion}_${arch}.deb`
      )
        throw invalid();
    }
    yield {
      fonts: fields.get("section") === "fonts",
      name,
      arch,
      filename,
      version,
      size,
      digest,
      checkSource,
    } as const;
  }
}

// Keep names only after exhausting the same digest-checked stream as acquisition.
export function debianFontNames(
  input: DebianIndex,
  index: FontBlob,
  architecture: DebianTarget["architecture"],
  check: () => void,
) {
  const names = new Set<string>();
  const seen = new Set<string>();
  const ambiguous = new Set<string>();

  let count = 0;
  for (const row of scanPackages(input, index, architecture)) {
    if (++count % 256 === 0) check();
    // Detach small ASCII keys so slices cannot retain entire paragraphs.
    const name = Buffer.from(row.name, "ascii").toString("ascii");
    const basename = row.filename.slice(row.filename.lastIndexOf("/") + 1);
    const separator = basename.indexOf("_");
    if (separator > 0 && !basename.startsWith(name + "_"))
      ambiguous.add(
        Buffer.from(basename.slice(0, separator), "ascii").toString("ascii"),
      );
    if (name.length > 127) continue;
    if (seen.has(name)) ambiguous.add(name);
    seen.add(name);
    if (!row.fonts) continue;
    row.checkSource();
    names.add(name);
  }
  check();

  const result = Array.from(names)
    .filter((name) => !ambiguous.has(name))
    .sort();
  if (result.length > 10000) throw invalid();
  return result;
}

// No package or path escapes before the complete signed stream has matched.
export function findDebianFont(
  input: DebianIndex,
  index: FontBlob,
  architecture: DebianTarget["architecture"],
  packageName: string,
  check: () => void,
): DebianPackage {
  let found: DebianPackage | undefined;
  const paths = new Set<string>();
  let count = 0;
  for (const row of scanPackages(input, index, architecture)) {
    if (++count % 256 === 0) check();
    const { name, filename, arch, version, size, digest } = row;
    // Include aliases even if the binary belongs to a differently named source.
    if (
      !filename
        .slice(filename.lastIndexOf("/") + 1)
        .startsWith(packageName + "_") &&
      name !== packageName
    )
      continue;
    if (paths.has(filename)) throw invalid();
    paths.add(filename);
    if (name !== packageName) continue;
    row.checkSource();
    if (found) throw invalid();
    found = {
      architecture: arch,
      version,
      filename,
      artifact: { size: Number(size), sha256: digest },
    };
  }
  check();
  if (!found) throw new AppError("FONT_FETCH_MISSING", "Font not found", 404);
  return found;
}

// Walk the whole index, even after finding every review.
// A second version, architecture or alias for a chosen path is ambiguous.
export function checkDebianPackages(
  input: DebianIndex,
  index: FontBlob,
  architecture: DebianTarget["architecture"],
  approved: ReadonlyMap<string, DebianPackage>,
) {
  const missing = new Set(approved.keys());
  const paths = new Set(Array.from(approved.values(), (p) => p.filename));
  for (const {
    name,
    arch,
    filename,
    version,
    size,
    digest,
    checkSource,
  } of scanPackages(input, index, architecture)) {
    const pin = approved.get(name);
    if (!pin) {
      if (paths.has(filename)) throw invalid();
      continue;
    }
    checkSource();
    if (
      !missing.delete(name) ||
      arch !== pin.architecture ||
      version !== pin.version ||
      filename !== pin.filename ||
      size !== String(pin.artifact.size) ||
      digest !== pin.artifact.sha256
    )
      throw invalid();
  }
  if (missing.size) throw invalid();
}
