import { retentionFor } from "./retention.js";
import { jobIsFinalSql } from "./artifact-availability.js";
import {
  decodePageCursor,
  encodePageCursor,
  AppError,
  nowIso,
  sha256Hex,
} from "@latex-renderer/shared";
import type { RendererDatabase } from "./index.js";
import type { ProjectActor } from "./project-operations.js";
import {
  assertSourceWritable,
  jobRetainsDraftInputSql,
  jobRetainsSourceSql,
  noSourceDownloadLeaseSql,
  sourceExpirySql,
  sourceRetentionEvidenceSql,
  type SourceRetentionEvidence,
  sourceReferenceKindsSql,
  sourceReferenceSetsSql,
} from "./source-lifecycle.js";
import { projectLinkedJobIdsSql, userJobSql } from "./user-visible.js";

// Keep the reference list within the gateway's JSON response budget.
const MAX_SOURCE_REFERENCES = 1_000;
const cleanupOperation = "project.apply_revision_cleanup";

type SourceRetention = { sourceId: string; reasons: string[] };

type CleanupResult = {
  projectId: string;
  removed: string[];
  estimatedSourceBytes: number;
  // Receipts from earlier versions do not contain a retention snapshot.
  retainedSources?: SourceRetention[];
};

// Input files that a live project of the user still needs.
const projectSourceRefsSql = `WITH owned AS (SELECT id,display_name FROM projects WHERE owner_user_id=:userId AND deleted_at IS NULL),
  refs(project_id,source_id) AS (
    SELECT r.project_id,r.source_id FROM owned p JOIN project_revisions r ON r.project_id=p.id
    UNION SELECT f.project_id,f.source_id FROM owned p JOIN project_draft_files f ON f.project_id=p.id
    UNION SELECT r.project_id,j.source_id FROM owned p JOIN project_revisions r ON r.project_id=p.id
      JOIN jobs j ON j.project_revision_id=r.id
      WHERE j.user_id=:userId AND ${userJobSql("j")} AND ${jobRetainsSourceSql("j")}
    UNION SELECT d.project_id,j.source_id FROM owned p JOIN job_draft_inputs d ON d.project_id=p.id
      JOIN jobs j ON j.id=d.job_id
      WHERE j.user_id=:userId AND ${userJobSql("j")} AND ${jobRetainsSourceSql("j")}
    UNION SELECT d.project_id,f.source_id FROM owned p JOIN job_draft_inputs d ON d.project_id=p.id
      JOIN jobs j ON j.id=d.job_id JOIN job_draft_input_files f ON f.job_id=j.id
      WHERE j.user_id=:userId AND ${userJobSql("j")} AND ${jobRetainsDraftInputSql("j")}
  )`;

export class ProjectStorage {
  constructor(private readonly db: RendererDatabase) {}

