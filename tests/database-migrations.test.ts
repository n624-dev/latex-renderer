import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RendererDatabase,
  retentionFor,
  registerReadyRender,
} from "../packages/database/src/index.js";
import {
  applyDatabaseMigrations,
  latestDatabaseMigration,
} from "../packages/database/src/migrations.js";
import { schemaSql } from "../packages/database/src/schema.js";

const roots: string[] = [];
const migrationsDirectory = new URL("../deploy/migrations/", import.meta.url);
const numberedSql = readdirSync(migrationsDirectory)
  .filter((name) => /^\d{3}_.+\.sql$/.test(name))
  .sort()
  .map((name) => readFileSync(new URL(name, migrationsDirectory), "utf8"));
const initialSql = migrationSql(1);
const deploymentMigration = migrationSql(2);
const sourcesMigration = migrationSql(3);
const remoteMcpMigration = migrationSql(4);
const webAppMigration = migrationSql(5);
const svgOutputsMigration = migrationSql(6);
const browserAuthMigration = migrationSql(7);
const workerLeaseFencingMigration = migrationSql(8);
const cleanupStateMigration = migrationSql(9);
const admissionReservationsMigration = migrationSql(10);
const uploadClaimLeasesMigration = migrationSql(11);
const projectRevisionOutputsMigration = migrationSql(14);
const sourceUploadConcurrencyMigration = migrationSql(15);
const apiKeyKindMigration = migrationSql(16);

function seedPreRetentionJob(db: DatabaseSync) {
  for (const sql of numberedSql.slice(0, 40)) db.exec(sql);
  seedLegacyUsers(db);
  db.exec(`INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
    VALUES ('sa_legacy','user_owner','Legacy','generic','date','date');
    INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
      VALUES ('key_legacy','sa_legacy','Legacy','prefix','hash','v1','[]','date','test');
    INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at)
      VALUES ('job_legacy','user_owner','sa_legacy','key_legacy','succeeded','legacy',1,printf('%064d',0),'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
    INSERT INTO artifacts(id,job_id,type,relative_path,size,sha256,created_at)
      VALUES ('artifact_legacy','job_legacy','pdf','result.pdf',1,'hash','date');`);
}

it("preserves installed deadlines and does not infer historical policy from new settings", () => {
  const db = new RendererDatabase(":memory:");
  try {
    seedPreRetentionJob(db.raw);
    for (const sql of numberedSql.slice(
      40,
      numberedSql.findIndex((sql) =>
        sql.includes("ADD COLUMN artifact_origin"),
      ),
    ))
      db.raw.exec(sql);
    db.settings.upsert(
      "source_history_retention_days",
      90,
      "admin",
      "2026-01-01T00:00:00Z",
    );
    db.raw.exec(
      "UPDATE jobs SET artifact_retention_hours=72 WHERE id='job_legacy'",
    );
    db.migrate();
    const row = db.jobs.get("job_legacy");
    if (!row) throw new Error("Missing installed job");
    expect(db.settings.value("source_history_retention_days", 30)).toBe(90);
    expect(
      retentionFor(db, { kind: "job", row, stages: undefined, hours: 24 }),
    ).toEqual({
      state: "timed",
      origin: "unknown",
      reasons: ["unknown"],
      deadline: "2026-01-04T00:00:00.000Z",
    });
  } finally {
    db.close();
  }
});

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

it("preserves established one-off origins and marks ambiguous pre-040 Sources for legacy reuse", () => {
  const db = new RendererDatabase(":memory:");
  try {
    for (const sql of numberedSql.slice(0, 39)) db.raw.exec(sql);
    const timestamp = "2026-01-01T00:00:00.000Z";
    const user = "old-source-owner";
    db.users.insertInvitation({
      id: user,
      displayName: user,
      role: "user",
      createdBy: "fixture",
      timestamp,
    });
    const insert = db.raw.prepare(
      `INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
       VALUES (?,?,?,?,?,'ready',?,?,?)`,
    );
    insert.run(
      "source_uploaded",
      user,
      1,
      "a".repeat(64),
      "sources/source_uploaded/source.zip",
      timestamp,
      timestamp,
      timestamp,
    );
    insert.run(
      "source_legacy",
      user,
      1,
      "b".repeat(64),
      "jobs/job_legacy/input/source.zip",
      timestamp,
      timestamp,
      timestamp,
    );
    insert.run(
      "source_unknown",
      user,
      1,
      "c".repeat(64),
      "sources/source_unknown/source.zip",
      timestamp,
      timestamp,
      timestamp,
    );
    db.audit({
      actorType: "user",
      actorId: user,
      action: "source.reserved",
      targetType: "source",
      targetId: "source_uploaded",
      result: "success",
    });
    db.raw.exec(migrationSql(40));
    const afterUpgrade = db.raw
      .prepare(
        "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', applied_at, '+1 second') AS time FROM schema_migrations WHERE version=40",
      )
      .get() as { time: string };
    insert.run(
      "source_project",
      user,
      1,
      "d".repeat(64),
      "sources/source_project/source.zip",
      afterUpgrade.time,
      afterUpgrade.time,
      "2099-01-01T00:00:00.000Z",
    );
    db.migrate();
    for (const id of ["source_uploaded", "source_legacy"])
      expect(db.sources.get(id)).toMatchObject({
        one_off_download: 1,
        legacy_origin_unknown: 0,
      });
    expect(db.sources.get("source_unknown")).toMatchObject({
      one_off_download: 0,
      legacy_origin_unknown: 1,
    });
    expect(db.sources.get("source_project")).toMatchObject({
      one_off_download: 0,
      legacy_origin_unknown: 0,
    });
    expect(
      db.sources.findReady(user, "d".repeat(64), 1, afterUpgrade.time, {
        oneOffDownload: true,
        allowUnknownLegacyOrigin: true,
      }),
    ).toBeUndefined();
  } finally {
    db.close();
  }
});

describe("migration 042 timestamp cutoff", () => {
  const cutoff = "2026-01-02T00:00:00.000Z";
  const expiresAt = "2026-01-03T00:00:00.000Z";
  const id = "source_ambiguous";
  const sha256 = "a".repeat(64);

  function seedSource(db: RendererDatabase, createdAt: string) {
    db.raw
      .prepare(
        `INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
       VALUES (?,'user_owner',1,?,?,'ready',?,?,?)`,
      )
      .run(
        id,
        sha256,
        `sources/${id}/source.zip`,
        createdAt,
        createdAt,
        expiresAt,
      );
  }

  function recordCutoff(db: RendererDatabase) {
    db.raw
      .prepare("UPDATE schema_migrations SET applied_at=? WHERE version=40")
      .run(cutoff);
  }

  function expectReuseBoundary(db: RendererDatabase, unknownOrigin: 0 | 1) {
    expect(db.sources.get(id)).toMatchObject({
      one_off_download: 0,
      legacy_origin_unknown: unknownOrigin,
    });
    const options = { oneOffDownload: true, allowUnknownLegacyOrigin: true };
    expect(
      db.sources.findReady("user_owner", sha256, 1, cutoff, options)?.id,
    ).toBe(unknownOrigin === 1 ? id : undefined);
    expect(
      db.sources.findReady("user_disabled", sha256, 1, cutoff, options),
    ).toBeUndefined();
    expect(
      db.sources.findReady("user_owner", sha256, 1, cutoff, {
        oneOffDownload: true,
      }),
    ).toBeUndefined();
  }

  it.each([
    ["allows reuse at an equal timestamp", cutoff, 1],
    [
      "leaves a pre-040 Source stamped by a fast clock outside the cutoff",
      "2026-01-02T00:00:01.000Z",
      0,
    ],
  ] as const)("%s", (_description, createdAt, unknownOrigin) => {
    const db = new RendererDatabase(":memory:");
    try {
      for (const sql of numberedSql.slice(0, 39)) db.raw.exec(sql);
      seedLegacyUsers(db.raw);
      seedSource(db, createdAt);
      db.raw.exec(migrationSql(40));
      recordCutoff(db);
      db.migrate();
      expectReuseBoundary(db, unknownOrigin);
    } finally {
      db.close();
    }
  });

  it.each([40, 41])(
    "limits reuse after restoring schema %i and rolling back the clock",
    (version) => {
      const root = mkdtempSync(join(tmpdir(), "source-origin-restore-"));
      roots.push(root);
      const snapshot = join(root, "snapshot.sqlite3");
      const original = new RendererDatabase(":memory:");
      try {
        for (const sql of numberedSql.slice(0, version)) original.raw.exec(sql);
        seedLegacyUsers(original.raw);
        recordCutoff(original);
        original.raw.prepare("VACUUM INTO ?").run(snapshot);
      } finally {
        original.close();
      }

      const restored = new RendererDatabase(snapshot);
      try {
        // A Project Source created after restore can bear a timestamp from before 040.
        const timestamp = "2026-01-01T23:59:59.000Z";
        seedSource(restored, timestamp);
        restored.projects.insert({
          id: "project",
          ownerUserId: "user_owner",
          displayName: "Project",
          timestamp,
        });
        restored.raw
          .prepare(
            `INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at)
         VALUES ('revision','project',?,1,'Revision','source.zip','main.tex',?)`,
          )
          .run(id, timestamp);
        restored.migrate();
        expectReuseBoundary(restored, 1);
      } finally {
        restored.close();
      }
    },
  );
});

