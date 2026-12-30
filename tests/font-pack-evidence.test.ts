import {
  copyFileSync,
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
import { FontUpdates, RendererDatabase } from "@latex-renderer/database";
import {
  fontBackupRows,
  verifyBackupPacks,
} from "../deploy/scripts/backup-boundary.mjs";
import {
  protectBackupFiles,
  withBackupFontProtection,
} from "../deploy/scripts/backup-source-protection.mjs";
import { collectFonts } from "../packages/database/src/font-cleanup.js";
import { FontGenerationRetention } from "../packages/database/src/font-generation-retention.js";
import { parsePackEvidence } from "../packages/database/src/font-pack-evidence.js";
import {
  checkPackArchive,
  packSwitchVerifier,
} from "../packages/renderer-core/src/font-pack-evidence.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { packGeneration } from "./fixtures/font-pack-generation.js";
import { quiet, retirementDirectory } from "./fixtures/font-retirement.js";
import {
  good,
  describeBlob,
  verifyFixture,
  fixtureKey,
  signed,
} from "./fixtures/official-font-pack.js";
import { defined } from "./helpers/assert-defined.js";
import { fontUpdateWorker, registration } from "./helpers/font-evidence.js";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pack-evidence-"));
  const path = join(root, "db");
  const db = new RendererDatabase(path);
  db.migrate();
  const other = new RendererDatabase(path);
  onTestFinished(() => {
    db.close();
    other.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.users.insertInvitation({
    id: "alice",
    displayName: "Alice",
    createdBy: "test",
    role: "admin",
    timestamp: "date",
  });
  const file = (hash: string) => join(root, "fonts", hash);
  const clean = (coordination = root) =>
    withBackupFontProtection(coordination, (ids) =>
      collectFonts(other.raw, root, ids, "2099", 100),
    );
  const evidence = () =>
    parsePackEvidence(
      other.raw.prepare("SELECT record_json FROM font_pack_evidence").get()
        ?.record_json,
    );
  return {
    db,
    other,
    root,
    file,
    clean,
    evidence,
    ...packGeneration(db, root),
  };
}

it("restores the signed graph but requires new application trust and an exact Worker load", async () => {
  const { db, start, root, evidence, revision, store } = fixture();
  const op = start();
  const [font] = await op.stage();
  expect(store.list("alice")).toEqual([]);
  expect((await store.diagnose("alice")).findings).toEqual([]);
  const index = evidence();
  expect(index.releases.map((r) => r.pin)).toEqual([good.pin, op.current.pin]);
  expect(index.releases[1]?.dependencies).toEqual([good.pin.subject]);
  expect(
    db.raw.prepare("SELECT font_id FROM font_pack_evidence").get()?.font_id,
  ).toBe(font);
  expect(() =>
    db.raw.exec("UPDATE font_pack_evidence SET record_json='{}'"),
  ).toThrow(/immutable/);
  expect(() => db.raw.exec("DELETE FROM font_pack_evidence")).toThrow(
    /retained/,
  );
  const rows = fontBackupRows(db.raw);
  expect(rows).toHaveLength(op.blobs.size + 4);
  const saved = join(root, "saved");
  mkdirSync(join(saved, "fonts"), { recursive: true });
  db.raw.prepare("VACUUM INTO ?").run(join(saved, "db"));
  for (const row of rows)
    copyFileSync(join(root, row.storagePath), join(saved, row.storagePath));
  const restored = new RendererDatabase(join(saved, "db"));
  try {
    restored.migrate();
    expect(fontBackupRows(restored.raw)).toEqual(rows);
    await verifyBackupPacks(restored.raw, saved);
    const updates = new FontUpdates(restored.raw);
    const activate = {
      id: op.id,
      action: "activate",
      expectedActive: null,
      revision: revision(),
    } as const;
    const worker = fontUpdateWorker();
    const load = vi.spyOn(worker, "loadAndVerify");
    await expect(
      updates.switchSelection(saved, activate, worker),
    ).rejects.toThrow();
    await expect(
      updates.switchSelection(
        saved,
        activate,
        worker,
        packSwitchVerifier({ pins: [op.current.pin], verify: verifyFixture }),
      ),
    ).rejects.toThrow();
    expect(load).not.toHaveBeenCalled();
    const verify = vi.fn(verifyFixture);
    const trust = packSwitchVerifier({ pins: op.source.pins, verify });
    const stale = fontUpdateWorker();
    stale.loadAndVerify = async (...args) => ({
      ...(await worker.loadAndVerify(...args)),
      nonce: "replay",
    });
    await expect(
      updates.switchSelection(saved, activate, stale, trust),
    ).rejects.toThrow();
    expect(restored.fonts.list("alice")).toEqual([]);
    await updates.switchSelection(saved, activate, worker, trust);
    expect(verify).toHaveBeenCalledTimes(4);
    expect(load).toHaveBeenCalledTimes(2);
    expect(restored.fonts.list("alice").map((row) => row.id)).toEqual([font]);
  } finally {
    restored.close();
  }
});

it("requires no pack index before reservation or after an unbound failure", () => {
  const { db, start, updates } = fixture();
  const op = start();
  expect(fontBackupRows(db.raw)).toEqual([]);
  updates.fail(op.id, "interrupted");
  expect(fontBackupRows(db.raw)).toEqual([]);
  expect(db.raw.prepare("SELECT * FROM font_pack_evidence").all()).toEqual([]);
});

it("rejects substitutions and missing references even with other copies of the same original", async () => {
  const { db, start, root, file, evidence } = fixture();
  const op = start();
  await op.stage();
  const index = evidence();
  for (const { sha256 } of index.blobs) {
    const path = file(sha256);
    const bytes = readFileSync(path);
    writeFileSync(path, Buffer.alloc(bytes.length));
    await expect(verifyBackupPacks(db.raw, root)).rejects.toThrow();
    writeFileSync(path, bytes);
  }
  const extra = structuredClone(index);
  const bytes = Buffer.from("not part of the signed graph");
  const blob = describeBlob(bytes);
  writeFileSync(file(blob.sha256), bytes);
  extra.blobs.push(blob);
  await expect(checkPackArchive(root, extra)).rejects.toThrow(/references/);
  const sql = String(
    db.raw
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE name='immutable_font_pack_evidence'",
      )
      .get()?.sql,
  );
  for (const path of [
    "$.releases[1].dependencies[0]",
    "$.releases[0].pin.sourceCommit",
    "$.blobs[0]",
  ]) {
    db.raw.exec("SAVEPOINT damage; DROP TRIGGER immutable_font_pack_evidence");
    db.raw
      .prepare(
        "UPDATE font_pack_evidence SET record_json=json_remove(record_json,?)",
      )
      .run(path);
    db.raw.exec(sql);
    expect(() => fontBackupRows(db.raw)).toThrow();
    db.raw.exec("ROLLBACK TO damage; RELEASE damage");
  }
  const retain = String(
    db.raw
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE name='retain_font_pack_evidence'",
      )
      .get()?.sql,
  );
  db.raw.exec(
    "DROP TRIGGER retain_font_pack_evidence; DELETE FROM font_pack_evidence",
  );
  db.raw.exec(retain);
  expect(() => fontBackupRows(db.raw)).toThrow(
    /Missing official font update evidence/,
  );
});

