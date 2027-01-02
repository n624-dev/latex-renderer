#!/usr/bin/env node
import {
  retentionSettingDefinitions,
  resolveSettingDefinition,
} from "../../packages/server-setup-core/src/runtime-settings.mjs";
import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import {
  collectionFiles,
  recordCollection,
} from "../../packages/database/dist/reviewed-retention.js";
import {
  auditPrunedKey,
  installAuditOutcomes,
} from "../../packages/database/dist/audit-outcomes.js";
import { SecurityRepository } from "../../packages/database/dist/repositories/security.js";
import {
  ArtifactsRepository,
  artifactStoragePath,
} from "../../packages/database/dist/repositories/artifacts.js";
import { pruneServiceDiagnostics } from "./service-diagnostics.mjs";
import {
  artifactAvailabilityParameters,
  artifactExpirySql,
  jobArtifactExpirySql,
  jobHasKeptOutputsSql,
} from "../../packages/database/dist/artifact-availability.js";
import {
  auxiliaryCleanupEligibleSql,
  cleanupTerminalJobStatuses as terminalStatuses,
  jobCleanupEligibleSql,
  readCleanupBacklog,
  sourceCleanupEligibleAtSql,
  sourceCleanupEligibleSql,
} from "../../packages/database/dist/cleanup-backlog.js";
import {
  sourceExpirySql,
  sourceReferenceCountSql,
} from "../../packages/database/dist/source-lifecycle.js";
import {
  StorageFileMismatchError,
  verifyStorageFile,
} from "../../packages/database/dist/storage-file.js";
import { scrubDeletedProjectContent } from "../../packages/database/dist/project-document-state.js";
import { reclaimZipIntake } from "../../packages/zip-validation/dist/intake.js";
import { JobsRepository } from "../../packages/database/dist/repositories/jobs.js";
import { expireSignInRequests } from "../../packages/database/dist/sign-in-requests.js";
import { collectFonts } from "../../packages/database/dist/font-cleanup.js";
import { releaseDeletedProjectFonts } from "../../packages/database/dist/font-selection.js";
import { collectSourceTrees } from "./source-tree-gc.mjs";
import {
  claimUnprotectedSources,
  withBackupFontProtection,
  withBackupJobProtection,
} from "./backup-source-protection.mjs";
import {
  cleanupRecords,
  createStartCheck,
  verificationIsRunning,
  decideStart,
  readWorkRecords,
  saveWorkRecord,
} from "./management-work.mjs";
import { syncDirectory, syncRemovedAncestors } from "./durable-storage.mjs";
import { acquireInheritedMutationLockForPath } from "./inherited-mutation-lock.mjs";
import {
  readAuditCheckpoint,
  validateAuditCheckpoint,
} from "./audit-checkpoint.mjs";
import {
  boundedIntegerEnvironment,
  positiveIntegerEnvironment,
} from "./environment.mjs";

const databasePath = required("DATABASE_PATH");
const storageRoot = required("STORAGE_ROOT");
const cleanupBatchSize = 100;
const maxBatchesPerKind = 2;
const cleanupFollowUpExitStatus = 75;
const uploadRecoveryDeadline = "9999-12-31T23:59:59.999Z";
const uploadRecoveryOwnerPrefix = "recovery:";
const cleanupDeadline =
  performance.now() + positive("CLEANUP_MAX_RUN_SECONDS", 600) * 1000;
let budgetStopped = false;
const artifactHours = positive("ARTIFACT_RETENTION_HOURS", 24);
const draftHours = Math.min(
  artifactHours,
  positive("DRAFT_PREVIEW_RETENTION_HOURS", artifactHours),
);
const draftGenerations = boundedIntegerEnvironment(
  process.env,
  "DRAFT_PREVIEW_KEEP_GENERATIONS",
  3,
  0,
  1000,
);
const draftProjectBytes = boundedIntegerEnvironment(
  process.env,
  "DRAFT_PREVIEW_MAX_RETAINED_BYTES_PER_PROJECT",
  32 * 1024 ** 2,
  0,
  Number.MAX_SAFE_INTEGER,
);
const historyDays = positive("JOB_HISTORY_RETENTION_DAYS", 30);
const auditPruneBatchSize = boundedIntegerEnvironment(
  process.env,
  "AUDIT_PRUNE_BATCH_SIZE",
  10_000,
  1,
  100_000,
);
const auditCheckpointPath =
  process.env.AUDIT_EXPORT_CHECKPOINT ??
  join(dirname(databasePath), "audit", "export.checkpoint");
const db = new DatabaseSync(databasePath, {
  enableForeignKeyConstraints: true,
});
db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON");
// Resolve the current schema before any filesystem deletion. An interrupted
// application migration must not erase outputs while SQL still cannot retire them.
db.prepare(`SELECT jobs.reviewed_cleanup,sources.reviewed_cleanup,jobs.outputs_expired,jobs.artifact_retention_hours,jobs.source_retention_hours,
  jobs.auxiliary_retention_hours,jobs.log_retention_hours,
  jobs.history_expired_at,jobs.job_history_retention_days,jobs.draft_preview_keep_generations,
  jobs.draft_preview_max_retained_bytes_per_project,jobs.draft_retention_policy_revision,
  jobs.was_project_final,sources.render_retained_until,sources.deletion_origin,project_final_versions.job_id,
  job_preview_variants.status,project_kept_jobs.job_id
  FROM jobs,sources,project_final_versions,job_preview_variants,project_kept_jobs LIMIT 0`);
installAuditOutcomes(db);
const liveSettings = retentionSettingDefinitions(process.env);
function liveDays(key) {
  return resolveSettingDefinition(
    key,
    liveSettings[key],
    db.prepare("SELECT value_json FROM system_settings WHERE key=?").get(key),
  ).value;
}
function historyCutoff(key) {
  const cutoff = Date.now() - liveDays(key) * 86_400_000;
  // Older installations can have lifetimes longer than the Date range.
  return cutoff < Date.parse("0000-01-01T00:00:00.000Z")
    ? ""
    : new Date(cutoff).toISOString();
}
const deleteDraftCacheAccounting = db.prepare(
  "DELETE FROM draft_work_cache WHERE job_id=?",
);
const retireJob = db.prepare(
  `UPDATE jobs SET status='deleted',deletion_status='deleted',deletion_error=NULL,
   deletion_next_attempt_at=NULL,input_file_hashes_json=NULL,deleted_at=?,updated_at=?
   WHERE id=? AND status='deleting' AND deletion_status='deleting'`,
);
const selectDeletedProjectBatch = db.prepare(
  `SELECT id FROM projects WHERE deleted_at IS NOT NULL AND document_content_scrubbed=0
   ORDER BY deleted_at,id LIMIT ?`,
);

