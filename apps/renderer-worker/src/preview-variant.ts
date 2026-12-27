import { open } from "node:fs/promises";
import { constants } from "node:fs";
import {
  previewRelativePath,
  previewResolutionLimits,
  type PreviewResolution,
  type PreviewResolutionLimits,
  type PreviewSize,
} from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";

export const previewVariantTimeoutMs = 75_000;

// Runs in the pinned Runtime of the PDF, as page crops do, so Runtimes built
// before this program can use it too. The page box is the one the default
// preview uses. pdftoppm applies -scale-to-x/-y before the page rotation and
// can round a derived side up by one pixel, so both sides are given here.
export const previewVariantProgram = String.raw`
umask 0007
export LC_ALL=C.UTF-8
page=$1 mode=$2 value=$3 output=$4 max_edge=$5 max_pixels=$6 max_bytes=$7 planned_width=$8 planned_height=$9
pdf=/work/pdf/result.pdf
cd /work/output
[ -f "$pdf" ] || exit 79
for tool in pdfinfo pdftoppm awk od; do
  command -v "$tool" > /dev/null || exit 78
done
started=$(date +%s)
timeout -k 2 8 pdfinfo -f "$page" -l "$page" -box "$pdf" > /tmp/page-geometry
pixels=$(awk -v page="$page" -v mode="$mode" -v value="$value" '
  function up(n) { return n>int(n)+0.000001 ? int(n)+1 : (n<1 ? 1 : int(n)) }
  $1=="Page" && $2==page && $3=="MediaBox:" { w=$6-$4; h=$7-$5 }
  $1=="Page" && $2==page && $3=="rot:" { rot=$4 }
  END {
    if (!(w>0 && h>0)) exit 1
    turned=(rot==90 || rot==270)
    if (turned) { t=w; w=h; h=t }
    if (mode=="dpi") { pw=up(w*value/72); ph=up(h*value/72) }
    else {
      if (mode=="longEdgePx") mode=(w>=h ? "widthPx" : "heightPx")
      if (mode=="widthPx") { pw=value; ph=up(value*h/w) }
      else if (mode=="heightPx") { ph=value; pw=up(value*w/h) }
      else exit 1
    }
    printf "%.0f %.0f %d\n",pw,ph,turned
  }
' /tmp/page-geometry)
set -- $pixels
width=$1 height=$2 turned=$3
# Refuse before any image memory is allocated.
awk -v w="$width" -v h="$height" -v edge="$max_edge" -v pixels="$max_pixels" \
  'BEGIN { exit !(w<=edge && h<=edge && w*h<=pixels) }' || exit 75
printf '%s %s\n' "$width" "$height" > geometry
# For measured pages use both final sides, also at a chosen DPI. This
# avoids re-rounding unprinted fractional points inside Poppler. Clip any
# extra row/column caused by floating-point scaling.
if [ "$mode" = dpi ] && [ "$planned_width" = 0 ]; then
  set -- -r "$value"
elif [ "$turned" = 1 ]; then
  set -- -scale-to-x "$height" -scale-to-y "$width"
else
  set -- -scale-to-x "$width" -scale-to-y "$height"
fi
if [ "$planned_width" != 0 ]; then
  [ "$width" = "$planned_width" ] && [ "$height" = "$planned_height" ] || exit 71
  set -- "$@" -W "$width" -H "$height"
fi
mkdir -p "$(dirname "$output")"
converting=$(date +%s)
status=0
timeout -s TERM -k 2 60 pdftoppm -f "$page" -l "$page" -singlefile -png "$@" \
  "$pdf" "${"$"}{output%.png}" > compile.log 2>&1 || status=$?
elapsed=$(($(date +%s)-converting))
printf 'RENDERER_METRIC stage=preview_page elapsed_seconds=%s memory_peak_bytes=%s cpu_usage_usec=%s\n' \
  "$(($(date +%s)-started))" \
  "$(cat /sys/fs/cgroup/memory.peak 2>/dev/null || printf unknown)" \
  "$(awk '$1=="usage_usec" {print $2}' /sys/fs/cgroup/cpu.stat 2>/dev/null || printf unknown)" >> compile.log
[ "$status" != 124 ] || exit 76
# SIGKILL comes from the timeout above or from the container memory limit.
if [ "$status" = 137 ]; then
  [ "$elapsed" -lt 60 ] || exit 76
  exit 77
fi
size=$(wc -c < "$output" 2>/dev/null || printf 0)
if [ "$status" = 153 ] || [ "$size" -gt "$((max_bytes-65536))" ]; then
  [ "$(tail -c 8 "$output" | od -An -tx1 | tr -d ' \n')" = 49454e44ae426082 ] || exit 74
fi
[ "$status" = 0 ] || exit 71
[ "$size" -gt 0 ] || exit 71
`;

