BEGIN IMMEDIATE;

-- Leave historical origins unknown. Today's overrides cannot identify them.
ALTER TABLE jobs ADD COLUMN artifact_origin TEXT;
ALTER TABLE jobs ADD COLUMN source_origin TEXT;
ALTER TABLE jobs ADD COLUMN preview_origin TEXT;
ALTER TABLE jobs ADD COLUMN log_origin TEXT;
ALTER TABLE sources ADD COLUMN render_origin TEXT;

-- Save the origin of the winning deadline even if Job history is pruned.
DROP TRIGGER retain_source_after_render_admission;
DROP TRIGGER retain_source_after_render_upload;

CREATE TRIGGER retain_source_after_render_admission AFTER INSERT ON jobs
WHEN NEW.status='queued' AND NEW.source_retention_hours IS NOT NULL
BEGIN
  UPDATE sources SET render_origin=CASE
    WHEN strftime('%Y-%m-%dT%H:%M:%fZ',NEW.queued_at,printf('+%d hours',NEW.source_retention_hours))
      > MAX(expires_at,COALESCE(render_retained_until,expires_at))
    THEN NEW.source_origin ELSE render_origin END,
    render_retained_until=MAX(expires_at,
    COALESCE(render_retained_until,expires_at),
    COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ',NEW.queued_at,printf('+%d hours',NEW.source_retention_hours)),expires_at))
  WHERE id=NEW.source_id AND owner_user_id=NEW.user_id AND status='ready';
END;

CREATE TRIGGER retain_source_after_render_upload AFTER UPDATE OF status ON jobs
WHEN OLD.status='uploading' AND NEW.status='queued' AND NEW.source_retention_hours IS NOT NULL
BEGIN
  UPDATE sources SET render_origin=CASE
    WHEN strftime('%Y-%m-%dT%H:%M:%fZ',NEW.queued_at,printf('+%d hours',NEW.source_retention_hours))
      > MAX(expires_at,COALESCE(render_retained_until,expires_at))
    THEN NEW.source_origin ELSE render_origin END,
    render_retained_until=MAX(expires_at,
    COALESCE(render_retained_until,expires_at),
    COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ',NEW.queued_at,printf('+%d hours',NEW.source_retention_hours)),expires_at))
  WHERE id=NEW.source_id AND owner_user_id=NEW.user_id AND status='ready';
END;

INSERT INTO schema_migrations(version,applied_at)
VALUES (61,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
