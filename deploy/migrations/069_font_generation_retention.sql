PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- No backfill. This is a witness to a particular observation, never a
-- deadline. Only the observer that started it has the monotonic clock.
CREATE TABLE font_generation_retention (
  operation_id TEXT PRIMARY KEY REFERENCES font_update_operations(id),
  observation_id TEXT NOT NULL UNIQUE CHECK(length(observation_id)=36),
  unreferenced_since TEXT NOT NULL CHECK(length(unreferenced_since)=24)
) STRICT;

-- Invalidate at acquisition, even for pins released between observations.
-- Release (including a cascade) cannot establish absence of other pins.
CREATE TRIGGER font_retention_job AFTER INSERT ON job_fonts
BEGIN
  DELETE FROM font_generation_retention WHERE operation_id IN
    (SELECT operation_id FROM font_update_registrations WHERE font_id=NEW.font_id);
END;
CREATE TRIGGER font_retention_job_move AFTER UPDATE OF font_id ON job_fonts
BEGIN
  DELETE FROM font_generation_retention WHERE operation_id IN
    (SELECT operation_id FROM font_update_registrations WHERE font_id=NEW.font_id);
END;
CREATE TRIGGER font_retention_revision AFTER INSERT ON revision_fonts
BEGIN
  DELETE FROM font_generation_retention WHERE operation_id IN
    (SELECT operation_id FROM font_update_registrations WHERE font_id=NEW.font_id);
END;
CREATE TRIGGER font_retention_revision_move AFTER UPDATE OF font_id ON revision_fonts
BEGIN
  DELETE FROM font_generation_retention WHERE operation_id IN
    (SELECT operation_id FROM font_update_registrations WHERE font_id=NEW.font_id);
END;
CREATE TRIGGER font_retention_selection AFTER INSERT ON project_revisions
WHEN NEW.font_selection<>''
BEGIN
  DELETE FROM font_generation_retention WHERE EXISTS (
    SELECT 1 FROM font_update_registrations r
    WHERE r.operation_id=font_generation_retention.operation_id
      AND instr(','||NEW.font_selection||',',','||r.font_id||',')>0);
END;
CREATE TRIGGER font_retention_selection_move AFTER UPDATE OF font_selection ON project_revisions
WHEN NEW.font_selection<>''
BEGIN
  DELETE FROM font_generation_retention WHERE EXISTS (
    SELECT 1 FROM font_update_registrations r
    WHERE r.operation_id=font_generation_retention.operation_id
      AND instr(','||NEW.font_selection||',',','||r.font_id||',')>0);
END;
CREATE TRIGGER font_retention_switch AFTER UPDATE OF role,status,registrations_sha256 ON font_update_operations
BEGIN
  DELETE FROM font_generation_retention WHERE operation_id=NEW.id;
END;
CREATE TRIGGER font_retention_hold AFTER UPDATE OF pin_json ON font_update_targets
WHEN NEW.pin_json IS NOT NULL
BEGIN
  DELETE FROM font_generation_retention WHERE operation_id IN
    (SELECT id FROM font_update_operations WHERE target_id=NEW.id AND pin_json=NEW.pin_json);
END;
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

-- Include staged and failed reservations until their evidence goes away.
-- Every nested dependency appears in the dependency-first release list.
CREATE VIEW font_retention_dependencies AS
  SELECT p.operation_id,item.value->'$.pin.subject' AS subject
  FROM font_pack_evidence p,json_each(p.record_json,'$.releases') AS item
  WHERE item.key<json_array_length(p.record_json,'$.releases')-1;
CREATE TRIGGER font_retention_pack AFTER INSERT ON font_pack_evidence
BEGIN
  DELETE FROM font_generation_retention WHERE operation_id IN
    (SELECT o.id FROM font_update_operations o JOIN font_retention_dependencies d
      ON d.subject=o.pin_json WHERE d.operation_id=NEW.operation_id);
END;

-- Permanent history has no storage references. The original success keeps
-- its digest (possibly marked rolled back), request, version and revision.
CREATE TABLE font_generation_retirements (
  operation_id TEXT PRIMARY KEY REFERENCES font_update_operations(id),
  retired_at TEXT NOT NULL CHECK(length(retired_at)=24),
  original_sha256 TEXT NOT NULL CHECK(length(original_sha256)=64),
  pack_json TEXT CHECK(pack_json IS NULL OR
    (json_valid(pack_json) AND length(CAST(pack_json AS BLOB))<=1048576)),
  snapshot_sha256 TEXT NOT NULL CHECK(length(snapshot_sha256)=64)
) STRICT;