try {
  await pruneServiceDiagnostics(storageRoot);
} catch {
  console.error(
    JSON.stringify({ event: "service_diagnostics.cleanup_failed" }),
  );
}
const itemFailures = [];
let itemFailureCount = 0;
const now = new Date().toISOString();
try {
  await collectSourceTrees(db, storageRoot);
} catch {
  recordFailure(
    "source-tree-gc",
    "bounded-cache",
    new Error("Source tree collection failed"),
  );
}
const [staleJobUploadsRecovered, staleSourceUploadsRecovered] =
  await recoverUploadClaims(now);
try {
  await reclaimZipIntake(storageRoot);
} catch (error) {
  recordFailure("zip-intake", "workspaces", error);
}
const reservationCutoff = new Date(
  Date.now() - positive("UPLOAD_RESERVATION_MINUTES", 30) * 60_000,
).toISOString();
db.prepare(
  `UPDATE jobs SET status='expired',render_status='expired',completed_at=?,updated_at=?,error_code='UPLOAD_EXPIRED'
  WHERE status IN ('reserved','uploading') AND updated_at<?
  AND NOT EXISTS (SELECT 1 FROM used_nonces n WHERE n.job_id=jobs.id
                  AND n.state='claimed')`,
).run(now, now, reservationCutoff);
db.prepare(
  `UPDATE used_nonces SET state='expired',claim_owner=NULL,claimed_at=NULL,claim_expires_at=NULL
   WHERE expires_at<? AND state IN ('unused','released')`,
).run(now);
db.prepare(
  `UPDATE sources SET status='expired',updated_at=? WHERE status IN ('reserved','uploading') AND expires_at<?
   AND NOT EXISTS (SELECT 1 FROM source_upload_nonces n WHERE n.source_id=sources.id
                   AND n.state='claimed')
   AND NOT EXISTS (SELECT 1 FROM jobs j JOIN used_nonces n ON n.job_id=j.id
                   WHERE j.source_id=sources.id AND n.state='claimed')`,
).run(now, now);
db.prepare(
  `UPDATE source_upload_nonces SET state='expired',claim_owner=NULL,claimed_at=NULL,claim_expires_at=NULL
   WHERE expires_at<? AND state IN ('unused','released')`,
).run(now);
db.prepare("DELETE FROM artifact_download_leases WHERE expires_at<=?").run(now);
db.prepare("DELETE FROM source_download_leases WHERE expires_at<=?").run(now);
db.prepare(
  "DELETE FROM used_nonces WHERE expires_at<? AND state!='claimed'",
).run(now);
db.prepare(
  "DELETE FROM source_upload_nonces WHERE expires_at<? AND state!='claimed'",
).run(now);
// Older records can use a UTC offset, so compare times instead of text.
db.function("timestamp_ms", (value) => Date.parse(value));
db.prepare("DELETE FROM revoked_tickets WHERE timestamp_ms(expires_at)<?").run(
  Date.parse(now),
);
db.exec("BEGIN IMMEDIATE");
try {
  expireSignInRequests(db, now);
  db.exec("COMMIT");
} catch (error) {
  db.exec("ROLLBACK");
  throw error;
}
const security = new SecurityRepository(db);
for (;;) {
  if (performance.now() >= cleanupDeadline) {
    budgetStopped = true;
    break;
  }
  if (
    security.deleteExpiredIdempotency(now, cleanupBatchSize) < cleanupBatchSize
  )
    break;
}
const remoteLoginContinuationsDeleted = Number(
  db
    .prepare("DELETE FROM remote_mcp_login_continuations WHERE expires_at<=?")
    .run(now).changes,
);
const remoteCodesDeleted = Number(
    db
      .prepare("DELETE FROM remote_mcp_authorization_codes WHERE expires_at<=?")
      .run(now).changes,
  ),
  remoteTokensDeleted = Number(
    db
      .prepare(
        "DELETE FROM remote_mcp_tokens WHERE expires_at<=? OR revoked_at IS NOT NULL",
      )
      .run(now).changes,
  ),
  remoteFamiliesDeleted = Number(
    db
      .prepare(
        `DELETE FROM remote_mcp_token_families
         WHERE (expires_at<=? OR revoked_at IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM remote_mcp_tokens WHERE family_id=remote_mcp_token_families.id)`,
      )
      .run(now).changes,
  ),
  sourceRefsDeleted = Number(
    db
      .prepare(
        "DELETE FROM source_refs WHERE expires_at<=? OR revoked_at IS NOT NULL",
      )
      .run(now).changes,
  ),
  rateWindowsDeleted = Number(
    db
      .prepare("DELETE FROM remote_mcp_rate_limits WHERE window_start<?")
      .run(new Date(Date.now() - 2 * 3_600_000).toISOString()).changes,
  );

let deletedProjectsScrubbed = 0;
for (const row of selectDeletedProjectBatch.all(cleanupBatchSize)) {
  if (performance.now() >= cleanupDeadline) {
    budgetStopped = true;
    break;
  }
  const id = String(row.id);
  try {
    db.exec("BEGIN IMMEDIATE");
    const scrubbed = scrubDeletedProjectContent(db, id);
    db.exec("COMMIT");
    if (scrubbed) deletedProjectsScrubbed += 1;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    recordFailure("deleted-project-scrub", id, error);
  }
}

// Releases before this cleanup left these pins behind on deletion.
try {
  releaseDeletedProjectFonts(db);
} catch (error) {
  recordFailure("deleted-project-fonts", "revisions", error);
}

