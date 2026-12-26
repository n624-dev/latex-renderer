export interface MutationLock {
  release(): Promise<void>;
}

export function acquireMutationLockForPath(
  lockPath: string,
): Promise<MutationLock>;

export function acquireMutationLock(options?: {
  waitSeconds?: number;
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
