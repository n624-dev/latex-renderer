import { z } from "zod";
import { mcpConstraint } from "./mcp-input-error.js";
import { documentProbeFontFaceSchema } from "./document-probe-fonts.js";
import {
  maxPreviewSheetPages,
  retentionSchema,
  sourceDownloadDetailSchema,
  sourceDownloadIdSchema,
  sourceDownloadPathSchema,
  sourceDownloadPageSchema,
} from "./renderer-mcp.js";
import {
  previewVariantSchema,
  previewPageSizesSchema,
  previewLimitsSchema,
} from "./preview-resolution.js";
import { authoringProfileSchema } from "./accessibility.js";

export * from "./accessibility.js";
export * from "./document-probe-fonts.js";
export * from "./preview-resolution.js";
export * from "./renderer-mcp.js";
export * from "./render-production.js";
export * from "./renderer-relay.js";

export const draftReplyQuotaUsageSchema = z.object({
  usedBytes: z.int().nonnegative(),
  quotaBytes: z.int().nonnegative(),
});

export const quotaOnlyStorageSchema = z.object({
  retainedJobMetadataBytes: z.int().nonnegative(),
  otherInternalBytes: z.int().nonnegative(),
});

export const storageQuotaDiagnosticSchema = z.object({
  storageQuota: z
    .object({
      requestedBytes: z.int().nonnegative(),
      used: z.int().nonnegative(),
      maximum: z.int().nonnegative(),
      quotaOnly: quotaOnlyStorageSchema.optional(),
      visible: z.object({
        sourceBytes: z.int().nonnegative(),
        outputBytes: z.int().nonnegative(),
        legacyJobSourceBytes: z.int().nonnegative(),
        jobMetadataBytes: z.int().nonnegative().optional(),
        reservedOutputBytes: z.int().nonnegative(),
        previewReservationBytes: z.int().nonnegative(),
        draftCacheBytes: z.int().nonnegative(),
      }),
    })
    .optional(),
  draftReplyQuota: draftReplyQuotaUsageSchema
    .extend({
      reason: z.enum(["account", "server"]).optional(),
    })
    .optional(),
  storageUsage: z.string().max(1024).optional(),
  storageGuidance: z.string().max(2048),
});
export type StorageQuotaDiagnostic = z.infer<
  typeof storageQuotaDiagnosticSchema
>;

export const jobStatuses = [
  "reserved",
  "uploading",
  "queued",
  "validating",
  "running",
  "succeeded",
  "failed",
  "timeout",
  "canceled",
  "rejected",
  "deleting",
  "deleted",
  "expired",
] as const;
export const JobStatusSchema = z.enum(jobStatuses);
export type JobStatus = z.infer<typeof JobStatusSchema>;
export const jobIdSchema = z.string().regex(/^job_[a-f0-9]{32}$/);

export const roleSchema = z.enum(["user", "admin", "owner"]);

/**
 * Display names are stored as SQLite TEXT. SQLite string functions such as
 * length() stop at the first NUL, so a NUL would make a nonempty name fail the
 * stored length CHECK or be stored differently from what was accepted.
 */
export function hasNulCharacter(value: string): boolean {
  return value.includes("\0");
}
/** User display names, stored exactly as supplied. */
export const userDisplayNameSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => !hasNulCharacter(value));
/** Project and revision display names, trimmed before validation. */
export const projectDisplayNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => !hasNulCharacter(value));
export type Role = z.infer<typeof roleSchema>;

export const accountStatusSchema = z.enum(["active", "disabled"]);
export type AccountStatus = z.infer<typeof accountStatusSchema>;

