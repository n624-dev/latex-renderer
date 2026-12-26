import {
  importOperatorSettings,
  OPERATOR_SETTINGS,
  operatorSettingValues,
  operatorSettingsEnvironment,
  validateOperatorSettings,
  validateSourceTreeBudgets,
} from "./operator-settings.mjs";
import {
  importServerIdleReview,
  validateServerIdleReview,
  serverIdleReviewEnvironment,
  SERVER_IDLE_SETTINGS,
} from "./idle-review.mjs";
import { isAbsolute, normalize } from "node:path";
import { profileRecord, profileText } from "./profile-shape.mjs";
import { parseEnvironmentFile } from "./production-profile.mjs";
import { rendererOutputMode } from "./output-mode.mjs";
import {
  backupPreflightEnvironment,
  backupPreflightFromEnvironment,
  DEFAULT_BACKUP_PREFLIGHT,
  validateBackupPreflight,
} from "./backup-preflight.mjs";
import {
  BACKUP_SCHEDULE_KEY,
  DEFAULT_BACKUP_SCHEDULE,
  importBackupSchedule,
  validateBackupSchedule,
} from "./backup-schedule.mjs";
import {
  importServerSetupDeploymentReview,
  validateServerSetupDeploymentReview,
  serverSetupDeploymentReviewEnvironment,
} from "./deployment-review.mjs";
import { requireSerializableOidcDisplayName } from "./authentication-review.mjs";

// Existing API/worker defaults, in bytes (not a disk quota). Runtime parity is
// exercised against the actual worker/shared loaders, not a second fixture.
export const SERVER_RUNTIME_LIMITS = Object.freeze({
  maxUploadBytes: Object.freeze(["MAX_UPLOAD_BYTES", 20 * 1024 ** 2]),
  maxExtractedBytes: Object.freeze(["MAX_EXTRACTED_BYTES", 100 * 1024 ** 2]),
  maxFileCount: Object.freeze(["MAX_FILE_COUNT", 500]),
  maxZipEntries: Object.freeze(["MAX_ZIP_ENTRIES", 1000]),
  maxOutputBytes: Object.freeze(["MAX_OUTPUT_BYTES", 200 * 1024 ** 2]),
  maxOutputFileCount: Object.freeze(["MAX_OUTPUT_FILE_COUNT", 2000]),
  maxOutputDirectoryCount: Object.freeze(["MAX_OUTPUT_DIRECTORY_COUNT", 200]),
  maxLogBytes: Object.freeze(["MAX_LOG_BYTES", 10 * 1024 ** 2]),
  maxSvgObjects: Object.freeze(["MAX_SVG_OBJECTS", 200]),
  maxSvgBytes: Object.freeze(["MAX_SVG_BYTES", 10 * 1024 ** 2]),
  maxSvgTotalBytes: Object.freeze(["MAX_SVG_TOTAL_BYTES", 100 * 1024 ** 2]),
  svgConversionTimeoutSeconds: Object.freeze([
    "SVG_CONVERSION_TIMEOUT_SECONDS",
    120,
    86400,
  ]),
  maxQueueLength: Object.freeze(["MAX_QUEUE_LENGTH", 100]),
  maxUserStorageBytes: Object.freeze(["MAX_USER_STORAGE_BYTES", 1024 ** 3]),
  minFreeStorageBytes: Object.freeze(["MIN_FREE_STORAGE_BYTES", 5 * 1024 ** 3]),
  jobTimeoutSeconds: Object.freeze([
    "RENDERER_JOB_TIMEOUT_SECONDS",
    420,
    86400,
  ]),
  minimumAvailableMemoryBytes: Object.freeze([
    "RENDERER_MIN_AVAILABLE_MEMORY_BYTES",
    1152 * 1024 ** 2,
  ]),
  maximumMemoryBytes: Object.freeze(["RENDERER_MEMORY_MAX_BYTES", 1024 ** 3]),
  maximumSwapBytes: Object.freeze([
    "RENDERER_SWAP_MAX_BYTES",
    0,
    Number.MAX_SAFE_INTEGER,
    0,
  ]),
  admissionWaitSeconds: Object.freeze([
    "RENDERER_ADMISSION_WAIT_SECONDS",
    900,
    86400,
  ]),
});

function path(value, label) {
  if (
    typeof value !== "string" ||
    value.length > 4096 ||
    value === "/" ||
    !isAbsolute(value) ||
    normalize(value) !== value ||
    !/^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(value)
  )
    throw new Error(`${label} must be a canonical absolute path`);
  return value;
}

