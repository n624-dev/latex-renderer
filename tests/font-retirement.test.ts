import { open } from "node:fs/promises";
import { startFontServices } from "../apps/admin-api/src/services/font-startup.js";
import { fontInputs } from "../apps/admin-api/src/services/font-inputs.js";
import { UpdateManagerClient } from "../apps/admin-api/src/services/update-manager.js";
import * as backupHost from "../apps/admin-api/src/services/font-backup.js";
import { createBackupControls } from "../apps/admin-api/src/routes/backups.js";
import { idle } from "./fixtures/scheduled-font-update.js";
import {
  fontRetirementStatus,
  lockdownGeneration,
} from "@latex-renderer/database";
import {
  copyFileSync,
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { FontUpdates, RendererDatabase } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import {
  acquireBackupRun,
  backupCompletion,
  creationReadersExited,
  withExclusiveBackupRun,
} from "../deploy/scripts/backup-run-lock.mjs";
import {
  protectBackupFiles,
  withBackupLeaseState,
} from "../deploy/scripts/backup-source-protection.mjs";
import {
  backupIsRunning,
  backupRecords,
  readWorkRecords,
  saveWorkRecord,
} from "../deploy/scripts/management-work.mjs";
import { acquireMutationLockForPath } from "../deploy/scripts/mutation-lock.mjs";
import type {
  OfflineActivity,
  OfflineBackupEvidence,
} from "../packages/database/src/font-retirement-exclusion.js";
import { FontGenerationRetention } from "../packages/database/src/font-generation-retention.js";
import { retirementSnapshot } from "../packages/database/src/font-retirement.js";
import { validateFontUpdates } from "../packages/database/src/font-updates.js";
import { connectFontRuntime } from "../apps/admin-api/src/services/font-runtime.js";
import { fontGeneration } from "./fixtures/font-generation.js";
import {
  quiet,
  retireFixture,
  retirementObserver,
  retirementDirectory,
} from "./fixtures/font-retirement.js";
import { defined } from "./helpers/assert-defined.js";
import {
  fontUpdateWorker,
  registration,
  unpackedRegistration,
} from "./helpers/font-evidence.js";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "font-retirement-"));
  const path = join(root, "db");
  const db = new RendererDatabase(path);
  onTestFinished(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.migrate();
  db.users.insertInvitation({
    id: "alice",
    displayName: "Alice",
    role: "admin",
    createdBy: "test",
    timestamp: "date",
  });
  writeFileSync(join(root, "snapshot.lock"), "");
  const digest = (id: string) =>
    String(
      defined(
        db.raw
          .prepare(
            "SELECT registrations_sha256 FROM font_update_operations WHERE id=?",
          )
          .get(id)?.registrations_sha256,
      ),
    );
  return { root, path, db, digest };
}

async function generations() {
  const f = fixture();
  const { db, root } = f;
  const { start, prepare, updates, revision, target } = fontGeneration(
    db,
    root,
  );
  const history = () => updates.history(target);
  const active = () => {
    const current = history().find((item) => item.role === "active");
    return current ? String(current.id) : null;
  };
  const select = (
    op: ReturnType<typeof start>,
    action: "rollback" | "activate",
  ) =>
    updates.switchSelection(
      root,
      {
        id: op.id,
        revision: revision(),
        expectedActive: active(),
        action,
      },
      fontUpdateWorker(),
    );
  const apply = async (version: number) => {
    const op = start(version);
    const ids = await op.stage();
    await select(op, "activate");
    return { ...op, ids, original: f.digest(op.id) };
  };
  const first = await apply(1);
  const second = await apply(2);
  const third = await apply(3);
  const retire = (op: typeof first = first) => retireFixture(db, root, op.id);
  const discard = (op: typeof first = first) => {
    for (const id of op.ids) {
      expect(
        db.raw
          .prepare("DELETE FROM font_versions WHERE id=? AND state='deleting'")
          .run(id).changes,
      ).toBe(1);
      validateFontUpdates(db.raw);
    }
  };
  return {
    ...f,
    first,
    second,
    third,
    updates,
    target,
    history,
    select,
    apply,
    prepare,
    retire,
    discard,
  };
}

function checkDatabase(db: RendererDatabase) {
  expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.raw.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe(
    "ok",
  );
  validateFontUpdates(db.raw);
}

it.each(["checked", "copy0", "detach0", "mark0", "seal", "validated"])(
  "keeps the previous complete set on interruption at %s and retries exactly once",
  async (stop) => {
    const { db, root, path, first, retire } = await generations();
    const peer = new RendererDatabase(path);
    try {
      const before = fontBackupRows(peer.raw);
      const { retention, advance } = retirementObserver(db, root, first.id);
      expect(await retention.observe()).toBe(false);
      advance();
      const witness = db.raw
        .prepare("SELECT * FROM font_generation_retention")
        .get();
      let stopped = false;
      const interrupt = (step: unknown) => {
        if (stopped || step !== stop) return 0;
        expect(fontBackupRows(peer.raw)).toEqual(before);
        stopped = true;
        return 1;
      };
      db.raw.function("interrupt", interrupt);
      for (const [name, event, step] of [
        ["checked", "BEFORE INSERT ON font_retired_registrations", "'checked'"],
        [
          "copy",
          "AFTER INSERT ON font_retired_registrations",
          "'copy'||NEW.position",
        ],
        [
          "detach",
          "AFTER DELETE ON font_update_registrations",
          "'detach'||OLD.position",
        ],
        [
          "mark",
          "AFTER UPDATE OF state ON font_versions",
          "'mark'||(SELECT position FROM font_retired_registrations WHERE font_id=NEW.id)",
        ],
        ["seal", "AFTER INSERT ON font_generation_retirements", "'seal'"],
      ] as const)
        db.raw.exec(`CREATE TEMP TRIGGER stop_${name} ${event}
          WHEN interrupt(${step}) BEGIN SELECT RAISE(ABORT,'stop before commit'); END`);
      await expect(
        retention.retireOffline({
          ...quiet,
          activeBackups: () => {
            if (
              db.raw
                .prepare("SELECT 1 FROM font_generation_retirements")
                .get() &&
              interrupt("validated")
            )
              throw new Error("stop before commit");
            return 0;
          },
        }),
      ).rejects.toThrow("stop before commit");
      expect(stopped).toBe(true);
      expect(
        db.raw.prepare("SELECT * FROM font_generation_retention").get(),
      ).toEqual(witness);
      expect(db.raw.isTransaction).toBe(false);
      for (const table of [
        "font_generation_retirements",
        "font_retired_registrations",
      ])
        expect(db.raw.prepare("SELECT * FROM " + table).all()).toEqual([]);
      expect(fontBackupRows(db.raw)).toEqual(before);
      checkDatabase(db);
      // Lose the reply after commit and retry without an in-memory clock.
      await retire();
      const saved = peer.raw
        .prepare("SELECT * FROM font_generation_retirements")
        .all();
      expect(saved).toEqual([
        expect.objectContaining({
          operation_id: first.id,
          original_sha256: first.original,
        }),
      ]);
      const retry = retirementObserver(peer, root, first.id).retention;
      expect(await retry.retireOffline(quiet)).toBe("already-retired");
      expect(
        peer.raw.prepare("SELECT * FROM font_generation_retirements").all(),
      ).toEqual(saved);
      expect(
        peer.raw.prepare("SELECT * FROM font_generation_retention").get(),
      ).toBeUndefined();
      expect(
        peer.raw
          .prepare(
            `SELECT r.font_id,f.state FROM font_retired_registrations r
        JOIN font_versions f ON f.id=r.font_id ORDER BY r.position`,
          )
          .all(),
      ).toEqual(first.ids.map((font_id) => ({ font_id, state: "deleting" })));
      expect(fontBackupRows(peer.raw).length).toBeLessThan(before.length);
      checkDatabase(peer);
    } finally {
      peer.close();
    }
  },
);

