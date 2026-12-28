import { claimGenerationSql } from "../maintenance.js";
import type { DatabaseSync } from "node:sqlite";
import {
  previewRelativePath,
  previewPageSizesSchema,
  plannedPreviewSize,
  previewLimitViolation,
  type PreviewResolutionLimits,
  type PreviewSize,
  previewResolutionQuery,
  type PreviewRecovery,
  type PreviewResolution,
  type PreviewResolutionMode,
  type PreviewVariant,
} from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import { ArtifactsRepository, type ArtifactRow } from "./artifacts.js";
import {
  artifactAvailabilityCutoff,
  artifactHoursForJob,
  type ArtifactAvailability,
} from "../artifact-availability.js";
import { DraftsRepository } from "./drafts.js";
import { SettingsRepository } from "./settings.js";
import { JobsRepository } from "./jobs.js";
import { previewQueueSql } from "../preview-queue.js";
import { OutputStagesRepository } from "./output-stages.js";

const previewLeaseMs = 120_000;

export interface PreviewDocument {
  job_id: string;
  pdf_artifact_id: string;
  pdf_sha256: string;
  page_count: number;
  page_sizes_json?: string | null;
  runtime_image: string;
  created_at: string;
}
export interface PreviewRequest {
  sequence: number;
  job_id: string;
  page: number;
  /** Both are null for a default 150 DPI page. */
  resolution_mode: PreviewResolutionMode | null;
  resolution_value: number | null;
  status: "queued" | "running" | "succeeded" | "failed";
  attempt: number;
  reserved_bytes: number;
  lockdown_generation: string;
  lease_owner: string | null;
  lease_expires_at: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
}

export interface PreviewVariantRow {
  page: number;
  resolution: PreviewResolution;
  pixelWidth: number;
  pixelHeight: number;
  artifact: ArtifactRow;
}

export function previewResolutionOf(
  request: Pick<PreviewRequest, "resolution_mode" | "resolution_value">,
): PreviewResolution | undefined {
  return request.resolution_mode === null || request.resolution_value === null
    ? undefined
    : { mode: request.resolution_mode, value: request.resolution_value };
}

function queueTable(request: Pick<PreviewRequest, "resolution_mode">) {
  return request.resolution_mode === null
    ? "job_preview_requests"
    : "job_preview_variants";
}

// Requests for other sizes leave room in the shared queue for default pages.
const maxQueued = { total: 32, owned: 8 };
const maxQueuedVariants = { total: 24, owned: 6 };
const failedVariantRetentionMs = 60 * 60 * 1000;

const permanentPreviewFailures = new Set([
  "ARTIFACT_NOT_FOUND",
  "PDF_CHECKSUM_MISMATCH",
  "OUTPUT_LIMIT",
  "PREVIEW_PIXEL_LIMIT",
  "PREVIEW_MEMORY_LIMIT",
  "PREVIEW_RESOLUTION_UNSUPPORTED",
  "PREVIEW_RESOLUTION_MISMATCH",
]);
const publicPreviewFailures = new Set([
  ...permanentPreviewFailures,
  "PREVIEW_RESOLUTION_INVALID",
  "INSUFFICIENT_STORAGE",
  "USER_STORAGE_QUOTA_EXCEEDED",
  "PREVIEW_INTERRUPTED",
  "PREVIEW_CONVERSION_FAILED",
  "PREVIEW_CONVERSION_TIMEOUT",
  "PREVIEW_RUNTIME_AFFECTED",
  "PREVIEW_RUNTIME_UNVERIFIED",
]);

function previewFailureDetails(row: PreviewRequest) {
  // A tighter setting can be relaxed later. Keep the public pixel error
  // and the usual retry delay and attempt cap for those refusals.
  const configured = row.error_code === "PREVIEW_CONFIG_PIXEL_LIMIT";
  const previewErrorCode = configured
    ? "PREVIEW_PIXEL_LIMIT"
    : row.error_code !== null && publicPreviewFailures.has(row.error_code)
      ? row.error_code
      : "PREVIEW_FAILED";
  const retryable =
    row.attempt < 3 &&
    (configured || !permanentPreviewFailures.has(previewErrorCode));
  return { previewErrorCode, retryable };
}

