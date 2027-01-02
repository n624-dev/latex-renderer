import { narrowLists } from "./responsive.js";

const narrowSettings = `
  /* The button keeps its own column, so a long translation never covers the name. */
  .list.set tr { padding-inline-end: 0; } .list.set tr::after { content: ""; order: 2; flex: 1 1 100%; }
  .list.set:lang(ja) .main { text-wrap:balance; }
  .list.set td { order: 3; } .list.set .main { order: 0; flex: 1 1 0; min-inline-size: 0; }
  .list.set .act { position: static; order: 1; align-self: start; margin-block-start: -0.625rem; }
`;

export const management = `
.notice + #tex-environments { margin-block-start:var(--space-4); }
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
.meta.tex-detected-country { margin-block-start:0; column-gap:var(--space-1); }
[data-page=tex] #success { max-inline-size:none; }
[data-page=tex] select[name=country] { min-inline-size:0; }
.defs { display: grid; grid-template-columns: 14rem minmax(0, 1fr); gap: 0.5rem 1.5rem; margin-block-start: 0.5rem; font-size: var(--font-sm); }
.defs dt { font-weight: 500; } .defs code { font-weight: 400; }
ol.plain-ol, ul.plain-ul { padding-inline-start: 1.25rem; font-size: var(--font-sm); }
ol.plain-ol { list-style: decimal; } ul.plain-ul { list-style: disc; }
.over { color: var(--text); font-weight: 500; }
.filter.audit { display: grid; grid-template-columns: repeat(4, minmax(0, 14rem)); }
@media (min-width: 721px) { .set .val { inline-size: 10rem; white-space: nowrap; } .set td:nth-child(3) { inline-size: 10rem; } .set td:nth-child(4) { inline-size: 10rem; } .auditlist .main { inline-size: 27%; } }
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
.outdated button:is([data-maint],[data-worker],#ticket-revoke) { color:var(--text-muted); border-style:dashed; border-color:var(--line-control); background:transparent; box-shadow:none; cursor:not-allowed; }
.outdated .continues {display:none}
.admin .pair .kv, .admin-dialog .kv {grid-template-columns:fit-content(45%) minmax(0,1fr)}
.admin .list th,.admin .list .state > span {white-space:normal; word-break:normal;overflow-wrap:anywhere}
.admin .list tbody tr:is(.audit-changes,.measurement-note) { padding:0 0 .75rem; border-block-start:0; }
.admin .list tr:is(.audit-changes,.measurement-note)::after { content:none; }
.admin .list tr:is(.audit-changes,.measurement-note) td { border-block-start:0; padding-block-start:0; flex:1 1 100%; min-inline-size:0; white-space:normal; }
.audit-changes .kv { grid-template-columns:fit-content(45%) minmax(0,1fr); margin-block-start:.25rem; }
#operate .ops .kv { grid-template-columns:fit-content(42%) minmax(0,1fr); margin-block:.375rem; }
@media (max-width:24rem) {
  #operate .ops .kv {grid-template-columns:minmax(0,1fr);row-gap:0}
  #operate .ops .kv dd + dt {margin-block-start:.5rem}
  #operate .ops :is(dd,p) {text-wrap:pretty}
}
.backup-creation { display:flex; flex-wrap:wrap; gap:.25rem 1rem; }
.retention-target { display:flex; flex-wrap:wrap; gap:.25rem 1rem; align-items:baseline; }
.retention-ids code { display:block; overflow-wrap:anywhere; }
.retention-ids summary { align-content:center; }
.tex-operations, .notification-entries { display:grid; gap:0 1rem; list-style:none; padding:0; }
.tex-operations { grid-template-columns:fit-content(25%) fit-content(16%) fit-content(25%) minmax(0,1fr) fit-content(18%); }
.notification-entries { grid-template-columns:minmax(0,1fr) 7rem minmax(16rem,1.2fr) minmax(0,1fr); }
.tex-operations > li, .ops.notification-entries > li { display:grid; grid-column:1/-1; grid-template-columns:subgrid; column-gap:inherit; row-gap:.5rem; align-items:baseline; padding-block:.75rem; border-block-start:var(--border); }
:is(.tex-operations,.notification-entries) > li > * { min-inline-size:0; overflow-wrap:anywhere; }
.tex-operations .warnline { max-inline-size:none; }
.tex-operations details:not([open]) { grid-column:5; grid-row:1; }
.tex-operations :is(.warnline,details[open]), .notification-backup { grid-column:1/-1; }
.notification-backup { display:flex; flex-wrap:wrap; gap:.25rem 1rem; }
.notification-dates { display:grid; grid-template-columns:minmax(0,1fr); gap:.25rem; color:var(--text-muted); }
.notification-dates > span { display:grid; grid-template-columns:minmax(0,5.5rem) max-content; justify-content:start; gap:.25rem .5rem; }
.notification-dates time,.notification-backup time,.tex-operations time,#retention-summary p time,#retention-result p time { white-space:nowrap; }
.notification-entries .actions { justify-content:flex-start; }
.notification-entries .actions > * { max-inline-size:100%; white-space:normal; overflow-wrap:anywhere; }
@media(max-width:1050px) {
  .tex-operations { grid-template-columns:minmax(0,1fr) fit-content(45%); }
  .notification-entries { grid-template-columns:minmax(0,1fr) min(40%,7rem); }
  .tex-operations details:not([open]) { grid-column:2; grid-row:2; }
  .tex-operations > li > time { grid-column:1/-1; }
  .tex-operations > li:has(time) details:not([open]) { grid-column:1/-1; grid-row:auto; }
  .tex-operations .tex-reason, .notification-entries :is(.notification-dates,.actions) { grid-column:1/-1; }
  .notification-entries .actions { order:1; }
}
@media(max-width:720px) {
  .tex-operations > li > time { grid-column:1/-1; }
  .tex-operations details:not([open]) { grid-column:1/-1; grid-row:auto; }
  [data-page=accounts] .detail-list.attributes > li, #tex-info .notice .attributes > li { grid-template-columns:fit-content(45%) minmax(0,1fr); }
  [data-page=accounts] .detail-list.attributes li > :nth-child(n+3), #tex-info .notice .attributes li > div { grid-column:1/-1; }
}
.admin .auditlist th:last-child {overflow-wrap:normal}
/* "anywhere" lets a column shrink to one character. Keep room for a short word. */
.admin .list .state > span {min-inline-size:3em}
.admin .list .act,.admin .list .act button {white-space:normal; word-break:keep-all;overflow-wrap:break-word}
.admin .after-block, #retention-summary section .notice, #render-start :is(p + .btn, p + button) {margin-block-start:.75rem}
#retention-result:not(:empty), #backup-state > div:first-child > .notice { margin-block-end:.75rem; }
#retention-result .notice + .notice, #retention-result-warnings > .notice { margin-block-start:.75rem; }
.pending-requests .actions-cell .actions-group { justify-content:flex-start; }
#backup-state .head .counts { display:block; }
#backup-state .head .actions { max-inline-size:100%; }
#retention-summary time + strong { margin-inline-start:.75rem; white-space:nowrap; }
#retention-preview h3 { margin-block:1rem .375rem; }
.backup-limits { max-inline-size:32rem; }
.backup-limits :is(th,td) { padding-block:.25rem; border:0; }
.backup-limits :is(th,td):not(:last-child) { padding-inline-end:.5rem; }
.backup-limits :is(th,td):not(:first-child) { text-align:end; }
:is(#retention-summary,#retention-preview) .attributes li { grid-template-columns:subgrid; }
#retention-preview .attributes { grid-template-columns:fit-content(75%) fit-content(100%); margin-block-end:.75rem; }
@media(min-width:721px) {
  #retention-summary .sec-head { --row:var(--control); }
  #backup-state .head { display:grid; grid-template-columns:minmax(0,1fr) fit-content(50%); }
  #backup-state .head .actions { justify-content:flex-end; }
  #stored-backups th:is(:first-child,.r) { width:1%; white-space:nowrap; }
  #stored-backups td:is(.main,.r) { white-space:nowrap; }
}
@media(max-width:720px) {
  #backup-state .head > div { flex:1 1 100%; }
  .backup-limits:has(th:nth-child(3)) :is(th,td) { padding-inline-start:0; overflow-wrap:anywhere; }
  .backup-limits thead th:nth-child(3) { inline-size:33%; }
  :is(#retention-summary,#retention-preview) .attributes { grid-template-columns:minmax(0,1fr) auto; }
  :is([data-page=accounts],[data-page=users],[data-page=jobs],[data-page=keys],[data-page=fonts]) .dialog-heading h2,
  [data-page="settings"] .admin-dialog:lang(ja) :is(.dialog-heading h2, .kv dt) { text-wrap:balance; }
  #retention-summary .kv { grid-template-columns:minmax(0,1fr); row-gap:0; }
  #retention-summary dd { margin-block-end:.625rem; }
  :is(#retention-summary,#retention-preview) .attributes .r { text-align:end; }
}
.admin-dialog .dialog-fields > button.quiet:is([data-config-reset],#tex-country-clear) {
  justify-self:start; justify-content:flex-start; text-align:start; padding-inline:0; max-inline-size:100%;
}
@media(max-width:420px) {
  [data-page=settings] .admin-dialog:lang(ja) {padding-inline:var(--space-3)}
  [data-page=settings] .admin-dialog .kv {grid-template-columns:minmax(0,1fr);row-gap:0}
  [data-page=settings] .admin-dialog .kv dd + dt {margin-block-start:var(--space-2)}
}
.admin .list.set .act {max-inline-size:40%}
.admin .list.set tr {padding-inline-end:0}
.admin .list .act .menu {white-space:normal}
.admin .ops .actions {max-inline-size:32rem}
#delivery-setup code { min-inline-size:0; max-inline-size:100%; white-space:pre; overflow-x:auto; }
@media(min-width:721px) {
  #delivery .ops { display:grid; grid-template-columns:fit-content(40%) minmax(0,1fr); column-gap:1.5rem; }
  #delivery .ops li { grid-column:1/-1; grid-template-columns:subgrid; column-gap:inherit; }
}
.admin .operation-progress h2 {margin-block:0}
.admin .operation-progress strong:not([hidden]) + h2 {margin-block-start:.5rem}
.admin .operation-progress strong[hidden] + h2 {padding-block-start:max(0px,calc((var(--row) - 1lh)/2))}
.admin .operation-progress .notice {display:block}
.list .when, a[data-dated], #source-uploaded {white-space:nowrap}
.admin .pair dd, .admin .opline, .admin .defs dd {overflow-wrap:anywhere}
.admin .list.set :is(.val, .sub) {white-space:normal}

.operation-progress li progress {grid-column:2/-1; margin-inline-start:.5rem; width:calc(100% - .5rem)}
.operation-progress .opline {justify-content:space-between}
.operation-progress {margin-block-end:2rem}
.operation-progress > details {margin-block-start:.75rem}
/* Firefox can retain the old width of a closed log across viewport changes. */
:is(.operation-progress, .tex-operations) details:not([open])::details-content {display:none}
:is(#tex-operation,#update-operation):has(.operation-progress[data-status=failed]) + div .previous-failure { display:none; }
.previous-failure { margin-block-end:1rem; }
.operation-progress > details > :not(summary) {margin-block:.75rem 0}
.admin .operation-progress .step-icon::before {margin-block-start:calc((1lh - 1.125rem)/2)}
#font-fetch-policy {container:font-policy / inline-size}
#font-fetch-policy .checks {grid-template-columns:minmax(0,1fr)}
@container font-policy (min-width:32rem) {#font-fetch-policy .checks {grid-template-columns:repeat(3,minmax(0,1fr))}}
#app-fonts h2 {margin-block-end:var(--space-3)}
@container font-policy (max-width:23rem) {#font-weekly-owners:lang(ja) {font-size:clamp(var(--font-xs),3.7cqi,var(--font-sm))}}
#app-fonts #font-weekly-owners {margin-block:0 var(--space-3)}
#font-weekly-owners {inline-size:100%;max-inline-size:none;margin-block:var(--space-1) 0;min-inline-size:0;text-wrap:pretty;overflow-wrap:anywhere}
#font-fetch-policy label:has([name=allowUsers]) {align-items:center}
#font-fetch-policy .check, dialog:has(.font-terms) .check {align-items:start}
#font-fetch-policy .check input, dialog:has(.font-terms) .check input {margin-block-start:.25rem}
#fontsource-review:not(:empty) {margin-block-start:var(--space-4)}
#fontsource-review:empty {display:none}
#font-intake, .font-entry, [data-transfer], [data-options] { min-inline-size:0; max-inline-size:100%; overflow-wrap:anywhere; }
#font-intake:has(#font-search[hidden]):has(#font-upload[hidden]) > .actions,
[data-options]:empty {display:none}
[data-transfer]:not(:empty), #app-fonts > section { margin-block-start:var(--space-4) }
.head:has(#font-intake) {align-items:center}

[data-options] {display:flex;flex-wrap:wrap;gap:var(--space-3);align-items:start}
[data-options] > :not(button) {flex-basis:100%;min-inline-size:0}
[data-transfer] :is([role=status],[data-target]), .font-detail h2 {white-space:pre-line}
.font-entry {overscroll-behavior:contain}
.font-entry:has([data-transfer]) {inline-size:min(36rem,100% - 2rem)}
.font-entry form {margin-block-start:var(--space-4)}
.font-entry [role=alert]:empty {display:none}
.font-result:not([hidden]) {display:flex;align-items:center;justify-content:space-between;gap:var(--space-3);border-block-start:var(--border);padding-block-start:var(--space-3)}
.font-result > div {min-inline-size:0;flex:1}
.font-result strong {display:block;overflow-wrap:anywhere}
.font-meta {display:flex;flex-wrap:wrap;column-gap:var(--space-2);font-size:var(--font-sm);overflow-wrap:anywhere}
.font-count {display:inline-block;white-space:nowrap}
.font-group-more {display:inline-block;white-space:pre}
@media(max-width:480px){
 .font-result:has(.font-meta):not([hidden]) {display:grid;grid-template-columns:minmax(0,1fr) auto;row-gap:0}
 .font-result:has(.font-meta) > div {display:contents}
 .font-result:has(.font-meta) button {grid-area:1 / 2}
 .font-result :is(.font-meta,.field) {grid-column:1/-1}
}
.font-result .field {margin-block-start:var(--space-2)}
.font-result button {flex:none}
.font-terms {display:grid;grid-template-columns:minmax(0,1fr);gap:var(--space-2)}
.font-terms p {text-wrap:balance}
[data-options] pre, .font-detail pre, .font-terms pre {white-space:pre-wrap;overflow-wrap:anywhere;max-inline-size:100%;font:inherit}
.font-detail, .font-terms, .font-detail :is(form,.stack,.kv,dd), dialog:has(.font-terms) .stack {min-inline-size:0;overflow-wrap:anywhere}
.font-detail .dialog-heading {display:block;margin-block-end:0}
.font-detail .dialog-heading h2 {padding-block-start:0}
.font-detail .font-faces h3 {font:inherit;font-weight:600}
.font-faces {list-style:none;padding:0}
.font-faces li > div {margin-block-start:var(--space-1)}
.font-faces li + li {border-block-start:var(--border);margin-block-start:.75rem;padding-block-start:.75rem}
#font-usage {display:flex;flex-wrap:wrap;gap:.25rem 1.5rem}
#font-usage > span {min-inline-size:0;overflow-wrap:anywhere;text-wrap:pretty}
#app-fonts .main button {display:block;padding-inline:0;border-inline:0;text-align:start;white-space:normal;overflow-wrap:anywhere;max-inline-size:100%}
#app-fonts .main button > span {display:block;max-inline-size:100%;text-wrap:balance;text-decoration:underline}
.font-disabled {display:flex;align-items:center;gap:var(--space-2);min-inline-size:0}
.font-disabled > :first-child {min-inline-size:0}
.font-disabled .status {flex:none;max-inline-size:45%;overflow-wrap:anywhere}
.font-disabled .status > span {min-inline-size:0}
.font-disabled :is(.font-count,.font-group-more) {max-inline-size:100%;white-space:pre-wrap;overflow-wrap:anywhere}
.font-table .font-name {padding-inline-start:var(--font-indent);min-block-size:var(--control);align-content:center}
@media(min-width:721px){
 #app-fonts table {table-layout:fixed;width:100%}
 #app-fonts th {white-space:normal;overflow-wrap:anywhere}
 #app-fonts td:not(.act) {overflow-wrap:anywhere}
 #app-fonts th:first-child {width:32%}
 #app-fonts th:nth-child(2) {width:16%}
 #app-fonts th:nth-child(3) {width:12%}
 #app-fonts th:last-child {width:3.5rem}
}
@media(max-width:720px){
 #app-fonts td.named {flex:1 1 100%;overflow-wrap:anywhere}
}
.font-entry:has(input[type=file]), dialog.font-detail {inline-size:min(36rem,100% - 2rem)}
@media(max-width:360px){dialog.font-detail {padding-inline:.75rem}}
dialog.font-detail[open] {display:flex;flex-direction:column}
.font-detail form {min-block-size:0;grid-template-rows:minmax(0,1fr) auto}
.font-detail-body {overflow:auto;overscroll-behavior:contain;grid-template-columns:minmax(0,1fr);padding:.25rem;margin:-.25rem}
.font-picker {position:relative;display:block}
.font-picker input[type=file] {position:absolute;inset:0;inline-size:100%;block-size:100%;opacity:0;cursor:pointer}
.font-picker:focus-within {outline:2px solid currentColor;outline-offset:2px}
.font-picker .btn {inline-size:100%;white-space:normal}
.font-entry [data-files]:empty, [data-transfer] [data-target]:empty {display:none}
[data-options] button {white-space:normal;overflow-wrap:anywhere;max-inline-size:100%}

.font-entry .foot {flex-wrap:wrap}
.font-entry h2 {text-wrap:balance}
.font-entry :is(input,select,.stack,label) {min-inline-size:0;max-inline-size:100%}
#font-shared [data-fonts], #font-updates [data-results] {container:font-list / inline-size}
#font-shared [data-fonts] {margin-block-start:var(--space-3)}
.font-table td {overflow-wrap:anywhere}
.font-table :is(th,time,.nowrap,.font-version) {white-space:nowrap}
.font-version {display:inline-block;vertical-align:bottom;max-inline-size:min(100%,12rem);overflow-x:auto}
.font-table summary:not(.btn), .font-result summary {min-block-size:var(--control);align-content:center;font-weight:500}
.font-table, .font-result {--font-indent:calc(1.125rem + var(--space-1))}
.font-table .main summary, .font-result summary {position:relative;padding-inline-start:var(--font-indent)}
.font-table .main summary::before, .font-result summary::before {position:absolute;margin-inline-start:0;inset-inline-start:0;top:50%;translate:0 -50%}
.font-table .main small {display:block;margin-inline-start:var(--font-indent)}
.font-table .main details details {margin-inline-start:var(--font-indent)}
.font-table .main ul.plain-ul, .font-result ul.plain-ul {list-style:none;padding-inline-start:var(--font-indent)}
.font-condition + .font-condition {border-block-start:var(--border);padding-block-start:var(--space-2)}
#fontsource-preview, .font-entry button, dialog:has(.font-terms) button {white-space:normal;word-break:normal;overflow-wrap:normal;text-wrap:balance;max-inline-size:100%}
#fontsource-review .notice > div {min-inline-size:0}
#fontsource-review .actions {margin-block-start:var(--space-2)}
dialog:has(.font-terms) .foot {flex-wrap:wrap}
.font-entry [role=status]:empty {display:none}
.font-entry .foot button, dialog:has(.font-terms) .foot button {flex-shrink:0}
.font-entry [data-options] button {overflow-wrap:normal}
#fontsource-review, .font-entry, .font-terms, .font-table small {text-wrap:pretty}
:lang(ja):is(.font-entry,.font-detail,.font-terms) button, #fontsource-preview:lang(ja) {word-break:keep-all}

@media(max-width:480px){
 .font-result:has(details):not([hidden]) {display:grid;grid-template-columns:minmax(0,1fr)}
 .font-result:has(details) button {justify-self:end}
 .font-detail .kv {grid-template-columns:minmax(0,1fr);row-gap:0}
 .font-detail .kv dd + dt {margin-block-start:var(--space-2)}
}
#font-updates .font-table .font-failure td {border:0;padding-block-start:0;block-size:auto;color:var(--text-muted)}
.font-table .act {text-align:end}
.font-table .menu > div, #font-list .menu > div {white-space:normal;overflow-wrap:anywhere;max-inline-size:min(20rem,100vw - 2rem)}
@container font-list (width > 54rem){
 .font-table.list td {vertical-align:top}
 .font-table.list td.named {padding-block-start:calc(.5rem + (var(--control) - 1.5em) / 2)}
 #font-shared .font-table th {white-space:nowrap;overflow-wrap:normal}
 #font-shared .font-table :is(th,td):not(:first-child,:last-child) {padding-inline:.5rem}
 #font-shared .font-table td:nth-child(2) {white-space:nowrap}
 #font-shared .font-table .font-version {max-inline-size:min(12rem,10cqi)}
 #font-shared .font-table td:nth-child(4) span {display:inline-block;inline-size:max-content;max-inline-size:min(15rem,21cqi)}
 #font-updates .font-table .main {inline-size:34%}
}
@container font-list (max-width:54rem){
 ${narrowLists}
 .font-table.list.stack {display:block}
 .font-table td.named {min-inline-size:0;max-inline-size:100%}
 /* Keep the menu beside the name, inside the table's measured width. */
 #font-shared .font-table tr {padding-inline-end:0}
 /* Let the open disclosure follow all the metadata in the flex row. */
 #font-shared td.main:has(> details[open]), #font-shared td.main > details[open] {display:contents}
 #font-shared td.main > details[open] > summary {order:0;flex:1 1 0;min-inline-size:0}
 #font-shared td.main > details[open]::details-content {order:4;flex:1 1 100%;min-inline-size:0}
 #font-shared td.main > details[open] > :not(summary) {order:4;flex:1 1 100%;min-inline-size:0}
 #font-shared .font-table .act {position:relative;inset:auto;order:1;align-self:start;flex:none}
 #font-shared .font-table .menu > div {max-inline-size:min(20rem,100cqi)}
 #font-updates .font-table tr {padding-inline-end:0}
 #font-updates .font-table .main, #font-updates .font-table .font-checked {flex-basis:100%}
 #font-updates .font-table .named {align-self:baseline}
 #font-updates .font-table tbody tr:has(+.font-failure) {padding-block-end:var(--space-1)}
 #font-updates .font-table tbody tr.font-failure {border:0;padding-block-start:0}
}
#font-updates .font-failure td, #font-updates :is(.font-record,.font-manual) td {inline-size:100%;min-inline-size:0}
#font-updates .font-failure td {text-wrap:pretty}
.font-sentence {display:inline-block;max-inline-size:100%;overflow-wrap:anywhere;text-wrap:balance;line-break:strict}
#font-updates :is(.font-record,.font-manual) {display:none}
#font-updates :is(.font-record,.font-manual) td {border:0}
#font-updates tr:has(.main > details[open]) + :is(.font-record,.font-manual),
#font-updates tr:has(.main > details[open]) + .font-failure + :is(.font-record,.font-manual) {display:table-row}
@container font-list (max-width:54rem){
 #font-updates .font-table tbody tr:is(.font-record,.font-manual) {border:0;padding-block-start:0}
 #font-updates tr:has(.main > details[open]) + :is(.font-record,.font-manual),
 #font-updates tr:has(.main > details[open]) + .font-failure + :is(.font-record,.font-manual) {display:block}
}
.font-settings {container:font-history / inline-size;min-inline-size:0;font-size:var(--font-sm);overflow-wrap:anywhere}
#font-log > summary > span {min-inline-size:0;overflow-wrap:anywhere;text-wrap:balance}
#font-log .font-settings {border-block-start:var(--border);padding-block:1rem}
.font-settings h4 {margin-block-end:var(--space-1)}
.font-removal {margin-block:.5rem}
.font-removal p {margin-block-start:var(--space-2);text-wrap:pretty;line-break:strict}
#font-updates [data-history-status], .font-settings :is(summary,dd,[role=cell]:last-child) {text-wrap:balance}
#font-updates .font-settings summary, #font-log > summary {display:flex;align-items:center}
#font-updates .font-settings summary::before, #font-log > summary::before {flex:none}
.font-history {display:grid;grid-template-columns:max-content fit-content(20%) fit-content(18%) minmax(0,1fr);column-gap:1rem;margin-block-end:.75rem}
.font-history [role=row] {display:grid;grid-template-columns:subgrid;grid-column:1/-1;padding-block:.625rem;row-gap:.25rem}
.font-history [role=row] + [role=row] {border-block-start:var(--border)}
.font-history [role=columnheader] {font-weight:600}
.font-history [role=cell]:first-child {display:grid;grid-template-columns:minmax(0,max-content) max-content;column-gap:.5rem;align-content:start;font-variant-numeric:tabular-nums}
.font-history [role=cell] > div {display:grid;grid-template-columns:subgrid;grid-column:1/-1}
@container font-history (max-width:46rem){
 .font-history {display:block}
 .font-history [role=row] {display:flex;flex-wrap:wrap;column-gap:1rem}
 .font-history [role=row]:first-child {position:absolute;clip-path:inset(50%);inline-size:1px;block-size:1px;overflow:hidden}
 .font-history [role=cell]:is(:first-child,:last-child) {flex-basis:100%}
 .font-history [role=cell][data-label]::before {content:attr(data-label) " ";color:var(--text-muted)}
 .font-history [role=cell] {min-inline-size:0}
}
@container font-history (max-width:16rem){
 .font-history [role=cell]:first-child {grid-template-columns:100%}
 .font-history [role=cell] time.nowrap {white-space:normal}
}
#font-updates details {scroll-margin-block-start:calc(var(--header) + 1rem)}
#font-updates summary {min-block-size:var(--control);align-content:center}
#storage > p.small, #overview .lead-state p { text-wrap:balance; }
#overview [data-service-list] summary span { display:inline-block; max-inline-size:100%; margin-inline-start:.75rem; }
.dialog-summary .attributes.job-selection:has(time) {grid-template-columns:fit-content(50%) max-content}
.job-selection li > span {white-space:nowrap}
.job-selection .job-owner {overflow-wrap:anywhere}
.job-selection .result-number, .list.jobs .result-number {white-space:nowrap}
.list.jobs .main:has(.result-number) a {display:inline-block;max-inline-size:100%}
.job-selection bdi {display:inline-block;max-inline-size:100%;vertical-align:top;overflow-wrap:anywhere}
.job-selection-actions {margin-block-end:var(--space-3)}
.kv .id.copy-value {display:flex;flex-wrap:nowrap;min-inline-size:0}
.kv .copy-value code {white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kv .copy-value .btn {margin-block:0;flex:none}
.kv dt:has(+ .copy-value), .kv .copy-value {align-self:center}
@media(max-width:720px) {
  :is([data-page=jobs],[data-page=sources]) .list[data-daily] tbody tr {padding-block:var(--space-1);min-block-size:var(--control)}
  [data-page=jobs] .list.jobs tr:has(.main a) .act {inset-block-start:var(--space-1)}
  .job-selection-actions {row-gap:var(--space-1)}
  .kv:has(> .copy-value) {row-gap:var(--space-1)}
}
@media(max-width:360px) {
  :is(#job-technical,[data-page=sources]) .kv:has(> .copy-value) {grid-template-columns:fit-content(38%) minmax(0,1fr)}
}
[data-page=keys] .detail-list.attributes {display:flex;flex-direction:column}
[data-page=keys] .detail-list.attributes > li {grid-template-columns:minmax(0,1fr)}
.head .actions-group:has(> .menu) {max-inline-size:100%;flex-wrap:nowrap}
.head .actions-group:has(> .menu) > :is(a,button,.menu) {min-inline-size:0;overflow-wrap:anywhere}
@media(max-width:720px){
  /* Anchor the popup to the whole action pair, even when More is short. */
  .head .actions-group:has(> .menu) {position:relative;min-inline-size:min(13rem,100%)}
  .head .actions-group > .menu {position:static}
  .head .actions-group > .menu > div {min-inline-size:min(13rem,100%);max-inline-size:100%}
  [data-page=users] .detail-list.attributes {grid-template-columns:minmax(0,1fr);row-gap:.75rem}
  [data-page=users] .detail-list.attributes > li {grid-template-columns:minmax(0,1fr);row-gap:.25rem}
  .dialog-summary .attributes.job-selection:has(time) {grid-template-columns:minmax(0,1fr);row-gap:1.25rem}
  .attributes.job-selection > li {grid-template-columns:minmax(0,1fr);row-gap:.75rem}
  #tex-inventory-form {grid-template-columns:minmax(0,1fr) auto}
  #tex-inventory-form .field:first-child {grid-column:1/-1}
#storage .list td.named { flex-basis:100%; white-space:normal; overflow-wrap:anywhere; }
.admin .list.set .act {position:static}
.audit .field:has([type=datetime-local]) {grid-column:1/-1}
/* A long translated state can otherwise consume the whole name column. */
.operation-progress ol {grid-template-columns:1.25rem minmax(0,1fr) max-content max-content}
.operation-progress .step-label {max-inline-size:none}
.operation-progress .step-state {max-inline-size:45cqi}
.operation-progress .step-size {grid-area:2/2/auto/-1;padding-inline-start:.5rem}
.operation-progress :is(.step-state, .step-time) {padding-inline-start:.75rem}
}
@media(max-width:480px) {
  body :is(.details,.kv):has(> dd time), .admin-dialog .kv:has(> dd time),
  #job-info:has(time), #operate .ops .kv:has(time),
  #font-updates .font-settings .kv { grid-template-columns:minmax(0,1fr); row-gap:0; }
  .planlist li > :is(time,span:has(time)) { grid-column:1/-1; }
  #tex-info .notice .attributes > li {grid-template-columns:minmax(0,1fr)}
  .operation-progress ol {grid-template-columns:1.25rem minmax(0,1fr) max-content}
  .operation-progress .step-time {grid-area:1/3}
  .operation-progress .step-state {grid-area:2/2/auto/-1;max-inline-size:none;padding-inline-start:.5rem}
  /* The clock already marks upcoming steps. Keep their state for screen readers. */
  .operation-progress li[data-status=planned] {row-gap:0}
  .operation-progress li[data-status=planned] .step-state {block-size:0;overflow:hidden;clip-path:inset(50%)}
  .operation-progress .step-size {grid-row:3}
  .operation-progress .step-size:empty {display:none}
  #font-updates .font-settings .kv dd + dt, body :is(.details,.kv):has(> dd time) dd + dt { margin-block-start:.5rem; }
  #retention-preview .attributes li { display:flex; flex-wrap:wrap; justify-content:space-between; }
  #retention-preview .attributes .r { white-space:nowrap; }
}
`;
