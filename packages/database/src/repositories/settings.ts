import { projectModes } from "../../../server-setup-core/src/retention-options.mjs";
import {
  previewResolutionLimits,
  type PreviewResolutionLimits,
} from "@latex-renderer/contracts";
import type { DatabaseSync } from "node:sqlite";
import {
  defaultMaxUserActiveJobs,
  isLegacyOrphanDefault,
  previewSettingDefinitions,
  resolveSettingDefinition,
  retentionSettingDefinitions,
  runtimeSettingKeys,
  type RuntimeSettingKey,
} from "../runtime-settings.js";

export const draftRetentionPolicyRevisionKey =
  "draft_retention_policy_revision";

export const pinningKey = "allow_project_artifact_pinning";
export const userLimitKeys = [
  "max_user_storage_bytes",
  "max_user_active_jobs",
] as const;
export type UserLimitKey = (typeof userLimitKeys)[number];

export const userRetentionKeys = [
  "artifact_retention_hours",
  "source_retention_hours",
  "project_artifact_retention_hours",
  "preview_retention_hours",
  "log_retention_hours",
  pinningKey,
] as const;
export type UserRetentionKey = (typeof userRetentionKeys)[number];

export interface SettingRow {
  key: string;
  value_json: string;
  updated_by: string;
  updated_at: string;
}

export class SettingsRepository {
  constructor(private readonly db: DatabaseSync) {}

  get(key: string): SettingRow | undefined {
    const row = this.db
      .prepare(
        "SELECT key,value_json,updated_by,updated_at FROM system_settings WHERE key=?",
      )
      .get(key) as unknown as SettingRow | undefined;
    return row && isLegacyOrphanDefault(row) ? undefined : row;
  }

  value<T>(key: string, fallback: T): T {
    const row = this.get(key);
    return row === undefined ? fallback : (JSON.parse(row.value_json) as T);
  }

  /** The same effective period as cleanup, in milliseconds since the epoch. */
  auditLogCutoff(): number {
    const key = "audit_log_retention_days";
    const { value } = resolveSettingDefinition(
      key,
      retentionSettingDefinitions(process.env)[key],
      this.get(key),
    );
    return Date.now() - value * 86_400_000;
  }

  activeJobLimit(userId: string) {
    return this.userLimit(
      userId,
      "max_user_active_jobs",
      defaultMaxUserActiveJobs,
    );
  }

  userLimit(userId: string, key: UserLimitKey, fallback: number) {
    const hostValue = this.value(key, fallback);
    const row = this.db
      .prepare(
        "SELECT value,allow_above_host FROM user_limits WHERE user_id=? AND key=?",
      )
      .get(userId, key) as
      { value: number; allow_above_host: number } | undefined;
    // A restriction set by an administrator must not become a grant if
    // the host policy is tightened later.
    const inherited =
      !row || (row.allow_above_host === 0 && row.value > hostValue);
    return {
      key,
      hostValue,
      override: row?.value ?? null,
      source: inherited ? ("host" as const) : ("user" as const),
      value: inherited ? hostValue : row.value,
    };
  }

  setUserLimit(
    userId: string,
    key: UserLimitKey,
    value: number | undefined,
    allowAboveHost: boolean,
  ) {
    if (value === undefined) {
      this.db
        .prepare("DELETE FROM user_limits WHERE user_id=? AND key=?")
        .run(userId, key);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO user_limits(user_id,key,value,allow_above_host) VALUES(?,?,?,?)
       ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value,allow_above_host=excluded.allow_above_host`,
      )
      .run(userId, key, value, Number(allowAboveHost));
  }

  previewLimits(): PreviewResolutionLimits {
    type Key = keyof typeof previewSettingDefinitions;
    const rows = this.listMutable(
      Object.keys(previewSettingDefinitions) as Key[],
    );
    const read = (key: Key) =>
      resolveSettingDefinition(
        key,
        previewSettingDefinitions[key],
        rows.find((row) => row.key === key),
      ).value;
    return {
      maxDpi: read("preview_max_dpi"),
      maxPixels: read("preview_max_pixels"),
      maxEdgePixels: read("preview_max_edge_pixels"),
      maxVariantsPerPage: read("preview_max_variants_per_page"),
      maxVariantsPerJob: read("preview_max_variants_per_job"),
      maxFileBytes: previewResolutionLimits.maxFileBytes,
    };
  }

  setProjectMode(
    projectId: string,
    change: import("@latex-renderer/contracts").ProjectRetention["mode"],
    immediate: boolean,
    revision: string,
  ) {
    this.db
      .prepare(
        `INSERT INTO project_output_policies(project_id,mode,immediate,policy_id,revision)
          VALUES (?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET mode=excluded.mode,immediate=excluded.immediate,
          policy_id=excluded.policy_id, revision=excluded.revision`,
      )
      .run(projectId, change, Number(immediate), revision, revision);
  }

  defaultOutputMode(userId: string) {
    const key = "project_output_mode";
    const mode = resolveSettingDefinition(
      key,
      retentionSettingDefinitions(process.env)[key],
      this.get(key),
    ).value;
    return this.allowsProjectPinning(userId)
      ? (projectModes[mode - 1] ?? "final")
      : "timed";
  }

  allowsProjectPinning(userId: string): boolean {
    if (
      !this.get(pinningKey) &&
      !retentionSettingDefinitions(process.env)[pinningKey].fallback
    )
      return false;
    return (
      this.db
        .prepare(
          "SELECT allowed FROM project_pinning_permissions WHERE user_id=?",
        )
        .get(userId)?.allowed === 1
    );
  }

  userRetention(userId: string) {
    return new Map(
      this.db
        .prepare(
          "SELECT key,value FROM user_retention_settings WHERE user_id=?",
        )
        .all(userId)
        .map(({ key, value }) => [String(key), Number(value)] as const),
    );
  }

  setUserRetention(userId: string, key: UserRetentionKey, value?: number) {
    if (value === undefined)
      this.db
        .prepare(
          "DELETE FROM user_retention_settings WHERE user_id=? AND key=?",
        )
        .run(userId, key);
    else
      this.db
        .prepare(
          `INSERT INTO user_retention_settings(user_id,key,value) VALUES(?,?,?)
        ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value`,
        )
        .run(userId, key, value);
  }

  projectHours(userId: string, hours: number | null) {
    const key = "project_artifact_retention_hours";
    const server = resolveSettingDefinition(
      key,
      retentionSettingDefinitions(process.env)[key],
      this.get(key),
    );
    const userHours = this.userRetention(userId).get(key);
    const maximum = Math.min(server.value, userHours ?? server.value);
    return {
      maximum,
      override: hours,
      effective: Math.min(hours ?? maximum, maximum),
      source:
        hours !== null && hours <= maximum
          ? ("project" as const)
          : userHours !== undefined && userHours <= server.value
            ? ("user" as const)
            : server.source,
    };
  }

  listMutable(
    keys: readonly RuntimeSettingKey[] = runtimeSettingKeys,
  ): SettingRow[] {
    const rows = this.db
      .prepare(
        `SELECT key,value_json,updated_by,updated_at FROM system_settings WHERE key IN (${keys.map(() => "?").join(",")}) ORDER BY key`,
      )
      .all(...keys) as unknown as SettingRow[];
    return rows.filter((row) => !isLegacyOrphanDefault(row));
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
