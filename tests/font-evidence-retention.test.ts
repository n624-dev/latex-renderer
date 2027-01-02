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
import { RendererDatabase, registrationBlobs } from "@latex-renderer/database";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import {
  protectBackupFiles,
  withBackupFontProtection,
} from "../deploy/scripts/backup-source-protection.mjs";
import { collectFonts } from "../packages/database/src/font-cleanup.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import {
  blob,
  registration,
  unpackedRegistration,
} from "./helpers/font-evidence.js";

const now = "2030-01-01T00:00:00.000Z";
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "font-retention-"));
  const directory = join(root, "fonts");
  mkdirSync(directory);
  const path = join(root, "test.db");
  const db = new RendererDatabase(path);
  const writer = new RendererDatabase(path);
  onTestFinished(() => {
    writer.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.migrate();
  db.users.insertInvitation({
    id: "alice",
    role: "admin",
    displayName: "Alice",
    createdBy: "test",
    timestamp: now,
  });
  const { row, record, contents } = unpackedRegistration();
  db.fonts.reserve(row, record);
  const file = (text: string) => join(directory, blob(text).sha256);
  for (const text of contents) writeFileSync(file(text), text);
  const clean = (limit = 100) =>
    withBackupFontProtection(root, (ids) =>
      collectFonts(db.raw, root, ids, now, limit),
    );
  const names = () => readdirSync(directory).sort();
  return { root, db, writer, clean, file, names, row, record, contents };
}

it("backs up only committed files, checks each role and keeps separate decisions for shared bytes", async () => {
  const { db, root, row, record, contents } = fixture();
  expect(fontBackupRows(db.raw)).toEqual([]);
  db.fonts.finish(row.id, "ready");
  const store = new RendererFontStore(db, root, 2 ** 24, 0);
  store.change("alice", row.id, "disable");
  const other = unpackedRegistration("alice", "2");
  other.record.license.rights.sharedUse = "deny";
  other.record.license.evidence = record.license.evidence;
  db.fonts.reserve(other.row, other.record);
  db.fonts.finish(other.row.id, "ready");
  expect((await store.diagnose("alice")).findings).toEqual([]);
  for (const [digit, state] of [
    ["3", "staging"],
    ["4", "deleting"],
  ] as const) {
    const pending = unpackedRegistration("alice", digit);
    db.fonts.reserve(pending.row, pending.record);
    if (state === "deleting") db.fonts.finish(pending.row.id, state);
  }
  expect(fontBackupRows(db.raw)).toEqual(
    contents
      .map((text) => ({
        ...blob(text),
        storagePath: "fonts/" + blob(text).sha256,
      }))
      .sort((a, b) => a.sha256.localeCompare(b.sha256)),
  );
  expect(db.fonts.rights("alice", row.id).share).toBe("allow");
  expect(db.fonts.rights("alice", other.row.id).share).toBe("deny");
  const app = new RendererFontStore(db, root, 2 ** 24, 0, {
    type: "user",
    id: "alice",
    appRead: true,
  });
  expect(app.inspect("alice", other.row.id)).toMatchObject({
    shareTerms: [{ share: "deny", filename: other.row.filename }],
  });
  expect(store.inspect("alice", other.row.id)).not.toHaveProperty("shareTerms");
  app.change("alice", other.row.id, "share");
  expect(app.inspect("alice", other.row.id)).toMatchObject({ scope: "shared" });
  expect(app.inspect("alice", other.row.id)).not.toHaveProperty("shareTerms");
});

it.each([
  ["$.ownerUserId", "other"],
  ["$.output.size", 1],
  ["$.original", null],
  ["$.unpack.options.size", true],
  ["$.license.licenseText.sha256", blob("changed").sha256],
  ["$.license.documents[1].blob.sha256", "../bad"],
  ["$.license.evidence.size", 0],
  ["$.license.rights.restore", "deny"],
] as const)(
  "rejects invalid stored metadata at %s before backup or collection",
  async (key, value) => {
    const { db, row, clean, names } = fixture();
    db.fonts.finish(row.id, "ready");
    const before = names();
    const guard = db.raw
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE name='immutable_font_registration_evidence'",
      )
      .get();
    db.raw.exec("DROP TRIGGER immutable_font_registration_evidence");
    db.raw
      .prepare(
        "UPDATE font_registration_evidence SET record_json=json_set(record_json,?,json(?))",
      )
      .run(key, JSON.stringify(value));
    // Exercise the record check with the complete schema in place.
    db.raw.exec(String(guard?.sql));
    expect(() => fontBackupRows(db.raw)).toThrow();
    db.raw.exec("UPDATE font_versions SET state='deleting'");
    await expect(clean()).rejects.toThrow();
    expect(names()).toEqual(before);
    expect(
      db.raw.prepare("SELECT font_id FROM font_registration_evidence").get()
        ?.font_id,
    ).toBe(row.id);
  },
);

it("rejects a size conflict between a document and an unrelated legacy output", async () => {
  const { db, row, clean, names } = fixture();
  db.fonts.finish(row.id, "ready");
  const legacy = { ...registration("2"), ...blob("Notice"), size: 1 };
  db.fonts.reserve(legacy);
  db.fonts.finish(legacy.id, "ready");
  expect(() => fontBackupRows(db.raw)).toThrow(/metadata/);
  const before = names();
  db.raw
    .prepare("UPDATE font_versions SET state='deleting' WHERE id=?")
    .run(row.id);
  await expect(clean()).rejects.toThrow(/size/);
  expect(names()).toEqual(before);
  expect(
    db.raw.prepare("SELECT font_id FROM font_registration_evidence").get()
      ?.font_id,
  ).toBe(row.id);
});

