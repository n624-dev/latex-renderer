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
  readonly (readonly [IconMeaning | "tex", AdminMessage, string])[],
])[] = [
  [null, [["dashboard", "overview", "/admin/"]]],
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
  const nav = (phone: boolean) =>
    `<nav class="${phone ? "phone" : "side-nav"}" aria-label="${label("administrationNavigation")}">${groups.map(([heading, links]) => `<div class="group">${heading ? `<h2>${label(heading)}</h2>` : ""}${links.map(([id, key, url]) => `<a href="${url}"${id === page ? ' aria-current="page"' : ""}${id === "backups" ? " data-owner-only hidden" : ""}>${icon(id === "tex" ? "environment" : id)}<span>${label(key)}</span></a>`).join("")}</div>`).join("")}</nav>`;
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
  const engineLabel =
    page === "sources"
      ? ` data-render-engine-label="${escapeHtml(appLabels(locale)("engine"))}"`
      : "";
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">${siteMessageMetadata(locale)}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(t("administrationLatexRenderer"))}</title><link rel="stylesheet" href="/admin/assets/styles.css?v=${assetHash(styles)}"><script data-cfasync="false" src="/admin/assets/site.js?v=${assetHash(readBrowserAsset("site"))}"></script></head><body data-page="${escapeHtml(page)}"${engineLabel}><a class="skip-link" href="#main-content">${escapeHtml(t("skipToContent"))}</a>${header(page, locale)}<main id="main-content" class="page"><div class="head" id="admin-title"><h1>${escapeHtml(t(title))}</h1><div class="actions"><span class="small muted num" id="updated"></span><button type="button" id="refresh">${escapeHtml(t("refresh"))}</button></div></div><div id="error" role="alert"></div><p id="success" role="status"></p><div id="content"><section>${escapeHtml(t("loading2"))}</section></div></main></div><script data-cfasync="false" type="module" src="/admin/assets/admin.js?${escapeHtml(scriptQuery.toString())}"></script></body></html>`;
}

