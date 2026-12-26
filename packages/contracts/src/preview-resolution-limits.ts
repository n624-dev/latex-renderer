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
/** Fixed limits from measurements with the 256 MiB conversion container.
 * See docs/lazy-previews.md before changing them. */
export const previewResolutionLimits = {
  maxDpi: 1200,
  maxEdgePixels: 8192,
  maxPixels: 16_000_000,
  maxFileBytes: 10 * 1024 * 1024,
  maxVariantsPerPage: 8,
  maxVariantsPerJob: 200,
} as const;

export function maxPreviewResolutionValue(mode: PreviewResolutionMode): number {
  return mode === "dpi"
    ? previewResolutionLimits.maxDpi
    : previewResolutionLimits.maxEdgePixels;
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
