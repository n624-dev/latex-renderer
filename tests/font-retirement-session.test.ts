import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { verifyBackupPacks } from "../deploy/scripts/backup-boundary.mjs";
import { acquireBackupRun } from "../deploy/scripts/backup-run-lock.mjs";
import { protectBackupFiles } from "../deploy/scripts/backup-source-protection.mjs";
import {
  backupRecords,
  processIdentity,
  saveWorkRecord,
} from "../deploy/scripts/management-work.mjs";
import { parsePackEvidence } from "../packages/database/src/font-pack-evidence.js";
import { validateFontUpdates } from "../packages/database/src/font-updates.js";
import { packGeneration } from "./fixtures/font-pack-generation.js";
import {
  deferralFixture,
  packActivator,
} from "./fixtures/font-retirement-deferral.js";
import { quiet, retirementSession } from "./fixtures/font-retirement.js";
import { file, good, original } from "./fixtures/official-font-pack.js";
import { idle } from "./fixtures/scheduled-font-update.js";
import { defined } from "./helpers/assert-defined.js";

const grace = 720 * 3_600_000;

function proofHash(db: RendererDatabase, id: string) {
  const index = db.raw
    .prepare("SELECT record_json FROM font_pack_evidence WHERE operation_id=?")
    .get(id);
  return defined(parsePackEvidence(index?.record_json).releases.at(-1)).pin
    .bundle.sha256;
}

it.each(["utc", "monotonic"])(
  "requires the last millisecond on %s independently for each operation",
  async (slow) => {
    const { db, root, first, second, active, activate, slot } =
      await deferralFixture();
    const fourth = await activate(4);
    const session = retirementSession(db, root);
    const dependency = packActivator(
      packGeneration(db, root, "alice", true),
      root,
    );
    const required = await dependency(1);
    await dependency(2);
    await dependency(3);
    expect(await session.observe(first)).toBe(false);
    for (const id of [required, active, fourth])
      expect(await session.observe(id)).toBe(false);
    session.advance(1);
    expect(await session.observe(second)).toBe(false);
    const utcGap = slow === "utc" ? 1 : 0;
    const monotonicGap = slow === "monotonic" ? 1 : 0;
    session.advance(grace - 1 - utcGap, grace - 1 - monotonicGap);
    expect(await session.run(first)).toBe("blocked");
    expect(db.settings.get(slot)).toBeUndefined();
    session.advance(utcGap, monotonicGap);
    for (const id of [required, active, fourth, second])
      expect(await session.run(id)).toBe("blocked");
    const path = (hash: string) => join(root, "fonts", hash);
    const proof = path(proofHash(db, first));
    expect(existsSync(proof)).toBe(true);
    expect(await session.run(first)).toBe("retired");
    expect(existsSync(proof)).toBe(false);
    session.advance(1);
    expect(await session.run(second)).toBe("retired");
    expect(await session.run(required)).toBe("blocked");
    expect(readFileSync(path(file.original.sha256))).toEqual(original);
    expect(readFileSync(path(good.pin.bundle.sha256))).toEqual(
      good.detached.provenance,
    );
    await verifyBackupPacks(db.raw, root);
    validateFontUpdates(db.raw);
  },
);

it("keeps the mature observation across update admission, contention and an unconfirmed publication", async () => {
  const { db, root, first, slot, status } = await deferralFixture();
  const session = retirementSession(db, root);
  const { directory } = session;
  const files = () => readdirSync(join(root, "fonts")).sort();
  const before = files();
  await session.observe(first);
  session.advance();
  expect(await session.observe(first)).toBe(true);
  expect(
    await session.run(first, {
      ...quiet,
      applicationState: () => ({ ...idle, activeOperationId: "busy" }),
    }),
  ).toBe("blocked");
  expect(db.settings.get(slot)).toBeUndefined();
  const held = await acquireBackupRun(directory);
  try {
    expect(await session.run(first)).toBe("blocked");
    expect(status()?.lastDeferral?.reason).toBe("exclusion_unavailable");
  } finally {
    await held.release();
  }
  const record = backupRecords(directory);
  expect(
    saveWorkRecord(record, "backup", {
      state: "finished",
      process: processIdentity(),
      trigger: null,
    }),
  ).toBe(true);
  const publication = lstatSync(record, { bigint: true });
  expect(await session.run(first)).toBe("blocked");
  expect(status()?.lastDeferral?.reason).toBe("run_record_unknown");
  expect(files()).toEqual(before);
  const evidence = defined(await quiet.backupEvidence(directory));
  evidence.latestFinished = () => publication;
  expect(await session.run(first)).toBe("retired");
  expect(status()?.lastDeferral).toBeNull();
  expect(files().length).toBeLessThan(before.length);
});

