import { DatabaseSync } from "node:sqlite";
import { lstatSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  isLegacyOrphanDefault,
  resolveSettingDefinition,
  runtimeSettingKeys,
  runtimeSettingDefinitions,
} from "../../packages/server-setup-core/src/runtime-settings.mjs";

export const setupDatabasePath = "/var/lib/latex-renderer/renderer.sqlite3";

function sqliteFileIdentity(path) {
  try {
    const info = lstatSync(path, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n)
      throw new Error("Invalid setup database file");
    // Content changes update size or mtime. Leave ctime out: SQLite running as
    // root fchowns the WAL to the database owner whenever it opens it, which
    // updates ctime without any write, including for this reader.
    return [info.dev, info.ino, info.size, info.mtimeNs].join(":");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// Discard a result if the main DB or WAL changed during the inspection.
const setupDatabaseReadAttempts = 12;
const pause = new Int32Array(new SharedArrayBuffer(4));

export function readSetupDatabase(path, read) {
  const identity = () =>
    [path, path + "-wal", path + "-journal"].map(sqliteFileIdentity).join(",");
  const url = pathToFileURL(path);
  for (let attempt = 0; attempt < setupDatabaseReadAttempts; attempt++) {
    // Services commit briefly while a setup change is applied. Back off so a
    // retry can observe a quiet database instead of the same burst.
    if (attempt > 0)
      Atomics.wait(pause, 0, 0, Math.min(200, 10 * 2 ** (attempt - 1)));
    const before = identity();
    // Never use a VFS without locks here: its exclusive lock always succeeds, so
    // closing even a reader can unlink a WAL that a service has just opened.
    // With nothing to replay, read the main file alone. That touches neither the
    // WAL nor the shared index, and a service starting meanwhile changes the
    // identity. Otherwise join the WAL with normal SQLite locks.
    const settled =
      sqliteFileIdentity(path + "-shm") === null &&
      sqliteFileIdentity(path + "-journal") === null &&
      (lstatSync(path + "-wal", { throwIfNoEntry: false })?.size ?? 0) === 0;
    url.search = settled ? "?mode=ro&immutable=1" : "?mode=ro";
    let result;
    let failure;
    let db;
    try {
      // Wait while another connection recovers or closes the WAL.
      db = new DatabaseSync(url.href, { readOnly: true, timeout: 5_000 });
      db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;");
      result = read(db);
    } catch (error) {
      failure = error;
    } finally {
      db?.close();
    }
    if (before === identity()) {
      if (failure) throw failure;
      return result;
    }
  }
  throw new Error("Setup database changed during inspection");
}

export async function readSetupRuntimeOverrides(
  { runtime: { limits }, operator },
  path = setupDatabasePath,
) {
  const cap = operator?.artifactRetentionHours;
  const definitions = runtimeSettingDefinitions(limits, {
    ARTIFACT_RETENTION_HOURS: cap == null ? undefined : String(cap),
  });
  const overrideKeys = runtimeSettingKeys.filter(
    (key) => definitions[key].environment !== null,
  );
  const rows = readSetupDatabase(path, (db) =>
    db
      .prepare(
        `SELECT * FROM system_settings WHERE key IN (${overrideKeys.map(() => "?").join(",")})`,
      )
      .all(...overrideKeys),
  );
  return Object.fromEntries(
    overrideKeys.flatMap((key) => {
      const row = rows.find((item) => item.key === key);
      if (!row || isLegacyOrphanDefault(row)) return [];
      const setting = resolveSettingDefinition(key, definitions[key], row);
      return [[setting.environment, setting.value]];
    }),
  );
}