export function createLegacyRenderTicketRequestSchema(
  maxUploadBytes = 20 * 1024 * 1024,
) {
  return z
    .object({
      size: z.number().int().positive().max(maxUploadBytes),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict();
}
export const legacyRenderTicketRequestSchema =
  createLegacyRenderTicketRequestSchema();
export const renderEngineSchema = z.enum([
  "lualatex",
  "pdflatex",
  "xelatex",
  "uplatex",
  "platex",
]);
export type RenderEngine = z.infer<typeof renderEngineSchema>;
export const defaultRenderEngine = "lualatex" satisfies RenderEngine;
export const renderOutputSchema = z.enum(["pdf", "svg"]);
export type RenderOutput = z.infer<typeof renderOutputSchema>;
export const renderOutputsSchema = z
  .array(renderOutputSchema)
  .min(1)
  .max(2)
  .refine(
    (outputs) => new Set(outputs).size === outputs.length,
    mcpConstraint("Render outputs must be unique"),
  )
  .refine(
    (outputs) => outputs.includes("pdf"),
    mcpConstraint("PDF output is required"),
  )
  .default(["pdf"]);
export const renderReproducibilitySchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("fixed"), date: z.iso.datetime() }).strict(),
  z.object({ mode: z.literal("latest") }).strict(),
]);
export type RenderReproducibility = z.infer<typeof renderReproducibilitySchema>;
export const recordedDateProfileSchema = z.strictObject({
  mode: z.enum(["fixed", "latest"]),
  epochSeconds: z.int().nonnegative(),
});
export type RecordedDateProfile = z.infer<typeof recordedDateProfileSchema>;
export const renderManifestInputFileLimit = 100;
export const renderManifestInputFileBytesLimit = 32 * 1024;
export const renderManifestInputFilesSchema = z.strictObject({
  files: z
    .array(
      z.strictObject({
        path: z.string(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      }),
    )
    .max(renderManifestInputFileLimit),
  truncated: z.boolean(),
});
export type RenderManifestInputFiles = z.infer<
  typeof renderManifestInputFilesSchema
>;
export const rendererPhaseSchema = z.enum([
  "setup",
  "compile",
  "pdfinfo",
  "preview",
  "svg_capture",
  "svg_export",
]);
export const workCacheFallbackReasonSchema = z.enum([
  "seed_unavailable",
  "seed_invalid",
  "seed_load_failed",
  "seed_copy_failed",
  "warm_compile_failed",
  "warm_compile_timeout",
  "warm_pdf_missing",
]);
export const runtimePhaseSecondsSchema = z.partialRecord(
  rendererPhaseSchema,
  z.number().int().nonnegative().nullable(),
);
const measuredCount = z.int().nonnegative().nullable();
export const runtimeBoundarySamplesSchema = z.partialRecord(
  rendererPhaseSchema,
  z.strictObject({
    sampledAtEpochSeconds: z.int().nonnegative(),
    memoryPeakBytes: measuredCount,
    oomKills: measuredCount,
    cpuUsageUs: measuredCount,
    ioReadBytes: measuredCount,
    ioWriteBytes: measuredCount,
    temporaryAllocatedBytes: measuredCount,
    memoryAnonBytes: measuredCount,
    memoryFileBytes: measuredCount,
    memoryShmemBytes: measuredCount,
  }),
);
export const rendererContainerLimitsSchema = z.strictObject({
  memoryBytes: z.int().positive(),
  memoryAndSwapBytes: z.int().positive(),
  temporaryBytes: z.int().positive(),
  cpus: z.number().positive(),
  pids: z.int().positive(),
});
export const recorderResourcesSchema = z.strictObject({
  evidence: z.literal("tex_recorder_final_pass"),
  truncated: z.boolean(),
  items: z
    .array(
      z.strictObject({
        scope: z.enum(["source", "runtime"]),
        path: z.string().min(1).max(240),
        state: z.literal("read"),
        inventory: z
          .discriminatedUnion("state", [
            z.strictObject({
              state: z.literal("installed"),
              packageId: z.string().regex(/^[A-Za-z0-9._+-]{1,100}$/),
              texLiveRevision: z.string().regex(/^\d{1,16}$/),
            }),
            z.strictObject({ state: z.literal("unknown") }),
          ])
          .nullable(),
      }),
    )
    .max(96),
});
export type RendererStageTelemetry = {
  conditions?: z.infer<
    typeof import("./render-production.js").stageConditionsSchema
  >;
  telemetryTruncated?: boolean;
  runtimePhaseSeconds: z.infer<typeof runtimePhaseSecondsSchema>;
  appliedReproducibility?: RecordedDateProfile;
  runtimeBoundarySamples?: z.infer<typeof runtimeBoundarySamplesSchema>;
  workCacheFallbackReason?: z.infer<typeof workCacheFallbackReasonSchema>;
  containerLimits?: z.infer<typeof rendererContainerLimitsSchema>;
  recorderResources?: z.infer<typeof recorderResourcesSchema>;
};
export const fontIdSchema = z.string().regex(/^font_[a-f0-9]{32}$/);
export const fontIdsSchema = z.array(fontIdSchema).max(16);
export const maxFontFilenameBytes = 128;
export function isFontFilename(filename: string) {
  // Only ASCII is allowed, so the length includes one byte per character.
  // TeX opens collections by the .ttc name only, also those with CFF outlines.
  return (
    filename.length <= maxFontFilenameBytes &&
    /^[A-Za-z0-9][A-Za-z0-9_.-]*\.(ttf|otf|ttc)$/i.test(filename)
  );
}
export const fontDeclarationSchema = z.strictObject({
  filename: z.string().max(maxFontFilenameBytes),
  version: z.string().max(256),
  licenseName: z.string().max(256),
  licenseText: z.string().max(65536),
});
export const fontSummarySchema = z.object({
  id: fontIdSchema,
  filename: z.string(),
  version: z.string(),
  licenseName: z.string(),
  scope: z.enum(["private", "shared"]),
  state: z.enum(["ready", "disabled"]),
  size: z.number().int().positive(),
  family: z.string(),
});
export const fontPageSchema = z.object({
  items: z.array(fontSummarySchema),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
});
// Structural eligibility only. The Worker still checks the selected Runtime.
export function fontEngines(
  faces: readonly { variable?: boolean; colorTables?: readonly string[] }[],
): RenderEngine[] | undefined {
  if (faces.some((face) => face.colorTables?.length)) return [];
  // Preserve pre-upgrade admission without claiming unchecked capabilities.
  if (faces.some((face) => face.colorTables === undefined)) return undefined;
  return faces.some((face) => face.variable)
    ? ["lualatex"]
    : ["lualatex", "xelatex"];
}

export const fontDetailSchema = fontSummarySchema
  .omit({ family: true })
  .extend({
    licenseText: z.string(),
    engines: z.array(renderEngineSchema).optional(),
    origin: z.string(),
    sha256: z.string(),
    createdAt: z.string(),
    faces: z.array(
      z.object({
        index: z.number(),
        family: z.string(),
        style: z.string(),
        postScriptName: z.string(),
        legacyFamily: z.string().optional(),
        width: z.number().int().optional(),
        slant: z.enum(["upright", "italic", "oblique"]).optional(),
        variable: z.boolean().optional(),
        axes: z
          .array(
            z.object({
              tag: z.string(),
              min: z.number(),
              default: z.number(),
              max: z.number(),
            }),
          )
          .optional(),
        colorTables: z.array(z.string()).optional(),
        math: z.boolean().optional(),
        verticalMetrics: z.boolean().optional(),
        version: z.string().default(""),
        licenseName: z.string().max(128).exactOptional(),
        licenseText: z.string().max(12288).exactOptional(),
        weight: z.number(),
        fsType: z.int().min(0).max(65535),
        outlines: z.enum(["truetype", "cff"]),
      }),
    ),
  });

// Keep the original text matches usable for older MCP clients.
export function registeredFontSearch(
  page: Pick<z.infer<typeof fontPageSchema>, "items" | "nextCursor">,
) {
  return {
    query: "registered",
    matches: page.items.map(({ id, family, state }) =>
      [id, family, state].join(" "),
    ),
    nextCursor: page.nextCursor,
  };
}

export function registeredFontDetail(font: z.infer<typeof fontDetailSchema>) {
  return {
    query: "registered",
    matches: font.faces.map(({ index, postScriptName }) =>
      [index, postScriptName].join(" "),
    ),
    font,
    nextCursor: null,
  };
}

export const sourceRenderTicketRequestSchema = z
  .object({
    sourceId: z.string().regex(/^source_[a-f0-9]{32}$/),
    entrypoint: z.string().min(1).max(2048).optional(),
    outputs: renderOutputsSchema,
    engine: renderEngineSchema.optional(),
    fontIds: fontIdsSchema.optional(),
  })
  .strict();
export const svgRetryTicketRequestSchema = z
  .object({
    retrySvgJobId: z.string().regex(/^job_[a-f0-9]{32}$/),
  })
  .strict();
export function createRenderTicketRequestSchema(
  maxUploadBytes = 20 * 1024 * 1024,
) {
  return z.union([
    createLegacyRenderTicketRequestSchema(maxUploadBytes).extend({
      outputs: renderOutputsSchema,
      engine: renderEngineSchema.optional(),
    }),
    sourceRenderTicketRequestSchema,
    svgRetryTicketRequestSchema,
  ]);
}
export const renderTicketRequestSchema = createRenderTicketRequestSchema();
export type RenderTicketRequest = z.infer<typeof renderTicketRequestSchema>;

export function createSourceTicketRequestSchema(maxUploadBytes?: number) {
  return createLegacyRenderTicketRequestSchema(maxUploadBytes).extend({
    forRender: z.boolean().optional(),
  });
}
export const sourceTicketRequestSchema = createSourceTicketRequestSchema();
export type SourceTicketRequest = z.infer<typeof sourceTicketRequestSchema>;
export const sourceTicketResponseSchema = z.object({
  sourceId: z.string().regex(/^source_[a-f0-9]{32}$/),
  uploadRequired: z.boolean(),
  retention: retentionSchema.optional(),
  uploadTicket: z.string().min(16).optional(),
  uploadUrl: z.url().optional(),
  expiresAt: z.iso.datetime(),
});
export type SourceTicketResponse = z.infer<typeof sourceTicketResponseSchema>;

export const ticketResponseSchema = z.object({
  jobId: z.string().min(8).max(128),
  uploadTicket: z.string().min(16),
  jobTicket: z.string().min(16),
  uploadUrl: z.url(),
  expiresAt: z.iso.datetime(),
});
export type TicketResponse = z.infer<typeof ticketResponseSchema>;
export const sourceRenderResponseSchema = z.object({
  jobId: jobIdSchema,
  jobTicket: z.string().min(16),
  expiresAt: z.iso.datetime(),
});
export type SourceRenderResponse = z.infer<typeof sourceRenderResponseSchema>;

const sourceInstant = z.iso
  .datetime()
  .regex(/(?:T\d{2}:\d{2}:\d{2})(?:\.\d{1,3})?Z$/);
const sourceFilters = {
  fileName: sourceDownloadPathSchema
    .refine((value) => !hasNulCharacter(value))
    .optional(),
  project: z
    .string()
    .min(1)
    .max(200)
    .refine((value) => !hasNulCharacter(value))
    .optional(),
  date: z.iso.date().optional(),
  createdFrom: sourceInstant.optional(),
  createdBefore: sourceInstant.optional(),
};
type SourceDates = {
  date?: string | undefined;
  createdFrom?: string | undefined;
  createdBefore?: string | undefined;
};
function validSourceDates({ date, createdFrom, createdBefore }: SourceDates) {
  if (createdFrom === undefined && createdBefore === undefined) return true;
  return (
    date === undefined &&
    createdFrom !== undefined &&
    createdBefore !== undefined &&
    Date.parse(createdFrom) < Date.parse(createdBefore)
  );
}
const sourceDateHint = mcpConstraint(
  "Use date or both createdFrom and createdBefore in ascending order",
);
export const sourceSearchSchema = z
  .object(sourceFilters)
  .refine(validSourceDates, sourceDateHint);
export type SourceSearch = z.infer<typeof sourceSearchSchema>;

export const projectIdSchema = z.string().regex(/^project_[a-f0-9]{32}$/);
export const projectRevisionIdSchema = z
  .string()
  .regex(/^revision_[a-f0-9]{32}$/);
export const fontPackManifestSchema = z.strictObject({
  format: z.literal("font-pack-v1"),
  files: z
    .array(
      fontDeclarationSchema.extend({
        size: z
          .int()
          .positive()
          .max(32 * 1024 ** 2),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      }),
    )
    .min(1)
    .max(16),
});
export const fontCheckSchema = z.union([
  z.strictObject({
    sourceId: z.string().regex(/^source_[a-f0-9]{32}$/),
    entrypoint: z.string().min(1).max(240),
    engine: renderEngineSchema,
    fontIds: fontIdsSchema.optional(),
  }),
  z.strictObject({
    projectId: projectIdSchema,
    revisionId: projectRevisionIdSchema,
  }),
]);
export type FontCheck = z.infer<typeof fontCheckSchema>;
// Keep the original input and report usable independently of the opt-in extension.
const fontCheckOptions = {
  diagnosis: z
    .strictObject({
      // Zod maxLength counts code points. Diagnosis also bounds UTF-16 units.
      characters: documentProbeFontFaceSchema.shape.characters
        .unwrap()
        .refine((sample) => sample.length <= 32)
        .optional(),
    })
    .optional(),
};
export const fontCheckRequestSchema = z.union([
  fontCheckSchema.options[0].extend(fontCheckOptions),
  fontCheckSchema.options[1].extend(fontCheckOptions),
]);
export type FontCheckRequest = z.infer<typeof fontCheckRequestSchema>;

export const fontReportSchema = z.object({
  engine: renderEngineSchema,
  truncated: z.boolean(),
  unavailable: fontIdsSchema,
  selectionIssues: z.array(
    z.object({
      id: fontIdSchema,
      reason: z.enum([
        "disabled",
        "missing_or_inaccessible",
        "missing_or_damaged",
        "size_limit",
        "unsupported_engine",
      ]),
    }),
  ),
  candidates: z.array(
    z.object({
      id: fontIdSchema,
      origin: z.string(),
      version: z.string(),
      sha256: z.string(),
      filename: z.string(),
      licenseName: z.string(),
      scope: z.string(),
      state: z.string(),
      face: fontDetailSchema.shape.faces.element,
      selected: z.boolean(),
    }),
  ),
  items: z.array(
    z.object({
      faceIndex: z.int().optional(),
      encoding: z.string().optional(),
      path: z.string(),
      line: z.number(),
      command: z.string(),
      name: z.string().nullable(),
      runtime: z.enum(["installed", "not_found", "not_checked"]),
      candidates: z.array(z.int()),
      status: z.enum([
        "available",
        "missing",
        "ambiguous",
        "no_permission",
        "unsupported_engine",
        "not_checked",
      ]),
    }),
  ),
});
const diagnosisPoints = z.array(z.string().regex(/^U\+[0-9A-F]{4,6}$/)).max(32);
export const fontCheckDiagnosisSchema = z.strictObject({
  truncated: z.boolean(),
  items: z
    .array(
      z.strictObject({
        state: fontReportSchema.shape.items.element.shape.status.or(
          z.enum(["tex_environment", "missing_glyphs", "missing_style"]),
        ),
        guidance: z
          .union([
            z.strictObject({ action: z.enum(["choose", "not_checked"]) }),
            z.strictObject({
              action: z.literal("tex_environment"),
              packageId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/),
            }),
          ])
          .optional(),
        coverage: z
          .strictObject({
            checked: z.int().min(0).max(32),
            missingCodePoints: diagnosisPoints,
            uncheckedCodePoints: diagnosisPoints,
          })
          .optional(),
      }),
    )
    .max(64),
});
export const fontCheckResponseSchema = fontReportSchema.extend({
  diagnosis: fontCheckDiagnosisSchema.optional(),
});