  /** Preserve existing size cursors and keep each time order separate from history. */
  results(
    actor: ProjectActor,
    cursor: string | undefined,
    limit: number,
    sort: "size" | "newest" | "oldest" = "size",
  ) {
    const scope =
      sort === "size" ? "storage-results" : `storage-results-${sort}`;
    const key = sort === "size" ? "size" : "createdAt";
    const after = decodePageCursor(cursor, [key, "id"], scope);
    const column = sort === "size" ? "j.output_size" : "j.created_at";
    const direction = sort === "oldest" ? "ASC" : "DESC";
    const seek = after
      ? `AND (${column},j.id) ${sort === "oldest" ? ">" : "<"} (:value,:id)`
      : "";
    const items = this.db.raw
      .prepare(
        `
      SELECT j.id,j.entrypoint,j.created_at AS createdAt,j.output_size AS outputBytes,
        p.id AS projectId,p.display_name AS projectName,
        ${jobIsFinalSql} AS isFinal,k.reason AS keptReason,${sourceExpirySql("s")} AS sourceExpiresAt,s.id sourceId,s.status,s.expires_at,s.render_retained_until,s.render_origin,${sourceRetentionEvidenceSql("s")}
      FROM jobs j
      LEFT JOIN project_kept_jobs k ON k.job_id=j.id
      LEFT JOIN project_revisions r ON r.id=j.project_revision_id
      LEFT JOIN projects p ON p.id=r.project_id AND p.owner_user_id=j.user_id AND p.deleted_at IS NULL
      LEFT JOIN sources s ON s.id=j.source_id AND s.owner_user_id=j.user_id AND s.purpose='user' AND s.status='ready' AND s.one_off_download=1
      WHERE j.user_id=:userId AND ${userJobSql("j")} AND j.deleted_at IS NULL
        AND j.status IN ('succeeded','failed','timeout','canceled','rejected') AND j.output_size>0
        AND NOT EXISTS (SELECT 1 FROM job_draft_inputs d WHERE d.job_id=j.id)
        ${seek}
      ORDER BY ${column} ${direction},j.id ${direction} LIMIT :limit`,
      )
      .all(
        {
          userId: actor.userId,
          ...(after && { value: after[key], id: after.id }),
          limit: limit + 1,
        },
        nowIso(),
      ) as unknown as (SourceRetentionEvidence & {
      id: string;
      entrypoint: string | null;
      createdAt: string;
      outputBytes: number;
      projectId: string | null;
      projectName: string | null;
      isFinal: number;
      keptReason: "latest" | "all" | "individual" | null;
      sourceId: string | null;
      sourceExpiresAt: string | null;
    })[];
    const hasMore = items.length > limit;
    if (hasMore) items.pop();
    const last = items.at(-1);
    return {
      items: items.map((row) => ({
        ...(row.sourceId && {
          sourceRetention: retentionFor(this.db, {
            kind: "source",
            id: row.sourceId,
            evidence: row,
          }),
        }),
        id: row.id,
        entrypoint: row.entrypoint,
        createdAt: row.createdAt,
        outputBytes: row.outputBytes,
        projectId: row.projectId,
        projectName: row.projectName,
        sourceExpiresAt: row.sourceExpiresAt,
        isFinal: !!row.isFinal,
        ...(row.keptReason && { keptReason: row.keptReason }),
      })),
      hasMore,
      nextCursor:
        hasMore && last
          ? encodePageCursor(
              {
                [key]:
                  sort === "size" ? String(last.outputBytes) : last.createdAt,
                id: last.id,
              },
              scope,
            )
          : null,
    };
  }

  projectSourceIds(actor: ProjectActor) {
    return this.db.raw
      .prepare(
        `${projectSourceRefsSql} SELECT DISTINCT source_id FROM refs WHERE source_id IS NOT NULL`,
      )
      .all({ userId: actor.userId })
      .map((row) => String(row.source_id));
  }

  reservations(actor: ProjectActor, projectId?: string) {
    return (
      this.db.raw
        .prepare(
          `SELECT COUNT(*) AS count FROM jobs j WHERE j.user_id=:userId AND ${userJobSql("j")}
      AND j.status IN ('reserved','uploading','queued','validating','running')
      ${projectId ? `AND j.id IN (${projectLinkedJobIdsSql})` : ""}`,
        )
        .get({ userId: actor.userId, ...(projectId ? { projectId } : {}) }) as {
        count: number;
      }
    ).count;
  }

  activeJobs(userId: string) {
    return {
      used: this.db.jobs.countActiveForUser(userId),
      limit: this.db.settings.activeJobLimit(userId).value,
    };
  }

