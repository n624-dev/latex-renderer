export const conversion = `
.pdf-save-scope { text-wrap:balance; overflow-wrap:anywhere; }
.conversion-confirm h2 { overflow-wrap:anywhere; }
.pinned-fonts { white-space:normal; overflow-wrap:anywhere; }
.menu .pinned-fonts { max-inline-size:24rem; }
:where(body[data-app-page="render"], body[data-app-page="history"], body[data-app-page="source"], body[data-app-page="environment"]) {
.drop { display: grid; justify-items: start; gap: 0.75rem; padding: 1.25rem; border: 1px dashed var(--line-control); border-radius: var(--radius-lg); background: var(--bg-subtle); }
.drop.over { border-color: var(--text); border-style: solid; background: var(--selected); }
.drop .lead { font-size: var(--font-lg); font-weight: 600; }
.pick { position: relative; }
.pick input { position: absolute; inset: 0; inline-size: 100%; opacity: 0; cursor: pointer; font-size: 0; }
.pick:focus-within { outline: var(--focus-ring); outline-offset: var(--focus-offset); }
.chosen { display: grid; grid-template-columns: minmax(0, 1fr) minmax(22rem, 45%); gap: 1.5rem 3rem; align-items: start; }
.chosen .sec-head { margin-block-end: 0.25rem; } .sec-head h2 .small { line-height: 1; }
.chosen .set { display: grid; grid-template-columns:minmax(0,1fr); gap: 1rem; }
#app-selection-size { display:inline-block; margin-inline-start:.5rem; white-space:nowrap; }
#app-render-form .actions:has(> #app-upload-source[hidden]) { display:none; }
#app-entrypoints > .actions { align-items:center; margin-block-end:.25rem; }
#result-owner:empty { display:none; }
#result-owner { white-space:pre-line; }
#toggle-choices { margin-inline-start:-.875rem; }
#app-entrypoints { margin-block:.5rem; }
/* The input, its history and each batch row refresh independently. */
main:has([data-conversion-connection]:not([hidden],[data-conversion-connection=recovered])) [data-conversion-connection=recovered],
[data-conversion-connection=offline]:not([hidden]) ~ [data-conversion-connection=offline],
[data-conversion-connection=recovered]:not([hidden]) ~ [data-conversion-connection=recovered],
[data-conversion-connection=signed-out]:not([hidden]) ~ [data-conversion-connection=signed-out],
[data-conversion-connection=forbidden]:not([hidden]) ~ [data-conversion-connection=forbidden] { display:none; }
#app-source-detail + .font-check, .source-downloads + .font-check { margin-block-start:2rem; }
.source-downloads .dl a, #app-source-detail h1, .font-check { overflow-wrap:anywhere; }
/* Let the Japanese suffix wrap as a unit after the time element. */
.source-downloads [data-dated]:lang(ja), .conversion .outputs p:lang(ja):has(time),
.conversion .logs [data-dated]:lang(ja) { display:flex; flex-wrap:wrap; }
.font-check, .font-check .field, .font-check select { min-inline-size:0; max-inline-size:100%; }
#app-entrypoints .document-row { min-block-size:var(--control); border-block-end:var(--border); }
#app-entrypoints .document-row > label.check { margin:0; align-items:center; }
#app-entrypoints .document-row > label.check input { margin:0; }
#app-entrypoints .document-row:has(.conversion) > label.check, .document-row .head h2 a { display:flex; align-items:center; min-block-size:var(--control); }
#app-entrypoints #app-render-results { margin-block-start:.5rem; }
#app-entrypoints #app-render-items { gap:0; grid-template-columns:minmax(0,1fr); }
#app-render-batch-summary + .actions:not(:has(> :not([hidden]))) { display:none; }
#app-render-items .sec-head:has(> #app-render-batch-summary) + p, #app-render-items .actions:has(> [data-retry-notice]) { margin-block:var(--space-3); }
#app-render-items .actions:has(> [data-retry-notice]) { display:grid; grid-template-columns:minmax(0,1fr) fit-content(40%); gap:var(--space-3); align-items:start; }
#app-check-retry { justify-self:start; overflow-wrap:anywhere; }
#app-render-items [data-retry-notice] { min-inline-size:0; overflow-wrap:anywhere; }
#app-render-items [data-retry-notice], #app-render-items .sec-head:has(> #app-render-batch-summary) + p { text-wrap:balance; }
.document-row { display:flex; gap:.5rem; align-items:flex-start; padding-block:.25rem; min-inline-size:0; }
.document-row > label { min-inline-size:0; }
.document-row > .render-result-card > .wait {display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;}
.document-row > .render-result-card > .wait .clock {font-size:var(--font-md);}
.document-row > .render-result-card > [data-source] { margin-block:.5rem; }
.document-row:has(.render-result-card) > label span { position:absolute; inline-size:1px; block-size:1px; overflow:hidden; clip-path:inset(50%); }
.document-row .render-result-card { flex:1; min-inline-size:0; overflow-wrap:anywhere; }
.document-row .conversion, #app-render-items .document-row .head, .document-row .head > div:first-child { display:flex; align-items:center; flex-wrap:wrap; gap:.25rem .75rem; min-inline-size:0; margin:0; }
#app-render-items .document-row .head { flex:1 1 auto; justify-content:space-between; }
.document-row .head h2 { font-size:var(--font-md); margin:0; overflow-wrap:anywhere; }
.document-row .meta { margin:0; }
.document-row .meta > :not(.state), .document-row .head .actions:empty, .document-row .row-details .wait, .document-row .issues > :not(.lead), .document-row .issues .lead > div, .document-row .issues .lead > p, .document-row .issues:empty, .document-row .reason:empty, .document-row .explanation:empty, .conversion .outputs p:empty { display:none; }
.document-row .reason, .document-row .explanation { order:2; flex-basis:100%; }
.document-row .issues { min-inline-size:0; }
.document-row .issues h2 { font-size:var(--font-sm); margin:0; }
.document-row .row-details[open] { order:3; flex-basis:100%; min-inline-size:0; }
#app-render-items .document-row .failed > .head { display:contents; }
.document-row .conversion.failed { row-gap:var(--space-2); }
/* Keep the native summary in the action line and wrap only the disclosed body. */
.document-row .failed > .head > div:first-child { flex-basis:100%; }
.document-row .failed > .head > .actions { flex:1 1 0; align-self:flex-start; min-inline-size:0; }
.document-row .failed .primary-actions { min-inline-size:0; max-inline-size:100%; }
.document-row .failed .primary-actions:has(> [data-edit] + [data-choose-fixed]) { flex-wrap:nowrap; align-items:stretch; }
.document-row .failed .btn { text-wrap:balance; overflow-wrap:anywhere; max-inline-size:100%; }
@supports selector(details::details-content) {
  .document-row .failed > .row-details { display:contents; }
  .document-row .failed > .row-details > summary.btn { align-self:flex-start; max-inline-size:40%; }
  .document-row .failed > .row-details:not([open])::details-content { display:none; }
  .document-row .failed > .row-details[open]::details-content { order:3; flex:0 0 100%; min-inline-size:0; padding-block-start:.25rem; }
}
.document-row .row-details:not([open]) { margin-inline-start:auto; }
.document-row .row-details > summary { margin:0; }
.document-row .row-details > [data-choose-fixed] { display:none; }
@media (max-width:720px) {
  #app-render-items .actions:has(> [data-retry-notice]) { grid-template-columns:minmax(0,1fr); }
  .chosen .sec-head:has(> #app-reselect) { flex-wrap:nowrap; column-gap:.5rem; }
  .chosen .sec-head:has(> #app-reselect) h2 { min-inline-size:0; overflow-wrap:anywhere; }
  #app-reselect { flex:none; max-inline-size:45%; padding-inline-start:0; overflow-wrap:anywhere; }
  #app-selection-size { margin-inline-start:0; }
  .document-row .primary-actions > [data-choose-fixed],
  .document-row .head > .actions:has(.primary-actions > [data-choose-fixed]:only-child) { display:none; }
  .document-row .row-details > [data-choose-fixed] { display:flex; inline-size:fit-content; max-inline-size:100%; margin-block:.5rem; }
  .document-row .failed:has([data-choose-fixed]:only-child) .row-details { margin-inline-start:0; }
  .document-row .failed .inputs .actions > .btn.quiet { padding-inline-start:0; }
}
#app-render-items .row-details > summary::before { display:none; }
.row-details[open] > summary [data-icon="expand"]::before { transform:rotate(180deg); }
#render-batch.multi td.main input { margin-inline-end:.5rem; }
#render-batch.multi .sub, #render-batch.multi #batch-engine, #render-batch.multi #batch-id { display:none; }
#app-render-form .set:has(#app-upload-source[hidden]) { row-gap:.75rem; }

#app-render-items .sec-head { justify-content:start; align-items:center; column-gap:1.5rem; }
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
#app-entrypoints, #app-render-options, #app-render-options .stack > *, #app-render-options select { min-inline-size:0; max-inline-size:100%; }
#app-entrypoints .check span, #app-output-summary, #render-batch td, #result-owner, [data-retry-notice] { overflow-wrap:anywhere; }
#app-render-items .sec-head, #render-batch .sec-head { flex-wrap:wrap; gap:.75rem; }
#app-render-items .counts, #render-batch .counts {display:flex;flex-wrap:wrap;gap:.5rem 1rem;}
:is(#app-render-batch-summary, #render-batch-summary) > span { flex:none; max-inline-size:100%; }
.sec-head:has(+ #app-recent-jobs) { gap:0 var(--space-2); }
.sec-head:has(+ #app-recent-jobs) > a.small { justify-content:flex-end; }
.short-history { display:none; }
@media (max-width:360px) {
  .sec-head:has(+ #app-recent-jobs) { align-items:center; margin-block-end:0; }
  .sec-head:has(+ #app-recent-jobs) > h2 { padding-block:0; }
  .sec-head a > span:has(+ .short-history) { display:none; }
  .short-history { display:inline; }
}
.choice { margin: 0; padding: 0; border: 0; }
.choice legend { margin-block-end: 0.25rem; padding: 0; font-size: var(--font-sm); font-weight: 500; }
.go { display: grid; gap: 0.5rem; }
.go .btn { min-block-size: 2.75rem; font-size: var(--font-md); }
.chosen details > .stack { gap: 1rem; }
.files { padding: 0; list-style: none; font-size: var(--font-sm); }
/* A button without a border lines up with the text above it. */
.side .actions > .btn.quiet:first-child, .files + .btn.quiet { margin-inline-start: -0.875rem; }
.sec-head > .btn.quiet { margin-inline-end: -0.875rem; }
.sec-head > :is(#app-reselect, a.small) { margin-inline-start:auto; }
#app-reselect { padding-inline-end:0; margin-inline-end:0; }
.files li { padding-block: 0.25rem; }

/* Result */
.conversion :is(.stage, .explanation, .log-expiry) { white-space:pre-line; }
.result { display: grid; grid-template-columns: minmax(0, 1fr) 18rem; gap: 2rem; align-items: start; }
#app-job-detail .result:has(.preview[hidden]) { grid-template-columns:minmax(0,1fr); }
#app-job-detail .result:has(.preview[hidden]) > div:first-child:not(:has(.wait:not([hidden]), .explanation:not(:empty), .issues:not(:empty), .oneoff:not([hidden]))) { display:none; }
#app-job-detail .result:has(.preview[hidden]) .side { max-inline-size:36rem; overflow-wrap:anywhere; }
#app-job-detail .result:has(.preview[hidden]) .dl li { justify-content:start; }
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
#app-render-results .render-result-card + .render-result-card { border-block-start:var(--border); padding-block-start:1.25rem; }
#app-render-items > .render-result-card .conversion > .head { margin-block-end:.75rem; align-items:center; justify-content:start; }
#app-render-items .conversion > .sec { margin-block-start:1rem; }
.conversion .pinned-fonts { margin-block-end:var(--space-4); }
.menu .pinned-fonts:empty { display:none; }
.pdf-comparison .files .actions { gap:0 var(--space-4); }
.pdf-comparison .files a { display:inline-flex; align-items:center; min-block-size:var(--control); text-decoration-line:none; }
.pdf-comparison .files a > span { text-decoration-line:underline; text-decoration-thickness:inherit; text-decoration-skip-ink:none; }
.pdf-comparison .page-count { display:inline-block; }
.conversion .inputs .actions:has(> a.quiet) { column-gap:var(--space-4); }
.conversion .inputs .actions > a.quiet { border-inline:0; padding-inline:0; margin-inline-start:0; justify-content:flex-start; text-align:start; }
#app-job-detail .sec > details:not(.menu) > summary { padding-inline-start:calc(1.125rem + var(--space-1)); }
#app-job-detail .sec > details:not(.menu) > summary::before { margin-inline-start:calc(-1.125rem - var(--space-1)); }
.conversion .pinned-fonts > strong { display:block; white-space:nowrap; }
#app-render-items .result { gap:1rem 2rem; }
#app-render-items .side .dl li { justify-content:start; flex-wrap:wrap; gap:.25rem .75rem; }
#app-render-items .side .dl li > span:empty { display:none; }
#app-render-items .side .block + .block { margin-block-start:1rem; }
@media (min-width:901px) {
  #app-render-items .result { grid-template-columns:minmax(0,1fr) minmax(20rem,40%); }
  #app-render-items .result:has(.outputs:not([hidden])):has(.preview[hidden]) .side { grid-column:1 / -1; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:2rem; }
  #app-render-items .row-details .result:has(.preview[hidden]) { grid-template-columns:minmax(0,1fr); row-gap:0; }
  #app-render-items .side > .block { min-inline-size:0; overflow-wrap:anywhere; }
  #app-render-items .result:has(.outputs:not([hidden])):has(.preview[hidden]) .inputs { margin-block-start:0; }
}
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
.conversion .logs:has(> details[open]:last-child .after-block) + .job-technical { margin-block-start:.75rem; }
.png-size dialog fieldset {display:grid; margin:0;}
@media (max-width:900px) {
  .result, .chosen, #app-render-items .result {grid-template-columns:minmax(0,1fr);}
  #app-render-items .result:has(.outputs:not([hidden])):has(.preview[hidden]) { row-gap:0; }
}
@media (any-pointer:coarse), (max-width:720px) {
  #app-render-form .check {min-height:var(--control);}
  #app-entrypoints .document-row:has(.render-result-card) {padding-block:.75rem;}
  #app-render-items .document-row .head {display:contents;}
  .document-row .conversion, .document-row .head > div:first-child {gap:.25rem .5rem;}
  #app-render-items .document-row .conversion.failed { row-gap:var(--space-3); }
  .document-row .head:has(.primary-actions:not(:empty)) > div:first-child {flex-basis:100%;}
  .document-row .head .actions {min-inline-size:0;max-inline-size:100%;}
  .document-row .primary-actions > .btn {padding-inline:.375rem;}
  .document-row .row-details > summary.btn {padding-inline:.375rem;gap:.25rem;}
  #app-render-items .document-row .conversion, .document-row .primary-actions {column-gap:.375rem;}
  .document-row .row-details[open] .result {row-gap:0;}
  #app-render-items .document-row .head:has(.primary-actions:empty) > div:first-child {flex:1 1 0;}
  #app-render-items .row-details[open] > summary {display:flex;inline-size:fit-content;}
  @media (max-width:360px) {
    .document-row { column-gap:.375rem; }
    .document-row [data-run="succeeded"] .primary-actions > .btn,
    .document-row [data-run="succeeded"] .row-details > summary.btn {padding-inline:.25rem;}
  }
  .document-row .head h2 a { display:inline-flex;align-items:center;min-block-size:2.75rem; }
  #app-entrypoints .actions.fill {inline-size:auto;}
  #app-render-form.chosen {gap:1rem;}
  #app-render-items .side .dl li > a, #app-render-items .meta > a {min-block-size:2.75rem;display:inline-flex;align-items:center;}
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
