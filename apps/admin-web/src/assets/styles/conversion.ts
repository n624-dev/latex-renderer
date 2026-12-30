export const conversion = `
.pinned-fonts { white-space:normal; overflow-wrap:anywhere; }
.menu .pinned-fonts { max-inline-size:24rem; }
:where(body[data-app-page="render"], body[data-app-page="history"], body[data-app-page="source"], body[data-app-page="environment"]) {
.drop { display: grid; justify-items: start; gap: 0.75rem; padding: 1.25rem; border: 1px dashed var(--line-control); border-radius: var(--radius-lg); background: var(--bg-subtle); }
.drop.over { border-color: var(--text); border-style: solid; background: var(--selected); }
.drop .lead { font-size: var(--font-lg); font-weight: 600; }
.pick { position: relative; }
.pick input { position: absolute; inset: 0; inline-size: 100%; opacity: 0; cursor: pointer; font-size: 0; }
.pick:focus-within { outline: var(--focus-ring); outline-offset: var(--focus-offset); }
.chosen { display: grid; grid-template-columns: minmax(0, 1fr) 22rem; gap: 1.5rem 3rem; align-items: start; }
.chosen .sec-head { margin-block-end: 0.25rem; } .sec-head h2 .small { line-height: 1; }
.chosen .set { display: grid; gap: 1.25rem; }
.chosen .set > * { margin: 0; }
.missing { margin-block-end: 2rem; }
.missing h2 { display: flex; gap: 0.5rem; }
.missing h2::before { color: var(--warning); }
.missing > :not(h2) { margin-inline-start: 1.625rem; }
.missing ul { padding: 0; list-style: none; font-size: var(--font-sm); }
.missing li { display: flex; flex-wrap: wrap; gap: 0 0.75rem; padding-block: 0.25rem; }
.missing li > span { color: var(--text-muted); }
.missing li small { flex: 1 1 100%; color: var(--text-muted); font-size: var(--font-sm); }
.missing summary { min-block-size: 2.25rem; }
.missing > p { margin-block-start: 0.5rem; font-size: var(--font-sm); }
.missing > .btn { margin-block-start: 0.75rem; }
.missing li .btn { margin-inline-start: auto; }
.choice { margin: 0; padding: 0; border: 0; }
.choice legend { margin-block-end: 0.25rem; padding: 0; font-size: var(--font-sm); font-weight: 500; }
.go { display: grid; gap: 0.5rem; }
.go .btn { min-block-size: 2.75rem; font-size: var(--font-md); }
.chosen details > .stack { gap: 1rem; }
.files { padding: 0; list-style: none; font-size: var(--font-sm); }
/* A button without a border lines up with the text above it. */
.side .actions > .btn.quiet:first-child, .files + .btn.quiet { margin-inline-start: -0.875rem; }
.sec-head > .btn.quiet { margin-inline-end: -0.875rem; }
#app-reselect { margin-inline-start:auto; }
.files li { padding-block: 0.25rem; }

/* Result */
.conversion :is(.explanation, .log-expiry) { white-space:pre-line; }
.result { display: grid; grid-template-columns: minmax(0, 1fr) 18rem; gap: 2rem; align-items: start; }
.preview { border-radius: var(--radius-lg); background: var(--canvas); overflow: hidden; }
.preview .bar { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.375rem 0.5rem 0; }
.preview .bar .actions { gap: 0.25rem 0; }
.sheet { padding: 0.75rem 1.5rem 1.5rem; }
.sheet img { display: block; inline-size: 100%; block-size: auto; max-inline-size: 44rem; margin-inline: auto; background: var(--paper); box-shadow: var(--shadow-overlay); }
.side h2 { font-size: var(--font-md); }
.failed .issue.lead h2::before { display:none; }
.failed .issue.lead > div { padding-inline-start:0; }
.issues .issue + .issue { margin-block-start: 1rem; }
.issues .count { margin-block-end: 0.25rem; }
.side .dl { margin-block: 0.375rem 0.75rem; }
.side .block + .block { margin-block-start: 1.75rem; }
.dl li { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; min-block-size: 2rem; font-size: var(--font-sm); }
.dl li > :last-child:not(:first-child) { color: var(--text-muted); white-space: nowrap; }
.dl li > a { display: inline-flex; align-items: center; min-block-size: 2rem; }
.steps { display: flex; flex-wrap: wrap; gap: 0.25rem 0.75rem; padding: 0; list-style: none; color: var(--text-muted); font-size: var(--font-sm); }
.engine-table tbody th {border-block-start:var(--border);color:var(--text);}
.chosen > *, .result > *, .preview .bar > *, .dl li > * { min-inline-size: 0; }
.preview .bar, .dl li { flex-wrap: wrap; }
.preview select { inline-size: auto; }
.conversion .primary-actions:empty, .conversion .result > :empty { display:none; }
.conversion .head .meta { flex-wrap:wrap; }
.conversion .sheet .actions { justify-content:center; }
.chosen .go p { white-space:pre-line; }
.pick input { block-size:100%; padding:0; }
#app-render-form .stack { grid-template-columns:minmax(0,1fr); }
#app-render-form .check { min-block-size:1.75rem; min-height:1.75rem; }
#app-render-results .render-result-card + .render-result-card { margin-block-start:2rem; }
#app-render-items .render-result-card > [data-source],
#app-render-items .render-result-card > [data-resume-batch],
#app-render-items .render-result-card > div > p + .btn,
.conversion .svg-notice .actions:not(:empty) { margin-block-start:.75rem; }
#app-file-added:not(:empty) { margin-block:.75rem; }
#app-render-results:has(.wait) { margin-block-start:1rem; }
#app-missing-files:empty, #app-project-count:empty { display:none; }
.drop .lead { word-break: keep-all; }
.phone-only {display:none;}
.list.stack { display:table; }
.list .act .item { white-space:normal; }

.steps li::before { color:var(--text-muted); }
main:has(.livebar.stale:not([hidden])) [data-icon="success"]::before {color:var(--text-muted);}
.conversion .log {white-space:pre;padding-inline:var(--space-3);}
.conversion .log .hit {display:inline;padding:0;}
.conversion .after-block {margin-block-start:.75rem;}
.png-size dialog fieldset {display:grid; margin:0;}
@media (max-width:900px) {
  .result, .chosen {grid-template-columns:minmax(0,1fr);}
}
@media (any-pointer:coarse), (max-width:720px) {
  #app-render-form .check {min-height:var(--control);}
}
@media(max-width:720px) {
  .list.stack {display:block;}
  .engine-table tbody th {display:block;border:0;padding:0;}
  .phone-only {display:inline;}
  .drop {padding:1rem;}
  .drop .actions {inline-size:100%;}
  .drop .actions .btn {flex:1 1 9rem;}
  .sheet {padding:.5rem .75rem .75rem;}
  .list.set tr {padding-inline-end:0;}
  .list.set .main {flex:1 1 0;min-inline-size:0;}
  .list.set .act {position:static;align-self:start;}
  .list.engine-table td.st {display:flex;flex-wrap:wrap;gap:.375rem;}
}
}
`;
