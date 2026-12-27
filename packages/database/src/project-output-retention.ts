import { reviewExistingRetention } from "./reviewed-retention.js";
import { retentionFor } from "./retention.js";
import { createHash } from "node:crypto";
import type {
  ProjectRetention,
  ProjectRetentionUpdate,
} from "@latex-renderer/contracts";
import { AppError, newId, nowIso, sha256Hex } from "@latex-renderer/shared";
import type { RendererDatabase } from "./index.js";
import {
  artifactAvailabilityParameters,
  artifactRetentionExpiresAt,
  jobArtifactExpirySql,
  jobArtifactStartSql,
} from "./artifact-availability.js";
import { ProjectOperations, type ProjectActor } from "./project-operations.js";
import { applyJobHours, reviewJobHours } from "./job-output-retention.js";
import { assertSourceWritable } from "./source-lifecycle.js";

type Policy = Pick<ProjectRetention, "mode"> & {
  immediate: number;
  policyId: string | null;
  revision: string | null;
  finalRevision: string | null;
  finalJob: string | null;
  hours: number | null;
  hoursRevision: string | null;
};
type Kept = ProjectRetention["keptJobs"][number];
const pageSize = 50;

export class ProjectOutputRetention {
  constructor(
    private readonly db: RendererDatabase,
    private readonly retentionHours = 24,
  ) {}

  private policy(actor: ProjectActor, projectId: string) {
    const policy = this.db.raw
      .prepare(
        `SELECT COALESCE(o.mode,'final') mode,
      COALESCE(o.immediate,0) immediate,o.policy_id policyId,o.revision,
      p.output_retention_hours hours,p.output_retention_revision hoursRevision,
      p.final_selection_revision finalRevision,f.job_id finalJob
      FROM projects p LEFT JOIN project_output_policies o ON o.project_id=p.id
      LEFT JOIN project_final_versions f ON f.project_id=p.id
      WHERE p.id=? AND p.owner_user_id=? AND p.deleted_at IS NULL`,
      )
      .get(projectId, actor.userId) as Policy | undefined;
    if (!policy)
      throw new AppError("PROJECT_NOT_FOUND", "Project does not exist", 404);
    return {
      ...policy,
      pinningAllowed: this.db.settings.allowsProjectPinning(actor.userId),
      duration: this.db.settings.projectHours(actor.userId, policy.hours),
    };
  }

  private retainedBytes(userId: string, projectId: string) {
    // A final can also be held by a mode. Attribute each selected file once.
    return this.db.raw
      .prepare(
        `WITH owned AS (
      SELECT id FROM projects WHERE owner_user_id=:userId AND deleted_at IS NULL
    ), retained AS (
      SELECT k.project_id, k.job_id, a.size FROM owned p
        JOIN project_kept_jobs k ON k.project_id=p.id
        JOIN project_kept_artifacts a ON a.job_id=k.job_id
      UNION ALL
      SELECT f.project_id, f.job_id, a.size FROM owned p
        JOIN project_final_versions f ON f.project_id=p.id
        JOIN project_final_version_artifacts a ON a.project_id=f.project_id
        WHERE NOT EXISTS(SELECT 1 FROM project_kept_jobs k WHERE k.job_id=f.job_id)
    )
    SELECT COALESCE(SUM(CASE WHEN r.project_id=:projectId THEN r.size END),0) project,
      COALESCE(SUM(r.size),0) user
    FROM retained r JOIN jobs j ON j.id=r.job_id WHERE j.user_id=:userId`,
      )
      .get({ projectId, userId }) as { project: number; user: number };
  }

