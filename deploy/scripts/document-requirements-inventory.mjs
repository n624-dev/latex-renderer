export const documentRequirementsInventoryMaxBytes = 2 * 1024 * 1024;
// Keep the uncompressed scan within the reader's version 2 expansion limit.
const maxUncompressedBytes = 16 * 1024 * 1024;

export async function collectDocumentRequirementsInventory(
  runtime,
  dockerCapture,
) {
  const entries = await dockerCapture([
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
        fc-list --format 'font\t%{family}\t%{style}\t%{charset}\n'
        find /opt/texlive/2026/texmf-dist/fonts -type f \( -name '*.otf' -o -name '*.ttf' \) -print0 > "$matches"
        xargs -0 -r fc-scan --format 'font\t%{family}\t%{style}\t%{charset}\n' < "$matches"
      } > "$entries"
      size=$(wc -c < "$entries")
      if [ "$size" -gt ${maxUncompressedBytes} ]; then
        echo "Uncompressed document requirements inventory is $size bytes, exceeding the ${maxUncompressedBytes}-byte expansion limit" >&2
        exit 1
      fi
      # Compress repeated font charsets before they reach Docker's stdout capture.
      gzip -n -c "$entries" > "$scratch/entries.gz"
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
