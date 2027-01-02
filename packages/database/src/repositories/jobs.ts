import { pendingPreparationBytesSql } from "../font-preparation-claims.js";
import type { DatabaseSync } from "node:sqlite";
import {
  internalPrincipalLabelSql,
  projectLinkedJobIdsSql,
  userJobSql,
} from "../user-visible.js";
import { readySourceSql } from "../source-lifecycle.js";
import { previewQueueSql } from "../preview-queue.js";
import { jobCredentialId } from "../job-credentials.js";
import {
  artifactAvailabilityParameters,
  jobArtifactExpirySql,
  jobHasKeptOutputsSql,
  jobIsFinalSql,
} from "../artifact-availability.js";
import {
  draftRetentionPolicyRevisionKey,
  SettingsRepository,
} from "./settings.js";
import {
  resolveSettingDefinition,
  retentionSettingDefinitions,
  retentionSettingKeys,
} from "../runtime-settings.js";
import {
  defaultRenderEngine,
  renderManifestInputFileBytesLimit,
  renderManifestInputFilesSchema,
  type RecordedDateProfile,
  type JobStatus,
  type RenderEngine,
  type RenderManifestInputFiles,
  type RenderOutput,
  type RendererStageTelemetry,
} from "@latex-renderer/contracts";
import {
  decodePageCursor,
  encodePageCursor,
  type Page,
} from "@latex-renderer/shared";

export interface JobRow {
  id: string;
  user_id: string;
  service_account_id: string;
  api_key_id: string;
  status: JobStatus;
  renderer_version: string;
  source_size: number;
  source_sha256: string;
  created_at: string;
  updated_at: string;
  queued_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  exit_code: number | null;
  error_code: string | null;
  error_message: string | null;
  output_size: number | null;
  cancel_requested_at: string | null;
  retry_of_job_id: string | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
  heartbeat_at: string | null;
  lease_generation: number;
  deleted_at: string | null;
  source_id: string | null;
  entrypoint: string;
  engine: RenderEngine;
  runtime_digest: string | null;
  project_revision_id: string | null;
  outputs_json: string;
  reserved_output_bytes: number;
  render_status: JobStatus | null;
  deletion_status:
    "retained" | "pending" | "deleting" | "retry" | "failed" | "deleted";
  deletion_attempts: number;
  deletion_error: string | null;
  deletion_next_attempt_at: string | null;
  history_expired_at?: string | null;
  job_history_retention_days?: number | null;
  artifact_retention_hours?: number | null;
  auxiliary_retention_hours?: number | null;
  log_retention_hours?: number | null;
}

export interface OwnedJobListRow
  extends
    RevisionJobSummary,
    Pick<
      JobRow,
      | "source_size"
      | "source_id"
      | "entrypoint"
      | "project_revision_id"
      | "api_key_id"
      | "completed_at"
      | "auxiliary_retention_hours"
      | "log_retention_hours"
      | "artifact_retention_hours"
      | "history_expired_at"
      | "job_history_retention_days"
    > {
  project_id: string | null;
  project_name: string | null;
  revision_display_name: string | null;
  artifact_origin: string | null;
  preview_origin: string | null;
  log_origin: string | null;
  downloading: number;
  is_final: number;
  retryable: number;
  kept_reason: "latest" | "all" | "individual" | null;
  source_ready: number;
  bundle_source_matches?: number;
}

export type RevisionJobSummary = Pick<
  JobRow,
  | "id"
  | "status"
  | "created_at"
  | "updated_at"
  | "retry_of_job_id"
  | "error_code"
  | "outputs_json"
  | "engine"
  | "runtime_digest"
  | "service_account_id"
  | "user_id"
> & { credential_owner_id: string };

export type SourceJobSummary = Pick<
  JobRow,
  | "id"
  | "status"
  | "entrypoint"
  | "engine"
  | "created_at"
  | "updated_at"
  | "retry_of_job_id"
  | "error_code"
>;

export type AdminJobListRow = Pick<
  JobRow,
  | "id"
  | "user_id"
  | "service_account_id"
  | "status"
  | "source_size"
  | "created_at"
  | "updated_at"
  | "error_code"
  | "source_id"
  | "entrypoint"
  | "engine"
  | "project_revision_id"
>;

const ACTIVE = "'reserved','uploading','queued','validating','running'";
// Only automatic cleanup of a one-off render leaves a retryable recipe.
// This exception never grants access to old artifacts or SVG retries.
const expiredOneOffSql = `j.outputs_expired=1 AND j.project_revision_id IS NULL
  AND j.status IN ('deleting','deleted') AND j.deletion_status IN ('deleting','deleted')`;
const TERMINAL =
  "'succeeded','failed','timeout','canceled','rejected','expired'";
const retryableJobSql = `((j.status IN (${TERMINAL}) AND (j.deletion_status='retained' OR j.outputs_expired=1))
  OR (${expiredOneOffSql}))`;

function serializeInputFileHashes(
  inputFiles: RenderManifestInputFiles,
  maximum: number,
): { manifest: RenderManifestInputFiles; json: string } | null {
  const full = JSON.stringify(inputFiles);
  if (Buffer.byteLength(full) <= maximum)
    return { manifest: inputFiles, json: full };

  const files: RenderManifestInputFiles["files"] = [];
  let bytes = Buffer.byteLength('{"files":[],"truncated":true}');
  for (const file of inputFiles.files.slice(0, -1)) {
    bytes += Buffer.byteLength(JSON.stringify(file)) + Number(files.length > 0);
    if (bytes > maximum) break;
    files.push(file);
  }
  if (files.length === 0) return null;
  const manifest = { files, truncated: true };
  return { manifest, json: JSON.stringify(manifest) };
}