  get(actor: ProjectActor, projectId: string, cursor = ""): ProjectRetention {
    return this.db.readSnapshot(() => {
      const policy = this.policy(actor, projectId);
      const rows = this.db.raw
        .prepare(
          `WITH kept AS (
        SELECT job_id,reason,kept_at FROM project_kept_jobs WHERE project_id=:projectId AND job_id>:cursor
        UNION ALL SELECT job_id,'final',marked_at FROM project_final_versions f
          WHERE project_id=:projectId AND job_id>:cursor
          AND NOT EXISTS (SELECT 1 FROM project_kept_jobs k WHERE k.job_id=f.job_id)
      )
      SELECT job_id jobId,reason,kept_at keptAt,j.project_revision_id revisionId,j.source_id sourceId,
        ${jobArtifactStartSql} started,j.artifact_retention_hours hours,j.artifact_origin origin,
        CASE WHEN reason='final' THEN (SELECT SUM(size) FROM project_final_version_artifacts WHERE project_id=:projectId)
          ELSE (SELECT SUM(size) FROM project_kept_artifacts a WHERE a.job_id=j.id) END bytes
      FROM kept JOIN jobs j ON j.id=kept.job_id WHERE j.user_id=:userId
      ORDER BY kept.job_id LIMIT :limit`,
        )
        .all({
          projectId,
          cursor,
          userId: actor.userId,
          limit: pageSize + 1,
        }) as unknown as (Omit<Kept, "final" | "originalExpiresAt"> & {
        started: string;
        origin: string | null;
        hours: number | null;
      })[];
      const keptJobs = rows
        .slice(0, pageSize)
        .map(({ started, hours, origin, ...row }) => {
          const originalExpiresAt = artifactRetentionExpiresAt(
            started,
            hours ?? this.retentionHours,
          );
          return {
            ...row,
            final: policy.finalJob === row.jobId,
            originalExpiresAt,
            originalRetention: retentionFor(this.db, {
              kind: "original",
              deadline: originalExpiresAt,
              origin,
            }),
          };
        });
      return {
        projectId,
        mode: policy.mode,
        immediate: !!policy.immediate,
        pinningAllowed: policy.pinningAllowed,
        retainedBytes: this.retainedBytes(actor.userId, projectId),
        hours: policy.duration,
        keptJobs,
        nextCursor:
          rows.length > pageSize ? (keptJobs.at(-1)?.jobId ?? null) : null,
        plan: null,
      };
    });
  }

  private reviewReleaseAll(projectId: string, finalJob: string | null) {
    // Stream the full set in index order. Equal totals can hide a replaced latest Job.
    const digest = createHash("sha256");
    const totals = { count: 0, bytes: 0, expireNow: 0 };
    const rows = this.db.raw.prepare(`
      SELECT k.job_id,k.policy_id,k.reason,k.kept_at,${jobArtifactExpirySql} expires,
        (SELECT COALESCE(SUM(size),0) FROM project_kept_artifacts a WHERE a.job_id=k.job_id) bytes
      FROM project_kept_jobs k JOIN jobs j ON j.id=k.job_id
      WHERE k.project_id=:projectId ORDER BY k.job_id`);
    const { artifactNow, artifactLegacyHours } = artifactAvailabilityParameters(
      {
        retentionHours: this.retentionHours,
      },
    );
    for (const row of rows.iterate({ projectId, artifactLegacyHours })) {
      digest.update(JSON.stringify(row));
      totals.count++;
      totals.bytes += Number(row.bytes);
      if (row.job_id !== finalJob && Number(row.expires) <= artifactNow)
        totals.expireNow++;
    }
    return { totals, identity: digest.digest("hex") };
  }

