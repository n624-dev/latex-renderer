import type { DatabaseSync } from "node:sqlite";

// A result's primary key is also its idempotency key. Correlation never depends
// on the latest event for a target (an SVG retry can reuse the same Job).
export const auditResultPrefix = "audit_end_";
export const backupFailurePrefix = "audit_backup_failure:";
// Cleanup saves its cutoff with each prune. Manager journals outlive pruned
// entries, and a longer retention period must not bring those entries back.
export const auditPrunedKey = "audit_pruned_before";
const retries =
  "'render.retried','remote_mcp.render.retried','render.svg.retried'";
const deletions =
  "'render.deleted','render.bulk_deleted','admin.source.deleted'";

// Connection-local triggers run inside the writer's transition, including
// lease recovery and cleanup retries. Existing target and primary indexes
// cover both lookups. Legacy requests have no tracking marker.
export function installAuditOutcomes(db: DatabaseSync) {
  // Cleanup installs these same temporary triggers. Private backup details
  // expire in the transaction that prunes the corresponding completion.
  db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS audit_backup_failure_delete
 AFTER DELETE ON main.audit_logs
 WHEN OLD.action='backup.create_requested' AND OLD.result='failed'
 BEGIN
 DELETE FROM system_settings WHERE key='${backupFailurePrefix}'||OLD.id;
 END;`);
  for (const type of ["job", "source"] as const) {
    const deleted =
      "NEW.deletion_status IN ('deleted','failed') AND NEW.deletion_status IS NOT OLD.deletion_status";
    const finished =
      "NEW.status IN ('succeeded','failed','rejected','timeout','canceled') AND OLD.status IN ('reserved','uploading','queued','validating','running')";
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS audit_${type}_result
 AFTER UPDATE OF status,deletion_status ON main.${type}s
 WHEN (${deleted}) ${type === "job" ? `OR (${finished})` : ""}
 BEGIN
 INSERT INTO audit_logs(id,actor_type,actor_id,action,target_type,target_id,result,metadata_json,created_at)
 SELECT '${auditResultPrefix}'||a.id,a.actor_type,a.actor_id,a.action,a.target_type,a.target_id,
 CASE WHEN a.action IN (${deletions}) THEN CASE NEW.deletion_status WHEN 'deleted' THEN 'success' ELSE 'failed' END
      WHEN a.action='render.canceled' THEN CASE NEW.status WHEN 'canceled' THEN 'success' ELSE 'failed' END
      ELSE NEW.status END,
 json_object('requestId',a.id),strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM audit_logs a WHERE a.target_type='${type}' AND a.target_id=NEW.id
 AND a.result='requested' AND a.id GLOB 'audit_work_*'
 AND ((a.action IN (${deletions}) AND ${deleted})
 ${type === "job" ? `OR (a.action IN ('render.canceled',${retries}) AND ${finished})` : ""})
 ON CONFLICT(id) DO NOTHING;
 END;`);
  }
}

// Shared by paginated reads and the append-only JSONL export. The export
// knows only durable state. A live manager ID is evidence on a status read.
export function outcomeSql(liveIds = "'[]'") {
  return `CASE
 WHEN coalesce(f.result,a.result) IN ('success','succeeded') THEN 'succeeded'
 WHEN coalesce(f.result,a.result) IN ('failure','failed','timeout','rejected') THEN 'failed'
 WHEN coalesce(f.result,a.result)='canceled' THEN 'canceled'
 WHEN a.result='requested' AND (
   (a.target_type IN ('application_update','tex_environment','system') AND a.target_id IN (SELECT value FROM json_each(${liveIds})))
   OR (a.id GLOB 'audit_work_*' AND (
      (a.target_type='job' AND EXISTS(SELECT 1 FROM jobs j WHERE j.id=a.target_id AND
       ((a.action IN (${deletions}) AND j.deletion_status IN ('pending','deleting','retry'))
        OR (a.action IN ('render.canceled',${retries}) AND j.status IN ('reserved','uploading','queued','validating','running')))))
      OR (a.target_type='source' AND EXISTS(SELECT 1 FROM sources s WHERE s.id=a.target_id AND s.deletion_status IN ('pending','deleting','retry')))
   ))
 ) THEN 'in_progress'
 ELSE 'no_result' END`;
}
export const auditResultJoin = `LEFT JOIN audit_logs f ON a.result='requested' AND f.id='${auditResultPrefix}'||a.id`;
