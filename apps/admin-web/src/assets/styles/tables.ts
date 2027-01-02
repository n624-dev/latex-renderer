const narrowTables = `
 .table-wrap:has(.responsive-table) { overflow:visible; }
 .responsive-table, .responsive-table tbody,.responsive-table td { display:block; min-inline-size:0; }
 .responsive-table thead { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
 .responsive-table tr { display:flex; flex-wrap:wrap; gap:var(--space-1) var(--space-3); padding-block:var(--space-3); align-items:baseline; }
 .responsive-table tr + tr { border-block-start:var(--border); }
 .responsive-table td { border:0; padding:0; max-inline-size:100%; }
 .responsive-table td:first-child { font-weight:500; }
 .user-limits .responsive-table td:empty { display:none; }
 .responsive-table td:not(:first-child,.actions-cell):not(:empty)::before { content:attr(data-label) " "; color:var(--text-muted); }
 .responsive-table td:has(button,.button) { flex-basis:100%; }
`;

export const tables = `
/* Tables become two-line lists on narrow screens. */
.list { inline-size: 100%; border-collapse: collapse; font-size: var(--font-sm); }
.list tbody tr:first-child :is(th,td) { border-block-start-color: var(--line-control); }
.tz { color: var(--text-muted); font-size: var(--font-sm); overflow-wrap: anywhere; margin-block-end:var(--space-3); }
.head + .tz { margin-block-start:calc(-1 * var(--space-3)); }
.list th { padding: 0.375rem 0.75rem; color: var(--text); font-size: var(--font-sm); font-weight: 600; text-align: start; white-space: nowrap; }
.list td { padding: 0.5rem 0.75rem; border-block-start: var(--border); block-size: 2.875rem; vertical-align: middle; }
.list :is(th, td):first-child { padding-inline-start: 0; }
.list :is(th, td):last-child { padding-inline-end: 0; }
.list tbody tr:where(:has(.main a):hover) { background: var(--bg-subtle); box-shadow: -0.5rem 0 var(--bg-subtle), 0.5rem 0 var(--bg-subtle); }
.list .main { font-weight: 500; }
.top:not(.full) ~ .page .list .main { font-size: var(--font-md); font-weight: 400; }
.list .main a { display: inline-block; min-block-size: 1.5rem; line-height: 1.5rem; }
.sec-head > a:not(.btn), .link, .kv a, .issue .where a, .jump, .crumb { min-block-size: 1.5rem; line-height: 1.5rem; }
.link, .kv a, .issue .where a { display: inline-block; }
.sec-head > a:not(.btn) { display: inline-flex; align-items: center; min-block-size: var(--row); }
.list .state { white-space: normal; }
.list .state > span { overflow-wrap: break-word; word-break: keep-all; }
.list .r { text-align: end; }
.list .sub { color: var(--text-muted); }
.list .act { inline-size: 1%; white-space: nowrap; }
.list .act .actions { flex-wrap: nowrap; justify-content: flex-end; }
.list .btn.wide { padding-inline: 0.5rem; margin-inline-end: -0.5rem; }
#app-source-detail .list .btn.wide { margin-inline-end: 0; }
.list .reason { color: var(--text-muted); }
.list .main .result-number { margin-inline-start:.375rem; }
.list .main small { display: block; color: var(--text-muted); font-size: var(--font-sm); font-weight: 400; }
.pager > :last-child { margin-inline-start: auto; }
.pager { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; margin-block-start: 0.75rem; }

/* Keep selection targets above the full-row link on touch screens. */
.list[data-daily] th, .list .menu .item { white-space:normal; overflow-wrap:anywhere; }
.list .pick { inline-size:var(--control); padding:0; }
.list .pick label { position:relative; z-index:1; justify-content:center; min-inline-size:var(--control); }
@media(max-width:1300px) { .list .jid { display:none; } }
@media(max-width:720px) {
 .list.stack .pick { order:0; align-self:flex-start; }
 .filter .field.q:first-child { grid-column:1/-1; }
 .list .act:has(.menu) { max-inline-size:none; }
}
.list.jobs .job-user, #job-user { overflow-wrap:anywhere; }
@media(min-width:721px) { .list.stack { display:table; } .list.jobs .sub { word-break:keep-all; } }
/* Share the remaining width between document and user, even after a live name lookup. */
@container daily-list (width > 50rem) {
  .list.jobs { table-layout:fixed; }
  .list.jobs .job-status { inline-size:16%; }
  .list.jobs .job-engine { inline-size:7rem; }
  .list.jobs .job-size { inline-size:7rem; }
  .list.jobs .jid { inline-size:9rem; }
  .list.jobs .job-created { inline-size:12rem; }
  .list.jobs .job-actions { inline-size:calc(var(--control) + .75rem); }
}
@media(max-width:360px) {
  .list.jobs.stack .when { flex-basis:100%; }
}
main:has(.livebar.stale) .state[data-icon=success]::before {color:var(--text-muted);}

#app-source-jobs:not([data-source-ready]) [data-bundle],
#app-source-jobs[data-history-stale] [data-bundle] { display:none; }
#app-source-jobs td, #app-source-jobs .btn { overflow-wrap:anywhere; white-space:normal; max-inline-size:100%; }
@media(min-width:721px) {
  #app-source-jobs td:nth-child(3) { white-space:nowrap; }
}
@media(min-width:1024px) {
  /* Keep long document names from displacing the date, retention and downloads. */
  #app-source-jobs .list th { word-break:keep-all; overflow-wrap:break-word; }
  #app-source-jobs th:first-child { inline-size:24%; }
  #app-source-jobs th:last-child { inline-size:27%; }
  #app-source-jobs td:nth-child(5), #app-source-jobs .btn { overflow-wrap:break-word; }
}
/* Keep downloads above the title link that covers a phone row. */
#app-source-jobs .actions { position:relative; z-index:1; flex-direction:column; align-items:start; gap:0; }
#app-source-jobs .outputs .btn { padding-inline:0; justify-content:start; text-align:start; border-inline:0; }
#app-source-jobs .outputs .actions > details { flex:auto; min-inline-size:0; max-inline-size:100%; }
#app-source-jobs .outputs .dl { overflow-wrap:anywhere; }
@media(max-width:720px) {
  #app-source-jobs .outputs { flex-basis:100%; }
}

/* The project list shares its width between all columns. */
@media (min-width: 721px) { .list.proj th:nth-child(1) { inline-size: 48%; } .list.proj th:nth-child(2) { inline-size: 24%; } .list.proj th:nth-child(3) { inline-size: 14%; } }
@media (min-width: 721px) {
  .list.revs .main { inline-size:42%; }
  .list.revs .when { inline-size:28%; }
}

.usage-note, h2 .muted { font-weight: 400; }
.filter { display: flex; flex-wrap: wrap; align-items: end; gap: 0.75rem; margin-block-end: 0.75rem; }
.filter .field { flex: 0 1 11rem; }
#app-environment-search .field:first-child { flex: 0 0 max-content; max-inline-size: 100%; }
@media(min-width:721px) { #app-environment-search select { inline-size: auto; } }
.filter .field.q { flex: 1 1 16rem; max-inline-size: 26rem; }


.table-wrap { max-inline-size:100%; overflow-x:auto; overscroll-behavior-inline:contain; }
table { border-collapse:collapse; inline-size:100%; font-size:var(--font-sm); }
table.wide-table { min-width:44rem; }
th,td { text-align:start; padding:var(--space-2) var(--space-3); vertical-align:middle; }
th { color:var(--text-muted); font-weight:500; }
tbody td { border-block-start:var(--border); }
tbody tr:is([aria-selected=true], :has(input[type=checkbox]:checked)) { background:var(--selected); box-shadow:none; }
:is(th,td):first-child { padding-inline-start:0; }
:is(th,td):last-child { padding-inline-end:0; }
.actions-cell { min-inline-size:11rem; }
.actions-cell .actions-group { justify-content:flex-end; }
@media(max-width:720px) {
 ${narrowTables}
}

dialog.wide.user-limits { inline-size:min(72rem,100% - 2rem); container:user-limits / inline-size; }
.user-limits .table-wrap { overflow:visible; }
.user-limits .responsive-table :is(td:nth-child(2),td:nth-child(3),td:nth-child(5)) {
 white-space:nowrap; font-variant-numeric:tabular-nums;
}
.user-limits .actions-group button { max-inline-size:100%; overflow-wrap:break-word; }
@container user-limits (max-width:62rem) {
 ${narrowTables}
 .responsive-table td::before { display:block; white-space:normal; word-break:keep-all; overflow-wrap:break-word; }
}
@container user-limits (width > 62rem) {
 .responsive-table :is(th,td) { overflow-wrap:break-word; }
 .responsive-table th { word-break:keep-all; }
 .responsive-table th:nth-child(2) { inline-size:7rem; }
 .responsive-table .actions-cell { inline-size:12.5rem; min-inline-size:0; }
 .responsive-table .actions-group { flex-flow:column; align-items:flex-end; }
 .responsive-table th:nth-child(6) { text-align:end; }
}
.phone-only { display: none; }
.usage { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 1.5rem 3rem; }
.usage .left { display: flex; align-items: flex-start; gap: 0.5rem; font-size: var(--font-figure); font-weight: 500; line-height: 1.3; }
.usage .left::before { inline-size: 1.75rem; block-size: 1.75rem; margin-block-start: calc((1lh - 1.75rem) / 2); color: var(--warning); } .usage .full::before { color: var(--danger); }
.usage dd { text-align: end; }
#app-storage :is(.why, .notice dd, .notice td) {white-space:pre-line}
.usage .total { margin-block-end: 0.5rem; font-weight: 500; }
.usage progress { inline-size: 100%; margin-block: 0.625rem 0.5rem; }
:is(.usage, .operation-progress) progress { display: block; block-size: 0.5rem; border: 0; border-radius: 0.25rem; background: var(--bg-strong); appearance: none; overflow: hidden; }
:is(.usage, .operation-progress) progress::-webkit-progress-bar { background: var(--bg-strong); }
:is(.usage, .operation-progress) progress::-webkit-progress-value { background: var(--progress); }
:is(.usage, .operation-progress) progress::-moz-progress-bar { background: var(--progress); }
.usage progress.near::-webkit-progress-value { background: var(--warning); } .usage progress.near::-moz-progress-bar { background: var(--warning); }
.usage progress.full::-webkit-progress-value { background: var(--danger); } .usage progress.full::-moz-progress-bar { background: var(--danger); }
#app-storage .sel:has(.source-expiry):not(:has(.source-expiry:not(:empty))) :is(th:nth-last-child(2), .source-expiry) { display:none; }
#app-storage .list :is(.main, .sub) { overflow-wrap:anywhere; }
.sel { margin-block-start: 0.75rem; }
.sel .ck { inline-size: var(--control); padding:0; }
.sel .ck label { position:relative; z-index:1; min-inline-size:var(--control); justify-content:center; }
.sel input { display: block; inline-size: 1.125rem; block-size: 1.125rem; margin: 0; }
.sel tr:has(input:disabled) .main { color: var(--text-muted); font-weight: 400; }
.sel .main label { cursor: pointer; } .sel tr:has(input:disabled) label { cursor: default; }
.sum { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 0.5rem 1rem; padding-block: 0.625rem; }
.planlist { display:grid; grid-template-columns:minmax(0,1fr) fit-content(50%); column-gap:.75rem; font-size:var(--font-sm); }
.planlist li { display:grid; grid-column:1/-1; grid-template-columns:subgrid; row-gap:.25rem; padding-block:.5rem; overflow-wrap:anywhere; }
.planlist:has(> li > :nth-child(3)) { grid-template-columns:repeat(2,minmax(0,1fr)) fit-content(42%); }
.planlist li + li { border-block-start:var(--border); }
@media(max-width:480px) {
  .planlist:has(> li > :nth-child(3)) { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .planlist li > :nth-child(3) { grid-column:1/-1; }
}
.reasons .kv { grid-template-columns: fit-content(40%) minmax(0, 44rem); }
.reasons > summary { min-block-size: 2.75rem; }
.kv.end dd { text-align: end; }
@media (max-width: 720px) { .wide-count {display:none} .phone-only { display: inline; } .reasons .kv { grid-template-columns: minmax(0, 1fr); gap: 0; } .reasons dd { margin-block-end: 0.75rem; }
  /* Reserve the menu space only beside the title, even when the title is short. */
  .list.stack.revs tr { padding-inline-end: 0; }
  .list.stack.revs .main { margin-inline-end: 2.25rem; min-block-size: var(--control); }
  .list.stack.revs .when { order: 3; margin-inline-start: auto; }
  .usage { grid-template-columns: minmax(0, 1fr); }
  .list.sel tr { padding-inline-start: 2.75rem; }
  .list.sel td.ck { position: absolute; inset-inline-start: 0; inset-block-start: 0; inline-size: 2.75rem; }
  .list.sel .why { flex: 1 1 100%; } }
.fin > p { min-inline-size:0; overflow-wrap:anywhere; }
.fin { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 1.5rem; margin-block-start: 0.25rem; }
body:is([data-app-page="storage"],[data-app-page="projects"]) .list.stack {display:table}
body:is([data-app-page="storage"],[data-app-page="projects"]) .list th {white-space:normal}
body:is([data-app-page="storage"],[data-app-page="projects"],[data-app-page="fonts"]) dialog .foot {flex-wrap:wrap}
body:is([data-app-page="storage"],[data-app-page="projects"],[data-app-page="fonts"]) dialog .dialog-error:empty {display:none}
body:is([data-app-page="storage"],[data-app-page="projects"]) .list .menu > div {white-space:normal}
#app-storage .kv {grid-template-columns: minmax(0,1fr) fit-content(45%)}
@media(min-width:721px) {
  /* Fixed tables need a definite first column. A percentage mixed with
     a length in min() can leave both columns sharing the width equally. */
  .admin .list.health { table-layout:fixed; --name-width:10.5rem; }
  .admin .list.health:lang(de) { --name-width:14rem; }
  .admin .list.health:lang(en) { --name-width:9rem; }
  .admin .list.health :is(th, td):first-child { width:var(--name-width); padding-inline-end:.25rem; }
  .admin .list.health :is(th, td):last-child { padding-inline-start:.5rem; }
  .admin .list.health :is(th, td) { white-space:normal; overflow-wrap:anywhere; }
  /* Read-only summaries. Action columns and larger tables still use the full row. */
  [data-page=system] .list:not(.health):has(> thead > tr > :nth-child(2):last-child),
  .list.engine-table,
  #app-storage .list:has(> thead > tr > :nth-child(3):last-child),
  .backup-limits { inline-size:auto; }
  #app-storage .kv, dialog .kv.end { grid-template-columns:fit-content(70%) fit-content(100%); }
}
#app-storage .reasons .kv {grid-template-columns:fit-content(38%) minmax(0,1fr)}
#app-storage .crumb {block-size:auto}
#app-storage .usage .left::before {inline-size:1.75rem;block-size:1.75rem}
#app-storage .after-block {margin-block-start:0.75rem}
#app-storage .filter-bar + .after-block {margin-block-start:1rem}
#app-storage .list.sel .main label {display:block}
#app-storage .list.sel .ck label {align-items:center}
#app-storage .list.sel input {margin:0}
main:has(.livebar.stale) .state[data-icon]::before {color:var(--text-muted)}
@media(max-width:720px){
body:is([data-app-page="storage"],[data-app-page="projects"]) .list.stack {display:block}
#app-storage .reasons .kv {grid-template-columns:minmax(0,1fr)}

}
`;