  async update(
    actor: ProjectActor,
    projectId: string,
    input: ProjectRetentionUpdate,
    storageRoot: string | undefined,
  ): Promise<ProjectRetention> {
    const { change, target, immediate = false, planHash, hours } = input;
    if (change === "cleanup") {
      if (target || hours !== undefined || immediate)
        throw new AppError("INVALID_REQUEST", "Request body is invalid", 400);
      const cleanup = await reviewExistingRetention(
        this.db,
        actor,
        {
          kind: "project",
          projectId,
          policy: () => this.policy(actor, projectId),
          cursor: input.cursor,
          planHash,
        },
        storageRoot,
      );
      const state = this.get(actor, projectId);
      return cleanup.applied
        ? { ...state, cleanup }
        : {
            ...state,
            plan: {
              change,
              immediate: false,
              target: null,
              expiresOnRelease: false,
              planHash: cleanup.planHash,
              cleanup,
            },
          };
    }
    if (input.cursor !== undefined)
      throw new AppError("INVALID_REQUEST", "Request body is invalid", 400);
    const duration = change === "hours" || change === "inherit";
    if ((change === "hours") !== (hours !== undefined))
      throw new AppError(
        "INVALID_REQUEST",
        "Supply hours only for a duration change",
        400,
      );
    if (
      (!duration && (change === "pin" || change === "release") !== !!target) ||
      (immediate && change !== "latest")
    )
      throw new AppError(
        "INVALID_REQUEST",
        "Only pin and release require a target. Only latest supports immediate cleanup.",
        400,
      );
    const projects = new ProjectOperations(this.db);
    const review = () => {
      assertSourceWritable(this.db);
      const policy = this.policy(actor, projectId);
      if (
        !policy.pinningAllowed &&
        ["latest", "all", "individual", "pin"].includes(change)
      )
        throw new AppError(
          "FORBIDDEN",
          "Long-term output retention is disabled",
          403,
        );
      const maximum = target
        ? policy.duration.effective
        : policy.duration.maximum;
      if (
        hours !== undefined &&
        (!Number.isSafeInteger(hours) || hours < 1 || hours > maximum)
      )
        throw new AppError(
          "CONFIG_OUT_OF_RANGE",
          "Configuration value is outside its safe range",
          400,
        );
      let summary: Omit<Kept, "keptAt"> | null = null;
      let identity: unknown = null;
      const jobReview =
        duration && target
          ? reviewJobHours(
              this.db,
              actor,
              projectId,
              target,
              hours ?? maximum,
              change === "hours" || policy.duration.source === "project"
                ? "project"
                : policy.duration.source === "user"
                  ? "user"
                  : "host",
            )
          : null;
      if (target && !duration) {
        const kept = this.db.raw
          .prepare(
            "SELECT reason,kept_at FROM project_kept_jobs WHERE project_id=? AND job_id=?",
          )
          .get(projectId, target.jobId) as
          { reason: Kept["reason"]; kept_at: string } | undefined;
        if (change === "pin" && (policy.mode !== "individual" || kept))
          throw new AppError(
            "RETENTION_CONFLICT",
            "Select individual storage and a Job that is not already kept",
            409,
          );
        if (change === "release" && !kept)
          throw new AppError(
            "RETENTION_CONFLICT",
            "This Job has no separate retention to release",
            409,
          );
        const job = this.db.jobs.getVisible(target.jobId);
        if (
          !job ||
          job.user_id !== actor.userId ||
          job.project_revision_id !== target.revisionId ||
          !job.source_id
        )
          throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
        const files: readonly { size: number }[] = kept
          ? (this.db.raw
              .prepare(
                "SELECT * FROM project_kept_artifacts WHERE job_id=? ORDER BY relative_path",
              )
              .all(target.jobId) as { size: number }[])
          : projects.finalVersionCandidates(
              actor,
              projectId,
              target,
              this.retentionHours,
            );
        identity = { kept, files };
        const originalRetention = retentionFor(this.db, {
          kind: "job",
          row: job,
          stages: this.db.outputStages.publicState(job.id),
          hours: this.retentionHours,
          artifact: "ordinary",
        });
        summary = {
          originalRetention,
          ...target,
          sourceId: job.source_id,
          reason: kept?.reason ?? "individual",
          final: policy.finalJob === job.id,
          bytes: files.reduce((sum, file) => sum + file.size, 0),
          originalExpiresAt:
            originalRetention.deadline ??
            artifactRetentionExpiresAt(
              this.db.outputStages.retentionStart(
                job.id,
                job.completed_at ?? job.updated_at,
              ),
              job.artifact_retention_hours ?? this.retentionHours,
            ),
        };
      }
      const bulk =
        change === "release-all"
          ? this.reviewReleaseAll(projectId, policy.finalJob)
          : null;
      const expiresOnRelease = bulk
        ? bulk.totals.expireNow > 0
        : change === "release" &&
          !!summary &&
          !summary.final &&
          Date.parse(summary.originalExpiresAt) <= Date.now();
      const impact = {
        change,
        immediate,
        ...(duration && { proposedHours: hours ?? maximum }),
        ...(jobReview && { job: jobReview.impact }),
        target: summary,
        expiresOnRelease,
        ...(bulk && { releaseAll: bulk.totals }),
      };
      const hash = sha256Hex(
        JSON.stringify({
          projectId,
          policy,
          impact,
          actor: [
            actor.type,
            actor.id,
            actor.jobReader?.kind === "api-key"
              ? actor.jobReader.credentialOwnerId
              : null,
          ],
          identity: jobReview?.identity ?? bulk?.identity ?? identity,
        }),
      );
      return { policy, plan: { ...impact, planHash: hash } };
    };

    if (planHash === undefined)
      return this.db.readSnapshot(() => ({
        ...this.get(actor, projectId),
        plan: review().plan,
      }));
    const conflict = () =>
      new AppError(
        "RETENTION_CHANGED",
        "Review the current retention plan again",
        409,
      );
    if (change === "pin" && target) {
      if (planHash !== this.db.readSnapshot(review).plan.planHash)
        throw conflict();
      await projects.verifyOutputs(
        actor,
        projectId,
        target,
        storageRoot,
        this.retentionHours,
      );
    }
    return this.db.transaction(() => {
      const { policy, plan } = review();
      if (planHash !== plan.planHash) throw conflict();
      const revision = newId("policy");
      if (plan.job && plan.proposedHours !== undefined) {
        applyJobHours(
          this.db,
          plan.job,
          plan.proposedHours,
          change === "hours",
          revision,
        );
      } else if (duration) {
        this.db.raw
          .prepare(
            `UPDATE projects SET output_retention_hours=?,output_retention_revision=?
          WHERE id=? AND owner_user_id=?`,
          )
          .run(hours ?? null, revision, projectId, actor.userId);
      } else if (
        change === "pin" ||
        change === "release" ||
        change === "release-all"
      ) {
        if (change === "release-all")
          this.db.raw
            .prepare("DELETE FROM project_kept_jobs WHERE project_id=?")
            .run(projectId);
        else if (!target || !policy.policyId) throw conflict();
        else if (change === "pin")
          this.db.raw
            .prepare(
              "INSERT INTO project_kept_jobs(job_id,project_id,reason,policy_id,kept_at) VALUES (?,?,'individual',?,?)",
            )
            .run(target.jobId, projectId, policy.policyId, nowIso());
        else
          this.db.raw
            .prepare(
              "DELETE FROM project_kept_jobs WHERE project_id=? AND job_id=?",
            )
            .run(projectId, target.jobId);
        this.db.raw
          .prepare(
            "UPDATE project_output_policies SET revision=? WHERE project_id=?",
          )
          .run(revision, projectId);
      } else if (policy.mode !== change || !!policy.immediate !== immediate) {
        this.db.settings.setProjectMode(projectId, change, immediate, revision);
      }
      this.db.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: "project.output_retention.updated",
        targetType: "project",
        targetId: projectId,
        result: "success",
        metadata: {
          previousMode: policy.mode,
          previousHours: policy.duration,
          ...plan,
        },
      });
      return this.get(actor, projectId);
    });
  }
}
