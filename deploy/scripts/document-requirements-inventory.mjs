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
      installed=$(tlmgr info --only-installed --data name)
      printf '%s\n' "$installed" | sed 's/^name: //; /^$/d; s/^/distribution\t/'
      # Finish each traversal before reading its output so a partial scan fails under -e.
      matches=$(mktemp)
      trap 'rm -f -- "$matches"' EXIT
      find /opt/texlive/2026/texmf-dist/tex -type f -name '*.sty' -printf 'package\t%f\n' > "$matches"
      sed 's/\.sty$//' "$matches"
      find /opt/texlive/2026/texmf-dist/tex -type f -name '*.cls' -printf 'class\t%f\n' > "$matches"
      sed 's/\.cls$//' "$matches"
      fc-list --format 'font\t%{family}\t%{style}\t%{charset}\n'
      find /opt/texlive/2026/texmf-dist/fonts -type f \( -name '*.otf' -o -name '*.ttf' \) -print0 > "$matches"
      xargs -0 -r fc-scan --format 'font\t%{family}\t%{style}\t%{charset}\n' < "$matches"
    `,
  ]);
  if (Buffer.byteLength(entries) > 2 * 1024 * 1024) return null;
  return JSON.stringify({ version: 1, runtime, entries }) + "\n";
}
