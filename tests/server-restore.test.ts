import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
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
    const font = createHash("sha256").update(saved).digest("hex");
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
      db.transitionJob(jobId, ["queued"], "succeeded", {
        completed_at: time,
        output_size: saved.length,
      });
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
      db.raw.exec(`
        INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
          SELECT 'one_off',owner_user_id,size,sha256,'one-off.zip',status,created_at,updated_at,expires_at FROM sources;
        INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,
          created_at,updated_at,source_id)
          SELECT kind,user_id,service_account_id,api_key_id,'queued',renderer_version,0,source_sha256,
            created_at,updated_at,CASE WHEN kind='one_off' THEN kind END
          FROM jobs CROSS JOIN (SELECT 'one_off' AS kind UNION ALL SELECT 'legacy' UNION ALL SELECT 'draft');
        UPDATE jobs SET status='running',lease_owner='worker',lease_expires_at='2099-01-01' WHERE id='one_off';
        INSERT INTO job_draft_inputs(job_id,project_id,draft_version) VALUES ('draft','project_1',1);
        INSERT INTO job_draft_input_files VALUES ('draft','main.tex','${id}','main.tex');
      `);
      db.raw.prepare("UPDATE jobs SET source_sha256=? WHERE id='draft'").run(
        createHash("sha256")
          .update(
            JSON.stringify([
              { path: "main.tex", source_id: id, source_path: "main.tex" },
            ]),
          )
          .digest("hex"),
      );
      db.close();
      const identity = join(template, "identity"),
        recipient = join(template, "recipient");
      execFileSync("/usr/bin/age-keygen", ["-o", identity], { stdio: "pipe" });
      writeFileSync(
        recipient,
        execFileSync("/usr/bin/age-keygen", ["-y", identity]),
      );
      const backups = join(template, "backups");
      const backup = () => {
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
      };
      backup();
      renameSync(join(backups, name), join(template, "legacy.age"));
      const registered = new DatabaseSync(path);
      registered
        .prepare(
          `INSERT INTO font_versions
        (id,owner_user_id,scope,origin,version,license_name,license_text,filename,faces_json,sha256,size,charged_bytes,state,created_at)
        VALUES ('font_1','user_owner','private','upload','1','test','test','a.ttf','[]',?,?,?,'ready',?)`,
        )
        .run(font, saved.length, saved.length, time);
      registered.close();
      mkdirSync(join(storage, "fonts"));
      writeFileSync(join(storage, "fonts", font), saved);
      backup();
      rmSync(join(storage, "fonts", font));
      writeFileSync(join(storage, "fonts/current"), before);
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
        replace: string[];
        lostOrChanged: Record<string, number>;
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
    function check(restored: boolean, fontsRestored = restored) {
      const fonts = join(data(), "storage/fonts");
      expect(readdirSync(fonts)).toEqual([fontsRestored ? font : "current"]);
      expect(
        readFileSync(join(fonts, fontsRestored ? font : "current"), "utf8"),
      ).toBe(fontsRestored ? saved : before);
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
      const plan = preview();
      expect(plan.replace).toContain("storage/fonts");
      expect(plan).toMatchObject({
        projectInputs: 1,
        finalFiles: 1,
        restoreFonts: true,
        fontFiles: 1,
        currentFiles: { "storage/fonts": { files: 1, bytes: before.length } },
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
    it("compares a table larger than the SQLite heap, including nullable and generated columns", () => {
      const live = new DatabaseSync(join(data(), database));
      live.exec(`
        INSERT INTO system_settings VALUES(NULL,'1','test','9999-01-01'),(NULL,'1','test','9999-01-01');
        WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<384)
        INSERT INTO idempotency_records(actor_type,actor_id,operation,key_hash,request_hash,response_json,expires_at,created_at)
          SELECT 'user','owner','save',n,'hash',hex(zeroblob(32768)),'2099-01-01','2000-01-01' FROM rows;
      `);
      live.close();
      expect(JSON.parse(run("bounded"))).toMatchObject({
        lostOrChanged: {
          idempotency_records: 384,
          projects: 1,
          project_kept_jobs: 1,
          system_settings: 1,
        },
        newer: { project_kept_jobs: 1, system_settings: 1 },
      });
    }, 20000);
    it("cancels only Jobs missing archived inputs and keeps frozen Draft previews", () => {
      const plan = preview();
      expect(plan.lostOrChanged).toMatchObject({ jobs: 2 });
      const read = () => {
        const db = new DatabaseSync(join(data(), database));
        try {
          return db
            .prepare(
              "SELECT id,status,lease_owner,error_code FROM jobs WHERE id<>? ORDER BY id",
            )
            .all(jobId);
        } finally {
          db.close();
        }
      };
      expect(read()).toMatchObject([
        { status: "queued" },
        { status: "queued" },
        { status: "running", lease_owner: "worker" },
      ]);
      run("concurrent", plan.approval);
      const canceled = {
        status: "canceled",
        lease_owner: null,
        error_code: "BACKUP_INPUT_UNAVAILABLE",
      };
      expect(read()).toMatchObject([
        { id: "draft", status: "queued" },
        { id: "legacy", ...canceled },
        { id: "one_off", ...canceled },
      ]);
      check(true);
    });
    it("keeps live fonts for an archive without font entries, even during interrupted undo", () => {
      cpSync(join(dir, "legacy.age"), join(dir, "backups", name));
      const plan = preview();
      expect(plan).toMatchObject({
        restoreFonts: false,
        fontFiles: 0,
      });
      expect(plan.replace).not.toContain("storage/fonts");
      run("install:storage/jobs", plan.approval, true);
      // Journals written before font support have no restoreFonts flag.
      const journal = join(dir, "state/pending.json");
      const entry = JSON.parse(readFileSync(journal, "utf8")) as {
        restoreFonts?: boolean;
      };
      delete entry.restoreFonts;
      writeFileSync(journal, JSON.stringify(entry));
      run("recover");
      check(false);
      // Start the CLI's unapproved-apply check with a fresh stop marker.
      const marker = join(dir, "stopped");
      expect(readFileSync(marker, "utf8")).toBe("resumed");
      rmSync(marker);
      run("cli", preview().approval);
      check(true, false);
    }, 30000);
    it("keeps host key files and revocations made after the archive", () => {
      const path = join(data(), database),
        key = join(dir, "active.key");
      writeFileSync(key, "destination");
      const live = new DatabaseSync(path);
      live
        .prepare("INSERT INTO revoked_tickets VALUES ('kid','v1','leak',?,?)")
        .run("2099-01-01T00:00:00.000Z", time);
      live.close();
      const plan = preview();
      expect(plan.lostOrChanged.revoked_tickets).toBeUndefined();
      run("apply", plan.approval);
      const db = new DatabaseSync(path);
      expect(
        db
          .prepare(
            "SELECT reason FROM revoked_tickets WHERE selector_type='kid' AND selector_value='v1'",
          )
          .get(),
      ).toEqual({ reason: "leak" });
      db.close();
      expect(readFileSync(key, "utf8")).toBe("destination");
    });
    it("preserves original fonts alongside the previous database", () => {
      const { approval } = preview();
      run("apply", approval);
      check(true);
      expect(
        readFileSync(
          join(dir, "state", approval, "storage/fonts/current"),
          "utf8",
        ),
      ).toBe(before);
    });
    it("undoes installation into an initially absent font directory", () => {
      const fonts = join(data(), "storage/fonts");
      rmSync(fonts, { recursive: true });
      run("install:storage/fonts", preview().approval, true);
      run("recover");
      expect(existsSync(fonts)).toBe(false);
    });
    it("rejects a changed live font tree before stopping writers", () => {
      const { approval } = preview();
      writeFileSync(join(data(), "storage/fonts/current"), "changed");
      run("stale", approval);
      expect(existsSync(join(dir, "stopped"))).toBe(false);
    });
    it.each(["space", "fontSpace", "version", "schema", "busy"])(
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
    function editArchive(edit: (contents: string) => void) {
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
      edit(contents);
      execFileSync("/usr/bin/tar", [
        "-C",
        contents,
        "-cf",
        tar,
        database,
        "manifest.json",
        "project-sources",
        "jobs",
        "fonts",
      ]);
      rmSync(archive);
      execFileSync("/usr/bin/age", [
        "-R",
        join(dir, "recipient"),
        "-o",
        archive,
        tar,
      ]);
    }
    it("also reconciles Jobs in archives published before snapshot cancellation", () => {
      editArchive((contents) => {
        const path = join(contents, database);
        const db = new DatabaseSync(path);
        expect(
          db
            .prepare(
              "SELECT count(*) AS n FROM jobs WHERE error_code='BACKUP_INPUT_UNAVAILABLE'",
            )
            .get()?.n,
        ).toBe(2);
        db.exec(
          "UPDATE jobs SET status='queued',render_status=NULL,error_code=NULL,error_message=NULL,completed_at=NULL WHERE status='canceled'",
        );
        db.close();
        const file = join(contents, "manifest.json");
        const manifest = JSON.parse(readFileSync(file, "utf8")) as {
          database: { size: number; sha256: string };
        };
        const bytes = readFileSync(path);
        manifest.database.size = bytes.length;
        manifest.database.sha256 = createHash("sha256")
          .update(bytes)
          .digest("hex");
        writeFileSync(file, JSON.stringify(manifest));
      });
      const plan = preview();
      expect(plan.lostOrChanged.jobs).toBe(2);
      run("apply", plan.approval);
      const db = new DatabaseSync(join(data(), database));
      expect(
        db
          .prepare(
            "SELECT count(*) AS n FROM jobs WHERE status='canceled' AND error_code='BACKUP_INPUT_UNAVAILABLE'",
          )
          .get()?.n,
      ).toBe(2);
      db.close();
    });
    it.each(["project-sources/" + id + "/source.zip", "fonts/" + font])(
      "checks %s even in a valid encrypted archive",
      (file) => {
        editArchive((contents) =>
          writeFileSync(join(contents, file), "x".repeat(saved.length)),
        );
        run("invalid");
        check(false);
      },
    );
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
    it.each(["corruptInstalled", "corruptFont"])(
      "returns to the original DB and files after %s",
      (scenario) => {
        run(scenario, preview().approval);
        check(false);
      },
    );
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
      "storage/fonts",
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
