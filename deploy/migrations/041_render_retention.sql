BEGIN IMMEDIATE;
ALTER TABLE jobs ADD COLUMN artifact_retention_hours INTEGER;
ALTER TABLE jobs ADD COLUMN auxiliary_retention_hours INTEGER;
ALTER TABLE jobs ADD COLUMN source_retention_hours INTEGER;
ALTER TABLE sources ADD COLUMN render_retained_until TEXT;

-- The runtime runner supplies the installed legacy setting here.
UPDATE jobs SET artifact_retention_hours=24;

CREATE TRIGGER retain_source_after_render_admission AFTER INSERT ON jobs
WHEN NEW.status='queued' AND NEW.source_retention_hours IS NOT NULL
BEGIN
  UPDATE sources SET render_retained_until=MAX(COALESCE(render_retained_until,''),
    strftime('%Y-%m-%dT%H:%M:%fZ',NEW.queued_at,printf('+%d hours',NEW.source_retention_hours)))
  WHERE id=NEW.source_id AND owner_user_id=NEW.user_id AND status='ready';
END;

CREATE TRIGGER retain_source_after_render_upload AFTER UPDATE OF status ON jobs
WHEN OLD.status='uploading' AND NEW.status='queued' AND NEW.source_retention_hours IS NOT NULL
BEGIN
  UPDATE sources SET render_retained_until=MAX(COALESCE(render_retained_until,''),
    strftime('%Y-%m-%dT%H:%M:%fZ',NEW.queued_at,printf('+%d hours',NEW.source_retention_hours)))
  WHERE id=NEW.source_id AND owner_user_id=NEW.user_id AND status='ready';
END;

INSERT INTO schema_migrations(version,applied_at)
VALUES (41,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
