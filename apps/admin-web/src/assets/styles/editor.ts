export const editor = `
html:has(body[data-app-page="editor"]) { scroll-padding-block-start: 0.75rem; }
body[data-app-page="editor"] #main-content { width: 100%; padding: 0; }
body[data-app-page="editor"] #main-content > :is(#app-error, #app-status):not(:empty) { padding-inline: 0.75rem; }
#app-editor {
  background: transparent;
  border: 0;
  border-radius: 0;
  margin: 0;
  padding: 0;
}
.editor-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  padding: 0.5rem var(--space-3);
  border-bottom: 1px solid var(--line);
  background: var(--bg);
}
.editor-header h1 { margin: 0; font-size: 1rem; }
.editor-main-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem;
  margin-inline-start: auto;
  max-inline-size: 100%;
}
.editor-main-actions .ghost, .editor-pane-bar button.ghost { border-color: transparent; }

#editor-cancel:disabled { display: none; }
.editor-body { width:100%; margin-inline: auto; padding: 1rem 0.875rem; }
.editor-feedback { display: flex; flex-wrap: wrap; column-gap: 1rem; }
.editor-feedback p { color: var(--text-muted); margin: 0 0 0.75rem; }
.editor-feedback p:empty,
#editor-save-status[data-state="saved"],
#editor-preview-status[data-state="succeeded"],
#editor-preview-version[data-state="currentPdf"] { display: none; }
.editor-layout {
  display: grid;
  grid-template-columns: minmax(0, var(--editor-source-weight, 1fr)) minmax(0, var(--editor-preview-weight, 1fr));
  border: 1px solid var(--line);
  border-radius:0;
  overflow: clip;
  background: var(--bg);
}
#editor-workspace, #editor-preview { min-width: 0; }
#editor-preview { background: var(--bg-subtle); border-inline-start: 1px solid var(--line); }
.editor-pane-bar {
  min-height: 3.65rem;
  padding: 0.4rem 0.75rem;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.35rem;
  border-bottom: 1px solid var(--line);
  background: var(--bg);
}
.editor-pane-bar h2 { margin: 0; font-size: 0.9rem; }
#editor-files {
  flex: 1 1 7rem;
  width: auto;
  max-width: min(100%, 18rem);
  text-overflow: ellipsis;
}
#editor-template-field { margin: 0.75rem; }
.editor-preview-actions, .editor-pager, .editor-shortcuts { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem; }
.editor-pager:not(:has(button:enabled)) { display: none; }
.editor-icon {
  min-height: var(--control);
  min-width: var(--control);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  font-size: 1.32rem;
  text-decoration: none;
}
.editor-back { border-radius: 0.5rem; }
.editor-back:hover { background: var(--bg-subtle); }

#editor-source .cm-editor { height: clamp(17rem, calc(100svh - 10rem), 53rem); }
#editor-source .cm-scroller { font-family: ui-monospace, monospace; }
#editor-source .cm-gutters { color: var(--text-muted); background: var(--bg); border-color:var(--line-control); }
#editor-source .cm-activeLine, #editor-source .cm-activeLineGutter { background: var(--bg-subtle); color: var(--text); }
#editor-source .cm-content { font-size: 1rem; }
#editor-source .cm-panels, #editor-source .cm-tooltip { background: var(--bg); color: var(--text); }
#editor-source .cm-cursor { border-color: var(--text); }
#editor-error-list { padding-inline-start: 1.5rem; overflow-wrap: anywhere; }
#editor-error-list li + li { margin-top: 0.5rem; }
#editor-preview canvas {
  display: block;
  width: auto;
  max-width: 100%;
  height: auto;
  margin-inline: auto;
  background:var(--paper);
  box-shadow: 0 1px 5px rgb(0 0 0 / 0.18);
}
.editor-preview-scroll { overflow: auto; max-width: 100%; padding: clamp(0.75rem, 2vw, 1.25rem); }
#editor-preview canvas[data-zoomed="true"] { max-width: none; }
#editor-preview-version, #editor-preview-notice, #editor-pdf-error, #editor-errors { margin: 0; padding: 0.75rem 0.75rem; }
#editor-conflict-dialog { width: min(46rem, calc(100% - 2rem)); }
.editor-conflict-diff { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 1rem; }
.editor-conflict-diff pre { max-height: 35vh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
#editor-preview-version:empty { display: none; }
#editor-layout:not([data-panel="errors"]) #editor-errors,
#editor-layout[data-panel="errors"] #editor-preview-body { display: none; }
#editor-panels { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0.25rem; margin-bottom: 0.5rem; }
#editor-panels button[aria-pressed="false"] { color: var(--text); background: var(--bg); border-color:var(--line-control); }
.editor-dialog { width: min(26rem, calc(100% - 1.5rem)); }
.editor-dialog::backdrop { background: rgb(0 0 0 / 0.42); backdrop-filter: none; }
.editor-dialog-heading { display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; margin-bottom: 0.75rem; }
.editor-dialog-heading h2 { margin: 0; font-size: 1.15rem; }
.editor-dialog-controls { display: grid; gap: 0.5rem; }
.editor-dialog-controls > button { justify-content: flex-start; }
.editor-dialog-controls > label:has(> input[type="checkbox"]) { align-items: center; }
.editor-dialog-group { border-top: 1px solid var(--line); margin-top: 0.75rem; padding-top: 0.75rem; }
.editor-split-control input { padding: 0; }

@media (min-width: 721px) {
  #editor-panels button:not([data-panel="errors"]),
  #editor-panels:not(:has(#editor-error-tab:not([hidden]))) { display: none; }
}
@media (max-width: 720px) {
  .editor-body { padding: 0.5rem; }
  .editor-header { padding: 0.4rem 0.5rem; }
  .editor-main-actions button { padding-inline: 0.5rem; }
  #editor-panels {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    padding: 0.2rem;
    border-radius: 0.5rem;
    background: var(--bg-strong);
  }
  #editor-panels button { padding-inline: 0.35rem; min-width: 0; border-color: transparent; }
  #editor-panels button[aria-pressed="true"] { color: var(--text); background: var(--bg); border-color:var(--line-control); }
  #editor-panels button[aria-pressed="false"] { background: transparent; border-color: transparent; }
  .editor-layout { grid-template-columns: minmax(0, 1fr); }
  .editor-split-control { display: none; }
  #editor-preview { border: 0; }
  #editor-layout:not([data-panel="source"]) #editor-workspace,
  #editor-layout[data-panel="source"] #editor-preview { display: none; }
  #editor-source .cm-editor { height: clamp(15rem, calc(100svh - 13rem), 44rem); }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { scroll-behavior: auto !important; }
}
`;
