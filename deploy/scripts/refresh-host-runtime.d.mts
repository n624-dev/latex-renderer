import type { InheritedMutationLock } from "./inherited-mutation-lock.mjs";

export function tryAcquireHostRuntimeActivation(
  root: string,
  databasePath: string | null,
): Promise<InheritedMutationLock | undefined>;
