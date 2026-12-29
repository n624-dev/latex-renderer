import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { RendererDatabase, type FontFace } from "@latex-renderer/database";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import { withBackupFontProtection } from "../deploy/scripts/backup-source-protection.mjs";
import { registrationRights } from "../packages/database/src/font-evidence.js";
import { collectFonts } from "../packages/database/src/font-cleanup.js";
import { FontUpdates } from "../packages/database/src/font-updates.js";
import { applyMigrationsThrough } from "./fixtures/database-migrations.js";
import { defined } from "./helpers/assert-defined.js";
import {
  blob,
  evidenceFor,
  fontUpdateWorker,
  registration,
  unpackedRegistration,
} from "./helpers/font-evidence.js";

const migration = defined(
  readdirSync("deploy/migrations").find((name) =>
    name.endsWith("_font_updates.sql"),
  ),
);
const previous = Number(migration.slice(0, 3)) - 1;
const at = "2026-01-01T00:00:00.000Z";
const policy = { enabled: true, normal: false, security: false, pin: null };

function fixture(version?: number) {
  const root = mkdtempSync(join(tmpdir(), "font-updates-"));
  const path = join(root, "db");
  const db = new RendererDatabase(path);
  onTestFinished(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  if (version === undefined) db.migrate();
  else applyMigrationsThrough(db, version);
  for (const id of ["alice", "bob"])
    db.users.insertInvitation({
      id,
      role: "admin",
      displayName: id,
      createdBy: "test",
      timestamp: at,
    });
  const updates = new FontUpdates(db.raw);
  return { root, path, db, updates };
}

function candidate(db?: RendererDatabase, digit = "1", owner = "alice") {
  const { row, record, contents } = unpackedRegistration(owner, digit);
  const pin = { ...defined(record.source), version: digit.repeat(40) };
  record.source = pin;
  db?.fonts.reserve(row, record);
  db?.fonts.finish(row.id, "ready");
  const request = {
    id: "updop_1767225600000_" + digit,
    type: "apply",
    priority: "normal",
    pin,
  } as const;
  return { row, record, request, contents };
}

function setup() {
  const f = fixture();
  const target = f.updates.create("alice", "google-fonts", "sample");
  const configure = (settings = policy) =>
    f.updates.configure(target, f.updates.target(target).revision, settings);
  const stage = (digit: string) => {
    const item = candidate(undefined, digit);
    f.updates.start(target, f.updates.target(target).revision, item.request);
    f.updates.stage(item.request.id, [item]);
    f.updates.finishStage(item.request.id, [item.row.id]);
    mkdirSync(join(f.root, "fonts"), { recursive: true });
    for (const text of item.contents)
      writeFileSync(join(f.root, "fonts", blob(text).sha256), text);
    return item;
  };
  return { ...f, target, configure, stage };
}

it.each(["numbered", "startup", "interrupted"])(
  "upgrades a reviewed registration from the preceding schema by %s without opting it in",
  (mode) => {
    const { db } = fixture(previous);
    const { row } = candidate(db);
    const before = fontBackupRows(db.raw);
    const rights = registrationRights(db.raw, "alice", row.id);
    const ledger = () =>
      db.raw.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
    const original = ledger();
    if (mode === "numbered")
      db.raw.exec(readFileSync(join("deploy/migrations", migration), "utf8"));
    if (mode === "interrupted") {
      db.raw
        .exec(`CREATE TEMP TRIGGER stop_update AFTER INSERT ON schema_migrations WHEN NEW.version=${previous + 1}
      BEGIN SELECT RAISE(ABORT,'interruption'); END`);
      expect(() => db.migrate()).toThrow(/interruption/);
      expect(db.raw.isTransaction).toBe(false);
      expect(ledger()).toEqual(original);
      expect(
        db.raw
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name LIKE '%font_update%'",
          )
          .all(),
      ).toEqual([]);
      expect(fontBackupRows(db.raw)).toEqual(before);
      db.raw.exec("DROP TRIGGER stop_update");
    }
    db.migrate();
    db.migrate();
    expect(ledger().slice(0, original.length)).toEqual(original);
    expect(
      ledger().filter((entry) => entry.version === previous + 1),
    ).toHaveLength(1);
    expect(fontBackupRows(db.raw)).toEqual(before);
    expect(db.fonts.rights("alice", row.id)).toEqual(rights);
    for (const table of ["targets", "operations", "registrations"])
      expect(
        db.raw.prepare(`SELECT * FROM font_update_${table}`).all(),
      ).toEqual([]);
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  },
);

