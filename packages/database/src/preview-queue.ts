// Default pages and pages with another size use separate tables but share one
// queue, its limits and its fencing. Row sequences are unique per table only.
const queueColumns =
  "sequence,job_id,page,status,attempt,reserved_bytes,lockdown_generation,lease_owner,lease_expires_at,error_code,created_at,updated_at";
export const previewQueueSql = `(
  SELECT ${queueColumns},NULL AS resolution_mode,NULL AS resolution_value FROM job_preview_requests
  UNION ALL
  SELECT ${queueColumns},resolution_mode,resolution_value FROM job_preview_variants
)`;
