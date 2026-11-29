import { AppError, nowIso, sha256Hex } from "@latex-renderer/shared";
import type { RendererDatabase } from "./index.js";
import type { ProjectActor } from "./project-operations.js";
import {
  assertSourceWritable,
  sourceReferenceSetsSql,
} from "./source-lifecycle.js";

// Keep the reference list within the gateway's JSON response budget.
const MAX_SOURCE_REFERENCES = 1_000;
const cleanupOperation = "project.apply_revision_cleanup";

type CleanupResult = {
  projectId: string;
  removed: string[];
  estimatedSourceBytes: number;
};

export class ProjectStorage {
  constructor(private readonly db: RendererDatabase) {}

  usage(actor: ProjectActor, projectId: string, defaultMaxBytes: number) {
    this.assertOwned(actor, projectId);
    const references = this.db.raw
      .prepare(
        `WITH refs(id) AS (
      SELECT source_id FROM project_revisions WHERE project_id=?
      UNION SELECT source_id FROM project_draft_files WHERE project_id=?
    ), project_sources AS (
      SELECT s.id,s.size,s.owner_user_id
      FROM refs JOIN sources s ON s.id=refs.id
      WHERE s.owner_user_id=? AND s.status!='deleted'
    ), visible_references(sourceId,archiveBytes,projectId,revisionId) AS (
      SELECT s.id,s.size,p.id,r.id
      FROM project_sources s JOIN project_revisions r ON r.source_id=s.id
        JOIN projects p ON p.id=r.project_id
      WHERE p.owner_user_id=s.owner_user_id AND p.deleted_at IS NULL
      UNION ALL
      SELECT DISTINCT s.id,s.size,p.id,NULL
      FROM project_sources s JOIN project_draft_files f ON f.source_id=s.id
        JOIN projects p ON p.id=f.project_id
      WHERE p.owner_user_id=s.owner_user_id AND p.deleted_at IS NULL
    ), totals AS (
      SELECT COUNT(*) AS sourceCount,COALESCE(SUM(size),0) AS sourceBytes
      FROM project_sources
    )
    SELECT visible_references.*,totals.* FROM visible_references CROSS JOIN totals
    ORDER BY sourceId,projectId,revisionId LIMIT ?`,
      )
      .all(projectId, projectId, actor.userId, MAX_SOURCE_REFERENCES + 1) as {
      sourceId: string;
      archiveBytes: number;
      projectId: string;
      revisionId: string | null;
      sourceCount: number;
      sourceBytes: number;
    }[];
    const sources = new Map<
      string,
      {
        sourceId: string;
        archiveBytes: number;
        revisions: { projectId: string; revisionId: string }[];
        draftProjectIds: string[];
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
        };
        sources.set(ref.sourceId, source);
      }
      if (ref.revisionId === null) source.draftProjectIds.push(ref.projectId);
      else
        source.revisions.push({
          projectId: ref.projectId,
          revisionId: ref.revisionId,
        });
    }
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
        ...this.db.jobs.storageBreakdownForUser(actor.userId, true),
        sourceTreeBytes: null,
        quotaBytes: this.db.settings.value(
          "max_user_storage_bytes",
          defaultMaxBytes,
        ),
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
  ) {
    return this.db.transaction(() => {
      this.assertOwned(actor, projectId);
      const timestamp = nowIso();
      const requestHash = sha256Hex(JSON.stringify([...revisions].sort()));
      const receipt = this.cleanupReceipt(
        actor, projectId, expectedHash, timestamp,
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
      if (plan.planHash !== expectedHash)
        throw new AppError(
          "REVISION_CLEANUP_CHANGED",
          "Retention changed; request a new cleanup plan",
          409,
        );
      if (plan.entries.some(({ reasons }) => reasons.length > 0))
        throw new AppError(
          "REVISION_CLEANUP_PROTECTED",
          "The selection contains a protected revision",
          409,
        );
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
      "user", actor.userId, cleanupOperation, planHash, timestamp,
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
