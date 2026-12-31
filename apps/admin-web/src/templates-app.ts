import { jobStatuses } from "@latex-renderer/contracts";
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
  sessionGate,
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
  return `<header class="top">${brand("/app/")}${navigation(false)}<div class="top-end"><a id="admin-link" class="btn quiet not-phone" href="/admin/" hidden>${admin}</a>${preferences(locale, { phone, logout: "app-logout", accountLinks: `<a class="item" href="/app/fonts/">${icon("fonts")}<span>${escapeHtml(t("extraFonts"))}</span></a><a class="item" href="/app/storage/">${icon("storage")}<span>${escapeHtml(t("storageTitle"))}</span></a>` })}</div></header>`;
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
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">${siteMessageMetadata(locale, page === "editor")}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)} | LaTeX Renderer</title><link rel="stylesheet" href="${editorAssets ? editorAssets + "styles.css" : `/app/assets/styles.css?v=${assetHash(styles)}`}"><script data-cfasync="false" src="/app/assets/site.js?v=${assetHash(readBrowserAsset("site"))}"></script></head><body data-app-page="${escapeHtml(page)}">${sessionGate(locale, `<a class="skip-link" href="#main-content" data-editor-message="skipContent">${escapeHtml(t("skipToContent"))}</a>${page === "editor" ? "" : appHeader(page, locale)}<main id="main-content"${page === "editor" ? "" : ' class="page"'}><div id="app-error" role="alert"></div><p id="app-status" role="status" aria-live="polite"></p>${content}</main>`)}<script${editorNonce} data-cfasync="false" type="module" src="/app/assets/app.js?locale=${locale}&amp;page=${escapeHtml(page)}&amp;v=${assetHash(localizedAppScript(locale, page))}"></script></body></html>`;
}

function loadingStatus(message: string): string {
  return `<span role="status" data-app-loading>${escapeHtml(message)}</span>`;
}

export function appRenderPage(locale: DisplayLocale = "ja"): string {
  const t = appLabels(locale);
  return shell(
    "render",
    t("convertToPdf"),
    `<div class="head"><h1>${escapeHtml(t("convertLatexToPdf"))}</h1></div>
    <div id="app-drop-zone" class="drop">
      <p class="lead"><span class="mouse">${escapeHtml(t("dropFilesOrFolder"))}</span><span class="touch">${escapeHtml(t("selectTex"))}</span></p>
      <div class="actions"><label class="btn pick primary">${escapeHtml(t("selectFiles"))}<input id="app-files" type="file" accept=".zip,${SOURCE_FILE_EXTENSIONS.join(",")},application/zip" multiple></label><label class="btn pick">${escapeHtml(t("selectFolder"))}<input id="app-directory" type="file" webkitdirectory multiple></label></div>
      <p class="muted small"><span id="app-limit"></span> ${escapeHtml(t("folderKeepsStructure"))}</p>
    </div>
    <div id="app-missing-files" role="status" aria-live="polite"></div>
    <form id="app-render-form" class="chosen" hidden>
      <div><div class="sec-head"><h2><span id="app-selection-status" role="status"></span> <span class="small muted" id="app-selection-size"></span></h2>
        <button class="btn quiet" type="button" id="app-reselect">${escapeHtml(t("reselect"))}</button></div>
        <p id="app-file-added" role="status"></p><div id="app-selection-files"></div></div>
      <div class="set">
        <fieldset id="app-file-mode" class="choice" hidden><legend>${escapeHtml(t("convertTheseTexFiles"))}</legend>
          <label class="check"><input type="radio" name="fileMode" value="together"><span>${escapeHtml(t("texFilesTogether"))}</span></label>
          <label class="check"><input type="radio" name="fileMode" value="separate"><span>${escapeHtml(t("texFilesSeparately"))}</span></label>
        </fieldset>
        <fieldset id="app-entrypoints" class="choice" hidden></fieldset>
        <div class="go"><button class="btn primary" id="app-render-start" type="submit" disabled>${escapeHtml(t("convertToPdf"))}</button><dl id="app-output-summary" class="kv muted"></dl></div>
        <div class="actions"><button type="button" class="btn" id="app-upload-source" data-mutation hidden disabled>${escapeHtml(t("uploadOnly"))}</button></div>
        <details id="app-render-options"><summary>${escapeHtml(t("destinationAndOutputOptions"))}</summary>
        <div class="stack">
          <label class="field"><span>${escapeHtml(t("destination"))}</span><select id="app-project-select"><option value="">${escapeHtml(t("newProject"))}</option></select></label>
          <button type="button" class="btn" id="app-project-more" aria-controls="app-project-select" hidden>${escapeHtml(t("loadMoreProjects"))}</button><span id="app-project-count" class="small muted" role="status"></span>
          <label class="field" id="app-project-name-field"><span>${escapeHtml(t("newProjectName"))}</span><input id="app-project-name" maxlength="200"><small>${escapeHtml(t("autoFilledFromFileName"))}</small></label>
          <label class="field"><span>${escapeHtml(t("engine"))}</span><select id="app-render-engine"><option value="lualatex">LuaLaTeX</option></select></label>
          <details id="app-render-fonts"><summary>${escapeHtml(t("extraFonts"))}</summary></details>
          <label class="check"><input id="app-render-svg" type="checkbox"><span>${escapeHtml(t("alsoExportMathAndTikzAs"))}</span></label>
          <p class="notice" data-icon="warning" id="app-render-engine-notice" hidden>${escapeHtml(t("svgOutputIsUnverifiedForThis"))}</p>
        </div></details>
      </div>
    </form>
    <div id="app-render-results" class="sec" hidden><p id="app-render-status" class="sr" role="status"></p><div id="app-render-items" class="stack"></div></div>
    <section class="sec"><div class="sec-head"><h2>${escapeHtml(t("recentConversions"))}</h2><a class="small" href="/app/history/">${escapeHtml(t("allConversionHistory"))}</a></div><div id="app-recent-jobs">${loadingStatus(t("loading"))}</div></section>`,
    locale,
  );
}