const jobCleanupParameters = (timestamp) => ({
  ...artifactAvailabilityParameters({
    retentionHours: artifactHours,
    now: Date.parse(timestamp),
  }),
  now: timestamp,
});
const maxCleanupAttempts = 10;
// The snapshots also distinguish policies on rows admitted before revisions
// were recorded, and after a host default changes.
const eligibleDraftPreviewsSql = `
    WITH terminal_drafts AS (
      SELECT j.id,j.user_id,d.project_id,d.draft_version,j.created_at,
        j.draft_retention_policy_revision AS policy_revision,
        CASE WHEN j.draft_preview_keep_generations IS NOT NULL THEN j.artifact_retention_hours END AS admission_hours,
        j.draft_preview_keep_generations AS admission_generations,
        j.draft_preview_max_retained_bytes_per_project AS admission_bytes,
        COALESCE(j.completed_at,j.updated_at) AS finished_at,
        j.error_code,p.deleted_at AS project_deleted,
        unixepoch(COALESCE(j.completed_at,j.updated_at),'subsec') +
          (CASE WHEN j.draft_preview_keep_generations IS NULL THEN :draftHours ELSE j.artifact_retention_hours END)*3600 <= unixepoch(:now,'subsec') AS past_deadline,
        COALESCE(j.draft_preview_keep_generations,:draftGenerations) AS max_generations,
        COALESCE(j.draft_preview_max_retained_bytes_per_project,:draftProjectBytes) AS max_bytes,
        (j.status='succeeded' AND EXISTS (
          SELECT 1 FROM artifacts a WHERE a.job_id=j.id AND a.type='pdf' AND a.relative_path='result.pdf' AND a.storage_available=1
        )) AS usable_pdf,
        COALESCE((SELECT SUM(a.size) FROM artifacts a WHERE a.job_id=j.id AND a.storage_available=1),0) +
          COALESCE((SELECT SUM(w.bytes) FROM draft_work_cache w WHERE w.job_id=j.id),0) AS bytes
      FROM job_draft_inputs d JOIN jobs j ON j.id=d.job_id JOIN projects p ON p.id=d.project_id
      WHERE j.status IN (${terminalStatuses}) AND j.deletion_status='retained'
        AND j.lease_owner IS NULL AND NOT ${jobHasKeptOutputsSql}
    ), ranked AS (
      SELECT *,
        ROW_NUMBER() OVER (
          PARTITION BY project_id,policy_revision,admission_hours,admission_generations,admission_bytes,usable_pdf
          ORDER BY draft_version DESC,created_at DESC,id DESC
        ) AS kind_generation
      FROM terminal_drafts
      WHERE project_deleted IS NULL AND error_code IS NOT 'DRAFT_SUPERSEDED' AND NOT past_deadline
    ), retained AS (
      SELECT *, ROW_NUMBER() OVER retention_order AS generation,
        SUM(bytes) OVER (retention_order ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running_bytes
      FROM ranked
      WINDOW retention_order AS (
        PARTITION BY project_id,policy_revision,admission_hours,admission_generations,admission_bytes ORDER BY
        (usable_pdf=1 AND kind_generation=1) DESC,draft_version DESC,created_at DESC,id DESC)
    ), eligible AS (
      SELECT id,user_id,finished_at FROM terminal_drafts
        WHERE project_deleted IS NOT NULL OR error_code='DRAFT_SUPERSEDED' OR past_deadline
      UNION ALL
      SELECT id,user_id,finished_at FROM retained
        WHERE NOT (usable_pdf=1 AND kind_generation=1)
          AND ((max_generations>0 AND generation>max_generations)
            OR (max_bytes>0 AND running_bytes>max_bytes))
    )
    SELECT e.id,e.user_id,e.finished_at FROM eligible e
    WHERE NOT EXISTS (SELECT 1 FROM artifact_download_leases l WHERE l.job_id=e.id AND l.expires_at>:now)
      AND NOT EXISTS (SELECT 1 FROM job_preview_requests q WHERE q.job_id=e.id AND q.status='running')
      AND NOT EXISTS (SELECT 1 FROM job_preview_variants q WHERE q.job_id=e.id AND q.status='running')`;
let draftPreviewsScheduled = 0;
try {
  draftPreviewsScheduled = Number(
    db
      .prepare(
        `UPDATE jobs SET deletion_status='pending',deletion_next_attempt_at=NULL
         WHERE id IN (
           SELECT id FROM (${eligibleDraftPreviewsSql})
           ORDER BY ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY finished_at,id),finished_at,id
           LIMIT ${cleanupBatchSize}
         )`,
      )
      .run(draftCleanupParameters(Date.parse(now))).changes,
  );
} catch (error) {
  recordFailure("draft-preview-gc", "draft-jobs", error);
}
const coordination = process.env.BACKUP_SOURCE_COORDINATION_DIR;
try {
  await withBackupFontProtection(coordination, (ids) =>
    collectFonts(db, storageRoot, ids, now, cleanupBatchSize),
  );
} catch (error) {
  recordFailure("font-gc", "fonts", error);
}
const unprotectedJobSql = `${jobCleanupEligibleSql}
  AND j.id NOT IN (SELECT value FROM json_each(:protectedIds))`;
const unprotectedJobParameters = (timestamp, ids) => ({
  ...jobCleanupParameters(timestamp),
  protectedIds: JSON.stringify(ids),
});
const selectJobBatch = db.prepare(
  `WITH eligible AS (
     SELECT j.id, j.user_id, j.deletion_status='deleting' AS interrupted,
       COALESCE(j.deletion_next_attempt_at,j.completed_at,j.updated_at) AS ready_at
     FROM jobs j WHERE ${unprotectedJobSql}
   ), ranked AS (
     SELECT id, ready_at, ROW_NUMBER() OVER (
       PARTITION BY user_id ORDER BY interrupted DESC,ready_at,id
     ) AS owner_position
     FROM eligible
   )
   SELECT id FROM ranked ORDER BY owner_position,ready_at,id LIMIT ?`,
);
const claimJob = db.prepare(
  `UPDATE jobs AS j SET
     outputs_expired=CASE WHEN deletion_status='retained' AND status IN (${terminalStatuses})
       AND project_revision_id IS NULL AND source_retention_hours IS NOT NULL
       AND source_id IS NOT NULL AND queued_at IS NOT NULL THEN 1 ELSE outputs_expired END,
     history_expired_at=CASE WHEN deletion_status='retained' AND status IN (${terminalStatuses})
       THEN strftime('%Y-%m-%dT%H:%M:%fZ',${jobArtifactExpirySql},'unixepoch')
       ELSE history_expired_at END,
     render_status=COALESCE(render_status,CASE WHEN status IN (${terminalStatuses}) THEN status END),
     status='deleting',deletion_status='deleting',deletion_attempts=deletion_attempts+1,
     deletion_error=NULL,deletion_next_attempt_at=NULL,updated_at=:now
   WHERE id=? AND ${unprotectedJobSql} RETURNING id`,
);
async function selectJobs() {
  const select = (ids) =>
    selectJobBatch.all(unprotectedJobParameters(now, ids), cleanupBatchSize);
  try {
    return (await withBackupJobProtection(coordination, select)) ?? [];
  } catch (error) {
    recordFailure("job-backup-protection", "bounded-batch", error);
    return [];
  }
}
// Persist the measurement before removal. A retry after a power loss
// must not count an already unlinked file as a zero-byte collection.
function measureCollection(kind, id, storageKey) {
  const table = kind === "job" ? "jobs" : "sources";
  const value = db
    .prepare(`SELECT reviewed_cleanup FROM ${table} WHERE id=?`)
    .get(id)?.reviewed_cleanup;
  if (!value) return null;
  const receipt = JSON.parse(value);
  if (receipt.freedBytes === undefined) {
    receipt.freedBytes = collectionFiles(db, storageRoot, id, storageKey).bytes;
    db.prepare(
      `UPDATE ${table} SET reviewed_cleanup=? WHERE id=? AND reviewed_cleanup=?`,
    ).run(JSON.stringify(receipt), id, value);
  }
  return receipt;
}

