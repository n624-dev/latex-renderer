import { profileRecord } from "./profile-shape.mjs";

export const BACKUP_PREFLIGHT_KEYS = Object.freeze({
  temporaryReserveBytes: "BACKUP_TEMPORARY_RESERVE_BYTES",
  destinationReserveBytes: "BACKUP_DESTINATION_RESERVE_BYTES",
});

export const DEFAULT_BACKUP_PREFLIGHT = Object.freeze({
  temporaryReserveBytes: 0,
  destinationReserveBytes: 0,
});

export function validateBackupPreflight(input) {
  const settings = profileRecord(
    input,
    "backup preflight",
    Object.keys(BACKUP_PREFLIGHT_KEYS),
  );
  const result = {};
  for (const [name, key] of Object.entries(BACKUP_PREFLIGHT_KEYS)) {
    if (!Object.hasOwn(settings, name)) continue;
    const value = settings[name];
    if (!Number.isSafeInteger(value) || value < 0)
      throw new Error(`${key} must be a non-negative safe integer in bytes`);
    result[name] = value;
  }
  return Object.freeze(result);
}

export function backupPreflightFromEnvironment(values) {
  const settings = {};
  for (const [name, key] of Object.entries(BACKUP_PREFLIGHT_KEYS)) {
    if (!values.has(key)) continue;
    const value = values.get(key);
    if (!/^(?:0|[1-9][0-9]*)$/.test(value))
      throw new Error(`${key} must be a non-negative safe integer in bytes`);
    settings[name] = Number(value);
  }
  return Object.keys(settings).length
    ? validateBackupPreflight(settings)
    : undefined;
}

export function backupPreflightEnvironment(settings = {}) {
  return Object.entries(validateBackupPreflight(settings)).map(
    ([name, value]) => [BACKUP_PREFLIGHT_KEYS[name], String(value)],
  );
}
