import { allowNextFontShare, blob } from "./helpers/font-evidence.js";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, onTestFinished, vi } from "vitest";
import { ordinaryRequest, RendererDatabase } from "@latex-renderer/database";
import { newId, sha256Hex } from "@latex-renderer/shared";
import { zipIntakeWorkspaces } from "./fixtures/zip-intake.js";
import { fontUpload } from "./helpers/fonts.js";
import { collectFonts } from "../packages/database/src/font-cleanup.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import {
  inspectFont,
  maxFontBytes,
} from "../packages/renderer-core/src/font-parser.js";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import {
  protectBackupFiles,
  withBackupFontProtection,
} from "../deploy/scripts/backup-source-protection.mjs";

const bytes = readFileSync(
  "apps/admin-web/node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf",
);
const declaration = {
  filename: "Regular.ttf",
  version: "test",
  licenseName: "fixture",
  licenseText: "Uploader declaration\n",
};
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "font-store-"));
  const db = new RendererDatabase(join(root, "test.db"));
  onTestFinished(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.migrate();
  for (const id of ["admin", "user"])
    db.users.insertInvitation({
      id,
      role: id === "admin" ? "admin" : "user",
      displayName: id,
      createdBy: "test",
      timestamp: new Date().toISOString(),
    });
  const store = new RendererFontStore(db, root, 2 ** 24, 0);
  const clean = () =>
    withBackupFontProtection(root, (ids) =>
      collectFonts(db.raw, root, ids, new Date().toISOString(), 100),
    );
  return { db, store, root, clean };
}
it("reads collection faces with shared tables and rejects malformed directories and restricted embedding", () => {
  const header = 20;
  const length = 12 + bytes.readUInt16BE(4) * 16;
  const data = Buffer.concat([
    Buffer.alloc(header),
    bytes.subarray(0, length),
    bytes,
  ]);
  data.write("ttcf");
  [65536, 2, header, header + length].forEach((value, i) =>
    data.writeUInt32BE(value, 4 + i * 4),
  );
  for (const start of [header, header + length])
    for (let i = 20; i < length; i += 16)
      data.writeUInt32BE(bytes.readUInt32BE(i) + header + length, start + i);
  expect(inspectFont("Sample.ttc", data).map((face) => face.index)).toEqual([
    0, 1,
  ]);
  data.writeUInt32BE(0xffffffff, 8);
  expect(() => inspectFont("Sample.ttc", data)).toThrow(/face count/);
  expect(() => inspectFont("../bad.ttf", bytes)).toThrow(/filename/);
  expect(() => inspectFont("web.woff", bytes)).toThrow(/TTF/);
  expect(() => inspectFont("bad.otf", bytes)).toThrow(/signature/);
  const bad = Buffer.from(bytes);
  bad.writeUInt32BE(0xfffffff0, 20);
  expect(() => inspectFont("bad.ttf", bad)).toThrow(/truncated/);
  const restricted = Buffer.from(bytes);
  restricted.writeUInt16BE(
    2,
    bytes.readUInt32BE(bytes.indexOf("OS/2") + 8) + 8,
  );
  expect(() => inspectFont("bad.ttf", restricted)).toThrow(/embedding/);
  const corrupt = Buffer.from(bytes);
  corrupt[10000] = 255 - (bytes[10000] ?? 0);
  expect(() => inspectFont("bad.ttf", corrupt)).toThrow(/checksum/);
});
it("deduplicates concurrent uploads without sharing access or quota, protects disabled files during backup", async () => {
  const { db, root, store, clean } = fixture();
  allowNextFontShare(db, "admin");
  const [a, b] = await Promise.all([
    store.upload("admin", declaration, bytes),
    store.upload("user", { ...declaration, version: "2" }, bytes),
  ]);
  expect(a.faces[0]?.family).toContain("Liberation");
  expect(a.licenseText).toEqual(declaration.licenseText);
  expect(() =>
    db.raw
      .prepare("UPDATE font_versions SET version='replacement' WHERE id=?")
      .run(a.id),
  ).toThrow(/immutable/);
  expect(store.list("user")).toEqual([b]);
  expect(() => store.inspect("admin", b.id)).toThrow(/unavailable/);
  expect(() => store.change("user", b.id, "share")).toThrow(/Administrator/);
  expect(db.jobs.storageUsageForUser("user")).toBeGreaterThan(bytes.length);
  expect(readdirSync(join(root, "fonts"))).toEqual([a.sha256]);
  store.change("admin", a.id, "share");
  expect(store.inspect("user", a.id).scope).toBe("shared");
  expect(() => store.change("user", a.id, "delete")).toThrow(/unavailable/);
  store.change("admin", a.id, "disable");
  store.change("user", b.id, "delete");
  await clean();
  expect(store.list("user")).toEqual([]);
  expect(db.jobs.storageUsageForUser("user")).toBe(0);
  const supporting = [
    declaration.licenseText,
    "Declaration for " + a.id,
    "Notice",
  ];
  for (const text of supporting)
    writeFileSync(join(root, "fonts", blob(text).sha256), text);
  const lease = await protectBackupFiles(
    root,
    () => fontBackupRows(db.raw),
    (rows) => rows.map((row) => "font_" + row.sha256),
  );
  try {
    expect(lease.files.map((file) => file.sha256)).toEqual(
      [a.sha256, ...supporting.map((text) => blob(text).sha256)].sort(),
    );
    store.change("admin", a.id, "delete");
    await clean();
    expect(readFileSync(join(root, "fonts", a.sha256)).equals(bytes)).toBe(
      true,
    );
  } finally {
    await lease.release();
  }
  await clean();
  expect(readdirSync(join(root, "fonts"))).toEqual([]);
  expect(
    db.raw
      .prepare("SELECT action FROM audit_logs WHERE target_type='font'")
      .all(),
  ).toHaveLength(6);
});
it("lets another administrator manage a shared font after its uploader is demoted", async () => {
  const { db, store } = fixture();
  db.users.insertInvitation({
    id: "second",
    role: "admin",
    displayName: "second",
    createdBy: "test",
    timestamp: new Date().toISOString(),
  });
  allowNextFontShare(db, "admin");
  const font = await store.upload("admin", declaration, bytes);
  expect(() => store.change("second", font.id, "disable")).toThrow(
    /unavailable/,
  );
  store.change("admin", font.id, "share");
  db.raw.prepare("UPDATE users SET role='user' WHERE id='admin'").run();
  expect(() => store.change("admin", font.id, "disable")).toThrow(
    /Administrator/,
  );
  store.change("second", font.id, "disable");
  expect(store.inspect("second", font.id).state).toBe("disabled");
  expect(store.list("second")).toHaveLength(1);
  expect(store.list("user")).toEqual([]);
  store.change("second", font.id, "delete");
  expect(store.list("second")).toEqual([]);
});
it("enforces capacity, rejects corrupt reuse and reclaims interrupted publication", async () => {
  const { db, root, store, clean } = fixture();
  await expect(
    new RendererFontStore(db, root, 1, 0).upload("user", declaration, bytes),
  ).rejects.toMatchObject({ code: "USER_STORAGE_QUOTA" });
  await expect(
    new RendererFontStore(db, root, 2 ** 24, 2 ** 50).upload(
      "user",
      declaration,
      bytes,
    ),
  ).rejects.toMatchObject({ code: "STORAGE_PRESSURE" });
  const a = await store.upload("user", declaration, bytes);
  writeFileSync(join(root, "fonts", a.sha256), "bad");
  await expect(store.upload("admin", declaration, bytes)).rejects.toThrow(
    /size/,
  );
  db.raw
    .prepare(
      "UPDATE font_versions SET state='staging',expires_at='2000' WHERE id=?",
    )
    .run(a.id);
  writeFileSync(join(root, "fonts", a.id), "partial");
  await clean();
  expect(readdirSync(join(root, "fonts"))).toEqual([]);
  rmSync(join(root, "fonts"), { recursive: true });
  symlinkSync(root, join(root, "fonts"));
  await expect(store.upload("user", declaration, bytes)).rejects.toThrow();
});
it.skipIf(
  !["age", "age-keygen"].every((cmd) => {
    try {
      execFileSync(cmd, ["--version"], { stdio: "ignore", timeout: 2000 });
      return true;
    } catch {
      return false;
    }
  }),
)(
  "creates and verifies an encrypted archive and refuses a missing file",
  async () => {
    const { root, store } = fixture();
    const a = await store.upload("user", declaration, bytes);
    const identity = join(root, "identity"),
      recipient = join(root, "recipient"),
      directory = join(root, "backup");
    execFileSync("age-keygen", ["-o", identity], {
      stdio: "ignore",
      timeout: 5000,
    });
    writeFileSync(
      recipient,
      execFileSync("age-keygen", ["-y", identity], { timeout: 5000 }),
    );
    const run = (...args: string[]) =>
      execFileSync(process.execPath, args, {
        timeout: 15000,
        stdio: "pipe",
        env: {
          ...process.env,
          DATABASE_PATH: join(root, "test.db"),
          STORAGE_ROOT: root,
          BACKUP_DIRECTORY: directory,
          BACKUP_AGE_RECIPIENT_FILE: recipient,
          BACKUP_AGE_IDENTITY_FILE: identity,
          BACKUP_UPLOAD_EXECUTABLE: "",
        },
      });
    run("deploy/scripts/backup.mjs");
    run(
      "deploy/scripts/restore-test.mjs",
      join(
        directory,
        readdirSync(directory).find((file) => file.endsWith(".age")) ??
          "missing",
      ),
    );
    rmSync(join(root, "fonts", a.sha256));
    expect(() => run("deploy/scripts/backup.mjs")).toThrow(/ENOENT|missing/);
  },
  45000,
);

