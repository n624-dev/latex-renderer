import type { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";

const canonicalDirectory = new URL(
  "../../../deploy/migrations/",
  import.meta.url,
);
export const latestDatabaseMigration = 36;
const numberedSqlFiles = readdirSync(canonicalDirectory)
  .filter((name) => name.endsWith(".sql"))
  .sort();
for (const [index, name] of numberedSqlFiles.entries()) {
  const match = /^(\d{3})_[a-z0-9_]+\.sql$/.exec(name);
  if (match === null || Number(match[1]) !== index + 1)
    throw new Error(
      `Database migration list has a gap, duplicate or invalid name: ${name}`,
    );
}
if (numberedSqlFiles.length !== latestDatabaseMigration)
  throw new Error(
    `Database migration list must include versions 1 through ${latestDatabaseMigration}`,
  );

export function assertSupportedDatabaseVersion(db: DatabaseSync): void {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_migrations'",
      )
      .get()
  )
    return;
  const applied = db
    .prepare("SELECT MAX(version) AS version FROM schema_migrations")
    .get();
  if (
    typeof applied?.version === "number" &&
    applied.version > latestDatabaseMigration
  )
    throw new Error(
      `Database schema ${applied.version} requires a newer application`,
    );
}

export function applyDatabaseMigrations(db: DatabaseSync): void {
  applyNumberedMigrations(db, 2, 2);
  applyNumberedMigrations(db, 3, 3);
  applyNumberedMigrations(db, 4, 4);
  applyWebAppProjectsV5(db);
  applySvgOutputsV6(db);
  applyBrowserAuthV7(db);
  for (let version = 8; version <= 14; version += 1)
    applyNumberedMigrations(db, version, version);
  applySourceUploadConcurrencyV15(db);
  applyApiKeyKindV16(db);
  for (let version = 17; version <= 23; version += 1)
    applyNumberedMigrations(db, version, version);
  applyNumberedMigrations(db, 24, 35);
  applyNumberedMigrations(db, 36, 36);
}

// The initial schema already contains some columns when bringing up a fresh
// database. Keep the preexisting-column checks from the historical migrations.
const historicalMigrationColumn: Readonly<
  Record<number, { table: string; column: string }>
> = {
  12: {
    table: "remote_mcp_authorization_codes",
    column: "user_security_version",
  },
  14: { table: "project_revisions", column: "outputs_json" },
};

