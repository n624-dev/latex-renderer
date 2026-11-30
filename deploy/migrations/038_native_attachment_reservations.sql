BEGIN IMMEDIATE;
ALTER TABLE sources ADD COLUMN native_attachment INTEGER NOT NULL DEFAULT 0 CHECK(native_attachment IN (0,1));
INSERT INTO schema_migrations(version,applied_at)
VALUES (38,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
