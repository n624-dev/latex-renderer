#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import {
  legacyArtifactRetentionHours,
  RendererDatabase,
} from "../../packages/database/dist/index.js";
import { parseEnvironmentFile } from "../../packages/server-setup-core/src/production-profile.mjs";
import { fontBackupRows } from "./backup-boundary.mjs";

const [sourcePath, rendererEnvironmentFile] = process.argv.slice(2);
if (!sourcePath || !rendererEnvironmentFile)
  throw new Error(
    "usage: preflight-users-migration.mjs DATABASE_PATH RENDERER_ENV_FILE",
  );

const contents = await readFile(rendererEnvironmentFile, "utf8");
parseEnvironmentFile(contents);
const installed = parseEnv(contents);
const retentionHours = legacyArtifactRetentionHours(installed);
process.env.ARTIFACT_RETENTION_HOURS = String(retentionHours);

const work = await mkdtemp(join(tmpdir(), "latex-users-migration-"));
const snapshotPath = join(work, "renderer.sqlite3");
try {
  const source = new DatabaseSync(resolve(sourcePath), { readOnly: true });
  try {
    source.exec("PRAGMA busy_timeout=30000");
    source.prepare("VACUUM INTO ?").run(snapshotPath);
  } finally {
    source.close();
  }

  const migrated = new RendererDatabase(snapshotPath);
  let report;
  try {
    const db = migrated.raw;
    const beforeUsers = usersSnapshot(db);
    const beforeCounts = tableCounts(db);
    const needsRetentionBackfill =
      !beforeCounts.has("schema_migrations") ||
      db.prepare("SELECT 1 FROM schema_migrations WHERE version=41").get() ===
        undefined;
    migrated.migrate();
    const afterUsers = usersSnapshot(db);
    const afterCounts = tableCounts(db);
    for (const table of ["sign_in_requests", "sign_in_limits"])
      if (!afterCounts.has(table)) throw new Error("Missing table " + table);
    if (JSON.stringify(afterUsers) !== JSON.stringify(beforeUsers))
      throw new Error("Existing user identity, role, or status data changed");
    for (const [table, count] of beforeCounts) {
      if (table !== "schema_migrations" && afterCounts.get(table) !== count)
        throw new Error(`Row count changed for ${table}`);
    }
    if (
      needsRetentionBackfill &&
      db
        .prepare(
          "SELECT 1 FROM jobs WHERE artifact_retention_hours IS NOT ? LIMIT 1",
        )
        .get(retentionHours)
    )
      throw new Error(
        "Migration 041 did not backfill the installed retention value",
      );
    assertSchema(db);
    assertNullAndUniqueBehavior(db);
    const targetVersion = Number(
      db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()
        .version,
    );
    report = {
      event: "migration.preflight_completed",
      users: beforeUsers.length,
      tables: beforeCounts.size,
      targetVersion,
      legacyArtifactRetentionHours: retentionHours,
    };
  } finally {
    migrated.close();
  }
  process.stdout.write(`${JSON.stringify(report)}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}

function usersSnapshot(db) {
  return db
    .prepare(
      `SELECT id,access_subject,email,display_name,role,status,security_version,
       created_by,created_at,updated_at,last_login_at FROM users ORDER BY id`,
    )
    .all();
}

function tableCounts(db) {
  const result = new Map();
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  for (const { name } of tables) {
    if (typeof name !== "string" || !/^[a-z_]+$/.test(name))
      throw new Error("Unexpected SQLite table name");
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${name}`).get();
    result.set(name, Number(row.count));
  }
  return result;
}