function applyNumberedMigrations(
  db: DatabaseSync,
  start: number,
  end: number,
): void {
  // Disable foreign keys while these migrations rebuild referenced tables.
  const requiresForeignKeysDisabled =
    start === 2 || start === 3 || start === 23 || start === 36;
  if (requiresForeignKeysDisabled) db.exec("PRAGMA foreign_keys=OFF");
  let began = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    began = true;
    assertSupportedDatabaseVersion(db);
    const applied = db.prepare(
      "SELECT 1 FROM schema_migrations WHERE version=?",
    );
    for (let version = start; version <= end; version += 1) {
      if (applied.get(version)) continue;
      const name = numberedSqlFiles[version - 1];
      if (name === undefined)
        throw new Error(`Database migration ${version} is missing`);
      const script = readFileSync(new URL(name, canonicalDirectory), "utf8");
      // Numbered files can also be run by an operator. The runtime owns the
      // transaction and constraint settings to check the version under lock.
      // Match full lines so trigger bodies with BEGIN ... END are preserved.
      let statements = script.replace(
        /^[ \t]*(?:BEGIN(?: IMMEDIATE)?|COMMIT|PRAGMA (?:foreign_keys=(?:ON|OFF)|busy_timeout=\d+|foreign_key_check));[ \t]*\r?$/gm,
        "",
      );
      // Bootstrap may have already created the Sources and Remote MCP objects.
      if (version === 3 || version === 4) {
        statements = statements.replace(
          /^(CREATE (?:TABLE|INDEX)) (?!IF NOT EXISTS )/gm,
          "$1 IF NOT EXISTS ",
        );
      }
      const preexistingColumn = historicalMigrationColumn[version];
      if (
        preexistingColumn &&
        db
          .prepare(`PRAGMA table_info(${preexistingColumn.table})`)
          .all()
          .some((column) => column.name === preexistingColumn.column)
      ) {
        db.prepare(
          "INSERT INTO schema_migrations(version,applied_at) VALUES (?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        ).run(version);
      } else db.exec(statements);
      if (!applied.get(version))
        throw new Error(
          `Database migration ${version} did not record its version`,
        );
      const reportsViolationCount = version >= 2 && version <= 4;
      if (requiresForeignKeysDisabled || reportsViolationCount) {
        const foreignKeyCheck = db.prepare("PRAGMA foreign_key_check");
        if (foreignKeyCheck.get()) {
          if (reportsViolationCount)
            throw new Error(
              `Database migration ${version} introduced ${foreignKeyCheck.all().length} foreign-key violation(s)`,
            );
          throw new Error(
            `Database migration ${version} produced an invalid foreign key`,
          );
        }
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    if (began && db.isTransaction) db.exec("ROLLBACK");
    throw error;
  } finally {
    if (requiresForeignKeysDisabled) db.exec("PRAGMA foreign_keys=ON");
  }
}

const webAppProjectsV5Sql = `
CREATE TABLE IF NOT EXISTS web_principals (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  service_account_id TEXT NOT NULL UNIQUE REFERENCES service_accounts(id),
  api_key_id TEXT NOT NULL UNIQUE REFERENCES api_keys(id),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 200),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS project_revisions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  source_id TEXT NOT NULL REFERENCES sources(id),
  revision_number INTEGER NOT NULL CHECK(revision_number > 0),
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 200),
  original_filename TEXT NOT NULL CHECK(length(original_filename) BETWEEN 1 AND 240),
  entrypoint TEXT NOT NULL CHECK(length(entrypoint) BETWEEN 1 AND 240),
  outputs_json TEXT NOT NULL DEFAULT '["pdf"]' CHECK(json_valid(outputs_json)),
  created_at TEXT NOT NULL,
  UNIQUE(project_id, revision_number),
  UNIQUE(project_id, source_id, entrypoint)
);
ALTER TABLE jobs ADD COLUMN project_revision_id TEXT REFERENCES project_revisions(id);
CREATE INDEX IF NOT EXISTS idx_projects_owner_updated ON projects(owner_user_id,updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_project_revisions_project_number ON project_revisions(project_id,revision_number DESC);
CREATE INDEX IF NOT EXISTS idx_project_revisions_source ON project_revisions(source_id);
CREATE INDEX IF NOT EXISTS idx_jobs_project_revision ON jobs(project_revision_id);
INSERT INTO schema_migrations(version,applied_at)
VALUES (5,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
`;

function applyWebAppProjectsV5(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const applied =
      db.prepare("SELECT 1 FROM schema_migrations WHERE version=5").get() !==
      undefined;
    if (!applied) {
      db.exec(webAppProjectsV5Sql);
      const violations = db.prepare("PRAGMA foreign_key_check").all();
      if (violations.length !== 0)
        throw new Error(
          `Database migration 5 introduced ${violations.length} foreign-key violation(s)`,
        );
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* Preserve the original migration error. */
    }
    throw error;
  }
}

const svgOutputsV6Sql = `
ALTER TABLE jobs ADD COLUMN outputs_json TEXT NOT NULL DEFAULT '["pdf"]' CHECK(json_valid(outputs_json));
CREATE TABLE artifacts_v6 (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  type TEXT NOT NULL CHECK(type IN ('source','pdf','log','errors','dependencies','preview','svg','svg_manifest')),
  relative_path TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size >= 0),
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(job_id, relative_path)
);
INSERT INTO artifacts_v6(id,job_id,type,relative_path,size,sha256,created_at)
SELECT id,job_id,type,relative_path,size,sha256,created_at FROM artifacts;
DROP TABLE artifacts;
ALTER TABLE artifacts_v6 RENAME TO artifacts;
CREATE INDEX idx_artifacts_job ON artifacts(job_id);
INSERT INTO schema_migrations(version,applied_at)
VALUES (6,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
`;

function applySvgOutputsV6(db: DatabaseSync): void {
  db.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE");
  try {
    const applied =
      db.prepare("SELECT 1 FROM schema_migrations WHERE version=6").get() !==
      undefined;
    if (!applied) {
      db.exec(svgOutputsV6Sql);
      const violations = db.prepare("PRAGMA foreign_key_check").all();
      if (violations.length !== 0)
        throw new Error(
          `Database migration 6 introduced ${violations.length} foreign-key violation(s)`,
        );
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* Preserve the original migration error. */
    }
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys=ON");
  }
}

const browserAuthV7Sql = `
DROP INDEX IF EXISTS idx_users_access_subject_unique;
CREATE TABLE users_v7 (
  id TEXT PRIMARY KEY,
  access_subject TEXT,
  access_subject_linked_at TEXT,
  access_subject_generation INTEGER NOT NULL DEFAULT 0 CHECK(access_subject_generation >= 0),
  email TEXT COLLATE NOCASE,
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 200),
  role TEXT NOT NULL CHECK(role IN ('owner','admin','user')),
  status TEXT NOT NULL CHECK(status IN ('active','disabled')) DEFAULT 'active',
  security_version INTEGER NOT NULL DEFAULT 1 CHECK(security_version > 0),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);
INSERT INTO users_v7 (
  id,access_subject,access_subject_linked_at,access_subject_generation,email,
  display_name,role,status,security_version,created_by,created_at,updated_at,last_login_at
)
SELECT id,access_subject,access_subject_linked_at,access_subject_generation,email,
       display_name,role,status,security_version,created_by,created_at,updated_at,last_login_at
FROM users;
DROP TABLE users;
ALTER TABLE users_v7 RENAME TO users;
CREATE UNIQUE INDEX idx_users_access_subject_unique
  ON users(access_subject) WHERE access_subject IS NOT NULL;
CREATE INDEX idx_users_email ON users(email COLLATE NOCASE) WHERE email IS NOT NULL;

CREATE TABLE user_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  provider TEXT NOT NULL CHECK(provider IN ('cloudflare-access','oidc')),
  issuer TEXT NOT NULL CHECK(length(issuer) BETWEEN 8 AND 2048),
  subject TEXT NOT NULL CHECK(length(subject) BETWEEN 1 AND 500),
  preferred_username TEXT CHECK(preferred_username IS NULL OR length(preferred_username) <= 500),
  email_at_provider TEXT CHECK(email_at_provider IS NULL OR length(email_at_provider) <= 320),
  linked_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE(provider,issuer,subject),
  UNIQUE(user_id,provider,issuer)
);
CREATE INDEX idx_user_identities_user ON user_identities(user_id);

CREATE TABLE local_credentials (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  login_name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(login_name) BETWEEN 3 AND 64),
  password_hash TEXT NOT NULL CHECK(length(password_hash) BETWEEN 80 AND 512),
  password_updated_at TEXT NOT NULL
);

CREATE TABLE web_sessions (
  token_hash TEXT PRIMARY KEY CHECK(length(token_hash)=64),
  user_id TEXT NOT NULL REFERENCES users(id),
  auth_mode TEXT NOT NULL CHECK(auth_mode IN ('cloudflare-access','oidc','password')),
  identity_id TEXT REFERENCES user_identities(id) ON DELETE SET NULL,
  user_security_version INTEGER NOT NULL CHECK(user_security_version > 0),
  csrf_hash TEXT NOT NULL CHECK(length(csrf_hash)=64),
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  idle_expires_at TEXT NOT NULL,
  absolute_expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX idx_web_sessions_user ON web_sessions(user_id,revoked_at,absolute_expires_at);
CREATE INDEX idx_web_sessions_expiry ON web_sessions(idle_expires_at,absolute_expires_at);

CREATE TABLE auth_login_attempts (
  key_hash TEXT PRIMARY KEY CHECK(length(key_hash)=64),
  failure_count INTEGER NOT NULL CHECK(failure_count > 0),
  window_started_at TEXT NOT NULL,
  blocked_until TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_auth_login_attempts_updated ON auth_login_attempts(updated_at);

INSERT INTO schema_migrations(version,applied_at)
VALUES (7,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
`;

function applyBrowserAuthV7(db: DatabaseSync): void {
  db.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE");
  try {
    const applied =
      db.prepare("SELECT 1 FROM schema_migrations WHERE version=7").get() !==
      undefined;
    if (!applied) {
      db.exec(browserAuthV7Sql);
      const violations = db.prepare("PRAGMA foreign_key_check").all();
      if (violations.length !== 0)
        throw new Error(
          `Database migration 7 introduced ${violations.length} foreign-key violation(s)`,
        );
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* Preserve the original migration error. */
    }
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys=ON");
  }
}

function applySourceUploadConcurrencyV15(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const applied =
      db.prepare("SELECT 1 FROM schema_migrations WHERE version=15").get() !==
      undefined;
    const columns = db.prepare("PRAGMA table_info(sources)").all() as Array<{
      name?: unknown;
    }>;
    const names = new Set(columns.map((column) => column.name));
    // New schemas already contain these columns; legacy schemas do not. Check
    // the actual schema even when a marker was restored independently.
    if (!names.has("upload_received_bytes"))
      db.exec(
        "ALTER TABLE sources ADD COLUMN upload_received_bytes INTEGER NOT NULL DEFAULT 0 CHECK(upload_received_bytes >= 0)",
      );
    if (!names.has("upload_lease_owner"))
      db.exec("ALTER TABLE sources ADD COLUMN upload_lease_owner TEXT");
    if (!names.has("upload_lease_expires_at"))
      db.exec("ALTER TABLE sources ADD COLUMN upload_lease_expires_at TEXT");
    db.exec(
      "UPDATE sources SET upload_received_bytes=size WHERE status='ready' AND upload_received_bytes=0",
    );
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_sources_upload_lease ON sources(status,upload_lease_expires_at)",
    );
    if (!applied) {
      db.exec(
        "INSERT INTO schema_migrations(version,applied_at) VALUES (15,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* Preserve the original migration error. */
    }
    throw error;
  }
}

function applyApiKeyKindV16(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const applied =
      db.prepare("SELECT 1 FROM schema_migrations WHERE version=16").get() !==
      undefined;
    const columns = db.prepare("PRAGMA table_info(api_keys)").all() as Array<{
        name?: unknown;
      }>,
      hadKindColumn = columns.some((column) => column.name === "kind");
    if (!hadKindColumn)
      db.exec(
        "ALTER TABLE api_keys ADD COLUMN kind TEXT NOT NULL DEFAULT 'render' CHECK(kind IN ('render','admin'))",
      );
    // Prefixes are consulted only once to backfill legacy rows. Runtime
    // authorization uses api_keys.kind.
    if (!applied || !hadKindColumn)
      db.exec("UPDATE api_keys SET kind='admin' WHERE prefix GLOB 'lra_*'");
    if (!applied) {
      db.exec(
        "INSERT INTO schema_migrations(version,applied_at) VALUES (16,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* Preserve the original migration error. */
    }
    throw error;
  }
}
