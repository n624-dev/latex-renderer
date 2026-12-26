import { icon, type IconMeaning } from "./assets/icons.js";
import { readBrowserAsset } from "./browser-assets.js";
import { styles } from "./assets/styles.js";
import { assetHash } from "./asset-url.js";
import {
  localizedAdminScript,
  localizedAdminRenderScript,
} from "./assets/admin-script.js";
import { adminBrowserPages } from "./browser-pages.js";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { SOURCE_FILE_EXTENSIONS } from "@latex-renderer/shared/resource-limits";
import { adminLabels, type AdminMessage } from "./admin-messages.js";
import { appLabels } from "./app-messages.js";
import {
  escapeHtml,
  brand,
  preferences,
  siteMessageMetadata,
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
      ["render", "batchConversion", "/admin/render/"],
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
  const nav = (phone: boolean) =>
    `<nav class="${phone ? "phone" : "side-nav"}" aria-label="${label("administrationNavigation")}">${groups.map(([heading, links]) => `<div class="group">${heading ? `<h2>${label(heading)}</h2>` : ""}${links.map(([id, key, url]) => `<a href="${url}"${id === page ? ' aria-current="page"' : ""}${id === "backups" ? " data-owner-only hidden" : ""}>${icon(id === "tex" ? "environment" : id === "notifications" ? "partial" : id)}<span>${label(key)}</span>${id === "notifications" ? count : ""}</a>`).join("")}</div>`).join("")}</nav>`;
  const phone =
    nav(true) +
    `<hr><a class="item" href="/app/">${icon("convert")}${label("convertToPdf")}</a>`;
  const logout = page === "docs" || page === "render" ? "session" : "logout";
  return `<header class="top full"${page === "docs" ? " data-admin-session" : ""}>${brand("/admin/", t("administration"))}<div class="top-end"><a href="/app/" class="btn quiet not-phone">${label("convertToPdf")}</a>${preferences(locale, { phone, logout })}</div></header><div class="admin">${nav(false)}`;
}