let jobsProcessed = 0;
let artifactsDeleted = 0;
let jobCleanupMadeProgress = false;
for await (const record of cleanupCandidates(selectJobs)) {
  jobsProcessed += 1;
  const id = String(record.id);
  try {
    const claim = (ids) => claimJob.get(unprotectedJobParameters(now, ids), id);
    if (!(await withBackupJobProtection(coordination, claim))) continue;
  } catch (error) {
    recordFailure("job-claim", id, error);
    continue;
  }
  const jobRoot = join(storageRoot, "jobs", id);
  try {
    const review = measureCollection("job", id);
    const jobSource = db
      .prepare(
        "SELECT 1 FROM sources WHERE storage_key=? AND status!='deleted'",
      )
      .get(`jobs/${id}/input/source.zip`);
    if (jobSource) {
      for (const child of [
        "output",
        "outputs",
        "work",
        "staging",
        "attempts",
        "preview-attempts",
      ])
        await rm(join(jobRoot, child), {
          recursive: true,
          force: true,
        });
    } else await rm(jobRoot, { recursive: true, force: true });
    // A retired row no longer leads back to files that reappear after a crash.
    await syncRemovedAncestors(
      jobSource ? join(jobRoot, "outputs") : jobRoot,
      storageRoot,
    );
    db.exec("BEGIN IMMEDIATE");
    db.prepare("DELETE FROM artifacts WHERE job_id=?").run(id);
    deleteDraftCacheAccounting.run(id);
    const deleted = retireJob.run(now, now, id);
    if (deleted.changes !== 1)
      throw new Error("Job deletion ownership changed concurrently");
    if (review) recordCollection(db, "job", id, review);
    db.exec("COMMIT");
    artifactsDeleted += 1;
    jobCleanupMadeProgress = true;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    try {
      const attempt = cleanupAttempt("jobs", id),
        retry = attempt < maxCleanupAttempts;
      const deferred = db
        .prepare(
          `UPDATE jobs SET status=COALESCE(render_status,status),deletion_status=?,
           deletion_error=?,deletion_next_attempt_at=?,updated_at=?
           WHERE id=? AND status='deleting' AND deletion_status='deleting'`,
        )
        .run(
          retry ? "retry" : "failed",
          errorMessage(error),
          retry ? nextRetry(attempt) : null,
          now,
          id,
        );
      if (deferred.changes === 1) jobCleanupMadeProgress = true;
    } catch (recordError) {
      recordFailure("job-failure-record", id, recordError);
    }
    recordFailure("job-delete", id, error);
  }
}

const eligibleAuxiliaryArtifacts = `FROM artifacts a JOIN jobs j ON j.id=a.job_id
  WHERE ${auxiliaryCleanupEligibleSql}`;
const selectAuxiliaryBatch = db.prepare(
  `SELECT a.id ${eligibleAuxiliaryArtifacts}
   ORDER BY ${artifactExpirySql},a.id LIMIT ?`,
);
const selectAuxiliaryArtifact = db.prepare(
  `SELECT a.id,a.job_id,a.relative_path,a.storage_generation,a.size,a.storage_available
   ${eligibleAuxiliaryArtifacts} AND a.id=?`,
);
const deleteAuxiliaryLeases = db.prepare(
  "DELETE FROM artifact_download_leases WHERE artifact_id=? AND expires_at<=?",
);
const deleteAuxiliaryArtifact = db.prepare("DELETE FROM artifacts WHERE id=?");
const releaseAuxiliaryBytes = db.prepare(
  "UPDATE jobs SET output_size=MAX(0,COALESCE(output_size,0)-?) WHERE id=?",
);
let auxiliaryArtifactsDeleted = 0;
for await (const { id } of cleanupCandidates(() =>
  selectAuxiliaryBatch.all(jobCleanupParameters(now), cleanupBatchSize),
)) {
  try {
    // Fence lease acquisition and publication until the immutable file and its
    // accounting are retired. A missing file is safe to retry after a crash.
    db.exec("BEGIN IMMEDIATE");
    const artifact = selectAuxiliaryArtifact.get(jobCleanupParameters(now), id);
    if (artifact) {
      deleteAuxiliaryLeases.run(id, now);
      // Restored snapshots already exclude omitted files from output_size.
      if (artifact.storage_available) {
        rmSync(artifactStoragePath(storageRoot, artifact), { force: true });
        releaseAuxiliaryBytes.run(artifact.size, artifact.job_id);
      }
      deleteAuxiliaryArtifact.run(id);
    }
    db.exec("COMMIT");
    if (artifact) auxiliaryArtifactsDeleted += 1;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    recordFailure("auxiliary-artifact-delete", id, error);
  }
}

// Only a recorded automatic claim can be reversed before the deadline.
const prematureSourceDeletionSql = `s.deletion_origin='automatic'
  AND (s.status='deleting'
    OR (s.status='expired' AND s.deletion_status IN ('pending','deleting','retry')))
  AND ${sourceExpirySql("s")}>:now
  AND (s.deletion_next_attempt_at IS NULL OR s.deletion_next_attempt_at<=:now)`;
