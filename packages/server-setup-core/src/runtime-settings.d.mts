export const defaultMaxUserActiveJobs: 20;
export const defaultSourceOrphanRetentionMinutes: 60;
export const runtimeSettingKeys: readonly [
  "max_queue_length",
  "max_user_storage_bytes",
  "max_user_active_jobs",
  "source_orphan_retention_minutes",
];
export type RuntimeSettingKey = (typeof runtimeSettingKeys)[number];
interface RuntimeSettingLimits {
  maxQueueLength: number;
  maxUserStorageBytes: number;
}
interface RuntimeSettingDefinition {
  unit: string;
  minimum: number;
  maximum: number;
  fallback: number;
  environment: string | null;
}
export function runtimeSettingDefinitions(
  limits: RuntimeSettingLimits,
): Record<RuntimeSettingKey, RuntimeSettingDefinition>;
export function resolveRuntimeSetting(
  key: RuntimeSettingKey,
  limits: RuntimeSettingLimits,
  row: { value_json: string } | undefined,
): RuntimeSettingDefinition & {
  key: RuntimeSettingKey;
  value: number;
  source: "database" | "host" | "default";
};
