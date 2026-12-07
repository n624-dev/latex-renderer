export const INITIAL_APPLICATION_UNITS: readonly string[];
export function requireInitialApplicationStopped(
  systemctl?: (...args: string[]) => string,
): void;
export function prepareServerApplication(): Promise<void>;
export function prepareServerSetupMutationLock(): Promise<void>;
export { prepareRuntimeMutationLockForPath } from "./mutation-lock.mjs";