const selectSourceRecoveryBatch = db.prepare(
  `SELECT s.id,s.storage_key,s.size,s.sha256,s.uploaded_at,s.updated_at,
     s.deletion_attempts,s.deletion_error,s.deletion_next_attempt_at,${sourceExpirySql("s")} AS deadline
   FROM sources s WHERE ${prematureSourceDeletionSql} ORDER BY s.updated_at,s.id LIMIT ?`,
);
const finishSourceRecovery = db.prepare(
  `UPDATE sources AS s SET
     status=CASE :state WHEN 'valid' THEN 'ready' WHEN 'invalid' THEN 'expired' ELSE status END,
     deletion_status=CASE :state WHEN 'valid' THEN 'retained' WHEN 'invalid' THEN 'retry' ELSE deletion_status END,
     deletion_origin=CASE WHEN :state='valid' THEN NULL ELSE deletion_origin END,
     deletion_attempts=CASE WHEN :state='retry' THEN deletion_attempts ELSE 0 END,
     deletion_error=:error,updated_at=:now,
     deletion_next_attempt_at=CASE WHEN :state='invalid' THEN ${sourceExpirySql("s")} ELSE :nextAttempt END
   WHERE ${prematureSourceDeletionSql} AND id=:id AND storage_key=:storage_key
     AND size=:size AND sha256=:sha256 AND uploaded_at IS :uploaded_at AND updated_at=:updated_at
     AND deletion_attempts=:deletion_attempts`,
);
let sourceRecoveryMadeProgress = false;
for await (const source of cleanupCandidates(() =>
  selectSourceRecoveryBatch.all(
    { now: new Date().toISOString() },
    cleanupBatchSize,
  ),
)) {
  const { deadline, deletion_error, deletion_next_attempt_at, ...snapshot } =
    source;
  const verification = await inspectSourceArchive(source);
  const { state, error } =
    verification.state === "valid" && source.uploaded_at === null
      ? { state: "retry", error: "Source upload was incomplete" }
      : verification;
  try {
    const checkedAt = Date.now();
    const result = finishSourceRecovery.run({
      ...snapshot,
      now: new Date(checkedAt).toISOString(),
      state,
      error,
      nextAttempt:
        state === "retry"
          ? sourceVerificationRetryAt(
              deletion_error,
              deletion_next_attempt_at,
              snapshot.updated_at,
              checkedAt,
              Date.parse(deadline),
            )
          : null,
    });
    if (result.changes === 1) sourceRecoveryMadeProgress = true;
  } catch (failure) {
    recordFailure("source-recovery", source.id, failure);
  }
  if (error !== null)
    recordFailure("source-archive-verification", source.id, error);
}

let sourcesProcessed = 0;
let sourcesDeleted = 0;
let sourceCleanupMadeProgress = false;
const unprotectedSourceSql = `${sourceCleanupEligibleSql}
  AND s.id NOT IN (SELECT value FROM json_each(:protectedIds))`;
const selectSourceBatch = db.prepare(
  `WITH eligible AS (
     SELECT s.id, s.owner_user_id, s.deletion_status='deleting' AS interrupted,
       ${sourceCleanupEligibleAtSql} AS eligible_at
     FROM sources s WHERE ${unprotectedSourceSql}
   ), ranked AS (
     SELECT id, eligible_at,
       ROW_NUMBER() OVER (
         PARTITION BY owner_user_id ORDER BY interrupted DESC,eligible_at,id
       ) AS owner_position
     FROM eligible
   )
   SELECT s.id,s.storage_key,s.deletion_attempts,s.deletion_origin
   FROM ranked JOIN sources s ON s.id=ranked.id
   ORDER BY owner_position,eligible_at,s.id LIMIT :batchSize`,
);
const claimSources = db.prepare(
  `UPDATE sources SET status='deleting',deletion_status='deleting',
     deletion_origin=COALESCE(deletion_origin,'automatic'),
     deletion_attempts=deletion_attempts+1,deletion_error=NULL,
     deletion_next_attempt_at=NULL,updated_at=:now
   WHERE id IN (SELECT value FROM json_each(:ids)) RETURNING id`,
);
const claimedSourceSql = `id=:id AND status='deleting' AND deletion_status='deleting'
  AND deletion_attempts=:claimAttempt AND updated_at=:claimedAt`;
const recordSourceDeletionFailure = db.prepare(
  `UPDATE sources SET status='expired',deletion_status=:deletionStatus,deletion_origin=:origin,
     deletion_attempts=:attempts,deletion_error=:error,deletion_next_attempt_at=:nextAttempt,updated_at=:now
   WHERE ${claimedSourceSql}`,
);
const finishSourceDeletion = db.prepare(
  `UPDATE sources SET status='deleted',deletion_status='deleted',deletion_error=NULL,
     deletion_next_attempt_at=NULL,deleted_at=:now,updated_at=:now
   WHERE ${claimedSourceSql} AND ${sourceReferenceCountSql("sources")}=0`,
);
for await (const source of cleanupCandidates(claimSourceBatch)) {
  sourcesProcessed += 1;
  const {
    id,
    storage_key: storageKey,
    deletion_attempts: attempts,
    claimedAt,
  } = source;
  const claim = { id, claimedAt, claimAttempt: attempts + 1 };
  try {
    assertSafeSourceStorageKey(storageKey);
    const review = measureCollection("source", id, storageKey);
    // Fence ownership and references across removal. The status is visible
    // to other connections only after the file has been removed.
    db.exec("BEGIN IMMEDIATE");
    const deleted = finishSourceDeletion.run({
      ...claim,
      now: new Date().toISOString(),
    });
    if (deleted.changes !== 1)
      throw new Error("Source deletion ownership changed concurrently");
    if (storageKey === `sources/${id}/source.zip`) {
      const directory = join(storageRoot, "sources", id);
      await rm(directory, {
        recursive: true,
        force: true,
      });
      await syncRemovedAncestors(directory, storageRoot);
    } else {
      const archive = join(storageRoot, storageKey);
      await rm(archive, { force: true });
      await syncRemovedAncestors(archive, storageRoot);
    }
    if (review) recordCollection(db, "source", id, review);
    db.exec("COMMIT");
    sourcesDeleted += 1;
    sourceCleanupMadeProgress = true;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    try {
      const retry = claim.claimAttempt < maxCleanupAttempts;
      const result = recordSourceDeletionFailure.run({
        ...claim,
        deletionStatus: retry ? "retry" : "failed",
        origin: source.deletion_origin ?? "automatic",
        attempts: claim.claimAttempt,
        error: errorMessage(error),
        nextAttempt: retry ? nextRetry(claim.claimAttempt) : null,
        now: new Date().toISOString(),
      });
      if (result.changes === 1) sourceCleanupMadeProgress = true;
    } catch (recordError) {
      recordFailure("source-failure-record", id, recordError);
    }
    recordFailure("source-delete", id, error);
  }
}

const old = db
  .prepare(
    `SELECT j.id FROM jobs j WHERE j.status='deleted' AND j.lease_owner IS NULL
       AND (unixepoch(j.deleted_at,'subsec') + COALESCE(j.job_history_retention_days,?)*86400 < ?
         OR EXISTS (SELECT 1 FROM job_draft_inputs d WHERE d.job_id=j.id))
       AND NOT EXISTS (SELECT 1 FROM used_nonces n WHERE n.job_id=j.id AND n.state='claimed')
       LIMIT 1000`,
  )
  .all(historyDays, Date.now() / 1000)
  .map((row) => String(row.id));
