import {
  rendererMcpToolPolicies,
  type RenderApiScope,
} from "@latex-renderer/contracts";
import { canRenderDraftPreview } from "@latex-renderer/database";
import type {
  localOperationAvailabilitySchema,
  RendererApiAuthoringTool,
  savedRevisionFileTools,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import type { z } from "zod";

export const localOperationScopes = {
  get_authoring_guide: null,
  get_renderer_capabilities: null,
  upload_source: "render:create",
  create_render_job: "render:create",
  render_project: "render:create",
  render_project_revision: "render:create",
  retry_render: "render:create",
  retry_svg_render: "render:create",
  create_project: "render:create",
  rename_project: "render:create",
  delete_project: "render:create",
  attach_project_revision: "render:create",
  protect_project_revision: "render:create",
  list_authoring_profiles: "render:create",
  check_packages: "render:create",
  search_packages: "render:create",
  check_fonts: "render:create",
  search_fonts: "render:create",
  check_document_requirements: "render:create",
  probe_document_requirements: "render:create",
  get_render_status: "render:read:own",
  download_render_artifacts: "render:read:own",
  download_source: "render:read:own",
  cancel_render: ["render:read:own", "render:create"],
  delete_render: ["render:read:own", "render:create"],
  get_render_diagnostics: "render:read:own",
  read_render_log: "render:read:own",
  get_render_manifest: "render:read:own",
  list_projects: "render:read:own",
  get_project: "render:read:own",
  get_project_revision_jobs: "render:read:own",
  get_project_revision_downloads: "render:project:read",
  list_project_revision_files: "render:project:read",
  get_project_revision_file: "render:project:read",
  get_project_revision_diff: "render:project:read",
  get_project_storage_usage: "render:project:read",
  plan_project_revision_cleanup: "render:project:read",
  apply_project_revision_cleanup: "render:project:delete",
  get_project_revision_cleanup_status: "render:project:read",
  get_project_document_state: "render:project:state:read",
  list_project_pdf_reviews: "render:project:state:read",
  update_project_document_conditions: "render:project:state:write",
  adopt_project_revision: "render:project:state:write",
  get_project_output_retention: "render:project:state:read",
  get_project_final_version: "render:project:state:read",
  update_project_output_retention: "render:project:state:write",
  update_project_final_version: "render:project:state:write",
  record_project_pdf_review: "render:project:state:write",
  get_project_draft: "render:draft:read",
  get_project_draft_file: "render:draft:read",
  open_project_draft: "render:draft:write",
  apply_project_changes: "render:draft:write",
  save_project_draft: "render:draft:write",
  render_project_draft: ["render:create", "render:draft:write"],
  get_render_quality_report: "render:pdf:inspect",
  request_render_quality_report: "render:pdf:inspect",
  get_render_preview_pages: "render:pdf:inspect",
  get_render_preview_crop: "render:pdf:inspect",
  get_render_preview_sheet: "render:pdf:inspect",
  locate_render_source: "render:pdf:inspect",
  compare_render_quality: "render:pdf:inspect",
} as const satisfies Record<
  RendererApiAuthoringTool | keyof typeof savedRevisionFileTools,
  RenderApiScope | readonly RenderApiScope[] | null
> &
  Record<string, RenderApiScope | readonly RenderApiScope[] | null>;

// Mode-specific entries use the same status schema as callable tools.
const availabilityScopes = {
  ...localOperationScopes,
  "search_fonts.registered": "render:fonts:read",
  "search_fonts.check": ["render:fonts:read", "render:project:read"],
} as const;

const storageOperations = new Set<keyof typeof availabilityScopes>([
  "search_fonts.registered",
  "search_fonts.check",
  "download_source",
  "get_project_revision_downloads",
  "list_project_revision_files",
  "get_project_revision_file",
  "get_project_revision_diff",
  "get_project_draft",
  "get_project_draft_file",
  "open_project_draft",
  "apply_project_changes",
  "save_project_draft",
  "render_project_draft",
  "get_render_diagnostics",
  "read_render_log",
  "get_render_quality_report",
  "request_render_quality_report",
  "get_render_preview_crop",
  "get_render_preview_sheet",
  "locate_render_source",
  "compare_render_quality",
]);

const localAlternatives: Record<string, (keyof typeof localOperationScopes)[]> =
  {
    create_source: ["upload_source"],
    begin_source_upload: ["upload_source"],
    upload_source_chunk: ["upload_source"],
    finalize_source_upload: ["upload_source"],
    import_source_attachment: ["upload_source"],
    update_source_file: ["upload_source"],
    delete_source_file: ["upload_source"],
    create_render: ["create_render_job"],
    get_render_artifacts: ["download_render_artifacts"],
    get_render_preview: ["download_render_artifacts"],
    get_render_preview_pages: ["download_render_artifacts"],
    get_render_diagnostics: ["download_render_artifacts"],
    read_render_log: ["download_render_artifacts"],
    update_project_file: [
      "open_project_draft",
      "apply_project_changes",
      "save_project_draft",
    ],
    delete_project_file: [
      "open_project_draft",
      "apply_project_changes",
      "save_project_draft",
    ],
  };

export function localOperationAvailability(
  keyScopes: readonly string[],
  hasStorage: boolean,
) {
  const report: z.infer<typeof localOperationAvailabilitySchema> = {};
  const allScopes = keyScopes.includes("admin:*");
  const draftPreview = canRenderDraftPreview({
    keyKind: "render",
    scopes: keyScopes,
  });
  for (const tool of Object.keys(
    availabilityScopes,
  ) as (keyof typeof availabilityScopes)[]) {
    const storageUnavailable = !hasStorage && storageOperations.has(tool);
    const scope = availabilityScopes[tool];
    const required =
      scope === null ? [] : typeof scope === "string" ? [scope] : scope;
    const previewRead =
      draftPreview &&
      (tool === "get_render_status" || tool === "download_render_artifacts");
    const missingScopes = previewRead
      ? []
      : required.filter(
          (grant) =>
            !keyScopes.includes(grant) &&
            (tool === "render_project_draft" || !allScopes),
        );
    if (missingScopes.length > 0) {
      report[tool] = {
        status: "missing_scope",
        missingScopes,
        alternative: { surface: storageUnavailable ? "web" : "api_key" },
      };
    } else if (storageUnavailable) {
      report[tool] = {
        status: "server_storage_unavailable",
        alternative: { surface: "web" },
      };
    } else {
      report[tool] = { status: "available" };
    }
  }
  for (const tool of Object.keys(rendererMcpToolPolicies))
    report[tool] ??= {
      status: "local_unsupported",
      alternative: { surface: "remote_mcp" },
    };
  for (const [tool, tools] of Object.entries(localAlternatives)) {
    const operation = report[tool];
    if (
      operation &&
      operation.status !== "available" &&
      tools.every((alternative) => report[alternative]?.status === "available")
    )
      operation.alternative = { surface: "local_mcp", tools };
  }
  return report;
}
