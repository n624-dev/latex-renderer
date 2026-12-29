import {
  retentionSchema,
  fontCheckSchema,
  fontReportSchema,
  fontIdsSchema,
  fontIdSchema,
  fontDetailSchema,
  accessibilityReviewSchema,
  authoringProfileAssessmentSchema,
  authoringProfileAvailabilitySchema,
  pdfAccessibilityReportSchema,
  JobStatusSchema,
  renderIdempotencyKeyPattern,
  projectBrowseInputSchema,
  projectBrowseResultSchema,
  projectDetailSchema,
  attachProjectRevisionResponseSchema,
  authoringProfileSchema,
  projectRetentionQuerySchema,
  projectRetentionSchema,
  projectRetentionUpdateSchema,
  projectFinalVersionSchema,
  projectFinalVersionUpdateSchema,
  projectIdSchema,
  projectRevisionIdSchema,
  projectRevisionJobsPageSchema,
  projectDocumentConditionsSchema,
  projectRevisionChangeSchema,
  projectReviewChecksSchema,
  renderEngineSchema,
  defaultRenderEngine,
  renderManifestInputFilesSchema,
  manifestPaging,
  manifestPageSchema,
  productionSchema,
  fontEvidenceSchema,
  fontDiffSchema,
  stageEvidenceSchema,
  stageConditionsSchema,
  runtimePhaseSecondsSchema,
  runtimeBoundarySamplesSchema,
  rendererContainerLimitsSchema,
  recorderResourcesSchema,
  workCacheFallbackReasonSchema,
  renderReproducibilitySchema,
  recordedDateProfileSchema,
  diagnosticCoverageSchema,
  texPassSchema,
  pdfCropRequestSchema,
  pdfSyncQuerySchema,
  pdfSheetQuerySchema,
  pdfStructureReasonsSchema,
  pdfObservationNames,
  pdfInternalDestinationItemSchema,
  pdfOutlineItemSchema,
  documentProbeFontResultSchema,
  documentProbeSchema,
  renderOutputsSchema,
  jobStagesSchema,
  previewRecoverySchema,
  draftReplyQuotaUsageSchema,
  quotaOnlyStorageSchema,
  storageQuotaDiagnosticSchema,
  renderApiScopes,
  sourceLimitsSchema,
  projectDisplayNameSchema,
  hasNulCharacter,
} from "./index.js";
import {
  authoringTopics,
  maxInspectionImageBytes,
  maxLocalPreviewDownloadPages,
  maxPreviewPagesPerRequest,
  maxPreviewSheetPages,
  maxRenderLogWindowBytes,
  rendererMcpToolPolicies,
  sourceDownloadTargetSchema,
  type RendererMcpTool,
} from "./renderer-mcp.js";
import {
  previewDimensionFields,
  previewLimitsSchema,
  previewResolutionFields,
  previewResolutionSchema,
} from "./preview-resolution.js";
import { z } from "zod";
import { mcpConstraint, withMcpInputErrors } from "./mcp-input-error.js";
import {
  compactMcpInputJsonSchema,
  compactMcpOutputJsonSchema,
} from "./mcp-output-json-schema.js";
import {
  rendererMcpEnglishText,
  type RendererMcpTranslate,
} from "./renderer-mcp-messages.js";
export {
  installMcpInputReplies,
  mcpParseOptions,
  mcpInputError,
  withMcpInputErrors,
} from "./mcp-input-error.js";
export {
  compactMcpInputJsonSchema,
  compactMcpSchema,
} from "./mcp-output-json-schema.js";
export {
  projectFinalVersionText,
  renderDiagnosticsText,
  renderLogText,
  safeMcpTextValue,
  sanitizeMcpTextControls,
} from "./render-diagnostics-text.js";

const dateProfileInput = renderReproducibilitySchema
  .optional()
  .describe(
    "LuaLaTeX only. Fixed uses the supplied UTC date. Latest uses each PDF or SVG start time, including retries.",
  );

const deliveryModeSchema = z.enum([
  "inline_image",
  "mcp_resource",
  "protected_web_download",
  "gateway_download",
  "native_file_download",
  "local_file",
]);

const artifactDeliveryFields = {
  retention: retentionSchema.optional(),
  expiresAt: z.string().nullable(),
  inlineMaxBytes: z.number().int().positive().nullable(),
  deliveryModes: z.array(deliveryModeSchema),
};
const protectedFallbackSchema = z.strictObject({
  url: z.url(),
  access: z.enum(["renderer_sign_in", "gateway_approved_browser"]),
  linkExpiresAt: z.string().optional(),
});
const revisionDeliveryFields = {
  ...artifactDeliveryFields,
  fallbackUnavailableReason: z
    .enum(["gateway_size_limit", "agent_upgrade_required"])
    .optional(),
  protectedFallback: protectedFallbackSchema
    .extend({
      archiveEntry: z.string().optional(),
      renewWith: z.literal("get_project_revision_downloads").optional(),
    })
    .optional(),
};

const revisionExportAvailability = z.enum([
  "unavailable",
  "expired",
  "pending",
]);
const unavailableDelivery = z.strictObject({
  ...revisionDeliveryFields,
  availability: revisionExportAvailability,
});
const revisionFileFields = {
  size: z.number().int().nonnegative(),
  sha256: z.string(),
  filename: z.string(),
  availability: z.literal("available"),
};
const revisionProductionFile = z.union([
  unavailableDelivery.extend({ reason: z.string() }),
  z.strictObject({
    ...revisionDeliveryFields,
    ...revisionFileFields,
    mimeType: z.literal("application/json"),
    resourceUri: z.string().optional(),
  }),
]);

export const mcpConnectionCapabilitiesSchema = z.strictObject({
  operations: z.array(z.string()),
  deliveryModes: z.array(deliveryModeSchema),
  gatewayMaxDownloadBytes: z.int().positive().optional(),
  previewLimits: z.strictObject({
    ...previewLimitsSchema.partial().shape,
    selectedPagesPerRequest: z.int().positive().optional(),
    sheetPagesPerRequest: z.int().positive().optional(),
    downloadPagesPerRequest: z.int().positive().optional(),
    inspectionImageBytes: z.int().positive().optional(),
  }),
});

export function mcpConnectionCapabilities(
  operations: string[],
  deliveryModes: z.infer<
    typeof mcpConnectionCapabilitiesSchema
  >["deliveryModes"],
  limits?: z.infer<typeof previewLimitsSchema>,
): z.infer<typeof mcpConnectionCapabilitiesSchema> {
  return {
    operations: operations.toSorted(),
    deliveryModes,
    previewLimits: {
      ...limits,
      ...(operations.includes("get_render_preview_pages")
        ? { selectedPagesPerRequest: maxPreviewPagesPerRequest }
        : {}),
      ...(operations.includes("get_render_preview_sheet")
        ? { sheetPagesPerRequest: maxPreviewSheetPages }
        : {}),
      ...(operations.includes("download_render_artifacts")
        ? { downloadPagesPerRequest: maxLocalPreviewDownloadPages }
        : {}),
      ...([
        "get_render_preview_crop",
        "get_render_preview_sheet",
        "get_attached_pdf_inspection",
      ].some((name) => operations.includes(name))
        ? { inspectionImageBytes: maxInspectionImageBytes }
        : {}),
    },
  };
}

const jobId = z.string().regex(/^job_[a-f0-9]{32}$/);
const sourceId = z.string().regex(/^source_[a-f0-9]{32}$/);
const idempotencyKey = z
  .string()
  .min(16)
  .max(200)
  .optional()
  .describe(
    "Replay with the same key and inputs within 24h per user and operation. Use a new key for a new run.",
  );
const draftIdempotencyKey = idempotencyKey.describe(
  "Reuse the same key and inputs to replay for 24h. Keys are reserved for 7 days.",
);
const chatGptFile = z
  .object({
    download_url: z.string().min(1).max(8192),
    file_id: z.string().min(1).max(256),
    mime_type: z.string().max(256).optional(),
    file_name: z.string().max(1024).optional(),
  })
  .strict();