// Text-only clients get ordered hints. Keep the code point lists in structuredContent.
export function fontDiagnosisText(value: unknown) {
  const diagnosis = fontCheckDiagnosisSchema.safeParse(value);
  if (!diagnosis.success) return undefined;
  return JSON.stringify({
    truncated: diagnosis.data.truncated,
    items: diagnosis.data.items.map(({ state, guidance }) => ({
      state,
      guidance,
    })),
  });
}

export function fontSearchResult(
  report: z.infer<typeof fontCheckResponseSchema>,
) {
  return {
    report,
    search: {
      query: "check",
      matches: report.items
        .slice(0, 50)
        .map((item) => [item.name ?? item.command, item.status].join(" ")),
      nextCursor: null,
    },
  };
}

export const fontExportSchema = z.strictObject({
  fontIds: fontIdsSchema
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length),
});
export const fontDiagnosisSchema = z.strictObject({
  repair: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
const outputMode = z.enum(["timed", "final", "latest", "all", "individual"]);
export const projectRetentionQuerySchema = z.strictObject({
  cursor: jobIdSchema.optional(),
});
const cleanupCursor = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const retentionCleanupSchema = z.object({
  planHash: z.string().regex(/^[a-f0-9]{64}$/),
  expiresAt: z.iso.datetime(),
  applied: z.boolean(),
  nextCursor: cleanupCursor.nullable(),
  affectedUsers: z.array(z.string()),
  changed: z.int(),
  expiresNow: z.int(),
  estimatedReleaseBytes: z.int(),
  freedBytes: z.int(),
  entries: z.array(
    z.object({
      id: z.string(),
      userId: z.string(),
      bytes: z.int(),
      currentRetention: retentionSchema.optional(),
      proposedRetention: retentionSchema.optional(),
      currentExpiresAt: z.iso.datetime().nullable(),
      proposedExpiresAt: z.iso.datetime().nullable(),
      reasons: z.array(z.string()),
    }),
  ),
});
export type RetentionCleanup = z.infer<typeof retentionCleanupSchema>;
export const projectRetentionUpdateSchema = z.strictObject({
  change: z.enum([
    ...outputMode.options,
    "pin",
    "release",
    "release-all",
    "cleanup",
    "hours",
    "inherit",
  ]),
  cursor: cleanupCursor.optional(),
  hours: z.number().int().min(1).max(876000).optional(),
  immediate: z.boolean().optional(),
  target: z
    .strictObject({ revisionId: projectRevisionIdSchema, jobId: jobIdSchema })
    .optional(),
  planHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
const retainedJob = z.object({
  jobId: jobIdSchema,
  revisionId: projectRevisionIdSchema,
  sourceId: z.string(),
  reason: z.enum(["latest", "all", "individual", "final"]),
  final: z.boolean(),
  bytes: z.number(),
  originalExpiresAt: z.iso.datetime(),
  originalRetention: retentionSchema.optional(),
  keptAt: z.iso.datetime(),
});
export const projectRetentionSchema = z.object({
  projectId: projectIdSchema,
  mode: outputMode,
  immediate: z.boolean(),
  pinningAllowed: z.boolean().optional(),
  retainedBytes: z
    .object({ project: z.int().nonnegative(), user: z.int().nonnegative() })
    .optional(),
  hours: z
    .object({
      effective: z.number().int(),
      maximum: z.number().int(),
      override: z.number().int().nullable(),
      source: z.enum(["project", "user", "database", "host", "default"]),
    })
    .optional(),
  cleanup: retentionCleanupSchema.optional(),
  keptJobs: z.array(retainedJob),
  nextCursor: jobIdSchema.nullable(),
  plan: z
    .object({
      planHash: z.string(),
      change: projectRetentionUpdateSchema.shape.change,
      cleanup: retentionCleanupSchema.optional(),
      proposedHours: z.number().int().optional(),
      job: z
        .object({
          jobId: jobIdSchema,
          revisionId: projectRevisionIdSchema,
          sourceId: z.string(),
          currentHours: z.number().int(),
          overridden: z.boolean(),
          currentRetention: retentionSchema.optional(),
          proposedRetention: retentionSchema.optional(),
          currentExpiresAt: z.iso.datetime(),
          proposedExpiresAt: z.iso.datetime(),
          expiresNow: z.boolean(),
          artifactCount: z.number().int(),
          bytes: z.number().int(),
          estimatedReleaseBytes: z.number().int(),
        })
        .optional(),
      immediate: z.boolean(),
      target: retainedJob.omit({ keptAt: true }).nullable(),
      expiresOnRelease: z.boolean(),
      releaseAll: z
        .object({
          count: z.number().int().nonnegative(),
          bytes: z.number().int().nonnegative(),
          expireNow: z.number().int().nonnegative(),
        })
        .optional(),
    })
    .nullable(),
});
export type ProjectRetention = z.infer<typeof projectRetentionSchema>;
export type ProjectRetentionUpdate = z.infer<
  typeof projectRetentionUpdateSchema
>;

export const projectFinalVersionUpdateSchema = z.strictObject({
  expectedSelectionRevision: z
    .string()
    .regex(/^final_[a-f0-9]{32}$/)
    .nullable(),
  target: z
    .strictObject({ revisionId: projectRevisionIdSchema, jobId: jobIdSchema })
    .nullable(),
});
export const projectFinalVersionSchema = z.object({
  projectId: projectIdSchema,
  selectionRevision: z
    .string()
    .regex(/^final_[a-f0-9]{32}$/)
    .nullable(),
  finalVersion: z
    .object({
      revisionId: projectRevisionIdSchema,
      jobId: jobIdSchema,
      sourceId: z.string(),
      markedAt: z.iso.datetime(),
      artifacts: z.array(
        z.object({
          relativePath: z.string(),
          type: z.string(),
          size: z.number(),
          sha256: z.string(),
          generation: z.number().nullable(),
        }),
      ),
    })
    .nullable(),
});
export type ProjectFinalVersion = z.infer<typeof projectFinalVersionSchema>;
export type ProjectFinalVersionUpdate = z.infer<
  typeof projectFinalVersionUpdateSchema
>;
export const renderIdempotencyKeyPattern =
  /^[A-Za-z0-9][A-Za-z0-9._:-]{15,199}$/;
export const renderRecoverySchema = z.object({
  projectCreation: z.literal(true).optional(),
  jobId: jobIdSchema
    .optional()
    .describe("Use this Job ID to look up its current server status."),
  lastStatus: JobStatusSchema.nullable()
    .optional()
    .describe("Last status observed by the client, or null if unavailable."),
  admissionUncertain: z
    .literal(true)
    .optional()
    .describe(
      "The submission reply was incomplete or unavailable. Replay with the same key and inputs within 24 hours.",
    ),
  idempotencyKey: z
    .string()
    .regex(renderIdempotencyKeyPattern)
    .optional()
    .describe(
      "Replay the same request with this key if the admission reply or Job status is unavailable.",
    ),
  sourceId: z
    .string()
    .regex(/^source_[a-f0-9]{32}$/)
    .optional(),
  retryOfJobId: jobIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  revisionId: projectRevisionIdSchema.optional(),
});
export type RenderRecovery = z.infer<typeof renderRecoverySchema>;

export const projectDraftOpenRequestSchema = z
  .object({
    revisionId: projectRevisionIdSchema.optional(),
  })
  .strict();
export function createProjectDraftUpdateRequestSchema(maxChanges = 1000) {
  const path = z.string().min(1).max(2048);
  return z
    .object({
      version: z.number().int().positive(),
      entrypoint: path.optional(),
      engine: renderEngineSchema.optional(),
      outputs: renderOutputsSchema.unwrap().optional(),
      files: z
        .array(
          z.union([
            z.object({ path, remove: z.literal(true) }).strict(),
            z
              .object({
                path,
                sourceId: z.string().regex(/^source_[a-f0-9]{32}$/),
                sourcePath: path,
              })
              .strict(),
          ]),
        )
        .max(maxChanges),
    })
    .strict();
}
export const pdfCropRequestSchema = z
  .object({
    page: z.number().int().min(1).max(100),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().min(0.001).max(1),
    height: z.number().min(0.001).max(1),
  })
  .strict()
  .refine(
    ({ x, y, width, height }) => x + width <= 1 && y + height <= 1,
    mcpConstraint("The crop must fit in the displayed page"),
  );
export type PdfCropRequest = z.infer<typeof pdfCropRequestSchema>;
export type JobPdfTarget = { jobId: string; pdfSha256: string };
export const pdfSyncQuerySchema = z.discriminatedUnion("direction", [
  z
    .object({
      direction: z.literal("pdf_to_source"),
      page: z.number().int().min(1).max(100),
      x: z.number().min(0).max(12000),
      y: z.number().min(0).max(12000),
    })
    .strict(),
  z
    .object({
      direction: z.literal("source_to_pdf"),
      path: z.string().min(1).max(200),
      line: z.number().int().min(1).max(1000000),
    })
    .strict(),
]);
export type PdfSyncQuery = z.infer<typeof pdfSyncQuerySchema>;
export const pdfInspectionDetails = { details: z.literal("v2").optional() };
export const pdfSheetQuerySchema = z
  .object({
    longEdgePx: z.literal([384, 512, 768]).optional(),
    pages: z
      .array(z.number().int().min(1).max(100))
      .min(1)
      .max(maxPreviewSheetPages)
      .refine(
        (pages) => new Set(pages).size === pages.length,
        mcpConstraint("Select distinct page numbers"),
      ),
  })
  .strict();
export type PdfSheetQuery = z.infer<typeof pdfSheetQuerySchema>;
export const pdfInspectionInputSchema = z.union([
  pdfCropRequestSchema,
  pdfSyncQuerySchema,
  pdfSheetQuerySchema,
]);
export type PdfInspectionInput = z.infer<typeof pdfInspectionInputSchema>;
export const pdfObservationNames = [
  "page-info",
  "extracted-text",
  "font-info",
  "outlines",
  "internal-destinations",
] as const;
const physicalPage = z.number().int().positive();
export const pdfInternalDestinationSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("resolved"), page: physicalPage }),
  z.strictObject({
    status: z.literal("broken"),
    reason: z.enum([
      "missing_named_destination",
      "missing_page",
      "invalid_destination",
    ]),
  }),
]);
export const pdfOutlineItemSchema = z.strictObject({
  outline: physicalPage,
  depth: z.number().int().nonnegative(),
  title: z.string(),
  destination: pdfInternalDestinationSchema.nullable(),
});
const destination = { destination: pdfInternalDestinationSchema };
export const pdfInternalDestinationItemSchema = z.discriminatedUnion("source", [
  z.strictObject({
    ...destination,
    source: z.literal("outline"),
    outline: physicalPage,
  }),
  z.strictObject({
    ...destination,
    source: z.literal("link"),
    page: physicalPage,
    annotation: physicalPage,
  }),
  z.strictObject({
    ...destination,
    source: z.literal("named_destination"),
    name: z.string(),
  }),
]);
const probeTeXName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,99}$/);
// Published MCP schemas must not contain Unicode property escapes. Some clients
// compile patterns with engines that lack them and reject the whole tool list.
const probeFontNamePattern = /^[\p{L}\p{N} ._+-]{1,100}$/u;
const probeFontName = z
  .string()
  .min(1)
  .max(100)
  // The tool list has no room left for this rule, so a refusal explains it.
  .refine(
    (name) => probeFontNamePattern.test(name) && name.trim() === name,
    mcpConstraint(
      "Use letters, digits, spaces and . _ + - without a leading or trailing space",
    ),
  );
