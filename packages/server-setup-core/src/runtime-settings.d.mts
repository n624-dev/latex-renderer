export const defaultMaxUserActiveJobs: 20;
export const defaultMaxServiceAccountActiveJobs: 5;
export const defaultSourceOrphanRetentionMinutes: 60;
export const retentionSettingKeys: readonly [
  "artifact_retention_hours",
  "source_retention_hours",
  "project_artifact_retention_hours",
  "preview_retention_hours",
  "log_retention_hours",
  "draft_preview_retention_hours",
  "draft_preview_keep_generations",
  "draft_preview_max_retained_bytes_per_project",
  "job_history_retention_days",
];
export type RetentionSettingKey = (typeof retentionSettingKeys)[number];
export function retentionSettingDefinitions(
  environment: NodeJS.ProcessEnv,
): Record<RetentionSettingKey, RuntimeSettingDefinition>;

export const runtimeSettingKeys: readonly [
  "max_queue_length",
  "max_user_storage_bytes",
  "max_user_active_jobs",
  "max_service_account_active_jobs",
  "source_orphan_retention_minutes",
  ...typeof retentionSettingKeys,
];
export type RuntimeSettingKey = (typeof runtimeSettingKeys)[number];
interface RuntimeSettingLimits {
  maxQueueLength: number;
  maxUserStorageBytes: number;
}
export interface RuntimeSettingDefinition {
  unit: string;
  minimum: number;
  maximum: number;
  fallback: number;
  environment: string | null;
  host?: boolean;
  appliesToNewJobs?: true;
}
export function runtimeSettingDefinitions(
  limits: RuntimeSettingLimits,
  environment?: NodeJS.ProcessEnv,
): Record<RuntimeSettingKey, RuntimeSettingDefinition>;
export function resolveRuntimeSetting(
  key: RuntimeSettingKey,
  limits: RuntimeSettingLimits,
  row: { value_json: string } | undefined,
): EffectiveRuntimeSetting;
export function resolveSettingDefinition(
  key: RuntimeSettingKey,
  definition: RuntimeSettingDefinition,
  row?: { value_json: string },
): EffectiveRuntimeSetting;
export type EffectiveRuntimeSetting = Omit<RuntimeSettingDefinition, "host"> & {
  key: RuntimeSettingKey;
  value: number;
  source: "database" | "host" | "default";
};
