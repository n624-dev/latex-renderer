import { retentionFor } from "./retention.js";
import { createHash } from "node:crypto";
import type { ProjectRetentionUpdate } from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import type { RendererDatabase } from "./index.js";
import {
  ARTIFACT_AVAILABLE_SQL,
  artifactAvailabilityParameters,
  artifactRetentionExpiresAt,
  jobArtifactStartSql,
  jobHasKeptOutputsSql,
} from "./artifact-availability.js";
import { userJobSql } from "./user-visible.js";
import type { ProjectActor } from "./project-operations.js";

type Target = NonNullable<ProjectRetentionUpdate["target"]>;

// A Project owner can explicitly retime one published result. Never turn a
// held, retired, in-flight or expired Job back into a timed, usable result.
export function reviewJobHours(
  db: RendererDatabase,
  actor: ProjectActor,
  projectId: string,
  target: Target,
  hours: number,
  proposedOrigin: "project" | "user" | "host",
) {
  const now = Date.now();
  const row = db.raw
    .prepare(
      `SELECT j.source_id sourceId, j.source_sha256, j.status,
      j.artifact_origin,j.artifact_retention_hours hours, j.auxiliary_retention_hours, j.log_retention_hours,
      j.retention_revision, j.retention_overridden overridden, ${jobArtifactStartSql} started
    FROM jobs j JOIN project_revisions r ON r.id=j.project_revision_id
    JOIN sources s ON s.id=r.source_id
    WHERE j.id=? AND r.project_id=? AND r.id=? AND j.user_id=?
      AND ${userJobSql("j")} AND j.entrypoint=r.entrypoint AND j.engine=r.engine
      AND s.owner_user_id=j.user_id AND s.id=j.source_id AND s.status='ready'
      AND s.sha256=j.source_sha256 AND s.size=j.source_size
      AND j.status IN ('succeeded','failed','timeout','canceled') AND j.lease_owner IS NULL
      AND j.deletion_status='retained' AND NOT ${jobHasKeptOutputsSql}
      AND NOT EXISTS(SELECT 1 FROM project_pdf_reviews WHERE job_id=j.id)
      AND NOT EXISTS(SELECT 1 FROM job_draft_inputs WHERE job_id=j.id)
      AND NOT EXISTS(SELECT 1 FROM job_preview_requests WHERE job_id=j.id AND status IN ('queued','running'))
      AND NOT EXISTS(SELECT 1 FROM job_preview_variants WHERE job_id=j.id AND status IN ('queued','running'))
      AND NOT EXISTS(SELECT 1 FROM pdf_inspections WHERE job_id=j.id AND status='running')`,
    )
    .get(target.jobId, projectId, target.revisionId, actor.userId);
  if (
    !row ||
    typeof row.hours !== "number" ||
    typeof row.started !== "string" ||
    typeof row.sourceId !== "string" ||
    db.artifacts.hasActiveTransfers(
      target.jobId,
      new Date(now).toISOString(),
    ) ||
    !db.artifacts.getDownloadable(target.jobId, "result.pdf", { now })
  )
    throw new AppError(
      "RETENTION_CONFLICT",
      "Select an available, unprotected Project result",
      409,
    );
  const currentExpiresAt = artifactRetentionExpiresAt(row.started, row.hours);
  const proposedExpiresAt = artifactRetentionExpiresAt(row.started, hours);
  const expiresNow = Date.parse(proposedExpiresAt) <= now;
  const digest = createHash("sha256").update(JSON.stringify(row));
  let bytes = 0;
  let artifactCount = 0;
  // Include exact file identities without accumulating an entire SVG set.
  for (const file of db.raw
    .prepare(
      `SELECT a.id,a.type,a.relative_path,a.size,a.sha256,a.storage_generation
    FROM artifacts a JOIN jobs j ON j.id=a.job_id WHERE j.id=? AND ${ARTIFACT_AVAILABLE_SQL}
    ORDER BY a.relative_path`,
    )
    .iterate(artifactAvailabilityParameters({ now }), target.jobId)) {
    digest.update(JSON.stringify(file));
    bytes += Number(file.size);
    artifactCount++;
  }
  return {
    identity: digest.digest("hex"),
    impact: {
      ...target,
      sourceId: row.sourceId,
      currentHours: row.hours,
      overridden: !!row.overridden,
      currentRetention: retentionFor(db, {
        kind: "original",
        origin:
          typeof row.artifact_origin === "string" ? row.artifact_origin : null,
        deadline: currentExpiresAt,
      }),
      proposedRetention: retentionFor(db, {
        kind: "original",
        origin: proposedOrigin,
        deadline: proposedExpiresAt,
      }),
      currentExpiresAt,
      proposedExpiresAt,
      expiresNow,
      artifactCount,
      bytes,
      estimatedReleaseBytes: expiresNow ? bytes : 0,
    },
  };
}

// Called inside the same immediate transaction as the second review. Extending
// a PDF cannot reopen an expired preview or log.
export function applyJobHours(
  db: RendererDatabase,
  job: Pick<
    ReturnType<typeof reviewJobHours>["impact"],
    | "jobId"
    | "currentExpiresAt"
    | "proposedExpiresAt"
    | "expiresNow"
    | "proposedRetention"
  >,
  hours: number,
  override: boolean,
  revision: string,
) {
  const now = Date.now();
  if (
    Date.parse(job.currentExpiresAt) <= now ||
    job.expiresNow !== Date.parse(job.proposedExpiresAt) <= now
  )
    throw new AppError(
      "RETENTION_CHANGED",
      "Review the current retention plan again",
      409,
    );
  db.raw
    .prepare(
      `UPDATE jobs SET
    auxiliary_retention_hours=MIN(artifact_retention_hours,COALESCE(auxiliary_retention_hours,artifact_retention_hours)),
    log_retention_hours=MIN(artifact_retention_hours,COALESCE(log_retention_hours,auxiliary_retention_hours,artifact_retention_hours)),
    preview_origin=CASE WHEN artifact_retention_hours<auxiliary_retention_hours THEN artifact_origin ELSE preview_origin END,
    log_origin=CASE WHEN artifact_retention_hours<log_retention_hours THEN artifact_origin ELSE log_origin END,
    artifact_origin=?,artifact_retention_hours=?,retention_revision=?,retention_overridden=? WHERE id=?`,
    )
    .run(
      job.proposedRetention.origin,
      hours,
      revision,
      Number(override),
      job.jobId,
    );
}
