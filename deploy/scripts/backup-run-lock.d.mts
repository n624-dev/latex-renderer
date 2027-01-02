import type { FileHandle } from "node:fs/promises";
import type { MutationLock } from "./mutation-lock.mjs";
import type { BackupFailure, WorkRecord } from "./management-work.mjs";

export function saveBackupProgress(
  path: string,
  record: WorkRecord,
  options?: { claim?: boolean; failure?: BackupFailure | null },
): Promise<boolean>;

export function creationReadersExited(group?: string): Promise<boolean>;

export function backupCompletion(
  fd: number,
  invocationId: string,
  output: string,
  generation: string,
  readersExited: boolean,
  slotId: string | null,
):
  | {
      invocationId: string;
      archive: string;
      generation: string;
      readersExited: boolean;
      published: string[];
      readyAt: string;
      slotId: string | null;
      directory: string[];
      release: string[];
    }
  | undefined;

export function acquireBackupRun(
  directory: string,
): Promise<MutationLock & { fd: number }>;

export function withExclusiveBackupRun<T>(
  directory: string | undefined,
  trusted: { handle: FileHandle; rootUid: number; gid: number } | undefined,
  use: (current: () => boolean) => T | Promise<T>,
): Promise<T | undefined>;
