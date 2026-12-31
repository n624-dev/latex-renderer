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
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  bindInspectedFontsource,
  checkFontsourcePin,
  fontsourceContinuity,
  RendererDatabase,
} from "@latex-renderer/database";
import {
  fontSupplyGeneration,
  preparationCandidate,
  startPreparationApi,
} from "@latex-renderer/database/font-handoff";
import { encodePasswordHash } from "../packages/auth/src/password-kdf.mjs";
import { restoreOwnerMethods } from "../deploy/scripts/restore-preview.mjs";
import { extractVerifiedBackup } from "../deploy/scripts/restore-test.mjs";
import {
  productionAuthenticationPlan,
  parseEnvironmentFile,
} from "../packages/server-setup-core/src/index.mjs";
import { guardHostMutation } from "../deploy/scripts/mutation-lock.mjs";
import { acquireInheritedMutationLockForPath } from "../deploy/scripts/inherited-mutation-lock.mjs";
import {
  blob,
  fontUpdateWorker,
  unpackedRegistration,
} from "./helpers/font-evidence.js";
import { packGeneration } from "./fixtures/font-pack-generation.js";
import { retirementArchives } from "./fixtures/font-retirement-restore.js";
import {
  checkFontRestore,
  prepareFontRestore,
} from "./fixtures/font-update-restore.js";
import { defined } from "./helpers/assert-defined.js";
import {
  approvalFor,
  encode,
  insertArchivedReview,
  now,
  otherRelease,
  release as releaseReview,
} from "./helpers/font-review.js";
import { fontReviewStore } from "../packages/renderer-core/src/font-review-store.js";
import { FontGenerationRetention } from "../packages/database/src/font-generation-retention.js";
import {
  beginFontRetirementCheck,
  fontRetirementStatus,
} from "../packages/database/src/font-retirement-deferral.js";
import { packSwitchVerifier } from "../packages/renderer-core/src/font-pack-evidence.js";
import {
  fontBackupRows,
  verifyBackupPacks,
} from "../deploy/scripts/backup-boundary.mjs";
import { FontUpdates } from "../packages/database/src/font-updates.js";
import {
  confirmFontsourceContinuity,
  previewFontsourceConfirmation,
} from "../packages/renderer-core/src/fontsource-continuity.js";

const ownerCredential = {
  user_id: "user_owner",
  login_name: "owner",
  password_hash: encodePasswordHash(17, Buffer.alloc(16), Buffer.alloc(32)),
  password_updated_at: "2026-01-01T00:00:00.000Z",
};

