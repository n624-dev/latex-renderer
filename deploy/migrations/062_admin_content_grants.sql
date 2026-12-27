PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- Never infer a grant from an administrative role or a scope wildcard.
CREATE TABLE admin_content_grants (
  actor_type TEXT NOT NULL CHECK(actor_type IN ('user','admin_key')),
  actor_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  security_version INTEGER NOT NULL,
  grant_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY(actor_type,actor_id)
);

INSERT INTO schema_migrations(version,applied_at)
VALUES (62,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
