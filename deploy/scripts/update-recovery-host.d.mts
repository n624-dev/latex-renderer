import type { RecoveryStore, RecoveryPoint } from "./update-recovery.mjs";
export function withQuiescedRecovery<T>(
  options: {
    store: RecoveryStore;
    create: () => Promise<RecoveryPoint>;
    inspect?: (unit: string) => boolean;
    run?: (...args: string[]) => unknown;
    owner?: (
      pid?: number,
    ) => Promise<{ pid: number; start: string; boot: string }>;
    preflight?: () => Promise<void> | void;
    zipIntake?: {
      releasePath: string;
      storage: string;
      run?: (
        command: string,
        args: readonly string[],
        options: import("node:child_process").ExecFileSyncOptions,
      ) => unknown;
    };
    holdAgent?: () => Promise<(() => Promise<void>) | undefined>;
  },
  action: (point: RecoveryPoint) => Promise<T>,
): Promise<T>;
export function holdStoppedAgent(
  run?: (...args: string[]) => string,
  directory?: string,
): Promise<(() => Promise<void>) | undefined>;
export function withHostRecovery<T>(
  action: (point: RecoveryPoint | null) => Promise<T>,
  options?: { requireNormalMaintenance?: boolean },
): Promise<T>;
export function assertNormalMaintenanceForDeployment(
  databasePath?: string,
): Promise<void>;
export function wasIngressActiveBeforeSnapshot(options?: {
  readJournal?: () => Promise<unknown>;
  owner?: (
    pid: number,
  ) => Promise<{ pid: number; boot: string; start: string }>;
}): Promise<boolean>;