let historyDeleted = 0;
for (const id of old) {
  try {
    db.exec("BEGIN IMMEDIATE");
    db.prepare(
      "UPDATE jobs SET retry_of_job_id=NULL WHERE retry_of_job_id=?",
    ).run(id);
    db.prepare("DELETE FROM used_nonces WHERE job_id=?").run(id);
    const deleted = db
      .prepare("DELETE FROM jobs WHERE id=? AND status='deleted'")
      .run(id);
    if (deleted.changes !== 1)
      throw new Error("Job history deletion changed concurrently");
    db.exec("COMMIT");
    historyDeleted += 1;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    recordFailure("job-history-delete", id, error);
  }
}
try {
  // No earlier admission can still finish after the last Job of a group is gone.
  db.prepare(
    `DELETE FROM output_policy_order WHERE policy_id IN (
    SELECT o.policy_id FROM output_policy_order o WHERE NOT EXISTS (
      SELECT 1 FROM job_output_policies j WHERE j.policy_id=o.policy_id
    ) LIMIT ?
  )`,
  ).run(cleanupBatchSize);
  // Retire manifests from existing history rows in bounded batches.
  db.prepare(
    `UPDATE jobs SET input_file_hashes_json=NULL WHERE id IN (
       SELECT id FROM jobs WHERE status='deleted' AND input_file_hashes_json IS NOT NULL
       LIMIT ?
     )`,
  ).run(cleanupBatchSize);
  new JobsRepository(db).normalizeRetainedInputFileHashes(cleanupBatchSize);
} catch (error) {
  recordFailure("job-input-metadata-cleanup", "bounded-batch", error);
}
try {
  new ArtifactsRepository(db).clearOversizedSourceMapPaths(cleanupBatchSize);
} catch (error) {
  recordFailure("pdf-source-map-cleanup", "bounded-batch", error);
}

let sourceHistoryDeleted = 0;
try {
  // Physical Source deletion can precede Job history expiry. Unlike file
  // collection, row collection checks even expired Job and deleted Project references.
  sourceHistoryDeleted = Number(
    db
      .prepare(
        `DELETE FROM sources WHERE id IN (
      SELECT s.id FROM sources s
      WHERE s.status='deleted' AND s.deletion_status='deleted' AND s.deleted_at<=?
        AND NOT EXISTS (SELECT 1 FROM jobs WHERE source_id=s.id)
        AND NOT EXISTS (SELECT 1 FROM project_revisions WHERE source_id=s.id)
        AND NOT EXISTS (SELECT 1 FROM project_draft_files WHERE source_id=s.id)
        AND NOT EXISTS (SELECT 1 FROM job_draft_input_files WHERE source_id=s.id)
        AND NOT EXISTS (SELECT 1 FROM source_upload_nonces WHERE source_id=s.id)
        AND NOT EXISTS (SELECT 1 FROM source_refs WHERE source_id=s.id)
        AND NOT EXISTS (SELECT 1 FROM idempotency_records WHERE resource_id=s.id)
      ORDER BY s.deleted_at,s.id LIMIT 1000
    )`,
      )
      .run(historyCutoff("source_history_retention_days")).changes,
  );
} catch (error) {
  recordFailure("source-history-delete", "bounded-batch", error);
}
let auditLogsDeleted = 0;
let auditSequenceEntriesDeleted = 0;
try {
  db.exec("BEGIN IMMEDIATE");
  const checkpoint = await readAuditCheckpoint(auditCheckpointPath);
  if (checkpoint.format === 3) {
    validateAuditCheckpoint(db, checkpoint);
    const auditCutoff = historyCutoff("audit_log_retention_days");
    auditLogsDeleted = Number(
      db
        .prepare(
          `DELETE FROM audit_logs WHERE id IN (
             SELECT a.id FROM audit_logs a JOIN audit_export_sequence e ON e.audit_id=a.id
             WHERE a.created_at<? AND e.sequence<=?
             ORDER BY e.sequence LIMIT ?
           )`,
        )
        .run(auditCutoff, BigInt(checkpoint.sequence), auditPruneBatchSize)
        .changes,
    );
    if (auditCutoff)
      db.prepare(
        `INSERT INTO system_settings(key,value_json,updated_by,updated_at) VALUES (?,?,'system',?)
         ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at
         WHERE excluded.value_json>system_settings.value_json`,
      ).run(
        auditPrunedKey,
        JSON.stringify(auditCutoff),
        new Date().toISOString(),
      );
    // Retain the one checkpoint anchor even after deleting its audit row. Its
    // random token detects a restored/forked DB that reused the same sequence.
    auditSequenceEntriesDeleted = Number(
      db
        .prepare(
          `DELETE FROM audit_export_sequence
      WHERE sequence IN (SELECT sequence FROM audit_export_sequence
        WHERE audit_id IS NULL AND sequence<? ORDER BY sequence LIMIT ?)`,
        )
        .run(BigInt(checkpoint.sequence), auditPruneBatchSize).changes,
    );
    // Classification outlives resource history, not the retained audit rows.
    // These index-covered lookups do not read/export or discard audit content.
    db.prepare(
      `DELETE FROM internal_resource_tombstones WHERE (kind,id) IN (
      SELECT t.kind,t.id FROM internal_resource_tombstones t
      WHERE NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.actor_type=t.kind AND a.actor_id=t.id)
        AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.target_type=t.kind AND a.target_id=t.id)
        AND (t.kind!='job' OR NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.target_type='render' AND a.target_id=t.id))
      ORDER BY t.kind,t.id LIMIT ?)`,
    ).run(auditPruneBatchSize);
  }
  db.exec("COMMIT");
} catch (error) {
  if (db.isTransaction) db.exec("ROLLBACK");
  auditLogsDeleted = 0;
  auditSequenceEntriesDeleted = 0;
  recordFailure("audit-prune", "audit_logs", error);
}
let cleanupBacklog = null;
let jobCleanupFollowUp = false;
let auxiliaryCleanupFollowUp = false;
let sourceCleanupFollowUp = false;
try {
  cleanupBacklog = readCleanupBacklog(db, artifactHours);
} catch (error) {
  recordFailure("cleanup-backlog", "artifacts-and-sources", error);
}
if (auxiliaryArtifactsDeleted > 0) {
  try {
    auxiliaryCleanupFollowUp =
      selectAuxiliaryBatch.get(
        jobCleanupParameters(new Date().toISOString()),
        1,
      ) !== undefined;
  } catch (error) {
    recordFailure("auxiliary-artifact-follow-up", "auxiliary-backlog", error);
  }
}
// Check for a follow-up only after a Job leaves the claimable backlog.
if (jobCleanupMadeProgress) {
  try {
    const checkedAt = new Date();
    jobCleanupFollowUp =
      (await withBackupJobProtection(coordination, (ids) =>
        db
          .prepare(`SELECT 1 FROM jobs j WHERE ${unprotectedJobSql} LIMIT 1`)
          .get(unprotectedJobParameters(checkedAt.toISOString(), ids)),
      )) !== undefined ||
      (draftPreviewsScheduled === cleanupBatchSize &&
        db
          .prepare(`${eligibleDraftPreviewsSql} LIMIT 1`)
          .get(draftCleanupParameters(checkedAt.getTime())) !== undefined);
  } catch (error) {
    recordFailure("job-follow-up", "job-backlog", error);
  }
}
// Recheck with backup coordination so a backup-only backlog cannot keep
// restarting cleanup. An unproductive pass falls back to the hourly timer.
if (sourceCleanupMadeProgress || sourceRecoveryMadeProgress) {
  try {
    const checkedAt = new Date().toISOString();
    sourceCleanupFollowUp =
      sourceRecoveryMadeProgress &&
      selectSourceRecoveryBatch.get({ now: checkedAt }, 1) !== undefined;
    if (sourceCleanupMadeProgress && !sourceCleanupFollowUp) {
      const pending = await claimUnprotectedSources(
        process.env.BACKUP_SOURCE_COORDINATION_DIR,
        (protectedIds) =>
          db
            .prepare(
              `SELECT 1 FROM sources s WHERE ${unprotectedSourceSql} LIMIT 1`,
            )
            .all({
              now: checkedAt,
              protectedIds: JSON.stringify(protectedIds),
            }),
      );
      sourceCleanupFollowUp = pending.length > 0;
    }
  } catch (error) {
    recordFailure("source-follow-up", "source-backlog", error);
  }
}
const followUpRequested =
  ((jobCleanupFollowUp || auxiliaryCleanupFollowUp || sourceCleanupFollowUp) &&
    process.argv.includes("--schedule-cleanup-follow-up")) ||
  (sourceCleanupFollowUp &&
    process.argv.includes("--schedule-source-follow-up"));
