PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- Explicit opt-in only. Never derive targets from registration names or hashes.
CREATE TABLE font_update_targets (
  id INTEGER PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  provider TEXT NOT NULL CHECK(provider IN
    ('google-fonts','debian-main','github-releases','fontsource','official-pack')),
  item_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  normal_updates INTEGER NOT NULL DEFAULT 0 CHECK(normal_updates IN (0,1)),
  security_updates INTEGER NOT NULL DEFAULT 0 CHECK(security_updates IN (0,1)),
  pin_json TEXT CHECK(pin_json IS NULL OR json_valid(pin_json)),
  UNIQUE(owner_user_id,provider,item_id)
) STRICT;

-- One font operation owns a complete generation. No security operation
-- can be recorded until a signed issue-to-fix binding can be verified.
CREATE TABLE font_update_operations (
  id TEXT PRIMARY KEY NOT NULL,
  target_id INTEGER NOT NULL REFERENCES font_update_targets(id),
  revision INTEGER NOT NULL CHECK(revision>0),
  type TEXT NOT NULL CHECK(type IN ('apply','automatic-apply')),
  requested_version TEXT NOT NULL,
  pin_json TEXT NOT NULL CHECK(json_valid(pin_json)
    AND json_extract(pin_json,'$.version') IS requested_version),
  pack_files_sha256 TEXT,
  started_at TEXT NOT NULL,
  -- Only the cooperating owner records the locked device/inode pair.
  directory_id TEXT,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running','failed','succeeded')),
  error TEXT CHECK(error IN ('interrupted','preparation','validation','cancelled')),
  cancellation_reason TEXT CHECK(cancellation_reason IS NULL OR
    (cancellation_reason='storage_changed' AND directory_id IS NOT NULL
     AND status='failed' AND error IS 'cancelled')),
  role TEXT CHECK(role IN ('staged','active','last_good','retained')),
  registrations_sha256 TEXT,
  stage_expires_at TEXT CHECK(stage_expires_at IS NULL OR length(stage_expires_at)=24),
  stage_prepared INTEGER NOT NULL DEFAULT 0 CHECK(stage_prepared IN (0,1)),
  UNIQUE(target_id,revision),
  CHECK((status='running')=(finished_at IS NULL)),
  CHECK(finished_at IS NULL OR finished_at>=started_at),
  CHECK((status='failed')=(error IS NOT NULL)),
  CHECK((role IS NULL)=(registrations_sha256 IS NULL)),
  CHECK((role IS 'staged')=(stage_expires_at IS NOT NULL)),
  CHECK(stage_prepared=0 OR role IS 'staged'),
  CHECK(CASE status WHEN 'running' THEN role IS NULL OR role='staged'
    WHEN 'failed' THEN role IS NULL
    ELSE role IS NOT NULL AND role IN ('active','last_good','retained') END)
) STRICT;
CREATE UNIQUE INDEX idx_font_update_running ON font_update_operations(status)
  WHERE status='running';
CREATE UNIQUE INDEX idx_font_update_slot ON font_update_operations(target_id,role)
  WHERE role IN ('active','last_good','staged');
CREATE INDEX idx_font_update_version ON font_update_operations(target_id,requested_version);
CREATE TRIGGER immutable_font_update_request
BEFORE UPDATE OF id,target_id,revision,type,requested_version,pin_json,pack_files_sha256,started_at,directory_id
ON font_update_operations
BEGIN
  SELECT RAISE(ABORT,'Font update request is immutable');
END;

-- Reserve private IDs and bind them before writing. The operation owns
-- the earliest upload deadline until publication or failure.
CREATE TABLE font_update_registrations (
  operation_id TEXT NOT NULL REFERENCES font_update_operations(id),
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 15),
  font_id TEXT NOT NULL UNIQUE REFERENCES font_versions(id) ON DELETE RESTRICT,
  PRIMARY KEY(operation_id,position)
) STRICT;
CREATE TRIGGER retain_font_update_registration
BEFORE UPDATE OF state ON font_versions
WHEN NEW.state IN ('staging','deleting') AND EXISTS (
  SELECT 1 FROM font_update_registrations WHERE font_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT,'Font update still references this registration');
END;

CREATE VIEW font_update_staging AS
  SELECT r.font_id,r.operation_id,o.stage_expires_at,o.stage_prepared
  FROM font_update_registrations r JOIN font_update_operations o ON o.id=r.operation_id
  WHERE o.status='running' AND o.role='staged';

-- The ordinary upload finisher cannot publish even one member. The switch
-- rotates the operation first and checks the full row count before commit.
CREATE TRIGGER guard_font_update_publication
BEFORE UPDATE OF state ON font_versions
WHEN OLD.state='staging' AND NEW.state IN ('ready','disabled')
  AND EXISTS (SELECT 1 FROM font_update_staging WHERE font_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT,'Font update is still staged');
END;

INSERT INTO schema_migrations(version,applied_at)
VALUES (65,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
