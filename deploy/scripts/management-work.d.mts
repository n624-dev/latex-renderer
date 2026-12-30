import type { PsiLimit } from "../../packages/server-setup-core/src/psi-limit.mjs";
import type {
  PsiReading,
  ResourceWaitReason,
  readHostResources,
} from "./host-resources.mjs";

export type ScheduledWork =
  "backup" | "tex_update" | "image_cleanup" | "cleanup_follow_up";
export type WorkWaitReason = ResourceWaitReason | "management_work_active";
export const scheduledWork: Readonly<
  Record<
    ScheduledWork,
    { waitMs: number; memoryBytes?: number; freesStorage?: boolean }
  >
>;
export const backupCoordinationDirectory: string;
export const imageManagerStateDirectory: string;
export const backupTimerStamp: string;
export function backupRecords(directory?: string): string;
export function cleanupRecords(directory?: string): string;
export function imageRecords(directory?: string): string;
export function readPsiLimits(
  databasePath: string,
  environment: Readonly<Record<string, string | undefined>>,
): { memory: PsiLimit; io: PsiLimit };

interface PressureFailure {
  status: PsiReading["status"];
  failingSince?: string | undefined;
}
export interface StartCheckResult {
  /** Every unmet condition. */
  reasons: WorkWaitReason[];
  memoryPsi: PressureFailure;
  ioPsi: PressureFailure;
}
export interface ProcessIdentity {
  pid: number;
  start: string | undefined;
}
export interface WorkRecord extends Partial<StartCheckResult> {
  state: "waiting" | "running" | "finished";
  since?: string;
  until?: string;
  checkedAt?: string;
  trigger?: number | null;
  process?: ProcessIdentity | null;
}
export function createStartCheck(options: {
  environment: Readonly<Record<string, string | undefined>>;
  databasePath: string;
  storagePath?: string;
  previous?: WorkRecord | undefined;
  otherWork?: () => boolean;
  read?: typeof readHostResources;
  now?: () => number;
}): (work: ScheduledWork) => StartCheckResult;
export function decideStart(
  work: ScheduledWork,
  result: Pick<StartCheckResult, "reasons">,
  since: string | undefined,
  now?: number,
): { outcome: "ready" | "limit" | "wait"; since: string; until: string };
export function waitForStart(options: {
  work: ScheduledWork;
  check: (work: ScheduledWork) => Pick<StartCheckResult, "reasons">;
  /** Records the wait. Work starts at once if this returns false. */
  onWait: (result: Pick<StartCheckResult, "reasons">) => boolean;
  requested?: AbortSignal;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>;
}): Promise<{
  outcome: "ready" | "requested" | "limit" | "unrecorded";
  reasons: WorkWaitReason[];
}>;
export function readWorkRecords(
  path: string,
  expectedUid?: number,
): Partial<Record<ScheduledWork, WorkRecord>> & { backupFailure?: unknown };
export function saveWorkRecord(
  path: string,
  work: "backupFailure",
  record: {
    invocationId: string;
    reason:
      | "insufficient_space"
      | "data_growth"
      | "timeout"
      | "mismatch"
      | "key"
      | "conflict"
      | "other";
  } | null,
): boolean;
export function saveWorkRecord(
  path: string,
  work: ScheduledWork,
  record: WorkRecord | null,
): boolean;
export function processIdentity(pid?: number): ProcessIdentity | null;
export function backupIsRunning(directory?: string): boolean;
export function requestWaitingBackup(
  directory?: string,
  options?: {
    readCgroup?: (pid: number) => string;
    signal?: (pid: number, signal: "SIGCONT") => boolean;
  },
): boolean;
export function backupWasRequested(path: string, trigger: number): boolean;
export function backupTimerTrigger(
  previous: WorkRecord | undefined,
  options?: { path?: string; now?: number },
): number | null;
export function imageOperationIsRunning(
  directory?: string,
  now?: number,
): boolean;

export interface WaitingWork {
  work: ScheduledWork;
  since: string;
  until: string;
  checkedAt: string;
  reasons: WorkWaitReason[];
}
export function waitingWork(options?: {
  coordinationDirectory?: string | undefined;
  imageStateDirectory?: string | undefined;
  now?: number;
}): WaitingWork[];
