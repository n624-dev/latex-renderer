import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { RendererDatabase } from "@latex-renderer/database";
import { afterEach, expect, it } from "vitest";
import { latestDatabaseMigration } from "../packages/database/src/migrations.js";
import { applyMigrationsThrough } from "./fixtures/database-migrations.js";

const roots: string[] = [];
const execFileAsync = promisify(execFile);
const startup = fileURLToPath(
  new URL("./fixtures/database-migration-startup.mjs", import.meta.url),
);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

function legacyDatabase() {
  const root = mkdtempSync(join(tmpdir(), "latex-migration-startup-"));
  roots.push(root);
  const path = join(root, "renderer.sqlite3");
  const database = new RendererDatabase(path);
  try {
    applyMigrationsThrough(database, 1);
    database.raw.exec(`
      UPDATE schema_migrations SET applied_at='original';
      INSERT INTO users(id,access_subject,email,display_name,role,created_by,created_at,updated_at,last_login_at)
        VALUES ('user','subject','owner@example.com','Owner','owner','test','created','updated','last-login');
      INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
        VALUES ('account','user','Legacy','generic','created','updated');
      CREATE TABLE migration_applications (version INTEGER, service TEXT);
    `);
  } finally {
    database.close();
  }
  return { root, path };
}

function startService(root: string, service: string) {
  return execFileAsync(process.execPath, [startup, root, service], {
    timeout: 15_000,
  });
}

const markersSql =
  "SELECT version, applied_at FROM schema_migrations ORDER BY version";
const migratedVersions = Array.from(
  { length: latestDatabaseMigration - 1 },
  (_, index) => index + 2,
);

function expectMigrated(db: DatabaseSync) {
  const markers = db.prepare(markersSql).all();
  expect(markers[0]).toEqual({ version: 1, applied_at: "original" });
  expect(markers.map(({ version }) => version)).toEqual([
    1,
    ...migratedVersions,
  ]);
  expect(db.prepare("PRAGMA integrity_check").all()).toEqual([
    { integrity_check: "ok" },
  ]);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  // The sqlite3 command on supported Debian 12 (3.40) checks these SQL texts.
  // octet_length() needs SQLite 3.43, so no schema object may depend on it.
  expect(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE sql LIKE '%octet_length%'",
      )
      .all(),
  ).toEqual([]);
  expect(
    db
      .prepare(
        `
    SELECT u.id, u.access_subject, u.access_subject_linked_at, u.access_subject_generation, a.id AS account
    FROM users u JOIN service_accounts a ON a.owner_user_id=u.id
  `,
      )
      .all(),
  ).toEqual([
    {
      id: "user",
      access_subject: "subject",
      access_subject_linked_at: "last-login",
      access_subject_generation: 1,
      account: "account",
    },
  ]);
}

it("serializes concurrent service startup and applies each pending version once", async () => {
  const { root, path } = legacyDatabase();
  const results = await Promise.allSettled([
    startService(root, "admin-api"),
    startService(root, "worker"),
  ]);
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
  expect(existsSync(join(root, "worker-observed-lock"))).toBe(true);

  using db = new DatabaseSync(path);
  expectMigrated(db);
  const applications = db
    .prepare(
      "SELECT version, service FROM migration_applications ORDER BY version",
    )
    .all();
  expect(applications.map(({ version }) => version)).toEqual(migratedVersions);
  expect(applications[0]).toEqual({ version: 2, service: "admin-api" });
}, 20_000);

it.skipIf(process.platform === "win32")(
  "recovers after SIGKILL between writing the migration marker and committing",
  async () => {
    const { root, path } = legacyDatabase();
    await expect(startService(root, "interrupted")).rejects.toMatchObject({
      signal: "SIGKILL",
      killed: false,
    });
    expect(existsSync(join(root, "002-before-commit"))).toBe(true);

    {
      using db = new DatabaseSync(path);
      expect(db.prepare(markersSql).all()).toEqual([
        { version: 1, applied_at: "original" },
      ]);
      expect(db.prepare("SELECT * FROM migration_applications").all()).toEqual(
        [],
      );
      expect(
        db
          .prepare("PRAGMA table_info(users)")
          .all()
          .map(({ name }) => name),
      ).not.toContain("access_subject_generation");
      expect(db.prepare("SELECT id, access_subject FROM users").all()).toEqual([
        { id: "user", access_subject: "subject" },
      ]);
      expect(db.prepare("PRAGMA integrity_check").all()).toEqual([
        { integrity_check: "ok" },
      ]);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    }

    await startService(root, "restart");
    using db = new DatabaseSync(path);
    expectMigrated(db);
    expect(
      db
        .prepare(
          "SELECT version, service FROM migration_applications ORDER BY version",
        )
        .all(),
    ).toEqual(
      migratedVersions.map((version) => ({ version, service: "restart" })),
    );
  },
  20_000,
);
