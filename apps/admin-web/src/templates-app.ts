import { icon } from "./assets/icons.js";
import { readBrowserAsset } from "./browser-assets.js";
import { styles } from "./assets/styles.js";
import { assetHash } from "./asset-url.js";
import { localizedAppScript } from "./assets/localized-app-script.js";
import type { AppBrowserPage } from "./browser-pages.js";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { SOURCE_FILE_EXTENSIONS } from "@latex-renderer/shared/resource-limits";
import { appLabels } from "./app-messages.js";
import {
  editorChrome,
  type EditorChromeMessage,
} from "./editor/chrome-messages.js";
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
  return `<header class="top">${brand("/app/")}${navigation(false)}<div class="top-end"><a id="admin-link" class="btn quiet not-phone" href="/admin/" hidden>${admin}</a>${preferences(locale, { phone, logout: "app-logout" })}</div></header>`;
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
    `<div class="hero"><h1>${escapeHtml(t("projects"))}</h1></div><section><form id="app-project-create" class="inline-form"><label>${escapeHtml(t("newProjectName"))}<input name="displayName" maxlength="200" required></label><button type="submit">${escapeHtml(t("create"))}</button></form></section><section><div id="app-projects">${loadingStatus(t("loading"))}</div></section>`,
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

function editorDialog(
  id: string,
  heading: EditorChromeMessage,
  locale: DisplayLocale,
  content: string,
): string {
  const chrome = editorChrome[locale];
  return `<dialog id="${id}" class="editor-dialog" aria-labelledby="${id}-title">
    <div class="editor-dialog-heading">
      <h2 id="${id}-title" data-editor-message="${heading}">${escapeHtml(chrome[heading])}</h2>
      <form method="dialog"><button class="editor-icon ghost" type="submit" aria-label="${escapeHtml(chrome.close)}" data-editor-aria="close">×</button></form>
    </div>
    ${content}
  </dialog>`;
}