it.each(["DROP VIEW font_storage_blobs", "DROP VIEW font_registration_blobs"])(
  "requires the combined inventory even for a single ordinary registration (%s)",
  (sql) => {
    const { db, row } = fixture();
    db.fonts.finish(row.id, "ready");
    expect([...registrationBlobs(db.raw, row.id)]).not.toEqual([]);
    db.raw.exec(sql);
    expect(() => [...registrationBlobs(db.raw, row.id)]).toThrow();
    expect(() => fontBackupRows(db.raw)).toThrow(
      /Incomplete font backup schema/,
    );
  },
);

it("does not silently downgrade an incomplete evidence schema to an output-only snapshot", () => {
  const { db, row } = fixture();
  db.fonts.finish(row.id, "ready");
  db.raw.exec("DROP VIEW font_registration_blobs");
  expect(() => fontBackupRows(db.raw)).toThrow(/schema/);
  db.raw.exec(`CREATE VIEW font_registration_blobs AS
    SELECT id AS font_id,'output' AS role,sha256,size FROM font_versions`);
  expect(() => fontBackupRows(db.raw)).toThrow(/evidence/);
});

it.each(["staging", "ready", "disabled", "deleting"] as const)(
  "keeps a document used as the output of a %s registration",
  async (state) => {
    const { db, row, names, clean } = fixture();
    db.fonts.finish(row.id, "deleting");
    const other = { ...registration("2"), ...blob("Terms") };
    db.fonts.reserve(other);
    if (state === "staging")
      db.raw
        .prepare("UPDATE font_versions SET expires_at='2099' WHERE id=?")
        .run(other.id);
    else {
      db.fonts.finish(other.id, state === "deleting" ? "deleting" : "ready");
      if (state === "disabled")
        db.raw
          .prepare("UPDATE font_versions SET state='disabled' WHERE id=?")
          .run(other.id);
    }
    await clean(1);
    expect(names()).toEqual([other.sha256]);
    expect(db.raw.prepare("SELECT id,state FROM font_versions").all()).toEqual([
      { id: other.id, state },
    ]);
  },
);

it("defers the entire cascade for a document-only lease without starving the next candidate", async () => {
  const { root, db, clean, row, names } = fixture();
  db.fonts.finish(row.id, "deleting");
  const before = names();
  const other = { ...registration("2"), ...blob("absent") };
  db.fonts.reserve(other);
  db.fonts.finish(other.id, "deleting");
  const lease = await protectBackupFiles(
    root,
    () => [blob("Terms")],
    (files) => files.map(({ sha256 }) => "font_" + sha256),
  );
  try {
    await clean(1);
    expect(names()).toEqual(before);
    expect(db.raw.prepare("SELECT id FROM font_versions").all()).toEqual([
      { id: row.id },
    ]);
  } finally {
    await lease.release();
  }
  await clean();
  expect(names()).toEqual([]);
});

it("rechecks staging and deletion across connections and keeps a new cross-role reference", async () => {
  const { db, writer, row, clean, file, names } = fixture();
  db.raw.exec("UPDATE font_versions SET expires_at='2000'");
  const legacy = { ...registration("2"), ...blob("woff bytes") };
  db.fonts.reserve(legacy);
  db.fonts.finish(legacy.id, "deleting");
  const run = db.raw.exec.bind(db.raw);
  const spy = vi.spyOn(db.raw, "exec").mockImplementationOnce((sql) => {
    expect(sql).toBe("BEGIN IMMEDIATE");
    writer.raw
      .prepare("UPDATE font_versions SET expires_at='2099' WHERE id=?")
      .run(row.id);
    run(sql);
  });
  await clean();
  spy.mockRestore();
  expect(readFileSync(file("woff bytes"), "utf8")).toBe("woff bytes");
  expect(db.raw.prepare("SELECT id FROM font_versions").all()).toEqual([
    { id: row.id },
  ]);
  const next = { ...registration("3"), ...blob("{}") };
  db.fonts.finish(row.id, "deleting");
  const competing = vi.spyOn(db.raw, "exec").mockImplementationOnce((sql) => {
    writer.fonts.reserve(next);
    writer.fonts.finish(next.id, "ready");
    run(sql);
  });
  await clean();
  competing.mockRestore();
  expect(names()).toEqual([next.sha256]);
  expect(readFileSync(file("{}"), "utf8")).toBe("{}");
});

it("retries a rolled back cascade after unlink and respects a newly published registration", async () => {
  const { db, writer, row, clean, file, names } = fixture();
  db.fonts.finish(row.id, "deleting");
  const run = db.raw.exec.bind(db.raw);
  const stop = vi.spyOn(db.raw, "exec").mockImplementation((sql) => {
    if (sql === "COMMIT") throw new Error("interrupted");
    run(sql);
  });
  await expect(clean()).rejects.toThrow(/interrupted/);
  stop.mockRestore();
  expect(names()).toEqual([]);
  expect(
    writer.raw.prepare("SELECT font_id FROM font_registration_evidence").get()
      ?.font_id,
  ).toBe(row.id);
  const next = { ...registration("2"), ...blob("Terms") };
  writer.fonts.reserve(next);
  writeFileSync(file("Terms"), "Terms");
  writer.fonts.finish(next.id, "ready");
  await clean();
  await clean();
  expect(names()).toEqual([next.sha256]);
  expect(
    writer.raw.prepare("SELECT * FROM font_registration_evidence").all(),
  ).toEqual([]);
  expect(writer.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});
