import { icon } from "./assets/icons.js";
import { readBrowserAsset } from "./browser-assets.js";
import { styles } from "./assets/styles.js";
import { assetHash } from "./asset-url.js";
import { localizedAppScript } from "./assets/localized-app-script.js";
import type { AppBrowserPage } from "./browser-pages.js";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { SOURCE_FILE_EXTENSIONS } from "@latex-renderer/shared/resource-limits";
import { appLabels } from "./app-messages.js";
import { editorContent } from "./editor/template.js";
import {
  escapeHtml,
  brand,
  preferences,
  siteMessageMetadata,
} from "./templates-shared.js";

function appHeader(page: string, locale: DisplayLocale): string {
  const t = appLabels(locale);
  const links = [
    ["render", t("convertToPdf"), "/app/", "convert"],
    ["history", t("conversionHistory"), "/app/history/", "history"],
    ["projects", t("projects"), "/app/projects/", "projects"],
    [
      "environment",
      t("renderingEnvironment"),
      "/app/environment/",
      "environment",
    ],
  ] as const;
  const navigation = (phone: boolean) =>
    `<nav class="${phone ? "phone" : "tabs"}" aria-label="${escapeHtml(t("applicationNavigation"))}">${links.map(([id, label, url, meaning]) => `<a href="${url}"${phone ? ' class="item"' : ""}${id === page ? ' aria-current="page"' : ""}>${phone ? icon(meaning) : ""}${escapeHtml(label)}</a>`).join("")}</nav>`;
  const admin = escapeHtml(t("administration"));
  const phone =
    navigation(true) +
    `<a class="item" id="admin-phone" href="/admin/" hidden>${icon("administration")}${admin}</a>`;
  return `<header class="top">${brand("/app/")}${navigation(false)}<div class="top-end"><a id="admin-link" class="btn quiet not-phone" href="/admin/" hidden>${admin}</a>${preferences(locale, { phone, logout: "app-logout", accountLinks: `<a class="item" href="/app/storage/">${icon("storage")}<span>${escapeHtml(t("storageTitle"))}</span></a>` })}</div></header>`;
}

function shell(
  page: AppBrowserPage,
  title: string,
  content: string,
  locale: DisplayLocale,
  nonce?: string,
  editorVersion?: string,
): string {
  const t = appLabels(locale);
  const editorAssets = editorVersion
    ? `/app/assets/editor/${editorVersion}/`
    : undefined;
  const editorNonce =
    nonce === undefined
      ? ""
      : ` id="app-editor-script" nonce="${escapeHtml(nonce)}"${editorAssets ? ` data-editor-entrypoint="${editorAssets}editor.js"` : ""}`;
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">${siteMessageMetadata(locale, page === "editor")}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)} | LaTeX Renderer</title><link rel="stylesheet" href="${editorAssets ? editorAssets + "styles.css" : `/app/assets/styles.css?v=${assetHash(styles)}`}"><script data-cfasync="false" src="/app/assets/site.js?v=${assetHash(readBrowserAsset("site"))}"></script></head><body data-app-page="${escapeHtml(page)}"><a class="skip-link" href="#main-content" data-editor-message="skipContent">${escapeHtml(t("skipToContent"))}</a>${page === "editor" ? "" : appHeader(page, locale)}<main id="main-content"${page === "editor" ? "" : ' class="page"'}><div id="app-error" role="alert"></div><p id="app-status" role="status" aria-live="polite"></p>${content}</main><script${editorNonce} data-cfasync="false" type="module" src="/app/assets/app.js?locale=${locale}&amp;page=${escapeHtml(page)}&amp;v=${assetHash(localizedAppScript(locale, page))}"></script></body></html>`;
}

function loadingStatus(message: string): string {
  return `<span role="status" data-app-loading>${escapeHtml(message)}</span>`;
}

