import {
  fontDiagnosisEvidence,
  fontOperationEvidence,
} from "../apps/admin-api/src/services/font-notifications.js";
import { Notifications } from "../apps/admin-api/src/services/notifications.js";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  FontUpdates,
  RendererDatabase,
  pinnedFontIds,
  revisionFontIds,
} from "@latex-renderer/database";
import { inspectionFrame } from "@latex-renderer/database/font-handoff";
import {
  reviewedFontRecordSchema,
  type FontSource,
} from "../packages/contracts/src/font-supply.js";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import { protectBackupFiles } from "../deploy/scripts/backup-source-protection.mjs";
import { localFontCatalogue } from "../packages/renderer-core/src/font-catalogue.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import type { FontRepair } from "../packages/renderer-core/src/font-repair.js";
import { defined } from "./helpers/assert-defined.js";
import {
  blob,
  fontUpdateWorker,
  registration,
  unpackedRegistration,
} from "./helpers/font-evidence.js";

function fixture(
  provider: FontSource["source"] = "fontsource",
  collection = false,
) {
  const root = mkdtempSync(join(tmpdir(), "font-repair-"));
  const database = join(root, "test.db");
  const db = new RendererDatabase(database);
  db.migrate();
  const other = new RendererDatabase(database);
  const controller = new AbortController();
  onTestFinished(() => {
    controller.abort();
    other.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.users.insertInvitation({
    id: "alice",
    role: "admin",
    displayName: "Alice",
    createdBy: "test",
    timestamp: "date",
  });
  const store = new RendererFontStore(db, root, 2 ** 24, 0);
  mkdirSync(join(root, "fonts"));
  writeFileSync(join(root, "snapshot.lock"), "");
  const work = join(root, ".font-repair");
  const file = (text: string) => join(root, "fonts", blob(text).sha256);
  const output = file("output");
  const { row, record, contents } = unpackedRegistration();
  if (collection) {
    row.filename = "Test.ttc";
    record.originalFilename = "Test.OTC";
  }
  const woff = provider === "fontsource";
  const archive = provider === "debian-main" || provider === "github-releases";
  const artifact = archive ? "remote archive" : woff ? "woff bytes" : "output";
  const source: FontSource = {
    source: provider,
    itemId: "sample",
    version:
      provider === "google-fonts" ? "a".repeat(40) : woff ? "1.2.3" : "v1",
    artifact: blob(artifact),
  };
  record.origin = provider;
  record.source = source;
  if (!woff) {
    record.original = record.output;
    record.unpack = null;
  }
  const reserve = (digit: string) => {
    const id = "font_" + digit.repeat(32);
    db.fonts.reserve(
      { ...row, origin: provider, id },
      { ...record, fontId: id },
    );
    db.fonts.finish(id, "ready");
    return id;
  };
  reserve("1");
  for (const text of contents)
    if (woff || !["woff bytes", "{}"].includes(text))
      writeFileSync(file(text), text);
  const paths = {
    "google-fonts": "ofl/test/Test.ttf",
    "github-releases": "foundry/test/releases/download/v1/font.zip",
    "debian-main": "f/fonts-test/test.deb",
    fontsource: "@fontsource/test@1.2.3/files/test-latin-400-normal.woff2",
  };
  const review = reviewedFontRecordSchema.parse({
    path: paths[provider],
    member: archive ? (collection ? "fonts/Test.OTC" : "fonts/Test.ttf") : null,
    releaseAssetPath:
      provider === "github-releases"
        ? "github-production-release-asset/123/ab-cd"
        : null,
    chargedBytes: 4096,
    output: record.output,
    entry: {
      filename: woff ? "Test.woff2" : (record.originalFilename ?? row.filename),
      version: row.version,
      source,
      original: record.original,
      license: record.license,
      engines: ["lualatex", "xelatex"],
      faces: [
        {
          index: 0,
          family: "Test",
          style: "Regular",
          postScriptName: "Test-Regular",
          weight: 400,
        },
      ],
    },
  });
  const view = () =>
    localFontCatalogue({
      records: [review],
      complete: true,
      enabledSources: [provider],
    })(() => "acquire");
  const transfer = {
    bytes: Buffer.from(artifact),
    entry: review.entry,
    member: review.member,
    output: review.output,
  };
  const acquire = vi.fn<FontRepair["catalogue"]["acquire"]>(() =>
    Promise.resolve({ ...transfer, bytes: Buffer.from(transfer.bytes) }),
  );
  const adapter = fontUpdateWorker();
  const lease = defined(adapter.current());
  const result = {
    original: Buffer.from(woff ? "woff bytes" : "output"),
    output: Buffer.from("output"),
    unpack: record.unpack,
    frame: Buffer.from(
      inspectionFrame(
        collection ? "ttc" : "ttf",
        record.output,
        JSON.parse(row.faces) as unknown[],
      ),
    ),
  };
  const inspect = vi.fn<FontRepair["worker"]["inspect"]>(() =>
    Promise.resolve(result),
  );
  const generate = vi.fn<FontRepair["worker"]["generateAndLoad"]>(
    ({ fonts, runtimeDigest, engine, inputSha256 }) => {
      expect(defined(fonts[0]).bytes.toString()).toBe("output");
      return Promise.resolve({
        runtimeDigest,
        engine,
        inputSha256,
        cache: blob("cache"),
        bytes: Buffer.from("cache"),
        loaded: [{ sha256: row.sha256, faceIndex: 0 }],
      });
    },
  );
  const load = vi.fn<FontRepair["worker"]["loadAndVerify"]>((...args) =>
    adapter.loadAndVerify(...args),
  );
  const claimed = new Set<string>();
  const request: FontRepair = {
    operationId: "updop_first",
    claim(id) {
      if (claimed.has(id)) return false;
      claimed.add(id);
      return true;
    },
    fontId: row.id,
    coordination: root,
    signal: controller.signal,
    recipeSha256: blob("recipe").sha256,
    authorizationRevision: () => 3,
    catalogue: { ...view(), acquire },
    worker: {
      ...adapter,
      lease: () => lease,
      inspect,
      generateAndLoad: generate,
      loadAndVerify: load,
    },
  };
  const run = (plan?: string) => store.diagnose("alice", plan, request);
  const plan = async () => defined((await run()).plan);
  const evidence = () =>
    readdirSync(work)
      .sort()
      .map((name) => readFileSync(join(work, name), "utf8"));
  const audits = () =>
    db.raw
      .prepare(
        "SELECT target_id FROM audit_logs WHERE action='font.repair' ORDER BY target_id",
      )
      .all();
  return {
    root,
    db,
    other,
    store,
    file,
    work,
    output,
    source,
    row,
    record,
    review,
    reserve,
    view,
    request,
    controller,
    transfer,
    acquire,
    inspect,
    result,
    generate,
    load,
    lease,
    run,
    plan,
    evidence,
    audits,
  };
}

it.each([
  "google-fonts",
  "debian-main",
  "github-releases",
  "fontsource",
] as const)(
  "uses only the exact %s pin and requires fresh cache and registration loads",
  async (provider) => {
    const f = fixture(provider);
    const before = fontBackupRows(f.db.raw);
    writeFileSync(f.output, "broken");
    const ordinary = await f.store.diagnose("alice");
    expect(ordinary.findings).toEqual([{ kind: "damaged", id: f.row.id }]);
    expect(
      (await f.store.diagnose("alice", defined(ordinary.plan))).repaired,
    ).toEqual([]);
    const plan = await f.plan();
    expect(plan).not.toBe(ordinary.plan);
    expect(f.acquire).not.toHaveBeenCalled();
    expect(existsSync(f.work)).toBe(false);
    await expect(f.run(defined(ordinary.plan))).rejects.toThrow();
    expect((await f.run(plan)).repaired).toEqual([f.row.id]);
    expect(f.acquire).toHaveBeenCalledWith(f.source, expect.any(AbortSignal));
    expect(f.acquire).toHaveBeenCalledTimes(1);
    expect(f.inspect).toHaveBeenCalledTimes(1);
    expect(f.generate).toHaveBeenCalledTimes(1);
    expect(f.load).toHaveBeenCalledTimes(1);
    expect(f.evidence()).toEqual(["broken"]);
    expect(readFileSync(f.output, "utf8")).toBe("output");
    expect(fontBackupRows(f.other.raw)).toEqual(before);
    expect((await f.run()).plan).toBeNull();
    await expect(f.run(plan)).rejects.toThrow();
    expect(f.audits()).toEqual([{ target_id: f.row.id }]);
    expect(f.acquire).toHaveBeenCalledTimes(1);
  },
);

function recheckRequest(f: ReturnType<typeof fixture>) {
  return {
    fontId: f.row.id,
    expiresAt: Date.now() + 60_000,
    signal: f.controller.signal,
    authorizationRevision: (): number | undefined => 3,
  };
}

const damage = "font_original_damaged";
const viewer = {
  type: "user",
  role: "owner",
  id: "owner",
  userId: "owner",
} as const;

it("closes only the fully rechecked registration even with shared bytes", async () => {
  const f = fixture();
  const store = new Notifications(f.db);
  const request = recheckRequest(f);
  const target = request.fontId;
  const other = f.reserve("2");
  const at = "2020-01-01T00:00:00.000Z";
  store.observe(store.beginPoll(), {
    fonts: [
      { cause: damage, target: other, result: "missing", at },
      { cause: "font_compatibility_changed", target, result: "changed", at },
      { cause: "font_auto_repair_failed", target, result: "failed", at },
    ],
  });
  const original = store.list(viewer);
  const check = () => store.recheckFont(f.root, "alice", request);
  const clock = vi.spyOn(Date, "now");
  onTestFinished(() => {
    clock.mockRestore();
  });
  let time = request.expiresAt - 60_000;
  clock.mockImplementation(() => ++time);
  unlinkSync(f.file("woff bytes"));
  expect((await check()).findings).toEqual([{ id: target, kind: "missing" }]);
  const id = defined(store.open(damage)).id;
  store.markSeen(viewer, id);
  writeFileSync(f.file("woff bytes"), "woff bytes");
  for (const text of [
    "output",
    "{}",
    "Notice",
    "Terms",
    f.row.licenseText,
    "Declaration for " + target,
  ]) {
    writeFileSync(f.file(text), "x".repeat(text.length));
    expect((await check()).findings).toEqual([{ id: target, kind: "damaged" }]);
    const incident = defined(store.open(damage));
    expect(incident.id).toBe(id);
    expect(incident.seenAt).toEqual(expect.any(String));
    writeFileSync(f.file(text), text);
  }
  expect((await check()).findings).toEqual([]);
  expect(new Notifications(f.other).list(viewer)).toEqual(original);
  expect(store.get(viewer, id).closedAt).toEqual(expect.any(String));
  expect(f.db.settings.get("admin_notifications")?.value_json).not.toMatch(
    /font_[12]{32}|Alice|alice|Test\.ttf|Notice/,
  );
  expect(f.audits()).toEqual([]);
  expect(f.acquire).not.toHaveBeenCalled();
});

it("requires exact manual restoration and ignores inventory and cleanup", async () => {
  const f = fixture();
  const row = { ...registration("3"), ...blob("manual") };
  f.db.fonts.reserve(row);
  f.db.fonts.finish(row.id, "ready");
  const store = new Notifications(f.db);
  const request = { ...recheckRequest(f), fontId: row.id };
  const check = () => store.recheckFont(f.root, "alice", request);
  expect(await check()).toMatchObject({
    guidance: "restore_same_bytes_from_backup",
    plan: null,
  });
  const incident = store.open(damage);
  expect(incident).toBeDefined();
  writeFileSync(f.file("manual"), "manual");
  f.db.fonts.reserve(registration("4"));
  f.db.raw.exec(
    "UPDATE font_versions SET expires_at='2000' WHERE state='staging'",
  );
  const dry = await f.store.diagnose("alice");
  const cleanup = await f.store.diagnose("alice", defined(dry.plan));
  expect(cleanup.repaired).toEqual([registration("4").id]);
  store.observe(store.beginPoll(), {
    fonts: [
      ...fontOperationEvidence(f.db),
      ...fontDiagnosisEvidence(cleanup, new Date().toISOString()),
    ],
  });
  expect(store.open(damage)).toEqual(incident);
  await check();
  expect(store.hasOpen(damage)).toBe(false);
  expect(f.acquire).not.toHaveBeenCalled();
});

it.each([
  "expired",
  "deadline",
  "revision",
  "revoked",
  "cancel",
  "target",
  "file",
  "scope",
  "owner",
  "late",
  "stale",
  "partial",
  "roles",
  "concurrent",
] as const)("preserves damage on %s recheck", async (mode) => {
  const f = fixture();
  const store = new Notifications(f.db);
  const request = recheckRequest(f);
  const at =
    mode === "stale" ? "2099-01-01T00:00:00.000Z" : "2020-01-01T00:00:00.000Z";
  const finding = {
    cause: damage,
    target: request.fontId,
    result: "missing",
    at,
  } as const;
  store.observe(store.beginPoll(), { fonts: [finding] });
  const before = store.open(damage);
  if (mode === "expired") request.expiresAt = Date.now();
  if (mode === "roles") {
    f.db.raw.exec(`DROP VIEW font_storage_blobs;
        CREATE VIEW font_storage_blobs AS SELECT * FROM font_registration_blobs WHERE role='output'`);
  }
  if (mode === "partial") {
    unlinkSync(f.file("Notice"));
    symlinkSync(f.output, f.file("Notice"));
  }
  if (mode === "owner") {
    f.db.users.insertInvitation({
      id: "bob",
      role: "admin",
      displayName: "Bob",
      createdBy: "test",
      timestamp: "date",
    });
    f.db.raw.exec("UPDATE font_versions SET scope='shared'");
  }
  let calls = 0;
  request.authorizationRevision = () => {
    calls++;
    if (calls === 1 && mode === "concurrent") {
      queueMicrotask(() => {
        const other = new Notifications(f.other);
        other.observe(other.beginPoll(), {
          fonts: [{ ...finding, at: "2021-01-01T00:00:00.000Z" }],
        });
      });
    }
    if (calls === 2) {
      if (mode === "revision") return 4;
      if (mode === "deadline") {
        const clock = vi.spyOn(Date, "now").mockReturnValue(request.expiresAt);
        onTestFinished(() => {
          clock.mockRestore();
        });
      }
      if (mode === "revoked") return undefined;
      if (mode === "cancel") f.controller.abort();
      if (mode === "target") request.fontId = registration("2").id;
      if (mode === "file") writeFileSync(f.output, "broken");
      if (mode === "scope")
        f.db.raw.exec("UPDATE font_versions SET scope='shared'");
    }
    if (calls === 3 && mode === "late") f.controller.abort();
    return 3;
  };
  await expect(
    store.recheckFont(f.root, mode === "owner" ? "bob" : "alice", request),
  ).rejects.toThrow();
  expect(store.open(damage)).toEqual(before);
  expect(f.acquire).not.toHaveBeenCalled();
});

it("checks original loss even with a good output and preserves that inode", async () => {
  const f = fixture();
  const inode = statSync(f.output).ino;
  unlinkSync(f.file("woff bytes"));
  const dry = await f.run();
  expect(dry.findings).toEqual([{ kind: "missing", id: f.row.id }]);
  const store = new Notifications(f.db);
  const at = "2020-01-01T00:00:00.000Z";
  store.observe(store.beginPoll(), {
    fonts: [
      ...fontDiagnosisEvidence(dry, at),
      {
        cause: "font_auto_repair_failed",
        target: f.row.id,
        at,
        result: "failed",
      },
    ],
  });
  expect(store.hasOpen("font_auto_repair_failed")).toBe(true);
  expect(store.hasOpen("font_original_damaged")).toBe(true);
  expect(fontDiagnosisEvidence({ findings: [] }, at)).toEqual([]);
  expect(fontDiagnosisEvidence({}, at)).toEqual([]);
  const firstIncident = defined(store.open(damage)).id;
  const repaired = await f.run(defined(dry.plan));
  expect(fontDiagnosisEvidence(repaired, at)).toEqual(
    fontDiagnosisEvidence(dry, at),
  );
  store.observe(store.beginPoll(), { fonts: fontOperationEvidence(f.db) });
  expect(store.hasOpen("font_auto_repair_failed")).toBe(false);
  expect(store.hasOpen("font_original_damaged")).toBe(true);
  await store.recheckFont(f.root, "alice", recheckRequest(f));
  store.observe(store.beginPoll(), { fonts: fontDiagnosisEvidence(dry, at) });
  expect(store.hasOpen("font_original_damaged")).toBe(false);
  // The audit survives. Replaying it must not clear a later diagnosis.
  store.observe(store.beginPoll(), {
    fonts: fontDiagnosisEvidence(dry, "2099-01-01T00:00:00.000Z"),
  });
  store.observe(store.beginPoll(), { fonts: fontOperationEvidence(f.db) });
  expect(store.hasOpen("font_original_damaged")).toBe(true);
  expect(defined(store.open(damage)).id).not.toBe(firstIncident);
  expect(statSync(f.output).ino).toBe(inode);
  expect(readFileSync(f.file("woff bytes"), "utf8")).toBe("woff bytes");
  expect(f.evidence()).toEqual([]);
});

it("blocks hidden candidates and invalidates confirmation on an active target policy change", async () => {
  const f = fixture();
  const updates = new FontUpdates(f.db.raw);
  const target = updates.create("alice", f.source.source, f.source.itemId);
  const policy = { enabled: true, normal: false, security: false, pin: null };
  updates.configure(target, 0, policy);
  const id = "updop_update";
  updates.start(target, 1, {
    id,
    type: "apply",
    priority: "normal",
    pin: f.source,
  });
  const fontId = registration("2").id;
  updates.stage(id, [
    {
      row: { ...f.row, origin: f.source.source, id: fontId },
      record: { ...f.record, fontId },
    },
  ]);
  updates.finishStage(id, [fontId]);
  f.request.fontId = fontId;
  await expect(f.run()).rejects.toThrow();
  await updates.switchSelection(
    f.root,
    { id, action: "activate", expectedActive: null, revision: 2 },
    fontUpdateWorker(),
  );
  unlinkSync(f.output);
  const plan = await f.plan();
  updates.configure(target, updates.target(target).revision, {
    ...policy,
    enabled: false,
  });
  await expect(f.run(plan)).rejects.toThrow();
  expect(f.acquire).not.toHaveBeenCalled();
  expect(updates.history(target)[0]?.role).toBe("active");
});

it.each(["owner", "review", "manual", "limit"] as const)(
  "blocks a shared digest conflict on %s",
  async (conflict) => {
    const f = fixture();
    if (conflict === "manual") {
      const row = registration("2");
      f.db.fonts.reserve(row);
      f.db.fonts.finish(row.id, "ready");
    } else if (conflict === "limit") {
      for (let i = 2; i <= 17; i++) {
        const id = "font_" + i.toString(16).padStart(32, "0");
        f.db.fonts.reserve(
          { ...f.row, id, origin: f.source.source },
          { ...f.record, fontId: id },
        );
        f.db.fonts.finish(id, "ready");
      }
    } else {
      const userId = conflict === "owner" ? "other" : "alice";
      if (conflict === "owner")
        f.db.users.insertInvitation({
          id: userId,
          role: "admin",
          displayName: "Other",
          createdBy: "test",
          timestamp: "date",
        });
      const id = registration("2").id;
      const record = structuredClone(f.record);
      if (conflict === "review") record.license.rights.privateUse = "deny";
      f.db.fonts.reserve(
        { ...f.row, id, userId, origin: f.source.source },
        { ...record, fontId: id, ownerUserId: userId },
      );
      f.db.fonts.finish(id, "ready");
    }
    writeFileSync(f.output, "corrupt");
    await expect(f.run()).rejects.toThrow();
    expect(f.acquire).not.toHaveBeenCalled();
    expect(readFileSync(f.output, "utf8")).toBe("corrupt");
  },
);

it("keeps evidence through unavailable retrieval, restart, a partial write and another corruption", async () => {
  const f = fixture();
  writeFileSync(f.output, "first");
  const stale = await f.plan();
  f.acquire.mockRejectedValueOnce(new Error("offline"));
  await expect(f.run(stale)).rejects.toThrow(/offline/);
  expect(f.evidence()).toEqual(["first"]);
  expect(existsSync(f.output)).toBe(false);
  await expect(f.run(stale)).rejects.toThrow();
  f.request.operationId = "updop_retry";
  writeFileSync(join(f.work, "pending-" + f.row.sha256), "partial");
  const restarted = new RendererFontStore(f.other, f.root, 2 ** 24, 0);
  await restarted.diagnose("alice", await f.plan(), f.request);
  writeFileSync(f.output, "second");
  f.request.operationId = "updop_next";
  await f.run(await f.plan());
  expect(f.evidence().sort()).toEqual(["first", "second"]);
  expect(f.audits()).toHaveLength(2);
});

it("consumes a missing-file attempt even when no source bytes arrive", async () => {
  const f = fixture();
  unlinkSync(f.output);
  const plan = await f.plan();
  f.acquire.mockRejectedValueOnce(new Error("offline"));
  await expect(f.run(plan)).rejects.toThrow(/offline/);
  await expect(f.run(plan)).rejects.toThrow();
  expect(f.acquire).toHaveBeenCalledTimes(1);
  f.request.operationId = "updop_retry";
  await expect(f.run(plan)).rejects.toThrow();
  await f.run(await f.plan());
  expect(f.acquire).toHaveBeenCalledTimes(2);
});

it("refuses cancellation and insufficient space before touching damaged bytes", async () => {
  const f = fixture();
  writeFileSync(f.output, "broken");
  const plan = await f.plan();
  const full = new RendererFontStore(
    f.db,
    f.root,
    2 ** 24,
    Number.MAX_SAFE_INTEGER,
  );
  await expect(full.diagnose("alice", plan, f.request)).rejects.toMatchObject({
    code: "STORAGE_PRESSURE",
  });
  f.controller.abort();
  await expect(f.run(plan)).rejects.toThrow();
  expect(f.acquire).not.toHaveBeenCalled();
  expect(readFileSync(f.output, "utf8")).toBe("broken");
  expect(existsSync(f.work)).toBe(false);
});

it("requires a fresh cache challenge on retry even with the same lease and recipe", async () => {
  const f = fixture();
  unlinkSync(f.output);
  f.load.mockRejectedValueOnce(new Error("interrupted"));
  await expect(f.run(await f.plan())).rejects.toThrow(/interrupted/);
  const [input, signal] = defined(f.generate.mock.calls[0]);
  f.request.operationId = "updop_retry";
  f.request.worker.generateAndLoad = () => f.generate(input, signal);
  await expect(f.run(await f.plan())).rejects.toThrow(/cache/);
  expect(existsSync(f.output)).toBe(false);
  expect(f.load).toHaveBeenCalledTimes(1);
});

it("recovers only the matching private publication link after interruption", async () => {
  const f = fixture();
  mkdirSync(f.work, { mode: 0o700 });
  const pending = join(f.work, "pending-" + f.row.sha256);
  linkSync(f.output, pending);
  const inode = statSync(f.output).ino;
  await f.run(await f.plan());
  expect(statSync(f.output).nlink).toBe(1);
  expect(statSync(f.output).ino).toBe(inode);
  expect(readFileSync(f.output, "utf8")).toBe("output");
  expect(f.evidence()).toEqual([]);
  linkSync(f.output, join(f.root, "unrelated"));
  await expect(f.run()).rejects.toThrow();
  expect(statSync(f.output).nlink).toBe(2);
});

it.each([
  ["same-size corruption", "broken"],
  ["truncation", "out"],
] as const)(
  "preserves both interrupted publication names on %s",
  async (_, contents) => {
    const f = fixture();
    mkdirSync(f.work, { mode: 0o700 });
    const pending = join(f.work, "pending-" + f.row.sha256);
    linkSync(f.output, pending);
    const inode = statSync(f.output).ino;
    const plan = await f.plan();
    writeFileSync(pending, contents);

    await expect(f.run()).rejects.toMatchObject({ code: "FONT_CONFLICT" });
    await expect(f.run(plan)).rejects.toMatchObject({ code: "FONT_CONFLICT" });
    for (const path of [f.output, pending]) {
      expect(statSync(path)).toMatchObject({ ino: inode, nlink: 2 });
      expect(readFileSync(path, "utf8")).toBe(contents);
    }
    expect(f.acquire).not.toHaveBeenCalled();
    expect(f.audits()).toEqual([]);
  },
);

it("keeps both links if their verified contents change during the Worker load", async () => {
  const f = fixture();
  mkdirSync(f.work, { mode: 0o700 });
  const pending = join(f.work, "pending-" + f.row.sha256);
  linkSync(f.output, pending);
  f.request.worker.loadAndVerify = (...args) => {
    writeFileSync(f.output, "out");
    return f.load(...args);
  };
  await expect(f.run(await f.plan())).rejects.toMatchObject({
    code: "FONT_CONFLICT",
  });
  expect(f.load).toHaveBeenCalledTimes(1);
  expect(statSync(f.output).nlink).toBe(2);
  expect(readFileSync(pending, "utf8")).toBe("out");
  expect(f.audits()).toEqual([]);
});

it.each([
  "artifact",
  "original",
  "output",
  "frame",
  "tool",
  "member",
  "cache",
  "load",
] as const)(
  "refuses a mismatched %s without publishing any replacement",
  async (mismatch) => {
    const f = fixture();
    unlinkSync(f.output);
    writeFileSync(f.file("woff bytes"), "damaged");
    const plan = await f.plan();
    if (mismatch === "artifact") f.transfer.bytes = Buffer.from("woff byte!");
    if (mismatch === "original") f.result.original = Buffer.from("woff byte!");
    if (mismatch === "output") f.result.output = Buffer.from("outpu!");
    if (mismatch === "frame") f.result.frame = Buffer.from("{}");
    if (mismatch === "tool") defined(f.result.unpack).tool.version = "4";
    if (mismatch === "member") f.transfer.member = "other";
    if (mismatch === "cache")
      f.request.worker.generateAndLoad = async (...args) => ({
        ...(await f.generate(...args)),
        bytes: Buffer.from("other"),
      });
    if (mismatch === "load")
      f.request.worker.loadAndVerify = async (...args) => ({
        ...(await f.load(...args)),
        nonce: "replay",
      });
    await expect(f.run(plan)).rejects.toThrow();
    expect(f.audits()).toEqual([]);
    expect(existsSync(f.output)).toBe(false);
    expect(existsSync(f.file("woff bytes"))).toBe(false);
    expect(f.evidence()).toEqual(["damaged"]);
  },
);

it("gives only same-byte backup guidance for lost manual originals and supporting evidence", async () => {
  const f = fixture();
  const legacy = { ...registration("3"), ...blob("manual") };
  f.db.fonts.reserve(legacy);
  f.db.fonts.finish(legacy.id, "ready");
  f.request.fontId = legacy.id;
  const guidance = {
    plan: null,
    guidance: "restore_same_bytes_from_backup",
    repaired: [],
  };
  expect(await f.run()).toMatchObject(guidance);
  await expect(f.run("a".repeat(64))).rejects.toThrow();
  f.request.fontId = f.row.id;
  unlinkSync(f.file("Notice"));
  expect(await f.run()).toMatchObject(guidance);
  rmSync(join(f.root, "fonts"), { recursive: true });
  f.request.fontId = legacy.id;
  expect(await f.run()).toMatchObject(guidance);
  expect(existsSync(join(f.root, "fonts"))).toBe(false);
  expect(f.acquire).not.toHaveBeenCalled();
  expect(existsSync(f.work)).toBe(false);
});

it("rechecks active backup leases on any role before quarantine and before publication", async () => {
  const f = fixture();
  const lease = () =>
    protectBackupFiles(
      f.root,
      () => [blob("Notice")],
      (files) => files.map(({ sha256 }) => "font_" + sha256),
    );
  writeFileSync(f.output, "corrupt");
  const plan = await f.plan();
  const first = await lease();
  try {
    await expect(f.run(plan)).rejects.toThrow();
    expect(readFileSync(f.output, "utf8")).toBe("corrupt");
    expect(f.acquire).not.toHaveBeenCalled();
  } finally {
    await first.release();
  }
  let later: Awaited<ReturnType<typeof lease>> | undefined;
  f.request.worker.loadAndVerify = async (...args) => {
    later = await lease();
    return f.load(...args);
  };
  try {
    await expect(f.run(plan)).rejects.toThrow();
    expect(later).toBeDefined();
    expect(existsSync(f.output)).toBe(false);
    expect(f.evidence()).toEqual(["corrupt"]);
  } finally {
    await later?.release();
  }
});

it("checks ownership, review, policy, generation, and lease again before use", async () => {
  const f = fixture();
  writeFileSync(f.output, "corrupt");
  const plan = await f.plan();
  f.request.catalogue = {
    ...localFontCatalogue({ complete: true, records: [f.review] })(
      () => "acquire",
    ),
    acquire: f.acquire,
  };
  await expect(f.run(plan)).rejects.toThrow();
  defined(f.review.entry.license).copyright = "New terms";
  f.request.catalogue = { ...f.view(), acquire: f.acquire };
  await expect(f.run(plan)).rejects.toThrow();
  defined(f.review.entry.license).copyright = "Example";
  f.request.catalogue = { ...f.view(), acquire: f.acquire };
  f.request.authorizationRevision = () => 4;
  await expect(f.run(plan)).rejects.toThrow();
  f.request.authorizationRevision = () => 3;
  f.other.raw.exec("UPDATE users SET security_version=security_version+1");
  await expect(f.run(plan)).rejects.toThrow();
  expect(f.acquire).not.toHaveBeenCalled();
  expect(readFileSync(f.output, "utf8")).toBe("corrupt");
  f.request.worker.loadAndVerify = async (...args) => {
    const loaded = await f.load(...args);
    f.lease.expiresAt = 0;
    return loaded;
  };
  await expect(f.run(await f.plan())).rejects.toThrow();
  expect(f.evidence()).toEqual(["corrupt"]);
  expect(f.audits()).toEqual([]);
});

it("leaves a concurrent good publication untouched and excludes overlapping attempts", async () => {
  const f = fixture();
  unlinkSync(f.output);
  const plan = await f.plan();
  let inode: number | undefined;
  f.request.worker.inspect = async (...args) => {
    await expect(f.run(plan)).rejects.toMatchObject({
      code: "MUTATION_LOCK_BUSY",
    });
    writeFileSync(f.output, "output", { flag: "wx" });
    inode = statSync(f.output).ino;
    return f.inspect(...args);
  };
  await expect(f.run(plan)).rejects.toThrow();
  expect(statSync(f.output).ino).toEqual(inode);
  expect(f.acquire).toHaveBeenCalledTimes(1);
  expect(f.evidence()).toEqual([]);
  expect(f.audits()).toEqual([]);
});

it("rejects a changed corrupt inode, links and an unobservable snapshot guard", async () => {
  const f = fixture();
  writeFileSync(f.output, "broken");
  const plan = await f.plan();
  unlinkSync(f.output);
  writeFileSync(f.output, "damage");
  await expect(f.run(plan)).rejects.toThrow();
  unlinkSync(join(f.root, "snapshot.lock"));
  await expect(f.run(await f.plan())).rejects.toThrow();
  unlinkSync(f.output);
  symlinkSync(f.file("Notice"), f.output);
  await expect(f.run()).rejects.toThrow();
  expect(readFileSync(f.file("Notice"), "utf8")).toBe("Notice");
  expect(f.acquire).not.toHaveBeenCalled();
});

it.each(["cancel", "disable", "reference", "permission", "evidence"] as const)(
  "fails closed on %s during Worker preparation",
  async (action) => {
    const f = fixture();
    writeFileSync(f.output, "corrupt");
    f.request.worker.generateAndLoad = (...args) => {
      if (action === "cancel") f.controller.abort();
      if (action === "disable")
        f.other.raw.exec("UPDATE font_versions SET state='disabled'");
      if (action === "reference") f.other.fonts.reserve(registration("2"));
      if (action === "permission")
        f.request.authorizationRevision = () => undefined;
      if (action === "evidence") writeFileSync(f.file("Terms"), "wrong");
      return f.generate(...args);
    };
    await expect(f.run(await f.plan())).rejects.toThrow();
    expect(f.evidence()).toEqual(["corrupt"]);
    expect(existsSync(f.output)).toBe(false);
    expect(f.audits()).toEqual([]);
  },
);

it("loads every compatible registration separately and keeps the saved pins", async () => {
  const f = fixture();
  const second = f.reserve("2");
  f.db.raw.exec(`
    INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
      VALUES ('account','alice','Test','generic','date','date');
    INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
      VALUES ('key','account','Test','prefix','hash','v1','[]','date','test');
    INSERT INTO projects(id,owner_user_id,display_name,created_at,updated_at)
      VALUES ('project','alice','Document','date','date');
    INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
      VALUES ('source','alice',0,printf('%064d',0),'storage','ready','date','date','expiry');
    INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,source_id,queued_at)
      VALUES ('job','alice','account','key','queued','test',0,printf('%064d',0),'date','date','source','date');
  `);
  f.db.raw.prepare("INSERT INTO job_fonts VALUES ('job',?)").run(second);
  f.db.raw
    .prepare(
      `INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at,font_selection)
    VALUES ('rev','project','source',1,'Document','main.tex','main.tex','date',?)`,
    )
    .run(f.row.id);
  f.db.raw.prepare("INSERT INTO revision_fonts VALUES ('rev',?)").run(f.row.id);
  const before = f.store.list("alice");
  unlinkSync(f.output);
  expect((await f.run(await f.plan())).repaired).toEqual([f.row.id, second]);
  expect(f.acquire).toHaveBeenCalledTimes(1);
  expect(defined(f.load.mock.calls[0])[0].fonts.map((font) => font.id)).toEqual(
    [f.row.id, second],
  );
  expect(f.store.list("alice")).toEqual(before);
  expect(pinnedFontIds(f.other, "job")).toEqual([second]);
  expect(revisionFontIds(f.other, "rev")).toEqual([f.row.id]);
});

it("repairs a collection only under the exact original OTC name and its TeX filename", async () => {
  const f = fixture("github-releases", true);
  writeFileSync(f.output, "broken");
  expect((await f.run(await f.plan())).repaired).toEqual([f.row.id]);
  expect(f.inspect.mock.calls[0]?.[1]).toMatchObject({
    filename: "Test.ttc",
    originalFilename: "Test.OTC",
  });
  expect(f.db.fonts.rights("alice", f.row.id).record?.originalFilename).toBe(
    "Test.OTC",
  );
});