it("aborts on a short write, a missing role or damage visible only after sealing", async () => {
  const { db, root, first, retire } = await generations();
  const { raw } = db;
  const before = fontBackupRows(raw);
  for (const trigger of [
    "BEFORE INSERT ON font_retired_registrations WHEN NEW.position=0 BEGIN SELECT RAISE(IGNORE); END",
    "BEFORE DELETE ON font_update_registrations WHEN OLD.position=0 BEGIN SELECT RAISE(IGNORE); END",
    "BEFORE UPDATE OF state ON font_versions WHEN NEW.state='deleting' BEGIN SELECT RAISE(IGNORE); END",
    "BEFORE INSERT ON font_generation_retirements BEGIN SELECT RAISE(IGNORE); END",
    `AFTER INSERT ON font_generation_retirements BEGIN
       UPDATE font_update_operations SET role='retained' WHERE role='last_good';
     END`,
  ]) {
    raw.exec("CREATE TEMP TRIGGER damage " + trigger);
    await expect(retire()).rejects.toThrow();
    raw.exec("DROP TRIGGER damage");
    expect(fontBackupRows(raw)).toEqual(before);
    expect(
      raw.prepare("SELECT 1 FROM font_retired_registrations").get(),
    ).toBeUndefined();
  }
  const { retention, advance } = retirementObserver(db, root, first.id);
  expect(await retention.observe()).toBe(false);
  advance();
  expect(await retention.observe()).toBe(true);
  // Hide one occurrence after the successful observation. Other registrations
  // can still supply the same bytes.
  raw.exec(`CREATE TEMP VIEW font_storage_blobs AS
     SELECT * FROM main.font_storage_blobs WHERE role<>'original'`);
  await expect(retention.retireOffline(quiet)).rejects.toThrow();
  raw.exec("DROP VIEW temp.font_storage_blobs");
  expect(fontBackupRows(raw)).toEqual(before);
  checkDatabase(db);
});

it("protects a disabled registration pinned by another owner's saved selection", async () => {
  const { db, first, retire } = await generations();
  const font = defined(first.ids[0]);
  db.users.insertInvitation({
    id: "bob",
    displayName: "Bob",
    role: "user",
    createdBy: "test",
    timestamp: "date",
  });
  const { raw } = db;
  raw
    .prepare(
      "UPDATE font_versions SET scope='shared',state='disabled' WHERE id=?",
    )
    .run(font);
  raw.exec(`INSERT INTO projects(id,owner_user_id,display_name,created_at,updated_at)
      VALUES ('other','bob','Other','date','date');
    INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
      VALUES ('src','bob',0,printf('%064d',0),'other','ready','date','date','expiry')`);
  raw
    .prepare(
      `INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at,font_selection)
      VALUES ('rev','other','src',1,'Document','main.tex','main.tex','date',?)`,
    )
    .run(font);
  raw.prepare("INSERT INTO revision_fonts VALUES ('rev',?)").run(font);
  expect(await retire()).toBe("blocked");
  expect(
    raw.prepare("SELECT 1 FROM font_generation_retention").get(),
  ).toBeUndefined();
  raw.exec(`UPDATE projects SET deleted_at='date' WHERE id='other';
    INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
      VALUES ('account','bob','Test','generic','date','date');
    INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
      VALUES ('key','account','Test','prefix','hash','v1','[]','date','test');
    INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,source_id,queued_at,project_revision_id)
      VALUES ('job','bob','account','key','queued','test',0,printf('%064d',0),'date','date','src','date','rev')`);
  raw.prepare("INSERT INTO job_fonts VALUES ('job',?)").run(font);
  expect(await retire()).toBe("blocked");
  expect(
    raw.prepare("SELECT font_id FROM job_fonts WHERE job_id='job'").get()
      ?.font_id,
  ).toBe(font);
  raw.exec("DELETE FROM jobs WHERE id='job'");
  expect(await retire()).toBe("retired");
  expect(
    raw
      .prepare("SELECT font_selection FROM project_revisions WHERE id='rev'")
      .get()?.font_selection,
  ).toBe(font);
  expect(
    raw.prepare("SELECT 1 FROM revision_fonts WHERE revision_id='rev'").get(),
  ).toBeUndefined();
  checkDatabase(db);
});

