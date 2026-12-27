PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

CREATE INDEX idx_sources_owner_downloads
ON sources(owner_user_id,purpose,created_at DESC,id DESC)
WHERE one_off_download=1 AND status!='deleted';

INSERT INTO schema_migrations(version,applied_at)
VALUES (57,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
