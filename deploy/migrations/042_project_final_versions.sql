BEGIN IMMEDIATE;
ALTER TABLE jobs ADD COLUMN was_project_final INTEGER NOT NULL DEFAULT 0 CHECK(was_project_final IN (0,1));
CREATE TABLE project_final_versions (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id),
  marked_at TEXT NOT NULL
);

CREATE VIEW project_final_output_candidates AS
SELECT a.* FROM artifacts a LEFT JOIN job_output_stages p ON p.job_id=a.job_id
WHERE (a.type='pdf' AND a.relative_path='result.pdf'
       AND (p.job_id IS NULL OR (p.pdf_status='succeeded'
         AND a.storage_generation=p.pdf_generation AND a.sha256=p.pdf_sha256)))
   OR (((a.type='svg_manifest' AND a.relative_path='svg/manifest.json')
        OR (a.type='svg' AND (a.relative_path GLOB 'svg/objects/math-[0-9][0-9][0-9][0-9][0-9][0-9].svg'
                           OR a.relative_path GLOB 'svg/objects/tikz-[0-9][0-9][0-9][0-9][0-9][0-9].svg')))
       AND (p.job_id IS NULL OR (p.svg_status='succeeded' AND a.storage_generation=p.svg_generation)));

INSERT INTO schema_migrations(version,applied_at)
VALUES (42,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