it("recovers the prior release with its own database and matching evidence files, then retries startup", () => {
  const { root, db, updates } = fixture(previous);
  const { row, request, contents, record } = candidate(db);
  const files = fontBackupRows(db.raw);
  const saved = join(root, "saved");
  mkdirSync(join(saved, "fonts"), { recursive: true });
  for (const text of contents)
    writeFileSync(join(saved, "fonts", blob(text).sha256), text);
  const copy = join(saved, "snapshot");
  db.raw.prepare("VACUUM INTO ?").run(copy);
  db.migrate();
  const target = updates.create("alice", "google-fonts", "sample");
  updates.configure(target, 0, policy);
  updates.start(target, 1, request);
  expect(() => updates.stage(request.id, [{ row, record }])).toThrow();
  expect(db.fonts.inspect("alice", row.id).id).toBe(row.id);
  expect(
    JSON.parse(readFileSync("deploy/release-policy.json", "utf8")),
  ).toMatchObject({ rollbackCompatible: false });
  const restored = new RendererDatabase(copy);
  try {
    expect(
      restored.raw
        .prepare("SELECT max(version) AS v FROM schema_migrations")
        .get()?.v,
    ).toBe(previous);
    expect(fontBackupRows(restored.raw)).toEqual(files);
    for (const file of files)
      expect(
        blob(readFileSync(join(saved, file.storagePath), "utf8")),
      ).toMatchObject({ sha256: file.sha256, size: file.size });
    expect(
      restored.raw.prepare("PRAGMA integrity_check").get()?.integrity_check,
    ).toBe("ok");
    expect(restored.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    restored.migrate();
    expect(fontBackupRows(restored.raw)).toEqual(files);
    expect(new FontUpdates(restored.raw).history(target)).toEqual([]);
  } finally {
    restored.close();
  }
});

it("separates opt-ins, rejects unsupported security priority and consumes one weekly scheduled attempt", () => {
  const { updates, target, db } = setup();
  const { request } = candidate(db);
  const automatic = { ...request, type: "automatic-apply" } as const;
  expect(updates.target(target)).toMatchObject({
    enabled: 0,
    normal_updates: 0,
    security_updates: 0,
    pin_json: null,
  });
  expect(() => updates.start(target, 0, request)).toThrow();
  updates.configure(target, 0, { ...policy, security: true });
  expect(() => updates.start(target, 1, automatic)).toThrow();
  expect(() =>
    updates.start(target, 1, { ...automatic, priority: "security" }),
  ).toThrow();
  updates.configure(target, 1, { ...policy, normal: true, pin: request.pin });
  expect(() => updates.configure(target, 1, policy)).toThrow();
  expect(() =>
    updates.start(target, 2, {
      ...automatic,
      pin: { ...request.pin, artifact: blob("changed") },
    }),
  ).toThrow();
  expect(() =>
    updates.start(target, 2, { ...automatic, id: "../bad" }),
  ).toThrow();
  updates.start(target, 2, automatic, at);
  expect(() =>
    db.raw.exec(
      "UPDATE font_update_operations SET requested_version='replacement'",
    ),
  ).toThrow(/immutable/);
  updates.fail(request.id, "preparation", at);
  const retry = { ...automatic, id: "updop_1767830400000_retry" };
  expect(() =>
    updates.start(target, 3, retry, "2026-01-07T23:59:59.999Z"),
  ).toThrow();
  updates.start(target, 3, retry, "2026-01-08T00:00:00.000Z");
  expect(updates.history(target)).toMatchObject([
    { id: retry.id, status: "running" },
    { id: request.id, status: "failed", error: "preparation" },
  ]);
});

it("fences concurrent writers and interrupted Manager retries across reopen", () => {
  const { updates, target, configure, stage, path } = setup();
  configure();
  const item = stage("1");
  const { request, row } = item;
  const other = new RendererDatabase(path);
  try {
    const writer = new FontUpdates(other.raw);
    const second = writer.create("bob", "google-fonts", "sample");
    writer.configure(second, 0, policy);
    expect(() =>
      writer.start(second, 1, { ...request, id: "updop_other" }),
    ).toThrow();
    expect(writer.target(second).revision).toBe(1);
    expect(() => writer.configure(target, 2, policy)).toThrow();
    expect(() => writer.stage(request.id, [item])).toThrow();
    writer.fail(request.id, "interrupted");
    expect(() => updates.start(target, 1, request)).toThrow();
    expect(() => updates.start(target, 2, request)).toThrow();
    expect(() =>
      updates.start(target, 2, {
        ...request,
        id: "updop_changed",
        pin: { ...request.pin, artifact: blob("changed") },
      }),
    ).toThrow();
    writer.start(target, 2, { ...request, id: "updop_retry" });
    expect(() => updates.fail(request.id, "cancelled")).toThrow();
    expect(() => updates.stage(request.id, [item])).toThrow();
    expect(() => writer.stage("updop_retry", [item])).toThrow();
    expect(() => other.fonts.inspect("alice", row.id)).toThrow(/unavailable/);
    const retry = candidate(undefined, "2");
    retry.record.source = request.pin;
    writer.stage("updop_retry", [retry]);
    writer.finishStage("updop_retry", [retry.row.id]);
    expect(updates.history(target)).toMatchObject([
      { id: "updop_retry", role: "staged" },
      { status: "failed", interrupted: true, role: null },
    ]);
    expect(fontBackupRows(other.raw)).not.toEqual([]);
  } finally {
    other.close();
  }
});

it("excludes manual, unsigned transfers, wrong owners, other pins and incomplete registrations", () => {
  const { db, updates, target, configure } = setup();
  configure();
  const item = candidate();
  const { request, row } = item;
  updates.start(target, 1, request);
  for (const [digit, origin] of [
    ["2", "manual"],
    ["3", "offline-pack"],
  ] as const) {
    const legacy = { ...registration(digit), origin };
    const record = { ...evidenceFor(legacy), origin };
    expect(() =>
      updates.stage(request.id, [{ row: legacy, record }]),
    ).toThrow();
    db.fonts.reserve(legacy, record);
    db.fonts.finish(legacy.id, "ready");
    expect(db.fonts.inspect("alice", legacy.id).origin).toBe(origin);
  }
  const foreign = candidate(undefined, "7", "bob");
  foreign.record.source = request.pin;
  const pending = candidate(undefined, "5");
  pending.record.source = request.pin;
  db.fonts.reserve(pending.row, pending.record);
  const denied = candidate(undefined, "6");
  denied.record.source = request.pin;
  denied.record.license.rights.server = "deny";
  for (const inputs of [
    [],
    [item, item],
    [candidate(undefined, "4")],
    [foreign],
    [pending],
    [denied],
  ])
    expect(() => updates.stage(request.id, inputs)).toThrow();
  expect(
    db.raw.prepare("SELECT * FROM font_update_registrations").all(),
  ).toEqual([]);
  updates.stage(request.id, [item]);
  updates.finishStage(request.id, [row.id]);
  expect(() =>
    db.fonts.change(defined(db.users.get("alice")), row.id, "disable"),
  ).toThrow(/unavailable/);
  updates.fail(request.id, "validation");
  expect(updates.history(target)).toMatchObject([
    { status: "failed", role: null },
  ]);
});

it("requires the exact ordered official file plan even for identical bytes", () => {
  const { db, updates } = fixture();
  const target = updates.create("alice", "official-pack", "sample");
  updates.configure(target, 0, policy);
  const row = { ...registration(), origin: "fontsource" as const };
  const source = {
    source: row.origin,
    itemId: "regular",
    version: "1",
    artifact: blob("output"),
  };
  const record = {
    ...evidenceFor(row, { redistributeInPack: "allow" }),
    origin: row.origin,
    source,
  };
  record.license.basis = "review";
  const file = {
    filename: row.filename,
    version: row.version,
    source,
    original: record.original,
    license: record.license,
    faces: [
      {
        index: 0,
        family: "Test",
        style: "Regular",
        postScriptName: "Test-Regular",
        weight: 400,
      },
    ],
  };
  const request = {
    id: "updop_pack",
    type: "apply",
    priority: "normal",
    pin: {
      id: "sample",
      version: "1.0.0",
      manifestSha256: blob("manifest").sha256,
    },
  } as const;
  expect(() => updates.start(target, 1, request)).toThrow();
  const boldFace = {
    index: 0,
    family: "Test",
    style: "Bold",
    postScriptName: "Test-Bold",
    weight: 700,
  };
  const bold = {
    ...row,
    ...blob("bold"),
    id: registration("3").id,
    filename: "Bold.ttf",
    faces: JSON.stringify(
      (JSON.parse(row.faces) as FontFace[]).map((face) => ({
        ...face,
        ...boldFace,
      })),
    ),
  };
  const boldSource = { ...source, itemId: "bold", artifact: blob("bold") };
  const boldRecord = {
    ...record,
    fontId: bold.id,
    source: boldSource,
    original: boldSource.artifact,
    output: boldSource.artifact,
  };
  const boldFile = {
    ...file,
    filename: bold.filename,
    source: boldSource,
    original: boldSource.artifact,
    faces: [boldFace],
  };
  updates.start(target, 1, { ...request, files: [file, boldFile] });
  const substitute = { ...row, id: registration("2").id };
  const regular = { row, record };
  const heavier = { row: bold, record: boldRecord };
  const wrong = {
    row: substitute,
    record: {
      ...record,
      fontId: substitute.id,
      source: { ...source, itemId: "other" },
    },
  };
  for (const inputs of [[wrong, heavier], [heavier, regular], [regular]])
    expect(() => updates.stage(request.id, inputs)).toThrow();
  expect(db.raw.prepare("SELECT id FROM font_versions").all()).toEqual([]);
  updates.stage(request.id, [regular, heavier]);
  expect(fontBackupRows(db.raw)).toEqual([]);
  db.raw
    .exec(`CREATE TEMP TRIGGER interrupt_stage BEFORE UPDATE OF state ON font_versions
    WHEN OLD.id='${bold.id}' BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
  expect(() => updates.finishStage(request.id, [row.id, bold.id])).toThrow(
    /interrupted/,
  );
  expect(fontBackupRows(db.raw)).toEqual([]);
  db.raw.exec("DROP TRIGGER interrupt_stage");
  updates.finishStage(request.id, [row.id, bold.id]);
  expect(db.fonts.list("alice")).toEqual([]);
  expect(fontBackupRows(db.raw)).not.toEqual([]);
  db.raw.exec("DELETE FROM font_update_registrations WHERE position=1");
  expect(() => fontBackupRows(db.raw)).toThrow();
});

it("rolls back a partial rotation, fences stale switches and protects every generation from collection", async () => {
  const { db, root, updates, target, configure, stage } = setup();
  configure();
  const first = stage("1");
  const commit = (id: string, expectedActive: string | null) =>
    updates.switchSelection(
      root,
      {
        id,
        expectedActive,
        revision: updates.target(target).revision,
        action: "activate",
      },
      fontUpdateWorker(),
    );
  await commit(first.request.id, null);
  const second = stage("2");
  await commit(second.request.id, first.request.id);
  const third = stage("3");
  await expect(commit(third.request.id, first.request.id)).rejects.toThrow();
  db.raw
    .exec(`CREATE TEMP TRIGGER interrupt BEFORE UPDATE OF status ON font_update_operations
    WHEN NEW.status='succeeded' BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
  await expect(commit(third.request.id, second.request.id)).rejects.toThrow(
    /interrupted/,
  );
  expect(updates.history(target).map((op) => op.role)).toEqual([
    "staged",
    "active",
    "last_good",
  ]);
  db.raw.exec("DROP TRIGGER interrupt");
  await commit(third.request.id, second.request.id);
  const fourth = stage("4");
  expect(updates.history(target).map((op) => op.role)).toEqual([
    "staged",
    "active",
    "last_good",
    "retained",
  ]);
  const owner = defined(db.users.get("alice"));
  const directory = join(root, "fonts");
  for (const item of [first, second, third, fourth]) {
    expect(() => db.fonts.change(owner, item.row.id, "delete")).toThrow(
      item === third ? /font update/ : /unavailable/,
    );
  }
  expect(fontBackupRows(db.raw)).toHaveLength(readdirSync(directory).length);
  expect(() =>
    db.raw.exec("UPDATE font_versions SET state='deleting'"),
  ).toThrow(/references/);
  // Even with damaged lifetime metadata the collector must skip these IDs before LIMIT.
  db.raw.exec(
    "DROP TRIGGER retain_font_update_registration; UPDATE font_versions SET state='deleting'",
  );
  const unrelated = registration("5");
  db.fonts.reserve(unrelated);
  db.fonts.finish(unrelated.id, "deleting");
  const before = readdirSync(directory);
  await withBackupFontProtection(root, (ids) =>
    collectFonts(db.raw, root, ids, at, 1),
  );
  expect(readdirSync(directory)).toEqual(before);
  expect(
    db.raw.prepare("SELECT id FROM font_versions ORDER BY id").all(),
  ).toEqual([first, second, third, fourth].map(({ row }) => ({ id: row.id })));
  expect(() => fontBackupRows(db.raw)).toThrow();
});

it.each([
  "DELETE FROM font_update_registrations",
  "UPDATE font_update_registrations SET position=1",
  "UPDATE font_update_registrations SET font_id='font_22222222222222222222222222222222'",
  "UPDATE font_update_operations SET registrations_sha256=printf('%064d',0)",
  "UPDATE font_update_targets SET item_id='another'",
  "DROP INDEX idx_font_update_running",
  "DROP TABLE font_update_registrations",
])(
  "rejects an inconsistent saved update before backup or restore (%s)",
  (sql) => {
    const { db, configure, stage } = setup();
    configure();
    const { request } = stage("1");
    const replacement = unpackedRegistration("alice", "2");
    replacement.record.source = request.pin;
    db.fonts.reserve(replacement.row, replacement.record);
    db.fonts.finish(replacement.row.id, "ready");
    db.raw.exec(sql);
    expect(() => fontBackupRows(db.raw)).toThrow();
  },
);

it("distinguishes an older snapshot from loss of all the update tables", () => {
  const { db } = fixture(previous);
  expect(fontBackupRows(db.raw)).toEqual([]);
  db.migrate();
  db.raw.exec(
    "DROP TABLE font_update_registrations; DROP TABLE font_update_operations; DROP TABLE font_update_targets",
  );
  expect(() => fontBackupRows(db.raw)).toThrow(/schema/);
});
