import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";

// The restore shell must not give Node an environment file at startup.
// Read only application settings here, after Node startup. Explicit
// service settings (particularly the selected runtime mode) take precedence.
export async function loadRestoreSettings() {
  const path =
    process.env.RENDERER_ENV_FILE ?? "/etc/latex-renderer/renderer.env";
  const settings = parseEnv(
    await readFile(path, "utf8").catch((error) => {
      if (error.code === "ENOENT") return "";
      throw error;
    }),
  );
  for (const key of [
    "RENDERER_RUNTIME_MODE",
    "HTTP_IDLE_ENABLED",
    "WORKER_IDLE_ENABLED",
    "MANAGER_IDLE_TIMEOUT_SECONDS",
    "ALLOW_ROOTFUL_DOCKER",
    "DATABASE_PATH",
    "IMAGE_CLEANUP_INTERVAL_HOURS",
    "IMAGE_CLEANUP_RETENTION_HOURS",
    "IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES",
    "IMAGE_BUILD_CACHE_MAX_GIB",
    "IMAGE_MANAGER_FETCH_TIMEOUT_MS",
    "IMAGE_MANAGER_BASE_EXPORT_TIMEOUT_MS",
    "IMAGE_MANAGER_ADVISORY_MAX_AGE_SECONDS",
    "IMAGE_MANAGER_MAX_OPERATION_LOG_BYTES",
    "TEXLIVE_IMAGE_REPOSITORY",
    "TEXLIVE_ARCHIVE_ROOT",
    "TEXLIVE_SNAPSHOT_LOOKBACK_DAYS",
    "TEXLIVE_CURL_CONNECT_TIMEOUT_SECONDS",
    "TEXLIVE_CURL_MAX_TIME_SECONDS",
    "TEXLIVE_PROFILE_CURL_MAX_TIME_SECONDS",
    "RUNTIME_FORMAT_JOBS",
  ]) {
    if (Object.hasOwn(settings, key)) process.env[key] ??= settings[key];
  }
}

export function boundedIntegerEnvironment(
  environment,
  name,
  fallback,
  minimum,
  maximum,
) {
  if (
    !Number.isSafeInteger(fallback) ||
    !Number.isSafeInteger(minimum) ||
    !Number.isSafeInteger(maximum) ||
    minimum > maximum ||
    fallback < minimum ||
    fallback > maximum
  )
    throw new Error(`${name} integer environment schema is invalid`);
  const raw = environment[name];
  if (raw === undefined) return fallback;
  if (!/^(?:0|[1-9][0-9]*)$/.test(raw))
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum)
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  return value;
}

export function positiveIntegerEnvironment(
  environment,
  name,
  fallback,
  maximum = Number.MAX_SAFE_INTEGER,
) {
  return boundedIntegerEnvironment(environment, name, fallback, 1, maximum);
}

export function positiveBytesEnvironment(
  environment,
  name,
  fallback,
  maximum = Number.MAX_SAFE_INTEGER,
) {
  return positiveIntegerEnvironment(environment, name, fallback, maximum);
}

export function positiveDurationEnvironment(
  environment,
  name,
  fallback,
  maximum = Number.MAX_SAFE_INTEGER,
) {
  return positiveIntegerEnvironment(environment, name, fallback, maximum);
}

export function validPortEnvironment(environment, name, fallback) {
  return boundedIntegerEnvironment(environment, name, fallback, 1, 65_535);
}

export function runtimeEnvironment(contents) {
  if (/[\0\r]/.test(contents)) throw new Error("Invalid runtime environment");
  const values = {};
  for (const line of contents.split("\n")) {
    const match =
      /^(RENDERER_RUNTIME_MODE|HTTP_IDLE_ENABLED|HTTP_IDLE_TIMEOUT_SECONDS|WORKER_IDLE_ENABLED|WORKER_IDLE_TIMEOUT_SECONDS|MANAGER_IDLE_TIMEOUT_SECONDS|ALLOW_ROOTFUL_DOCKER|DOCKER_HOST)=(.*)$/.exec(
        line,
      );
    if (!match) continue;
    if (Object.hasOwn(values, match[1]))
      throw new Error("Duplicate runtime setting");
    const raw = match[2];
    values[match[1]] = /^(["']).*\1$/.test(raw) ? raw.slice(1, -1) : raw;
  }
  return values;
}

export function runtimeMode(environment = process.env) {
  const mode = environment.RENDERER_RUNTIME_MODE ?? "classic";
  if (!["classic", "compact"].includes(mode))
    throw new Error("RENDERER_RUNTIME_MODE must be classic or compact");
  if (
    mode === "compact" &&
    (environment.HTTP_IDLE_ENABLED === "false" ||
      environment.WORKER_IDLE_ENABLED !== "true")
  )
    throw new Error("Compact mode requires HTTP and Worker activation");
  if (mode === "compact" && environment.ALLOW_ROOTFUL_DOCKER === "true")
    throw new Error("Compact mode requires the dedicated rootless engine");
  return mode;
}
export function httpIdleConfiguration(environment = process.env) {
  const enabled = environment.HTTP_IDLE_ENABLED ?? "true";
  if (!["true", "false"].includes(enabled))
    throw new Error("HTTP_IDLE_ENABLED must be true or false");
  return {
    enabled: enabled === "true",
    timeoutMs:
      1000 *
      boundedIntegerEnvironment(
        environment,
        "HTTP_IDLE_TIMEOUT_SECONDS",
        900,
        30,
        86_400,
      ),
  };
}

export function workerIdleConfiguration(environment = process.env) {
  const enabled = environment.WORKER_IDLE_ENABLED ?? "false";
  if (!["true", "false"].includes(enabled))
    throw new Error("WORKER_IDLE_ENABLED must be true or false");
  return {
    enabled: enabled === "true",
    timeoutMs:
      1000 *
      boundedIntegerEnvironment(
        environment,
        "WORKER_IDLE_TIMEOUT_SECONDS",
        900,
        30,
        86400,
      ),
  };
}

export function managerIdleConfiguration(environment = process.env) {
  return {
    enabled: runtimeMode(environment) === "compact",
    timeoutMs:
      1000 *
      boundedIntegerEnvironment(
        environment,
        "MANAGER_IDLE_TIMEOUT_SECONDS",
        900,
        30,
        86400,
      ),
  };
}