it("skips retired successes across several rollbacks, including a retired rollback, then admits a new version", async () => {
  const {
    db,
    first,
    second,
    third,
    retire,
    discard,
    apply,
    prepare,
    select,
    history,
    updates,
    target,
  } = await generations();
  const fourth = await apply(4);
  expect(await retire(third)).toBe("blocked");
  expect(await retire(fourth)).toBe("blocked");
  expect(await retire(second)).toBe("retired");
  discard(second);
  await select(third, "rollback");
  expect(history().map(({ role, retired }) => [role, retired])).toEqual([
    ["retained", false],
    ["active", false],
    ["retained", true],
    ["last_good", false],
  ]);
  expect(await retire(fourth)).toBe("retired");
  expect(
    db.raw
      .prepare(
        "SELECT original_sha256 FROM font_generation_retirements WHERE operation_id=?",
      )
      .get(fourth.id)?.original_sha256,
  ).toBe(fourth.original);
  discard(fourth);
  await expect(select(second, "rollback")).rejects.toThrow();
  await select(first, "rollback");
  expect(history().every((op) => op.status === "succeeded")).toBe(true);
  expect(history().map((op) => op.role)).toEqual([
    "retained",
    "retained",
    "retained",
    "active",
  ]);
  const next = await apply(5);
  expect(history()[0]).toMatchObject({
    id: next.id,
    role: "active",
    retired: false,
  });
  expect(history().at(-1)).toMatchObject({ id: first.id, role: "last_good" });
  expect(updates.repairBinding(defined(next.ids[0]))?.op.id).toBe(next.id);
  expect(() =>
    updates.start(target, updates.target(target).revision, {
      ...prepare(2).request,
      id: "updop_again",
    }),
  ).toThrow();
  checkDatabase(db);
});

it("restores the earlier bodies with fresh clocks and only the later history after retirement", async () => {
  const { db, root, first, second, third, retire, discard, target } =
    await generations();
  let elapsed = 0;
  const observe = (database: RendererDatabase, dir: string) =>
    new FontGenerationRetention(database.raw, dir, first.id, () => ({
      utc: elapsed,
      monotonic: BigInt(elapsed) * 1_000_000n,
    }));
  const grace = 30 * 86400000;
  const live = observe(db, root);
  expect(await live.observe()).toBe(false);
  elapsed += grace;
  expect(await live.observe()).toBe(true);
  const save = (name: string) => {
    const dir = join(root, name);
    mkdirSync(join(dir, "fonts"), { recursive: true });
    writeFileSync(join(dir, "snapshot.lock"), "");
    db.raw.prepare("VACUUM INTO ?").run(join(dir, "db"));
    for (const file of fontBackupRows(db.raw))
      copyFileSync(join(root, file.storagePath), join(dir, file.storagePath));
    return dir;
  };
  const release = {
    codename: "fixture",
    release_date: Date.UTC(2026, 11, 29),
    release_sha256: sha256Hex("release"),
  };
  const observation = {
    identity: sha256Hex(first.id),
    artifact: sha256Hex(JSON.stringify(first.request.pin)),
    inspection: sha256Hex("inspection"),
  };
  db.raw
    .prepare(
      "INSERT INTO font_debian_releases (codename,release_date,release_sha256) VALUES (?,?,?)",
    )
    .run(release.codename, release.release_date, release.release_sha256);
  db.raw
    .prepare(
      "INSERT INTO font_fetch_observations (identity,artifact,inspection) VALUES (?,?,?)",
    )
    .run(observation.identity, observation.artifact, observation.inspection);
  const before = save("before");
  expect(await retire()).toBe("retired");
  const pending = fontBackupRows(db.raw);
  discard();
  expect(await live.observe()).toBe(false);
  expect(fontBackupRows(db.raw)).toEqual(pending);
  const after = save("after");
  for (const dir of [before, after]) {
    const restored = new RendererDatabase(join(dir, "db"));
    try {
      const retired = dir === after;
      expect(
        restored.raw.prepare("SELECT * FROM font_debian_releases").all(),
      ).toEqual([release]);
      expect(
        restored.raw.prepare("SELECT * FROM font_fetch_observations").all(),
      ).toEqual([observation]);
      const files = fontBackupRows(restored.raw);
      expect(files.some((row) => row.sha256 === first.evidence.sha256)).toBe(
        !retired,
      );
      for (const file of files)
        expect(sha256Hex(readFileSync(join(dir, file.storagePath)))).toBe(
          file.sha256,
        );
      checkDatabase(restored);
      const observer = observe(restored, dir);
      expect(await observer.observe()).toBe(false);
      elapsed += grace;
      expect(await observer.observe()).toBe(!retired);
      const updates = new FontUpdates(restored.raw);
      expect(updates.history(target).at(-1)).toMatchObject({
        status: "succeeded",
        retired,
      });
      await updates.switchSelection(
        dir,
        {
          action: "rollback",
          id: second.id,
          revision: updates.target(target).revision,
          expectedActive: third.id,
        },
        fontUpdateWorker(),
      );
      expect(updates.history(target).at(-1)?.role).toBe(
        retired ? "retained" : "last_good",
      );
      checkDatabase(restored);
    } finally {
      restored.close();
    }
  }
});

it("replays registration metadata and unpack options after removal", async () => {
  const { db, root, digest } = fixture();
  const updates = new FontUpdates(db.raw);
  const target = updates.create("alice", "google-fonts", "sample");
  const revision = () => updates.target(target).revision;
  updates.configure(target, 0, {
    enabled: true,
    normal: false,
    security: false,
    pin: null,
  });
  mkdirSync(join(root, "fonts"), { recursive: true });
  let expectedActive: string | null = null;
  for (const digit of ["1", "2", "3"]) {
    const { row, record, contents } = unpackedRegistration("alice", digit);
    const pin = { ...defined(record.source), version: digit.repeat(40) };
    record.source = pin;
    const id = "updop_" + digit;
    updates.start(target, revision(), {
      type: "apply",
      priority: "normal",
      id,
      pin,
    });
    updates.stage(id, [{ row, record }]);
    for (const text of contents)
      writeFileSync(join(root, "fonts", sha256Hex(text)), text);
    updates.finishStage(id, [row.id]);
    await updates.switchSelection(
      root,
      { id, action: "activate", revision: revision(), expectedActive },
      fontUpdateWorker(),
    );
    expectedActive = id;
  }
  const first = "updop_1";
  const { row, record } = unpackedRegistration("alice", "1");
  const original = digest(first);
  expect(await retireFixture(db, root, first)).toBe("retired");
  expect(
    db.raw
      .prepare("SELECT original_sha256 FROM font_generation_retirements")
      .get()?.original_sha256,
  ).toBe(original);
  db.raw.prepare("DELETE FROM font_versions WHERE id=?").run(row.id);
  checkDatabase(db);
  expect(() => db.fonts.reserve(row, record)).toThrow(/Retired font ID/);
  expect(() =>
    updates.start(target, revision(), {
      id: "updop_retry",
      type: "apply",
      priority: "normal",
      pin: { ...defined(record.source), version: "1".repeat(40) },
    }),
  ).toThrow();
  expect(updates.history(target).at(-1)).toMatchObject({
    retired: true,
    status: "succeeded",
    role: "retained",
  });
  expect(fontBackupRows(db.raw).map((b) => b.sha256)).not.toContain(
    record.license.evidence.sha256,
  );
});

