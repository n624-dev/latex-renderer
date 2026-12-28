import type { JobStages, Retention } from "@latex-renderer/contracts";
import type { RendererDatabase, JobRow, OwnedJobListRow } from "./index.js";
import { jobHistoryRetention, jobIsFinalSql } from "./artifact-availability.js";
import {
  type SourceRetentionEvidence,
  sourceRetentionEvidenceSql,
  sourceRetentionDeadline,
} from "./source-lifecycle.js";

type Target =
  | { kind: "original"; deadline: string; origin: string | null }
  | { kind: "source"; id: string; evidence?: SourceRetentionEvidence }
  | {
      kind: "job";
      artifact?: "ordinary" | "preview" | "log";
      row: JobRow | OwnedJobListRow;
      stages: JobStages | undefined;
      hours: number | undefined;
    };

/** Call after authorizing the subject. References are owner-scoped and never named.
 * Transfers protect physical bytes only. They do not extend read access. */
export function retentionFor(
  db: RendererDatabase,
  target: Target,
  now = new Date(Date.now()).toISOString(),
): Retention {
  const reasons: Retention["reasons"] = [];
  let origin: Retention["origin"] = "unknown";
  let deadline: string | null = null;
  let held = false,
    downloading = false;
  if (target.kind === "original") {
    deadline = target.deadline;
    if (
      target.origin === "host" ||
      target.origin === "user" ||
      target.origin === "project"
    )
      origin = target.origin;
  } else if (target.kind === "source") {
    const s =
      target.evidence ??
      db.raw
        .prepare(
          `SELECT s.status,s.expires_at,s.render_retained_until,s.render_origin,
      ${sourceRetentionEvidenceSql("s")}
      FROM sources s WHERE s.id=?`,
        )
        .get(now, target.id);
    if (s && s.status !== "reserved" && s.status !== "uploading") {
      held = !!s.revision || !!s.retained_job_reference;
      if (s.revision) reasons.push("revision");
      if (s.active || s.shared || s.retained_job_reference) reasons.push("job");
      downloading = !!s.downloading;
      if (
        typeof s.expires_at === "string" &&
        Number.isFinite(Date.parse(s.expires_at))
      ) {
        deadline = sourceRetentionDeadline({
          expires_at: s.expires_at,
          render_retained_until:
            typeof s.render_retained_until === "string"
              ? s.render_retained_until
              : null,
        });
        if (deadline === s.expires_at) origin = "host";
        else if (s.render_origin === "user" || s.render_origin === "host")
          origin = s.render_origin;
      }
    }
  } else {
    const { row, stages, hours } = target;
    const j =
      "is_final" in row
        ? {
            is_final: row.is_final,
            kept: row.kept_reason,
            artifact_origin: row.artifact_origin,
            downloading: row.downloading,
            preview_origin: row.preview_origin,
            log_origin: row.log_origin,
          }
        : db.raw
            .prepare(
              `SELECT j.artifact_origin,j.preview_origin,j.log_origin,EXISTS(SELECT 1 FROM artifact_download_leases l WHERE l.job_id=j.id AND l.expires_at>?) downloading,${jobIsFinalSql} is_final,
      (SELECT reason FROM project_kept_jobs k WHERE k.job_id=j.id) kept
      FROM jobs j WHERE j.id=?`,
            )
            .get(now, row.id);
    if (j) {
      if (!target.artifact && j.is_final) reasons.push("final");
      if (!target.artifact && j.kept)
        reasons.push(j.kept === "individual" ? "hold" : "project");
      held = reasons.length > 0;
      downloading = !!j.downloading;
      const policy = jobHistoryRetention(row, stages, hours, held);
      const auxiliary =
        target.artifact === "preview" || target.artifact === "log"
          ? target.artifact
          : undefined;
      deadline = auxiliary
        ? policy.deadline(auxiliary)
        : policy.retentionExpiresAt;
      const scoped =
        auxiliary === "preview"
          ? row.auxiliary_retention_hours
          : row.log_retention_hours;
      const evidence =
        auxiliary &&
        scoped != null &&
        scoped <= (row.artifact_retention_hours ?? hours ?? 24)
          ? auxiliary === "preview"
            ? j.preview_origin
            : j.log_origin
          : j.artifact_origin;
      if (evidence === "user" || evidence === "host" || evidence === "project")
        origin = evidence;
    }
  }
  if (held || (deadline && !Number.isFinite(Date.parse(deadline))))
    deadline = null;
  if (!held) reasons.unshift(deadline ? origin : "unknown");
  if (downloading) reasons.push("download");
  return {
    deadline,
    state: held ? "none" : deadline ? "timed" : "unknown",
    origin,
    reasons,
  };
}