// Bump when document check or probe semantics change. Wire and inventory
// format versions are independent of this cache version.
export const DOCUMENT_CHECKER_VERSION = 3;
export const documentProbeSchema = z
  .object({
    engine: renderEngineSchema,
    documentClass: probeTeXName.default("article"),
    packages: z.array(probeTeXName).max(12).default([]),
    font: probeFontName.optional(),
    mathFont: probeFontName.optional(),
    japanese: z.boolean().default(false),
    fontFaces: z.array(documentProbeFontFaceSchema).min(1).max(4).optional(),
  })
  .strict()
  .refine(
    (input) =>
      (!input.font && !input.mathFont && !input.japanese) ||
      input.engine === "lualatex" ||
      (input.engine === "xelatex" && !input.japanese),
    {
      error:
        "Named font probes require LuaLaTeX or XeLaTeX; the Japanese font sample uses LuaLaTeX",
      params: {
        mcpHint:
          "Use engine lualatex or xelatex for font or mathFont and lualatex for japanese",
      },
    },
  );
export type DocumentProbe = z.infer<typeof documentProbeSchema>;
export const projectDocumentConditionsSchema = z
  .array(
    z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.enum([
          "purpose",
          "format",
          "required",
          "excluded",
          "change",
          "preserve",
          "unresolved",
        ]),
        basis: z.enum(["user_specified", "existing_document", "unconfirmed"]),
        text: z.string().trim().min(1).max(1000),
      }),
      z.strictObject({
        kind: z.literal("authoring_profile"),
        basis: z.literal("user_specified"),
        text: authoringProfileSchema,
      }),
    ]),
  )
  .max(50);
