import { latestDatabaseMigration } from "../packages/database/src/migrations.js";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function fixture(version = 17, rendererEnvironment = "") {
  const root = mkdtempSync(join(tmpdir(), "latex-migration-preflight-test-"));
  roots.push(root);
  const path = join(root, "renderer.sqlite3");
  const environmentPath = join(root, "renderer.env");
  writeFileSync(environmentPath, rendererEnvironment);
  const database = new DatabaseSync(path);
  const directory = join(process.cwd(), "deploy/migrations");
  for (const name of readdirSync(directory)
    .filter((name) => /^\d{3}_.+\.sql$/.test(name))
    .sort()) {
    if (Number(name.slice(0, 3)) > version) continue;
    database.exec(readFileSync(join(directory, name), "utf8"));
  }
  database
    .prepare(
      `INSERT INTO users
    (id,access_subject,email,display_name,role,status,created_by,created_at,updated_at)
    VALUES ('user_preflight_owner',NULL,NULL,'Existing owner','owner','active','test',?,?)`,
    )
    .run("2026-09-01T00:00:00.000Z", "2026-09-01T00:00:00.000Z");
  database
    .prepare(
      `INSERT INTO audit_logs
    (id,actor_type,actor_id,action,target_type,target_id,result,metadata_json,created_at)
    VALUES ('audit_preflight_existing','system','test','test.action','user','user_preflight_owner','success','{}',?)`,
    )
    .run("2026-09-01T00:00:00.000Z");
  database.exec(`
    INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
    VALUES ('sa_preflight','user_preflight_owner','Legacy','generic','date','date');
    INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
    VALUES ('key_preflight','sa_preflight','Legacy','prefix','hash','v1','[]','date','test');
    INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at)
    VALUES ('job_preflight','user_preflight_owner','sa_preflight','key_preflight','succeeded','legacy',1,printf('%064d',0),'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z');
  `);
  database.close();
  return { root, path, environmentPath };
}

function run(
  { path, environmentPath, root }: ReturnType<typeof fixture>,
  nodeArgs: string[] = [],
) {
  return spawnSync(
    process.execPath,
    [
      ...nodeArgs,
      "deploy/scripts/preflight-users-migration.mjs",
      path,
      environmentPath,
    ],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 20_000,
      env: { ...process.env, TMPDIR: root, ARTIFACT_RETENTION_HOURS: "168" },
    },
  );
}

