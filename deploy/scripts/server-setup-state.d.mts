import type { DatabaseSync } from "node:sqlite";
import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
export const setupDatabasePath: string;
export function readSetupDatabase<T>(
  path: string,
  read: (db: DatabaseSync) => T,
): T;
export function readSetupRuntimeOverrides(
  review: Pick<ServerSetupReview, "runtime" | "operator">,
  path?: string,
): Promise<Record<string, number | null>>;