function stalledUpload() {
  const abort = new AbortController();
  const body = new ReadableStream<Uint8Array>({}, { highWaterMark: 0 });
  const request = new Request("http://localhost/fonts", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": "4096",
    },
    signal: abort.signal,
    body,
    duplex: "half",
  } as RequestInit);
  return { request, abort };
}

it("reserves before reading, limits a user and the process, and releases on disconnect", async () => {
  const { store, root } = fixture();
  const other = fixture();
  const active = [stalledUpload(), stalledUpload(), stalledUpload()] as const;
  const [first, second, third] = active;
  const transfers = [
    store.uploadStream("user", first.request),
    store.uploadStream("user", second.request),
  ];
  const refused = stalledUpload();
  try {
    await expect(
      other.store.uploadStream("user", refused.request),
    ).rejects.toMatchObject({
      code: "FONT_UPLOAD_BUSY",
      status: 503,
      details: { retryAfterSeconds: 2 },
    });
    transfers.push(other.store.uploadStream("admin", third.request));
    await vi.waitFor(() =>
      expect(active.every(({ request }) => request.bodyUsed)).toBe(true),
    );
    await expect(
      store.uploadStream("admin", refused.request),
    ).rejects.toMatchObject({
      code: "FONT_UPLOAD_BUSY",
      status: 503,
    });
    expect(refused.request.bodyUsed).toBe(false);
    first.abort.abort();
    await expect(transfers[0]).rejects.toThrow();
    const body = new Blob([
      JSON.stringify(declaration),
      "\n",
      Uint8Array.from(bytes),
    ]);
    const valid = new Request("http://localhost/fonts", {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body,
    });
    expect((await store.uploadStream("user", valid)).size).toBe(bytes.length);
  } finally {
    for (const { abort } of active) abort.abort();
    await Promise.allSettled(transfers);
  }
  expect(await zipIntakeWorkspaces(root)).toEqual([]);
  expect(await zipIntakeWorkspaces(other.root)).toEqual([]);
});