export function appProjectEditorPage(
  projectId: string,
  nonce: string,
  editorVersion?: string,
  locale: DisplayLocale = "ja",
): string {
  const t = appLabels(locale);
  const chrome = editorChrome[locale];
  const label = (key: Parameters<typeof t>[0]) => escapeHtml(t(key));
  const fileDialog = editorDialog(
    "editor-file-dialog",
    "manageFiles",
    locale,
    `
    <div class="editor-dialog-controls">
      <button id="editor-new-file" type="button" class="ghost" disabled data-editor-message="addFile">${label("addTextFile")}</button>
      <label><span data-editor-message="attachFile">${label("attachAFile")}</span><input id="editor-upload" type="file" accept=".png,.jpg,.jpeg,.pdf,.tex,.sty,.cls,.bib,.bst,.csv,.dat,.txt" disabled></label>
    </div>
    <div class="editor-dialog-controls editor-dialog-group">
      <button id="editor-rename-file" type="button" class="ghost" disabled data-editor-message="renameFile">${label("renameFile")}</button>
      <button id="editor-remove-file" type="button" class="ghost" disabled data-editor-message="deleteFile">${label("deleteFile")}</button>
      <button id="editor-entrypoint" type="button" class="ghost" disabled data-editor-message="setMain">${label("setAsMainDocument")}</button>
    </div>
    <div id="editor-source-actions" class="editor-dialog-controls editor-dialog-group" hidden>
      <button id="editor-search" type="button" class="ghost" data-editor-message="searchReplace">${label("searchAndReplace")}</button>
      <div class="editor-shortcuts" role="group" aria-label="${escapeHtml(chrome.insertSymbols)}" data-editor-aria="insertSymbols">
        <button type="button" class="ghost" data-insert="&#92;">&#92;</button>
        <button type="button" class="ghost" data-insert="{">{</button>
        <button type="button" class="ghost" data-insert="}">}</button>
        <button type="button" class="ghost" data-insert="$">$</button>
        <button type="button" class="ghost" data-insert="%">%</button>
      </div>
    </div>`,
  );
  const settings = editorDialog(
    "editor-settings-dialog",
    "editorSettings",
    locale,
    `
    <div class="editor-dialog-controls">
      <label><span data-editor-message="engine">${label("engine")}</span><select id="editor-engine" disabled></select></label>
      <label><input id="editor-auto" type="checkbox" checked> <span data-editor-message="autoCompile">${label("autoCompile")}</span></label>
    </div>
    <div class="editor-dialog-controls editor-dialog-group">
      <label><span data-editor-message="revisionOutputs">${label("outputsForTheSavedRevision")}</span><select id="editor-revision-outputs"><option value="pdf">PDF</option><option value="svg">PDF + SVG</option></select></label>
      <button id="editor-save-revision" type="button" class="ghost" disabled data-editor-message="saveRevision">${label("saveARevision")}</button>
    </div>
    <div class="editor-dialog-controls editor-dialog-group">
      <label><span data-editor-message="language">${label("displayLanguage")}</span><select id="editor-language" disabled></select></label>
      <button type="button" class="ghost" data-theme-toggle>${label("themeSystem")}</button>
      <label class="editor-split-control"><span data-editor-message="editorWidth">${label("editorWidth")}</span><input id="editor-split" type="range" min="30" max="70" value="50"></label>
      <a id="editor-build-detail" hidden data-editor-message="buildLog">${label("compileResultAndLog")}</a>
    </div>`,
  );
  const previewSettings = editorDialog(
    "editor-preview-dialog",
    "previewSettings",
    locale,
    `
    <div class="editor-dialog-controls">
      <label><span data-editor-message="format">${label("previewFormat")}</span>
        <select id="editor-preview-mode"><option value="pdf">PDF</option><option value="png" data-editor-message="lightweightPng">${label("pngLightweightPreview")}</option></select>
      </label>
      <label><span data-editor-message="zoom">${label("zoom")}</span>
        <select id="editor-zoom"><option value="" data-editor-message="fitWidth">${label("fitWidth")}</option><option value="125%">125%</option><option value="150%">150%</option><option value="200%">200%</option></select>
      </label>
    </div>`,
  );
  return shell(
    "editor",
    t("texEditor"),
    `<section id="app-editor" data-project-id="${escapeHtml(projectId)}">
      <header class="editor-header">
        <a class="editor-icon editor-back" href="/app/projects/${escapeHtml(projectId)}/" aria-label="${label("backToProject")}" data-editor-aria="back">${icon("back")}</a>
        <h1 data-editor-message="title">${label("texEditor")}</h1>
        <div class="editor-main-actions">
          <button class="primary" id="editor-build" type="button" disabled data-editor-message="compile">${label("compile")}</button>
          <button id="editor-cancel" type="button" class="ghost" disabled data-editor-message="cancel">${label("cancel")}</button>
          <button type="button" class="ghost" data-editor-dialog="editor-settings-dialog" aria-haspopup="dialog" data-editor-message="editorSettings">${escapeHtml(chrome.editorSettings)}</button>
        </div>
      </header>
      <div class="editor-body">
        <div class="editor-feedback">
          <p id="editor-save-status" role="status" data-editor-message="loading">${label("loading")}</p>
          <button id="editor-retry-save" type="button" class="ghost" data-editor-message="retrySave" hidden>${escapeHtml(chrome.retrySave)}</button>
          <button id="editor-review-conflict" type="button" class="ghost" data-editor-message="reviewConflict" hidden></button>
          <button id="editor-save-copy" type="button" class="ghost" data-editor-message="saveUnsavedCopy" hidden></button>
          <p id="editor-preview-status" role="status"></p>
        </div>
        <div id="editor-panels" role="group" aria-label="${label("editorView")}" data-editor-aria="editorView">
          <button type="button" data-panel="source" aria-controls="editor-workspace" aria-pressed="true" data-editor-message="code">${label("code")}</button>
          <button type="button" data-panel="preview" aria-controls="editor-preview-body" aria-pressed="false">PDF</button>
          <button id="editor-error-tab" type="button" data-panel="errors" aria-controls="editor-errors" aria-pressed="false" hidden data-editor-message="errors">${label("errors")}</button>
        </div>
        <div id="editor-layout" class="editor-layout" data-panel="source">
          <div id="editor-workspace">
            <div class="editor-pane-bar">
              <select id="editor-files" aria-label="${label("file")}" data-editor-aria="file" disabled></select>
              <button type="button" class="ghost" data-editor-dialog="editor-file-dialog" aria-haspopup="dialog" data-editor-message="manageFiles">${escapeHtml(chrome.manageFiles)}</button>
            </div>
            <label id="editor-template-field" hidden><span data-editor-message="template">${label("template")}</span>
              <select id="editor-template">
                <option value="" data-editor-message="chooseTemplate">${label("chooseATemplate")}</option>
                <option value="article" data-editor-message="article">${label("article")}</option>
                <option value="report" data-editor-message="report">${label("report")}</option>
                <option id="editor-template-japanese" value="japanese" hidden data-editor-message="japaneseDocument">${label("japaneseDocument")}</option>
              </select>
            </label>
            <div id="editor-source"></div>
          </div>
          <div id="editor-preview">
            <div id="editor-preview-body">
              <div class="editor-pane-bar">
                <h2>PDF</h2>
                <div class="editor-preview-actions">
                  <div class="editor-pager">
                    <button id="editor-prev" type="button" class="editor-icon ghost" disabled aria-label="${label("previousPage")}" data-editor-aria="previousPage">${icon("back")}</button>
                    <button id="editor-next" type="button" class="editor-icon ghost" disabled aria-label="${label("nextPage")}" data-editor-aria="nextPage">${icon("next")}</button>
                  </div>
                  <button type="button" class="editor-icon ghost" data-editor-dialog="editor-preview-dialog" aria-haspopup="dialog" aria-label="${escapeHtml(chrome.previewSettings)}" data-editor-aria="previewSettings">${icon("more")}</button>
                  <a id="editor-pdf" class="button ghost" hidden data-editor-message="downloadPdf">${label("savePdf")}</a>
                </div>
              </div>
              <p id="editor-preview-version"></p>
              <div class="editor-preview-scroll"><canvas id="editor-canvas" hidden></canvas></div>
              <p id="editor-pdf-error" role="alert" hidden></p>
              <p id="editor-preview-notice" role="status" hidden></p>
            </div>
            <div id="editor-errors" aria-live="polite">
              <p id="editor-diagnostics-status" data-editor-message="noErrors">${label("noCompileErrors")}</p>
              <ol id="editor-error-list"></ol>
              <a id="editor-error-detail" hidden data-editor-message="buildLog">${label("compileResultAndLog")}</a>
            </div>
          </div>
        </div>
      </div>
      ${fileDialog}${settings}${previewSettings}
      <dialog id="editor-recovery-dialog" aria-labelledby="editor-recovery-title" aria-describedby="editor-recovery-path editor-recovery-status">
        <h2 id="editor-recovery-title" data-editor-message="unsaved"></h2>
        <p id="editor-recovery-path"></p>
        <p id="editor-recovery-status" role="status"></p>
        <button id="editor-recovery-restore" type="button" data-editor-message="restoreUnsaved"></button>
        <button id="editor-recovery-copy" type="button" class="secondary" data-editor-message="saveUnsavedCopy"></button>
        <button id="editor-recovery-discard" type="button" class="ghost" data-editor-message="discardUnsaved"></button>
      </dialog>
      <dialog id="editor-conflict-dialog" aria-labelledby="editor-conflict-title">
        <h2 id="editor-conflict-title" data-editor-message="reviewConflict"></h2>
        <p id="editor-conflict-path"></p>
        <p id="editor-conflict-status" role="status"></p>
        <div id="editor-conflict-diff" class="editor-conflict-diff" hidden>
          <div><h3 id="editor-conflict-server-title" data-editor-message="currentServerFile"></h3><pre id="editor-conflict-server" tabindex="0" role="region" aria-labelledby="editor-conflict-server-title"></pre></div>
          <div><h3 id="editor-conflict-local-title" data-editor-message="unsaved"></h3><pre id="editor-conflict-local" tabindex="0" role="region" aria-labelledby="editor-conflict-local-title"></pre></div>
        </div>
        <button id="editor-conflict-apply" type="button" data-editor-message="applyMyEdits" hidden disabled></button>
        <button id="editor-conflict-reload" type="button" class="secondary" data-editor-message="reloadComparison" hidden></button>
        <button id="editor-conflict-save-copy" type="button" class="secondary" data-editor-message="saveUnsavedCopy" hidden></button>
        <button id="editor-conflict-open-latest" type="button" data-editor-message="openLatestDraft" hidden disabled></button>
        <form method="dialog"><button class="ghost" data-editor-message="close"></button></form>
      </dialog>
    </section>`,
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
