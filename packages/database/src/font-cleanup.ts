import { closeSync, constants, fsyncSync, openSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { registrationBlobs } from "./font-evidence.js";
import { withWriteTransaction } from "./write-transaction.js";

const collectible = `(state='deleting' OR (state='staging' AND expires_at<=?))
    AND NOT EXISTS (SELECT 1 FROM job_fonts WHERE font_id=font_versions.id)
    AND NOT EXISTS (SELECT 1 FROM font_update_registrations WHERE font_id=font_versions.id)
    AND NOT EXISTS (SELECT 1 FROM revision_fonts WHERE font_id=font_versions.id)`;

// Caller holds the backup snapshot guard. Each unlink and final reference
// check is fenced against publication by the same SQLite write lock.
export function collectFonts(
  db: DatabaseSync,
  root: string,
  protectedIds: ReadonlySet<string>,
  now: string,
  limit: number,
) {
  const leased = [...protectedIds].filter((id) => id.startsWith("font_"));
  // Exclude whole registrations before LIMIT so a lease on an auxiliary
  // file neither strands it after the cascade nor blocks unrelated cleanup.
  const candidates = db
    .prepare(
      `SELECT id,sha256 FROM font_versions
    WHERE ${collectible}
    AND (?=0 OR id NOT IN (SELECT font_id FROM font_registration_blobs
      WHERE sha256 IN (SELECT substr(value,6) FROM json_each(?))))
    ORDER BY created_at,id LIMIT ?`,
    )
    .all(now, leased.length, JSON.stringify(leased), limit);
  if (!candidates.length) return;
  let directory: number | undefined;
  try {
    for (const { id, sha256 } of candidates) {
      if (
        typeof id !== "string" ||
        !/^font_[a-f0-9]{32}$/.test(id) ||
        typeof sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(sha256)
      )
        throw new Error("Invalid font storage identity");
      withWriteTransaction(db, () => {
        // Reservations may have changed since the batch was selected. Keep
        // the parent as the retry record until all unlinks are durable.
        const pending = new Map<string, number>();
        for (const blob of registrationBlobs(db, id)) {
          if (protectedIds.has("font_" + blob.sha256)) return;
          pending.set(blob.sha256, blob.size);
        }
        if (!pending.has(sha256)) return;
        if (
          !db
            .prepare(
              `DELETE FROM font_versions WHERE id=? AND sha256=? AND ${collectible}`,
            )
            .run(id, sha256, now).changes
        )
          return;
        // Every other role counts, including unpublished and deleting rows.
        const remaining = new Set<string>();
        const references = db
          .prepare(
            `SELECT sha256,size FROM font_registration_blobs
           WHERE sha256 IN (SELECT value FROM json_each(?))`,
          )
          .iterate(JSON.stringify([...pending.keys()]));
        for (const row of references) {
          if (
            typeof row.sha256 !== "string" ||
            pending.get(row.sha256) !== row.size
          )
            throw new Error("Inconsistent font blob size");
          remaining.add(row.sha256);
        }
        if (directory === undefined) {
          try {
            directory = openSync(
              join(root, "fonts"),
              constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY,
            );
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
            throw error;
          }
        }
        const path = `/proc/self/fd/${directory}/`;
        rmSync(path + id, { force: true });
        for (const digest of pending.keys())
          if (!remaining.has(digest)) rmSync(path + digest, { force: true });
        fsyncSync(directory);
      });
    }
  } finally {
    if (directory !== undefined) closeSync(directory);
  }
}
