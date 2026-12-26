import { gzipSync } from "node:zlib";

export const documentRequirementsInventoryMaxBytes = 2 * 1024 * 1024;
// Keep the uncompressed scan within the reader's version 2 expansion limit.
const maxUncompressedBytes = 16 * 1024 * 1024;

// The guarded Docker policy excludes shell entrypoints. Run the same
// inventory tools directly and combine their output in the verified module.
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
    const values = new Map();
    for (const line of lines) {
      const key = line.replace(/[a-z]/g, (ch) => ch.toUpperCase());
      if (line.trim() && !values.has(key)) values.set(key, line);
    }
    return [...values.keys()]
      .sort()
      .map((key) => values.get(key) + "\n")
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

async function recoveryRequirements(runtime, capture) {
  const names = await recoveryDistributions(runtime, capture);
  let raw = names.map((name) => `distribution\t${name}\n`).join("");
  for (const [kind, ext] of [
    ["package", "sty"],
    ["class", "cls"],
  ]) {
    const files = await scan(
      runtime,
      capture,
      "find",
      tree + "/tex",
      "-type",
      "f",
      "-name",
      "*." + ext,
      "-printf",
      kind + "\\t%f\\n",
    );
    raw += files.replace(/\.(?:sty|cls)$/gm, "");
  }
  raw += await scanFonts(
    runtime,
    capture,
    "font\\t%{family}\\t%{style}\\t%{charset}\\n",
  );
  if (Buffer.byteLength(raw) > maxUncompressedBytes)
    throw new RangeError(
      "Uncompressed document requirements inventory exceeds the expansion limit",
    );
  return gzipSync(raw).toString("base64");
}

export async function collectDocumentRequirementsInventory(
  runtime,
  dockerCapture,
) {
  const entries = globalThis[Symbol.for("latex-renderer.runRecovery")]
    ? await recoveryRequirements(runtime, dockerCapture)
    : await dockerCapture([
        "run",
        "--rm",
        "--pull=never",
        "--network",
        "none",
        "--read-only",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=64m",
        "--entrypoint",
        "/bin/sh",
        runtime,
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
      # A CJK charset can exceed the gzip window. Preserve face preference
      # order and only share a style list for identical families and coverage.
      LC_ALL=C awk -F '\t' '
        function flush() {
          if (family != "") print "font", family, styles, charset
          family = ""
        }
        BEGIN { OFS = FS }
        $1 == "font" && NF == 4 && $2 != "" && $3 != "" && $4 != "" {
          if (seen[$0]++) next
          if ((family FS charset) == ($2 FS $4)) {
            styles = styles "," $3
            next
          }
          flush()
          family = $2
          styles = $3
          charset = $4
          next
        }
        { flush(); print }
        END { flush() }
      ' "$entries" > "$scratch/compact"
      gzip -9 -n -c "$scratch/compact" > "$scratch/entries.gz"
      base64 -w0 "$scratch/entries.gz"
    `,
      ]);
  const size = Buffer.byteLength(entries);
  if (size > documentRequirementsInventoryMaxBytes) {
    throw new RangeError(
      `Compressed document requirements inventory is ${size} bytes, exceeding the ${documentRequirementsInventoryMaxBytes}-byte capture limit`,
    );
  }
  return JSON.stringify({ version: 2, runtime, entries }) + "\n";
}