it("blocks changes, replacement, reattachment and reuse, including before physical collection", async () => {
  const { db, first, retire, discard } = await generations();
  const id = defined(first.ids[0]);
  expect(await retire()).toBe("retired");
  for (const sql of [
    "UPDATE font_generation_retirements SET original_sha256=printf('%064d',0)",
    "DELETE FROM font_generation_retirements",
    "INSERT OR REPLACE INTO font_generation_retirements SELECT * FROM font_generation_retirements",
    "UPDATE font_retired_registrations SET scope='shared'",
    "DELETE FROM font_retired_registrations",
    "INSERT OR REPLACE INTO font_retired_registrations SELECT * FROM font_retired_registrations",
    "UPDATE font_versions SET state='ready' WHERE state='deleting'",
    "UPDATE font_update_operations SET registrations_sha256=printf('%064d',0) WHERE role='retained'",
    "INSERT OR REPLACE INTO font_update_operations SELECT * FROM font_update_operations WHERE role='retained'",
    "INSERT INTO font_update_registrations SELECT operation_id,position,font_id FROM font_retired_registrations",
    "INSERT OR REPLACE INTO font_versions SELECT * FROM font_versions WHERE state='deleting'",
  ])
    expect(() => db.raw.exec(sql)).toThrow();
  checkDatabase(db);
  discard();
  expect(() => db.fonts.reserve({ ...registration(), id })).toThrow(
    /Retired font ID/,
  );
  checkDatabase(db);
});

it("revalidates a sealed history before acknowledging a retry", async () => {
  const { db, root, first, retire } = await generations();
  expect(await retire()).toBe("retired");
  const { raw } = db;
  const operationGuard = defined(
    raw
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE name='font_retention_freeze'",
      )
      .get()?.sql,
  );
  raw.exec(`DROP TRIGGER font_retention_freeze;
    UPDATE font_generation_retirements SET snapshot_sha256=printf('%064d',0);
    ${String(operationGuard)}`);
  const retry = retirementObserver(db, root, first.id).retention;
  await expect(retry.retireOffline(quiet)).rejects.toThrow(
    /Invalid font retirement/,
  );
});

it("rejects mixed, incomplete or altered history even after guards are restored", async () => {
  const { db, first, retire, discard } = await generations();
  expect(await retire()).toBe("retired");
  const { raw } = db;
  const damage = (sql: string, guards: string[], rehash = false) => {
    raw.exec("SAVEPOINT damage");
    try {
      const definitions = guards.map((name) => {
        const trigger = String(
          defined(
            raw.prepare("SELECT sql FROM sqlite_schema WHERE name=?").get(name)
              ?.sql,
          ),
        );
        raw.exec("DROP TRIGGER " + name);
        return trigger;
      });
      raw.exec(sql);
      if (rehash) {
        const row = defined(
          raw.prepare("SELECT * FROM font_generation_retirements").get(),
        );
        const snapshot = retirementSnapshot(
          raw,
          first.id,
          String(row.retired_at),
          String(row.original_sha256),
        );
        raw
          .prepare("UPDATE font_generation_retirements SET snapshot_sha256=?")
          .run(snapshot.digest);
      }
      for (const trigger of definitions) raw.exec(trigger);
      expect(() => validateFontUpdates(raw)).toThrow();
      expect(() => fontBackupRows(raw)).toThrow();
    } finally {
      raw.exec("ROLLBACK TO damage; RELEASE damage");
    }
  };
  damage(
    "INSERT INTO font_update_registrations SELECT operation_id,position,font_id FROM font_retired_registrations",
    ["font_retention_attach"],
  );
  damage("UPDATE font_versions SET state='ready' WHERE state='deleting'", [
    "font_retention_state",
  ]);
  damage(
    "DELETE FROM font_registration_evidence WHERE font_id IN (SELECT font_id FROM font_retired_registrations)",
    ["retain_font_registration_evidence"],
  );
  discard();
  damage("DELETE FROM font_generation_retirements", ["font_retention_keep"]);
  damage(
    "DELETE FROM font_retired_registrations WHERE position=0",
    ["font_retention_keep_member", "font_retention_freeze"],
    true,
  );
  damage("UPDATE font_update_operations SET revision=1 WHERE role='retained'", [
    "immutable_font_update_request",
    "font_retention_success",
  ]);
  damage(
    "UPDATE font_update_operations SET role='retained' WHERE role='last_good'",
    [],
  );
  damage(
    "DELETE FROM font_update_registrations WHERE operation_id='updop_source_2'",
    [],
  );
  damage("UPDATE font_retired_registrations SET filename='Other.ttf'", [
    "font_retention_freeze_member",
  ]);
  damage(
    "UPDATE font_generation_retirements SET retired_at='2100-01-01T00:00:00.000Z'",
    ["font_retention_freeze"],
  );
  for (const change of [
    "record_json=json_set(record_json,'$.license.rights.server','deny')",
    "record_json=json_set(record_json,'$.license.rights.redistributeInPack','deny')",
    "record_json=json_set(record_json,'$.license.rights.embedPdf','deny')",
    "record_json=' '||record_json",
    "license_text='changed'",
    "owner_user_id='bob'",
    "faces_json='[]'",
    "position=3",
  ])
    damage(
      "UPDATE font_retired_registrations SET " + change + " WHERE position=0",
      ["font_retention_freeze_member", "font_retention_freeze"],
      true,
    );
  for (const change of [
    "original_sha256=printf('%064d',0)",
    "retired_at='2000-01-01T00:00:00.000Z'",
  ])
    damage(
      "UPDATE font_generation_retirements SET " + change,
      ["font_retention_freeze"],
      true,
    );
  checkDatabase(db);
});

it("rejects missing guards and declaration view even on an empty upgraded database", () => {
  const { db } = fixture();
  for (const sql of [
    "ALTER TABLE font_generation_retirements RENAME COLUMN original_sha256 TO missing_digest",
    "ALTER TABLE font_retired_registrations RENAME COLUMN license_text TO missing_license",
  ]) {
    db.raw.exec("BEGIN; " + sql);
    expect(() => fontBackupRows(db.raw)).toThrow(
      /Incomplete font backup schema/,
    );
    db.raw.exec("ROLLBACK");
  }
  for (const { type, name } of db.raw
    .prepare(
      "SELECT type,name FROM sqlite_schema WHERE name GLOB 'font_retention_*'",
    )
    .all()) {
    db.raw.exec("BEGIN; DROP " + String(type) + " " + String(name));
    expect(() => fontBackupRows(db.raw)).toThrow(
      /Incomplete font backup schema/,
    );
    db.raw.exec("ROLLBACK");
  }
});

