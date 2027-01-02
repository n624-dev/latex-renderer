import { join } from "node:path";
import { isFontFilename } from "@latex-renderer/contracts";
import {
  assertDistinctFontFaces,
  type FontFace,
  verifyStorageFile,
  type RendererDatabase,
} from "@latex-renderer/database";
import { AppError } from "@latex-renderer/shared";

export interface RenderFont {
  path: string;
  sha256: string;
  filename: string;
  faces: FontFace[];
}

// Disabled versions stay readable for previously accepted work. A missing
// registration must not disappear from this result through an inner join.
export async function renderFonts(
  db: RendererDatabase,
  root: string,
  jobId: string,
) {
  const rows = db.fonts.forJob(jobId);
  if (!rows.length)
    throw new AppError("FONT_UNAVAILABLE", "Selected fonts are missing", 422);
  const fonts: RenderFont[] = [];
  let remaining = 64 * 1024 ** 2;
  if (rows.length > 64)
    throw new AppError("FONT_LIMIT", "Selected families exceed 64 files", 422);
  for (const { filename, faces_json, sha256, size } of rows) {
    if (
      typeof filename !== "string" ||
      !isFontFilename(filename) ||
      typeof sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > 32 * 1024 ** 2 ||
      size > remaining ||
      /[,"\r\n]/.test(root)
    )
      throw new AppError(
        "FONT_UNAVAILABLE",
        "Selected font is missing or inaccessible",
        422,
      );
    remaining -= size;
    const key = "fonts/" + sha256;
    try {
      await verifyStorageFile(root, key, { sha256, size }, "Font");
    } catch {
      throw new AppError(
        "FONT_UNAVAILABLE",
        `Selected font is missing or damaged: ${filename}`,
        422,
      );
    }
    const faces = JSON.parse(String(faces_json)) as FontFace[];
    if (
      !Array.isArray(faces) ||
      !faces.length ||
      faces.length > 32 ||
      faces.some((face, i) => face.index !== i)
    )
      throw new AppError(
        "FONT_UNAVAILABLE",
        "Selected font is missing or unavailable",
        422,
      );
    fonts.push({
      filename,
      sha256,
      path: join(root, key),
      faces,
    });
  }
  assertDistinctFontFaces(fonts);
  // Linux limits the arguments of one command. Fail clearly before Docker does.
  if (Buffer.byteLength(fontCommand(fonts, []).join("\0")) > 1_000_000)
    throw new AppError(
      "FONT_CONFLICT",
      "Selected font names are too long",
      422,
    );
  return fonts;
}

// Use the existing image and its private tmpfs. No font metadata is shell
// source. Arguments are passed positionally and never evaluated.
const prepare = String.raw`
fail() { printf '%s\n' 'Selected font is missing, ambiguous or unsupported by this runtime' >&2; exit 78; }
cd /tmp
export HOME=/tmp/home TEXMFVAR=/tmp/texlive/texmf-var TEXMFCACHE=/tmp/texlive/texmf-var:/opt/texlive/2026/texmf-var
mkdir -p "$HOME" "$TEXMFVAR"
compile=$1
count=$2
shift 2
# Check what Docker actually mounted, even when the daemon has a different
# storage view or the file changed after the Worker's preflight.
while [ "$count" -gt 0 ]; do
  printf '%s  %s\n' "$1" "$2" | sha256sum -c --status - || fail
  shift 2
  count=$((count - 1))
done
fc-list -f '%{family}\n' > /tmp/installed || fail
luaotfload-tool --list='*' --fields=familyname >> /tmp/installed 2>/dev/null || fail
printf '%s\n' '<fontconfig><include>/etc/fonts/fonts.conf</include><dir>/work/fonts</dir><cachedir>/tmp/font-cache</cachedir></fontconfig>' >/tmp/job-fonts.conf
for file in /work/fonts/*; do
  base=$(basename "$file")
  test -r "$file" && test ! -w "$file" || fail
  test -z "$(kpsewhich "$base")" || fail
  match=$(find /work/input -iname "$base" -print -quit) || fail
  test -z "$match" || fail
done
export FONTCONFIG_FILE=/tmp/job-fonts.conf
while [ "$#" -gt 0 ]; do
  family=$1
  pattern=$2
  expected=$3
  shift 3
  FAMILY="$family" awk -F, '
    function key(x) { gsub(/[- _.]/,"",x); return tolower(x) }
    { for(i=1;i<=NF;i++) if(key($i)==key(ENVIRON["FAMILY"])) exit 1 }
  ' /tmp/installed || fail
  test "$(fc-match -f '%{file}#%{index}' -- "$pattern")" = "$expected" || fail
done
export OSFONTDIR=/work/fonts TTFONTS=/work/fonts: OPENTYPEFONTS=/work/fonts:
cd /work/input
exec "$compile"
`;

// Escape fontconfig pattern separators independently of shell quoting.
function patternValue(name: string) {
  return name.replace(/[\\,:=-]/g, "\\$&");
}

export function fontCommand(fonts: readonly RenderFont[], command: string[]) {
  return [
    "/bin/sh",
    "-ec",
    prepare,
    "render-fonts",
    ...command,
    String(fonts.length),
    ...fonts.flatMap(({ filename, sha256 }) => [
      sha256,
      "/work/fonts/" + filename,
    ]),
    ...fonts.flatMap((font) =>
      font.faces.flatMap((face) =>
        [...new Set([face.family, face.legacyFamily ?? face.family])].flatMap(
          (family) => [
            family,
            patternValue(family) + ":style=" + patternValue(face.style),
            "/work/fonts/" + font.filename + "#" + String(face.index),
          ],
        ),
      ),
    ),
  ];
}
