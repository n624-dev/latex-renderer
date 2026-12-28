import {
  parsePsiLimit,
  PSI_LIMIT_DEFAULTS,
  PSI_LIMIT_KEYS,
} from "./psi-limit.mjs";

// The bounds mirror the managed Worker, HTTP and cleanup consumers. Time-based
// retention inputs also keep date arithmetic within a practical range.
const integer = (
  environment,
  fallback,
  unit,
  description,
  minimum = 1,
  maximum = Number.MAX_SAFE_INTEGER,
) => ({
  environment,
  default: fallback,
  type: "integer",
  unit,
  minimum,
  maximum,
  description,
});
const psiLimit = (resource, description) => ({
  environment: PSI_LIMIT_KEYS[resource],
  default: PSI_LIMIT_DEFAULTS[resource],
  type: "percent",
  unit: "%",
  description,
});
const renderRetention = (environment, fallback, description) => ({
  ...integer(environment, fallback, "hours", description, 1, 876000),
  inherits: "ARTIFACT_RETENTION_HOURS",
  allowUnset: true,
});

export const OPERATOR_SETTINGS = Object.freeze({
  memoryPsiLimitPercent: psiLimit(
    "memory",
    "Memory pressure (PSI full avg10) at which new rendering work waits. A percentage above 0 and up to 100, or off. Off removes this check only.",
  ),
  ioPsiLimitPercent: psiLimit(
    "io",
    "I/O pressure (PSI full avg10) at which new rendering work waits. A percentage above 0 and up to 100, or off. Off removes this check only.",
  ),
  resourceShortageLimitMinutes: {
    ...integer(
      "RESOURCE_SHORTAGE_LIMIT_MINUTES",
      0,
      "minutes",
      "Reject new Jobs after no Job could start for this many minutes in a row because the host is short of resources. 5 to 1440. Zero turns this off.",
      0,
      1440,
    ),
    minimumEnabled: 5,
  },
  sourceTreeMaxBytes: integer(
    "SOURCE_TREE_MAX_BYTES",
    64 * 1024 ** 2,
    "bytes",
    "Total Source tree cache budget. Zero disables new fills and reuse.",
    0,
    1024 ** 3,
  ),
  sourceTreeUserMaxBytes: integer(
    "SOURCE_TREE_USER_MAX_BYTES",
    32 * 1024 ** 2,
    "bytes",
    "Source tree cache budget per user.",
    0,
    1024 ** 3,
  ),
  sourceTreeTtlSeconds: integer(
    "SOURCE_TREE_TTL_SECONDS",
    21600,
    "seconds",
    "Lifetime of new Source cache entries.",
    60,
    86400,
  ),
  draftWorkCacheBytes: integer(
    "DRAFT_WORK_CACHE_BYTES",
    0,
    "bytes",
    "Draft work cache budget. Zero disables the cache.",
    0,
    256 * 1024 ** 2,
  ),
  draftPreviewSupersedeAfterSeconds: integer(
    "DRAFT_PREVIEW_SUPERSEDE_AFTER_SECONDS",
    30,
    "seconds",
    "Delay before a newer preview can supersede a running one. Zero disables this.",
    0,
    86400,
  ),
  artifactRetentionHours: {
    ...integer(
      "ARTIFACT_RETENTION_HOURS",
      24,
      "hours",
      "Legacy shared retention setting. An explicit value supplies the fallback for the split policies and caps Draft preview retention.",
      1,
      876000,
    ),
    allowUnset: true,
  },
  renderArtifactRetentionHours: renderRetention(
    "RENDER_ARTIFACT_RETENTION_HOURS",
    168,
    "Artifact lifetime for newly admitted one-off render jobs.",
  ),
  projectArtifactRetentionHours: renderRetention(
    "PROJECT_ARTIFACT_RETENTION_HOURS",
    720,
    "Artifact lifetime for newly admitted Project revision render jobs.",
  ),
  sourceOrphanRetentionMinutes: integer(
    "SOURCE_ORPHAN_RETENTION_MINUTES",
    60,
    "minutes",
    "Initial lifetime of a new unused Source.",
    5,
    1440,
  ),
  sourceRetentionHours: renderRetention(
    "SOURCE_RETENTION_HOURS",
    168,
    "Lifetime of Source input after admission to a new one-off render job.",
  ),
  previewRetentionHours: renderRetention(
    "PREVIEW_RETENTION_HOURS",
    168,
    "Preview lifetime for newly admitted one-off and Project revision render jobs, capped at the Job artifact lifetime.",
  ),
  keepPreviewRuntimes: {
    environment: "IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES",
    type: "boolean",
    default: true,
    description:
      "Keep old Runtime images for saved PDFs. Turn off to save space. If the original image is gone, new previews use the current image and may look different.",
  },
  logRetentionHours: renderRetention(
    "LOG_RETENTION_HOURS",
    168,
    "Render log lifetime for newly admitted one-off and Project revision render jobs, capped at the Job artifact lifetime.",
  ),
  draftPreviewRetentionHours: integer(
    "DRAFT_PREVIEW_RETENTION_HOURS",
    null,
    "hours",
    "Lifetime of Draft previews, capped at the artifact lifetime. Clear to inherit. Shortening can delete existing previews.",
    1,
    876000,
  ),
  draftPreviewKeepGenerations: integer(
    "DRAFT_PREVIEW_KEEP_GENERATIONS",
    3,
    "count",
    "Draft preview generations per project before early cleanup. Zero disables this threshold.",
    0,
    1000,
  ),
  draftPreviewMaxRetainedBytesPerProject: integer(
    "DRAFT_PREVIEW_MAX_RETAINED_BYTES_PER_PROJECT",
    32 * 1024 ** 2,
    "bytes",
    "Draft preview bytes per project before early cleanup. Zero disables this threshold.",
    0,
  ),
  allowProjectArtifactPinning: integer(
    "ALLOW_PROJECT_ARTIFACT_PINNING",
    1,
    "flag",
    "Long-term storage of Project results. Use allow or deny.",
    0,
    1,
  ),
  projectOutputMode: integer(
    "PROJECT_OUTPUT_MODE",
    2,
    "mode",
    "New Projects. Use timed, final, individual, latest or all.",
    1,
    5,
  ),
  jobHistoryRetentionDays: integer(
    "JOB_HISTORY_RETENTION_DAYS",
    30,
    "days",
    "Job history lifetime. Shortening can delete existing history.",
    1,
    36500,
  ),
  sourceHistoryRetentionDays: integer(
    "SOURCE_HISTORY_RETENTION_DAYS",
    30,
    "days",
    "Expired and deleted Source history lifetime. Shortening can delete existing history.",
    1,
    36500,
  ),
  auditLogRetentionDays: integer(
    "AUDIT_LOG_RETENTION_DAYS",
    365,
    "days",
    "Exported audit history lifetime. Shortening can prune existing exported records.",
    1,
    36500,
  ),
  cleanupMaxRunSeconds: integer(
    "CLEANUP_MAX_RUN_SECONDS",
    600,
    "seconds",
    "Time budget for job artifact and Source cleanup batches.",
  ),
  auditPruneBatchSize: integer(
    "AUDIT_PRUNE_BATCH_SIZE",
    10000,
    "count",
    "Maximum audit rows pruned per batch.",
    1,
    100000,
  ),
  relayClockSkewMs: integer(
    "RENDERER_RELAY_CLOCK_SKEW_MS",
    2000,
    "milliseconds",
    "Clock tolerance for signed HTTPS relay requests.",
    0,
    10000,
  ),
  adminApiWriteEnabled: {
    environment: "ADMIN_API_WRITE_ENABLED",
    type: "boolean",
    default: true,
    description:
      "Allow writes through the normal Admin API under its existing authorization checks.",
  },
  managerBuilder: {
    environment: "RENDERER_MANAGER_BUILDER",
    type: "boolean",
    default: false,
    scopes: ["existing"],
    description:
      "Build Runtime images with the Image Manager. Requires a separate rootless Docker installation and a published Base.",
  },
  metricsEnabled: {
    environment: "RENDERER_METRICS_ENABLED",
    type: "boolean",
    default: false,
    description:
      "Provide Prometheus metrics on the local status socket for administrators of this host. They are never available on a public route.",
  },
  trustLoopbackProxy: {
    environment: "STANDALONE_TRUST_LOOPBACK_PROXY",
    type: "boolean",
    default: false,
    description:
      "Standalone only. Enable only after verifying that every loopback proxy forwarding to Renderer replaces X-Latex-Renderer-Client-IP with the actual client address.",
  },
});