async function readyForRetirement() {
  const { db, root, path, first } = await generations();
  const { retention, directory, advance } = retirementObserver(
    db,
    root,
    first.id,
  );
  const evidence = defined(await quiet.backupEvidence(directory));
  const records = backupRecords(directory);
  const guard = join(directory, "snapshot.lock");
  const { raw } = db;
  expect(await retention.observe()).toBe(false);
  advance();
  expect(await retention.observe()).toBe(true);
  const before = fontBackupRows(raw);
  const witness = raw.prepare("SELECT * FROM font_generation_retention").get();
  const intact = () => {
    expect(raw.isTransaction).toBe(false);
    expect(
      raw.prepare("SELECT * FROM font_generation_retention").get(),
    ).toEqual(witness);
    expect(
      raw.prepare("SELECT 1 FROM font_generation_retirements").get(),
    ).toBeUndefined();
    expect(
      raw.prepare("SELECT 1 FROM font_retired_registrations").get(),
    ).toBeUndefined();
    expect(fontBackupRows(raw)).toEqual(before);
  };
  const report = vi.fn();
  const attempt = (
    changes: Partial<OfflineBackupEvidence> = {},
    options: Partial<OfflineActivity> = {},
  ) => {
    report.mockClear();
    return retention.retireOffline({
      ...quiet,
      backupEvidence: () => Promise.resolve({ ...evidence, ...changes }),
      onBackupDeferral: report,
      ...options,
    });
  };
  return {
    raw,
    path,
    directory,
    records,
    guard,
    retention,
    evidence,
    attempt,
    report,
    intact,
  };
}

it("never promotes a count, a clear lease scan or elapsed time to rollout evidence", async () => {
  const { retention, directory, report, attempt, intact } =
    await readyForRetirement();
  expect(
    await retention.retireOffline({
      applicationState: quiet.applicationState,
      activeBackups: () => 0,
      onBackupDeferral: report,
    }),
  ).toBe("blocked");
  expect(report.mock.calls).toEqual([["legacy_writers_unknown"]]);
  const legacy = await protectBackupFiles(
    directory,
    () => [],
    () => [],
  );
  try {
    expect(await attempt({ legacyWritersExited: () => false })).toBe("blocked");
    expect(report.mock.calls).toEqual([["legacy_writers_unknown"]]);
  } finally {
    await legacy.release();
  }
  expect(await attempt({ allWritersParticipate: () => undefined })).toBe(
    "blocked",
  );
  expect(report.mock.calls).toEqual([["writers_unknown"]]);
  expect(
    await attempt({
      creationReadersExited: () => {
        throw new Error("private");
      },
    }),
  ).toBe("blocked");
  expect(report.mock.calls).toEqual([["upload_protection_unknown"]]);
  expect(await attempt({ trusted: undefined })).toBe("blocked");
  expect(report.mock.calls).toEqual([["exclusion_unavailable"]]);
  expect(await attempt({ latestFinished: () => undefined })).toBe("blocked");
  expect(report.mock.calls).toEqual([["run_record_unknown"]]);
  expect(await attempt({}, { activeBackups: () => undefined })).toBe("blocked");
  expect(report.mock.calls).toEqual([["unknown"]]);
  intact();
  expect(await retention.observe()).toBe(true);
  expect(await attempt()).toBe("retired");
  expect(report).not.toHaveBeenCalled();
});

it("requires the latest known completion even when the running probe is false", async () => {
  const { directory, records, attempt, report, intact, evidence } =
    await readyForRetirement();
  const finished = defined(readWorkRecords(records).backup);
  const unknown = async (changes: Partial<OfflineBackupEvidence> = {}) => {
    expect(backupIsRunning(directory)).toBe(false);
    expect(await attempt(changes)).toBe("blocked");
    expect(report.mock.calls).toEqual([["run_record_unknown"]]);
    intact();
  };
  await unknown({ backupUid: evidence.backupUid + 1 });
  rmSync(records);
  await unknown();
  writeFileSync(records, "{");
  chmodSync(records, 0o640);
  await unknown();
  for (const record of [
    { state: "waiting" },
    { state: "finished" },
    { ...finished, process: { pid: 1, start: "invalid" } },
  ] as const) {
    expect(saveWorkRecord(records, "backup", record)).toBe(true);
    const stat = lstatSync(records, { bigint: true });
    await unknown({ latestFinished: () => stat });
  }
  // An abandoned running record cannot be cleared by a dead or reused PID.
  expect(
    saveWorkRecord(records, "backup", {
      ...finished,
      state: "running",
      process: { pid: process.pid, start: "0" },
    }),
  ).toBe(true);
  expect(backupIsRunning(directory)).toBe(false);
  expect(await attempt()).toBe("blocked");
  expect(report.mock.calls).toEqual([["backup_running"]]);
  // Even a byte-identical replacement is not the observed publication.
  expect(saveWorkRecord(records, "backup", finished)).toBe(true);
  await unknown();
  const fresh = lstatSync(records, { bigint: true });
  expect(await attempt({ latestFinished: () => fresh })).toBe("retired");
});

it("defers without waiting on either flock or a competing SQLite writer", async () => {
  const { directory, path, guard, raw, attempt, report, intact, retention } =
    await readyForRetirement();
  const writer = await acquireBackupRun(directory);
  try {
    expect(await retention.observe()).toBe(true);
    expect(await attempt()).toBe("blocked");
    expect(report.mock.calls).toEqual([["exclusion_unavailable"]]);
  } finally {
    await writer.release();
  }
  const snapshot = await acquireMutationLockForPath(guard);
  try {
    expect(await attempt()).toBe("blocked");
    expect(report.mock.calls).toEqual([["exclusion_unavailable"]]);
  } finally {
    await snapshot.release();
  }
  raw.exec("PRAGMA busy_timeout=4321");
  const peer = new RendererDatabase(path);
  try {
    peer.raw.exec("BEGIN IMMEDIATE");
    expect(await attempt()).toBe("blocked");
    expect(report).not.toHaveBeenCalled();
    expect(raw.prepare("PRAGMA busy_timeout").get()?.timeout).toBe(4321);
    peer.raw.exec("ROLLBACK");
  } finally {
    peer.close();
  }
  intact();
  expect(await attempt()).toBe("retired");
  expect(raw.prepare("PRAGMA busy_timeout").get()?.timeout).toBe(4321);
});