  account(
    actor: ProjectActor,
    defaultMaxBytes: number,
    outputReservationBytes: number,
    cursor: string | undefined,
    limit: number,
  ) {
    const after = decodePageCursor(cursor, ["size", "id"], "storage-projects");
    const userId = actor.userId;
    return this.db.readSnapshot(() => {
      const enforced = this.db.jobs.storageBreakdownForUser(userId);
      const { visible } = this.db.jobs.describeStorageQuota(userId, enforced);
      // Count an archive once per live project and once for the entire account.
      const refs = `${projectSourceRefsSql}, archives AS (SELECT id,size FROM sources WHERE owner_user_id=:userId AND purpose='user' AND status!='deleted')`;
      const unassigned = this.db.raw
        .prepare(
          `${refs}
        SELECT COUNT(*) AS count,COALESCE(SUM(size),0) AS bytes FROM archives WHERE id NOT IN (SELECT source_id FROM refs WHERE source_id IS NOT NULL)`,
        )
        .get({ userId }) as { count: number; bytes: number };
      const items = this.db.raw
        .prepare(
          `${refs}, totals AS (
        SELECT p.id,p.display_name AS displayName, COALESCE(SUM(s.size),0) AS sourceBytes,
          (SELECT COUNT(*) FROM project_revisions r WHERE r.project_id=p.id) AS revisionCount
        FROM owned p LEFT JOIN refs ON refs.project_id=p.id LEFT JOIN archives s ON s.id=refs.source_id GROUP BY p.id)
        SELECT * FROM totals WHERE :size IS NULL OR (sourceBytes,id)<(CAST(:size AS INTEGER),:id)
        ORDER BY sourceBytes DESC,id DESC LIMIT :limit`,
        )
        .all({
          userId,
          size: after?.size ?? null,
          id: after?.id ?? null,
          limit: limit + 1,
        }) as {
        id: string;
        displayName: string;
        revisionCount: number;
        sourceBytes: number;
      }[];
      const hasMore = items.length > limit;
      if (hasMore) items.pop();
      const last = items.at(-1);
      return {
        quotaBytes: this.db.settings.userLimit(
          userId,
          "max_user_storage_bytes",
          defaultMaxBytes,
        ).value,
        activeJobs: this.activeJobs(userId),
        quotaUsedBytes: enforced.totalBytes,
        sourceBytes: visible.sourceBytes,
        outputBytes: visible.outputBytes,
        reservedOutputBytes: visible.reservedOutputBytes,
        reservationCount: this.reservations(actor),
        outputReservationBytes,
        unassigned,
        items,
        hasMore,
        nextCursor:
          hasMore && last
            ? encodePageCursor(
                { size: String(last.sourceBytes), id: last.id },
                "storage-projects",
              )
            : null,
      };
    });
  }

  usage(
    actor: ProjectActor,
    projectId: string,
    defaultMaxBytes: number,
    includeRetainedJobMetadataInTotals = false,
  ) {
    return this.db.readSnapshot(() =>
      this.readUsage(
        actor,
        projectId,
        defaultMaxBytes,
        includeRetainedJobMetadataInTotals,
      ),
    );
  }

