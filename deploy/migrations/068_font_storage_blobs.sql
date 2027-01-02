PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- One inventory for backup, diagnosis and cleanup. Preserve every role
-- until each registration has been checked, even for identical bytes.
CREATE VIEW font_storage_blobs AS
  SELECT font_id,role,sha256,size FROM font_registration_blobs;

INSERT INTO schema_migrations(version,applied_at)
VALUES (68,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