it("checks the candidate against enabled methods and rejects a changed readiness report", () => {
  const root = mkdtempSync(join(tmpdir(), "restore-owner-"));
  const path = join(root, "candidate.sqlite3");
  const db = new RendererDatabase(path);
  const values = parseEnvironmentFile(
    [
      "PUBLIC_ORIGIN=https://renderer.example.test",
      "RENDERER_PUBLIC_URL=https://renderer.example.test",
      "DEPLOYMENT_MODE=standalone",
      "AUTH_BACKEND=native",
      "AUTH_PASSWORD_ENABLED=false",
      "AUTH_OIDC_ENABLED=true",
      "OIDC_ISSUER=https://issuer.example.test",
      "OIDC_CLIENT_ID=fixture",
    ].join("\n"),
  );
  const oidc = productionAuthenticationPlan(values);
  values.set("AUTH_PASSWORD_ENABLED", "true");
  const dual = productionAuthenticationPlan(values);
  const unavailable = { code: "OWNER_NOT_READY" };
  try {
    db.migrate();
    const timestamp = ownerCredential.password_updated_at;
    db.users.insertInvitation({
      id: ownerCredential.user_id,
      displayName: "Owner",
      role: "owner",
      createdBy: "fixture",
      timestamp,
    });
    expect(() => restoreOwnerMethods(path, dual)).toThrow(
      expect.objectContaining(unavailable),
    );
    db.browserAuth.upsertCredential(ownerCredential);
    expect(() => restoreOwnerMethods(path, oidc)).toThrow(
      expect.objectContaining(unavailable),
    );
    db.browserAuth.insertIdentity({
      id: "identity_owner",
      user_id: ownerCredential.user_id,
      provider: "oidc",
      issuer: "https://other.example.test",
      subject: "registered",
      preferred_username: null,
      email_at_provider: null,
      linked_at: timestamp,
      last_seen_at: timestamp,
    });
    expect(() => restoreOwnerMethods(path, oidc)).toThrow(
      expect.objectContaining(unavailable),
    );
    const approved = { password: true, oidc: false };
    expect(restoreOwnerMethods(path, dual)).toStrictEqual(approved);
    db.raw
      .prepare("UPDATE user_identities SET issuer=?")
      .run(oidc.externalIssuer);
    expect(restoreOwnerMethods(path, oidc)).toStrictEqual({ oidc: true });
    expect(() => restoreOwnerMethods(path, dual, approved)).toThrow(
      expect.objectContaining({ code: "RESTORE_CHANGED" }),
    );
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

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
    const file = (patch: number) =>
      `@fontsource/demo@1.2.${patch}/files/demo-latin-400-normal.woff2`;
    const bind = (db: DatabaseSync, patch: number, bytes: string) =>
      bindInspectedFontsource(
        db,
        file(patch),
        blob(bytes),
        blob("review").sha256,
        () => true,
      );
    const time = "2026-01-01T00:00:00.000Z";
    const data = () => join(dir, "data");
    function createBackup(
      base: string,
      backups: string,
      coordination?: string,
    ) {
      execFileSync(
        process.execPath,
        [resolve("deploy/scripts/backup.mjs"), "--create-only"],
        {
          cwd: base,
          timeout: 15000,
          env: {
            PATH: "/usr/bin:/bin",
            TMPDIR: root,
            DATABASE_PATH: join(base, "data", database),
            STORAGE_ROOT: join(base, "data/storage"),
            BACKUP_DIRECTORY: backups,
            BACKUP_AGE_RECIPIENT_FILE: join(base, "recipient"),
            BACKUP_SOURCE_COORDINATION_DIR: coordination,
          },
        },
      );
      const archive =
        readdirSync(backups).find((file) => file.endsWith(".tar.age")) ?? "";
      expect(archive).toBeTruthy();
      return archive;
    }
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
      const generation = fontSupplyGeneration(db);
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
      db.browserAuth.upsertCredential(ownerCredential);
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
      name = createBackup(template, backups);
      renameSync(join(backups, name), join(template, "legacy.age"));
      const registered = new DatabaseSync(path);
      bind(registered, 0, saved);
      // Keep an outstanding receipt in the snapshot until offline startup.
      registered.exec(`
        INSERT INTO font_preparation_claims
          (preparation_hash,plan_hash,owner_user_id,reserved_bytes,lockdown_generation,expires_at,released,exchanged,dispatched)
          VALUES (hex(zeroblob(32)),hex(zeroblob(32)),'user_owner',1,'',30000,1,1,1);
        INSERT INTO font_preparation_epochs VALUES ('api',hex(zeroblob(18)));
      `);
      registered
        .prepare(
          `INSERT INTO font_preparation_dispatches
          (preparation_hash,request_id,api_id,epoch,generation,deadline,expires_at,request_json,request_hash,worker_id,lease_id,session_binding,session_expires_at,result_id)
          VALUES (hex(zeroblob(32)),hex(zeroblob(18)),'api',hex(zeroblob(18)),?,30000,15000,'{}',hex(zeroblob(32)),'worker',hex(zeroblob(18)),hex(zeroblob(32)),15000,'00000000-0000-4000-8000-000000000001')`,
        )
        .run(generation);
      registered.exec(`
        INSERT INTO font_preparation_approvals
          VALUES (hex(zeroblob(32)),'api',hex(zeroblob(18)),hex(zeroblob(32)),15000,15000,'inspected',hex(zeroblob(32)));
      `);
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
      name = createBackup(template, backups);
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
    function preview(scenario = "preview") {
      return JSON.parse(run(scenario)) as {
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
        ownerReadiness: { password: true, oidc: false },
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
    it("keeps revocations made after the archive", () => {
      const path = join(data(), database);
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
    });
    function checkPreparationRestore(
      directory: string,
      mode: "lockdown" | "normal",
    ) {
      const restored = new RendererDatabase(join(directory, database));
      // Keep the archived request within its lease throughout reconciliation.
      const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
      try {
        const db = restored.raw;
        const request = defined(
          db
            .prepare(
              "SELECT generation,expires_at,result_id FROM font_preparation_dispatches",
            )
            .get(),
        );
        expect(Number(request.expires_at)).toBeGreaterThan(Date.now());
        expect(request.result_id).toBe("00000000-0000-4000-8000-000000000001");
        expect(restored.settings.value("maintenance_mode", null)).toBe(mode);
        const start = () =>
          startPreparationApi(
            restored,
            join(directory, "storage"),
            "other-api",
          );
        if (mode === "lockdown") {
          expect(() => preparationCandidate(restored)).toThrow();
          expect(start).toThrow();
          restored.settings.upsert(
            "maintenance_mode",
            "normal",
            "user_owner",
            time,
          );
        }
        expect(fontSupplyGeneration(restored)).not.toBe(request.generation);
        expect(preparationCandidate(restored)).toBeUndefined();
        expect(
          db
            .prepare("SELECT state,result_hash FROM font_preparation_approvals")
            .get(),
        ).toEqual({
          state: "inspected",
          result_hash: "0".repeat(64),
        });
        start();
        expect(
          db.prepare("SELECT * FROM font_preparation_dispatches").all(),
        ).toEqual([]);
        expect(
          db
            .prepare("SELECT state,result_hash FROM font_preparation_approvals")
            .get(),
        ).toEqual({ state: "revoked", result_hash: null });
        expect(
          db
            .prepare(
              "SELECT released,exchanged,dispatched FROM font_preparation_claims",
            )
            .get(),
        ).toEqual({ released: 1, exchanged: 1, dispatched: 1 });
      } finally {
        clock.mockRestore();
        restored.close();
      }
    }
    it("discards archived preparation receipts at startup after manual extraction", async () => {
      const work = mkdtempSync(join(dir, "manual-"));
      await extractVerifiedBackup({
        archive: join(dir, "backups", name),
        identity: join(dir, "identity"),
        work,
        beforeExtract: undefined,
      });
      checkPreparationRestore(work, "normal");
    });
    it("preserves original fonts alongside the previous database", () => {
      const { approval } = preview();
      run("apply", approval);
      check(true);
      checkPreparationRestore(data(), "lockdown");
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
    it.each([
      "authSettings",
      "authSecret",
      "authBeforeStop",
      "authMissing",
      "authOverride",
      "authNoEvidence",
    ])("rejects %s without stopping writers", (scenario) => {
      const plan = preview();
      expect(JSON.stringify(plan)).not.toMatch(
        /authentication|binding|fixture-oidc-secret|issuer\.example/,
      );
      run(scenario, plan.approval);
      expect(existsSync(join(dir, "stopped"))).toBe(false);
      check(false);
    });
    it.each(["authAfterStage", "authMissingAfterStage"])(
      "resumes unchanged live data on %s",
      (scenario) => {
        run(scenario, preview().approval);
        check(false);
      },
    );
    it("accepts unchanged dual credentials after runtime OIDC trimming", () => {
      run("authUnchanged", preview().approval);
      check(true);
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
    function editDatabase(edit: (db: DatabaseSync) => void) {
      editArchive((contents) => {
        const path = join(contents, database);
        const db = new DatabaseSync(path);
        try {
          edit(db);
        } finally {
          db.close();
        }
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
    }
    it("preserves later pins, resumes one committed pause and fences a repeated restore", async () => {
      const path = join(data(), database);
      const live = new DatabaseSync(path);
      bind(live, 1, "later");
      live.close();
      run("verified", preview().approval, true);
      expect(JSON.parse(run("recover"))).toMatchObject({ phase: "rolledBack" });
      const undone = new DatabaseSync(path);
      expect(fontsourceContinuity(undone).paused).toBe(false);
      expect(checkFontsourcePin(undone, file(1), blob("later"))).toBe(true);
      undone.close();
      const { approval } = preview();
      run("committed", approval, true);
      const result = JSON.parse(run("recoverNotice")) as { message: string };
      expect(result).toMatchObject({
        phase: "committed",
        fontsourcePaused: true,
      });
      expect(result.message.match(/Fontsource/g)).toHaveLength(1);
      expect(JSON.parse(run("recover"))).toEqual({ phase: "idle" });
      check(true);
      const operation = (db: RendererDatabase) => ({
        db,
        root: join(data(), "storage"),
        signal: new AbortController().signal,
        current: () => ({
          type: "user" as const,
          id: "user_owner",
          userId: "user_owner",
          securityVersion: 1,
        }),
      });
      const first = new RendererDatabase(path);
      const stale = await previewFontsourceConfirmation(
        operation(first),
      ).finally(() => first.close());
      expect(JSON.parse(run("apply", preview().approval))).toMatchObject({
        fontsourcePaused: true,
      });
      const restored = new RendererDatabase(path);
      try {
        restored.migrate();
        const request = operation(restored);
        expect(fontsourceContinuity(restored.raw).paused).toBe(true);
        expect(() => bind(restored.raw, 2, "new")).toThrow(/paused/);
        await expect(
          confirmFontsourceContinuity(request, stale),
        ).rejects.toThrow();
        const token = await previewFontsourceConfirmation(request);
        await confirmFontsourceContinuity(request, token);
        bind(restored.raw, 2, "new");
        for (const [index, bytes] of [saved, "later", "new"].entries()) {
          expect(
            checkFontsourcePin(restored.raw, file(index), blob(bytes)),
          ).toBe(true);
          expect(() => bind(restored.raw, index, "different")).toThrow(
            /Changed Fontsource artifact/,
          );
        }
      } finally {
        restored.close();
      }
      check(true);
    }, 30000);
    it.each(["guided", "manual"])(
      "cancels an interrupted font update at startup after %s restore of a scheduled backup",
      async (route) => {
        const origin = join(dir, "origin");
        const source = join(origin, "data");
        mkdirSync(source, { recursive: true });
        for (const file of [".latex-renderer-release.json", "recipient"])
          cpSync(join(dir, file), join(origin, file));
        const savedUpdate = await prepareFontRestore(
          join(source, database),
          join(source, "storage"),
          ownerCredential,
        );
        const backups = join(origin, "backups");
        const archive = join(backups, createBackup(origin, backups));
        if (route === "guided") {
          renameSync(archive, join(dir, "backups", name));
          const plan = preview();
          expect(plan.replace).toContain("storage/fonts");
          run("apply", plan.approval);
          await checkFontRestore(data(), savedUpdate, "lockdown");
        } else {
          const work = mkdtempSync(join(dir, "manual-"));
          const { report } = await extractVerifiedBackup({
            archive,
            identity: join(dir, "identity"),
            work,
            beforeExtract: undefined,
          });
          expect(report.event).toBe("restore_test.completed");
          const storage = join(work, "storage");
          mkdirSync(storage);
          renameSync(join(work, "fonts"), join(storage, "fonts"));
          renameSync(join(work, "project-sources"), join(storage, "sources"));
          await checkFontRestore(work, savedUpdate, "normal");
        }
      },
      30000,
    );
    it("backs up and reinstalls the retained font and proof byte for byte with fresh grace", async () => {
      const storage = join(data(), "storage");
      const coordination = join(dir, "coordination");
      mkdirSync(coordination);
      writeFileSync(join(coordination, "snapshot.lock"), "");
      // The live restore fixture normally has changed or missing files.
      for (const path of [key, pdf, join("fonts", font)])
        writeFileSync(join(storage, path), saved);
      const path = join(data(), database);
      const db = new RendererDatabase(path);
      const grace = 30 * 86_400_000;
      let elapsed = 0;
      const clock = () => ({
        utc: Date.parse(time) + elapsed,
        monotonic: BigInt(elapsed) * 1_000_000n,
      });
      const generations: Array<{
        id: string;
        registration: string;
        bytes: Buffer;
        proof: Uint8Array;
        hash: string;
        bundle: string;
      }> = [];
      const files = new Map<string, Buffer>();
      const archive = join(dir, "backups", name);
      const owner = "user_pack";
      let target: number;
      try {
        db.users.insertInvitation({
          id: owner,
          displayName: "Pack owner",
          role: "admin",
          createdBy: "test",
          timestamp: time,
        });
        const pack = packGeneration(db, storage, owner, true);
        target = pack.target;
        let active: string | null = null;
        for (const version of [1, 2, 3]) {
          const bytes = Buffer.from(`font revision ${version}`);
          const op = pack.start(version, [], bytes);
          const registration = defined((await op.stage())[0]);
          await pack.updates.switchSelection(
            storage,
            {
              action: "activate",
              id: op.id,
              expectedActive: active,
              revision: pack.revision(),
            },
            fontUpdateWorker(),
            packSwitchVerifier(op.source),
          );
          active = op.id;
          generations.push({
            id: op.id,
            registration,
            bytes,
            proof: op.current.detached.provenance,
            hash: createHash("sha256").update(bytes).digest("hex"),
            bundle: op.current.pin.bundle.sha256,
          });
        }
        const old = defined(generations[0]);
        const retention = new FontGenerationRetention(
          db.raw,
          coordination,
          old.id,
          clock,
        );
        expect(await retention.observe()).toBe(false);
        elapsed += grace;
        expect(await retention.observe()).toBe(true);
        beginFontRetirementCheck(db, owner, target, old.id)("writers_unknown");
        expect(
          fontRetirementStatus(db, owner, target)?.lastDeferral?.reason,
        ).toBe("writers_unknown");
        for (const { storagePath } of fontBackupRows(db.raw))
          files.set(storagePath, readFileSync(join(storage, storagePath)));
        const destination = join(dir, "pack-backups");
        const full = createBackup(dir, destination, coordination);
        renameSync(join(destination, full), archive);
        expect(await retention.observe()).toBe(true);
      } finally {
        db.close();
      }
      const old = defined(generations[0]);
      const current = defined(generations[2]);
      expect(old.hash).not.toBe(current.hash);
      expect(old.bundle).not.toBe(current.bundle);
      // A genuine newer proof cannot replace the one bound to the retained ID.
      const intact = join(dir, "intact.age");
      cpSync(archive, intact);
      editArchive((work) =>
        writeFileSync(join(work, "fonts", old.bundle), current.proof),
      );
      run("invalid");
      expect(existsSync(join(dir, "stopped"))).toBe(false);
      renameSync(intact, archive);
      writeFileSync(join(storage, "fonts", old.hash), current.bytes);
      rmSync(join(storage, "fonts", old.bundle));
      const plan = preview();
      expect(plan).toMatchObject({ fontFiles: files.size });
      run("apply", plan.approval);
      const restored = new RendererDatabase(path);
      try {
        // The guided restore changes the generation. Even after reopening
        // ordinary access, the archived report no longer describes this host.
        restored.raw.exec("BEGIN");
        try {
          restored.settings.upsert("maintenance_mode", "normal", "test", time);
          expect(fontRetirementStatus(restored, owner, target)).toEqual({
            collection: "disabled",
            lastDeferral: null,
          });
        } finally {
          restored.raw.exec("ROLLBACK");
        }
        expect(
          restored.raw
            .prepare(
              `SELECT role,font_id,sha256 FROM font_update_operations o
          JOIN font_update_registrations r ON r.operation_id=o.id
          JOIN font_versions f ON f.id=r.font_id WHERE o.id=?`,
            )
            .get(old.id),
        ).toEqual({
          role: "retained",
          font_id: old.registration,
          sha256: old.hash,
        });
        expect(readFileSync(join(storage, "fonts", old.hash))).toEqual(
          old.bytes,
        );
        expect(readFileSync(join(storage, "fonts", old.bundle))).toEqual(
          Buffer.from(old.proof),
        );
        for (const [relative, bytes] of files)
          expect(readFileSync(join(storage, relative))).toEqual(bytes);
        await verifyBackupPacks(restored.raw, storage);
        elapsed += grace;
        const recovery = new FontGenerationRetention(
          restored.raw,
          coordination,
          old.id,
          clock,
        );
        expect(await recovery.observe()).toBe(false);
        elapsed += grace - 1;
        expect(await recovery.observe()).toBe(false);
        elapsed++;
        expect(await recovery.observe()).toBe(true);
      } finally {
        restored.close();
      }
    }, 30000);
    it.each(["sealed", "partial", "collected"] as const)(
      "restores the pre-retirement archive after collection, then the %s archive",
      async (point) => {
        const storage = join(data(), "storage");
        for (const path of [key, pdf, join("fonts", font)])
          writeFileSync(join(storage, path), saved);
        rmSync(join(storage, "fonts/current"));
        const { earlier, later, oldHash, sharedHash, verifyRestore } =
          await retirementArchives(
            join(data(), database),
            storage,
            dir,
            jobId,
            point,
            (label, coordination) => {
              const destination = join(dir, label);
              return join(
                destination,
                createBackup(dir, destination, coordination),
              );
            },
          );
        const archive = join(dir, "backups", name);
        cpSync(point === "sealed" ? earlier : later, archive);
        if (point === "collected") {
          // Replace the manifest digest too, and leave the schema intact.
          editDatabase((db) => {
            const trigger = defined(
              db
                .prepare(
                  "SELECT sql FROM sqlite_schema WHERE name='font_retention_freeze'",
                )
                .get()?.sql,
            );
            db.exec("DROP TRIGGER font_retention_freeze");
            expect(
              db
                .prepare(
                  "UPDATE font_generation_retirements SET snapshot_sha256=printf('%064d',0)",
                )
                .run().changes,
            ).toBe(1);
            db.exec(String(trigger));
          });
        } else {
          const missing = point === "sealed" ? oldHash : sharedHash;
          editArchive((work) => rmSync(join(work, "fonts", missing)));
        }
        await expect(
          extractVerifiedBackup({
            archive,
            identity: join(dir, "identity"),
            work: mkdtempSync(join(dir, "invalid-")),
            beforeExtract: undefined,
          }),
        ).rejects.toThrow(
          point === "collected"
            ? /Invalid font retirement/
            : /missing files listed in its manifest/,
        );
        run("invalid");
        expect(existsSync(join(dir, "stopped"))).toBe(false);
        await verifyRestore("original");
        expect(readFileSync(join(storage, pdf), "utf8")).toBe(saved);

        cpSync(earlier, archive);
        const plan = preview();
        expect(plan.lostOrChanged).toMatchObject({
          font_generation_retirements: 1,
          font_retired_registrations: 2,
        });
        if (point === "sealed") {
          run("install:storage/fonts", plan.approval, true);
          expect(JSON.parse(run("recover"))).toMatchObject({
            phase: "rolledBack",
          });
          await verifyRestore("original");
          expect(readFileSync(join(storage, pdf), "utf8")).toBe(saved);
        }
        run("apply", point === "sealed" ? preview().approval : plan.approval);
        await verifyRestore("earlier");
        expect(readFileSync(join(storage, pdf), "utf8")).toBe(saved);

        // Replace a now usable generation, including its files, with history.
        cpSync(later, archive);
        const { approval } = preview();
        if (point === "partial") {
          run("committed", approval, true);
          expect(JSON.parse(run("recover"))).toMatchObject({
            phase: "committed",
            approval,
          });
          expect(JSON.parse(run("recover"))).toEqual({ phase: "idle" });
        } else run("apply", approval);
        await verifyRestore("later");
        expect(readFileSync(join(storage, pdf), "utf8")).toBe(saved);
      },
      60000,
    );
    it("rejects an archive missing font retention triggers before stopping services", () => {
      editDatabase((db) => db.exec("DROP TRIGGER font_retention_revision"));
      run("invalid");
      expect(existsSync(join(dir, "stopped"))).toBe(false);
      check(false);
    });
    it.each([
      "revoked",
      "conflict",
      "destination",
      "member",
      "distinct",
    ] as const)(
      "preserves review history across guided restore (%s)",
      (scenario) => {
        const input =
          scenario === "revoked" || scenario === "conflict"
            ? releaseReview()
            : otherRelease(scenario);
        const approval = approvalFor(input);
        const { pin, sha256 } = approval;
        const trust = {
          now: () => now,
          current: () => ({ complete: true, approvals: [approval] }),
        };
        const path = join(data(), database);
        const live = new RendererDatabase(path);
        try {
          const store = fontReviewStore(live, trust);
          store.add(pin, encode(input));
          if (scenario === "revoked" || scenario === "destination")
            store.revoke(pin, sha256);
          expect(fontBackupRows(live.raw)).toHaveLength(1);
        } finally {
          live.close();
        }
        const archived = releaseReview();
        if (scenario === "conflict") archived.metadata.commit = "b".repeat(40);
        const savedReview = approvalFor(archived);
        editDatabase((db) => {
          insertArchivedReview(db, archived, scenario === "member");
          expect(fontBackupRows(db)).toHaveLength(1);
        });
        if (scenario !== "revoked" && scenario !== "distinct") {
          run("invalid");
          expect(existsSync(join(dir, "stopped"))).toBe(false);
          check(false);
          return;
        }
        run("apply", preview().approval);
        check(true);
        const restored = new RendererDatabase(path);
        try {
          if (scenario === "distinct") {
            const view = fontReviewStore(restored, {
              ...trust,
              current: () => ({
                complete: true,
                approvals: [approval, savedReview],
              }),
            }).forActor(() => "read", ["github-releases"]);
            expect(view.matches("Demo")).toEqual({
              complete: true,
              entries: [archived.record.entry, input.record.entry],
            });
            expect(view.reviewed(pin)).toBeUndefined();
            return;
          }
          expect(
            restored.raw
              .prepare("SELECT revoked FROM font_catalogue_reviews")
              .get(),
          ).toEqual({ revoked: 1 });
          expect(
            fontReviewStore(restored, trust)
              .forActor(() => "acquire", ["github-releases"])
              .reviewed(pin),
          ).toBeUndefined();
        } finally {
          restored.close();
        }
      },
    );
    it("refuses conflicting archived and live pins before stopping services", () => {
      editDatabase((db) => bind(db, 1, "archive"));
      const live = new DatabaseSync(join(data(), database));
      bind(live, 1, "live");
      live.close();
      run("invalid");
      expect(existsSync(join(dir, "stopped"))).toBe(false);
      check(false);
    });
    it.each([
      "complete",
      "with Fontsource pin",
      "omitted document",
      "staged update",
      "lost update reference",
    ])(
      "restores registration evidence only from a complete archive (%s)",
      (variant) => {
        const { row, record, contents } = unpackedRegistration("user_owner");
        const packagePath =
          "@fontsource/test@1.2.3/files/test-latin-400-normal.woff2";
        const original = blob("independent inspected file");
        editArchive((work) => {
          const path = join(work, database);
          const db = new RendererDatabase(path);
          try {
            if (
              variant === "staged update" ||
              variant === "lost update reference"
            ) {
              const pin = record.source;
              if (!pin) throw new Error("Missing source pin");
              const updates = new FontUpdates(db.raw);
              const target = updates.create(row.userId, pin.source, pin.itemId);
              updates.configure(target, 0, {
                enabled: true,
                normal: false,
                security: false,
                pin,
              });
              updates.start(target, 1, {
                id: "updop_restore",
                type: "apply",
                priority: "normal",
                pin,
              });
              updates.stage("updop_restore", [{ row, record }]);
              updates.finishStage("updop_restore", [row.id]);
              if (variant === "lost update reference")
                db.raw.exec("DELETE FROM font_update_registrations");
            } else {
              db.fonts.reserve(row, record);
              db.fonts.finish(row.id, "ready");
            }
            if (variant === "with Fontsource pin")
              bindInspectedFontsource(
                db.raw,
                packagePath,
                original,
                blob("review").sha256,
                () => true,
              );
          } finally {
            db.close();
          }
          const file = join(work, "manifest.json");
          const manifest = JSON.parse(readFileSync(file, "utf8")) as {
            database: { size: number; sha256: string };
            fonts: { sha256: string; size: number; storagePath: string }[];
          };
          const bytes = readFileSync(path);
          manifest.database.size = bytes.length;
          manifest.database.sha256 = createHash("sha256")
            .update(bytes)
            .digest("hex");
          for (const text of contents) {
            if (variant === "omitted document" && text === "Terms") continue;
            const storagePath = "fonts/" + blob(text).sha256;
            writeFileSync(join(work, storagePath), text);
            manifest.fonts.push({ ...blob(text), storagePath });
          }
          manifest.fonts.sort((a, b) => a.sha256.localeCompare(b.sha256));
          writeFileSync(file, JSON.stringify(manifest));
        });
        if (
          variant === "omitted document" ||
          variant === "lost update reference"
        ) {
          run("invalid");
          expect(existsSync(join(dir, "stopped"))).toBe(false);
          check(false);
          return;
        }
        const plan = preview();
        expect(plan).toMatchObject({ fontFiles: contents.length + 1 });
        run("apply", plan.approval);
        const restored = new RendererDatabase(join(data(), database));
        try {
          if (variant === "with Fontsource pin") {
            expect(
              checkFontsourcePin(restored.raw, packagePath, original),
            ).toBe(true);
            expect(() =>
              checkFontsourcePin(restored.raw, packagePath, blob("changed")),
            ).toThrow(/Changed Fontsource artifact/);
          }
          if (variant === "staged update") {
            expect(() => restored.fonts.inspect(row.userId, row.id)).toThrow(
              /unavailable/,
            );
            expect(
              restored.raw
                .prepare(
                  "SELECT status,role,stage_prepared,font_id,state FROM font_update_operations o JOIN font_update_registrations r ON r.operation_id=o.id JOIN font_versions f ON f.id=r.font_id",
                )
                .all(),
            ).toEqual([
              {
                status: "running",
                role: "staged",
                stage_prepared: 1,
                font_id: row.id,
                state: "staging",
              },
            ]);
            expect(
              JSON.parse(
                String(
                  restored.raw
                    .prepare(
                      "SELECT record_json FROM font_registration_evidence WHERE font_id=?",
                    )
                    .get(row.id)?.record_json,
                ),
              ),
            ).toEqual(record);
          } else
            expect(restored.fonts.rights(row.userId, row.id).record).toEqual(
              record,
            );
          for (const text of contents)
            expect(
              readFileSync(
                join(data(), "storage/fonts", blob(text).sha256),
                "utf8",
              ),
            ).toBe(text);
        } finally {
          restored.close();
        }
      },
    );

    it("refuses an archive with an active owner but no credentials even when the live owner is ready", () => {
      editDatabase((db) => db.exec("DELETE FROM local_credentials"));
      run("ownerMissing");
      expect(existsSync(join(dir, "stopped"))).toBe(false);
      check(false);
    });
    it("rejects a credential for a disabled method before stopping", () => {
      run("ownerDisabledMethod");
      expect(existsSync(join(dir, "stopped"))).toBe(false);
      check(false);
    });
    it("rejects a staged candidate that loses its only owner credential before replacement", () => {
      run("ownerLost", preview().approval);
      check(false);
    });
    it("also reconciles Jobs in archives published before snapshot cancellation", () => {
      editDatabase((db) => {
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
    it.each([
      "cli",
      "interactive",
      "pick",
      "menu",
      "menuRecovery",
      "concurrent",
      "resumeFailure",
    ])(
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
    function targetInodes(root: string) {
      return paths.map((path) => statSync(join(root, path)).ino);
    }
    function liveSnapshot() {
      return {
        inodes: targetInodes(data()),
        bytes: [
          database,
          database + "-wal",
          database + "-shm",
          join("storage", key),
          join("storage", pdf),
          "storage/fonts/current",
        ].map((path) =>
          createHash("sha256")
            .update(readFileSync(join(data(), path)))
            .digest("hex"),
        ),
      };
    }
    const journals = () =>
      join(dir, "host/etc/latex-renderer/installation-transaction");
    it("blocks restore preview on either transaction or staging file and releases the lock for retry", () => {
      const original = liveSnapshot();
      expect(preview("admission").approval).toMatch(/^[0-9a-f]{64}$/);
      expect(liveSnapshot()).toEqual(original);
      expect(existsSync(join(dir, "state.stage"))).toBe(false);
      expect(existsSync(join(dir, "state"))).toBe(false);
      expect(existsSync(join(dir, "stopped"))).toBe(false);
    }, 30000);
    it("refuses a reload appearing during the final unit probe and retries the same approval", () => {
      const { approval } = preview();
      const original = liveSnapshot();
      run("late", approval);
      expect(liveSnapshot()).toEqual(original);
      expect(readdirSync(journals())).toEqual(["ingress-reload.json"]);
      rmSync(join(journals(), "ingress-reload.json"));
      expect(JSON.parse(run("apply", approval))).toEqual({
        approval,
        phase: "committed",
      });
      check(true);
    }, 30000);
    it.each(["scratch", "stopped", "release"])(
      "keeps conflicting journals and an interrupted restore at %s intact until retry",
      (step) => {
        const { approval } = preview();
        run(step, approval, true);
        const transaction = journals();
        mkdirSync(transaction, { mode: 0o700 });
        const entries = [
          "journal.json",
          "ingress-reload.json.server-setup-tmp",
        ].map((file) => join(transaction, file));
        for (const entry of entries)
          writeFileSync(entry, "private transaction", { mode: 0o600 });
        const work = join(dir, "state.stage");
        const files = [...entries];
        if (step !== "scratch") {
          files.push(
            join(
              dir,
              "state",
              step === "release" ? "resume.json" : "pending.json",
            ),
            join(dir, "stopped"),
          );
        }
        const snapshot = () => ({
          files: files.map((file) => [statSync(file).ino, readFileSync(file)]),
          scratch: [statSync(work).ino, readdirSync(work)],
          // A committed switch can already have retired both WAL sidecars.
          data: paths.map(
            (path) =>
              statSync(join(data(), path), { throwIfNoEntry: false })?.ino,
          ),
        });
        const original = snapshot();
        run("conflict");
        expect(snapshot()).toEqual(original);
        for (const entry of entries) rmSync(entry);
        expect(JSON.parse(run("recover"))).toMatchObject({
          phase:
            step === "scratch"
              ? "idle"
              : step === "release"
                ? "committed"
                : "rolledBack",
        });
        expect(existsSync(work)).toBe(false);
        check(step === "release");
      },
      30000,
    );
    it("keeps writers stopped when ENOSPC prevents both commit and rollback records", async () => {
      const { approval } = preview();
      const pending = join(dir, "state/pending.json");
      const original = targetInodes(data());
      run("commitFull", approval);
      expect(JSON.parse(readFileSync(pending, "utf8"))).toMatchObject({
        approval,
        phase: "switching",
      });
      expect(existsSync(join(dir, "state/last.json"))).toBe(false);
      expect(JSON.parse(run("recover"))).toEqual({
        approval,
        phase: "rolledBack",
      });
      expect(targetInodes(data())).toEqual(original);
      expect(readFileSync(join(dir, "stopped"), "utf8")).toBe("resumed");
      await checkAdmission(false);
      check(false);
    }, 30000);
    it.each([
      ["verified", "rolledBack"],
      ["committed", "committed"],
    ] as const)(
      "survives repeated restarts during recovery from %s",
      async (step, phase) => {
        const { approval } = preview();
        const restored = phase === "committed";
        const state = join(dir, "state");
        const previous = join(state, approval);
        const original = targetInodes(data());
        run(step, approval, true);
        // Recovery must work even if the encrypted input is no longer available.
        rmSync(join(dir, "backups", name));
        if (!restored) {
          run("recover:reject:storage/fonts", "", true);
          run("recover:undo:storage/jobs", "", true);
          expect(readFileSync(join(dir, "stopped"), "utf8")).toBe("stopped");
        }
        run("recover:release", "", true);
        await checkAdmission(true);
        const decision = readFileSync(join(state, "resume.json"), "utf8");
        expect(JSON.parse(decision)).toMatchObject({
          approval,
          phase,
          archive: name,
        });
        expect(existsSync(join(state, "pending.json"))).toBe(false);
        expect(targetInodes(restored ? previous : data())).toEqual(original);
        run("recover:resumed", "", true);
        await checkAdmission(true);
        expect(readFileSync(join(dir, "stopped"), "utf8")).toBe("resumed");
        // A resumed writer's work must survive another restart.
        const afterResume = join(data(), "storage/sources/after-resume");
        writeFileSync(afterResume, "new input");
        expect(JSON.parse(run("recover"))).toEqual({ approval, phase });
        const checkResult = async () => {
          await checkAdmission(false);
          expect(readFileSync(join(state, "last.json"), "utf8")).toBe(decision);
          expect(existsSync(previous)).toBe(restored);
          expect(existsSync(join(dir, "state.stage"))).toBe(false);
          expect(readFileSync(afterResume, "utf8")).toBe("new input");
          check(restored);
        };
        await checkResult();
        expect(JSON.parse(run("recover"))).toEqual({ phase: "idle" });
        await checkResult();
      },
      30000,
    );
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
