import type { DatabaseSync } from "node:sqlite";
import {
  runtimeSettingKeys,
  type RuntimeSettingKey,
} from "../runtime-settings.js";

export const draftRetentionPolicyRevisionKey =
  "draft_retention_policy_revision";

export interface SettingRow {
  key: string;
  value_json: string;
  updated_by: string;
  updated_at: string;
}

export class SettingsRepository {
  constructor(private readonly db: DatabaseSync) {}

  get(key: string): SettingRow | undefined {
    return this.db
      .prepare(
        "SELECT key,value_json,updated_by,updated_at FROM system_settings WHERE key=?",
      )
      .get(key) as unknown as SettingRow | undefined;
  }

  value<T>(key: string, fallback: T): T {
    const row = this.get(key);
    return row === undefined ? fallback : (JSON.parse(row.value_json) as T);
  }

  listMutable(
    keys: readonly RuntimeSettingKey[] = runtimeSettingKeys,
  ): SettingRow[] {
    return this.db
      .prepare(
        `SELECT key,value_json,updated_by,updated_at FROM system_settings WHERE key IN (${keys.map(() => "?").join(",")}) ORDER BY key`,
      )
      .all(...keys) as unknown as SettingRow[];
  }

  upsert(
    key: string,
    value: unknown,
    updatedBy: string,
    timestamp: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO system_settings(key,value_json,updated_by,updated_at) VALUES (?,?,?,?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), updatedBy, timestamp);
  }

  delete(key: string): void {
    this.db.prepare("DELETE FROM system_settings WHERE key=?").run(key);
  }
}
