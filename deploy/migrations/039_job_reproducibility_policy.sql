BEGIN IMMEDIATE;
ALTER TABLE job_reproducibility ADD COLUMN policy_version INTEGER NOT NULL DEFAULT 1 CHECK(policy_version IN (1,2));
INSERT INTO schema_migrations(version,applied_at)
VALUES (39,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
