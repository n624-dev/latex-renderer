PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- Selection still counts logical IDs. A verified family can contain up to
-- 64 individual files. Preserve all existing positions and retirement seals.
ALTER TABLE font_update_targets ADD COLUMN removed_revision INTEGER NOT NULL DEFAULT 0
  CHECK(removed_revision BETWEEN 0 AND revision);

CREATE TABLE font_members_copy AS SELECT * FROM font_update_registrations;
DROP TABLE font_update_registrations;
CREATE TABLE font_update_registrations (
  operation_id TEXT NOT NULL REFERENCES font_update_operations(id),
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 63),
  font_id TEXT NOT NULL UNIQUE REFERENCES font_versions(id) ON DELETE RESTRICT,
  PRIMARY KEY(operation_id,position)
) STRICT;
INSERT INTO font_update_registrations SELECT * FROM font_members_copy;
DROP TABLE font_members_copy;

CREATE TABLE font_members_copy AS SELECT * FROM font_retired_registrations;
DROP TABLE font_retired_registrations;
CREATE TABLE font_retired_registrations (
  operation_id TEXT NOT NULL REFERENCES font_generation_retirements(operation_id)
    DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 63),
  font_id TEXT NOT NULL UNIQUE,
  owner_user_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('private','shared')),
  origin TEXT NOT NULL,
  version TEXT NOT NULL,
  filename TEXT NOT NULL,
  faces_json TEXT NOT NULL CHECK(json_valid(faces_json)),
  license_name TEXT NOT NULL,
  license_text TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  record_json TEXT NOT NULL CHECK(json_valid(record_json)),
  PRIMARY KEY(operation_id,position)
) STRICT;
INSERT INTO font_retired_registrations SELECT * FROM font_members_copy;
DROP TABLE font_members_copy;

CREATE TRIGGER font_retention_bind AFTER INSERT ON font_update_registrations
BEGIN
  DELETE FROM font_generation_retention WHERE operation_id=NEW.operation_id;
END;
CREATE TRIGGER font_retention_unbind AFTER DELETE ON font_update_registrations
BEGIN
  DELETE FROM font_generation_retention WHERE operation_id=OLD.operation_id;
END;
CREATE TRIGGER font_retention_rebind AFTER UPDATE ON font_update_registrations
BEGIN
  DELETE FROM font_generation_retention WHERE operation_id IN (OLD.operation_id,NEW.operation_id);
END;
CREATE TRIGGER font_retention_copy BEFORE INSERT ON font_retired_registrations
WHEN EXISTS (SELECT 1 FROM font_generation_retirements WHERE operation_id=NEW.operation_id)
  OR EXISTS (SELECT 1 FROM font_retired_registrations WHERE font_id=NEW.font_id
    OR (operation_id=NEW.operation_id AND position=NEW.position))
  OR NOT EXISTS (
    SELECT 1 FROM font_update_registrations r JOIN font_update_operations o ON o.id=r.operation_id
    JOIN font_versions f ON f.id=r.font_id
    WHERE o.id=NEW.operation_id AND o.status='succeeded' AND o.role='retained'
      AND r.position=NEW.position AND r.font_id=NEW.font_id AND f.state IN ('ready','disabled'))
  OR NOT EXISTS (
    SELECT * FROM font_retention_declarations WHERE font_id=NEW.font_id
    INTERSECT SELECT NEW.font_id,NEW.owner_user_id,NEW.scope,NEW.origin,NEW.version,
      NEW.filename,NEW.faces_json,NEW.license_name,NEW.license_text,NEW.sha256,NEW.size,NEW.record_json)
BEGIN
  SELECT RAISE(ABORT,'Invalid retired font declaration');
END;
CREATE TRIGGER font_retention_freeze_member BEFORE UPDATE ON font_retired_registrations
BEGIN
  SELECT RAISE(ABORT,'Retired registration is immutable');
END;
CREATE TRIGGER font_retention_keep_member BEFORE DELETE ON font_retired_registrations
BEGIN
  SELECT RAISE(ABORT,'Retired registration is permanent');
END;
CREATE TRIGGER font_retention_attach BEFORE INSERT ON font_update_registrations
WHEN EXISTS (SELECT 1 FROM font_generation_retirements WHERE operation_id=NEW.operation_id)
  OR EXISTS (SELECT 1 FROM font_retired_registrations WHERE font_id=NEW.font_id)
BEGIN
  SELECT RAISE(ABORT,'Retired font membership');
END;
CREATE TRIGGER font_retention_move BEFORE UPDATE ON font_update_registrations
WHEN EXISTS (SELECT 1 FROM font_generation_retirements WHERE operation_id=NEW.operation_id)
  OR EXISTS (SELECT 1 FROM font_retired_registrations WHERE font_id=NEW.font_id)
BEGIN
  SELECT RAISE(ABORT,'Retired font membership');
END;

-- Local imports have no provider target. Keep their ordered selection in
-- the same transaction as publication, without relinking historical uploads.
CREATE TABLE font_local_members (
  font_id TEXT PRIMARY KEY REFERENCES font_versions(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 63),
  ids_json TEXT NOT NULL CHECK(json_valid(ids_json) AND json_type(ids_json)='array'
    AND json_array_length(ids_json) BETWEEN 2 AND 64
    AND json_extract(ids_json,'$['||position||']') IS font_id),
  UNIQUE(ids_json,position)
) STRICT;
CREATE TRIGGER insert_font_local_member BEFORE INSERT ON font_local_members
WHEN NOT EXISTS (SELECT 1 FROM font_versions WHERE id=NEW.font_id
  AND origin IN ('manual','offline-pack') AND state='staging' AND scope='private')
  OR EXISTS (SELECT 1 FROM font_local_members WHERE font_id=NEW.font_id)
BEGIN
  SELECT RAISE(ABORT,'Local membership requires a new reservation');
END;
CREATE TRIGGER immutable_font_local_member BEFORE UPDATE ON font_local_members
BEGIN
  SELECT RAISE(ABORT,'Local font membership is immutable');
END;
CREATE TRIGGER keep_font_local_member BEFORE DELETE ON font_local_members
WHEN EXISTS (SELECT 1 FROM font_versions WHERE id=OLD.font_id AND state<>'deleting')
BEGIN
  SELECT RAISE(ABORT,'Local font membership is still in use');
END;

INSERT INTO schema_migrations(version,applied_at)
VALUES (70,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
