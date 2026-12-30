import type { FileHandle } from "node:fs/promises";
import type { MutationLock } from "./mutation-lock.mjs";

export function acquireBackupRun(
  directory: string,
): Promise<MutationLock & { fd: number }>;

export function withExclusiveBackupRun<T>(
  directory: string | undefined,
  trusted: { handle: FileHandle; rootUid: number; gid: number } | undefined,
  use: (current: () => boolean) => T | Promise<T>,
): Promise<T | undefined>;