export function validateServerRuntimeReview(input) {
  const model = profileRecord(input, "runtime review", [
    "databasePath",
    "storageRoot",
    "rendererImage",
    "outputMode",
    "limits",
  ]);
  const databasePath = path(
    profileText(model, "databasePath", "databasePath"),
    "databasePath",
  );
  const storageRoot = path(
    profileText(model, "storageRoot", "storageRoot"),
    "storageRoot",
  );
  const rendererImage = profileText(model, "rendererImage", "rendererImage");
  if (
    !/^sha256:[a-f0-9]{64}$/.test(rendererImage) &&
    !/^[a-z0-9][a-z0-9._:/-]*@sha256:[a-f0-9]{64}$/.test(rendererImage)
  )
    throw new Error(
      "rendererImage must be an immutable image ID or registry digest",
    );
  const source = profileRecord(
    model.limits,
    "runtime limits",
    Object.keys(SERVER_RUNTIME_LIMITS),
  );
  const limits = {};
  for (const [
    name,
    [, fallback, maximum = Number.MAX_SAFE_INTEGER, minimum = 1],
  ] of Object.entries(SERVER_RUNTIME_LIMITS)) {
    const compatibleDefault =
      [
        "minimumAvailableMemoryBytes",
        "admissionWaitSeconds",
        "maximumMemoryBytes",
        "maximumSwapBytes",
      ].includes(name) && !Object.hasOwn(source, name);
    const value = compatibleDefault ? fallback : source[name];
    if (
      (!Object.hasOwn(source, name) && !compatibleDefault) ||
      !Number.isSafeInteger(value) ||
      value < minimum ||
      value > maximum
    )
      throw new Error(
        `Runtime limit ${name} must be a positive bounded integer`,
      );
    limits[name] = value;
  }
  if (limits.maxExtractedBytes < limits.maxUploadBytes)
    throw new Error("MAX_EXTRACTED_BYTES must be at least MAX_UPLOAD_BYTES");
  if (
    limits.maximumMemoryBytes < 128 * 1024 ** 2 ||
    limits.maximumMemoryBytes % (64 * 1024 ** 2) !== 0 ||
    limits.maximumSwapBytes % (64 * 1024 ** 2) !== 0 ||
    !Number.isSafeInteger(limits.maximumMemoryBytes + limits.maximumSwapBytes)
  )
    throw new Error(
      "Renderer RAM/swap limits must use 64MiB units; RAM must be at least 128MiB and the total must be a safe integer",
    );
  if (limits.maxZipEntries < limits.maxFileCount)
    throw new Error("MAX_ZIP_ENTRIES must be at least MAX_FILE_COUNT");
  return Object.freeze({
    databasePath,
    storageRoot,
    rendererImage,
    outputMode: rendererOutputMode(model.outputMode),
    limits: Object.freeze(limits),
  });
}

export function importServerRuntimeReview(contents) {
  parseEnvironmentFile(contents); // also rejects duplicates/control bytes in excluded fields
  const values = new Map(
    contents
      .split("\n")
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );
  const limits = {};
  for (const [name, [key, fallback]] of Object.entries(SERVER_RUNTIME_LIMITS)) {
    const raw = values.get(key);
    if (raw !== undefined && !/^(?:0|[1-9][0-9]*)$/.test(raw))
      throw new Error(`Runtime limit ${name} must be an integer`);
    limits[name] = raw === undefined ? fallback : Number(raw);
  }
  return validateServerRuntimeReview({
    databasePath: values.get("DATABASE_PATH"),
    storageRoot: values.get("STORAGE_ROOT"),
    rendererImage: values.get("RENDERER_IMAGE"),
    outputMode: values.get("RENDERER_OUTPUT_MODE"),
    limits,
  });
}

export function serverRuntimeReviewEnvironment(input) {
  const model = validateServerRuntimeReview(input);
  const values = new Map([
    ["DATABASE_PATH", model.databasePath],
    ["STORAGE_ROOT", model.storageRoot],
    ["RENDERER_IMAGE", model.rendererImage],
    ["RENDERER_OUTPUT_MODE", model.outputMode],
  ]);
  for (const [name, [key]] of Object.entries(SERVER_RUNTIME_LIMITS))
    values.set(key, String(model.limits[name]));
  return values;
}

// Format 3 stays compatible. Format 4 is its explicit, secret-free extension;
// importing never copies secret references, mutable-image overrides or policy.
function normalizeServerSetupReview(input, installedOperator) {
  const model = profileRecord(input, "server setup review", [
    "format",
    "deployment",
    "runtime",
    "idle",
    "backupSchedule",
    "backupPreflight",
    "operator",
  ]);
  if (model.format !== 4)
    throw new Error("Server setup review requires format 4");
  return Object.freeze({
    format: 4,
    deployment: validateServerSetupDeploymentReview(model.deployment),
    runtime: validateServerRuntimeReview(model.runtime),
    ...(Object.hasOwn(model, "operator")
      ? {
          operator: validateOperatorSettings(
            profileRecord(
              model.operator,
              "operator settings",
              Object.keys(OPERATOR_SETTINGS),
            ),
            installedOperator,
          ),
        }
      : {}),
    ...(Object.hasOwn(model, "idle")
      ? { idle: validateServerIdleReview(model.idle) }
      : {}),
    ...(Object.hasOwn(model, "backupSchedule")
      ? { backupSchedule: validateBackupSchedule(model.backupSchedule) }
      : {}),
    ...(Object.hasOwn(model, "backupPreflight")
      ? { backupPreflight: validateBackupPreflight(model.backupPreflight) }
      : {}),
  });
}
export function validateServerSetupReview(input, { previous } = {}) {
  const review = normalizeServerSetupReview(input, previous?.operator ?? {});
  validateSourceTreeBudgets({ ...previous?.operator, ...review.operator });
  // A review that will be written must serialize the same for every reader.
  requireSerializableOidcDisplayName(review.deployment.authentication);
  return review;
}

