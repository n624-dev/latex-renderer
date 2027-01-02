PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- Local uploads have no provider evidence record. Retain the exact spelling
-- alongside the immutable registration only when the TeX filename differs.
CREATE TABLE font_collection_names (
  font_id TEXT PRIMARY KEY REFERENCES font_versions(id) ON DELETE CASCADE,
  original_filename TEXT NOT NULL CHECK(length(original_filename) BETWEEN 5 AND 128
    AND lower(substr(original_filename,-4))='.otc')
) STRICT;
CREATE TRIGGER insert_font_collection_name BEFORE INSERT ON font_collection_names
WHEN NOT EXISTS (SELECT 1 FROM font_versions WHERE id=NEW.font_id
  AND state='staging' AND origin IN ('manual','offline-pack')
  AND filename=substr(NEW.original_filename,1,length(NEW.original_filename)-4)||'.ttc')
  OR EXISTS (SELECT 1 FROM font_collection_names WHERE font_id=NEW.font_id)
BEGIN
  SELECT RAISE(ABORT,'Invalid collection filename');
END;
CREATE TRIGGER immutable_font_collection_name BEFORE UPDATE ON font_collection_names
BEGIN
  SELECT RAISE(ABORT,'Collection filename is immutable');
END;
CREATE TRIGGER keep_font_collection_name BEFORE DELETE ON font_collection_names
WHEN EXISTS (SELECT 1 FROM font_versions WHERE id=OLD.font_id)
BEGIN
  SELECT RAISE(ABORT,'Collection is still registered');
END;

-- A single replaceable copy of the public index. Never store font data or credentials.
CREATE TABLE font_google_index (
  slot INTEGER PRIMARY KEY CHECK(slot=1),
  fetched_at INTEGER NOT NULL CHECK(fetched_at>0),
  digest TEXT NOT NULL CHECK(length(digest)=64),
  payload BLOB NOT NULL CHECK(length(payload) BETWEEN 1 AND 67108888)
) STRICT;
INSERT INTO schema_migrations(version,applied_at)
VALUES (71,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
