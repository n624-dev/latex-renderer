import type { InheritedMutationLock } from "./inherited-mutation-lock.mjs";

export function tryAcquireHostRuntimeActivation(
  root: string,
  databasePath: string | null,
): Promise<InheritedMutationLock | undefined>;

export function waitForUpdateManagerSocket(options?: {
  systemctl?: (command: string, args: string[]) => void;
  inspect?: (path: string) => Promise<{ isSocket(): boolean } | undefined>;
  sleep?: (milliseconds: number) => Promise<void>;
}): Promise<void>;

export function cleanGenerations(
  keep: string[],
  root?: string,
  uid?: number,
  beforeCollection?: () => Promise<void>,
): Promise<void>;
