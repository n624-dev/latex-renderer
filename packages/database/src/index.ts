export {
  readFontLookup,
  readFontFamilyLookup,
  recordFontLookup,
  matchesFontLookup,
} from "./font-lookup.js";
export { FontGenerationRetention } from "./font-generation-retention.js";
export type { OfflineActivity } from "./font-retirement-exclusion.js";
export { claimFontPreparation } from "./font-preparation-claims.js";
export {
  catalogueKey,
  fontDestination,
  indexFontSnapshot,
  validFontSnapshot,
} from "./font-catalogue-snapshot.js";
export { retentionFor } from "./retention.js";
import { installAuditOutcomes } from "./audit-outcomes.js";
export {
  assertDistinctFontFaces,
  brokenFontReferences,
  pinnedFontIds,
  revisionFontIds,
  selectableFont,
  validateFontSelection,
} from "./font-selection.js";
export { fontRetirementStatus } from "./font-retirement-deferral.js";
export {
  assertFamilyFileCount,
  checkCollectionNames,
  fontFamilyGroups,
  familyItemId,
  isFamilyItem,
  familyPin,
  familyDetails,
  maxFamilyMembers,
} from "./font-family.js";
export {
  fontFetchAccess,
  fontFetchPolicyKey,
  readFontFetchPolicy,
  readStoredFontFetchPolicy,
  type FontFetchGrant,
} from "./font-fetch-policy.js";
export { FontUpdates } from "./font-updates.js";
export {
  personalFamilyResult,
  reconcileFontUpdate,
  withFontUpdateOwner,
  withFontUpdateWorker,
  type FontRetryReview,
  type FontUpdateAttempt,
} from "./font-update-restart.js";
export {
  registrationBlobs,
  fontBackupCondition,
  fontsourceContinuity,
  requireFontsourceContinuity,
  checkFontsourcePin,
  bindInspectedFontsource,
} from "./font-evidence.js";
export {
  verifyFontLoad,
  type FontUpdateWorker,
} from "./font-update-readiness.js";
import { FontsRepository } from "./repositories/fonts.js";
export type {
  FontFace,
  FontDeclaration,
  FontVersion,
} from "./repositories/fonts.js";
export {
  PDF_INSPECTOR_VERSION,
  PDF_QUALITY_INSPECTOR_VERSION,
  pdfInspectionUploadDirectory,
  pdfInspectionUploadResult,
  type PdfInspectionRow,
  type PdfInspectionUpload,
} from "./repositories/pdf-inspections.js";
export {
  documentProbeFingerprint,
  type DocumentProbeRow,
} from "./repositories/document-probes.js";
import { DocumentProbesRepository } from "./repositories/document-probes.js";
import { PdfInspectionsRepository } from "./repositories/pdf-inspections.js";
export { reviewExistingRetention } from "./reviewed-retention.js";
export { ProjectOutputRetention } from "./project-output-retention.js";
export { ProjectStorage } from "./project-storage.js";
export {
  ProjectDocumentState,
  type RevisionHistoryRequest,
} from "./project-document-state.js";
export {
  canRenderDraftPreview,
  jobTicketCredential,
} from "./job-credentials.js";
export * from "./runtime-settings.js";
export * from "./sign-in-requests.js";
export {
  lockdownGeneration,
  requestGeneration,
  maintenanceMode,
  ordinaryRequest,
  ordinaryUseAllowed,
  requestSignal,
  watchRequest,
  guardResponse,
  assertRequestActive,
} from "./maintenance.js";
import { assertRequestActive } from "./maintenance.js";
export {
  draftRetentionPolicyRevisionKey,
  pinningKey,
  userLimitKeys,
  type UserLimitKey,
  userRetentionKeys,
  type UserRetentionKey,
} from "./repositories/settings.js";
export {
  assertMinimumFreeStorage,
  assertNewJobsAccepted,
  assertRenderAdmission,
  assertRenderAvailable,
  assertUserStorageQuota,
  resourceMeasurementGapMs,
  resourceShortageLimit,
  type RenderStorageLimits,
} from "./render-admission.js";
export {
  assertRenderEntrypoint,
  hasReadyRetrySource,
  requireReadyRenderSource,
  registerReadyRender,
  registerReservedRender,
  registerWholeRenderRetry,
  type RenderRegistrationLimits,
} from "./render-registration.js";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { JobStatus } from "@latex-renderer/contracts";
import { AppError, newId, nowIso } from "@latex-renderer/shared";
import { schemaSql } from "./schema.js";
import { readCleanupBacklog } from "./cleanup-backlog.js";
import {
  applyDatabaseMigrations,
  assertSupportedDatabaseVersion,
} from "./migrations.js";
import { notifyWorkerAfterCommit } from "../../../deploy/scripts/worker-demand.mjs";
import {
  attachmentSettings,
  resourceShortageLimitMinutes,
} from "./runtime-settings.js";
export * from "./operation-requests.js";
export {
  DraftReplyQuotaError,
  SecurityRepository,
  draftRequestOperation,
} from "./repositories/security.js";
export { ProjectOperations, type ProjectActor } from "./project-operations.js";
export { ProjectDraftOperations, type DraftUpdate } from "./project-drafts.js";
export {
  DRAFT_WORK_CACHE_VERSION,
  type DraftWorkCacheIdentity,
} from "./repositories/drafts.js";
export {
  SvgRetryOperations,
  type SvgRetryActor,
  type SvgRetryLimits,
} from "./svg-retry-operations.js";
export {
  sourceRequestExpiresAt,
  sourceRetentionDeadline,
  sourceStoragePath,
  sourceArchivePresent,
  assertSourceArchivePresent,
  assertSourceWritable,
  createSourceReference,
  registerReservedSource,
  registerReservedSourceBatch,
} from "./source-lifecycle.js";
export {
  jobHistoryRetention,
  artifactHoursForJob,
  artifactRetentionExpiresAt,
  jobIsFinalSql,
  jobHasKeptOutputsSql,
  legacyArtifactRetentionHours,
} from "./artifact-availability.js";
export { previewResolutionOf } from "./repositories/previews.js";
export {
  previewAdmissionPublisher,
  requestedPreviewResolution,
  waitForPreview,
} from "./preview-wait.js";
export {
  bindArtifactDownloadLeases,
  protectArtifactDownloadLeases,
  protectDownloadLeases,
  ARTIFACT_DOWNLOAD_LEASE_MS,
} from "./artifact-download-lease.js";
import {
  ApiKeysRepository,
  ArtifactsRepository,
  AuditLogsRepository,
  JobsRepository,
  SecurityRepository,
  ServiceAccountsRepository,
  SettingsRepository,
  SourcesRepository,
  UsersRepository,
  WorkerRepository,
  RemoteMcpRepository,
  WebPrincipalsRepository,
  ProjectsRepository,
  DraftsRepository,
  BrowserAuthRepository,
  OutputStagesRepository,
  PreviewsRepository,
  SourceTreesRepository,
} from "./repositories/index.js";

