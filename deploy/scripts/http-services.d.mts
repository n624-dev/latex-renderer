export const HTTP_SERVICE_PORTS: Readonly<Record<string, number>>;
export const HTTP_SERVICE_UNITS: readonly string[];
export function httpSocketUnit(unit: string): string | undefined;
export interface HttpServiceState {
  service: string;
  state: string;
  operational: boolean;
  active: boolean;
  managed: boolean;
}
export interface HttpServicesSnapshot {
  managed: boolean;
  services: HttpServiceState[];
}
export function httpServicesSnapshot(): HttpServicesSnapshot;
export function readHttpServicesSnapshot(): Promise<HttpServicesSnapshot>;
export function httpServiceStatus(
  unit: string,
  options?: { run?: (...args: string[]) => string; aliases?: boolean },
): HttpServiceState;
export function supportsHttpActivation(source?: string): boolean;
export function supportsWorkerActivation(source?: string): boolean;
export function workerActivationEnabled(options?: {
  source?: string;
  values?: NodeJS.ProcessEnv;
}): boolean;
export function httpActivationEnabled(options?: {
  source?: string;
  values?: NodeJS.ProcessEnv;
}): boolean;
export function controlService(
  action: string,
  unit: string,
  options?: {
    run?: (...args: string[]) => string;
    source?: string;
    values?: NodeJS.ProcessEnv;
    enabled?: boolean;
    selectedOnly?: boolean;
  },
): string;
export function controlServices(
  action: string,
  units: readonly string[],
  options?: {
    run?: (...args: string[]) => string;
    enabledFor?: (unit: string) => boolean;
  },
): void;
export function refreshTimerGuard(
  run: (...args: string[]) => string,
  settingsRoot?: string,
): Disposable & {
  pause(units?: readonly string[], selectedOnly?: boolean): void;
  resume(): void;
};
export function prepareHttpActivation(
  source: string,
  options?: {
    run?: (...args: string[]) => string;
    unitRoot?: string;
    values?: NodeJS.ProcessEnv;
    units?: readonly string[];
    preserveUpdater?: boolean;
    validateCompact?: () => unknown;
  },
): { enabled: boolean };
export function prepareIdleActivation(
  source: string,
  options?: NonNullable<Parameters<typeof prepareHttpActivation>[1]> & {
    beforeStart?: boolean;
  },
): void;
export function deploymentUpdater(
  action: string,
  expectedPid?: string,
  options?: {
    run?: (...args: string[]) => string;
    source?: string;
    values?: NodeJS.ProcessEnv;
    parentMutationLock?: string;
  },
): string;
export function reconcileHttpServices(options?: {
  source?: string;
  run?: (...args: string[]) => string;
  settingsRoot?: string;
  unitRoot?: string;
  values?: NodeJS.ProcessEnv;
  acquire?: () => Promise<{ release(): Promise<void> }>;
  configureEngine?: (compact: boolean) => void;
  journal?: (args: string[], timeoutMs: number) => string;
  now?: () => number;
}): Promise<{ enabled: boolean }>;
export function resumeFailureReason(error: unknown): string;
export const RESUME_DIAGNOSTIC_BUDGET_MS: number;
export function verifyIdleActivation(options?: {
  source?: string;
  run?: (...args: string[]) => string;
  values?: Record<string, string>;
}): void;