it("releases a stalled transfer on timeout, revoked access and maintenance", async () => {
  const { store, root, db } = fixture();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    for (const code of ["UPLOAD_TIMEOUT", "FORBIDDEN", "MAINTENANCE"]) {
      const { request } = stalledUpload();
      const result = store.uploadStream("user", request);
      await vi.waitFor(() => expect(request.bodyUsed).toBe(true));
      if (code === "FORBIDDEN")
        db.users.incrementSecurityVersion("user", new Date().toISOString());
      if (code === "MAINTENANCE")
        db.settings.upsert(
          "maintenance_mode",
          "read-only",
          "test",
          new Date().toISOString(),
        );
      vi.advanceTimersByTime(code === "UPLOAD_TIMEOUT" ? 30000 : 1000);
      await expect(result).rejects.toMatchObject({ code });
      expect(await zipIntakeWorkspaces(root)).toEqual([]);
    }
  } finally {
    vi.useRealTimers();
  }
});

function packRequest(data: Buffer) {
  return new Request("http://localhost/fonts/import", {
    method: "POST",
    body: new Uint8Array(data),
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(data.length),
    },
  });
}

it("bounds full-size exports across stores through verification, delivery, cancellation and abort", async () => {
  const { db, store, root } = fixture();
  const peer = new RendererFontStore(db, root, 2 ** 26, 0);
  const small = await store.upload("admin", declaration, bytes);
  const id = newId("font");
  const data = Buffer.alloc(maxFontBytes);
  const sha256 = sha256Hex(data);
  db.fonts.reserve({
    ...declaration,
    id,
    userId: "admin",
    sha256,
    size: data.length,
    charge: data.length,
    faces: JSON.stringify(small.faces),
  });
  db.fonts.finish(id, "ready");
  const path = join(root, "fonts", sha256);
  writeFileSync(path, data);
  const abort = new AbortController();
  const pending = Promise.all([
    store.exportPack("admin", [id], abort.signal),
    peer.exportPack("admin", [id]),
  ]);
  const busy = () =>
    expect(peer.exportPack("admin", [id])).rejects.toMatchObject({
      code: "FONT_EXPORT_BUSY",
      status: 503,
      details: { retryAfterSeconds: 2 },
    });
  await busy();
  const [first, second] = await pending;
  await busy();
  abort.abort();
  await expect(first.arrayBuffer()).rejects.toMatchObject({
    name: "AbortError",
  });
  rmSync(path);
  await expect(peer.exportPack("admin", [id])).rejects.toMatchObject({
    code: "FONT_UNAVAILABLE",
  });
  const success = await peer.exportPack("admin", [small.id]);
  expect((await success.arrayBuffer()).byteLength).toBeGreaterThan(
    bytes.length,
  );
  const replacement = await store.exportPack("admin", [small.id]);
  await busy();
  await second.body?.cancel();
  await (await peer.exportPack("admin", [small.id])).body?.cancel();
  await replacement.body?.cancel();

  // Clients that stay connected without reading lose their slots.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const stalled = [
      await store.exportPack("admin", [small.id]),
      await peer.exportPack("admin", [small.id]),
    ];
    await busy();
    vi.advanceTimersByTime(60_000);
    for (const response of stalled)
      await expect(response.arrayBuffer()).rejects.toThrow("stalled");
    await (await peer.exportPack("admin", [small.id])).body?.cancel();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
}, 15000);