it("blocks empty, unrelated and unreadable live leases without resetting grace", async () => {
  const { directory, attempt, report, intact } = await readyForRetirement();
  for (const files of [[], ["job_" + "a".repeat(32)]]) {
    const lease = await protectBackupFiles(
      directory,
      () => files,
      (ids) => ids,
    );
    try {
      expect(await attempt()).toBe("blocked");
      expect(report.mock.calls).toEqual([["backup_running"]]);
      intact();
    } finally {
      await lease.release();
    }
  }
  const path = join(directory, "lease-" + "a".repeat(36));
  writeFileSync(path, "[");
  const owner = await acquireMutationLockForPath(path);
  try {
    expect(await attempt()).toBe("blocked");
    expect(report.mock.calls).toEqual([["lease_unknown"]]);
    intact();
  } finally {
    await owner.release();
  }
  expect(await attempt()).toBe("retired");
  expect(readFileSync(path, "utf8")).toBe("[");
});

it.each([
  ["directory", "exclusion_unavailable"],
  ["guard", "exclusion_unavailable"],
  ["completion", "run_record_unknown"],
  ["running", "backup_running"],
  ["legacy", "legacy_writers_unknown"],
  ["writers", "writers_unknown"],
  ["reader", "upload_protection_unknown"],
  ["lease", "lease_unknown"],
])(
  "rolls back a sealed generation on loss of %s before commit",
  async (change, reason) => {
    const { raw, directory, guard, records, attempt, report, intact } =
      await readyForRetirement();
    const finished = defined(readWorkRecords(records).backup);
    let sealed = false;
    const disturb = () => {
      if (!raw.prepare("SELECT 1 FROM font_generation_retirements").get())
        return 0;
      sealed = true;
      if (change === "directory") {
        renameSync(directory, directory + ".old");
        mkdirSync(directory);
        chmodSync(directory, 0o2770);
      }
      if (change === "guard") {
        renameSync(guard, guard + ".old");
        writeFileSync(guard, "");
      }
      if (change === "completion" || change === "running")
        expect(
          saveWorkRecord(
            records,
            "backup",
            change === "running" ? { ...finished, state: "running" } : finished,
          ),
        ).toBe(true);
      if (change === "lease")
        writeFileSync(join(directory, "lease-" + "b".repeat(36)), "[]");
      return 0;
    };
    expect(
      await attempt(
        {
          legacyWritersExited: () => !sealed || change !== "legacy",
          allWritersParticipate: () => !sealed || change !== "writers",
          creationReadersExited: () => !sealed || change !== "reader",
          latestFinished: () => lstatSync(records, { bigint: true }),
        },
        { activeBackups: disturb },
      ),
    ).toBe("blocked");
    expect(sealed).toBe(true);
    expect(report.mock.calls).toEqual([[reason]]);
    intact();
  },
);

it("reports only once after rollback and release, even when reporting fails", async () => {
  const { raw, directory, attempt, evidence, intact } =
    await readyForRetirement();
  const released: boolean[] = [];
  const notify = vi.fn(async () => {
    released.push(!raw.isTransaction);
    const clear = await withExclusiveBackupRun(
      directory,
      evidence.trusted,
      () => withBackupLeaseState(directory, (state) => !state.hasActiveLease),
    );
    released.push(clear === true);
    throw new Error("unavailable");
  });
  expect(
    await attempt(
      {
        creationReadersExited: () =>
          !raw.prepare("SELECT 1 FROM font_generation_retirements").get(),
      },
      { onBackupDeferral: notify },
    ),
  ).toBe("blocked");
  expect(notify.mock.calls).toEqual([["upload_protection_unknown"]]);
  expect(released).toEqual([true, true]);
  intact();
  expect(await attempt({}, { onBackupDeferral: notify })).toBe("retired");
  expect(notify).toHaveBeenCalledTimes(1);
});

it("rechecks rendering after sealing and never reports an interrupted transaction as a backup", async () => {
  const { raw, attempt, report, intact } = await readyForRetirement();
  raw.exec(`CREATE TEMP TRIGGER late_probe AFTER INSERT ON font_generation_retirements
    BEGIN
      INSERT INTO document_probes(id,user_id,runtime_image,fingerprint,input_json,status,requested_at,expires_at)
      VALUES ('late','alice','test',printf('%064d',0),'{}','running','date','expiry');
    END`);
  await expect(attempt()).rejects.toThrow(/interrupted/);
  expect(report).not.toHaveBeenCalled();
  expect(raw.prepare("SELECT 1 FROM document_probes").get()).toBeUndefined();
  intact();
});

it("keeps retirement witnesses live only within one runtime and waits for independent backup evidence", async () => {
  const { db, root, history } = await generations();
  db.raw
    .prepare("INSERT INTO font_debian_releases VALUES (?,?,?)")
    .run("stable", 1, "a".repeat(64));
  const coordination = retirementDirectory(root);
  let trusted = false;
  const deps = {
    database: db,
    storageRoot: root,
    writeEnabled: true,
    maxUserStorageBytes: 2 ** 24,
    minFreeStorageBytes: 0,
  };
  const start = () => {
    const runtime = defined(
      connectFontRuntime(
        deps,
        {
          retirement: {
            ...quiet,
            backupEvidence: (directory) =>
              trusted
                ? quiet.backupEvidence(directory)
                : Promise.resolve(undefined),
          },
        },
        coordination,
      ),
    );
    runtime.start();
    onTestFinished(async () => {
      await runtime.stop();
    });
    return runtime;
  };
  const month = 30 * 86400000;
  let utc = Date.now(),
    elapsed = process.hrtime.bigint();
  const wall = vi.spyOn(Date, "now").mockImplementation(() => utc);
  const monotonic = vi
    .spyOn(process.hrtime, "bigint")
    .mockImplementation(() => elapsed);
  onTestFinished(() => {
    wall.mockRestore();
    monotonic.mockRestore();
  });
  function advance() {
    utc += month;
    elapsed += BigInt(month) * 1000000n;
  }
  const first = start();
  await first.tick();
  await first.stop();
  advance();
  trusted = true;
  const second = start();
  await second.tick();
  expect(history().some((item) => item.retired)).toBe(false);
  trusted = false;
  advance();
  await second.tick();
  expect(history().some((item) => item.retired)).toBe(false);
  trusted = true;
  await second.tick();
  expect(history().map(({ role, retired }) => [role, retired])).toEqual([
    ["active", false],
    ["last_good", false],
    ["retained", true],
  ]);
  expect(
    db.raw.prepare("SELECT release_sha256 FROM font_debian_releases").get()
      ?.release_sha256,
  ).toBe("a".repeat(64));
  checkDatabase(db);
});

