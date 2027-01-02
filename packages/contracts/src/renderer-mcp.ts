import { z } from "zod";

// The scopes below are the individual grants used by the renderer.
// The direct connection also accepts its existing legacy "mcp" grant.
const legacyMcpScopes = [
  "mcp:render",
  "mcp:read",
  "mcp:cancel",
  "mcp:delete",
] as const;
export const prepareFontsScope = "mcp:fonts:prepare";
export const rendererMcpScopes = [
  ...legacyMcpScopes,
  prepareFontsScope,
] as const;
export type RendererMcpScope = (typeof rendererMcpScopes)[number];

// The legacy alias is frozen at the original direct permissions.
export function hasRemoteMcpScope(
  scopes: readonly string[],
  required: RendererMcpScope | "mcp",
): boolean {
  return (
    scopes.includes(required) ||
    (scopes.includes("mcp") &&
      legacyMcpScopes.some((scope) => scope === required))
  );
}

export const fontToolScopes = [
  "mcp:read",
  "mcp:render",
  prepareFontsScope,
] as const;
export function mayPrepareFonts(scopes: readonly string[]) {
  return fontToolScopes.every((scope) => hasRemoteMcpScope(scopes, scope));
}

export const publicMcpDefaultScopes = [
  "mcp:read",
  "mcp:render",
] as const satisfies readonly RendererMcpScope[];

export function hasMcpBase(scopes: readonly string[]): boolean {
  return publicMcpDefaultScopes.some((scope) => scopes.includes(scope));
}

export function optionalMcpScope(scope: string): boolean {
  return (
    scope === "mcp:cancel" ||
    scope === "mcp:delete" ||
    scope === prepareFontsScope
  );
}

// Only a new consent can offer more than the request. Read and render
// are never added. Explicit deletion-only requests still need a separate
// base grant, checked for the authenticated account during approval.
export function mcpConsentOptions(
  requested: readonly RendererMcpScope[],
  canDelete = hasMcpBase(requested),
  canPrepareFonts = false,
): RendererMcpScope[] {
  const options = new Set(requested);
  options.add("mcp:cancel");
  if (canDelete) options.add("mcp:delete");
  else options.delete("mcp:delete");
  if (canPrepareFonts) options.add(prepareFontsScope);
  else options.delete(prepareFontsScope);
  return [...options];
}

export function isRendererMcpScope(scope: string): scope is RendererMcpScope {
  return (rendererMcpScopes as readonly string[]).includes(scope);
}

/** An omitted scope starts initial consent with the public defaults. */
export function parsePublicMcpRequestedScopes(
  parameter: string | null,
): RendererMcpScope[] | null {
  if (parameter === null) return [...publicMcpDefaultScopes];
  // OAuth separates scope tokens with spaces. Reject an explicitly empty
  // request, control characters and the direct connection's legacy grant.
  if (!/^[!-~]+(?: +[!-~]+)*$/.test(parameter)) return null;
  const scopes = parameter.split(/ +/);
  return scopes.every(isRendererMcpScope) ? [...new Set(scopes)] : null;
}

/** Permissions must be present in every layer of a public connection. */
export function effectivePublicMcpScopes(
  tokenScopes: readonly string[],
  authorizationScopes: readonly string[],
  localGrantScopes: readonly string[],
  currentUserScopes: readonly string[],
): RendererMcpScope[] {
  return rendererMcpScopes.filter(
    (scope) =>
      tokenScopes.includes(scope) &&
      authorizationScopes.includes(scope) &&
      localGrantScopes.includes(scope) &&
      currentUserScopes.includes(scope),
  );
}

type RendererMcpToolPolicy = {
  // A profile lookup needs an authenticated connection without a specific scope.
  scope: RendererMcpScope | null;
  // Key and confirmation policies describe input-bound replay receipts.
  // A state check can help reconcile a lost reply but is not a receipt.
  replay:
    | "read"
    | "required_key"
    | "optional_key"
    | "confirmation"
    | "check_state"
    | "unknown_outcome";
};