export const projectRevisionChangeSchema = z.object({
  description: z.string().trim().max(1000).optional(),
  conditionsVersion: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe(
      "Conditions version for this edit. Null means none. Defaults to the version at save time.",
    ),
});
export type ProjectRevisionChangeInput = z.infer<
  typeof projectRevisionChangeSchema
>;
export const projectReviewChecksSchema = z
  .array(
    z
      .object({
        type: z.enum(["machine", "visual", "source_comparison"]),
        status: z.enum([
          "passed",
          "needs_attention",
          "not_checked",
          "unavailable",
          "accepted_issue",
        ]),
        pages: z.array(z.number().int().min(1).max(100)).max(100).optional(),
        note: z.string().trim().max(1000).optional(),
      })
      .strict(),
  )
  .min(1)
  .max(100);
export type ProjectDocumentCondition = z.infer<
  typeof projectDocumentConditionsSchema
>[number];
export type ProjectReviewCheck = z.infer<
  typeof projectReviewChecksSchema
>[number];
export const projectJobSummarySchema = z
  .object({
    id: z.string().regex(/^job_[a-f0-9]{32}$/),
    status: JobStatusSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
    retryOfJobId: z.string().nullable(),
    errorCode: z.string().nullable(),
    outputs: z.array(renderOutputSchema),
    engine: renderEngineSchema.optional(),
    detailAccess: z
      .enum(["available", "different_connection", "expired"])
      .describe(
        "Whether this connection can open the Job details. A different connection may own the Job. After automatic cleanup the history entry is marked expired.",
      )
      .optional(),
  })
  .loose();
