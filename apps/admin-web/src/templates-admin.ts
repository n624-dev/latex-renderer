import { appLabels } from "./app-messages.js";
import { adminDocsContent } from "./admin-docs.js";
import { icon, type IconMeaning } from "./assets/icons.js";
import { styles } from "./assets/styles.js";
import { assetHash } from "./asset-url.js";
import { localizedAdminScript } from "./assets/admin-script.js";
import { adminBrowserPages } from "./browser-pages.js";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { adminLabels, type AdminMessage } from "./admin-messages.js";
import {
  escapeHtml,
  brand,
  serverTitle,
  preferences,
  siteMessageMetadata,
  sessionGate,
  pageScript,
  siteScript,
} from "./templates-shared.js";

const groups: readonly (readonly [
  AdminMessage | null,
  readonly (readonly [
    IconMeaning | "tex" | "notifications",
    AdminMessage,
    string,
  ])[],
])[] = [
  [
    null,
    [
      ["dashboard", "overview", "/admin/"],
      ["notifications", "notifications", "/admin/notifications/"],
    ],
  ],
  [
    "navRendering",
    [
      ["jobs", "jobs", "/admin/jobs/"],
      ["sources", "inputFiles", "/admin/sources/"],
    ],
  ],
  [
    "navAccess",
    [
      ["users", "users", "/admin/users/"],
      ["accounts", "serviceAccounts", "/admin/service-accounts/"],
      ["keys", "apiKeys", "/admin/api-keys/"],
    ],
  ],
  [
    "navSystem",
    [
      ["tex", "texEnvironment", "/admin/tex-environment/"],
      ["fonts", "fonts", "/admin/fonts/"],
      ["updates", "softwareUpdates", "/admin/updates/"],
      ["system", "system", "/admin/system/"],
      ["settings", "settings", "/admin/settings/"],
      ["backups", "backups", "/admin/backups/"],
    ],
  ],
  ["navSecurity", [["audit", "auditLog", "/admin/audit-logs/"]]],
  ["navDevelopers", [["docs", "apiDocumentation", "/admin/docs/"]]],
] as const;
function header(page: string, locale: DisplayLocale) {
  const t = adminLabels(locale);
  const label = (key: AdminMessage) => escapeHtml(t(key));
  const count = `<span data-notification-count hidden title="${label("notificationUnseen")}"><span class="sr">${label("notificationUnseen")}</span> <strong class="num"></strong></span>`;
  const requests = `<strong class="num" data-request-count hidden title="${label("sign_in_pending")}"></strong>`;
  const badge = (id: string) => {
    const content =
      id === "notifications" ? count : id === "users" ? requests : "";
    return content ? `<span class="menu-count num">${content}</span>` : "";
  };
  const nav = (phone: boolean) =>
    `<nav class="${phone ? "phone" : "side-nav"}" aria-label="${label("administrationNavigation")}">${groups.map(([heading, links]) => `<div class="group">${heading ? `<h2>${label(heading)}</h2>` : ""}${links.map(([id, key, url]) => `<a href="${url}"${id === "notifications" ? ' class="notification-link"' : ""}${id === page ? ' aria-current="page"' : ""}${id === "backups" ? " data-owner-only hidden" : ""}>${icon(id === "tex" ? "environment" : id === "notifications" ? "partial" : id)}<span>${label(key)}</span>${badge(id)}</a>`).join("")}</div>`).join("")}</nav>`;
  const phone =
    nav(true) +
    `<hr><a class="item" href="/app/">${icon("convert")}${label("convertToPdf")}</a>`;
  const logout = page === "docs" ? "session" : "logout";
  return `<header class="top full"${page === "docs" ? " data-admin-session" : ""}>${brand("/admin/", t("administration"))}<div class="top-end"><a href="/app/" class="btn quiet not-phone">${label("convertToPdf")}</a>${preferences(locale, { phone, logout })}</div></header><div class="admin">${nav(false)}`;
}

export function adminPage(page: string, locale: DisplayLocale = "ja"): string {
  const t = adminLabels(locale);
  const scriptQuery = new URLSearchParams(
    locale === "ja" ? { page } : { locale, page },
  );
  const view = adminBrowserPages.find((name) => name === page);
  const title =
    groups
      .flatMap(([, items]) => [...items])
      .find(([id]) => id === page)?.[1] ?? "overview";
  const automatic = [
    "system",
    "fonts",
    "settings",
    "backups",
    "tex",
    "updates",
    "audit",
    "dashboard",
    "notifications",
    "jobs",
    "sources",
    "users",
    "accounts",
    "keys",
  ].includes(page);
  const engineLabel =
    page === "sources"
      ? ` data-render-engine-label="${escapeHtml(appLabels(locale)("engine"))}"`
      : "";
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">${siteMessageMetadata(locale)}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(t("administrationLatexRenderer")).replace("{serverName}", () => serverTitle())}</title><link rel="stylesheet" href="/admin/assets/styles.css?v=${assetHash(styles)}">${siteScript("admin")}</head><body data-page="${escapeHtml(page)}"${engineLabel}>${sessionGate(locale, `<a class="skip-link" href="#main-content">${escapeHtml(t("skipToContent"))}</a>${header(page, locale)}<main id="main-content" class="page"><div class="head" id="admin-title"><h1>${escapeHtml(t(title))}</h1><div class="actions"><span class="small muted num" id="updated"${automatic ? " hidden" : ""}></span><button type="button" id="refresh"${automatic ? " hidden" : ""}>${escapeHtml(t("refresh"))}</button></div></div><div id="error" role="alert"></div><p id="success" role="status"></p><div id="content"><section data-admin-loading role="status">${escapeHtml(t("loading2"))}</section></div></main></div>`)}${pageScript(`/admin/assets/admin.js?${scriptQuery}`, localizedAdminScript(locale, view))}</body></html>`;
}

export function adminDocsPage(
  locale: DisplayLocale = "ja",
  origin = "http://localhost",
): string {
  const t = adminLabels(locale);
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">${siteMessageMetadata(locale)}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(t("adminApiDocumentationLatexRenderer")).replace("{serverName}", () => serverTitle())}</title><link rel="stylesheet" href="/admin/assets/styles.css?v=${assetHash(styles)}">${siteScript("admin", true)}</head><body><a class="skip-link" href="#main-content">${escapeHtml(t("skipToContent"))}</a>${header("docs", locale)}<main id="main-content" class="page api-docs"><div id="session-error" role="alert"></div>
${adminDocsContent(
  locale,
  origin,
  groups.flatMap(([, links]) => links),
)}
</main></div></body></html>`;
}