const jobStatus = z.enum([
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
]);
const artifactSchema = z
  .object({
    type: z.string(),
    filename: z.string(),
    mimeType: z.string(),
    relativePath: z.string(),
    size: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    pageCount: z.number().int().positive().nullable(),
    resourceUri: z.string().regex(/^latex-renderer:\/\/jobs\//),
  })
  .strict();
const sourceSchema = z
  .object({
    id: sourceId,
    status: z.enum([
      "reserved",
      "uploading",
      "ready",
      "deleting",
      "deleted",
      "expired",
    ]),
    size: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    paths: z.array(z.string()),
    createdAt: z.string(),
    expiresAt: z.string(),
    retention: retentionSchema.optional(),
    revisionOf: sourceId.nullable(),
  })
  .strict();
const sourceAttachmentResult = z.strictObject({
  source: sourceSchema,
  entrypoint: z.string().optional(),
  archiveReceipt: z
    .strictObject({
      originalName: z.string().nullable(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .optional()
    .describe("Original ZIP attachment name and SHA-256, when recorded."),
  nonUtf8Paths: z
    .array(z.string())
    .optional()
    .describe(
      "Text paths with invalid UTF-8. Empty means all checked files passed. Omitted for older unchecked imports.",
    ),
  receipts: z
    .array(
      z.strictObject({
        originalName: z.string().nullable(),
        path: z.string(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      }),
    )
    .optional(),
});
const sourceUploadSchema = z
  .object({
    uploadId: sourceId,
    sourceId,
    expectedBytes: z.number().int().positive(),
    receivedBytes: z.number().int().nonnegative(),
    expiresAt: z.string(),
    retention: retentionSchema.optional(),
    maxChunkBytes: z.number().int().positive(),
  })
  .strict();
const specified = z.unknown().nonoptional();
const omitted = z.never().optional();

export function constrainInput<T extends z.ZodObject>(
  schema: T,
  constraint: z.ZodType,
  message: string,
): T {
  // Serialize the same constraint that validates the parsed input. Keep the
  // base schema an object so MCP can advertise its properties at the top level.
  const jsonSchema = z.toJSONSchema(constraint, { io: "input" });
  delete jsonSchema.$schema;
  // The enclosing object already declares the arguments and their types.
  // In open presence checks, required alone expresses a specified argument.
  for (const branch of jsonSchema.oneOf ?? jsonSchema.anyOf ?? []) {
    if (branch.type !== "object" || branch.additionalProperties !== undefined)
      continue;
    delete branch.type;
    if (!branch.properties) continue;
    const required = new Set(branch.required);
    branch.properties = Object.fromEntries(
      Object.entries(branch.properties).filter(
        ([name, field]) =>
          !required.has(name) ||
          typeof field !== "object" ||
          Object.keys(field).length > 0,
      ),
    );
    if (!Object.keys(branch.properties).length) delete branch.properties;
  }
  return schema
    .refine(
      (input) => constraint.safeParse(input).success,
      mcpConstraint(message),
    )
    .meta({ allOf: [jsonSchema] });
}

export const projectCreationKey = z
  .string()
  .regex(renderIdempotencyKeyPattern)
  .optional();
export function jobHistoryInput(maxCursor: number) {
  return constrainInput(
    z.strictObject({
      cursor: z.string().max(maxCursor).optional(),
      pageSize: z.number().int().min(1).max(50).optional(),
      account: z.literal(true).optional(),
      status: JobStatusSchema.optional(),
      projectId: projectIdSchema.optional(),
      revisionId: projectRevisionIdSchema.optional(),
    }),
    z.union([
      z.object({ account: specified, projectId: omitted, revisionId: omitted }),
      z.object({
        projectId: specified,
        revisionId: specified,
        account: omitted,
        status: omitted,
      }),
    ]),
    "Specify account=true or both projectId and revisionId",
  );
}

const sourceFileSchema = constrainInput(
  z.strictObject({
    path: z.string().min(1).max(2048),
    text: z.string().max(1_048_576).optional(),
    base64: z.string().max(1_400_000).optional(),
  }),
  z.xor([z.object({ text: specified }), z.object({ base64: specified })]),
  "Specify exactly one of text or base64",
);
// The complete tool catalog has a size budget, so these schemas stay short.
const packageExternalProcessingSchema = z
  .strictObject({
    state: z.enum(["depends_on_use", "not_checked"]),
    normalUse: z.literal("unsupported_by_renderer").optional(),
    requires: z.enum(["shell_escape", "separate_program"]).optional(),
    program: z.string().optional(),
    supportedUse: z.string().nullable().optional(),
    documentation: z.string().optional(),
    evidence: z.literal("package_documentation").optional(),
  })
  .describe("Documented external step, whether installed or not");
const renderedPdfFontsSchema = z
  .strictObject({
    jobId: z.string(),
    pdfSha256: z.string(),
    status: z.enum(["compared", "not_checked"]),
    observedFonts: z.array(z.string()),
    truncated: z.boolean(),
    items: z.array(
      z.strictObject({
        name: z.string(),
        style: z.string().optional(),
        postScriptName: z.string().optional(),
        state: z.enum(["listed", "not_listed", "not_checked"]),
        matchedFonts: z.array(z.string()),
        reason: z.string().nullable(),
      }),
    ),
    finalQuality: z.literal("not_checked"),
  })
  .describe("Names listed in the PDF, including figures and unused fonts");
const looseAttachments = z.array(chatGptFile).min(2).max(100);
const loosePaths = z.array(sourceFileSchema.shape.path).min(2).max(100);
const jobSchema = z
  .object({
    id: jobId,
    status: jobStatus,
    observedAt: z.iso.datetime().optional(),
    fontIds: fontIdsSchema.optional(),
    engine: renderEngineSchema,
    runtimeDigest: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .nullable(),
    previousRuntimeDigest: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional(),
    rendererVersion: z.string(),
    sourceId: z.string().nullable(),
    projectRevisionId: projectRevisionIdSchema.nullable(),
    authoringProfile: authoringProfileSchema.optional(),
    entrypoint: z.string(),
    outputs: z.array(z.enum(["pdf", "svg"])),
    createdAt: z.string(),
    updatedAt: z.string(),
    queuedAt: z.string().nullable(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    retention: retentionSchema.optional(),
    retentionExpiresAt: z.string().nullable(),
    exitCode: z.number().int().nullable(),
    retryOf: z.string().nullable(),
    errorCode: z.string().nullable(),
    errorMessage: z.string().nullable(),
    previewAvailable: z.boolean(),
    previewPages: z.array(z.number().int().positive()),
    previewRecovery: previewRecoverySchema
      .extend({ retryTool: z.literal("get_render_preview").nullable() })
      .optional(),
    artifacts: z.array(artifactSchema),
    webResultUrl: z.url(),
    stages: jobStagesSchema.optional(),
  })
  .strict();
export const statusOptions = {
  waitSeconds: z.int().min(0).max(10).optional(),
  compact: z.boolean().optional(),
};
const statusFields = jobSchema
  .pick({
    id: true,
    status: true,
    observedAt: true,
    createdAt: true,
    updatedAt: true,
    queuedAt: true,
    startedAt: true,
    finishedAt: true,
    exitCode: true,
    errorCode: true,
    errorMessage: true,
    stages: true,
  })
  .partial({
    queuedAt: true,
    startedAt: true,
    finishedAt: true,
    exitCode: true,
  });
export const compactJobSchema = statusFields.extend({
  compact: z.literal(true),
  pageCount: z.int().nonnegative().nullable(),
  artifactCounts: z.record(z.string(), z.int().nonnegative()),
  artifactsOmitted: z.boolean(),
});

const statusProjection = z.object(statusFields.shape);
export function compactJob(
  job: z.infer<typeof statusFields> & {
    artifacts: { type: string; pageCount?: number | null }[];
    previews?: { type: string }[];
    previewPageCount?: number | undefined;
  },
) {
  const artifacts = [...job.artifacts, ...(job.previews ?? [])];
  const counts = new Map<string, number>();
  for (const { type } of artifacts)
    counts.set(type, (counts.get(type) ?? 0) + 1);
  return {
    ...statusProjection.parse(job),
    compact: true as const,
    pageCount:
      job.previewPageCount ??
      job.artifacts.find((item) => item.type === "pdf")?.pageCount ??
      null,
    artifactCounts: Object.fromEntries(counts),
    artifactsOmitted: artifacts.length > 0,
  };
}

const jobArtifactInventorySchema = jobSchema.extend({
  artifacts: z.array(
    artifactSchema.extend({
      ...artifactDeliveryFields,
      availability: z.literal("available"),
      fallbackUnavailableReason: z.literal("gateway_size_limit").optional(),
      protectedFallback: protectedFallbackSchema
        .extend({ renewWith: z.literal("get_render_artifacts").optional() })
        .optional(),
    }),
  ),
  unavailableArtifacts: z.array(
    artifactSchema.omit({ pageCount: true, resourceUri: true }).extend({
      ...artifactDeliveryFields,
      availability: z.enum(["expired", "deleted", "unavailable"]),
    }),
  ),
});
const retainedSourcesSchema = z
  .array(
    z.strictObject({
      sourceId,
      reasons: z.array(z.string()).max(12),
    }),
  )
  .max(50);
const cleanupRetentionSchema = z.strictObject({
  retainedRevisions: z
    .array(
      z.strictObject({
        revisionId: projectRevisionIdSchema,
        reasons: z.array(z.string()).max(10),
      }),
    )
    .max(50),
  retainedSources: retainedSourcesSchema,
});
const cleanupReasons = new Set([
  "latest",
  "adopted",
  "protected",
  "reviewed",
  "linked_job",
  "draft_origin",
  "plan_changed",
  "selection_protected",
  "revision_reference",
  "draft_reference",
  "job_reference",
  "draft_input_reference",
  "job_lease",
  "download_lease",
  "backup_protection",
  "backup_check_pending",
  "source_expiry",
  "cleanup_retry",
  "cleanup_failed",
  "awaiting_source_cleanup",
]);

export function cleanupRecovery(code: string, retention: unknown) {
  if (
    code !== "REVISION_CLEANUP_CHANGED" &&
    code !== "REVISION_CLEANUP_PROTECTED"
  )
    return undefined;
  const { data } = cleanupRetentionSchema.safeParse(retention);
  if (
    data === undefined ||
    [...data.retainedRevisions, ...data.retainedSources].some(
      ({ reasons }) => !reasons.every((reason) => cleanupReasons.has(reason)),
    )
  )
    return undefined;
  return { cleanupRetention: data };
}

export const rendererMcpRecoveryDetailsSchema = z.object({
  retryAfterSeconds: z.number().int().positive().optional(),
  expectedOffset: z.number().int().nonnegative().optional(),
  previewErrorCode: z
    .string()
    .regex(/^[A-Z0-9_]{1,64}$/)
    .optional(),
  retryable: z.boolean().optional(),
  currentVersion: z.number().int().nonnegative().nullable().optional(),
});
const errorSchema = z
  .object({
    code: z.string(),
    message: z.string(),
    status: z.number().int(),
    ...rendererMcpRecoveryDetailsSchema.shape,
  })
  .strict();

// Tool text carries the localized diagnostic. Describe the structured byte
// counts as a map so the catalogue stays within the wire size limit.
const quotaToolDetailsSchema = z.object({
  storageQuota: storageQuotaDiagnosticSchema.shape.storageQuota
    .unwrap()
    .omit({ quotaOnly: true })
    .extend({ visible: z.record(z.string(), z.int().nonnegative()) }),
});
const quotaErrorSchema = errorSchema.extend({
  details: quotaToolDetailsSchema.optional(),
});
const draftEditQuotaErrorSchema = errorSchema.extend({
  details: z
    .object({
      storageQuota: quotaToolDetailsSchema.shape.storageQuota
        .extend({ quotaOnly: quotaOnlyStorageSchema.optional() })
        .optional(),
      draftReplyQuota: storageQuotaDiagnosticSchema.shape.draftReplyQuota,
    })
    .optional(),
});

const storageDiagnostics = z.literal("v2").optional();

const bytes = z.number().int().nonnegative();
const cleanupHash = z.string().regex(/^[a-f0-9]{64}$/);
export const revisionCleanupPlanSchema = z.strictObject({
  projectId: projectIdSchema,
  planHash: cleanupHash,
  estimatedSourceBytes: bytes.describe(
    "Bytes losing their last reference. Source expiry and backup protection still apply.",
  ),
  entries: z.array(
    z.strictObject({
      revisionId: projectRevisionIdSchema,
      sourceId,
      reasons: z
        .array(z.string())
        .describe(
          "Empty means eligible. Reasons include latest, adopted, explicit protection, PDF review, Draft base or Job history.",
        ),
      sourceBytes: bytes,
      references: bytes.describe(
        "Archive references, including this revision.",
      ),
    }),
  ),
});

/** Bytes of the selected, removable revisions' archives that other references
 * keep. Each archive counts once. */
export function sharedSourceBytes(
  entries: readonly {
    sourceId: string;
    reasons: readonly string[];
    sourceBytes: number;
    references: number;
  }[],
): number {
  const removable = entries.filter(({ reasons }) => reasons.length === 0);
  const sources = new Map(removable.map((entry) => [entry.sourceId, entry]));
  let total = 0;
  for (const [id, { sourceBytes, references }] of sources)
    if (references > removable.filter((entry) => entry.sourceId === id).length)
      total += sourceBytes;
  return total;
}

const sourceAttributionSchema = z.strictObject({
  sourceId,
  archiveBytes: bytes,
  revisions: z.array(
    z.strictObject({
      projectId: projectIdSchema,
      revisionId: projectRevisionIdSchema,
    }),
  ),
  draftProjectIds: z.array(projectIdSchema),
  jobs: z
    .array(
      z.strictObject({
        jobId,
        kind: z.enum(["source", "draft_input"]),
      }),
    )
    .optional(),
});

const legacyProjectBreakdownSchema = z.object({
  sourceCount: bytes,
  sourceBytes: bytes,
  outputBytes: bytes,
  reservedOutputBytes: bytes,
  previewReservationBytes: bytes.optional(),
  sourceAttribution: z.array(sourceAttributionSchema).optional(),
  sourceAttributionTruncated: z
    .boolean()
    .optional()
    .describe("The reference list is partial."),
});
const legacyAccountBreakdownSchema = z.object({
  sourceBytes: bytes,
  jobAndReservationBytes: bytes,
  outputBytes: bytes.optional(),
  reservedOutputBytes: bytes.optional(),
  legacyJobSourceBytes: bytes.optional(),
  previewReservationBytes: bytes,
  sourceTreeBytes: z.null(),
  draftCacheBytes: bytes,
  totalBytes: bytes.describe("Visible account usage."),
  quotaUsedBytes: bytes.optional().describe("Enforced account usage."),
  quotaBytes: bytes,
});
const legacyProjectStorageUsageSchema = z.object({
  projectId: projectIdSchema,
  measuredAt: z.string(),
  project: legacyProjectBreakdownSchema,
  user: legacyAccountBreakdownSchema,
  physicalBytes: z.null(),
});
const projectStorageUsageSchema = legacyProjectStorageUsageSchema
  .strict()
  .extend({
    project: legacyProjectBreakdownSchema.strict().extend({
      jobMetadataBytes: bytes.optional(),
    }),
    user: legacyAccountBreakdownSchema.strict().extend({
      jobMetadataBytes: bytes.optional(),
      quotaOnly: quotaOnlyStorageSchema.optional(),
      draftReplyQuota: draftReplyQuotaUsageSchema.optional(),
    }),
  });

/** Project the response onto the fields published in v1.7.4. */
export function legacyProjectStorageUsage(
  usage: z.input<typeof legacyProjectStorageUsageSchema>,
) {
  return legacyProjectStorageUsageSchema.parse(usage);
}

// Avoid repeating the storage breakdown in the advertised schemas of tools
// that cannot reserve bytes or create a new Source.
const quotaAdmissionTools = new Set<string>([
  "begin_source_upload",
  "create_render",
  "create_source",
  "delete_project_file",
  "delete_source_file",
  "import_source_attachment",
  "open_project_draft",
  "render_project_draft",
  "render_project_revision",
  "retry_render",
  "retry_svg_render",
  "save_project_draft",
  "update_project_file",
  "update_source_file",
] satisfies RendererMcpTool[]);

function oauthToolMeta(tool: RendererMcpTool) {
  const { scope } = rendererMcpToolPolicies[tool];
  return {
    securitySchemes: [
      { type: "oauth2", scopes: scope === null ? [] : [scope] },
    ],
  };
}

function operationOutput<T extends z.ZodType, const Name extends string>(
  operation: Name,
  result: T,
) {
  const error =
    operation === "apply_project_revision_cleanup"
      ? errorSchema.extend({
          cleanupRetention: cleanupRetentionSchema.optional(),
        })
      : operation === "apply_project_changes"
        ? draftEditQuotaErrorSchema
        : quotaAdmissionTools.has(operation)
          ? quotaErrorSchema
          : errorSchema;
  return compactMcpOutputJsonSchema(
    z.strictObject({
      success: z.boolean(),
      operation: z.literal(operation),
      result: result.optional(),
      error: error.optional(),
    }),
  );
}

const zipExpansionLimitsSchema = sourceLimitsSchema.pick({
  maxZipEntries: true,
  maxExtractedBytes: true,
});

const operationAlternativeSchema = z.union([
  z.strictObject({
    surface: z.literal("local_mcp"),
    tools: z.array(z.string()),
  }),
  z.strictObject({ surface: z.enum(["web", "remote_mcp", "api_key"]) }),
]);
export const localOperationAvailabilitySchema = z.record(
  z.string(),
  z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("available") }),
    z.strictObject({
      status: z.literal("missing_scope"),
      missingScopes: z.array(z.enum(renderApiScopes)),
      alternative: operationAlternativeSchema,
    }),
    z.strictObject({
      status: z.enum(["server_storage_unavailable", "local_unsupported"]),
      alternative: operationAlternativeSchema,
    }),
  ]),
);

const draftVersion = z.number().int().positive();
const draftPath = z.string().min(1).max(2048);
const draftFileSha256 = z.string().regex(/^[a-f0-9]{64}$/);
const draftFileResult = z
  .object({ path: draftPath, sha256: draftFileSha256 })
  .strict();
export const draftChangeResultSchema = z
  .object({
    projectId: projectIdSchema,
    baseVersion: draftVersion,
    version: draftVersion,
    changedPaths: z.array(draftPath),
    summary: z
      .object({
        files: z.array(
          z.discriminatedUnion("kind", [
            draftFileResult.extend({ kind: z.enum(["added", "modified"]) }),
            z.object({ kind: z.literal("deleted"), path: draftPath }).strict(),
            draftFileResult.extend({
              kind: z.literal("renamed"),
              fromPath: draftPath,
            }),
          ]),
        ),
        buildSettings: z
          .object({
            entrypoint: z
              .object({ before: draftPath, after: draftPath })
              .strict()
              .optional(),
            engine: z
              .object({ before: renderEngineSchema, after: renderEngineSchema })
              .strict()
              .optional(),
            outputs: z
              .object({
                before: renderOutputsSchema.unwrap(),
                after: renderOutputsSchema.unwrap(),
              })
              .strict()
              .optional(),
          })
          .strict(),
        noOp: z
          .boolean()
          .describe(
            "True when file contents, paths, and build settings are unchanged. The accepted draft version still advances.",
          ),
      })
      .strict()
      .optional()
      .describe(
        "Summary with resulting file SHA-256 digests. Absent on replay of edits accepted before summaries.",
      ),
  })
  .strict();
export type DraftChangeResult = z.infer<typeof draftChangeResultSchema>;

const authoringTopic = z.enum(authoringTopics);

export const documentInstructions =
  "If asked to compile, publish or edit and neither the request nor the conversation identifies the document, ask which document before starting a Job or choosing a saved project, even with just one project. Proceed without asking when the document is clear or the user requests a new one. Renderer cannot publish to other sites. Offer a PDF download and never describe publication as pending.";

export const authoringGuideToolDefinition = {
  _meta: oauthToolMeta("get_authoring_guide"),
  title: "Get the LaTeX authoring guide",
  description:
    "Read overview, then remote or local before creating or revising a document. Check renderer capabilities. Renderer offers PDF downloads and cannot publish to other sites.",
  inputSchema: z.object({ topic: authoringTopic.default("overview") }).strict(),
  outputSchema: operationOutput(
    "get_authoring_guide",
    z
      .object({
        version: z.string(),
        topic: authoringTopic,
        body: z.string(),
        // Names only. Listing the enum again would spend catalogue budget.
        topics: z.array(z.string()),
      })
      .strict(),
  ),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

export const renderDiagnosticsSchema = z
  .object({
    jobId,
    status: jobStatus,
    engine: renderEngineSchema,
    diagnostics: z.array(
      z
        .object({
          severity: z.enum(["error", "warning"]),
          type: z.string(),
          file: z.string().nullable(),
          line: z.number().int().nullable(),
          column: z.number().int().nullable(),
          message: z.string(),
          logLine: z.number().int().positive().optional(),
          messageTruncated: z.boolean().optional(),
          tool: z.string().optional(),
          texPass: texPassSchema.optional(),
        })
        .strict(),
    ),
    missingFonts: z.array(z.string()).optional(),
    logExcerpt: z.string(),
    logSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    coverage: z
      .object({
        parser: diagnosticCoverageSchema.nullable(),
        storedItems: z.number().int().nonnegative(),
        offset: z.number().int().nonnegative(),
        nextOffset: z.number().int().nonnegative().nullable(),
        storedListOmitted: z.number().int().nonnegative(),
        logStatus: z.enum(["absent", "available", "unavailable"]),
        logExcerptTruncated: z.boolean(),
      })
      .strict(),
    rawLogResourceUri: z.string().nullable(),
    retryable: z.boolean(),
    retryReason: z.string().optional(),
    earlierWarningsOmitted: z.int().nonnegative().optional(),
    warningsHint: z.string().optional(),
    logTool: z.literal("read_render_log").optional(),
    stage: z.enum(["pdf", "svg"]).optional(),
  })
  .strict();

export const compactDiagnosticsPreference = "diagnostics-compact";
const compactDiagnosticsSchema = renderDiagnosticsSchema
  .pick({
    jobId: true,
    status: true,
    stage: true,
    earlierWarningsOmitted: true,
    warningsHint: true,
    logTool: true,
    retryReason: true,
  })
  .extend({
    retryable: z.boolean().optional(),
    coverage: renderDiagnosticsSchema.shape.coverage.omit({
      logStatus: true,
      logExcerptTruncated: true,
    }),
    compact: z.literal(true),
    logOmitted: z.boolean(),
    entriesOmitted: z.boolean(),
    total: z.int().nonnegative(),
    totals: z
      .strictObject({
        errors: z.int().nonnegative(),
        warnings: z.int().nonnegative(),
      })
      .nullable(),
    diagnostics: z.array(
      renderDiagnosticsSchema.shape.diagnostics.element
        .pick({
          severity: true,
          file: true,
          line: true,
          message: true,
          messageTruncated: true,
          logLine: true,
        })
        .extend({ fileTruncated: z.boolean().optional() }),
    ),
  });

export function compactDiagnostics(
  report: z.infer<typeof renderDiagnosticsSchema> & {
    totals?: { errors: number; warnings: number };
  },
) {
  const { jobId, status, stage, coverage, diagnostics } = report;
  const total =
    coverage.storedItems +
    coverage.storedListOmitted +
    (coverage.parser?.errorsOmitted ?? 0) +
    (coverage.parser?.warningsOmitted ?? 0);
  // Legacy servers expose only the combined stored count for a partial page.
  const totals =
    report.totals ??
    (coverage.storedItems === diagnostics.length && !coverage.storedListOmitted
      ? {
          errors:
            diagnostics.filter((item) => item.severity === "error").length +
            (coverage.parser?.errorsOmitted ?? 0),
          warnings:
            diagnostics.filter((item) => item.severity === "warning").length +
            (coverage.parser?.warningsOmitted ?? 0),
        }
      : null);
  return {
    compact: true as const,
    jobId,
    status,
    stage,
    earlierWarningsOmitted: report.earlierWarningsOmitted,
    warningsHint: report.warningsHint,
    logTool: report.logTool,
    retryable: report.retryable,
    retryReason: report.retryReason,
    coverage: {
      parser: coverage.parser,
      storedItems: coverage.storedItems,
      storedListOmitted: coverage.storedListOmitted,
      offset: coverage.offset,
      nextOffset: coverage.nextOffset,
    },
    total,
    totals,
    logOmitted: coverage.logStatus !== "absent",
    entriesOmitted: total > diagnostics.length,
    diagnostics: diagnostics.map((item) => {
      const { severity, file, line, message, messageTruncated, logLine } = item;
      return {
        severity,
        file,
        line,
        message,
        messageTruncated,
        logLine,
        ...("fileTruncated" in item &&
          item.fileTruncated === true && { fileTruncated: true }),
      };
    }),
  };
}

const renderLogCursor = z.string().min(1).max(192);

export const renderLogSchema = z.strictObject({
  jobId,
  stage: z.enum(["pdf", "svg"]),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  startByte: z.number().int().nonnegative(),
  endByte: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  startLine: z.number().int().positive().nullable(),
  endLine: z.number().int().positive().optional(),
  lineRangeComplete: z.boolean().optional(),
  nextByte: z.number().int().nonnegative().nullable(),
  nextCursor: renderLogCursor.optional(),
  text: z.string().max(maxRenderLogWindowBytes),
});

function rendererMcpRenderToolDefinitions(
  translate: RendererMcpTranslate,
  maxSourceUploadBytes: number,
  transport: "http" | "mcp",
) {
  const targetPdf = z
    .object({ jobId, pdfSha256: z.string().regex(/^[a-f0-9]{64}$/) })
    .strict();
  const reportPart = z
    .object({
      status: z.enum(["observed", "not_checked"]),
      text: z.string().nullable(),
      truncated: z.boolean(),
      reasons: pdfStructureReasonsSchema.optional(),
      items: z
        .array(
          z.union([pdfOutlineItemSchema, pdfInternalDestinationItemSchema]),
        )
        .optional(),
    })
    .strict();
  const observationName = z.enum(pdfObservationNames);
  const inspectionStatus = z
    .object({
      jobId,
      revisionId: projectRevisionIdSchema.nullable(),
      pdfSha256: z.string(),
      generation: z.number().int().nullable(),
      inspectorVersion: z.number().int().positive(),
      expiresAt: z.string(),
      state: z.enum(["not_requested", "queued", "running", "ready", "failed"]),
      errorCode: z.string().nullable(),
    })
    .strict();
  const reportSchema = inspectionStatus.extend({
    accessibility: pdfAccessibilityReportSchema.optional(),
    report: z
      .object({
        version: z.number().int(),
        runtimeImage: z.string(),
        checks: z.record(z.string(), reportPart),
        nextCursors: z.partialRecord(observationName, z.string()).optional(),
        coverage: z
          .object({
            totalPages: z.number().int().positive().nullable(),
            pageDetailsThrough: z.number().int().positive().max(100).nullable(),
            sampledPages: z.number().int().min(0).max(12),
            maxSampleSidePixels: z.literal(512),
          })
          .strict()
          .optional(),
        visual: z.literal("not_checked"),
        sourceComparison: z.literal("not_checked"),
      })
      .strict()
      .nullable(),
  });
  const cropRect = z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    })
    .strict();
  const cropResponse = z
    .object({
      page: z.number().int().positive(),
      normalizedCrop: pdfCropRequestSchema,
      cropPixels: cropRect,
      displayPagePoints: z
        .object({ width: z.number(), height: z.number() })
        .strict(),
      rotation: z.number(),
      dpi: z.number(),
      pixelWidth: z.number(),
      pixelHeight: z.number(),
      mimeType: z.literal("image/jpeg"),
      sha256: z.string(),
    })
    .strict()
    .nullable();
  const attachedTarget = z
    .object({
      uploadId: z.string().regex(/^pdfupload_[a-f0-9]{32}$/),
      pdfSha256: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict();
  const attachedReport = attachedTarget.extend({
    expiresAt: inspectionStatus.shape.expiresAt,
    state: inspectionStatus.shape.state,
    errorCode: inspectionStatus.shape.errorCode,
    report: reportSchema.shape.report,
  });
  const inspectionComparison = z.enum([
    "not_checked",
    "same_observation",
    "changed_observation",
  ]);
  const comparedPdf = targetPdf.extend({
    revisionId: projectRevisionIdSchema.nullable(),
    state: inspectionStatus.shape.state,
  });
  const inputFile = renderManifestInputFilesSchema.shape.files.element;
  const dateProfile = recordedDateProfileSchema;
  const settingChange = <T extends z.ZodType>(value: T) =>
    z.strictObject({ before: value, after: value }).optional();
  const requirementName = z.string().trim().min(1).max(160);
  const documentRequirement = z.union([
    z
      .object({
        kind: z.enum(["package", "class", "distribution"]),
        name: requirementName,
      })
      .strict(),
    z
      .object({
        kind: z.literal("font"),
        name: requirementName,
        style: requirementName.optional(),
        characters: z.string().max(100).optional(),
        math: z.boolean().optional(),
        postScriptName:
          documentProbeFontResultSchema.shape.postScriptName.optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("feature"),
        name: z.enum(["network", "shell_escape"]),
      })
      .strict(),
  ]);
  return {
    get_authoring_guide: authoringGuideToolDefinition,
    list_authoring_profiles: {
      _meta: oauthToolMeta("list_authoring_profiles"),
      title: "Read verified authoring profile availability",
      description:
        "Check Runtime fixture evidence for the tagged Japanese PDF profile. See the accessibility guide for its scope.",
      inputSchema: z.object({}).strict(),
      outputSchema: operationOutput(
        "list_authoring_profiles",
        z
          .object({
            profiles: z.array(authoringProfileAvailabilitySchema),
          })
          .strict(),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    get_profile: {
      title: translate("getConnectedProfile"),
      description: translate("returnTheStableOpaqueIdentityOf"),
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ id: z.string().min(1) }).strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ...oauthToolMeta("get_profile"), "openai/profile": true },
    },
    verify_attachment_delivery_origin: {
      _meta: {
        ...oauthToolMeta("verify_attachment_delivery_origin"),
        "openai/fileParams": ["file"],
      },
      title: "Verify attachment delivery origin",
      description:
        "For the configured operator only. Reports the HTTPS origin of a file attached in ChatGPT without downloading it. Use only when the operator requests a delivery check.",
      inputSchema: z.object({ file: chatGptFile }).strict(),
      outputSchema: operationOutput(
        "verify_attachment_delivery_origin",
        z.object({ origin: z.string() }).strict(),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    import_source_attachment: {
      _meta: {
        ...oauthToolMeta("import_source_attachment"),
        "openai/fileParams": ["file", "files"],
      },
      title: translate("importSourceAttachment"),
      description: translate("importSourceAttachmentDescription"),
      inputSchema: constrainInput(
        z.strictObject({
          idempotencyKey: idempotencyKey.unwrap(),
          file: chatGptFile.optional(),
          files: looseAttachments.optional(),
          paths: loosePaths.optional(),
          entrypoint: sourceFileSchema.shape.path.optional(),
        }),
        z.xor([
          z.object({
            file: specified,
            files: omitted,
            paths: omitted,
            entrypoint: omitted,
          }),
          z.object({ file: omitted, files: specified }),
        ]),
        "Supply file for one ZIP or files for loose files",
      ),
      outputSchema: operationOutput(
        "import_source_attachment",
        sourceAttachmentResult,
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    get_source_attachment_status: {
      _meta: oauthToolMeta("get_source_attachment_status"),
      title: translate("getSourceAttachmentStatus"),
      description: translate("getSourceAttachmentStatusDescription"),
      inputSchema: z.strictObject({ idempotencyKey: idempotencyKey.unwrap() }),
      outputSchema: operationOutput(
        "get_source_attachment_status",
        z.union([
          sourceAttachmentResult.extend({ status: z.literal("accepted") }),
          z.strictObject({ status: z.enum(["unknown", "unavailable"]) }),
        ]),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    create_source: {
      _meta: oauthToolMeta("create_source"),
      title: translate("createAMultiFileLatexSource"),
      description: translate("createAnImmutableSourceFromSmall"),
      inputSchema: z
        .object({ files: z.array(sourceFileSchema).min(1).max(100) })
        .strict(),
      outputSchema: operationOutput(
        "create_source",
        z.strictObject({
          source: sourceSchema.extend({
            downloadUnavailableReason: z
              .literal("legacy_origin")
              .optional()
              .describe(
                "A matching legacy Source was reused because the owner's storage quota could not accommodate a downloadable copy.",
              ),
          }),
        }),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    begin_source_upload: {
      _meta: oauthToolMeta("begin_source_upload"),
      title: translate("beginAChunkedSourceZipUpload"),
      description: translate("reserveAnOwnerScopedUploadFor", {
        value: maxSourceUploadBytes,
      }),
      inputSchema: z
        .object({
          expectedBytes: z.number().int().min(1).max(maxSourceUploadBytes),
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict(),
      outputSchema: operationOutput(
        "begin_source_upload",
        z.object({ upload: sourceUploadSchema }).strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    upload_source_chunk: {
      _meta: oauthToolMeta("upload_source_chunk"),
      title: translate("appendASourceZipChunk"),
      description: translate("appendOneSequentialBase64ChunkOf"),
      inputSchema: z
        .object({
          uploadId: sourceId,
          offset: z.number().int().nonnegative(),
          base64: z.string().min(4).max(700_000),
        })
        .strict(),
      outputSchema: operationOutput(
        "upload_source_chunk",
        z.object({ upload: sourceUploadSchema }).strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    get_source_upload_status: {
      _meta: oauthToolMeta("get_source_upload_status"),
      title: translate("getSourceUploadStatus"),
      description: translate("getSourceUploadStatusDescription"),
      inputSchema: z.object({ uploadId: sourceId }).strict(),
      outputSchema: operationOutput(
        "get_source_upload_status",
        z
          .object({
            upload: sourceUploadSchema.extend({
              status: sourceSchema.shape.status,
            }),
          })
          .strict(),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    finalize_source_upload: {
      _meta: oauthToolMeta("finalize_source_upload"),
      title: translate("validateAndFinalizeASourceZip"),
      description: translate("verifySizeAndSha256Apply"),
      inputSchema: z.object({ uploadId: sourceId }).strict(),
      outputSchema: operationOutput(
        "finalize_source_upload",
        z.object({ source: sourceSchema }).strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    update_source_file: {
      _meta: oauthToolMeta("update_source_file"),
      title: translate("createASourceRevisionWithOne"),
      description: translate("copyAnOwnedImmutableSourceInto"),
      inputSchema: z.object({ sourceId, file: sourceFileSchema }).strict(),
      outputSchema: operationOutput(
        "update_source_file",
        z.object({ source: sourceSchema }).strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    delete_source_file: {
      _meta: oauthToolMeta("delete_source_file"),
      title: translate("createASourceRevisionWithoutOne"),
      description: translate("copyAnOwnedImmutableSourceInto2"),
      inputSchema: z
        .object({ sourceId, path: z.string().min(1).max(2048) })
        .strict(),
      outputSchema: operationOutput(
        "delete_source_file",
        z.object({ source: sourceSchema }).strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    create_source_ref: {
      _meta: oauthToolMeta("create_source_ref"),
      title: translate("createAShortLivedSourceHandoff"),
      description: translate("createAnOwnerScoped15Minute"),
      inputSchema: z.object({ sourceId }).strict(),
      outputSchema: operationOutput(
        "create_source_ref",
        z.object({ sourceRef: z.string(), expiresAt: z.string() }).strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    create_render: {
      _meta: oauthToolMeta("create_render"),
      title: translate("createRemoteLatexRender"),
      description: translate("createOneRenderFromSmallInline"),
      inputSchema: constrainInput(
        z.strictObject({
          inlineSource: z
            .string()
            .min(1)
            .max(65_536)
            .optional()
            .describe(
              "Inline UTF-8 TeX, at most 65,536 bytes. For larger or multi-file input, use create_source or chunked upload.",
            ),
          sourceId: sourceId.optional(),
          sourceRef: z
            .string()
            .regex(/^source_ref_[a-f0-9]{32}$/)
            .optional(),
          entrypoint: z
            .string()
            .min(1)
            .max(2048)
            .optional()
            .describe("Relative TeX path. Defaults to main.tex."),
          engine: renderEngineSchema.optional(),
          fontIds: fontIdsSchema.optional(),
          outputs: renderOutputsSchema
            .unwrap()
            .optional()
            .describe("PDF is required; no duplicates. Defaults to PDF only."),
          idempotencyKey,
          reproducibility: dateProfileInput,
        }),
        z.xor([
          z.object({ inlineSource: specified }),
          z.object({ sourceId: specified }),
          z.object({ sourceRef: specified }),
        ]),
        "Specify exactly one of inlineSource, sourceId, or sourceRef",
      ),
      outputSchema: operationOutput(
        "create_render",
        z.object({ job: jobSchema }).strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    retry_render: {
      _meta: oauthToolMeta("retry_render"),
      title: translate("retryARenderWithTheSame"),
      description: translate("createANewQueuedJobUsing"),
      inputSchema: z.object({ jobId, idempotencyKey }).strict(),
      outputSchema: operationOutput(
        "retry_render",
        z.object({ job: jobSchema }).strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    retry_svg_render: {
      _meta: oauthToolMeta("retry_svg_render"),
      title: translate("retrySvgWithoutRecompilingThePdf"),
      description: translate("retryAFailedSvgStageOn"),
      inputSchema: z
        .object({ jobId, idempotencyKey: z.string().min(16).max(200) })
        .strict(),
      outputSchema: operationOutput(
        "retry_svg_render",
        z.object({ job: jobSchema }).strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    get_render_status: {
      _meta: oauthToolMeta("get_render_status"),
      title: translate("getRemoteRenderStatus"),
      description: translate("readTheStatusAndSafeMetadata"),
      inputSchema: z.strictObject({ jobId, ...statusOptions }),
      outputSchema: operationOutput(
        "get_render_status",
        z.strictObject({
          job: z.union([jobSchema, compactJobSchema]),
          nextCheckSeconds: z.int().positive().optional(),
        }),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    request_render_quality_report: {
      _meta: oauthToolMeta("request_render_quality_report"),
      title: "Request a PDF quality inspection",
      description:
        "Request machine inspection for the exact Job PDF. Poll get_render_quality_report with the same Job and PDF digest.",
      inputSchema: targetPdf,
      outputSchema: operationOutput(
        "request_render_quality_report",
        reportSchema,
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    get_render_quality_report: {
      _meta: oauthToolMeta("get_render_quality_report"),
      title: "Read the PDF quality inspection",
      description:
        "Read machine observations for the exact Job PDF. Follow report.nextCursors with the same Job and PDF digest.",
      inputSchema: targetPdf.extend({
        cursor: z.string().min(1).max(1024).optional(),
      }),
      outputSchema: operationOutput("get_render_quality_report", reportSchema),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    get_render_preview_crop: {
      _meta: oauthToolMeta("get_render_preview_crop"),
      title: "Request or read an enlarged page region",
      description:
        "Crop a physical page using 0–1 fractions from the displayed page’s top left. Repeat the request to poll.",
      inputSchema: targetPdf.extend({ crop: pdfCropRequestSchema }),
      outputSchema: operationOutput(
        "get_render_preview_crop",
        inspectionStatus.extend({ crop: cropResponse }),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    request_attached_pdf_inspection: {
      _meta: {
        ...oauthToolMeta("request_attached_pdf_inspection"),
        "openai/fileParams": ["file"],
      },
      title: "Inspect an attached PDF",
      description:
        "Inspect the attached PDF. Poll get_attached_pdf_inspection with the returned upload ID and PDF digest.",
      inputSchema: z
        .object({
          idempotencyKey: idempotencyKey.unwrap(),
          file: chatGptFile,
        })
        .strict(),
      outputSchema: operationOutput(
        "request_attached_pdf_inspection",
        attachedReport,
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    get_attached_pdf_inspection: {
      _meta: oauthToolMeta("get_attached_pdf_inspection"),
      title: "Read the attached PDF report or zoom in",
      description:
        "Read an attached PDF report or poll a crop using the upload ID and PDF digest. Crop coordinates use 0–1 fractions from the displayed page’s top left.",
      inputSchema: attachedTarget.extend({
        crop: pdfCropRequestSchema.optional(),
      }),
      outputSchema: operationOutput(
        "get_attached_pdf_inspection",
        attachedReport.extend({ crop: cropResponse }),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    locate_render_source: {
      _meta: oauthToolMeta("locate_render_source"),
      title: "Find correspondence between a PDF and its TeX source",
      description:
        "Find candidate source lines or PDF positions using unrotated page points from the top left. Repeat the request to poll.",
      inputSchema: targetPdf.extend({ query: pdfSyncQuerySchema }),
      outputSchema: operationOutput(
        "locate_render_source",
        inspectionStatus.extend({
          matches: z
            .object({
              evidence: z.literal("canonical_synctex"),
              state: z.enum(["candidate", "unknown"]),
              coordinateSystem: z.literal("unrotated_page_points_top_left"),
              sources: z.array(
                z
                  .object({
                    path: z.string(),
                    line: z.number().int().positive(),
                    column: z.number().int().positive().nullable(),
                  })
                  .strict(),
              ),
              locations: z.array(
                z
                  .object({
                    page: z.number().int().positive(),
                    x: z.number(),
                    y: z.number(),
                  })
                  .strict(),
              ),
              truncated: z.boolean(),
            })
            .strict()
            .nullable(),
        }),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    get_render_preview_sheet: {
      _meta: oauthToolMeta("get_render_preview_sheet"),
      title: "Request a contact sheet for selected PDF pages",
      description: translate("pdfSheetDetails"),
      inputSchema: targetPdf.extend({ sheet: pdfSheetQuerySchema }),
      outputSchema: operationOutput(
        "get_render_preview_sheet",
        inspectionStatus.extend({
          sheet: z
            .object({
              pages: z.array(z.number().int().positive()),
              columns: z.number().int().min(1).max(2),
              pixelWidth: z.int().positive().optional(),
              pixelHeight: z.int().positive().optional(),
              mimeType: z.literal("image/jpeg"),
              sha256: z.string(),
            })
            .strict()
            .nullable(),
        }),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    compare_render_quality: {
      _meta: oauthToolMeta("compare_render_quality"),
      title: translate("compareJobs"),
      description: translate("pdfComparisonDetails"),
      inputSchema: z.object({ before: targetPdf, after: targetPdf }).strict(),
      outputSchema: operationOutput(
        "compare_render_quality",
        z
          .object({
            before: comparedPdf,
            after: comparedPdf,
            samePdfBytes: z.boolean(),
            extractedText: inspectionComparison,
            fontInventory: inspectionComparison,
            fontDiff: fontDiffSchema
              .optional()
              .describe(
                "PDF names and embedding flags, and separately registered filenames and versions. Only complete pairs are compared.",
              ),
            pageInfoAndMetadata: inspectionComparison,
            pdfMetadata: inspectionComparison
              .optional()
              .describe(
                "Observed PDF Info dictionary and XMP stream output. Older reports may lack these observations.",
              ),
            pageInfo: inspectionComparison
              .optional()
              .describe(
                "Physical page count, size, rotation and boxes from a complete page observation.",
              ),
            navigation: inspectionComparison,
            visual: inspectionComparison,
            visualCoverage: z
              .object({
                comparedPages: z.number().int().nonnegative(),
                changedPreviewPages: z.array(z.number().int().positive()),
                maxPageSidePixels: z.literal(512),
                pagePairing: z.literal("physical_page_number"),
              })
              .strict(),
            sourceComparison: inspectionComparison,
            sourceFileDiff: z
              .strictObject({
                added: z.array(inputFile),
                removed: z.array(inputFile),
                changed: z.array(
                  z.strictObject({
                    path: inputFile.shape.path,
                    beforeSha256: inputFile.shape.sha256,
                    afterSha256: inputFile.shape.sha256,
                  }),
                ),
                truncated: z.boolean(),
              })
              .nullable()
              .optional(),
            renderSettingsDiff: z
              .strictObject({
                engine: settingChange(renderEngineSchema),
                outputs: settingChange(renderOutputsSchema.unwrap()),
                entrypoint: settingChange(z.string()),
                dateProfile: settingChange(dateProfile.nullable()).describe(
                  "Differences in the requested date profiles. For latest, epochSeconds is the admission time.",
                ),
                authoringProfile: settingChange(z.string().nullable()),
              })
              .optional(),
            appliedDateComparison: z
              .strictObject({
                status: inspectionComparison,
                beforeEpochSeconds: z.int().nonnegative().nullable(),
                afterEpochSeconds: z.int().nonnegative().nullable(),
              })
              .optional()
              .describe(
                "Execution dates recorded for the exact PDFs. A null epoch means no applied date was recorded for that side.",
              ),
            executionComparison: z
              .strictObject({
                before: stageConditionsSchema.nullable(),
                after: stageConditionsSchema.nullable(),
                rasterSettings: inspectionComparison,
                regeneration: z.literal("not_checked"),
              })
              .optional(),
            documentMeaning: z.literal("not_checked"),
            sameEngine: z.boolean(),
            sameRuntime: z.boolean().nullable(),
          })
          .strict(),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    get_render_manifest: {
      _meta: oauthToolMeta("get_render_manifest"),
      title: translate("jobManifest"),
      description:
        translate("manifestDetails") + " " + translate("reproductionNotice"),
      inputSchema: z.object({ jobId, ...manifestPaging }).strict(),
      outputSchema: operationOutput(
        "get_render_manifest",
        z
          .object({
            schemaVersion: z.literal(1),
            jobId,
            status: jobStatus,
            errorCode: z.string().nullable().optional(),
            projectRevisionId: projectRevisionIdSchema.nullable(),
            authoringProfile: authoringProfileSchema.optional(),
            sourceId: z.string().nullable(),
            inputSha256: z.string(),
            production: productionSchema.optional(),
            page: manifestPageSchema.optional(),
            inputKind: z.enum(["source_zip", "draft_manifest", "unknown"]),
            inputFiles: renderManifestInputFilesSchema
              .nullable()
              .optional()
              .describe("Input hashes in path order, if recorded."),
            settingsFingerprint: z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .optional()
              .describe(
                "Job settings hash, including the requested date profile.",
              ),
            appliedPdfSettingsFingerprint: z
              .strictObject({
                version: z.literal(1),
                sha256: z.string().regex(/^[a-f0-9]{64}$/),
              })
              .optional()
              .describe(
                "Canonical PDF settings hash using the recorded execution date.",
              ),
            entrypoint: z.string(),
            engine: renderEngineSchema,
            runtimeDigest: z.string().nullable(),
            runtimeInventory: z
              .strictObject({
                runtimeDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
                version: z.literal(1),
                scope: z.literal("installed"),
              })
              .nullable()
              .optional()
              .describe(
                "Exact installed Runtime inventory reference, if available.",
              ),
            outputs: z.array(z.enum(["pdf", "svg"])),
            pdfSha256: z.string().nullable(),
            fontEvidence: fontEvidenceSchema
              .optional()
              .describe(
                "Document-supplied PDF names and separately pinned registrations. A pin does not prove use.",
              ),
            pdfFontResources: z
              .discriminatedUnion("status", [
                z.strictObject({ status: z.literal("unknown") }),
                z.strictObject({
                  status: z.literal("observed"),
                  evidence: z.literal("pdffonts"),
                  pdfSha256: z.string().regex(/^[a-f0-9]{64}$/),
                  generation: z.int().positive().nullable(),
                  truncated: z.boolean(),
                  items: z
                    .array(
                      z.strictObject({
                        name: z.string().min(1).max(240),
                        state: z.literal("used_in_pdf"),
                        sourceFile: z.literal("unknown"),
                      }),
                    )
                    .max(96),
                }),
              ])
              .optional()
              .describe(
                "Fonts observed in the canonical PDF quality inspection.",
              ),
            canonicalPdf: z
              .strictObject({
                sha256: z.string().regex(/^[a-f0-9]{64}$/),
                generation: z.int().positive().nullable(),
                downloadable: z.boolean(),
              })
              .nullable()
              .optional(),
            svgAssociation: z
              .strictObject({
                pdfSha256: z.string().regex(/^[a-f0-9]{64}$/),
                generation: z.int().positive(),
                attempt: z.int().positive(),
                captureMethod: z.literal("separate_tex_run"),
              })
              .nullable()
              .optional(),
            artifacts: z.array(artifactSchema),
            stages: jobStagesSchema.nullable(),
            recordedTiming: z
              .object({
                createdAt: z.string(),
                queuedAt: z.string().nullable(),
                startedAt: z.string().nullable(),
                finishedAt: z.string().nullable(),
              })
              .strict(),
            workerObservations: z.array(
              z
                .object({
                  stage: z.enum(["pdf", "svg"]),
                  generation: z
                    .int()
                    .positive()
                    .describe(
                      "Storage generation of the last retained observation for this stage.",
                    ),
                  queueWaitMs: z
                    .int()
                    .nonnegative()
                    .nullable()
                    .optional()
                    .describe(
                      "From enqueue to Worker claim. PDF and SVG can share a claim.",
                    ),
                  svgAttempt: z.int().positive().nullable().optional(),
                  appliedReproducibility: dateProfile
                    .nullable()
                    .optional()
                    .describe(
                      "Date profile and UTC epoch passed to this execution, if recorded.",
                    ),
                  errorCode: z
                    .string()
                    .nullable()
                    .optional()
                    .describe("Null on success. Omitted if unavailable."),
                  rendererMs: z.number().int().nonnegative().nullable(),
                  validationMs: z.number().int().nonnegative().nullable(),
                  publicationMs: z.number().int().nonnegative().nullable(),
                  sourcePrepareMs: z.number().int().nonnegative().nullable(),
                  workCacheUsed: z.boolean().nullable(),
                  evidence: stageEvidenceSchema.optional(),
                  runtimePhaseSeconds: runtimePhaseSecondsSchema.optional(),
                  runtimeBoundarySamples: runtimeBoundarySamplesSchema
                    .optional()
                    .describe(
                      "Runtime phase samples. Cgroup counters cover container startup through the sample. Memory breakdown includes shmem in file memory. Temporary usage counts allocated /tmp and output blocks.",
                    ),
                  containerLimits: rendererContainerLimitsSchema
                    .nullable()
                    .optional()
                    .describe(
                      "Requested limits. The temporary limit covers only the /tmp mount.",
                    ),
                  recorderResources: recorderResourcesSchema
                    .nullable()
                    .optional()
                    .describe(
                      "Bounded final-pass recorder inputs, if available.",
                    ),
                  workCacheFallbackReason: workCacheFallbackReasonSchema
                    .nullable()
                    .optional(),
                  containerSampleMissing: z.boolean().optional(),
                  containerSample: z
                    .object({
                      sampledAt: z.string(),
                      memoryPeakBytes: z
                        .number()
                        .int()
                        .nonnegative()
                        .nullable(),
                      cpuUsageUs: z.number().int().nonnegative().nullable(),
                      ioReadBytes: z.number().int().nonnegative().nullable(),
                      ioWriteBytes: z.number().int().nonnegative().nullable(),
                      oomKills: z.number().int().nonnegative().nullable(),
                    })
                    .strict()
                    .nullable(),
                })
                .strict(),
            ),
            pdfSvgMatch: z.literal("not_checked"),
            reproducibility: dateProfile
              .nullable()
              .describe(
                "For latest, epochSeconds records Job admission. The stage observation records the execution epoch.",
              ),
            reproducibilityPolicy: z
              .strictObject({
                version: z.literal(1),
                engine: z.literal("lualatex"),
                timeZone: z.literal("UTC"),
                dateMechanism: z.literal("SOURCE_DATE_EPOCH+FORCE_SOURCE_DATE"),
                templateSeed: z.null(),
                latestDatePolicy: z
                  .enum(["job_admission", "execution_start"])
                  .optional(),
              })
              .nullable()
              .optional()
              .describe("Job policy. No template seed is recorded."),
          })
          .strict(),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    get_render_diagnostics: {
      _meta: oauthToolMeta("get_render_diagnostics"),
      title: translate("getStructuredRenderDiagnostics"),
      description: translate("returnOwnedJobErrorsWarningsAnd"),
      inputSchema: z
        .object({
          jobId,
          compact: statusOptions.compact,
          includeEarlierPasses: z.boolean().optional(),
          stage: z.enum(["pdf", "svg"]).optional(),
          offset: z
            .number()
            .int()
            .nonnegative()
            .optional()
            .describe("Requires limit."),
          limit: z.number().int().min(1).max(25).optional(),
        })
        .strict(),
      outputSchema: operationOutput(
        "get_render_diagnostics",
        z
          .object({
            diagnostics: z.union([
              renderDiagnosticsSchema,
              compactDiagnosticsSchema,
            ]),
          })
          .strict(),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    read_render_log: {
      _meta: oauthToolMeta("read_render_log"),
      title: "Read a compile log range",
      description:
        "Read the tail of an owned PDF or SVG compile log, or specify a byte offset or a 1-based physical startLine with optional inclusive endLine. Each read is limited to 8192 bytes. Use a diagnostic's logLine for startLine and the report's logSha256 for sha256. Resume a bounded line range with cursor set to nextCursor and no range arguments. For byte continuation pass sha256 and nextByte as startByte.",
      inputSchema: constrainInput(
        z.strictObject({
          jobId,
          stage: z.enum(["pdf", "svg"]).default("pdf"),
          sha256: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
          startByte: z.number().int().nonnegative().optional(),
          startLine: z.number().int().positive().optional(),
          endLine: z.number().int().positive().optional(),
          cursor: renderLogCursor.optional(),
        }),
        z.union([
          z.object({ startByte: omitted }),
          z.object({ startLine: omitted }),
        ]),
        "Use either startByte or startLine",
      ),
      outputSchema: operationOutput(
        "read_render_log",
        z.strictObject({ log: renderLogSchema }),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    get_render_preview_pages: {
      _meta: oauthToolMeta("get_render_preview_pages"),
      title: "Get preview status and links for selected pages",
      description:
        "Request or retrieve up to eight selected physical PDF pages, numbered from 1. Returns the state of each page without waiting. Use get_render_preview for the actual image if the client cannot fetch resources.",
      inputSchema: targetPdf.extend({
        pages: z
          .array(z.number().int().min(1).max(100))
          .min(1)
          .max(maxPreviewPagesPerRequest),
        ...previewResolutionFields,
      }),
      outputSchema: operationOutput(
        "get_render_preview_pages",
        z
          .object({
            jobId,
            projectRevisionId: projectRevisionIdSchema.nullable(),
            pdfSha256: z.string(),
            resolution: previewResolutionSchema.optional(),
            pageCount: z.number().int().positive().nullable(),
            pages: z.array(
              z
                .object({
                  page: z.number().int().positive(),
                  state: z.enum([
                    "ready",
                    "pending",
                    "busy",
                    "failed",
                    "expired",
                    "unavailable",
                  ]),
                  sha256: z.string().nullable(),
                  resourceUri: z.string().nullable(),
                  errorCode: z.string().nullable(),
                  retryable: z.boolean(),
                  ...previewDimensionFields,
                  size: z.int().nonnegative().optional(),
                })
                .strict(),
            ),
          })
          .strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    get_render_preview: {
      _meta: oauthToolMeta("get_render_preview"),
      title: translate("getARenderedPdfPagePreview"),
      description: translate("returnOneOwnedPdfPageAs"),
      inputSchema: z
        .object({
          jobId,
          page: z.number().int().min(1).max(100).default(1),
          ...previewResolutionFields,
        })
        .strict(),
      outputSchema: operationOutput(
        "get_render_preview",
        z
          .object({
            preview: artifactSchema.extend({
              resolution: previewResolutionSchema.optional(),
              ...previewDimensionFields,
            }),
          })
          .strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    get_render_artifacts: {
      _meta: oauthToolMeta("get_render_artifacts"),
      title: translate("getRemoteRenderArtifacts"),
      description: translate("returnArtifactMetadataAndOwnerScoped"),
      inputSchema: z.object({ jobId: jobId }).strict(),
      outputSchema: operationOutput(
        "get_render_artifacts",
        z.object({ job: jobArtifactInventorySchema }).strict(),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    get_renderer_capabilities: {
      _meta: oauthToolMeta("get_renderer_capabilities"),
      title: translate("getRendererCapabilitiesAndLimits"),
      description: translate("returnSupportedEngineTexLiveVersion"),
      inputSchema: z.object({}).strict(),
      outputSchema: operationOutput(
        "get_renderer_capabilities",
        z
          .object({
            capabilities: z
              .object({
                rendererVersion: z.string(),
                serverVersion: z.string(),
                contractVersion: z.literal(2),
                guideVersion: z.string(),
                attachmentImport: z.boolean(),
                connection: mcpConnectionCapabilitiesSchema.optional(),
                runtimeDigest: z.string().nullable(),
                engineVerification: z.enum(["verified", "unknown"]),
                maxInlineArtifactBytes: z.number().int().positive(),
                texliveVersion: z.string(),
                engines: z.array(renderEngineSchema),
                engineOutputs: z
                  .array(
                    z
                      .object({
                        engine: renderEngineSchema,
                        pdf: z.boolean(),
                        svg: z.boolean(),
                        placement: z.boolean(),
                      })
                      .strict(),
                  )
                  .optional(),
                shellEscape: z.literal(false),
                networkAccess: z.literal(false),
                maxCompileSeconds: z.number().int().positive(),
                maxPdfPages: z.number().int().positive(),
                outputs: z.array(z.enum(["pdf", "svg"])),
                sourceLimits: z
                  .object({
                    inlineBytes: z.number().int().positive(),
                    directBytes: z.number().int().positive(),
                    directFiles: z.number().int().positive(),
                    directFileBytes: z.number().int().positive(),
                    uploadBytes: z.number().int().positive(),
                    files: z.number().int().positive(),
                    fileBytes: z.number().int().positive(),
                    chunkBytes: z.number().int().positive(),
                    ...zipExpansionLimitsSchema.shape,
                  })
                  .strict(),
              })
              .strict(),
          })
          .strict(),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    check_document_requirements: {
      _meta: oauthToolMeta("check_document_requirements"),
      title: "Check explicit document requirements against the Runtime",
      description: translate("checkDocumentRequirements"),
      inputSchema: constrainInput(
        z.strictObject({
          // Keep HTTP requests explicit and send the resolved engine even to older Renderers.
          engine:
            transport === "mcp"
              ? renderEngineSchema.default(defaultRenderEngine)
              : renderEngineSchema,
          authoringProfile: authoringProfileSchema.optional(),
          requirements: z.array(documentRequirement).max(32).default([]),
          revision: z
            .object({
              projectId: projectIdSchema,
              revisionId: projectRevisionIdSchema,
              inspectEntrypoint: z.boolean().optional(),
            })
            .strict()
            .optional(),
          renderedPdf: targetPdf.optional(),
        }),
        z.union([
          z.object({ requirements: z.array(z.unknown()).min(1) }),
          z.object({
            revision: z.object({ inspectEntrypoint: z.literal(true) }),
          }),
        ]),
        "Supply requirements or set revision.inspectEntrypoint to true",
      ),
      outputSchema: operationOutput(
        "check_document_requirements",
        z
          .object({
            version: z.literal(1),
            checkerVersion: z.number().int().positive(),
            runtimeDigest: z.string().nullable(),
            engine: renderEngineSchema,
            engineState: z.enum(["verified", "not_checked"]),
            inventoryVersion: z.number().int().positive().nullable(),
            profileAssessment: authoringProfileAssessmentSchema.optional(),
            requirementFingerprint: z.string(),
            revision: z
              .object({
                projectId: projectIdSchema,
                revisionId: projectRevisionIdSchema,
                sourceId,
                sourceSha256: z.string(),
              })
              .strict()
              .nullable(),
            sourceCandidates: z
              .object({
                path: z.string(),
                sha256: z.string(),
                coverage: z.literal("literal_entrypoint_declarations"),
                items: z.array(
                  z
                    .object({
                      kind: z.enum(["class", "package", "font"]),
                      name: z.string(),
                      line: z.number().int().positive(),
                    })
                    .strict(),
                ),
                unknownRequirements: z
                  .array(
                    z.strictObject({
                      state: z.literal("unknown"),
                      command: z.string(),
                      line: z.number().int().positive(),
                      reason: z.enum([
                        "conditional",
                        "dynamic_argument",
                        "included_file",
                        "unresolved_context",
                      ]),
                    }),
                  )
                  .max(32)
                  .optional()
                  .describe(
                    "Recognized requirements that the static entrypoint inspection could not resolve.",
                  ),
                truncated: z.boolean(),
              })
              .strict()
              .nullable(),
            items: z.array(
              z
                .object({
                  kind: z.enum([
                    "package",
                    "class",
                    "distribution",
                    "font",
                    "feature",
                  ]),
                  name: z.string(),
                  state: z.enum([
                    "installed",
                    "not_found",
                    "missing_style",
                    "missing_glyphs",
                    "unsupported_by_sandbox",
                    "not_checked",
                  ]),
                  evidence: z.string(),
                  canonicalName: z.string().nullable().optional(),
                  style: z.string().optional(),
                  characters: z.string().optional(),
                  math: z.boolean().optional(),
                  missingCodePoints: z.array(z.string()).optional(),
                  uncheckedCodePoints: z.array(z.string()).optional(),
                  styles: z.array(z.string()).optional(),
                  loadable: z.literal("not_checked").optional(),
                  mathSupport: z.literal("not_checked").nullable().optional(),
                  postScriptName: z.string().optional(),
                  externalProcessing:
                    packageExternalProcessingSchema.optional(),
                })
                .strict(),
            ),
            renderedPdfFonts: renderedPdfFontsSchema.optional(),
          })
          .strict(),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    probe_document_requirements: {
      _meta: oauthToolMeta("probe_document_requirements"),
      title: "Test loading a class, packages and fonts in the active Runtime",
      description: translate("probeDocumentRequirements"),
      inputSchema: documentProbeSchema,
      outputSchema: operationOutput(
        "probe_document_requirements",
        z
          .object({
            probeId: z.string().nullable(),
            checkerVersion: z.number().int().positive(),
            requestFingerprint: z.string(),
            runtimeDigest: z.string(),
            input: documentProbeSchema,
            scope: z.literal("isolated_synthetic_document"),
            state: z.enum([
              "queued",
              "running",
              "ready",
              "failed",
              "not_checked",
            ]),
            code: z.string().nullable(),
            evidence: z
              .union([
                z.strictObject({
                  version: z.literal(1),
                  outcome: z.enum([
                    "compiled",
                    "missing_import",
                    "incompatible_engine",
                    "load_failed",
                  ]),
                  fontFaces: z
                    .array(documentProbeFontResultSchema)
                    .max(4)
                    .optional(),
                }),
                z.strictObject({
                  version: z.literal(1),
                  outcome: z.literal("not_checked"),
                  reason: z.string(),
                  fontFaces: z
                    .array(documentProbeFontResultSchema)
                    .max(4)
                    .optional(),
                }),
              ])
              .describe(
                "Synthetic document probe. Engine or import failures require recognized TeX diagnostics. Pending, budget-limited, and inconclusive probes report not_checked with a reason.",
              ),
            expiresAt: z.string().nullable(),
          })
          .strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    cancel_render: {
      _meta: oauthToolMeta("cancel_render"),
      title: translate("cancelRemoteRender"),
      description: translate("cancelAnOwnedActiveRemoteMcp"),
      inputSchema: z.object({ jobId: jobId }).strict(),
      outputSchema: operationOutput(
        "cancel_render",
        z.object({ job: jobSchema }).strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    delete_render: {
      _meta: oauthToolMeta("delete_render"),
      title: translate("deleteRemoteRender"),
      description: translate("scheduleDeletionOfAnOwnedTerminal"),
      inputSchema: z.object({ jobId: jobId }).strict(),
      outputSchema: operationOutput(
        "delete_render",
        z.object({ jobId, accepted: z.literal(true) }).strict(),
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
  };
}

export const packageCheckSchema = z.strictObject({
  externalProcessing: packageExternalProcessingSchema.optional(),
  hint: z.string().optional(),
  name: z.string(),
  available: z.boolean(),
  // Older servers only supplied availability and a spelling suggestion.
  state: z.enum(["installed", "not_found", "not_checked"]).optional(),
  kind: z.enum(["package", "class", "both"]).optional(),
  reason: z
    .enum([
      "wrong_kind",
      "distribution_only",
      "other_file",
      "case_mismatch",
      "not_found",
      "no_matching_runtime_inventory",
    ])
    .optional(),
  suggestedName: z.string().optional(),
  suggestedNames: z.array(z.string()).max(10).optional(),
  suggestionsTruncated: z.boolean().optional(),
  provides: z.array(z.string()).max(10).optional(),
  providesTruncated: z.boolean().optional(),
});
export type PackageCheck = z.infer<typeof packageCheckSchema>;

export const runtimeSearchInput = z.strictObject({
  query: z.string().min(1).max(100),
  cursor: z.string().regex(/^\d+$/).optional(),
});

function rendererMcpEnvironmentToolDefinitions(
  translate: RendererMcpTranslate,
) {
  const namesInput = z
      .object({ names: z.array(z.string().min(1).max(200)).min(1).max(50) })
      .strict(),
    check = z.strictObject({ name: z.string(), available: z.boolean() }),
    searchResult = z
      .object({
        query: z.string(),
        matches: z.array(z.string()).max(50),
        state: z.literal("not_checked").optional(),
        nextCursor: z.string().nullable(),
      })
      .strict(),
    annotations = {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    } as const;
  return {
    check_packages: {
      _meta: oauthToolMeta("check_packages"),
      title: translate("checkLatexPackageAvailability"),
      description: translate("checkUpTo50ExactPackage"),
      inputSchema: namesInput,
      outputSchema: operationOutput(
        "check_packages",
        z.strictObject({
          packages: z.array(packageCheckSchema),
        }),
      ),
      annotations,
    },
    search_packages: {
      _meta: oauthToolMeta("search_packages"),
      title: translate("searchAvailableLatexPackages"),
      description: translate("searchPackageAndImportNamesIn"),
      inputSchema: runtimeSearchInput,
      outputSchema: operationOutput(
        "search_packages",
        z.object({ search: searchResult }).strict(),
      ),
      annotations,
    },
    check_fonts: {
      _meta: oauthToolMeta("check_fonts"),
      title: translate("checkFontAvailability"),
      description: translate("checkUpTo50ExactInstalled"),
      inputSchema: namesInput,
      outputSchema: operationOutput(
        "check_fonts",
        z.strictObject({ fonts: z.array(check) }),
      ),
      annotations,
    },
    search_fonts: {
      _meta: oauthToolMeta("search_fonts"),
      title: translate("searchInstalledFonts"),
      description:
        translate("searchInstalledFontFamilyNamesIn") +
        " " +
        translate("fontSelection"),
      inputSchema: z
        .strictObject({
          check: fontCheckSchema.optional(),
          collection: z.literal("registered").optional(),
          fontId: fontIdSchema.optional(),
          pageSize: z.int().min(1).max(50).optional(),
          query: runtimeSearchInput.shape.query.optional(),
          cursor: z
            .string()
            .regex(/^[A-Za-z0-9_-]{1,1024}$/)
            .optional(),
        })
        .refine(
          ({ collection, query, cursor, fontId, pageSize, check }) =>
            check
              ? [collection, query, cursor, fontId, pageSize].every(
                  (value) => value === undefined,
                )
              : collection
                ? query === undefined &&
                  (!fontId || (cursor === undefined && pageSize === undefined))
                : !fontId &&
                  pageSize === undefined &&
                  query !== undefined &&
                  runtimeSearchInput.shape.cursor.safeParse(cursor).success,
          mcpConstraint(
            "Use check alone, collection=registered for registered fonts, or query for installed fonts",
          ),
        ),
      outputSchema: operationOutput(
        "search_fonts",
        z
          .object({
            report: fontReportSchema.optional(),
            search: searchResult.extend({ font: fontDetailSchema.optional() }),
          })
          .strict(),
      ),
      annotations,
    },
  };
}

const savedRevisionFileIdentity = {
  projectId: projectIdSchema,
  revisionId: projectRevisionIdSchema,
  sourceId,
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
};

export const savedRevisionFilesPageSchema = z
  .object({
    ...savedRevisionFileIdentity,
    items: z.array(
      z
        .object({
          path: z.string(),
          size: z.number().int().nonnegative(),
          kind: z.enum(["text", "binary"]),
        })
        .strict(),
    ),
    totalFiles: z.number().int().nonnegative(),
    nextOffset: z.number().int().nonnegative().nullable(),
  })
  .strict();

const sourceTextPageFields = {
  text: z.string(),
  unit: z.literal("utf16"),
  offset: z.number().int().nonnegative(),
  nextOffset: z.number().int().nonnegative().nullable(),
  totalUnits: z.number().int().nonnegative(),
};

export const savedRevisionFileTextSchema = z
  .object({
    ...savedRevisionFileIdentity,
    path: z.string(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    size: z.number().int().nonnegative(),
    ...sourceTextPageFields,
  })
  .strict();

export const savedRevisionFileTools = {
  list_project_revision_files: {
    _meta: oauthToolMeta("list_project_revision_files"),
    title: "List files in a saved Project revision",
    description:
      "List the exact saved revision's files, sizes in bytes, and kinds. Supply projectId and revisionId from get_project. Continue with nextOffset; use get_project_revision_file to read text.",
    inputSchema: z
      .object({
        projectId: projectIdSchema,
        revisionId: projectRevisionIdSchema,
        offset: z.number().int().nonnegative().optional(),
        limit: z.number().int().min(1).max(25).optional(),
      })
      .strict(),
    outputSchema: operationOutput(
      "list_project_revision_files",
      savedRevisionFilesPageSchema,
    ),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  get_project_revision_file: {
    _meta: oauthToolMeta("get_project_revision_file"),
    title: "Read text from a saved Project revision",
    description:
      "Read UTF-8 text from the exact saved revision without opening a draft. Use the path returned by list_project_revision_files. Offset is in UTF-16 code units; follow nextOffset until null before replacing a file.",
    inputSchema: z
      .object({
        projectId: projectIdSchema,
        revisionId: projectRevisionIdSchema,
        offset: z.number().int().nonnegative().optional(),
        path: z.string().min(1).max(2048),
      })
      .strict(),
    outputSchema: operationOutput(
      "get_project_revision_file",
      savedRevisionFileTextSchema,
    ),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
};

const revisionSelector = z.strictObject({
  revisionId: projectRevisionIdSchema,
});
const savedRevisionDiffInput = z.strictObject({
  projectId: projectIdSchema,
  before: revisionSelector,
  after: revisionSelector,
  path: z.string().min(1).max(2048),
  offset: sourceTextPageFields.offset.optional(),
});
export type SavedRevisionDiffInput = z.infer<typeof savedRevisionDiffInput>;
const diffSide = revisionSelector.extend({ exists: z.boolean() });

function rendererMcpProjectToolDefinitions(translate: RendererMcpTranslate) {
  const projectId = projectIdSchema,
    revisionId = projectRevisionIdSchema,
    displayName = projectDisplayNameSchema,
    originalFilename = z
      .string()
      .trim()
      .min(1)
      .max(240)
      .regex(/^(?!\s*\.{1,2}\s*$)(?=\s*\S)[^/\\]+$/)
      .refine(
        (value) => !hasNulCharacter(value),
        mcpConstraint("Remove the NUL character"),
      ),
    pageInput = z
      .object({
        cursor: z.string().max(2048).optional(),
        pageSize: z.number().int().min(1).max(50).optional(),
      })
      .strict(),
    readOnly = {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    } as const,
    mutate = {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    } as const;
  const version = z.number().int().positive();
  const conditions = z
    .object({
      version,
      entries: projectDocumentConditionsSchema,
      createdAt: z.string(),
    })
    .strict();
  const adoptedRevisionId = revisionId.nullable();
  const reviewInput = z
    .object({
      revisionId,
      jobId,
      pdfSha256: z.string().regex(/^[a-f0-9]{64}$/),
      conditionsVersion: version.nullable(),
      checks: projectReviewChecksSchema,
      guideVersion: z.string().max(128).nullable(),
      accessibility: accessibilityReviewSchema.optional(),
    })
    .strict();
  const review = reviewInput.extend({
    id: z.string(),
    projectId,
    runtimeDigest: z.string().nullable(),
    createdAt: z.string(),
  });
  const cleanupSelection = z
    .object({ projectId, revisionIds: z.array(revisionId).min(1).max(50) })
    .strict();
  const cleanupResult = z.strictObject({
    projectId,
    removed: z.array(revisionId),
    estimatedSourceBytes: bytes,
    retainedSources: retainedSourcesSchema.optional(),
  });
  const path = draftPath;
  const draftSchema = z
    .object({
      projectId,
      baseRevisionId: revisionId.nullable(),
      version: draftVersion,
      entrypoint: path,
      engine: renderEngineSchema,
      outputs: z.array(z.enum(["pdf", "svg"])),
      files: z.array(z.object({ path, sourceId, sourcePath: path }).strict()),
      createdAt: z.string(),
      updatedAt: z.string(),
    })
    .strict();
  const sharedDraftContentSchema = z
    .object({
      projectId,
      path,
      version: draftVersion,
      sha256: z.string(),
      text: z.string(),
      unit: z.literal("utf16"),
      offset: z.number().int().nonnegative(),
      nextOffset: z.number().int().nonnegative().nullable(),
      totalUnits: z.number().int().nonnegative(),
    })
    .strict();
  const revisionFileIdentity = {
    projectId,
    revisionId,
    sourceId,
    sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  };
  return {
    list_projects: {
      _meta: oauthToolMeta("list_projects"),
      title: translate("listSavedProjects"),
      description: translate("listOwnerScopedSavedProjectsShared"),
      inputSchema: projectBrowseInputSchema,
      outputSchema: operationOutput("list_projects", projectBrowseResultSchema),
      annotations: readOnly,
    },
    get_project: {
      _meta: oauthToolMeta("get_project"),
      title: translate("getSavedProject"),
      description: translate("readSavedProjectRevisionsImmutableSource"),
      inputSchema: pageInput.extend({ projectId }),
      outputSchema: operationOutput(
        "get_project",
        z.object({ project: projectDetailSchema }).strict(),
      ),
      annotations: readOnly,
    },
    get_project_document_state: {
      _meta: oauthToolMeta("get_project_document_state"),
      title: "Read document conditions and adopted version",
      description:
        "Get this Project's editing conditions and the adopted revision. Specify conditionsVersion to read what applied to an older review, or history.revisionId to read the saved changes for one revision.",
      inputSchema: z
        .object({
          projectId,
          conditionsVersion: version.optional(),
          history: z
            .object({
              revisionId,
              offset: z.number().int().nonnegative().optional(),
              includeDirectEdits: z
                .boolean()
                .optional()
                .describe(
                  "Include direct file edits alongside Draft saves. Defaults to Draft saves only.",
                ),
            })
            .strict()
            .optional(),
        })
        .strict(),
      outputSchema: operationOutput(
        "get_project_document_state",
        z
          .object({
            projectId,
            conditions: conditions.nullable(),
            adoptedRevisionId,
            revisionChanges: z
              .object({
                revisionId,
                items: z.array(
                  z
                    .object({
                      id: z.string(),
                      parentRevisionId: revisionId.nullable(),
                      draftVersion: version.nullable(),
                      conditionsVersion: version.nullable(),
                      description: z.string(),
                      createdAt: z.string(),
                    })
                    .strict(),
                ),
                nextOffset: z.number().int().nonnegative().nullable(),
              })
              .strict()
              .nullable(),
          })
          .strict(),
      ),
      annotations: readOnly,
    },
    update_project_document_conditions: {
      _meta: oauthToolMeta("update_project_document_conditions"),
      title: "Update a Project's document conditions",
      description:
        "Replace the set of authoring conditions, using expectedVersion from get_project_document_state, or 0 when unset. Preserve unchanged conditions and record the evidence for each.",
      inputSchema: z
        .object({
          projectId,
          expectedVersion: z.number().int().nonnegative(),
          entries: projectDocumentConditionsSchema,
        })
        .strict(),
      outputSchema: operationOutput(
        "update_project_document_conditions",
        z
          .object({
            projectId,
            version: z.number().int().nonnegative(),
            entries: projectDocumentConditionsSchema,
            changed: z.boolean(),
          })
          .strict(),
      ),
      annotations: { ...mutate, destructiveHint: true },
    },
    adopt_project_revision: {
      _meta: oauthToolMeta("adopt_project_revision"),
      title: "Choose the adopted revision",
      description:
        "Set or clear the explicitly adopted revision after the user makes that choice. Pass the currently adopted revision or null as expectedRevisionId.",
      inputSchema: z
        .object({
          projectId,
          revisionId: adoptedRevisionId,
          expectedRevisionId: adoptedRevisionId,
        })
        .strict(),
      outputSchema: operationOutput(
        "adopt_project_revision",
        z.object({ projectId, adoptedRevisionId }).strict(),
      ),
      annotations: { ...mutate, destructiveHint: true },
    },
    record_project_pdf_review: {
      _meta: oauthToolMeta("record_project_pdf_review"),
      title: "Record checks for the exact reviewed PDF",
      description:
        "Record observed machine checks, pages viewed, and comparisons with the supplied material. Supply the exact project, saved revision, Job, PDF hash and version of the conditions. Record any unperformed checks explicitly.",
      inputSchema: reviewInput.extend({ projectId }),
      outputSchema: operationOutput(
        "record_project_pdf_review",
        z.object({ review }).strict(),
      ),
      annotations: mutate,
    },
    list_project_pdf_reviews: {
      _meta: oauthToolMeta("list_project_pdf_reviews"),
      title: "List recorded PDF reviews",
      description:
        "List the recorded checks for a Project. Each entry refers to one exact saved revision, Job, and PDF hash. Use nextOffset for older entries.",
      inputSchema: z
        .object({
          projectId,
          offset: z.number().int().nonnegative().optional(),
        })
        .strict(),
      outputSchema: operationOutput(
        "list_project_pdf_reviews",
        z
          .object({
            projectId,
            items: z.array(review),
            nextOffset: z.number().int().nonnegative().nullable(),
          })
          .strict(),
      ),
      annotations: readOnly,
    },
    get_project_storage_usage: {
      _meta: oauthToolMeta("get_project_storage_usage"),
      title: "Get Project storage use",
      description:
        "Read Project and account storage. Set storageDiagnostics to v2 for the full breakdown.",
      inputSchema: z.object({ projectId, storageDiagnostics }).strict(),
      outputSchema: operationOutput(
        "get_project_storage_usage",
        projectStorageUsageSchema,
      ),
      annotations: readOnly,
    },
    protect_project_revision: {
      _meta: oauthToolMeta("protect_project_revision"),
      title: "Set protection for a saved revision",
      description:
        "Set or clear explicit protection for one saved revision. The adopted, reviewed, latest, Draft origin and linked Job history rules still apply.",
      inputSchema: z
        .object({ projectId, revisionId, protected: z.boolean() })
        .strict(),
      outputSchema: operationOutput(
        "protect_project_revision",
        z.object({ projectId, revisionId, protected: z.boolean() }).strict(),
      ),
      annotations: { ...mutate, destructiveHint: true },
    },
    plan_project_revision_cleanup: {
      _meta: oauthToolMeta("plan_project_revision_cleanup"),
      title: "Plan cleanup of selected saved revisions",
      description:
        "Estimate reclaimable Source bytes and check retention for selected revisions. Replan if Project, Draft or Job references change.",
      inputSchema: cleanupSelection,
      outputSchema: operationOutput(
        "plan_project_revision_cleanup",
        revisionCleanupPlanSchema,
      ),
      annotations: readOnly,
    },
    apply_project_revision_cleanup: {
      _meta: oauthToolMeta("apply_project_revision_cleanup"),
      title: "Remove explicitly selected saved revisions",
      description: translate("applyConfirmedRevisionCleanup"),
      inputSchema: cleanupSelection.extend({ planHash: cleanupHash }),
      outputSchema: operationOutput(
        "apply_project_revision_cleanup",
        cleanupResult,
      ),
      annotations: { ...mutate, destructiveHint: true, idempotentHint: true },
    },
    get_project_revision_cleanup_status: {
      _meta: oauthToolMeta("get_project_revision_cleanup_status"),
      title: translate("getRevisionCleanupStatus"),
      description: translate("readRevisionCleanupResult"),
      inputSchema: z.strictObject({ projectId, planHash: cleanupHash }),
      outputSchema: operationOutput(
        "get_project_revision_cleanup_status",
        z.strictObject({ cleanup: cleanupResult.nullable() }),
      ),
      annotations: readOnly,
    },
    get_project_output_retention: {
      _meta: oauthToolMeta("get_project_output_retention"),
      title: translate("showOutputRetention"),
      description: translate("listKeptOutputs"),
      inputSchema: projectRetentionQuerySchema.extend({ projectId }),
      outputSchema: operationOutput(
        "get_project_output_retention",
        projectRetentionSchema,
      ),
      annotations: readOnly,
    },
    update_project_output_retention: {
      _meta: oauthToolMeta("update_project_output_retention"),
      title: translate("changeOutputRetention"),
      description: translate("reviewOutputRetention"),
      inputSchema: projectRetentionUpdateSchema.extend({ projectId }),
      outputSchema: operationOutput(
        "update_project_output_retention",
        projectRetentionSchema,
      ),
      annotations: { ...mutate, destructiveHint: true },
    },
    get_project_final_version: {
      _meta: oauthToolMeta("get_project_final_version"),
      title: "Get the Project final version",
      description:
        "Read the Job whose PDF and published SVG outputs are kept without expiry for this Project, or null. Returns the selectionRevision that update_project_final_version needs.",
      inputSchema: z.strictObject({ projectId }),
      outputSchema: operationOutput(
        "get_project_final_version",
        projectFinalVersionSchema,
      ),
      annotations: readOnly,
    },
    update_project_final_version: {
      _meta: oauthToolMeta("update_project_final_version"),
      title: "Set, replace or clear the Project final version",
      description:
        "Keep one finished Job's PDF and published SVG outputs without expiry, or pass target null to clear the selection. Replacing or clearing returns the previous Job's outputs to their original expiry. That time may already have passed, and the outputs may then be deleted. Call get_project_final_version first. If a final version is set, tell the user which Job it is and what happens to its outputs, and continue only after the user confirms. Pass the returned selectionRevision, including null, as expectedSelectionRevision. After FINAL_VERSION_CHANGED, read it again and ask again.",
      inputSchema: projectFinalVersionUpdateSchema.extend({ projectId }),
      outputSchema: operationOutput(
        "update_project_final_version",
        projectFinalVersionSchema,
      ),
      annotations: { ...mutate, destructiveHint: true, idempotentHint: true },
    },
    get_project_draft: {
      _meta: oauthToolMeta("get_project_draft"),
      title: "Get the shared Project draft",
      description: translate("draftFilePages"),
      inputSchema: pageInput.extend({
        projectId,
        cursor: z.string().min(1).max(1024).optional(),
      }),
      outputSchema: operationOutput(
        "get_project_draft",
        z.strictObject({
          draft: draftSchema.nullable(),
          nextCursor: z.string().nullable().optional(),
        }),
      ),
      annotations: readOnly,
    },
    open_project_draft: {
      _meta: oauthToolMeta("open_project_draft"),
      title: "Open or replace the shared Project draft",
      description:
        "Continue the draft or start from the latest revision. Use revisionId for an older revision. Supply replaceVersion only after the user confirms replacement.",
      inputSchema: constrainInput(
        z.strictObject({
          projectId,
          revisionId: revisionId.optional(),
          replaceVersion: draftVersion.optional(),
        }),
        z.union([
          z.object({ replaceVersion: omitted }),
          z.object({ revisionId: specified }),
        ]),
        "Supply revisionId when using replaceVersion",
      ),
      outputSchema: operationOutput(
        "open_project_draft",
        z.object({ draft: draftSchema }).strict(),
      ),
      annotations: { ...mutate, destructiveHint: true },
    },
    get_project_draft_file: {
      _meta: oauthToolMeta("get_project_draft_file"),
      title: "Read text from the shared Project draft",
      description:
        "Read UTF-8 text from the specified draft version. Continue with nextOffset, in UTF-16 code units. Reopen the draft after a version conflict.",
      inputSchema: z
        .object({
          projectId,
          version: draftVersion,
          path,
          offset: z.number().int().nonnegative().optional(),
        })
        .strict(),
      outputSchema: operationOutput(
        "get_project_draft_file",
        sharedDraftContentSchema,
      ),
      annotations: readOnly,
    },
    apply_project_changes: {
      _meta: oauthToolMeta("apply_project_changes"),
      title: "Apply changes to the shared Project draft",
      description:
        "Edit files and settings on an exact draft version. Use text or base64, remove:true, or patch with the digest and exact old text. Replay lost replies with the same key and inputs. Set storageDiagnostics to v2 for quota details.",
      inputSchema: z
        .object({
          projectId,
          version: draftVersion,
          idempotencyKey: idempotencyKey.unwrap(),
          storageDiagnostics,
          entrypoint: path.optional(),
          engine: renderEngineSchema.optional(),
          outputs: renderOutputsSchema.unwrap().optional(),
          files: z
            .array(
              z.union([
                z.object({ path, remove: z.literal(true) }).strict(),
                sourceFileSchema,
                z
                  .object({
                    path,
                    patch: z
                      .object({
                        expectedSha256: draftFileSha256,
                        original: z.string().min(1).max(1_048_576),
                        replacement: z.string().max(1_048_576),
                        expectedMatches: z
                          .number()
                          .int()
                          .min(1)
                          .max(100)
                          .default(1),
                      })
                      .strict(),
                  })
                  .strict(),
              ]),
            )
            .max(200),
        })
        .strict(),
      outputSchema: operationOutput(
        "apply_project_changes",
        draftChangeResultSchema,
      ),
      annotations: { ...mutate, destructiveHint: true, idempotentHint: true },
    },
    render_project_draft: {
      _meta: oauthToolMeta("render_project_draft"),
      title: "Render a shared draft preview",
      description:
        "Render a fixed shared draft version as a PDF preview. If the document is unclear, ask first. The draft stays editable and no saved revision is created. Check the returned Job with get_render_status.",
      inputSchema: z.strictObject({
        projectId,
        version: draftVersion,
        idempotencyKey: draftIdempotencyKey,
      }),
      outputSchema: operationOutput(
        "render_project_draft",
        z
          .object({
            jobId,
            version: draftVersion,
            reused: z.boolean(),
          })
          .strict(),
      ),
      annotations: mutate,
    },
    save_project_draft: {
      _meta: oauthToolMeta("save_project_draft"),
      title: "Save a draft as a Project revision",
      description:
        "Save the specified shared draft version with its build settings. Use render_project_revision for final output from the returned revision.",
      inputSchema: z
        .object({
          projectId,
          version: draftVersion,
          displayName,
          idempotencyKey: draftIdempotencyKey,
          fontIds: fontIdsSchema.optional(),
          ...projectRevisionChangeSchema.shape,
        })
        .strict(),
      outputSchema: operationOutput(
        "save_project_draft",
        z
          .object({
            revision: attachProjectRevisionResponseSchema,
          })
          .strict(),
      ),
      annotations: { ...mutate, idempotentHint: true },
    },
    get_project_revision_downloads: {
      _meta: oauthToolMeta("get_project_revision_downloads"),
      title: "Get downloads for the exact saved revision",
      description:
        "Get the available delivery modes and protected browser fallback for the exact saved TeX ZIP and optional matching Job PDF, production manifest and quality report. " +
        translate("revisionBundleDescription"),
      inputSchema: z
        .object({ projectId, revisionId, jobId: jobId.optional() })
        .strict(),
      outputSchema: operationOutput(
        "get_project_revision_downloads",
        z
          .object({
            ...revisionFileIdentity,
            entrypoint: path,
            engine: renderEngineSchema,
            sourceZip: z
              .object({
                ...revisionDeliveryFields,
                ...revisionFileFields,
                mimeType: z.literal("application/zip"),
                downloadUrl: z.url(),
              })
              .strict(),
            pdf: z
              .union([
                z
                  .object({
                    ...revisionDeliveryFields,
                    jobId,
                    availability: revisionExportAvailability,
                    status: jobStatus,
                  })
                  .strict(),
                z
                  .object({
                    ...revisionDeliveryFields,
                    ...revisionFileFields,
                    jobId,
                    status: jobStatus,
                    mimeType: z.string(),
                    expiresAt: z.string().nullable(),
                    inlineMaxBytes: z.number().int().positive(),
                    manifestResourceUri: z.string(),
                    downloadUrl: z.url(),
                    bundle: z
                      .strictObject({
                        downloadUrl: z.url(),
                        qualityReportAvailable: z.boolean(),
                      })
                      .optional(),
                    resourceUri: z.string().nullable(),
                  })
                  .strict(),
              ])
              .nullable(),
            manifest: revisionProductionFile.nullable(),
            report: revisionProductionFile.nullable(),
          })
          .strict(),
      ),
      annotations: readOnly,
    },
    ...savedRevisionFileTools,
    get_project_revision_diff: {
      _meta: oauthToolMeta("get_project_revision_diff"),
      title: translate("compareSavedRevisionFile"),
      description: translate("compareSavedRevisionFileDescription"),
      inputSchema: savedRevisionDiffInput,
      outputSchema: operationOutput(
        "get_project_revision_diff",
        z.strictObject({
          projectId,
          before: diffSide,
          after: diffSide,
          path,
          kind: z.enum(["text", "binary"]),
          ...sourceTextPageFields,
        }),
      ),
      annotations: readOnly,
    },
    get_project_revision_jobs: {
      _meta: oauthToolMeta("get_project_revision_jobs"),
      title: translate("listProjectRevisionJobs"),
      description: translate("pageThroughTheCompleteJobHistory"),
      inputSchema: jobHistoryInput(2048),
      outputSchema: operationOutput(
        "get_project_revision_jobs",
        z.object({ page: projectRevisionJobsPageSchema }).strict(),
      ),
      annotations: readOnly,
    },
    create_project: {
      _meta: oauthToolMeta("create_project"),
      title: translate("createSavedProject"),
      description: translate("createAUserOwnedSavedProject"),
      inputSchema: z
        .object({ displayName, idempotencyKey: projectCreationKey })
        .strict(),
      outputSchema: operationOutput(
        "create_project",
        z.object({ project: z.object({ id: projectId }).strict() }).strict(),
      ),
      annotations: mutate,
    },
    rename_project: {
      _meta: oauthToolMeta("rename_project"),
      title: translate("renameSavedProject"),
      description: translate("changeTheDisplayNameWithoutRewriting"),
      inputSchema: z.object({ projectId, displayName }).strict(),
      outputSchema: operationOutput(
        "rename_project",
        z
          .object({
            project: z.object({ id: projectId, displayName }).strict(),
          })
          .strict(),
      ),
      annotations: { ...mutate, destructiveHint: true },
    },
    delete_project: {
      _meta: oauthToolMeta("delete_project"),
      title: translate("deleteSavedProject"),
      description: translate("hideASavedProjectAfterExplicit"),
      inputSchema: z.object({ projectId }).strict(),
      outputSchema: operationOutput(
        "delete_project",
        z
          .object({
            project: z
              .object({ id: projectId, deleted: z.literal(true) })
              .strict(),
          })
          .strict(),
      ),
      annotations: { ...mutate, destructiveHint: true },
    },
    attach_project_revision: {
      _meta: oauthToolMeta("attach_project_revision"),
      title: translate("saveSourceAsProjectRevision"),
      description: translate("attachAnOwnedReadyImmutableSource"),
      inputSchema: z
        .object({
          projectId,
          sourceId,
          entrypoint: z.string().min(1).max(240).default("main.tex"),
          displayName,
          originalFilename,
          outputs: renderOutputsSchema,
          engine: renderEngineSchema.optional(),
          fontIds: fontIdsSchema.optional(),
        })
        .strict(),
      outputSchema: operationOutput(
        "attach_project_revision",
        z.object({ revision: attachProjectRevisionResponseSchema }).strict(),
      ),
      annotations: mutate,
    },
    update_project_file: {
      _meta: oauthToolMeta("update_project_file"),
      title: translate("editSavedProjectFile"),
      description: translate("copyAnExactSavedRevisionReplace"),
      inputSchema: z
        .object({
          projectId,
          revisionId,
          file: sourceFileSchema,
          ...projectRevisionChangeSchema.shape,
          idempotencyKey,
        })
        .strict(),
      outputSchema: operationOutput(
        "update_project_file",
        z
          .object({
            source: sourceSchema,
            revision: attachProjectRevisionResponseSchema,
          })
          .strict(),
      ),
      annotations: mutate,
    },
    delete_project_file: {
      _meta: oauthToolMeta("delete_project_file"),
      title: translate("removeSavedProjectFile"),
      description: translate("copyAnExactSavedRevisionRemove"),
      inputSchema: z
        .object({
          projectId,
          revisionId,
          path: z.string().min(1).max(2048),
          ...projectRevisionChangeSchema.shape,
          idempotencyKey,
        })
        .strict(),
      outputSchema: operationOutput(
        "delete_project_file",
        z
          .object({
            source: sourceSchema,
            revision: attachProjectRevisionResponseSchema,
          })
          .strict(),
      ),
      annotations: { ...mutate, destructiveHint: true },
    },
    render_project_revision: {
      _meta: oauthToolMeta("render_project_revision"),
      title: translate("renderSavedProjectRevision"),
      description: translate("queueAJobBoundToThe"),
      inputSchema: z
        .object({
          projectId,
          revisionId,
          outputs: renderOutputsSchema
            .unwrap()
            .optional()
            .describe(
              "Optional override. PDF is required and duplicates are rejected. Omit to use the saved outputs.",
            ),
          idempotencyKey,
          reproducibility: dateProfileInput,
        })
        .strict(),
      outputSchema: operationOutput(
        "render_project_revision",
        z.object({ job: jobSchema }).strict(),
      ),
      annotations: mutate,
    },
  };
}

export function rendererMcpResourceDefinitions(
  translate: RendererMcpTranslate = rendererMcpEnglishText,
) {
  return {
    "remote-mcp-guide": {
      title: translate("latexRendererRemoteMcpGuide"),
      description: translate("safeRemoteMcpSourceAndJob"),
      mimeType: "text/markdown",
    },
    "rendered-pdf": {
      title: translate("renderedPdf"),
      description: translate("ownedRenderedPdfOutput"),
      mimeType: "application/pdf",
    },
    "render-manifest": {
      title: "Render manifest for the exact PDF",
      description:
        "Input, Runtime, artifact digests and Worker observations for an owned PDF.",
      mimeType: "application/json",
    },
    "compile-log": {
      title: translate("compileLog"),
      description: translate("sanitizedUntrustedLatexCompileLogTerminal"),
      mimeType: "text/plain",
    },
    "render-preview": {
      title: translate("pdfPagePreview"),
      description: translate("ownedPdfPageRenderedAsPng"),
      mimeType: "image/png",
    },
    "render-metadata-artifact": {
      title: translate("renderMetadataOrSvgArtifact"),
      description: translate("ownedJsonMetadataOrValidatedSvg"),
    },
    "source-download": {
      title: "One-off Source download",
      description: "Owner-only Source bytes within the inline limit.",
    },
  };
}

export function withSourceDownloads(
  definition: ReturnType<
    typeof rendererMcpToolDefinitions
  >["get_render_artifacts"],
  diagnostic?: (message: string) => string,
) {
  return {
    ...definition,
    inputSchema: withMcpInputErrors(
      compactMcpInputJsonSchema(
        z
          .strictObject({
            jobId: jobId.optional(),
            bundle: z.literal(true).optional(),
            ...sourceDownloadTargetSchema.shape,
            sourceId: sourceDownloadTargetSchema.shape.sourceId.optional(),
          })
          .refine(
            ({ jobId, sourceId, path, bundle }) =>
              jobId === undefined
                ? sourceId !== undefined && !bundle
                : sourceId === undefined && path === undefined,
            mcpConstraint("Provide jobId or sourceId with an optional path"),
          ),
      ),
      diagnostic,
    ),
    outputSchema: operationOutput(
      "get_render_artifacts",
      z.strictObject({
        job: jobArtifactInventorySchema.optional(),
        bundle: z
          .strictObject({
            ...revisionDeliveryFields,
            ...revisionFileFields,
            jobId,
            manifestSha256: z.string(),
            mimeType: z.literal("application/zip"),
            resourceUri: z.string().optional(),
            protectedFallback: protectedFallbackSchema
              .extend({ renewWith: z.literal("get_render_artifacts") })
              .optional(),
          })
          .optional(),
        sourceUnavailableReason: z.string().optional(),
        sourceDownload: z
          .strictObject({
            ...sourceDownloadTargetSchema.shape,
            ...revisionDeliveryFields,
            ...revisionFileFields,
            mimeType: z.enum(["application/zip", "application/octet-stream"]),
            untrustedNamesAndPaths: z.literal(true),
            resourceUri: z.string().optional(),
            protectedFallback: revisionDeliveryFields.protectedFallback
              .unwrap()
              .extend({
                renewWith: z.literal("get_render_artifacts"),
              }),
          })
          .optional(),
      }),
    ),
  };
}

export const rendererAuthoringRequestBytes = 8 * 1024 * 1024;

const requestJobPdfInspectionRoute = {
  method: "POST",
  resource: "job",
  suffix: "/pdf-inspection",
} as const;

export const rendererApiAuthoringRoutes = {
  get_project_revision_diff: {
    method: "POST",
    resource: "project",
    suffix: "/revision-diff",
  },
  get_project_document_state: {
    method: "GET",
    resource: "project",
    suffix: "/document-state",
  },
  update_project_document_conditions: {
    method: "PATCH",
    resource: "project",
    suffix: "/document-state/conditions",
  },
  adopt_project_revision: {
    method: "POST",
    resource: "project",
    suffix: "/document-state/adoption",
  },
  list_project_pdf_reviews: {
    method: "GET",
    resource: "project",
    suffix: "/pdf-reviews",
  },
  record_project_pdf_review: {
    method: "POST",
    resource: "project",
    suffix: "/pdf-reviews",
  },
  get_project_storage_usage: {
    method: "GET",
    resource: "project",
    suffix: "/storage-usage",
  },
  protect_project_revision: {
    method: "POST",
    resource: "project",
    suffix: "/revision-protection",
  },
  plan_project_revision_cleanup: {
    method: "POST",
    resource: "project",
    suffix: "/revision-cleanup/plan",
  },
  apply_project_revision_cleanup: {
    method: "POST",
    resource: "project",
    suffix: "/revision-cleanup/apply",
  },
  get_project_revision_cleanup_status: {
    method: "GET",
    resource: "project",
    suffix: "/revision-cleanup/status",
  },
  get_project_output_retention: {
    method: "GET",
    resource: "project",
    suffix: "/output-retention",
  },
  update_project_output_retention: {
    method: "PATCH",
    resource: "project",
    suffix: "/output-retention",
  },
  get_project_final_version: {
    method: "GET",
    resource: "project",
    suffix: "/final-version",
  },
  update_project_final_version: {
    method: "PATCH",
    resource: "project",
    suffix: "/final-version",
  },
  get_project_draft: { method: "GET", resource: "project", suffix: "/draft" },
  get_project_draft_file: {
    method: "GET",
    resource: "project",
    suffix: "/draft/file",
  },
  open_project_draft: {
    method: "POST",
    resource: "project",
    suffix: "/draft/open",
  },
  apply_project_changes: {
    method: "POST",
    resource: "project",
    suffix: "/draft/changes",
  },
  render_project_draft: {
    method: "POST",
    resource: "project",
    suffix: "/draft/preview",
  },
  save_project_draft: {
    method: "POST",
    resource: "project",
    suffix: "/draft/save",
  },
  get_render_quality_report: {
    method: "GET",
    resource: "job",
    suffix: "/pdf-inspection",
  },
  request_render_quality_report: requestJobPdfInspectionRoute,
  get_renderer_capabilities: {
    method: "GET",
    resource: "collection",
    suffix: "/environment",
  },
  list_authoring_profiles: {
    method: "GET",
    resource: "collection",
    suffix: "/environment/profiles",
  },
  check_packages: {
    method: "POST",
    resource: "collection",
    suffix: "/environment/packages/check",
  },
  search_packages: {
    method: "GET",
    resource: "collection",
    suffix: "/environment/packages/search",
  },
  check_fonts: {
    method: "POST",
    resource: "collection",
    suffix: "/environment/fonts/check",
  },
  search_fonts: {
    method: "GET",
    resource: "collection",
    suffix: "/environment/fonts/search",
  },
  check_document_requirements: {
    method: "POST",
    resource: "collection",
    suffix: "/environment/requirements/check",
  },
  probe_document_requirements: {
    method: "POST",
    resource: "collection",
    suffix: "/environment/requirements/probe",
  },
  retry_render: { method: "POST", resource: "job", suffix: "/retry" },
  retry_svg_render: {
    method: "POST",
    resource: "render-ticket",
    suffix: "/render-tickets",
  },
  get_render_diagnostics: {
    method: "GET",
    resource: "job",
    suffix: "/diagnostics",
  },
  read_render_log: { method: "GET", resource: "job", suffix: "/log" },
  get_render_preview_pages: requestJobPdfInspectionRoute,
  get_render_preview_crop: {
    method: "POST",
    resource: "job",
    suffix: "/pdf-inspection",
    inspectionParam: "crop",
  },
  get_render_preview_sheet: {
    method: "POST",
    resource: "job",
    suffix: "/pdf-inspection",
    inspectionParam: "sheet",
  },
  locate_render_source: {
    method: "POST",
    resource: "job",
    suffix: "/pdf-inspection",
    inspectionParam: "query",
  },
  compare_render_quality: {
    method: "POST",
    resource: "collection",
    suffix: "/pdf-inspections/compare",
  },
  get_render_manifest: { method: "GET", resource: "job", suffix: "/manifest" },
} as const;

export type RendererApiAuthoringTool = keyof typeof rendererApiAuthoringRoutes;

export function rendererApiAuthoringTools(transport: "http" | "mcp" = "http") {
  const definitions = rendererMcpBaseToolDefinitions(
    1,
    rendererMcpEnglishText,
    transport,
  );
  const tools = Object.fromEntries(
    (Object.keys(rendererApiAuthoringRoutes) as RendererApiAuthoringTool[]).map(
      (name) => [name, definitions[name]],
    ),
  ) as Pick<typeof definitions, RendererApiAuthoringTool>;
  const tool = tools.get_renderer_capabilities;
  const result = tool.outputSchema.shape.result.unwrap();
  const capabilities = result.shape.capabilities;
  const check = tools.check_document_requirements;
  const checkResult = check.outputSchema.shape.result.unwrap();
  const legacyCheck = checkResult.omit({ checkerVersion: true }).extend({
    items: z.array(
      checkResult.shape.items.element.omit({ uncheckedCodePoints: true }),
    ),
  });
  const probe = tools.probe_document_requirements;
  const probeResult = probe.outputSchema.shape.result.unwrap();
  const [observed, unchecked] = probeResult.shape.evidence.options;
  const legacyFontFaces = z
    .array(
      documentProbeFontResultSchema.extend({
        load: z.enum(["loaded", "load_failed", "timeout", "not_checked"]),
        glyphs: z
          .array(
            documentProbeFontResultSchema.shape.glyphs.element.omit({
              sequenceCoverage: true,
            }),
          )
          .max(32),
      }),
    )
    .max(4)
    .optional();
  const legacyProbe = probeResult.omit({ checkerVersion: true }).extend({
    probeId: z.string(),
    state: z.enum(["queued", "running", "ready", "failed"]),
    expiresAt: z.string(),
    evidence: z
      .union([
        observed.extend({
          outcome: z.enum(["compiled", "load_failed", "timeout"]),
          fontFaces: legacyFontFaces,
        }),
        unchecked.extend({ fontFaces: legacyFontFaces }),
      ])
      .optional(),
  });
  return {
    ...tools,
    check_document_requirements: {
      ...check,
      outputSchema: operationOutput(
        "check_document_requirements",
        z.union([checkResult, legacyCheck]),
      ),
    },
    probe_document_requirements: {
      ...probe,
      outputSchema: operationOutput(
        "probe_document_requirements",
        z.union([probeResult, legacyProbe]),
      ),
    },
    get_renderer_capabilities: {
      ...tool,
      outputSchema: operationOutput(
        "get_renderer_capabilities",
        z.union([
          result.extend({
            capabilities: capabilities.extend({
              sourceLimits: capabilities.shape.sourceLimits.extend(
                zipExpansionLimitsSchema.partial().shape,
              ),
            }),
            operationAvailability: localOperationAvailabilitySchema.optional(),
          }),
          z.strictObject({
            operationAvailability: localOperationAvailabilitySchema,
          }),
        ]),
      ),
    },
  };
}

// PDF inspection stores the image with the report. MCP delivers the JPEG as a
// content block and keeps just the inspection and image metadata in the result.
export function pdfInspectionToolResult(
  inspection: unknown,
  kind: "crop" | "sheet" | "query",
) {
  const { report, ...status } = z
    .looseObject({ report: z.unknown() })
    .parse(inspection);
  if (kind === "query") return { result: { ...status, matches: report } };
  const parsed = z.record(z.string(), z.unknown()).safeParse(report);
  const { base64, ...metadata } = parsed.success ? parsed.data : {};
  const image =
    typeof base64 === "string"
      ? { type: "image" as const, data: base64, mimeType: "image/jpeg" }
      : undefined;
  return { result: { ...status, [kind]: image ? metadata : null }, image };
}

function rendererMcpBaseToolDefinitions(
  maxSourceUploadBytes: number,
  translate: RendererMcpTranslate,
  transport: "http" | "mcp",
) {
  return {
    ...rendererMcpRenderToolDefinitions(
      translate,
      maxSourceUploadBytes,
      transport,
    ),
    ...rendererMcpEnvironmentToolDefinitions(translate),
    ...rendererMcpProjectToolDefinitions(translate),
  } satisfies Record<RendererMcpTool, unknown>;
}

export function rendererMcpToolDefinitions(
  maxSourceUploadBytes: number,
  translate: RendererMcpTranslate = rendererMcpEnglishText,
  diagnostic?: (message: string) => string,
) {
  const definitions = rendererMcpBaseToolDefinitions(
    maxSourceUploadBytes,
    translate,
    "mcp",
  );
  const crop = definitions.get_render_preview_crop;
  const cropResult = crop.outputSchema.shape.result.unwrap();
  const tools = {
    ...definitions,
    get_render_preview_crop: {
      ...crop,
      description: `${crop.description} ${translate("comparePdfCrops")}`,
      inputSchema: crop.inputSchema.extend({
        compareTo: crop.inputSchema.omit({ crop: true }).optional(),
      }),
      outputSchema: operationOutput(
        "get_render_preview_crop",
        cropResult.extend({ comparison: cropResult.optional() }),
      ),
    },
  };
  for (const { inputSchema } of Object.values(tools))
    compactMcpInputJsonSchema(inputSchema);
  if (!diagnostic) return tools;
  // Some definitions, including the guide, are shared across requests.
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => [
      name,
      {
        ...tool,
        inputSchema: withMcpInputErrors(tool.inputSchema, diagnostic),
      },
    ]),
  ) as typeof tools;
}
