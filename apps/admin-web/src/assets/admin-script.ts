import { auditLabels } from "@latex-renderer/shared/audit-messages";
import { rendererMcpToolPolicies } from "@latex-renderer/contracts";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { adminCatalog } from "../admin-messages.js";
import { browserMessages, startBrowserAsset } from "../browser-assets.js";
import type { AdminBrowserPage } from "../browser-pages.js";
import { uploadCatalog } from "../upload-catalog.js";
import { adminRenderMessageKeys } from "./admin-render-messages.js";

export function localizedAdminScript(
  locale: DisplayLocale,
  page?: AdminBrowserPage,
): string {
  const name = page === undefined ? "admin" : (`admin-${page}` as const);
  const messages = browserMessages(name, adminCatalog(locale));
  return startBrowserAsset(
    name,
    "rendererAdminController.installAdmin",
    page === undefined || page === "audit"
      ? {
          ...messages,
          audit: auditLabels(locale, Object.keys(rendererMcpToolPolicies)),
        }
      : messages,
  );
}

export function localizedAdminRenderScript(locale: DisplayLocale): string {
  const catalog = adminCatalog(locale);
  const messages = Object.fromEntries(
    adminRenderMessageKeys.map((key) => [key, catalog[key]]),
  );
  return startBrowserAsset(
    "admin-render",
    "rendererAdminRenderController.installAdminRender",
    { messages, upload: uploadCatalog(locale) },
  );
}