it.each([42, 43])(
  "upgrades schema %s without changing Source reuse or Job retention",
  (previous) => {
    const db = new RendererDatabase(":memory:");
    try {
      seedPreRetentionJob(db.raw);
      db.raw.exec(migrationSql(41));
      const timestamp = "2026-01-01T00:00:00.000Z";
      const expiresAt = "2026-01-02T00:00:00.000Z";
      const sha256 = "a".repeat(64);
      db.raw
        .prepare(
          `INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
       VALUES ('source_legacy','user_owner',1,?,'sources/source_legacy/source.zip','ready',?,?,?)`,
        )
        .run(sha256, timestamp, timestamp, expiresAt);
      db.raw
        .prepare("UPDATE schema_migrations SET applied_at=? WHERE version=40")
        .run(timestamp);
      db.projects.insert({
        id: "project_legacy",
        ownerUserId: "user_owner",
        displayName: "Project",
        timestamp,
      });
      db.raw.exec(migrationSql(42));
      if (previous === 43) db.raw.exec(migrationSql(43));
      const prior = db.raw
        .prepare("SELECT * FROM schema_migrations ORDER BY version")
        .all();
      expect(prior.at(-1)).toMatchObject({ version: previous });

      db.migrate();
      const versions = db.raw
        .prepare("SELECT * FROM schema_migrations ORDER BY version")
        .all();
      expect(versions.slice(0, prior.length)).toEqual(prior);
      expect(
        versions.slice(prior.length).map(({ version }) => version),
      ).toEqual(
        Array.from(
          { length: latestDatabaseMigration - previous },
          (_, index) => previous + index + 1,
        ),
      );
      expect(
        db.raw
          .prepare(
            "SELECT final_selection_revision FROM projects WHERE id='project_legacy'",
          )
          .get(),
      ).toEqual({ final_selection_revision: null });
      expect(
        db.raw.prepare("SELECT project_id FROM project_final_versions").all(),
      ).toEqual([]);
      expect(
        db.raw
          .prepare("SELECT project_id FROM project_final_version_artifacts")
          .all(),
      ).toEqual([]);
      expect(db.jobs.get("job_legacy")?.artifact_retention_hours).toBe(24);
      expect(
        db.raw
          .prepare(
            `SELECT log_retention_hours,draft_retention_policy_revision
      FROM jobs WHERE id='job_legacy'`,
          )
          .get(),
      ).toEqual({
        log_retention_hours: null,
        draft_retention_policy_revision: 0,
      });
      expect(
        db.sources.findReady("user_owner", sha256, 1, timestamp, {
          oneOffDownload: true,
          allowUnknownLegacyOrigin: true,
        }),
      ).toMatchObject({ one_off_download: 0, legacy_origin_unknown: 1 });
      const expiry = Date.parse(expiresAt);
      expect(
        db.artifacts.listDownloadable("job_legacy", { now: expiry - 1 }),
      ).toHaveLength(1);
      expect(
        db.artifacts.listDownloadable("job_legacy", { now: expiry }),
      ).toEqual([]);
      expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
    }
  },
);

it("admits a render at quota immediately after upgrading a v1.7.2 Draft with oversized source-map paths", () => {
  const db = new RendererDatabase(":memory:");
  try {
    for (const sql of numberedSql.slice(0, 32)) db.raw.exec(sql);
    seedLegacyUsers(db.raw);
    const userId = "user_owner";
    const actor = { userId, type: "user", id: userId };
    const principal = db.webPrincipals.ensure(userId);
    const timestamp = "2026-01-01T00:00:00.000Z";
    const sha256 = "a".repeat(64);
    const sourceId = "source_legacy";
    const sourceBytes = 1024;
    const outputBytes = 128;
    const maxOutputBytes = 512;
    const retainedPaths = JSON.stringify(["main.tex"]);
    const oversizedPaths = JSON.stringify(
      Array.from(
        { length: 120 },
        (_, index) => `${index}/${"章".repeat(60)}/${"表".repeat(60)}.tex`,
      ),
    );
    expect(Buffer.byteLength(oversizedPaths)).toBeGreaterThan(32 * 1024);
    const projectId = "project_legacy";
    db.projects.insert({
      id: projectId,
      ownerUserId: userId,
      displayName: "Legacy",
      timestamp,
    });
    db.raw
      .prepare(
        `INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,
        updated_at,expires_at,uploaded_at,paths_json)
       VALUES (?,?,?,?,?,'ready',?,?,?,?,?)`,
      )
      .run(
        sourceId,
        userId,
        sourceBytes,
        sha256,
        `sources/${sourceId}/source.zip`,
        timestamp,
        timestamp,
        "2026-01-02T00:00:00.000Z",
        timestamp,
        retainedPaths,
      );

    for (const [version, paths] of [retainedPaths, oversizedPaths].entries()) {
      const jobId = `draft_${version}`;
      const artifactId = `pdf_${version}`;
      db.raw
        .prepare(
          `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,
          source_size,source_sha256,created_at,updated_at,completed_at,output_size)
         VALUES (?,?,?,?,'succeeded','v1.7.2',0,?,?,?,?,?)`,
        )
        .run(
          jobId,
          userId,
          principal.service_account_id,
          principal.api_key_id,
          sha256,
          timestamp,
          timestamp,
          timestamp,
          outputBytes,
        );
      db.raw
        .prepare(
          "INSERT INTO job_draft_inputs(job_id,project_id,draft_version) VALUES (?,?,?)",
        )
        .run(jobId, projectId, version + 1);
      db.raw
        .prepare(
          `INSERT INTO artifacts(id,job_id,type,relative_path,size,sha256,created_at)
         VALUES (?,?,'pdf','result.pdf',?,?,?)`,
        )
        .run(artifactId, jobId, outputBytes, sha256, timestamp);
      db.raw
        .prepare(
          "INSERT INTO pdf_source_maps(artifact_id,sha256,size,paths_json) VALUES (?,?,1,?)",
        )
        .run(artifactId, sha256, paths);
    }

    db.migrate();
    const maxUserStorageBytes =
      sourceBytes +
      2 * outputBytes +
      Buffer.byteLength(retainedPaths) +
      maxOutputBytes;
    db.transaction(() =>
      registerReadyRender(
        db,
        {
          rendererVersion: "test",
          maxQueueLength: 20,
          maxUserStorageBytes,
          maxOutputBytes,
        },
        {
          id: "job_after_upgrade",
          userId,
          serviceAccountId: principal.service_account_id,
          apiKeyId: principal.api_key_id,
          sourceId,
          outputs: ["pdf"],
          engine: "lualatex",
          timestamp,
          actor,
          action: "render.created",
          entrypoint: "main.tex",
        },
      ),
    );
    expect(db.jobs.get("job_after_upgrade")).toMatchObject({
      status: "queued",
    });
    expect(db.jobs.storageUsageForUser(userId)).toBe(maxUserStorageBytes);
    expect(
      db.raw
        .prepare(
          "SELECT artifact_id,sha256,size,paths_json FROM pdf_source_maps ORDER BY artifact_id",
        )
        .all(),
    ).toEqual([
      { artifact_id: "pdf_0", sha256, size: 1, paths_json: retainedPaths },
      { artifact_id: "pdf_1", sha256, size: 1, paths_json: null },
    ]);
  } finally {
    db.close();
  }
});

