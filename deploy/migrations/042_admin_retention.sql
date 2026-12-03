BEGIN IMMEDIATE;
-- NULL preserves the host policy for jobs admitted before SQLite retention overrides.
ALTER TABLE jobs ADD COLUMN log_retention_hours INTEGER;
ALTER TABLE jobs ADD COLUMN draft_preview_keep_generations INTEGER;
ALTER TABLE jobs ADD COLUMN draft_preview_max_retained_bytes_per_project INTEGER;
ALTER TABLE jobs ADD COLUMN job_history_retention_days INTEGER;

INSERT INTO schema_migrations(version,applied_at)
VALUES (42,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
