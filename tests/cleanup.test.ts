import { execFile, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmod,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  brokenFontReferences,
  reviewExistingRetention,
  retentionFor,
  ProjectDraftOperations,
  ProjectOperations,
  ProjectStorage,
  RendererDatabase,
} from "@latex-renderer/database";
import {
  adminArtifactResponse,
  adminPreviewResponse,
} from "../apps/admin-api/src/services/artifacts.js";
import { AdminJobsService } from "../apps/admin-api/src/services/jobs.js";
import { AdminSourcesService } from "../apps/admin-api/src/services/sources.js";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import type { AdminDependencies } from "../apps/admin-api/src/types.js";
import { renderManifestInputFileBytesLimit } from "../packages/contracts/src/index.js";
import { latestDatabaseMigration } from "../packages/database/src/migrations.js";
import {
  readAuditDatabaseState,
  writeAuditCheckpoint,
} from "../deploy/scripts/audit-checkpoint.mjs";
import { protectBackupSources } from "../deploy/scripts/backup-source-protection.mjs";
import {
  cleanupRecords,
  readWorkRecords,
  saveWorkRecord,
} from "../deploy/scripts/management-work.mjs";
import { acquireMutationLockForPath } from "../deploy/scripts/mutation-lock.mjs";
import { applyMigrationsThrough } from "./fixtures/database-migrations.js";
import { sourceLimitZip } from "./helpers/source-limit-files.js";

const execFileAsync = promisify(execFile),
  roots: string[] = [];
const scheduledCleanupArgs = ["--schedule-cleanup-follow-up"];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