export function appHistoryPage(locale: DisplayLocale = "ja"): string {
  const t = appLabels(locale);
  return shell(
    "history",
    t("conversionHistory"),
    `<div class="head"><h1>${escapeHtml(t("conversionHistory"))}</h1></div><section><label class="field"><span>${escapeHtml(t("status"))}</span><select id="app-history-status"><option value="">${escapeHtml(t("allConversionHistory"))}</option>${jobStatuses
      .filter((status) => status !== "deleted" && status !== "deleting")
      .map((status) => `<option value="${status}"></option>`)
      .join(
        "",
      )}</select></label><div id="app-history">${loadingStatus(t("loading"))}</div></section>`,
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

export function appFontsPage(locale: DisplayLocale = "ja") {
  const t = appLabels(locale);
  return shell(
    "fonts",
    t("extraFonts"),
    `<div class="head"><h1>${escapeHtml(t("extraFonts"))}</h1><div class="actions"><button type="button" class="btn primary" id="font-upload" disabled>${escapeHtml(t("fontUpload"))}</button></div></div><div id="app-fonts">${loadingStatus(t("loading"))}</div>`,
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
    `<div id="app-job-detail"><h1>${escapeHtml(t("conversionResult"))}</h1>${loadingStatus(t("loading"))}</div>`,
    locale,
  );
}

export function appSourcePage(locale: DisplayLocale = "ja"): string {
  const t = appLabels(locale);
  return shell(
    "source",
    t("sourceDetails"),
    `<div id="app-source-detail"><div class="head"><div><h1>${escapeHtml(t("inputs"))}</h1><div class="meta">${loadingStatus(t("loading"))}</div></div><div class="actions"></div></div></div>
    <section class="sec"><h2>${escapeHtml(t("conversionHistory"))}</h2><p class="small muted">${escapeHtml(t("deletedConversionsOmitted"))}</p><div id="app-source-jobs">${loadingStatus(t("loading"))}</div></section>`,
    locale,
  );
}

export function appEnvironmentPage(locale: DisplayLocale = "ja"): string {
  const t = appLabels(locale);
  return shell(
    "environment",
    t("renderingEnvironment"),
    `<div class="head"><h1>${escapeHtml(t("renderingEnvironment"))}</h1><a class="btn" href="/app/fonts/">${escapeHtml(t("extraFonts"))}</a></div>
    <div id="app-environment-summary">${loadingStatus(t("loading"))}</div>
    <section class="sec"><div class="sec-head"><h2>${escapeHtml(t("availableResources"))}</h2></div>
      <form class="filter" id="app-environment-search" role="search">
        <label class="field"><span>${escapeHtml(t("kind"))}</span><select name="kind"><option value="packages">${escapeHtml(t("packages"))}</option><option value="fonts">${escapeHtml(t("fonts"))}</option></select></label>
        <label class="field q"><span>${escapeHtml(t("name"))}</span><input type="search" name="query" maxlength="100" placeholder="tikz" required></label>
        <div class="actions"><button class="btn" type="submit">${escapeHtml(t("search"))}</button></div>
      </form><div id="app-environment-results" role="status"></div>
    </section>
    <section class="sec" id="app-limits" hidden><div class="sec-head"><h2>${escapeHtml(t("environmentLimits"))}</h2></div><dl class="kv"></dl></section>`,
    locale,
  );
}
