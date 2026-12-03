BEGIN IMMEDIATE;
ALTER TABLE sources ADD COLUMN one_off_download INTEGER NOT NULL DEFAULT 0
  CHECK(one_off_download IN (0,1));
-- Recognize original upload reservations and pre-Project Job input paths.
-- A live Job or the absence of Project references does not establish origin.
UPDATE sources AS s SET one_off_download=1
WHERE s.storage_key='jobs/job_' || substr(s.id,8) || '/input/source.zip'
   OR EXISTS (
     SELECT 1 FROM audit_logs a
     WHERE a.target_type='source' AND a.target_id=s.id
       AND a.action='source.reserved' AND a.result='success'
   )
   OR EXISTS (
     SELECT 1 FROM jobs j JOIN audit_logs a ON a.target_id=j.id AND a.target_type='job'
     WHERE j.source_id=s.id AND j.user_id=s.owner_user_id AND j.created_at=s.created_at
       AND a.action='render.reserved' AND a.result='success'
   );
CREATE TABLE source_download_leases (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_source_download_leases_source ON source_download_leases(source_id,expires_at);
CREATE INDEX idx_source_download_leases_expiry ON source_download_leases(expires_at);
INSERT INTO schema_migrations(version,applied_at)
VALUES (40,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