export class JobsRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly retention = retentionSettingDefinitions(process.env),
  ) {}

  private retentionValues() {
    const rows = new SettingsRepository(this.db).listMutable(
      retentionSettingKeys,
    );
    return (key: (typeof retentionSettingKeys)[number]) =>
      resolveSettingDefinition(
        key,
        this.retention[key],
        rows.find((row) => row.key === key),
      ).value;
  }

  newJobRetention(userId: string, projectRevisionId?: string | null) {
    const value = this.retentionValues();
    const user = new SettingsRepository(this.db).userRetention(userId);
    const hours = (key: (typeof retentionSettingKeys)[number]) =>
      Math.min(value(key), user.get(key) ?? Infinity);
    const origin = (key: (typeof retentionSettingKeys)[number]) =>
      (user.get(key) ?? Infinity) <= value(key) ? "user" : "host";
    let outputOrigin: "host" | "user" | "project" = origin(
      "artifact_retention_hours",
    );
    let outputs = hours("artifact_retention_hours");
    if (projectRevisionId != null) {
      const project = this.db
        .prepare(
          `SELECT p.output_retention_hours hours FROM projects p
        JOIN project_revisions r ON p.id=r.project_id WHERE r.id=? AND p.owner_user_id=?`,
        )
        .get(projectRevisionId, userId);
      outputOrigin =
        Number(project?.hours ?? Infinity) <=
        hours("project_artifact_retention_hours")
          ? "project"
          : origin("project_artifact_retention_hours");
      outputs = Math.min(
        hours("project_artifact_retention_hours"),
        Number(project?.hours ?? Infinity),
      );
    }
    return [
      outputs,
      hours("preview_retention_hours"),
      projectRevisionId == null ? hours("source_retention_hours") : null,
      hours("log_retention_hours"),
      value("job_history_retention_days"),
      origin("preview_retention_hours"),
      origin("log_retention_hours"),
      outputOrigin,
      projectRevisionId == null ? origin("source_retention_hours") : null,
    ] as const;
  }

  list(
    limit = 500,
  ): Array<
    Pick<
      JobRow,
      | "id"
      | "user_id"
      | "service_account_id"
      | "status"
      | "source_size"
      | "created_at"
      | "updated_at"
      | "error_code"
      | "source_id"
      | "entrypoint"
      | "project_revision_id"
    >
  > {
    return this.db
      .prepare(
        `SELECT id,user_id,service_account_id,status,source_size,created_at,updated_at,error_code,source_id,entrypoint,project_revision_id
      FROM jobs WHERE ${userJobSql()} ORDER BY created_at DESC LIMIT ?`,
      )
      .all(limit) as unknown as ReturnType<JobsRepository["list"]>;
  }

  // Only resolve labels for the current administrator session's visible page.
  // Revocation, disabling an account and deleting a Job all retain its owner.
  adminJobUsers(ids: readonly string[]) {
    const labels = new Map<
      string,
      { job_user_name: string | null; job_user_deleted?: true }
    >();
    if (!ids.length) return labels;
    const rows = this.db
      .prepare(
        `
      SELECT j.id, u.id IS NULL AS missing,
        CASE WHEN s.owner_user_id=u.id AND ${internalPrincipalLabelSql} IS NULL
          THEN COALESCE(NULLIF(trim(k.name),''),NULLIF(trim(s.name),''),u.display_name)
          ELSE u.display_name END AS name
      FROM jobs j JOIN service_accounts s ON s.id=j.service_account_id AND s.purpose='user'
      LEFT JOIN users u ON u.id=j.user_id
      LEFT JOIN api_keys k ON k.id=j.api_key_id AND k.service_account_id=s.id AND k.kind='render'
        AND NOT EXISTS (SELECT 1 FROM web_principals WHERE api_key_id=k.id)
        AND NOT EXISTS (SELECT 1 FROM remote_mcp_principals WHERE api_key_id=k.id)
      WHERE j.id IN (SELECT value FROM json_each(?)) AND length(trim(j.user_id))>0
    `,
      )
      .all(JSON.stringify(ids)) as unknown as {
      id: string;
      missing: number;
      name: string | null;
    }[];
    for (const row of rows)
      labels.set(row.id, {
        job_user_name: row.name,
        ...(row.missing ? { job_user_deleted: true as const } : {}),
      });
    return labels;
  }

  /** Admin job search: filtering happens before keyset pagination in SQLite. */
  listAdminPage(
    options: {
      cursor?: string | undefined;
      limit?: number | undefined;
      status?: string | undefined;
      sourceId?: string | undefined;
      query?: string | undefined;
    } = {},
  ): Page<AdminJobListRow> {
    const limit = options.limit ?? 50,
      cursor = decodePageCursor(
        options.cursor,
        ["createdAt", "id"],
        "admin-jobs",
      ),
      conditions: string[] = [userJobSql()],
      params: Array<string | number> = [],
      query = options.query?.trim().toLowerCase();
    if (options.status !== undefined && options.status !== "") {
      conditions.push("status=?");
      params.push(options.status);
    }
    if (options.sourceId !== undefined && options.sourceId !== "") {
      conditions.push("source_id=?");
      params.push(options.sourceId);
    }
    if (query !== undefined && query !== "") {
      conditions.push(
        "(instr(lower(id),?)>0 OR instr(lower(COALESCE(source_id,'')),?)>0 OR instr(lower(user_id),?)>0 OR instr(lower(entrypoint),?)>0)",
      );
      params.push(query, query, query, query);
    }
    if (cursor !== undefined) {
      conditions.push("(created_at < ? OR (created_at = ? AND id < ?))");
      params.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    params.push(limit + 1);
    const rows = this.db
      .prepare(
        `SELECT id,user_id,service_account_id,status,source_size,created_at,updated_at,error_code,source_id,entrypoint,engine,project_revision_id
         FROM jobs${conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""}
         ORDER BY created_at DESC,id DESC LIMIT ?`,
      )
      .all(...params) as unknown as AdminJobListRow[];
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const last = rows.at(-1);
    return {
      items: rows,
      hasMore,
      nextCursor:
        hasMore && last !== undefined
          ? encodePageCursor(
              { createdAt: last.created_at, id: last.id },
              "admin-jobs",
            )
          : null,
    };
  }

  countAdmin(
    filters: {
      status?: string | undefined;
      sourceId?: string | undefined;
      query?: string | undefined;
    } = {},
  ): number {
    const conditions: string[] = [userJobSql()],
      params: string[] = [],
      query = filters.query?.trim().toLowerCase();
    if (filters.status !== undefined && filters.status !== "") {
      conditions.push("status=?");
      params.push(filters.status);
    }
    if (filters.sourceId !== undefined && filters.sourceId !== "") {
      conditions.push("source_id=?");
      params.push(filters.sourceId);
    }
    if (query !== undefined && query !== "") {
      conditions.push(
        "(instr(lower(id),?)>0 OR instr(lower(COALESCE(source_id,'')),?)>0 OR instr(lower(user_id),?)>0 OR instr(lower(entrypoint),?)>0)",
      );
      params.push(query, query, query, query);
    }
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM jobs${conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""}`,
        )
        .get(...params) as { count: number }
    ).count;
  }

  retries(id: string): Array<Pick<JobRow, "id" | "status" | "created_at">> {
    return this.db
      .prepare(
        "SELECT id,status,created_at FROM jobs WHERE retry_of_job_id=? ORDER BY created_at DESC",
      )
      .all(id) as unknown as Array<
      Pick<JobRow, "id" | "status" | "created_at">
    >;
  }

  get(id: string): JobRow | undefined {
    return this.db
      .prepare(
        `SELECT id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,
      created_at,updated_at,queued_at,started_at,completed_at,exit_code,error_code,error_message,output_size,
      cancel_requested_at,retry_of_job_id,lease_owner,lease_expires_at,heartbeat_at,lease_generation,deleted_at,source_id,entrypoint,project_revision_id,outputs_json,engine,runtime_digest,reserved_output_bytes,
      render_status,deletion_status,deletion_attempts,deletion_error,deletion_next_attempt_at,
      artifact_retention_hours,auxiliary_retention_hours,log_retention_hours FROM jobs WHERE id=?`,
      )
      .get(id) as unknown as JobRow | undefined;
  }

  getVisible(id: string): JobRow | undefined {
    return this.db
      .prepare(`SELECT * FROM jobs WHERE id=? AND ${userJobSql()}`)
      .get(id) as unknown as JobRow | undefined;
  }

  renderProvenance(
    row: Pick<
      JobRow,
      | "id"
      | "engine"
      | "runtime_digest"
      | "retry_of_job_id"
      | "project_revision_id"
      | "user_id"
    >,
  ) {
    let previous: { runtime_digest: string | null } | undefined;
    if (row.runtime_digest !== null && row.retry_of_job_id !== null) {
      previous = this.db
        .prepare("SELECT runtime_digest FROM jobs WHERE id=? AND user_id=?")
        .get(row.retry_of_job_id, row.user_id) as typeof previous;
    } else if (
      row.runtime_digest !== null &&
      row.project_revision_id !== null
    ) {
      previous = this.db
        .prepare(
          `SELECT previous.runtime_digest
          FROM jobs previous JOIN jobs current ON current.id=?
          WHERE previous.project_revision_id=? AND previous.user_id=?
            AND previous.runtime_digest IS NOT NULL
            AND (previous.created_at < current.created_at OR
              (previous.created_at = current.created_at AND previous.rowid < current.rowid))
          ORDER BY previous.created_at DESC,previous.rowid DESC LIMIT 1`,
        )
        .get(row.id, row.project_revision_id, row.user_id) as typeof previous;
    }
    return {
      engine: row.engine,
      runtimeDigest: row.runtime_digest,
      ...(previous?.runtime_digest &&
      previous.runtime_digest !== row.runtime_digest
        ? { previousRuntimeDigest: previous.runtime_digest }
        : {}),
    };
  }

  getOwned(
    id: string,
    userId: string,
    serviceAccountId: string,
    forWholeRetry = false,
  ): JobRow | undefined {
    return this.db
      .prepare(
        `SELECT id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,
      created_at,updated_at,queued_at,started_at,completed_at,exit_code,error_code,error_message,output_size,
      cancel_requested_at,retry_of_job_id,lease_owner,lease_expires_at,heartbeat_at,lease_generation,deleted_at,source_id,entrypoint,project_revision_id,outputs_json,engine,runtime_digest,reserved_output_bytes,
      render_status,deletion_status,deletion_attempts,deletion_error,deletion_next_attempt_at,
      artifact_retention_hours,auxiliary_retention_hours,log_retention_hours FROM jobs j
      WHERE id=? AND user_id=? AND service_account_id=?
        AND (deleted_at IS NULL${forWholeRetry ? ` OR (${expiredOneOffSql})` : ""})`,
      )
      .get(id, userId, serviceAccountId) as unknown as JobRow | undefined;
  }

  getUploadState(
    id: string,
  ): Pick<JobRow, "status" | "source_sha256"> | undefined {
    return this.db
      .prepare("SELECT status,source_sha256 FROM jobs WHERE id=?")
      .get(id) as unknown as
      Pick<JobRow, "status" | "source_sha256"> | undefined;
  }

  countActive(): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM jobs WHERE status IN (${ACTIVE})`,
        )
        .get() as { count: number }
    ).count;
  }

  countActiveForServiceAccount(id: string): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM jobs WHERE service_account_id=? AND status IN (${ACTIVE})`,
        )
        .get(id) as { count: number }
    ).count;
  }

  countActiveForUser(id: string): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM jobs WHERE user_id=? AND status IN (${ACTIVE})`,
        )
        .get(id) as { count: number }
    ).count;
  }

  storageUsageForUser(id: string): number {
    return this.storageBreakdownForUser(id).totalBytes;
  }

  storageHeadroomForUser(userId: string, fallback: number): number {
    const quota = new SettingsRepository(this.db).userLimit(
      userId,
      "max_user_storage_bytes",
      fallback,
    ).value;
    return typeof quota === "number" && Number.isSafeInteger(quota)
      ? quota - this.storageUsageForUser(userId)
      : 0;
  }

  storageBreakdownForProject(userId: string, projectId: string) {
    const {
      outputBytes,
      reservedOutputBytes,
      previewReservationBytes,
      jobMetadataBytes,
    } = this.storageBreakdownForJobs(userId, true, projectId);
    return {
      outputBytes,
      reservedOutputBytes,
      previewReservationBytes,
      jobMetadataBytes,
    };
  }

  storageBreakdownForUser(id: string, visibleOnly = false) {
    const sourceBytes = (
      this.db
        .prepare(
          `SELECT COALESCE(SUM(size),0) AS bytes FROM sources WHERE owner_user_id=? AND status!='deleted' ${visibleOnly ? "AND purpose='user'" : ""}`,
        )
        .get(id) as { bytes: number }
    ).bytes;
    // Retained metadata for deleted and expired Jobs still counts toward quota.
    const { retainedJobMetadataBytes, ...jobs } = this.storageBreakdownForJobs(
      id,
      visibleOnly,
    );
    const jobBytes =
      jobs.outputBytes +
      jobs.reservedOutputBytes +
      jobs.legacyJobSourceBytes +
      jobs.jobMetadataBytes;
    const trees = visibleOnly
      ? { bytes: 0, fontBytes: 0 }
      : (this.db
          .prepare(
            `SELECT COALESCE(SUM(reserved_bytes),0) AS bytes,
              (SELECT COALESCE(SUM(charged_bytes),0) FROM font_versions WHERE owner_user_id=:id) +
              (${pendingPreparationBytesSql} AND owner_user_id=:id) AS fontBytes
              FROM source_trees WHERE owner_user_id=:id`,
          )
          .get({ id, now: Date.now() }) as {
          bytes: number;
          fontBytes: number;
        });
    const draftWork = this.db
      .prepare(
        "SELECT COALESCE(SUM(bytes),0) AS bytes FROM draft_work_cache WHERE user_id=?",
      )
      .get(id) as { bytes: number };
    return {
      sourceBytes,
      jobAndReservationBytes: jobBytes,
      ...jobs,
      sourceTreeBytes: trees.bytes,
      draftCacheBytes: draftWork.bytes,
      retainedJobMetadataBytes,
      totalBytes:
        sourceBytes +
        trees.fontBytes +
        jobBytes +
        jobs.previewReservationBytes +
        trees.bytes +
        draftWork.bytes,
    };
  }

  // Callers read both breakdowns inside the same transaction.
  describeStorageQuota(
    userId: string,
    enforced: ReturnType<JobsRepository["storageBreakdownForUser"]>,
  ) {
    const {
      retainedJobMetadataBytes: retainedVisibleJobMetadataBytes,
      ...visible
    } = this.storageBreakdownForUser(userId, true);
    const { retainedJobMetadataBytes } = enforced;
    return {
      visible,
      retainedVisibleJobMetadataBytes,
      quotaOnly: {
        retainedJobMetadataBytes,
        otherInternalBytes:
          enforced.totalBytes - visible.totalBytes - retainedJobMetadataBytes,
      },
    };
  }

  private storageBreakdownForJobs(
    userId: string,
    visibleOnly: boolean,
    projectId?: string,
  ) {
    const forProject = projectId !== undefined;
    const closed = "j.status IN ('deleted','expired')";
    const metadataCondition = visibleOnly ? `NOT (${closed})` : "1";
    // For a Project, build the small union via the revision and Draft indexes
    // and probe artifacts and previews by Job ID.
    const jobsFrom = forProject
      ? "linked_jobs linked CROSS JOIN jobs j ON j.id=linked.id"
      : "jobs j";
    const join = forProject ? "CROSS JOIN" : "JOIN";
    const linkedJobs = forProject
      ? `linked_jobs AS MATERIALIZED (${projectLinkedJobIdsSql}),`
      : "";
    return this.db
      .prepare(
        `WITH ${linkedJobs} job_rows AS NOT MATERIALIZED (
        SELECT j.id,j.status,j.output_size,j.reserved_output_bytes,j.source_id,
          j.source_size,j.input_file_hashes_json
        FROM ${jobsFrom} WHERE j.user_id=:userId
          ${visibleOnly ? `AND ${userJobSql("j")}` : ""}
          ${forProject ? `AND NOT (${closed})` : ""}
      ), job_usage AS (
        SELECT COALESCE(SUM(CASE WHEN j.status!='deleted' THEN j.output_size END),0) AS outputBytes,
        COALESCE(SUM(CASE WHEN j.status IN (${ACTIVE})
          THEN MAX(j.reserved_output_bytes-COALESCE(j.output_size,0),0) ELSE 0 END),0) AS reservedOutputBytes,
        COALESCE(SUM(CASE WHEN j.status!='deleted' AND j.source_id IS NULL THEN j.source_size END),0) AS legacyJobSourceBytes,
        COALESCE(SUM(CASE WHEN ${metadataCondition} THEN octet_length(j.input_file_hashes_json) END),0) AS inputFileHashesBytes,
        COALESCE(SUM(CASE WHEN ${closed} THEN octet_length(j.input_file_hashes_json) END),0) AS retainedManifestBytes
        FROM job_rows j
      ), preview_usage AS (
        SELECT COALESCE(SUM(p.reserved_bytes),0) AS previewReservationBytes
        FROM job_rows j ${join} ${previewQueueSql} p ON p.job_id=j.id
        WHERE p.status='running'
      ), source_map_usage AS (
        SELECT COALESCE(SUM(CASE WHEN ${metadataCondition} THEN octet_length(m.paths_json) END),0) AS sourceMapPathsBytes,
          COALESCE(SUM(CASE WHEN ${closed} THEN octet_length(m.paths_json) END),0) AS retainedSourceMapBytes
        FROM job_rows j ${join} artifacts a ON a.job_id=j.id
        ${join} pdf_source_maps m ON m.artifact_id=a.id
      )
      SELECT outputBytes,reservedOutputBytes,legacyJobSourceBytes,previewReservationBytes,
        inputFileHashesBytes+sourceMapPathsBytes AS jobMetadataBytes,
        retainedManifestBytes+retainedSourceMapBytes AS retainedJobMetadataBytes
      FROM job_usage CROSS JOIN preview_usage CROSS JOIN source_map_usage`,
      )
      .get(forProject ? { userId, projectId } : { userId }) as {
      outputBytes: number;
      reservedOutputBytes: number;
      legacyJobSourceBytes: number;
      jobMetadataBytes: number;
      retainedJobMetadataBytes: number;
      previewReservationBytes: number;
    };
  }

  statusCounts(): Array<{ status: JobStatus; count: number }> {
    return this.db
      .prepare(
        `SELECT status,COUNT(*) AS count FROM jobs WHERE ${userJobSql()} GROUP BY status`,
      )
      .all() as unknown as Array<{ status: JobStatus; count: number }>;
  }

  cancel(id: string, timestamp: string): number {
    // Work that has not started ends here, so record its completion and drop
    // the queue wait reason. Running work is finalized by its Worker.
    const immediate =
      "status IN ('reserved','uploading','queued','validating')";
    const waiting = `${immediate} AND error_code='HOST_RESOURCE_WAIT'`;
    return Number(
      this.db
        .prepare(
          `UPDATE jobs SET cancel_requested_at=?,updated_at=?,
      completed_at=CASE WHEN ${immediate} THEN ? ELSE completed_at END,
      error_code=CASE WHEN ${waiting} THEN NULL ELSE error_code END,
      error_message=CASE WHEN ${waiting} THEN NULL ELSE error_message END,
      render_status=CASE WHEN ${immediate} THEN 'canceled' ELSE render_status END,
      status=CASE WHEN ${immediate} THEN 'canceled' ELSE status END
      WHERE id=? AND status IN (${ACTIVE})`,
        )
        .run(timestamp, timestamp, timestamp, id).changes,
    );
  }

  restoreReservedAfterUploadFailure(id: string, timestamp: string): void {
    this.db
      .prepare(
        "UPDATE jobs SET status='reserved',updated_at=? WHERE id=? AND status='uploading'",
      )
      .run(timestamp, id);
  }

  markDeleting(id: string, timestamp: string): number {
    return Number(
      this.db
        .prepare(
          `UPDATE jobs AS j SET history_expired_at=NULL,outputs_expired=0,render_status=status,status='deleting',deletion_status='pending',
           deletion_attempts=0,deletion_error=NULL,deletion_next_attempt_at=NULL,updated_at=?
           WHERE id=? AND status IN (${TERMINAL}) AND NOT ${jobHasKeptOutputsSql}`,
        )
        .run(timestamp, id).changes,
    );
  }

  keptReason(id: string) {
    const row = this.db
      .prepare("SELECT reason FROM project_kept_jobs WHERE job_id=?")
      .get(id);
    return (row?.reason ?? null) as OwnedJobListRow["kept_reason"];
  }

  deletionProtection(id: string) {
    if (
      this.db
        .prepare(`SELECT 1 FROM jobs j WHERE id=? AND ${jobIsFinalSql}`)
        .get(id)
    )
      return {
        code: "FINAL_VERSION_PROTECTED",
        message: "Clear the Project's final version before deleting this Job",
      } as const;
    if (this.keptReason(id))
      return {
        code: "OUTPUTS_PROTECTED",
        message:
          "Release the retained Project outputs before deleting this Job",
      } as const;
    return undefined;
  }

  insertReserved(input: {
    id: string;
    userId: string;
    serviceAccountId: string;
    apiKeyId: string;
    rendererVersion: string;
    sourceSize: number;
    sourceSha256: string;
    timestamp: string;
    sourceId?: string;
    entrypoint?: string;
    projectRevisionId?: string;
    outputs?: readonly RenderOutput[];
    engine?: RenderEngine;
    reservedOutputBytes: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,source_id,entrypoint,project_revision_id,outputs_json,engine,reserved_output_bytes,
      artifact_retention_hours,auxiliary_retention_hours,source_retention_hours,log_retention_hours,job_history_retention_days,preview_origin,log_origin,artifact_origin,source_origin)
      VALUES (?,?,?,?, 'reserved',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        input.id,
        input.userId,
        input.serviceAccountId,
        input.apiKeyId,
        input.rendererVersion,
        input.sourceSize,
        input.sourceSha256,
        input.timestamp,
        input.timestamp,
        input.sourceId ?? null,
        input.entrypoint ?? "main.tex",
        input.projectRevisionId ?? null,
        JSON.stringify(input.outputs ?? ["pdf"]),
        input.engine ?? defaultRenderEngine,
        input.reservedOutputBytes,
        ...this.newJobRetention(input.userId, input.projectRevisionId),
      );
  }

  insertQueued(input: {
    id: string;
    userId: string;
    serviceAccountId: string;
    apiKeyId: string;
    rendererVersion: string;
    sourceId: string;
    entrypoint: string;
    timestamp: string;
    retryOfJobId?: string;
    projectRevisionId?: string;
    outputs?: readonly RenderOutput[];
    engine?: RenderEngine;
    reservedOutputBytes: number;
  }): number {
    return Number(
      this.db
        .prepare(
          `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,
      created_at,updated_at,queued_at,retry_of_job_id,source_id,entrypoint,project_revision_id,outputs_json,engine,reserved_output_bytes,
      artifact_retention_hours,auxiliary_retention_hours,source_retention_hours,log_retention_hours,job_history_retention_days,preview_origin,log_origin,artifact_origin,source_origin)
      SELECT ?,?,?,?,'queued',?,s.size,s.sha256,?,?,?,?,s.id,?,?,?,?,?,?,?,?,?,?,?,?,?,?
      FROM sources s WHERE s.id=? AND s.owner_user_id=? AND ${readySourceSql("s")}`,
        )
        .run(
          input.id,
          input.userId,
          input.serviceAccountId,
          input.apiKeyId,
          input.rendererVersion,
          input.timestamp,
          input.timestamp,
          input.timestamp,
          input.retryOfJobId ?? null,
          input.entrypoint,
          input.projectRevisionId ?? null,
          JSON.stringify(input.outputs ?? ["pdf"]),
          input.engine ?? defaultRenderEngine,
          input.reservedOutputBytes,
          ...this.newJobRetention(input.userId, input.projectRevisionId),
          input.sourceId,
          input.userId,
          input.timestamp,
        ).changes,
    );
  }

  insertDraftRender(input: {
    id: string;
    userId: string;
    serviceAccountId: string;
    apiKeyId: string;
    rendererVersion: string;
    manifestSha256: string;
    entrypoint: string;
    engine: RenderEngine;
    timestamp: string;
    reservedOutputBytes: number;
  }): void {
    const value = this.retentionValues();
    this.db
      .prepare(
        `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,
       created_at,updated_at,queued_at,entrypoint,engine,reserved_output_bytes,
       artifact_retention_hours,draft_preview_keep_generations,draft_preview_max_retained_bytes_per_project,
       draft_retention_policy_revision)
       VALUES (?,?,?,?,'queued',?,0,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        input.id,
        input.userId,
        input.serviceAccountId,
        input.apiKeyId,
        input.rendererVersion,
        input.manifestSha256,
        input.timestamp,
        input.timestamp,
        input.timestamp,
        input.entrypoint,
        input.engine,
        input.reservedOutputBytes,
        value("draft_preview_retention_hours"),
        value("draft_preview_keep_generations"),
        value("draft_preview_max_retained_bytes_per_project"),
        new SettingsRepository(this.db).value(
          draftRetentionPolicyRevisionKey,
          0,
        ),
      );
  }

  insertRetry(input: {
    id: string;
    source: JobRow;
    rendererVersion: string;
    timestamp: string;
    reservedOutputBytes: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,
      created_at,updated_at,queued_at,retry_of_job_id,source_id,entrypoint,project_revision_id,outputs_json,engine,reserved_output_bytes,
      artifact_retention_hours,auxiliary_retention_hours,source_retention_hours,log_retention_hours,job_history_retention_days,preview_origin,log_origin,artifact_origin,source_origin) VALUES (?,?,?,?, 'queued',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        input.id,
        input.source.user_id,
        input.source.service_account_id,
        input.source.api_key_id,
        input.rendererVersion,
        input.source.source_size,
        input.source.source_sha256,
        input.timestamp,
        input.timestamp,
        input.timestamp,
        input.source.id,
        input.source.source_id,
        input.source.entrypoint,
        input.source.project_revision_id,
        input.source.outputs_json,
        input.source.engine,
        input.reservedOutputBytes,
        ...this.newJobRetention(
          input.source.user_id,
          input.source.project_revision_id,
        ),
      );
    const profile = this.reproducibility(input.source.id);
    if (profile)
      this.setReproducibility(
        input.id,
        profile.mode,
        profile.mode === "latest"
          ? Math.floor(Date.parse(input.timestamp) / 1000)
          : profile.epochSeconds,
      );
  }

  recordStageObservation(input: {
    jobId: string;
    stage: "pdf" | "svg";
    generation: number;
    queueWaitMs?: number | null | undefined;
    svgAttempt?: number;
    errorCode?: string | null;
    rendererMs: number | null;
    validationMs?: number;
    publicationMs?: number;
    sourcePrepareMs?: number;
    workCacheUsed?: boolean;
    draftWorkCacheVersion?: number;
    containerSample?: object | undefined;
    telemetry?: RendererStageTelemetry | undefined;
  }) {
    // Older rows contain a bare cgroup sample. New rows can carry the
    // additional Runtime observations in the same generation-fenced record.
    const sample =
      input.telemetry !== undefined ||
      input.draftWorkCacheVersion !== undefined ||
      input.queueWaitMs !== undefined ||
      input.svgAttempt !== undefined ||
      input.errorCode !== undefined
        ? {
            version: 1,
            containerSample: input.containerSample ?? null,
            telemetry: input.telemetry ?? null,
            queueWaitMs: input.queueWaitMs,
            svgAttempt: input.svgAttempt,
            errorCode: input.errorCode,
            draftWorkCacheVersion: input.draftWorkCacheVersion,
          }
        : input.containerSample;
    this.db
      .prepare(
        `INSERT INTO job_stage_observations VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(job_id,stage) DO UPDATE SET generation=excluded.generation,
       renderer_wall_ms=excluded.renderer_wall_ms,validation_wall_ms=excluded.validation_wall_ms,
       publication_wall_ms=excluded.publication_wall_ms,source_prepare_wall_ms=excluded.source_prepare_wall_ms,
       work_cache_used=excluded.work_cache_used,container_sample_json=excluded.container_sample_json WHERE excluded.generation>job_stage_observations.generation`,
      )
      .run(
        input.jobId,
        input.stage,
        input.generation,
        input.rendererMs,
        input.validationMs ?? null,
        input.publicationMs ?? null,
        input.sourcePrepareMs ?? null,
        input.workCacheUsed === undefined ? null : Number(input.workCacheUsed),
        sample === undefined ? null : JSON.stringify(sample),
      );
  }

  stageObservations(jobId: string) {
    return this.db
      .prepare(
        `SELECT stage,generation,renderer_wall_ms AS rendererMs,validation_wall_ms AS validationMs,
       publication_wall_ms AS publicationMs,source_prepare_wall_ms AS sourcePrepareMs,
       work_cache_used AS cache,container_sample_json AS sample FROM job_stage_observations WHERE job_id=? ORDER BY stage`,
      )
      .all(jobId)
      .map((record) => {
        const { cache, sample, ...row } = record as {
          stage: "pdf" | "svg";
          generation: number;
          rendererMs: number | null;
          validationMs: number | null;
          publicationMs: number | null;
          sourcePrepareMs: number | null;
          cache: number | null;
          sample: string | null;
        };
        const payload: unknown = sample === null ? null : JSON.parse(sample);
        const extended =
          typeof payload === "object" &&
          payload !== null &&
          "version" in payload &&
          payload.version === 1 &&
          "containerSample" in payload &&
          "telemetry" in payload
            ? (payload as {
                containerSample: unknown;
                telemetry: RendererStageTelemetry | null;
                queueWaitMs?: number | null;
                svgAttempt?: number;
                errorCode?: string | null;
              })
            : undefined;
        return {
          ...row,
          workCacheUsed: cache === null ? null : cache === 1,
          containerSample: extended ? extended.containerSample : payload,
          telemetry: extended?.telemetry,
          queueWaitMs: extended?.queueWaitMs ?? null,
          svgAttempt: extended?.svgAttempt ?? null,
          ...(extended?.errorCode !== undefined && {
            errorCode: extended.errorCode,
          }),
        };
      });
  }

  setReproducibility(
    jobId: string,
    mode: "fixed" | "latest",
    epochSeconds: number,
  ) {
    this.db
      .prepare(
        "INSERT INTO job_reproducibility(job_id,mode,epoch_seconds,policy_version) VALUES (?,?,?,2)",
      )
      .run(jobId, mode, epochSeconds);
  }

  reproducibility(jobId: string) {
    return this.db
      .prepare(
        "SELECT mode,epoch_seconds AS epochSeconds,policy_version AS policyVersion FROM job_reproducibility WHERE job_id=?",
      )
      .get(jobId) as
      (RecordedDateProfile & { policyVersion: 1 | 2 }) | undefined;
  }

  inputFileHashes(jobId: string): RenderManifestInputFiles | null {
    const row = this.db
      .prepare("SELECT input_file_hashes_json FROM jobs WHERE id=?")
      .get(jobId) as { input_file_hashes_json: string | null } | undefined;
    const json = row?.input_file_hashes_json;
    if (json == null) return null;
    const manifest = renderManifestInputFilesSchema.parse(JSON.parse(json));
    if (Buffer.byteLength(json) <= renderManifestInputFileBytesLimit)
      return manifest;
    return (
      serializeInputFileHashes(manifest, renderManifestInputFileBytesLimit)
        ?.manifest ?? null
    );
  }

  // Returns whether this Job already recorded its input. The conditional
  // update preserves concurrent artifact retirement and any newer value.
  normalizeInputFileHashes(jobId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT CASE WHEN octet_length(input_file_hashes_json)>?
          THEN input_file_hashes_json END AS oversized
         FROM jobs WHERE id=? AND status!='deleted' AND input_file_hashes_json IS NOT NULL`,
      )
      .get(renderManifestInputFileBytesLimit, jobId) as
      { oversized: string | null } | undefined;
    if (row === undefined) return false;
    if (row.oversized !== null) {
      const manifest = renderManifestInputFilesSchema.parse(
        JSON.parse(row.oversized),
      );
      const bounded = serializeInputFileHashes(
        manifest,
        renderManifestInputFileBytesLimit,
      );
      this.db
        .prepare(
          "UPDATE jobs SET input_file_hashes_json=? WHERE id=? AND status!='deleted' AND input_file_hashes_json=?",
        )
        .run(bounded?.json ?? null, jobId, row.oversized);
      return bounded !== null;
    }
    return true;
  }

  normalizeRetainedInputFileHashes(batchSize: number): void {
    const rows = this.db
      .prepare(
        `SELECT id FROM jobs WHERE status!='deleted'
         AND octet_length(input_file_hashes_json)>? LIMIT ?`,
      )
      .all(renderManifestInputFileBytesLimit, batchSize) as { id: string }[];
    for (const { id } of rows) this.normalizeInputFileHashes(id);
  }

  // The caller holds an immediate transaction for the quota check and write.
  recordInputFileHashes(
    jobId: string,
    workerId: string,
    generation: number,
    inputFiles: RenderManifestInputFiles,
    defaultUserStorageBytes: number,
  ): void {
    const eligible = `id=? AND lease_owner=? AND lease_generation=?
      AND status='validating' AND input_file_hashes_json IS NULL`;
    const key = [jobId, workerId, generation] as const;
    const owner = this.db
      .prepare(`SELECT user_id FROM jobs WHERE ${eligible}`)
      .get(...key) as { user_id: string } | undefined;
    if (!owner) return;
    const maximum = Math.min(
      renderManifestInputFileBytesLimit,
      this.storageHeadroomForUser(owner.user_id, defaultUserStorageBytes),
    );
    if (maximum <= 0) return;
    const bounded = serializeInputFileHashes(
      renderManifestInputFilesSchema.parse(inputFiles),
      maximum,
    );
    if (bounded === null) return;
    this.db
      .prepare(`UPDATE jobs SET input_file_hashes_json=? WHERE ${eligible}`)
      .run(bounded.json, ...key);
  }

  findRetrySource(id: string): JobRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM jobs j WHERE j.id=? AND ${userJobSql("j")} AND ${retryableJobSql}`,
      )
      .get(id) as unknown as JobRow | undefined;
  }

  listOwned(userId: string, limit = 200): JobRow[] {
    return this.db
      .prepare(
        `SELECT id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,
        created_at,updated_at,queued_at,started_at,completed_at,exit_code,error_code,error_message,output_size,
        cancel_requested_at,retry_of_job_id,lease_owner,lease_expires_at,heartbeat_at,lease_generation,deleted_at,source_id,entrypoint,project_revision_id,outputs_json,engine,runtime_digest,reserved_output_bytes,
        render_status,deletion_status,deletion_attempts,deletion_error,deletion_next_attempt_at,artifact_retention_hours,auxiliary_retention_hours,log_retention_hours
        FROM jobs WHERE user_id=? AND ${userJobSql()} AND deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM job_draft_inputs d WHERE d.job_id=jobs.id)
        ORDER BY created_at DESC LIMIT ?`,
      )
      .all(userId, limit) as unknown as JobRow[];
  }

  historyDays() {
    return this.retentionValues()("job_history_retention_days");
  }

  // An explicit history deletion also retires the retry recipe. Keep physical
  // cleanup state, retry deadlines and Source references intact.
  hideExpired(id: string, userId: string) {
    return this.db
      .prepare(
        `UPDATE jobs SET history_expired_at=NULL,outputs_expired=0
      WHERE id=? AND user_id=? AND history_expired_at IS NOT NULL`,
      )
      .run(id, userId).changes;
  }

  /** User-facing job history with the Project/Revision resolved in one query. */
  listOwnedPage(
    userId: string,
    options: {
      cursor?: string | undefined;
      limit?: number | undefined;
      status?: JobStatus | undefined;
      history?: boolean;
      retentionHours?: number | undefined;
      projectId?: string | undefined;
      sourceId?: string | undefined;
    } = {},
  ): Page<OwnedJobListRow> {
    // Filter the App's displayed status before pagination, even between
    // the output deadline and the cleanup run that records history_expired_at.
    const filterHistory = options.history && options.status;
    const statusSql = filterHistory
      ? `CASE WHEN j.history_expired_at IS NOT NULL OR
          (j.status IN (${TERMINAL}) AND NOT ${jobHasKeptOutputsSql}
            AND ${jobArtifactExpirySql}<=:artifactNow) THEN 'expired' ELSE j.status END`
      : "CASE WHEN j.history_expired_at IS NULL THEN j.status ELSE 'expired' END";
    // Match the archive manifest and revision checks using the page joins.
    // A missing project must never fall back to the one-off Source.
    const bundleSource = options.sourceId
      ? `, input.sha256=j.source_sha256 AND input.size=j.source_size AND
           CASE WHEN j.project_revision_id IS NULL THEN input.one_off_download=1
           ELSE p.id IS NOT NULL AND r.source_id=j.source_id
             AND r.entrypoint=j.entrypoint AND r.engine=j.engine
             AND input.storage_key='sources/' || input.id || '/source.zip'
           END AS bundle_source_matches`
      : "";
    const limit = options.limit ?? 50,
      cursor = decodePageCursor(options.cursor, ["createdAt", "id"]),
      condition =
        (options.status ? ` AND (${statusSql})=?` : "") +
        (options.projectId ? " AND p.id=?" : "") +
        (options.sourceId ? " AND j.source_id=?" : "") +
        (cursor
          ? " AND (j.created_at < ? OR (j.created_at = ? AND j.id < ?))"
          : ""),
      params = [
        userId,
        ...(options.status ? [options.status] : []),
        ...(options.projectId ? [options.projectId] : []),
        ...(options.sourceId ? [options.sourceId] : []),
        ...(cursor ? [cursor.createdAt, cursor.createdAt, cursor.id] : []),
        limit + 1,
      ],
      rows = this.db
        .prepare(
          `SELECT j.id,j.user_id,j.service_account_id,j.status,j.source_size,j.created_at,j.updated_at,
             j.error_code,j.source_id,j.entrypoint,j.engine,j.project_revision_id,
             j.retry_of_job_id,j.outputs_json,j.runtime_digest,
             (SELECT ${jobCredentialId("k")} FROM api_keys k WHERE k.id=j.api_key_id) AS credential_owner_id,
             j.api_key_id,j.completed_at,j.artifact_retention_hours,j.history_expired_at,j.job_history_retention_days,
             j.artifact_origin,j.preview_origin,j.log_origin,j.auxiliary_retention_hours,j.log_retention_hours,
             EXISTS(SELECT 1 FROM artifact_download_leases l WHERE l.job_id=j.id AND l.expires_at>?) AS downloading,
             ${jobIsFinalSql} AS is_final,
             ${retryableJobSql} AS retryable,
             (SELECT reason FROM project_kept_jobs WHERE job_id=j.id) AS kept_reason,
             EXISTS(SELECT 1 FROM sources s WHERE s.id=j.source_id AND s.owner_user_id=j.user_id
               AND (j.outputs_expired=0 OR (s.sha256=j.source_sha256 AND s.size=j.source_size))
               AND s.purpose='user' AND ${readySourceSql("s")}) AS source_ready,
             p.id AS project_id,p.display_name AS project_name,
             r.display_name AS revision_display_name${bundleSource}
           FROM jobs j
           ${options.sourceId ? "JOIN sources input ON input.id=j.source_id AND input.owner_user_id=j.user_id AND input.purpose='user'" : ""}
           LEFT JOIN project_revisions r ON r.id=j.project_revision_id
           LEFT JOIN projects p ON p.id=r.project_id AND p.owner_user_id=j.user_id AND p.deleted_at IS NULL
           WHERE j.user_id=? AND ${userJobSql("j")} AND ${
             options.history
               ? "((j.deletion_status='retained' AND j.status NOT IN ('deleted','deleting') AND j.deleted_at IS NULL) OR j.history_expired_at IS NOT NULL)"
               : "j.deleted_at IS NULL"
           }
             AND NOT EXISTS (SELECT 1 FROM job_draft_inputs d WHERE d.job_id=j.id)${condition}
           ORDER BY j.created_at DESC,j.id DESC LIMIT ?`,
        )
        .all(
          filterHistory
            ? artifactAvailabilityParameters({
                retentionHours: options.retentionHours ?? 24,
              })
            : {},
          new Date().toISOString(),
          new Date().toISOString(),
          ...params,
        ) as unknown as OwnedJobListRow[];
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const last = rows.at(-1);
    return {
      items: rows,
      hasMore,
      nextCursor:
        hasMore && last !== undefined
          ? encodePageCursor({ createdAt: last.created_at, id: last.id })
          : null,
    };
  }

  /** First page of each revision's history, fetched with one window query. */
  listSummariesForRevisions(
    revisionIds: readonly string[],
    limit = 50,
  ): Map<string, RevisionJobSummary[]> {
    const result = new Map<string, RevisionJobSummary[]>();
    if (revisionIds.length === 0) return result;
    const placeholders = revisionIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `WITH ranked AS (
           SELECT j.id,j.project_revision_id,j.status,j.created_at,j.updated_at,j.retry_of_job_id,j.error_code,j.outputs_json,j.engine,j.runtime_digest,
             j.service_account_id,j.user_id,
             (SELECT ${jobCredentialId("k")} FROM api_keys k WHERE k.id=j.api_key_id) AS credential_owner_id,
             ROW_NUMBER() OVER (
               PARTITION BY j.project_revision_id
               ORDER BY j.created_at DESC,j.id DESC
             ) AS row_number
           FROM jobs j
           WHERE j.project_revision_id IN (${placeholders}) AND ${userJobSql("j")} AND j.deleted_at IS NULL
         )
         SELECT id,project_revision_id,status,created_at,updated_at,retry_of_job_id,error_code,outputs_json,engine,runtime_digest,
           service_account_id,user_id,credential_owner_id
         FROM ranked WHERE row_number<=?
         ORDER BY project_revision_id,created_at DESC,id DESC`,
      )
      .all(...revisionIds, limit) as unknown as Array<
      RevisionJobSummary & { project_revision_id: string }
    >;
    for (const row of rows) {
      const list = result.get(row.project_revision_id) ?? [];
      list.push({
        id: row.id,
        status: row.status,
        created_at: row.created_at,
        updated_at: row.updated_at,
        retry_of_job_id: row.retry_of_job_id,
        error_code: row.error_code,
        outputs_json: row.outputs_json,
        engine: row.engine,
        runtime_digest: row.runtime_digest,
        service_account_id: row.service_account_id,
        user_id: row.user_id,
        credential_owner_id: row.credential_owner_id,
      });
      result.set(row.project_revision_id, list);
    }
    return result;
  }

  countForRevisions(revisionIds: readonly string[]): Map<string, number> {
    const result = new Map<string, number>();
    if (revisionIds.length === 0) return result;
    const placeholders = revisionIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT project_revision_id,COUNT(*) AS count FROM jobs
         WHERE project_revision_id IN (${placeholders}) AND ${userJobSql()} AND deleted_at IS NULL
         GROUP BY project_revision_id`,
      )
      .all(...revisionIds) as unknown as Array<{
      project_revision_id: string;
      count: number;
    }>;
    for (const row of rows) result.set(row.project_revision_id, row.count);
    return result;
  }

  listForRevisionPage(
    revisionId: string,
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ): Page<RevisionJobSummary> {
    const limit = options.limit ?? 50,
      cursor = decodePageCursor(options.cursor, ["createdAt", "id"]),
      condition = cursor
        ? " AND (created_at < ? OR (created_at = ? AND id < ?))"
        : "",
      params: Array<string | number> = cursor
        ? [revisionId, cursor.createdAt, cursor.createdAt, cursor.id, limit + 1]
        : [revisionId, limit + 1],
      rows = this.db
        .prepare(
          `SELECT id,status,created_at,updated_at,retry_of_job_id,error_code,outputs_json,engine,runtime_digest,service_account_id,user_id,
             (SELECT ${jobCredentialId("k")} FROM api_keys k WHERE k.id=jobs.api_key_id) AS credential_owner_id
           FROM jobs WHERE project_revision_id=? AND ${userJobSql()} AND deleted_at IS NULL${condition}
           ORDER BY created_at DESC,id DESC LIMIT ?`,
        )
        .all(...params) as unknown as RevisionJobSummary[];
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const last = rows.at(-1);
    return {
      items: rows,
      hasMore,
      nextCursor:
        hasMore && last !== undefined
          ? encodePageCursor({ createdAt: last.created_at, id: last.id })
          : null,
    };
  }

  attachProjectRevision(jobId: string, revisionId: string): number {
    return Number(
      this.db
        .prepare(
          `UPDATE jobs SET project_revision_id=? WHERE id=?
           AND (project_revision_id IS NULL OR project_revision_id=?)`,
        )
        .run(revisionId, jobId, revisionId).changes,
    );
  }

  forRevision(revisionId: string): JobRow[] {
    return this.db
      .prepare(
        `SELECT id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,
        created_at,updated_at,queued_at,started_at,completed_at,exit_code,error_code,error_message,output_size,
        cancel_requested_at,retry_of_job_id,lease_owner,lease_expires_at,heartbeat_at,lease_generation,deleted_at,source_id,entrypoint,project_revision_id,outputs_json,engine,runtime_digest,reserved_output_bytes,
        render_status,deletion_status,deletion_attempts,deletion_error,deletion_next_attempt_at,artifact_retention_hours,auxiliary_retention_hours,log_retention_hours
        FROM jobs WHERE project_revision_id=? AND ${userJobSql()} AND deleted_at IS NULL ORDER BY created_at DESC`,
      )
      .all(revisionId) as unknown as JobRow[];
  }

  listBySourcePage(
    sourceId: string,
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ): Page<SourceJobSummary> {
    const limit = options.limit ?? 50,
      cursor = decodePageCursor(options.cursor, ["createdAt", "id"]),
      condition = cursor
        ? " AND (created_at < ? OR (created_at = ? AND id < ?))"
        : "",
      params: Array<string | number> = cursor
        ? [sourceId, cursor.createdAt, cursor.createdAt, cursor.id, limit + 1]
        : [sourceId, limit + 1],
      rows = this.db
        .prepare(
          `SELECT id,status,entrypoint,engine,created_at,updated_at,retry_of_job_id,error_code
           FROM jobs WHERE source_id=? AND ${userJobSql()} AND deleted_at IS NULL${condition}
           ORDER BY created_at DESC,id DESC LIMIT ?`,
        )
        .all(...params) as unknown as SourceJobSummary[];
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const last = rows.at(-1);
    return {
      items: rows,
      hasMore,
      nextCursor:
        hasMore && last !== undefined
          ? encodePageCursor({ createdAt: last.created_at, id: last.id })
          : null,
    };
  }

  outputs(row: Pick<JobRow, "outputs_json">): RenderOutput[] {
    const value: unknown = JSON.parse(row.outputs_json);
    if (
      !Array.isArray(value) ||
      value.length < 1 ||
      value.length > 2 ||
      value.some((item) => item !== "pdf" && item !== "svg") ||
      !value.includes("pdf") ||
      new Set(value).size !== value.length
    )
      throw new Error("Stored render outputs are invalid");
    return value as RenderOutput[];
  }
}