export function previewVariantArguments(
  page: number,
  resolution: PreviewResolution,
  maxBytes: number,
  limits: PreviewResolutionLimits = previewResolutionLimits,
  planned?: PreviewSize,
): string[] {
  return [
    String(page),
    resolution.mode,
    String(resolution.value),
    previewRelativePath(page, resolution),
    String(
      Math.min(limits.maxEdgePixels, previewResolutionLimits.maxEdgePixels),
    ),
    String(Math.min(limits.maxPixels, previewResolutionLimits.maxPixels)),
    String(Math.min(maxBytes, previewResolutionLimits.maxFileBytes)),
    String(planned?.width ?? 0),
    String(planned?.height ?? 0),
  ];
}

export function previewVariantFailure(result: {
  exitCode: number;
  timedOut: boolean;
}): AppError {
  if (result.timedOut || result.exitCode === 76)
    return new AppError(
      "PREVIEW_CONVERSION_TIMEOUT",
      "Preview conversion timed out",
      503,
    );
  switch (result.exitCode) {
    case 74:
      return new AppError("OUTPUT_LIMIT", "Preview exceeds limit");
    case 75:
      return new AppError(
        "PREVIEW_PIXEL_LIMIT",
        "Preview exceeds the pixel limit",
      );
    case 77:
      return new AppError(
        "PREVIEW_MEMORY_LIMIT",
        "Preview exceeds the memory limit",
      );
    case 78:
      return new AppError(
        "PREVIEW_RESOLUTION_UNSUPPORTED",
        "The Runtime cannot convert this PNG size",
      );
    default:
      return new AppError(
        "PREVIEW_CONVERSION_FAILED",
        "Preview conversion failed",
        503,
      );
  }
}

/** Another Runtime cannot change these results. */
export function isFinalVariantFailure(error: unknown): boolean {
  return (
    error instanceof AppError &&
    [
      "OUTPUT_LIMIT",
      "PREVIEW_RESOLUTION_INVALID",
      "PREVIEW_PIXEL_LIMIT",
      "PREVIEW_MEMORY_LIMIT",
      "PREVIEW_CONVERSION_TIMEOUT",
    ].includes(error.code)
  );
}

/** Real pixel size from the PNG header. */
export async function pngPixels(
  file: string,
): Promise<{ width: number; height: number }> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(24);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (
      bytesRead !== header.length ||
      header.readUInt32BE(8) !== 13 ||
      header.toString("latin1", 12, 16) !== "IHDR"
    )
      throw new AppError(
        "PREVIEW_CONVERSION_FAILED",
        "Preview is not a PNG",
        503,
      );
    return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
  } finally {
    await handle.close();
  }
}

/** Measured pages must match both planned sides. Legacy Jobs allow one
 * pixel of rounding on derived sides because pdfinfo prints two decimals. */
export function assertVariantPixels(
  resolution: PreviewResolution,
  pixels: { width: number; height: number },
  geometry: string,
  planned?: PreviewSize,
): void {
  const [width = NaN, height = NaN] = geometry.trim().split(" ").map(Number);
  const { mode, value } = resolution;
  const requested = {
    dpi: value,
    longEdgePx: Math.max(pixels.width, pixels.height),
    widthPx: pixels.width,
    heightPx: pixels.height,
  }[mode];
  const { maxEdgePixels, maxPixels } = previewResolutionLimits;
  if (
    requested !== value ||
    (planned &&
      (pixels.width !== planned.width || pixels.height !== planned.height)) ||
    !(Math.abs(pixels.width - width) <= 1) ||
    !(Math.abs(pixels.height - height) <= 1)
  )
    throw new AppError(
      "PREVIEW_RESOLUTION_MISMATCH",
      "The PNG does not have the requested size",
    );
  if (
    Math.max(pixels.width, pixels.height) > maxEdgePixels ||
    pixels.width * pixels.height > maxPixels
  )
    throw new AppError(
      "PREVIEW_PIXEL_LIMIT",
      "Preview exceeds the pixel limit",
    );
}
