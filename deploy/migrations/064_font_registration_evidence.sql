PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- No backfill. Published registrations keep their original declarations.
CREATE TABLE font_registration_evidence (
  font_id TEXT PRIMARY KEY NOT NULL REFERENCES font_versions(id) ON DELETE CASCADE,
  record_sha256 TEXT NOT NULL CHECK(length(record_sha256)=64 AND record_sha256 NOT GLOB '*[^0-9a-f]*'),
  record_json TEXT NOT NULL CHECK(json_valid(record_json)
    AND json_extract(record_json,'$.fontId') IS font_id)
);
CREATE TRIGGER insert_font_registration_evidence
BEFORE INSERT ON font_registration_evidence
WHEN NOT EXISTS (
  SELECT 1 FROM font_versions WHERE id=NEW.font_id AND state='staging'
    AND owner_user_id=json_extract(NEW.record_json,'$.ownerUserId')
    AND version=json_extract(NEW.record_json,'$.version')
    AND origin=json_extract(NEW.record_json,'$.origin')
    AND sha256=json_extract(NEW.record_json,'$.output.sha256')
    AND size=json_extract(NEW.record_json,'$.output.size')
) OR EXISTS (SELECT 1 FROM font_registration_evidence WHERE font_id=NEW.font_id)
BEGIN
  SELECT RAISE(ABORT,'Font evidence requires a new matching reservation');
END;
CREATE TRIGGER immutable_font_registration_evidence
BEFORE UPDATE ON font_registration_evidence
BEGIN
  SELECT RAISE(ABORT,'Font evidence is immutable');
END;
CREATE TRIGGER retain_font_registration_evidence
BEFORE DELETE ON font_registration_evidence
WHEN EXISTS (SELECT 1 FROM font_versions WHERE id=OLD.font_id)
BEGIN
  SELECT RAISE(ABORT,'Font evidence is retained with its registration');
END;

-- Consumers must filter by registration lifetime before deduplicating these references.
-- The upstream artifact is a pin, not necessarily a local blob.
CREATE VIEW font_registration_blobs AS
  SELECT id AS font_id,'output' AS role,sha256,size FROM font_versions
  UNION ALL
  SELECT font_id,ref.key,ref.value->>'sha256',ref.value->>'size'
  FROM font_registration_evidence, json_each(json_object(
    'original',record_json->'$.original',
    'options',record_json->'$.unpack.options',
    'license',record_json->'$.license.licenseText',
    'evidence',record_json->'$.license.evidence'
  )) AS ref WHERE ref.type='object'
  UNION ALL
  SELECT font_id,'document',doc.value->>'$.blob.sha256',doc.value->>'$.blob.size'
  FROM font_registration_evidence,json_each(record_json,'$.license.documents') AS doc;

INSERT INTO schema_migrations(version,applied_at)
VALUES (64,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