describe("database migration 002", () => {
  it("preserves legacy users and dependent rows through the runtime migration", () => {
    const { path, db: legacy } = legacyDatabase();
    seedLegacyUsers(legacy);
    legacy
      .prepare(
        `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at)
         VALUES ('sa_legacy','user_owner','Legacy','generic','active',1,?,?)`,
      )
      .run("2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
    legacy.close();

    const migrated = new RendererDatabase(path);
    migrated.migrate();

    expect(migrated.users.get("user_owner")).toMatchObject({
      access_subject: "subject-owner",
      access_subject_linked_at: "2026-01-01T00:00:00Z",
      access_subject_generation: 1,
      role: "owner",
      status: "active",
    });
    expect(migrated.users.get("user_disabled")).toMatchObject({
      access_subject: "subject-disabled",
      access_subject_linked_at: "2026-01-05T00:00:00Z",
      access_subject_generation: 1,
      role: "admin",
      status: "disabled",
    });
    expect(
      migrated.raw
        .prepare(
          "SELECT owner_user_id FROM service_accounts WHERE id='sa_legacy'",
        )
        .get(),
    ).toEqual({ owner_user_id: "user_owner" });
    expect(migrated.raw.prepare("PRAGMA foreign_key_check").all()).toHaveLength(
      0,
    );
    expect(
      migrated.raw
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual(
      Array.from({ length: latestDatabaseMigration }, (_, index) => ({
        version: index + 1,
      })),
    );

    expect(() => migrated.migrate()).not.toThrow();
    migrated.close();
  });

  it("rolls back before committing 002 when a foreign key is invalid and can retry", () => {
    using db = new DatabaseSync(":memory:");
    db.exec(initialSql);
    seedLegacyUsers(db);
    db.exec(`
      PRAGMA busy_timeout=1234;
      PRAGMA foreign_keys=OFF;
      INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
        VALUES ('sa_orphan','user_missing','Orphan','generic','date','date');
      PRAGMA foreign_keys=ON;
    `);
    const schemaBefore = normalizedSchema(db);
    const users = db.prepare("SELECT * FROM users ORDER BY id");
    const usersBefore = users.all();
    const marker = db.prepare(
      "SELECT applied_at FROM schema_migrations WHERE version=2",
    );

    expect(() => applyDatabaseMigrations(db)).toThrow(
      "Database migration 2 introduced 1 foreign-key violation(s)",
    );
    expect(db.isTransaction).toBe(false);
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({
      foreign_keys: 1,
    });
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 1234 });
    expect(marker.get()).toBeUndefined();
    expect(normalizedSchema(db)).toEqual(schemaBefore);
    expect(users.all()).toEqual(usersBefore);

    db.exec("UPDATE service_accounts SET owner_user_id='user_owner'");
    applyDatabaseMigrations(db);
    expect(marker.get()).toBeDefined();
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({
      foreign_keys: 1,
    });
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 1234 });
  });

  it("preserves link metadata when 002 was already applied by the numbered SQL", () => {
    using db = new DatabaseSync(":memory:");
    db.exec(initialSql);
    seedLegacyUsers(db);
    db.exec(deploymentMigration);
    db.exec(`
      UPDATE users SET access_subject_generation=3, access_subject_linked_at='relinked'
        WHERE id='user_owner';
      UPDATE schema_migrations SET applied_at='standalone' WHERE version=2;
    `);

    applyDatabaseMigrations(db);

    expect(
      db
        .prepare(
          "SELECT access_subject_generation, access_subject_linked_at FROM users WHERE id='user_owner'",
        )
        .get(),
    ).toEqual({
      access_subject_generation: 3,
      access_subject_linked_at: "relinked",
    });
    expect(
      db
        .prepare("SELECT applied_at FROM schema_migrations WHERE version=2")
        .get(),
    ).toEqual({ applied_at: "standalone" });
  });

  it("accepts multiple NULL subjects but rejects duplicate linked subjects", () => {
    const { path, db: legacy } = legacyDatabase();
    seedLegacyUsers(legacy);
    legacy.close();
    const migrated = new RendererDatabase(path);
    migrated.migrate();

    insertUser(migrated.raw, "user_invited_1", null, "invite1@example.com");
    insertUser(migrated.raw, "user_invited_2", null, "invite2@example.com");
    expect(
      migrated.raw
        .prepare(
          "SELECT COUNT(*) AS count FROM users WHERE access_subject IS NULL",
        )
        .get(),
    ).toEqual({ count: 2 });
    expect(() =>
      insertUser(
        migrated.raw,
        "user_duplicate",
        "subject-owner",
        "duplicate@example.com",
      ),
    ).toThrow(/UNIQUE constraint failed/);
    migrated.close();
  });

  it("keeps the standalone deployment migration compatible with schema version 1", () => {
    const { db } = legacyDatabase();
    seedLegacyUsers(db);

    db.exec(deploymentMigration);

    const subject = db
      .prepare("PRAGMA table_info(users)")
      .all()
      .find((column) => column.name === "access_subject");
    expect(subject).toMatchObject({ notnull: 0 });
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toHaveLength(0);
    expect(db.prepare("SELECT COUNT(*) AS count FROM users").get()).toEqual({
      count: 2,
    });
    db.close();
  });

  it.each(["SQL", "runtime"])("backfills legacy Jobs via %s", (runner) => {
    const { db } = legacyDatabase();
    seedLegacyUsers(db);
    const timestamp = "2026-01-06T00:00:00Z";
    db.prepare(
      `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at)
       VALUES ('sa_source','user_owner','Source','generic','active',1,?,?)`,
    ).run(timestamp, timestamp);
    db.prepare(
      `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
       VALUES ('key_source','sa_source','Source','prefix-source','hash','v1','["render:create"]',?,'test')`,
    ).run(timestamp);
    db.prepare(
      `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,queued_at)
       VALUES ('job_0123456789abcdef0123456789abcdef','user_owner','sa_source','key_source','queued','legacy',123,?, ?, ?, ?)`,
    ).run("a".repeat(64), timestamp, timestamp, timestamp);

    db.exec(deploymentMigration);
    if (runner === "runtime") {
      db.exec(schemaSql);
      applyRuntimeThrough16(db);
    } else db.exec(sourcesMigration);

    expect(
      db
        .prepare(
          "SELECT source_id,entrypoint FROM jobs WHERE id='job_0123456789abcdef0123456789abcdef'",
        )
        .get(),
    ).toEqual({
      source_id: "source_0123456789abcdef0123456789abcdef",
      entrypoint: "main.tex",
    });
    expect(
      db
        .prepare(
          "SELECT owner_user_id,size,sha256,storage_key,status,dedupe_eligible FROM sources",
        )
        .get(),
    ).toEqual({
      owner_user_id: "user_owner",
      size: 123,
      sha256: "a".repeat(64),
      storage_key: "jobs/job_0123456789abcdef0123456789abcdef/input/source.zip",
      status: "ready",
      dedupe_eligible: 0,
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toHaveLength(0);
    expect(
      db
        .prepare(
          "SELECT value_json FROM system_settings WHERE key='source_orphan_retention_minutes'",
        )
        .get(),
    ).toEqual({ value_json: "60" });
    db.close();
  });

  it("adds the standalone Remote MCP schema without changing existing rows", () => {
    const { db } = legacyDatabase();
    seedLegacyUsers(db);
    db.exec(deploymentMigration);
    db.exec(sourcesMigration);
    const usersBefore = db.prepare("SELECT COUNT(*) AS count FROM users").get();

    db.exec(remoteMcpMigration);

    expect(
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }]);
    expect(db.prepare("SELECT COUNT(*) AS count FROM users").get()).toEqual(
      usersBefore,
    );
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toHaveLength(0);
    db.close();
  });

  it("adds Web principals, Projects, revisions, and Job linkage", () => {
    const { db } = legacyDatabase();
    seedLegacyUsers(db);
    db.exec(deploymentMigration);
    db.exec(sourcesMigration);
    db.exec(remoteMcpMigration);
    db.exec(webAppMigration);

    expect(
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
      { version: 4 },
      { version: 5 },
    ]);
    expect(
      db
        .prepare("PRAGMA table_info(jobs)")
        .all()
        .some((column) => column.name === "project_revision_id"),
    ).toBe(true);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toHaveLength(0);
    db.close();
  });

  it("adds opt-in output selection and SVG artifact types", () => {
    const { db } = legacyDatabase();
    seedLegacyUsers(db);
    db.exec(deploymentMigration);
    db.exec(sourcesMigration);
    db.exec(remoteMcpMigration);
    db.exec(webAppMigration);
    db.exec(svgOutputsMigration);

    expect(
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual([1, 2, 3, 4, 5, 6].map((version) => ({ version })));
    const outputs = db
      .prepare("PRAGMA table_info(jobs)")
      .all()
      .find((column) => column.name === "outputs_json");
    expect(outputs).toMatchObject({ notnull: 1, dflt_value: "'[\"pdf\"]'" });
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toHaveLength(0);
    db.close();
  });

  it("adds provider-neutral identities, credentials, and hashed sessions", () => {
    const { db } = legacyDatabase();
    seedLegacyUsers(db);
    db.exec(deploymentMigration);
    db.exec(sourcesMigration);
    db.exec(remoteMcpMigration);
    db.exec(webAppMigration);
    db.exec(svgOutputsMigration);
    db.exec(browserAuthMigration);

    expect(
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual([1, 2, 3, 4, 5, 6, 7].map((version) => ({ version })));
    const email = db
      .prepare("PRAGMA table_info(users)")
      .all()
      .find((column) => column.name === "email");
    expect(email).toMatchObject({ notnull: 0 });
    db.prepare(
      `INSERT INTO users
       (id,email,display_name,role,status,security_version,created_by,created_at,updated_at)
       VALUES ('user_no_email',NULL,'No email','user','active',1,'test',?,?)`,
    ).run("2026-08-30T00:00:00Z", "2026-08-30T00:00:00Z");
    db.prepare(
      `INSERT INTO users
       (id,email,display_name,role,status,security_version,created_by,created_at,updated_at)
       VALUES ('user_same_email','owner@example.com','Duplicate attribute','user','active',1,'test',?,?)`,
    ).run("2026-08-30T00:00:00Z", "2026-08-30T00:00:00Z");
    db.prepare(
      `INSERT INTO user_identities
       (id,user_id,provider,issuer,subject,linked_at,last_seen_at)
       VALUES ('identity_owner','user_owner','oidc','https://id.example.test','stable-subject',?,?)`,
    ).run("2026-08-30T00:00:00Z", "2026-08-30T00:00:00Z");
    db.prepare(
      `INSERT INTO local_credentials
       (user_id,login_name,password_hash,password_updated_at)
       VALUES ('user_no_email','local-owner',?,?)`,
    ).run(
      "$scrypt$ln=17,r=8,p=1$" + "a".repeat(44) + "$" + "b".repeat(44),
      "2026-08-30T00:00:00Z",
    );
    expect(() =>
      db
        .prepare(
          `INSERT INTO user_identities
         (id,user_id,provider,issuer,subject,linked_at,last_seen_at)
         VALUES ('identity_duplicate','user_disabled','oidc','https://id.example.test','stable-subject',?,?)`,
        )
        .run("2026-08-30T00:00:00Z", "2026-08-30T00:00:00Z"),
    ).toThrow(/UNIQUE constraint failed/);
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toHaveLength(0);
    db.close();
  });

  it("adds a monotonic Worker lease fencing generation", () => {
    const { db } = legacyDatabase();
    seedLegacyUsers(db);
    for (const migration of [
      deploymentMigration,
      sourcesMigration,
      remoteMcpMigration,
      webAppMigration,
      svgOutputsMigration,
      browserAuthMigration,
      workerLeaseFencingMigration,
    ])
      db.exec(migration);

    const generation = db
      .prepare("PRAGMA table_info(jobs)")
      .all()
      .find((column) => column.name === "lease_generation");
    expect(generation).toMatchObject({ notnull: 1, dflt_value: "0" });
    expect(
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((version) => ({ version })));
    db.close();
  });

  it("separates render results from cleanup retry state", () => {
    const { db } = legacyDatabase();
    seedLegacyUsers(db);
    for (const migration of [
      deploymentMigration,
      sourcesMigration,
      remoteMcpMigration,
      webAppMigration,
      svgOutputsMigration,
      browserAuthMigration,
      workerLeaseFencingMigration,
      cleanupStateMigration,
    ])
      db.exec(migration);

    const jobColumns = Object.fromEntries(
        db
          .prepare("PRAGMA table_info(jobs)")
          .all()
          .map((column) => [String(column.name), column]),
      ),
      sourceColumns = Object.fromEntries(
        db
          .prepare("PRAGMA table_info(sources)")
          .all()
          .map((column) => [String(column.name), column]),
      );
    expect(jobColumns.render_status).toBeDefined();
    expect(jobColumns.deletion_status).toMatchObject({
      notnull: 1,
      dflt_value: "'retained'",
    });
    expect(jobColumns.deletion_attempts).toMatchObject({
      notnull: 1,
      dflt_value: "0",
    });
    expect(sourceColumns.deletion_status).toMatchObject({
      notnull: 1,
      dflt_value: "'retained'",
    });
    expect(sourceColumns.deletion_next_attempt_at).toBeDefined();
    expect(
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map((version) => ({ version })));
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    db.close();
  });

  it("adds output reservations and a user-wide active Job policy", () => {
    const { db } = legacyDatabase();
    seedLegacyUsers(db);
    for (const migration of [
      deploymentMigration,
      sourcesMigration,
      remoteMcpMigration,
      webAppMigration,
      svgOutputsMigration,
      browserAuthMigration,
      workerLeaseFencingMigration,
      cleanupStateMigration,
    ])
      db.exec(migration);
    const timestamp = "2026-08-30T00:00:00.000Z";
    db.prepare(
      "INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES ('sa_active','user_owner','active','generic','active',1,?,?)",
    ).run(timestamp, timestamp);
    db.prepare(
      "INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES ('key_active','sa_active','active','active-prefix','hash','v1','[]',?,'test')",
    ).run(timestamp);
    db.prepare(
      `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,
       source_size,source_sha256,created_at,updated_at)
       VALUES ('job_active00000000000000000000000000','user_owner','sa_active','key_active','queued','test',1,?,?,?)`,
    ).run("0".repeat(64), timestamp, timestamp);
    db.exec(admissionReservationsMigration);

    expect(
      db
        .prepare(
          "SELECT reserved_output_bytes FROM jobs WHERE id='job_active00000000000000000000000000'",
        )
        .get(),
    ).toEqual({ reserved_output_bytes: 209_715_200 });
    expect(
      db
        .prepare(
          "SELECT value_json FROM system_settings WHERE key='max_user_active_jobs'",
        )
        .get(),
    ).toEqual({ value_json: "20" });
    expect(
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((version) => ({ version })));
    db.close();
  });

  it("separates upload ticket expiry from the active claim lease", () => {
    const { db } = legacyDatabase();
    seedLegacyUsers(db);
    for (const migration of [
      deploymentMigration,
      sourcesMigration,
      remoteMcpMigration,
      webAppMigration,
      svgOutputsMigration,
      browserAuthMigration,
      workerLeaseFencingMigration,
      cleanupStateMigration,
      admissionReservationsMigration,
      uploadClaimLeasesMigration,
    ])
      db.exec(migration);

    for (const table of ["used_nonces", "source_upload_nonces"]) {
      const claimExpiry = db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .find((column) => column.name === "claim_expires_at");
      expect(claimExpiry).toMatchObject({ notnull: 0 });
    }
    expect(
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((version) => ({ version })),
    );
    db.close();
  });

  it("stores the output selection on each Project revision", () => {
    const { db } = legacyDatabase();
    seedLegacyUsers(db);
    for (const migration of [
      deploymentMigration,
      sourcesMigration,
      remoteMcpMigration,
      webAppMigration,
      projectRevisionOutputsMigration,
    ])
      db.exec(migration);

    const outputs = db
      .prepare("PRAGMA table_info(project_revisions)")
      .all()
      .find((column) => column.name === "outputs_json");
    expect(outputs).toMatchObject({ notnull: 1, dflt_value: "'[\"pdf\"]'" });
    expect(
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual([1, 2, 3, 4, 5, 14].map((version) => ({ version })));
    db.close();
  });

  it("adds upload leases and API-key kinds to a legacy database", () => {
    const { db, path } = legacyDatabase();
    seedLegacyUsers(db);
    db.exec(deploymentMigration);
    db.exec(sourcesMigration);
    const timestamp = "2026-08-31T00:00:00.000Z";
    db.prepare(
      "INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES ('sa_kind','user_owner','kind','generic','active',1,?,?)",
    ).run(timestamp, timestamp);
    db.prepare(
      "INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES ('key_kind','sa_kind','kind','lra_legacy','hash','v1','[\"admin:*\"]',?,'test')",
    ).run(timestamp);

    db.exec(sourceUploadConcurrencyMigration);
    db.exec(apiKeyKindMigration);

    const sourceColumns = Object.fromEntries(
      db
        .prepare("PRAGMA table_info(sources)")
        .all()
        .map((column) => [String(column.name), column]),
    );
    expect(sourceColumns.upload_received_bytes).toMatchObject({
      notnull: 1,
      dflt_value: "0",
    });
    expect(sourceColumns.upload_lease_owner).toBeDefined();
    expect(sourceColumns.upload_lease_expires_at).toBeDefined();
    expect(
      db.prepare("SELECT kind FROM api_keys WHERE id='key_kind'").get(),
    ).toEqual({ kind: "admin" });
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_sources_upload_lease'",
        )
        .get(),
    ).toEqual({ name: "idx_sources_upload_lease" });
    expect(
      db
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all(),
    ).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
      { version: 15 },
      { version: 16 },
    ]);
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toHaveLength(0);
    db.prepare("UPDATE api_keys SET kind='render' WHERE id='key_kind'").run();
    db.close();

    const reopened = new RendererDatabase(path);
    reopened.migrate();
    expect(
      reopened.raw
        .prepare("SELECT kind FROM api_keys WHERE id='key_kind'")
        .get(),
    ).toEqual({ kind: "render" });
    reopened.close();
  });

  it("creates the new columns on a fresh runtime database before applying them again", () => {
    const db = new RendererDatabase(":memory:");
    db.migrate();
    expect(
      db.raw
        .prepare("PRAGMA table_info(sources)")
        .all()
        .some((column) => column.name === "upload_received_bytes"),
    ).toBe(true);
    expect(
      db.raw
        .prepare("PRAGMA table_info(api_keys)")
        .all()
        .some((column) => column.name === "kind"),
    ).toBe(true);
    expect(() => db.migrate()).not.toThrow();
    db.close();
  });
});

