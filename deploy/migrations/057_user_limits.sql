BEGIN IMMEDIATE;

CREATE TABLE user_limits (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value INTEGER NOT NULL,
  allow_above_host INTEGER NOT NULL CHECK (allow_above_host IN (0,1)),
  CHECK (typeof(value)='integer' AND (
    (key='max_user_storage_bytes' AND value BETWEEN 104857600 AND 107374182400) OR
    (key='max_user_active_jobs' AND value BETWEEN 1 AND 1000)
  )),
  PRIMARY KEY(user_id,key)
) WITHOUT ROWID;

INSERT INTO schema_migrations(version,applied_at)
VALUES (57,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