export const rendererMcpToolPolicies = {
  adopt_project_revision: {
    scope: "mcp:render",
    replay: "check_state",
  },
  apply_project_changes: {
    scope: "mcp:render",
    replay: "required_key",
  },
  apply_project_revision_cleanup: {
    scope: "mcp:delete",
    replay: "confirmation",
  },
  attach_project_revision: {
    scope: "mcp:render",
    replay: "check_state",
  },
  begin_source_upload: {
    scope: "mcp:render",
    replay: "unknown_outcome",
  },
  cancel_render: {
    scope: "mcp:cancel",
    replay: "check_state",
  },
  check_document_requirements: {
    scope: "mcp:read",
    replay: "read",
  },
  check_fonts: {
    scope: "mcp:read",
    replay: "read",
  },
  check_packages: {
    scope: "mcp:read",
    replay: "read",
  },
  compare_render_quality: {
    scope: "mcp:read",
    replay: "read",
  },
  create_project: {
    scope: "mcp:render",
    replay: "optional_key",
  },
  create_render: {
    scope: "mcp:render",
    replay: "optional_key",
  },
  create_source: {
    scope: "mcp:render",
    replay: "unknown_outcome",
  },
  create_source_ref: {
    scope: "mcp:render",
    replay: "unknown_outcome",
  },
  delete_project: {
    scope: "mcp:delete",
    replay: "check_state",
  },
  delete_project_file: {
    scope: "mcp:render",
    replay: "unknown_outcome",
  },
  delete_render: {
    scope: "mcp:delete",
    replay: "check_state",
  },
  delete_source_file: {
    scope: "mcp:render",
    replay: "unknown_outcome",
  },
  finalize_source_upload: {
    scope: "mcp:render",
    replay: "check_state",
  },
  get_attached_pdf_inspection: {
    scope: "mcp:read",
    replay: "check_state",
  },
  get_authoring_guide: {
    scope: "mcp:read",
    replay: "read",
  },
  get_profile: {
    scope: null,
    replay: "read",
  },
  get_project: {
    scope: "mcp:read",
    replay: "read",
  },
  get_project_document_state: {
    scope: "mcp:read",
    replay: "read",
  },
  get_project_draft: {
    scope: "mcp:read",
    replay: "read",
  },
  get_project_draft_file: {
    scope: "mcp:read",
    replay: "read",
  },
  get_project_output_retention: {
    scope: "mcp:read",
    replay: "read",
  },
  get_project_final_version: {
    scope: "mcp:read",
    replay: "read",
  },
  get_project_revision_diff: {
    scope: "mcp:read",
    replay: "read",
  },
  get_project_revision_downloads: {
    scope: "mcp:read",
    replay: "read",
  },
  get_project_revision_file: {
    scope: "mcp:read",
    replay: "read",
  },
  get_project_revision_jobs: {
    scope: "mcp:read",
    replay: "read",
  },
  get_project_revision_cleanup_status: {
    scope: "mcp:read",
    replay: "read",
  },
  get_project_storage_usage: {
    scope: "mcp:read",
    replay: "read",
  },
  get_render_artifacts: {
    scope: "mcp:read",
    replay: "read",
  },
  get_render_diagnostics: {
    scope: "mcp:read",
    replay: "read",
  },
  get_render_manifest: {
    scope: "mcp:read",
    replay: "read",
  },
  get_render_preview: {
    scope: "mcp:read",
    replay: "check_state",
  },
  get_render_preview_crop: {
    scope: "mcp:read",
    replay: "check_state",
  },
  get_render_preview_pages: {
    scope: "mcp:read",
    replay: "check_state",
  },
  get_render_preview_sheet: {
    scope: "mcp:read",
    replay: "check_state",
  },
  get_render_quality_report: {
    scope: "mcp:read",
    replay: "read",
  },
  get_render_status: {
    scope: "mcp:read",
    replay: "read",
  },
  get_renderer_capabilities: {
    scope: "mcp:read",
    replay: "read",
  },
  get_source_attachment_status: {
    scope: "mcp:render",
    replay: "read",
  },
  get_source_upload_status: {
    scope: "mcp:render",
    replay: "read",
  },
  import_source_attachment: {
    scope: "mcp:render",
    replay: "required_key",
  },
  list_authoring_profiles: {
    scope: "mcp:read",
    replay: "read",
  },
  list_project_pdf_reviews: {
    scope: "mcp:read",
    replay: "read",
  },
  list_project_revision_files: {
    scope: "mcp:read",
    replay: "read",
  },
  list_projects: {
    scope: "mcp:read",
    replay: "read",
  },
  locate_render_source: {
    scope: "mcp:read",
    replay: "check_state",
  },
  open_project_draft: {
    scope: "mcp:render",
    replay: "check_state",
  },
  plan_project_revision_cleanup: {
    scope: "mcp:read",
    replay: "read",
  },
  probe_document_requirements: {
    scope: "mcp:render",
    replay: "unknown_outcome",
  },
  protect_project_revision: {
    scope: "mcp:render",
    replay: "check_state",
  },
  read_render_log: {
    scope: "mcp:read",
    replay: "read",
  },
  record_project_pdf_review: {
    scope: "mcp:render",
    replay: "unknown_outcome",
  },
  rename_project: {
    scope: "mcp:render",
    replay: "check_state",
  },
  render_project_draft: {
    scope: "mcp:render",
    replay: "optional_key",
  },
  render_project_revision: {
    scope: "mcp:render",
    replay: "optional_key",
  },
  request_attached_pdf_inspection: {
    scope: "mcp:render",
    replay: "required_key",
  },
  request_render_quality_report: {
    scope: "mcp:read",
    replay: "check_state",
  },
  retry_render: {
    scope: "mcp:render",
    replay: "optional_key",
  },
  retry_svg_render: {
    scope: "mcp:render",
    replay: "required_key",
  },
  save_project_draft: {
    scope: "mcp:render",
    replay: "optional_key",
  },
  search_fonts: {
    scope: "mcp:read",
    replay: "read",
  },
  search_packages: {
    scope: "mcp:read",
    replay: "read",
  },
  update_project_document_conditions: {
    scope: "mcp:render",
    replay: "check_state",
  },
  update_project_output_retention: {
    scope: "mcp:delete",
    replay: "check_state",
  },
  update_project_final_version: {
    scope: "mcp:delete",
    replay: "check_state",
  },
  update_project_file: {
    scope: "mcp:render",
    replay: "unknown_outcome",
  },
  update_source_file: {
    scope: "mcp:render",
    replay: "unknown_outcome",
  },
  upload_source_chunk: {
    scope: "mcp:render",
    replay: "check_state",
  },
  verify_attachment_delivery_origin: {
    scope: "mcp:read",
    replay: "read",
  },
} as const satisfies Record<string, RendererMcpToolPolicy>;

