PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- Never infer a grant from an administrative role or a scope wildcard.
CREATE TABLE admin_content_grants (
  actor_type TEXT NOT NULL CHECK(actor_type IN ('user','admin_key')),
  actor_id TEXT NOT NULL,
  -- A revoked row keeps its fresh identity but cannot authorize a download.
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  security_version INTEGER,
  grant_id TEXT NOT NULL UNIQUE,
  CHECK(user_id IS NULL OR security_version IS NOT NULL),
  PRIMARY KEY(actor_type,actor_id)
);

INSERT INTO schema_migrations(version,applied_at)
VALUES (62,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