/** Zero turns such a setting off, so its smallest other value is separate. */
export const belowEnabledMinimum = (value, { minimumEnabled }) =>
  value !== 0 && value < minimumEnabled;

export function validateOperatorSettings(settings, installed) {
  for (const [name, value] of Object.entries(settings)) {
    const field = OPERATOR_SETTINGS[name];
    if (value === null && (field.default === null || field.allowUnset))
      continue;
    // A snapshot can describe older values. An input can only preserve
    // a legacy value that exactly matches the installed setting.
    const legacyRetention =
      ["hours", "days"].includes(field.unit) &&
      (installed === null || installed[name] === value);
    const maximum = legacyRetention ? Number.MAX_SAFE_INTEGER : field.maximum;
    const valid =
      field.type === "boolean"
        ? typeof value === "boolean"
        : field.type === "percent"
          ? parsePsiLimit(value) === value
          : Number.isSafeInteger(value) &&
            value >= field.minimum &&
            value <= maximum &&
            !belowEnabledMinimum(value, field);
    if (!valid) throw new Error(`Invalid value for ${field.environment}`);
  }

  return Object.freeze(settings);
}

export function validateSourceTreeBudgets(settings) {
  const total =
    settings.sourceTreeMaxBytes ?? OPERATOR_SETTINGS.sourceTreeMaxBytes.default;
  const user =
    settings.sourceTreeUserMaxBytes ??
    OPERATOR_SETTINGS.sourceTreeUserMaxBytes.default;
  if (total !== 0 && user > total)
    throw new Error(
      "SOURCE_TREE_USER_MAX_BYTES must not exceed SOURCE_TREE_MAX_BYTES",
    );
}

