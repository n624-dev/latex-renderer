import { auditLabels } from "@latex-renderer/shared/audit-messages";
import { rendererMcpToolPolicies } from "@latex-renderer/contracts";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { appCatalog } from "../app-messages.js";
import { adminCatalog } from "../admin-messages.js";
import { browserMessages, startBrowserAsset } from "../browser-assets.js";
import type { AdminBrowserPage } from "../browser-pages.js";

export function localizedAdminScript(
  locale: DisplayLocale,
  page?: AdminBrowserPage,
): string {
  const name = page === undefined ? "admin" : (`admin-${page}` as const);
  const messages = browserMessages(name, adminCatalog(locale));
  const data =
    page === undefined || page === "fonts"
      ? { ...messages, fontLabels: browserMessages(name, appCatalog(locale)) }
      : messages;
  return startBrowserAsset(
    name,
    "rendererAdminController.installAdmin",
    page === undefined || page === "audit"
      ? {
          ...data,
          audit: auditLabels(locale, Object.keys(rendererMcpToolPolicies)),
        }
      : data,
  );
}
