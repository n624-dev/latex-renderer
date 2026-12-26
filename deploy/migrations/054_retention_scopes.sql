BEGIN IMMEDIATE;

-- Keep retry eligibility separate from the history timestamp. Only cleanup
-- under this policy can mark a retired one-off Job as retryable.
ALTER TABLE jobs ADD COLUMN outputs_expired INTEGER NOT NULL DEFAULT 0
  CHECK(outputs_expired IN (0,1));

-- Distinguish an explicitly reviewed Job override from its frozen default.
ALTER TABLE jobs ADD COLUMN retention_revision TEXT;
ALTER TABLE jobs ADD COLUMN retention_overridden INTEGER NOT NULL DEFAULT 0
  CHECK(retention_overridden IN (0,1));
ALTER TABLE projects ADD COLUMN output_retention_hours INTEGER
  CHECK(output_retention_hours BETWEEN 1 AND 876000);
ALTER TABLE projects ADD COLUMN output_retention_revision TEXT;
CREATE TABLE user_retention_settings (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value INTEGER NOT NULL,
  CHECK((key='allow_project_artifact_pinning' AND value IN (0,1)) OR
    (key IN ('artifact_retention_hours','source_retention_hours','project_artifact_retention_hours',
      'preview_retention_hours','log_retention_hours') AND value BETWEEN 1 AND 876000)),
  PRIMARY KEY(user_id,key)
) WITHOUT ROWID;

CREATE INDEX idx_job_output_policy_group ON job_output_policies(policy_id);

CREATE VIEW project_pinning_permissions AS
SELECT u.id user_id,
  (COALESCE((SELECT value_json FROM system_settings WHERE key='allow_project_artifact_pinning'),'1')='1'
    AND COALESCE((SELECT value FROM user_retention_settings
      WHERE user_id=u.id AND key='allow_project_artifact_pinning'),1)=1) allowed
FROM users u;

-- A ban at either admission or publication suppresses the automatic hold.
-- Remove the pending instruction before publication can replace a latest Job.
CREATE TRIGGER block_automatic_hold_on_admission AFTER INSERT ON job_output_policies
WHEN NOT EXISTS(SELECT 1 FROM project_pinning_permissions
  WHERE user_id=(SELECT user_id FROM jobs WHERE id=NEW.job_id) AND allowed)
BEGIN
  DELETE FROM job_output_policies WHERE job_id=NEW.job_id;
END;
CREATE TRIGGER block_automatic_hold_on_publication BEFORE UPDATE OF status ON jobs
WHEN NEW.status='succeeded' AND NEW.project_revision_id IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM project_pinning_permissions WHERE user_id=NEW.user_id AND allowed)
BEGIN
  DELETE FROM job_output_policies WHERE job_id=NEW.id;
END;

INSERT INTO schema_migrations(version,applied_at)
VALUES (54,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
