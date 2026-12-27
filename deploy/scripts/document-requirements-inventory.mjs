import { promisify } from "node:util";
import { brotliCompress, constants, crc32, gunzipSync } from "node:zlib";

export const documentRequirementsInventoryMaxBytes = 2 * 1024 * 1024;
// The scan is compacted after the transfer from the container, so its limit
// covers the largest scan accepted below, in base64 with gzip overhead.
export const documentRequirementsTransferMaxBytes = 24 * 1024 * 1024;
// Match the reader in packages/renderer-core/src/document-requirements.ts.
const maxUncompressedBytes = 16 * 1024 * 1024;
const maxRows = 500_000;
const compress = promisify(brotliCompress);

function scan(runtime, capture, tool, ...args) {
  return capture([
    "run",
    "--rm",
    "--pull=never",
    "--network",
    "none",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,nodev,size=64m",
    "--entrypoint",
    tool,
    runtime,
    ...args,
  ]);
}

export async function recoveryDistributions(runtime, capture) {
  const names = await scan(
    runtime,
    capture,
    "tlmgr",
    "info",
    "--only-installed",
    "--data",
    "name",
  );
  return names
    .split(/\r?\n/)
    .map((name) => name.replace(/^name: /, ""))
    .filter(Boolean);
}

const tree = "/opt/texlive/2026/texmf-dist";
async function scanFonts(runtime, capture, format) {
  const listed = await scan(runtime, capture, "fc-list", "--format", format);
  const scanned = await scan(
    runtime,
    capture,
    "find",
    tree + "/fonts",
    "-type",
    "f",
    "(",
    "-name",
    "*.otf",
    "-o",
    "-name",
    "*.ttf",
    ")",
    "-exec",
    "fc-scan",
    "--format",
    format,
    "{}",
    "+",
  );
  return listed + scanned;
}

export async function recoveryInventory(runtime, capture) {
  const names = await recoveryDistributions(runtime, capture);
  const files = await scan(
    runtime,
    capture,
    "find",
    tree + "/tex",
    "-type",
    "f",
    "(",
    "-name",
    "*.sty",
    "-o",
    "-name",
    "*.cls",
    "-o",
    "-name",
    "*.tex",
    "-o",
    "-name",
    "*.lua",
    "-o",
    "-name",
    "*.bst",
    ")",
    "-printf",
    "%f\\n",
  );
  const fonts = await scanFonts(runtime, capture, "%{family}\\n");
  function sorted(lines) {
    return [...new Set(lines.filter((line) => line.trim()))]
      .sort()
      .map((line) => line + "\n")
      .join("");
  }
  return {
    packages: sorted([
      ...names,
      ...files.replace(/\.[^.\n]*$/gm, "").split("\n"),
    ]),
    fonts: sorted(fonts.split(/[,\n]/)),
  };
}

function inventoryRows(raw) {
  const rows = raw.split("\n", maxRows + 2);
  if (rows.at(-1) === "") rows.pop();
  if (rows.length > maxRows) throw new RangeError("Too many inventory rows");
  return rows;
}

// Guarded recovery only permits individual tools with fixed arguments.
async function recoveryRequirements(runtime, capture) {
  const names = await recoveryDistributions(runtime, capture);
  let raw = names.map((name) => `distribution\t${name}\n`).join("");
  for (const [kind, ext, directory] of [
    ["package", "sty", "tex"],
    ["class", "cls", "tex"],
    ["metric", "tfm", "fonts"],
    ["nfss", "fd", "tex"],
  ]) {
    const files = await scan(
      runtime,
      capture,
      "find",
      tree + "/" + directory,
      "-type",
      "f",
      "-name",
      "*." + ext,
      "-printf",
      kind + "\\t%f\\n",
    );
    if (kind === "metric" || kind === "nfss") {
      const rows = [...new Set(inventoryRows(files))].sort();
      if (rows.length) raw += rows.join("\n") + "\n";
    } else raw += files.replace(/\.(?:sty|cls)$/gm, "");
  }
  raw += await scanFonts(
    runtime,
    capture,
    "font\\t%{family}\\t%{style}\\t%{charset}\\n",
  );
  return raw;
}

