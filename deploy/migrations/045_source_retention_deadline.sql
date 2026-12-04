BEGIN IMMEDIATE;

-- Restore the original deadline where an earlier admission shortened it.
UPDATE sources SET render_retained_until=expires_at
WHERE render_retained_until < expires_at;

ALTER TABLE sources ADD COLUMN deletion_origin TEXT
CHECK(deletion_origin IN ('automatic','explicit'));

-- Old cleanup used the same state for automatic and administrator requests
-- after claiming them. Pending requests and surviving audit records identify
-- explicit deletions. An ambiguous claim must honor the deadline.
UPDATE sources AS s SET deletion_origin=CASE
  WHEN s.deletion_status='pending' OR EXISTS (
    SELECT 1 FROM audit_logs a
    WHERE a.target_type='source' AND a.target_id=s.id
      AND a.action='admin.source.deleted' AND a.result='requested'
  ) THEN 'explicit' ELSE 'automatic' END
WHERE s.status='deleting' OR s.deletion_status IN ('pending','deleting','retry','failed');

-- Undo premature claims without publishing their archives. Cleanup verifies
-- them before restoring availability, or reclaims them once the deadline passes.
UPDATE sources SET status='expired',deletion_status='retry',
  deletion_attempts=0,deletion_next_attempt_at=NULL
WHERE deletion_origin='automatic'
  AND (status='deleting' OR deletion_status IN ('retry','failed'))
  AND updated_at < MAX(expires_at,COALESCE(render_retained_until,expires_at));

DROP TRIGGER retain_source_after_render_admission;
DROP TRIGGER retain_source_after_render_upload;

CREATE TRIGGER retain_source_after_render_admission AFTER INSERT ON jobs
WHEN NEW.status='queued' AND NEW.source_retention_hours IS NOT NULL
BEGIN
  UPDATE sources SET render_retained_until=MAX(expires_at,
    COALESCE(render_retained_until,expires_at),
    COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ',NEW.queued_at,printf('+%d hours',NEW.source_retention_hours)),expires_at))
  WHERE id=NEW.source_id AND owner_user_id=NEW.user_id AND status='ready';
END;

CREATE TRIGGER retain_source_after_render_upload AFTER UPDATE OF status ON jobs
WHEN OLD.status='uploading' AND NEW.status='queued' AND NEW.source_retention_hours IS NOT NULL
BEGIN
  UPDATE sources SET render_retained_until=MAX(expires_at,
    COALESCE(render_retained_until,expires_at),
    COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ',NEW.queued_at,printf('+%d hours',NEW.source_retention_hours)),expires_at))
  WHERE id=NEW.source_id AND owner_user_id=NEW.user_id AND status='ready';
END;

INSERT INTO schema_migrations(version,applied_at)
VALUES (45,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