it("checks creation children before upload and verification children at retirement", async () => {
  const parent = mkdtempSync(join(tmpdir(), "backup-slice-"));
  onTestFinished(() => rmSync(parent, { recursive: true, force: true }));
  const creator = join(parent, "latex-renderer-backup.service");
  mkdirSync(creator);
  expect(await creationReadersExited(creator)).toBe(false);
  const procs = join(creator, "cgroup.procs");
  const stats = join(creator, "cgroup.stat");
  writeFileSync(stats, "nr_descendants 0\n");
  writeFileSync(procs, `${process.pid}\n${process.ppid}\n`);
  expect(await creationReadersExited(creator)).toBe(false);
  writeFileSync(procs, `${process.pid}\n1\n`);
  expect(await creationReadersExited(creator)).toBe(false);
  writeFileSync(procs, `${process.pid}\n`);
  expect(await creationReadersExited(creator)).toBe(true);
  writeFileSync(stats, "nr_descendants 1\n");
  expect(await creationReadersExited(creator)).toBe(false);
  // Once published, a sender under the same UID and service can remain.
  writeFileSync(join(creator, "cgroup.events"), "populated 1\n");
  const drained = () => backupHost.verificationDrained(parent);
  expect(drained).toThrow();
  writeFileSync(join(parent, "cgroup.events"), "populated 1\n");
  expect(drained()).toBe(true);
  {
    const group = join(parent, "latex-renderer-backup-verify.service");
    mkdirSync(group);
    const events = join(group, "cgroup.events");
    expect(drained).toThrow();
    for (const value of ["frozen 0", "populated 1", "populated 01"]) {
      writeFileSync(events, value + "\n");
      expect(drained()).toBe(false);
    }
    writeFileSync(events, "populated 0\nfrozen 0\n");
    expect(drained()).toBe(true);
  }
});

it("recognizes the installed creation service and the privileged runtime override only with child exclusion", () => {
  const unit = readFileSync(
    "deploy/systemd/latex-renderer-backup.service",
    "utf8",
  );
  const lines = unit.split("\n");
  const command = defined(
    lines.find((line) => line.startsWith("ExecStart=")),
  ).slice("ExecStart=".length);
  const directory = "/run/latex-renderer-backup-coordination";
  for (const argv of [
    command,
    "/usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py backup --create-only",
  ]) {
    const output = [
      ...lines.filter((line) => /^(User|Group|WorkingDirectory)=/.test(line)),
      "Environment=" +
        lines
          .filter((line) => line.startsWith("Environment="))
          .map((line) => line.slice("Environment=".length))
          .join(" "),
      "LoadState=loaded",
      "NeedDaemonReload=no",
      "KillMode=control-group",
      "Slice=system.slice",
      "ExecStart={ path=" +
        defined(argv.split(" ")[0]) +
        " ; argv[]=" +
        argv +
        " ; ignore_errors=no ; }",
    ].join("\n");
    const accepted = (text: string) =>
      backupHost.coordinatedBackupUnit(text, directory);
    expect(accepted(output)).toBe(true);
    expect(
      accepted(
        output.replace(
          "Environment=",
          "Environment=BACKUP_UPLOAD_EXECUTABLE=/usr/local/bin/send ",
        ),
      ),
    ).toBe(true);
    expect(accepted(output.replace(/path=\S+/, "path=/usr/bin/other"))).toBe(
      false,
    );
    for (const change of [
      "KillMode=control-group",
      "NeedDaemonReload=no",
      "--create-only",
      directory,
      "User=latex-renderer-backup",
    ])
      expect(accepted(output.replace(change, "other"))).toBe(false);
    expect(accepted(output + "\nExecStart=other")).toBe(false);
  }
});

it.each(["succeeded", "failed", "running"])(
  "retires through startup after verified creation with upload %s",
  checkStartupRetirement,
);