describe("database migrations 003 and 004", () => {
  it.each([3, 4])(
    "rolls back %i on a foreign-key violation and can retry",
    (version) => {
      using db = new DatabaseSync(":memory:");
      for (const sql of numberedSql.slice(0, version - 1)) db.exec(sql);
      seedLegacyUsers(db);
      db.exec(`
      PRAGMA foreign_keys=OFF;
      INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
        VALUES ('sa_orphan','user_missing','Orphan','generic','date','date');
      PRAGMA foreign_keys=ON;
    `);
      const schemaBefore = normalizedSchema(db);
      const marker = db.prepare(
        "SELECT applied_at FROM schema_migrations WHERE version=?",
      );

      expect(() => applyDatabaseMigrations(db)).toThrow(
        `Database migration ${version} introduced 1 foreign-key violation(s)`,
      );
      expect(db.isTransaction).toBe(false);
      expect(marker.get(version)).toBeUndefined();
      expect(normalizedSchema(db)).toEqual(schemaBefore);
      expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({
        foreign_keys: 1,
      });
      if (version === 3) {
        expect(
          db
            .prepare(
              "SELECT 1 FROM system_settings WHERE key='source_orphan_retention_minutes'",
            )
            .get(),
        ).toBeUndefined();
      }

      db.exec("UPDATE service_accounts SET owner_user_id='user_owner'");
      applyDatabaseMigrations(db);
      expect(marker.get(version)).toBeDefined();
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    },
  );

  it.each([
    { start: "startup bootstrap", securityVersion: 7 },
    { start: "standalone 004", securityVersion: 1 },
  ])(
    "preserves authorization codes from $start through migration 012",
    ({ start, securityVersion }) => {
      const database = new RendererDatabase(":memory:");
      try {
        const db = database.raw;
        for (const sql of numberedSql.slice(0, 3)) db.exec(sql);
        seedLegacyUsers(db);
        if (start === "startup bootstrap") db.exec(schemaSql);
        else db.exec(remoteMcpMigration);

        db.exec(`
        INSERT INTO remote_mcp_clients(client_id,client_name,redirect_uris_json,created_at)
          VALUES ('client','Legacy','[]','date');
        INSERT INTO remote_mcp_authorization_codes(
          code_hash,client_id,user_id,redirect_uri,scopes_json,resource,code_challenge,created_at,expires_at
        ) VALUES ('code','client','user_owner','redirect','[]','resource','challenge','date','date');
      `);
        if (start === "startup bootstrap")
          db.exec(
            "UPDATE remote_mcp_authorization_codes SET user_security_version=7",
          );
        else
          db.exec(
            "UPDATE schema_migrations SET applied_at='standalone' WHERE version=4",
          );

        database.migrate();

        expect(
          db
            .prepare(
              "SELECT code_hash, user_security_version FROM remote_mcp_authorization_codes",
            )
            .all(),
        ).toEqual([
          { code_hash: "code", user_security_version: securityVersion },
        ]);
        const marker = db.prepare(
          "SELECT applied_at FROM schema_migrations WHERE version=?",
        );
        expect(marker.get(12)).toBeDefined();
        if (start === "standalone 004")
          expect(marker.get(4)).toEqual({ applied_at: "standalone" });
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      } finally {
        database.close();
      }
    },
  );
});

