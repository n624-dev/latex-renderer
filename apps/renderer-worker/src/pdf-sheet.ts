import {
  previewResolutionLimits,
  maxInspectionImageBytes,
  type PdfSheetQuery,
} from "@latex-renderer/contracts";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import { readImageGeometry } from "./pdf-crop.js";

const defaultEdge = 252;
const tilePadding = 4;

export function sheetArguments(
  query: PdfSheetQuery,
  limits: {
    maxPixels: number;
    maxEdgePixels: number;
  } = previewResolutionLimits,
) {
  const edge = query.longEdgePx ?? defaultEdge;
  // Two columns, with four pixels of padding on each side of a tile.
  const cell = edge + tilePadding * 2;
  const width = cell * 2;
  const height = cell * Math.ceil(query.pages.length / 2);
  if (
    Math.max(width, height) > limits.maxEdgePixels ||
    width * height > limits.maxPixels
  )
    throw new AppError(
      "PREVIEW_PIXEL_LIMIT",
      "Sheet exceeds the preview pixel limit",
      409,
    );
  return [String(edge), ...query.pages.map(String)];
}

// Invocation order defines reading order in the sheet. Source text, PDF
// metadata and filenames are never interpolated into the renderer program.
export const sheetProgram = String.raw`
umask 0007
export LC_ALL=C.UTF-8
cd /work/output
edge=$1
shift
i=0
for page in "$@"; do
  i=$((i+1))
  timeout -k 2 5 pdftoppm -f "$page" -l "$page" -cropbox -scale-to "$edge" -singlefile -png /mnt/pdf/result.pdf "/tmp/tile-$i"
  [ -s "/tmp/tile-$i.png" ]
done
timeout -k 2 8 montage /tmp/tile-*.png -tile 2x -geometry "$edge"x"$edge"+${tilePadding}+${tilePadding} -background white -quality 76 sheet.jpg
if [ "$(wc -c < sheet.jpg)" -gt ${maxInspectionImageBytes} ]; then
  if [ "$edge" = ${defaultEdge} ]; then
    timeout -k 2 6 convert sheet.jpg -resize 420x420\> -quality 67 reduced.jpg
  else
    timeout -k 2 6 convert sheet.jpg -quality 50 reduced.jpg
  fi
  mv reduced.jpg sheet.jpg
fi
timeout -k 2 6 identify -format '%w %h' sheet.jpg > pixels
`;

export async function readPdfSheet(directory: string, query: PdfSheetQuery) {
  const path = join(directory, "sheet.jpg");
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > maxInspectionImageBytes)
    throw new AppError(
      "PDF_SHEET_OUTPUT_LIMIT",
      "Contact sheet exceeds the inline image limit",
      409,
    );
  const [pixelWidth, pixelHeight] = await readImageGeometry(
    directory,
    "pixels",
  );
  const edge = query.longEdgePx ?? defaultEdge;
  const cell = edge + tilePadding * 2;
  const rows = Math.ceil(query.pages.length / 2);
  if (
    !pixelWidth ||
    !pixelHeight ||
    !Number.isSafeInteger(pixelWidth) ||
    !Number.isSafeInteger(pixelHeight) ||
    pixelWidth < 1 ||
    pixelHeight < 1 ||
    pixelWidth > cell * 2 ||
    pixelHeight > cell * rows ||
    (query.longEdgePx !== undefined &&
      (pixelWidth < Math.min(query.pages.length, 2) * edge ||
        pixelHeight < rows * edge))
  )
    throw new AppError(
      "PDF_SHEET_OUTPUT_LIMIT",
      "Sheet dimensions do not match the requested size",
      409,
    );
  const bytes = await readFile(path);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8)
    throw new Error("Invalid PDF contact sheet");
  return {
    pages: query.pages,
    pixelWidth,
    pixelHeight,
    columns: Math.min(2, query.pages.length),
    mimeType: "image/jpeg" as const,
    sha256: sha256Hex(bytes),
    base64: bytes.toString("base64"),
  };
}
