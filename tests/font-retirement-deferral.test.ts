import { expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import {
  protectBackupFiles,
  withBackupLeaseState,
} from "../deploy/scripts/backup-source-protection.mjs";
import {
  beginFontRetirementCheck,
  fontRetirementStatus,
  type FontRetirementDeferralReason,
} from "../packages/database/src/font-retirement-deferral.js";
import { deferralFixture as fixture } from "./fixtures/font-retirement-deferral.js";
import { quiet, retirementObserver } from "./fixtures/font-retirement.js";
import { defined } from "./helpers/assert-defined.js";

const empty = { collection: "disabled", lastDeferral: null };

it("keeps collection disabled and records only fixed reasons for real deferrals", async () => {
  const { db, begin, active, second, status, slot } = await fixture();
  expect(status()).toEqual(empty);
  begin(active)("backup_running");
  begin(second)("lease_unknown");
  expect(db.settings.get(slot)).toBeUndefined();
  const checkedAt = "2031-01-02T03:04:05.006Z";
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(checkedAt));
    for (const reason of [
      "writers_unknown",
      "legacy_writers_unknown",
      "upload_protection_unknown",
      "exclusion_unavailable",
      "run_record_unknown",
      "lease_unknown",
      "backup_running",
      "unknown",
    ] as const) {
      begin()(reason);
      expect(status()).toEqual({
        collection: "disabled",
        lastDeferral: { reason, checkedAt },
      });
    }
    begin()();
    expect(status()?.lastDeferral?.reason).toBe("unknown");
    const unexpected: string = "error /private/path";
    begin()(unexpected as FontRetirementDeferralReason);
    expect(status()?.lastDeferral).toEqual({ reason: "unknown", checkedAt });
    expect(JSON.stringify(db.settings.get(slot))).not.toMatch(
      /private|alice|updop_/,
    );
    expect(db.settings.listMutable().some((row) => row.key === slot)).toBe(
      false,
    );
  } finally {
    vi.useRealTimers();
  }
});

it("looks up the owner's retained operation beyond both history limits", async () => {
  const { db, provider, target, first, begin, status, slot } = await fixture();
  const other = provider.updates.create("bob", "debian-main", "collection");
  const { request } = provider.prepare(4);
  for (let i = 0; i < 51; i++) {
    const id = `updop_retry_${i}`;
    provider.updates.start(target, provider.revision(), { id, ...request });
    provider.updates.fail(id, "validation");
  }
  expect(provider.updates.history(target).some(({ id }) => id === first)).toBe(
    false,
  );
  begin()("exclusion_unavailable");
  beginFontRetirementCheck(db, "bob", target, first)("backup_running");
  beginFontRetirementCheck(db, "bob", other, first)("backup_running");
  expect(fontRetirementStatus(db, "bob", target)).toBeUndefined();
  expect(fontRetirementStatus(db, "alice", other)).toBeUndefined();
  expect(fontRetirementStatus(db, "bob", other)).toEqual(empty);
  expect(status()?.lastDeferral?.reason).toBe("exclusion_unavailable");
  expect(db.settings.get(slot)).toBeDefined();
});

it("orders overlapping checks by start across writers and generations, even with a clock reversal", async () => {
  const { db, path, activate, begin, second, first, status } = await fixture();
  await activate(4);
  const peer = new RendererDatabase(path);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2050-01-01"));
    begin()("writers_unknown");
    const older = begin(first, peer);
    expect(status()).toEqual(empty);
    const latest = begin(second);
    vi.setSystemTime(new Date("2030-01-01"));
    latest("run_record_unknown");
    latest("unknown");
    older("backup_running");
    expect(status(peer)?.lastDeferral).toEqual({
      reason: "run_record_unknown",
      checkedAt: "2030-01-01T00:00:00.000Z",
    });
    db.close();
    const reopened = new RendererDatabase(path, { readonly: true });
    try {
      expect(status(reopened)).toEqual(status(peer));
    } finally {
      reopened.close();
    }
    begin(first, peer);
    expect(status(peer)).toEqual(empty);
  } finally {
    vi.useRealTimers();
    peer.close();
  }
});

