PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- An immutable provider selector belongs to one published generation.
-- Earlier registrations have no row. Never derive one during migration.
CREATE TABLE font_family_lookups (
  operation_id TEXT PRIMARY KEY REFERENCES font_update_operations(id),
  lookup_json TEXT NOT NULL CHECK(json_valid(lookup_json)),
  observations_json TEXT NOT NULL CHECK(json_valid(observations_json)),
  binding TEXT NOT NULL CHECK(length(binding)=64 AND binding NOT GLOB '*[^a-f0-9]*')
) STRICT;
CREATE TRIGGER guard_font_family_lookup BEFORE INSERT ON font_family_lookups
WHEN NOT EXISTS (SELECT 1 FROM font_update_operations
  WHERE id=NEW.operation_id AND status='succeeded' AND role='active')
  OR EXISTS (SELECT 1 FROM font_family_lookups WHERE operation_id=NEW.operation_id)
BEGIN
  SELECT RAISE(ABORT,'Font lookup requires a new active generation');
END;
CREATE TRIGGER immutable_font_family_lookup BEFORE UPDATE ON font_family_lookups
BEGIN
  SELECT RAISE(ABORT,'Font lookup is immutable');
END;
CREATE TRIGGER keep_font_family_lookup BEFORE DELETE ON font_family_lookups
BEGIN
  SELECT RAISE(ABORT,'Font lookup is retained');
END;

INSERT INTO schema_migrations(version,applied_at)
VALUES (74,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
