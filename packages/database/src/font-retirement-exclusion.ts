import { lstatSync, type BigIntStats } from "node:fs";
import { withExclusiveBackupRun } from "../../../deploy/scripts/backup-run-lock.mjs";
import { withBackupLeaseState } from "../../../deploy/scripts/backup-source-protection.mjs";
import {
  backupRecords,
  readWorkRecords,
} from "../../../deploy/scripts/management-work.mjs";
import type { FontRetirementDeferralReason as Reason } from "./font-retirement-deferral.js";

// The fixture knows all writers and observes publication independently.
// Never manufacture this evidence by opening the current paths on demand.
export interface OfflineBackupEvidence {
  trusted: Parameters<typeof withExclusiveBackupRun>[1];
  backupUid: number;
  legacyWritersExited(): boolean | undefined;
  allWritersParticipate(): boolean | undefined;
  uploadProtected(): boolean | undefined;
  latestFinished(): BigIntStats | undefined;
}

export interface OfflineActivity {
  applicationState(): unknown;
  backupEvidence?(
    directory: string,
  ): Promise<OfflineBackupEvidence | undefined>;
  // Older fixtures may supply an additional veto. Zero grants no permission.
  activeBackups?(coordination: string): number | undefined;
  onBackupDeferral?(reason: Reason): void | Promise<void>;
}

class Deferred extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}

function requireProof(reason: Reason, check: () => boolean | undefined) {
  try {
    if (check() === true) return;
  } catch {
    // An unavailable reader gives no evidence. Never report its contents.
  }
  throw new Deferred(reason);
}

function checkCoverage(evidence: OfflineBackupEvidence) {
  requireProof("legacy_writers_unknown", () => evidence.legacyWritersExited());
  requireProof("writers_unknown", () => evidence.allWritersParticipate());
  requireProof("upload_protection_unknown", () => evidence.uploadProtected());
}

function checkLeases(active: unknown, ids: ReadonlySet<string>) {
  if (active === true || ids.size > 0) throw new Deferred("backup_running");
  if (active !== false) throw new Deferred("lease_unknown");
}

function directoryVersion(directory: string) {
  try {
    return lstatSync(directory, { bigint: true }).ctimeNs;
  } catch {
    throw new Deferred("exclusion_unavailable");
  }
}

function sameRecord(a: BigIntStats, b: BigIntStats | undefined) {
  return (
    b !== undefined &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.ctimeNs === b.ctimeNs &&
    a.mtimeNs === b.mtimeNs &&
    a.size === b.size
  );
}

function checkRecord(
  directory: string,
  evidence: OfflineBackupEvidence,
  previous?: BigIntStats,
) {
  try {
    const path = backupRecords(directory);
    const uid = evidence.backupUid;
    if (!Number.isSafeInteger(uid) || uid < 0)
      throw new Deferred("run_record_unknown");
    const expected = evidence.latestFinished();
    const before = lstatSync(path, { bigint: true });
    const record = readWorkRecords(path, uid).backup;
    const after = lstatSync(path, { bigint: true });
    if (!sameRecord(before, after)) throw new Deferred("run_record_unknown");
    if (record?.state === "running") throw new Deferred("backup_running");
    if (
      record?.state === "finished" &&
      record.process &&
      Number.isSafeInteger(record.process.pid) &&
      record.process.pid > 0 &&
      typeof record.process.start === "string" &&
      /^\d+$/.test(record.process.start) &&
      (record.trigger === null ||
        (typeof record.trigger === "number" &&
          Number.isFinite(record.trigger) &&
          record.trigger >= 0)) &&
      sameRecord(after, expected) &&
      (!previous || sameRecord(after, previous))
    )
      return after;
  } catch (error) {
    if (error instanceof Deferred) throw error;
  }
  throw new Deferred("run_record_unknown");
}

async function readEvidence(directory: string, activity: OfflineActivity) {
  try {
    const evidence = await activity.backupEvidence?.(directory);
    if (evidence) return evidence;
  } catch {
    throw new Deferred("unknown");
  }
  throw new Deferred("legacy_writers_unknown");
}

// The callback must complete the independent transaction synchronously.
// Only a fixed reason may escape a refused admission or rolled-back attempt.
export async function withRetirementExclusion<T extends string>(
  coordination: string | undefined,
  activity: OfflineActivity,
  work: (leases: ReadonlySet<string>, recheck: () => void) => T,
  report?: (reason: Reason) => void,
): Promise<T | "blocked"> {
  try {
    if (!coordination) throw new Deferred("exclusion_unavailable");
    const directory = coordination;
    const evidence = await readEvidence(directory, activity);
    checkCoverage(evidence);
    const result = await withExclusiveBackupRun(
      directory,
      evidence.trusted,
      async (current) => {
        const version = directoryVersion(directory);
        const checked = await withBackupLeaseState(
          directory,
          (state, guardCurrent) => {
            let record: BigIntStats | undefined;
            function recheck() {
              checkCoverage(evidence);
              requireProof(
                "exclusion_unavailable",
                () => current() && guardCurrent(),
              );
              record = checkRecord(directory, evidence, record);
              checkLeases(state.hasActiveLease, state.protectedIds);
              if (!current() || !guardCurrent())
                throw new Deferred("exclusion_unavailable");
              // The guard excludes registration. Also refuse directory changes
              // during the scan or transaction, including unexpected new names.
              if (directoryVersion(directory) !== version)
                throw new Deferred("lease_unknown");
            }
            recheck();
            return work(state.protectedIds, () => {
              if (activity.activeBackups) {
                const count = activity.activeBackups(directory);
                if (count !== 0)
                  throw new Deferred(
                    count !== undefined && count > 0
                      ? "backup_running"
                      : "unknown",
                  );
              }
              recheck();
            });
          },
          () => {
            throw new Deferred("exclusion_unavailable");
          },
        );
        if (checked === undefined) throw new Deferred("lease_unknown");
        return checked;
      },
    );
    if (result === undefined) throw new Deferred("exclusion_unavailable");
    return result;
  } catch (error) {
    if (!(error instanceof Deferred)) throw error;
    try {
      report?.(error.reason);
      await activity.onBackupDeferral?.(error.reason);
    } catch {
      // Reporting is independent and cannot trigger a retry.
    }
    return "blocked";
  }
}