it("rejects hostile pack entries and publishes nothing on late failure", async () => {
  const { db, store, root } = fixture();
  allowNextFontShare(db, "admin");
  const font = await store.upload("admin", declaration, bytes);
  const file = { ...declaration, size: bytes.length, sha256: font.sha256 };
  const pack = (change: object) =>
    Buffer.concat([
      Buffer.from(
        JSON.stringify({
          format: "font-pack-v1",
          files: [file, { ...file, ...change }],
        }) + "\n",
      ),
      bytes,
      bytes,
    ]);
  await expect(
    store.importPack("user", packRequest(pack({}))),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  const oversized = packRequest(pack({}));
  oversized.headers.set("Content-Length", "40000000");
  await expect(store.importPack("admin", oversized)).rejects.toMatchObject({
    status: 413,
  });
  expect(oversized.bodyUsed).toBe(false);
  for (const change of [
    { filename: "../bad.ttf" },
    { filename: "/bad.ttf" },
    { filename: "dir\\bad.ttf" },
    { link: "Regular.ttf" },
    { rights: { sharedUse: "allow" } },
    { compression: "gzip" },
    { licenseText: "" },
    { licenseName: " " },
    { size: 2 ** 32 },
    { size: 1 },
    { size: -1 },
    { sha256: "a".repeat(64) },
  ])
    await expect(
      store.importPack("admin", packRequest(pack(change))),
    ).rejects.toMatchObject({ status: 400 });
  for (const invalid of [
    Buffer.from("PK\x03\x04"),
    pack({}).subarray(0, -1),
    Buffer.concat([pack({}), bytes]),
  ])
    await expect(
      store.importPack("admin", packRequest(invalid)),
    ).rejects.toMatchObject({ status: 400 });
  expect(
    db.raw.prepare("SELECT count(*) AS n FROM font_versions").get()?.n,
  ).toBe(1);
  db.raw
    .exec(`CREATE TRIGGER fail_import BEFORE UPDATE OF state ON font_versions
    WHEN new.state='ready' AND new.version='second' BEGIN SELECT RAISE(ABORT,'fail second'); END;`);
  await expect(
    store.importPack("admin", packRequest(pack({ version: "second" }))),
  ).rejects.toThrow(/fail second/);
  expect(store.list("admin")).toEqual([font]);
  expect(readFileSync(join(root, "fonts", font.sha256)).equals(bytes)).toBe(
    true,
  );
  db.raw.exec("DROP TRIGGER fail_import");
  const result = await store.importPack(
    "admin",
    packRequest(pack({ version: "second" })),
  );
  expect(result.fontIds).toHaveLength(2);
  expect(db.fonts.rights("admin", font.id).share).toBe("allow");
  for (const id of result.fontIds) {
    expect(db.fonts.rights("admin", id)).toMatchObject({
      record: null,
      share: "unknown",
      officialPack: "unknown",
    });
    expect(() => store.change("admin", id, "share")).toThrow(
      expect.objectContaining({ code: "FORBIDDEN" }),
    );
  }
  expect(store.inspect("admin", result.fontIds[1] ?? "")).toMatchObject({
    version: "second",
    origin: "offline-pack",
    scope: "private",
  });
  expect(store.list("user")).toEqual([]);
});

it("reopens interrupted staging, checks references and repairs only expired temporary files", async () => {
  const { db, store, root } = fixture();
  const first = await store.upload("admin", declaration, bytes);
  const path = join(root, "fonts");
  const id = "font_" + "a".repeat(32);
  db.fonts.reserve({
    ...declaration,
    id,
    userId: "admin",
    sha256: first.sha256,
    size: bytes.length,
    faces: JSON.stringify(first.faces),
    charge: bytes.length,
    origin: "offline-pack",
  });
  writeFileSync(join(path, id), "partial");
  const restarted = new RendererDatabase(join(root, "test.db"));
  onTestFinished(() => restarted.close());
  const next = new RendererFontStore(restarted, root, 2 ** 24, 0);
  expect(next.list("admin")).toEqual([first]);
  expect((await next.diagnose("admin")).findings).toEqual([]);
  await expect(next.diagnose("user")).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  restarted.raw.exec(
    "UPDATE font_versions SET expires_at='2000' WHERE state='staging'",
  );
  const before = await next.diagnose("admin");
  expect(before.findings).toEqual([{ kind: "expired", id }]);
  expect(readFileSync(join(path, id), "utf8")).toBe("partial");
  writeFileSync(join(path, "unknown"), "keep");
  writeFileSync(join(path, first.sha256), "bad");
  restarted.raw.exec(
    "PRAGMA foreign_keys=OFF; INSERT INTO job_fonts VALUES('lost','bad'); PRAGMA foreign_keys=ON",
  );
  await expect(next.diagnose("admin", before.plan ?? "")).rejects.toMatchObject(
    { code: "FONT_CONFLICT" },
  );
  const dry = await next.diagnose("admin");
  expect(dry.findings.map((item) => item.kind).sort()).toEqual([
    "broken_reference",
    "damaged",
    "expired",
    "leftover",
  ]);
  expect((await next.diagnose("admin", dry.plan ?? "")).repaired).toEqual([id]);
  expect(readdirSync(path).sort()).toEqual([first.sha256, "unknown"]);
  rmSync(join(path, first.sha256));
  expect((await next.diagnose("admin")).findings).toContainEqual({
    kind: "missing",
    id: first.id,
  });
});

it("rejects archive bodies, disguised trailers and truncated transfers without publishing", async () => {
  const { db, root, store } = fixture();
  const upload = (data: Buffer, delta = 0, filename = "Regular.ttf") => {
    const body = new Blob([
      JSON.stringify({ ...declaration, filename }),
      "\n",
      Uint8Array.from(data),
    ]);
    return store.uploadStream(
      "user",
      new Request("http://localhost/fonts", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(body.size + delta),
        },
        body,
      }),
    );
  };
  const zip = Buffer.concat([Buffer.from("PK\x05\x06"), Buffer.alloc(18)]);
  for (const archive of [
    zip,
    Buffer.from("!<arch>\n"),
    Buffer.from("1f8b0800", "hex"),
    Buffer.from("fd377a585a00", "hex"),
    Buffer.from("BZh9"),
    Buffer.alloc(1024),
    Buffer.concat([bytes, zip]),
  ]) {
    await expect(upload(archive)).rejects.toMatchObject({
      code: "INVALID_FONT",
    });
  }
  await expect(upload(zip, 0, "archive.zip")).rejects.toMatchObject({
    code: "INVALID_FONT",
  });
  for (const delta of [-1, 1])
    await expect(upload(bytes, delta)).rejects.toMatchObject({
      code: "FONT_DECLARATION",
    });
  expect(await zipIntakeWorkspaces(root)).toEqual([]);
  expect(db.jobs.storageUsageForUser("user")).toBe(0);
  expect(store.list("user")).toEqual([]);
  expect((await upload(bytes)).state).toBe("ready");
});