/** A failed page can be requested again after this delay, within its attempts. */
const previewRetryDelayMs = 60_000;

export function previewFailure(
  row: PreviewRequest,
  timestamp: string,
): AppError {
  const failure = previewFailureDetails(row);
  const waitMs =
    Date.parse(row.updated_at) + previewRetryDelayMs - Date.parse(timestamp);
  const details = {
    ...failure,
    ...(failure.retryable && waitMs > 0
      ? { retryAfterSeconds: Math.ceil(waitMs / 1000) }
      : {}),
  };
  let message =
    "Preview could not be generated. The original PDF is still available.";
  if (details.previewErrorCode === "PREVIEW_RUNTIME_AFFECTED")
    message =
      "The preview Runtime is affected by a security advisory and no verified replacement is available. The original PDF is still available.";
  else if (details.previewErrorCode === "PREVIEW_RUNTIME_UNVERIFIED")
    message =
      "The preview Runtime could not be verified against signed security advisories. The original PDF is still available.";
  else if (
    details.previewErrorCode === "INSUFFICIENT_STORAGE" ||
    details.previewErrorCode === "USER_STORAGE_QUOTA_EXCEEDED"
  )
    message =
      "Preview could not be generated because storage is insufficient. The original PDF is still available.";
  else if (row.resolution_mode !== null)
    message = variantFailureMessages[details.previewErrorCode] ?? message;
  return new AppError("PREVIEW_FAILED", message, 409, details);
}

const variantFailureMessages: Partial<Record<string, string>> = {
  OUTPUT_LIMIT:
    "The PNG at the requested size exceeds the file size limit. Request a smaller size.",
  PREVIEW_RESOLUTION_INVALID:
    "Set at most one of dpi, longEdgePx, widthPx and heightPx, as an integer within its range",
  PREVIEW_PIXEL_LIMIT:
    "The requested size exceeds the pixel limit for this PDF page. Request a smaller size.",
  PREVIEW_MEMORY_LIMIT:
    "The PNG at the requested size exceeds the conversion memory limit. Request a smaller size.",
  PREVIEW_CONVERSION_TIMEOUT:
    "The PNG conversion exceeded its time limit. Request a smaller size or try again later.",
  PREVIEW_RESOLUTION_UNSUPPORTED:
    "The Runtime of this PDF does not support the requested PNG size. The default preview is still available.",
  PREVIEW_RESOLUTION_MISMATCH:
    "The generated PNG did not match the requested size and was discarded.",
};

/** All mutating methods run inside the caller's short management transaction.
 * No PDF conversion, filesystem work or waiting is allowed in that transaction. */
export class PreviewsRepository {
  constructor(private readonly db: DatabaseSync) {}