  private readUsage(
    actor: ProjectActor,
    projectId: string,
    defaultMaxBytes: number,
    includeRetainedJobMetadataInTotals: boolean,
  ) {
    this.assertOwned(actor, projectId);
    const references = this.db.raw
      .prepare(
        `WITH project_jobs AS (
      SELECT j.id,j.source_id,j.status,j.lease_owner,j.source_retention_hours
      FROM (${projectLinkedJobIdsSql}) linked CROSS JOIN jobs j ON j.id=linked.id
      WHERE j.user_id=:userId AND ${userJobSql("j")}
    ), refs(id) AS (
      SELECT source_id FROM project_revisions WHERE project_id=:projectId
      UNION SELECT source_id FROM project_draft_files WHERE project_id=:projectId
      UNION SELECT j.source_id FROM project_jobs j
        WHERE j.source_id IS NOT NULL AND ${jobRetainsSourceSql("j")}
      UNION SELECT f.source_id FROM project_jobs j
        JOIN job_draft_input_files f ON f.job_id=j.id
        WHERE ${jobRetainsDraftInputSql("j")}
    ), project_sources AS (
      SELECT s.id,s.size,s.owner_user_id
      FROM refs JOIN sources s ON s.id=refs.id
      WHERE s.owner_user_id=:userId AND s.purpose='user' AND s.status!='deleted'
    ), visible_references(sourceId,archiveBytes,kind,referenceId,projectId) AS (
      SELECT s.id,s.size,'revision',r.id,p.id
      FROM project_sources s JOIN project_revisions r ON r.source_id=s.id
        JOIN projects p ON p.id=r.project_id
      WHERE p.owner_user_id=s.owner_user_id AND p.deleted_at IS NULL
      UNION ALL
      SELECT DISTINCT s.id,s.size,'draft',p.id,p.id
      FROM project_sources s JOIN project_draft_files f ON f.source_id=s.id
        JOIN projects p ON p.id=f.project_id
      WHERE p.owner_user_id=s.owner_user_id AND p.deleted_at IS NULL
      UNION ALL
      SELECT s.id,s.size,'source',j.id,NULL
      FROM project_sources s JOIN jobs j ON j.source_id=s.id
      WHERE j.user_id=s.owner_user_id AND ${userJobSql("j")} AND j.status NOT IN ('deleted','expired')
      UNION ALL
      SELECT DISTINCT s.id,s.size,'draft_input',j.id,NULL
      FROM project_sources s JOIN job_draft_input_files f ON f.source_id=s.id
        JOIN jobs j ON j.id=f.job_id
      WHERE j.user_id=s.owner_user_id AND ${userJobSql("j")} AND ${jobRetainsDraftInputSql("j")}
    ), totals AS (
      SELECT COUNT(*) AS sourceCount,COALESCE(SUM(size),0) AS sourceBytes
      FROM project_sources
    )
    SELECT visible_references.*,totals.* FROM visible_references CROSS JOIN totals
    ORDER BY sourceId,kind,projectId,referenceId LIMIT :limit`,
      )
      .all({
        projectId,
        userId: actor.userId,
        limit: MAX_SOURCE_REFERENCES + 1,
      }) as ({
      sourceId: string;
      archiveBytes: number;
      referenceId: string;
      sourceCount: number;
      sourceBytes: number;
    } & (
      | { kind: "revision" | "draft"; projectId: string }
      | { kind: "source" | "draft_input"; projectId: null }
    ))[];
    const sources = new Map<
      string,
      {
        sourceId: string;
        archiveBytes: number;
        revisions: { projectId: string; revisionId: string }[];
        draftProjectIds: string[];
        jobs: { jobId: string; kind: "source" | "draft_input" }[];
      }
    >();
    for (const ref of references.slice(0, MAX_SOURCE_REFERENCES)) {
      let source = sources.get(ref.sourceId);
      if (source === undefined) {
        source = {
          sourceId: ref.sourceId,
          archiveBytes: ref.archiveBytes,
          revisions: [],
          draftProjectIds: [],
          jobs: [],
        };
        sources.set(ref.sourceId, source);
      }
      if (ref.kind === "draft") source.draftProjectIds.push(ref.projectId);
      else if (ref.kind === "revision")
        source.revisions.push({
          projectId: ref.projectId,
          revisionId: ref.referenceId,
        });
      else source.jobs.push({ jobId: ref.referenceId, kind: ref.kind });
    }
    const enforced = this.db.jobs.storageBreakdownForUser(actor.userId);
    const { visible, quotaOnly, retainedVisibleJobMetadataBytes } =
      this.db.jobs.describeStorageQuota(actor.userId, enforced);
    // v1.7.4 included metadata from expired and deleted Jobs in the account totals.
    const retainedBytes = includeRetainedJobMetadataInTotals
      ? retainedVisibleJobMetadataBytes
      : 0;
    return {
      projectId,
      measuredAt: nowIso(),
      project: {
        sourceCount: references[0]?.sourceCount ?? 0,
        sourceBytes: references[0]?.sourceBytes ?? 0,
        sourceAttribution: [...sources.values()],
        sourceAttributionTruncated: references.length > MAX_SOURCE_REFERENCES,
        ...this.db.jobs.storageBreakdownForProject(actor.userId, projectId),
      },
      user: {
        ...visible,
        jobAndReservationBytes: visible.jobAndReservationBytes + retainedBytes,
        totalBytes: visible.totalBytes + retainedBytes,
        sourceTreeBytes: null,
        quotaUsedBytes: enforced.totalBytes,
        quotaOnly,
        quotaBytes: this.db.settings.userLimit(
          actor.userId,
          "max_user_storage_bytes",
          defaultMaxBytes,
        ).value,
        draftReplyQuota: this.db.security.draftReplyStorageUsage(actor.userId),
      },
      physicalBytes: null,
    };
  }

