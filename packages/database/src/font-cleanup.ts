import { closeSync, constants, fsyncSync, openSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { withWriteTransaction } from "./write-transaction.js";

const expired = "(state='deleting' OR (state='staging' AND expires_at<=?))";

// Caller holds the backup snapshot guard. Each unlink and final reference
// check is fenced against publication by the same SQLite write lock.
export function collectFonts(
  db: DatabaseSync,
  root: string,
  protectedIds: ReadonlySet<string>,
  now: string,
  limit: number,
) {
  const candidates = db
    .prepare(
      `SELECT id,sha256 FROM font_versions
    WHERE ${expired} AND sha256 NOT IN (SELECT substr(value,6) FROM json_each(?) WHERE value GLOB 'font_*')
    ORDER BY created_at LIMIT ?`,
    )
    .all(now, JSON.stringify([...protectedIds]), limit);
  if (!candidates.length) return;
  let directory: number | undefined;
  try {
    try {
      directory = openSync(
        join(root, "fonts"),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    for (const { id, sha256 } of candidates) {
      if (
        typeof id !== "string" ||
        !/^font_[a-f0-9]{32}$/.test(id) ||
        typeof sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(sha256)
      )
        throw new Error("Invalid font storage identity");
      withWriteTransaction(db, () => {
        if (
          !db
            .prepare(
              `DELETE FROM font_versions WHERE id=? AND sha256=? AND ${expired}`,
            )
            .run(id, sha256, now).changes
        )
          return;
        if (directory === undefined) return;
        const path = `/proc/self/fd/${directory}/`;
        rmSync(path + id, { force: true });
        if (
          !db.prepare("SELECT 1 FROM font_versions WHERE sha256=?").get(sha256)
        )
          rmSync(path + sha256, { force: true });
        fsyncSync(directory);
      });
    }
  } finally {
    if (directory !== undefined) closeSync(directory);
  }
}
