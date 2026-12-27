import { previewRelativePath } from "@latex-renderer/contracts";
import {
  previewResolutionOf,
  type ArtifactRow,
  type JobRow,
  type RendererDatabase,
} from "@latex-renderer/database";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import { jobQualityReport } from "./pdf-inspection.js";
import {
  previewPage,
  renderArtifactExpiry,
  renderJobManifest,
} from "./render-job-metadata.js";

type Reason =
  | "unsaved_draft"
  | "expired"
  | "not_requested"
  | "failed"
  | "not_kept"
  | "too_large"
  | "pending"
  | "canceled"
  | "skipped"
  | "timeout";

function missing(status?: string, code?: string | null): Reason {
  if (
    code &&
    [
      "OUTPUT_LIMIT",
      "PREVIEW_PIXEL_LIMIT",
      "PREVIEW_CONFIG_PIXEL_LIMIT",
      "PREVIEW_MEMORY_LIMIT",
      "PDF_INSPECTION_OUTPUT_LIMIT",
    ].includes(code)
  )
    return "too_large";
  switch (status) {
    case "queued":
    case "running":
      return "pending";
    case "rejected":
      return "failed";
    case "failed":
    case "timeout":
    case "canceled":
    case "skipped":
    case "not_requested":
      return status;
    default:
      return "not_kept";
  }
}

/** Build in the same transaction as the final check of the leased generations. */
export function jobArchiveManifest(
  database: RendererDatabase,
  job: JobRow,
  retentionHours: number,
  publicOrigin: string,
  evidence: Parameters<typeof renderJobManifest>[4],
  rows: readonly ArtifactRow[],
  source?: { size: number; sha256: string; expiresAt: string | null },
  sourceRequested = false,
) {
  const manifest = renderJobManifest(
    database,
    job,
    retentionHours,
    publicOrigin,
    evidence,
  );
  const now = Date.now();
  const expires = {
    output: renderArtifactExpiry(database, job, retentionHours),
    preview: renderArtifactExpiry(database, job, retentionHours, "preview"),
    log: renderArtifactExpiry(database, job, retentionHours, "log"),
  };
  const deadline = (type: string) =>
    type === "preview" || type === "log" ? expires[type] : expires.output;
  const paths = new Set(rows.map((row) => row.relative_path));
  const pdf = rows.find((row) => row.relative_path === "result.pdf");
  const checkpoint = database.outputStages.checkpoint(job.id);
  if (
    (checkpoint &&
      (checkpoint.source_id !== job.source_id ||
        checkpoint.source_sha256 !== job.source_sha256 ||
        checkpoint.entrypoint !== job.entrypoint ||
        checkpoint.project_revision_id !== job.project_revision_id)) ||
    paths.size !== rows.length ||
    paths.has("source.zip") ||
    paths.has("manifest.json") ||
    (source &&
      (source.sha256 !== job.source_sha256 ||
        source.size !== job.source_size)) ||
    (pdf && manifest.canonicalPdf && !manifest.canonicalPdf.downloadable)
  )
    throw new AppError(
      "ARTIFACT_NOT_AVAILABLE",
      "The Job files do not match",
      410,
    );
  const omitted = new Map<string, Reason>();
  function omit(path: string, reason: Reason) {
    if (!paths.has(path) && !omitted.has(path)) omitted.set(path, reason);
  }
  if (!source)
    omit("source.zip", sourceRequested ? "unsaved_draft" : "not_requested");
  const kept = new Set(database.artifacts.keptArtifactPaths(job.id));
  const deadlines: string[] = [];
  if (source?.expiresAt) deadlines.push(source.expiresAt);
  for (const row of rows)
    if (!kept.has(row.relative_path)) deadlines.push(deadline(row.type));
  const pages = new Set<number>();
  for (const row of database.artifacts.listRecorded(job.id, true)) {
    const page = previewPage(row.relative_path);
    if (page !== null) pages.add(page);
    omit(
      row.relative_path,
      !kept.has(row.relative_path) && Date.parse(deadline(row.type)) <= now
        ? "expired"
        : "not_kept",
    );
  }
  for (const stage of ["pdf", "svg"] as const) {
    const state = manifest.stages?.[stage];
    const requested = manifest.outputs.includes(stage);
    const reason = requested
      ? missing(state?.status ?? job.status, state?.errorCode ?? job.error_code)
      : "not_requested";
    const prefix = stage === "pdf" ? "" : "svg/";
    omit(stage === "pdf" ? "result.pdf" : "svg/manifest.json", reason);
    if (!requested) continue;
    // Cleanup removes diagnostic rows. Without a checkpoint, Job success
    // establishes PDF generation but says nothing about a separate SVG run.
    const succeeded = state
      ? state.status === "succeeded"
      : stage === "pdf" && job.status === "succeeded";
    for (const name of ["compile.log", "errors.json", "dependencies.json"]) {
      const expiry = name === "compile.log" ? expires.log : expires.output;
      omit(
        prefix + name,
        succeeded && Date.parse(expiry) <= now ? "expired" : reason,
      );
    }
  }
  const previewExpired = Date.parse(expires.preview) <= now;
  for (const request of database.previews.recordedRequests(job.id)) {
    const resolution = previewResolutionOf(request);
    if (!resolution && pages.has(request.page)) continue;
    omit(
      previewRelativePath(request.page, resolution),
      previewExpired ? "expired" : missing(request.status, request.error_code),
    );
  }
  const count = manifest.production?.pdfPageCount;
  if (pdf && count) {
    for (let page = 1; page <= count; page++) {
      if (!pages.has(page))
        omit(
          previewRelativePath(page),
          page > 1 ? "not_requested" : previewExpired ? "expired" : "not_kept",
        );
    }
  } else if (!pages.size)
    omit(
      "previews",
      omitted.get("result.pdf") ?? (previewExpired ? "expired" : "not_kept"),
    );

  const report = pdf ? jobQualityReport(database, pdf) : null;
  if (!report) {
    const inspection =
      pdf && database.pdfInspections.forArtifact(pdf, undefined, true);
    omit(
      "quality-report.json",
      inspection
        ? Date.parse(inspection.expires_at) <= now
          ? "expired"
          : missing(inspection.status, inspection.error_code)
        : (omitted.get("result.pdf") ?? "not_requested"),
    );
  } else deadlines.push(report.expiresAt);

  const bytes = Buffer.from(
    JSON.stringify({
      ...manifest,
      updatedAt: job.updated_at,
      files: [
        ...(source
          ? [{ path: "source.zip", size: source.size, sha256: source.sha256 }]
          : []),
        ...rows.map((row) => ({
          path: row.relative_path,
          size: row.size,
          sha256: row.sha256,
          generation: row.storage_generation ?? null,
          createdAt: row.created_at,
        })),
      ],
      omitted: Array.from(omitted, ([path, reason]) => ({
        path,
        reason,
        ...(reason === "unsaved_draft" && {
          recovery: {
            projectId: manifest.production?.projectId,
            requiredDraftVersion: manifest.production?.draftVersion,
            ifCurrent: {
              cli: [
                "n624-latex draft save <projectId> <requiredDraftVersion> <name>",
                "n624-latex projects source <projectId> <revisionId>",
              ],
              mcp: ["save_project_draft", "get_project_revision_downloads"],
            },
            otherwise: "use_original_files",
          },
        }),
      })),
      ...(report && { qualityReport: JSON.parse(report.json) as unknown }),
    }),
  );
  return {
    bytes,
    manifestSha256: sha256Hex(bytes),
    expiresAt: deadlines.sort()[0] ?? null,
  };
}
