import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { RendererDatabase } from "../packages/database/src/index.js";

const numbered = readFileSync(
  "deploy/migrations/049_strip_nul_names.sql",
  "utf8",
);
const timestamp = "2026-01-01T00:00:00.000Z";
const long = "x".repeat(300);

// Rows that an earlier release could store: SQLite's length() stops at the
// first NUL, so these values passed the column CHECKs.
function seedEarlierRows(db: RendererDatabase) {
  const raw = db.raw;
  raw.exec("PRAGMA foreign_keys=OFF");
  raw
    .prepare(
      `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
       VALUES ('user_nul',NULL,NULL,?,'user','active',1,'test',?,?)`,
    )
    .run(`Ada\u0000${long}`, timestamp, timestamp);
  raw
    .prepare(
      `INSERT INTO projects(id,owner_user_id,display_name,created_at,updated_at)
       VALUES ('project_nul','user_nul',?,?,?)`,
    )
    .run("Pro\u0000ject", timestamp, timestamp);
  raw
    .prepare(
      `INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,outputs_json,created_at)
       VALUES ('revision_nul','project_nul','source_nul',1,?,?,'main.tex','["pdf"]',?)`,
    )
    .run("Rev\u0000ision", `a\u0000${long}.zip`, timestamp);
  const account = raw.prepare(
    `INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
     VALUES (?,'user_nul',?,'generic',?,?)`,
  );
  account.run("sa_clean", `Bot\u0000${long}`, timestamp, timestamp);
  // Cleaning either of these would duplicate a name of the same owner.
  account.run("sa_taken", "Taken", timestamp, timestamp);
  account.run("sa_collides", "Tak\u0000en", timestamp, timestamp);
  account.run("sa_pair_a", "Pa\u0000ir", timestamp, timestamp);
  account.run("sa_pair_b", "Pai\u0000r", timestamp, timestamp);
  raw
    .prepare(
      `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
       VALUES ('key_nul','sa_clean',?,'prefix_nul','hash','pepper','[]',?,'test')`,
    )
    .run(`Ke\u0000y${long}`, timestamp);
  raw.exec("PRAGMA foreign_keys=ON");
}

describe("migration 49 removes NUL from stored names", () => {
  it.each(["application", "numbered"])(
    "cleans rows restored from an earlier backup during %s migration",
    (mode) => {
      const db = new RendererDatabase(":memory:");
      try {
        db.migrate();
        // A database from an earlier release has not recorded version 49.
        db.raw.exec("DELETE FROM schema_migrations WHERE version=49");
        seedEarlierRows(db);
        if (mode === "numbered") db.raw.exec(numbered);
        db.migrate();
        const hasNul = (sql: string) =>
          (db.raw.prepare(sql).get() as { count: number }).count;
        expect(
          hasNul(
            "SELECT COUNT(*) AS count FROM users WHERE instr(CAST(display_name AS BLOB),x'00')>0",
          ),
        ).toBe(0);
        expect(db.users.get("user_nul")?.display_name).toBe(
          `Ada${long}`.slice(0, 200),
        );
        expect(
          db.projects.getOwned("project_nul", "user_nul")?.display_name,
        ).toBe("Project");
        const revision = db.raw
          .prepare(
            "SELECT display_name,original_filename FROM project_revisions WHERE id='revision_nul'",
          )
          .get() as { display_name: string; original_filename: string };
        expect(revision).toEqual({
          display_name: "Revision",
          original_filename: `a${long}.zip`.slice(0, 240),
        });
        // A copied revision name (as in a Remote MCP file edit) is accepted.
        // The fixture has no Source row, so only name validation is checked.
        db.raw.exec("PRAGMA foreign_keys=OFF");
        expect(() =>
          db.projects.insertRevision({
            id: "revision_copy",
            projectId: "project_nul",
            sourceId: "source_nul",
            displayName: revision.display_name,
            originalFilename: revision.original_filename,
            entrypoint: "main.tex",
            // Distinct settings; only the copied names matter here.
            outputs: ["pdf", "svg"],
            timestamp,
          }),
        ).not.toThrow();
        db.raw.exec("PRAGMA foreign_keys=ON");
        const accounts = Object.fromEntries(
          (
            db.raw
              .prepare(
                "SELECT id,name FROM service_accounts WHERE id LIKE 'sa_%'",
              )
              .all() as { id: string; name: string }[]
          ).map(({ id, name }) => [id, name]),
        );
        expect(accounts).toEqual({
          sa_clean: `Bot${long}`.slice(0, 100),
          sa_taken: "Taken",
          sa_collides: "Tak\u0000en",
          sa_pair_a: "Pa\u0000ir",
          sa_pair_b: "Pai\u0000r",
        });
        expect(
          db.raw.prepare("SELECT name FROM api_keys WHERE id='key_nul'").get(),
        ).toEqual({ name: `Key${long}`.slice(0, 100) });
        expect(
          db.raw
            .prepare("SELECT version FROM schema_migrations WHERE version=49")
            .get(),
        ).toEqual({ version: 49 });
        expect(db.raw.prepare("PRAGMA integrity_check").get()).toMatchObject({
          integrity_check: "ok",
        });
      } finally {
        db.close();
      }
    },
  );

  it("leaves a database that is not UTF-8 unchanged", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`PRAGMA encoding='UTF-16le';
        CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT);
        CREATE TABLE users(id TEXT PRIMARY KEY,display_name TEXT);
        CREATE TABLE projects(id TEXT PRIMARY KEY,display_name TEXT);
        CREATE TABLE project_revisions(id TEXT PRIMARY KEY,display_name TEXT,original_filename TEXT);
        CREATE TABLE api_keys(id TEXT PRIMARY KEY,name TEXT);
        CREATE TABLE service_accounts(id TEXT PRIMARY KEY,owner_user_id TEXT,name TEXT);`);
      db.prepare("INSERT INTO users VALUES ('user_1',?)").run(
        "Ada\u0000Lovelace",
      );
      db.prepare("INSERT INTO projects VALUES ('project_1','Paper')").run();
      db.prepare(
        "INSERT INTO project_revisions VALUES ('revision_1','First','a.zip')",
      ).run();
      db.prepare("INSERT INTO api_keys VALUES ('key_1','Laptop')").run();
      db.prepare(
        "INSERT INTO service_accounts VALUES ('sa_1','user_1','Bot')",
      ).run();
      db.exec(numbered);
      expect(db.prepare("SELECT display_name FROM users").get()).toEqual({
        display_name: "Ada\u0000Lovelace",
      });
      expect(db.prepare("SELECT display_name FROM projects").get()).toEqual({
        display_name: "Paper",
      });
      expect(
        db
          .prepare(
            "SELECT display_name,original_filename FROM project_revisions",
          )
          .get(),
      ).toEqual({
        display_name: "First",
        original_filename: "a.zip",
      });
      expect(db.prepare("SELECT name FROM api_keys").get()).toEqual({
        name: "Laptop",
      });
      expect(db.prepare("SELECT name FROM service_accounts").get()).toEqual({
        name: "Bot",
      });
    } finally {
      db.close();
    }
  });
});