  protect(
    actor: ProjectActor,
    projectId: string,
    revisionId: string,
    protectedRevision: boolean,
  ) {
    return this.db.transaction(() => {
      assertSourceWritable(this.db);
      this.assertOwned(actor, projectId);
      if (
        this.db.projects.revisionOwned(revisionId, actor.userId)?.project_id !==
        projectId
      )
        throw new AppError(
          "PROJECT_REVISION_NOT_FOUND",
          "Project revision does not exist",
          404,
        );
      if (protectedRevision)
        this.db.raw
          .prepare(
            "INSERT OR IGNORE INTO project_protected_revisions(project_id,revision_id) VALUES (?,?)",
          )
          .run(projectId, revisionId);
      else
        this.db.raw
          .prepare(
            "DELETE FROM project_protected_revisions WHERE project_id=? AND revision_id=?",
          )
          .run(projectId, revisionId);
      this.audit(actor, projectId, "revision_protection_changed", {
        revisionId,
        protected: protectedRevision,
      });
      return { projectId, revisionId, protected: protectedRevision };
    });
  }

  cleanupPlan(actor: ProjectActor, projectId: string, requested: string[]) {
    this.assertOwned(actor, projectId);
    if (
      requested.length < 1 ||
      requested.length > 50 ||
      new Set(requested).size !== requested.length
    )
      throw new AppError(
        "INVALID_REVISION_SELECTION",
        "Select 1 to 50 distinct revisions",
        400,
      );
    const current = this.db.projects.latestRevision(projectId);
    const draft = this.db.drafts.getOwned(projectId, actor.userId);
    const draftSources = new Set(
      draft === undefined
        ? []
        : this.db.drafts.files(projectId).map((file) => file.source_id),
    );
    const sourceById = new Map<
      string,
      { size: number; references: number; referenceHash: string }
    >();
    const selectSource = this.db.raw.prepare(
      `SELECT s.size, ${sourceReferenceSetsSql("s")} AS referenceSets
       FROM sources s WHERE s.id=? AND s.owner_user_id=? AND s.status!='deleted'`,
    );
    const entries = [...requested].sort().map((revisionId) => {
      const revision = this.db.projects.revisionOwned(revisionId, actor.userId);
      if (revision?.project_id !== projectId)
        throw new AppError(
          "PROJECT_REVISION_NOT_FOUND",
          "Project revision does not exist",
          404,
        );
      const markers = this.db.raw
        .prepare(
          `SELECT
        EXISTS(SELECT 1 FROM project_adopted_revisions WHERE project_id=? AND revision_id=?) AS adopted,
        EXISTS(SELECT 1 FROM project_protected_revisions WHERE project_id=? AND revision_id=?) AS protected,
        EXISTS(SELECT 1 FROM project_pdf_reviews WHERE project_id=? AND revision_id=?) AS reviewed,
        EXISTS(SELECT 1 FROM jobs WHERE project_revision_id=?) AS job
      `,
        )
        .get(
          projectId,
          revisionId,
          projectId,
          revisionId,
          projectId,
          revisionId,
          revisionId,
        ) as {
        adopted: number;
        protected: number;
        reviewed: number;
        job: number;
      };
      const reasons = [
        ...(current?.id === revisionId ? ["latest"] : []),
        ...(markers.adopted ? ["adopted"] : []),
        ...(markers.protected ? ["protected"] : []),
        ...(markers.reviewed ? ["reviewed"] : []),
        ...(markers.job ? ["linked_job"] : []),
        ...(draft?.base_revision_id === revisionId ||
        (draft &&
          draft.base_revision_id == null &&
          draftSources.has(revision.source_id))
          ? ["draft_origin"]
          : []),
      ];
      let source = sourceById.get(revision.source_id);
      if (source === undefined) {
        const row = selectSource.get(revision.source_id, actor.userId) as
          { size: number; referenceSets: string } | undefined;
        if (row !== undefined) {
          const sets = JSON.parse(row.referenceSets) as string[][];
          source = {
            size: row.size,
            references: sets.reduce((sum, ids) => sum + ids.length, 0),
            referenceHash: sha256Hex(row.referenceSets),
          };
          sourceById.set(revision.source_id, source);
        }
      }
      return {
        revisionId,
        sourceId: revision.source_id,
        reasons,
        sourceBytes: source?.size ?? 0,
        references: source?.references ?? 0,
      };
    });
    const removable = entries.filter(({ reasons }) => reasons.length === 0);
    const removing = new Map<string, number>();
    for (const item of removable)
      removing.set(item.sourceId, (removing.get(item.sourceId) ?? 0) + 1);
    let estimatedSourceBytes = 0;
    for (const [sourceId, count] of removing) {
      const row = removable.find((item) => item.sourceId === sourceId);
      if (row?.references === count) estimatedSourceBytes += row.sourceBytes;
    }
    const plan = { projectId, entries, estimatedSourceBytes };
    // A new reference can take the place of an old one without changing the count.
    const referenceHashes = [...sourceById].map(([sourceId, source]) => [
      sourceId,
      source.referenceHash,
    ]);
    return {
      ...plan,
      planHash: sha256Hex(JSON.stringify({ plan, referenceHashes })),
    };
  }

