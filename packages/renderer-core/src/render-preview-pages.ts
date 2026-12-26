import {
  maxPreviewPagesPerRequest,
  previewRelativePath,
  type PreviewResolution,
} from "@latex-renderer/contracts";
import type { JobRow, RendererDatabase } from "@latex-renderer/database";
import { AppError, nowIso } from "@latex-renderer/shared";
import { requireMatchingJobPdf } from "./pdf-inspection.js";
import { resourceUri } from "./render-job-metadata.js";

export function requestRenderPreviewPages(
  database: RendererDatabase,
  job: JobRow,
  pdfSha256: string,
  requested: number[],
  retentionHours: number,
  inlineResourceLimit?: number,
  resolution?: PreviewResolution,
) {
  if (
    requested.length < 1 ||
    requested.length > maxPreviewPagesPerRequest ||
    new Set(requested).size !== requested.length ||
    requested.some(
      (page) => !Number.isSafeInteger(page) || page < 1 || page > 100,
    )
  )
    throw new AppError(
      "PREVIEW_PAGE_INVALID",
      "Select 1 to 8 distinct PDF pages",
      400,
    );
  const jobId = job.id;
  const policy = { retentionHours };
  return database.transaction(() => {
    const target = {
      jobId,
      projectRevisionId: job.project_revision_id,
      pdfSha256,
      // Only callers which asked for a size receive the additional fields.
      ...(resolution && { resolution }),
    };
    const expired = database.previews.expiration(jobId, policy);
    if (expired)
      return {
        ...target,
        pageCount: null,
        pages: requested.map((page) => ({
          page,
          state: "expired" as const,
          sha256: null,
          resourceUri: null,
          errorCode: expired.code,
          retryable: false,
        })),
      };
    const pdf = requireMatchingJobPdf(
      database,
      jobId,
      pdfSha256,
      retentionHours,
    );
    const document = database.previews.document(jobId);
    const available = database.artifacts.listDownloadable(jobId, policy);
    const variants = resolution
      ? database.previews.variants(jobId, policy)
      : [];
    const pages = requested.map((page) => {
      const path = previewRelativePath(page, resolution);
      const variant = variants.find(
        ({ artifact }) => artifact.relative_path === path,
      );
      const ready = resolution
        ? variant?.artifact
        : available.find((artifact) => artifact.relative_path === path);
      if (ready)
        return {
          page,
          state: "ready" as const,
          sha256: ready.sha256,
          resourceUri:
            inlineResourceLimit !== undefined &&
            ready.size <= inlineResourceLimit
              ? resourceUri(jobId, ready.relative_path)
              : null,
          errorCode: null,
          retryable: false,
          ...(variant && {
            pixelWidth: variant.pixelWidth,
            pixelHeight: variant.pixelHeight,
            size: ready.size,
          }),
        };
      try {
        database.previews.request(jobId, page, nowIso(), policy, resolution);
        return {
          page,
          state: "pending" as const,
          sha256: null,
          resourceUri: null,
          errorCode: null,
          retryable: true,
        };
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        const busy = error.code === "PREVIEW_QUEUE_FULL";
        return {
          page,
          state: busy
            ? ("busy" as const)
            : error.code === "PREVIEW_FAILED"
              ? ("failed" as const)
              : error.code === "PREVIEW_EXPIRED"
                ? ("expired" as const)
                : ("unavailable" as const),
          sha256: null,
          resourceUri: null,
          errorCode:
            typeof error.details?.previewErrorCode === "string"
              ? error.details.previewErrorCode
              : error.code,
          retryable: busy || error.details?.retryable === true,
        };
      }
    });
    return {
      ...target,
      pageCount:
        document?.pdf_sha256 === pdf.sha256 ? document.page_count : null,
      pages,
    };
  });
}