export const projectRevisionJobsPageSchema = z.object({
  items: z.array(projectJobSummarySchema),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
});
export const projectRevisionSummarySchema = z
  .object({
    id: projectRevisionIdSchema,
    revisionNumber: z.number().int().positive(),
    sourceId: z.string().regex(/^source_[a-f0-9]{32}$/),
    displayName: z.string(),
    originalFilename: z.string(),
    entrypoint: z.string(),
    outputs: z.array(renderOutputSchema),
    engine: renderEngineSchema.optional(),
    fontIds: fontIdsSchema.optional(),
    authoringProfile: authoringProfileSchema.optional(),
    createdAt: z.string(),
    jobs: z.array(projectJobSummarySchema),
    jobCount: z.number().int().nonnegative(),
    jobsHasMore: z.boolean(),
    jobsNextCursor: z.string().nullable(),
  })
  .loose();
export const projectSummarySchema = z
  .object({
    id: projectIdSchema,
    displayName: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    revisionCount: z.number().int().nonnegative(),
    latestRevision: z
      .object({
        id: projectRevisionIdSchema,
        revisionNumber: z.number().int().positive(),
        entrypoint: z.string(),
        engine: renderEngineSchema.optional(),
        displayName: z.string(),
        originalFilename: z.string(),
        createdAt: z.string(),
      })
      .loose()
      .nullable(),
  })
  .loose();
export const projectPageSchema = z.object({
  items: z.array(projectSummarySchema),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
});
/** list_projects keeps its original default. The two detail selectors are exclusive. */
export const projectBrowseInputSchema = z
  .strictObject({
    cursor: z.string().max(2048).optional(),
    pageSize: z.int().min(1).max(50).optional(),
    sources: z.literal(true).optional(),
    ...sourceFilters,
    sourceId: sourceDownloadIdSchema.optional(),
    jobId: jobIdSchema.optional(),
    offset: z.int().min(0).max(999_999_999).optional(),
  })
  .refine(validSourceDates, sourceDateHint)
  .refine(
    (input) =>
      input.sources ||
      !Object.keys(sourceFilters).some((key) => Object.hasOwn(input, key)),
    mcpConstraint("Use sources=true with Source search filters"),
  )
  .refine(
    ({ sources, sourceId, jobId, offset, cursor, pageSize }) =>
      sourceId || jobId
        ? !(sourceId && jobId) &&
          !sources &&
          cursor === undefined &&
          pageSize === undefined
        : offset === undefined,
    {
      params: {
        mcpHint:
          "Use sourceId or jobId alone with optional offset, or omit all three to list items",
      },
    },
  );