export interface DatabaseOptions {
  readonly?: boolean;
}

export class RendererDatabase {
  private inTransaction = false;
  /** Host value of the optional automatic limit for new Jobs. */
  public readonly shortageLimitMinutes = resourceShortageLimitMinutes(
    process.env,
  );
  /** Direct SQL is retained for local recovery and migrations only. Runtime code should use repositories. */
  public readonly raw: DatabaseSync;
  public readonly readOnly: boolean;
  public readonly users: UsersRepository;
  public readonly serviceAccounts: ServiceAccountsRepository;
  public readonly apiKeys: ApiKeysRepository;
  public readonly jobs: JobsRepository;
  public readonly sources: SourcesRepository;
  public readonly fonts: FontsRepository;
  public readonly settings: SettingsRepository;
  public readonly artifacts: ArtifactsRepository;
  public readonly auditLogs: AuditLogsRepository;
  public readonly security: SecurityRepository;
  public readonly worker: WorkerRepository;
  public readonly remoteMcp: RemoteMcpRepository;
  public readonly webPrincipals: WebPrincipalsRepository;
  public readonly projects: ProjectsRepository;
  public readonly drafts: DraftsRepository;
  public readonly browserAuth: BrowserAuthRepository;
  public readonly outputStages: OutputStagesRepository;
  public readonly pdfInspections: PdfInspectionsRepository;
  public readonly documentProbes: DocumentProbesRepository;
  public readonly previews: PreviewsRepository;
  public readonly sourceTrees: SourceTreesRepository;

