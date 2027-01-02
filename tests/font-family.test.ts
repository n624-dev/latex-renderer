import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import {
  withFontUpdateOwner,
  reconcileFontUpdate,
  fontFamilyGroups,
  familyItemId,
  familyPin,
  familyDetails,
  FontUpdates,
  validateFontSelection,
  assertDistinctFontFaces,
} from "@latex-renderer/database";
import {
  fontSwitchHeader,
  parseDispatch,
} from "@latex-renderer/database/font-handoff";
import { fontInspectionSchema } from "../packages/contracts/src/font-supply.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { fontContentBudget } from "../packages/renderer-core/src/font-content.js";
import { loadPlan } from "../packages/renderer-core/src/font-load-probe.js";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import { defined } from "./helpers/assert-defined.js";
import { authority } from "./helpers/fontsource.js";
import {
  blob,
  registration,
  fontUpdateWorker,
} from "./helpers/font-evidence.js";
import { projectWriter, saveRevision } from "./fixtures/font-update-project.js";

function family(version: string, count = 4) {
  const bytes = new Map<string, Buffer>();
  const inputs = Array.from({ length: count }, (_, i) => {
    const text = version + "-" + String(i);
    const original = blob(text);
    bytes.set(original.sha256, Buffer.from(text));
    const face = defined(
      fontInspectionSchema.shape.faces.parse(
        JSON.parse(registration().faces),
      )[0],
    );
    const weight = 100 + Math.floor(i / 2) * 10;
    const style = "Weight" + String(weight) + (i % 2 ? "Italic" : "");
    const inspection = fontInspectionSchema.parse({
      original,
      output: original,
      filename: "Test-" + style + ".ttf",
      unpack: null,
      faces: [
        {
          ...face,
          weight,
          style,
          postScriptName: "Test-" + style,
          slant: i % 2 ? "italic" : "upright",
        },
      ],
    });
    return {
      source: {
        source: "github-releases" as const,
        itemId: "file" + String(i),
        version,
        artifact: original,
      },
      inspection,
      version,
      license: null,
    };
  });
  const pin = familyPin(familyItemId("45", "Test"), inputs);
  return {
    pin,
    inputs,
    readBlob: (hash: string) => Buffer.from(defined(bytes.get(hash))),
    check: () => {},
  };
}

it("rejects identical final filenames before pinning distinct styles", () => {
  const { pin, inputs } = family("1", 2);
  const first = defined(inputs[0]).inspection;
  const last = defined(inputs[1]).inspection;
  for (const name of [first.filename, first.filename.toUpperCase()]) {
    last.filename = name;
    expect(() => familyPin(pin.itemId, inputs)).toThrow(
      expect.objectContaining({ code: "FONT_FILENAME_CONFLICT" }),
    );
    expect(() =>
      assertDistinctFontFaces(inputs.map(({ inspection }) => inspection)),
    ).toThrow(/Duplicate font filename/);
  }
});

const fontBudget = 2 ** 24;
// Each queued job inserted by projectWriter reserves the database default.
const jobReservation = 200 * 1024 ** 2;
function setup(quota = fontBudget) {
  const fixture = authority();
  const { db, path } = fixture;
  const root = dirname(path);
  db.users.insertInvitation({
    id: "alice",
    role: "admin",
    displayName: "Alice",
    createdBy: "test",
    timestamp: "date",
  });
  const store = new RendererFontStore(db, root, quota, 0);
  const signal = new AbortController();
  const apply = (
    source: ReturnType<typeof family>,
    previous: { id: string; revision: number } | null = null,
    worker = fontUpdateWorker(),
  ) =>
    store.applyFamily(
      "alice",
      source,
      previous,
      worker,
      signal.signal,
      () => {},
    );
  return { db, fixture, root, signal, apply, store };
}

