import { DatabaseSync } from "node:sqlite";
import { lstatSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  resolveRuntimeSetting,
  runtimeSettingKeys,
  runtimeSettingDefinitions,
} from "../../packages/server-setup-core/src/runtime-settings.mjs";

export const setupDatabasePath = "/var/lib/latex-renderer/renderer.sqlite3";

function sqliteFileIdentity(path) {
  try {
    const info = lstatSync(path, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n)
      throw new Error("Invalid setup database file");
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(
      ":",
    );
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// unix-none with exclusive locking mode uses an in-memory WAL index even if the
// writers left no -shm file. It takes no SQLite locks, so discard any result if
// the main DB or WAL changed during the read, and retry against fresh handles.
export function readSetupDatabase(path, read) {
  const identity = () =>
    [path, path + "-wal", path + "-journal"].map(sqliteFileIdentity).join(",");
  const url = pathToFileURL(path);
  url.search = "?mode=ro&vfs=unix-none";
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = identity();
    let result;
    let failure;
    let db;
    try {
      db = new DatabaseSync(url.href, { readOnly: true });
      db.exec(
        "PRAGMA locking_mode=EXCLUSIVE; PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;",
      );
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
  limits,
  path = setupDatabasePath,
) {
  const definitions = runtimeSettingDefinitions(limits);
  const overrideKeys = runtimeSettingKeys.filter(
    (key) => definitions[key].environment !== null,
  );
  const rows = readSetupDatabase(path, (db) =>
    db
      .prepare(
        `SELECT key, value_json FROM system_settings WHERE key IN (${overrideKeys.map(() => "?").join(",")})`,
      )
      .all(...overrideKeys),
  );
  return Object.fromEntries(
    overrideKeys.map((key) => {
      const setting = resolveRuntimeSetting(
        key,
        limits,
        rows.find((row) => row.key === key),
      );
      return [
        setting.environment,
        setting.source === "database" ? setting.value : null,
      ];
    }),
  );
}
