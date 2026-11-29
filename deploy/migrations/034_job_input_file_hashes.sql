BEGIN IMMEDIATE;
ALTER TABLE jobs ADD COLUMN input_file_hashes_json TEXT;
INSERT INTO schema_migrations(version,applied_at)
VALUES (34,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