export type RendererMcpTool = keyof typeof rendererMcpToolPolicies;

export function mayUseRendererTool(
  name: string,
  scopes: readonly string[],
): boolean {
  if (!Object.hasOwn(rendererMcpToolPolicies, name)) return false;
  const scope = rendererMcpToolPolicies[name as RendererMcpTool].scope;
  return scope === null || hasRemoteMcpScope(scopes, scope);
}

export const localMcpCapabilitiesPreference = "renderer-mcp-capabilities";
export const localMcpOperationAvailabilityPreference = "operation-availability";
export const localMcpPreviewLimitsPreference =
  "operation-availability, preview-limits";
export const localMcpRenderManifestPreference = "render-manifest-evidence";
export const localMcpManifestResourcesPreference = "render-manifest-resources";
export const localMcpPdfDetailsPreference = "render-production-v3";
export const localMcpPdfAvailabilityPreference = "render-production-v5";
export const localMcpPdfCheckPreference = "render-production-v4";
export const localMcpFontEvidencePreference = "render-production-v2";
export const localMcpProductionPreference = "render-production-v1";
export const localMcpManifestStageDatesPreference =
  "render-manifest-stage-dates";
export const focusedDiagnosticsPreference = "diagnostics-v2";
export const fontDiagnosticsPreference = "diagnostics-fonts";
export const localMcpDiagnosticsLogDigestPreference = "diagnostics-log-digest";
export const localMcpSplitPdfComparisonPreference = "split-pdf-comparison";
export const localMcpPdfComparisonDatesPreference =
  "compare-pdf-execution-dates";
export const localMcpDocumentRequirementsPreference =
  "document-requirements-evidence";
export const localMcpExternalProcessingPreference =
  "document-requirements-external-processing";
