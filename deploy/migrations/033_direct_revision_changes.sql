BEGIN IMMEDIATE;
CREATE TABLE project_revision_changes_v33 (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  revision_id TEXT NOT NULL REFERENCES project_revisions(id) ON DELETE CASCADE,
  parent_revision_id TEXT,
  draft_version INTEGER CHECK(draft_version>0),
  conditions_version INTEGER,
  description TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(project_id,conditions_version)
    REFERENCES project_document_conditions(project_id,version)
);
INSERT INTO project_revision_changes_v33
SELECT id,project_id,revision_id,parent_revision_id,draft_version,conditions_version,description,created_at
FROM project_revision_changes;
DROP TABLE project_revision_changes;
ALTER TABLE project_revision_changes_v33 RENAME TO project_revision_changes;
CREATE INDEX idx_project_revision_changes_page ON project_revision_changes(project_id, revision_id, created_at, id);
INSERT INTO schema_migrations(version,applied_at)
VALUES (33,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