const followUpWaitReasons = postponeFollowUp(followUpRequested);
console.log(
  JSON.stringify({
    event: "cleanup.completed",
    result: itemFailureCount === 0 ? "success" : "partial",
    jobsProcessed,
    sourcesProcessed,
    budgetStopped,
    cleanupBacklog,
    jobCleanupFollowUp,
    auxiliaryCleanupFollowUp,
    sourceCleanupFollowUp,
    followUpWaitReasons,
    artifactsDeleted,
    auxiliaryArtifactsDeleted,
    deletedProjectsScrubbed,
    draftPreviewsScheduled,
    sourcesDeleted,
    historyDeleted,
    sourceHistoryDeleted,
    auditLogsDeleted,
    auditSequenceEntriesDeleted,
    staleJobUploadsRecovered,
    staleSourceUploadsRecovered,
    itemFailureCount,
    itemFailures,
    remoteCodesDeleted,
    remoteLoginContinuationsDeleted,
    remoteTokensDeleted,
    remoteFamiliesDeleted,
    sourceRefsDeleted,
    rateWindowsDeleted,
  }),
);
db.close();
if (followUpRequested && followUpWaitReasons.length === 0)
  process.exitCode = cleanupFollowUpExitStatus;

// Under load the remaining backlog waits for the next hourly pass, which always
// runs. That pass ends the wait, so one extra pass follows it under any load.
// Low storage never delays cleanup. Returns the reasons to wait.
function postponeFollowUp(followUp) {
  if (!coordination) return [];
  const path = cleanupRecords(coordination);
  const work = "cleanup_follow_up";
  if (followUp) {
    const previous = readWorkRecords(path)[work];
    const result = createStartCheck({
      environment: process.env,
      databasePath,
      storagePath: storageRoot,
      previous,
      otherWork: verificationIsRunning,
    })(work);
    const { outcome, since, until } = decideStart(
      work,
      result,
      previous?.since,
    );
    if (
      outcome === "wait" &&
      saveWorkRecord(path, work, {
        ...result,
        state: "waiting",
        since,
        until,
        checkedAt: new Date().toISOString(),
      })
    )
      return result.reasons;
  }
  saveWorkRecord(path, work, null);
  return [];
}

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}
function positive(name, fallback) {
  return positiveIntegerEnvironment(process.env, name, fallback);
}

function draftCleanupParameters(timestamp) {
  return {
    now: new Date(timestamp).toISOString(),
    draftHours,
    draftGenerations,
    draftProjectBytes,
  };
}

async function* cleanupCandidates(loadBatch) {
  for (
    let batches = 0;
    batches < maxBatchesPerKind && performance.now() < cleanupDeadline;
    batches++
  ) {
    const batch = await loadBatch();
    yield* batch;
    if (batch.length < cleanupBatchSize) return;
  }
  budgetStopped = true;
}

async function claimSourceBatch() {
  try {
    return await claimUnprotectedSources(coordination, (protectedIds) => {
      db.exec("BEGIN IMMEDIATE");
      const claimedAt = new Date().toISOString();
      const batch = selectSourceBatch.all({
        now: claimedAt,
        protectedIds: JSON.stringify(protectedIds),
        batchSize: cleanupBatchSize,
      });
      const claimed = new Set(
        claimSources
          .all({
            now: claimedAt,
            ids: JSON.stringify(batch.map(({ id }) => id)),
          })
          .map(({ id }) => id),
      );
      db.exec("COMMIT");
      return batch
        .filter(({ id }) => claimed.has(id))
        .map((source) => ({ ...source, claimedAt }));
    });
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    recordFailure("source-claim", "bounded-batch", error);
    return [];
  }
}

async function inspectSourceArchive(source) {
  try {
    assertSafeSourceStorageKey(source.storage_key);
    await verifyStorageFile(
      resolve(storageRoot),
      source.storage_key,
      source,
      "Source archive",
    );
    return { state: "valid", error: null };
  } catch (error) {
    const invalid =
      error instanceof StorageFileMismatchError || error?.code === "ENOENT";
    return { state: invalid ? "invalid" : "retry", error: errorMessage(error) };
  }
}

function assertSafeSourceStorageKey(storageKey) {
  if (isAbsolute(storageKey) || storageKey.split("/").includes(".."))
    throw new Error("Unsafe source storage key");
}

