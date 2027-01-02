import type { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { legacyArtifactRetentionHours } from "./artifact-availability.js";

const canonicalDirectory = new URL(
  "../../../deploy/migrations/",
  import.meta.url,
);
export const latestDatabaseMigration = 74;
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

export function readNumberedMigration(version: number): string {
  const name = numberedSqlFiles[version - 1];
  if (name === undefined)
    throw new Error(`Database migration ${version} is missing`);
  return readFileSync(new URL(name, canonicalDirectory), "utf8");
}

function numberedMigrationStatements(version: number): string {
  const script = readNumberedMigration(version);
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

function numberedColumnDefinition(version: number, table: string): string {
  const column = numberedMigrationStatements(version).match(
    new RegExp(`^ALTER TABLE ${table}\\s+ADD COLUMN ([^;]+);$`, "m"),
  )?.[1];
  if (column === undefined)
    throw new Error(
      `Database migration ${version} is missing the ${table} column`,
    );
  return column.replace(/\r?\n[ \t]*/g, " ");
}

export const oauthAuthorizationSecurityVersionColumnSql =
  numberedColumnDefinition(12, "remote_mcp_authorization_codes");

// Startup historically creates Projects tables before migration 005 and
// includes the output column that standalone databases add in migration 014.
const projectRevisionOutputsColumn = numberedColumnDefinition(
  14,
  "project_revisions",
);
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
  throw new Error(
    "Database migration 5 is missing Projects bootstrap statements",
  );

export const webAppProjectsBootstrapSql = {
  tables: projectTables.join("\n\n"),
  indexes: projectIndexes.join("\n"),
};

// 015 and 016 have a fixed standalone layout. Startup additionally supports
// columns created by bootstrap and version markers restored independently.
function readCompatibilityMigration(version: 15 | 16) {
  const script = numberedMigrationStatements(version);
  const [, additions, backfill, index, marker] =
    script.match(
      /^((?:ALTER TABLE \w+ ADD COLUMN \w+ [^;]+;\s*)+)(UPDATE [^;]+);\s*(?:(CREATE INDEX [^;]+);\s*)?(INSERT INTO schema_migrations[^;]+);\s*$/m,
    ) ?? [];
  if (
    additions === undefined ||
    backfill === undefined ||
    marker === undefined ||
    (version === 16 && index !== undefined)
  )
    throw new Error(`Unexpected SQL layout for database migration ${version}`);
  const [firstColumn, ...otherColumns] = Array.from(
    additions.matchAll(/^ALTER TABLE \w+ ADD COLUMN ((\w+) [^;]+);/gm),
    ([sql, definition, name]) => {
      if (definition === undefined || name === undefined)
        throw new Error(`Invalid column in database migration ${version}`);
      return {
        sql,
        definition: definition.replace(/\r?\n[ \t]+/g, " "),
        name,
      };
    },
  );
  if (
    firstColumn === undefined ||
    otherColumns.length !== (version === 15 ? 2 : 0)
  )
    throw new Error(`Unexpected column count in database migration ${version}`);
  return {
    columns: [firstColumn, ...otherColumns] as const,
    backfill,
    index,
    marker,
  };
}

const sourceUploadMigration = readCompatibilityMigration(15);
if (sourceUploadMigration.index === undefined)
  throw new Error(
    "Database migration 15 is missing the Source upload lease index",
  );
const sourceUploadLeaseIndex = sourceUploadMigration.index.replace(
  /^CREATE INDEX /,
  "CREATE INDEX IF NOT EXISTS ",
);

const apiKeyKindMigration = readCompatibilityMigration(16);
const [apiKeyKindColumn] = apiKeyKindMigration.columns;

export const sourceUploadBootstrapColumnsSql = sourceUploadMigration.columns
  .map(({ definition }) => definition)
  .join(",\n  ");
export const apiKeyKindBootstrapColumnSql = apiKeyKindColumn.definition;

// Development builds reused migration numbers and one went beyond the
// current release. Identify the stored layout before comparing versions.
export function assertCompatibleFontSchema(db: DatabaseSync): void {
  if (
    db
      .prepare(
        `SELECT 1 FROM main.sqlite_schema
         WHERE name IN ('font_pack_evidence','font_catalogue_reviews')
            OR (name='font_debian_releases' AND EXISTS (
              SELECT 1 FROM pragma_table_info('font_debian_releases','main')
              WHERE name IN ('target','released','digest')
            ))
            OR (name='font_registration_evidence' AND NOT EXISTS (
              SELECT 1 FROM pragma_table_info('font_registration_evidence','main')
              WHERE name='record_sha256' AND type='TEXT' AND "notnull"=1
            ))
            OR (name='font_update_operations' AND EXISTS (
              SELECT 1 FROM pragma_table_info('font_update_operations','main')
              WHERE name='pack_files_sha256'
            ))
            OR (name='font_generation_retirements' AND EXISTS (
              SELECT 1 FROM pragma_table_info('font_generation_retirements','main')
              WHERE name='pack_json'
            )) LIMIT 1`,
      )
      .get()
  )
    throw new Error(
      "This database uses an incompatible font format from a development build. " +
        "Keep the database and original files unchanged. In a separate directory, " +
        "restore the database and original files from the same verified v1.12.x backup (schema 063) before upgrading. " +
        "If no such backup exists, keep the services stopped and contact the administrator.",
    );
}

export function assertSupportedDatabaseVersion(db: DatabaseSync): void {
  assertCompatibleFontSchema(db);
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
  applyNumberedMigrations(db, 37, 37);
  applyNumberedMigrations(db, 38, 38);
  applyNumberedMigrations(db, 39, 39);
  applyNumberedMigrations(db, 40, 40);
  applyNumberedMigrations(db, 41, 41);
  applyNumberedMigrations(db, 42, 42);
  applyNumberedMigrations(db, 43, 43);
  applyNumberedMigrations(db, 44, 44);
  applyNumberedMigrations(db, 45, 45);
  applyNumberedMigrations(db, 46, 46);
  applyNumberedMigrations(db, 47, 47);
  applyNumberedMigrations(db, 48, 48);
  applyNumberedMigrations(db, 49, 49);
  for (let version = 50; version <= latestDatabaseMigration; version += 1)
    applyNumberedMigrations(db, version, version);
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
        let statements =
          version === 5
            ? webAppProjectsSql
            : numberedMigrationStatements(version);
        if (version === 41)
          statements = statements.replace(
            "UPDATE jobs SET artifact_retention_hours=24;",
            `UPDATE jobs SET artifact_retention_hours=${legacyArtifactRetentionHours(process.env)};`,
          );
        db.exec(statements);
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
    for (const column of sourceUploadMigration.columns) {
      if (!names.has(column.name)) db.exec(column.sql);
    }
    db.exec(`${sourceUploadMigration.backfill} AND upload_received_bytes=0`);
    db.exec(sourceUploadLeaseIndex);
    if (!applied) db.exec(sourceUploadMigration.marker);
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
    const columns = db.prepare("PRAGMA table_info(api_keys)").all();
    const hadKindColumn = columns.some(
      ({ name }) => name === apiKeyKindColumn.name,
    );
    if (!hadKindColumn) db.exec(apiKeyKindColumn.sql);
    // Prefixes are consulted only once to backfill legacy rows. Runtime
    // authorization uses api_keys.kind.
    if (!applied || !hadKindColumn) db.exec(apiKeyKindMigration.backfill);
    if (!applied) db.exec(apiKeyKindMigration.marker);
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