describe("legacy migration schema parity", () => {
  it("preserves the exact sqlite_master text of the original startup bootstrap", () => {
    using db = new DatabaseSync(":memory:");
    db.exec(schemaSql);

    // Captured from ff27a6fd before deriving schemaSql from numbered SQL.
    const bytes = JSON.stringify(sqliteMasterRows(db));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      "3c1210c3542d99b5bd19682d5f3cfce2616b46c6be12afbdddbffcfe3e860138",
    );
  });

  it("matches the numbered SQL at each historical migration checkpoint", () => {
    using runtime = new DatabaseSync(":memory:");
    using numbered = new DatabaseSync(":memory:");
    runtime.exec(initialSql);
    seedLegacyUsers(runtime);

    const checkpoints = [2, 3, 4, 5, 6, 7, 15, 16];
    const schemas = new Map<number, ReturnType<typeof normalizedSchema>>();
    runtime.function("capture_schema", (version) => {
      if (typeof version === "number" && checkpoints.includes(version))
        schemas.set(version, normalizedSchema(runtime));
      return null;
    });
    // The marker is written after the migration DDL, before a later migration
    // can rebuild the same table. This trigger exists only on this connection.
    runtime.exec(`
      CREATE TEMP TRIGGER capture_migration_schema
      AFTER INSERT ON schema_migrations
      BEGIN SELECT capture_schema(NEW.version); END;
    `);
    const exec = vi.spyOn(runtime, "exec");
    applyRuntimeThrough16(runtime);
    const statements = exec.mock.calls.map(([sql]) => sql);
    exec.mockRestore();

    // These hashes pin the exact UTF-8 payloads of the former TS literals.
    for (const [version, hash] of [
      [5, "2184f033b68c937096806efede74c141c472238d148f0717b2d311e39722b4d7"],
      [6, "b34c057912bf565e1f3c7193843c8e9ff48f099374a0e0c37c21f44fe13a6034"],
      [7, "da55c9c0f9a47e7426266464fde45a0be109e93600948a365f530ec0957e4af2"],
    ] as const) {
      const index = statements.findIndex((sql) =>
        sql.includes(`VALUES (${version},strftime`),
      );
      const payload = statements[index];
      expect(
        payload && createHash("sha256").update(payload).digest("hex"),
        `migration ${version}`,
      ).toBe(hash);
      expect(statements[index - 1]).toBe("BEGIN IMMEDIATE");
    }

    expect([...schemas.keys()]).toEqual(checkpoints);
    for (const [index, sql] of numberedSql.slice(0, 16).entries()) {
      const version = index + 1;
      numbered.exec(sql);
      const schema = schemas.get(version);
      if (schema) {
        alignEarlyColumns(schema, version);
        expect(schema, `migration ${version}`).toEqual(
          normalizedSchema(numbered),
        );
        expect(numbered.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      }
    }
    expect(runtime.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it.each(["fresh database", "version 1 database"])(
    "matches the numbered schema through 016 after bootstrapping a %s",
    (start) => {
      using runtime = new DatabaseSync(":memory:");
      using numbered = new DatabaseSync(":memory:");
      if (start === "version 1 database") runtime.exec(initialSql);
      runtime.exec(schemaSql);
      applyRuntimeThrough16(runtime);
      applyNumberedThrough16(numbered);

      const schema = normalizedSchema(runtime);
      alignEarlyColumns(schema, 16, true);
      alignNumberedColumns(schema, "sources", [
        "upload_received_bytes INTEGER NOT NULL DEFAULT 0 CHECK(upload_received_bytes >= 0)",
        "upload_lease_owner TEXT",
        "upload_lease_expires_at TEXT",
      ]);
      if (start === "fresh database") {
        alignNumberedColumns(schema, "api_keys", [
          "kind TEXT NOT NULL DEFAULT 'render' CHECK(kind IN ('render','admin'))",
        ]);
      }
      expect(schema).toEqual(normalizedSchema(numbered));
      expect(runtime.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    },
  );

  it.each([
    { marked: false, kindPresent: true, expectedKind: "admin" },
    { marked: true, kindPresent: true, expectedKind: "render" },
    { marked: true, kindPresent: false, expectedKind: "admin" },
  ])(
    "reconciles existing upload columns with markers=$marked and kind present=$kindPresent",
    ({ marked, kindPresent, expectedKind }) => {
      using db = new DatabaseSync(":memory:");
      applyNumberedThrough16(db);
      const expectedSchema = normalizedSchema(db);
      db.exec(`
        DROP INDEX idx_sources_upload_lease;
        ALTER TABLE sources DROP COLUMN upload_lease_expires_at;
        ALTER TABLE sources DROP COLUMN upload_lease_owner;
        UPDATE schema_migrations SET applied_at='restored' WHERE version IN (15,16);
      `);
      if (!kindPresent) db.exec("ALTER TABLE api_keys DROP COLUMN kind");
      if (!marked)
        db.exec("DELETE FROM schema_migrations WHERE version IN (15,16)");
      const markers = db.prepare(
        "SELECT version, applied_at FROM schema_migrations WHERE version IN (15,16) ORDER BY version",
      );
      const markersBefore = markers.all();

      seedLegacyUsers(db);
      const timestamp = "2026-01-01T00:00:00Z";
      db.prepare(
        `INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
         VALUES ('sa_legacy','user_owner','Legacy','generic',?,?)`,
      ).run(timestamp, timestamp);
      db.prepare(
        `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
         VALUES ('key_legacy','sa_legacy','Legacy','lra_legacy','hash','v1','[]',?,'test')`,
      ).run(timestamp);
      const insertSource = db.prepare(
        `INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at,upload_received_bytes)
         VALUES (?,'user_owner',10,?,?,?,?,?,?,?)`,
      );
      for (const [id, status, bytes] of [
        ["empty", "ready", 0],
        ["partial", "ready", 3],
        ["reserved", "reserved", 0],
      ] as const) {
        insertSource.run(
          id,
          "a".repeat(64),
          id,
          status,
          timestamp,
          timestamp,
          timestamp,
          bytes,
        );
      }

      expect(() => db.exec(sourceUploadConcurrencyMigration)).toThrow(
        "duplicate column name: upload_received_bytes",
      );
      if (kindPresent) {
        expect(() => db.exec(apiKeyKindMigration)).toThrow(
          "duplicate column name: kind",
        );
      }
      applyRuntimeThrough16(db);

      expect(normalizedSchema(db)).toEqual(expectedSchema);
      expect(
        db
          .prepare("SELECT id, upload_received_bytes FROM sources ORDER BY id")
          .all(),
      ).toEqual([
        { id: "empty", upload_received_bytes: 10 },
        { id: "partial", upload_received_bytes: 3 },
        { id: "reserved", upload_received_bytes: 0 },
      ]);
      expect(db.prepare("SELECT kind FROM api_keys").get()).toEqual({
        kind: expectedKind,
      });
      expect(markers.all().map(({ version }) => version)).toEqual([15, 16]);
      if (marked) expect(markers.all()).toEqual(markersBefore);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    },
  );
});

function applyNumberedThrough16(db: DatabaseSync): void {
  for (const sql of numberedSql.slice(0, 16)) db.exec(sql);
}

function migrationSql(version: number): string {
  const sql = numberedSql[version - 1];
  if (sql === undefined) throw new Error(`Missing numbered SQL for ${version}`);
  return sql;
}

function applyRuntimeThrough16(db: DatabaseSync): void {
  // Keep later migrations out of the comparison while using the real runner.
  const markApplied = db.prepare(
    "INSERT INTO schema_migrations VALUES (?, 'fixture')",
  );
  for (let version = 17; version <= latestDatabaseMigration; version += 1)
    markApplied.run(version);
  applyDatabaseMigrations(db);
}

function normalizeSql(sql: string): string {
  return sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|\w+|[^\s]/g)?.join(" ") ?? "";
}

function sqliteMasterRows(db: DatabaseSync) {
  return db
    .prepare(
      "SELECT type, name, tbl_name, sql FROM main.sqlite_master ORDER BY type, name",
    )
    .all();
}

function normalizedSchema(db: DatabaseSync) {
  return sqliteMasterRows(db).map(({ type, name, tbl_name, sql }) => ({
    type,
    name,
    tbl_name,
    sql: typeof sql === "string" ? normalizeSql(sql) : null,
  }));
}

function alignEarlyColumns(
  schema: ReturnType<typeof normalizedSchema>,
  version: number,
  bootstrapped = false,
): void {
  // Bootstrap creates this column inline. Numbered 012 appends it.
  if (bootstrapped) {
    alignNumberedColumns(
      schema,
      "remote_mcp_authorization_codes",
      [
        "user_security_version INTEGER NOT NULL DEFAULT 1 CHECK(user_security_version > 0)",
      ],
      version >= 12,
    );
  }
  // Runtime 005 creates this column inline. Numbered 014 appends it.
  if (version >= 5) {
    alignNumberedColumns(
      schema,
      "project_revisions",
      [
        `outputs_json TEXT NOT NULL DEFAULT '["pdf"]' CHECK(json_valid(outputs_json))`,
      ],
      version >= 14,
      " , UNIQUE ( project_id , revision_number )",
    );
  }
}

function alignNumberedColumns(
  schema: ReturnType<typeof normalizedSchema>,
  table: string,
  definitions: string[],
  includedInNumberedSchema = true,
  before = " )",
): void {
  const row = schema.find(({ name }) => name === table);
  const columns = normalizeSql(definitions.join(","));
  if (!row?.sql?.includes(`${columns} , `)) {
    throw new Error(`Expected ${columns} before the end of ${table}`);
  }
  row.sql = row.sql.replace(`${columns} , `, "");
  if (includedInNumberedSchema) {
    const offset = row.sql.lastIndexOf(before);
    if (offset < 0)
      throw new Error(`Missing column insertion point in ${table}`);
    row.sql = `${row.sql.slice(0, offset)} , ${columns}${row.sql.slice(offset)}`;
  }
}

describe("numbered SQL application lifecycle", () => {
  const migrationFiles = readdirSync(migrationsDirectory);
  it.each([
    {
      problem: "a missing migration 040",
      files: migrationFiles.filter((name) => !name.startsWith("040_")),
    },
    {
      problem: "a duplicate migration 040",
      files: [...migrationFiles, "040_duplicate.sql"],
    },
  ])("rejects a migration bundle with $problem", async ({ files }) => {
    vi.resetModules();
    vi.doMock("node:fs", async (importOriginal) => ({
      ...(await importOriginal<typeof import("node:fs")>()),
      readdirSync: () => files,
    }));
    try {
      await expect(
        import("../packages/database/src/migrations.js"),
      ).rejects.toThrow(
        "Database migration list has a gap, duplicate or invalid name",
      );
    } finally {
      vi.doUnmock("node:fs");
      vi.resetModules();
    }
  });

  it.each([36, 37])(
    "preserves an in-flight chunk upload as unmarked when upgrading from schema %i",
    (version) => {
      using db = new DatabaseSync(":memory:");
      for (const sql of numberedSql.slice(0, version)) db.exec(sql);
      insertUser(db, "user_upload", null, "upload@example.test");
      db.exec(`
        INSERT INTO sources (
          id, owner_user_id, size, sha256, storage_key, status, created_at,
          updated_at, expires_at, dedupe_eligible, upload_received_bytes
        ) VALUES (
          'source_upload', 'user_upload', 8, printf('%064d',0),
          'sources/source_upload/source.zip', 'uploading',
          '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:15:00Z', 0, 3
        );
      `);

      applyDatabaseMigrations(db);

      expect(
        db
          .prepare(
            `
        SELECT status, dedupe_eligible, upload_received_bytes, native_attachment
        FROM sources WHERE id='source_upload'
      `,
          )
          .get(),
      ).toEqual({
        status: "uploading",
        dedupe_eligible: 0,
        upload_received_bytes: 3,
        native_attachment: 0,
      });
      expect(
        db
          .prepare(
            "SELECT version FROM schema_migrations WHERE version IN (37, 38, 47) ORDER BY version",
          )
          .all(),
      ).toEqual([{ version: 37 }, { version: 38 }, { version: 47 }]);
      const indexNames = db
        .prepare("PRAGMA index_list(idempotency_records)")
        .all()
        .map(({ name }) => name);
      expect(indexNames).toEqual(
        expect.arrayContaining([
          "idx_idempotency_remote_render_created_at",
          "idx_idempotency_other_expires_at",
          "idx_idempotency_resource_id",
          "idx_idempotency_draft_storage",
          "idx_draft_reply_expiry",
          "idx_draft_reply_owner_expiry",
        ]),
      );
    },
  );

  it.each(
    Array.from({ length: latestDatabaseMigration + 1 }, (_, version) => ({
      version,
      start: version === 0 ? "a fresh database" : `schema version ${version}`,
    })),
  )("migrates $start to latest", ({ version }) => {
    const database = new RendererDatabase(":memory:");
    const db = database.raw;
    try {
      if (version > 0) {
        db.exec(initialSql);
        seedLegacyUsers(db);
        db.exec(`
            INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
              VALUES ('sa_legacy','user_owner','Legacy','generic','date','date');
            INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
              VALUES ('key_legacy','sa_legacy','Legacy','prefix','hash','v1','[]','date','test');
            INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at)
              VALUES ('job_legacy','user_owner','sa_legacy','key_legacy','succeeded','legacy',1,printf('%064d',0),'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
            INSERT INTO artifacts(id,job_id,type,relative_path,size,sha256,created_at)
              VALUES ('artifact_legacy','job_legacy','pdf','main.pdf',1,'hash','date');
            INSERT INTO artifact_download_leases(id,job_id,artifact_id,expires_at,created_at)
              VALUES ('lease_legacy','job_legacy','artifact_legacy','date','date');
          `);
        for (const sql of numberedSql.slice(1, version)) db.exec(sql);
        db.exec(
          "UPDATE schema_migrations SET applied_at='2026-01-01T00:00:00Z'",
        );
      }
      const markerSql =
        "SELECT version, applied_at FROM schema_migrations ORDER BY version";
      const previousMarkers = version > 0 ? db.prepare(markerSql).all() : [];

      database.migrate();

      const markers = db.prepare(markerSql);
      const applied = markers.all();
      expect(applied.map(({ version }) => version)).toEqual(
        Array.from(
          { length: latestDatabaseMigration },
          (_, index) => index + 1,
        ),
      );
      expect(applied.slice(0, version)).toEqual(previousMarkers);
      expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({
        foreign_keys: 1,
      });
      expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({
        timeout: 5000,
      });
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.prepare("PRAGMA integrity_check").all()).toEqual([
        { integrity_check: "ok" },
      ]);
      expect(
        db.prepare("PRAGMA table_info(project_revisions)").all(),
      ).toContainEqual(
        expect.objectContaining({
          name: "outputs_json",
          notnull: 1,
          dflt_value: "'[\"pdf\"]'",
        }),
      );
      if (version > 0) {
        expect(
          db
            .prepare(
              "SELECT access_subject_generation FROM users WHERE id='user_owner'",
            )
            .get(),
        ).toEqual({ access_subject_generation: 1 });
        expect(
          db
            .prepare(
              `
              SELECT a.id, a.relative_path, l.id AS lease_id, j.outputs_json
              FROM artifacts a
              JOIN artifact_download_leases l ON l.artifact_id=a.id
              JOIN jobs j ON j.id=a.job_id
            `,
            )
            .get(),
        ).toEqual({
          id: "artifact_legacy",
          relative_path: "main.pdf",
          lease_id: "lease_legacy",
          outputs_json: '["pdf"]',
        });
      }
      database.migrate();
      expect(markers.all()).toEqual(applied);
    } finally {
      database.close();
    }
  });

  it.each(["seed", "absent", "explicit"] as const)(
    "preserves existing table counts at each step after v1.8.2 with the orphan setting %s",
    (kind) => {
      const database = new RendererDatabase(":memory:");
      const db = database.raw;
      try {
        seedPreRetentionJob(db);
        // v1.8.2 accepts up to schema 49. Its installed preflight counts
        // every existing application table except the migration ledger.
        const previous = 49;
        for (const sql of numberedSql.slice(40, previous)) db.exec(sql);
        const key = "source_orphan_retention_minutes";
        if (kind === "absent") database.settings.delete(key);
        if (kind === "explicit")
          database.settings.upsert(key, 60, "user_owner", "saved");
        const settings = () =>
          db.prepare("SELECT * FROM system_settings ORDER BY key").all();
        const original = settings();
        if (kind === "seed")
          expect(original).toContainEqual(
            expect.objectContaining({
              key,
              value_json: "60",
              updated_by: "migration",
            }),
          );
        const count = (name: string) => {
          if (!/^[a-z_]+$/.test(name))
            throw new Error("Unexpected SQLite table name");
          return db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get()?.n;
        };
        for (const sql of numberedSql.slice(previous)) {
          const tables = db
            .prepare(
              `SELECT name FROM sqlite_schema WHERE type='table'
            AND name NOT LIKE 'sqlite_%' AND name<>'schema_migrations'`,
            )
            .all();
          const before = tables.map(
            ({ name }) => [String(name), count(String(name))] as const,
          );
          db.exec(sql);
          for (const [name, expected] of before)
            expect(count(name), name).toBe(expected);
          expect(settings()).toEqual(original);
        }
        database.migrate();
        expect(settings()).toEqual(original);
        expect(database.settings.value(key, 75)).toBe(
          kind === "explicit" ? 60 : 75,
        );
        expect(
          database.settings.listMutable().some((row) => row.key === key),
        ).toBe(kind === "explicit");
      } finally {
        database.close();
      }
    },
  );

  it("retries interrupted Project output policy installation without changing old deadlines", () => {
    const database = new RendererDatabase(":memory:");
    try {
      const db = database.raw;
      seedPreRetentionJob(db);
      const position = numberedSql.findIndex((sql) =>
        sql.includes("CREATE TABLE project_output_policies"),
      );
      expect(position).toBeGreaterThan(40);
      for (const sql of numberedSql.slice(40, position)) db.exec(sql);
      db.exec("UPDATE jobs SET artifact_retention_hours=912");
      database.settings.upsert(
        "project_artifact_retention_hours",
        917,
        "user_owner",
        new Date().toISOString(),
      );
      db.exec("CREATE TABLE project_kept_jobs(id TEXT)");
      expect(() => database.migrate()).toThrow("already exists");
      expect(db.isTransaction).toBe(false);
      expect(
        db
          .prepare(
            "SELECT 1 FROM sqlite_schema WHERE name='project_output_policies'",
          )
          .get(),
      ).toBeUndefined();
      expect(
        db
          .prepare(
            "SELECT value_json,updated_by FROM system_settings WHERE key='source_orphan_retention_minutes'",
          )
          .get(),
      ).toEqual({ value_json: "60", updated_by: "migration" });
      database.settings.upsert(
        "source_orphan_retention_minutes",
        60,
        "user_owner",
        new Date().toISOString(),
      );
      db.exec("DROP TABLE project_kept_jobs");
      database.migrate();
      database.migrate();
      expect(
        database.settings.get("source_orphan_retention_minutes")?.updated_by,
      ).toBe("user_owner");
      expect(database.jobs.get("job_legacy")?.artifact_retention_hours).toBe(
        912,
      );
      expect(
        database.settings.value("project_artifact_retention_hours", 0),
      ).toBe(917);
      expect(database.jobs.getVisible("job_legacy")).toMatchObject({
        outputs_expired: 0,
        retention_revision: null,
        retention_overridden: 0,
      });
      expect(db.prepare("SELECT * FROM user_retention_settings").all()).toEqual(
        [],
      );
      expect(db.prepare("SELECT * FROM project_kept_jobs").all()).toEqual([]);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      database.close();
    }
  });

  it("records the installed unified retention exactly once for pre-041 Jobs", () => {
    const database = new RendererDatabase(":memory:");
    try {
      seedPreRetentionJob(database.raw);
      vi.stubEnv("ARTIFACT_RETENTION_HOURS", "48");
      database.migrate();
      vi.stubEnv("ARTIFACT_RETENTION_HOURS", "168");
      database.migrate();
      const expiry = Date.parse("2026-01-03T00:00:00.000Z");
      expect(
        database.artifacts.listDownloadable("job_legacy", { now: expiry - 1 }),
      ).toHaveLength(1);
      expect(
        database.artifacts.listDownloadable("job_legacy", {
          now: expiry,
          retentionHours: 168,
        }),
      ).toEqual([]);
      expect(database.jobs.get("job_legacy")?.artifact_retention_hours).toBe(
        48,
      );
    } finally {
      vi.unstubAllEnvs();
      database.close();
    }
  });

  it("repairs shortened render deadlines when upgrading from schema 44", () => {
    using db = new DatabaseSync(":memory:");
    for (const sql of numberedSql.slice(0, 44)) db.exec(sql);
    insertUser(db, "source_owner", null, "source-owner@example.test");
    const timestamp = "2026-01-01T00:00:00.000Z";
    const originalExpiry = "2026-01-02T00:00:00.000Z";
    const laterExpiry = "2026-01-03T00:00:00.000Z";
    const insert = db.prepare(`
      INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,
        updated_at,expires_at,render_retained_until)
      VALUES (?,'source_owner',1,printf('%064d',0),?,'ready',?,?,?,?)
    `);
    insert.run(
      "shortened",
      "shortened.zip",
      timestamp,
      timestamp,
      originalExpiry,
      "2026-01-01T01:00:00.000Z",
    );
    insert.run(
      "extended",
      "extended.zip",
      timestamp,
      timestamp,
      originalExpiry,
      laterExpiry,
    );
    insert.run(
      "unused",
      "unused.zip",
      timestamp,
      timestamp,
      originalExpiry,
      null,
    );

    const sources = db.prepare(
      "SELECT id, expires_at, render_retained_until FROM sources ORDER BY id",
    );
    applyDatabaseMigrations(db);
    const repaired = sources.all();
    expect(repaired).toEqual([
      {
        id: "extended",
        expires_at: originalExpiry,
        render_retained_until: laterExpiry,
      },
      {
        id: "shortened",
        expires_at: originalExpiry,
        render_retained_until: originalExpiry,
      },
      { id: "unused", expires_at: originalExpiry, render_retained_until: null },
    ]);
    const marker = db.prepare(
      "SELECT applied_at FROM schema_migrations WHERE version=45",
    );
    const applied = marker.get();
    expect(applied?.applied_at).toEqual(expect.any(String));
    applyDatabaseMigrations(db);
    expect(sources.all()).toEqual(repaired);
    expect(marker.get()).toEqual(applied);
  });

  it("backfills schema 040 through the production deploy command using renderer.env", () => {
    const root = mkdtempSync(join(tmpdir(), "deployment-retention-"));
    roots.push(root);
    const path = join(root, "renderer.sqlite3");
    const environmentPath = join(root, "renderer.env");
    writeFileSync(environmentPath, 'ARTIFACT_RETENTION_HOURS="72"\n');
    {
      using db = new DatabaseSync(path);
      seedPreRetentionJob(db);
    }

    const driver = readFileSync(
      new URL(
        "../deploy/scripts/deploy-production-release.sh",
        import.meta.url,
      ),
      "utf8",
    );
    const command = driver.match(
      /^(?:\d<&- )*runuser -u latex-renderer -- env [\s\S]+?^ {2}web-principals ensure --yes$/m,
    )?.[0];
    if (!command) throw new Error("Production migration command not found");
    const invocation = command
      .replace(
        "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
        'DATABASE_PATH="$2"',
      )
      .replace("$(id -g latex-renderer)", "$(id -g)")
      .replace(
        '"$LATEX_RENDERER_USER_NODE" /opt/latex-renderer/current/apps/admin-local/dist/index.js',
        '"$3" apps/admin-local/dist/index.js',
      );
    const env = { ...process.env };
    delete env.ARTIFACT_RETENTION_HOURS;
    delete env.RENDERER_ENV_FILE;
    // Run the shipped command and built CLI with the fixture paths and current user.
    // The command is written to a script file; fixture paths are only positional arguments.
    const script = join(root, "production-migration.sh");
    writeFileSync(
      script,
      `set -eu\nrunuser() { shift 3; "$@"; }\nenvironment_file="$1"\nadmin_local_root=.\n${invocation}\n`,
    );
    execFileSync("sh", [script, environmentPath, path, process.execPath], {
      env,
    });
    using db = new DatabaseSync(path);
    expect(
      db
        .prepare("SELECT version FROM schema_migrations WHERE version=41")
        .get(),
    ).toEqual({ version: 41 });
    expect(
      db
        .prepare(
          "SELECT artifact_retention_hours FROM jobs WHERE id='job_legacy'",
        )
        .get(),
    ).toEqual({ artifact_retention_hours: 72 });
  });

  it.each([5, 6, 7])(
    "rolls back migration %i on a foreign-key violation and can retry",
    (version) => {
      using db = new DatabaseSync(":memory:");
      for (const sql of numberedSql.slice(0, version - 1)) db.exec(sql);
      seedLegacyUsers(db);
      db.exec(`
        PRAGMA busy_timeout=1234;
        PRAGMA foreign_keys=OFF;
        INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
          VALUES ('sa_orphan','user_missing','Orphan','generic','date','date');
        PRAGMA foreign_keys=ON;
      `);
      const schemaBefore = normalizedSchema(db);
      const marker = db.prepare(
        "SELECT applied_at FROM schema_migrations WHERE version=?",
      );

      expect(() => applyDatabaseMigrations(db)).toThrow(
        `Database migration ${version} introduced 1 foreign-key violation(s)`,
      );
      expect(db.isTransaction).toBe(false);
      expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({
        foreign_keys: 1,
      });
      expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({
        timeout: 1234,
      });
      expect(marker.get(version)).toBeUndefined();
      expect(normalizedSchema(db)).toEqual(schemaBefore);

      db.exec("UPDATE service_accounts SET owner_user_id='user_owner'");
      applyDatabaseMigrations(db);
      expect(marker.get(version)).toBeDefined();
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({
        foreign_keys: 1,
      });
      expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({
        timeout: 1234,
      });
    },
  );

  it("preserves saved Draft history when enabling direct revision history", () => {
    const { path, db } = legacyDatabase();
    for (const sql of numberedSql.slice(1, 32)) db.exec(sql);
    seedLegacyUsers(db);
    db.exec(`
      INSERT INTO projects(id,owner_user_id,display_name,created_at,updated_at)
        VALUES ('project','user_owner','Example','date','date');
      INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
        VALUES ('source','user_owner',0,printf('%064d',0),'key','ready','date','date','date');
      INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at)
        VALUES ('revision','project','source',1,'Example','main.tex','main.tex','date');
      INSERT INTO project_document_conditions VALUES ('project',1,'[]','date');
      INSERT INTO project_revision_changes VALUES ('change','project','revision',NULL,2,1,'Existing edit','date');
    `);
    const history = "SELECT * FROM project_revision_changes";
    const before = db.prepare(history).all();
    db.close();

    const migrated = new RendererDatabase(path);
    try {
      migrated.migrate();
      expect(migrated.raw.prepare(history).all()).toEqual(before);
      expect(
        migrated.raw
          .prepare("SELECT id, authoring_profile FROM project_revisions")
          .all(),
      ).toEqual([{ id: "revision", authoring_profile: null }]);
      expect(migrated.raw.prepare("PRAGMA foreign_key_check").all()).toEqual(
        [],
      );
    } finally {
      migrated.close();
    }
  });

  it("leaves both the migration marker and schema unchanged if a numbered migration fails", () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      database.raw.exec(`
        DROP INDEX idx_api_keys_active_rotation;
        ALTER TABLE api_keys DROP COLUMN rotation_root_id;
        DELETE FROM schema_migrations WHERE version=32;
        CREATE INDEX idx_api_keys_active_rotation ON api_keys(id);
      `);
      expect(() => database.migrate()).toThrow("already exists");
      expect(database.raw.isTransaction).toBe(false);
      expect(
        database.raw
          .prepare("SELECT 1 FROM schema_migrations WHERE version=32")
          .get(),
      ).toBeUndefined();
      expect(
        database.raw
          .prepare("PRAGMA table_info(api_keys)")
          .all()
          .map(({ name }) => name),
      ).not.toContain("rotation_root_id");
      database.raw.exec("DROP INDEX idx_api_keys_active_rotation");
      database.migrate();
      expect(
        database.raw
          .prepare("SELECT 1 FROM schema_migrations WHERE version=32")
          .get(),
      ).toBeDefined();
      expect(database.raw.prepare("PRAGMA foreign_key_check").all()).toEqual(
        [],
      );
    } finally {
      database.close();
    }
  });

  it("rejects a database from a newer application before running migrations", () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      const next = latestDatabaseMigration + 1;
      database.raw
        .prepare("INSERT INTO schema_migrations VALUES (?,?)")
        .run(next, new Date().toISOString());
      expect(() => database.migrate()).toThrow(
        `Database schema ${next} requires a newer application`,
      );
    } finally {
      database.close();
    }
  });
});