export const localMcpCleanupRetentionPreference = "revision-cleanup-retention";
export {
  storageDiagnosticsPreference,
  storageLimitsPreference,
} from "./storage-diagnostics.js";
export const maxPreviewPagesPerRequest = 8;
export const maxPreviewSheetPages = 4;
export const maxLocalPreviewDownloadPages = 100;
export const maxInspectionImageBytes = 40_000;
export const maxRenderLogWindowBytes = 8_192;

export const staleExportDescriptor = {
  code: "EXPORT_DESCRIPTOR_STALE",
  message:
    "Export evidence changed or expired. Call get_project_revision_downloads again.",
} as const;

export const staleJobArchiveDescriptor = {
  code: "JOB_ARCHIVE_STALE",
  message: "Job files changed. Call get_render_artifacts again.",
  renewWith: "get_render_artifacts",
} as const;

export const rendererMcpResourceUris = {
  "remote-mcp-guide": "latex-renderer://remote-mcp/guide",
  "rendered-pdf": "latex-renderer://jobs/{jobId}/output.pdf",
  "render-manifest": "latex-renderer://jobs/{jobId}/manifest/{pdfSha256}",
  "saved-revision-manifest":
    "latex-renderer://jobs/{jobId}/manifest/{pdfSha256}/{manifestSha256}",
  "compile-log": "latex-renderer://jobs/{jobId}/build.log",
  "render-preview": "latex-renderer://jobs/{jobId}/preview/{page}",
  "render-metadata-artifact": "latex-renderer://jobs/{jobId}/artifact/{name}",
  "job-archive": "latex-renderer://jobs/{jobId}/archive/{sha256}",
  "source-archive": "latex-renderer://sources/{sourceId}/archive/{sha256}",
  "source-file": "latex-renderer://sources/{sourceId}/file/{sha256}{?path}",
} as const;

export const retentionSchema = z.strictObject({
  deadline: z.string().nullable(),
  state: z.enum(["timed", "none", "unknown"]),
  origin: z.enum(["host", "user", "project", "unknown"]),
  reasons: z.array(
    z.enum([
      "host",
      "user",
      "project",
      "final",
      "hold",
      "job",
      "revision",
      "download",
      "unknown",
    ]),
  ),
});
export type Retention = z.infer<typeof retentionSchema>;

export const sourceDownloadIdSchema = z.string().regex(/^source_[a-f0-9]{32}$/);
export const sourceDownloadPathSchema = z.string().min(1).max(2_560);
export const sourceDownloadTargetSchema = z.strictObject({
  sourceId: sourceDownloadIdSchema,
  path: sourceDownloadPathSchema.optional(),
});
export type SourceDownloadTarget = z.infer<typeof sourceDownloadTargetSchema>;
/** expiresAt is null while a ready Source has no fixed deadline, or when it is not ready. */
export const sourceDownloadSummarySchema = z.object({
  id: sourceDownloadIdSchema,
  availability: z.enum([
    "ready",
    "not_ready",
    "expired",
    "deleted",
    "not_eligible",
    "unavailable",
  ]),
  size: z.int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  retentionReason: z.enum(["project", "job"]).optional(),
  matchedPath: z.string().optional(),
  retention: retentionSchema.optional(),
});
export const sourceDownloadPageSchema = z.object({
  items: z.array(sourceDownloadSummarySchema),
  skippedFileNameCount: z.int().min(0).max(200).optional(),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
});
export const sourceDownloadDetailSchema = sourceDownloadSummarySchema.extend({
  paths: z.array(z.string()),
  nextOffset: z.int().positive().nullable(),
});
export type SourceDownloadPage = z.infer<typeof sourceDownloadPageSchema>;
export type SourceDownloadDetail = z.infer<typeof sourceDownloadDetailSchema>;

export const authoringTopics = [
  "overview",
  "remote",
  "local",
  "planning",
  "layout",
  "troubleshooting",
  "quality",
  "diagnostics",
  "security",
  "templates",
  "japanese-math",
  "japanese-report",
  "tikz-figure",
  "accessibility",
  "japanese-tagged",
  "japanese-tagged-semantics",
] as const;
export type AuthoringTopic = (typeof authoringTopics)[number];
