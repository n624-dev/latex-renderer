import type { DatabaseSync } from "node:sqlite";
import {
  artifactAvailabilityParameters,
  artifactExpirySql,
  jobArtifactExpirySql,
  jobHasKeptOutputsSql,
} from "./artifact-availability.js";
import {
  noSourceDownloadLeaseSql,
  sourceExpirySql,
  sourceReferenceCountSql,
} from "./source-lifecycle.js";

export const cleanupTerminalJobStatuses =
  "'succeeded','failed','timeout','canceled','rejected','expired'";

export const jobCleanupEligibleSql = `(
  (j.deletion_status='retained' AND j.status IN (${cleanupTerminalJobStatuses})
   AND ${jobArtifactExpirySql}<=:artifactNow)
  OR (j.status='deleting' AND j.deletion_status IN ('retained','pending','deleting'))
  OR (j.deletion_status IN ('pending','deleting','retry')
      AND (j.deletion_next_attempt_at IS NULL OR j.deletion_next_attempt_at<=:now))
) AND NOT ${jobHasKeptOutputsSql} AND j.lease_owner IS NULL
  AND (j.reviewed_cleanup IS NULL OR NOT EXISTS (SELECT 1 FROM project_pdf_reviews r WHERE r.job_id=j.id))
  AND NOT EXISTS (SELECT 1 FROM pdf_inspections i WHERE i.job_id=j.id
    AND i.status='running' AND (i.lease_until IS NULL OR i.lease_until>:now))
  AND NOT EXISTS (SELECT 1 FROM artifact_download_leases l WHERE l.job_id=j.id AND l.expires_at>:now)
  AND NOT EXISTS (SELECT 1 FROM job_preview_requests p WHERE p.job_id=j.id AND p.status='running')
  AND NOT EXISTS (SELECT 1 FROM job_preview_variants p WHERE p.job_id=j.id AND p.status='running')`;

// A retained Job keeps its output files but its supporting artifacts still
// expire. For other Jobs, whole-Job cleanup takes over at the Job deadline.
export const auxiliaryCleanupEligibleSql = `
  ((a.type IN ('log','preview') AND ${jobArtifactExpirySql}>:artifactNow)
    OR (a.type NOT IN ('pdf','svg','svg_manifest') AND ${jobHasKeptOutputsSql}))
  AND j.status IN (${cleanupTerminalJobStatuses}) AND j.deletion_status='retained'
  AND j.lease_owner IS NULL
  AND ${artifactExpirySql}<=:artifactNow
  AND NOT EXISTS (SELECT 1 FROM artifact_download_leases l WHERE l.artifact_id=a.id AND l.expires_at>:now)
  AND NOT EXISTS (SELECT 1 FROM job_preview_requests p WHERE p.job_id=j.id AND p.status='running')
  AND NOT EXISTS (SELECT 1 FROM job_preview_variants p WHERE p.job_id=j.id AND p.status='running')`;

const retainedSourceSql = `s.deletion_status='retained' AND s.status IN ('ready','expired')`;
// Keep the legacy deletion timing for claims that may have been requested by an administrator.
const sourceDeletionOverridesDeadlineSql = `s.deletion_origin IN ('explicit','unknown')`;
// Older cleanup runs may have scheduled an archive recheck on a retained Source.
const sourceDeletionRetryAtSql = `CASE WHEN ${retainedSourceSql}
  AND COALESCE(s.deletion_origin,'automatic')='automatic' THEN NULL ELSE s.deletion_next_attempt_at END`;

export const sourceCleanupEligibleSql = `(
  (${retainedSourceSql})
  OR (s.status='deleting' AND s.deletion_status IN ('retained','pending','deleting'))
  OR s.deletion_status IN ('pending','deleting','retry')
) AND (${sourceDeletionOverridesDeadlineSql} OR ${sourceExpirySql("s")}<=:now)
  AND COALESCE(${sourceDeletionRetryAtSql},:now)<=:now
  AND ${sourceReferenceCountSql("s")}=0 AND ${noSourceDownloadLeaseSql("s", ":now")}
  AND (s.reviewed_cleanup IS NULL OR (s.upload_lease_owner IS NULL
    AND NOT EXISTS (SELECT 1 FROM source_refs r WHERE r.source_id=s.id
      AND r.revoked_at IS NULL AND r.expires_at>:now)))`;

export const sourceCleanupEligibleAtSql = `CASE
  WHEN ${sourceDeletionOverridesDeadlineSql} THEN COALESCE(s.deletion_next_attempt_at,s.updated_at)
  WHEN s.deletion_status='retained' AND s.status<>'deleting'
    THEN MAX(${sourceExpirySql("s")},COALESCE(${sourceDeletionRetryAtSql},${sourceExpirySql("s")}))
  ELSE MAX(${sourceExpirySql("s")},COALESCE(s.deletion_next_attempt_at,s.updated_at))
END`;

/** Remaining work in the budgeted Job, auxiliary artifact, and Source cleanup batches. Backup
 * leases can delay deletion of a Source that meets the database criteria. */
export function readCleanupBacklog(
  db: DatabaseSync,
  retentionHours = 24,
): { count: number; oldestPendingSeconds: number | null } {
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count, MIN(eligible_at) AS oldest FROM (
        SELECT CASE WHEN j.deletion_status='retained' AND j.status<>'deleting'
          THEN ${jobArtifactExpirySql}
          ELSE unixepoch(COALESCE(j.deletion_next_attempt_at,j.updated_at),'subsec')
        END AS eligible_at FROM jobs j WHERE ${jobCleanupEligibleSql}
        UNION ALL
        SELECT ${artifactExpirySql}
        FROM artifacts a JOIN jobs j ON j.id=a.job_id WHERE ${auxiliaryCleanupEligibleSql}
        UNION ALL
        SELECT unixepoch(${sourceCleanupEligibleAtSql},'subsec')
        FROM sources s WHERE ${sourceCleanupEligibleSql}
      )`,
    )
    .get({
      ...artifactAvailabilityParameters({ retentionHours, now }),
      now: new Date(now).toISOString(),
    }) as { count: number; oldest: number | null };
  return {
    count: row.count,
    oldestPendingSeconds:
      row.oldest === null
        ? null
        : Math.max(0, Math.floor((now - Math.round(row.oldest * 1000)) / 1000)),
  };
}
