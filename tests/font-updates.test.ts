import { sha256Hex } from "@latex-renderer/shared";
import { assembleOfficialFontPack } from "../packages/renderer-core/src/official-font-pack.js";
import { preparePackEvidence } from "../packages/renderer-core/src/font-pack-evidence.js";
import {
  created,
  reviewed,
  runtime,
  release,
  verifyFixture,
} from "./fixtures/official-font-pack.js";
import { fontOperationEvidence } from "../apps/admin-api/src/services/font-notifications.js";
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
import { expect, it, onTestFinished, vi } from "vitest";
import { RendererDatabase, type FontFace } from "@latex-renderer/database";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import { withBackupFontProtection } from "../deploy/scripts/backup-source-protection.mjs";
import {
  latestDatabaseMigration,
  readNumberedMigration,
} from "../packages/database/src/migrations.js";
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
const updateVersion = Number(migration.slice(0, 3));
const releasedVersion = 63;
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
  "keeps published registrations out of updates from v1.12.0 through %s migration",
  (mode) => {
    const { db } = fixture(releasedVersion);
    const row = registration();
    db.fonts.reserve(row);
    db.fonts.finish(row.id, "ready");
    const before = fontBackupRows(db.raw);
    const versions = () => db.raw.prepare("SELECT * FROM font_versions").all();
    const published = versions();
    const ledger = () =>
      db.raw.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
    const original = ledger();
    if (mode === "numbered") {
      for (
        let version = releasedVersion + 1;
        version <= updateVersion;
        version++
      )
        db.raw.exec(readNumberedMigration(version));
      expect(ledger().at(-1)?.version).toBe(updateVersion);
      expect(versions()).toEqual(published);
    }
    if (mode === "interrupted") {
      db.raw
        .exec(`CREATE TEMP TRIGGER stop_update AFTER INSERT ON schema_migrations WHEN NEW.version=${updateVersion}
      BEGIN SELECT RAISE(ABORT,'interruption'); END`);
      expect(() => db.migrate()).toThrow(/interruption/);
      expect(db.raw.isTransaction).toBe(false);
      expect(ledger().at(-1)?.version).toBe(updateVersion - 1);
      expect(
        db.raw
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name LIKE '%font_update%'",
          )
          .all(),
      ).toEqual([]);
      expect(versions()).toEqual(published);
      expect(() => fontBackupRows(db.raw)).toThrow(
        /Incomplete font backup schema/,
      );
      db.raw.exec("DROP TRIGGER stop_update");
    }
    db.migrate();
    const upgraded = ledger();
    db.migrate();
    expect(ledger()).toEqual(upgraded);
    expect(upgraded.at(-1)?.version).toBe(latestDatabaseMigration);
    expect(ledger().slice(0, original.length)).toEqual(original);
    expect(
      ledger().filter((entry) => entry.version === updateVersion),
    ).toHaveLength(1);
    expect(fontBackupRows(db.raw)).toEqual(before);
    expect(versions()).toEqual(published);
    expect(db.fonts.rights("alice", row.id).record).toBeNull();
    for (const table of ["targets", "operations", "registrations"])
      expect(
        db.raw.prepare(`SELECT * FROM font_update_${table}`).all(),
      ).toEqual([]);
    expect(
      db.raw.prepare("PRAGMA integrity_check").get()?.integrity_check,
    ).toBe("ok");
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  },
);

