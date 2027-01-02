import type { AppMessage } from "./app-messages.js";

// Shared by the app and administration. Never interpolate a provider response.
export function fontTransferMessages(t: (key: AppMessage) => string) {
  return {
    FONT_FETCH_WAITING: t("fontFetchWaiting"),
    FONT_FETCH_CONNECTION: t("fontFetchConnection"),
    FONT_FETCH_BUSY: t("fontFetchBusy"),
    FONT_FETCH_MISSING: t("fontFetchMissing"),
    FONT_FETCH_SIZE: t("fontFetchSize"),
    FONT_FETCH_UNSAFE: t("fontFetchUnsafe"),
    FONT_FETCH_DENIED: t("fontFetchDenied"),
    FONT_FILENAME_CONFLICT: t("fontFilenameConflict"),
  };
}
