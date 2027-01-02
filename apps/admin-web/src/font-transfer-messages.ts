import { escape } from "./browser/html.js";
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

// Keep short Japanese phrases together when they fit. The original catalog
// text (including the space before the quota) is also the accessible label.
export function fontPhraseHtml(text: string) {
  const parts = text.split(
    /(?<=フォントは|使用中のファイルを|一覧にない自分の|埋め込む場合は|フォントファイル|埋め込みは|埋め込めるのは|アカウント全体で )/u,
  );
  if (parts.length === 1) return escape(text);
  return parts
    .map((part) =>
      part.endsWith(" ")
        ? escape(part)
        : `<span class="font-sentence">${escape(part)}</span>`,
    )
    .join("");
}
