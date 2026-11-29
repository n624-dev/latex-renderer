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

function numberedMigrationStatements(version: number): string {
  const name = numberedSqlFiles[version - 1];
  if (name === undefined)
    throw new Error(`Database migration ${version} is missing`);
  const script = readFileSync(new URL(name, canonicalDirectory), "utf8");
  // Numbered files can also be run by an operator. The runtime owns the
  // transaction and connection settings to check the version under lock.
  // Match full lines so trigger bodies with BEGIN ... END are preserved.
  let statements = script.replace(
    /^[ \t]*(?:BEGIN(?: IMMEDIATE)?|COMMIT|PRAGMA (?:foreign_keys=(?:ON|OFF)|busy_timeout=\d+|foreign_key_check));[ \t]*\r?$/gm,
    "",
  );
  // Bootstrap may already have created Sources, Remote MCP and Projects objects.
  if (version >= 3 && version <= 5) {
    statements = statements.replace(
      /^(CREATE (?:TABLE|INDEX)) (?!IF NOT EXISTS )/gm,
      "$1 IF NOT EXISTS ",
    );
  }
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

const webAppProjectsSql = numberedMigrationStatements(5).replace(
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
  for (let version = 2; version <= 14; version += 1)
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
  // These migrations rebuild referenced tables or backfill legacy references.
  const requiresForeignKeysDisabled = [2, 3, 6, 7, 23, 36].includes(start);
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
      const reportsViolationCount = version >= 2 && version <= 7;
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