it("rejects an untrusted proof before any reservation even with a matching raw proof pin", async () => {
  const { db, start } = fixture();
  const op = start();
  const provenance = signed(op.current.claims, fixtureKey(2));
  op.current.detached.provenance = provenance;
  op.current.pin.bundle = describeBlob(provenance);
  await expect(op.stage()).rejects.toThrow(/signature/);
  expect(db.raw.prepare("SELECT * FROM font_versions").all()).toEqual([]);
  expect(db.raw.prepare("SELECT * FROM font_pack_evidence").all()).toEqual([]);
});

it("charges the index and additional blobs before publishing any files", async () => {
  const { db, root, start } = fixture();
  const op = start();
  const minimum = [...op.blobs.values()].reduce(
    (sum, b) => sum + b.byteLength,
    0,
  );
  const limited = new RendererFontStore(db, root, minimum, 0);
  await expect(op.stage(() => true, limited)).rejects.toMatchObject({
    code: "USER_STORAGE_QUOTA",
  });
  expect(readdirSync(join(root, "fonts"))).toEqual([]);
  expect(db.raw.prepare("SELECT * FROM font_pack_evidence").all()).toEqual([]);
  await op.stage();
  const size = fontBackupRows(db.raw).reduce((sum, b) => sum + b.size, 0);
  expect(db.jobs.storageUsageForUser("alice")).toBeGreaterThan(size);
});

it("reserves before writing, protects partial publication and retries interrupted cleanup", async () => {
  const { db, other, root, start, clean, file } = fixture();
  const op = start();
  let reserved = false;
  await expect(
    op.stage(() => {
      if (!other.raw.prepare("SELECT 1 FROM font_pack_evidence").get())
        return true;
      reserved = true;
      expect(fontBackupRows(other.raw)).toEqual([]);
      const names = readdirSync(join(root, "fonts"));
      return !names.includes(op.evidence.sha256);
    }),
  ).rejects.toThrow();
  expect(reserved).toBe(true);
  expect(readFileSync(file(op.evidence.sha256))).toEqual(
    op.read(op.evidence.sha256),
  );
  expect(fontBackupRows(db.raw)).toEqual([]);
  await clean();
  await clean();
  expect(readdirSync(join(root, "fonts"))).toEqual([]);
  expect(
    db.raw.prepare("SELECT 1 FROM font_pack_evidence").get(),
  ).toBeUndefined();
});

