import { expect, it, onTestFinished } from "vitest";
import {
  bindInspectedFontsource,
  checkFontsourcePin,
  fontsourceContinuity,
  RendererDatabase,
  storedFontReviews,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import { fontReviewStore } from "../packages/renderer-core/src/font-review-store.js";
import { defined } from "./helpers/assert-defined.js";
import { blob } from "./helpers/font-evidence.js";
import { authority } from "./helpers/fontsource.js";
import {
  approvalFor,
  encode,
  fontsource,
  insertArchivedReview,
  now,
  otherRelease,
  release,
} from "./helpers/font-review.js";

const incomplete = { entries: [], complete: false };
const sources = ["github-releases", "fontsource"] as const;

function fixture(input = release()) {
  const file = authority();
  const peer = file.open();
  onTestFinished(() => peer.close());
  const approval = approvalFor(input);
  const { pin, sha256 } = approval;
  const bytes = encode(input);
  const state = { complete: true, approvals: [approval] };
  let time = now;
  let available = true;
  const trust = {
    now: () => time,
    current: () => (available ? state : undefined),
  };
  const open = (db: RendererDatabase) => fontReviewStore(db, trust);
  const store = open(file.db);
  const other = open(peer);
  const view = other.forActor(() => "acquire", sources);
  return {
    file,
    peer,
    store,
    other,
    open,
    view,
    bytes,
    pin,
    sha256,
    approval,
    state,
    clock: (value: number) => {
      time = value;
    },
    offline: () => {
      available = false;
    },
  };
}

it("requires a complete independent publisher, pin and exact digest at commit", () => {
  const { store, file, pin, bytes, approval, state, clock, offline } =
    fixture();
  const changed = release();
  defined(changed.record.entry.license).rights.subsetPdf = "allow";
  expect(() => store.add(pin, encode(changed))).toThrow();
  expect(() => store.add(pin, Buffer.alloc(256 * 1024 + 1))).toThrow();
  for (const patch of [
    { source: "fontsource" as const },
    { itemId: "other" },
    { version: "v2" },
    { artifact: blob("other") },
    { artifact: { ...pin.artifact, size: 10 } },
  ]) {
    const different = { ...pin, ...patch };
    state.approvals = [{ ...approval, pin: different }];
    expect(() => store.add(different, bytes)).toThrow();
  }
  state.approvals = [
    { ...approval, repository: "wrong/demo", repositoryId: 13 },
  ];
  expect(() => store.add(pin, bytes)).toThrow();
  state.approvals = [approval, approval];
  expect(() => store.add(pin, bytes)).toThrow();
  state.approvals = [approval];
  for (const time of [89, 110, NaN]) {
    clock(time);
    expect(() => store.add(pin, bytes)).toThrow();
  }
  clock(now);
  state.complete = false;
  expect(() => store.add(pin, bytes)).toThrow();
  state.complete = true;
  offline();
  expect(() => store.add(pin, bytes)).toThrow();
  expect(storedFontReviews(file.db.raw)).toEqual([]);
});

it("rolls back a withdrawn approval and never turns unknown rights into permission", () => {
  const input = release();
  defined(input.record.entry.license).rights.unpack = "unknown";
  const { file, approval, store, view, pin, bytes } = fixture(input);
  let checks = 0;
  const interrupted = fontReviewStore(file.db, {
    now: () => now,
    current: () =>
      ++checks === 1 ? { complete: true, approvals: [approval] } : undefined,
  });
  expect(() => interrupted.add(pin, bytes)).toThrow();
  expect(storedFontReviews(file.db.raw)).toEqual([]);
  store.add(pin, bytes);
  expect(view.matches("Demo").entries).toEqual([input.record.entry]);
  expect(view.reviewed(pin)).toBeUndefined();
});

it("discards a page if another handle revokes during authorization", () => {
  const { store, other, pin, sha256, bytes } = fixture();
  store.add(pin, bytes);
  const actor = other.forActor(() => {
    store.revoke(pin, sha256);
    return "acquire";
  }, sources);
  expect(actor.matches("Demo")).toEqual(incomplete);
  expect(
    other.forActor(() => "acquire", sources).reviewed(pin),
  ).toBeUndefined();
});

it("preserves the first review across interrupted writes, competing refreshes and restart", () => {
  const {
    store,
    other,
    file,
    pin,
    bytes,
    view,
    approval,
    state,
    open,
    sha256,
  } = fixture();
  file.db.raw
    .exec(`CREATE TEMP TRIGGER interrupt AFTER INSERT ON font_catalogue_reviews
    BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
  expect(() => store.add(pin, bytes)).toThrow(/interrupted/);
  expect(view.matches("Demo")).toEqual(incomplete);
  file.db.raw.exec("DROP TRIGGER interrupt");
  store.add(pin, bytes);
  other.add(pin, bytes);
  const changed = release();
  changed.metadata.commit = "b".repeat(40);
  state.approvals = [approvalFor(changed)];
  expect(() => other.add(pin, encode(changed))).toThrow();
  expect(view.reviewed(pin)).toBeUndefined();
  state.approvals = [approval];
  file.restart();
  const live = open(file.db);
  expect(view.reviewed(pin)).toMatchObject({
    reviewSha256: sha256,
    memberSha256: sha256Hex(JSON.stringify("fonts/Exact.ttf")),
  });
  expect(() => live.revoke(pin, sha256Hex("wrong"))).toThrow();
  expect(() =>
    live.revoke({ ...pin, artifact: blob("wrong") }, sha256),
  ).toThrow();
  expect(() => file.db.transaction(() => live.revoke(pin, sha256))).toThrow();
  file.db.raw
    .exec(`CREATE TEMP TRIGGER interrupt AFTER UPDATE ON font_catalogue_reviews
    BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
  expect(() => live.revoke(pin, sha256)).toThrow(/interrupted/);
  expect(view.reviewed(pin)).toBeDefined();
  file.db.raw.exec("DROP TRIGGER interrupt");
  live.revoke(pin, sha256);
  expect(view.reviewed(pin)).toBeUndefined();
  expect(view.matches("Demo")).toEqual(incomplete);
  expect(() => other.add(pin, bytes)).toThrow();
  file.restart();
  expect(() => open(file.db).add(pin, bytes)).toThrow();
  for (const sql of [
    "UPDATE font_catalogue_reviews SET revoked=0",
    "DELETE FROM font_catalogue_reviews",
    "INSERT OR REPLACE INTO font_catalogue_reviews SELECT * FROM font_catalogue_reviews",
  ])
    expect(() => file.db.raw.exec(sql)).toThrow();
  expect(storedFontReviews(file.db.raw)).toMatchObject([
    { sha256, revoked: true },
  ]);
});

it.each(["destination", "member", "distinct"] as const)(
  "checks revoked rows before filtering the combined history (%s)",
  (kind) => {
    const { file, store, view, state, pin, bytes, sha256 } = fixture();
    store.add(pin, bytes);
    store.revoke(pin, sha256);
    const next = otherRelease(kind);
    const active = approvalFor(next);
    state.approvals = [active];
    const add = () => store.add(active.pin, encode(next));
    if (kind === "distinct") {
      add();
      expect(fontBackupRows(file.db.raw)).toEqual([]);
      expect(view.matches("Demo")).toEqual({
        complete: true,
        entries: [next.record.entry],
      });
      expect(view.reviewed(pin)).toBeUndefined();
      expect(view.reviewed(active.pin)).toBeDefined();
      return;
    }
    expect(add).toThrow(/Conflicting font review history/);
    expect(storedFontReviews(file.db.raw)).toHaveLength(1);
    insertArchivedReview(file.db.raw, next);
    expect(() => fontBackupRows(file.db.raw)).toThrow(
      /Conflicting font review history/,
    );
    expect(view.matches("Demo")).toEqual(incomplete);
    expect(view.reviewed(active.pin)).toBeUndefined();
  },
);

it("rechecks visibility, current approvals and expiry without returning a partial match", () => {
  const { store, pin, bytes, view, clock, state, approval } = fixture();
  const web = fontsource();
  const second = approvalFor(web);
  state.approvals.push(second);
  store.add(pin, bytes);
  expect(view.matches("Demo")).toEqual(incomplete);
  expect(view.reviewed(pin)).toBeUndefined();
  store.add(second.pin, encode(web));
  expect(view.matches("Demo").entries).toHaveLength(2);
  expect(view).not.toHaveProperty("acquire");
  expect(store.forActor(() => "read").matches("Demo")).toEqual(incomplete);
  const reader = store.forActor(
    (p) => (p.source === "fontsource" ? "hidden" : "read"),
    sources,
  );
  expect(reader.matches("Demo")).toEqual({
    complete: true,
    entries: [release().record.entry],
  });
  expect(reader.reviewed(pin)).toBeUndefined();
  expect(store.forActor(() => undefined, sources).matches("Demo")).toEqual(
    incomplete,
  );
  expect(view.reviewed({ ...pin, artifact: blob("other") })).toBeUndefined();
  state.approvals = [approval];
  expect(view.matches("Demo")).toEqual(incomplete);
  state.approvals.push(second);
  expect(
    store
      .forActor(() => {
        clock(110);
        return "acquire";
      }, sources)
      .reviewed(pin),
  ).toBeUndefined();
  expect(view.matches("Demo")).toEqual(incomplete);
  expect(view.reviewed(pin)).toBeUndefined();
});

it("keeps inspection pins and the restore pause independent of approvals", () => {
  const { file, store, view, state, pin, bytes } = fixture();
  const web = fontsource();
  const second = approvalFor(web);
  state.approvals.push(second);
  store.add(pin, bytes);
  store.add(second.pin, encode(web));
  const { raw } = file.db;
  expect(checkFontsourcePin(raw, web.record.path, second.pin.artifact)).toBe(
    false,
  );
  expect(view.reviewed(second.pin)).toBeDefined();
  raw.exec("UPDATE fontsource_continuity SET paused=1");
  const paused = fontsourceContinuity(raw);
  expect(() => store.add(second.pin, encode(web))).toThrow();
  expect(view.matches("Demo")).toEqual(incomplete);
  expect(view.reviewed(second.pin)).toBeUndefined();
  expect(
    store.forActor(() => "acquire", ["github-releases"]).reviewed(pin),
  ).toBeDefined();
  expect(fontsourceContinuity(raw)).toEqual(paused);
  raw.exec("UPDATE fontsource_continuity SET paused=0");
  const known = blob("inspected");
  bindInspectedFontsource(
    raw,
    web.record.path,
    known,
    sha256Hex("earlier"),
    () => true,
  );
  expect(view.reviewed(second.pin)).toBeUndefined();
  expect(() => store.add(second.pin, encode(web))).toThrow();
  expect(checkFontsourcePin(raw, web.record.path, known)).toBe(true);
});

it("keeps exact backup bytes but never reconstructs authority from an older copy", () => {
  const { file, store, open, pin, bytes, sha256, offline } = fixture();
  store.add(pin, bytes);
  expect(fontBackupRows(file.db.raw)).toEqual([]);
  const path = file.path + ".backup";
  file.db.raw.prepare("VACUUM INTO ?").run(path);
  offline();
  store.revoke(pin, sha256);
  const restored = new RendererDatabase(path);
  try {
    restored.migrate();
    const [row] = storedFontReviews(restored.raw);
    expect(Buffer.from(defined(row).bytes)).toEqual(bytes);
    const view = open(restored).forActor(() => "acquire", sources);
    expect(view.matches("Demo")).toEqual(incomplete);
    expect(view.reviewed(pin)).toBeUndefined();
    restored.raw.exec("DROP TRIGGER immutable_catalogue_review");
    expect(() => fontBackupRows(restored.raw)).toThrow(/schema/);
  } finally {
    restored.close();
  }
});