function checkSize(entries, limit, label) {
  const size = Buffer.byteLength(entries);
  if (size > limit) {
    throw new RangeError(
      `Compressed document requirements inventory is ${size} bytes, exceeding the ${limit}-byte ${label} limit`,
    );
  }
}

async function scanRequirements(runtime, capture) {
  const entries = await scan(
    runtime,
    capture,
    "/bin/sh",
    "-ec",
    String.raw`
      scratch=$(mktemp -d)
      trap 'rm -rf -- "$scratch"' EXIT
      matches="$scratch/matches"
      entries="$scratch/entries"
      {
        installed=$(tlmgr info --only-installed --data name)
        printf '%s\n' "$installed" | sed 's/^name: //; /^$/d; s/^/distribution\t/'
        # Finish each traversal before reading its output so a partial scan fails under -e.
        find /opt/texlive/2026/texmf-dist/tex -type f -name '*.sty' -printf 'package\t%f\n' > "$matches"
        sed 's/\.sty$//' "$matches"
        find /opt/texlive/2026/texmf-dist/tex -type f -name '*.cls' -printf 'class\t%f\n' > "$matches"
        sed 's/\.cls$//' "$matches"
        # Optional ownership evidence from the installed TeX Live database.
        # Match paths before reducing them to names. Older images lack this file.
        owners=/opt/renderer/resource-inventory.tsv
        if [ -f "$owners" ] && command -v awk >/dev/null; then
          find /opt/texlive/2026/texmf-dist/tex -type f \( -name '*.sty' -o -name '*.cls' \) -print > "$matches"
          # As in compile.sh, conflicting owners or revisions make a path ambiguous.
          awk -F '\t' 'NR==FNR { files[$0]=1; next }
            NF==3 && ($1 in files) && $2 ~ /^[A-Za-z0-9._+-]+$/ {
              owner=$2 "\t" $3
              if (!($1 in owners)) order[++count]=$1
              else if (owners[$1]!=owner) ambiguous[$1]=1
              owners[$1]=owner
            }
            END {
              for (i=1; i<=count; i++) {
                path=order[i]
                if (path in ambiguous) continue
                split(owners[path], fields, "\t")
                kind=(path ~ /\.sty$/ ? "package" : "class")
                sub(/^.*\//,"",path); sub(/\.(sty|cls)$/,"",path)
                print "owner\t" fields[1] "\t" kind "\t" path
              }
            }' "$matches" "$owners"
        fi
        # These lookups use sets of basenames. Group related names for gzip.
        find /opt/texlive/2026/texmf-dist/fonts -type f -name '*.tfm' -printf 'metric\t%f\n' > "$matches"
        find /opt/texlive/2026/texmf-dist/tex -type f -name '*.fd' -printf 'nfss\t%f\n' >> "$matches"
        LC_ALL=C sort -u "$matches"
        fc-list --format 'font\t%{family}\t%{style}\t%{charset}\n'
        find /opt/texlive/2026/texmf-dist/fonts -type f \( -name '*.otf' -o -name '*.ttf' \) -print0 > "$matches"
        xargs -0 -r fc-scan --format 'font\t%{family}\t%{style}\t%{charset}\n' < "$matches"
      } > "$entries"
      size=$(wc -c < "$entries")
      if [ "$size" -gt ${maxUncompressedBytes} ]; then
        echo "Uncompressed document requirements inventory is $size bytes, exceeding the ${maxUncompressedBytes}-byte expansion limit" >&2
        exit 1
      fi
      # Bound Docker stdout using the tools already in the Runtime.
      gzip -9 -n -c "$entries" > "$scratch/entries.gz"
      base64 -w0 "$scratch/entries.gz"
    `,
  );
  checkSize(entries, documentRequirementsTransferMaxBytes, "transfer");
  const compressed = Buffer.from(entries, "base64");
  if (compressed.toString("base64") !== entries)
    throw new Error("Invalid inventory encoding");
  return gunzipSync(compressed, {
    maxOutputLength: maxUncompressedBytes,
    rejectGarbageAfterEnd: true,
  }).toString("utf8");
}

