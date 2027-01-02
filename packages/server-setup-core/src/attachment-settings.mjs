import process from "node:process";

// Production profile checks also run from a standalone copy of this directory.
// Host-only admission and timing settings. Services snapshot these on startup.
export const attachmentSettingDefinitions = {
  REMOTE_MCP_MAX_ATTACHMENT_IMPORTS: { fallback: 8, maximum: 256 },
  REMOTE_MCP_ATTACHMENT_TIMEOUT_MS: { fallback: 45000, maximum: 600000 },
  PDF_MAX_UPLOADS: { fallback: 64, maximum: 4096 },
  PDF_MAX_UPLOADS_PER_USER: { fallback: 8, maximum: 4096 },
  PDF_MAX_PENDING_INSPECTIONS: { fallback: 64, maximum: 4096 },
  PDF_MAX_PENDING_INSPECTIONS_PER_USER: { fallback: 16, maximum: 4096 },
  PDF_INSPECTION_TIMEOUT_MS: { fallback: 50000, maximum: 600000 },
  PDF_INSPECTION_NAVIGATION_TIMEOUT_MS: { fallback: 65000, maximum: 600000 },
  PDF_INSPECTION_METADATA_TIMEOUT_MS: { fallback: 85000, maximum: 600000 },
  PDF_INSPECTION_RETRY_DELAY_MS: { fallback: 30000, maximum: 600000 },
};

export function attachmentSetting(key, environment = process.env) {
  const { fallback, maximum } = attachmentSettingDefinitions[key];
  const raw = environment[key];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (
    !/^[1-9][0-9]*$/.test(raw) ||
    !Number.isSafeInteger(value) ||
    value > maximum
  )
    throw new Error(`${key} must be an integer from 1 to ${maximum}`);
  return value;
}

export function attachmentSettings(environment = process.env) {
  return Object.fromEntries(
    Object.keys(attachmentSettingDefinitions).map((key) => [
      key,
      attachmentSetting(key, environment),
    ]),
  );
}
