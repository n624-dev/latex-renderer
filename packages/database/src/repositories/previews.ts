import type { DatabaseSync } from "node:sqlite";
import type { PreviewRecovery } from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import { ArtifactsRepository, type ArtifactRow } from "./artifacts.js";
import {
  artifactAvailabilityCutoff,
  artifactHoursForJob,
  type ArtifactAvailability,
} from "../artifact-availability.js";
import { DraftsRepository } from "./drafts.js";
import { JobsRepository } from "./jobs.js";
import { OutputStagesRepository } from "./output-stages.js";

const previewLeaseMs = 120_000;

export interface PreviewDocument {
  job_id: string;
  pdf_artifact_id: string;
  pdf_sha256: string;
  page_count: number;
  runtime_image: string;
  created_at: string;
}
export interface PreviewRequest {
  sequence: number;
  job_id: string;
  page: number;
  status: "queued" | "running" | "succeeded" | "failed";
  attempt: number;
  reserved_bytes: number;
  lease_owner: string | null;
  lease_expires_at: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
}

const permanentPreviewFailures = new Set([
  "ARTIFACT_NOT_FOUND",
  "PDF_CHECKSUM_MISMATCH",
  "OUTPUT_LIMIT",
]);
const publicPreviewFailures = new Set([
  ...permanentPreviewFailures,
  "INSUFFICIENT_STORAGE",
  "USER_STORAGE_QUOTA_EXCEEDED",
  "PREVIEW_INTERRUPTED",
  "PREVIEW_CONVERSION_FAILED",
  "PREVIEW_RUNTIME_AFFECTED",
  "PREVIEW_RUNTIME_UNVERIFIED",
]);

function previewFailureDetails(row: PreviewRequest) {
  const previewErrorCode =
    row.error_code !== null && publicPreviewFailures.has(row.error_code)
      ? row.error_code
      : "PREVIEW_FAILED";
  const retryable =
    row.attempt < 3 && !permanentPreviewFailures.has(previewErrorCode);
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
  return new AppError("PREVIEW_FAILED", message, 409, details);
}

/** All mutating methods run inside the caller's short management transaction.
 * No PDF conversion, filesystem work or waiting is allowed in that transaction. */
export class PreviewsRepository {
  constructor(private readonly db: DatabaseSync) {}

  document(jobId: string): PreviewDocument | undefined {
    return this.db
      .prepare("SELECT * FROM job_preview_documents WHERE job_id=?")
      .get(jobId) as PreviewDocument | undefined;
  }
  register(document: PreviewDocument): void {
    this.db
      .prepare(
        `INSERT INTO job_preview_documents(job_id,pdf_artifact_id,pdf_sha256,page_count,runtime_image,created_at)
      VALUES (?,?,?,?,?,?)`,
      )
      .run(
        document.job_id,
        document.pdf_artifact_id,
        document.pdf_sha256,
        document.page_count,
        document.runtime_image,
        document.created_at,
      );
  }
  get(jobId: string, page: number): PreviewRequest | undefined {
    return this.db
      .prepare("SELECT * FROM job_preview_requests WHERE job_id=? AND page=?")
      .get(jobId, page) as PreviewRequest | undefined;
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
  request(
    jobId: string,
    page: number,
    timestamp: string,
    policy: ArtifactAvailability = {},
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
    const prior = this.get(jobId, page);
    if (prior && prior.status !== "failed") return;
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
      COALESCE(SUM(CASE WHEN j.user_id=(SELECT user_id FROM jobs WHERE id=?) THEN 1 ELSE 0 END),0) AS owned
      FROM job_preview_requests p JOIN jobs j ON j.id=p.job_id WHERE p.status IN ('queued','running')`,
      )
      .get(jobId) as { total: number; owned: number };
    if (queued.total >= 32 || queued.owned >= 8)
      throw new AppError("PREVIEW_QUEUE_FULL", "Preview queue is full", 503, {
        retryAfterSeconds: 2,
      });
    this.db
      .prepare(
        `INSERT INTO job_preview_requests(job_id,page,status,created_at,updated_at) VALUES (?,?,'queued',?,?)
      ON CONFLICT(job_id,page) DO UPDATE SET status='queued',error_code=NULL,updated_at=excluded.updated_at`,
      )
      .run(jobId, page, timestamp, timestamp);
  }
  claim(workerId: string, timestamp: string): PreviewRequest | undefined {
    // Expired work still blocks new I/O until the daemon has been checked by
    // recovery. A lease timeout is not evidence that its container has exited.
    if (this.busy()) return undefined;
    const next = this.db
      .prepare(
        "SELECT * FROM job_preview_requests WHERE status='queued' AND attempt<3 ORDER BY created_at,sequence LIMIT 1",
      )
      .get() as PreviewRequest | undefined;
    if (!next) return undefined;
    const changed = this.db
      .prepare(
        `UPDATE job_preview_requests SET status='running',attempt=attempt+1,lease_owner=?,lease_expires_at=?,updated_at=?
      WHERE sequence=? AND status='queued' AND attempt<3`,
      )
      .run(
        workerId,
        new Date(Date.parse(timestamp) + previewLeaseMs).toISOString(),
        timestamp,
        next.sequence,
      );
    return changed.changes === 1 ? this.get(next.job_id, next.page) : undefined;
  }
  renew(request: PreviewRequest, workerId: string, timestamp: string): boolean {
    return (
      this.db
        .prepare(
          `UPDATE job_preview_requests SET lease_expires_at=?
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
          "SELECT 1 FROM job_preview_requests WHERE status='running' LIMIT 1",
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
    maximumUserBytes: number,
  ): boolean {
    const job = this.db
      .prepare("SELECT user_id FROM jobs WHERE id=?")
      .get(request.job_id) as { user_id: string } | undefined;
    if (
      !job ||
      !this.owns(request, workerId) ||
      !Number.isSafeInteger(bytes) ||
      bytes < 1 ||
      new JobsRepository(this.db).storageUsageForUser(job.user_id) + bytes >
        maximumUserBytes
    )
      return false;
    return (
      this.db
        .prepare(
          "UPDATE job_preview_requests SET reserved_bytes=? WHERE sequence=? AND status='running' AND lease_owner=? AND attempt=? AND reserved_bytes=0",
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
        "UPDATE job_preview_requests SET lease_owner=?,lease_expires_at=?,updated_at=? WHERE sequence=? AND status='running' AND lease_owner=? AND attempt=? AND lease_expires_at<?",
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
      ? this.get(request.job_id, request.page)
      : undefined;
  }
  owns(request: PreviewRequest, workerId: string): boolean {
    const row = this.get(request.job_id, request.page);
    return (
      row?.status === "running" &&
      row.lease_owner === workerId &&
      row.attempt === request.attempt
    );
  }
  requeue(request: PreviewRequest, workerId: string, timestamp: string) {
    this.db
      .prepare(
        `UPDATE job_preview_requests SET status='queued',attempt=attempt-1,reserved_bytes=0,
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
          `UPDATE job_preview_requests SET status=?,error_code=?,reserved_bytes=0,lease_owner=NULL,lease_expires_at=NULL,updated_at=?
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
  stale(timestamp: string): PreviewRequest[] {
    return this.db
      .prepare(
        "SELECT * FROM job_preview_requests WHERE status='running' AND lease_expires_at<?",
      )
      .all(timestamp) as unknown as PreviewRequest[];
  }
}
