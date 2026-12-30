PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- Historical evidence only. Active approval always comes from outside SQLite.
CREATE TABLE font_catalogue_reviews (
  source TEXT NOT NULL CHECK(source IN ('github-releases','fontsource')),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 1 AND 64),
  version TEXT NOT NULL CHECK(length(version) BETWEEN 1 AND 128),
  artifact_sha256 TEXT NOT NULL CHECK(length(artifact_sha256)=64 AND artifact_sha256 NOT GLOB '*[^0-9a-f]*'),
  artifact_size INTEGER NOT NULL CHECK(artifact_size BETWEEN 1 AND 33554432),
  review_sha256 TEXT NOT NULL CHECK(length(review_sha256)=64 AND review_sha256 NOT GLOB '*[^0-9a-f]*'),
  review BLOB NOT NULL CHECK(length(review) BETWEEN 1 AND 262144),
  revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
  PRIMARY KEY(source,item_id,version)
) STRICT, WITHOUT ROWID;
CREATE TRIGGER unique_catalogue_review BEFORE INSERT ON font_catalogue_reviews
WHEN EXISTS (SELECT 1 FROM font_catalogue_reviews
  WHERE source=NEW.source AND item_id=NEW.item_id AND version=NEW.version)
BEGIN
  SELECT RAISE(ABORT,'Existing font review');
END;
CREATE TRIGGER immutable_catalogue_review BEFORE UPDATE ON font_catalogue_reviews
WHEN OLD.revoked<>0 OR NEW.revoked<>1 OR
  OLD.source<>NEW.source OR OLD.item_id<>NEW.item_id OR OLD.version<>NEW.version OR
  OLD.artifact_sha256<>NEW.artifact_sha256 OR OLD.artifact_size<>NEW.artifact_size OR
  OLD.review_sha256<>NEW.review_sha256 OR OLD.review<>NEW.review
BEGIN
  SELECT RAISE(ABORT,'Immutable font review');
END;
CREATE TRIGGER retain_catalogue_review BEFORE DELETE ON font_catalogue_reviews
BEGIN
  SELECT RAISE(ABORT,'Retained font review');
END;

INSERT INTO schema_migrations(version,applied_at)
VALUES (70,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
