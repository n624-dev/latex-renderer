import { icon } from "../assets/icons.js";
import { escapeHtml } from "../templates-shared.js";
import { appLabels } from "../app-messages.js";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { editorChrome } from "./chrome-messages.js";

export function editorContent(projectId: string, locale: DisplayLocale) {
  const t = appLabels(locale);
  const label = (key: Parameters<typeof t>[0]) => escapeHtml(t(key));
  const chrome = editorChrome[locale];
  const symbols = ["&#92;", "{}", "$$", "%"]
    .map(
      (value) =>
        `<button class="item" type="button" data-insert="${value}"><code>${value}</code></button>`,
    )
    .join("");
  const add = `<button class="item" id="editor-new-file" disabled data-editor-message="addFile">${label("addTextFile")}</button>
 <button class="item" id="editor-attach" disabled data-editor-message="attachFile">${label("attachAFile")}</button>`;
  return `<section id="app-editor" data-project-id="${escapeHtml(projectId)}">
 <header class="editor-header">
 <a class="btn quiet icon" href="/app/projects/${escapeHtml(projectId)}/" aria-label="${label("backToProject")}" data-editor-aria="back">${icon("back")}</a>
 <div class="editor-title"><h1 id="editor-title">${label("texEditor")}</h1>
 <div class="editor-state"><span class="state" id="editor-save-status" data-editor-message="loading"><span data-app-loading>${label("loading")}</span></span>
 <span class="state" id="editor-preview-status" role="status"></span></div></div>
 <div class="actions">
 <details class="menu" id="editor-source-actions" hidden><summary class="btn quiet"><span data-editor-message="symbols"></span>${icon("expand")}</summary><div>${symbols}</div></details>
 <button id="editor-cancel" hidden disabled data-editor-message="cancel">${label("cancel")}</button>
 <button class="primary" id="editor-build" disabled data-editor-message="compile">${label("compile")}</button>
 <details class="menu" id="editor-more"><summary class="btn quiet icon" data-editor-aria="more">${icon("more")}</summary><div>
 <button class="item" id="editor-save-revision" disabled data-editor-dialog="editor-keep-dialog"><span data-editor-message="saveRevision">${label("saveARevision")}</span></button>
 <button class="item" id="editor-fonts" disabled><span data-editor-message="extraFonts"></span></button>
 <a class="item" id="editor-build-detail" hidden data-editor-message="buildLog"></a><hr>
 <button class="item" data-editor-dialog="editor-settings-dialog"><span data-editor-message="editorSettings">${escapeHtml(chrome.editorSettings)}</span></button>
 </div></details></div></header>
 <div id="editor-panels" class="seg" role="group" data-editor-aria="editorView">
 <button data-panel="source" aria-controls="editor-workspace" aria-pressed="true" data-editor-message="code"></button>
 <button data-panel="preview" aria-controls="editor-preview" aria-pressed="false">PDF</button>
 <button id="editor-error-tab" data-panel="errors" aria-controls="editor-errors" aria-pressed="false" data-editor-message="errors"></button>
 </div>
 <div id="editor-banner" class="notice bad" role="alert" hidden>
 <div><strong id="editor-failure"></strong> <span id="editor-reason"></span> <span id="editor-retained" data-editor-message="retained"></span></div>
 <div class="actions"><button id="editor-retry-save" data-editor-message="retrySave" hidden></button>
 <button id="editor-review-conflict" data-editor-message="reviewConflict" hidden></button>
 <button id="editor-save-copy" class="quiet" data-editor-message="saveUnsavedCopy" hidden></button></div></div>
 <div class="notice" id="editor-message" role="status"></div>
 <div id="editor-layout" data-panel="source">
 <div id="editor-files-pane">
 <div class="editor-pane-bar"><h2 data-editor-message="file"></h2>
 <details class="menu"><summary class="btn quiet icon" data-editor-aria="addFile">${icon("add")}</summary><div>
 <button class="item" data-forward="editor-new-file" data-editor-message="addFile"></button>
 <button class="item" data-forward="editor-attach" data-editor-message="attachFile"></button>
 </div></details></div><div id="editor-tree" role="group" data-editor-aria="file"></div></div>
 <div id="editor-workspace">
 <div class="editor-pane-bar"><h2 id="editor-filename"></h2>
 <select id="editor-files" data-editor-aria="file" disabled></select>
 <details class="menu" id="editor-file-menu"><summary class="btn quiet icon" data-editor-aria="manageFiles">${icon("more")}</summary><div>
 <button id="editor-search" class="item" data-editor-message="searchReplace"></button>
 <label id="editor-template-field" hidden><span data-editor-message="template"></span>
 <select id="editor-template"><option value="" data-editor-message="chooseTemplate"></option>
 <option value="article" data-editor-message="article"></option><option value="report" data-editor-message="report"></option>
 <option id="editor-template-japanese" value="japanese" hidden data-editor-message="japaneseDocument"></option></select></label>
 ${add}<hr>
 <button class="item" id="editor-rename-file" disabled data-editor-message="renameFile"></button>
 <button class="item" id="editor-entrypoint" disabled data-editor-message="setMain"></button>
 <button class="item danger" id="editor-remove-file" disabled data-editor-message="deleteFile"></button></div></details></div>
 <input id="editor-upload" type="file" accept=".png,.jpg,.jpeg,.pdf,.tex,.sty,.cls,.bib,.bst,.csv,.dat,.txt" hidden disabled>
 <div id="editor-source"></div>
 <section id="editor-errors" aria-labelledby="editor-count">
 <h2 id="editor-count"></h2><p class="small muted" id="editor-diagnostics-status"></p>
 <ol id="editor-error-list" class="issues"></ol>
 <a id="editor-error-detail" hidden data-editor-message="buildLog"></a></section>
 <div id="editor-keys" role="group" data-editor-aria="insertSymbols">${symbols}</div></div>
 <div id="editor-preview">
 <div class="editor-pane-bar"><div class="actions">
 <button id="editor-prev" class="icon quiet" disabled data-editor-aria="previousPage">${icon("back")}</button>
 <span class="num small" id="editor-page"></span>
 <button id="editor-next" class="icon quiet" disabled data-editor-aria="nextPage">${icon("next")}</button></div>
 <div class="actions"><details class="menu" id="editor-view-menu"><summary class="btn quiet"><span id="editor-scale" data-editor-message="fitWidth"></span>${icon("expand")}</summary><div>
 <label class="field"><span data-editor-message="zoom"></span>
 <select id="editor-zoom"><option value="" data-editor-message="fitWidth"></option><option>125%</option><option>150%</option><option>200%</option></select></label>
 <label class="field"><span data-editor-message="format"></span>
 <select id="editor-preview-mode"><option value="pdf">PDF</option><option value="png" data-editor-message="lightweightPng"></option></select></label>
 </div></details><a id="editor-pdf" class="btn" hidden data-editor-message="downloadPdf"></a></div></div>
 <div class="editor-preview-scroll" tabindex="0" role="region" aria-label="PDF">
 <p id="editor-preview-version" class="notice warn" data-icon="warning"></p>
 <p id="editor-pdf-error" role="alert" class="notice bad" data-icon="failure" hidden></p>
 <button id="editor-retry-preview" type="button" data-editor-message="retryPreview" hidden></button>
 <p id="editor-preview-notice" class="notice" data-icon="info" role="status" hidden></p>
 <canvas id="editor-canvas" role="img" hidden></canvas></div></div></div>
 <div id="editor-connection" role="status"><span id="editor-connection-label"></span> <a id="editor-login" hidden target="_blank" rel="noopener" data-editor-message="signIn"></a></div>
 <dialog id="editor-settings-dialog" aria-labelledby="editor-settings-title"><form method="dialog">
 <h2 id="editor-settings-title" data-editor-message="editorSettings"></h2>
 <fieldset><legend data-editor-message="compile"></legend>
 <label class="field"><span data-editor-message="engine"></span><select id="editor-engine" disabled></select></label>
 <label class="check"><input id="editor-auto" type="checkbox" checked><span data-editor-message="autoCompile"></span></label></fieldset>
 <fieldset><legend data-editor-message="view"></legend>
 <label class="field editor-split-control"><span data-editor-message="editorWidth"></span><input id="editor-split" type="range" min="30" max="70" value="50"></label>
 <label class="field"><span data-editor-message="language"></span><select id="editor-language" disabled></select></label>
 <div class="field"><span data-editor-message="appearance"></span><div class="seg" role="group" data-editor-aria="appearance">
 <button type="button" data-theme-set="system" data-editor-message="themeSystem"></button>
 <button type="button" data-theme-set="light" data-editor-message="themeLight"></button>
 <button type="button" data-theme-set="dark" data-editor-message="themeDark"></button></div></div></fieldset>
 <div class="foot"><button data-editor-message="close"></button></div></form></dialog>
 <dialog id="editor-keep-dialog" aria-labelledby="editor-keep-title"><form id="editor-keep-form" method="dialog">
 <h2 id="editor-keep-title" data-editor-message="saveRevision"></h2><p data-editor-message="revisionHint"></p>
 <label class="field"><span data-editor-message="revisionName"></span><input id="editor-revision-name" required autofocus></label>
 <label class="field"><span data-editor-message="revisionOutputs"></span><select id="editor-revision-outputs"><option value="pdf">PDF</option><option value="svg">PDF + SVG</option></select></label>
 <details id="editor-revision-fonts"><summary id="editor-fonts-summary" data-editor-message="extraFonts"></summary><p class="small muted" data-editor-message="fontPreview"></p></details>
 <div class="foot"><button formnovalidate data-editor-message="dismiss" value="cancel" type="button" id="editor-keep-cancel"></button><button class="primary" data-editor-message="saveRevision"></button></div></form></dialog>
 <dialog id="editor-question" aria-labelledby="editor-question-title"><form id="editor-question-form" method="dialog">
 <h2 id="editor-question-title"></h2>
 <label class="field" id="editor-question-field"><span id="editor-question-label"></span><input class="mono" id="editor-input" required placeholder="chapter1.tex" aria-describedby="editor-question-error"></label>
 <p class="notice bad" id="editor-question-error" role="alert" hidden></p>
 <div class="foot"><button type="button" data-editor-message="dismiss" id="editor-dismiss"></button><button class="primary" id="editor-accept" value="ok"></button></div></form></dialog>

      <dialog id="editor-recovery-dialog" aria-labelledby="editor-recovery-title" aria-describedby="editor-recovery-path editor-recovery-status">
        <h2 id="editor-recovery-title" data-editor-message="unsaved"></h2>
        <p id="editor-recovery-path"></p>
        <p id="editor-recovery-status" role="status"></p>
        <div class="foot"><button id="editor-recovery-restore" type="button" data-editor-message="restoreUnsaved"></button>
        <button id="editor-recovery-copy" type="button" class="secondary" data-editor-message="saveUnsavedCopy"></button>
        <button id="editor-recovery-discard" type="button" class="ghost" data-editor-message="discardUnsaved"></button></div>
      </dialog>
      <dialog id="editor-conflict-dialog" aria-labelledby="editor-conflict-title">
        <h2 id="editor-conflict-title" data-editor-message="reviewConflict"></h2>
        <p id="editor-conflict-path"></p>
        <p id="editor-conflict-status" role="status"></p>
        <div id="editor-conflict-diff" class="editor-conflict-diff" hidden>
          <div><h3 id="editor-conflict-server-title" data-editor-message="currentServerFile"></h3><pre id="editor-conflict-server" tabindex="0" role="region" aria-labelledby="editor-conflict-server-title"></pre></div>
          <div><h3 id="editor-conflict-local-title" data-editor-message="myEdits"></h3><pre id="editor-conflict-local" tabindex="0" role="region" aria-labelledby="editor-conflict-local-title"></pre></div>
        </div>
        <div class="foot"><button id="editor-conflict-apply" type="button" data-editor-message="applyMyEdits" hidden disabled></button>
        <button id="editor-conflict-reload" type="button" class="secondary" data-editor-message="reloadComparison" hidden></button>
        <button id="editor-conflict-save-copy" type="button" class="secondary" data-editor-message="saveUnsavedCopy" hidden></button>
        <button id="editor-conflict-open-latest" type="button" data-editor-message="openLatestDraft" hidden disabled></button>
        <form method="dialog"><button data-editor-message="close"></button></form></div>
      </dialog>
</section>`;
}