// Match the charset check in packages/renderer-core/src/document-requirements.ts.
function validCharset(charset) {
  return charset.split(" ").every((range) => {
    const match = /^([0-9a-f]{1,6})(?:-([0-9a-f]{1,6}))?$/i.exec(range);
    if (!match) return false;
    const lower = Number.parseInt(match[1], 16);
    const upper =
      match[2] === undefined ? lower : Number.parseInt(match[2], 16);
    return lower <= upper && upper <= 0x10ffff;
  });
}

// Some font files have line breaks in their names. Fontconfig prints all four
// fields for each face, so a shorter font row continues on the next line.
function joinedRows(raw) {
  const rows = [];
  for (const row of inventoryRows(raw)) {
    const last = rows.at(-1);
    if (last?.startsWith("font\t") && last.split("\t", 4).length < 4)
      rows[rows.length - 1] += " " + row;
    else rows.push(row);
  }
  return rows;
}

// Keep the first occurrence of each face. Only adjacent faces with identical
// families and coverage can share styles without changing lookup preference.
function compactScan(raw, owners) {
  if (Buffer.byteLength(raw) > maxUncompressedBytes)
    throw new RangeError(
      "Uncompressed document requirements inventory exceeds the expansion limit",
    );
  const seen = new Set();
  const result = [];
  let previous;
  let indexed = 0;
  for (const row of joinedRows(raw)) {
    if (!row.startsWith("font\t")) {
      previous = undefined;
      // Fonts come last. Any other row after them is part of a font name.
      if (!seen.size && row.startsWith("owner\t")) owners.add(row.slice(6));
      else if (!seen.size) result.push(row);
      continue;
    }
    if (seen.has(row)) continue;
    seen.add(row);
    const fields = row.replace(/[\0\r]/g, "").split("\t", 5);
    const [, family, styles, charset] = fields;
    // Fontconfig can return empty or unusual properties. The reader rejects an
    // inventory with such a face, so leave out only that face.
    if (
      fields.length !== 4 ||
      !family ||
      !styles ||
      !charset ||
      !validCharset(charset)
    ) {
      previous = undefined;
      continue;
    }
    indexed++;
    if (previous?.[1] === family && previous[3] === charset) {
      previous[2] += "," + styles;
    } else {
      previous = fields;
      result.push(fields);
    }
  }
  if (seen.size && !indexed)
    throw new Error("No font in the Runtime could be indexed");
  return (
    result
      .map((row) => (Array.isArray(row) ? row.join("\t") : row))
      .join("\n") + "\n"
  );
}

export async function collectDocumentRequirementsInventory(
  runtime,
  dockerCapture,
) {
  const raw = globalThis[Symbol.for("latex-renderer.runRecovery")]
    ? await recoveryRequirements(runtime, dockerCapture)
    : await scanRequirements(runtime, dockerCapture);
  // A single CJK charset can exceed gzip's 32 KiB history. Brotli can reuse
  // distant ranges without reordering faces or introducing row references.
  const owners = new Set();
  const data = Buffer.from(compactScan(raw, owners));
  const compressed = await compress(data, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 9 },
  });
  const entries = compressed.toString("base64");
  checkSize(entries, documentRequirementsInventoryMaxBytes, "storage");
  // Keep v3 entries readable by earlier versions and give the required data priority.
  const inventory = { version: 3, runtime, entries, crc32: crc32(data) };
  if (owners.size) {
    const ownership = [...owners].join("\n");
    const file =
      JSON.stringify({
        ...inventory,
        ownership,
        ownershipCrc32: crc32(ownership),
      }) + "\n";
    if (Buffer.byteLength(file) <= documentRequirementsInventoryMaxBytes)
      return file;
  }
  return JSON.stringify(inventory) + "\n";
}
