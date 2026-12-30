import type { DatabaseSync } from "node:sqlite";

export function projectSourceRows(database: DatabaseSync): Array<{
  id: string;
  storage_key: string;
  size: number;
  sha256: string;
}>;
export function fontBackupRows(database: DatabaseSync): Array<{
  storagePath: string;
  sha256: string;
  size: number;
}>;
export function verifyBackupPacks(
  database: DatabaseSync,
  root: string,
): Promise<void>;
