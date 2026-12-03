BEGIN IMMEDIATE;
ALTER TABLE jobs ADD COLUMN draft_retention_policy_revision INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_download_leases_artifact ON artifact_download_leases(artifact_id,expires_at);

INSERT INTO schema_migrations(version,applied_at)
VALUES (43,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
