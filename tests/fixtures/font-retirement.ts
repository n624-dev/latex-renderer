import {
  chmodSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import type { RendererDatabase } from "@latex-renderer/database";
import {
  backupRecords,
  processIdentity,
  saveWorkRecord,
} from "../../deploy/scripts/management-work.mjs";
import { withBackupFontProtection } from "../../deploy/scripts/backup-source-protection.mjs";
import { collectFonts } from "../../packages/database/src/font-cleanup.js";
import { FontGenerationRetention } from "../../packages/database/src/font-generation-retention.js";
import type {
  OfflineActivity,
  OfflineBackupEvidence,
} from "../../packages/database/src/font-retirement-exclusion.js";
import { day, idle } from "./scheduled-font-update.js";

const pins = new Map<string, Promise<OfflineBackupEvidence>>();

// Pin once at fixture setup, before starting any simulated writers. A retry
// must not silently trust a new directory or a different completion record.
export function retirementDirectory(root: string) {
  const directory = join(realpathSync(root), "coordination");
  if (pins.has(directory)) return directory;
  mkdirSync(directory);
  chmodSync(directory, 0o2770);
  writeFileSync(join(directory, "snapshot.lock"), "");
  const path = backupRecords(directory);
  if (
    !saveWorkRecord(path, "backup", {
      state: "finished",
      process: processIdentity(),
      trigger: null,
    })
  )
    throw new Error("Missing fixture completion");
  const finished = lstatSync(path, { bigint: true });
  const { uid, gid } = lstatSync(directory);
  const pin = open(directory, "r").then((handle) => ({
    trusted: { handle, rootUid: uid, gid },
    backupUid: uid,
    legacyWritersExited: () => true,
    allWritersParticipate: () => true,
    creationReadersExited: () => true,
    latestFinished: () => finished,
  }));
  pins.set(directory, pin);
  onTestFinished(async () => {
    pins.delete(directory);
    await (await pin).trusted.handle.close();
  });
  return directory;
}

export const quiet = {
  applicationState: () => idle,
  backupEvidence: (directory: string) =>
    pins.get(directory) ?? Promise.resolve(undefined),
  activeBackups: () => 0,
};

function fixtureClock() {
  let utc = Date.parse("2099-01-01T00:00:00.000Z");
  let monotonic = 0n;
  return {
    now: () => ({ utc, monotonic }),
    advance: (milliseconds = 30 * day, monotonicMs = milliseconds) => {
      utc += milliseconds;
      monotonic += BigInt(monotonicMs) * 1_000_000n;
    },
  };
}

export function retirementObserver(
  db: RendererDatabase,
  root: string,
  id: string,
) {
  const { now, advance } = fixtureClock();
  const directory = retirementDirectory(root);
  const retention = new FontGenerationRetention(db.raw, directory, id, now);
  return { retention, directory, advance };
}

export function collectFixtureFonts(
  db: RendererDatabase,
  storage: string,
  directory: string,
  limit: number,
) {
  return withBackupFontProtection(directory, (ids) => {
    if (db.raw.isTransaction)
      throw new Error("Cleanup requires a committed fixture");
    collectFonts(db.raw, storage, ids, "2099", limit);
  });
}

// One instance per open fixture. Drop the whole map on restart or restore.
export function retirementSession(
  db: RendererDatabase,
  root: string,
  storage = root,
) {
  const directory = retirementDirectory(root);
  const { now, advance } = fixtureClock();
  const observers = new Map<string, FontGenerationRetention>();
  function observer(id: string) {
    let current = observers.get(id);
    if (!current) {
      current = new FontGenerationRetention(db.raw, directory, id, now);
      observers.set(id, current);
    }
    return current;
  }
  return {
    directory,
    advance,
    observe: (id: string) => observer(id).observe(),
    async run(
      id: string,
      activity: OfflineActivity = quiet,
      afterCommit?: () => void | Promise<void>,
    ) {
      // Always ask the writer, including after a lost reply. An ordinary
      // observation cannot distinguish a sealed operation from a blocked one.
      const result = await observer(id).retireOffline(activity);
      if (result === "retired" || result === "already-retired") {
        observers.delete(id);
        await afterCommit?.();
        await collectFixtureFonts(db, storage, directory, 100);
      }
      return result;
    },
  };
}

export async function retireFixture(
  db: RendererDatabase,
  root: string,
  id: string,
) {
  const { retention, advance } = retirementObserver(db, root, id);
  await retention.observe();
  advance();
  return retention.retireOffline(quiet);
}
