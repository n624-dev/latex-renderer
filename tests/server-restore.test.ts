import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { guardHostMutation } from "../deploy/scripts/mutation-lock.mjs";
import { acquireInheritedMutationLockForPath } from "../deploy/scripts/inherited-mutation-lock.mjs";

const enabled =
  process.platform === "linux" &&
  ["/usr/bin/age", "/usr/bin/age-keygen"].every((file) => existsSync(file));
describe.skipIf(!enabled)(
  "scheduled backup restore on isolated storage",
  () => {
    let root: string,
      template: string,
      dir: string,
      name: string,
      version: number;
    const database = "renderer.sqlite3";
    const id = "source_" + "1".repeat(32);
    const key = "jobs/job_" + "1".repeat(32) + "/input/source.zip";
    const jobId = "job_" + "2".repeat(32);
    const pdf = join("jobs", jobId, "outputs", "1", "result.pdf");
    const release = {
      version: "1.2.3",
      commit: "a".repeat(40),
      rendererRuntimeFingerprint: "b".repeat(64),
    };
    const before = "before restore";
    const saved = "saved revision";
    const time = "2026-01-01T00:00:00.000Z";
    const data = () => join(dir, "data");
    beforeAll(() => {
      root = mkdtempSync(join(tmpdir(), "restore-test-"));
      template = join(root, "template");
      const storage = join(template, "data/storage");
      mkdirSync(join(storage, key, ".."), { recursive: true });
      mkdirSync(join(storage, "sources"));
      writeFileSync(join(storage, key), saved);
      writeFileSync(
        join(template, ".latex-renderer-release.json"),
        JSON.stringify(release),
      );
      const path = join(template, "data", database);
      const db = new RendererDatabase(path);
      db.migrate();
      version = Number(
        db.raw.prepare("SELECT max(version) AS v FROM schema_migrations").get()
          ?.v,
      );
      db.users.insertInvitation({
        id: "user_owner",
        email: null,
        displayName: "Owner",
        role: "owner",
        createdBy: "test",
        timestamp: time,
      });
      db.raw
        .prepare(
          "INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at) VALUES(?,'user_owner',?,?,?,'ready',?,?,?)",
        )
        .run(
          id,
          saved.length,
          createHash("sha256").update(saved).digest("hex"),
          key,
          time,
          time,
          time,
        );
      db.projects.insert({
        id: "project_1",
        ownerUserId: "user_owner",
        displayName: saved,
        timestamp: time,
      });
      db.raw
        .prepare(
          "INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at) VALUES('revision_1','project_1',?,1,'First','main.tex','main.tex',?)",
        )
        .run(id, time);
      const principal = db.webPrincipals.ensure("user_owner");
      db.jobs.insertQueued({
        id: jobId,
        userId: "user_owner",
        sourceId: id,
        timestamp: time,
        entrypoint: "main.tex",
        projectRevisionId: "revision_1",
        rendererVersion: "test",
        reservedOutputBytes: 0,
        outputs: ["pdf"],
        serviceAccountId: principal.service_account_id,
        apiKeyId: principal.api_key_id,
      });
      db.transitionJob(jobId, ["queued"], "succeeded", { completed_at: time });
      mkdirSync(join(storage, pdf, ".."), { recursive: true });
      writeFileSync(join(storage, pdf), saved);
      db.raw
        .prepare(
          "INSERT INTO artifacts(id,job_id,type,storage_generation,relative_path,sha256,size,created_at) VALUES('artifact_pdf',?,'pdf',1,'result.pdf',?,?,?)",
        )
        .run(
          jobId,
          createHash("sha256").update(saved).digest("hex"),
          saved.length,
          time,
        );
      db.raw
        .prepare(
          "INSERT INTO project_kept_jobs(job_id,project_id,reason,policy_id,kept_at) VALUES(?,'project_1','individual','policy_1',?)",
        )
        .run(jobId, time);
      db.close();
      const identity = join(template, "identity"),
        recipient = join(template, "recipient");
      execFileSync("/usr/bin/age-keygen", ["-o", identity], { stdio: "pipe" });
      writeFileSync(
        recipient,
        execFileSync("/usr/bin/age-keygen", ["-y", identity]),
      );
      const backups = join(template, "backups");
      execFileSync(
        process.execPath,
        [resolve("deploy/scripts/backup.mjs"), "--create-only"],
        {
          cwd: template,
          timeout: 15000,
          env: {
            PATH: "/usr/bin:/bin",
            TMPDIR: root,
            DATABASE_PATH: path,
            STORAGE_ROOT: storage,
            BACKUP_DIRECTORY: backups,
            BACKUP_AGE_RECIPIENT_FILE: recipient,
          },
        },
      );
      name =
        readdirSync(backups).find((file) => file.endsWith(".tar.age")) ?? "";
      expect(name).toBeTruthy();
      writeFileSync(join(storage, key), before);
      writeFileSync(join(storage, pdf), before);
      writeFileSync(join(storage, "sources/current"), before);
      // Keep a private WAL with an uncheckpointed edit in each fixture.
      const live = new DatabaseSync(path);
      live.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
      live.prepare("UPDATE projects SET display_name=?").run(before);
      live.exec(
        "UPDATE project_kept_jobs SET kept_at='9999-01-01T00:00:00.000Z'",
      );
      cpSync(template, join(root, "live"), { recursive: true });
      live.close();
    }, 30000);
    afterAll(() => {
      if (root) rmSync(root, { recursive: true, force: true });
    });
    beforeEach(() => {
      dir = mkdtempSync(join(root, "case-"));
      cpSync(join(root, "live"), dir, { recursive: true });
    });
    function run(scenario: string, approval = "", kill = false) {
      const child = spawnSync(
        process.execPath,
        [
          "tests/fixtures/server-restore.mjs",
          dir,
          scenario,
          name,
          approval,
          String(version),
        ],
        {
          encoding: "utf8",
          timeout: 15000,
          env: { PATH: "/usr/bin:/bin", TMPDIR: dir },
        },
      );
      expect(child.error).toBeUndefined();
      if (kill) expect(child.signal, child.stderr).toBe("SIGKILL");
      else expect(child.status, child.stderr).toBe(0);
      return child.stdout;
    }
    function preview() {
      return JSON.parse(run("preview")) as {
        approval: string;
        projectInputs: number;
        lostOrChanged: { projects: number };
      };
    }
    async function checkAdmission(blocked: boolean) {
      const state = join(dir, "state");
      expect(existsSync(join(state, "resume.json"))).toBe(blocked);
      expect(existsSync(join(state, "last.json"))).toBe(!blocked);
      for (const privileged of [true, false]) {
        const lock = await acquireInheritedMutationLockForPath(
          join(dir, "lock"),
        );
        const allowed = guardHostMutation(lock, state, privileged);
        if (blocked) {
          await expect(allowed).rejects.toMatchObject({
            code: "MUTATION_LOCK_BUSY",
            publicMessage:
              "Finish backup restore with sudo n624-latex server restore recover",
          });
        } else await (await allowed).release();
      }
    }
    function check(restored: boolean) {
      const value = restored ? saved : before;
      expect(readFileSync(join(data(), "storage", key), "utf8")).toBe(value);
      expect(readFileSync(join(data(), "storage", pdf), "utf8")).toBe(value);
      expect(existsSync(join(data(), "storage/sources/current"))).toBe(
        !restored,
      );
      const db = new DatabaseSync(join(data(), database));
      try {
        expect(
          db.prepare("SELECT display_name FROM projects").get()?.display_name,
        ).toBe(value);
        expect(
          db
            .prepare(
              "SELECT value_json FROM system_settings WHERE key='maintenance_mode'",
            )
            .get()?.value_json,
        ).toBe(JSON.stringify(restored ? "lockdown" : "normal"));
      } finally {
        db.close();
      }
    }
    it("leaves the WAL, storage, units and receipts untouched during preview", () => {
      const main = join(data(), database);
      const bytes = () =>
        ["", "-shm", "-wal"].map((suffix) => readFileSync(main + suffix));
      const initial = bytes();
      expect(preview()).toMatchObject({
        projectInputs: 1,
        finalFiles: 1,
        lostOrChanged: { projects: 1, project_kept_jobs: 1 },
        newer: { project_kept_jobs: 1 },
      });
      expect(
        bytes().every((file, index) =>
          file.equals(initial[index] ?? Buffer.alloc(0)),
        ),
      ).toBe(true);
      expect(existsSync(join(dir, "state"))).toBe(false);
      expect(existsSync(join(dir, "stopped"))).toBe(false);
    });
    it.each(["space", "version", "schema", "busy"])(
      "fails closed for %s",
      (scenario) => {
        run(scenario);
        expect(existsSync(join(dir, "stopped"))).toBe(false);
        check(false);
      },
    );
    it("gates timers and sockets and resumes just the original units", () => {
      run("services");
    });
    it("keeps maintenance gated when a service fails to start and retries the restart", async () => {
      run("serviceFailure", preview().approval);
      await checkAdmission(false);
      check(true);
    }, 30000);
    it("rechecks after stopping writers", () => {
      run("changedDuringStop", preview().approval);
      check(false);
    });
    it("checks Project input hashes even in a valid encrypted archive", () => {
      const archive = join(dir, "backups", name);
      const contents = join(dir, "archive");
      mkdirSync(contents);
      const tar = join(dir, "archive.tar");
      execFileSync("/usr/bin/age", [
        "-d",
        "-i",
        join(dir, "identity"),
        "-o",
        tar,
        archive,
      ]);
      execFileSync("/usr/bin/tar", ["-C", contents, "-xf", tar]);
      writeFileSync(
        join(contents, "project-sources", id, "source.zip"),
        "x".repeat(saved.length),
      );
      execFileSync("/usr/bin/tar", [
        "-C",
        contents,
        "-cf",
        tar,
        database,
        "manifest.json",
        "project-sources",
        "jobs",
      ]);
      rmSync(archive);
      execFileSync("/usr/bin/age", [
        "-R",
        join(dir, "recipient"),
        "-o",
        archive,
        tar,
      ]);
      run("invalid");
      check(false);
    });
    it("rejects damaged ciphertext", () => {
      writeFileSync(join(dir, "backups", name), "damaged");
      run("invalid");
      check(false);
    });
    it("rejects changed data even if no row count changes", () => {
      const { approval } = preview();
      writeFileSync(join(data(), "storage/sources/current"), "newer");
      run("stale", approval);
      expect(existsSync(join(dir, "stopped"))).toBe(false);
    });
    it.each(["cli", "menu", "concurrent", "resumeFailure"])(
      "confirms exactly once via %s",
      async (scenario) => {
        const { approval } = preview();
        run(scenario, approval);
        await checkAdmission(scenario === "resumeFailure");
        run("recover");
        await checkAdmission(false);
        run("stale", approval);
        check(true);
      },
      30000,
    );
    it("returns to the original DB and files on failed installed verification", () => {
      run("corruptInstalled", preview().approval);
      check(false);
    });
    const committed = [
      "committed",
      "release",
      "resumed",
      "recorded",
      "complete",
    ];
    const paths = [
      database + "-wal",
      database + "-shm",
      database,
      "storage/sources",
      "storage/jobs",
    ];
    it.each(["scratch", "previewed"])(
      "reclaims private scratch after SIGKILL at %s",
      (step) => {
        run(step, preview().approval, true);
        run("recover");
        expect(existsSync(join(dir, "state.stage"))).toBe(false);
        expect(existsSync(join(dir, "stopped"))).toBe(false);
        check(false);
      },
    );
    it.each([
      "stopping",
      "stopped",
      "staged",
      "switching",
      ...paths.map((path) => "save:" + path),
      ...paths.slice(2).map((path) => "install:" + path),
      "verified",
      ...paths.slice(2).map((path) => "reject:" + path),
      ...paths.map((path) => "undo:" + path),
      "rolledBack",
      ...committed,
    ])(
      "recovers after SIGKILL at %s",
      async (step) => {
        const { approval } = preview();
        run(step, approval, true);
        if (step === "release" || step === "resumed")
          await checkAdmission(true);
        run("recover");
        if (committed.includes(step)) await checkAdmission(false);
        expect(JSON.parse(run("recover"))).toEqual({ phase: "idle" });
        check(committed.includes(step));
        expect(readFileSync(join(dir, "stopped"), "utf8")).toBe("resumed");
      },
      30000,
    );
  },
);
