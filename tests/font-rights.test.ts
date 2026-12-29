import { expect, it, onTestFinished } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import {
  fontRightsSchema,
  type FontRights,
} from "../packages/contracts/src/font-supply.js";
import { blob, evidenceFor } from "./helpers/font-evidence.js";
import { defined } from "./helpers/assert-defined.js";

function fixture() {
  const db = new RendererDatabase(":memory:");
  onTestFinished(() => db.close());
  db.migrate();
  for (const id of ["alice", "bob", "reader"])
    db.users.insertInvitation({
      id,
      role: id === "reader" ? "user" : "admin",
      displayName: id,
      createdBy: "test",
      timestamp: "2026-01-01T00:00:00Z",
    });
  return db;
}

function registration(digit = "1", userId = "alice") {
  return {
    id: "font_" + digit.repeat(32),
    userId,
    version: "1",
    filename: "Test.ttf",
    licenseName: "OFL",
    licenseText: "Licence\n",
    ...blob("output"),
    charge: 500,
    faces: JSON.stringify([
      {
        index: 0,
        family: "Test",
        style: "Regular",
        postScriptName: "Test-Regular",
        version: "1",
        weight: 400,
        width: 5,
        slant: "upright",
        variable: false,
        colorTables: [],
        math: false,
        verticalMetrics: false,
        fsType: 0,
        outlines: "truetype",
      },
    ]),
  };
}

function register(
  db: RendererDatabase,
  row: ReturnType<typeof registration>,
  rights?: Partial<FontRights>,
) {
  db.fonts.reserve(row, rights && evidenceFor(row, rights));
  db.fonts.finish(row.id, "ready");
}

function share(db: RendererDatabase, id: string, userId = "alice") {
  db.transaction(() =>
    db.fonts.change(defined(db.users.get(userId)), id, "share"),
  );
}

it("binds the declaration, rights, charge and visibility to each registration even for identical bytes", () => {
  const db = fixture();
  const a = registration(),
    b = registration("2"),
    c = registration("3", "bob"),
    legacy = registration("4");
  register(db, a, {});
  const charge = db.jobs.storageUsageForUser("alice");
  expect(charge).toBeGreaterThan(a.charge);
  register(db, b, { distributeOriginal: "deny" });
  register(db, c, { sharedUse: "unknown" });
  register(db, legacy);
  expect(db.jobs.storageUsageForUser("alice")).toBeGreaterThan(
    charge + b.charge + legacy.charge,
  );
  expect(db.jobs.storageUsageForUser("bob")).toBeGreaterThan(c.charge);
  const first = db.fonts.rights("alice", a.id);
  expect(first.record).toEqual(evidenceFor(a));
  expect(first.rights).toEqual(evidenceFor(a).license.rights);
  expect(first.share).toBe("allow");
  expect(db.fonts.rights("alice", b.id)).toMatchObject({
    share: "deny",
    record: evidenceFor(b, { distributeOriginal: "deny" }),
  });
  expect(db.fonts.rights("bob", c.id).share).toBe("unknown");
  const unknown = db.fonts.rights("alice", legacy.id);
  expect(unknown).toMatchObject({
    record: null,
    share: "unknown",
    persist: "unknown",
    officialPack: "unknown",
  });
  expect(Object.keys(unknown.rights)).toEqual(
    Object.keys(fontRightsSchema.shape),
  );
  expect(new Set(Object.values(unknown.rights))).toEqual(new Set(["unknown"]));
  unknown.rights.sharedUse = "allow";
  first.rights.sharedUse = "deny";
  for (const row of [b, c, legacy])
    expect(() => share(db, row.id, row.userId)).toThrow(
      expect.objectContaining({ code: "FORBIDDEN" }),
    );
  expect(() => share(db, a.id, "bob")).toThrow(/unavailable/);
  share(db, a.id);
  expect(db.fonts.list("reader").map((f) => f.id)).toEqual([a.id]);
  expect(db.fonts.inspect("bob", a.id)).not.toHaveProperty("record");
  expect(() => db.fonts.rights("bob", a.id)).toThrow(/unavailable/);
  expect(() => db.fonts.rights("alice", c.id)).toThrow(/unavailable/);
  expect(
    db.raw.prepare("SELECT count(*) AS n FROM font_registration_evidence").get()
      ?.n,
  ).toBe(3);
});

it.each([
  "sharedUse",
  "distributeOriginal",
  "thirdPartyRender",
  "server",
] as const)("requires an explicit %s grant before sharing", (key) => {
  const db = fixture();
  for (const [id, value] of [
    ["1", "unknown"],
    ["2", "deny"],
  ] as const) {
    const row = registration(id);
    register(db, row, { [key]: value, redistributeInPack: "allow" });
    expect(db.fonts.rights("alice", row.id)).toMatchObject({
      share: value,
      officialPack: "unknown",
    });
    expect(() => share(db, row.id)).toThrow(/not permitted/);
    expect(db.fonts.inspect("alice", row.id).scope).toBe("private");
  }
});