it("requires the deadline and preparation marker to follow the staged role", () => {
  const { db, updates, target, configure } = setup();
  configure();
  const item = candidate();
  const { id } = item.request;
  updates.start(target, 1, item.request);
  const change = (set: string) =>
    db.raw.exec("UPDATE font_update_operations SET " + set);
  expect(() => change("stage_prepared=1")).toThrow(/CHECK/);
  expect(() => change("stage_expires_at='2099-01-01T00:00:00.000Z'")).toThrow(
    /CHECK/,
  );
  updates.stage(id, [item]);
  expect(() => change("stage_expires_at=NULL")).toThrow(/CHECK/);
  expect(() => change("stage_expires_at='invalid'")).toThrow(/CHECK/);
  expect(() => change("stage_prepared=2")).toThrow(/CHECK/);
  updates.finishStage(id, [item.row.id]);
  updates.fail(id, "cancelled");
  expect(
    db.raw
      .prepare(
        "SELECT stage_prepared,stage_expires_at FROM font_update_operations",
      )
      .get(),
  ).toEqual({ stage_prepared: 0, stage_expires_at: null });
});

it("recovers v1.12.0 with its own database and matching font files, then retries startup", () => {
  const { root, db, updates } = fixture(releasedVersion);
  const { row, request, record } = candidate();
  db.fonts.reserve(registration());
  db.fonts.finish(row.id, "ready");
  const files = fontBackupRows(db.raw);
  const saved = join(root, "saved");
  mkdirSync(join(saved, "fonts"), { recursive: true });
  writeFileSync(join(saved, "fonts", row.sha256), "output");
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
    ).toBe(releasedVersion);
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

it("fences concurrent writers and interrupted font retries across reopen", () => {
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

it("fences a restored Fontsource claim without holding the shared update slot", () => {
  const { db, updates, target, configure } = setup();
  configure();
  const { request } = candidate();
  const id = updates.create("alice", "fontsource", "sample");
  updates.configure(id, 0, { ...policy, normal: true });
  const pin = {
    ...request.pin,
    source: "fontsource" as const,
    version: "1.0.0",
  };
  updates.start(id, 1, { ...request, pin }, at);
  db.raw.exec("UPDATE fontsource_continuity SET paused=1");
  expect(() =>
    updates.permitsFontsourceUpdate(request.id, "alice", pin),
  ).toThrow(/paused/);
  expect(() => updates.stage(request.id, [candidate()])).toThrow(/paused/);
  updates.start(target, 1, { ...request, id: "updop_other" }, at);
  expect(updates.history(id)).toMatchObject([{ interrupted: true }]);
  updates.fail("updop_other", "cancelled", at);
  expect(() =>
    updates.start(id, 2, { ...request, id: "updop_retry", pin }, at),
  ).toThrow(/paused/);
  expect(updates.target(id)).toMatchObject({ revision: 2, enabled: 1 });
});

function officialCandidate() {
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
  return { row, source, record, file, request };
}

it("rejects a purported official success bound only to its file plan", () => {
  const { db, updates } = fixture();
  const target = updates.create("alice", "official-pack", "sample");
  updates.configure(target, 0, policy);
  const { row, record, file, request } = officialCandidate();
  const { id, pin } = request;
  db.fonts.reserve(row, record);
  db.fonts.finish(row.id, "ready");
  updates.start(target, 1, { ...request, files: [file] }, at);
  // Even a matching digest over the registrations cannot replace the proof.
  const digest = sha256Hex(
    JSON.stringify([
      id,
      target,
      JSON.stringify(pin),
      [db.fonts.rights("alice", row.id).record],
    ]),
  );
  db.raw
    .prepare("INSERT INTO font_update_registrations VALUES (?,0,?)")
    .run(id, row.id);
  db.raw
    .prepare(
      "UPDATE font_update_operations SET status='succeeded',finished_at=?,role='active',registrations_sha256=? WHERE id=?",
    )
    .run(at, digest, id);
  expect(() => fontBackupRows(db.raw)).toThrow(/font update/);
  expect(db.raw.prepare("SELECT * FROM font_pack_evidence").all()).toEqual([]);
});

it("requires the exact ordered official file plan even for identical bytes", async () => {
  const { db, updates } = fixture();
  db.raw.exec("UPDATE fontsource_continuity SET paused=1");
  const target = updates.create("alice", "official-pack", "sample");
  updates.configure(target, 0, policy);
  const { row, source, record, file, request } = officialCandidate();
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
  const files = [file, boldFile];
  const bytes = new Map(
    [
      "output",
      "bold",
      row.licenseText,
      "Notice",
      "Declaration for " + row.id,
    ].map((text) => [blob(text).sha256, Buffer.from(text)]),
  );
  const identity = { id: "sample", version: "1.0.0" };
  const built = assembleOfficialFontPack(
    { ...reviewed, pack: identity, files },
    created,
    bytes,
  );
  bytes.set(sha256Hex(built.inventory), built.inventory);
  const proof = release(built.manifest, {}, identity);
  const { evidence } = await preparePackEvidence(
    {
      pins: [proof.pin],
      packs: new Map([["sample", proof.detached]]),
      runtimeDigest: runtime,
      verify: verifyFixture,
    },
    (hash) => defined(bytes.get(hash)),
    () => {},
  );
  updates.start(target, 1, { ...request, pin: built.subject, files });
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
  expect(() => updates.stage(request.id, [regular, heavier])).toThrow();
  for (const inputs of [[wrong, heavier], [heavier, regular], [regular]])
    expect(() => updates.stage(request.id, inputs, evidence)).toThrow();
  expect(db.raw.prepare("SELECT id FROM font_versions").all()).toEqual([]);
  updates.stage(request.id, [regular, heavier], evidence);
  expect(fontBackupRows(db.raw)).toEqual([]);
  db.raw
    .exec(`CREATE TEMP TRIGGER interrupt_stage AFTER UPDATE OF stage_prepared ON font_update_operations
    WHEN NEW.stage_prepared=1 BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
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

it.each(["preparing", "prepared", "handoff"])(
  "enforces the original expiry while %s without exposing or collecting the registration",
  async (point) => {
    const { db, root, configure, target, updates } = setup();
    configure();
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(Date.parse(at));
    const item = candidate();
    const { request, row, contents } = item;
    const { id } = request;
    updates.start(target, 1, request);
    updates.stage(id, [item]);
    const charge = db.jobs.storageUsageForUser("alice");
    expect(charge).toBeGreaterThan(row.charge);
    expect(db.fonts.pendingBytes()).toBe(charge);
    const upload = registration("2");
    db.fonts.reserve(upload);
    const until = Date.parse(at) + 600_000;
    vi.setSystemTime(until - 1);
    db.fonts.requireStaging(row.id);
    if (point !== "preparing") {
      mkdirSync(join(root, "fonts"));
      for (const text of contents)
        writeFileSync(join(root, "fonts", blob(text).sha256), text);
      updates.finishStage(id, [row.id]);
      expect(db.fonts.pendingBytes()).toBe(upload.charge);
      expect(() => updates.finishStage(id, [row.id])).toThrow();
    }
    const adapter = fontUpdateWorker();
    const load = vi.spyOn(adapter, "loadAndVerify");
    if (point !== "handoff") vi.setSystemTime(until);
    await expect(
      updates.switchSelection(
        root,
        { id, revision: 2, action: "activate", expectedActive: null },
        {
          ...adapter,
          recheckHandoff: () => {
            vi.setSystemTime(until);
            return Promise.resolve();
          },
        },
      ),
    ).rejects.toThrow();
    expect(load).toHaveBeenCalledTimes(point === "handoff" ? 1 : 0);
    expect(() => db.fonts.requireStaging(row.id)).toThrow(/expired/);
    // The old collector can still take an ordinary upload with the same
    // bytes and real expiry, even with a limit of one.
    const expired = "(state='deleting' OR (state='staging' AND expires_at<=?))";
    const now = new Date().toISOString();
    expect(
      db.raw
        .prepare(
          `SELECT id FROM font_versions WHERE ${expired} ORDER BY created_at LIMIT 1`,
        )
        .get(now),
    ).toEqual({ id: upload.id });
    const remove = db.raw.prepare(
      `DELETE FROM font_versions WHERE id=? AND sha256=? AND ${expired}`,
    );
    expect(remove.run(row.id, row.sha256, now).changes).toBe(0);
    expect(remove.run(upload.id, upload.sha256, now).changes).toBe(1);
    if (point === "preparing")
      expect(() => updates.finishStage(id, [row.id])).toThrow(/expired/);
    expect(fontBackupRows(db.raw)).toHaveLength(
      point === "preparing" ? 0 : contents.length,
    );
    expect(db.jobs.storageUsageForUser("alice")).toBe(charge);
    expect(db.fonts.list("alice")).toEqual([]);
    expect(updates.history(target)[0]?.role).toBe("staged");
    updates.fail(id, "interrupted");
    expect(fontBackupRows(db.raw)).toEqual([]);
    expect(db.fonts.pendingBytes()).toBe(0);
  },
);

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
    "DROP TRIGGER retain_font_update_registration; UPDATE font_versions SET state='deleting',expires_at=NULL",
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
  "PRAGMA ignore_check_constraints=ON; UPDATE font_update_operations SET stage_prepared=2",
  "PRAGMA ignore_check_constraints=ON; UPDATE font_update_operations SET cancellation_reason='storage_changed'",
  "UPDATE font_update_operations SET stage_expires_at=printf('%024d',0)",
  "UPDATE font_update_targets SET item_id='another'",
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

it.each([
  "DROP INDEX idx_font_update_running",
  "DROP INDEX idx_font_update_slot",
  "DROP INDEX idx_font_update_version",
  "DROP TRIGGER immutable_font_update_request",
  "DROP TRIGGER retain_font_update_registration",
  "DROP TRIGGER guard_font_update_publication",
  "DROP VIEW font_update_staging",
  "DROP TRIGGER guard_font_update_publication; DROP VIEW font_update_staging",
  "ALTER TABLE font_update_operations RENAME COLUMN stage_prepared TO missing_flag",
  "ALTER TABLE font_update_operations RENAME COLUMN stage_expires_at TO missing_deadline",
  "ALTER TABLE font_update_operations RENAME COLUMN directory_id TO missing_directory",
  "ALTER TABLE font_update_operations RENAME COLUMN cancellation_reason TO missing_reason",
])(
  "rejects an incomplete update schema even with no operations (%s)",
  (damage) => {
    const { db } = fixture();
    db.raw.exec(damage);
    expect(() => fontBackupRows(db.raw)).toThrow(
      /Incomplete font backup schema/,
    );
  },
);

it("distinguishes an older snapshot from loss of all the update tables", () => {
  const { db } = fixture(releasedVersion);
  expect(fontBackupRows(db.raw)).toEqual([]);
  db.migrate();
  db.raw.exec(
    "DROP TABLE font_update_registrations; DROP TABLE font_update_operations; DROP TABLE font_update_targets",
  );
  expect(() => fontBackupRows(db.raw)).toThrow(/schema/);
});

it("reports an automatic failure through staging until a verified switch succeeds", async () => {
  const { db, root, updates, target, stage } = setup();
  updates.configure(target, 0, { ...policy, normal: true });
  const request = {
    ...candidate().request,
    type: "automatic-apply",
    id: "updop_failed",
  } as const;
  updates.start(target, 1, request, at);
  expect(fontOperationEvidence(db)).toEqual([]);
  updates.fail(request.id, "interrupted", at);
  const failure = {
    cause: "font_auto_update_failed",
    target,
    revision: 2,
    result: "failed",
  };
  expect(fontOperationEvidence(db)).toEqual([failure]);
  const retry = stage("2");
  expect(fontOperationEvidence(db)).toEqual([failure]);
  await updates.switchSelection(
    root,
    {
      id: retry.request.id,
      expectedActive: null,
      revision: 3,
      action: "activate",
    },
    fontUpdateWorker(),
  );
  expect(fontOperationEvidence(db)).toEqual([
    { ...failure, revision: 3, result: "succeeded" },
  ]);
});
