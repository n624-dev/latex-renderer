BEGIN IMMEDIATE;
ALTER TABLE jobs ADD COLUMN was_project_final INTEGER NOT NULL DEFAULT 0 CHECK(was_project_final IN (0,1));
-- Keep the last selection revision even when the Project has no marked Job.
ALTER TABLE projects ADD COLUMN final_selection_revision TEXT;
ALTER TABLE artifacts ADD COLUMN storage_available INTEGER NOT NULL DEFAULT 1 CHECK(storage_available IN (0,1));
CREATE TABLE project_final_versions (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id),
  marked_at TEXT NOT NULL
);
-- Preserve the expected identity independently of the current artifact row.
CREATE TABLE project_final_version_artifacts (
  project_id TEXT NOT NULL REFERENCES project_final_versions(project_id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  artifact_id TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size >= 0),
  sha256 TEXT NOT NULL,
  storage_generation INTEGER,
  PRIMARY KEY (project_id, relative_path)
) WITHOUT ROWID;

CREATE VIEW project_final_output_candidates AS
SELECT a.* FROM artifacts a LEFT JOIN job_output_stages p ON p.job_id=a.job_id
WHERE a.storage_available=1 AND ((a.type='pdf' AND a.relative_path='result.pdf'
       AND (p.job_id IS NULL OR (p.pdf_status='succeeded'
         AND a.storage_generation=p.pdf_generation AND a.sha256=p.pdf_sha256)))
   OR (((a.type='svg_manifest' AND a.relative_path='svg/manifest.json')
        OR (a.type='svg' AND (a.relative_path GLOB 'svg/objects/math-[0-9][0-9][0-9][0-9][0-9][0-9].svg'
                           OR a.relative_path GLOB 'svg/objects/tikz-[0-9][0-9][0-9][0-9][0-9][0-9].svg')))
       AND (p.job_id IS NULL OR (p.svg_status='succeeded' AND a.storage_generation=p.svg_generation))));

CREATE VIEW project_final_output_matches AS
SELECT f.project_id, a.id, a.job_id, a.relative_path
FROM project_final_versions f
JOIN project_final_version_artifacts s ON s.project_id=f.project_id
JOIN project_final_output_candidates a ON a.job_id=f.job_id AND a.relative_path=s.relative_path
  AND a.id=s.artifact_id AND a.type=s.type AND a.size=s.size AND a.sha256=s.sha256
  AND a.storage_generation IS s.storage_generation;

INSERT INTO schema_migrations(version,applied_at)
VALUES (43,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