  applyCleanup(
    actor: ProjectActor,
    projectId: string,
    revisions: string[],
    expectedHash: string,
    backupSources: ReadonlySet<string> | null = new Set(),
  ) {
    return this.db.transaction(() => {
      this.assertOwned(actor, projectId);
      const timestamp = nowIso();
      const requestHash = sha256Hex(JSON.stringify([...revisions].sort()));
      const receipt = this.cleanupReceipt(
        actor,
        projectId,
        expectedHash,
        timestamp,
      );
      if (receipt) {
        if (receipt.requestHash !== requestHash)
          throw new AppError(
            "IDEMPOTENCY_CONFLICT",
            "Idempotency key was reused with different inputs",
            409,
          );
        return receipt.result;
      }
      assertSourceWritable(this.db);
      const plan = this.cleanupPlan(actor, projectId, revisions);
      const sourceIds = [
        ...new Set(plan.entries.map(({ sourceId }) => sourceId)),
      ];
      const reportSources = () =>
        this.retainedSources(actor, sourceIds, timestamp, backupSources);
      const changed = plan.planHash !== expectedHash;
      if (changed || plan.entries.some(({ reasons }) => reasons.length > 0)) {
        const retainedRevisions = plan.entries.map(
          ({ revisionId, reasons }) => ({
            revisionId,
            reasons: [
              ...reasons,
              ...this.revisionLeaseReasons(revisionId, timestamp),
              ...(reasons.length
                ? []
                : [changed ? "plan_changed" : "selection_protected"]),
            ],
          }),
        );
        throw new AppError(
          changed ? "REVISION_CLEANUP_CHANGED" : "REVISION_CLEANUP_PROTECTED",
          changed
            ? "Retention changed; request a new cleanup plan"
            : "The selection contains a protected revision",
          409,
          {
            cleanupRetention: {
              retainedRevisions,
              retainedSources: reportSources(),
            },
          },
        );
      }
      for (const item of plan.entries)
        this.db.raw
          .prepare("DELETE FROM project_revisions WHERE project_id=? AND id=?")
          .run(projectId, item.revisionId);
      this.db.projects.touch(projectId, timestamp);
      const removed = plan.entries.map(({ revisionId }) => revisionId);
      this.audit(actor, projectId, "revisions_removed", { revisions: removed });
      const result = {
        projectId,
        removed,
        estimatedSourceBytes: plan.estimatedSourceBytes,
        retainedSources: reportSources(),
      };
      this.db.security.insertIdempotency({
        actorType: "user",
        actorId: actor.userId,
        operation: cleanupOperation,
        keyHash: expectedHash,
        requestHash,
        resourceId: projectId,
        responseCode: 200,
        responseJson: JSON.stringify(result),
        createdAt: timestamp,
        expiresAt: new Date(Date.parse(timestamp) + 86_400_000).toISOString(),
      });
      return result;
    });
  }

  private revisionLeaseReasons(revisionId: string, timestamp: string) {
    const row = this.db.raw
      .prepare(
        `SELECT
        EXISTS(SELECT 1 FROM jobs j WHERE j.project_revision_id=:revisionId AND j.lease_owner IS NOT NULL) AS worker,
        EXISTS(SELECT 1 FROM jobs j JOIN artifact_download_leases l ON l.job_id=j.id
          WHERE j.project_revision_id=:revisionId AND l.expires_at>:now) AS download`,
      )
      .get({ revisionId, now: timestamp }) as {
      worker: number;
      download: number;
    };
    return [
      ...(row.worker ? ["job_lease"] : []),
      ...(row.download ? ["download_lease"] : []),
    ];
  }

