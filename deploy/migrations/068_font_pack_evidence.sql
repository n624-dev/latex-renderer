PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- One bounded dependency closure per generation. Keep the storage references
-- with its first reservation even if a failed operation releases the set.
CREATE TABLE font_pack_evidence (
  operation_id TEXT PRIMARY KEY NOT NULL REFERENCES font_update_operations(id),
  font_id TEXT NOT NULL UNIQUE REFERENCES font_versions(id) ON DELETE CASCADE,
  record_json TEXT NOT NULL CHECK(json_valid(record_json)
    AND length(CAST(record_json AS BLOB))<=1048576)
) STRICT;
CREATE TRIGGER insert_font_pack_evidence
BEFORE INSERT ON font_pack_evidence
WHEN NOT EXISTS (
  SELECT 1 FROM font_update_operations o
  JOIN font_update_targets t ON t.id=o.target_id
  JOIN font_update_registrations r ON r.operation_id=o.id
  JOIN font_versions f ON f.id=r.font_id
  WHERE o.id=NEW.operation_id AND o.status='running' AND o.role IS NULL
    AND t.provider='official-pack' AND r.position=0
    AND f.id=NEW.font_id AND f.state='staging'
) OR EXISTS (
  SELECT 1 FROM font_pack_evidence
  WHERE operation_id=NEW.operation_id OR font_id=NEW.font_id
)
BEGIN
  SELECT RAISE(ABORT,'Pack evidence requires a new generation');
END;
CREATE TRIGGER immutable_font_pack_evidence
BEFORE UPDATE ON font_pack_evidence
BEGIN
  SELECT RAISE(ABORT,'Pack evidence is immutable');
END;
CREATE TRIGGER retain_font_pack_evidence
BEFORE DELETE ON font_pack_evidence
WHEN EXISTS (SELECT 1 FROM font_versions WHERE id=OLD.font_id)
BEGIN
  SELECT RAISE(ABORT,'Pack evidence is retained with its registration');
END;

CREATE VIEW font_storage_blobs AS
  SELECT font_id,role,sha256,size FROM font_registration_blobs
  UNION ALL
  SELECT font_id,'pack',b.value->>'sha256',b.value->>'size'
  FROM font_pack_evidence,json_each(record_json,'$.blobs') b;

INSERT INTO schema_migrations(version,applied_at)
VALUES (68,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
