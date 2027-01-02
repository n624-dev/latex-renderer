import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  fontRetirementStatus,
  RendererDatabase,
} from "@latex-renderer/database";
import {
  acquireBackupRun,
  withExclusiveBackupRun,
} from "../deploy/scripts/backup-run-lock.mjs";
import {
  protectBackupFiles,
  withBackupLeaseState,
} from "../deploy/scripts/backup-source-protection.mjs";
import {
  backupRecords,
  processIdentity,
  saveWorkRecord,
} from "../deploy/scripts/management-work.mjs";
import { acquireMutationLockForPath } from "../deploy/scripts/mutation-lock.mjs";
import { deferralFixture } from "./fixtures/font-retirement-deferral.js";
import { quiet, retirementObserver } from "./fixtures/font-retirement.js";
import { defined } from "./helpers/assert-defined.js";

const missing = { applicationState: quiet.applicationState };
const empty = { collection: "disabled", lastDeferral: null };

async function ready() {
  const f = await deferralFixture();
  const observer = retirementObserver(f.db, f.root, f.first);
  expect(await observer.retention.observe()).toBe(false);
  expect(await observer.retention.retireOffline(missing)).toBe("blocked");
  expect(f.db.settings.get(f.slot)).toBeUndefined();
  observer.advance();
  const evidence = defined(await quiet.backupEvidence(observer.directory));
  const reason = () => f.status()?.lastDeferral?.reason;
  return { ...f, ...observer, evidence, reason };
}

it("commits a private start before admission, preserves observations and clears on retry", async () => {
  const { db, root, target, active, second, slot, status, retention, reason } =
    await ready();
  const row = () => db.settings.get(slot);
  expect(await retention.observe()).toBe(true);
  expect(row()).toBeUndefined();
  // The decision connection cannot write this setting.
  db.raw.exec(`CREATE TEMP TRIGGER reject_local BEFORE INSERT ON system_settings
    WHEN NEW.updated_by='font-retirement' BEGIN SELECT RAISE(ABORT,'local'); END`);
  db.raw
    .exec(`INSERT INTO document_probes(id,user_id,runtime_image,fingerprint,input_json,status,requested_at,expires_at)
      VALUES ('busy','alice','test',printf('%064d',0),'{}','running','date','expiry')`);
  expect(await retention.retireOffline(missing)).toBe("blocked");
  expect(row()).toBeUndefined();
  db.raw.exec("DELETE FROM document_probes");
  expect(await retention.retireOffline(missing)).toBe("blocked");
  expect(reason()).toBe("legacy_writers_unknown");
  expect(fontRetirementStatus(db, "bob", target)).toBeUndefined();
  const saved = row();
  for (const id of [active, second]) {
    expect(
      await retirementObserver(db, root, id).retention.retireOffline(missing),
    ).toBe("blocked");
  }
  expect(await retention.observe()).toBe(true);
  expect(row()).toEqual(saved);
  let pending: unknown;
  expect(
    await retention.retireOffline({
      ...quiet,
      backupEvidence: () => {
        pending = status();
        throw new Error("private detail");
      },
    }),
  ).toBe("blocked");
  expect(pending).toEqual(empty);
  expect(reason()).toBe("unknown");
  expect(row()?.value_json).not.toContain("private");
  expect(await retention.retireOffline(quiet)).toBe("retired");
  expect(status()).toEqual(empty);
  const completed = row();
  expect(await retention.retireOffline(quiet)).toBe("already-retired");
  expect(await retention.retireOffline(missing)).toBe("blocked");
  expect(row()).toEqual(completed);
});

it("distinguishes busy locks, active leases, unconfirmed completion and a running record", async () => {
  const { directory, retention, evidence, reason } = await ready();
  for (const lock of [
    () => acquireBackupRun(directory),
    () => acquireMutationLockForPath(join(directory, "snapshot.lock")),
  ]) {
    const held = await lock();
    try {
      expect(await retention.retireOffline(quiet)).toBe("blocked");
      expect(reason()).toBe("exclusion_unavailable");
    } finally {
      await held.release();
    }
  }
  const lease = await protectBackupFiles(
    directory,
    () => [],
    () => [],
  );
  try {
    expect(await retention.retireOffline(quiet)).toBe("blocked");
    expect(reason()).toBe("backup_running");
  } finally {
    await lease.release();
  }
  expect(
    await retention.retireOffline({
      ...quiet,
      backupEvidence: () =>
        Promise.resolve({ ...evidence, latestFinished: () => undefined }),
    }),
  ).toBe("blocked");
  expect(reason()).toBe("run_record_unknown");
  expect(
    saveWorkRecord(backupRecords(directory), "backup", {
      state: "running",
      process: processIdentity(),
      trigger: null,
    }),
  ).toBe(true);
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  expect(reason()).toBe("backup_running");
});