  constructor(path: string, options: DatabaseOptions = {}) {
    const limits = attachmentSettings();
    this.readOnly = options.readonly ?? false;
    this.raw = new DatabaseSync(path, {
      readOnly: this.readOnly,
      enableForeignKeyConstraints: true,
    });
    this.raw.exec("PRAGMA busy_timeout=5000");
    if (options.readonly !== true) this.raw.exec("PRAGMA synchronous=FULL");
    if (!options.readonly) this.installHostPinningRule();
    this.users = new UsersRepository(this.raw);
    this.serviceAccounts = new ServiceAccountsRepository(this.raw);
    this.apiKeys = new ApiKeysRepository(this.raw);
    this.jobs = new JobsRepository(this.raw);
    this.sources = new SourcesRepository(this.raw);
    this.fonts = new FontsRepository(this.raw);
    this.settings = new SettingsRepository(this.raw);
    this.artifacts = new ArtifactsRepository(this.raw);
    this.auditLogs = new AuditLogsRepository(this.raw);
    this.security = new SecurityRepository(this.raw);
    this.worker = new WorkerRepository(this.raw);
    this.remoteMcp = new RemoteMcpRepository(this.raw);
    this.webPrincipals = new WebPrincipalsRepository(
      this.raw,
      this.serviceAccounts,
    );
    this.projects = new ProjectsRepository(this.raw);
    this.drafts = new DraftsRepository(this.raw);
    this.browserAuth = new BrowserAuthRepository(this.raw);
    this.outputStages = new OutputStagesRepository(this.raw);
    this.previews = new PreviewsRepository(this.raw);
    this.pdfInspections = new PdfInspectionsRepository(this.raw, limits);
    this.documentProbes = new DocumentProbesRepository(this.raw);
    this.sourceTrees = new SourceTreesRepository(this.raw);
  }