it("retains the upstream pin, unpack options and supporting documents without lifting output restrictions", () => {
  const db = fixture();
  const row = { ...registration(), origin: "google-fonts" as const };
  expect(() => db.fonts.reserve(row)).toThrow(/evidence/);
  const record = evidenceFor(row, {
    unpack: "allow",
    distributeOriginal: "deny",
    redistributeInPack: "allow",
  });
  record.origin = row.origin;
  record.source = {
    source: row.origin,
    itemId: "sample",
    version: "c".repeat(40),
    artifact: blob("outer archive"),
  };
  record.original = blob("woff bytes");
  record.unpack = {
    format: "woff2",
    tool: { name: "unpacker", version: "3" },
    options: blob("{}"),
  };
  expect(() => db.fonts.reserve(row, record)).toThrow(/evidence/);
  record.license.basis = "review";
  db.fonts.reserve(row, record);
  db.fonts.finish(row.id, "ready");
  expect(db.fonts.rights("alice", row.id)).toMatchObject({
    record,
    officialPack: "allow",
    share: "deny",
  });
  expect(() => share(db, row.id)).toThrow(/not permitted/);
  expect(
    db.raw
      .prepare(
        "SELECT role,sha256,size FROM font_registration_blobs WHERE font_id=? ORDER BY role",
      )
      .all(row.id),
  ).toEqual([
    { role: "document", ...blob("Notice") },
    { role: "evidence", ...record.license.evidence },
    { role: "license", ...record.license.licenseText },
    { role: "options", ...record.unpack.options },
    { role: "original", ...record.original },
    { role: "output", ...record.output },
  ]);
  expect(() =>
    db.raw.exec("UPDATE font_registration_evidence SET record_json='{}'"),
  ).toThrow(/immutable/);
  expect(() => db.raw.exec("DELETE FROM font_registration_evidence")).toThrow(
    /retained/,
  );
});

it("keeps the administrator requirement even with every sharing grant and distinguishes review from a declaration", () => {
  const db = fixture();
  const row = registration("5", "reader");
  register(db, row, { redistributeInPack: "allow" });
  expect(db.fonts.rights("reader", row.id)).toMatchObject({
    share: "allow",
    officialPack: "unknown",
  });
  expect(() => share(db, row.id, "reader")).toThrow(/Administrator/);
  expect(() => share(db, row.id, "alice")).toThrow(/unavailable/);
  expect(db.fonts.list("bob")).toEqual([]);
});

it("rejects mismatched, incomplete or unauthorized records before reserving anything", () => {
  const db = fixture();
  const row = registration();
  const record = evidenceFor(row);
  const license = record.license;
  for (const use of ["backup", "restore"] as const)
    for (const decision of ["deny", "unknown"] as const)
      expect(() =>
        db.fonts.reserve(row, evidenceFor(row, { [use]: decision })),
      ).toThrow(/not permitted/);
  for (const change of [
    { fontId: registration("2").id },
    { ownerUserId: "bob" },
    { version: "2" },
    { origin: "offline-pack" as const },
    { output: blob("wrong") },
    { original: blob("changed") },
    { license: { ...license, licenseName: "Other" } },
    { license: { ...license, licenseText: blob("licence\n") } },
    { license: { ...license, evidence: { ...record.original, size: 1 } } },
    {
      original: blob("compressed"),
      unpack: {
        format: "woff" as const,
        tool: { name: "tool", version: "1" },
        options: blob("{}"),
      },
    },
    { share: "allow" },
  ])
    expect(() => db.fonts.reserve(row, { ...record, ...change })).toThrow();
  expect(() =>
    db.fonts.reserve(
      { ...row, faces: row.faces.replace('"fsType":0', '"fsType":2') },
      record,
    ),
  ).toThrow();
  expect(db.fonts.pendingBytes()).toBe(0);
  expect(db.jobs.storageUsageForUser("alice")).toBe(0);
});

it("rolls back a failed evidence write even inside a caught reservation, and reclaims abandoned references", () => {
  const db = fixture();
  const row = registration();
  db.raw
    .exec(`CREATE TEMP TRIGGER stop_write AFTER INSERT ON font_registration_evidence
    BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
  db.transaction(() => {
    expect(() => db.fonts.reserve(row, evidenceFor(row))).toThrow(
      /interrupted/,
    );
    expect(db.fonts.pendingBytes()).toBe(0);
  });
  db.raw.exec("DROP TRIGGER stop_write");
  db.fonts.reserve(row, evidenceFor(row));
  expect(() => db.fonts.rights("alice", row.id)).toThrow(/unavailable/);
  db.fonts.finish(row.id, "deleting");
  expect(() => db.fonts.rights("alice", row.id)).toThrow(/unavailable/);
  db.raw.exec("DELETE FROM font_versions WHERE state='deleting'");
  expect(
    db.raw.prepare("SELECT * FROM font_registration_evidence").all(),
  ).toEqual([]);
  expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});