it("rolls back before unlink, restarts both clocks and retries a committed seal with a fresh proof lease", async () => {
  const { db, root, path, first, active, status } = await deferralFixture();
  const proof = proofHash(db, first);
  const files = () => readdirSync(join(root, "fonts")).sort();
  const before = files();
  expect(before).toContain(proof);
  const session = retirementSession(db, root);
  await session.observe(first);
  session.advance();
  const seal = "SELECT * FROM font_generation_retirements";
  await expect(
    session.run(first, {
      ...quiet,
      activeBackups: () => {
        if (db.raw.prepare(seal).get()) {
          expect(db.raw.isTransaction).toBe(true);
          expect(files()).toEqual(before);
          throw new Error("interrupt before commit");
        }
        return 0;
      },
    }),
  ).rejects.toThrow("interrupt before commit");
  expect(db.raw.prepare(seal).get()).toBeUndefined();
  expect(files()).toEqual(before);
  db.close();
  const reopened = new RendererDatabase(path);
  try {
    const retry = retirementSession(reopened, root);
    retry.advance(grace * 2);
    expect(await retry.run(first)).toBe("blocked");
    retry.advance(grace - 1);
    expect(await retry.run(first)).toBe("blocked");
    retry.advance(1);
    await expect(
      retry.run(first, quiet, () => {
        expect(reopened.raw.isTransaction).toBe(false);
        expect(files()).toEqual(before);
        throw new Error("lost reply");
      }),
    ).rejects.toThrow("lost reply");
    const saved = reopened.raw.prepare(seal).all();
    expect(saved).toMatchObject([{ operation_id: first }]);
    const pending = () =>
      reopened.raw
        .prepare("SELECT id FROM font_versions WHERE state='deleting'")
        .all();
    expect(pending()).toHaveLength(1);
    expect(await retry.run(active)).toBe("blocked");
    expect(files()).toEqual(before);
    const resume = retirementSession(reopened, root);
    let release: (() => Promise<void>) | undefined;
    try {
      expect(
        await resume.run(first, quiet, async () => {
          const lease = await protectBackupFiles(
            resume.directory,
            () => [proof],
            (ids) => ids.map((hash) => "font_" + hash),
          );
          release = () => lease.release();
        }),
      ).toBe("already-retired");
      expect(files()).toEqual(before);
      expect(pending()).toHaveLength(1);
    } finally {
      await release?.();
    }
    reopened.raw
      .exec(`CREATE TEMP TRIGGER stop_cleanup BEFORE DELETE ON font_versions
      BEGIN SELECT RAISE(ABORT, 'interrupt cleanup'); END`);
    await expect(resume.run(first)).rejects.toThrow("interrupt cleanup");
    expect(pending()).toHaveLength(1);
    expect(files()).toEqual(before);
    reopened.raw.exec("DROP TRIGGER stop_cleanup");
    expect(await resume.run(first)).toBe("already-retired");
    expect(files()).not.toContain(proof);
    expect(pending()).toEqual([]);
    expect(reopened.raw.prepare(seal).all()).toEqual(saved);
    expect(status(reopened)?.lastDeferral).toBeNull();
    validateFontUpdates(reopened.raw);
    await verifyBackupPacks(reopened.raw, root);
  } finally {
    reopened.close();
  }
});
