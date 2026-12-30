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
import {
  fontBackupRows,
  verifyBackupPacks,
} from "../deploy/scripts/backup-boundary.mjs";
import {
  acquireBackupRun,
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
import {
  parsePackEvidence,
  preparePackReservation,
} from "../packages/database/src/font-pack-evidence.js";
import { retirementSnapshot } from "../packages/database/src/font-retirement.js";
import { validateFontUpdates } from "../packages/database/src/font-updates.js";
import { packSwitchVerifier } from "../packages/renderer-core/src/font-pack-evidence.js";
import {
  additionalPackMember,
  packGeneration,
} from "./fixtures/font-pack-generation.js";
import {
  quiet,
  retireFixture,
  retirementObserver,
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
  const { start, prepare, updates, revision, target } = packGeneration(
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
      packSwitchVerifier(op.source),
    );
  const apply = async (version: number) => {
    const op = start(version, [additionalPackMember()]);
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

it.each([
  "checked",
  "copy0",
  "copy1",
  "detach0",
  "mark0",
  "detach1",
  "mark1",
  "seal",
  "validated",
])(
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
    "BEFORE INSERT ON font_retired_registrations WHEN NEW.position=1 BEGIN SELECT RAISE(IGNORE); END",
    "BEFORE DELETE ON font_update_registrations WHEN OLD.position=1 BEGIN SELECT RAISE(IGNORE); END",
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
     SELECT * FROM main.font_storage_blobs WHERE role<>'pack'`);
  await expect(retention.retireOffline(quiet)).rejects.toThrow();
  raw.exec("DROP VIEW temp.font_storage_blobs");
  expect(fontBackupRows(raw)).toEqual(before);
  checkDatabase(db);
});

it("preserves the entire pack for another owner's saved selection of its second member", async () => {
  const { db, first, retire } = await generations();
  const font = defined(first.ids[1]);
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
  raw.exec("DELETE FROM project_revisions WHERE id='rev'");
  expect(await retire()).toBe("retired");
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
  expect(updates.recheckBinding("alice", defined(next.ids[1]))?.ids).toEqual(
    next.ids,
  );
  expect(() =>
    updates.start(target, updates.target(target).revision, {
      ...prepare(2, [additionalPackMember()]).request,
      id: "updop_again",
    }),
  ).toThrow();
  checkDatabase(db);
});

it("keeps a retired pack pin after the first registration disappears and rejects conflicting reuse", async () => {
  const { db, first, retire, discard } = await generations();
  const pack = parsePackEvidence(
    db.raw
      .prepare(
        "SELECT record_json FROM font_pack_evidence WHERE operation_id=?",
      )
      .get(first.id)?.record_json,
  );
  expect(await retire()).toBe("retired");
  discard();
  expect(await retire()).toBe("already-retired");
  expect(
    db.raw
      .prepare("SELECT 1 FROM font_pack_evidence WHERE operation_id=?")
      .get(first.id),
  ).toBeUndefined();
  expect(() => preparePackReservation(db.raw, pack, [])).not.toThrow();
  defined(pack.releases.at(-1)).pin.sourceCommit = "d".repeat(40);
  expect(() => parsePackEvidence(JSON.stringify(pack))).not.toThrow();
  expect(() => preparePackReservation(db.raw, pack, [])).toThrow(
    /pack evidence/,
  );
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
      const files = fontBackupRows(restored.raw);
      expect(
        files.some((row) => row.sha256 === first.current.pin.bundle.sha256),
      ).toBe(!retired);
      for (const file of files)
        expect(sha256Hex(readFileSync(join(dir, file.storagePath)))).toBe(
          file.sha256,
        );
      await verifyBackupPacks(restored.raw, dir);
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
        packSwitchVerifier(second.source),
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

it("replays a standalone declaration and unpack rights without a pack or surviving registration", async () => {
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
          row.pack_json === null ? null : String(row.pack_json),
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
  damage("DELETE FROM font_pack_evidence WHERE operation_id='updop_pack_1'", [
    "retain_font_pack_evidence",
  ]);
  damage(
    "DELETE FROM font_registration_evidence WHERE font_id IN (SELECT font_id FROM font_retired_registrations)",
    ["retain_font_registration_evidence"],
  );
  discard();
  damage("DELETE FROM font_generation_retirements", ["font_retention_keep"]);
  damage(
    "DELETE FROM font_retired_registrations WHERE position=1",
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
    "DELETE FROM font_update_registrations WHERE operation_id='updop_pack_2'",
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
    "scope='shared'",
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
    "pack_json=NULL",
    "pack_json=' '||pack_json",
    "pack_json=json_remove(pack_json,'$.releases[0]')",
    "pack_json=json_set(pack_json,'$.releases[1].pin.sourceCommit',printf('%040d',1))",
    "pack_json=json_set(pack_json,'$.releases[0].pin.sourceCommit',printf('%040d',1))",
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
      uploadProtected: () => {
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
  ["upload", "upload_protection_unknown"],
  ["lease", "lease_unknown"],
])(
  "rolls back a sealed pack on loss of %s before commit",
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
          uploadProtected: () => !sealed || change !== "upload",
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
        uploadProtected: () =>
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
