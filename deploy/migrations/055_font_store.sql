PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;
CREATE TABLE font_versions (
  id TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  scope TEXT NOT NULL CHECK(scope IN ('private','shared')),
  origin TEXT NOT NULL,
  version TEXT NOT NULL,
  license_name TEXT NOT NULL,
  license_text TEXT NOT NULL,
  filename TEXT NOT NULL,
  faces_json TEXT NOT NULL CHECK(json_valid(faces_json)),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  size INTEGER NOT NULL CHECK(size>0),
  charged_bytes INTEGER NOT NULL CHECK(charged_bytes>=size),
  state TEXT NOT NULL CHECK(state IN ('staging','ready','disabled','deleting')),
  created_at TEXT NOT NULL,
  expires_at TEXT,
  CHECK((state='staging')=(expires_at IS NOT NULL))
);
CREATE TRIGGER immutable_font_version
BEFORE UPDATE OF id,owner_user_id,origin,version,license_name,license_text,filename,
  faces_json,sha256,size,charged_bytes,created_at ON font_versions
BEGIN
  SELECT RAISE(ABORT,'Font version is immutable');
END;
CREATE INDEX idx_font_owner ON font_versions(owner_user_id,state);
CREATE INDEX idx_font_blob ON font_versions(sha256);
CREATE INDEX idx_font_cleanup ON font_versions(state,expires_at);

CREATE TABLE job_fonts (
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  font_id TEXT NOT NULL REFERENCES font_versions(id) ON DELETE RESTRICT,
  PRIMARY KEY(job_id,font_id)
);
CREATE INDEX idx_job_font_version ON job_fonts(font_id);
CREATE TABLE revision_fonts (
  revision_id TEXT NOT NULL REFERENCES project_revisions(id) ON DELETE CASCADE,
  font_id TEXT NOT NULL REFERENCES font_versions(id) ON DELETE RESTRICT,
  PRIMARY KEY(revision_id,font_id)
);
CREATE INDEX idx_revision_font_version ON revision_fonts(font_id);
-- The same Source with other fonts is another revision.
ALTER TABLE project_revisions ADD COLUMN font_selection TEXT NOT NULL DEFAULT '';
DROP INDEX idx_project_revisions_settings;
CREATE UNIQUE INDEX idx_project_revisions_settings ON project_revisions(
  project_id,source_id,entrypoint,engine,outputs_json,coalesce(authoring_profile,''),font_selection);

INSERT INTO schema_migrations(version,applied_at)
VALUES (55,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
