PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- Keep the attempt's original timestamps for the manifest and retention.
-- This timestamp measures only the current return to the render queue.
ALTER TABLE jobs ADD COLUMN requeued_at TEXT;
CREATE INDEX jobs_current_queue ON jobs(COALESCE(requeued_at,queued_at),id)
  WHERE status='queued';

INSERT INTO schema_migrations(version,applied_at)
VALUES (63,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