// Inspect a snapshot or project an already admitted review. Host-side writes
// must use validateServerSetupReview with the actual installed baseline.
export function readServerSetupReview(input) {
  return normalizeServerSetupReview(input, null);
}

export function importServerSetupReview(contents) {
  const backupSchedule = importBackupSchedule(contents);
  const operator = importOperatorSettings(contents);
  const backupPreflight = backupPreflightFromEnvironment(
    parseEnvironmentFile(contents),
  );
  const review = readServerSetupReview({
    format: 4,
    deployment: importServerSetupDeploymentReview(contents),
    runtime: importServerRuntimeReview(contents),
    ...(Object.keys(operator).length ? { operator } : {}),
    ...(Object.values(SERVER_IDLE_SETTINGS).some(([key]) =>
      contents.split("\n").some((line) => line.startsWith(key + "=")),
    )
      ? { idle: importServerIdleReview(contents) }
      : {}),
    ...(backupSchedule === undefined ? {} : { backupSchedule }),
    ...(backupPreflight === undefined ? {} : { backupPreflight }),
  });
  validateSourceTreeBudgets(review.operator ?? {});
  return review;
}
export function serverSetupReviewEnvironment(input, options) {
  const model = validateServerSetupReview(input, options);
  return new Map([
    ...serverSetupDeploymentReviewEnvironment(model.deployment),
    ...serverRuntimeReviewEnvironment(model.runtime),
    ...(model.idle ? serverIdleReviewEnvironment(model.idle) : []),
    ...(model.backupSchedule
      ? [[BACKUP_SCHEDULE_KEY, model.backupSchedule]]
      : []),
    ...backupPreflightEnvironment(model.backupPreflight),
    ...operatorSettingsEnvironment(model.operator).filter(
      ([, value]) => value !== null,
    ),
  ]);
}

// Partial candidates inherit omitted settings. Two environment snapshots
// resolve omissions independently, since an absent key may be a reset.
export function sameServerSetupReview(
  before,
  after,
  { snapshots = false } = {},
) {
  const left = readServerSetupReview(before);
  const right = readServerSetupReview(after);
  const inherited = snapshots ? null : left;
  const effective = (review) => {
    const profile = review.deployment.authentication;
    const auth = profile.authentication;
    const ingress = review.deployment.ingress;
    return {
      format: review.format,
      runtime: review.runtime,
      idle: review.idle ?? inherited?.idle ?? validateServerIdleReview({}),
      operator: operatorSettingValues(
        {
          ...inherited?.operator,
          ...review.operator,
        },
        { preserveUnset: true },
      ),
      backupSchedule:
        review.backupSchedule ??
        inherited?.backupSchedule ??
        DEFAULT_BACKUP_SCHEDULE,
      backupPreflight: {
        ...DEFAULT_BACKUP_PREFLIGHT,
        ...inherited?.backupPreflight,
        ...review.backupPreflight,
      },
      deployment: {
        ...review.deployment,
        authentication: {
          ...profile,
          authentication: auth.oidc
            ? {
                ...auth,
                oidc: {
                  ...auth.oidc,
                  allowedAlgorithms: [...auth.oidc.allowedAlgorithms].sort(),
                  displayName: auth.oidc.displayName ?? "OIDC",
                },
              }
            : auth,
        },
        ingress: ingress?.allowedNetworks
          ? {
              ...ingress,
              allowedNetworks: [...ingress.allowedNetworks].sort(),
            }
          : ingress,
      },
    };
  };
  return JSON.stringify(effective(left)) === JSON.stringify(effective(right));
}

export function initialServerSetupDefaults(rendererImage) {
  return validateServerSetupReview({
    format: 4,
    deployment: {
      format: 3,
      authentication: {
        format: 2,
        deployment: {
          mode: "standalone",
          publicOrigin: "https://renderer.example.test",
          rendererPublicUrl: "https://renderer.example.test",
        },
        authentication: {
          backend: "native",
          passwordEnabled: true,
          oidcEnabled: false,
        },
      },
      ingress: {
        format: 1,
        mode: "standalone",
        publicOrigin: "https://renderer.example.test",
        accessScope: "local",
        tlsProvider: "custom",
        listenAddress: "127.0.0.1",
      },
    },
    runtime: {
      databasePath: "/var/lib/latex-renderer/renderer.sqlite3",
      storageRoot: "/var/lib/latex-renderer/storage",
      rendererImage: /^sha256:[a-f0-9]{64}$/.test(rendererImage ?? "")
        ? rendererImage
        : `sha256:${"0".repeat(64)}`,
      limits: Object.fromEntries(
        Object.entries(SERVER_RUNTIME_LIMITS).map(([name, [, value]]) => [
          name,
          value,
        ]),
      ),
    },
  });
}