  private retainedSources(
    actor: ProjectActor,
    ids: string[],
    timestamp: string,
    backupSources: ReadonlySet<string> | null,
  ): SourceRetention[] {
    const select = this.db.raw.prepare(
      `WITH retaining_jobs AS (
         SELECT j.id, j.lease_owner FROM jobs j WHERE j.source_id=:id AND ${jobRetainsSourceSql("j")}
         UNION SELECT j.id, j.lease_owner FROM job_draft_input_files f
         JOIN jobs j ON j.id=f.job_id WHERE f.source_id=:id AND ${jobRetainsDraftInputSql("j")}
       )
       SELECT ${sourceExpirySql("s")} AS expires_at, s.deletion_status, ${sourceReferenceKindsSql("s")} AS referenceKinds,
        EXISTS(SELECT 1 FROM retaining_jobs j WHERE j.lease_owner IS NOT NULL) AS worker,
        EXISTS(SELECT 1 FROM retaining_jobs j JOIN artifact_download_leases l ON l.job_id=j.id
          WHERE l.expires_at>:now)
          OR NOT ${noSourceDownloadLeaseSql("s", ":now")} AS download
       FROM sources s WHERE s.id=:id AND s.owner_user_id=:userId AND s.status!='deleted'`,
    );
    return ids.flatMap((sourceId) => {
      const row = select.get({
        id: sourceId,
        userId: actor.userId,
        now: timestamp,
      }) as
        | {
            expires_at: string;
            deletion_status: string;
            referenceKinds: string;
            worker: number;
            download: number;
          }
        | undefined;
      if (row === undefined) return [];
      const [revisions, drafts, jobs, draftInputs] = JSON.parse(
        row.referenceKinds,
      ) as number[];
      const reasons = [
        ...(revisions ? ["revision_reference"] : []),
        ...(drafts ? ["draft_reference"] : []),
        ...(jobs ? ["job_reference"] : []),
        ...(draftInputs ? ["draft_input_reference"] : []),
        ...(row.worker ? ["job_lease"] : []),
        ...(row.download ? ["download_lease"] : []),
        ...(backupSources === null
          ? ["backup_check_pending"]
          : backupSources.has(sourceId)
            ? ["backup_protection"]
            : []),
        ...(row.deletion_status === "retained" && row.expires_at > timestamp
          ? ["source_expiry"]
          : []),
        ...(row.deletion_status === "retry" ? ["cleanup_retry"] : []),
        ...(row.deletion_status === "failed" ? ["cleanup_failed"] : []),
      ];
      return [
        {
          sourceId,
          reasons: reasons.length ? reasons : ["awaiting_source_cleanup"],
        },
      ];
    });
  }

  cleanupStatus(actor: ProjectActor, projectId: string, planHash: string) {
    this.assertOwned(actor, projectId);
    const receipt = this.cleanupReceipt(actor, projectId, planHash, nowIso());
    return { cleanup: receipt?.result ?? null };
  }

  private cleanupReceipt(
    actor: ProjectActor,
    projectId: string,
    planHash: string,
    timestamp: string,
  ) {
    const record = this.db.security.idempotency(
      "user",
      actor.userId,
      cleanupOperation,
      planHash,
      timestamp,
    );
    if (record?.resource_id !== projectId || record.response_json === null)
      return undefined;
    return {
      requestHash: record.request_hash,
      result: JSON.parse(record.response_json) as CleanupResult,
    };
  }

  private assertOwned(actor: ProjectActor, projectId: string) {
    if (!this.db.projects.getOwned(projectId, actor.userId))
      throw new AppError("PROJECT_NOT_FOUND", "Project does not exist", 404);
  }

  private audit(
    actor: ProjectActor,
    projectId: string,
    action: string,
    metadata: Record<string, unknown>,
  ) {
    this.db.audit({
      actorType: actor.type,
      actorId: actor.id,
      action: `project.${action}`,
      targetType: "project",
      targetId: projectId,
      result: "success",
      metadata,
    });
  }
}