  // Host defaults are connection-local. Keep plain SQLite migrations and
  // maintenance connections independent of application-defined functions.
  private installHostPinningRule() {
    if (
      process.env.ALLOW_PROJECT_ARTIFACT_PINNING !== "0" ||
      !this.raw
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='job_output_policies'",
        )
        .get()
    )
      return;
    this.raw.exec(`
      CREATE TEMP TRIGGER IF NOT EXISTS host_pin_admission AFTER INSERT ON main.job_output_policies
      WHEN NOT EXISTS(SELECT 1 FROM system_settings WHERE key='allow_project_artifact_pinning')
      BEGIN DELETE FROM job_output_policies WHERE job_id=NEW.job_id; END;
      CREATE TEMP TRIGGER IF NOT EXISTS host_pin_publication BEFORE UPDATE OF status ON main.jobs
      WHEN NEW.status='succeeded' AND NEW.project_revision_id IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM system_settings WHERE key='allow_project_artifact_pinning')
      BEGIN DELETE FROM job_output_policies WHERE job_id=NEW.id; END;
    `);
  }

  migrate(): void {
    assertSupportedDatabaseVersion(this.raw);
    this.raw.exec(schemaSql);
    applyDatabaseMigrations(this.raw);
    this.installHostPinningRule();
    installAuditOutcomes(this.raw);
  }
  close(): void {
    this.raw.close();
  }

  cleanupBacklog(retentionHours?: number) {
    return readCleanupBacklog(this.raw, retentionHours);
  }

  /** A deferred read snapshot alone cannot authorize a final write. */
  get inWriteTransaction(): boolean {
    return this.inTransaction && this.raw.isTransaction;
  }

  readSnapshot<T>(operation: () => T): T {
    if (this.raw.isTransaction) return operation();
    this.raw.exec("BEGIN");
    try {
      const result = operation();
      this.raw.exec("COMMIT");
      return result;
    } catch (error) {
      this.raw.exec("ROLLBACK");
      throw error;
    }
  }

  transaction<T>(operation: () => T): T {
    return this.cleanupTransaction(() => {
      // BEGIN IMMEDIATE serializes this check with the operator's stop.
      assertRequestActive();
      return operation();
    });
  }

  /** Rollback of partial transfers must still run after a stop. */
  cleanupTransaction<T>(operation: () => T): T {
    this.raw.exec("BEGIN IMMEDIATE");
    this.inTransaction = true;
    let result: T;
    try {
      result = operation();
      this.raw.exec("COMMIT");
    } catch (error) {
      this.raw.exec("ROLLBACK");
      throw error;
    } finally {
      this.inTransaction = false;
    }
    notifyWorkerAfterCommit(this.raw);
    return result;
  }

  audit(
    input: {
      actorType: string;
      actorId: string;
      action: string;
      targetType: string;
      targetId: string;
      result: string;
      ipAddress?: string | undefined;
      userAgent?: string | undefined;
      metadata?: Readonly<Record<string, unknown>> | undefined;
    },
    event?: { id: string; at: string },
  ): void {
    // A status read can race the response that reports a new operation ID.
    // Use the same key as journal replay for one request per invocation.
    if (
      !event &&
      input.result === "requested" &&
      ((input.targetType === "application_update" &&
        /^updop_[a-z0-9_]+$/i.test(input.targetId)) ||
        (input.targetType === "tex_environment" &&
          /^imgop_[a-z0-9_]+$/i.test(input.targetId)) ||
        (input.targetType === "system" &&
          /^backup_(create|verify)_[0-9a-f]{32}$/.test(input.targetId)))
    )
      event = { id: "manager_" + input.targetId, at: nowIso() };
    this.raw
      .prepare(
        `INSERT INTO audit_logs
      (id,actor_type,actor_id,action,target_type,target_id,result,ip_address,user_agent,metadata_json,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)${event ? " ON CONFLICT(id) DO NOTHING" : ""}`,
      )
      .run(
        event
          ? `audit_${event.id}`
          : newId(
              input.result === "requested" &&
                ["job", "source"].includes(input.targetType)
                ? "audit_work"
                : "audit",
            ),
        input.actorType,
        input.actorId,
        input.action,
        input.targetType,
        input.targetId,
        input.result,
        input.ipAddress ?? null,
        input.userAgent ?? null,
        JSON.stringify(input.metadata ?? {}),
        event?.at ?? nowIso(),
      );
  }

  /** Record journal events that are new and still within the retention period. */
  replayAudit<T extends { id: string; at: string }>(
    events: T[],
    record: (event: T) => void,
  ): void {
    const cutoff = this.settings.auditLogCutoff();
    const isNew = ({ id, at }: T) =>
      Date.parse(at) >= cutoff && this.auditLogs.canReplay("audit_" + id, at);
    const pending = events.filter(isNew);
    if (!pending.length) return;
    // Cleanup can commit after the check above. Check again under the write lock.
    this.transaction(() => {
      for (const event of pending) if (isNew(event)) record(event);
    });
  }

  transitionJob(
    jobId: string,
    from: readonly JobStatus[],
    to: JobStatus,
    updates: Readonly<Record<string, SQLInputValue>> = {},
  ): void {
    if (from.length === 0)
      throw new AppError(
        "INVALID_TRANSITION",
        "Source status set cannot be empty",
        500,
      );
    const terminal = new Set([
        "succeeded",
        "failed",
        "timeout",
        "canceled",
        "rejected",
        "expired",
      ]),
      set = [
        "status = ?",
        "updated_at = ?",
        ...(terminal.has(to) ? ["render_status = ?"] : []),
        ...Object.keys(updates).map((key) => `${key} = ?`),
      ];
    const values: SQLInputValue[] = [
      to,
      nowIso(),
      ...(terminal.has(to) ? [to] : []),
      ...Object.values(updates),
      jobId,
      ...from,
    ];
    const placeholders = from.map(() => "?").join(",");
    const result = this.raw
      .prepare(
        `UPDATE jobs SET ${set.join(", ")} WHERE id = ? AND status IN (${placeholders})`,
      )
      .run(...values);
    if (result.changes !== 1)
      throw new AppError(
        "JOB_STATE_CONFLICT",
        "Job state changed concurrently",
        409,
      );
    if (to === "queued" && !this.inTransaction)
      notifyWorkerAfterCommit(this.raw);
  }

  claimNonce(
    nonce: string,
    jobId: string,
    owner: string,
    claimUntil: string,
  ): void {
    const timestamp = nowIso(),
      result = this.raw
        .prepare(
          `UPDATE used_nonces SET state='claimed',claim_owner=?,claimed_at=?,claim_expires_at=?
    WHERE nonce=? AND job_id=? AND state IN ('unused','released') AND expires_at>?`,
        )
        .run(owner, timestamp, claimUntil, nonce, jobId, timestamp);
    if (result.changes !== 1)
      throw new AppError(
        "UPLOAD_TICKET_REPLAYED",
        "Upload ticket is already in use",
        409,
      );
  }
  extendNonceClaim(
    nonce: string,
    owner: string,
    timestamp: string,
    claimUntil: string,
  ): number {
    return Number(
      this.raw
        .prepare(
          `UPDATE used_nonces SET claim_expires_at=?
           WHERE nonce=? AND state='claimed' AND claim_owner=? AND claim_expires_at>?`,
        )
        .run(claimUntil, nonce, owner, timestamp).changes,
    );
  }
  consumeNonce(nonce: string, owner: string): void {
    const timestamp = nowIso(),
      result = this.raw
        .prepare(
          "UPDATE used_nonces SET state='consumed',used_at=?,claim_expires_at=NULL WHERE nonce=? AND state='claimed' AND claim_owner=? AND claim_expires_at>?",
        )
        .run(timestamp, nonce, owner, timestamp);
    if (result.changes !== 1)
      throw new AppError("NONCE_STATE_CONFLICT", "Upload claim was lost", 409);
  }
  releaseNonce(nonce: string, owner: string, timestamp = nowIso()): number {
    return Number(
      this.raw
        .prepare(
          "UPDATE used_nonces SET state='released',claim_owner=NULL,claimed_at=NULL,claim_expires_at=NULL WHERE nonce=? AND state='claimed' AND claim_owner=? AND claim_expires_at>?",
        )
        .run(nonce, owner, timestamp).changes,
    );
  }
  claimSourceNonce(
    nonce: string,
    sourceId: string,
    owner: string,
    claimUntil: string,
  ): void {
    const timestamp = nowIso(),
      result = this.raw
        .prepare(
          `UPDATE source_upload_nonces SET state='claimed',claim_owner=?,claimed_at=?,claim_expires_at=?
         WHERE nonce=? AND source_id=? AND state IN ('unused','released') AND expires_at>?`,
        )
        .run(owner, timestamp, claimUntil, nonce, sourceId, timestamp);
    if (result.changes !== 1)
      throw new AppError(
        "UPLOAD_TICKET_REPLAYED",
        "Upload ticket is already in use",
        409,
      );
  }
  extendSourceNonceClaim(
    nonce: string,
    owner: string,
    timestamp: string,
    claimUntil: string,
  ): number {
    return Number(
      this.raw
        .prepare(
          `UPDATE source_upload_nonces SET claim_expires_at=?
           WHERE nonce=? AND state='claimed' AND claim_owner=? AND claim_expires_at>?`,
        )
        .run(claimUntil, nonce, owner, timestamp).changes,
    );
  }
  consumeSourceNonce(nonce: string, owner: string): void {
    const timestamp = nowIso(),
      result = this.raw
        .prepare(
          "UPDATE source_upload_nonces SET state='consumed',used_at=?,claim_expires_at=NULL WHERE nonce=? AND state='claimed' AND claim_owner=? AND claim_expires_at>?",
        )
        .run(timestamp, nonce, owner, timestamp);
    if (result.changes !== 1)
      throw new AppError("NONCE_STATE_CONFLICT", "Upload claim was lost", 409);
  }
  releaseSourceNonce(
    nonce: string,
    owner: string,
    timestamp = nowIso(),
  ): number {
    return Number(
      this.raw
        .prepare(
          "UPDATE source_upload_nonces SET state='released',claim_owner=NULL,claimed_at=NULL,claim_expires_at=NULL WHERE nonce=? AND state='claimed' AND claim_owner=? AND claim_expires_at>?",
        )
        .run(nonce, owner, timestamp).changes,
    );
  }
}

export * from "./repositories/index.js";
export { latestDatabaseMigration } from "./migrations.js";
export { schemaSql } from "./schema.js";

export {
  openStorageDirectory,
  StorageFileMismatchError,
  verifyStorageFile,
} from "./storage-file.js";
