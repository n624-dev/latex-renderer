import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { adminCatalog } from "../admin-messages.js";
import { browserMessages, readBrowserAsset } from "../browser-assets.js";
import type { AdminBrowserPage } from "../browser-pages.js";
import { uploadCatalog } from "../upload-catalog.js";
import { adminRenderMessageKeys } from "./admin-render-messages.js";

export function localizedAdminScript(
  locale: DisplayLocale,
  page?: AdminBrowserPage,
): string {
  const name = page === undefined ? "admin" : (`admin-${page}` as const);
  const messages = browserMessages(name, adminCatalog(locale));
  return `(() => {
${readBrowserAsset(name)}
rendererAdminController.installAdmin(${JSON.stringify(messages)});
})();\n`;
}

export function localizedAdminRenderScript(locale: DisplayLocale): string {
  const catalog = adminCatalog(locale);
  const messages = Object.fromEntries(
    adminRenderMessageKeys.map((key) => [key, catalog[key]]),
  );
  return `(() => {
${readBrowserAsset("admin-render")}
rendererAdminRenderController.installAdminRender(${JSON.stringify({ messages, upload: uploadCatalog(locale) })});
})();\n`;
}