it("keeps a failed set for a proof-only lease and protects a shared dependency after release", async () => {
  const { db, root, start, clean, file, updates } = fixture();
  const op = start();
  await op.stage();
  const proof = op.current.pin.bundle.sha256;
  const lease = await protectBackupFiles(
    root,
    () => fontBackupRows(db.raw),
    () => ["font_" + proof],
  );
  try {
    updates.fail(op.id, "interrupted");
    await clean();
    for (const row of lease.files)
      expect(readFileSync(file(row.sha256))).toHaveLength(row.size);
    const next = start(2);
    await next.stage();
  } finally {
    await lease.release();
  }
  await clean();
  expect(readdirSync(join(root, "fonts")).sort()).toEqual(
    fontBackupRows(db.raw).map((row) => row.sha256),
  );
  expect(readFileSync(file(good.pin.bundle.sha256))).toEqual(
    good.detached.provenance,
  );
  await verifyBackupPacks(db.raw, root);
});

it("blocks retirement during a proof lease and resets grace for a staged dependency through failed-set cleanup", async () => {
  const { db, root, start, clean, updates, file } = fixture();
  const directory = retirementDirectory(root);
  const dependency = packGeneration(db, root, "alice", true);
  let active: string | null = null;
  const first = dependency.start();
  expect(first.current.pin).toEqual(good.pin);
  for (const version of [1, 2, 3]) {
    const op = version === 1 ? first : dependency.start(version);
    await op.stage();
    await updates.switchSelection(
      root,
      {
        action: "activate",
        id: op.id,
        expectedActive: active,
        revision: dependency.revision(),
      },
      fontUpdateWorker(),
      packSwitchVerifier(op.source),
    );
    active = op.id;
  }
  let elapsed = 0;
  const retention = new FontGenerationRetention(
    db.raw,
    directory,
    first.id,
    () => ({
      utc: Date.parse("2099-01-01T00:00:00.000Z") + elapsed,
      monotonic: BigInt(elapsed) * 1_000_000n,
    }),
  );
  const grace = 30 * 86_400_000;
  expect(await retention.observe()).toBe(false);
  const witness = db.raw
    .prepare("SELECT * FROM font_generation_retention")
    .get();
  expect(witness).toMatchObject({ operation_id: first.id });
  const lease = await protectBackupFiles(
    directory,
    () => [good.pin.bundle.sha256],
    (ids) => ids.map((hash) => "font_" + hash),
  );
  try {
    elapsed += grace;
    expect(await retention.observe()).toBe(false);
    expect(await retention.retireOffline(quiet)).toBe("blocked");
    expect(
      db.raw.prepare("SELECT * FROM font_generation_retention").get(),
    ).toEqual(witness);
  } finally {
    await lease.release();
  }
  expect(await retention.observe()).toBe(true);
  const collection = start();
  await collection.stage();
  expect(
    db.raw.prepare("SELECT 1 FROM font_generation_retention").get(),
  ).toBeUndefined();
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  expect(await retention.observe()).toBe(false);
  updates.fail(collection.id, "interrupted");
  elapsed += grace;
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  expect(await retention.observe()).toBe(false);
  await clean(directory);
  expect(await retention.observe()).toBe(false);
  elapsed += grace;
  expect(await retention.observe()).toBe(true);
  expect(readFileSync(file(good.pin.bundle.sha256))).toEqual(
    good.detached.provenance,
  );
  await verifyBackupPacks(db.raw, root);
  expect(await retention.retireOffline(quiet)).toBe("retired");
  expect(readFileSync(file(good.pin.bundle.sha256))).toEqual(
    good.detached.provenance,
  );
});

it("keeps last good, older and rolled back releases against collection in every blob role", async () => {
  const { db, root, start, clean, revision, updates, target, file } = fixture();
  const versions = [1, 2, 3];
  let active: string | null = null;
  const ops = [];
  for (const version of versions) {
    const op = start(version);
    await op.stage();
    await updates.switchSelection(
      root,
      {
        id: op.id,
        action: "activate",
        expectedActive: active,
        revision: revision(),
      },
      fontUpdateWorker(),
      packSwitchVerifier(op.source),
    );
    active = op.id;
    ops.push(op);
  }
  const before = fontBackupRows(db.raw);
  const second = defined(ops[1]);
  await updates.switchSelection(
    root,
    {
      id: second.id,
      action: "rollback",
      expectedActive: active,
      revision: revision(),
    },
    fontUpdateWorker(),
    packSwitchVerifier(second.source),
  );
  expect(updates.history(target).map((o) => o.role)).toEqual([
    "retained",
    "active",
    "last_good",
  ]);
  for (const row of before) {
    const legacy = {
      ...registration(),
      sha256: row.sha256,
      size: row.size,
      charge: row.size,
    };
    db.fonts.reserve(legacy);
    db.fonts.finish(legacy.id, "deleting");
    await clean();
    expect(readFileSync(file(row.sha256))).toHaveLength(row.size);
  }
  expect(fontBackupRows(db.raw)).toEqual(before);
  await verifyBackupPacks(db.raw, root);
});