async function checkStartupRetirement(upload: string) {
  const { db, root, history, target } = await generations();
  const reason = () =>
    fontRetirementStatus(db, "alice", target)?.lastDeferral?.reason;
  const directory = retirementDirectory(root);
  const info = lstatSync(directory);
  const manager = new UpdateManagerClient(
    "/run/latex-renderer/test.sock",
    "x".repeat(32),
  );
  const state = vi.spyOn(manager, "state").mockResolvedValue(idle);
  const backupControls = createBackupControls(0);
  let response: object = {};
  const guard = { current: vi.fn(() => true), release: vi.fn() };
  const status = vi
    .spyOn(backupControls, "status")
    .mockImplementation((hold) => {
      hold?.(guard);
      return Promise.resolve(response);
    });
  const archive = "latex-renderer-2026-01-02T00-00-00.000Z.tar.age";
  const id = "a".repeat(32);
  const handle = await open(directory, "r");
  onTestFinished(() => handle.close());
  writeFileSync(join(root, archive), "encrypted", { mode: 0o600 });
  const publication = () =>
    defined(
      backupCompletion(
        handle.fd,
        id,
        join(root, archive),
        defined(lockdownGeneration(db)),
        true,
        idle.updater.selectedSlotId,
      ),
    );
  let archiveReady = publication();
  const host = {
    archives: root,
    uid: info.uid,
    release: archiveReady.release,
    deployedAt: 0,
    verificationDrained: vi.fn(() => true),
    current: vi.fn(() => true),
  };
  const installed = vi
    .spyOn(backupHost, "installedBackup")
    .mockResolvedValue(host);
  let wall = Date.now(),
    mono = process.hrtime.bigint();
  const time = vi.spyOn(Date, "now").mockImplementation(() => wall);
  const elapsed = vi
    .spyOn(process.hrtime, "bigint")
    .mockImplementation(() => mono);
  const runtime = defined(
    await startFontServices(
      {
        database: db,
        storageRoot: root,
        writeEnabled: true,
        maxUserStorageBytes: 2 ** 24,
        minFreeStorageBytes: 0,
        updateManager: manager,
        backupControls,
      },
      directory,
      info.uid,
      fontInputs(root, info.uid),
    ),
  );
  onTestFinished(async () => {
    await runtime.stop();
    elapsed.mockRestore();
    time.mockRestore();
    installed.mockRestore();
    status.mockRestore();
    state.mockRestore();
  });
  runtime.start();
  await runtime.tick();
  wall += 30 * 86400000;
  mono += BigInt(30 * 86400000) * 1000000n;
  await runtime.tick();
  expect(history().some((item) => item.retired)).toBe(false);
  const path = backupRecords(directory);
  const original = defined(readWorkRecords(path).backup);
  const t = new Date().getTime();
  const at = (seconds: number) => new Date(t + seconds * 1000).toISOString();
  const create = {
    id: "backup_create_" + id,
    type: "create",
    status: "succeeded",
    startedAt: at(-5),
    finishedAt: at(60),
  };
  const verify = {
    id: "backup_verify_" + "b".repeat(32),
    type: "verify",
    status: "succeeded",
    startedAt: at(61),
    finishedAt: at(63),
  };
  const success = { active: "inactive", result: "success" };
  const valid = {
    backup: success,
    verification: success,
    verificationOutcome: "succeeded",
    latestPairIds: { create: create.id, verify: verify.id },
    latestVerification: { archive, verifiedAt: at(62) },
    auditOperations: [verify, create],
  };
  const skipped = async () => {
    await runtime.tick();
    expect(history().some((item) => item.retired)).toBe(false);
  };
  response = valid;
  await skipped(); // Legacy finished, without a bound archive.
  expect(reason()).toBe("run_record_unknown");
  for (const invalid of [
    { invocationId: "c".repeat(32) },
    { archive: "old" },
    { generation: "previous" },
    { slotId: "d".repeat(64) },
    { slotId: null },
    { readersExited: false },
    { readyAt: at(64) },
    { published: ["replaced"] },
    { release: ["old"] },
    { directory: ["other"] },
  ]) {
    expect(
      saveWorkRecord(path, "backup", {
        ...original,
        archiveReady: { ...archiveReady, ...invalid },
      }),
    ).toBe(true);
    await skipped();
    expect(reason()).toBe(
      "readersExited" in invalid
        ? "upload_protection_unknown"
        : "run_record_unknown",
    );
  }
  expect(saveWorkRecord(path, "backup", { ...original, archiveReady })).toBe(
    true,
  );
  for (const invalid of [
    { backup: { active: "activating", invocationId: id } },
    { backup: { ...success, invocationId: "d".repeat(32) } },
    { verification: { ...success, invocationId: "d".repeat(32) } },
    { verification: { active: "activating", result: "success" } },
    { verificationOutcome: "failed" },
    { latestPairIds: undefined },
    { auditOperations: [verify, { ...create, status: "unconfirmed" }] },
    { latestVerification: { archive, verifiedAt: at(-1) } },
  ]) {
    response = { ...valid, ...invalid };
    await skipped();
    expect(reason()).toBe("run_record_unknown");
  }
  response = valid;
  renameSync(join(root, archive), join(root, archive + ".hidden"));
  await skipped();
  expect(reason()).toBe("run_record_unknown");
  renameSync(join(root, archive + ".hidden"), join(root, archive));
  archiveReady = publication();
  expect(saveWorkRecord(path, "backup", { ...original, archiveReady })).toBe(
    true,
  );
  host.verificationDrained.mockReturnValue(false);
  await skipped();
  expect(reason()).toBe("legacy_writers_unknown");
  host.verificationDrained.mockReturnValue(true);
  host.current.mockReturnValue(false);
  await skipped();
  host.current.mockReturnValue(true);
  host.deployedAt = t;
  await skipped();
  expect(reason()).toBe("run_record_unknown");
  host.deployedAt = 0;
  state.mockResolvedValueOnce({
    ...idle,
    updater: { ...idle.updater, pending: true },
  });
  await skipped();
  status.mockClear();
  status.mockRejectedValueOnce(new Error("Busy"));
  await skipped();
  expect(reason()).toBe("exclusion_unavailable");
  guard.current.mockReturnValueOnce(false);
  await skipped();
  expect(reason()).toBe("exclusion_unavailable");
  // A lost socket holder after the seal was inserted must roll back the
  // whole transaction, including the seal. A later pass can try again.
  let lost = false;
  guard.current.mockImplementation(() => {
    if (db.raw.prepare("SELECT 1 FROM font_generation_retirements").get())
      lost = true;
    return !lost;
  });
  guard.release.mockClear();
  await skipped();
  expect(lost).toBe(true);
  expect(guard.release).toHaveBeenCalledOnce();
  expect(
    db.raw.prepare("SELECT 1 FROM font_generation_retirements").get(),
  ).toBeUndefined();
  guard.current.mockReturnValue(true);
  state.mockResolvedValueOnce(idle).mockResolvedValueOnce({
    ...idle,
    updater: { ...idle.updater, pending: true },
  });
  await skipped();
  status.mockClear();
  const run = await acquireBackupRun(directory);
  try {
    await skipped();
    expect(status).not.toHaveBeenCalled();
    expect(reason()).toBe("exclusion_unavailable");
  } finally {
    await run.release();
  }
  if (upload === "running") {
    response = {
      ...valid,
      backup: { active: "activating", invocationId: id },
      auditOperations: [
        verify,
        { ...create, status: "running", finishedAt: undefined },
      ],
    };
    expect(
      saveWorkRecord(path, "backup", { ...original, state: "running" }),
    ).toBe(true);
    await skipped();
    expect(
      saveWorkRecord(path, "backup", {
        ...original,
        state: "running",
        archiveReady,
      }),
    ).toBe(true);
  } else if (upload === "failed") {
    response = {
      ...valid,
      backup: { active: "failed", result: "exit-code", invocationId: id },
      auditOperations: [
        verify,
        { ...create, status: "failed", finishedAt: at(65) },
      ],
    };
    expect(
      saveWorkRecord(path, "backupFailure", {
        invocationId: id,
        reason: "other",
      }),
    ).toBe(true);
  }
  const afterUpload = response;
  response = { ...afterUpload, verificationOutcome: "failed" };
  await skipped();
  response = afterUpload;
  await runtime.tick();
  if (upload === "failed")
    expect(readWorkRecords(path).backupFailure).toEqual({
      invocationId: id,
      reason: "other",
    });
  expect(status).toHaveBeenCalledWith(expect.any(Function));
  expect(guard.release).toHaveBeenCalled();
  expect(reason()).toBeUndefined();
  expect(history().map((item) => item.retired)).toEqual([false, false, true]);
  checkDatabase(db);
}
