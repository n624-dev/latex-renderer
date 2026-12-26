BEGIN IMMEDIATE;
-- Only automatic retirement records a deadline. The origin of an old
-- deletion is unknown, so it must stay invisible to conversion history.
ALTER TABLE jobs ADD COLUMN history_expired_at TEXT;
INSERT INTO schema_migrations(version,applied_at)
VALUES (51,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
