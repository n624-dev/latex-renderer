BEGIN IMMEDIATE;
-- NULL preserves the host policy for jobs admitted before SQLite retention overrides.
ALTER TABLE jobs ADD COLUMN log_retention_hours INTEGER;
ALTER TABLE jobs ADD COLUMN draft_preview_keep_generations INTEGER;
ALTER TABLE jobs ADD COLUMN draft_preview_max_retained_bytes_per_project INTEGER;
ALTER TABLE jobs ADD COLUMN job_history_retention_days INTEGER;
ALTER TABLE jobs ADD COLUMN draft_retention_policy_revision INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_download_leases_artifact ON artifact_download_leases(artifact_id,expires_at);

INSERT INTO schema_migrations(version,applied_at)
VALUES (44,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
