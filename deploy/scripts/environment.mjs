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
