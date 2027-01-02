import type { PsiLimit } from "./psi-limit.mjs";

export interface AttachmentSettings {
  REMOTE_MCP_MAX_ATTACHMENT_IMPORTS: number;
  REMOTE_MCP_ATTACHMENT_TIMEOUT_MS: number;
  PDF_MAX_UPLOADS: number;
  PDF_MAX_UPLOADS_PER_USER: number;
  PDF_MAX_PENDING_INSPECTIONS: number;
  PDF_MAX_PENDING_INSPECTIONS_PER_USER: number;
  PDF_INSPECTION_TIMEOUT_MS: number;
  PDF_INSPECTION_NAVIGATION_TIMEOUT_MS: number;
  PDF_INSPECTION_METADATA_TIMEOUT_MS: number;
  PDF_INSPECTION_RETRY_DELAY_MS: number;
}
export const attachmentSettingDefinitions: Record<
  keyof AttachmentSettings,
  { fallback: number; maximum: number }
>;
export function attachmentSetting(
  key: keyof AttachmentSettings,
  environment?: NodeJS.ProcessEnv,
): number;
export function attachmentSettings(
  environment?: NodeJS.ProcessEnv,
): AttachmentSettings;

export const defaultMaxUserActiveJobs: 20;
export const defaultMaxServiceAccountActiveJobs: 5;
export const defaultSourceOrphanRetentionMinutes: 60;
export function isLegacyOrphanDefault(row: {
  key: string;
  value_json: string;
  updated_by?: string;
}): boolean;
export function sourceOrphanRetentionMinutes(
  environment?: NodeJS.ProcessEnv,
): number;
export const retentionSettingKeys: readonly [
  "artifact_retention_hours",
  "source_retention_hours",
  "project_artifact_retention_hours",
  "preview_retention_hours",
  "log_retention_hours",
  "draft_preview_retention_hours",
  "draft_preview_keep_generations",
  "draft_preview_max_retained_bytes_per_project",
  "source_history_retention_days",
  "audit_log_retention_days",
  "allow_project_artifact_pinning",
  "project_output_mode",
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
  "renderer_memory_psi_limit_percent",
  "renderer_io_psi_limit_percent",
  "resource_shortage_limit_minutes",
  "preview_max_dpi",
  "preview_max_edge_pixels",
  "preview_max_pixels",
  "preview_max_variants_per_page",
  "preview_max_variants_per_job",
  ...typeof retentionSettingKeys,
];
export type RuntimeSettingKey = (typeof runtimeSettingKeys)[number];
export const previewSettingDefinitions: Record<
  Extract<RuntimeSettingKey, `preview_max_${string}`>,
  RuntimeSettingDefinition
>;
export type PsiSettingKey =
  "renderer_memory_psi_limit_percent" | "renderer_io_psi_limit_percent";
export type RuntimeSettingValue<
  K extends RuntimeSettingKey = RuntimeSettingKey,
> = K extends PsiSettingKey ? PsiLimit : number;
interface RuntimeSettingLimits {
  maxQueueLength: number;
  maxUserStorageBytes: number;
}
export interface RuntimeSettingDefinition<V extends PsiLimit = number> {
  unit: string;
  minimum: number;
  maximum: number;
  fallback: V;
  environment: string | null;
  host?: boolean;
  appliesToNewJobs?: true;
  allowOff?: true;
  /** Zero turns the setting off; every other value starts here. */
  minimumEnabled?: number;
}
/** The host value of the automatic limit. Zero means off. */
export function resourceShortageLimitMinutes(
  environment: NodeJS.ProcessEnv,
): number;
export function runtimeSettingDefinitions(
  limits: RuntimeSettingLimits,
  environment?: NodeJS.ProcessEnv,
): {
  [K in RuntimeSettingKey]: RuntimeSettingDefinition<RuntimeSettingValue<K>>;
};
export function resolveRuntimeSetting<K extends RuntimeSettingKey>(
  key: K,
  limits: RuntimeSettingLimits,
  row: { value_json: string } | undefined,
): EffectiveRuntimeSetting<K>;
export function resolveSettingDefinition<K extends RuntimeSettingKey>(
  key: K,
  definition: RuntimeSettingDefinition<RuntimeSettingValue<K>>,
  row?: { value_json: string },
): EffectiveRuntimeSetting<K>;
export type EffectiveRuntimeSetting<
  K extends RuntimeSettingKey = RuntimeSettingKey,
> = Omit<RuntimeSettingDefinition<RuntimeSettingValue<K>>, "host"> & {
  key: K;
  value: RuntimeSettingValue<K>;
  source: "database" | "host" | "default";
};