it("does not credit elapsed time, renew observations or revive stale reports", async () => {
  const { db, root, first, begin, status, activate } = await fixture();
  const { retention } = retirementObserver(db, root, first);
  expect(await retention.observe()).toBe(false);
  const witness = () =>
    db.raw.prepare("SELECT * FROM font_generation_retention").get();
  const original = defined(witness());
  begin()("backup_running");
  expect(witness()).toEqual(original);
  expect(status()?.lastDeferral?.reason).toBe("backup_running");
  const restart = retirementObserver(db, root, first);
  restart.advance();
  expect(await restart.retention.observe()).toBe(false);
  expect(status()).toEqual(empty);
  begin()("lease_unknown");
  expect(status()?.lastDeferral?.reason).toBe("lease_unknown");
  await activate(4);
  expect(status()).toEqual(empty);
  const stale = begin();
  db.settings.upsert(
    "lockdown_generation",
    "stop_restored",
    "host-restore",
    "date",
  );
  stale("writers_unknown");
  expect(status()).toEqual(empty);
});

it("hides a completed retirement immediately even when the last report remains on disk", async () => {
  const { db, root, first, begin, status, slot } = await fixture();
  // Refuse replacement starts so the previous report survives on disk.
  db.raw.exec(`CREATE TRIGGER reject_start BEFORE UPDATE ON system_settings
    WHEN NEW.updated_by='font-retirement' AND json_type(NEW.value_json)='text'
    BEGIN SELECT RAISE(ABORT,'full'); END`);
  const { retention, advance } = retirementObserver(db, root, first);
  expect(await retention.observe()).toBe(false);
  begin()("backup_running");
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  expect(status()?.lastDeferral?.reason).toBe("backup_running");
  advance();
  expect(await retention.retireOffline(quiet)).toBe("retired");
  expect(db.settings.get(slot)?.value_json).toContain("backup_running");
  expect(status()).toEqual(empty);
  begin()("unknown");
  expect(status()).toEqual(empty);
});

it("rejects damaged or extended records and never falls back to a prior reason", async () => {
  const { db, slot, begin, status } = await fixture();
  begin()("backup_running");
  begin()("writers_unknown");
  const row = defined(db.settings.get(slot));
  const overwrite = db.raw.prepare(
    "UPDATE system_settings SET value_json=?,updated_at=? WHERE key=?",
  );
  for (const value of [
    "{",
    row.value_json.replace("writers_unknown", "backup_running"),
    row.value_json.replace("writers_unknown", "sensitive path"),
    row.value_json.replace("}", ',"extra":true}'),
  ]) {
    overwrite.run(value, row.updated_at, slot);
    expect(status()?.lastDeferral).toBeFalsy();
  }
  overwrite.run(row.value_json, "2000-01-01T00:00:00.000Z", slot);
  expect(status()).toEqual(empty);
});

it("keeps a live backup intact across contention, nested calls and a failed result write", async () => {
  const { db, path, root, begin, status, slot } = await fixture();
  const peer = new RendererDatabase(path);
  peer.raw.exec("PRAGMA busy_timeout=0");
  try {
    db.transaction(() => {
      begin()("backup_running");
      begin(undefined, peer)("unknown");
    });
    expect(db.settings.get(slot)).toBeUndefined();
    const defer = begin();
    db.raw
      .exec(`CREATE TEMP TRIGGER reject_deferral BEFORE UPDATE ON system_settings
      WHEN NEW.updated_by='font-retirement' BEGIN SELECT RAISE(ABORT,'full'); END`);
    const backup = await protectBackupFiles(
      root,
      () => fontBackupRows(peer.raw),
      (files) => files.map(({ sha256 }) => "font_" + sha256),
    );
    try {
      defer("backup_running");
      expect(db.raw.isTransaction).toBe(false);
      expect(status()).toEqual(empty);
      expect(
        await withBackupLeaseState(root, (state) => state.hasActiveLease),
      ).toBe(true);
      expect(fontBackupRows(peer.raw)).toEqual(backup.files);
    } finally {
      await backup.release();
    }
  } finally {
    peer.close();
  }
});
