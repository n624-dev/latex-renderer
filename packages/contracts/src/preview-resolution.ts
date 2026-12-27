import { z } from "zod";
import {
  defaultPreviewDpi,
  maxPreviewResolutionValue,
  previewResolutionDirectories,
  previewResolutionLimits,
  previewResolutionModes,
  type PreviewResolution,
  type PreviewResolutionInput,
} from "./preview-resolution-limits.js";

export * from "./preview-resolution-limits.js";

export const previewLimitsSchema = z.object({
  maxDpi: z.int().min(defaultPreviewDpi).max(previewResolutionLimits.maxDpi),
  maxEdgePixels: z.int().positive().max(previewResolutionLimits.maxEdgePixels),
  maxPixels: z.int().positive().max(previewResolutionLimits.maxPixels),
  maxFileBytes: z.int().positive().max(previewResolutionLimits.maxFileBytes),
  maxVariantsPerPage: z
    .int()
    .positive()
    .max(previewResolutionLimits.maxVariantsPerPage),
  maxVariantsPerJob: z
    .int()
    .positive()
    .max(previewResolutionLimits.maxVariantsPerJob),
});

export const previewPageSizesSchema = z
  .array(
    z
      .object({
        width: z.number().positive().max(1_000_000),
        height: z.number().positive().max(1_000_000),
      })
      .nullable(),
  )
  .min(1)
  .max(100);

const pixelValue = z
  .int()
  .min(1)
  .max(previewResolutionLimits.maxEdgePixels)
  .optional();
export const previewResolutionFields = {
  dpi: z
    .int()
    .min(1)
    .max(previewResolutionLimits.maxDpi)
    .optional()
    .describe(
      "PNG density. Default 150. Set at most one of dpi, longEdgePx, widthPx and heightPx.",
    ),
  longEdgePx: pixelValue.describe("PNG long edge in pixels, as displayed."),
  widthPx: pixelValue.describe("PNG width in pixels, as displayed."),
  heightPx: pixelValue.describe("PNG height in pixels, as displayed."),
};

/** Undefined selects the default 150 DPI preview. Null means invalid input. */
export function normalizePreviewResolution(
  input: PreviewResolutionInput,
): PreviewResolution | null | undefined {
  const selected = previewResolutionModes.filter(
    (mode) => input[mode] !== undefined,
  );
  const [mode] = selected;
  if (mode === undefined) return undefined;
  const value = input[mode];
  if (
    selected.length > 1 ||
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > maxPreviewResolutionValue(mode)
  )
    return null;
  return mode === "dpi" && value === defaultPreviewDpi
    ? undefined
    : { mode, value };
}

/** Accept only plain decimal integers, each parameter at most once. */
export function previewResolutionFromQuery(
  query: URLSearchParams,
): PreviewResolution | null | undefined {
  const input: PreviewResolutionInput = {};
  for (const mode of previewResolutionModes) {
    const values = query.getAll(mode);
    if (values.length === 0) continue;
    if (values.length > 1 || !/^[1-9][0-9]{0,5}$/.test(values[0] ?? ""))
      return null;
    input[mode] = Number(values[0]);
  }
  return normalizePreviewResolution(input);
}

export function previewRelativePath(
  page: number,
  resolution?: PreviewResolution,
): string {
  return resolution === undefined
    ? `previews/page-${page}.png`
    : `previews/${previewResolutionDirectories[resolution.mode]}-${resolution.value}/page-${page}.png`;
}

/** Reads only the exact path which previewRelativePath() writes. */
export function parsePreviewVariantPath(
  path: string,
): { page: number; resolution: PreviewResolution } | undefined {
  const match =
    /^previews\/(dpi|long-edge|width|height)-([1-9][0-9]{0,5})\/page-([1-9][0-9]{0,2})\.png$/.exec(
      path,
    );
  const mode = previewResolutionModes.find(
    (name) => previewResolutionDirectories[name] === match?.[1],
  );
  if (!match || mode === undefined) return undefined;
  const resolution = normalizePreviewResolution({ [mode]: Number(match[2]) });
  const page = Number(match[3]);
  return resolution && page <= 100 ? { page, resolution } : undefined;
}

/** Empty for the default preview, otherwise "?dpi=300". */
export function previewResolutionQuery(resolution?: PreviewResolution): string {
  return resolution === undefined
    ? ""
    : `?${resolution.mode}=${resolution.value}`;
}

export const previewResolutionSchema = z.object({
  mode: z.enum(previewResolutionModes),
  value: z.int().positive(),
});
export const previewDimensionFields = {
  pixelWidth: z.int().positive().optional(),
  pixelHeight: z.int().positive().optional(),
};

export const previewVariantSchema = z.object({
  page: z.int().min(1).max(100),
  resolution: previewResolutionSchema,
  pixelWidth: z.int().positive(),
  pixelHeight: z.int().positive(),
  relativePath: z.string(),
  size: z.int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string(),
  downloadUrl: z.string(),
});
export type PreviewVariant = z.infer<typeof previewVariantSchema>;