it("publishes once after rolling back the seal and releasing both locks", async () => {
  const { db, directory, retention, evidence, reason } = await ready();
  const sealed = () =>
    db.raw.prepare("SELECT 1 FROM font_generation_retirements").get();
  const observed: unknown[] = [];
  const notify = vi.fn(async () => {
    observed.push(
      db.raw.isTransaction,
      sealed(),
      reason(),
      await withExclusiveBackupRun(directory, evidence.trusted, () =>
        withBackupLeaseState(directory, (state) => !state.hasActiveLease),
      ),
    );
    throw new Error("observer unavailable");
  });
  expect(
    await retention.retireOffline({
      ...quiet,
      backupEvidence: () =>
        Promise.resolve({
          ...evidence,
          creationReadersExited: () => !sealed(),
        }),
      onBackupDeferral: notify,
    }),
  ).toBe("blocked");
  expect(notify.mock.calls).toEqual([["upload_protection_unknown"]]);
  expect(observed).toEqual([
    false,
    undefined,
    "upload_protection_unknown",
    true,
  ]);
  expect(await retention.retireOffline(quiet)).toBe("retired");
});

it("keeps a backup live across a busy start and a failed report", async () => {
  const { db, path, directory, retention, status, slot } = await ready();
  const peer = new RendererDatabase(path);
  db.raw.exec("PRAGMA busy_timeout=4321");
  const lease = await protectBackupFiles(
    directory,
    () => [],
    () => [],
  );
  try {
    peer.raw.exec("BEGIN IMMEDIATE");
    expect(await retention.retireOffline(quiet)).toBe("blocked");
    expect(db.settings.get(slot)).toBeUndefined();
    peer.raw.exec("ROLLBACK");
    expect(db.raw.prepare("PRAGMA busy_timeout").get()?.timeout).toBe(4321);
    expect(
      await retention.retireOffline({
        ...quiet,
        backupEvidence: (dir) => {
          peer.raw.exec("BEGIN IMMEDIATE");
          return quiet.backupEvidence(dir);
        },
      }),
    ).toBe("blocked");
    expect(peer.raw.isTransaction).toBe(true);
    peer.raw.exec("ROLLBACK");
    expect(db.settings.get(slot)).toBeDefined();
    expect(status()).toEqual(empty);
    expect(
      await withBackupLeaseState(directory, (state) => state.hasActiveLease),
    ).toBe(true);
    expect(await retention.retireOffline(quiet)).toBe("blocked");
    expect(status()?.lastDeferral?.reason).toBe("backup_running");
  } finally {
    peer.close();
    await lease.release();
  }
});

it("discards interrupted, superseded and retargeted reports", async () => {
  const { db, root, first, retention, status, reason, activate } =
    await ready();
  expect(await retention.retireOffline(missing)).toBe("blocked");
  await expect(
    retention.retireOffline({
      ...quiet,
      activeBackups: () => {
        throw new Error("interrupted");
      },
    }),
  ).rejects.toThrow("interrupted");
  expect(status()).toEqual(empty);
  const retry = retirementObserver(db, root, first);
  await retry.retention.observe();
  retry.advance();
  expect(
    await retry.retention.retireOffline({
      ...quiet,
      backupEvidence: async () => {
        await retry.retention.retireOffline(missing);
        throw new Error("older");
      },
    }),
  ).toBe("blocked");
  expect(reason()).toBe("legacy_writers_unknown");
  let changed = false;
  expect(
    await retry.retention.retireOffline({
      ...quiet,
      backupEvidence: async () => {
        await activate(4);
        changed = true;
        return undefined;
      },
    }),
  ).toBe("blocked");
  expect(changed).toBe(true);
  expect(status()).toEqual(empty);
});
