import process from "node:process";
import { boundedIntegerEnvironment } from "../../../deploy/scripts/environment.mjs";
import { OPERATOR_SETTINGS } from "./operator-settings.mjs";

export const defaultMaxUserActiveJobs = 20;
export const defaultMaxServiceAccountActiveJobs = 5;
export const defaultSourceOrphanRetentionMinutes = 60;

const retentionOperators = {
  artifact_retention_hours: "renderArtifactRetentionHours",
  source_retention_hours: "sourceRetentionHours",
  project_artifact_retention_hours: "projectArtifactRetentionHours",
  preview_retention_hours: "previewRetentionHours",
  log_retention_hours: "logRetentionHours",
  draft_preview_retention_hours: "draftPreviewRetentionHours",
  draft_preview_keep_generations: "draftPreviewKeepGenerations",
  draft_preview_max_retained_bytes_per_project: "draftPreviewMaxRetainedBytesPerProject",
  job_history_retention_days: "jobHistoryRetentionDays",
};
export const retentionSettingKeys = Object.freeze(Object.keys(retentionOperators));

export function retentionSettingDefinitions(environment) {
  const legacyKey = "ARTIFACT_RETENTION_HOURS";
  const legacy = boundedIntegerEnvironment(environment, legacyKey, 24, 1, Number.MAX_SAFE_INTEGER);
  return Object.fromEntries(Object.entries(retentionOperators).map(([key, name]) => {
    const field = OPERATOR_SETTINGS[name];
    const draftAge = name === "draftPreviewRetentionHours";
    const inherits = field.inherits || draftAge;
    const host = environment[field.environment] !== undefined ||
      (inherits && environment[legacyKey] !== undefined);
    const inherited = inherits && environment[legacyKey] !== undefined ? legacy : field.default;
    const minimum = field.minimum;
    const maximum = draftAge ? Math.min(legacy, field.maximum) : field.maximum;
    const configured = boundedIntegerEnvironment(
      environment, field.environment, Math.min(inherited ?? legacy, field.maximum), minimum, field.maximum,
    );
    return [key, {
      unit: field.unit,
      minimum,
      maximum,
      fallback: draftAge ? Math.min(configured, maximum) : configured,
      environment: field.environment,
      host,
      appliesToNewJobs: true,
    }];
  }));
}

export const runtimeSettingKeys = Object.freeze([
  "max_queue_length",
  "max_user_storage_bytes",
  "max_user_active_jobs",
  "max_service_account_active_jobs",
  "source_orphan_retention_minutes",
  ...retentionSettingKeys,
]);

export function runtimeSettingDefinitions(limits, environment = process.env) {
  return {
    ...retentionSettingDefinitions(environment),
    max_queue_length: {
      unit: "jobs",
      minimum: 1,
      maximum: 10_000,
      fallback: limits.maxQueueLength,
      environment: "MAX_QUEUE_LENGTH",
    },
    max_user_storage_bytes: {
      unit: "bytes",
      minimum: 100 * 1024 ** 2,
      maximum: 100 * 1024 ** 3,
      fallback: limits.maxUserStorageBytes,
      environment: "MAX_USER_STORAGE_BYTES",
    },
    max_user_active_jobs: {
      unit: "jobs",
      minimum: 1,
      maximum: 1_000,
      fallback: defaultMaxUserActiveJobs,
      environment: null,
    },
    max_service_account_active_jobs: {
      unit: "jobs",
      minimum: 1,
      maximum: 1_000,
      fallback: defaultMaxServiceAccountActiveJobs,
      environment: null,
    },
    source_orphan_retention_minutes: {
      unit: "minutes",
      minimum: 5,
      maximum: 1_440,
      fallback: defaultSourceOrphanRetentionMinutes,
      environment: null,
    },
  };
}

export function resolveRuntimeSetting(key, limits, row) {
  const definition = runtimeSettingDefinitions(limits)[key];
  return resolveSettingDefinition(key, definition, row);
}

export function resolveSettingDefinition(key, definition, row) {
  const { host = Boolean(definition.environment), ...publicDefinition } = definition;
  const value = row ? JSON.parse(row.value_json) : definition.fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < Math.min(1, definition.minimum))
    throw new Error("Current resource limit is invalid");
  return {
    key,
    value: row && key === "draft_preview_retention_hours" ? Math.min(value, definition.maximum) : value,
    source: row ? "database" : host ? "host" : "default",
    ...publicDefinition,
  };
}
