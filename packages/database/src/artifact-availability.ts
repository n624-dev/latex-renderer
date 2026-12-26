import type { JobStages } from "@latex-renderer/contracts";
import type { JobRow, OwnedJobListRow } from "./repositories/jobs.js";
import { positiveIntegerEnvironment } from "@latex-renderer/shared";

export interface ArtifactAvailability {
  retentionHours?: number;
  now?: number;
}

export function legacyArtifactRetentionHours(
  environment: NodeJS.ProcessEnv,
): number {
  return positiveIntegerEnvironment(
    environment,
    "ARTIFACT_RETENTION_HOURS",
    24,
  );
}

export function artifactHoursForJob(
  job: {
    artifact_retention_hours?: number | null;
    auxiliary_retention_hours?: number | null;
    log_retention_hours?: number | null;
  },
  fallback = 24,
  auxiliary?: "preview" | "log",
): number {
  const hours = job.artifact_retention_hours ?? fallback;
  const scoped =
    auxiliary === "log"
      ? (job.log_retention_hours ?? job.auxiliary_retention_hours)
      : auxiliary === "preview"
        ? job.auxiliary_retention_hours
        : null;
  return Math.min(hours, scoped ?? hours);
}

export function artifactRetentionExpiresAt(
  terminalAt: string,
  hours = 24,
): string {
  const start = Date.parse(terminalAt);
  validate(hours, start);
  return new Date(start + hours * 3_600_000).toISOString();
}

export function jobHistoryRetention(
  row: JobRow | OwnedJobListRow,
  stages: JobStages | undefined,
  retentionHours: number | undefined,
  kept: boolean,
) {
  const terminal = [
    "succeeded",
    "failed",
    "canceled",
    "timeout",
    "rejected",
    "expired",
  ].includes(row.status);
  const start =
    stages?.pdf.status === "succeeded"
      ? (stages.pdf.completedAt ?? row.completed_at ?? row.updated_at)
      : terminal
        ? (row.completed_at ?? row.updated_at)
        : null;
  const deadline = (kind?: "preview" | "log") =>
    start
      ? artifactRetentionExpiresAt(
          start,
          artifactHoursForJob(row, retentionHours, kind),
        )
      : null;
  const retentionExpiresAt = kept
    ? null
    : (row.history_expired_at ?? deadline());
  const expiredAt =
    row.history_expired_at ??
    (terminal &&
    retentionExpiresAt &&
    Date.parse(retentionExpiresAt) <= Date.now()
      ? retentionExpiresAt
      : null);
  const status: JobRow["status"] = expiredAt ? "expired" : row.status;
  return { status, expiredAt, retentionExpiresAt, deadline };
}

export function artifactAvailabilityCutoff({
  retentionHours = 24,
  now = Date.now(),
}: ArtifactAvailability = {}): string {
  validate(retentionHours, now);
  return new Date(now - retentionHours * 3_600_000).toISOString();
}

function validate(hours: number, time: number): void {
  if (!Number.isSafeInteger(hours) || hours <= 0 || !Number.isFinite(time))
    throw new Error("Invalid artifact retention policy");
}

export function artifactAvailabilityParameters({
  retentionHours = 24,
  now = Date.now(),
}: ArtifactAvailability = {}) {
  validate(retentionHours, now);
  return { artifactNow: now / 1000, artifactLegacyHours: retentionHours };
}

export const jobArtifactStartSql = `COALESCE((SELECT p.pdf_completed_at FROM job_output_stages p
  WHERE p.job_id=j.id AND p.pdf_status='succeeded'),j.completed_at,j.updated_at)`;
const jobArtifactHoursSql =
  "COALESCE(j.artifact_retention_hours,:artifactLegacyHours)";
export const jobArtifactExpirySql = `unixepoch(${jobArtifactStartSql},'subsec')+${jobArtifactHoursSql}*3600`;
export const jobIsFinalSql = `EXISTS(SELECT 1 FROM project_final_versions f WHERE f.job_id=j.id)`;
export const jobHasKeptOutputsSql = `(${jobIsFinalSql}
  OR EXISTS(SELECT 1 FROM project_kept_jobs k WHERE k.job_id=j.id))`;
export const artifactExpirySql = `unixepoch(${jobArtifactStartSql},'subsec')+MIN(
  ${jobArtifactHoursSql},COALESCE(CASE a.type
    WHEN 'log' THEN COALESCE(j.log_retention_hours,j.auxiliary_retention_hours)
    WHEN 'preview' THEN j.auxiliary_retention_hours
    END,${jobArtifactHoursSql}))*3600`;

export const ARTIFACT_CURRENT_GENERATION_SQL = `
  (a.relative_path NOT LIKE 'svg/%' OR NOT EXISTS(SELECT 1 FROM job_output_stages p WHERE p.job_id=a.job_id)
    OR a.storage_generation=(SELECT p.svg_generation FROM job_output_stages p WHERE p.job_id=a.job_id))`;

// A staged Job may expose only its committed PDF generation while SVG runs.
// Retention starts at PDF publication and is never renewed by an SVG retry.
export const ARTIFACT_AVAILABLE_SQL = `
  j.deletion_status='retained'
  AND a.storage_available=1
  AND (j.status IN ('succeeded','failed','timeout','canceled','rejected') OR
   (j.status IN ('queued','validating','running') AND EXISTS(SELECT 1 FROM job_output_stages p WHERE p.job_id=j.id AND p.pdf_status='succeeded')))
  AND (${artifactExpirySql}>:artifactNow OR EXISTS(SELECT 1 FROM project_final_output_matches f WHERE f.job_id=a.job_id AND f.id=a.id)
    OR EXISTS(SELECT 1 FROM project_kept_output_matches k WHERE k.job_id=a.job_id AND k.id=a.id))
  AND ${ARTIFACT_CURRENT_GENERATION_SQL}`;
