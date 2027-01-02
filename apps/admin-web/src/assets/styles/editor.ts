import { mask } from "./symbols.js";
export const editor = `
html:has(body[data-app-page="editor"]) { scroll-padding-block-start:.75rem; }
body[data-app-page="editor"] #main-content { margin:0; width:100%; max-width:none; padding:0; }
#app-editor { display:flex; flex-direction:column; height:100dvh; margin:0; padding:0; }
.editor-header,.editor-title,.editor-state,.editor-pane-bar { display:flex; align-items:center; gap:.5rem; min-width:0; }
.editor-header { min-height:var(--header); padding:.25rem .75rem .25rem .5rem; border-bottom:var(--border); }
.editor-title { flex:1; gap:.75rem; }
.editor-title h1,#editor-filename { font-size:var(--font-md); white-space:nowrap; min-width:0; overflow:hidden; text-overflow:ellipsis; }
.editor-state { flex:none; flex-wrap:wrap; max-width:80%; gap:.125rem .75rem; }
.editor-header .actions { gap:.375rem; }
#editor-preview-status:empty,#editor-preview-status[data-busy],#editor-panels,#editor-files,#editor-keys,
#editor-preview-version:empty,#editor-preview-version[data-state=currentPdf],#editor-connection:not(:has(span:not(:empty),a:not([hidden]))) { display:none; }
#editor-build[aria-disabled=true] { color:var(--text); background:var(--bg-strong); border-color:var(--line-control); cursor:progress; }
#app-editor > dialog { margin:auto; }
#editor-question-error, #editor-message, #editor-preview-notice, #editor-pdf-error { text-wrap:balance; overflow-wrap:anywhere; }
#editor-question-error :is(.extension-conjunction,.extension-ending) { display:inline-block; white-space:nowrap; overflow-wrap:normal; }
#editor-message { margin-inline:var(--space-3); }
#editor-message:empty { display:none; }
#editor-banner,#editor-connection { flex-wrap:wrap; border-radius:0; padding:.5rem .75rem; font-size:var(--font-sm); background:var(--bg-subtle); }
#editor-connection { flex:none; overflow-wrap:anywhere; }
#editor-connection-label { display:flex; flex-wrap:wrap; gap:.125rem .75rem; align-items:baseline; }
#editor-connection-label .tz { margin:0; }
#editor-connection-label time { white-space:nowrap; }
#editor-banner { background:var(--danger-soft); align-items:center; }
#editor-banner > div:first-child { flex:1 1 14rem; }
#editor-layout { display:grid; grid-template-columns:13rem minmax(0,var(--editor-source-weight,1fr)) minmax(0,var(--editor-preview-weight,1fr)); flex:1; min-height:11rem; }
#editor-layout > div { display:flex; flex-direction:column; min-width:0; min-height:0; }
#editor-layout > div + div { border-inline-start:var(--border); }
.editor-pane-bar { justify-content:space-between; min-height:max(2.75rem,var(--control)); padding:0 .375rem 0 .75rem; border-bottom:var(--border); font-size:var(--font-sm); }
.editor-pane-bar :is(h2,#editor-filename) { font-size:var(--font-sm); }
#editor-tree { flex:1; overflow:auto; padding:.375rem; font-size:var(--font-sm); }
#editor-tree button { padding-inline:.5rem; }
#editor-tree button:not([aria-current]) > span { text-decoration:underline; text-underline-offset:.2em; }
#editor-tree button[aria-current] { background:var(--selected); font-weight:600; text-decoration:none; }
#editor-tree .nested { padding-inline-start:1.5rem; }
#editor-tree small,#editor-tree div { color:var(--text-muted); font-weight:400; }
#editor-tree div { padding:.25rem .5rem; }
#editor-source { flex:1; min-height:0; }
#editor-source .cm-editor { height:100%; }
#editor-source .cm-scroller { font:var(--font-sm)/1.65 var(--font-code); }
#editor-source .cm-gutters { color:var(--text-muted); background:var(--bg); border:0; }
#editor-source .cm-lineNumbers .cm-gutterElement { min-width:3.25rem; padding-right:.75rem; }
#editor-source .cm-activeLine { background:var(--bg-subtle); }
#editor-source .cm-cursor { border-color:var(--text); }
#editor-source :is(.cm-panels,.cm-tooltip) { background:var(--bg); color:var(--text); border-color:var(--line); }
#editor-source .cm-editor.cm-focused { outline:var(--focus-ring); outline-offset:-3px; }
#editor-source .cm-content { caret-color:var(--text); }
#editor-source :is(.cm-search .cm-textfield,.cm-search .cm-button) { min-height:var(--control); max-width:100%; background:var(--bg); color:var(--text); border:var(--border-control); border-radius:var(--radius); font-size:var(--font-md); }
#editor-source .cm-search { display:flex; flex-wrap:wrap; align-items:center; gap:.25rem .5rem; padding-inline-end:calc(var(--control) + .5rem); }
#editor-source .cm-search :is(input,button,label) { margin:0; }
#editor-source .cm-search label { white-space:normal; gap:.25rem; font-size:var(--font-sm); }
@media (max-width: 720px) {
  #editor-source .cm-search { display:grid; grid-template-columns:repeat(6,minmax(0,1fr)); align-items:stretch; }
  #editor-source .cm-search .cm-textfield { grid-column:1/-1; }
  #editor-source .cm-search :is(label,.cm-button) { grid-column:span 2; overflow-wrap:anywhere; white-space:normal; }
  #editor-source .cm-search :is([name=replace],[name=replaceAll]).cm-button { grid-column:span 3; }
}
#editor-source .cm-search br { display:none; }
@media (min-width:721px) {
  #editor-source .cm-search { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)) minmax(min(6rem,25%),1fr); }
  #editor-source .cm-search :is(.cm-textfield,.cm-button,label) { min-width:0; width:100%; white-space:normal; overflow-wrap:anywhere; }
  #editor-source .cm-search .cm-textfield { grid-column:1/4; }
  #editor-source .cm-search label { grid-column:span 2; }
  #editor-source .cm-search [name=replaceAll] { grid-column:span 2; }
}
#editor-source .cm-search .cm-textfield { flex:1 1 12rem; }
#editor-source .cm-search [name=close] { box-shadow:none; min-width:var(--control); min-height:var(--control); font-size:1.5rem; }
#editor-source .cm-search .cm-button { font-size:var(--font-sm); font-weight:500; padding-inline:.25rem; }
#editor-source .cm-search .cm-button:hover { background:var(--bg-subtle); }
#editor-source :is(.cm-searchMatch,.cm-selectionBackground,.cm-selectionMatch) { background:var(--selected); }
#editor-source .cm-searchMatch-selected { text-decoration:underline; }
#editor-source .cm-tooltip-autocomplete li[aria-selected=true] { background:var(--selected); color:var(--text); text-decoration:underline; }
#editor-source .cm-completionIcon { color:var(--text-muted); opacity:1; }
#editor-source .cm-specialChar { color:var(--danger); }
#editor-source .cm-line.editor-error-line { background:var(--danger-soft); }
#editor-source .cm-lineNumbers .editor-error-number { color:var(--danger); font-weight:500; }
#editor-source .editor-error-number::before { content:""; display:inline-block; width:1rem; height:1rem; vertical-align:middle; background:currentColor; margin-right:.25rem; mask:${mask("failure")} center / contain no-repeat; }
#editor-errors { overflow:auto; flex:none; max-height:45%; border-top:var(--border); padding:.5rem .75rem; }
#editor-count { font-size:var(--font-sm); line-height:1.75rem; }
#editor-error-list li { padding-top:.5rem; }
#editor-error-list .jump { display:inline; min-height:var(--control); padding:0; color:var(--link); background:none; border:0; box-shadow:none; text-decoration:underline; text-underline-offset:.2em; }
#editor-preview .editor-pane-bar { flex-wrap:wrap; padding-inline:.75rem; }
#editor-preview .actions:first-child { gap:.125rem; }
#editor-preview .actions:last-child { gap:.75rem; }
#editor-view-menu:not([open]) > div { display:none; }
#editor-template-field,#editor-view-menu .field { padding:.375rem; }
.editor-preview-scroll { flex:1; overflow:auto; background:var(--canvas); padding:1rem; }
.editor-preview-scroll .notice,#editor-retry-preview { margin-bottom:.75rem; }
#editor-pdf-error[hidden] + #editor-retry-preview { display:none; }
@media (forced-colors: active) { #editor-source .editor-error-number::before { forced-color-adjust:none; background:CanvasText; } }
#editor-canvas { display:block; width:100%; height:auto; margin-inline:auto; background:var(--paper); box-shadow:0 1px 3px rgb(0 0 0 / .18); }
#editor-conflict-dialog { width:min(46rem,100% - 2rem); }
#app-editor :is(#editor-conflict-dialog,#editor-recovery-dialog)[open] { display:grid; grid-template-columns:minmax(0,1fr); gap:.75rem; }
.editor-conflict-diff { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr)); gap:1rem; }
.editor-conflict-diff pre { max-height:35vh; overflow:auto; white-space:pre-wrap; }
#app-editor .foot { flex-wrap:wrap; }
#app-editor .seg button { white-space:normal; }
@media (max-width:1100px) {
 #editor-layout { grid-template-columns:minmax(0,var(--editor-source-weight,1fr)) minmax(0,var(--editor-preview-weight,1fr)); }
 #editor-layout #editor-files-pane,#editor-filename { display:none; }
 #editor-layout #editor-workspace { border:0; }
 #editor-files { display:block; flex:1; width:0; }
}
@media (max-width:720px) {
 .editor-header { padding-inline:.25rem; gap:.25rem; }
 .editor-title { display:block; line-height:1.35; }
 .editor-title h1 { font-size:var(--font-sm); }
 .editor-state { max-width:100%; }
 #editor-preview-status[data-busy] { display:inline-flex; }
 #editor-source-actions,#editor-build[aria-disabled=true],.editor-split-control { display:none; }
 #editor-panels { display:grid; margin:.375rem .5rem; grid-auto-columns:auto; }
 #editor-error-tab::before { margin-right:.25rem; }
 #editor-layout { grid-template-columns:minmax(0,1fr); }
 #editor-layout #editor-preview { border:0; }
 #editor-layout:not([data-panel=preview]) #editor-preview,
 #editor-layout[data-panel=preview] #editor-workspace,
 #editor-layout[data-panel=errors] :is(#editor-source,.editor-pane-bar),
 #editor-layout[data-panel=source] #editor-errors { display:none; }
 #editor-errors { flex:1; border:0; max-height:none; }
 #editor-layout[data-panel=source]:has(.cm-editor) #editor-keys { display:flex; }
 #editor-keys button { justify-content:center; border:var(--border-control); border-radius:0; box-shadow:none; }
 #editor-keys button + button { border-inline-start:0; }
 #editor-keys button:first-child { border-radius:var(--radius) 0 0 var(--radius); }
 #editor-keys button:last-child { border-radius:0 var(--radius) var(--radius) 0; }
 /* Fit width can wrap to the left edge. Anchor its panel to the whole bar. */
 #editor-preview .editor-pane-bar { position:relative; padding-inline:.5rem; }
 #editor-view-menu { position:static; }
 #editor-view-menu > div { inset-inline-end:.5rem; }
 .editor-pane-bar { min-height:3rem; padding-inline:.5rem .25rem; }
}
@media (max-width:400px) {
 .editor-header { flex-wrap:wrap; row-gap:.375rem; }
 .editor-title { display:contents; }
 .editor-title h1 { flex:1 1 0; }
 .editor-state { order:5; flex:1 1 100%; padding-inline-start:3rem; }
 .editor-header button { padding-inline:.5rem; }
}
@media (max-height:30rem) {
 #app-editor { height:auto; }
 #editor-layout { flex:auto; }
 #editor-source .cm-editor { height:auto; min-height:15rem; }
 #editor-errors,.editor-preview-scroll,#editor-tree { max-height:none; overflow:visible; }
 #editor-canvas { max-width:100%; }
}
`;
