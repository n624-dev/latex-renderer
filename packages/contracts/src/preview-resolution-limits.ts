// Shared with browser code, so this file has no dependencies.
export const previewResolutionModes = [
  "dpi",
  "longEdgePx",
  "widthPx",
  "heightPx",
] as const;
export type PreviewResolutionMode = (typeof previewResolutionModes)[number];
export interface PreviewResolution {
  mode: PreviewResolutionMode;
  value: number;
}
export type PreviewResolutionInput = {
  [mode in PreviewResolutionMode]?: number | undefined;
};

export const defaultPreviewDpi = 150;
/** Defaults and hard ceilings from measurements with the 256 MiB conversion container.
 * See docs/lazy-previews.md before changing them. */
export const previewResolutionLimits = {
  maxDpi: 1200,
  maxEdgePixels: 8192,
  maxPixels: 16_000_000,
  maxFileBytes: 10 * 1024 * 1024,
  maxVariantsPerPage: 8,
  maxVariantsPerJob: 200,
} as const;

export type PreviewResolutionLimits = {
  [K in keyof typeof previewResolutionLimits]: number;
};

export interface PreviewSize {
  width: number;
  height: number;
}

/** Displayed MediaBox in points, after rotation. Matches the sandbox's
 * pdfinfo calculation, including its tolerance at integer pixel boundaries. */
export function plannedPreviewSize(
  { width, height }: PreviewSize,
  { mode, value }: PreviewResolution,
): PreviewSize {
  const up = (n: number) => Math.max(1, Math.ceil(n - 0.000001));
  if (mode === "dpi")
    return {
      width: up((width * value) / 72),
      height: up((height * value) / 72),
    };
  return mode === "widthPx" || (mode === "longEdgePx" && width >= height)
    ? { width: value, height: up((value * height) / width) }
    : { width: up((value * width) / height), height: value };
}

export function fitsPreviewLimits(
  { width, height }: PreviewSize,
  { maxEdgePixels, maxPixels }: PreviewResolutionLimits,
): boolean {
  return (
    Math.max(width, height) <= maxEdgePixels && width * height <= maxPixels
  );
}

export function previewLimitViolation(
  resolution: PreviewResolution,
  size: PreviewSize | undefined,
  limits: PreviewResolutionLimits,
) {
  if (resolution.value > maxPreviewResolutionValue(resolution.mode, limits))
    return {
      code: "PREVIEW_RESOLUTION_INVALID",
      message:
        "Set at most one of dpi, longEdgePx, widthPx and heightPx, as an integer within its range",
    };
  if (size && !fitsPreviewLimits(size, limits))
    return {
      code: "PREVIEW_PIXEL_LIMIT",
      message:
        "The requested size exceeds the pixel limit for this PDF page. Request a smaller size.",
    };
  return undefined;
}

export function maxPreviewResolutionValue(
  mode: PreviewResolutionMode,
  limits: PreviewResolutionLimits = previewResolutionLimits,
): number {
  return mode === "dpi" ? limits.maxDpi : limits.maxEdgePixels;
}

export const previewResolutionDirectories: Record<
  PreviewResolutionMode,
  string
> = {
  dpi: "dpi",
  longEdgePx: "long-edge",
  widthPx: "width",
  heightPx: "height",
};

/** Download name which differs for each size: "page-1-dpi-300.png". */
export function previewFileName(
  page: number,
  resolution?: PreviewResolution,
): string {
  return resolution === undefined
    ? `page-${page}.png`
    : `page-${page}-${previewResolutionDirectories[resolution.mode]}-${resolution.value}.png`;
}
