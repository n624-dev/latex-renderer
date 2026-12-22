import type { DatabaseSync } from "node:sqlite";

// Provisioning and account edits can also be part of a larger write transaction.
export function withWriteTransaction<T>(db: DatabaseSync, work: () => T): T {
  // SQLite resolves repeated savepoint names to the innermost matching one.
  const nested = db.isTransaction;
  db.exec(nested ? "SAVEPOINT repository_write" : "BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec(nested ? "RELEASE repository_write" : "COMMIT");
    return result;
  } catch (error) {
    if (nested) {
      db.exec("ROLLBACK TO repository_write");
      db.exec("RELEASE repository_write");
    } else db.exec("ROLLBACK");
    throw error;
  }
}
