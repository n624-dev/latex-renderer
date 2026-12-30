PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- A registration can be collected. The first inspected package file cannot.
CREATE TABLE fontsource_pins (
  path TEXT PRIMARY KEY CHECK(length(path) BETWEEN 1 AND 512),
  origin TEXT NOT NULL CHECK(origin='fontsource'),
  publisher TEXT NOT NULL CHECK(publisher='unsigned'),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 33554432),
  review_sha256 TEXT NOT NULL CHECK(length(review_sha256)=64 AND review_sha256 NOT GLOB '*[^0-9a-f]*')
) STRICT;
CREATE TRIGGER unique_fontsource_pin BEFORE INSERT ON fontsource_pins
WHEN EXISTS (SELECT 1 FROM fontsource_pins WHERE path=NEW.path)
BEGIN
  SELECT RAISE(ABORT,'Existing Fontsource pin');
END;
CREATE TRIGGER immutable_fontsource_pin BEFORE UPDATE ON fontsource_pins
BEGIN
  SELECT RAISE(ABORT,'Immutable Fontsource pin');
END;
CREATE TRIGGER retain_fontsource_pin BEFORE DELETE ON fontsource_pins
BEGIN
  SELECT RAISE(ABORT,'Retained Fontsource pin');
END;

-- A missing row must never mean permission. Only a new restore can issue
-- another generation. Old guided restores left a host-owned stop marker.
CREATE TABLE fontsource_continuity (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  generation TEXT NOT NULL CHECK(length(generation)=64 AND generation NOT GLOB '*[^0-9a-f]*'),
  paused INTEGER NOT NULL CHECK(paused IN (0,1))
) STRICT;
INSERT INTO fontsource_continuity(singleton,generation,paused)
SELECT 1,lower(hex(randomblob(32))),
  EXISTS(SELECT 1 FROM system_settings WHERE key='lockdown_generation' AND updated_by='host-restore');

INSERT INTO schema_migrations(version,applied_at)
VALUES (66,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