export type ProjectBrowseInput = z.infer<typeof projectBrowseInputSchema>;
export const projectBrowseResultSchema = z.union([
  z.strictObject({ page: projectPageSchema }),
  z.strictObject({ sources: sourceDownloadPageSchema }),
  z.strictObject({ source: sourceDownloadDetailSchema }),
]);

export const projectDetailSchema = projectSummarySchema
  .extend({
    revisions: z.array(projectRevisionSummarySchema),
    revisionsHasMore: z.boolean(),
    revisionsNextCursor: z.string().nullable(),
    latestRevision: projectRevisionSummarySchema.nullable(),
  })
  .loose();
export const attachProjectRevisionResponseSchema = z.object({
  id: projectRevisionIdSchema,
  projectId: projectIdSchema,
  sourceId: z.string().regex(/^source_[a-f0-9]{32}$/),
  revisionNumber: z.number().int().positive(),
  entrypoint: z.string(),
  outputs: z.array(renderOutputSchema),
  engine: renderEngineSchema.optional(),
  fontIds: fontIdsSchema.optional(),
  authoringProfile: authoringProfileSchema.optional(),
});
export type ProjectPage = z.infer<typeof projectPageSchema>;
export type ProjectDetail = z.infer<typeof projectDetailSchema>;
export type AttachProjectRevisionResponse = z.infer<
  typeof attachProjectRevisionResponseSchema
>;

export const jobArtifactSchema = z.object({
  type: z.string().min(1),
  relativePath: z.string().min(1),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.iso.datetime(),
  downloadUrl: z.string().startsWith("/api/v1/jobs/"),
});
export type JobArtifact = z.infer<typeof jobArtifactSchema>;

export const renderStageStatusSchema = z.enum([
  "not_requested",
  "queued",
  "running",
  "succeeded",
  "failed",
  "timeout",
  "canceled",
  "skipped",
]);
export const renderStageSchema = z.object({
  status: renderStageStatusSchema,
  completedAt: z.iso.datetime().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
});
export const jobStagesSchema = z.object({
  pdf: renderStageSchema.extend({
    sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
  }),
  svg: renderStageSchema.extend({ attempt: z.number().int().min(1).max(8) }),
});
export type JobStages = z.infer<typeof jobStagesSchema>;

export const previewRecoverySchema = z.object({
  page: z.literal(1),
  state: z.enum(["missing", "failed"]),
  errorCode: z.string().nullable(),
  retryable: z.boolean(),
});
export type PreviewRecovery = z.infer<typeof previewRecoverySchema>;

export {
  generatedFileNote,
  texFileError,
  publicRenderMessage,
  renderFailureMessage,
  splitWarnings,
} from "./render-messages.js";

export const jobResponseSchema = z.object({
  observedAt: z.iso.datetime().optional(),
  fontIds: fontIdsSchema.optional(),
  id: z.string(),
  status: JobStatusSchema,
  sourceSize: z.number().int().nonnegative(),
  sourceSha256: z.string(),
  sourceId: z.string().nullable().optional(),
  entrypoint: z.string().optional(),
  outputs: z.array(renderOutputSchema).optional(),
  engine: renderEngineSchema.optional(),
  runtimeDigest: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/)
    .nullable()
    .optional(),
  previousRuntimeDigest: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/)
    .optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  retention: retentionSchema.optional(),
  retentionExpiresAt: z.iso.datetime().nullable().default(null),
  artifacts: z.array(jobArtifactSchema).default([]),
  previews: z.array(jobArtifactSchema).default([]),
  // Generated pages with another DPI or pixel size. `previews` holds only 150 DPI pages.
  previewLimits: previewLimitsSchema.optional(),
  previewPageSizes: previewPageSizesSchema.optional(),
  previewVariants: z.array(previewVariantSchema).optional(),
  previewPageCount: z.number().int().min(1).max(100).optional(),
  previewRecovery: previewRecoverySchema
    .extend({ retryUrl: z.string().startsWith("/api/v1/jobs/").nullable() })
    .optional(),
  stages: jobStagesSchema.optional(),
});
export type JobResponse = z.infer<typeof jobResponseSchema>;

export interface JobRetryResponse {
  id: string;
  retryOfJobId: string;
}

export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string().optional(),
  }),
});

export const createUserSchema = z
  .object({
    email: z.email().max(320).nullable().optional(),
    displayName: userDisplayNameSchema,
    role: roleSchema,
    authentication: z.discriminatedUnion("type", [
      z
        .object({
          type: z.literal("external"),
          subject: z.string().min(1).max(500),
          preferredUsername: z.string().min(1).max(500).optional(),
          emailAtProvider: z.email().max(320).optional(),
        })
        .strict(),
      z
        .object({
          type: z.literal("password"),
          loginName: z.string().regex(/^[a-z0-9][a-z0-9._-]{2,63}$/),
          password: z.string().min(12).max(1024),
        })
        .strict(),
    ]),
  })
  .strict();

export const createServiceAccountSchema = z
  .object({
    ownerUserId: z.string(),
    name: z
      .string()
      .min(1)
      .max(100)
      .refine((value) => !hasNulCharacter(value)),
    clientType: z.enum(["codex", "claude-code", "mcp", "ci", "generic"]),
  })
  .strict();

export const renderApiScopes = [
  "render:create",
  "render:read:own",
  "render:project:read",
  "render:project:state:read",
  "render:project:state:write",
  "render:project:delete",
  "render:draft:read",
  "render:draft:write",
  "render:pdf:inspect",
  "render:fonts:read",
  "render:fonts:write",
  "render:fonts:share",
  "render:fonts:prepare",
] as const;
export type RenderApiScope = (typeof renderApiScopes)[number];
export const fontPreparationScopes = [
  "render:create",
  "render:project:read",
  "render:fonts:read",
  "render:fonts:write",
] as const satisfies readonly RenderApiScope[];
export const localFontPreparationScopes = [
  "render:fonts:prepare",
  ...fontPreparationScopes,
] as const satisfies readonly RenderApiScope[];

export const localFontPreparationMessage =
  "Missing permissions ({missing}). Ask an administrator to issue a new render API key with {required} and configure Local MCP to use it.";

export const localFontPreparationPurpose = "local_font_preparation";

