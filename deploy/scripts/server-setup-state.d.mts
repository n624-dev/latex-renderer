import type { DatabaseSync } from "node:sqlite";
export const setupDatabasePath: string;
export function readSetupDatabase<T>(
  path: string,
  read: (db: DatabaseSync) => T,
): T;
export function readSetupRuntimeOverrides(
  limits: {
    maxQueueLength: number;
    maxUserStorageBytes: number;
  },
  path?: string,
): Promise<Record<string, number | null>>;