export function adminRenderPage(locale: DisplayLocale = "ja"): string {
  const t = adminLabels(locale);
  const app = appLabels(locale);
  const engineOptions = `<label>${escapeHtml(app("engine"))}<select id="render-engine" name="engine"><option value="lualatex">LuaLaTeX</option></select></label>`;
  const engineNotice = `<p id="render-engine-notice" hidden>${escapeHtml(app("svgOutputIsUnverifiedForThis"))}</p>`;
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">${siteMessageMetadata(locale)}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(t("webRenderingLatexRendererAdministration"))}</title><link rel="stylesheet" href="/admin/assets/styles.css?v=${assetHash(styles)}"><script data-cfasync="false" src="/admin/assets/site.js?v=${assetHash(readBrowserAsset("site"))}"></script></head><body><a class="skip-link" href="#main-content">${escapeHtml(t("skipToContent"))}</a>${header("render", locale)}<main id="main-content" class="page"><p id="session-error" role="alert"></p><div class="hero render-hero"><h1>${escapeHtml(t("batchConversion"))}</h1></div><section aria-labelledby="render-input-title"><h2 id="render-input-title">${escapeHtml(t("message1SelectFiles"))}</h2><form id="render-preflight" class="stack"><label class="file-picker" for="project-files"><strong>${escapeHtml(t("filesOrZip"))}</strong><span>${escapeHtml(t("selectTexFilesImagesBibliographiesAnd"))}</span><input id="project-files" name="project" type="file" accept=".zip,${SOURCE_FILE_EXTENSIONS.join(",")},application/zip" multiple></label><label class="file-picker" for="project-directory"><strong>${escapeHtml(t("projectFolder"))}</strong><span>${escapeHtml(t("selectTheFolderToPreserveIts"))}</span><input id="project-directory" name="directory" type="file" webkitdirectory multiple></label><div class="actions"><button id="inspect-files" type="submit" disabled>${escapeHtml(t("reviewContents"))}</button></div></form><p id="render-error" role="alert"></p><p id="render-status" role="status" aria-live="polite"></p></section><section id="render-summary" hidden aria-labelledby="render-summary-title"><h2 id="render-summary-title">${escapeHtml(t("message2RenderTargets"))}</h2><div id="render-selection" class="stack"></div><form id="render-start" class="stack"><label for="render-target"><strong>${escapeHtml(t("renderingKey"))}</strong><select id="render-target" name="render-target" required disabled><option value="">${escapeHtml(t("loading"))}</option></select></label><label><input id="render-now" name="render-now" type="checkbox" checked> ${escapeHtml(t("renderNow"))}</label>${engineOptions}<label><input id="render-svg" name="render-svg" type="checkbox"> ${escapeHtml(t("includeSvgOutput"))}</label>${engineNotice}<div class="actions"><button id="start-render" class="primary" type="submit" disabled>${escapeHtml(t("startSelectedDocuments"))}</button><button id="create-source-ref" class="secondary" type="button" disabled>${escapeHtml(t("createReferenceForRemoteMcp"))}</button></div><output id="source-ref-output" class="stack" aria-live="polite"></output></form></section><section id="render-batch" hidden aria-labelledby="render-batch-title"><h2 id="render-batch-title">${escapeHtml(t("message3Progress"))}</h2><div id="render-batch-summary" class="summary-grid" aria-live="polite"></div><div class="table-wrap"><table role="table" class="responsive-table"><thead role="rowgroup"><tr role="row"><th role="columnheader">${escapeHtml(t("document"))}</th><th role="columnheader">${escapeHtml(t("status"))}</th><th role="columnheader">${escapeHtml(t("jobId2"))}</th><th role="columnheader">${escapeHtml(t("actions"))}</th></tr></thead><tbody role="rowgroup" id="render-items"></tbody></table></div><div class="actions"><button id="download-successful-render" class="secondary" type="button" disabled>${escapeHtml(t("downloadAllSuccessfulPdfs"))}</button><button id="retry-failed-render" class="secondary" type="button" disabled>${escapeHtml(t("retryFailedJobsOnly"))}</button><button id="cancel-all-render" class="danger" type="button">${escapeHtml(t("cancelAll"))}</button></div></section></main></div><script data-cfasync="false" type="module" src="/admin/assets/render.js?${locale === "ja" ? "" : `locale=${locale}&amp;`}v=${assetHash(localizedAdminRenderScript(locale))}"></script></body></html>`;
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
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">${siteMessageMetadata(locale)}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(t("adminApiDocumentationLatexRenderer"))}</title><link rel="stylesheet" href="/admin/assets/styles.css?v=${assetHash(styles)}"><script data-cfasync="false" src="/admin/assets/site.js?v=${assetHash(readBrowserAsset("site"))}"></script></head><body><a class="skip-link" href="#main-content">${escapeHtml(t("skipToContent"))}</a>${header("docs", locale)}<main id="main-content" class="page"><p id="session-error" role="alert"></p><div class="hero docs-hero"><h1>${escapeHtml(t("adminApiDocumentation"))}</h1></div><section><h2>${escapeHtml(t("authentication"))}</h2><p>${text("adminCliAuthentication")}</p><details><summary>${escapeHtml(t("authenticationAndPermissions"))}</summary><p>${text("browserAuthenticationDetails")}</p></details><div class="actions"><a class="button secondary" href="/admin/openapi/admin.openapi.yaml" download>${escapeHtml(t("downloadAdminOpenapiSpecification"))}</a></div></section><section><h2>${escapeHtml(t("features"))}</h2><div class="grid"><article><h3>${escapeHtml(t("users"))}</h3><p>${escapeHtml(t("addUsersChangeDisplayNamesAnd"))}</p></article><article><h3>${escapeHtml(t("serviceAccounts"))}</h3><p>${escapeHtml(t("addAndEditAccountsChangeTheir"))}</p></article><article><h3>${escapeHtml(t("apiKeys"))}</h3><p>${escapeHtml(t("issueRotateAndRevokeKeysOnly"))}</p></article><article><h3>${escapeHtml(t("jobs"))}</h3><p>${escapeHtml(t("viewDetailsCancelRetryOrDelete"))}</p></article><article><h3>${escapeHtml(t("texEnvironment"))}</h3><p>${escapeHtml(t("manageTexLiveImagesLanguagesUpdates"))}</p></article><article><h3>${escapeHtml(t("system"))}</h3><p>${escapeHtml(t("limitsMaintenanceWorkerStatusAndSigning"))}</p></article><article><h3>${escapeHtml(t("auditLog"))}</h3><p>${escapeHtml(t("reviewTheActorTargetResultAnd"))}</p></article></div></section><section><h2>${escapeHtml(t("apiKeyScopePolicy"))}</h2><p>${escapeHtml(t("unknownScopesAndKeysCombiningRender"))}</p><ul><li>${text("renderCreateScope", { scope: code("render:create") })}</li><li>${text("renderReadScope", { scope: code("render:read:own") })}</li><li>${text("administrativeScopes", { scopes: adminScopes, systemScope: code("admin:system:*") })}</li><li>${text("appUpdateScope", { scope: code("admin:update:read/write") })}</li><li>${text("texEnvironmentScope", { scope: code("admin:tex-environment:read/write") })}</li><li>${text("emergencyAdminScope", { scope: code("admin:*") })}</li></ul></section><section><h2>${escapeHtml(t("signingKeyRotation"))}</h2><details><summary>${escapeHtml(t("keyRotationProcedureAndPrecautions"))}</summary><ol><li>${escapeHtml(t("installANewKeyIdAnd"))}</li><li>${text("changeSigningKeyId")}</li><li>${escapeHtml(t("keepTheOldKeyFileFor"))}</li><li>${escapeHtml(t("deleteTheOldKeyFileAfter"))}</li></ol><p>${escapeHtml(t("theApiRejectsRevocationOfThe"))}</p></details></section><section><h2>${escapeHtml(t("removedRoutes"))}</h2><ul><li>${text("removedUnlockRoute", { oldRoute: code("POST /users/{id}/unlock"), enable: code("enable"), disable: code("disable") })}</li><li>${text("removedDeleteKeyRoute", { oldRoute: code("DELETE /api-keys/{id}"), revokeRoute: code("POST /api-keys/{id}/revoke") })}</li></ul></section></main></div></body></html>`;
}
