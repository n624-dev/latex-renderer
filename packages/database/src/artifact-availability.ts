import { positiveIntegerEnvironment } from "@latex-renderer/shared";

export interface ArtifactAvailability {
  retentionHours?: number;
  now?: number;
}

export function legacyArtifactRetentionHours(environment: NodeJS.ProcessEnv): number {
  return positiveIntegerEnvironment(environment, "ARTIFACT_RETENTION_HOURS", 24);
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
  const scoped = auxiliary === "log"
    ? job.log_retention_hours ?? job.auxiliary_retention_hours
    : auxiliary === "preview" ? job.auxiliary_retention_hours : null;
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

export function artifactAvailabilityParameters({ retentionHours = 24, now = Date.now() }: ArtifactAvailability = {}) {
  validate(retentionHours, now);
  return { artifactNow: now / 1000, artifactLegacyHours: retentionHours };
}

export const jobArtifactStartSql = `COALESCE((SELECT p.pdf_completed_at FROM job_output_stages p
  WHERE p.job_id=j.id AND p.pdf_status='succeeded'),j.completed_at,j.updated_at)`;
const jobArtifactHoursSql = "COALESCE(j.artifact_retention_hours,:artifactLegacyHours)";
export const jobArtifactExpirySql = `unixepoch(${jobArtifactStartSql},'subsec')+${jobArtifactHoursSql}*3600`;
export const auxiliaryArtifactExpirySql = `unixepoch(${jobArtifactStartSql},'subsec')+COALESCE(
  CASE WHEN a.type='log' THEN j.log_retention_hours END,j.auxiliary_retention_hours,${jobArtifactHoursSql})*3600`;

// A staged Job may expose only its committed PDF generation while SVG runs.
// Retention starts at PDF publication and is never renewed by an SVG retry.
export const ARTIFACT_AVAILABLE_SQL = `
  j.deletion_status='retained'
  AND (j.status IN ('succeeded','failed','timeout','canceled','rejected') OR
   (j.status IN ('queued','validating','running') AND EXISTS(SELECT 1 FROM job_output_stages p WHERE p.job_id=j.id AND p.pdf_status='succeeded')))
  AND ${jobArtifactExpirySql}>:artifactNow
  AND (a.type NOT IN ('preview','log') OR ${auxiliaryArtifactExpirySql}>:artifactNow)
  AND (a.relative_path NOT LIKE 'svg/%' OR NOT EXISTS(SELECT 1 FROM job_output_stages p WHERE p.job_id=j.id)
    OR a.storage_generation=(SELECT p.svg_generation FROM job_output_stages p WHERE p.job_id=j.id))`;
