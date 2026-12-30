import { narrowLists } from "./responsive.js";

const narrowSettings = `
  /* The button keeps its own column, so a long translation never covers the name. */
  .list.set tr { padding-inline-end: 0; } .list.set tr::after { content: ""; order: 2; flex: 1 1 100%; }
  .list.set td { order: 3; } .list.set .main { order: 0; flex: 1 1 0; min-inline-size: 0; }
  .list.set .act { position: static; order: 1; align-self: start; margin-block-start: -0.625rem; }
`;

export const management = `
.lead-state { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 0.25rem 0.625rem; align-items: start; }
.lead-state strong { font-weight: 600; font-size: var(--font-lg); line-height: 1.5; }
.lead-state p { max-inline-size: 46rem; font-size: var(--font-sm); }
.cols { display: grid; grid-template-columns: repeat(2, minmax(0, 18rem)); gap: 1rem; }
.pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.5rem 3rem; }
.pair h2 { margin-block-end: 0.5rem; } .pair > .sec { margin-block-start: 0; } .pair .sec-head > h2 { margin-block-end: 0; }
.pair + .more { margin-block-start: 0.75rem; }
.ops { margin: 0; }
.ops li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.5rem 2rem; align-items: center; padding-block: 0.875rem; border-block-start: var(--border); font-size: var(--font-sm); }
.ops li:first-child { border-block-start-color: var(--line-control); }
.ops p { color: var(--text-muted); }
.opline { display: flex; flex-wrap: wrap; align-items: center; gap: 0 1.5rem; margin-block-start: 0.5rem; }
.warnline { display: flex; gap: 0.5rem; font-size: var(--font-sm); }
.checks { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 13rem), 1fr)); gap: 0.125rem 1rem; }
.langs-set { min-inline-size: 0; margin: 0; padding: 0; border: 0; }
.langs-set legend { margin-block-end: 0.5rem; padding: 0; font-weight: 500; }
.langs-set legend .muted { font-weight: 400; }
.langs-set .checks + p { margin-block-start: 0.75rem; }
.defs { display: grid; grid-template-columns: 14rem minmax(0, 1fr); gap: 0.5rem 1.5rem; margin-block-start: 0.5rem; font-size: var(--font-sm); }
.defs dt { font-weight: 500; } .defs code { font-weight: 400; }
ol.plain-ol, ul.plain-ul { padding-inline-start: 1.25rem; font-size: var(--font-sm); }
ol.plain-ol { list-style: decimal; } ul.plain-ul { list-style: disc; }
.over { color: var(--text); font-weight: 500; }
.filter.audit { display: grid; grid-template-columns: repeat(4, minmax(0, 14rem)); }
@media (min-width: 721px) { .set .val { inline-size: 7rem; white-space: nowrap; } .set td:nth-child(3) { inline-size: 13rem; } .set td:nth-child(4) { inline-size: 10rem; } .auditlist .main { inline-size: 34%; } }
@media (max-width: 420px) {
  :is(#tex-policy,#font-updates) .kv { grid-template-columns:minmax(0,1fr); row-gap:0; }
  :is(#tex-policy,#font-updates) .kv dd + dt, #tex-policy .kv .kv { margin-block-start:.5rem; }
}
@media (max-width: 720px) {
  .lead-state { grid-template-columns: auto minmax(0, 1fr); }
  .lead-state > .actions { grid-column: 1 / -1; margin-block-start: 0.5rem; }
  .lead-state > .actions .btn { flex: 1 1 auto; }
  .pair, .cols { grid-template-columns: minmax(0, 1fr); }
  .ops li { grid-template-columns: minmax(0, 1fr); }
  .defs { grid-template-columns: minmax(0, 1fr); gap: 0; } .defs dd { margin-block-end: 0.75rem; }
  ${narrowSettings}
  .filter.audit { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .filter.audit .field { max-inline-size: none; }
}
/* Zoom can leave a narrow settings column beside the desktop sidebar. */
@media (min-width: 721px) {
  .admin .sec:has(> .list.set) { container: settings / inline-size; }
  @container settings (max-width: 40rem) {
    ${narrowLists}
    ${narrowSettings}
    .list.set td { inline-size: auto; }
  }
}
.outdated [data-icon=success]::before {color:var(--text-muted)}
.outdated .continues {display:none}
.admin .list.health { table-layout:fixed; }
.admin .pair .kv, .admin-dialog .kv {grid-template-columns:fit-content(45%) minmax(0,1fr)}
.admin .list th,.admin .list .state > span {white-space:normal; word-break:normal;overflow-wrap:anywhere}
.admin .auditlist th:last-child {overflow-wrap:normal}
/* "anywhere" lets a column shrink to one character. Keep room for a short word. */
.admin .list .state > span {min-inline-size:3em}
.admin .list .act,.admin .list .act button {white-space:normal; word-break:keep-all;overflow-wrap:break-word}
.admin .after-block, #retention-summary section .notice, #render-start :is(p + .btn, p + button) {margin-block-start:.75rem}
#retention-result:not(:empty), #backup-state > div:first-child > .notice { margin-block-end:.75rem; }
#retention-result .notice + .notice, #retention-result-warnings > .notice { margin-block-start:.75rem; }
.backup-limits { max-inline-size:32rem; }
.backup-limits :is(th,td) { padding-block:.25rem; border:0; }
.backup-limits :is(th,td):not(:last-child) { padding-inline-end:.5rem; }
.backup-limits :is(th,td):not(:first-child) { text-align:end; }
:is(#retention-summary,#retention-preview) .attributes { grid-template-columns:minmax(0,1fr) auto; }
:is(#retention-summary,#retention-preview) .attributes li { grid-template-columns:subgrid; }
#stored-backups details { max-inline-size:24rem; }
@media(max-width:720px) {
  [data-page="settings"] .admin-dialog:lang(ja) :is(.dialog-heading h2, .kv dt) { text-wrap:balance; }
  #stored-backups td:has(details) { flex-basis:100%; min-inline-size:0; }
  #retention-summary .kv { grid-template-columns:minmax(0,1fr); row-gap:0; }
  #retention-summary dd { margin-block-end:.625rem; }
  :is(#retention-summary,#retention-preview) .attributes .r { text-align:end; }
}
.admin .list.set .act {max-inline-size:40%}
.admin .list.set tr {padding-inline-end:0}
.admin .list .act .menu {white-space:normal}
.admin .ops .actions {max-inline-size:32rem}
.admin .operation-progress ol {max-width:none}
.admin .operation-progress h2 {margin-block:0}
.admin .operation-progress strong:not([hidden]) + h2 {margin-block-start:.5rem}
.admin .operation-progress strong[hidden] + h2 {padding-block-start:max(0px,calc((var(--row) - 1lh)/2))}
.admin .operation-progress .notice {display:block}
.admin .list .when {white-space:normal}
.admin .pair dd, .admin .opline, .admin .defs dd {overflow-wrap:anywhere}
.admin .list.set :is(.val, .sub) {white-space:normal}

.operation-progress li progress {grid-column:2/-1; width:100%}
.operation-progress .opline {justify-content:space-between}
.operation-progress {margin-block-end:2rem}
.operation-progress > details {margin-block-start:.75rem}
:is(#tex-operation,#update-operation):has(.operation-progress[data-status=failed]) + div .previous-failure { display:none; }
.previous-failure { margin-block-end:1rem; }
.operation-progress > details > :not(summary) {margin-block:.75rem 0}
.admin .operation-progress .step-icon::before {margin-block-start:calc((1lh - 1.125rem)/2)}
@media(max-width:720px){
.admin .list.set .act {position:static}
.audit .field:has([type=datetime-local]) {grid-column:1/-1}
.operation-progress .step-size {grid-area:2/2/auto/-1;padding-inline-start:.5rem}
.operation-progress :is(.step-state, .step-time) {padding-inline-start:.75rem}
}
`;
