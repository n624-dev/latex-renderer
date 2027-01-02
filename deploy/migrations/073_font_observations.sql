PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- Observations of verified bytes are independent of a user's registrations.
CREATE TABLE font_fetch_observations (
  identity TEXT PRIMARY KEY CHECK(length(identity)=64),
  artifact TEXT NOT NULL CHECK(length(artifact)=64),
  inspection TEXT NOT NULL CHECK(length(inspection)=64)
) STRICT;
INSERT INTO schema_migrations(version,applied_at)
VALUES (73,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
