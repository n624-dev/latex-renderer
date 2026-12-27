PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

CREATE TABLE sign_in_requests (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('cloudflare-access','oidc')),
  issuer TEXT NOT NULL CHECK(length(issuer) BETWEEN 8 AND 2048),
  subject TEXT NOT NULL CHECK(length(subject) BETWEEN 1 AND 500),
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 200),
  email TEXT CHECK(length(email) BETWEEN 1 AND 320),
  requested_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE(provider,issuer,subject)
);
CREATE INDEX idx_sign_in_expiry ON sign_in_requests(expires_at);

-- Keep only a digest after a decline. The same row limits repeat submissions.
CREATE TABLE sign_in_limits (
  identity_hash TEXT PRIMARY KEY NOT NULL,
  requested_at TEXT NOT NULL,
  retry_at TEXT NOT NULL
);
CREATE INDEX idx_sign_in_rate ON sign_in_limits(requested_at);
CREATE INDEX idx_sign_in_retry ON sign_in_limits(retry_at);

-- Manual provisioning also retires pending consent, even if later unlinked.
CREATE TRIGGER retire_sign_in_request AFTER INSERT ON user_identities
BEGIN
  DELETE FROM sign_in_requests WHERE provider=NEW.provider
    AND issuer=NEW.issuer AND subject=NEW.subject;
END;

INSERT INTO schema_migrations(version,applied_at)
VALUES (56,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
