import {
  apiKeyKindBootstrapColumnSql,
  oauthAuthorizationSecurityVersionColumnSql,
  readNumberedMigration,
  sourceUploadBootstrapColumnsSql,
  webAppProjectsBootstrapSql,
} from "./migrations.js";

const initial = readNumberedMigration(1);
const usersMigration = readNumberedMigration(2);
const sourcesMigration = readNumberedMigration(3);
const remoteMcpMigration = readNumberedMigration(4);

function bootstrapStatements(script: string, pattern: RegExp): string[] {
  const statements = script.match(pattern);
  if (statements === null)
    throw new Error("Missing bootstrap statements matching " + pattern.source);
  return statements;
}

function bootstrapCreates(
  script: string,
  kind: "TABLE" | "INDEX" | "UNIQUE INDEX",
): string[] {
  return bootstrapStatements(
    script,
    new RegExp("^CREATE " + kind + " [^;]+;", "gm"),
  ).map((statement) =>
    statement
      .replaceAll("\r\n", "\n")
      .replace(
        /^(CREATE (?:TABLE|(?:UNIQUE )?INDEX)) (?!IF NOT EXISTS )/,
        "$1 IF NOT EXISTS ",
      ),
  );
}

function formatColumnList(sql: string): string {
  return sql.replace(/\([^)]+\)/, (list) => list.replaceAll(",", ", "));
}

// The compact 001 file is published history. Reproduce the old startup
// formatting because SQLite stores CREATE statement text in sqlite_master.
function formatInitialTable(statement: string): string {
  const opening = statement.indexOf("(");
  const body = statement.slice(opening + 1, -2);
  const definitions: string[] = [];
  let depth = 0;
  let start = 0;
  for (const { 0: token, index } of body.matchAll(/'(?:''|[^'])*'|[(),]/g)) {
    if (token === "(") depth += 1;
    if (token === ")") depth -= 1;
    if (token === "," && depth === 0) {
      definitions.push(body.slice(start, index));
      start = index + 1;
    }
  }
  definitions.push(body.slice(start));

  const columns = definitions.map((definition) =>
    definition
      .replace(/^(?:PRIMARY KEY|UNIQUE)\([^)]+\)$/, formatColumnList)
      .replace(/'(?:''|[^'])*'|>=?(?=\d)/g, (token) =>
        token.startsWith("'") ? token : " " + token + " ",
      ),
  );
  return (
    statement.slice(0, opening) + " (\n  " + columns.join(",\n  ") + "\n);"
  );
}

function insertColumnAfter(
  sql: string,
  column: string,
  definition: string,
): string {
  return sql.replace(
    new RegExp("^ {2}" + column + " [^\\n]+,$", "m"),
    (line) => line + "\n  " + definition + ",",
  );
}

// Use the v2 layout for newly created users. IF NOT EXISTS keeps existing
// users tables in place until the numbered migration rebuilds them.
const usersTable = bootstrapCreates(usersMigration, "TABLE")
  .join("\n\n")
  .replace(
    "CREATE TABLE IF NOT EXISTS users_v2 (",
    "CREATE TABLE IF NOT EXISTS users (",
  );
const usersSubjectIndex = bootstrapCreates(usersMigration, "UNIQUE INDEX")
  .join("\n")
  .replace(/\n +ON /, " ON ");

const [sourcesTable, sourceNoncesTable] = bootstrapCreates(
  sourcesMigration,
  "TABLE",
);
if (sourcesTable === undefined || sourceNoncesTable === undefined)
  throw new Error("Missing Sources bootstrap tables in migration 003");
const sourcesWithUploadColumns = sourcesTable.replace(
  /\n\);$/,
  ",\n  " + sourceUploadBootstrapColumnsSql + "\n);",
);

const remoteMcpTables = bootstrapCreates(remoteMcpMigration, "TABLE").map(
  (statement) =>
    statement.startsWith(
      "CREATE TABLE IF NOT EXISTS remote_mcp_authorization_codes ",
    )
      ? insertColumnAfter(
          statement,
          "user_id",
          oauthAuthorizationSecurityVersionColumnSql,
        )
      : statement.replace(/^ {2}PRIMARY KEY\([^)]+\)$/m, formatColumnList),
);

const initialTables = bootstrapCreates(initial, "TABLE").flatMap(
  (statement) => {
    if (statement.startsWith("CREATE TABLE IF NOT EXISTS users("))
      return [usersTable];
    const formatted = formatInitialTable(statement);
    if (statement.startsWith("CREATE TABLE IF NOT EXISTS api_keys("))
      return [
        insertColumnAfter(formatted, "prefix", apiKeyKindBootstrapColumnSql),
      ];
    if (statement.startsWith("CREATE TABLE IF NOT EXISTS jobs("))
      return [sourcesWithUploadColumns, formatted];
    if (statement.startsWith("CREATE TABLE IF NOT EXISTS used_nonces("))
      return [formatted, sourceNoncesTable];
    return [formatted];
  },
);

const sourceIndexes = bootstrapCreates(sourcesMigration, "INDEX").map(
  formatColumnList,
);

const initialIndexes = bootstrapCreates(initial, "INDEX").flatMap(
  (statement) => {
    const formatted = formatColumnList(statement);
    if (
      statement.startsWith("CREATE INDEX IF NOT EXISTS idx_jobs_status_lease ")
    )
      return [formatted, usersSubjectIndex];
    if (statement.startsWith("CREATE INDEX IF NOT EXISTS idx_jobs_sa_status "))
      return [
        formatted,
        ...sourceIndexes.filter((sql) =>
          sql.startsWith("CREATE INDEX IF NOT EXISTS idx_sources_"),
        ),
      ];
    if (statement.startsWith("CREATE INDEX IF NOT EXISTS idx_nonces_expiry "))
      return [
        formatted,
        ...sourceIndexes.filter((sql) =>
          sql.startsWith("CREATE INDEX IF NOT EXISTS idx_source_nonces_"),
        ),
      ];
    return [formatted];
  },
);

// Startup preserves its connection settings and idempotent seeds from 001.
// The standalone BEGIN IMMEDIATE and COMMIT are left to the numbered SQL path.
const pragmas = bootstrapStatements(initial, /^PRAGMA [^;]+;/gm);
const seeds = bootstrapStatements(initial, /^INSERT OR IGNORE [^;]+;/gm);
const tables = [
  ...initialTables,
  ...remoteMcpTables,
  webAppProjectsBootstrapSql.tables,
];
const indexes = [
  ...initialIndexes,
  ...bootstrapCreates(remoteMcpMigration, "INDEX"),
  webAppProjectsBootstrapSql.indexes,
];

export const schemaSql =
  "\n" +
  [
    pragmas.join("\n"),
    tables.join("\n\n"),
    indexes.join("\n"),
    seeds.join("\n"),
  ].join("\n\n") +
  "\n";