const localFontPreparationDetails = z.strictObject({
  purpose: z.literal(localFontPreparationPurpose),
  missingScopes: z
    .array(z.enum(localFontPreparationScopes))
    .min(1)
    .max(localFontPreparationScopes.length)
    .refine((scopes) => new Set(scopes).size === scopes.length),
  alternative: z.strictObject({ surface: z.literal("api_key") }),
});

export function localFontPreparationGuidance(
  missing: readonly (typeof localFontPreparationScopes)[number][],
  translate: (message: string) => string,
) {
  return translate(localFontPreparationMessage)
    .replace("{missing}", missing.join(", "))
    .replace("{required}", localFontPreparationScopes.join(", "));
}

export function localFontPreparationDiagnostic(
  code: string,
  status: number,
  details: unknown,
  translate: (message: string) => string = (message) => message,
) {
  // Other operations also report missing scopes and API key alternatives.
  if (
    typeof details !== "object" ||
    details === null ||
    !Object.hasOwn(details, "purpose") ||
    !("purpose" in details) ||
    details.purpose !== localFontPreparationPurpose
  )
    return;
  const parsed = localFontPreparationDetails.safeParse(details);
  if (code !== "INSUFFICIENT_SCOPE" || status !== 403 || !parsed.success)
    return { details: undefined, message: translate("The operation failed.") };
  return {
    details: parsed.data,
    message: localFontPreparationGuidance(parsed.data.missingScopes, translate),
  };
}

export const sourceLimitsSchema = z.object({
  maxUploadBytes: z.int().positive(),
  maxExtractedBytes: z.int().positive(),
  maxFileCount: z.int().positive(),
  maxZipEntries: z.int().positive(),
});
export const adminApiScopes = [
  "admin:users:read",
  "admin:users:write",
  "admin:service-accounts:read",
  "admin:service-accounts:write",
  "admin:api-keys:read",
  "admin:api-keys:write",
  "admin:jobs:read",
  "admin:jobs:write",
  "admin:system:read",
  "admin:system:write",
  "admin:update:read",
  "admin:update:write",
  "admin:tex-environment:read",
  "admin:tex-environment:write",
  "admin:audit:read",
  "admin:*",
] as const;
export const adminApiScopeLabels: Readonly<
  Record<(typeof adminApiScopes)[number], string>
> = {
  "admin:users:read": "Read users",
  "admin:users:write": "Change users",
  "admin:service-accounts:read": "Read service accounts",
  "admin:service-accounts:write": "Change service accounts",
  "admin:api-keys:read": "Read API keys",
  "admin:api-keys:write": "Issue, rotate, and revoke API keys",
  "admin:jobs:read": "Read jobs",
  "admin:jobs:write": "Operate jobs",
  "admin:system:read": "Read system status and settings",
  "admin:system:write": "Change system settings",
  "admin:update:read": "Read application update state",
  "admin:update:write": "Request application update operations (owner only)",
  "admin:tex-environment:read": "Read TeX environment state",
  "admin:tex-environment:write":
    "Request TeX environment operations (owner only for runtime mutations)",
  "admin:audit:read": "Read audit logs",
  "admin:*": "All administration operations (owner-only key issuance)",
};
export const adminMutationReasonSchema = z.string().trim().min(1).max(500);
export const adminRetentionCleanupSchema = z
  .strictObject({
    kind: z.enum(["outputs", "sources"]),
    userId: cleanupCursor.optional(),
    cursor: cleanupCursor.optional(),
    planHash: retentionCleanupSchema.shape.planHash.optional(),
    reason: adminMutationReasonSchema.optional(),
  })
  .refine((input) => !input.planHash || !!input.reason);
export const adminMutationReasonRequestSchema = z.strictObject({
  reason: adminMutationReasonSchema,
});
export type AdminMutationReason = z.infer<typeof adminMutationReasonSchema>;
export const apiKeyScopeSchema = z.enum([
  ...renderApiScopes,
  ...adminApiScopes,
]);

/** Accept an explicit UTC offset and keep one UTC form that sorts by time. */
export const utcTimestampSchema = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());

export const createApiKeySchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(100)
      .refine((value) => !hasNulCharacter(value)),
    scopes: z
      .array(apiKeyScopeSchema)
      .min(1)
      .max(32)
      .refine(
        (scopes) => new Set(scopes).size === scopes.length,
        "API key scopes must be unique",
      )
      .refine(
        (scopes) =>
          scopes.every((scope) => scope.startsWith("render:")) ||
          scopes.every((scope) => scope.startsWith("admin:")),
        "Render and admin scopes cannot be mixed",
      ),
    expiresAt: utcTimestampSchema.nullable().optional(),
  })
  .strict();

export const maintenanceModeSchema = z.enum([
  "normal",
  "reject-new-jobs",
  "read-only",
  "lockdown",
]);
export type MaintenanceMode = z.infer<typeof maintenanceModeSchema>;

export const texPassSchema = z.strictObject({
  number: z.number().int().positive().describe("TeX run number from latexmk."),
  isFinal: z
    .boolean()
    .describe("This was the last TeX pass observed in its latexmk invocation."),
});
export type TexPass = z.infer<typeof texPassSchema>;

const logDiagnosticLocation = {
  logLine: z.number().int().positive().optional(),
  messageTruncated: z.boolean().optional(),
  tool: z.string().optional(),
  texPass: texPassSchema.optional(),
};

export const diagnosticCoverageSchema = z.object({
  scannedLines: z.number().int().nonnegative(),
  errorsOmitted: z.number().int().nonnegative(),
  warningsOmitted: z.number().int().nonnegative(),
  messagesTruncated: z.number().int().nonnegative(),
});

export const structuredErrorsSchema = z.object({
  success: z.boolean(),
  exitCode: z.number().int().nullable(),
  coverage: diagnosticCoverageSchema.optional(),
  errors: z.array(
    z.object({
      type: z.string().optional(),
      file: z.string(),
      line: z.number().int().nullable(),
      message: z.string(),
      ...logDiagnosticLocation,
    }),
  ),
  warnings: z.array(
    z.object({
      type: z.string(),
      file: z.string().nullable(),
      line: z.number().int().nullable(),
      message: z.string(),
      ...logDiagnosticLocation,
    }),
  ),
});
export type StructuredErrors = z.infer<typeof structuredErrorsSchema>;
