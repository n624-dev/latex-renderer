BEGIN IMMEDIATE;
ALTER TABLE projects ADD COLUMN document_content_scrubbed INTEGER NOT NULL DEFAULT 0
  CHECK(document_content_scrubbed IN (0,1));
CREATE INDEX idx_projects_pending_document_scrub ON projects(deleted_at,id)
  WHERE deleted_at IS NOT NULL AND document_content_scrubbed=0;
INSERT INTO schema_migrations(version,applied_at)
VALUES (33,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