it("rejects damaged CFF, variation axes, character ranges, headers and collection offsets", () => {
  const font = (file: string) =>
    readFileSync(join("tests/fixtures/managed-fonts", file));
  const cff = font("Features.otf");
  cff[cff.readUInt32BE(cff.indexOf("CFF ") + 8) + 6] = 0;
  expect(() => inspectFont("Bad.otf", cff)).toThrow(/CFF offset/);
  const axis = font("Axis.ttf");
  const fvar = axis.readUInt32BE(axis.indexOf("fvar") + 8);
  axis.writeInt32BE(1000 * 65536, fvar + axis.readUInt16BE(fvar + 4) + 4);
  expect(() => inspectFont("Bad.ttf", axis)).toThrow(/variation axis/);
  const ttf = font("Colour.ttf");
  const cmap = ttf.readUInt32BE(ttf.indexOf("cmap") + 8);
  const sub = cmap + ttf.readUInt32BE(cmap + 8);
  ttf.writeUInt16BE(65535, sub + 14);
  expect(() => inspectFont("Bad.ttf", ttf)).toThrow(/character segment/);
  const bad = Buffer.from(bytes);
  bad.writeUInt32BE(0, bad.readUInt32BE(bad.indexOf("head") + 8) + 8);
  expect(() => inspectFont("Bad.ttf", bad)).toThrow(/checksum adjustment/);
  const pair = font("Pair.otc");
  pair.writeUInt32BE(pair.readUInt32BE(12), 16);
  expect(() => inspectFont("Bad.ttc", pair)).toThrow(/directory/);
  for (const fsType of [2, 4, 8, 256, 512, 0xffff]) {
    const restricted = Buffer.from(bytes);
    restricted.writeUInt16BE(
      fsType,
      restricted.readUInt32BE(bytes.indexOf("OS/2") + 8) + 8,
    );
    expect(() => inspectFont("Bad.ttf", restricted)).toThrow(/embedding/);
  }
});