function legacyDatabase(): { path: string; db: DatabaseSync } {
  const root = mkdtempSync(join(tmpdir(), "latex-migration-test-"));
  roots.push(root);
  const path = join(root, "renderer.sqlite3");
  const db = new DatabaseSync(path);
  db.exec(initialSql);
  return { path, db };
}

function seedLegacyUsers(db: DatabaseSync): void {
  const insert = db.prepare(`INSERT INTO users
    (id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at,last_login_at)
    VALUES (?,?,?,?,?,?,1,'test',?,?,?)`);
  insert.run(
    "user_owner",
    "subject-owner",
    "owner@example.com",
    "Owner",
    "owner",
    "active",
    "2026-01-01T00:00:00Z",
    "2026-01-02T00:00:00Z",
    null,
  );
  insert.run(
    "user_disabled",
    "subject-disabled",
    "disabled@example.com",
    "Disabled",
    "admin",
    "disabled",
    "2026-01-03T00:00:00Z",
    "2026-01-04T00:00:00Z",
    "2026-01-05T00:00:00Z",
  );
}

function insertUser(
  db: DatabaseSync,
  id: string,
  subject: string | null,
  email: string,
): void {
  db.prepare(
    `INSERT INTO users
    (id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
    VALUES (?,?,?,'Invited','user','active',1,'test','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`,
  ).run(id, subject, email);
}
