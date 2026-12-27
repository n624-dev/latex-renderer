PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

ALTER TABLE job_preview_documents ADD COLUMN page_sizes_json TEXT
  CHECK(page_sizes_json IS NULL OR (length(page_sizes_json)<=8192 AND json_valid(page_sizes_json)));

INSERT INTO schema_migrations(version,applied_at)
VALUES (58,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