function assertSchema(db) {
  const subject = db
    .prepare("PRAGMA table_info(users)")
    .all()
    .find(({ name }) => name === "access_subject");
  if (subject?.notnull !== 0)
    throw new Error("access_subject is still NOT NULL");
  const migration = db
    .prepare("SELECT 1 FROM schema_migrations WHERE version=2")
    .get();
  if (migration === undefined) throw new Error("Migration version 2 is absent");
  if (
    db.prepare("SELECT 1 FROM schema_migrations WHERE version=3").get() ===
    undefined
  )
    throw new Error("Migration version 3 is absent");
  if (
    db.prepare("SELECT 1 FROM schema_migrations WHERE version=4").get() ===
    undefined
  )
    throw new Error("Migration version 4 is absent");
  for (const version of [5, 6, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26]) {
    if (
      db
        .prepare("SELECT 1 FROM schema_migrations WHERE version=?")
        .get(version) === undefined
    )
      throw new Error(`Migration version ${version} is absent`);
  }
  for (const table of ["service_accounts", "sources"]) {
    const purpose = db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .find(({ name }) => name === "purpose");
    if (purpose?.notnull !== 1)
      throw new Error(`${table}.purpose is absent or nullable`);
    if (
      db
        .prepare(
          `SELECT 1 FROM ${table} WHERE purpose NOT IN ('user','production-smoke') LIMIT 1`,
        )
        .get()
    )
      throw new Error(`${table}.purpose contains an unknown classification`);
  }
  const outputs = db
    .prepare("PRAGMA table_info(jobs)")
    .all()
    .find(({ name }) => name === "outputs_json");
  if (outputs?.notnull !== 1)
    throw new Error("jobs.outputs_json is absent or nullable");
  for (const table of ["jobs", "project_revisions"]) {
    const engine = db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .find(({ name }) => name === "engine");
    if (engine?.notnull !== 1 || engine.dflt_value !== "'lualatex'")
      throw new Error(`${table}.engine lacks the LuaLaTeX default`);
  }
  if (
    !db
      .prepare("PRAGMA table_info(artifacts)")
      .all()
      .some(({ name }) => name === "storage_generation")
  )
    throw new Error("artifacts.storage_generation is absent");
  for (const [type, name] of [
    ["table", "audit_export_state"],
    ["table", "audit_export_sequence"],
    ["trigger", "audit_export_insert"],
    ["trigger", "audit_export_delete"],
    ["trigger", "audit_export_immutable"],
  ]) {
    if (
      !db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type=? AND name=?")
        .get(type, name)
    )
      throw new Error(`Audit export ${type} ${name} is absent`);
  }
  for (const table of [
    "remote_mcp_clients",
    "remote_mcp_login_continuations",
    "remote_mcp_authorization_codes",
    "remote_mcp_token_families",
    "remote_mcp_tokens",
    "remote_mcp_principals",
    "source_refs",
    "remote_mcp_rate_limits",
  ]) {
    if (
      db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
        .get(table) === undefined
    )
      throw new Error(`Remote MCP table ${table} is absent`);
  }
  if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok")
    throw new Error("SQLite integrity_check failed");
  for (const [type, name] of [
    ["table", "job_output_stages"],
    ["trigger", "output_stages_terminal"],
    ["trigger", "output_stages_recover"],
    ["table", "job_preview_variants"],
    ["table", "project_output_policies"],
    ["table", "job_output_policies"],
    ["table", "output_policy_order"],
    ["table", "project_kept_jobs"],
    ["table", "project_kept_artifacts"],
    ["view", "project_kept_output_matches"],
    ["trigger", "record_project_output_policy"],
    ["trigger", "record_kept_artifacts"],
    ["trigger", "keep_successful_project_outputs"],
  ]) {
    if (
      !db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type=? AND name=?")
        .get(type, name)
    )
      throw new Error(`Output stage ${type} ${name} is absent`);
  }
  db.prepare(`SELECT jobs.history_expired_at,job_preview_requests.lockdown_generation,
    job_preview_variants.lockdown_generation,pdf_inspections.lockdown_generation,
    document_probes.lockdown_generation FROM jobs,job_preview_requests,
    job_preview_variants,pdf_inspections,document_probes LIMIT 0`);
  if (db.prepare("PRAGMA foreign_key_check").all().length !== 0)
    throw new Error("SQLite foreign_key_check failed");
  // Validate the completed schema and references on the migrated copy.
  fontBackupRows(db);
}

function assertNullAndUniqueBehavior(db) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const insert = db.prepare(`INSERT INTO users
      (id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
      VALUES (?,NULL,?,?,'user','active',1,'migration-preflight','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`);
    insert.run(
      "user_preflight_null_1",
      "preflight-null-1@example.invalid",
      "Preflight 1",
    );
    insert.run(
      "user_preflight_null_2",
      "preflight-null-2@example.invalid",
      "Preflight 2",
    );
    const linked = db.prepare(`INSERT INTO users
      (id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
      VALUES (?,'preflight-subject',?,?,'user','active',1,'migration-preflight','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`);
    linked.run(
      "user_preflight_linked_1",
      "preflight-linked-1@example.invalid",
      "Linked 1",
    );
    let duplicateRejected = false;
    try {
      linked.run(
        "user_preflight_linked_2",
        "preflight-linked-2@example.invalid",
        "Linked 2",
      );
    } catch {
      duplicateRejected = true;
    }
    if (!duplicateRejected)
      throw new Error("Duplicate non-NULL subject was accepted");
  } finally {
    db.exec("ROLLBACK");
  }
}
