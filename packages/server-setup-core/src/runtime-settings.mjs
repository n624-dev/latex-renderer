import process from "node:process";
import { boundedIntegerEnvironment } from "../../../deploy/scripts/environment.mjs";
import {
  parsePsiLimit,
  PSI_LIMIT_KEYS,
  psiLimitEnvironment,
} from "./psi-limit.mjs";
import {
  belowEnabledMinimum,
  OPERATOR_SETTINGS,
} from "./operator-settings.mjs";

export {
  attachmentSetting,
  attachmentSettingDefinitions,
  attachmentSettings,
} from "./attachment-settings.mjs";

export const defaultMaxUserActiveJobs = 20;
export const defaultMaxServiceAccountActiveJobs = 5;
const orphan = OPERATOR_SETTINGS.sourceOrphanRetentionMinutes;
export const defaultSourceOrphanRetentionMinutes = orphan.default;
// Migration 003 wrote the original default. Keep its row for installed
// upgrade checks. An operator saving even the same number sets an override.
export function isLegacyOrphanDefault(row) {
  return (
    row.key === "source_orphan_retention_minutes" &&
    row.updated_by === "migration" &&
    row.value_json === "60"
  );
}

export function sourceOrphanRetentionMinutes(environment = process.env) {
  return boundedIntegerEnvironment(
    environment,
    orphan.environment,
    orphan.default,
    orphan.minimum,
    orphan.maximum,
  );
}

const retentionOperators = {
  artifact_retention_hours: "renderArtifactRetentionHours",
  source_retention_hours: "sourceRetentionHours",
  project_artifact_retention_hours: "projectArtifactRetentionHours",
  preview_retention_hours: "previewRetentionHours",
  log_retention_hours: "logRetentionHours",
  draft_preview_retention_hours: "draftPreviewRetentionHours",
  draft_preview_keep_generations: "draftPreviewKeepGenerations",
  draft_preview_max_retained_bytes_per_project:
    "draftPreviewMaxRetainedBytesPerProject",
  source_history_retention_days: "sourceHistoryRetentionDays",
  audit_log_retention_days: "auditLogRetentionDays",
  allow_project_artifact_pinning: "allowProjectArtifactPinning",
  project_output_mode: "projectOutputMode",
  job_history_retention_days: "jobHistoryRetentionDays",
};
export const retentionSettingKeys = Object.freeze(
  Object.keys(retentionOperators),
);

export function retentionSettingDefinitions(environment) {
  const legacyKey = "ARTIFACT_RETENTION_HOURS";
  const legacy = boundedIntegerEnvironment(
    environment,
    legacyKey,
    24,
    1,
    Number.MAX_SAFE_INTEGER,
  );
  return Object.fromEntries(
    Object.entries(retentionOperators).map(([key, name]) => {
      const field = OPERATOR_SETTINGS[name];
      const draftAge = name === "draftPreviewRetentionHours";
      const inherits = field.inherits || draftAge;
      const host =
        environment[field.environment] !== undefined ||
        (inherits && environment[legacyKey] !== undefined);
      const inherited =
        inherits && environment[legacyKey] !== undefined
          ? legacy
          : field.default;
      const minimum = field.minimum;
      const maximum = draftAge
        ? Math.min(legacy, field.maximum)
        : field.maximum;
      // Cleanup historically accepted longer Source and audit lifetimes from
      // the host. Preserve them on reset while bounding new overrides.
      const liveHistory =
        name === "sourceHistoryRetentionDays" ||
        name === "auditLogRetentionDays";
      const configured = boundedIntegerEnvironment(
        environment,
        field.environment,
        Math.min(inherited ?? legacy, field.maximum),
        minimum,
        liveHistory ? Number.MAX_SAFE_INTEGER : field.maximum,
      );
      return [
        key,
        {
          unit: field.unit,
          minimum,
          maximum,
          fallback: draftAge ? Math.min(configured, maximum) : configured,
          environment: field.environment,
          host,
          ...(!liveHistory &&
            field.unit !== "flag" &&
            field.unit !== "mode" && { appliesToNewJobs: true }),
        },
      ];
    }),
  );
}

