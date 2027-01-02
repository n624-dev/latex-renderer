export const dialogs = `
/* Dialog */
dialog { inline-size: min(28rem, calc(100% - 2rem)); max-block-size: calc(100dvh - 2rem); overflow: auto; padding: 1.25rem; border: var(--border); border-radius: var(--radius-lg); background: var(--bg); color: var(--text); box-shadow: var(--shadow-overlay); }
dialog::backdrop { background: rgb(0 0 0 / 0.4); }
dialog .pager .btn { min-block-size: calc(var(--control) + 1px); }
/* The column never grows with its content, so only a code box scrolls sideways. */
dialog form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; }
/* Leave room for the native date, time and picker even with a scrollbar. */
dialog input[type=datetime-local] { min-inline-size:0; }
@media (max-width: 22rem) {
  dialog:has(input[type=datetime-local]) { inline-size:calc(100% - 1rem); max-inline-size:100%; padding-inline:.75rem; }
}
.dialog-summary .retention-review { margin-block-start:.75rem; }
.attributes.retention-review > li { grid-template-columns:minmax(0,1fr); border-block-start:var(--border); padding-block-start:.5rem; }
@media(max-width:720px) {
  dialog .retention-review .kv { grid-template-columns:minmax(0,1fr); row-gap:0; }
  .attributes.retention-review dd + dt { margin-block-start:.25rem; }
}
dialog.retention-review form { grid-template-columns:fit-content(45%) minmax(0,1fr); }
dialog.retention-review form > * { grid-column:1/-1; }
dialog.retention-review form > .kv { grid-template-columns:subgrid; }
@media (max-width:480px) {
  dialog.retention-review form > .kv { grid-template-columns:minmax(0,1fr); row-gap:0; }
  dialog.retention-review form > .kv dd + dt { margin-block-start:.5rem; }
}
dialog .foot { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0.5rem; }
dialog .foot .btn { text-wrap:balance; }
dialog fieldset { display: grid; gap: 0.75rem; margin: 0; padding: 0; border: 0; }
dialog legend { padding: 0; margin-block-end: 0.5rem; font-size: var(--font-sm); font-weight: 500; float: inline-start; inline-size: 100%; }
/* A full-width floated legend can retain the previous grid width in WebKit after a resize. */
dialog fieldset[data-key-kind] { display:block; }
dialog [data-key-kind] > legend { float:none; inline-size:auto; max-inline-size:100%; }
dialog [data-key-kind] > .check + .check { margin-block-start:.75rem; }
dialog .inline { display: flex; align-items: end; gap: 0.5rem; } dialog .inline .field { flex: 1; }


body:has(dialog[open]) { overflow:hidden; }
dialog :focus-visible { scroll-margin-block:1rem; }
dialog.wide { inline-size:min(54rem,100% - 2rem); }
.dialog-heading,.dialog-actions { display:flex; align-items:flex-start; gap:var(--space-2); }
.dialog-heading { margin-block-end:var(--space-3); }
.dialog-heading h2 { flex:1; min-inline-size:0; overflow-wrap:anywhere; }
.dialog-heading h2:has(wbr) { word-break:keep-all; }
@media(max-width:360px) { .admin-dialog:has(.dialog-heading wbr) { padding-inline:var(--space-4); } }
.dialog-actions { flex-wrap:wrap; justify-content:flex-end; margin-block-start:var(--space-3); }
.dialog-description { color:var(--text-muted); margin-block-end:var(--space-3); }
.dialog-fields { align-items:start; }
.admin-dialog .dialog-error:empty { display:none; }
.admin-dialog .dialog-error .notice > div { min-inline-size:0; white-space:pre-wrap; overflow-wrap:anywhere; }
.admin-dialog:has(.request-info) .dialog-heading h2 { text-wrap:balance; }
.dialog-summary .notice + .attributes, .dialog-summary > .notice + .kv, .admin-dialog > .details + details { margin-block-start:var(--space-3); }
.request-info dd { min-inline-size:0; white-space:pre-wrap; overflow-wrap:anywhere; }
.request-info bdi { unicode-bidi:isolate; }
.request-info bdi > span { display:inline-block; max-inline-size:100%; }
[data-link] .stack { grid-template-columns:minmax(0,1fr) auto; align-items:end; gap:var(--space-2); }
[data-link] .stack > .actions { display:contents; }
[data-link-query] { min-inline-size:0; }
[data-link-next], [data-link-error] { grid-column:1/-1; }
[data-link] .notice span { white-space:pre-wrap; overflow-wrap:anywhere; }
[data-link], [data-link] label, [data-link] select, [data-link] .notice span { min-inline-size:0; }
@media(min-width:481px) {
  .dialog-fields:has(> .request-info) label:has(> select) { grid-template-columns:fit-content(45%) minmax(0,1fr); column-gap:var(--space-4); align-items:center; }
}
@media(max-width:480px) {
  :is(.request-info, .admin-dialog > .details:has(.detail-list)) { display:block; }
  :is(.request-info, .admin-dialog > .details:has(.detail-list)) dd + dt { margin-block-start:var(--space-2); }
}
.dialog-fields :is(select:has(+ [data-selected]), select[name=kind], select[name=scope], select[name=userId], select[name=authenticationType]) { min-inline-size:0; }
.dialog-summary > p + .notice, .dialog-summary > dl + .notice, dialog summary.btn + fieldset { margin-block-start:var(--space-3); }
.dialog-json { max-height:65vh; }
.credential { user-select:all; padding:var(--space-3); border-radius:var(--radius); background:var(--bg-subtle); }
/* The button keeps its full size while the symbol lines up with the content. */
.dialog-close { flex:none; margin-block:-0.375rem; margin-inline-end:-0.5rem; }
.dialog-heading .dialog-close::before { width:1.375rem; height:1.375rem; }
.admin-dialog[data-busy=true] .dialog-close { visibility:hidden; }
`;
