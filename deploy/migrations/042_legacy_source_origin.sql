BEGIN IMMEDIATE;
ALTER TABLE sources ADD COLUMN legacy_origin_unknown INTEGER NOT NULL DEFAULT 0
  CHECK(legacy_origin_unknown IN (0,1) AND (legacy_origin_unknown=0 OR one_off_download=0));

-- Migration 040 records one-off origin when supported by the available evidence.
-- The remaining Sources from before 040 may include direct or inline uploads.
UPDATE sources SET legacy_origin_unknown=1
WHERE one_off_download=0
  AND julianday(created_at) < (SELECT julianday(applied_at) FROM schema_migrations WHERE version=40);

INSERT INTO schema_migrations(version,applied_at)
VALUES (42,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