  document(jobId: string): PreviewDocument | undefined {
    return this.db
      .prepare("SELECT * FROM job_preview_documents WHERE job_id=?")
      .get(jobId) as PreviewDocument | undefined;
  }
  pageSizes(document: PreviewDocument) {
    if (!document.page_sizes_json) return undefined;
    const sizes = previewPageSizesSchema.safeParse(
      JSON.parse(document.page_sizes_json),
    );
    return sizes.success && sizes.data.length === document.page_count
      ? sizes.data
      : undefined;
  }
  register(document: PreviewDocument): void {
    this.db
      .prepare(
        `INSERT INTO job_preview_documents(job_id,pdf_artifact_id,pdf_sha256,page_count,runtime_image,created_at,page_sizes_json)
      VALUES (?,?,?,?,?,?,?)`,
      )
      .run(
        document.job_id,
        document.pdf_artifact_id,
        document.pdf_sha256,
        document.page_count,
        document.runtime_image,
        document.created_at,
        document.page_sizes_json ?? null,
      );
  }
  get(
    jobId: string,
    page: number,
    resolution?: PreviewResolution,
  ): PreviewRequest | undefined {
    return (
      resolution === undefined
        ? this.db
            .prepare(
              "SELECT *,NULL AS resolution_mode,NULL AS resolution_value FROM job_preview_requests WHERE job_id=? AND page=?",
            )
            .get(jobId, page)
        : this.db
            .prepare(
              "SELECT * FROM job_preview_variants WHERE job_id=? AND page=? AND resolution_mode=? AND resolution_value=?",
            )
            .get(jobId, page, resolution.mode, resolution.value)
    ) as PreviewRequest | undefined;
  }
  /** Requests without an artifact still explain missing pages in a Job ZIP. */
  recordedRequests(jobId: string) {
    return this.db
      .prepare(
        `
      SELECT page,NULL AS resolution_mode,NULL AS resolution_value,status,error_code
      FROM job_preview_requests WHERE job_id=?
      UNION ALL
      SELECT page,resolution_mode,resolution_value,status,error_code
      FROM job_preview_variants WHERE job_id=?
      ORDER BY page,resolution_mode,resolution_value
    `,
      )
      .all(jobId, jobId) as unknown as Pick<
      PreviewRequest,
      "page" | "resolution_mode" | "resolution_value" | "status" | "error_code"
    >[];
  }
  /** Published pages with another size than the default 150 DPI. */
  variants(
    jobId: string,
    policy: ArtifactAvailability = {},
  ): PreviewVariantRow[] {
    const artifacts = new ArtifactsRepository(this.db).listPreviewVariants(
      jobId,
      policy,
    );
    if (artifacts.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT page,resolution_mode,resolution_value,pixel_width,pixel_height FROM job_preview_variants
         WHERE job_id=? AND status='succeeded' AND pixel_width IS NOT NULL AND pixel_height IS NOT NULL
         ORDER BY page,resolution_mode,resolution_value`,
      )
      .all(jobId) as unknown as {
      page: number;
      resolution_mode: PreviewResolutionMode;
      resolution_value: number;
      pixel_width: number;
      pixel_height: number;
    }[];
    return rows.flatMap((row) => {
      const resolution = {
        mode: row.resolution_mode,
        value: row.resolution_value,
      };
      const path = previewRelativePath(row.page, resolution);
      const artifact = artifacts.find((item) => item.relative_path === path);
      return artifact === undefined
        ? []
        : [
            {
              page: row.page,
              resolution,
              pixelWidth: row.pixel_width,
              pixelHeight: row.pixel_height,
              artifact,
            },
          ];
    });
  }
  /** `variants()` as shown in Job details. `jobUrl` ends before "/previews". */
  variantDetails(
    jobId: string,
    policy: ArtifactAvailability,
    jobUrl: string,
  ): PreviewVariant[] {
    return this.variants(jobId, policy).map(({ artifact, ...variant }) => ({
      ...variant,
      relativePath: artifact.relative_path,
      size: artifact.size,
      sha256: artifact.sha256,
      createdAt: artifact.created_at,
      downloadUrl: `${jobUrl}/previews/page-${variant.page}.png${previewResolutionQuery(variant.resolution)}`,
    }));
  }
  verifiedPdf(
    jobId: string,
    policy: ArtifactAvailability = {},
  ): ArtifactRow | undefined {
    const document = this.document(jobId);
    return document && !this.expiration(jobId, policy)
      ? this.matchingPdf(document, policy)
      : undefined;
  }
  private matchingPdf(
    document: PreviewDocument,
    policy: ArtifactAvailability,
  ): ArtifactRow | undefined {
    const pdf = new ArtifactsRepository(this.db).getDownloadable(
      document.job_id,
      "result.pdf",
      policy,
    );
    return pdf?.id === document.pdf_artifact_id &&
      pdf.sha256 === document.pdf_sha256
      ? pdf
      : undefined;
  }
  resultMetadata(
    jobId: string,
    policy: ArtifactAvailability,
  ): {
    document?: PreviewDocument;
    recovery?: PreviewRecovery;
    previewExpired?: true;
  } {
    const document = this.document(jobId);
    if (!document || !this.matchingPdf(document, policy)) return {};
    if (this.expiration(jobId, policy))
      return { document, previewExpired: true };

    // Regular renders generate page 1 eagerly. Draft previews are on demand.
    const artifacts = new ArtifactsRepository(this.db);
    if (
      new DraftsRepository(this.db).isPreviewJob(jobId) ||
      ["1", "01", "001"].some(
        (page) =>
          artifacts.getDownloadable(jobId, `previews/page-${page}.png`, policy)
            ?.type === "preview",
      )
    )
      return { document };

    const request = this.get(jobId, 1);
    if (request === undefined)
      return {
        document,
        recovery: {
          page: 1,
          state: "missing",
          errorCode: null,
          retryable: true,
        },
      };
    if (request.status !== "failed") return { document };
    const { previewErrorCode, retryable } = previewFailureDetails(request);
    return {
      document,
      recovery: {
        page: 1,
        state: "failed",
        errorCode: previewErrorCode,
        retryable,
      },
    };
  }
  /** Call after authorizing access to the Job. */
  expiration(
    jobId: string,
    policy: ArtifactAvailability,
  ): AppError | undefined {
    const job = new JobsRepository(this.db).get(jobId);
    if (
      !job ||
      job.status === "deleting" ||
      job.status === "deleted" ||
      new OutputStagesRepository(this.db).retentionStart(
        jobId,
        job.completed_at ?? job.updated_at,
      ) >
        artifactAvailabilityCutoff({
          ...policy,
          retentionHours: artifactHoursForJob(
            job,
            policy.retentionHours,
            "preview",
          ),
        }) ||
      !new ArtifactsRepository(this.db).hasPublishedPdf(jobId)
    )
      return undefined;
    return new AppError(
      "PREVIEW_EXPIRED",
      "Previews are no longer available for this PDF",
      410,
      { retryable: false },
    );
  }
  /** Stored previews remain readable. Validate each new conversion against
   * the same settings at admission, conversion and publication. */
  checkVariant(
    resolution: PreviewResolution,
    size?: PreviewSize,
  ): PreviewResolutionLimits {
    const limits = new SettingsRepository(this.db).previewLimits();
    const violation = previewLimitViolation(resolution, size, limits);
    if (violation)
      throw new AppError(violation.code, violation.message, 400, {
        previewLimits: limits,
      });
    return limits;
  }
  request(
    jobId: string,
    page: number,
    timestamp: string,
    policy: ArtifactAvailability = {},
    resolution?: PreviewResolution,
  ): void {
    const document = this.document(jobId),
      pdf = this.verifiedPdf(jobId, policy);
    if (!document || !pdf)
      throw (
        this.expiration(jobId, policy) ??
        new AppError("ARTIFACT_NOT_FOUND", "Artifact does not exist", 404)
      );
    if (!Number.isSafeInteger(page) || page < 1 || page > document.page_count)
      throw new AppError(
        "PREVIEW_PAGE_INVALID",
        "Preview page is outside the PDF",
        404,
      );
    const prior = this.get(jobId, page, resolution);
    // Polling existing work does not admit another conversion.
    if (prior && prior.status !== "failed") return;
    const points = resolution && this.pageSizes(document)?.[page - 1];
    const limits =
      resolution &&
      this.checkVariant(
        resolution,
        points ? plannedPreviewSize(points, resolution) : undefined,
      );
    if (prior) {
      const failure = previewFailure(prior, timestamp);
      if (
        failure.details?.retryable !== true ||
        Date.parse(timestamp) - Date.parse(prior.updated_at) <
          previewRetryDelayMs
      )
        throw failure;
    }
    const queued = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN j.user_id=(SELECT user_id FROM jobs WHERE id=:jobId) THEN 1 ELSE 0 END),0) AS owned,
      COUNT(p.resolution_mode) AS variants,
      COALESCE(SUM(CASE WHEN p.resolution_mode IS NOT NULL
        AND j.user_id=(SELECT user_id FROM jobs WHERE id=:jobId) THEN 1 ELSE 0 END),0) AS ownedVariants
      FROM ${previewQueueSql} p JOIN jobs j ON j.id=p.job_id WHERE p.status IN ('queued','running')`,
      )
      .get({ jobId }) as {
      total: number;
      owned: number;
      variants: number;
      ownedVariants: number;
    };
    if (
      queued.total >= maxQueued.total ||
      queued.owned >= maxQueued.owned ||
      (resolution !== undefined &&
        (queued.variants >= maxQueuedVariants.total ||
          queued.ownedVariants >= maxQueuedVariants.owned))
    )
      throw new AppError("PREVIEW_QUEUE_FULL", "Preview queue is full", 503, {
        retryAfterSeconds: 2,
      });
    if (resolution !== undefined && limits) {
      if (!prior) this.assertVariantCapacity(jobId, page, timestamp, limits);
      this.db
        .prepare(
          `INSERT INTO job_preview_variants(job_id,page,resolution_mode,resolution_value,status,created_at,updated_at)
           VALUES (?,?,?,?,'queued',?,?)
           ON CONFLICT(job_id,page,resolution_mode,resolution_value)
           DO UPDATE SET status='queued',error_code=NULL,updated_at=excluded.updated_at`,
        )
        .run(
          jobId,
          page,
          resolution.mode,
          resolution.value,
          timestamp,
          timestamp,
        );
      return;
    }
    this.db
      .prepare(
        `INSERT INTO job_preview_requests(job_id,page,status,created_at,updated_at) VALUES (?,?,'queued',?,?)
      ON CONFLICT(job_id,page) DO UPDATE SET status='queued',error_code=NULL,updated_at=excluded.updated_at`,
      )
      .run(jobId, page, timestamp, timestamp);
  }
  /** Bounds rows as well as files. Old failures give way to new requests;
   * published files are never removed to make room. */
  private assertVariantCapacity(
    jobId: string,
    page: number,
    timestamp: string,
    limits: PreviewResolutionLimits,
  ) {
    const full = () => {
      const count = this.db
        .prepare(
          "SELECT COUNT(*) AS job,COALESCE(SUM(page=?),0) AS page FROM job_preview_variants WHERE job_id=?",
        )
        .get(page, jobId) as { job: number; page: number };
      return (
        count.job >= limits.maxVariantsPerJob ||
        count.page >= limits.maxVariantsPerPage
      );
    };
    if (!full()) return;
    this.db
      .prepare(
        "DELETE FROM job_preview_variants WHERE job_id=? AND status='failed' AND updated_at<?",
      )
      .run(
        jobId,
        new Date(
          Date.parse(timestamp) - failedVariantRetentionMs,
        ).toISOString(),
      );
    if (full())
      throw new AppError(
        "PREVIEW_VARIANT_LIMIT",
        "This render has reached the maximum number of PNG sizes, including attempts that failed in the last hour. Use an existing size or try again later.",
        409,
      );
  }
  hasQueuedBetween(after: string, through: string): boolean {
    // A retry keeps its original creation time but updates its queue time.
    return (
      this.db
        .prepare(
          `SELECT 1 FROM ${previewQueueSql} WHERE status='queued' AND attempt<3
           AND updated_at>? AND updated_at<=? LIMIT 1`,
        )
        .get(after, through) !== undefined
    );
  }
  claim(workerId: string, timestamp: string): PreviewRequest | undefined {
    // Expired work still blocks new I/O until the daemon has been checked by
    // recovery. A lease timeout is not evidence that its container has exited.
    if (this.busy()) return undefined;
    const next = this.db
      .prepare(
        `SELECT * FROM ${previewQueueSql} WHERE status='queued' AND attempt<3 ORDER BY created_at,resolution_mode IS NOT NULL,sequence LIMIT 1`,
      )
      .get() as PreviewRequest | undefined;
    if (!next) return undefined;
    const changed = this.db
      .prepare(
        `UPDATE ${queueTable(next)} SET status='running',lockdown_generation=${claimGenerationSql},attempt=attempt+1,lease_owner=?,lease_expires_at=?,updated_at=?
      WHERE sequence=? AND status='queued' AND attempt<3`,
      )
      .run(
        workerId,
        new Date(Date.parse(timestamp) + previewLeaseMs).toISOString(),
        timestamp,
        next.sequence,
      );
    return changed.changes === 1
      ? this.get(next.job_id, next.page, previewResolutionOf(next))
      : undefined;
  }
  renew(request: PreviewRequest, workerId: string, timestamp: string): boolean {
    return (
      this.db
        .prepare(
          `UPDATE ${queueTable(request)} SET lease_expires_at=?
       WHERE sequence=? AND status='running' AND lease_owner=? AND attempt=? AND lease_expires_at>?`,
        )
        .run(
          new Date(Date.parse(timestamp) + previewLeaseMs).toISOString(),
          request.sequence,
          workerId,
          request.attempt,
          timestamp,
        ).changes === 1
    );
  }
  busy(): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM ${previewQueueSql} WHERE status='running' LIMIT 1`,
        )
        .get() !== undefined ||
      this.db
        .prepare(
          "SELECT 1 FROM jobs WHERE status IN ('validating','running') OR (status='canceled' AND lease_owner IS NOT NULL) LIMIT 1",
        )
        .get() !== undefined
    );
  }
  reserve(
    request: PreviewRequest,
    workerId: string,
    bytes: number,
    defaultUserStorageBytes: number,
  ): boolean {
    const job = this.db
      .prepare("SELECT user_id FROM jobs WHERE id=?")
      .get(request.job_id) as { user_id: string } | undefined;
    if (
      !job ||
      !this.owns(request, workerId) ||
      !Number.isSafeInteger(bytes) ||
      bytes < 1 ||
      bytes >
        new JobsRepository(this.db).storageHeadroomForUser(
          job.user_id,
          defaultUserStorageBytes,
        )
    )
      return false;
    return (
      this.db
        .prepare(
          `UPDATE ${queueTable(request)} SET reserved_bytes=? WHERE sequence=? AND status='running' AND lease_owner=? AND attempt=? AND reserved_bytes=0`,
        )
        .run(bytes, request.sequence, workerId, request.attempt).changes === 1
    );
  }
  charge(jobId: string, bytes: number): void {
    this.db
      .prepare(
        "UPDATE jobs SET output_size=COALESCE(output_size,0)+? WHERE id=?",
      )
      .run(bytes, jobId);
  }
  /** Fence the old publisher before touching its daemon/files. */
  claimRecovery(
    request: PreviewRequest,
    workerId: string,
    timestamp: string,
  ): PreviewRequest | undefined {
    const changed = this.db
      .prepare(
        `UPDATE ${queueTable(request)} SET lease_owner=?,lease_expires_at=?,updated_at=? WHERE sequence=? AND status='running' AND lease_owner=? AND attempt=? AND lease_expires_at<?`,
      )
      .run(
        workerId,
        new Date(Date.parse(timestamp) + previewLeaseMs).toISOString(),
        timestamp,
        request.sequence,
        request.lease_owner,
        request.attempt,
        timestamp,
      );
    return changed.changes === 1
      ? this.get(request.job_id, request.page, previewResolutionOf(request))
      : undefined;
  }
  owns(request: PreviewRequest, workerId: string): boolean {
    const row = this.get(
      request.job_id,
      request.page,
      previewResolutionOf(request),
    );
    return (
      row?.status === "running" &&
      row.lease_owner === workerId &&
      row.attempt === request.attempt
    );
  }
  requeue(request: PreviewRequest, workerId: string, timestamp: string) {
    this.db
      .prepare(
        `UPDATE ${queueTable(request)} SET status='queued',attempt=attempt-1,reserved_bytes=0,
       lease_owner=NULL,lease_expires_at=NULL,updated_at=?
       WHERE sequence=? AND status='running' AND lease_owner=? AND attempt=?`,
      )
      .run(timestamp, request.sequence, workerId, request.attempt);
  }

  finish(
    request: PreviewRequest,
    workerId: string,
    timestamp: string,
    errorCode?: string,
  ): boolean {
    return (
      this.db
        .prepare(
          `UPDATE ${queueTable(request)} SET status=?,error_code=?,reserved_bytes=0,lease_owner=NULL,lease_expires_at=NULL,updated_at=?
      WHERE sequence=? AND status='running' AND lease_owner=? AND attempt=?`,
        )
        .run(
          errorCode ? "failed" : "succeeded",
          errorCode ?? null,
          timestamp,
          request.sequence,
          workerId,
          request.attempt,
        ).changes === 1
    );
  }
  recordVariantSize(
    request: PreviewRequest,
    pixels: { width: number; height: number },
  ): void {
    this.db
      .prepare(
        "UPDATE job_preview_variants SET pixel_width=?,pixel_height=? WHERE sequence=?",
      )
      .run(pixels.width, pixels.height, request.sequence);
  }
  stale(timestamp: string): PreviewRequest[] {
    return this.db
      .prepare(
        `SELECT * FROM ${previewQueueSql} WHERE status='running' AND lease_expires_at<?`,
      )
      .all(timestamp) as unknown as PreviewRequest[];
  }
}
