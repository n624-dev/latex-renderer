import { profileRecord } from "./profile-shape.mjs";

export const SERVER_IDLE_SETTINGS = Object.freeze({
  httpEnabled: ["HTTP_IDLE_ENABLED", "boolean"],
  httpTimeoutSeconds: ["HTTP_IDLE_TIMEOUT_SECONDS", "integer"],
  workerEnabled: ["WORKER_IDLE_ENABLED", "boolean"],
  workerTimeoutSeconds: ["WORKER_IDLE_TIMEOUT_SECONDS", "integer"],
  managerTimeoutSeconds: ["MANAGER_IDLE_TIMEOUT_SECONDS", "integer"],
  runtimeMode: ["RENDERER_RUNTIME_MODE", "string"],
});

export const SERVER_IDLE_DEFAULTS = Object.freeze({
  httpEnabled: true,
  httpTimeoutSeconds: 900,
  workerEnabled: false,
  workerTimeoutSeconds: 900,
  managerTimeoutSeconds: 900,
  runtimeMode: "classic",
});

function idleEnvironment(contents) {
  if (/[\0\r]/.test(contents)) throw new Error("Invalid idle environment");
  const values = {};
  const keys = new Set([
    ...Object.values(SERVER_IDLE_SETTINGS).map(([key]) => key),
    "ALLOW_ROOTFUL_DOCKER",
  ]);
  for (const line of contents.split("\n")) {
    const index = line.indexOf("=");
    const key = line.slice(0, index);
    if (index < 1 || !keys.has(key)) continue;
    if (Object.hasOwn(values, key)) throw new Error("Duplicate idle setting");
    const value = line.slice(index + 1);
    values[key] = /^("|').*\1$/.test(value) ? value.slice(1, -1) : value;
  }
  return values;
}

export function importServerIdleReview(contents) {
  const values = idleEnvironment(contents);
  const model = {};
  for (const [name, [key, type]] of Object.entries(SERVER_IDLE_SETTINGS)) {
    const value = values[key];
    if (value === undefined) continue;
    model[name] =
      type === "integer" && /^(?:0|[1-9][0-9]*)$/.test(value)
        ? Number(value)
        : type === "boolean" && ["true", "false"].includes(value)
          ? value === "true"
          : value;
  }
  return validateServerIdleReview(model, values);
}

export function validateServerIdleReview(input, hostEnvironment = {}) {
  const model = profileRecord(
    input,
    "idle review",
    Object.keys(SERVER_IDLE_SETTINGS),
  );
  const values = {};
  for (const [name, [key, type]] of Object.entries(SERVER_IDLE_SETTINGS)) {
    const value = Object.hasOwn(model, name)
      ? model[name]
      : SERVER_IDLE_DEFAULTS[name];
    if (
      type === "integer"
        ? !Number.isSafeInteger(value) || value < 30 || value > 86_400
        : typeof value !== type
    )
      throw new Error(
        `${key} must be ${type === "integer" ? "an integer from 30 to 86400" : type}`,
      );
    values[name] = value;
  }
  if (!["classic", "compact"].includes(values.runtimeMode))
    throw new Error("RENDERER_RUNTIME_MODE must be classic or compact");
  if (values.runtimeMode === "compact") {
    if (!values.httpEnabled || !values.workerEnabled)
      throw new Error("Compact mode requires HTTP and Worker activation");
    if (hostEnvironment.ALLOW_ROOTFUL_DOCKER === "true")
      throw new Error("Compact mode requires the dedicated rootless engine");
  }
  return Object.freeze(values);
}

export function serverIdleReviewEnvironment(input, contents = "") {
  const idle = validateServerIdleReview(input, idleEnvironment(contents));
  return new Map(
    Object.entries(SERVER_IDLE_SETTINGS).map(([name, [key]]) => [
      key,
      String(idle[name]),
    ]),
  );
}

export function serverIdleChanged(before, after) {
  return (
    JSON.stringify(importServerIdleReview(before)) !==
    JSON.stringify(importServerIdleReview(after))
  );
}