it("loads every style, pages by family, pins the original generation and rolls back the entire replacement", async () => {
  const { db, apply, store, signal, fixture } = setup(
    fontBudget + 3 * jobReservation,
  );
  const old = await apply(family("v1"));
  const write = projectWriter(db);
  saveRevision(db, old.id);
  write("original", old.id, true);
  expect(db.jobs.storageBreakdownForUser("alice")).toMatchObject({
    outputBytes: 0,
    reservedOutputBytes: jobReservation,
  });
  const before = db.fonts.forJob("original");
  expect(before).toHaveLength(4);
  expect(store.familyPage("alice", "private", undefined, 1)).toMatchObject({
    hasMore: false,
    items: [
      {
        id: old.id,
        name: "Test",
        count: 4,
        variants: [
          { weight: 100, slant: "upright" },
          { weight: 100, slant: "italic" },
          { weight: 110, slant: "upright" },
          { weight: 110, slant: "italic" },
        ],
      },
    ],
  });
  const next = await apply(family("v2", 6), old);
  expect(store.list("alice")).toHaveLength(6);
  expect(() => write("stale", old.id)).toThrow();
  write("saved", old.id, true);
  expect(db.fonts.forJob("saved")).toEqual(before);
  write("current", next.id);
  expect(db.jobs.storageBreakdownForUser("alice").reservedOutputBytes).toBe(
    3 * jobReservation,
  );
  expect(db.fonts.forJob("current")).toHaveLength(6);
  expect(() => store.change("alice", next.id, "delete")).toThrow();
  await store.rollbackFamily(
    "alice",
    next,
    fontUpdateWorker(),
    signal.signal,
    () => {},
  );
  expect(store.list("alice").map((f) => f.version)).toEqual(
    Array(4).fill("v1"),
  );
  expect(db.fonts.forJob("current")).toHaveLength(6);
  fixture.restart();
  expect(fixture.db.fonts.forJob("original")).toEqual(before);
  expect(fontBackupRows(fixture.db.raw)).toHaveLength(10);
});

it("reserves the full charge before creating any blob and refuses missing, reordered or replaced evidence", async () => {
  const { apply, root, db } = setup(1);
  await expect(apply(family("v1"))).rejects.toMatchObject({
    code: "USER_STORAGE_QUOTA",
  });
  expect(readdirSync(join(root, "fonts"))).toEqual([]);
  expect(db.jobs.storageUsageForUser("alice")).toBe(0);
  expect(db.raw.prepare("SELECT * FROM font_versions").all()).toEqual([]);
  const other = setup();
  for (const fault of ["missing", "order", "identity"]) {
    const batch = family("v2");
    if (fault === "missing") batch.inputs.pop();
    if (fault === "order") batch.inputs.reverse();
    if (fault === "identity")
      defined(batch.inputs[1]).source.itemId = "changed";
    await expect(other.apply(batch)).rejects.toThrow();
    expect(other.store.list("alice")).toEqual([]);
    expect(other.db.jobs.storageUsageForUser("alice")).toBe(0);
  }
});

it.each(["abort", "short receipt", "disable"])(
  "preserves the old generation on %s during the final load",
  async (fault) => {
    const { apply, db, signal, store } = setup();
    const old = await apply(family("v1"));
    const worker = fontUpdateWorker();
    await expect(
      apply(family("v2"), old, {
        ...worker,
        async loadAndVerify(...args) {
          const reply = await worker.loadAndVerify(...args);
          if (fault === "abort") signal.abort();
          if (fault === "short receipt") reply.loaded.pop();
          if (fault === "disable") store.change("alice", old.id, "disable");
          return reply;
        },
      }),
    ).rejects.toThrow();
    expect(store.list("alice").map((f) => [f.version, f.state])).toEqual(
      Array(4).fill(["v1", fault === "disable" ? "disabled" : "ready"]),
    );
    expect(
      db.raw
        .prepare("SELECT id FROM font_update_operations WHERE status='running'")
        .get(),
    ).toBeUndefined();
  },
);

