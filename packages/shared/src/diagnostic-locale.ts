import { readFileSync } from "node:fs";
import { AppError } from "./index.js";
import {
  preferredDisplayLanguages,
  resolveDisplayLocale,
  type DisplayLocale,
} from "./locale.js";

let cached:
  | { locale: DisplayLocale; messages: Readonly<Record<string, string>> }
  | undefined;

/** Translate recognized, user-visible diagnostics. Codes and arbitrary logs
 * are handled by their callers and are never used as translation templates. */
export function localizedDiagnostic(
  message: string,
  acceptLanguage?: string,
): string {
  const locale = resolveDisplayLocale({
    preferred: preferredDisplayLanguages(acceptLanguage),
  });
  if (locale === "en") return message;
  if (cached?.locale !== locale) {
    const file = new URL(
      `../locales/diagnostics/${locale}.json`,
      import.meta.url,
    );
    cached = {
      locale,
      messages: JSON.parse(readFileSync(file, "utf8")) as Record<
        string,
        string
      >,
    };
  }
  return Object.hasOwn(cached.messages, message)
    ? (cached.messages[message] ?? message)
    : message;
}

const quotaUsage =
  "The request needs {requestedBytes} more bytes. Quota usage is {used} of {maximum} bytes. Visible usage in bytes: Source archives {sourceBytes}, Job artifacts {outputBytes}, legacy Job inputs {legacyJobSourceBytes}, Job input metadata {jobMetadataBytes}, Job output reservations {reservedOutputBytes}, preview reservations {previewReservationBytes}, Draft cache {draftCacheBytes}.";
const quotaGuidance =
  "Review completed Jobs in History and delete only results you no longer need. Active processing and downloads can delay reclamation. Before removing saved revisions, plan cleanup for the selected revisions. The latest, adopted, explicitly protected and reviewed revisions, a Draft's starting revision, and revisions linked to retained Job history are protected. Waiting alone will not free Source archives still referenced by saved revisions, Drafts, or Jobs. Cleanup can reclaim an archive after its last reference is gone and its expiry and backup protection allow removal.";
const previewQuotaGuidance =
  "The preview needs room in both the Job's output budget and the account quota. Review account storage usage if the quota is full.";
const draftReplyUsage =
  "Retained Draft replies use {usedBytes} of {quotaBytes} bytes in your Draft reply quota.";
const draftReplyGuidance =
  "The server-wide Draft reply limit can also block requests. Expired replies are reclaimed automatically.";
const visibleQuotaFields = [
  "sourceBytes",
  "outputBytes",
  "legacyJobSourceBytes",
  "jobMetadataBytes",
  "reservedOutputBytes",
  "previewReservationBytes",
  "draftCacheBytes",
] as const;

export function isDraftReplyQuotaErrorCode(code: unknown): boolean {
  return code === "DRAFT_REPLY_STORAGE_QUOTA" || code === "DRAFT_REPLY_STORAGE_RETRY";
}

/** Public quota data and display text. Only account-visible categories are exposed. */
export function localizedStorageQuotaDetails(
  error: unknown,
  acceptLanguage?: string,
) {
  if (!(error instanceof AppError)) return undefined;
  const details = error.details;
  if (isDraftReplyQuotaErrorCode(error.code)) {
    const quota = details?.draftReplyQuota;
    if (typeof quota !== "object" || quota === null) return undefined;
    const { usedBytes, quotaBytes } = quota as Record<string, unknown>;
    if (!byteCount(usedBytes) || !byteCount(quotaBytes)) return undefined;
    return {
      draftReplyQuota: { usedBytes, quotaBytes },
      storageUsage: interpolateBytes(draftReplyUsage, acceptLanguage, { usedBytes, quotaBytes }),
      storageGuidance: localizedDiagnostic(draftReplyGuidance, acceptLanguage),
    };
  }
  const guidance = () => localizedDiagnostic(quotaGuidance, acceptLanguage);
  if (
    error.code === "PREVIEW_FAILED" &&
    details?.previewErrorCode === "USER_STORAGE_QUOTA_EXCEEDED"
  )
    return {
      storageGuidance: `${localizedDiagnostic(previewQuotaGuidance, acceptLanguage)} ${guidance()}`,
    };
  if (error.code !== "USER_STORAGE_QUOTA" || !details) return undefined;
  const { requestedBytes, used, maximum, visible } = details;
  if (
    !byteCount(requestedBytes) ||
    !byteCount(used) ||
    !byteCount(maximum) ||
    typeof visible !== "object" ||
    visible === null
  )
    return undefined;
  const breakdown = {} as Record<(typeof visibleQuotaFields)[number], number>;
  for (const field of visibleQuotaFields) {
    const bytes = (visible as Record<string, unknown>)[field];
    if (!byteCount(bytes)) return undefined;
    breakdown[field] = bytes;
  }
  const storageQuota = { requestedBytes, used, maximum, visible: breakdown };
  const values: Readonly<Record<string, number>> = {
    requestedBytes,
    used,
    maximum,
    ...breakdown,
  };
  return {
    storageQuota,
    storageUsage: interpolateBytes(quotaUsage, acceptLanguage, values),
    storageGuidance: guidance(),
  };
}

function interpolateBytes(
  template: string,
  acceptLanguage: string | undefined,
  values: Readonly<Record<string, number>>,
) {
  return localizedDiagnostic(template, acceptLanguage).replaceAll(
    /\{([a-zA-Z]+)\}/g,
    (placeholder, field: string) =>
      Object.hasOwn(values, field) ? String(values[field]) : placeholder,
  );
}

function byteCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
