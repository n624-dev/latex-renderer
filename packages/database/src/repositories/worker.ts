import type { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";
import type { JobStatus, RenderEngine } from "@latex-renderer/contracts";
import { nowIso } from "@latex-renderer/shared";
import { previewQueueSql } from "../preview-queue.js";
import { sameJobCredential } from "../job-credentials.js";

export interface WorkerJobRow {
  id: string;
  source_size: number;
  source_sha256: string;
  status: string;
  source_id: string | null;
  source_storage_key: string | null;
  entrypoint: string;
  engine: RenderEngine;
  outputs_json: string;
  lease_generation: number;
  queueWaitMs?: number | null;
  hasFonts?: true;
}
export interface WorkerSubjectState {
  user_status: string;
  sa_status: string;
  revoked_at: string | null;
  expires_at: string | null;
}
export interface WorkerRuntimeState {
  cancel_requested_at: string | null;
  status: string;
  lease_owner: string | null;
  lease_generation: number;
}
export interface StaleLeaseRow {
  id: string;
  status: string;
  lease_owner: string;
  lease_expires_at: string;
  lease_generation: number;
}

export type WorkerQueueStatus = Record<
  "render" | "pdfInspection" | "preview" | "documentProbe",
  { depth: number; oldestWaitMs: number | null }
>;

const renderQueuedAt = "COALESCE(j.requeued_at,j.queued_at)";
const inspectionQueue = `status='queued' AND expires_at>:now
  AND (retry_at IS NULL OR retry_at<=:now)`;
const inspectionQueuedAt = "COALESCE(retry_at,requested_at)";
const previewQueue = "status='queued' AND attempt<3";
const probeQueue = "status='queued' AND expires_at>:now";

const WORKER_UPDATE_COLUMNS = new Set([
  "started_at",
  "runtime_digest",
  "completed_at",
  "output_size",
  "exit_code",
  "error_code",
  "error_message",
  "lease_owner",
  "lease_expires_at",
  "heartbeat_at",
  "render_status",
]);

const queuedDraftCanStart = `NOT EXISTS (
  SELECT 1 FROM job_draft_inputs requested
  JOIN job_draft_inputs other ON other.project_id=requested.project_id AND other.job_id<>j.id
  JOIN jobs current ON current.id=other.job_id
  WHERE requested.job_id=j.id
    AND (current.status IN ('validating','running') OR current.lease_owner IS NOT NULL)
)`;

export class WorkerRepository {
  constructor(private readonly db: DatabaseSync) {}

  // Keep ownership until the daemon has stopped and the attempt is clean.
  // The marker survives both a quick lift and a recovery lease takeover.
  interruptActive(): void {
    this.db
      .prepare(
        "UPDATE jobs SET error_code='LOCKDOWN' WHERE status IN ('validating','running') AND lease_owner IS NOT NULL",
      )
      .run();
  }

  interrupted(jobId: string): boolean {
    return (
      this.db
        .prepare("SELECT 1 FROM jobs WHERE id=? AND error_code='LOCKDOWN'")
        .get(jobId) !== undefined
    );
  }

  queueStatus(timestamp = nowIso()): WorkerQueueStatus {
    const rows = this.db
      .prepare(
        `SELECT 'render' AS kind, COUNT(*) AS depth, MIN(${renderQueuedAt}) AS since FROM jobs j WHERE status='queued'
         UNION ALL SELECT 'pdfInspection', COUNT(*), MIN(${inspectionQueuedAt}) FROM pdf_inspections WHERE ${inspectionQueue}
         UNION ALL SELECT 'preview', COUNT(*), MIN(created_at) FROM ${previewQueueSql} WHERE ${previewQueue}
         UNION ALL SELECT 'documentProbe', COUNT(*), MIN(requested_at) FROM document_probes WHERE ${probeQueue}`,
      )
      .all({ now: timestamp }) as {
      kind: keyof WorkerQueueStatus;
      depth: number;
      since: string | null;
    }[];
    const now = Date.parse(timestamp);
    return Object.fromEntries(
      rows.map(({ kind, depth, since }) => {
        const wait = since === null ? NaN : now - Date.parse(since);
        return [
          kind,
          {
            depth,
            oldestWaitMs: Number.isFinite(wait) ? Math.max(0, wait) : null,
          },
        ];
      }),
    ) as WorkerQueueStatus;
  }

  oldestAuxiliary(
    timestamp: string,
    {
      allowPreview,
      allowProbe,
    }: { allowPreview: boolean; allowProbe: boolean },
  ) {
    return this.db
      .prepare(
        `SELECT 'inspection' AS kind, MIN(${inspectionQueuedAt}) AS since FROM pdf_inspections WHERE :allowPreview AND ${inspectionQueue}
         UNION ALL SELECT 'preview', MIN(created_at) FROM job_preview_requests WHERE :allowPreview AND ${previewQueue}
         UNION ALL SELECT 'preview', MIN(created_at) FROM job_preview_variants WHERE :allowPreview AND ${previewQueue}
         UNION ALL SELECT 'probe', MIN(requested_at) FROM document_probes WHERE :allowProbe AND ${probeQueue}
         ORDER BY since, kind`,
      )
      .all({
        now: timestamp,
        allowPreview: Number(allowPreview),
        allowProbe: Number(allowProbe),
      }) as {
      kind: "inspection" | "preview" | "probe";
      since: string | null;
    }[];
  }

  ownedActiveJobIds(workerId: string): string[] {
    const recoveryPrefix = `${workerId}:recovery:`;
    return (
      this.db
        .prepare(
          `SELECT id FROM jobs WHERE status IN ('validating','running','canceled') AND (lease_owner=? OR substr(lease_owner,1,?)=?)`,
        )
        .all(workerId, recoveryPrefix.length, recoveryPrefix) as {
        id: string;
      }[]
    ).map((row) => row.id);
  }

  claimNext(
    workerId: string,
    now: string,
    leaseExpiresAt: string,
    queuedBefore?: string,
    expectedJobId?: string,
  ): WorkerJobRow | undefined {
    if (
      this.db
        .prepare(
          `SELECT 1 FROM ${previewQueueSql} WHERE status='running' LIMIT 1`,
        )
        .get() !== undefined
    )
      return undefined;
    const job = this.db
      .prepare(
        `SELECT j.id,j.source_size,j.source_sha256,j.status,j.source_id,j.entrypoint,j.engine,j.outputs_json,j.lease_generation,${renderQueuedAt} AS queued_at,s.storage_key AS source_storage_key,
        (EXISTS(SELECT 1 FROM job_fonts WHERE job_id=j.id) OR
         EXISTS(SELECT 1 FROM project_revisions WHERE id=j.project_revision_id AND font_selection<>'')) AS has_fonts
      FROM jobs j LEFT JOIN sources s ON s.id=j.source_id WHERE j.status='queued' AND ${queuedDraftCanStart} AND (? IS NULL OR ${renderQueuedAt}<=?) AND (? IS NULL OR j.id=?) ORDER BY ${renderQueuedAt},j.id LIMIT 1`,
      )
      .get(
        queuedBefore ?? null,
        queuedBefore ?? null,
        expectedJobId ?? null,
        expectedJobId ?? null,
      ) as
      | (WorkerJobRow & { queued_at: string | null; has_fonts: number })
      | undefined;
    if (job === undefined) return undefined;
    const { queued_at, has_fonts, ...claimed } = job;
    const wait =
      queued_at === null ? NaN : Date.parse(now) - Date.parse(queued_at);
    const changed = this.db
      .prepare(
        `UPDATE jobs SET status='validating',requeued_at=NULL,lease_owner=?,lease_expires_at=?,heartbeat_at=?,updated_at=?,lease_generation=lease_generation+1,error_code=NULL,error_message=NULL
      WHERE id=? AND status='queued'`,
      )
      .run(workerId, leaseExpiresAt, now, now, job.id);
    return changed.changes === 1
      ? {
          ...claimed,
          ...(has_fonts ? { hasFonts: true as const } : {}),
          lease_generation: job.lease_generation + 1,
          queueWaitMs: Number.isSafeInteger(wait) && wait >= 0 ? wait : null,
        }
      : undefined;
  }

  nextQueued(): { id: string; queued_at: string } | undefined {
    return this.db
      .prepare(
        `SELECT id,${renderQueuedAt} AS queued_at FROM jobs j WHERE status='queued' ORDER BY ${renderQueuedAt},id LIMIT 1`,
      )
      .get() as { id: string; queued_at: string } | undefined;
  }

  admissionCandidates(after?: { queued_at: string; id: string }): {
    id: string;
    user_id: string;
    source_sha256: string;
    entrypoint: string;
    outputs_json: string;
    engine: RenderEngine;
    queued_at: string;
  }[] {
    return this.db
      .prepare(
        `SELECT j.id,j.user_id,j.source_sha256,j.entrypoint,j.outputs_json,j.engine,${renderQueuedAt} AS queued_at FROM jobs j
         WHERE status='queued' AND ${queuedDraftCanStart}
         AND (? IS NULL OR ${renderQueuedAt}>? OR (${renderQueuedAt}=? AND id>?)) ORDER BY ${renderQueuedAt},id LIMIT 32`,
      )
      .all(
        after?.queued_at ?? null,
        after?.queued_at ?? null,
        after?.queued_at ?? null,
        after?.id ?? null,
      ) as {
      id: string;
      user_id: string;
      source_sha256: string;
      entrypoint: string;
      outputs_json: string;
      engine: RenderEngine;
      queued_at: string;
    }[];
  }

  setAdmissionReason(
    blocked: boolean,
    timestamp: string,
    jobId?: string,
    message = "Waiting for host memory or I/O pressure to recover",
  ): void {
    if (blocked)
      this.db
        .prepare(
          "UPDATE jobs SET error_code='HOST_RESOURCE_WAIT',error_message=?,updated_at=? WHERE status='queued' AND (? IS NULL OR id=?) AND (error_code IS NULL OR error_code='HOST_RESOURCE_WAIT') AND error_message IS NOT ?",
        )
        .run(message, timestamp, jobId ?? null, jobId ?? null, message);
    else
      this.db
        .prepare(
          "UPDATE jobs SET error_code=NULL,error_message=NULL,updated_at=? WHERE status='queued' AND error_code='HOST_RESOURCE_WAIT' AND (? IS NULL OR id=?)",
        )
        .run(timestamp, jobId ?? null, jobId ?? null);
  }

  /** Marks every queued Job that could start with one statement. Rows that
   * already carry the same reason are not rewritten. */
  setQueuedAdmissionReason(input: {
    message: string;
    longWaitMessage: string;
    longWaitBefore: string;
    timestamp: string;
  }): void {
    this.db
      .prepare(
        `UPDATE jobs AS j SET error_code='HOST_RESOURCE_WAIT',updated_at=:timestamp,
         error_message=CASE WHEN ${renderQueuedAt}<=:longWaitBefore THEN :longWaitMessage ELSE :message END
         WHERE status='queued' AND ${queuedDraftCanStart}
         AND (error_code IS NULL OR error_code='HOST_RESOURCE_WAIT')
         AND error_message IS NOT CASE WHEN ${renderQueuedAt}<=:longWaitBefore THEN :longWaitMessage ELSE :message END`,
      )
      .run(input);
  }

  subjectState(jobId: string): WorkerSubjectState | undefined {
    return this.db
      .prepare(
        `SELECT u.status AS user_status,s.status AS sa_status,k.revoked_at,k.expires_at FROM jobs j
        JOIN users u ON u.id=j.user_id
        JOIN service_accounts s ON s.id=j.service_account_id AND s.owner_user_id=u.id
        JOIN api_keys owner ON owner.id=j.api_key_id AND owner.service_account_id=s.id
        JOIN api_keys k ON ${sameJobCredential("owner", "k")} AND k.revoked_at IS NULL
        WHERE j.id=? AND (k.id=owner.id OR EXISTS (
          SELECT 1 FROM json_each(CASE WHEN json_valid(k.scopes_json) THEN k.scopes_json ELSE '[]' END)
          WHERE value IN ('render:create','admin:*')
        ))`,
      )
      .get(jobId) as WorkerSubjectState | undefined;
  }

  runtimeState(jobId: string): WorkerRuntimeState | undefined {
    return this.db
      .prepare(
        "SELECT cancel_requested_at,status,lease_owner,lease_generation FROM jobs WHERE id=?",
      )
      .get(jobId) as WorkerRuntimeState | undefined;
  }
  heartbeat(
    jobId: string,
    workerId: string,
    leaseGeneration: number,
    now: string,
    leaseExpiresAt: string,
  ): number {
    return Number(
      this.db
        .prepare(
          `UPDATE jobs SET heartbeat_at=?,lease_expires_at=?
         WHERE id=? AND lease_owner=? AND lease_generation=?
         AND status IN ('validating','running')`,
        )
        .run(now, leaseExpiresAt, jobId, workerId, leaseGeneration).changes,
    );
  }
  markCanceled(
    jobId: string,
    workerId: string,
    leaseGeneration: number,
    now: string,
    publishedBytes?: number,
  ): number {
    return Number(
      this.db
        .prepare(
          `UPDATE jobs SET status='canceled',render_status='canceled',
          error_code=CASE WHEN error_code='LOCKDOWN' THEN NULL ELSE error_code END,completed_at=COALESCE(completed_at,?),updated_at=?,output_size=COALESCE(?,output_size),lease_owner=NULL,lease_expires_at=NULL
         WHERE id=? AND lease_owner=? AND lease_generation=?
         AND status IN ('validating','running','canceled')`,
        )
        .run(now, now, publishedBytes ?? null, jobId, workerId, leaseGeneration)
        .changes,
    );
  }

  finishFailure(
    jobId: string,
    status: "rejected" | "failed",
    errorCode: string,
    message: string,
    now: string,
    outputSize: number,
    workerId: string,
    leaseGeneration: number,
  ): number {
    return Number(
      this.db
        .prepare(
          `UPDATE jobs SET status=?,render_status=?,error_code=?,error_message=?,completed_at=?,updated_at=?,output_size=?,
      lease_owner=NULL,lease_expires_at=NULL WHERE id=? AND lease_owner=? AND lease_generation=?
      AND status IN ('validating','running')`,
        )
        .run(
          status,
          status,
          errorCode,
          message,
          now,
          now,
          outputSize,
          jobId,
          workerId,
          leaseGeneration,
        ).changes,
    );
  }

  transitionOwned(
    jobId: string,
    workerId: string,
    leaseGeneration: number,
    from: readonly JobStatus[],
    to: JobStatus,
    now: string,
    updates: Readonly<Record<string, SQLInputValue>> = {},
  ): number {
    if (
      from.length === 0 ||
      Object.keys(updates).some((key) => !WORKER_UPDATE_COLUMNS.has(key))
    )
      throw new Error("Worker Job transition is invalid");
    const set = [
        "status=?",
        "updated_at=?",
        ...Object.keys(updates).map((key) => `${key}=?`),
      ],
      values: SQLInputValue[] = [
        to,
        now,
        ...Object.values(updates),
        jobId,
        workerId,
        leaseGeneration,
        ...from,
      ];
    return Number(
      this.db
        .prepare(
          `UPDATE jobs SET ${set.join(",")} WHERE id=? AND lease_owner=?
           AND lease_generation=? AND status IN (${from.map(() => "?").join(",")})`,
        )
        .run(...values).changes,
    );
  }

  staleLeases(now: string): StaleLeaseRow[] {
    return this.db
      .prepare(
        `SELECT id,status,lease_owner,lease_expires_at,lease_generation FROM jobs
         WHERE status IN ('validating','running','canceled') AND lease_owner IS NOT NULL
         AND lease_expires_at<=?`,
      )
      .all(now) as unknown as StaleLeaseRow[];
  }
  claimExpiredLease(
    job: StaleLeaseRow,
    recoveryOwner: string,
    now: string,
    leaseExpiresAt: string,
  ): number | undefined {
    const changed = this.db
      .prepare(
        `UPDATE jobs SET lease_owner=?,lease_expires_at=?,heartbeat_at=?,updated_at=?,lease_generation=lease_generation+1
         WHERE id=? AND status=? AND lease_owner=? AND lease_expires_at=?
         AND lease_generation=? AND lease_expires_at<=?`,
      )
      .run(
        recoveryOwner,
        leaseExpiresAt,
        now,
        now,
        job.id,
        job.status,
        job.lease_owner,
        job.lease_expires_at,
        job.lease_generation,
        now,
      );
    return changed.changes === 1 ? job.lease_generation + 1 : undefined;
  }

  expireRecoveryClaim(
    jobId: string,
    recoveryOwner: string,
    leaseGeneration: number,
    now: string,
  ): number {
    return Number(
      this.db
        .prepare(
          `UPDATE jobs SET lease_expires_at=?,updated_at=?
           WHERE id=? AND lease_owner=? AND lease_generation=?
           AND status IN ('validating','running','canceled')`,
        )
        .run(now, now, jobId, recoveryOwner, leaseGeneration).changes,
    );
  }

  recoverFailed(
    jobId: string,
    recoveryOwner: string,
    leaseGeneration: number,
    now: string,
  ): number {
    return Number(
      this.db
        .prepare(
          `UPDATE jobs SET status='failed',render_status='failed',error_code='WORKER_CRASHED',error_message='Worker lease expired while container existed',
    completed_at=?,updated_at=?,lease_owner=NULL,lease_expires_at=NULL
    WHERE id=? AND lease_owner=? AND lease_generation=? AND status IN ('validating','running')`,
        )
        .run(now, now, jobId, recoveryOwner, leaseGeneration).changes,
    );
  }
  recoverQueued(
    jobId: string,
    recoveryOwner: string,
    leaseGeneration: number,
    now: string,
  ): number {
    // A preview may have acquired a newer waiter while the Worker was down.
    // Decide under the same lease fence, including a Runtime-only replacement
    // of the same Draft version. Terminal status releases the frozen inputs.
    return Number(
      this.db
        .prepare(
          `UPDATE jobs SET status=CASE WHEN superseded THEN 'canceled' ELSE 'queued' END,
         render_status=CASE WHEN superseded THEN 'canceled' ELSE render_status END,
         completed_at=CASE WHEN superseded THEN :now ELSE completed_at END,
         updated_at=:now,lease_owner=NULL,lease_expires_at=NULL,
         heartbeat_at=NULL,runtime_digest=NULL,
         requeued_at=CASE WHEN NOT superseded THEN :now END,
         started_at=CASE WHEN EXISTS (
           SELECT 1 FROM job_output_stages WHERE job_id=:jobId AND pdf_status='succeeded'
         ) THEN started_at END,
         error_code=CASE WHEN superseded THEN 'DRAFT_SUPERSEDED' END,
         error_message=CASE WHEN superseded THEN 'A newer draft was queued' END
         FROM (SELECT EXISTS (
           SELECT 1 FROM job_draft_inputs active
           JOIN job_draft_inputs waiting ON waiting.project_id=active.project_id
           JOIN jobs next ON next.id=waiting.job_id
           WHERE active.job_id=:jobId AND next.status='queued'
         ) AS superseded)
         WHERE id=:jobId AND lease_owner=:recoveryOwner AND lease_generation=:leaseGeneration
         AND status IN ('validating','running')`,
        )
        .run({ now, jobId, recoveryOwner, leaseGeneration }).changes,
    );
  }
}