describe("scheduled cleanup", () => {
  it("reclaims abandoned intake workspaces before rollback without opening the database", async () => {
    const storage = await mkdtemp(join(tmpdir(), "rollback-intake-"));
    roots.push(storage);
    const intake = join(storage, ".zip-intake"),
      workspace = join(intake, "0", "work"),
      archive = join(storage, "sources", "source.zip");
    await mkdir(join(workspace, "inspection"), { recursive: true });
    await writeFile(join(workspace, "inspection", "main.tex"), "Staged");
    await writeFile(join(intake, "0", "reservation.json"), "{}");
    await mkdir(dirname(archive), { recursive: true });
    await writeFile(archive, "Published");
    const database = join(storage, "renderer.sqlite3");
    await execFileAsync(
      process.execPath,
      ["deploy/scripts/reclaim-zip-intake.mjs"],
      {
        env: { ...process.env, DATABASE_PATH: database, STORAGE_ROOT: storage },
      },
    );
    expect(await readdir(join(intake, "0"))).toEqual([]);
    await expect(readFile(archive, "utf8")).resolves.toBe("Published");
    await expect(stat(database)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("releases storage for expired Draft replies and retains active replies", async () => {
    const root = await mkdtemp(join(tmpdir(), "latex-cleanup-draft-replies-"));
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3");
    const storageRoot = join(root, "storage");
    await mkdir(storageRoot);
    const database = new RendererDatabase(databasePath);
    try {
      database.migrate();
      const record = {
        actorType: "oauth",
        actorId: "user_editor",
        draftOwnerUserId: "user_editor",
        operation: "remote_mcp.apply_project_changes",
        requestHash: "request-hash",
        resourceId: "2",
        responseCode: 202,
        responseJson: '{"version":2}',
      };
      database.transaction(() => {
        database.security.insertIdempotency({
          ...record,
          keyHash: "expired",
          createdAt: "2000-01-01T00:00:00.000Z",
          expiresAt: "2000-01-02T00:00:00.000Z",
        });
        database.security.insertIdempotency({
          ...record,
          keyHash: "active",
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        });
      });
      const retained = () =>
        database.raw
          .prepare(
            "SELECT key_hash AS key, draft_retained_bytes AS bytes FROM idempotency_records ORDER BY key_hash",
          )
          .all();
      expect(retained()).toEqual([
        { key: "active", bytes: 4_096 },
        { key: "expired", bytes: 4_096 },
      ]);
      await execFileAsync(
        process.execPath,
        [join(process.cwd(), "deploy/scripts/cleanup.mjs")],
        {
          env: {
            ...process.env,
            DATABASE_PATH: databasePath,
            STORAGE_ROOT: storageRoot,
          },
        },
      );
      expect(retained()).toEqual([{ key: "active", bytes: 4_096 }]);
    } finally {
      database.close();
    }
  });

  it("leaves expired Job artifacts intact when the schema upgrade is pending", async () => {
    const f = await cleanupBacklogFixture(1);
    try {
      f.db.raw.exec("ALTER TABLE jobs DROP COLUMN input_file_hashes_json");
      const artifact = {
        id: "retained-pdf",
        job_id: f.lastJob.id,
        type: "pdf",
        relative_path: "result.pdf",
        size: 1,
        sha256: "a".repeat(64),
        created_at: new Date(f.now).toISOString(),
      };
      f.db.artifacts.insert(artifact);
      const result = await f.runProcess({ clock: f.now });
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toContain("no such column: input_file_hashes_json");
      expect(await readFile(f.lastJob.path, "utf8")).toBe("x");
      expect(f.db.artifacts.recordedPdf(f.lastJob.id)).toMatchObject(artifact);
      expect(
        f.db.raw
          .prepare("SELECT status,deletion_status FROM jobs WHERE id=?")
          .get(f.lastJob.id),
      ).toEqual({
        status: "succeeded",
        deletion_status: "retained",
      });
    } finally {
      f.db.close();
    }
  });

  it("rechecks leases and policy, replays one page and audits only durable removals after interruption", async () => {
    const { db, now, storageRoot, lastJob, lastSource, runProcess, run } =
      await cleanupBacklogFixture(1);
    const admin = { type: "user", userId: "user", id: "user" };
    const hour = 3600000;
    const time = (h: number) => new Date(now + h * hour).toISOString();
    const review = (
      kind: "outputs" | "sources",
      planHash?: string,
      reason = "Capacity",
    ) =>
      reviewExistingRetention(
        db,
        admin,
        { role: "owner", kind, reason, planHash },
        storageRoot,
      );
    try {
      db.raw
        .prepare(
          "UPDATE jobs SET artifact_retention_hours=168,source_retention_hours=168,queued_at=?,source_id=?",
        )
        .run(time(-48), lastSource.id);
      db.raw
        .prepare("UPDATE sources SET render_retained_until=?,uploaded_at=?")
        .run(time(120), time(-48));
      db.raw
        .prepare(
          "INSERT INTO artifacts(id,job_id,type,relative_path,size,sha256,created_at) VALUES ('pdf',?,'pdf','result.pdf',1,?,?)",
        )
        .run(lastJob.id, "a".repeat(64), time(-48));
      db.settings.upsert("artifact_retention_hours", 24, "user", time(0));
      db.settings.upsert("source_retention_hours", 24, "user", time(0));
      const first = await review("outputs");
      expect(first).toMatchObject({
        changed: 1,
        expiresNow: 1,
        freedBytes: 0,
        estimatedReleaseBytes: 1,
        affectedUsers: ["user"],
      });
      db.settings.setUserRetention("user", "artifact_retention_hours", 12);
      await expect(review("outputs", first.planHash)).rejects.toMatchObject({
        code: "RETENTION_CHANGED",
      });
      const output = await review("outputs");
      expect(output.entries[0]).toMatchObject({
        currentRetention: { deadline: time(120), origin: "unknown" },
        proposedExpiresAt: time(-36),
        proposedRetention: {
          deadline: time(-36),
          origin: "user",
          reasons: ["user"],
        },
      });
      const source = await review("sources");
      db.raw
        .prepare("INSERT INTO source_download_leases VALUES('lease',?,?)")
        .run(lastSource.id, time(1));
      await expect(review("sources", source.planHash)).rejects.toMatchObject({
        code: "RETENTION_CHANGED",
      });
      expect((await review("sources")).entries[0]?.reasons).toContain(
        "download_lease",
      );
      db.raw.exec("DELETE FROM source_download_leases");
      const next = await review("sources");
      expect(next).toMatchObject({ changed: 1, estimatedReleaseBytes: 1 });
      const applied = await review("outputs", output.planHash);
      expect(await review("outputs", output.planHash)).toEqual(applied);
      const job = db.jobs.get(lastJob.id);
      if (!job) throw new Error("Missing reviewed job");
      expect(
        retentionFor(db, {
          kind: "job",
          row: job,
          stages: undefined,
          hours: 24,
        }),
      ).toEqual(output.entries[0]?.proposedRetention);
      await expect(
        review("outputs", output.planHash, "Changed"),
      ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
      const sourceResult = await review("sources", next.planHash);
      expect(sourceResult.entries[0]).toMatchObject({
        proposedExpiresAt: time(-24),
        proposedRetention: {
          deadline: time(-24),
          origin: "host",
          reasons: ["host"],
        },
      });
      expect(retentionFor(db, { kind: "source", id: lastSource.id })).toEqual(
        sourceResult.entries[0]?.proposedRetention,
      );
      const collected = () =>
        db.raw
          .prepare(
            "SELECT target_type,json_extract(metadata_json,'$.freedBytes') bytes,json_extract(metadata_json,'$.reason') reason FROM audit_logs WHERE action='retention.collected' ORDER BY target_type",
          )
          .all();
      expect((await runProcess({ stopDuring: "jobs" })).signal).toBe("SIGKILL");
      expect(collected()).toEqual([]);
      expect(db.raw.prepare("SELECT id FROM artifacts").get()).toBeDefined();
      // A reference acquired after apply still blocks the collector on restart.
      db.raw
        .prepare("INSERT INTO source_refs VALUES ('late',?,'user',?,?,NULL)")
        .run(lastSource.id, time(0), time(1));
      await run();
      expect(collected()).toEqual([
        { target_type: "job", bytes: 1, reason: "Capacity" },
      ]);
      expect(await readFile(lastSource.path, "utf8")).toBe("x");
      db.raw
        .prepare("UPDATE source_refs SET revoked_at=? WHERE id='late'")
        .run(time(0));
      await run();
      expect(collected()).toEqual(
        ["job", "source"].map((target_type) => ({
          target_type,
          bytes: 1,
          reason: "Capacity",
        })),
      );
      expect(await review("sources", next.planHash)).toEqual(sourceResult);
      await expect(stat(lastSource.path)).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(stat(lastJob.path)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      db.close();
    }
  });

  it.each(["user", "host"] as const)(
    "keeps the winning %s origin when shortening a shared Source",
    async (origin) => {
      const { db, lastSource, storageRoot, addJob, now } =
        await cleanupBacklogFixture(1);
      const time = (hours: number) =>
        new Date(now + hours * 3600000).toISOString();
      const actor = { type: "user", id: "user", userId: "user" };
      const review = (planHash?: string) =>
        reviewExistingRetention(
          db,
          actor,
          { kind: "sources", role: "owner", reason: "Space", planHash },
          storageRoot,
        );
      try {
        db.raw
          .prepare(
            "UPDATE jobs SET source_id=?,queued_at=?,source_retention_hours=168,source_origin='host'",
          )
          .run(lastSource.id, time(-48));
        db.raw
          .prepare(
            "UPDATE sources SET render_retained_until=?,render_origin='host'",
          )
          .run(time(120));
        // A newer, shorter admission can outlast the revised older one.
        if (origin === "host") {
          const recent = await addJob(2, time(-1));
          db.raw
            .prepare(
              "UPDATE jobs SET source_id=?,queued_at=?,source_retention_hours=12,source_origin='host' WHERE id=?",
            )
            .run(lastSource.id, time(-1), recent.id);
        }
        db.settings.setUserRetention("user", "source_retention_hours", 24);
        const plan = await review();
        const deadline = time(origin === "user" ? -24 : 11);
        expect(plan.entries[0]).toMatchObject({
          currentRetention: { deadline: time(120), origin: "host" },
          proposedRetention: { deadline, origin },
          reasons: [],
        });
        await review(plan.planHash);
        expect(
          retentionFor(db, { kind: "source", id: lastSource.id }),
        ).toMatchObject({ deadline, origin });
      } finally {
        db.close();
      }
    },
  );

  it("uses the latest shared admission and refuses a new draft, revision or worker reference", async () => {
    const { db, lastSource, addJob, storageRoot, now } =
      await cleanupBacklogFixture(1);
    const admin = { type: "user", userId: "user", id: "user" };
    const time = (hours: number) =>
      new Date(now + hours * 3600000).toISOString();
    const review = (planHash?: string) =>
      reviewExistingRetention(
        db,
        admin,
        {
          kind: "sources",
          role: "owner",
          userId: "user",
          planHash,
          reason: "Space",
        },
        storageRoot,
      );
    try {
      const newer = await addJob(2, time(-1));
      db.raw
        .prepare(
          "UPDATE jobs SET source_id=?,queued_at=completed_at,source_retention_hours=168",
        )
        .run(lastSource.id);
      db.raw
        .prepare(
          "UPDATE sources SET render_retained_until=?,uploaded_at=?,paths_json=?",
        )
        .run(time(167), time(-48), '["main.tex"]');
      db.settings.setUserRetention("user", "source_retention_hours", 24);
      const plan = await review();
      expect(plan.entries[0]?.proposedExpiresAt).toBe(time(23));
      expect(plan.estimatedReleaseBytes).toBe(0);
      db.raw
        .prepare("UPDATE jobs SET status='running' WHERE id=?")
        .run(newer.id);
      await expect(review(plan.planHash)).rejects.toMatchObject({
        code: "RETENTION_CHANGED",
      });
      expect((await review()).entries[0]?.reasons).toEqual(
        expect.arrayContaining(["job_reference", "job_lease"]),
      );
      db.raw
        .prepare("UPDATE jobs SET status='succeeded' WHERE id=?")
        .run(newer.id);
      const projects = new ProjectOperations(db);
      const { id } = projects.create(admin, "Shared");
      const before = await review();
      projects.attachRevision(admin, {
        projectId: id,
        sourceId: lastSource.id,
        entrypoint: "main.tex",
        displayName: "Saved",
        originalFilename: "source.zip",
        outputs: ["pdf"],
      });
      db.raw
        .prepare(
          `INSERT INTO project_drafts(project_id,version,entrypoint,engine,outputs_json,created_at,updated_at)
        VALUES (?,1,'main.tex','lualatex','["pdf"]',?,?)`,
        )
        .run(id, time(0), time(0));
      db.raw
        .prepare(
          "INSERT INTO project_draft_files(project_id,path,source_id,source_path) VALUES (?,'main.tex',?,'main.tex')",
        )
        .run(id, lastSource.id);
      await expect(review(before.planHash)).rejects.toMatchObject({
        code: "RETENTION_CHANGED",
      });
      expect((await review()).entries[0]?.reasons).toEqual([
        "revision_reference",
        "draft_reference",
      ]);
      expect(db.sources.get(lastSource.id)?.render_retained_until).toBe(
        time(167),
      );
    } finally {
      db.close();
    }
  });

  it("requires a fresh plan for each bounded page, skips owner data and refuses expired plans", async () => {
    const { db, storageRoot } = await cleanupBacklogFixture(27);
    const actor = { type: "user", userId: "admin", id: "admin" };
    try {
      db.users.insertInvitation({
        id: "admin",
        displayName: "Admin",
        role: "admin",
        createdBy: "user",
        timestamp: new Date().toISOString(),
      });
      db.raw.exec("UPDATE sources SET render_retained_until=expires_at");
      const scope = { kind: "sources", role: "admin" } as const;
      const first = await reviewExistingRetention(
        db,
        actor,
        scope,
        storageRoot,
      );
      expect(first.entries).toHaveLength(25);
      expect(first.entries[0]?.reasons).toContain("owner_required");
      expect(first.changed).toBe(0);
      if (!first.nextCursor) throw new Error("Missing cursor");
      const next = await reviewExistingRetention(
        db,
        actor,
        { ...scope, cursor: first.nextCursor },
        storageRoot,
      );
      expect(next.entries).toHaveLength(2);
      expect(next.nextCursor).toBeNull();
      db.raw
        .prepare(
          "UPDATE idempotency_records SET expires_at='2000-01-01T00:00:00.000Z' WHERE key_hash=?",
        )
        .run(first.planHash);
      await expect(
        reviewExistingRetention(
          db,
          actor,
          { ...scope, planHash: first.planHash, reason: "Capacity" },
          storageRoot,
        ),
      ).rejects.toMatchObject({ code: "RETENTION_CHANGED" });
    } finally {
      db.close();
    }
  });

  it("uses recorded one-off, Source and Project deadlines for availability and cleanup", async () => {
    const f = await cleanupBacklogFixture(1);
    const { db, now } = f;
    const day = 86_400_000;
    const iso = (time: number) => new Date(time).toISOString();
    const actor = { type: "user", id: "user", userId: "user" };
    const principal = db.webPrincipals.ensure(actor.userId);
    const source = await f.addSource(1, iso(now + 3_600_000));
    const projectSource = await f.addSource(2, iso(now + 3_600_000));
    db.raw
      .prepare("UPDATE sources SET paths_json='[\"main.tex\"]' WHERE id=?")
      .run(projectSource.id);
    const projects = new ProjectOperations(db);
    const project = projects.create(actor, "Retention split");
    const revision = projects.attachRevision(actor, {
      projectId: project.id,
      sourceId: projectSource.id,
      entrypoint: "main.tex",
      displayName: "Saved",
      originalFilename: "source.zip",
      outputs: ["pdf"],
    });
    db.raw.exec("DELETE FROM jobs");
    const queue = (
      id: string,
      sourceId: string,
      timestamp: string,
      projectRevisionId?: string,
    ) => {
      expect(
        db.jobs.insertQueued({
          id,
          sourceId,
          timestamp,
          userId: actor.userId,
          serviceAccountId: principal.service_account_id,
          apiKeyId: principal.api_key_id,
          rendererVersion: "test",
          entrypoint: "main.tex",
          reservedOutputBytes: 0,
          ...(projectRevisionId === undefined ? {} : { projectRevisionId }),
        }),
      ).toBe(1);
    };
    const oneOff = `job_${"a".repeat(32)}`;
    const saved = `job_${"b".repeat(32)}`;
    try {
      queue(oneOff, source.id, iso(now));
      queue(saved, projectSource.id, iso(now), revision.id);
      for (const id of [oneOff, saved]) {
        const completedAt = iso(now + day);
        db.transitionJob(id, ["queued"], "succeeded", {
          completed_at: completedAt,
        });
        for (const [type, path] of [
          ["pdf", "result.pdf"],
          ["log", "compile.log"],
        ] as const) {
          const file = join(f.storageRoot, "jobs", id, "output", path);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, "x");
          db.raw
            .prepare(
              `INSERT INTO artifacts(id,job_id,type,relative_path,size,sha256,created_at)
            VALUES (?,?,?,?,1,?,?)`,
            )
            .run(id + type, id, type, path, "a".repeat(64), completedAt);
        }
      }
      expect(
        db.artifacts.listDownloadable(oneOff, { now: now + 8 * day - 1 }),
      ).toHaveLength(2);
      expect(
        db.artifacts.listDownloadable(oneOff, {
          now: now + 8 * day,
          retentionHours: 1000,
        }),
      ).toEqual([]);
      expect(
        db.artifacts
          .listDownloadable(saved, { now: now + 8 * day, retentionHours: 1 })
          .map((artifact) => artifact.type),
      ).toEqual(["pdf"]);
      expect(
        db.artifacts.listDownloadable(saved, { now: now + 31 * day }),
      ).toEqual([]);
      expect(
        db.sources.getOwnedReady(
          source.id,
          actor.userId,
          iso(now + 7 * day - 1),
        ),
      ).toBeDefined();
      expect(
        db.sources.getOwnedReady(source.id, actor.userId, iso(now + 7 * day)),
      ).toBeUndefined();
      expect(
        db.sources.getOwnedReady(
          projectSource.id,
          actor.userId,
          iso(now + 31 * day),
        ),
      ).toBeDefined();

      const cleanup = await f.runProcess({ clock: now + 7 * day });
      expect(cleanup.code).toBe(0);
      expect(db.sources.get(source.id)?.status).toBe("deleted");
      expect(db.jobs.get(oneOff)?.status).toBe("succeeded");
      expect((await f.runProcess({ clock: now + 8 * day })).code).toBe(0);
      expect(db.jobs.get(oneOff)?.status).toBe("deleted");
      expect(db.jobs.get(saved)?.status).toBe("succeeded");
      const savedOutput = join(f.storageRoot, "jobs", saved, "output");
      await expect(
        stat(join(savedOutput, "compile.log")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        readFile(join(savedOutput, "result.pdf"), "utf8"),
      ).resolves.toBe("x");
      expect((await f.runProcess({ clock: now + 31 * day })).code).toBe(0);
      expect(db.jobs.get(saved)?.status).toBe("deleted");
      expect(db.sources.get(projectSource.id)?.status).toBe("ready");
    } finally {
      db.close();
    }
  });

  it("retires an omitted log without charging the restored PDF twice", async () => {
    const { db, now, lastJob, runProcess } = await cleanupBacklogFixture(1);
    try {
      const timestamp = new Date(now).toISOString();
      db.raw
        .prepare(
          "UPDATE jobs SET completed_at=?,artifact_retention_hours=24,log_retention_hours=1,output_size=8 WHERE id=?",
        )
        .run(timestamp, lastJob.id);
      for (const [type, path, available] of [
        ["pdf", "result.pdf", 1],
        ["log", "compile.log", 0],
      ] as const)
        db.raw
          .prepare(
            "INSERT INTO artifacts(id,job_id,type,relative_path,size,sha256,created_at,storage_available) VALUES (?,?,?,?,8,?,?,?)",
          )
          .run(
            type,
            lastJob.id,
            type,
            path,
            "a".repeat(64),
            timestamp,
            available,
          );
      expect((await runProcess({ clock: now + 3600000 })).code).toBe(0);
      expect(
        db.raw
          .prepare("SELECT type FROM artifacts WHERE job_id=?")
          .all(lastJob.id),
      ).toEqual([{ type: "pdf" }]);
      expect(db.jobs.get(lastJob.id)?.output_size).toBe(8);
    } finally {
      db.close();
    }
  });

  it.each([false, true])(
    "cleans expired auxiliary files while respecting leases (selected final: %s)",
    async (final) => {
      const { db, now, lastJob, lastSource, storageRoot, runProcess } =
        await cleanupBacklogFixture(1);
      const hour = 3_600_000;
      const completedAt = final ? now - 3 * hour : now;
      const time = (hours: number) =>
        new Date(completedAt + hours * hour).toISOString();
      const { id } = lastJob;
      try {
        db.raw
          .prepare("UPDATE sources SET expires_at=? WHERE id=?")
          .run(time(720), lastSource.id);
        db.raw
          .prepare(
            `UPDATE jobs SET completed_at=?,artifact_retention_hours=?,
        auxiliary_retention_hours=1,log_retention_hours=?,output_size=5 WHERE id=?`,
          )
          .run(time(0), final ? 1 : 720, final ? 4 : 1, id);
        const root = join(storageRoot, "jobs", id);
        const paths = {
          pdf: join(root, "output", "result.pdf"),
          svg: join(root, "outputs", "2", "svg/objects/math-000001.svg"),
          svg_manifest: join(root, "outputs", "2", "svg/manifest.json"),
          log: join(root, "outputs", "2", "svg/compile.log"),
          preview: join(root, "outputs", "3", "previews/page-1.png"),
        };
        for (const [type, relativePath, generation] of [
          ["pdf", "result.pdf", null],
          ["svg", "svg/objects/math-000001.svg", 2],
          ["svg_manifest", "svg/manifest.json", 2],
          ["log", "svg/compile.log", 2],
          ["preview", "previews/page-1.png", 3],
        ] as const) {
          await mkdir(dirname(paths[type]), { recursive: true });
          await writeFile(paths[type], "x");
          db.artifacts.insert({
            id: type,
            job_id: id,
            type,
            relative_path: relativePath,
            storage_generation: generation,
            size: 1,
            sha256: "a".repeat(64),
            created_at: time(0),
          });
        }
        if (final) {
          const actor = {
            type: "user",
            id: "user",
            userId: "user",
            role: "owner",
          } as const;
          const projects = new ProjectOperations(db);
          const project = projects.create(actor, "Retained outputs");
          db.raw
            .prepare(
              "UPDATE sources SET paths_json='[\"main.tex\"]' WHERE id=?",
            )
            .run(lastSource.id);
          const revision = projects.attachRevision(actor, {
            projectId: project.id,
            sourceId: lastSource.id,
            entrypoint: "main.tex",
            displayName: "Saved",
            originalFilename: "source.zip",
            outputs: ["pdf", "svg"],
          });
          db.raw
            .prepare("INSERT INTO project_final_versions VALUES (?,?,?)")
            .run(project.id, id, time(0));
          db.raw
            .prepare(
              `UPDATE jobs SET source_id=?,project_revision_id=?,was_project_final=1
          WHERE id=?`,
            )
            .run(lastSource.id, revision.id, id);
          db.raw
            .prepare(
              `INSERT INTO project_final_version_artifacts
          SELECT ?,relative_path,id,type,size,sha256,storage_generation FROM artifacts
          WHERE job_id=? AND type IN ('pdf','svg','svg_manifest')`,
            )
            .run(project.id, id);

          const deps = { database: db, storageRoot } as AdminDependencies;
          expect(
            new AdminSystemService(deps).previewRetention(
              "project_artifact_retention_hours",
              24,
            ),
          ).toMatchObject({ proposedValue: 24, existingItemsChanged: 0 });
          expect(new AdminJobsService(deps).get(id)).toMatchObject({
            retention_expires_at: null,
            artifacts_available: true,
            artifacts: [
              { type: "pdf" },
              { type: "svg_manifest" },
              { type: "svg" },
            ],
            previews: [],
          });
          for (const path of [
            "result.pdf",
            "svg/manifest.json",
            "svg/objects/math-000001.svg",
          ]) {
            const response = adminArtifactResponse(
              deps,
              actor,
              id,
              path,
              false,
              false,
            );
            expect(response.status).toBe(200);
            await expect(response.text()).resolves.toBe("x");
          }
          expect(() =>
            adminArtifactResponse(
              deps,
              actor,
              id,
              "svg/compile.log",
              false,
              false,
            ),
          ).toThrow(
            expect.objectContaining({
              code: "ARTIFACT_NOT_AVAILABLE",
              status: 410,
            }),
          );
          await expect(
            adminPreviewResponse(
              deps,
              actor,
              id,
              "page-1.png",
              new AbortController().signal,
            ),
          ).rejects.toMatchObject({ code: "PREVIEW_EXPIRED", status: 410 });

          db.artifacts.createLease({
            id: "pdf-download",
            jobId: id,
            artifactId: "pdf",
            createdAt: time(0.9),
            expiresAt: time(3),
          });
        }
        db.artifacts.createLease({
          id: "log-download",
          jobId: id,
          artifactId: "log",
          createdAt: time(0.9),
          expiresAt: time(2),
        });
        expect((await runProcess({ clock: completedAt + hour - 1 })).code).toBe(
          0,
        );
        await expect(readFile(paths.preview, "utf8")).resolves.toBe("x");
        const first = await runProcess({ clock: completedAt + hour });
        expect(first.code).toBe(0);
        expect(JSON.parse(first.stdout)).toMatchObject({
          auxiliaryArtifactsDeleted: 1,
          artifactsDeleted: 0,
        });
        await expect(stat(paths.preview)).rejects.toMatchObject({
          code: "ENOENT",
        });
        await expect(readFile(paths.log, "utf8")).resolves.toBe("x");
        expect(db.jobs.get(id)?.output_size).toBe(4);
        expect(
          db.artifacts
            .listDownloadable(id, { now: completedAt + hour })
            .map(({ type }) => type),
        ).toEqual(["pdf", "svg_manifest", "svg"]);

        const second = await runProcess({
          clock: final ? now : completedAt + 2 * hour,
        });
        expect(second.code).toBe(0);
        expect(JSON.parse(second.stdout)).toMatchObject({
          auxiliaryArtifactsDeleted: 1,
          artifactsDeleted: 0,
        });
        await expect(stat(paths.log)).rejects.toMatchObject({ code: "ENOENT" });
        for (const path of [paths.pdf, paths.svg, paths.svg_manifest])
          await expect(readFile(path, "utf8")).resolves.toBe("x");
        expect(db.jobs.get(id)).toMatchObject({
          status: "succeeded",
          output_size: 3,
        });
        expect(
          db.raw
            .prepare("SELECT type FROM artifacts WHERE job_id=? ORDER BY type")
            .all(id),
        ).toEqual([{ type: "pdf" }, { type: "svg" }, { type: "svg_manifest" }]);
      } finally {
        db.close();
      }
    },
  );

  it("applies SQLite retention to new jobs and keeps old artifact, Source and history deadlines", async () => {
    const f = await cleanupBacklogFixture(1);
    const { db, now } = f;
    const hour = 3_600_000;
    const iso = (time: number) => new Date(time).toISOString();
    try {
      const principal = db.webPrincipals.ensure("user");
      let nextIndex = 1;
      async function add() {
        const index = nextIndex++;
        const source = await f.addSource(index + 1, iso(now + hour));
        const jobId = `job_${index.toString().padStart(32, "a")}`;
        expect(
          db.jobs.insertQueued({
            id: jobId,
            sourceId: source.id,
            userId: "user",
            serviceAccountId: principal.service_account_id,
            apiKeyId: principal.api_key_id,
            rendererVersion: "test",
            entrypoint: "main.tex",
            timestamp: iso(now),
            reservedOutputBytes: 0,
          }),
        ).toBe(1);
        db.transitionJob(jobId, ["queued"], "succeeded", {
          completed_at: iso(now),
        });
        const output = join(f.storageRoot, "jobs", jobId, "output");
        for (const [type, path] of [
          ["pdf", "result.pdf"],
          ["preview", "previews/page-1.png"],
          ["log", "compile.log"],
        ] as const) {
          const file = join(output, path);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, "x");
          db.raw
            .prepare(
              `INSERT INTO artifacts(id,job_id,type,relative_path,size,sha256,created_at)
            VALUES (?,?,?,?,1,?,?)`,
            )
            .run(jobId + type, jobId, type, path, "a".repeat(64), iso(now));
        }
        return { jobId, source, output };
      }
      const before = await add();
      const overrides = {
        artifact_retention_hours: 10,
        preview_retention_hours: 2,
        log_retention_hours: 3,
        source_retention_hours: 4,
        job_history_retention_days: 1,
      };
      for (const [key, value] of Object.entries(overrides))
        db.settings.upsert(key, value, "admin", iso(now));
      const after = await add();
      const removed = await add();
      expect(db.jobs.markDeleting(removed.jobId, iso(now))).toBe(1);
      const history = () =>
        db.jobs.listOwnedPage("user", { history: true }).items;
      expect(history().map((r) => r.id)).not.toContain(removed.jobId);

      const types = (id: string, elapsedHours: number) =>
        db.artifacts
          .listDownloadable(id, { now: now + elapsedHours * hour })
          .map((a) => a.type)
          .sort();
      // Read both resources before cleanup, including the exact boundaries.
      db.settings.upsert("artifact_retention_hours", 4, "admin", iso(now));
      db.settings.upsert("source_retention_hours", 10, "admin", iso(now));
      const longerInput = await add();
      for (const [job, hours, pdf, input] of [
        [after, 1, true, true],
        [after, 4, true, false],
        [longerInput, 4, false, true],
        [longerInput, 10, false, false],
      ] as const) {
        expect(types(job.jobId, hours).includes("pdf")).toBe(pdf);
        expect(
          !!db.sources.getOwnedReady(
            job.source.id,
            "user",
            iso(now + hours * hour),
          ),
        ).toBe(input);
      }
      expect(types(before.jobId, 10)).toEqual(["log", "pdf", "preview"]);
      expect(types(after.jobId, 2)).toEqual(["log", "pdf"]);
      expect(types(after.jobId, 3)).toEqual(["pdf"]);
      expect(types(after.jobId, 10)).toEqual([]);
      expect(
        db.sources.getOwnedReady(after.source.id, "user", iso(now + 4 * hour)),
      ).toBeUndefined();
      expect(
        db.sources.getOwnedReady(before.source.id, "user", iso(now + 4 * hour)),
      ).toBeDefined();

      expect((await f.runProcess({ clock: now + 10 * hour })).code).toBe(0);
      expect(db.jobs.get(after.jobId)?.status).toBe("deleted");
      expect(
        history().find((r) => r.id === after.jobId)?.history_expired_at,
      ).toEqual(iso(now + 10 * hour));
      const expired = () =>
        new ProjectOperations(db).history(
          { userId: "user", type: "user", id: "user" },
          { status: "expired" },
        ).items;
      expect(expired().find((job) => job.id === after.jobId)).toMatchObject({
        status: "expired",
        detailAccess: "expired",
        revisionId: null,
      });
      expect(expired().map((job) => job.id)).not.toContain(removed.jobId);
      expect(history().map((r) => r.id)).not.toContain(removed.jobId);
      expect(
        db.jobs.listOwnedPage("user").items.map((r) => r.id),
      ).not.toContain(after.jobId);
      expect(db.jobs.listOwned("user").map((r) => r.id)).not.toContain(
        after.jobId,
      );
      expect(db.sources.get(after.source.id)?.status).toBe("deleted");
      await expect(stat(after.output)).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(stat(after.source.path)).rejects.toMatchObject({
        code: "ENOENT",
      });

      for (const key of Object.keys(overrides)) db.settings.delete(key);
      expect((await f.runProcess({ clock: now + 35 * hour })).code).toBe(0);
      expect(db.jobs.get(after.jobId)).toBeUndefined();
      expect(history().map((r) => r.id)).not.toContain(after.jobId);
      expect(expired().map((job) => job.id)).not.toContain(after.jobId);
      expect(db.jobs.get(before.jobId)?.status).toBe("succeeded");
      expect(db.sources.get(before.source.id)?.status).toBe("ready");
      await expect(
        readFile(join(before.output, "result.pdf"), "utf8"),
      ).resolves.toBe("x");
      await expect(readFile(before.source.path, "utf8")).resolves.toBe("x");
    } finally {
      db.close();
    }
  });

  it("bounds collection of policy ordering records and keeps groups with unfinished Jobs", async () => {
    const { db, lastJob, runProcess, now } = await cleanupBacklogFixture(1);
    try {
      const actor = { type: "user", userId: "user", id: "user" };
      const project = new ProjectOperations(db).create(actor, "Ordering");
      db.raw
        .prepare("UPDATE jobs SET status='queued' WHERE id=?")
        .run(lastJob.id);
      db.raw
        .prepare(
          "INSERT INTO job_output_policies(job_id,policy_id,mode,immediate) VALUES (?,'active','latest',0)",
        )
        .run(lastJob.id);
      const insert = db.raw.prepare(
        "INSERT INTO output_policy_order VALUES(?,?,1)",
      );
      insert.run("active", project.id);
      for (let i = 0; i < 101; i++) insert.run(`obsolete-${i}`, project.id);
      expect((await runProcess({ clock: now })).code).toBe(0);
      expect(
        db.raw.prepare("SELECT policy_id FROM output_policy_order").all(),
      ).toHaveLength(2);
      expect((await runProcess({ clock: now })).code).toBe(0);
      expect(
        db.raw.prepare("SELECT policy_id FROM output_policy_order").all(),
      ).toEqual([{ policy_id: "active" }]);
    } finally {
      db.close();
    }
  });

  it("keeps a Source archive until its later original deadline", async () => {
    const { db, now, addSource, runProcess } = await cleanupBacklogFixture(1);
    const hour = 3_600_000;
    const originalExpiry = now + 24 * hour;
    try {
      const source = await addSource(1, new Date(originalExpiry).toISOString());
      db.raw
        .prepare("UPDATE sources SET render_retained_until=? WHERE id=?")
        .run(new Date(now + hour).toISOString(), source.id);

      expect((await runProcess({ clock: now + 2 * hour })).code).toBe(0);
      expect(db.sources.get(source.id)?.status).toBe("ready");
      await expect(readFile(source.path, "utf8")).resolves.toBe("x");

      expect((await runProcess({ clock: originalExpiry })).code).toBe(0);
      expect(db.sources.get(source.id)?.status).toBe("deleted");
      await expect(stat(source.path)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      db.close();
    }
  });

  it.each([false, true])(
    "deletes a valid unreferenced Source after its effective deadline (archive recheck scheduled: %s)",
    async (scheduledRecheck) => {
      const {
        db,
        now,
        lastSource: source,
        run,
      } = await cleanupBacklogFixture(1);
      const hour = 3_600_000;
      const deadline = now + hour;
      const archive = sourceLimitZip(1);
      try {
        await writeFile(source.path, archive);
        db.raw
          .prepare(
            "UPDATE sources SET size=?,sha256=?,uploaded_at=?,render_retained_until=? WHERE id=?",
          )
          .run(
            archive.length,
            createHash("sha256").update(archive).digest("hex"),
            new Date(now - 48 * hour).toISOString(),
            new Date(deadline).toISOString(),
            source.id,
          );

        expect(await run({ clock: deadline - 1 })).toMatchObject({
          sourcesDeleted: 0,
          itemFailureCount: 0,
        });
        expect(db.sources.get(source.id)?.status).toBe("ready");
        await expect(readFile(source.path)).resolves.toEqual(archive);

        if (scheduledRecheck) {
          db.raw
            .prepare(
              "UPDATE sources SET updated_at=?,deletion_next_attempt_at=? WHERE id=?",
            )
            .run(
              new Date(deadline).toISOString(),
              new Date(deadline + 24 * hour).toISOString(),
              source.id,
            );
        }
        expect(
          await run({
            clock: deadline + 1,
            sourceVerificationFailure: { id: source.id, code: "EIO" },
          }),
        ).toMatchObject({ sourcesDeleted: 1, itemFailureCount: 0 });
        expect(db.sources.get(source.id)).toMatchObject({
          status: "deleted",
          deletion_status: "deleted",
          deletion_origin: "automatic",
        });
        await expect(stat(source.path)).rejects.toMatchObject({
          code: "ENOENT",
        });
      } finally {
        db.close();
      }
    },
  );

  it("keeps the original Source deadline after cleaning its last pre-041 Job", async () => {
    const { db, now, lastJob, lastSource, run } = await cleanupBacklogFixture(
      1,
      40,
    );
    const hour = 3_600_000;
    const deadline = now + 24 * hour;
    const expiresAt = new Date(deadline).toISOString();
    vi.stubEnv("ARTIFACT_RETENTION_HOURS", "24");
    try {
      db.raw
        .prepare("UPDATE sources SET expires_at=? WHERE id=?")
        .run(expiresAt, lastSource.id);
      db.raw
        .prepare("UPDATE jobs SET source_id=?,completed_at=? WHERE id=?")
        .run(
          lastSource.id,
          new Date(now - 23 * hour).toISOString(),
          lastJob.id,
        );
      db.migrate();
      expect(
        db.raw
          .prepare("SELECT source_retention_hours FROM jobs WHERE id=?")
          .get(lastJob.id),
      ).toEqual({ source_retention_hours: null });
      expect(db.sources.get(lastSource.id)?.render_retained_until).toBeNull();

      expect(await run({ clock: now + hour })).toMatchObject({
        artifactsDeleted: 1,
        sourcesDeleted: 0,
      });
      expect(db.jobs.get(lastJob.id)?.status).toBe("deleted");
      expect(
        db.sources.getOwnedReady(
          lastSource.id,
          "user",
          new Date(now + hour).toISOString(),
        ),
      ).toMatchObject({ expires_at: expiresAt });
      await expect(readFile(lastSource.path, "utf8")).resolves.toBe("x");
      expect(await run({ clock: deadline })).toMatchObject({
        sourcesDeleted: 1,
      });
      expect(db.sources.get(lastSource.id)).toMatchObject({
        status: "deleted",
        deletion_origin: "automatic",
      });
      await expect(stat(lastSource.path)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });

  it("preserves schema-32 administrator deletions with pruned audits and restores known automatic claims", async () => {
    const { db, now, addSource, run } = await cleanupBacklogFixture(1, 32);
    const hour = 3_600_000;
    const claimAt = new Date(now).toISOString();
    const cleanupAt = new Date(now + hour).toISOString();
    const expiresAt = new Date(now + 24 * hour).toISOString();
    const archive = sourceLimitZip(1);
    const digest = createHash("sha256").update(archive).digest("hex");
    try {
      const pruned = await addSource(1, expiresAt);
      const audited = await addSource(2, expiresAt);
      const pending = await addSource(3, expiresAt);
      const automatic = await addSource(4, expiresAt);
      const requestDeletion = db.raw.prepare(
        `UPDATE sources SET status='deleting',deletion_status='pending',
         size=?,sha256=?,uploaded_at=?,updated_at=? WHERE id=?`,
      );
      for (const source of [pruned, audited, pending]) {
        await writeFile(source.path, archive);
        db.transaction(() => {
          requestDeletion.run(
            archive.length,
            digest,
            claimAt,
            claimAt,
            source.id,
          );
          db.audit({
            actorType: "user",
            actorId: "user",
            action: "admin.source.deleted",
            targetType: "source",
            targetId: source.id,
            result: "requested",
          });
        });
      }
      db.raw
        .prepare(
          `UPDATE sources SET deletion_status='deleting',deletion_attempts=1
        WHERE id IN (?,?)`,
        )
        .run(pruned.id, audited.id);
      expect(
        db.raw
          .prepare("DELETE FROM audit_logs WHERE target_id IN (?,?)")
          .run(pruned.id, pending.id).changes,
      ).toBe(2);

      db.migrate();
      expect(
        db.raw
          .prepare(
            "SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1",
          )
          .get(),
      ).toEqual({ version: latestDatabaseMigration });
      expect(db.sources.get(pruned.id)).toMatchObject({
        status: "deleting",
        deletion_status: "deleting",
        deletion_origin: "unknown",
      });
      await writeFile(automatic.path, archive);
      db.raw
        .prepare(
          `UPDATE sources SET status='deleting',deletion_status='deleting',
        deletion_origin='automatic',size=?,sha256=?,uploaded_at=? WHERE id=?`,
        )
        .run(archive.length, digest, claimAt, automatic.id);

      // Hold deletion during recovery so an intact archive could expose a mistaken restore.
      db.raw
        .prepare("INSERT INTO source_download_leases VALUES ('lease',?,?)")
        .run(pruned.id, cleanupAt);
      expect(await run({ clock: now })).toMatchObject({
        sourcesDeleted: 3,
        itemFailureCount: 0,
      });
      expect(
        db.sources.getOwnedReady(automatic.id, "user", claimAt),
      ).toMatchObject({
        status: "ready",
        deletion_status: "retained",
        deletion_origin: null,
      });
      await expect(readFile(automatic.path)).resolves.toEqual(archive);
      expect(
        db.sources.getOwnedReady(pruned.id, "user", claimAt),
      ).toBeUndefined();
      expect(db.sources.get(pruned.id)).toMatchObject({
        status: "deleting",
        deletion_status: "deleting",
        deletion_origin: "unknown",
      });
      await expect(readFile(pruned.path)).resolves.toEqual(archive);
      for (const source of [audited, pending]) {
        expect(db.sources.get(source.id)).toMatchObject({
          status: "deleted",
          deletion_origin: "explicit",
        });
        await expect(stat(source.path)).rejects.toMatchObject({
          code: "ENOENT",
        });
      }

      expect(await run({ clock: now + hour })).toMatchObject({
        sourcesDeleted: 1,
        itemFailureCount: 0,
      });
      expect(
        db.sources.getOwnedReady(pruned.id, "user", cleanupAt),
      ).toBeUndefined();
      expect(db.sources.get(pruned.id)).toMatchObject({
        status: "deleted",
        deletion_origin: "unknown",
      });
      await expect(stat(pruned.path)).rejects.toMatchObject({ code: "ENOENT" });
      expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it.each(["EIO", "EACCES", "EPERM", "ETIMEDOUT", null])(
    "retries a transient Source verification failure (%s) and restores the archive on success",
    async (code) => {
      const { db, now, addSource, run } = await cleanupBacklogFixture(1);
      const minute = 60_000;
      const at = (time: number) => new Date(time).toISOString();
      const deadline = now + 24 * 60 * minute;
      try {
        const source = await addSource(1, at(deadline));
        db.raw
          .prepare(
            `UPDATE sources SET status='deleting',deletion_status='deleting',
          deletion_origin='automatic',uploaded_at=?,sha256=? WHERE id=?`,
          )
          .run(
            at(now),
            createHash("sha256").update("x").digest("hex"),
            source.id,
          );
        expect(
          await run({
            clock: now,
            sourceVerificationFailure: { id: source.id, code },
          }),
        ).toMatchObject({
          result: "partial",
          itemFailures: [
            {
              stage: "source-archive-verification",
              id: source.id,
              error: "Injected Source verification failure",
            },
          ],
        });
        expect(await run({ clock: now + 5 * minute - 1 })).toMatchObject({
          sourcesDeleted: 0,
        });
        expect(db.sources.get(source.id)).toMatchObject({
          status: "deleting",
          deletion_status: "deleting",
          deletion_origin: "automatic",
          deletion_next_attempt_at: at(now + 5 * minute),
        });
        expect(await run({ clock: now + 5 * minute })).toMatchObject({
          sourcesDeleted: 0,
          itemFailureCount: 0,
        });
        expect(
          db.sources.getOwnedReady(source.id, "user", at(now + 5 * minute)),
        ).toMatchObject({
          deletion_status: "retained",
          deletion_origin: null,
          deletion_attempts: 0,
          deletion_error: null,
          deletion_next_attempt_at: null,
        });
        await expect(readFile(source.path, "utf8")).resolves.toBe("x");
      } finally {
        db.close();
      }
    },
  );

  it("backs off transient Source verification failures until the effective deadline", async () => {
    const { db, now, addSource, run } = await cleanupBacklogFixture(1);
    const minute = 60_000;
    const at = (minutes: number) =>
      new Date(now + minutes * minute).toISOString();
    const deadline = 35;
    try {
      const source = await addSource(1, at(deadline));
      db.raw
        .prepare(
          `UPDATE sources SET status='expired',deletion_status='retry',
        deletion_origin='automatic',uploaded_at=?,sha256=? WHERE id=?`,
        )
        .run(at(0), createHash("sha256").update("x").digest("hex"), source.id);
      const sourceVerificationFailure = { id: source.id, code: "EBUSY" };
      for (const [checked, retry] of [
        [0, 5],
        [5, 15],
        [15, 30],
        [30, deadline],
      ] as const) {
        expect(
          await run({
            clock: now + checked * minute,
            sourceVerificationFailure,
          }),
        ).toMatchObject({
          sourcesDeleted: checked === 0 ? 1 : 0,
          itemFailureCount: 1,
        });
        expect(db.sources.get(source.id)).toMatchObject({
          status: "expired",
          deletion_status: "retry",
          deletion_attempts: 0,
          deletion_next_attempt_at: at(retry),
        });
        await expect(readFile(source.path, "utf8")).resolves.toBe("x");
      }
      expect(
        await run({
          clock: now + deadline * minute - 1,
          sourceVerificationFailure,
        }),
      ).toMatchObject({ sourcesDeleted: 0, itemFailureCount: 0 });
      expect(
        await run({
          clock: now + deadline * minute,
          sourceVerificationFailure,
        }),
      ).toMatchObject({ sourcesDeleted: 1, itemFailureCount: 0 });
      expect(db.sources.get(source.id)).toMatchObject({
        status: "deleted",
        deletion_status: "deleted",
      });
      await expect(stat(source.path)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      db.close();
    }
  });

  it.each(["missing", "size", "digest"])(
    "keeps a confirmed %s archive expired until deletion at the deadline",
    async (invalid) => {
      const { db, now, addSource, run } = await cleanupBacklogFixture(1);
      const deadline = now + 3_600_000;
      const expiresAt = new Date(deadline).toISOString();
      try {
        const repaired = await addSource(1, expiresAt);
        const stillInvalid = await addSource(2, expiresAt);
        for (const source of [repaired, stillInvalid]) {
          db.raw
            .prepare(
              `UPDATE sources SET status='deleting',deletion_status='deleting',
            deletion_origin='automatic',uploaded_at=?,sha256=? WHERE id=?`,
            )
            .run(
              new Date(now).toISOString(),
              createHash("sha256").update("x").digest("hex"),
              source.id,
            );
          if (invalid === "missing") await rm(source.path);
          else await writeFile(source.path, invalid === "size" ? "xx" : "y");
        }
        expect(await run({ clock: now })).toMatchObject({
          sourcesDeleted: 1,
          itemFailureCount: 2,
        });
        for (const source of [repaired, stillInvalid]) {
          expect(db.sources.get(source.id)).toMatchObject({
            status: "expired",
            deletion_status: "retry",
            deletion_next_attempt_at: expiresAt,
          });
        }
        await writeFile(repaired.path, "x");
        expect(await run({ clock: deadline - 1 })).toMatchObject({
          sourcesDeleted: 0,
          itemFailureCount: 0,
        });
        expect(await run({ clock: deadline })).toMatchObject({
          sourcesDeleted: 2,
          itemFailureCount: 0,
        });
        for (const source of [repaired, stillInvalid]) {
          expect(db.sources.get(source.id)).toMatchObject({
            status: "deleted",
            deletion_status: "deleted",
          });
          await expect(stat(source.path)).rejects.toMatchObject({
            code: "ENOENT",
          });
        }
      } finally {
        db.close();
      }
    },
  );

  it("gates automatic claims and retries even when archive reconciliation cannot update the row", async () => {
    const { db, now, addSource, run } = await cleanupBacklogFixture(1);
    const deadline = now + 3_600_000;
    const expiresAt = new Date(deadline).toISOString();
    try {
      const interrupted = await addSource(1, expiresAt);
      const retry = await addSource(2);
      const explicit = await addSource(3, expiresAt);
      db.raw
        .prepare("UPDATE sources SET render_retained_until=? WHERE id=?")
        .run(expiresAt, retry.id);
      const setState = db.raw.prepare(
        "UPDATE sources SET status=?,deletion_status=?,deletion_origin='automatic' WHERE id=?",
      );
      setState.run("deleting", "deleting", interrupted.id);
      setState.run("expired", "retry", retry.id);
      // Leave the state in flight even if cleanup attempts to reconcile it.
      db.raw
        .exec(`CREATE TRIGGER stop_recovery BEFORE UPDATE OF status ON sources
        WHEN OLD.status IN ('deleting','expired') AND NEW.status IN ('ready','expired')
        BEGIN SELECT RAISE(IGNORE); END;`);
      new AdminSourcesService({ database: db } as AdminDependencies).delete(
        { type: "user", id: "user", userId: "user", role: "owner" },
        explicit.id,
      );
      expect(db.sources.get(explicit.id)).toMatchObject({
        deletion_origin: "explicit",
        deletion_status: "pending",
      });
      expect(await run({ clock: now })).toMatchObject({
        sourcesDeleted: 2,
        cleanupBacklog: { count: 0 },
      });
      expect(db.sources.get(interrupted.id)?.status).toBe("deleting");
      expect(db.sources.get(retry.id)?.deletion_status).toBe("retry");
      for (const source of [interrupted, retry])
        await expect(readFile(source.path, "utf8")).resolves.toBe("x");
      expect(await run({ clock: deadline })).toMatchObject({
        sourcesDeleted: 2,
      });
    } finally {
      db.close();
    }
  });

  it("preserves a shared Source after shorter one-off artifact cleanup", async () => {
    vi.stubEnv("RENDER_ARTIFACT_RETENTION_HOURS", "24");
    vi.stubEnv("SOURCE_RETENTION_HOURS", "336");
    const f = await cleanupBacklogFixture(1);
    const { db, now } = f;
    const day = 86_400_000;
    const iso = (time: number) => new Date(time).toISOString();
    try {
      const source = await f.addSource(1, iso(now + 3_600_000));
      const principal = db.webPrincipals.ensure("user");
      const queue = (offset: number) => {
        const id = `job_${String(offset).padStart(32, "a")}`;
        const timestamp = iso(now + offset * day);
        expect(
          db.jobs.insertQueued({
            id,
            sourceId: source.id,
            timestamp,
            userId: "user",
            serviceAccountId: principal.service_account_id,
            apiKeyId: principal.api_key_id,
            rendererVersion: "test",
            entrypoint: "main.tex",
            reservedOutputBytes: 0,
          }),
        ).toBe(1);
        db.transitionJob(id, ["queued"], "succeeded", {
          completed_at: timestamp,
        });
      };
      queue(0);
      const service = new AdminSystemService({ database: db } as never);
      const admin = {
        type: "user",
        id: "user",
        userId: "user",
        role: "owner",
      } as const;
      const key = "source_retention_hours";
      expect(service.previewRetention(key, 360)).toMatchObject({
        currentValue: 336,
        proposedValue: 360,
        existingItemsChanged: 0,
        sharedSourceDeadlineMayExtend: true,
      });
      service.updateConfig(admin, {
        key,
        value: 360,
        reason: "Retain future rerenders longer",
      });
      expect(db.sources.get(source.id)?.render_retained_until).toBe(
        iso(now + 14 * day),
      );
      queue(1);
      service.resetConfig(admin, { key, reason: "Restore the host duration" });
      expect((await f.runProcess({ clock: now + 2 * day })).code).toBe(0);
      expect(db.jobs.listOwned("user")).toEqual([]);
      expect(db.sources.get(source.id)?.render_retained_until).toBe(
        iso(now + 16 * day),
      );
      expect(await readFile(source.path, "utf8")).toBe("x");
      queue(2);
      expect(
        db.sources.getOwnedReady(source.id, "user", iso(now + 16 * day - 1)),
      ).toBeDefined();
      expect(
        db.sources.getOwnedReady(source.id, "user", iso(now + 16 * day)),
      ).toBeUndefined();
      expect((await f.runProcess({ clock: now + 16 * day })).code).toBe(0);
      expect(db.sources.get(source.id)?.status).toBe("deleted");
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });

  it("resumes a bounded Project scrub after upgrading a database with retained history", async () => {
    const root = await mkdtemp(join(tmpdir(), "latex-cleanup-projects-"));
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3");
    const db = new RendererDatabase(databasePath);
    try {
      seedLegacyDeletedProjects(db);
      db.migrate();
      expect(
        db.raw
          .prepare("SELECT MAX(version) AS version FROM schema_migrations")
          .get(),
      ).toEqual({ version: latestDatabaseMigration });

      // New deletions complete the same scrub immediately.
      const projects = new ProjectOperations(db);
      const actor = {
        userId: "legacy-owner",
        type: "user",
        id: "legacy-owner",
      };
      const current = projects.create(actor, "Current release");
      db.raw
        .prepare("INSERT INTO project_document_conditions VALUES (?,1,'[]',?)")
        .run(current.id, new Date().toISOString());
      projects.delete(actor, current.id);
      expect(
        db.raw
          .prepare(
            "SELECT 1 FROM project_document_conditions WHERE project_id=?",
          )
          .get(current.id),
      ).toBeUndefined();

      const run = async () => {
        const { stdout } = await execFileAsync(
          process.execPath,
          [join(process.cwd(), "deploy/scripts/cleanup.mjs")],
          {
            env: {
              ...process.env,
              DATABASE_PATH: databasePath,
              STORAGE_ROOT: join(root, "storage"),
            },
          },
        );
        return JSON.parse(stdout) as unknown;
      };
      const backlog = () =>
        db.raw
          .prepare(
            "SELECT count(*) AS count FROM projects WHERE deleted_at IS NOT NULL AND document_content_scrubbed=0",
          )
          .get();
      const conditions = () =>
        db.raw
          .prepare(
            "SELECT * FROM project_document_conditions WHERE project_id='legacy' ORDER BY version",
          )
          .all();
      const changes = () =>
        db.raw
          .prepare(
            "SELECT * FROM project_revision_changes WHERE project_id='legacy' ORDER BY id",
          )
          .all();
      const review = () =>
        db.raw
          .prepare("SELECT * FROM project_pdf_reviews WHERE id='review'")
          .get();
      const retainedHistory = () => [
        ...db.raw.prepare("SELECT * FROM project_revisions ORDER BY id").all(),
        ...db.raw.prepare("SELECT * FROM project_protected_revisions").all(),
        ...db.raw.prepare("SELECT * FROM project_adopted_revisions").all(),
        ...db.raw.prepare("SELECT * FROM sources WHERE id='source'").all(),
        ...db.raw.prepare("SELECT * FROM jobs WHERE id='reviewed-job'").all(),
        ...db.raw
          .prepare("SELECT * FROM audit_logs WHERE target_id='legacy'")
          .all(),
        ...db.raw
          .prepare(
            "SELECT * FROM project_document_conditions WHERE project_id='active'",
          )
          .all(),
      ];
      const before = retainedHistory();
      const legacyConditions = conditions();
      const legacyChanges = changes();
      const legacyReview = review();
      expect(backlog()).toEqual({ count: 101 });
      expect(legacyConditions).toHaveLength(3);
      expect(legacyChanges).toHaveLength(2);

      // Fail after both redactions to check that they roll back with progress.
      db.raw.exec(`
        CREATE TRIGGER interrupt_project_scrub BEFORE DELETE ON project_document_conditions
        WHEN OLD.project_id='legacy'
        BEGIN SELECT RAISE(ABORT,'scrub interrupted'); END;
      `);
      expect(await run()).toMatchObject({
        event: "cleanup.completed",
        result: "partial",
        deletedProjectsScrubbed: 99,
        cleanupBacklog: { count: 0, oldestPendingSeconds: null },
        itemFailures: [{ stage: "deleted-project-scrub", id: "legacy" }],
      });
      expect(backlog()).toEqual({ count: 2 });
      expect(conditions()).toEqual(legacyConditions);
      expect(changes()).toEqual(legacyChanges);
      expect(review()).toEqual(legacyReview);

      db.raw.exec("DROP TRIGGER interrupt_project_scrub");
      expect(await run()).toMatchObject({
        result: "success",
        deletedProjectsScrubbed: 2,
      });
      expect(backlog()).toEqual({ count: 0 });
      expect(
        db.raw
          .prepare("SELECT count(*) AS count FROM project_document_conditions")
          .get(),
      ).toEqual({ count: 3 });
      expect(conditions()).toEqual(legacyConditions.slice(0, 2));
      expect(changes()).toEqual(
        legacyChanges.map((change) => ({ ...change, description: "" })),
      );
      expect(review()).toEqual({
        ...legacyReview,
        review_json: JSON.stringify({
          checks: [
            { type: "visual", status: "passed", pages: [1] },
            { type: "machine", status: "not_checked" },
          ],
          guideVersion: "v1",
        }),
      });
      expect(retainedHistory()).toEqual(before);
      expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(await run()).toMatchObject({
        result: "success",
        deletedProjectsScrubbed: 0,
      });
    } finally {
      db.close();
    }
  });

  it("releases fonts pinned only by previously deleted Projects", async () => {
    const f = await cleanupBacklogFixture(1);
    const { db } = f;
    try {
      const timestamp = new Date().toISOString();
      const source = await f.addSource(1, "2999-01-01T00:00:00.000Z");
      const fontId = `font_${"1".repeat(32)}`;
      db.fonts.reserve({
        id: fontId,
        userId: "user",
        filename: "Regular.ttf",
        version: "1",
        licenseName: "fixture",
        licenseText: "",
        faces: "[]",
        sha256: "b".repeat(64),
        size: 1,
        charge: 1,
      });
      db.fonts.finish(fontId, "ready");
      for (const id of ["deleted", "active"]) {
        db.projects.insert({
          id,
          ownerUserId: "user",
          displayName: id,
          timestamp,
        });
        db.projects.insertRevision({
          id: `revision-${id}`,
          projectId: id,
          sourceId: source.id,
          displayName: id,
          originalFilename: "main.tex",
          entrypoint: "main.tex",
          engine: "lualatex",
          fontIds: [fontId],
          timestamp,
        });
        db.raw
          .prepare("INSERT INTO revision_fonts VALUES (?,?)")
          .run(`revision-${id}`, fontId);
      }
      // Earlier releases marked only the Project on deletion.
      db.projects.softDelete("deleted", "user", timestamp);
      const pins = () =>
        db.raw.prepare("SELECT revision_id FROM revision_fonts").all();
      expect(JSON.parse((await f.runProcess()).stdout)).toMatchObject({
        result: "success",
      });
      expect(pins()).toEqual([{ revision_id: "revision-active" }]);
      expect(brokenFontReferences(db.raw)).toEqual([]);

      db.raw.exec("DELETE FROM revision_fonts");
      expect(brokenFontReferences(db.raw)).toEqual([{ id: "revision-active" }]);
    } finally {
      db.close();
    }
  });

  it("clears input metadata when retiring artifacts and keeps recent manifests", async () => {
    const f = await cleanupBacklogFixture(1);
    try {
      const legacy = await f.addJob(1);
      const recent = await f.addJob(2, new Date(f.now).toISOString());
      const manifest = {
        files: [{ path: "章.tex", sha256: "a".repeat(64) }],
        truncated: false,
      };
      const json = JSON.stringify(manifest);
      f.db.raw.prepare("UPDATE jobs SET input_file_hashes_json=?").run(json);
      f.db.raw
        .prepare(
          "UPDATE jobs SET status='deleted',deletion_status='deleted',deleted_at=? WHERE id=?",
        )
        .run(new Date(f.now).toISOString(), legacy.id);
      const usage = () =>
        f.db.jobs.storageBreakdownForUser("user").jobAndReservationBytes;
      expect(usage()).toBe(2 + 3 * Buffer.byteLength(json));

      expect(await f.run()).toMatchObject({ result: "success" });
      for (const id of [f.lastJob.id, legacy.id]) {
        expect(f.db.jobs.get(id)?.status).toBe("deleted");
        expect(f.db.jobs.inputFileHashes(id)).toBeNull();
      }
      expect(f.db.jobs.inputFileHashes(recent.id)).toEqual(manifest);
      expect(usage()).toBe(1 + Buffer.byteLength(json));
    } finally {
      f.db.close();
    }
  });

  it("normalizes retained input manifests in bounded batches", async () => {
    const f = await cleanupBacklogFixture(1);
    try {
      const recent = new Date(f.now).toISOString();
      const first = await f.addJob(1, recent);
      const second = await f.addJob(2, recent);
      const files = Array.from({ length: 100 }, (_, index) => ({
        path: `${String(index).padStart(3, "0")}/${"章".repeat(70)}/${"表".repeat(70)}.tex`,
        sha256: "a".repeat(64),
      }));
      const manifest = JSON.stringify({ files, truncated: false });
      expect(Buffer.byteLength(manifest)).toBeGreaterThan(
        renderManifestInputFileBytesLimit,
      );
      f.db.raw
        .prepare("UPDATE jobs SET input_file_hashes_json=? WHERE id IN (?,?)")
        .run(manifest, first.id, second.id);
      const oversized = () =>
        f.db.raw
          .prepare(
            "SELECT COUNT(*) AS count FROM jobs WHERE octet_length(input_file_hashes_json)>?",
          )
          .get(renderManifestInputFileBytesLimit);
      f.db.jobs.normalizeRetainedInputFileHashes(1);
      expect(oversized()).toEqual({ count: 1 });

      expect(await f.run()).toMatchObject({ result: "success" });
      expect(oversized()).toEqual({ count: 0 });
      const saved = f.db.jobs.inputFileHashes(first.id);
      expect(saved).toMatchObject({ truncated: true });
      expect(f.db.jobs.inputFileHashes(second.id)).toEqual(saved);
    } finally {
      f.db.close();
    }
  });

  it("clears oversized PDF source-map path lists in bounded batches", async () => {
    const f = await cleanupBacklogFixture(1);
    try {
      const createdAt = new Date(f.now).toISOString();
      const recentJob = await f.addJob(1, createdAt);
      const sha256 = "a".repeat(64);
      const paths = JSON.stringify(
        Array.from(
          { length: 120 },
          (_, index) => `${index}/${"章".repeat(60)}/${"表".repeat(60)}.tex`,
        ),
      );
      const withinLimit = JSON.stringify(["main.tex"]);
      const insertMap = f.db.raw.prepare(
        "INSERT INTO pdf_source_maps(artifact_id,sha256,size,paths_json) VALUES (?,?,1,?)",
      );
      for (let index = 0; index <= 101; index++) {
        const id = `pdf-${index}`;
        f.db.artifacts.insert({
          id,
          job_id: recentJob.id,
          type: "pdf",
          relative_path: `${id}.pdf`,
          size: 1,
          sha256,
          created_at: createdAt,
        });
        insertMap.run(id, sha256, index === 0 ? withinLimit : paths);
      }
      const retainedLists = () =>
        f.db.raw
          .prepare(
            `SELECT count(*) AS count FROM pdf_source_maps WHERE paths_json=?`,
          )
          .get(paths);
      expect(retainedLists()).toEqual({ count: 101 });
      expect(await f.run({ clock: f.now })).toMatchObject({
        result: "success",
      });
      expect(retainedLists()).toEqual({ count: 1 });
      expect(await f.run({ clock: f.now })).toMatchObject({
        result: "success",
      });
      expect(retainedLists()).toEqual({ count: 0 });
      expect(f.db.artifacts.listRecorded(recentJob.id)).toHaveLength(102);
      expect(
        f.db.raw
          .prepare(
            "SELECT count(*) AS count FROM pdf_source_maps WHERE paths_json IS NULL",
          )
          .get(),
      ).toEqual({ count: 101 });
      expect(
        f.db.raw
          .prepare(
            "SELECT paths_json FROM pdf_source_maps WHERE artifact_id='pdf-0'",
          )
          .get(),
      ).toEqual({ paths_json: withinLimit });
    } finally {
      f.db.close();
    }
  });

  it("uses the partial index when selecting oversized PDF source-map paths for cleanup", () => {
    const db = new RendererDatabase(":memory:");
    try {
      db.migrate();
      const prepare = vi.spyOn(db.raw, "prepare");
      db.artifacts.clearOversizedSourceMapPaths(100);
      const sql = prepare.mock.lastCall?.[0];
      prepare.mockRestore();
      if (sql === undefined)
        throw new Error("Cleanup did not prepare a statement");

      const plan = db.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(100);
      expect(plan.map(({ detail }) => detail)).toContainEqual(
        expect.stringMatching(
          /USING (?:COVERING )?INDEX idx_pdf_source_maps_oversized_paths/,
        ),
      );
    } finally {
      db.close();
    }
  });

  it.runIf(process.platform === "linux")(
    "drains Job and Source backlogs while retaining recent files and backup Sources",
    async () => {
      const f = await cleanupBacklogFixture();
      try {
        const recentJob = await f.addJob(105, new Date().toISOString());
        const futureSource = await f.addSource(
          105,
          new Date(Date.now() + 86_400_000).toISOString(),
        );
        const backupSource = await f.addSource(106);
        const lease = await protectBackupSources(f.coordination, () => [
          backupSource,
        ]);
        try {
          expect(await f.run()).toMatchObject({
            result: "success",
            jobsProcessed: 105,
            artifactsDeleted: 105,
            sourcesProcessed: 105,
            sourcesDeleted: 105,
            budgetStopped: false,
            sourceCleanupFollowUp: false,
            cleanupBacklog: {
              count: 1,
              oldestPendingSeconds: expect.any(Number) as unknown,
            },
          });
          expect(f.db.jobs.get(f.lastJob.id)?.status).toBe("deleted");
          expect(f.db.sources.get(f.lastSource.id)?.status).toBe("deleted");
          for (const path of [f.lastJob.path, f.lastSource.path])
            await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
          expect(f.db.jobs.get(recentJob.id)?.status).toBe("succeeded");
          for (const { id } of [futureSource, backupSource])
            expect(f.db.sources.get(id)?.status).toBe("ready");
          for (const { path } of [recentJob, futureSource, backupSource])
            expect(await readFile(path, "utf8")).toBe("x");
        } finally {
          await lease.release();
        }
        expect(await f.run()).toMatchObject({
          jobsProcessed: 0,
          sourcesProcessed: 1,
          sourcesDeleted: 1,
          budgetStopped: false,
          cleanupBacklog: { count: 0, oldestPendingSeconds: null },
        });
        await expect(stat(backupSource.path)).rejects.toMatchObject({
          code: "ENOENT",
        });
      } finally {
        f.db.close();
      }
    },
  );

  it.runIf(process.platform === "linux")(
    "does not claim any Jobs when backup lease scanning fails",
    async () => {
      const f = await cleanupBacklogFixture(1);
      const invalidLease = join(
        f.coordination,
        "lease-00000000-0000-0000-0000-000000000001",
      );
      try {
        await mkdir(invalidLease);
        const report = (await f.run()) as {
          itemFailures: { stage: string; id: string; error: string }[];
        };
        expect(report).toMatchObject({
          result: "partial",
          jobsProcessed: 0,
          artifactsDeleted: 0,
        });
        expect(report.itemFailures).toContainEqual({
          stage: "job-backup-protection",
          id: "bounded-batch",
          error: "Unexpected backup Source lease entry",
        });
        expect(f.db.jobs.get(f.lastJob.id)).toMatchObject({
          status: "succeeded",
          deletion_attempts: 0,
        });
        expect(await readFile(f.lastJob.path, "utf8")).toBe("x");

        await rm(invalidLease, { recursive: true });
        expect(await f.run()).toMatchObject({
          jobsProcessed: 1,
          artifactsDeleted: 1,
        });
        expect(f.db.jobs.get(f.lastJob.id)?.status).toBe("deleted");
      } finally {
        f.db.close();
      }
    },
  );

  it("finishes the current batch when the budget expires and resumes on the next run", async () => {
    const f = await cleanupBacklogFixture();
    try {
      expect(await f.run({ expireDuring: "jobs" })).toMatchObject({
        result: "success",
        jobsProcessed: 100,
        artifactsDeleted: 100,
        sourcesProcessed: 0,
        budgetStopped: true,
        jobCleanupFollowUp: true,
        sourceCleanupFollowUp: false,
        cleanupBacklog: { count: 110, oldestPendingSeconds: 172_800 },
      });
      expect(f.deletionCounts("jobs")).toEqual([
        { deletion_status: "deleted", deletion_attempts: 1, count: 100 },
        { deletion_status: "retained", deletion_attempts: 0, count: 5 },
      ]);
      expect(f.deletionCounts("sources")).toEqual([
        { deletion_status: "retained", deletion_attempts: 0, count: 105 },
      ]);
      expect(await readFile(f.lastJob.path, "utf8")).toBe("x");

      expect(await f.run({ expireDuring: "sources" })).toMatchObject({
        result: "success",
        jobsProcessed: 5,
        artifactsDeleted: 5,
        sourcesProcessed: 100,
        sourcesDeleted: 100,
        budgetStopped: true,
        jobCleanupFollowUp: false,
        sourceCleanupFollowUp: true,
        cleanupBacklog: { count: 5, oldestPendingSeconds: 172_800 },
      });
      expect(f.deletionCounts("sources")).toEqual([
        { deletion_status: "deleted", deletion_attempts: 1, count: 100 },
        { deletion_status: "retained", deletion_attempts: 0, count: 5 },
      ]);
      expect(await readFile(f.lastSource.path, "utf8")).toBe("x");

      expect(await f.run()).toMatchObject({
        result: "success",
        jobsProcessed: 0,
        sourcesProcessed: 5,
        sourcesDeleted: 5,
        budgetStopped: false,
        cleanupBacklog: { count: 0, oldestPendingSeconds: null },
      });
      for (const table of ["jobs", "sources"] as const)
        expect(f.deletionCounts(table)).toEqual([
          { deletion_status: "deleted", deletion_attempts: 1, count: 105 },
        ]);
      for (const path of [f.lastJob.path, f.lastSource.path])
        await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      f.db.close();
    }
  });

  it.runIf(process.platform === "linux")(
    "schedules bounded follow-ups and drains a sustained multi-owner Source backlog",
    async () => {
      const f = await cleanupBacklogFixture();
      try {
        for (const owner of ["quiet-a", "quiet-b"])
          f.db.users.insertInvitation({
            id: owner,
            displayName: owner,
            role: "user",
            createdBy: "test",
            timestamp: new Date(f.now).toISOString(),
          });

        let index = 105;
        const add = async (
          owner: string,
          count: number,
          expiresAt: number,
          step = 0,
        ) => {
          for (let entry = 0; entry < count; entry++)
            await f.addSource(
              index++,
              new Date(expiresAt + step * entry).toISOString(),
              owner,
            );
        };
        await add("user", 206, f.now - 4 * 3_600_000, 10_000);
        const quietOwners = ["quiet-a", "quiet-b"];
        for (const owner of quietOwners)
          await add(owner, 10, f.now - 3_600_000);

        const service = await readFile(
          "deploy/systemd/latex-renderer-cleanup.service",
          "utf8",
        );
        expect(service).toMatch(/^Type=exec$/m);
        expect(service).toMatch(/^SuccessExitStatus=75$/m);
        const serviceArgs =
          service.match(/^ExecStart=.*cleanup\.mjs (.+)$/m)?.[1]?.split(" ") ??
          [];
        expect(serviceArgs).toEqual(scheduledCleanupArgs);
        const run = async (clock: number, exitCode: number) => {
          const result = await f.runProcess({ clock, args: serviceArgs });
          expect(result.code).toBe(exitCode);
          return JSON.parse(result.stdout) as {
            cleanupBacklog: {
              count: number;
              oldestPendingSeconds: number | null;
            };
          };
        };
        const pending = (owner: string) =>
          f.db.raw
            .prepare(
              "SELECT COUNT(*) AS count FROM sources WHERE owner_user_id=? AND status!='deleted'",
            )
            .get(owner);
        const assertQuietOwnersDrained = () => {
          for (const owner of quietOwners) {
            expect(pending(owner)).toEqual({ count: 0 });
            expect(f.db.sources.storageUsageForUser(owner)).toBe(0);
          }
        };

        const guard = await acquireMutationLockForPath(
          join(f.coordination, "snapshot.lock"),
        );
        try {
          expect(await run(f.now, 0)).toMatchObject({
            jobsProcessed: 0,
            jobCleanupFollowUp: false,
            sourcesProcessed: 0,
            sourceCleanupFollowUp: false,
            cleanupBacklog: { count: 436, oldestPendingSeconds: 172_800 },
          });
          expect(await readFile(f.lastJob.path, "utf8")).toBe("x");
          expect(await readFile(f.lastSource.path, "utf8")).toBe("x");
        } finally {
          await guard.release();
        }

        const first = await run(f.now, 75);
        expect(first).toMatchObject({
          jobsProcessed: 105,
          artifactsDeleted: 105,
          sourcesProcessed: 200,
          sourcesDeleted: 200,
          sourceCleanupFollowUp: true,
          cleanupBacklog: { count: 131, oldestPendingSeconds: 13_650 },
        });
        assertQuietOwnersDrained();
        expect(pending("user")).toEqual({ count: 131 });
        expect(f.db.sources.storageUsageForUser("user")).toBe(131);
        expect(await readdir(join(f.storageRoot, "sources"))).toHaveLength(131);

        const secondClock = f.now + 60_000;
        const addWave = async (clock: number) => {
          await add("user", 100, clock - 1000);
          for (const owner of quietOwners) await add(owner, 10, clock - 1000);
        };
        await addWave(secondClock);
        const stopped = await f.runProcess({
          clock: secondClock,
          args: serviceArgs,
          stopDuring: "sources",
        });
        expect(stopped.signal).toBe("SIGKILL");
        expect(
          f.db.raw
            .prepare(
              "SELECT COUNT(*) AS count FROM sources WHERE status='deleting'",
            )
            .get(),
        ).toEqual({ count: 100 });

        const second = await run(secondClock, 75);
        expect(second).toMatchObject({
          sourcesProcessed: 200,
          sourcesDeleted: 200,
          sourceCleanupFollowUp: true,
          cleanupBacklog: { count: 51, oldestPendingSeconds: 1 },
        });
        assertQuietOwnersDrained();
        expect(f.db.sources.storageUsageForUser("user")).toBe(51);
        expect(await readdir(join(f.storageRoot, "sources"))).toHaveLength(51);

        const thirdClock = secondClock + 60_000;
        await addWave(thirdClock);
        expect(await run(thirdClock, 0)).toMatchObject({
          sourcesProcessed: 171,
          sourcesDeleted: 171,
          sourceCleanupFollowUp: false,
          cleanupBacklog: { count: 0, oldestPendingSeconds: null },
        });
        assertQuietOwnersDrained();
        expect(f.db.sources.storageUsageForUser("user")).toBe(0);
        expect(f.deletionCounts("sources")).toEqual([
          { deletion_status: "deleted", deletion_attempts: 1, count: 471 },
          { deletion_status: "deleted", deletion_attempts: 2, count: 100 },
        ]);
        expect(await readdir(join(f.storageRoot, "sources"))).toEqual([]);
      } finally {
        f.db.close();
      }
    },
  );

  it.runIf(process.platform === "linux")(
    "schedules bounded Job-only follow-ups as multiple owners keep adding expired work",
    async () => {
      const f = await cleanupBacklogFixture(1);
      const { db } = f;
      const hour = 3_600_000;
      const at = (time: number) => new Date(time).toISOString();
      const quietOwners = ["quiet-a", "quiet-b"];
      try {
        for (const owner of quietOwners)
          db.users.insertInvitation({
            id: owner,
            displayName: owner,
            role: "user",
            createdBy: "test",
            timestamp: at(f.now),
          });
        const setOutputSize = db.raw.prepare(
          "UPDATE jobs SET output_size=1 WHERE id=?",
        );
        const recordArtifact = (id: string) => {
          setOutputSize.run(id);
          db.artifacts.insert({
            id,
            job_id: id,
            type: "pdf",
            relative_path: "result.pdf",
            size: 1,
            sha256: "a".repeat(64),
            created_at: at(f.now - 48 * hour),
          });
        };
        let index = 1;
        const addJob = async (owner: string, completedAt: number) => {
          const job = await f.addJob(index++, at(completedAt), owner);
          recordArtifact(job.id);
          return job;
        };
        const addExpiredJobs = async (
          owner: string,
          count: number,
          expiredAt: number,
        ) => {
          for (let entry = 0; entry < count; entry++)
            await addJob(owner, expiredAt - 24 * hour);
        };
        recordArtifact(f.lastJob.id);
        await addExpiredJobs("user", 310, f.now - 4 * hour);
        for (const owner of quietOwners)
          await addExpiredJobs(owner, 10, f.now - hour);

        const leased = await addJob("user", f.now - 48 * hour);
        db.artifacts.createLease({
          id: "download",
          jobId: leased.id,
          artifactId: leased.id,
          createdAt: at(f.now),
          expiresAt: at(f.now + hour),
        });
        db.raw
          .prepare("UPDATE jobs SET source_id=? WHERE id=?")
          .run(f.lastSource.id, leased.id);
        const running = await addJob("user", f.now - 48 * hour);
        db.raw
          .prepare(
            "UPDATE jobs SET status='running',lease_owner='worker' WHERE id=?",
          )
          .run(running.id);
        const preview = await addJob("user", f.now - 48 * hour);
        db.previews.register({
          job_id: preview.id,
          pdf_artifact_id: preview.id,
          pdf_sha256: "a".repeat(64),
          page_count: 1,
          runtime_image: "test",
          created_at: at(f.now),
        });
        db.raw
          .prepare(
            `INSERT INTO job_preview_requests(job_id,page,status,reserved_bytes,created_at,updated_at)
           VALUES (?,1,'running',1,?,?)`,
          )
          .run(preview.id, at(f.now), at(f.now));
        const retry = await addJob("user", f.now - 48 * hour);
        db.raw
          .prepare(
            "UPDATE jobs SET deletion_status='retry',deletion_next_attempt_at=? WHERE id=?",
          )
          .run(at(f.now + hour), retry.id);
        const recent = await addJob("user", f.now);
        const ineligibleJobs = [leased, running, preview, retry, recent];

        const run = async (clock: number, exitCode: number) => {
          const result = await f.runProcess({
            clock,
            args: scheduledCleanupArgs,
          });
          expect(result.code).toBe(exitCode);
          return JSON.parse(result.stdout) as unknown;
        };
        const assertRemaining = async (count: number) => {
          for (const owner of quietOwners)
            expect(db.jobs.storageUsageForUser(owner)).toBe(0);
          expect(db.jobs.storageBreakdownForUser("user").outputBytes).toBe(
            count + ineligibleJobs.length,
          );
          expect(await readdir(join(f.storageRoot, "jobs"))).toHaveLength(
            count + ineligibleJobs.length,
          );
        };

        expect(await run(f.now, 75)).toMatchObject({
          result: "success",
          jobsProcessed: 200,
          artifactsDeleted: 200,
          sourcesProcessed: 0,
          budgetStopped: true,
          jobCleanupFollowUp: true,
          sourceCleanupFollowUp: false,
          cleanupBacklog: { count: 131, oldestPendingSeconds: 14_400 },
        });
        await assertRemaining(131);

        const secondClock = f.now + 60_000;
        const addWave = async (clock: number) => {
          await addExpiredJobs("user", 100, clock - 1000);
          for (const owner of quietOwners)
            await addExpiredJobs(owner, 10, clock - 1000);
        };
        await addWave(secondClock);
        const stopped = await f.runProcess({
          clock: secondClock,
          args: scheduledCleanupArgs,
          stopDuring: "jobs",
        });
        expect(stopped.signal).toBe("SIGKILL");
        const interrupted = db.raw
          .prepare("SELECT id FROM jobs WHERE deletion_status='deleting'")
          .all();
        expect(interrupted).toHaveLength(1);
        const interruptedId = String(interrupted[0]?.id);
        await expect(
          stat(join(f.storageRoot, "jobs", interruptedId)),
        ).rejects.toMatchObject({ code: "ENOENT" });

        expect(await run(secondClock, 75)).toMatchObject({
          result: "success",
          jobsProcessed: 200,
          artifactsDeleted: 200,
          sourceCleanupFollowUp: false,
          jobCleanupFollowUp: true,
          cleanupBacklog: { count: 51, oldestPendingSeconds: 1 },
        });
        await assertRemaining(51);
        expect(db.jobs.get(interruptedId)).toMatchObject({
          status: "deleted",
          render_status: "succeeded",
          deletion_attempts: 2,
        });

        const thirdClock = secondClock + 60_000;
        await addWave(thirdClock);
        expect(await run(thirdClock, 0)).toMatchObject({
          result: "success",
          jobsProcessed: 171,
          artifactsDeleted: 171,
          historyDeleted: 0,
          sourceCleanupFollowUp: false,
          jobCleanupFollowUp: false,
          cleanupBacklog: { count: 0, oldestPendingSeconds: null },
        });
        await assertRemaining(0);
        expect(
          db.raw.prepare("SELECT COUNT(*) AS count FROM artifacts").get(),
        ).toEqual({ count: ineligibleJobs.length });
        for (const { id, path } of ineligibleJobs) {
          expect(db.jobs.get(id)?.deletion_attempts).toBe(0);
          expect(await readFile(path, "utf8")).toBe("x");
        }
        expect(await readFile(f.lastSource.path, "utf8")).toBe("x");
      } finally {
        db.close();
      }
    },
  );

  it.each([
    { failureStatus: "retry", untriedJobs: 1, exitCode: 75 },
    { failureStatus: "retry", untriedJobs: 0, exitCode: 0 },
    { failureStatus: "failed", untriedJobs: 1, exitCode: 75 },
  ])(
    "checks for a follow-up after 200 Job deletions move to $failureStatus with $untriedJobs untried Jobs",
    async ({ failureStatus, untriedJobs, exitCode }) => {
      const f = await cleanupBacklogFixture(1);
      const { db } = f;
      const failingJobs = 200;
      try {
        for (let index = 1; index < failingJobs; index++) await f.addJob(index);
        const healthy = untriedJobs ? await f.addJob(failingJobs) : undefined;
        db.raw
          .prepare("UPDATE sources SET expires_at=? WHERE id=?")
          .run(new Date(f.now + 3_600_000).toISOString(), f.lastSource.id);
        if (failureStatus === "failed")
          db.raw.exec("UPDATE jobs SET deletion_attempts=9");

        const result = await f.runProcess({
          clock: f.now,
          args: scheduledCleanupArgs,
          jobRemovalFailures: failingJobs,
        });
        expect(result.code).toBe(exitCode);
        expect(JSON.parse(result.stdout)).toMatchObject({
          result: "partial",
          jobsProcessed: failingJobs,
          artifactsDeleted: 0,
          itemFailureCount: failingJobs,
          jobCleanupFollowUp: untriedJobs > 0,
          sourceCleanupFollowUp: false,
          cleanupBacklog: { count: untriedJobs },
        });
        expect(
          db.raw
            .prepare(
              "SELECT COUNT(*) AS count FROM jobs WHERE deletion_status=? AND deletion_next_attempt_at IS ?",
            )
            .get(
              failureStatus,
              failureStatus === "retry"
                ? new Date(f.now + 300_000).toISOString()
                : null,
            ),
        ).toEqual({ count: failingJobs });

        if (healthy) {
          const followUp = await f.runProcess({
            clock: f.now + 60_000,
            args: scheduledCleanupArgs,
          });
          expect(followUp.code).toBe(0);
          expect(JSON.parse(followUp.stdout)).toMatchObject({
            jobsProcessed: 1,
            artifactsDeleted: 1,
            jobCleanupFollowUp: false,
            cleanupBacklog: { count: 0 },
          });
          expect(db.jobs.get(healthy.id)?.deletion_status).toBe("deleted");
        }
      } finally {
        db.close();
      }
    },
  );

  it.each([
    { storage: "sufficient", code: 0, reasons: ["io_pressure"] },
    { storage: "low", code: 75, reasons: [] },
  ])(
    "leaves the backlog to the hourly pass under load while storage is $storage",
    async ({ storage, code, reasons }) => {
      const f = await cleanupBacklogFixture(201);
      try {
        const readings = join(f.coordination, "..", "readings");
        await mkdir(readings);
        await writeFile(
          join(readings, "io"),
          "some avg10=95.00\nfull avg10=90.00 avg60=90.00\n",
        );
        const environment = {
          HOST_READINGS_DIRECTORY: readings,
          MIN_FREE_STORAGE_BYTES:
            storage === "low" ? String(Number.MAX_SAFE_INTEGER) : "1",
        };
        const loaded = await f.runProcess({
          args: scheduledCleanupArgs,
          environment,
        });
        expect(loaded.code).toBe(code);
        expect(JSON.parse(loaded.stdout)).toMatchObject({
          jobsProcessed: 200,
          jobCleanupFollowUp: true,
          followUpWaitReasons: reasons,
        });
        const record = () => readWorkRecords(cleanupRecords(f.coordination));
        expect(record()).toEqual(
          reasons.length === 0
            ? {}
            : {
                cleanup_follow_up: expect.objectContaining({
                  state: "waiting",
                  reasons,
                }) as unknown,
              },
        );
        // The next pass runs under the same load and removes the finished wait.
        const next = await f.runProcess({
          args: scheduledCleanupArgs,
          environment,
        });
        expect(next.code).toBe(0);
        expect(JSON.parse(next.stdout)).toMatchObject({
          jobsProcessed: 1,
          followUpWaitReasons: [],
        });
        expect(record()).toEqual({});
      } finally {
        f.db.close();
      }
    },
  );

  it("runs an extra pass under load once the wait reaches its limit", async () => {
    const f = await cleanupBacklogFixture(401);
    try {
      const readings = join(f.coordination, "..", "readings");
      await mkdir(readings);
      await writeFile(
        join(readings, "io"),
        "some avg10=95.00\nfull avg10=90.00 avg60=90.00\n",
      );
      const environment = {
        HOST_READINGS_DIRECTORY: readings,
        MIN_FREE_STORAGE_BYTES: "1",
      };
      const path = cleanupRecords(f.coordination);
      expect(
        (await f.runProcess({ args: scheduledCleanupArgs, environment })).code,
      ).toBe(0);
      const waiting = readWorkRecords(path).cleanup_follow_up;
      if (!waiting) throw new Error("The wait was not recorded");
      // The timer's random delay can shorten the hour between two passes.
      const since = new Date(Date.now() - 55 * 60_000).toISOString();
      saveWorkRecord(path, "cleanup_follow_up", { ...waiting, since });
      const next = await f.runProcess({
        args: scheduledCleanupArgs,
        environment,
      });
      expect(next.code).toBe(75);
      expect(JSON.parse(next.stdout)).toMatchObject({
        jobCleanupFollowUp: true,
        followUpWaitReasons: [],
      });
      expect(readWorkRecords(path)).toEqual({});
    } finally {
      f.db.close();
    }
  });

  it("uses the hourly fallback when the failed Job stays eligible", async () => {
    const f = await cleanupBacklogFixture(1);
    try {
      f.db.raw.exec(`
        CREATE TRIGGER ignore_job_retry BEFORE UPDATE OF deletion_status ON jobs
        WHEN NEW.deletion_status='retry' BEGIN SELECT RAISE(IGNORE); END;
      `);
      const result = await f.runProcess({
        clock: f.now,
        args: scheduledCleanupArgs,
        jobRemovalFailures: 1,
      });
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        result: "partial",
        jobsProcessed: 1,
        artifactsDeleted: 0,
        jobCleanupFollowUp: false,
        cleanupBacklog: { count: 1 },
      });
      expect(f.db.jobs.get(f.lastJob.id)?.deletion_status).toBe("deleting");
    } finally {
      f.db.close();
    }
  });

  it("keeps an expired shared Source through revision cleanup, Draft edits and a leased preview", async () => {
    const f = await cleanupBacklogFixture(1);
    try {
      const { db, lastSource: archive } = f;
      const actor = { type: "user", id: "user", userId: "user" };
      const projects = new ProjectOperations(db);
      const drafts = new ProjectDraftOperations(db);
      const storage = new ProjectStorage(db);
      const project = projects.create(actor, "Cleanup target").id;
      const sibling = projects.create(actor, "Shared history").id;
      const editor = projects.create(actor, "Shared Draft").id;
      const timestamp = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
      const current = await f.addSource(1, expiresAt);
      db.raw.prepare("UPDATE sources SET paths_json='[\"main.tex\"]'").run();
      const addRevision = (id: string, projectId: string, sourceId: string) =>
        db.projects.insertRevision({
          id,
          projectId,
          sourceId,
          displayName: id,
          originalFilename: "source.zip",
          entrypoint: "main.tex",
          timestamp,
        });
      addRevision("selected", project, archive.id);
      addRevision("latest", project, current.id);
      addRevision("shared", sibling, archive.id);
      addRevision("draft-base", editor, current.id);

      const selected = ["selected"];
      const plan = storage.cleanupPlan(actor, project, selected);
      expect(plan.entries[0]).toMatchObject({ references: 2, reasons: [] });
      expect(
        storage.applyCleanup(actor, project, selected, plan.planHash),
      ).toMatchObject({ removed: selected, estimatedSourceBytes: 0 });
      const assertRetained = async () => {
        expect(await f.run()).toMatchObject({ sourcesDeleted: 0 });
        expect(
          db.sources.getOwnedReady(archive.id, actor.userId, timestamp)?.id,
        ).toBe(archive.id);
        expect(db.sources.storageUsageForUser(actor.userId)).toBe(2);
        expect(await readFile(archive.path, "utf8")).toBe("x");
      };
      await assertRetained();

      drafts.open(actor, editor);
      drafts.update(actor, editor, {
        version: 1,
        files: [
          { path: "part.tex", sourceId: archive.id, sourcePath: "main.tex" },
        ],
      });
      projects.delete(actor, sibling);
      await assertRetained();

      const principal = db.webPrincipals.ensure(actor.userId);
      const { jobId } = drafts.queuePreview(actor, editor, 2, {
        serviceAccountId: principal.service_account_id,
        apiKeyId: principal.api_key_id,
        rendererVersion: "test",
        maxOutputBytes: 100,
        maxQueueLength: 100,
        maxUserStorageBytes: 1024 ** 3,
        runtime: null,
      });
      drafts.update(actor, editor, {
        version: 2,
        files: [{ path: "part.tex", remove: true }],
      });
      expect(db.drafts.renderInput(jobId)?.files).toContainEqual(
        expect.objectContaining({ path: "part.tex", source_id: archive.id }),
      );
      await assertRetained();
      expect(
        db.worker.claimNext("fixture-worker", timestamp, expiresAt)?.id,
      ).toBe(jobId);
      db.raw.prepare("UPDATE jobs SET status='canceled' WHERE id=?").run(jobId);
      await assertRetained();
      db.raw.prepare("UPDATE jobs SET lease_owner=NULL WHERE id=?").run(jobId);
      expect(db.drafts.renderInput(jobId)?.files).toEqual([]);
      expect(await f.run()).toMatchObject({ sourcesDeleted: 1 });
      expect(db.sources.get(archive.id)?.status).toBe("deleted");
      expect(db.sources.storageUsageForUser(actor.userId)).toBe(1);
      await expect(stat(archive.path)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(db.projects.latestRevision(project)?.id).toBe("latest");
      expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      f.db.close();
    }
  });

  it("protects linked revisions through a download lease and the retained Job history", async () => {
    const f = await cleanupBacklogFixture(1);
    try {
      const { db, lastJob: job, lastSource: source } = f;
      const actor = { type: "user", id: "user", userId: "user" };
      const storage = new ProjectStorage(db);
      const projectId = new ProjectOperations(db).create(actor, "Project").id;
      const timestamp = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
      const latest = await f.addSource(1, expiresAt);
      for (const [id, sourceId] of [
        ["selected", source.id],
        ["latest", latest.id],
      ] as const)
        db.projects.insertRevision({
          id,
          projectId,
          sourceId,
          displayName: id,
          originalFilename: "source.zip",
          entrypoint: "main.tex",
          timestamp,
        });
      const selection = ["selected"];
      const initial = storage.cleanupPlan(actor, projectId, selection);
      db.raw
        .prepare("UPDATE jobs SET source_id=?,project_revision_id=? WHERE id=?")
        .run(source.id, "selected", job.id);
      db.artifacts.insert({
        id: "pdf",
        job_id: job.id,
        type: "pdf",
        relative_path: "result.pdf",
        size: 1,
        sha256: "a".repeat(64),
        created_at: timestamp,
      });
      db.artifacts.createLease({
        id: "download",
        jobId: job.id,
        artifactId: "pdf",
        expiresAt,
        createdAt: timestamp,
      });
      expect(() =>
        storage.applyCleanup(actor, projectId, selection, initial.planHash),
      ).toThrow(expect.objectContaining({ code: "REVISION_CLEANUP_CHANGED" }));
      expect(await f.run()).toMatchObject({
        artifactsDeleted: 0,
        sourcesDeleted: 0,
      });
      expect(await readFile(job.path, "utf8")).toBe("x");

      db.artifacts.deleteLease("download");
      expect(await f.run()).toMatchObject({
        artifactsDeleted: 1,
        historyDeleted: 0,
      });
      expect(db.jobs.get(job.id)?.status).toBe("deleted");
      await expect(stat(job.path)).rejects.toMatchObject({ code: "ENOENT" });
      const retained = storage.cleanupPlan(actor, projectId, selection);
      expect(retained.entries[0]?.reasons).toEqual(["linked_job"]);
      expect(() =>
        storage.applyCleanup(actor, projectId, selection, retained.planHash),
      ).toThrow(
        expect.objectContaining({ code: "REVISION_CLEANUP_PROTECTED" }),
      );
      expect(await readFile(source.path, "utf8")).toBe("x");

      db.raw
        .prepare(
          "UPDATE jobs SET deleted_at='2000-01-01T00:00:00.000Z' WHERE id=?",
        )
        .run(job.id);
      expect(await f.run()).toMatchObject({
        historyDeleted: 1,
        sourcesDeleted: 0,
      });
      const eligible = storage.cleanupPlan(actor, projectId, selection);
      expect(
        storage.applyCleanup(actor, projectId, selection, eligible.planHash),
      ).toMatchObject({ removed: selection, estimatedSourceBytes: 1 });
      expect(await readFile(source.path, "utf8")).toBe("x");
      expect(await f.run()).toMatchObject({ sourcesDeleted: 1 });
      await expect(stat(source.path)).rejects.toMatchObject({ code: "ENOENT" });
      expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      f.db.close();
    }
  });

  it("reports eligible Jobs and Sources and their oldest wait in Admin status", async () => {
    const now = Date.parse("2026-01-01T12:00:00.250Z");
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const atHours = (offset: number) =>
      new Date(now + offset * 3_600_000).toISOString();
    try {
      const f = await cleanupBacklogFixture(1);
      try {
        const { id: referenced } = await f.addSource(1);
        const { id: retry } = await f.addSource(2);
        const { id: pending } = await f.addSource(3, atHours(1));
        const { id: leased } = await f.addJob(1);
        const { id: failed } = await f.addJob(2);
        f.db.raw
          .prepare(
            "UPDATE jobs SET lease_owner='worker',source_id=? WHERE id=?",
          )
          .run(referenced, leased);
        f.db.raw
          .prepare("UPDATE jobs SET deletion_status='failed' WHERE id=?")
          .run(failed);
        f.db.raw
          .prepare("UPDATE sources SET expires_at=? WHERE id=?")
          .run(atHours(-1), f.lastSource.id);
        expect(f.db.sources.markDeleting(pending, atHours(0))).toBe(1);
        const setRetry = f.db.raw.prepare(
          "UPDATE sources SET deletion_status='retry',deletion_next_attempt_at=? WHERE id=?",
        );
        setRetry.run(atHours(1), retry);

        const service = new AdminSystemService({
          database: f.db,
          writeEnabled: true,
          artifactRetentionHours: 46,
        } as never);
        expect((await service.status()).cleanupBacklog).toEqual({
          count: 3,
          oldestPendingSeconds: 7200,
        });

        setRetry.run(atHours(-3), retry);
        expect((await service.status()).cleanupBacklog).toEqual({
          count: 4,
          oldestPendingSeconds: 10800,
        });
      } finally {
        f.db.close();
      }
    } finally {
      clock.mockRestore();
    }
  });

  it("drains a Draft-only backlog in bounded passes and stops at a download lease", async () => {
    const f = await cleanupBacklogFixture(1);
    const { db } = f;
    const hour = 3_600_000;
    const completedAt = new Date(f.now - 2 * hour).toISOString();
    const previewCount = 301;
    try {
      const project = new ProjectOperations(db).create(
        { type: "user", id: "user", userId: "user" },
        "Draft follow-up",
      );
      db.raw
        .prepare("UPDATE sources SET expires_at=? WHERE id=?")
        .run(new Date(f.now + 2 * hour).toISOString(), f.lastSource.id);
      const accountPreview = db.raw.prepare(
        "UPDATE jobs SET completed_at=?,source_size=0,output_size=1 WHERE id=?",
      );
      let last = f.lastJob;
      for (let version = 1; version <= previewCount; version++) {
        if (version > 1) last = await f.addJob(version - 1, completedAt);
        accountPreview.run(completedAt, last.id);
        db.drafts.attachRender(last.id, project.id, version, null);
        db.artifacts.insert({
          id: `preview-${version}`,
          job_id: last.id,
          type: "pdf",
          relative_path: "result.pdf",
          size: 1,
          sha256: "a".repeat(64),
          created_at: completedAt,
        });
      }
      db.artifacts.createLease({
        id: "draft-download",
        jobId: last.id,
        artifactId: `preview-${previewCount}`,
        createdAt: new Date(f.now).toISOString(),
        expiresAt: new Date(f.now + hour).toISOString(),
      });
      const run = (clock: number) =>
        f.runProcess({
          clock,
          args: scheduledCleanupArgs,
          draftRetentionHours: "1",
        });

      for (const pass of [0, 1, 2]) {
        const followUp = pass < 2;
        const result = await run(f.now + pass * 60_000);
        expect(result.code).toBe(followUp ? 75 : 0);
        expect(JSON.parse(result.stdout)).toMatchObject({
          result: "success",
          draftPreviewsScheduled: 100,
          artifactsDeleted: 100,
          jobCleanupFollowUp: followUp,
          sourceCleanupFollowUp: false,
        });
        const remaining = previewCount - (pass + 1) * 100;
        expect(await readdir(join(f.storageRoot, "jobs"))).toHaveLength(
          remaining,
        );
        expect(db.jobs.storageBreakdownForUser("user").outputBytes).toBe(
          remaining,
        );
      }
      expect(db.jobs.get(last.id)?.deletion_attempts).toBe(0);
      expect(await readFile(last.path, "utf8")).toBe("x");

      const afterLease = await run(f.now + hour);
      expect(afterLease.code).toBe(0);
      expect(JSON.parse(afterLease.stdout)).toMatchObject({
        result: "success",
        draftPreviewsScheduled: 1,
        artifactsDeleted: 1,
        jobCleanupFollowUp: false,
        sourceCleanupFollowUp: false,
      });
      expect(await readdir(join(f.storageRoot, "jobs"))).toEqual([]);
      expect(db.jobs.storageBreakdownForUser("user").outputBytes).toBe(0);
    } finally {
      db.close();
    }
  });

  it("gives both owners a slot in the first bounded Draft cleanup pass", async () => {
    const f = await cleanupBacklogFixture(1);
    const { db } = f;
    const hour = 3_600_000;
    const firstOwnerFinished = new Date(f.now - 3 * hour).toISOString();
    const secondOwnerFinished = new Date(f.now - 2 * hour).toISOString();
    const firstOwnerCount = 300;
    try {
      const otherOwner = "other-owner";
      db.users.insertInvitation({
        id: otherOwner,
        displayName: "Other owner",
        role: "user",
        createdBy: "test",
        timestamp: firstOwnerFinished,
      });
      const projects = new ProjectOperations(db);
      const firstProject = projects.create(
        { type: "user", id: "user", userId: "user" },
        "First Draft",
      );
      const secondProject = projects.create(
        { type: "user", id: otherOwner, userId: otherOwner },
        "Second Draft",
      );
      db.raw
        .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
        .run(firstOwnerFinished, f.lastJob.id);
      db.drafts.attachRender(f.lastJob.id, firstProject.id, 1, null);
      for (let index = 1; index < firstOwnerCount; index++) {
        const job = await f.addJob(index, firstOwnerFinished);
        db.drafts.attachRender(job.id, firstProject.id, index + 1, null);
      }
      const other = await f.addJob(
        firstOwnerCount,
        secondOwnerFinished,
        otherOwner,
      );
      db.drafts.attachRender(other.id, secondProject.id, 1, null);

      const result = await f.runProcess({
        clock: f.now,
        args: scheduledCleanupArgs,
        draftRetentionHours: "1",
      });
      expect(result.code).toBe(75);
      expect(JSON.parse(result.stdout)).toMatchObject({
        result: "success",
        draftPreviewsScheduled: 100,
        artifactsDeleted: 100,
        jobCleanupFollowUp: true,
      });
      expect(await readdir(join(f.storageRoot, "jobs"))).toHaveLength(201);
      await expect(stat(f.lastJob.path)).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(stat(other.path)).rejects.toMatchObject({ code: "ENOENT" });
      expect(db.jobs.get(other.id)).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("keeps mixed-policy Drafts in separate cleanup rankings after set and reset", async () => {
    vi.stubEnv("ARTIFACT_RETENTION_HOURS", "24");
    vi.stubEnv("DRAFT_PREVIEW_RETENTION_HOURS", "1");
    vi.stubEnv("DRAFT_PREVIEW_KEEP_GENERATIONS", "1");
    const { db, now, storageRoot, runProcess } = await cleanupBacklogFixture(1);
    const completedAt = new Date(now - 30_000).toISOString();
    const admin = {
      type: "user",
      id: "user",
      userId: "user",
      role: "owner",
    } as const;
    const service = new AdminSystemService({ database: db } as never);
    const key = "draft_preview_retention_hours";
    try {
      const project = new ProjectOperations(db).create(
        admin,
        "Draft retention revisions",
      );
      const principal = db.webPrincipals.ensure("user");
      async function admit(version: number) {
        const id = `job_${String(version).padStart(32, "a")}`;
        db.jobs.insertDraftRender({
          id,
          userId: "user",
          serviceAccountId: principal.service_account_id,
          apiKeyId: principal.api_key_id,
          rendererVersion: "test",
          manifestSha256: "a".repeat(64),
          entrypoint: "main.tex",
          engine: "lualatex",
          timestamp: completedAt,
          reservedOutputBytes: 1,
        });
        db.drafts.attachRender(id, project.id, version, null);
        db.transitionJob(id, ["queued"], "succeeded", {
          completed_at: completedAt,
        });
        const path = join(storageRoot, "jobs", id, "output", "result.pdf");
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, "x");
        db.artifacts.insert({
          id,
          job_id: id,
          type: "pdf",
          relative_path: "result.pdf",
          size: 1,
          sha256: "a".repeat(64),
          created_at: completedAt,
        });
        return { id, path };
      }
      const older = await admit(1);
      service.updateConfig(admin, {
        key,
        value: 24,
        reason: "Extend Draft retention",
      });
      const extended = await admit(2);
      const afterSet = await runProcess({ clock: now });
      expect(afterSet.code).toBe(0);
      expect(JSON.parse(afterSet.stdout)).toMatchObject({
        draftPreviewsScheduled: 0,
      });
      for (const job of [older, extended])
        expect(db.jobs.get(job.id)?.status).toBe("succeeded");

      service.resetConfig(admin, { key, reason: "Restore one hour" });
      const resetFirst = await admit(3);
      const resetLatest = await admit(4);
      const afterReset = await runProcess({ clock: now });
      expect(afterReset.code).toBe(0);
      expect(JSON.parse(afterReset.stdout)).toMatchObject({
        draftPreviewsScheduled: 1,
      });
      await expect(stat(resetFirst.path)).rejects.toMatchObject({
        code: "ENOENT",
      });
      for (const job of [older, extended, resetLatest]) {
        expect(db.jobs.get(job.id)?.status).toBe("succeeded");
        await expect(readFile(job.path, "utf8")).resolves.toBe("x");
      }
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });

  it("collects obsolete draft output while retaining the latest PDF and leased work", async () => {
    const root = await mkdtemp(join(tmpdir(), "latex-draft-retention-"));
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3"),
      storageRoot = join(root, "storage");
    const db = new RendererDatabase(databasePath);
    db.migrate();
    for (const [key, value] of Object.entries({
      draft_preview_retention_hours: 1,
      draft_preview_keep_generations: 2,
      draft_preview_max_retained_bytes_per_project: 10,
    }))
      db.settings.upsert(key, value, "admin", new Date().toISOString());
    const recent = new Date(Date.now() - 30000).toISOString();
    const old = new Date(Date.now() - 2 * 3600000).toISOString();
    const future = new Date(Date.now() + 60000).toISOString();
    try {
      const userId = "user_draft_preview";
      db.raw
        .prepare(
          `INSERT INTO users
        (id,email,display_name,role,status,security_version,created_by,created_at,updated_at)
        VALUES (?,?,'Draft','user','active',1,'test',?,?)`,
        )
        .run(userId, "preview@example.test", recent, recent);
      db.webPrincipals.ensureAll();
      const principal = db.raw
        .prepare(
          "SELECT service_account_id,api_key_id FROM web_principals WHERE user_id=?",
        )
        .get(userId) as { service_account_id: string; api_key_id: string };
      const projectId = "project_" + "a".repeat(32);
      db.projects.insert({
        id: projectId,
        ownerUserId: userId,
        displayName: "Draft",
        timestamp: recent,
      });
      const add = async (
        version: number,
        status: "succeeded" | "failed" | "canceled" | "running",
        options: {
          time?: string;
          worker?: string;
          superseded?: boolean;
          bytes?: number;
        } = {},
      ) => {
        const jobId = "job_" + version.toString(16).padStart(32, "0");
        const time = options.time ?? recent;
        db.jobs.insertDraftRender({
          id: jobId,
          userId,
          serviceAccountId: principal.service_account_id,
          apiKeyId: principal.api_key_id,
          rendererVersion: "test",
          manifestSha256: "a".repeat(64),
          entrypoint: "main.tex",
          engine: "lualatex",
          timestamp: time,
          reservedOutputBytes: 64,
        });
        db.drafts.attachRender(jobId, projectId, version, null);
        db.raw
          .prepare(
            `UPDATE jobs SET status=?,completed_at=?,lease_owner=?,error_code=?,lease_generation=? WHERE id=?`,
          )
          .run(
            status,
            time,
            options.worker ?? null,
            options.superseded ? "DRAFT_SUPERSEDED" : null,
            status === "succeeded" ? 1 : 0,
            jobId,
          );
        if (status === "succeeded")
          db.jobs.recordStageObservation({
            jobId,
            stage: "pdf",
            generation: 1,
            rendererMs: 1,
            workCacheUsed: false,
          });
        const output = join(storageRoot, "jobs", jobId, "output");
        await mkdir(output, { recursive: true });
        const file = status === "succeeded" ? "result.pdf" : "compile.log";
        const bytes = options.bytes ?? 5;
        await writeFile(join(output, file), Buffer.alloc(bytes));
        db.artifacts.insert({
          id: `fixture-${version}`,
          job_id: jobId,
          type: status === "succeeded" ? "pdf" : "log",
          relative_path: file,
          size: bytes,
          sha256: "a".repeat(64),
          created_at: time,
        });
        return jobId;
      };
      const older = await add(1, "succeeded");
      const transfer = await add(2, "failed");
      const good = await add(3, "succeeded");
      const recentFailure = await add(4, "failed");
      const superseded = await add(5, "canceled", {
        time: old,
        superseded: true,
      });
      const stopping = await add(6, "canceled", {
        time: old,
        worker: "worker-stopping",
      });
      const running = await add(7, "running", {
        time: old,
        worker: "worker-running",
      });
      const final = await add(8, "succeeded", { time: old });
      db.raw
        .prepare("INSERT INTO project_final_versions VALUES (?,?,?)")
        .run(projectId, final, recent);
      db.artifacts.createLease({
        id: "transfer",
        jobId: transfer,
        artifactId: "fixture-2",
        createdAt: recent,
        expiresAt: future,
      });
      // Subsequent policy changes must leave the already admitted Drafts on
      // the original deadlines and generation and size thresholds.
      db.settings.upsert("draft_preview_retention_hours", 24, "admin", recent);
      db.settings.upsert("draft_preview_keep_generations", 0, "admin", recent);
      db.settings.upsert(
        "draft_preview_max_retained_bytes_per_project",
        0,
        "admin",
        recent,
      );
      const cleanup = () =>
        execFileAsync(
          process.execPath,
          [join(process.cwd(), "deploy/scripts/cleanup.mjs")],
          {
            env: {
              ...process.env,
              DATABASE_PATH: databasePath,
              STORAGE_ROOT: storageRoot,
              ARTIFACT_RETENTION_HOURS: "24",
            },
          },
        );
      const first = await cleanup();
      expect(first.stdout).toContain('"draftPreviewsScheduled":2');
      expect(db.jobs.get(final)).toMatchObject({
        status: "succeeded",
        deletion_status: "retained",
      });
      for (const id of [older, superseded]) {
        expect(db.jobs.get(id)).toBeUndefined();
        await expect(stat(join(storageRoot, "jobs", id))).rejects.toMatchObject(
          { code: "ENOENT" },
        );
      }
      for (const id of [good, recentFailure, transfer, stopping, running])
        expect((await stat(join(storageRoot, "jobs", id))).isDirectory()).toBe(
          true,
        );
      expect(
        db.drafts.previewActivity(projectId, userId, null, 24).successful
          ?.jobId,
      ).toBe(good);
      db.artifacts.deleteLease("transfer");
      db.raw
        .prepare("UPDATE jobs SET lease_owner=NULL WHERE id=?")
        .run(stopping);
      await cleanup();
      expect(db.jobs.get(transfer)).toBeUndefined();
      expect(db.jobs.get(stopping)).toBeUndefined();
      // Restored metadata for an omitted PDF cannot displace the last usable one.
      const omitted = await add(9, "succeeded", { bytes: 20 });
      db.raw
        .prepare("UPDATE artifacts SET storage_available=0 WHERE job_id=?")
        .run(omitted);
      await cleanup();
      expect(db.jobs.get(omitted)?.status).toBe("succeeded");
      expect(db.jobs.get(good)?.status).toBe("succeeded");
      expect(db.jobs.get(running)?.status).toBe("running");
    } finally {
      db.close();
    }
  });

  it("keeps Project input reusable after final Job cleanup, then collects it after Project deletion", async () => {
    const root = await mkdtemp(join(tmpdir(), "latex-project-retention-"));
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3"),
      storageRoot = join(root, "storage"),
      sourceId = `source_${"c".repeat(32)}`,
      jobId = `job_${"d".repeat(32)}`,
      old = "2000-01-01T00:00:00.000Z";
    const db = new RendererDatabase(databasePath);
    db.migrate();
    try {
      db.raw
        .prepare(
          `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
        VALUES ('user_retained','retained','retained@example.test','Retained','user','active',1,'test',?,?)`,
        )
        .run(old, old);
      db.webPrincipals.ensureAll();
      const principal = db.raw
        .prepare("SELECT * FROM web_principals WHERE user_id='user_retained'")
        .get() as { service_account_id: string; api_key_id: string };
      db.sources.insertReserved({
        id: sourceId,
        ownerUserId: "user_retained",
        size: 1,
        sha256: "c".repeat(64),
        storageKey: `jobs/${jobId}/input/source.zip`,
        timestamp: old,
        expiresAt: old,
      });
      db.raw
        .prepare(
          `UPDATE sources SET status='ready',paths_json='["main.tex"]' WHERE id=?`,
        )
        .run(sourceId);
      db.projects.insert({
        id: "project_retained",
        ownerUserId: "user_retained",
        displayName: "Retained",
        timestamp: old,
      });
      db.projects.insertRevision({
        id: "revision_retained",
        projectId: "project_retained",
        sourceId,
        displayName: "Retained",
        originalFilename: "main.tex",
        entrypoint: "main.tex",
        timestamp: old,
      });
      expect(
        db.jobs.insertQueued({
          id: jobId,
          userId: "user_retained",
          serviceAccountId: principal.service_account_id,
          apiKeyId: principal.api_key_id,
          rendererVersion: "test",
          sourceId,
          entrypoint: "main.tex",
          projectRevisionId: "revision_retained",
          timestamp: new Date().toISOString(),
          reservedOutputBytes: 0,
        }),
      ).toBe(1);
      db.raw
        .prepare(
          "UPDATE jobs SET status='succeeded',completed_at=?,updated_at=? WHERE id=?",
        )
        .run(new Date().toISOString(), new Date().toISOString(), jobId);
      // A late SVG completion must not extend the original PDF's retention.
      db.raw
        .prepare(
          `INSERT INTO job_output_stages(job_id,source_sha256,source_id,entrypoint,project_revision_id,renderer_image,
        pdf_status,pdf_generation,pdf_sha256,synctex_sha256,pdf_completed_at,svg_status,svg_generation)
        SELECT id,source_sha256,source_id,entrypoint,project_revision_id,?,'succeeded',1,?,?,?,'succeeded',2 FROM jobs WHERE id=?`,
        )
        .run(
          `sha256:${"a".repeat(64)}`,
          "a".repeat(64),
          "b".repeat(64),
          old,
          jobId,
        );
      const sourcePath = join(
        storageRoot,
        "jobs",
        jobId,
        "input",
        "source.zip",
      );
      await mkdir(join(sourcePath, ".."), { recursive: true });
      await writeFile(sourcePath, "x");
      const generations = join(storageRoot, "jobs", jobId, "outputs");
      for (const generation of ["1", "2"]) {
        await mkdir(join(generations, generation), { recursive: true });
        await writeFile(
          join(generations, generation, "compile.log"),
          "orphan or selected",
        );
      }
      const cleanup = () =>
        execFileAsync(
          process.execPath,
          [join(process.cwd(), "deploy/scripts/cleanup.mjs")],
          {
            env: {
              ...process.env,
              DATABASE_PATH: databasePath,
              STORAGE_ROOT: storageRoot,
            },
          },
        );
      await cleanup();
      expect(db.jobs.get(jobId)?.status).toBe("deleted");
      await expect(stat(generations)).rejects.toMatchObject({ code: "ENOENT" });
      expect(db.sources.get(sourceId)).toMatchObject({
        status: "ready",
        expires_at: old,
      });
      expect(
        db.sources.getOwnedReady(
          sourceId,
          "user_retained",
          new Date().toISOString(),
        )?.id,
      ).toBe(sourceId);
      expect((await stat(sourcePath)).size).toBe(1);
      expect(db.sources.storageUsageForUser("user_retained")).toBe(1);
      await cleanup();
      expect((await stat(sourcePath)).size).toBe(1);
      db.projects.softDelete(
        "project_retained",
        "user_retained",
        new Date().toISOString(),
      );
      await cleanup();
      expect(db.sources.get(sourceId)?.status).toBe("deleted");
      await expect(stat(sourcePath)).rejects.toMatchObject({ code: "ENOENT" });
      expect(db.sources.storageUsageForUser("user_retained")).toBe(0);
    } finally {
      db.close();
    }
  });

  it("prunes ended key revocations and only retained audit rows covered by the export checkpoint", async () => {
    const root = await mkdtemp(join(tmpdir(), "latex-renderer-audit-prune-"));
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3"),
      storageRoot = join(root, "storage"),
      checkpointPath = join(root, "audit", "checkpoint"),
      old = "2020-01-01T00:00:00.000Z",
      recent = new Date().toISOString();
    const database = new RendererDatabase(databasePath);
    database.migrate();
    const insert = database.raw.prepare(
      `INSERT INTO audit_logs(
         id,actor_type,actor_id,action,target_type,target_id,result,
         metadata_json,created_at
       ) VALUES (?,'system','test','test.action','test','test','success','{}',?)`,
    );
    database.settings.upsert("audit_log_retention_days", 365, "test", recent);
    insert.run("audit_old", old);
    insert.run("audit_recent", recent);
    const revoke = database.raw.prepare(
      "INSERT INTO revoked_tickets VALUES ('kid',?,'rotation',?,?)",
    );
    const atOffset = (minutes: number, hours: number, offset: string) =>
      new Date(Date.now() + minutes * 60_000 + hours * 3_600_000)
        .toISOString()
        .replace("Z", offset);
    revoke.run("active", atOffset(60, -8, "-08:00"), recent);
    revoke.run("ended", atOffset(-60, 9, "+09:00"), recent);
    const state = readAuditDatabaseState(database.raw);
    const anchor = database.raw
      .prepare(
        "SELECT token FROM audit_export_sequence WHERE audit_id='audit_old'",
      )
      .get();
    await writeAuditCheckpoint(checkpointPath, {
      format: 3,
      databaseId: state.databaseId,
      sequence: "1",
      token: String(anchor?.token),
    });
    database.close();

    const { stdout } = await execFileAsync(
      process.execPath,
      [join(process.cwd(), "deploy/scripts/cleanup.mjs")],
      {
        env: {
          ...process.env,
          DATABASE_PATH: databasePath,
          STORAGE_ROOT: storageRoot,
          AUDIT_EXPORT_CHECKPOINT: checkpointPath,
          AUDIT_LOG_RETENTION_DAYS: "36500",
        },
      },
    );
    expect(JSON.parse(stdout)).toMatchObject({ auditLogsDeleted: 1 });
    const verified = new RendererDatabase(databasePath);
    expect(
      verified.raw.prepare("SELECT id FROM audit_logs ORDER BY id").all(),
    ).toEqual([{ id: "audit_recent" }]);
    expect(
      verified.raw.prepare("SELECT selector_value FROM revoked_tickets").all(),
    ).toEqual([{ selector_value: "active" }]);
    verified.close();
  });

  it("immediately removes jobs that were explicitly marked for deletion", async () => {
    const root = await mkdtemp(join(tmpdir(), "latex-renderer-cleanup-"));
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3"),
      storageRoot = join(root, "storage"),
      jobId = "job_00000000000000000000000000000000",
      timestamp = new Date().toISOString();
    const db = new RendererDatabase(databasePath);
    db.migrate();
    db.raw
      .prepare(
        "INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at) VALUES ('user_test','subject','owner@example.com','Owner','owner','active',1,'test',?,?)",
      )
      .run(timestamp, timestamp);
    db.raw
      .prepare(
        "INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES ('sa_test','user_test','test','ci','active',1,?,?)",
      )
      .run(timestamp, timestamp);
    db.raw
      .prepare(
        "INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES ('key_test','sa_test','test','prefix','hash','v1','[]',?,'test')",
      )
      .run(timestamp);
    db.raw
      .prepare(
        "INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,completed_at) VALUES (?,'user_test','sa_test','key_test','deleting','test',1,?,?,?,?)",
      )
      .run(jobId, "0".repeat(64), timestamp, timestamp, timestamp);
    db.raw
      .prepare(
        "INSERT INTO artifacts(id,job_id,type,relative_path,size,sha256,created_at) VALUES ('artifact_test',?,'preview','previews/page-1.png',1,?,?)",
      )
      .run(jobId, "0".repeat(64), timestamp);
    db.close();
    const preview = join(
      storageRoot,
      "jobs",
      jobId,
      "output",
      "previews",
      "page-1.png",
    );
    await mkdir(join(preview, ".."), { recursive: true });
    await writeFile(preview, "x");

    const { stdout } = await execFileAsync(
      process.execPath,
      [join(process.cwd(), "deploy/scripts/cleanup.mjs")],
      {
        env: {
          ...process.env,
          DATABASE_PATH: databasePath,
          STORAGE_ROOT: storageRoot,
        },
      },
    );
    expect(JSON.parse(stdout)).toMatchObject({
      event: "cleanup.completed",
      artifactsDeleted: 1,
    });
    await expect(stat(join(storageRoot, "jobs", jobId))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const verified = new RendererDatabase(databasePath);
    expect(verified.jobs.get(jobId)?.status).toBe("deleted");
    expect(verified.jobs.get(jobId)?.deletion_status).toBe("deleted");
    expect(
      verified.raw
        .prepare("SELECT COUNT(*) AS count FROM artifacts WHERE job_id=?")
        .get(jobId),
    ).toMatchObject({ count: 0 });
    verified.close();
  });
  it("retains a shared Source until its final job is deleted", async () => {
    const root = await mkdtemp(
      join(tmpdir(), "latex-renderer-source-cleanup-"),
    );
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3"),
      storageRoot = join(root, "storage"),
      timestamp = new Date().toISOString(),
      sourceId = `source_${"a".repeat(32)}`,
      first = `job_${"a".repeat(32)}`,
      second = `job_${"b".repeat(32)}`;
    const db = new RendererDatabase(databasePath);
    db.migrate();
    db.raw
      .prepare(
        "INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at) VALUES ('user','subject','u@example.test','U','owner','active',1,'test',?,?)",
      )
      .run(timestamp, timestamp);
    db.raw
      .prepare(
        "INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES ('sa','user','sa','ci','active',1,?,?)",
      )
      .run(timestamp, timestamp);
    db.raw
      .prepare(
        "INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES ('key','sa','key','prefix','hash','v1','[]',?,'test')",
      )
      .run(timestamp);
    db.sources.insertReserved({
      id: sourceId,
      ownerUserId: "user",
      size: 1,
      sha256: "0".repeat(64),
      storageKey: `sources/${sourceId}/source.zip`,
      timestamp,
      expiresAt: "2000-01-01T00:00:00.000Z",
    });
    db.raw
      .prepare(
        "UPDATE sources SET status='ready',uploaded_at=?,paths_json='[\"main.tex\"]' WHERE id=?",
      )
      .run(timestamp, sourceId);
    for (const [id, status] of [
      [first, "deleting"],
      [second, "succeeded"],
    ] as const)
      db.raw
        .prepare(
          `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,completed_at,source_id,entrypoint) VALUES (?,'user','sa','key',?,'test',1,?,?,?,?,?,'main.tex')`,
        )
        .run(
          id,
          status,
          "0".repeat(64),
          timestamp,
          timestamp,
          timestamp,
          sourceId,
        );
    db.close();
    const path = join(storageRoot, "sources", sourceId, "source.zip");
    await mkdir(join(storageRoot, "sources", sourceId), { recursive: true });
    await writeFile(path, "x");
    const run = () =>
      execFileAsync(
        process.execPath,
        [join(process.cwd(), "deploy/scripts/cleanup.mjs")],
        {
          env: {
            ...process.env,
            DATABASE_PATH: databasePath,
            STORAGE_ROOT: storageRoot,
          },
        },
      );
    await run();
    const retained = new RendererDatabase(databasePath);
    expect(retained.sources.get(sourceId)?.status).toBe("ready");
    expect(
      retained.sources.getOwnedReady(sourceId, "user", new Date().toISOString())
        ?.id,
    ).toBe(sourceId);
    expect((await stat(path)).size).toBe(1);
    retained.raw
      .prepare("UPDATE jobs SET status='deleting' WHERE id=?")
      .run(second);
    retained.close();
    await run();
    const cleaned = new RendererDatabase(databasePath);
    expect(cleaned.sources.get(sourceId)?.status).toBe("deleted");
    cleaned.close();
    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("collects physically deleted Source rows at the history cutoff when unreferenced", async () => {
    const root = await mkdtemp(
      join(tmpdir(), "latex-renderer-source-history-"),
    );
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3");
    const storageRoot = join(root, "storage");
    await mkdir(storageRoot);
    const now = Date.parse("2026-11-28T00:00:00.000Z");
    const cutoff = now - 30 * 86_400_000;
    const timestamp = new Date(cutoff - 1).toISOString();
    const ownerUserId = "user_source_history";
    const expired = `source_${"a".repeat(32)}`;
    const recent = `source_${"b".repeat(32)}`;
    const referenced = `source_${"c".repeat(32)}`;
    const db = new RendererDatabase(databasePath);
    try {
      db.migrate();
      db.settings.upsert(
        "source_history_retention_days",
        30,
        "test",
        timestamp,
      );
      db.users.insertInvitation({
        id: ownerUserId,
        displayName: "Owner",
        role: "user",
        createdBy: "test",
        timestamp,
      });
      for (const [id, deletedAt] of [
        [expired, cutoff],
        [recent, cutoff + 1],
        [referenced, cutoff - 1],
      ] as const) {
        db.sources.insertReserved({
          id,
          ownerUserId,
          size: 1,
          sha256: "a".repeat(64),
          timestamp,
          expiresAt: timestamp,
          storageKey: `sources/${id}/source.zip`,
        });
        db.raw
          .prepare(
            "UPDATE sources SET status='deleted',deletion_status='deleted',deleted_at=? WHERE id=?",
          )
          .run(new Date(deletedAt).toISOString(), id);
      }
      const projectId = `project_${"a".repeat(32)}`;
      db.projects.insert({
        id: projectId,
        ownerUserId,
        displayName: "Retained history",
        timestamp,
      });
      db.projects.insertRevision({
        id: `revision_${"a".repeat(32)}`,
        projectId,
        sourceId: referenced,
        displayName: "Original",
        originalFilename: "source.zip",
        entrypoint: "main.tex",
        timestamp,
      });
    } finally {
      db.close();
    }

    await execFileAsync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,Date.now=()=>${now}`,
        join(process.cwd(), "deploy/scripts/cleanup.mjs"),
      ],
      {
        env: {
          ...process.env,
          DATABASE_PATH: databasePath,
          STORAGE_ROOT: storageRoot,
          SOURCE_HISTORY_RETENTION_DAYS: "90",
        },
      },
    );
    const verified = new RendererDatabase(databasePath);
    try {
      expect(verified.sources.get(expired)).toBeUndefined();
      expect(verified.sources.get(recent)?.status).toBe("deleted");
      expect(verified.sources.get(referenced)?.status).toBe("deleted");
    } finally {
      verified.close();
    }
  });

  it("records a failed Job deletion without changing its render result or starving later Jobs", async () => {
    const root = await mkdtemp(join(tmpdir(), "latex-renderer-job-retry-"));
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3"),
      storageRoot = join(root, "storage"),
      failedId = `job_${"a".repeat(32)}`,
      deletedId = `job_${"b".repeat(32)}`,
      timestamp = "2026-01-01T00:00:00.000Z";
    const db = new RendererDatabase(databasePath);
    db.migrate();
    db.raw
      .prepare(
        "INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at) VALUES ('user_retry','subject-retry','retry@example.test','Retry','owner','active',1,'test',?,?)",
      )
      .run(timestamp, timestamp);
    db.raw
      .prepare(
        "INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES ('sa_retry','user_retry','retry','ci','active',1,?,?)",
      )
      .run(timestamp, timestamp);
    db.raw
      .prepare(
        "INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES ('key_retry','sa_retry','retry','retry-prefix','hash','v1','[]',?,'test')",
      )
      .run(timestamp);
    for (const id of [failedId, deletedId]) {
      db.raw
        .prepare(
          `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,
           source_size,source_sha256,created_at,updated_at,completed_at)
           VALUES (?,'user_retry','sa_retry','key_retry','succeeded','test',1,?,?,?,?)`,
        )
        .run(id, "0".repeat(64), timestamp, timestamp, timestamp);
      expect(db.jobs.markDeleting(id, timestamp)).toBe(1);
      await mkdir(join(storageRoot, "jobs", id, "output"), {
        recursive: true,
      });
      await writeFile(
        join(storageRoot, "jobs", id, "output", "result.pdf"),
        "x",
      );
    }
    db.close();
    const failedRoot = join(storageRoot, "jobs", failedId);
    await chmod(failedRoot, 0o500);
    try {
      const { stdout } = await execFileAsync(
        process.execPath,
        [join(process.cwd(), "deploy/scripts/cleanup.mjs")],
        {
          env: {
            ...process.env,
            DATABASE_PATH: databasePath,
            STORAGE_ROOT: storageRoot,
          },
        },
      );
      expect(JSON.parse(stdout)).toMatchObject({
        event: "cleanup.completed",
        result: "partial",
        artifactsDeleted: 1,
        itemFailureCount: 1,
      });
      const verified = new RendererDatabase(databasePath),
        failed = verified.jobs.get(failedId),
        deleted = verified.jobs.get(deletedId);
      expect(failed).toMatchObject({
        status: "succeeded",
        render_status: "succeeded",
        deletion_status: "retry",
        deletion_attempts: 1,
      });
      expect(failed?.deletion_error).toMatch(/permission denied/i);
      expect(failed?.deletion_next_attempt_at).not.toBeNull();
      expect(deleted).toMatchObject({
        status: "deleted",
        render_status: "succeeded",
        deletion_status: "deleted",
      });
    } finally {
      await chmod(failedRoot, 0o700).catch(() => undefined);
    }
  });

  it("continues Source cleanup after an unsafe permanent item error", async () => {
    const root = await mkdtemp(join(tmpdir(), "latex-renderer-source-retry-"));
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3"),
      storageRoot = join(root, "storage"),
      failedId = `source_${"a".repeat(32)}`,
      deletedId = `source_${"b".repeat(32)}`,
      timestamp = "2026-01-01T00:00:00.000Z";
    const db = new RendererDatabase(databasePath);
    db.migrate();
    db.raw
      .prepare(
        "INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at) VALUES ('source_user','source-subject','source@example.test','Source','owner','active',1,'test',?,?)",
      )
      .run(timestamp, timestamp);
    for (const [id, storageKey] of [
      [failedId, "../outside-source.zip"],
      [deletedId, `sources/${deletedId}/source.zip`],
    ] as const) {
      db.sources.insertReserved({
        id,
        ownerUserId: "source_user",
        size: 1,
        sha256: "0".repeat(64),
        storageKey,
        timestamp,
        expiresAt: timestamp,
      });
      db.raw
        .prepare(
          "UPDATE sources SET status='expired',uploaded_at=?,paths_json='[\"main.tex\"]' WHERE id=?",
        )
        .run(timestamp, id);
    }
    db.close();
    const validPath = join(storageRoot, "sources", deletedId, "source.zip");
    await mkdir(join(validPath, ".."), { recursive: true });
    await writeFile(validPath, "x");

    const { stdout } = await execFileAsync(
      process.execPath,
      [join(process.cwd(), "deploy/scripts/cleanup.mjs")],
      {
        env: {
          ...process.env,
          DATABASE_PATH: databasePath,
          STORAGE_ROOT: storageRoot,
        },
      },
    );
    expect(JSON.parse(stdout)).toMatchObject({
      event: "cleanup.completed",
      result: "partial",
      sourcesDeleted: 1,
      itemFailureCount: 1,
    });
    const verified = new RendererDatabase(databasePath);
    expect(verified.sources.get(failedId)).toMatchObject({
      status: "expired",
      deletion_status: "retry",
      deletion_attempts: 1,
      deletion_error: "Unsafe source storage key",
    });
    expect(verified.sources.get(deletedId)).toMatchObject({
      status: "deleted",
      deletion_status: "deleted",
    });
    verified.raw
      .prepare(
        "UPDATE sources SET deletion_attempts=9,deletion_next_attempt_at=? WHERE id=?",
      )
      .run(timestamp, failedId);
    verified.close();
    await expect(stat(validPath)).rejects.toMatchObject({ code: "ENOENT" });

    const finalRun = await execFileAsync(
      process.execPath,
      [join(process.cwd(), "deploy/scripts/cleanup.mjs")],
      {
        env: {
          ...process.env,
          DATABASE_PATH: databasePath,
          STORAGE_ROOT: storageRoot,
        },
      },
    );
    expect(JSON.parse(finalRun.stdout)).toMatchObject({
      result: "partial",
      itemFailureCount: 1,
    });
    const permanent = new RendererDatabase(databasePath);
    expect(permanent.sources.get(failedId)).toMatchObject({
      status: "expired",
      deletion_status: "failed",
      deletion_attempts: 10,
      deletion_next_attempt_at: null,
    });
    permanent.close();
  });

  it("fences legacy cleanup and upload retries while recovery is interrupted", async () => {
    const root = await mkdtemp(join(tmpdir(), "latex-renderer-upload-lease-"));
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3"),
      storageRoot = join(root, "storage"),
      timestamp = new Date().toISOString(),
      future = new Date(Date.now() + 600_000).toISOString(),
      past = new Date(Date.now() - 60_000).toISOString(),
      jobId = `job_${"7".repeat(32)}`,
      jobSourceId = `source_${"7".repeat(32)}`,
      activeSourceId = `source_${"8".repeat(32)}`;
    const db = new RendererDatabase(databasePath);
    db.migrate();
    db.raw
      .prepare(
        "INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at) VALUES ('upload_user','upload-subject','upload@example.test','Upload','owner','active',1,'test',?,?)",
      )
      .run(timestamp, timestamp);
    db.raw
      .prepare(
        "INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES ('upload_sa','upload_user','upload','ci','active',1,?,?)",
      )
      .run(timestamp, timestamp);
    db.raw
      .prepare(
        "INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES ('upload_key','upload_sa','upload','upload-prefix','hash','v1','[]',?,'test')",
      )
      .run(timestamp);
    for (const id of [jobSourceId, activeSourceId])
      db.sources.insertReserved({
        id,
        ownerUserId: "upload_user",
        size: 1,
        sha256: "0".repeat(64),
        storageKey: `sources/${id}/source.zip`,
        timestamp,
        expiresAt: future,
      });
    db.jobs.insertReserved({
      id: jobId,
      userId: "upload_user",
      serviceAccountId: "upload_sa",
      apiKeyId: "upload_key",
      rendererVersion: "test",
      sourceSize: 1,
      sourceSha256: "0".repeat(64),
      sourceId: jobSourceId,
      timestamp,
      reservedOutputBytes: 1,
    });
    db.security.insertNonce("job-upload-nonce", jobId, future);
    db.security.insertSourceNonce(
      "source-upload-nonce",
      activeSourceId,
      future,
    );
    db.claimNonce("job-upload-nonce", jobId, "crashed-owner", future);
    db.claimSourceNonce(
      "source-upload-nonce",
      activeSourceId,
      "live-owner",
      future,
    );
    db.transitionJob(jobId, ["reserved"], "uploading");
    db.sources.transition(jobSourceId, ["reserved"], "uploading", timestamp);
    db.sources.transition(activeSourceId, ["reserved"], "uploading", timestamp);
    db.raw
      .prepare(
        "UPDATE used_nonces SET claim_expires_at=? WHERE nonce='job-upload-nonce'",
      )
      .run(past);
    db.close();

    const script = join(process.cwd(), "deploy/scripts/cleanup.mjs");
    const env = {
      ...process.env,
      DATABASE_PATH: databasePath,
      STORAGE_ROOT: storageRoot,
    };
    const run = () =>
      execFileAsync(process.execPath, [script], { env, timeout: 10_000 });

    const interruptRecovery = async (
      kind: "job" | "source",
      sourceId: string,
      owner: string,
      step: "remove" | "sync",
    ) => {
      const directory = join(storageRoot, "sources", sourceId);
      const inspection = join(directory, `.inspect-${owner}`);
      const archive = join(directory, "source.zip");
      const staging = `${archive}.${owner}.tmp`;
      await mkdir(join(inspection, "nested"), { recursive: true });
      await writeFile(join(inspection, "nested", "main.tex"), "contents");
      await writeFile(archive, "published by the crashed uploader");
      await writeFile(staging, "staging from the crashed uploader");

      const preload = `
        import fs from "node:fs/promises";
        import { syncBuiltinESMExports } from "node:module";
        const pause = (phase) => new Promise((resume) => {
          process.once("message", resume);
          process.send(phase);
        });
        const { rm, open } = fs;
        fs.rm = async (path, ...args) => {
          if (${step === "remove"} && path === ${JSON.stringify(inspection)})
            await pause("inspection");
          if (${step === "remove"} && path === ${JSON.stringify(archive)})
            await pause("archive");
          return rm(path, ...args);
        };
        fs.open = async (path, ...args) => {
          const handle = await open(path, ...args);
          if (${step === "sync"} && path === ${JSON.stringify(directory)})
            handle.sync = () => pause("sync");
          return handle;
        };
        syncBuiltinESMExports();
      `;
      const child = fork(script, [], {
        env,
        execArgv: [
          "--import",
          `data:text/javascript,${encodeURIComponent(preload)}`,
        ],
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      });
      const exited = once(child, "exit");
      const writer = new RendererDatabase(databasePath);
      const waitForPause = async (): Promise<unknown> =>
        (
          await once(child, "message", { signal: AbortSignal.timeout(5_000) })
        )[0];
      try {
        expect(await waitForPause()).toBe(
          step === "remove" ? "inspection" : "sync",
        );
        writer.raw.exec("PRAGMA busy_timeout=0");
        // Succeeds immediately while removal or directory sync is stalled.
        writer.transaction(() =>
          writer.settings.upsert("fixture_write", kind, "test", timestamp),
        );
        if (step === "remove") {
          const unlinkPaused = waitForPause();
          child.send("continue");
          expect(await unlinkPaused).toBe("archive");
        }
        const nonce = `${kind}-upload-nonce`;
        const table = kind === "job" ? "used_nonces" : "source_upload_nonces";
        const reservation = writer.raw
          .prepare(
            `SELECT state,claim_owner,claim_expires_at FROM ${table} WHERE nonce=?`,
          )
          .get(nonce);
        const legacyChanges = writer.transaction(() => {
          // Run the previous release's recovery CAS using the owner it would
          // read now. It has no knowledge of the new filesystem lock.
          const result = writer.raw
            .prepare(
              `UPDATE ${table} SET
             state=CASE WHEN expires_at>? THEN 'released' ELSE 'expired' END,
             claim_owner=NULL,claimed_at=NULL,claim_expires_at=NULL
             WHERE nonce=? AND state='claimed' AND claim_owner=?
             AND (claim_expires_at IS NULL OR claim_expires_at<=?)`,
            )
            .run(timestamp, nonce, String(reservation?.claim_owner), timestamp);
          if (result.changes === 1) {
            if (kind === "job")
              writer.transitionJob(jobId, ["uploading"], "reserved");
            writer.sources.transition(
              sourceId,
              ["uploading"],
              "reserved",
              timestamp,
            );
          }
          return Number(result.changes);
        });
        const publishRetry = async () => {
          writer.transaction(() => {
            if (kind === "job") {
              writer.claimNonce(nonce, jobId, "retry-owner", future);
              writer.transitionJob(jobId, ["reserved"], "uploading");
            } else {
              writer.claimSourceNonce(nonce, sourceId, "retry-owner", future);
            }
            writer.sources.transition(
              sourceId,
              ["reserved"],
              "uploading",
              timestamp,
            );
          });
          await writeFile(archive, "replacement archive");
          writer.transaction(() => {
            if (kind === "job") {
              writer.consumeNonce(nonce, "retry-owner");
              writer.transitionJob(jobId, ["uploading"], "queued", {
                queued_at: timestamp,
              });
            } else writer.consumeSourceNonce(nonce, "retry-owner");
            writer.sources.transition(
              sourceId,
              ["uploading"],
              "ready",
              timestamp,
            );
          });
        };
        await expect(publishRetry()).rejects.toMatchObject({
          code: "UPLOAD_TICKET_REPLAYED",
        });
        expect(legacyChanges).toBe(0);
        expect(reservation?.state).toBe("claimed");
        expect(reservation?.claim_owner).not.toBe(owner);
        expect(String(reservation?.claim_expires_at) > future).toBe(true);
        const renew =
          kind === "job"
            ? writer.extendNonceClaim(nonce, owner, timestamp, future)
            : writer.extendSourceNonceClaim(nonce, owner, timestamp, future);
        expect(renew).toBe(0);
        expect(writer.sources.get(sourceId)?.status).toBe("uploading");
        expect(
          writer.sources.claimUploadLease(
            sourceId,
            "upload_user",
            "chunk-writer",
            timestamp,
            future,
          ),
        ).toBeUndefined();
        await expect(stat(staging)).rejects.toMatchObject({ code: "ENOENT" });
        if (kind === "job") {
          expect(writer.jobs.get(jobId)?.status).toBe("uploading");
          expect(await readFile(archive, "utf8")).toBe(
            "published by the crashed uploader",
          );
        } else {
          await expect(stat(archive)).rejects.toMatchObject({ code: "ENOENT" });
          await expect(stat(inspection)).rejects.toMatchObject({
            code: "ENOENT",
          });
          writer.raw
            .prepare("UPDATE sources SET expires_at=? WHERE id=?")
            .run(past, sourceId);
          const overlap = JSON.parse((await run()).stdout) as Record<
            string,
            unknown
          >;
          expect(overlap).toMatchObject({
            staleSourceUploadsRecovered: 0,
            sourcesDeleted: 0,
          });
          expect(writer.sources.get(sourceId)?.status).toBe("uploading");
        }
      } finally {
        writer.close();
        child.kill("SIGKILL");
        await exited;
      }
      await expect(exited).resolves.toEqual([null, "SIGKILL"]);
      return { archive, inspection };
    };

    const jobFiles = await interruptRecovery(
      "job",
      jobSourceId,
      "crashed-owner",
      "remove",
    );
    const first = JSON.parse((await run()).stdout) as Record<string, unknown>;
    expect(first).toMatchObject({
      staleJobUploadsRecovered: 1,
      staleSourceUploadsRecovered: 0,
    });
    await expect(stat(jobFiles.archive)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(jobFiles.inspection)).rejects.toMatchObject({
      code: "ENOENT",
    });
    const recovered = new RendererDatabase(databasePath);
    expect(recovered.jobs.get(jobId)?.status).toBe("reserved");
    expect(recovered.sources.get(jobSourceId)?.status).toBe("reserved");
    expect(recovered.sources.get(activeSourceId)?.status).toBe("uploading");
    expect(
      recovered.raw
        .prepare(
          "SELECT state,expires_at,claim_expires_at FROM used_nonces WHERE nonce='job-upload-nonce'",
        )
        .get(),
    ).toEqual({
      state: "released",
      expires_at: future,
      claim_expires_at: null,
    });
    recovered.raw
      .prepare(
        "UPDATE source_upload_nonces SET claim_expires_at=? WHERE nonce='source-upload-nonce'",
      )
      .run(past);
    recovered.close();

    await interruptRecovery("source", activeSourceId, "live-owner", "sync");
    const second = JSON.parse((await run()).stdout) as Record<string, unknown>;
    expect(second).toMatchObject({
      event: "cleanup.completed",
      cleanupBacklog: { count: 0, oldestPendingSeconds: null },
      deletedProjectsScrubbed: 0,
      staleJobUploadsRecovered: 0,
      staleSourceUploadsRecovered: 1,
      sourcesDeleted: 1,
    });
    const expired = new RendererDatabase(databasePath);
    expect(expired.sources.get(activeSourceId)?.status).toBe("deleted");
    expired.close();
  });
});

function seedLegacyDeletedProjects(db: RendererDatabase) {
  // Schema 33 supports direct revision changes and predates the scrub.
  applyMigrationsThrough(db, 33);

  const old = "2026-01-01T00:00:00.000Z";
  const now = new Date().toISOString();
  db.raw.exec(`
    INSERT INTO users(id,email,display_name,role,status,created_by,created_at,updated_at)
    VALUES ('legacy-owner','legacy@example.test','Legacy','owner','active','test','${old}','${old}'),
           ('active-owner','active@example.test','Active','user','active','test','${old}','${old}');
    INSERT INTO projects(id,owner_user_id,display_name,created_at,updated_at,deleted_at)
    VALUES ('legacy','legacy-owner','Legacy','${old}','${old}','${old}'),
           ('active','active-owner','Active','${old}','${old}',NULL);
    WITH RECURSIVE batch(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM batch WHERE n<100)
    INSERT INTO projects(id,owner_user_id,display_name,created_at,updated_at,deleted_at)
    SELECT printf('extra-%03d',n),'legacy-owner','Extra','${old}','${now}','${now}' FROM batch;
    INSERT INTO project_document_conditions(project_id,version,conditions_json,created_at)
    SELECT id,1,'[{"kind":"preserve","basis":"user_specified","text":"Condition one"}]','${old}' FROM projects
    UNION ALL SELECT 'legacy',2,'[{"kind":"preserve","basis":"user_specified","text":"Condition two"}]','${old}'
    UNION ALL SELECT 'legacy',3,'[{"kind":"preserve","basis":"user_specified","text":"Unreferenced"}]','${old}';
  `);
  db.webPrincipals.ensureAll();
  db.raw.exec(`
    INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
    VALUES ('source','legacy-owner',1,'${"a".repeat(64)}','sources/legacy/source.zip','ready','${old}','${old}','2999-01-01');
    INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at)
    VALUES ('parent','legacy','source',1,'Parent','main.tex','main.tex','${old}'),
           ('revision','legacy','source',2,'Revision','main.tex','revised.tex','${old}');
    INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_id,
                     project_revision_id,source_size,source_sha256,created_at,updated_at,completed_at)
    SELECT 'reviewed-job',user_id,service_account_id,api_key_id,'succeeded','test','source',
           'revision',1,'${"a".repeat(64)}','${now}','${now}','${now}'
    FROM web_principals WHERE user_id='legacy-owner';
    INSERT INTO project_adopted_revisions VALUES ('legacy','revision','${old}');
    INSERT INTO project_protected_revisions VALUES ('legacy','parent');
    INSERT INTO project_revision_changes
    VALUES ('change','legacy','revision','parent',1,1,'Private Draft description','${old}'),
           ('direct-change','legacy','revision','parent',NULL,2,'Private direct edit description','${old}');
    INSERT INTO project_pdf_reviews VALUES (
      'review','legacy','revision','reviewed-job','${"b".repeat(64)}','sha256:test',1,
      '{"checks":[{"type":"visual","status":"passed","pages":[1],"note":"Private note"},{"type":"machine","status":"not_checked"}],"guideVersion":"v1"}',
      '${old}'
    );
  `);
  db.audit({
    actorType: "user",
    actorId: "legacy-owner",
    action: "project.deleted",
    targetType: "project",
    targetId: "legacy",
    result: "success",
  });
}

async function cleanupBacklogFixture(size = 105, schemaVersion?: number) {
  const root = await mkdtemp(join(tmpdir(), "latex-cleanup-backlog-"));
  roots.push(root);
  const databasePath = join(root, "renderer.sqlite3"),
    storageRoot = join(root, "storage"),
    coordination = join(root, "backup-coordination"),
    now = Date.now(),
    old = new Date(now - 48 * 3_600_000).toISOString(),
    sha256 = "a".repeat(64);
  await mkdir(coordination);
  const db = new RendererDatabase(databasePath);
  if (schemaVersion === undefined) db.migrate();
  else applyMigrationsThrough(db, schemaVersion);
  db.raw
    .prepare(
      `INSERT INTO users(id,email,display_name,role,status,security_version,created_by,created_at,updated_at)
       VALUES ('user','backlog@example.test','Owner','owner','active',1,'test',?,?)`,
    )
    .run(old, old);
  db.webPrincipals.ensureAll();
  const insertJob = db.raw.prepare(
    `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,
      source_size,source_sha256,created_at,updated_at,completed_at)
     VALUES (?,?,?,?,'succeeded','test',1,?,?,?,?)`,
  );
  const insertSource = db.raw.prepare(
    `INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
     VALUES (?,?,1,?,?,'ready',?,?,?)`,
  );
  const write = async (id: string, path: string) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "x");
    return { id, path };
  };
  const addJob = (index: number, completedAt = old, owner = "user") => {
    const id = `job_${index.toString(16).padStart(32, "0")}`;
    const principal = db.webPrincipals.ensure(owner);
    insertJob.run(
      id,
      owner,
      principal.service_account_id,
      principal.api_key_id,
      sha256,
      completedAt,
      completedAt,
      completedAt,
    );
    return write(id, join(storageRoot, "jobs", id, "output", "result.pdf"));
  };
  const addSource = (index: number, expiresAt = old, owner = "user") => {
    const id = `source_${index.toString(16).padStart(32, "0")}`;
    const key = `sources/${id}/source.zip`;
    insertSource.run(id, owner, sha256, key, old, old, expiresAt);
    return write(id, join(storageRoot, key));
  };
  for (let index = 0; index < size - 1; index++) {
    await addJob(index);
    await addSource(index);
  }
  const lastJob = await addJob(size - 1),
    lastSource = await addSource(size - 1);

  async function runProcess({
    expireDuring,
    clock,
    stopDuring,
    args = [],
    draftRetentionHours,
    jobRemovalFailures = 0,
    sourceVerificationFailure,
    environment,
  }: {
    expireDuring?: "jobs" | "sources";
    clock?: number;
    stopDuring?: "jobs" | "sources";
    args?: string[];
    draftRetentionHours?: string;
    jobRemovalFailures?: number;
    sourceVerificationFailure?: { id: string; code: string | null };
    environment?: NodeJS.ProcessEnv;
  } = {}) {
    // Inject filesystem failures, stops or budget expiry without depending on disk speed.
    const preload = `
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      import { join, sep } from "node:path";
      import { performance } from "node:perf_hooks";
      globalThis.Date = class extends Date {
        constructor(...args) { super(...(args.length ? args : [${clock ?? now}])); }
        static now() { return ${clock ?? now}; }
      };
      let elapsed = 0;
      Object.defineProperty(performance, "now", { value: () => elapsed });
      const parent = join(process.env.STORAGE_ROOT, ${JSON.stringify(stopDuring ?? expireDuring ?? "sources")});
      const jobs = join(process.env.STORAGE_ROOT, "jobs") + sep;
      let jobRemovalFailures = ${jobRemovalFailures};
      const sourceVerificationFailure = ${JSON.stringify(sourceVerificationFailure ?? null)};
      const open = fs.open;
      fs.open = async (path, ...options) => {
        if (sourceVerificationFailure && path.endsWith(sep + sourceVerificationFailure.id)) {
          const error = new Error("Injected Source verification failure");
          if (sourceVerificationFailure.code !== null) error.code = sourceVerificationFailure.code;
          throw error;
        }
        return open(path, ...options);
      };
      const rm = fs.rm;
      fs.rm = async (path, options) => {
        if (jobRemovalFailures > 0 && path.startsWith(jobs)) {
          jobRemovalFailures--;
          throw new Error("Injected Job removal failure");
        }
        await rm(path, options);
        if (path.startsWith(parent + sep)) {
          if (${JSON.stringify(stopDuring !== undefined)}) process.kill(process.pid, "SIGKILL");
          if (${JSON.stringify(expireDuring !== undefined)}) elapsed = 1000;
        }
      };
      syncBuiltinESMExports();
    `;
    const nodeArgs =
      expireDuring ||
      clock !== undefined ||
      stopDuring ||
      jobRemovalFailures > 0 ||
      sourceVerificationFailure
        ? ["--import", `data:text/javascript,${encodeURIComponent(preload)}`]
        : [];
    try {
      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        [
          "--import",
          new URL("./fixtures/host-readings.mjs", import.meta.url).href,
          ...nodeArgs,
          join(process.cwd(), "deploy/scripts/cleanup.mjs"),
          ...args,
        ],
        {
          env: {
            ...process.env,
            DATABASE_PATH: databasePath,
            STORAGE_ROOT: storageRoot,
            BACKUP_SOURCE_COORDINATION_DIR:
              process.platform === "linux" ? coordination : undefined,
            ARTIFACT_RETENTION_HOURS: "24",
            DRAFT_PREVIEW_RETENTION_HOURS: draftRetentionHours,
            CLEANUP_MAX_RUN_SECONDS: expireDuring ? "1" : undefined,
            ...environment,
          },
        },
      );
      return { code: 0, stdout, stderr, signal: null };
    } catch (error) {
      if (error !== null && typeof error === "object" && "stdout" in error)
        return error as {
          code: number | null;
          stdout: string;
          stderr: string;
          signal: string | null;
        };
      throw error;
    }
  }

  return {
    db,
    coordination,
    now,
    storageRoot,
    addJob,
    addSource,
    lastJob,
    lastSource,
    runProcess,
    deletionCounts(table: "jobs" | "sources") {
      return db.raw
        .prepare(
          `SELECT deletion_status,deletion_attempts,COUNT(*) AS count FROM ${table}
           GROUP BY deletion_status,deletion_attempts ORDER BY deletion_status`,
        )
        .all();
    },
    run: async (options?: Parameters<typeof runProcess>[0]) => {
      const { code, stdout } = await runProcess(options);
      expect(code).toBe(0);
      return JSON.parse(stdout) as unknown;
    },
  };
}
