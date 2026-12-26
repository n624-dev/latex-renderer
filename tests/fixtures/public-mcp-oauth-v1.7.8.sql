-- sqlite3 .dump of a synthetic v1.7.8 SqliteConnectionStore after two GatewayOAuthTokens.exchangeCode calls.
PRAGMA application_id=1280462147;
PRAGMA user_version=5;
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE instances (
    id TEXT PRIMARY KEY,
    public_key TEXT NOT NULL UNIQUE
  ) STRICT;
INSERT INTO instances VALUES('instance','instance-key');
CREATE TABLE profiles (
    id TEXT PRIMARY KEY,
    instance_id TEXT NOT NULL REFERENCES instances (id),
    local_profile_id TEXT NOT NULL,
    display_name TEXT,
    UNIQUE (instance_id, local_profile_id),
    UNIQUE (id, instance_id)
  ) STRICT;
INSERT INTO profiles VALUES('profile_685028b126cf4877b12029a02308cc16','instance','local-user',NULL);
CREATE TABLE transports (
    id TEXT PRIMARY KEY,
    instance_id TEXT NOT NULL REFERENCES instances (id),
    kind TEXT NOT NULL CHECK (kind IN ('https', 'agent')),
    mcp_url TEXT,
    agent_public_key TEXT,
    disabled_at INTEGER, last_contact_at INTEGER, https_maintenance INTEGER NOT NULL DEFAULT 0 CHECK (https_maintenance IN (0, 1)), https_maintenance_observed_at INTEGER,
    CHECK (
      (kind = 'https' AND mcp_url IS NOT NULL AND agent_public_key IS NULL) OR
      (kind = 'agent' AND mcp_url IS NULL AND agent_public_key IS NOT NULL)
    ),
    UNIQUE (id, instance_id),
    UNIQUE (agent_public_key)
  ) STRICT;
INSERT INTO transports VALUES('transport_a4ab2d3172124a7da7730d89d8072091','instance','agent',NULL,'agent-key',NULL,NULL,0,NULL);
CREATE TABLE authorizations (
    id TEXT PRIMARY KEY,
    instance_id TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    transport_id TEXT NOT NULL,
    local_grant_id TEXT NOT NULL,
    scopes TEXT NOT NULL CHECK (json_valid(scopes) AND json_type(scopes) = 'array'),
    expires_at INTEGER NOT NULL,
    reauth_required INTEGER NOT NULL DEFAULT 0 CHECK (reauth_required IN (0, 1)),
    revoked_at INTEGER, oauth_client_id TEXT,
    UNIQUE (instance_id, local_grant_id),
    FOREIGN KEY (profile_id, instance_id) REFERENCES profiles (id, instance_id),
    FOREIGN KEY (transport_id, instance_id) REFERENCES transports (id, instance_id)
  ) STRICT;
INSERT INTO authorizations VALUES('authorization_b04f350ea63048e282d52ddfcb9af179','instance','profile_685028b126cf4877b12029a02308cc16','transport_a4ab2d3172124a7da7730d89d8072091','https://client.example.com/id?v=1','["mcp:read"]',1802592000000,0,NULL,'https://client.example.com/id?v=1');
INSERT INTO authorizations VALUES('authorization_e472061a46f2424abc22864ed21547c1','instance','profile_685028b126cf4877b12029a02308cc16','transport_a4ab2d3172124a7da7730d89d8072091','gateway_client_12103fa565934e4e9917af68efcfb2ec','["mcp:read"]',1802592000000,0,NULL,'gateway_client_12103fa565934e4e9917af68efcfb2ec');
CREATE TABLE https_credentials (
    authorization_id TEXT PRIMARY KEY REFERENCES authorizations (id),
    envelope TEXT NOT NULL,
    generation INTEGER NOT NULL CHECK (generation > 0)
  ) STRICT;
CREATE TABLE agent_enrollment_nonces (
    hash TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  ) STRICT;
CREATE TABLE client_assertions (
    hash TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  ) STRICT;
CREATE TABLE oauth_dcr_clients (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    redirect_uris TEXT NOT NULL CHECK (json_valid(redirect_uris) AND json_type(redirect_uris) = 'array')
  , created_at INTEGER NOT NULL DEFAULT 0, last_authorization_end INTEGER NOT NULL DEFAULT 0) STRICT;