it("serializes quota across connections and keeps a reused blob during cleanup", async () => {
  const { db, root, store, clean } = fixture();
  const peer = new RendererDatabase(join(root, "test.db"));
  try {
    const quota = bytes.length + 2048;
    const attempts = await Promise.allSettled(
      [db, peer].map((connection) =>
        new RendererFontStore(connection, root, quota, 0).upload(
          "user",
          declaration,
          bytes,
        ),
      ),
    );
    expect(
      attempts.filter(({ status }) => status === "fulfilled"),
    ).toHaveLength(1);
    expect(attempts.find(({ status }) => status === "rejected")).toMatchObject({
      reason: { code: "USER_STORAGE_QUOTA" },
    });
    const [winner] = store.list("user");
    if (!winner) throw new Error("Missing upload");
    const second = new RendererFontStore(peer, root, 2 ** 24, 0);
    const next = await second.upload("admin", declaration, bytes);
    store.change("user", winner.id, "delete");
    await clean();
    expect(readdirSync(join(root, "fonts"))).toEqual([next.sha256]);
    expect(db.jobs.storageUsageForUser("user")).toBe(0);
    second.change("admin", next.id, "disable");
    expect(() => store.change("admin", next.id, "share")).toThrow(/disabled/);
    expect(store.list("user")).toEqual([]);
  } finally {
    peer.close();
  }
});