function sourceVerificationRetryAt(
  previousError,
  previousRetryAt,
  previousCheckAt,
  checkedAt,
  deadline,
) {
  // Reuse the previous scheduled delay so verification failures do not spend
  // the retry budget for file removal.
  const previousDelay =
    previousError && previousRetryAt
      ? Date.parse(previousRetryAt) - Date.parse(previousCheckAt)
      : 0;
  const delay = Math.min(15 * 60_000, Math.max(5 * 60_000, 2 * previousDelay));
  return new Date(Math.min(checkedAt + delay, deadline)).toISOString();
}

function cleanupAttempt(table, id) {
  const row = db
    .prepare(`SELECT deletion_attempts FROM ${table} WHERE id=?`)
    .get(id);
  return Number(row?.deletion_attempts ?? maxCleanupAttempts);
}

function nextRetry(attempt) {
  const delaySeconds = Math.min(300 * 2 ** Math.max(0, attempt - 1), 86_400);
  return new Date(Date.now() + delaySeconds * 1000).toISOString();
}

function errorMessage(error) {
  const message = error instanceof Error ? error.message : String(error);
  // eslint-disable-next-line no-control-regex -- persisted errors are untrusted process/filesystem text.
  return message.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 500);
}

function recordFailure(stage, id, error) {
  itemFailureCount += 1;
  if (itemFailures.length < 100)
    itemFailures.push({ stage, id, error: errorMessage(error) });
}

async function discardStaleSourceUpload(sourceId, owner) {
  const source = db
    .prepare(
      "SELECT storage_key FROM sources WHERE id=? AND status='uploading'",
    )
    .get(sourceId);
  if (source === undefined) return;
  const storageKey = String(source.storage_key);
  if (isAbsolute(storageKey) || storageKey.split("/").includes(".."))
    throw new Error("Unsafe source storage key");
  await discardStaleUpload(join(storageRoot, storageKey), owner, true);
}

async function discardStaleUpload(finalPath, owner, inspect = false) {
  const directory = dirname(finalPath);
  // Remove the claim's staging ZIP first so a late rename cannot republish
  // it. The nonce stays reserved until these deletions are durable.
  try {
    await rm(`${finalPath}.${owner}.tmp`, { force: true });
    if (inspect)
      await rm(join(directory, `.inspect-${owner}`), {
        recursive: true,
        force: true,
      });
    await rm(finalPath, { force: true });
    await syncDirectory(directory);
  } catch (error) {
    if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
  }
}

async function recoverUploadClaims(timestamp) {
  // Serialize file cleanup across processes. A killed process drops the lock,
  // so the next invocation can resume from the durable nonce reservation.
  let lock;
  try {
    lock = await acquireInheritedMutationLockForPath(
      `${databasePath}.upload-recovery.lock`,
    );
  } catch (error) {
    if (error?.code !== "MUTATION_LOCK_BUSY")
      recordFailure("upload-recovery-lock", "upload-claims", error);
    return [0, 0];
  }
  try {
    return [
      await recoverStaleUploads(timestamp, "job"),
      await recoverStaleUploads(timestamp, "source"),
    ];
  } finally {
    await lock.release();
  }
}

async function recoverStaleUploads(timestamp, kind) {
  const jobUpload = kind === "job";
  const table = jobUpload ? "used_nonces" : "source_upload_nonces";
  const target = jobUpload ? "job_id" : "source_id";
  const stale = db
    .prepare(
      `SELECT nonce,${target} AS id,claim_owner,claim_expires_at FROM ${table}
       WHERE state='claimed'
       AND (claim_expires_at IS NULL OR claim_expires_at<=? OR claim_expires_at=?)`,
    )
    .all(timestamp, uploadRecoveryDeadline);
  // Older cleanup versions only recover expired claims. This deadline
  // keeps them out for the entire deletion, even if filesystem I/O stalls.
  // The recovery owner fences the uploader and retains its staging file ID.
  // Recovery can resume immediately under the file lock after process death.
  const reserve = db.prepare(
    `UPDATE ${table} SET claim_owner=?,claim_expires_at=?
     WHERE nonce=? AND state='claimed' AND claim_owner=?
     AND (claim_expires_at IS NULL OR claim_expires_at<=? OR claim_expires_at=?)`,
  );
  const release = db.prepare(
    `UPDATE ${table} SET state=CASE WHEN expires_at>? THEN 'released' ELSE 'expired' END,
     claim_owner=NULL,claimed_at=NULL,claim_expires_at=NULL
     WHERE nonce=? AND state='claimed' AND claim_owner=? AND claim_expires_at=?`,
  );
  let recovered = 0;
  for (const row of stale) {
    const nonce = String(row.nonce),
      id = String(row.id),
      claimOwner = String(row.claim_owner ?? "");
    const resuming = row.claim_expires_at === uploadRecoveryDeadline;
    const owner = resuming
      ? claimOwner.slice(uploadRecoveryOwnerPrefix.length)
      : claimOwner;
    const recoveryOwner = uploadRecoveryOwnerPrefix + owner;
    try {
      if (!/^[\w-]+$/.test(owner) || (resuming && claimOwner !== recoveryOwner))
        throw new Error("Unsafe upload claim owner");
      // This single-statement write transaction commits the reservation
      // before any filesystem work begins.
      if (
        reserve.run(
          recoveryOwner,
          uploadRecoveryDeadline,
          nonce,
          claimOwner,
          timestamp,
          uploadRecoveryDeadline,
        ).changes !== 1
      )
        continue;
      const job = jobUpload
        ? db.prepare("SELECT source_id, status FROM jobs WHERE id=?").get(id)
        : undefined;
      const sourceId = jobUpload ? job?.source_id : id;
      if (typeof sourceId === "string")
        await discardStaleSourceUpload(sourceId, owner);
      else if (job?.status === "uploading") {
        if (!/^[\w-]+$/.test(id)) throw new Error("Unsafe Job ID");
        await discardStaleUpload(
          join(storageRoot, "jobs", id, "input", "source.zip"),
          owner,
        );
      }

      const finishedAt = new Date().toISOString();
      db.exec("BEGIN IMMEDIATE");
      if (
        release.run(finishedAt, nonce, recoveryOwner, uploadRecoveryDeadline)
          .changes !== 1
      )
        throw new Error("Upload recovery reservation changed concurrently");
      if (jobUpload)
        db.prepare(
          "UPDATE jobs SET status='reserved',updated_at=? WHERE id=? AND status='uploading'",
        ).run(finishedAt, id);
      if (typeof sourceId === "string")
        db.prepare(
          "UPDATE sources SET status='reserved',updated_at=? WHERE id=? AND status='uploading'",
        ).run(finishedAt, sourceId);
      db.exec("COMMIT");
      recovered += 1;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      recordFailure(`${kind}-upload-recovery`, id, error);
    }
  }
  return recovered;
}
