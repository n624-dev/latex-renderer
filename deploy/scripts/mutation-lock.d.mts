export interface MutationLock {
  release(): Promise<void>;
}

export function readMutationIdentity(
  pid: number | string,
  fd: number | string,
): Promise<import("node:fs").BigIntStats | null>;

export function acquireMutationLockForPath(
  lockPath: string,
): Promise<MutationLock>;

export const RESTORE_STATE: string;
export function restoreInProgress(
  state: string,
  privileged: boolean,
): Promise<boolean>;
export function guardHostMutation<T extends MutationLock>(
  lock: T,
  state?: string,
  privileged?: boolean,
): Promise<T>;

export function withHostMutationLock<T>(
  operation: () => Promise<T>,
): Promise<T>;
export function acquireMutationLock(options?: {
  waitSeconds?: number;
  restore?: boolean;
}): Promise<MutationLock & { fd: number }>;
export function acquireMutationLockOnHandle(
  handle: import("node:fs/promises").FileHandle,
  options?: { shared?: boolean; waitSeconds?: number },
): Promise<MutationLock & { fd: number }>;

export const HOST_MUTATION_DIRECTORY: string;
export const HOST_SOCKET_DIRECTORY: string;
export function applicationRuntimeGroup(): number;
export function openHostMutationLockForPath(
  directory: string,
  rootUid: number,
): Promise<import("node:fs/promises").FileHandle>;
export function prepareRuntimeMutationLockForPath(
  directory: string,
  identity: { rootUid: number; gid: number },
): Promise<void>;