export function appRenderPage(locale: DisplayLocale = "ja"): string {
  const t = appLabels(locale);
  return shell(
    "render",
    t("convertToPdf"),
    `<div class="hero render-hero"><h1>${escapeHtml(t("convertLatexToPdf"))}</h1></div><section><form id="app-render-form" class="stack"><label class="file-picker drop-zone" id="app-drop-zone" for="app-files"><strong>${escapeHtml(t("dropFilesOrFolder"))}</strong><span>${escapeHtml(t("orClickToSelectFilesMax"))}</span><input id="app-files" type="file" accept=".zip,${SOURCE_FILE_EXTENSIONS.join(",")},application/zip" multiple></label><label class="file-picker" for="app-directory"><strong>${escapeHtml(t("projectFolder"))}</strong><span>${escapeHtml(t("folderKeepsStructure"))}</span><input id="app-directory" type="file" webkitdirectory multiple></label><fieldset id="app-file-mode" class="stack" hidden><legend>${escapeHtml(t("convertTheseTexFiles"))}</legend><label><input type="radio" name="fileMode" value="separate"> ${escapeHtml(t("texFilesSeparately"))}</label><label><input type="radio" name="fileMode" value="together"> ${escapeHtml(t("texFilesTogether"))}</label></fieldset><p id="app-selection-status" role="status"></p><div id="app-selection-files" class="stack"></div><div id="app-entrypoints" class="stack" role="group" aria-labelledby="app-entrypoints-title" hidden></div><div id="app-missing-files" role="status" aria-live="polite"></div><details id="app-render-options"><summary>${escapeHtml(t("destinationAndOutputOptions"))}</summary><label>${escapeHtml(t("destination"))}<select id="app-project-select"><option value="">${escapeHtml(t("newProject"))}</option></select></label><button type="button" class="secondary" id="app-project-more" aria-controls="app-project-select" hidden>${escapeHtml(t("loadMoreProjects"))}</button><span id="app-project-count" role="status"></span><label id="app-project-name-field">${escapeHtml(t("newProjectName"))}<input id="app-project-name" maxlength="200" placeholder="${escapeHtml(t("autoFilledFromFileName"))}"></label><label>${escapeHtml(t("engine"))}<select id="app-render-engine"><option value="lualatex">LuaLaTeX</option></select></label><label><input id="app-render-svg" type="checkbox"> ${escapeHtml(t("alsoExportMathAndTikzAs"))}</label><p id="app-render-engine-notice" hidden>${escapeHtml(t("svgOutputIsUnverifiedForThis"))}</p></details><div class="actions"><button class="primary" id="app-render-start" type="submit" disabled>${escapeHtml(t("convertToPdf"))}</button></div></form></section><section id="app-render-results" hidden><h2>${escapeHtml(t("conversionStatus"))}</h2><div id="app-render-items" class="stack"></div></section><section><h2>${escapeHtml(t("recentConversions"))}</h2><div id="app-recent-jobs">${escapeHtml(t("loading"))}</div><a href="/app/history/">${escapeHtml(t("allConversionHistory"))}</a></section>`,
    locale,
  );
}

export function appHistoryPage(locale: DisplayLocale = "ja"): string {
  const t = appLabels(locale);
  return shell(
    "history",
    t("conversionHistory"),
    `<div class="hero"><h1>${escapeHtml(t("conversionHistory"))}</h1></div><section><div id="app-history">${loadingStatus(t("loading"))}</div></section>`,
    locale,
  );
}

export function appProjectsPage(locale: DisplayLocale = "ja"): string {
  const t = appLabels(locale);
  return shell(
    "projects",
    t("projects"),
    `<div class="head"><h1>${escapeHtml(t("projects"))}</h1><div class="actions"><button class="btn primary" id="app-new-project" type="button">${escapeHtml(t("newProject"))}</button></div></div><div id="app-projects">${loadingStatus(t("loading"))}</div>`,
    locale,
  );
}

export function appStoragePage(locale: DisplayLocale = "ja") {
  const t = appLabels(locale);
  return shell(
    "storage",
    t("storageTitle"),
    `<div id="app-storage">${loadingStatus(t("loading"))}</div>`,
    locale,
  );
}

export function appProjectPage(locale: DisplayLocale = "ja"): string {
  const t = appLabels(locale);
  return shell(
    "projects",
    t("projectDetails"),
    `<p id="app-project-status" role="status"></p><div id="app-project-detail">${loadingStatus(t("loading"))}</div>`,
    locale,
  );
}

export function appProjectEditorPage(
  projectId: string,
  nonce: string,
  editorVersion?: string,
  locale: DisplayLocale = "ja",
): string {
  const t = appLabels(locale);
  return shell(
    "editor",
    t("texEditor"),
    editorContent(projectId, locale),
    locale,
    nonce,
    editorVersion,
  );
}

export function appJobPage(locale: DisplayLocale = "ja"): string {
  const t = appLabels(locale);
  return shell(
    "history",
    t("conversionResult"),
    `<div class="head"><h1>${escapeHtml(t("conversionResult"))}</h1></div><div id="app-job-detail">${escapeHtml(t("loading"))}</div>`,
    locale,
  );
}

export function appSourcePage(locale: DisplayLocale = "ja"): string {
  const t = appLabels(locale);
  return shell(
    "source",
    t("sourceDetails"),
    `<div class="hero"><h1>${escapeHtml(t("sourceDetails"))}</h1></div><section id="app-source-detail">${loadingStatus(t("loading"))}</section>`,
    locale,
  );
}

export function appEnvironmentPage(locale: DisplayLocale = "ja"): string {
  const t = appLabels(locale);
  return shell(
    "environment",
    t("renderingEnvironment"),
    `<div class="hero"><h1>${escapeHtml(t("renderingEnvironment"))}</h1></div><section id="app-environment-summary">${loadingStatus(t("loading"))}</section><div class="grid"><section><h2>${escapeHtml(t("checkPackages"))}</h2><form id="app-package-search" class="inline-form"><label>${escapeHtml(t("name"))}<input name="query" maxlength="100" placeholder="tikz" required></label><button type="submit">${escapeHtml(t("search"))}</button></form><div id="app-package-results" role="status"></div></section><section><h2>${escapeHtml(t("checkFonts"))}</h2><form id="app-font-search" class="inline-form"><label>${escapeHtml(t("name"))}<input name="query" maxlength="100" placeholder="Harano Aji" required></label><button type="submit">${escapeHtml(t("search"))}</button></form><div id="app-font-results" role="status"></div></section></div>`,
    locale,
  );
}
