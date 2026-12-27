BEGIN IMMEDIATE;

-- Leave all settings in place. Installed preflight checks count existing
-- rows, and the runtime recognizes the orphan default seeded by migration 003.

-- No backfill. Absent policy means final only. A mode change starts a new
-- group of Jobs and never releases anything admitted under a previous policy.
CREATE TABLE project_output_policies (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK(mode IN ('timed','final','individual','latest','all')),
  immediate INTEGER NOT NULL CHECK(immediate=0 OR (immediate=1 AND mode='latest')),
  policy_id TEXT NOT NULL,
  revision TEXT NOT NULL
);
CREATE TABLE job_output_policies (
  -- Serialize admissions even when timestamps tie. Numbers of deleted Jobs are
  -- never reused, so they stay comparable with output_policy_order.
  admission_id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE CASCADE,
  policy_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  immediate INTEGER NOT NULL
);
-- The newest kept admission stays known after its result is released, so an
-- older Job that finishes later never replaces it.
CREATE TABLE output_policy_order (
  policy_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  admission_id INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TRIGGER record_project_output_policy AFTER INSERT ON jobs
WHEN NEW.project_revision_id IS NOT NULL
BEGIN
  INSERT INTO job_output_policies(job_id,policy_id,mode,immediate)
    SELECT NEW.id,p.policy_id,p.mode,p.immediate FROM project_revisions r
    JOIN project_output_policies p ON p.project_id=r.project_id
    WHERE r.id=NEW.project_revision_id AND p.mode IN ('latest','all');
END;

CREATE TABLE project_kept_jobs (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  reason TEXT NOT NULL CHECK(reason IN ('latest','all','individual')),
  policy_id TEXT NOT NULL,
  kept_at TEXT NOT NULL
);
CREATE INDEX idx_project_kept_jobs ON project_kept_jobs(project_id,job_id);
CREATE UNIQUE INDEX idx_latest_kept_job ON project_kept_jobs(project_id,policy_id) WHERE reason='latest';

CREATE TABLE project_kept_artifacts (
  job_id TEXT NOT NULL REFERENCES project_kept_jobs(job_id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  artifact_id TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size>=0),
  sha256 TEXT NOT NULL,
  storage_generation INTEGER,
  PRIMARY KEY(job_id,relative_path)
) WITHOUT ROWID;
CREATE TRIGGER record_kept_artifacts AFTER INSERT ON project_kept_jobs
BEGIN
  INSERT INTO project_kept_artifacts
    SELECT job_id,relative_path,id,type,size,sha256,storage_generation
    FROM project_final_output_candidates WHERE job_id=NEW.job_id;
END;
CREATE VIEW project_kept_output_matches AS
SELECT f.project_id,a.id,a.job_id,a.relative_path
FROM project_kept_jobs f JOIN project_kept_artifacts s ON s.job_id=f.job_id
JOIN project_final_output_candidates a ON a.job_id=f.job_id AND a.relative_path=s.relative_path
  AND a.id=s.artifact_id AND a.type=s.type AND a.size=s.size AND a.sha256=s.sha256
  AND a.storage_generation IS s.storage_generation;

-- Publication records the artifacts and stage checkpoints before releasing
-- the worker lease. Only a complete, still current result may replace latest.
CREATE TRIGGER keep_successful_project_outputs AFTER UPDATE OF status ON jobs
WHEN NEW.status='succeeded' AND OLD.status='running' AND NEW.lease_owner IS NULL
  AND NEW.deletion_status='retained' AND NEW.project_revision_id IS NOT NULL
  AND EXISTS(SELECT 1 FROM job_output_policies o WHERE o.job_id=NEW.id
    AND NOT EXISTS(SELECT 1 FROM output_policy_order newest
      WHERE newest.policy_id=o.policy_id AND newest.admission_id>o.admission_id))
  AND NOT EXISTS(SELECT 1 FROM job_draft_inputs WHERE job_id=NEW.id)
  AND EXISTS(SELECT 1 FROM project_revisions r JOIN projects p ON p.id=r.project_id
    JOIN sources s ON s.id=r.source_id
    WHERE r.id=NEW.project_revision_id AND p.deleted_at IS NULL AND p.owner_user_id=NEW.user_id
      AND s.id=NEW.source_id AND s.owner_user_id=NEW.user_id AND s.status='ready'
      AND s.sha256=NEW.source_sha256 AND r.engine=NEW.engine AND r.entrypoint=NEW.entrypoint)
  AND EXISTS(SELECT 1 FROM project_final_output_candidates WHERE job_id=NEW.id AND type='pdf')
  AND (NOT EXISTS(SELECT 1 FROM json_each(NEW.outputs_json) WHERE value='svg')
    OR EXISTS(SELECT 1 FROM project_final_output_candidates WHERE job_id=NEW.id AND type='svg_manifest'))
  AND unixepoch(COALESCE((SELECT pdf_completed_at FROM job_output_stages WHERE job_id=NEW.id),
    NEW.completed_at),'subsec')+NEW.artifact_retention_hours*3600>unixepoch('now','subsec')
BEGIN
  -- A logical deletion still passes through normal lease and backup checks.
  UPDATE jobs SET render_status=status,status='deleting',deletion_status='pending',
    deletion_attempts=0,deletion_error=NULL,deletion_next_attempt_at=NULL,updated_at=NEW.completed_at
    WHERE id IN (SELECT k.job_id FROM project_kept_jobs k
      JOIN job_output_policies o ON o.policy_id=k.policy_id
      WHERE o.job_id=NEW.id AND o.immediate=1 AND k.reason='latest'
        AND k.project_id=(SELECT project_id FROM project_revisions WHERE id=NEW.project_revision_id))
      AND NOT EXISTS(SELECT 1 FROM project_final_versions f WHERE f.job_id=jobs.id)
      AND NOT EXISTS(SELECT 1 FROM project_pdf_reviews v WHERE v.job_id=jobs.id);
  DELETE FROM project_kept_jobs WHERE reason='latest'
    AND project_id=(SELECT project_id FROM project_revisions WHERE id=NEW.project_revision_id)
    AND policy_id=(SELECT policy_id FROM job_output_policies WHERE job_id=NEW.id);
  INSERT INTO project_kept_jobs
    SELECT NEW.id,r.project_id,o.mode,o.policy_id,NEW.completed_at
    FROM job_output_policies o JOIN project_revisions r ON r.id=NEW.project_revision_id
    WHERE o.job_id=NEW.id;
  INSERT INTO output_policy_order
    SELECT o.policy_id,r.project_id,o.admission_id
    FROM job_output_policies o JOIN project_revisions r ON r.id=NEW.project_revision_id
    WHERE o.job_id=NEW.id AND o.mode='latest'
    ON CONFLICT(policy_id) DO UPDATE SET admission_id=excluded.admission_id;
END;
INSERT INTO schema_migrations(version,applied_at)
VALUES (53,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
