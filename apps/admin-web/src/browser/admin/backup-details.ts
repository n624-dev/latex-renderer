import type { AdminMessage } from "../../admin-messages.js";

export function archiveVerificationLabel(
  state: string | undefined,
  outcome: unknown,
): AdminMessage {
  if (state === "waiting") return "backupVerificationWaiting";
  if (state === "running") return "backupChecking";
  if (state === "failed" && outcome === "failed")
    return "backupVerificationFailed";
  if (state === "unknown" || state === "failed" || state === undefined)
    return "unknown";
  return "backupUnverified";
}

export interface BackupDetails {
  backupFailure?: unknown;
  nextBackupAt?: unknown;
}

const reasons = {
  insufficient_space: "backupFailureSpace",
  timeout: "backupFailureTimeout",
  mismatch: "backupFailureMismatch",
  key: "backupFailureKey",
  conflict: "backupFailureConflict",
  data_growth: "backupFailureDataGrowth",
  other: "backupFailureOther",
} as const satisfies Record<string, AdminMessage>;

export function backupReason(value: unknown) {
  return typeof value === "string" && Object.hasOwn(reasons, value)
    ? reasons[value as keyof typeof reasons]
    : undefined;
}

export function backupTime(value: unknown) {
  return typeof value === "string" &&
    value.length === 24 &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
    ? value
    : undefined;
}