it(
  "shares, replaces and deletes 64 members atomically and verifies retired evidence on restart",
  { timeout: 30000 },
  async () => {
    const { db, apply, store, fixture } = setup();
    expect(() => family("v0", 65)).toThrow();
    const first = await apply(family("v1", 64));
    store.change("alice", first.id, "share");
    const second = await apply(family("v2", 64), first);
    expect(store.familyPage("owner", "shared").items).toMatchObject([
      { id: second.id, count: 64 },
    ]);
    db.transaction(() =>
      validateFontSelection(db, "owner", "lualatex", [second.id]),
    );
    const updates = new FontUpdates(db.raw);
    const settings = { enabled: true, security: false, normal: false };
    const pinned = updates.configure(second.targetId, second.revision, {
      ...settings,
      pin: family("v2", 64).pin,
    });
    expect(store.familyPage("owner", "shared").items).toMatchObject([
      { deleteBlocked: "in-use" },
    ]);
    expect(() => store.change("owner", second.id, "delete")).toThrow();
    updates.configure(second.targetId, pinned.revision, {
      ...settings,
      pin: null,
    });
    expect(store.familyPage("owner", "shared").items[0]).not.toHaveProperty(
      "deleteBlocked",
    );
    db.raw
      .exec(`CREATE TEMP TRIGGER interrupt BEFORE INSERT ON font_retired_registrations
    WHEN NEW.position=63 BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
    expect(() => store.change("owner", second.id, "delete")).toThrow(
      /interrupted/,
    );
    expect(store.familyPage("owner", "shared").items).toHaveLength(1);
    expect(fontBackupRows(db.raw)).toHaveLength(128);
    db.raw.exec("DROP TRIGGER interrupt");
    store.change("owner", second.id, "delete");
    expect(store.familyPage("owner", "shared").items).toEqual([]);
    fixture.restart();
    expect(fontBackupRows(fixture.db.raw)).toEqual([]);
    expect(
      fixture.db.raw
        .prepare("SELECT COUNT(*) AS n FROM font_retired_registrations")
        .get()?.n,
    ).toBe(128);
  },
);

it("rejects a torn family on selection and backup even if the remaining members are contiguous", async () => {
  const { db, apply } = setup();
  const first = await apply(family("v1"));
  db.raw.exec("DELETE FROM font_update_registrations WHERE position=3");
  expect(() =>
    db.transaction(() =>
      validateFontSelection(db, "alice", "lualatex", [first.id]),
    ),
  ).toThrow();
  expect(() => fontBackupRows(db.raw)).toThrow();
});

it("counts both disjoint weight axes and rejects a slant axis crossing its sibling", () => {
  const files = family("v1", 2).inputs.map(({ inspection }) => inspection);
  const faces = files.flatMap((f) => f.faces);
  for (const face of faces) {
    face.variable = true;
    face.axes = [{ tag: "wght", min: 100, default: 100, max: 900 }];
  }
  expect(familyDetails("Test", faces).count).toBe(18);
  assertDistinctFontFaces(files);
  defined(faces[0]).axes?.push({ tag: "ital", min: 0, default: 0, max: 1 });
  expect(familyDetails("Test", defined(files[0]).faces).count).toBe(18);
  expect(() => assertDistinctFontFaces(files)).toThrow();
});

it("requires an ordered, distinct family switch and keeps the upload and pack limits", () => {
  const members = Array.from({ length: 64 }, (_, i) => ({
    fontId: "font_" + i.toString(16).padStart(32, "0"),
    scope: "private" as const,
  }));
  const selection = {
    members,
    id: "updop_family",
    owner: "alice",
    action: "activate",
    expectedActive: null,
    revision: 2,
    engine: "lualatex",
    runtimeDigest: "sha256:" + "a".repeat(64),
  } as const;
  expect(
    fontSwitchHeader(selection).equals(
      fontSwitchHeader({ ...selection, members: [...members].reverse() }),
    ),
  ).toBe(false);
  expect(() =>
    fontSwitchHeader({
      ...selection,
      members: [defined(members[0]), defined(members[0])],
    }),
  ).toThrow();
  for (const invalid of [
    members.slice(0, 1),
    [
      ...members,
      { fontId: "font_" + "f".repeat(32), scope: "private" as const },
    ],
    [defined(members[0]), { ...defined(members[1]), scope: "shared" as const }],
    [defined(members[0]), { ...defined(members[1]), fontId: "invalid" }],
  ])
    expect(() =>
      fontSwitchHeader({ ...selection, members: invalid }),
    ).toThrow();
  const files = members.map((m) => ({
    ...blob("x"),
    filename: m.fontId + ".ttf",
  }));
  const request = {
    attempt: "abcd1234-1234-4567-8901-abcdefabcdef",
    expires: Date.now() + 30000,
    transfer: blob("transfer").sha256,
    files,
  };
  const parse = (value: unknown) =>
    parseDispatch(Buffer.from(JSON.stringify(value)));
  expect(() => parse(request)).toThrow();
  expect(parse({ ...request, kind: "font-family-v1" }).files).toHaveLength(64);
  expect(() =>
    parse({ ...request, kind: "font-family-v1", files: [...files, files[0]] }),
  ).toThrow();
  const description = Array(64).fill("ttf:1").join(",");
  expect(() => loadPlan(description, 64)).toThrow();
  expect(loadPlan(description, 64, true)).toHaveLength(64);
});

it.each(["job", "revision"])(
  "protects every old style with only a %s reference",
  async (reference) => {
    const { db, store, apply } = setup(
      fontBudget + (reference === "job" ? jobReservation : 0),
    );
    const first = await apply(family("v1"));
    const write = projectWriter(db);
    const sibling = defined(store.list("alice").find((f) => f.id !== first.id));
    if (reference === "revision") saveRevision(db, sibling.id);
    else write("old", sibling.id);
    const second = await apply(family("v2"), first);
    const third = await apply(family("v3"), second);
    expect(store.familyPage("alice", "private").items).toMatchObject([
      { id: third.id, deleteBlocked: "in-use" },
    ]);
    expect(() => store.change("alice", third.id, "delete")).toThrow(
      expect.objectContaining({ code: "FONT_IN_USE" }),
    );
    expect(fontBackupRows(db.raw)).toHaveLength(12);
    const pinned =
      reference === "job"
        ? db.fonts.forJob("old")
        : db.readSnapshot(() => {
            const row = defined(
              db.fonts.revisionSelection("rev", "alice").fonts.get(sibling.id),
            );
            return db.fonts.selectionFiles("alice", row, true);
          });
    expect(pinned).toHaveLength(4);
  },
);

it("reconciles an interrupted family as one operation and keeps the previous selection", async () => {
  const { db, store, root, apply, fixture, signal } = setup();
  const old = await apply(family("v1"));
  const batch = family("v2", 18);
  const { pin } = batch;
  const updates = new FontUpdates(db.raw);
  const { targetId, revision } = old;
  await expect(
    withFontUpdateOwner(
      db,
      root,
      {
        targetId,
        revision,
        type: "apply",
        ownerId: "alice",
        securityVersion: 1,
        pin,
        reviewSha256: pin.artifact.sha256,
      },
      (id, at, _grant, directoryId) => {
        updates.start(
          targetId,
          revision,
          { id, priority: "normal", type: "apply", pin, directoryId },
          at,
        );
        return id;
      },
      async (id, check) => {
        await store.stageUpdate(
          "alice",
          id,
          batch.inputs,
          batch.readBlob,
          signal.signal,
          () => {
            check();
            return true;
          },
        );
        expect(fontBackupRows(db.raw)).toHaveLength(22);
        expect(store.list("alice")).toHaveLength(4);
        throw new Error("lost owner");
      },
    ),
  ).rejects.toThrow("lost owner");
  fixture.restart();
  const reopened = fixture.db;
  expect(
    await reconcileFontUpdate(reopened, root, () => "denied"),
  ).toMatchObject({ status: "cancelled" });
  expect(reopened.fonts.list("alice").map((f) => f.version)).toEqual(
    Array(4).fill("v1"),
  );
  expect(fontBackupRows(reopened.raw)).toHaveLength(4);
  expect(await reconcileFontUpdate(reopened, root, () => "denied")).toEqual({
    status: "idle",
  });
});

it("rejects a stale rollback and re-adds only the exact deleted version under new IDs", async () => {
  const { store, apply, signal } = setup();
  const a = await apply(family("v1"));
  const b = await apply(family("v2"), a);
  const worker = fontUpdateWorker();
  await expect(
    store.rollbackFamily(
      "alice",
      b,
      {
        ...worker,
        async loadAndVerify(...args) {
          const loaded = await worker.loadAndVerify(...args);
          loaded.loaded.reverse();
          return loaded;
        },
      },
      signal.signal,
      () => {},
    ),
  ).rejects.toThrow();
  expect(store.list("alice").map((f) => f.version)).toEqual(
    Array(4).fill("v2"),
  );
  store.change("alice", b.id, "delete");
  await expect(apply(family("v2", 3))).rejects.toThrow();
  const fresh = await apply(family("v2"));
  expect(fresh.id).not.toBe(b.id);
  await expect(apply(family("v3"), b)).rejects.toThrow();
  expect(store.list("alice")).toHaveLength(4);
});

it("follows collection bridges across files in either order, including during rollback", async () => {
  const { db, store, apply, signal, fixture } = setup(
    fontBudget + jobReservation,
  );
  function batch(version: string) {
    const batch = family(version, 3);
    const chain = [
      ["JP", "KR"],
      ["SC", "TC"],
      ["KR", "SC"],
    ];
    for (const [index, entry] of batch.inputs.entries()) {
      const face = defined(entry.inspection.faces[0]);
      entry.inspection.filename = "Collection" + String(index) + ".ttc";
      entry.inspection.faces = defined(chain[index]).map((family, i) => ({
        ...face,
        family,
        index: i,
        postScriptName: family + "-" + face.style,
      }));
    }
    const groups = fontFamilyGroups(
      batch.inputs.map((file) => file.inspection),
    );
    expect(groups).toHaveLength(1);
    const group = defined(groups[0]);
    expect(group.positions).toEqual([0, 1, 2]);
    expect(group.families).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "KR", count: 2 }),
        expect.objectContaining({ name: "SC", count: 2 }),
      ]),
    );
    batch.pin = familyPin(familyItemId("45", group.names), batch.inputs);
    return batch;
  }
  const first = await apply(batch("v1"));
  const page = store.familyPage("alice", "private");
  expect(defined(page.items[0]).families).toHaveLength(4);
  expect(page.items).toHaveLength(1);
  const write = projectWriter(db);
  write("first", first.id);
  const second = await apply(batch("v2"), first);
  expect(db.fonts.forJob("first")).toHaveLength(3);
  await store.rollbackFamily(
    "alice",
    second,
    fontUpdateWorker(),
    signal.signal,
    () => {},
  );
  expect(store.list("alice").map((file) => file.version)).toEqual([
    "v1",
    "v1",
    "v1",
  ]);
  fixture.restart();
  expect(fontBackupRows(fixture.db.raw)).toHaveLength(6);
});

it("separates independent groups and refuses an unrelated file in the same manifest", () => {
  const batch = family("v1", 3);
  const other = defined(batch.inputs[1]);
  defined(other.inspection.faces[0]).family = "Other";
  expect(
    fontFamilyGroups(batch.inputs.map((file) => file.inspection)).map(
      (g) => g.positions,
    ),
  ).toEqual([[0, 2], [1]]);
  expect(() => familyPin(batch.pin.itemId, batch.inputs)).toThrow();
});

it(
  "counts files separately from faces and verifies every face of a 64-file group",
  { timeout: 30000 },
  async () => {
    const { apply, store, db, fixture } = setup();
    const source = family("v1", 64);
    for (const input of source.inputs) {
      const { inspection } = input;
      const face = defined(inspection.faces[0]);
      inspection.filename = inspection.filename.replace(".ttf", ".ttc");
      inspection.faces.push({
        ...face,
        index: 1,
        family: "Other",
        postScriptName: "Other-" + face.style,
      });
    }
    source.pin = familyPin(
      familyItemId("45", ["Test", "Other"]),
      source.inputs,
    );
    const worker = fontUpdateWorker();
    let observed = 0;
    const first = await apply(source, null, {
      ...worker,
      loadAndVerify(request, signal) {
        observed = request.fonts.length;
        return worker.loadAndVerify(request, signal);
      },
    });
    expect(observed).toBe(128);
    expect(store.familyPage("alice", "private").items).toMatchObject([
      {
        fileCount: 64,
        faceCount: 128,
        names: ["Test", "Other"],
        families: [
          { name: "Test", count: 64 },
          { name: "Other", count: 64 },
        ],
      },
    ]);
    const write = projectWriter(db);
    write("all", first.id);
    expect(db.fonts.forJob("all")).toHaveLength(64);
    fixture.restart();
    expect(fixture.db.fonts.forJob("all")).toHaveLength(64);
    expect(fontBackupRows(fixture.db.raw)).toHaveLength(64);
  },
);

it("charges originals and outputs once per hash and reports the byte limit separately", () => {
  const budget = fontContentBudget("family");
  const original = { sha256: "a".repeat(64), size: 32 * 1024 ** 2 };
  budget.record(original);
  budget.record(original);
  budget.record({ ...original, sha256: "b".repeat(64) });
  expect(budget.total()).toBe(64 * 1024 ** 2);
  expect(() => budget.record(blob("x"))).toThrow(
    expect.objectContaining({
      code: "FONT_LIMIT",
      details: { unit: "bytes", limit: 67108864, count: 67108865 },
    }),
  );
});

it("rejects 65 files before reading any bytes and reports the file limit", async () => {
  const { apply, db } = setup();
  const batch = family("v1", 64);
  batch.inputs.push(defined(batch.inputs[0]));
  await expect(apply(batch)).rejects.toMatchObject({
    code: "FONT_LIMIT",
    details: { unit: "files", count: 65, limit: 64 },
  });
  expect(db.raw.prepare("SELECT * FROM font_update_targets").all()).toEqual([]);
});

it("reserves an entire replacement while retaining the original quota charge", async () => {
  const { db, root, apply, store, signal } = setup();
  const first = await apply(family("v1"));
  const charge = db.jobs.storageUsageForUser("alice");
  const before = readdirSync(join(root, "fonts")).sort();
  const limited = new RendererFontStore(db, root, charge * 2 - 1, 0);
  await expect(
    limited.applyFamily(
      "alice",
      family("v2"),
      first,
      fontUpdateWorker(),
      signal.signal,
      () => {},
    ),
  ).rejects.toMatchObject({ code: "USER_STORAGE_QUOTA" });
  expect(readdirSync(join(root, "fonts")).sort()).toEqual(before);
  expect(db.jobs.storageUsageForUser("alice")).toBe(charge);
  expect(store.familyPage("alice", "private").items).toMatchObject([
    { id: first.id, count: 4 },
  ]);
});