describe("real migration preflight", () => {
  it.each([
    {
      baseline: "v1.12.0 (schema 63)",
      version: 63,
      environment: "",
      hours: 24,
    },
    {
      baseline: "before output retention",
      version: 52,
      environment: "",
      hours: 24,
    },
    { baseline: "schema 17", version: 17, environment: "", hours: 24 },
    { baseline: "v1.8.2 (schema 49)", version: 49, environment: "", hours: 24 },
    {
      baseline: "v1.7.2 (schema 32)",
      version: 32,
      environment: 'ARTIFACT_RETENTION_HOURS="72" # legacy setting\n',
      hours: 72,
    },
  ])(
    "validates a private copy of $baseline using $hours retention hours",
    ({ version, environment, hours }) => {
      const f = fixture(version, environment);
      const before = createHash("sha256")
        .update(readFileSync(f.path))
        .digest("hex");
      const result = run(f);
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        event: "migration.preflight_completed",
        users: 1,
        targetVersion: latestDatabaseMigration,
        legacyArtifactRetentionHours: hours,
      });
      expect(
        createHash("sha256").update(readFileSync(f.path)).digest("hex"),
      ).toBe(before);
      const source = new DatabaseSync(f.path, { readOnly: true });
      try {
        expect(
          source
            .prepare("SELECT MAX(version) AS version FROM schema_migrations")
            .get()?.version,
        ).toBe(version);
        expect(
          source.prepare("SELECT id,role,status FROM users").all(),
        ).toEqual([
          { id: "user_preflight_owner", role: "owner", status: "active" },
        ]);
        expect(
          source.prepare("SELECT COUNT(*) AS count FROM audit_logs").get()
            ?.count,
        ).toBe(1);
      } finally {
        source.close();
      }
      expect(
        readdirSync(f.root).filter((name) =>
          name.startsWith("latex-users-migration-"),
        ),
      ).toEqual([]);
    },
  );

  it("explains how to recover from a development font schema without changing the source", () => {
    const f = fixture(latestDatabaseMigration);
    const db = new DatabaseSync(f.path);
    try {
      db.exec(
        "ALTER TABLE font_registration_evidence DROP COLUMN record_sha256",
      );
    } finally {
      db.close();
    }
    const before = readFileSync(f.path);
    const result = run(f);
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("development build");
    expect(result.stderr).toContain(
      "Keep the database and original files unchanged",
    );
    expect(result.stderr).toContain(
      "same verified v1.12.x backup (schema 063)",
    );
    expect(readFileSync(f.path).equals(before)).toBe(true);
  });

  it("preserves a saved orphan default and rejects a missing retention trigger", () => {
    const f = fixture(52);
    const source = new DatabaseSync(f.path);
    try {
      source.exec(
        "UPDATE system_settings SET updated_by='operator' WHERE key='source_orphan_retention_minutes'",
      );
      const result = run(f);
      expect(result.status, result.stderr).toBe(0);
    } finally {
      source.close();
    }
    const broken = fixture(latestDatabaseMigration);
    const db = new DatabaseSync(broken.path);
    try {
      db.exec("DROP TRIGGER record_kept_artifacts");
    } finally {
      db.close();
    }
    expect(run(broken).stderr).toContain("record_kept_artifacts is absent");
  });

  it.each([
    [
      "DELETE FROM fontsource_continuity",
      "Invalid Fontsource continuity state",
    ],
    ["DROP VIEW font_storage_blobs", "Incomplete font backup schema"],
    [
      "DROP TRIGGER immutable_font_registration_evidence",
      "Incomplete font backup schema",
    ],
  ] as const)(
    "rejects font damage despite a complete ledger (%s)",
    (sql, error) => {
      const f = fixture(latestDatabaseMigration);
      const db = new DatabaseSync(f.path);
      try {
        db.exec(sql);
      } finally {
        db.close();
      }
      const result = run(f);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(error);
    },
  );

  it("rejects incomplete preview fencing even with current migration markers", () => {
    const f = fixture(latestDatabaseMigration);
    const db = new DatabaseSync(f.path);
    try {
      db.exec(
        "ALTER TABLE job_preview_variants DROP COLUMN lockdown_generation",
      );
    } finally {
      db.close();
    }
    expect(run(f).stderr).toContain("lockdown_generation");
  });

  it("includes a Job committed just before the snapshot in the baseline counts", () => {
    const f = fixture(32);
    // Commit at the snapshot boundary without depending on process scheduling.
    const preload = `
      import { DatabaseSync } from "node:sqlite";
      const prepare = DatabaseSync.prototype.prepare;
      DatabaseSync.prototype.prepare = function (sql) {
        if (sql === "VACUUM INTO ?") {
          const writer = new DatabaseSync(process.argv[2]);
          try {
            writer.exec(\`INSERT INTO jobs
              (id,user_id,service_account_id,api_key_id,status,renderer_version,
               source_size,source_sha256,created_at,updated_at)
              SELECT 'job_concurrent',user_id,service_account_id,api_key_id,status,
                     renderer_version,source_size,source_sha256,created_at,updated_at
              FROM jobs WHERE id='job_preflight'\`);
          } finally {
            writer.close();
          }
        }
        return prepare.call(this, sql);
      };
    `;
    const result = run(f, [
      "--import",
      `data:text/javascript,${encodeURIComponent(preload)}`,
    ]);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("migration.preflight_completed");
    const source = new DatabaseSync(f.path, { readOnly: true });
    try {
      expect(source.prepare("SELECT id FROM jobs ORDER BY id").all()).toEqual([
        { id: "job_concurrent" },
        { id: "job_preflight" },
      ]);
    } finally {
      source.close();
    }
  });

  it("fails when the installed renderer environment file cannot be read", () => {
    const f = fixture();
    rmSync(f.environmentPath);
    const result = run(f);
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/ENOENT.*renderer\.env/);
    expect(result.stdout).toBe("");
  });

  it.each([
    {
      environment: "ARTIFACT_RETENTION_HOURS\n",
      error: /renderer\.env line 1 is not a strict KEY=value entry/,
    },
    {
      environment: "ARTIFACT_RETENTION_HOURS=24\nARTIFACT_RETENTION_HOURS=72\n",
      error: /renderer\.env contains duplicate ARTIFACT_RETENTION_HOURS/,
    },
  ])(
    "rejects malformed renderer.env before opening the database ($error)",
    ({ environment, error }) => {
      const f = fixture(32, environment);
      const result = run({ ...f, path: join(f.root, "missing.sqlite3") });
      expect(result.error).toBeUndefined();
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(error);
      expect(result.stdout).toBe("");
    },
  );

  it("rejects broken source references and removes the failed private migration copy", () => {
    const f = fixture();
    const source = new DatabaseSync(f.path);
    try {
      source.exec("PRAGMA foreign_keys=OFF");
      source
        .prepare(
          `INSERT INTO sources
        (id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
        VALUES (?,?,0,?,?,'ready',?,?,?)`,
        )
        .run(
          `source_${"a".repeat(32)}`,
          "user_missing",
          "0".repeat(64),
          `sources/source_${"a".repeat(32)}/source.zip`,
          "2026-09-01T00:00:00.000Z",
          "2026-09-01T00:00:00.000Z",
          "2099-01-01T00:00:00.000Z",
        );
    } finally {
      source.close();
    }
    const result = run(f);
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("migration.preflight_completed");
    expect(result.stderr).toMatch(/foreign.key/i);
    expect(
      readdirSync(f.root).filter((name) =>
        name.startsWith("latex-users-migration-"),
      ),
    ).toEqual([]);
  });
});