-- Copy each declaration while its ordered membership still exists. The
-- deferred key requires the entire transition to finish in one transaction.
CREATE TABLE font_retired_registrations (
  operation_id TEXT NOT NULL REFERENCES font_generation_retirements(operation_id)
    DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 15),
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
CREATE VIEW font_retention_declarations AS
  SELECT f.id AS font_id,f.owner_user_id,f.scope,f.origin,f.version,f.filename,
    f.faces_json,f.license_name,f.license_text,f.sha256,f.size,e.record_json
  FROM font_versions f JOIN font_registration_evidence e ON e.font_id=f.id;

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

-- Seal last. No detached ready row or partial membership can survive.
CREATE TRIGGER font_retention_seal BEFORE INSERT ON font_generation_retirements
WHEN EXISTS (SELECT 1 FROM font_generation_retirements WHERE operation_id=NEW.operation_id)
  OR NOT EXISTS (
    SELECT 1 FROM font_update_operations o JOIN font_update_targets t ON t.id=o.target_id
    JOIN font_retired_registrations r ON r.operation_id=o.id AND r.position=0
    LEFT JOIN font_pack_evidence p ON p.operation_id=o.id
    WHERE o.id=NEW.operation_id AND o.status='succeeded' AND o.role='retained'
      AND o.finished_at<=NEW.retired_at AND (t.provider='official-pack')=(NEW.pack_json IS NOT NULL)
      AND p.record_json IS NEW.pack_json AND (p.font_id IS NULL OR p.font_id=r.font_id))
  OR EXISTS (SELECT 1 FROM font_update_registrations WHERE operation_id=NEW.operation_id)
  OR EXISTS (SELECT 1 FROM font_retired_registrations r LEFT JOIN font_versions f ON f.id=r.font_id
    WHERE r.operation_id=NEW.operation_id AND f.state IS NOT 'deleting')
BEGIN
  SELECT RAISE(ABORT,'Invalid font retirement');
END;
CREATE TRIGGER font_retention_freeze BEFORE UPDATE ON font_generation_retirements
BEGIN
  SELECT RAISE(ABORT,'Font retirement is immutable');
END;
CREATE TRIGGER font_retention_keep BEFORE DELETE ON font_generation_retirements
BEGIN
  SELECT RAISE(ABORT,'Font retirement is permanent');
END;
CREATE TRIGGER font_retention_freeze_member BEFORE UPDATE ON font_retired_registrations
BEGIN
  SELECT RAISE(ABORT,'Retired registration is immutable');
END;
CREATE TRIGGER font_retention_keep_member BEFORE DELETE ON font_retired_registrations
BEGIN
  SELECT RAISE(ABORT,'Retired registration is permanent');
END;
CREATE TRIGGER font_retention_success BEFORE UPDATE ON font_update_operations
WHEN EXISTS (SELECT 1 FROM font_generation_retirements WHERE operation_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT,'Retired success is immutable');
END;
CREATE TRIGGER font_retention_operation BEFORE INSERT ON font_update_operations
WHEN EXISTS (SELECT 1 FROM font_generation_retirements WHERE operation_id=NEW.id)
BEGIN
  SELECT RAISE(ABORT,'Retired operation ID');
END;
CREATE TRIGGER font_retention_id BEFORE INSERT ON font_versions
WHEN EXISTS (SELECT 1 FROM font_retired_registrations WHERE font_id=NEW.id)
BEGIN
  SELECT RAISE(ABORT,'Retired font ID');
END;
CREATE TRIGGER font_retention_state BEFORE UPDATE OF state,scope ON font_versions
WHEN EXISTS (SELECT 1 FROM font_retired_registrations WHERE font_id=OLD.id)
  AND (NEW.state<>'deleting' OR NEW.scope<>OLD.scope)
BEGIN
  SELECT RAISE(ABORT,'Retired font ID');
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

INSERT INTO schema_migrations(version,applied_at)
VALUES (69,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