// These settings have no host overrides. The measured defaults are also
// the ceilings for the fixed conversion sandbox (docs/lazy-previews.md).
function pngLimit(unit, maximum, minimum = 1) {
  return { unit, minimum, maximum, fallback: maximum, environment: null };
}

export const previewSettingDefinitions = {
  preview_max_dpi: pngLimit("DPI", 1200, 150),
  preview_max_edge_pixels: pngLimit("px", 8192),
  preview_max_pixels: pngLimit("px", 16_000_000),
  preview_max_variants_per_page: pngLimit("PNG", 8),
  preview_max_variants_per_job: pngLimit("PNG", 200),
};

export const runtimeSettingKeys = Object.freeze([
  "max_queue_length",
  "max_user_storage_bytes",
  "max_user_active_jobs",
  "max_service_account_active_jobs",
  "source_orphan_retention_minutes",
  "renderer_memory_psi_limit_percent",
  "renderer_io_psi_limit_percent",
  "resource_shortage_limit_minutes",
  ...Object.keys(previewSettingDefinitions),
  ...retentionSettingKeys,
]);

// "off" disables one pressure check and is the least restrictive value.
function psiLimitDefinition(environment, resource) {
  return {
    unit: "percent",
    minimum: 0.01,
    maximum: 100,
    fallback: psiLimitEnvironment(environment, resource),
    environment: PSI_LIMIT_KEYS[resource],
    host: environment[PSI_LIMIT_KEYS[resource]] !== undefined,
    allowOff: true,
  };
}

// Zero turns the automatic limit off, which is the least restrictive value.
function resourceShortageLimitDefinition(environment) {
  const {
    environment: key,
    default: fallback,
    unit,
    minimum,
    maximum,
    minimumEnabled,
  } = OPERATOR_SETTINGS.resourceShortageLimitMinutes;
  const value = boundedIntegerEnvironment(
    environment,
    key,
    fallback,
    minimum,
    maximum,
  );
  if (belowEnabledMinimum(value, { minimumEnabled }))
    throw new Error(
      `${key} must be 0 or an integer from ${minimumEnabled} to ${maximum}`,
    );
  return {
    unit,
    minimum,
    maximum,
    minimumEnabled,
    fallback: value,
    environment: key,
    host: environment[key] !== undefined,
  };
}

export const resourceShortageLimitMinutes = (environment) =>
  resourceShortageLimitDefinition(environment).fallback;

export function runtimeSettingDefinitions(limits, environment = process.env) {
  return {
    ...retentionSettingDefinitions(environment),
    ...previewSettingDefinitions,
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
      unit: orphan.unit,
      minimum: orphan.minimum,
      maximum: orphan.maximum,
      fallback: sourceOrphanRetentionMinutes(environment),
      environment: orphan.environment,
      host: environment[orphan.environment] !== undefined,
    },
    renderer_memory_psi_limit_percent: psiLimitDefinition(
      environment,
      "memory",
    ),
    renderer_io_psi_limit_percent: psiLimitDefinition(environment, "io"),
    resource_shortage_limit_minutes:
      resourceShortageLimitDefinition(environment),
  };
}

export function resolveRuntimeSetting(key, limits, row) {
  const definition = runtimeSettingDefinitions(limits)[key];
  return resolveSettingDefinition(key, definition, row);
}

export function resolveSettingDefinition(key, definition, row) {
  const { host = Boolean(definition.environment), ...publicDefinition } =
    definition;
  const value = row ? JSON.parse(row.value_json) : definition.fallback;
  const valid = definition.allowOff
    ? parsePsiLimit(value) === value
    : typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= Math.min(1, definition.minimum);
  if (
    !valid ||
    ((Object.hasOwn(previewSettingDefinitions, key) ||
      (row &&
        retentionSettingKeys.includes(key) &&
        !definition.appliesToNewJobs)) &&
      (value < definition.minimum || value > definition.maximum))
  )
    throw new Error("Current resource limit is invalid");
  return {
    key,
    value:
      row && key === "draft_preview_retention_hours"
        ? Math.min(value, definition.maximum)
        : value,
    source: row ? "database" : host ? "host" : "default",
    ...publicDefinition,
  };
}
