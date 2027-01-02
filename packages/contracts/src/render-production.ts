import { z } from "zod";

export const manifestPaging = {
  offset: z.int().min(0).max(1_000_000).optional(),
  limit: z.int().min(1).max(50).optional(),
};
export type ManifestPage = {
  offset?: number | undefined;
  limit?: number | undefined;
};

const environmentValue = z
  .string()
  .regex(/^[a-zA-Z0-9_+./-]{1,64}$/)
  .nullable();
export const stageConditionsSchema = z.strictObject({
  version: z.literal(1),
  runtimeDigest: z.string().nullable(),
  sourceTreeReused: z.boolean(),
  inputChecks: z.enum(["cold", "warm", "unknown"]),
  locale: environmentValue,
  timeZone: environmentValue,
  profileVersion: z.literal(1).nullable(),
  datePolicyVersion: z.union([z.literal(1), z.literal(2)]).nullable(),
  randomPolicy: z.literal("template_controlled_or_unknown"),
  rendererSeed: z.null(),
});
export const stageEvidenceSchema = z.strictObject({
  conditions: stageConditionsSchema.nullable(),
  telemetryTruncated: z.boolean().nullable(),
  missing: z.record(
    z.string(),
    z.enum([
      "not_recorded",
      "no_sample",
      "counter_unavailable",
      "stream_truncated",
    ]),
  ),
});
export type StageEvidence = z.infer<typeof stageEvidenceSchema>;
// qpdf exits with 2 both for syntax errors and when it cannot open the file.
// The latter may be the only evidence retained in a version 7 report.
export function pdfCheckUnavailable(message: string) {
  return /^[ \t]*(?:qpdf:[ \t]*)?(?:open(?:ing)? |cannot open |unable to open |error (?:opening|reading) |read error|unknown option|unrecognized argument)|permission denied|operation not permitted|no such file or directory|input\/output error|too many open files|invalid password|bad password|cannot allocate memory|error while loading shared libraries/im.test(
    message,
  );
}

export const pdfStructureReasonLines = 6;
export const pdfStructureReasonBytes = 1024;
export const pdfStructureReasonsSchema = z
  .array(z.string().max(pdfStructureReasonBytes))
  .max(pdfStructureReasonLines);
export const productionSchema = z.strictObject({
  version: z.literal(1),
  projectId: z.string().nullable(),
  draftVersion: z.int().nonnegative().nullable(),
  rendererVersion: z.string(),
  previousRuntimeDigest: z.string().nullable(),
  runtimeSelection: z.enum(["configured", "different_runtime", "unknown"]),
  datePolicyVersion: stageConditionsSchema.shape.datePolicyVersion,
  resourceLimits: z.strictObject({
    recorderBytes: z.literal(262144),
    recorderPathsPerStage: z.literal(96),
    recorderPathBytes: z.literal(240),
    pdfFontNames: z.literal(96),
    inputFiles: z.int().positive(),
    inputFileListBytes: z.int().positive(),
  }),
  regeneration: z.literal("not_checked"),
  pdfPageCount: z.int().positive().nullable(),
  qualityReport: z
    .strictObject({
      inspectorVersion: z.int().positive(),
      structure: z
        .strictObject({
          status: z.enum([
            "passed",
            "failed",
            "requires_review",
            "not_checked",
          ]),
          reasons: pdfStructureReasonsSchema,
          truncated: z.boolean(),
        })
        .optional(),
      sha256: z.string(),
      pdfSha256: z.string(),
      generation: z.int().positive().nullable(),
      expiresAt: z.string(),
    })
    .nullable(),
  svgManifest: z
    .strictObject({
      sha256: z.string(),
      generation: z.int().positive(),
      downloadable: z.boolean(),
    })
    .nullable(),
  svgLocationMatch: z.literal("unknown"),
  observationScope: z.literal("last_recorded_generation_per_stage"),
  missingStages: z.array(z.enum(["pdf", "svg"])),
  recorderTrust: z.literal("tex_supplied"),
  pdfFontTrust: z.literal("document_supplied"),
  measurements: z.record(
    z.string(),
    z.strictObject({
      unit: z.string(),
      scope: z.string(),
      origin: z.enum(["worker", "runtime", "cgroup"]),
    }),
  ),
});
export const manifestPageSchema = z.strictObject({
  offset: z.int().nonnegative(),
  limit: z.int().positive(),
  nextOffset: z.int().nonnegative().nullable(),
});

const pdfFont = z.strictObject({
  name: z.string().min(1).max(200),
  embedded: z.boolean(),
  subset: z.boolean(),
});
const pinnedFont = z.strictObject({
  name: z.string(),
  id: z.string(),
  version: z.string(),
});
const fontStatus = z.enum(["recorded", "partial", "not_recorded"]);
function fontList<T extends z.ZodType>(item: T, limit: number) {
  return z.strictObject({
    status: fontStatus,
    items: z.array(item).max(limit),
  });
}
function fontChanges<T extends z.ZodType>(item: T, limit: number) {
  return z.strictObject({
    before: fontStatus,
    after: fontStatus,
    added: z.array(item).max(limit),
    removed: z.array(item).max(limit),
    changed: z.array(z.strictObject({ before: item, after: item })).max(limit),
  });
}
export const fontEvidenceSchema = z.strictObject({
  pdf: fontList(pdfFont, 96),
  pinned: fontList(pinnedFont, 16),
});
export const fontDiffSchema = z.strictObject({
  pdf: fontChanges(pdfFont, 96),
  pinned: fontChanges(pinnedFont, 16),
});
export type FontEvidence = z.infer<typeof fontEvidenceSchema>;

export const renderFontReceiptPreference = "render-font-receipt-v1";
export const renderFontReceiptSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("recorded"),
    items: z.array(pinnedFont.pick({ id: true, version: true })).max(16),
  }),
  z.strictObject({
    status: z.enum(["not_recorded", "unavailable"]),
    items: z.tuple([]),
  }),
]);
export type RenderFontReceipt = z.infer<typeof renderFontReceiptSchema>;
export type FontDiff = z.infer<typeof fontDiffSchema>;
