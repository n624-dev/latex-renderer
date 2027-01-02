PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

CREATE TABLE font_debian_releases (
  codename TEXT PRIMARY KEY CHECK(length(codename) BETWEEN 1 AND 32
    AND codename GLOB '[a-z]*' AND codename NOT GLOB '*[^a-z0-9-]*'),
  release_date INTEGER NOT NULL CHECK(release_date BETWEEN 1 AND 9007199254740991),
  release_sha256 TEXT NOT NULL CHECK(length(release_sha256)=64
    AND release_sha256 NOT GLOB '*[^0-9a-f]*')
) STRICT;
-- REPLACE can implicitly delete a row without firing a DELETE trigger.
CREATE TRIGGER guard_font_debian_release BEFORE INSERT ON font_debian_releases
WHEN EXISTS (SELECT 1 FROM font_debian_releases WHERE codename=NEW.codename
  AND (release_date>NEW.release_date OR
       (release_date=NEW.release_date AND release_sha256<>NEW.release_sha256)))
BEGIN
  SELECT RAISE(ABORT,'Conflicting Debian release');
END;
CREATE TRIGGER advance_font_debian_release BEFORE UPDATE ON font_debian_releases
WHEN NEW.codename<>OLD.codename OR NEW.release_date<=OLD.release_date
BEGIN
  SELECT RAISE(ABORT,'Debian release must advance');
END;
CREATE TRIGGER retain_font_debian_release BEFORE DELETE ON font_debian_releases
BEGIN
  SELECT RAISE(ABORT,'Debian release is retained');
END;

INSERT INTO schema_migrations(version,applied_at)
VALUES (72,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