export function adminPage(page: string, locale: DisplayLocale = "ja"): string {
  const t = adminLabels(locale);
  const scriptQuery = new URLSearchParams(
    locale === "ja" ? { page } : { locale, page },
  );
  const view = adminBrowserPages.find((name) => name === page);
  scriptQuery.set("v", assetHash(localizedAdminScript(locale, view)));
  const title =
    groups
      .flatMap(([, items]) => [...items])
      .find(([id]) => id === page)?.[1] ?? "overview";
  const automatic = [
    "system",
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
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">${siteMessageMetadata(locale)}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(t("administrationLatexRenderer"))}</title><link rel="stylesheet" href="/admin/assets/styles.css?v=${assetHash(styles)}"><script data-cfasync="false" src="/admin/assets/site.js?v=${assetHash(readBrowserAsset("site"))}"></script></head><body data-page="${escapeHtml(page)}"${engineLabel}><a class="skip-link" href="#main-content">${escapeHtml(t("skipToContent"))}</a>${header(page, locale)}<main id="main-content" class="page"><div class="head" id="admin-title"><h1>${escapeHtml(t(title))}</h1><div class="actions"><span class="small muted num" id="updated"${automatic ? " hidden" : ""}></span><button type="button" id="refresh"${automatic ? " hidden" : ""}>${escapeHtml(t("refresh"))}</button></div></div><div id="error" role="alert"></div><p id="success" role="status"></p><div id="content"><section data-admin-loading role="status">${escapeHtml(t("loading2"))}</section></div></main></div><script data-cfasync="false" type="module" src="/admin/assets/admin.js?${escapeHtml(scriptQuery.toString())}"></script></body></html>`;
}

export function adminRenderPage(locale: DisplayLocale = "ja"): string {
  const t = adminLabels(locale);
  const app = appLabels(locale);
  const label = (key: AdminMessage) => escapeHtml(t(key));
  const engineOptions = `<label>${escapeHtml(app("engine"))}<select id="render-engine" name="engine"><option value="lualatex">LuaLaTeX</option></select></label>`;
  const engineNotice = `<p id="render-engine-notice" hidden>${escapeHtml(app("svgOutputIsUnverifiedForThis"))}</p>`;
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">${siteMessageMetadata(locale)}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(t("webRenderingLatexRendererAdministration"))}</title><link rel="stylesheet" href="/admin/assets/styles.css?v=${assetHash(styles)}"><script data-cfasync="false" src="/admin/assets/site.js?v=${assetHash(readBrowserAsset("site"))}"></script></head><body><a class="skip-link" href="#main-content">${escapeHtml(t("skipToContent"))}</a>${header("render", locale)}<main id="main-content" class="page"><p id="session-error" role="alert"></p><div class="head"><div><h1>${label("batchConversion")}</h1><ol class="steps"><li aria-current="step">${label("message1SelectFiles")}</li><li data-icon="next">${label("message2RenderTargets")}</li><li data-icon="next">${label("message3Progress")}</li></ol></div></div>
<p id="render-error" role="alert"></p><p id="render-status" role="status"></p>
<form id="render-preflight" class="stack">
<div class="batch-drop"><strong class="mouse">${escapeHtml(app("dropFilesOrFolder"))}</strong><strong class="touch">${label("filesOrZip")}</strong><div class="actions">
<label class="btn batch-picker">${label("dailyFiles")}<input id="project-files" name="project" type="file" accept=".zip,${SOURCE_FILE_EXTENSIONS.join(",")},application/zip" multiple></label>
<label class="btn batch-picker">${label("dailyFolder")}<input id="project-directory" name="directory" type="file" webkitdirectory multiple></label>
<button id="inspect-files" type="submit" hidden disabled>${label("reviewContents")}</button></div><p class="small muted" id="batch-limits"></p></div>
<p>${label("dailyBatchIntro")} <a href="/app/">${label("convertToPdf")}</a></p></form>
<section id="render-summary" hidden class="batch-choice" aria-labelledby="render-summary-title">
<div><div class="sec-head"><h2 id="render-summary-title">${label("document")} <span id="chosen-count" class="small muted"></span></h2><button class="quiet" type="button" id="toggle-choices">${label("selectAll")}</button></div>
<div id="render-selection" class="stack"></div><button type="button" class="quiet" data-batch-reset>${label("dailyReselect")}</button></div>
<form id="render-start" class="stack"><h2>${label("dailyOptions")}</h2>
<div id="no-key" class="notice warn" data-icon="warning" hidden><div><strong>${label("noSourceOwnerKeys")}</strong><p>${label("dailyNoKey")}</p><a class="btn" href="/admin/api-keys/" rel="noopener" target="_blank">${label("dailyIssueTab")}</a></div></div>
<label for="render-target"><strong>${label("renderingKey")}</strong><select id="render-target" name="render-target" required disabled><option value="">${label("loading")}</option></select></label>
${engineOptions}<label><input id="render-svg" name="render-svg" type="checkbox"> ${label("includeSvgOutput")}</label>${engineNotice}
<label><input id="render-now" name="render-now" type="checkbox" checked> ${label("renderNow")}</label><small>${label("dailyRegisterOnly")}</small>
<button id="start-render" class="primary" type="submit" disabled>${label("startSelectedDocuments")}</button>
<details><summary>${label("createReferenceForRemoteMcp")}</summary><p>${label("aShortLivedReferenceForPassing")}</p><button id="create-source-ref" type="button" disabled>${label("issue")}</button><output id="source-ref-output" class="stack" aria-live="polite"></output></details></form></section>
<section id="render-batch" hidden aria-labelledby="render-batch-title"><h2 id="render-batch-title">${label("message3Progress")}</h2>
<p class="notice warn" data-icon="warning" id="batch-warning">${label("dailyKeepOpen")}</p>
<div class="sec-head"><div id="render-batch-summary" class="counts"></div><div class="actions">
<button id="retry-failed-render" class="primary" type="button" disabled>${label("retryFailedJobsOnly")}</button><button id="download-successful-render" type="button" disabled>${label("downloadAllSuccessfulPdfs")}</button><button id="cancel-all-render" class="danger" type="button">${label("cancelAll")}…</button></div></div>
<table role="table" class="list stack jobs"><thead role="rowgroup"><tr role="row"><th role="columnheader">${label("document")}</th><th role="columnheader">${label("status")}</th><th role="columnheader" id="batch-engine">${label("dailyEngine")}</th><th role="columnheader" id="batch-id">${label("jobId2")}</th><th role="columnheader">${label("actions")}</th></tr></thead><tbody role="rowgroup" id="render-items"></tbody></table>
<button class="quiet" data-batch-reset type="button">${label("dailyReselect")}</button></section></main></div><script data-cfasync="false" type="module" src="/admin/assets/render.js?${locale === "ja" ? "" : `locale=${locale}&amp;`}v=${assetHash(localizedAdminRenderScript(locale))}"></script></body></html>`;
}

export function adminDocsPage(locale: DisplayLocale = "ja"): string {
  const t = adminLabels(locale);
  const text = (
    key: AdminMessage,
    slots: Readonly<Record<string, string>> = {},
  ) =>
    escapeHtml(t(key)).replaceAll(
      /\{([a-zA-Z][a-zA-Z0-9]*)\}/g,
      (match, name: string) =>
        Object.hasOwn(slots, name) ? (slots[name] ?? match) : match,
    );
  const code = (value: string) => `<code>${escapeHtml(value)}</code>`;
  const adminScopes = [
    "admin:users:read/write",
    "admin:service-accounts:read/write",
    "admin:api-keys:read/write",
    "admin:jobs:read/write",
    "admin:system:read/write",
    "admin:audit:read",
  ]
    .map(code)
    .join(", ");
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">${siteMessageMetadata(locale)}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(t("adminApiDocumentationLatexRenderer"))}</title><link rel="stylesheet" href="/admin/assets/styles.css?v=${assetHash(styles)}"><script data-cfasync="false" src="/admin/assets/site.js?v=${assetHash(readBrowserAsset("site"))}"></script></head><body><a class="skip-link" href="#main-content">${escapeHtml(t("skipToContent"))}</a>${header("docs", locale)}<main id="main-content" class="page"><p id="session-error" role="alert"></p><div class="head"><h1>${escapeHtml(t("adminApiDocumentation"))}</h1><div class="actions"><a class="button secondary" href="/admin/openapi/admin.openapi.yaml" download>${escapeHtml(t("downloadAdminOpenapiSpecification"))}</a></div></div><section class="sec"><h2>${escapeHtml(t("authentication"))}</h2><p>${text("adminCliAuthentication")}</p><details><summary>${escapeHtml(t("authenticationAndPermissions"))}</summary><p>${text("browserAuthenticationDetails")}</p></details></section><section class="sec"><h2>${escapeHtml(t("features"))}</h2><dl class="defs"><dt>${escapeHtml(t("users"))}</dt><dd>${escapeHtml(t("addUsersChangeDisplayNamesAnd"))}</dd><dt>${escapeHtml(t("serviceAccounts"))}</dt><dd>${escapeHtml(t("addAndEditAccountsChangeTheir"))}</dd><dt>${escapeHtml(t("apiKeys"))}</dt><dd>${escapeHtml(t("issueRotateAndRevokeKeysOnly"))}</dd><dt>${escapeHtml(t("jobs"))}</dt><dd>${escapeHtml(t("viewDetailsCancelRetryOrDelete"))}</dd><dt>${escapeHtml(t("texEnvironment"))}</dt><dd>${escapeHtml(t("manageTexLiveImagesLanguagesUpdates"))}</dd><dt>${escapeHtml(t("system"))}</dt><dd>${escapeHtml(t("limitsMaintenanceWorkerStatusAndSigning"))}</dd><dt>${escapeHtml(t("auditLog"))}</dt><dd>${escapeHtml(t("reviewTheActorTargetResultAnd"))}</dd></dl></section><section class="sec"><h2>${escapeHtml(t("apiKeyScopePolicy"))}</h2><p>${escapeHtml(t("unknownScopesAndKeysCombiningRender"))}</p><ul class="plain-ul"><li>${text("renderCreateScope", { scope: code("render:create") })}</li><li>${text("renderReadScope", { scope: code("render:read:own") })}</li><li>${text("administrativeScopes", { scopes: adminScopes, systemScope: code("admin:system:*") })}</li><li>${text("appUpdateScope", { scope: code("admin:update:read/write") })}</li><li>${text("texEnvironmentScope", { scope: code("admin:tex-environment:read/write") })}</li><li>${text("emergencyAdminScope", { scope: code("admin:*") })}</li></ul></section><section class="sec"><h2>${escapeHtml(t("signingKeyRotation"))}</h2><ol class="plain-ol"><li>${escapeHtml(t("installANewKeyIdAnd"))}</li><li>${text("changeSigningKeyId")}</li><li>${escapeHtml(t("keepTheOldKeyFileFor"))}</li><li>${escapeHtml(t("deleteTheOldKeyFileAfter"))}</li></ol><p>${escapeHtml(t("theApiRejectsRevocationOfThe"))}</p></section><section class="sec"><h2>${escapeHtml(t("removedRoutes"))}</h2><ul class="plain-ul"><li>${text("removedUnlockRoute", { oldRoute: code("POST /users/{id}/unlock"), enable: code("enable"), disable: code("disable") })}</li><li>${text("removedDeleteKeyRoute", { oldRoute: code("DELETE /api-keys/{id}"), revokeRoute: code("POST /api-keys/{id}/revoke") })}</li></ul></section></main></div></body></html>`;
}