INSERT INTO oauth_dcr_clients VALUES('gateway_client_12103fa565934e4e9917af68efcfb2ec','Public','["https://gateway.example.com/return"]',1800000000000,0);
CREATE TABLE oauth_consents (
    id TEXT PRIMARY KEY,
    browser_hash TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  , client_id TEXT) STRICT;
CREATE TABLE agent_pairings (
    consent_id TEXT PRIMARY KEY REFERENCES oauth_consents (id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL UNIQUE,
    client_id TEXT NOT NULL,
    scopes TEXT NOT NULL CHECK (json_valid(scopes) AND json_type(scopes) = 'array'),
    expires_at INTEGER NOT NULL,
    transport_id TEXT REFERENCES transports (id),
    local_profile_id TEXT,
    nonce TEXT,
    local_grant_id TEXT,
    approved_scopes TEXT CHECK (json_valid(approved_scopes) AND json_type(approved_scopes) = 'array')
  ) STRICT;
CREATE TABLE agent_pairing_attempts (
    bucket TEXT NOT NULL,
    window_end INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (bucket, window_end)
  ) STRICT;
CREATE TABLE oauth_codes (
    hash TEXT PRIMARY KEY,
    authorization_id TEXT NOT NULL UNIQUE REFERENCES authorizations (id),
    client_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    resource TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    scopes TEXT NOT NULL CHECK (json_valid(scopes) AND json_type(scopes) = 'array'),
    expires_at INTEGER NOT NULL
  ) STRICT;
CREATE TABLE oauth_families (
    authorization_id TEXT PRIMARY KEY REFERENCES authorizations (id),
    client_id TEXT NOT NULL,
    resource TEXT NOT NULL,
    current_sequence INTEGER NOT NULL DEFAULT 0
  ) STRICT;
INSERT INTO oauth_families VALUES('authorization_b04f350ea63048e282d52ddfcb9af179','https://client.example.com/id?v=1','https://gateway.example.com/mcp',0);
INSERT INTO oauth_families VALUES('authorization_e472061a46f2424abc22864ed21547c1','gateway_client_12103fa565934e4e9917af68efcfb2ec','https://gateway.example.com/mcp',0);
CREATE TABLE oauth_tokens (
    refresh_hash TEXT PRIMARY KEY,
    access_hash TEXT NOT NULL UNIQUE,
    authorization_id TEXT NOT NULL REFERENCES oauth_families (authorization_id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL,
    scopes TEXT NOT NULL CHECK (json_valid(scopes) AND json_type(scopes) = 'array'),
    access_expires_at INTEGER NOT NULL,
    consumed_at INTEGER,
    UNIQUE (authorization_id, sequence)
  ) STRICT;
INSERT INTO oauth_tokens VALUES('9e8f74164a17bb9ee8f8087d5a304dd2094ab5738cf08f49b8e8e038ccd3c418','5ede0dc6512527c82e3403e223805713708f99056eb418f89972d14eec632250','authorization_b04f350ea63048e282d52ddfcb9af179',0,'["mcp:read"]',1800000600000,NULL);
INSERT INTO oauth_tokens VALUES('8a16204dd35b209d3e4e66e43ebf8e78edb60641cbd8ea5e340ba7a129afc820','0b265792c5e944eb6e857ba1b192114e9e1595d6d0486acdb6728ae1b23a69ee','authorization_e472061a46f2424abc22864ed21547c1',0,'["mcp:read"]',1800000600000,NULL);
CREATE TABLE agent_revocations (
    transport_id TEXT NOT NULL REFERENCES transports (id),
    local_grant_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (transport_id, local_grant_id)
  ) STRICT;
CREATE INDEX authorizations_transport_idx ON authorizations (transport_id);
CREATE INDEX agent_enrollment_expiry_idx ON agent_enrollment_nonces (expires_at);
CREATE INDEX client_assertions_expiry_idx ON client_assertions (expires_at);
CREATE INDEX oauth_consents_expiry_idx ON oauth_consents (expires_at);
CREATE INDEX agent_pairing_attempts_expiry_idx ON agent_pairing_attempts (window_end);
CREATE INDEX oauth_codes_expiry_idx ON oauth_codes (expires_at);
CREATE INDEX authorizations_oauth_client_idx ON authorizations (oauth_client_id);
CREATE INDEX authorizations_expiry_idx ON authorizations (expires_at);
CREATE INDEX oauth_consents_client_idx ON oauth_consents (client_id);
COMMIT;
