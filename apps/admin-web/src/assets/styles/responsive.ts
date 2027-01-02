export const narrowLists = `
  /* List rows: title first, state next, the rest as one quiet line. The title link covers the row. */
  .list, .list tbody { display: block; }
  .list thead { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); }
  .list tr { --list-gap: 0.625rem; display: flex; flex-wrap: wrap; align-items: baseline; column-gap: var(--list-gap); position: relative; padding-block: 0.6875rem; }
  .list tbody tr + tr { border-block-start: var(--border); }
  .list tbody tr:where(:has(.main a):hover) { background: none; box-shadow: none; }
  .list td, .list td:first-child, .list td:last-child { display: block; block-size: auto; padding: 0; border: 0; }
  .list td.named:not(:empty)::before { content:attr(data-label) " "; color:var(--text-muted); }
  .list td:empty, .list td.absent { display: none; }
  .list .main { flex: 1 1 100%; font-size: var(--font-md); }
  /* Title at the left and the date or size at the right of the first line, everything else below. */
  .list.stack tr::after { content: ""; order: 2; flex: 1 1 100%; }
  .list.stack td { order: 3; }
  .list.stack .main { order: 0; flex: 1 1 0; min-inline-size: 0; }
  /* Wrap the date before squeezing the name. Keep the checkbox on its first line. */
  [data-page=users] .list.stack .main:has(~ .when),
  .list.jobs.stack .main:has(~ .when),
  :where(#app-recent-jobs, #app-history, #app-source-jobs) .list.stack .main { flex-basis: max-content; }
  .list.jobs.stack .pick + .main:has(~ .when) { max-inline-size: calc(100% - var(--control) - var(--list-gap)); }
  .list.stack .when, .list.stack .r1 { order: 1; }
  .list .main a::after, .list .main label::after { content: ""; position: absolute; inset: 0; }
  .list .main a, .list .main label { display: block; }
  .list .sub { font-size: var(--font-sm); }
  .list .hide { display: none; }
  .list .act { position: absolute; z-index: 1; inset-inline-end: -0.75rem; inset-block-start: 0.25rem; inline-size: auto; }
  .list.stack:where(:not(.proj)) tr:has(.main a) .act { inset-block-start:.6875rem; }
  .list .act:has([open]) { z-index: 5; }
  .list:has(.act) tr { padding-inline-end: 2.25rem; }
`;

export const responsive = `
/* Touch: every target is 44px high. */
@media (any-pointer: coarse), (max-width: 720px) {
  .tabs a, .auth .links a, .sec-head > a, .sec-head .actions > a { min-inline-size: var(--control); justify-content: center; }
  .btn, .item, .group a, .tree a, .list .btn, .counts a, .crumb, .sec-head > a, .missing summary, .langs button { min-block-size: 2.75rem; }
  .btn.icon, .list .btn.icon, .id .btn { inline-size: 2.75rem; min-inline-size: 2.75rem; min-block-size: 2.75rem; }
  .crumb, .sec-head > a:not(.btn), .sec-head .actions > a:not(.btn), .link, .kv a { display: inline-flex; align-items: center; min-block-size: 2.75rem; }
  .head .crumb { block-size: 2.75rem; margin-block: -0.5rem 0; } .head:has(.crumb) > .actions { margin-block-start: 2.25rem; } .sec-head:has(> a) { --row: 2.75rem; }
  .dl li, .dl li > a { min-block-size: 2.75rem; }
  .seg button { min-block-size: 2.75rem; }
  .issue .where a { display: inline-flex; align-items: center; min-block-size: 2.75rem; }
}
@media (max-width: 720px) {
  .page { padding: 1.25rem var(--gutter) 3rem; }
  .state { max-inline-size: 100%; white-space: normal; }

  h1 { font-size: 1.375rem; }
  .head { margin-block-end: 1.25rem; }
  /* The buttons of a page with a back link always stand below the title. */
  .head:has(.crumb) > .actions { inline-size: 100%; margin-block-start: 0; }
  .lead-state:has(> .actions), .alerts li:has(> .btn) { --row: 1.75rem; }
  .head .actions.fill { inline-size: 100%; }
  .head .actions.fill > .btn { flex: 1 1 auto; padding-inline: 0.5rem; }
  /* Let long labels wrap inside the buttons, keeping the menu on the same row. */
  #app-project-detail .head > .actions.fill { flex-wrap:nowrap; align-items:stretch; }
  #app-project-detail .head > .actions.fill .btn { white-space:normal; overflow-wrap:anywhere; text-wrap:balance; }
  #app-project-detail .head > .actions.fill > .menu { flex:none; max-inline-size:40%; }
  #app-project-detail .head > .actions.fill > .menu > summary { block-size:100%; max-inline-size:100%; }
  /* Keep end-aligned menus on the page edge even when their trigger wraps. */
  body[data-app-page] .head:has(.crumb) > .actions.fill > .menu,
  .fin > .actions { margin-inline-start: auto; }
  .fin > .actions { justify-content: flex-end; }
  @media (max-width:360px) {
    body[data-app-page] .head:has(.crumb) > .actions.fill,
    #app-job-detail .primary-actions { column-gap:.25rem; }
    body[data-app-page] .head:has(.crumb) > .actions.fill .btn { padding-inline:.25rem; gap:.25rem; }
  }
  .files.long:not(.all) li:nth-child(n + 5) { display: none; }
  ${narrowLists}
  .list.proj tr { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 0 0.75rem; padding-inline-end: 0; }
  .list.proj .main { grid-column: 1 / 3; }
  .list.proj .act { position: relative; inset: auto; grid-column: 3; grid-row: 1 / 3; align-self: center; }
  .filter { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: 0.5rem; }
  #app-environment-search { grid-template-columns:minmax(0,1fr); }
  .filter .actions { grid-column: 1 / -1; }
  .filter .actions .btn { flex: 1; }
  .filter .field.q { max-inline-size: none; }
  .kv { grid-template-columns: fit-content(50%) minmax(0, 1fr); gap: 0.375rem 0.75rem; }
  .alerts:not(.plain) li > .btn { grid-column:2; justify-self:start; }
  .alerts li { grid-template-columns: auto minmax(0, 1fr); }
}
/* Zoom can leave only a phone-width column beside the administration sidebar. */
@media (min-width: 721px) {
  [data-page=users] #content:has(> .list[data-daily]),
  #content:has(> .list.jobs), #content > .sec:has(> .list.jobs) { container: daily-list / inline-size; }
  @container daily-list (max-width: 40rem) {
    ${narrowLists}
    .list.stack { display: block; }
    .list.stack .pick { order: 0; align-self: center; }
    .list.jobs .sub { word-break: normal; }
    .list .act:has(.menu) { max-inline-size: none; }
  }
}
@media (max-width:360px) {
  .list.proj .act { grid-column: 1 / -1; grid-row: 3; justify-self: start; margin-inline-start: -0.5rem; }
  .list.proj .main { grid-column: 1 / -1; }
}
@media (max-width: 720px) { .kv:has(.btn) { row-gap: 0.75rem; } .kv dd .btn { margin-block: 0.375rem; } }
@media (max-width: 400px) { .solo-top:has(.btn.quiet:not(summary)) .brand:not(:has(bdi)) { font-size: 0; } }
.check + p { margin-block-start: 0.375rem; } .small + .kv { margin-block-start: 0.75rem; }
`;