it("releases a staged upload on the first cleanup after a brief emergency stop", async () => {
  const { db, root, store, clean } = fixture();
  const request = new Request("http://localhost/fonts", {
    method: "POST",
    body: await fontUpload(),
  });
  const context = { req: { raw: request }, res: new Response() };
  await ordinaryRequest(db, context, "test", async () => {
    await store.uploadStream("user", context.req.raw, () => {
      // A stop and restart between reservation and publication leaves a new generation.
      if (db.fonts.pendingBytes() > 0)
        db.settings.upsert(
          "lockdown_generation",
          "next",
          "test",
          new Date().toISOString(),
        );
    });
  });
  expect(context.res.status).toBe(503);
  expect(await context.res.json()).toMatchObject({
    error: { code: "LOCKDOWN" },
  });
  expect(db.raw.prepare("SELECT state FROM font_versions").all()).toEqual([
    { state: "deleting" },
  ]);
  expect(db.fonts.pendingBytes()).toBe(0);
  expect(await zipIntakeWorkspaces(root)).toEqual([]);
  await clean();
  expect(readdirSync(join(root, "fonts"))).toEqual([]);
  expect(db.jobs.storageUsageForUser("user")).toBe(0);
});

it("drops a canceled publication after reservation and retries without exposing partial data", async () => {
  const { db, root, store, clean } = fixture();
  const abort = new AbortController();
  const body = new Blob([
    JSON.stringify(declaration),
    "\n",
    Uint8Array.from(bytes),
  ]);
  const reserve = db.fonts.reserve.bind(db.fonts);
  vi.spyOn(db.fonts, "reserve").mockImplementationOnce((row) => {
    reserve(row);
    abort.abort();
  });
  await expect(
    store.uploadStream(
      "user",
      new Request("http://localhost/fonts", {
        method: "POST",
        signal: abort.signal,
        body,
        headers: { "Content-Type": "application/octet-stream" },
      }),
    ),
  ).rejects.toThrow();
  expect(store.list("user")).toEqual([]);
  expect(await zipIntakeWorkspaces(root)).toEqual([]);
  await clean();
  expect(readdirSync(join(root, "fonts"))).toEqual([]);
  expect(db.jobs.storageUsageForUser("user")).toBe(0);
  expect((await store.upload("user", declaration, bytes)).state).toBe("ready");
});
