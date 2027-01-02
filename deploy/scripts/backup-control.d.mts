import type { MutationLock } from "./mutation-lock.mjs";
import type { BigIntStatsFs } from "node:fs";
import type * as filesystem from "node:fs/promises";
import type { BackupRetentionRun } from "./backup-retention.mjs";

export function serveBackupRequest(
  stream: import("node:stream").Readable,
  reply: (value: unknown) => void,
  retirementOptions?: Parameters<typeof withRetirementStatus>[1],
): Promise<void>;

export function withRetirementStatus(
  use: (status: object) => Promise<void>,
  options?: {
    admit?: () => Promise<MutationLock>;
    lock?: (directory: string) => Promise<MutationLock>;
    read?: () => Promise<object>;
  },
): Promise<void>;

export function handleBackupRequest(
  message: string,
  options?: {
    directory?: string;
    databasePath?: string;
    receiptPath?: string;
    coordinationDirectory?: string;
    retirement?: boolean;
    fs?: typeof filesystem;
    statfs?: (
      path: string,
      options: { bigint: true },
    ) => Promise<Pick<BigIntStatsFs, "bavail" | "bsize">>;
    now?: Date;
    log?: (line: string) => void;
    writeState?(
      path: string,
      state: BackupRetentionRun | { requestedAt: string },
    ): Promise<void>;
    backupSchedule?: () => Promise<string>;
    startWaiting?: () => boolean;
  },
): Promise<unknown>;

export function runVerification(
  verifyArchive: (archive: string, remaining: () => number) => Promise<void>,
  options?: {
    directory?: string;
    admit?: () => Promise<MutationLock>;
    lock?: (path: string) => Promise<MutationLock>;
    resources?: () => Promise<() => { reasons: string[] }>;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<void>;

export function backupSummary(directory: string): Promise<{
  latest: { archive: string; modifiedAt: string } | null;
  verified: boolean;
  automaticVerification?:
    "waiting" | "after_backup" | "no_key" | "disabled" | "unknown";
  verificationOutcome?: "failed" | "succeeded";
}>;
