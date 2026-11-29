import type { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";

const canonicalDirectory = new URL(
  "../../../deploy/migrations/",
  import.meta.url,
);
export const latestDatabaseMigration = 35;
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

function numberedMigrationStatements(version: number): string {
  const name = numberedSqlFiles[version - 1];
  if (name === undefined)
    throw new Error(`Database migration ${version} is missing`);
  const script = readFileSync(new URL(name, canonicalDirectory), "utf8");
  // Numbered files can also be run by an operator. The runtime owns the
  // transaction and connection settings to check the version under lock.
  // Match full lines so trigger bodies with BEGIN ... END are preserved.
  const statements = script.replace(
    /^[ \t]*(?:BEGIN(?: IMMEDIATE)?|COMMIT|PRAGMA (?:foreign_keys=(?:ON|OFF)|busy_timeout=\d+|foreign_key_check));[ \t]*\r?$/gm,
    "",
  );
  // The former TS literals had LF line endings and one newline at each edge.
  return version >= 5 && version <= 7
    ? `\n${statements.trim().replaceAll("\r\n", "\n")}\n`
    : statements;
}

// Startup historically creates Projects tables before migration 005 and
// includes the output column that standalone databases add in migration 014.
const projectRevisionOutputsColumn = numberedMigrationStatements(14)
  .match(/^ALTER TABLE project_revisions\s+ADD COLUMN ([^;]+);$/m)?.[1]
  ?.replace(/\r?\n[ \t]+/g, " ");
if (projectRevisionOutputsColumn === undefined)
  throw new Error("Database migration 14 is missing the Project outputs column");

const webAppProjectsSql = numberedMigrationStatements(5)
  .replace(/^CREATE (TABLE|INDEX) /gm, "CREATE $1 IF NOT EXISTS ")
  .replace(
    /(\n {2}created_at TEXT NOT NULL,\n {2}UNIQUE\(project_id, revision_number\),)/,
    `\n  ${projectRevisionOutputsColumn},$1`,
  );

// The Job index needs the column that 005 adds after bootstrap. The other
// CREATE statements also repair missing Projects tables and indexes on startup.
const projectTables = webAppProjectsSql.match(/^CREATE TABLE [^;]+;/gm);
const projectIndexes = webAppProjectsSql.match(
  /^CREATE INDEX IF NOT EXISTS (?!idx_jobs_project_revision )[^;]+;/gm,
);
if (projectTables === null || projectIndexes === null)
  throw new Error("Database migration 5 is missing Projects bootstrap statements");

export const webAppProjectsBootstrapSql = {
  tables: projectTables.join("\n\n"),
  indexes: projectIndexes.join("\n"),
};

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
  applySourcesV3(db);
  applyRemoteMcpV4(db);
  for (let version = 5; version <= 14; version += 1)
    applyNumberedMigrations(db, version, version);
  applySourceUploadConcurrencyV15(db);
  applyApiKeyKindV16(db);
  for (let version = 17; version <= 23; version += 1)
    applyNumberedMigrations(db, version, version);
  applyNumberedMigrations(db, 24, latestDatabaseMigration);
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
  // These migrations rebuild tables referenced by other tables.
  const requiresForeignKeysDisabled =
    start === 2 || start === 6 || start === 7 || start === 23;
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
      } else {
        db.exec(
          version === 5 ? webAppProjectsSql : numberedMigrationStatements(version),
        );
      }
      if (!applied.get(version))
        throw new Error(
          `Database migration ${version} did not record its version`,
        );
      if (requiresForeignKeysDisabled || version === 5) {
        const violations = db.prepare("PRAGMA foreign_key_check").all();
        if (violations.length !== 0) {
          if (version === 23)
            throw new Error(
              "Database migration 23 produced an invalid foreign key",
            );
          throw new Error(
            `Database migration ${version} introduced ${violations.length} foreign-key violation(s)`,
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

const sourcesV3Sql = `
CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  size INTEGER NOT NULL CHECK(size >= 0),
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
  storage_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN ('reserved','uploading','ready','deleting','deleted','expired')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  uploaded_at TEXT,
  paths_json TEXT,
  dedupe_eligible INTEGER NOT NULL DEFAULT 1 CHECK(dedupe_eligible IN (0,1)),
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS source_upload_nonces (
  nonce TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id),
  state TEXT NOT NULL CHECK(state IN ('unused','claimed','consumed','released','expired')),
  claim_owner TEXT,
  claimed_at TEXT,
  used_at TEXT,
  expires_at TEXT NOT NULL
);
ALTER TABLE jobs ADD COLUMN source_id TEXT REFERENCES sources(id);
ALTER TABLE jobs ADD COLUMN entrypoint TEXT NOT NULL DEFAULT 'main.tex';
INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at,uploaded_at,dedupe_eligible)
SELECT 'source_' || substr(id,5),user_id,source_size,source_sha256,
       'jobs/' || id || '/input/source.zip',
       CASE WHEN status IN ('reserved','uploading') THEN 'reserved' ELSE 'ready' END,
       created_at,updated_at,
       CASE WHEN status IN ('reserved','uploading') THEN strftime('%Y-%m-%dT%H:%M:%fZ',created_at,'+10 minutes') ELSE strftime('%Y-%m-%dT%H:%M:%fZ',created_at,'+1 hour') END,
       CASE WHEN status IN ('reserved','uploading') THEN NULL ELSE updated_at END,0
FROM jobs;
UPDATE jobs SET source_id='source_' || substr(id,5) WHERE source_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_jobs_source ON jobs(source_id);
CREATE INDEX IF NOT EXISTS idx_sources_owner_status ON sources(owner_user_id,status,expires_at);
CREATE INDEX IF NOT EXISTS idx_sources_owner_content_ready ON sources(owner_user_id,sha256,size) WHERE status='ready' AND dedupe_eligible=1;
CREATE INDEX IF NOT EXISTS idx_source_nonces_expiry ON source_upload_nonces(state,expires_at);
INSERT OR IGNORE INTO system_settings(key,value_json,updated_by,updated_at)
VALUES ('source_orphan_retention_minutes','60','migration',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT INTO schema_migrations(version, applied_at)
VALUES (3, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
`;

function applySourcesV3(db: DatabaseSync): void {
  db.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE");
  try {
    const applied =
      db.prepare("SELECT 1 FROM schema_migrations WHERE version=3").get() !==
      undefined;
    if (!applied) {
      db.exec(sourcesV3Sql);
      const violations = db.prepare("PRAGMA foreign_key_check").all();
      if (violations.length !== 0)
        throw new Error(
          `Database migration 3 introduced ${violations.length} foreign-key violation(s)`,
        );
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* Preserve the original error. */
    }
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys=ON");
  }
}

const remoteMcpV4Sql = `
CREATE TABLE IF NOT EXISTS remote_mcp_clients (
  client_id TEXT PRIMARY KEY, client_name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT
);
CREATE TABLE IF NOT EXISTS remote_mcp_authorization_codes (
  code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES remote_mcp_clients(client_id),
  user_id TEXT NOT NULL REFERENCES users(id),
  user_security_version INTEGER NOT NULL DEFAULT 1 CHECK(user_security_version > 0),
  redirect_uri TEXT NOT NULL,
  scopes_json TEXT NOT NULL, resource TEXT NOT NULL, code_challenge TEXT NOT NULL,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT
);
CREATE TABLE IF NOT EXISTS remote_mcp_token_families (
  id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES remote_mcp_clients(client_id),
  user_id TEXT NOT NULL REFERENCES users(id), user_security_version INTEGER NOT NULL,
  scopes_json TEXT NOT NULL,
  resource TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS remote_mcp_tokens (
  token_hash TEXT PRIMARY KEY, family_id TEXT NOT NULL REFERENCES remote_mcp_token_families(id),
  token_type TEXT NOT NULL CHECK(token_type IN ('access','refresh')),
  sequence INTEGER NOT NULL CHECK(sequence >= 0), created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL, used_at TEXT, revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS remote_mcp_principals (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  service_account_id TEXT NOT NULL UNIQUE REFERENCES service_accounts(id),
  api_key_id TEXT NOT NULL UNIQUE REFERENCES api_keys(id), created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS source_refs (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id),
  owner_user_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL, revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS remote_mcp_rate_limits (
  user_id TEXT NOT NULL REFERENCES users(id), tool_name TEXT NOT NULL,
  window_start TEXT NOT NULL, request_count INTEGER NOT NULL CHECK(request_count > 0),
  PRIMARY KEY(user_id,tool_name,window_start)
);
CREATE INDEX IF NOT EXISTS idx_remote_mcp_codes_expiry ON remote_mcp_authorization_codes(expires_at);
CREATE INDEX IF NOT EXISTS idx_remote_mcp_tokens_expiry ON remote_mcp_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_remote_mcp_tokens_family ON remote_mcp_tokens(family_id,token_type,sequence);
CREATE INDEX IF NOT EXISTS idx_source_refs_owner_expiry ON source_refs(owner_user_id,expires_at);
CREATE INDEX IF NOT EXISTS idx_remote_mcp_rate_window ON remote_mcp_rate_limits(window_start);
INSERT INTO schema_migrations(version,applied_at)
VALUES (4,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
`;

function applyRemoteMcpV4(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const applied =
      db.prepare("SELECT 1 FROM schema_migrations WHERE version=4").get() !==
      undefined;
    if (!applied) {
      db.exec(remoteMcpV4Sql);
      const violations = db.prepare("PRAGMA foreign_key_check").all();
      if (violations.length !== 0)
        throw new Error(
          `Database migration 4 introduced ${violations.length} foreign-key violation(s)`,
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