// Track quoting and escaped newlines so a physical KEY=value line inside
// another systemd assignment cannot be mistaken for the trust setting.
function environmentContinuation(
  line,
  rawValue,
  state,
  legacyComments = false,
) {
  // Debian 12's systemd also continues comments with an unescaped backslash.
  if (
    legacyComments &&
    (state === "comment" || (!state && line.startsWith("#")))
  )
    return /(?:^|[^\\])(?:\\\\)*\\$/.test(line) ? "comment" : "";

  const value = state ? line : rawValue;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (state === "'") {
      if (char === "'") state = "";
    } else if (char === "\\") {
      index++;
      if (state === "") state = "unquoted";
      if (index === value.length) return state;
    } else if (state === '"') {
      if (char === '"') state = "";
    } else if (state === "") {
      if (char === "'" || char === '"') state = char;
      else if (char !== " " && char !== "\t") state = "unquoted";
    }
  }
  return state === "'" || state === '"' ? state : "";
}

export function importOperatorSettings(contents) {
  const trustKey = OPERATOR_SETTINGS.trustLoopbackProxy.environment;
  const previewKey = OPERATOR_SETTINGS.keepPreviewRuntimes.environment;
  const values = new Map();
  let continuation = "";
  let legacyContinuation = "";
  for (const line of contents.split("\n")) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) {
      const [, key, value] = match;
      if (
        key === trustKey &&
        (continuation ||
          legacyContinuation ||
          (value !== "true" && value !== "false"))
      )
        throw new Error(
          `renderer.env requires ${key}=true or ${key}=false on its own line, without quotes, whitespace or escapes`,
        );
      if (
        key === previewKey &&
        (continuation ||
          legacyContinuation ||
          !/^(["']?)(?:true|false)\1$/.test(value))
      )
        throw new Error(
          `renderer.env requires ${key}=true or ${key}=false on its own line, optionally quoted`,
        );
      values.set(key, value);
    }
    const rawValue = match?.[2] ?? "";
    continuation = environmentContinuation(line, rawValue, continuation);
    legacyContinuation = environmentContinuation(
      line,
      rawValue,
      legacyContinuation,
      true,
    );
  }
  return Object.fromEntries(
    Object.entries(OPERATOR_SETTINGS)
      .filter(([, field]) => values.has(field.environment))
      .map(([name, field]) => {
        const source = values.get(field.environment);
        const value = /^(["']).*\1$/.test(source)
          ? source.slice(1, -1)
          : source;
        if (field.type === "boolean")
          return [name, field.default ? value !== "false" : value === "true"];
        if (field.type === "percent")
          return [name, parsePsiLimit(value) ?? NaN];
        return [name, /^(0|[1-9][0-9]*)$/.test(value) ? Number(value) : NaN];
      }),
  );
}

export function operatorSettingsEnvironment(settings = {}) {
  return Object.entries(OPERATOR_SETTINGS)
    .filter(([name]) => Object.hasOwn(settings, name))
    .map(([name, { environment }]) => [
      environment,
      settings[name] === null ? null : String(settings[name]),
    ]);
}

export function operatorSettingValues(
  settings = {},
  { preserveUnset = false } = {},
) {
  return Object.fromEntries(
    Object.entries(OPERATOR_SETTINGS).map(([name, field]) => [
      name,
      settings[name] ??
        (preserveUnset && field.allowUnset ? null : field.default),
    ]),
  );
}
