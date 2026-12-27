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
