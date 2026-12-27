export const layout = `
/* Page frame */
.page { inline-size: 100%; max-inline-size: var(--shell); margin-inline: auto; padding: 2rem var(--gutter) 4rem; }
:is(.head,.page-heading,.hero) { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 0.75rem 1.5rem; margin-block-end: 1.5rem; }
:is(.head,.page-heading,.hero) > div:first-child { min-inline-size: 0; }
.crumb { display: inline-flex; align-items: center; gap: 0.25rem; margin-block-end: 0.25rem; font-size: var(--font-sm); }
.crumb svg { margin-inline-start: -0.1875rem; }
.meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0.125rem 1rem; margin-block-start: 0.25rem; color: var(--text-muted); font-size: var(--font-sm); }
.sec { margin-block-start: 2.5rem; }
/* Lists, tables, rows and their buttons end at the right edge of the page. Only running text and form fields are kept to a readable width. */
.page p, .ops p, .notice > div { max-inline-size: 46rem; }
.narrow { max-inline-size: 42rem; }
.under { margin-block-start: 0.25rem; font-size: var(--font-sm); }
.sec-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 0.25rem 1rem; margin-block-end: 0.5rem; }

/* Heading rows: the first line of the title and everything beside it are centred on one line.
   --row is the height of that line: the height of the tallest control in it. */
:is(.head,.page-heading,.hero) { --row: var(--control); }
.sec-head { --row: 1.75rem; }
.sec-head:has(> .btn, > .actions, > .menu) { --row: var(--control); }
.lead-state, .alerts li { --row: 1.75rem; }
.lead-state:has(> .actions), .alerts li:has(> .btn) { --row: var(--control); }
/* Japanese glyphs sit a little above the middle of their line, so a large title moves down by 0.02em. */
:is(.head,.page-heading,.hero) h1 { padding-block-start: calc((var(--row) - 1lh) / 2 + 0.02em); }
.sec-head > h2 { padding-block: calc((var(--row) - 1lh) / 2); }
:is(.head,.page-heading,.hero) > .actions, .sec-head > :not(h2) { min-block-size: var(--row); align-items: center; }
.sec-head > :not(h2, .actions, .counts, .btn, .menu) { display: inline-flex; }
.lead-state > div > strong, .alerts strong { display: block; padding-block-start: calc((var(--row) - 1lh) / 2); }
.lead-state, .issue.lead h2 { --heading-icon: 1.5rem; }
:is(.lead-state,.alerts li,h2,h3)[data-icon]::before,
:is(.lead-state,.alerts li,.issue h2,.issue h3) > svg.i {
  inline-size:var(--heading-icon,1.125rem); block-size:var(--heading-icon,1.125rem);
  margin-block-start:calc((var(--row,1lh) - var(--heading-icon,1.125rem)) / 2);
}
/* A back link stands above the title, so the buttons start below it. */
:is(.head,.page-heading,.hero) .crumb { display: flex; inline-size: fit-content; block-size: 1.5rem; margin-block: 0 0.25rem; }
:is(.head,.page-heading,.hero):has(.crumb) > .actions { margin-block-start: 1.75rem; }


.gap { margin-block-end:var(--space-5); }
.grid, .summary-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr));gap:var(--space-5); }
.stack { display:grid; gap:var(--space-3); }
.summary-grid .wide { grid-column:1/-1; }
.summary-grid dt,.details dt { color:var(--text-muted); font-size:var(--font-sm); }
.details { display:grid; grid-template-columns:fit-content(45%) minmax(0,1fr); gap:var(--space-2) var(--space-4); font-size:var(--font-sm); }
:where(main, #content, #app-project-detail) > :where(section, .grid, .card) + :where(section,.grid,details,.card,p) { margin-block-start:var(--space-6); }
:where(section,article,.card, .docs-content, #app-render-options) > :where(* + *):not(:empty) { margin-block-start:var(--space-3); }
:where(.hero, .page-heading) > p { flex-basis:100%; }
.hero[data-public-page] { display:grid; }
.page-heading h2,.dialog-heading h2 { padding-block-start:calc((var(--control) - 1lh)/2); }
.page-heading .actions { justify-content:flex-end; }
.file-picker { border:1px dashed var(--line-control); border-radius:var(--radius-lg); padding:var(--gutter); background:var(--bg-subtle); cursor:pointer; }
.file-picker:hover { border-color:var(--text); }
.file-picker:focus-within { outline:var(--focus-ring); outline-offset:var(--focus-offset); }
.file-picker span { color:var(--text-muted); }
.render-preview { text-align:center; background:var(--canvas); padding:var(--space-3); }
.render-preview img { display:block; width:min(100%,900px); height:auto; margin-inline:auto; background:var(--paper); }
.preview-controls,.code-label { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--space-2); }
.result-state, .diagnostics { display:grid; gap:var(--space-3); justify-items:start; }
.error-summary { color:var(--text); font-weight:500; white-space:pre-wrap; }
code.diagnostic, .diagnostic p { white-space:pre-wrap; }
.source-tree { columns:2 18rem; padding-inline-start:1.5rem; list-style:disc; }
.source-tree li { break-inside:avoid; }
.empty { color:var(--text-muted); }
#app-selection-files:empty { display:none; }
#app-missing-files:empty { position: absolute; }

.job-result, .batch-choice { display:grid; grid-template-columns:minmax(0,1fr) minmax(16rem, 22rem); gap:1.5rem 3rem; align-items:start; }
.job-result .kv, #job-technical .kv, [data-page=sources] .kv { grid-template-columns:fit-content(45%) minmax(0,1fr); }
.batch-drop { display:grid; justify-items:start; gap:0.75rem; padding:1.25rem; border:1px dashed var(--line-control); border-radius:var(--radius-lg); background:var(--bg-subtle); }
.batch-drop.over { border-color:var(--text); background:var(--selected); }
.batch-drop strong { font-size:var(--font-lg); }
.batch-picker { position:relative; overflow:hidden; }
.batch-picker:focus-within { outline:var(--focus-ring); outline-offset:var(--focus-offset); }
.batch-picker input { position:absolute; inset:0; inline-size:100%; block-size:100%; opacity:0; cursor:pointer; }
.render-selection-row .num { margin-inline-start:auto; white-space:nowrap; }
.render-selection-row { display:flex; gap:.5rem; border-block-start:var(--border); }
.steps { display:flex; flex-wrap:wrap; gap:0.25rem 0.75rem; color:var(--text-muted); font-size:var(--font-sm); }
#render-status { margin-block-end:1rem; }
#render-batch .actions { justify-content:end; }
#render-batch .act .item {white-space:normal;}
@media(max-width:950px) { .batch-choice, .job-result { grid-template-columns:minmax(0,1fr); } }
@media(max-width:720px) { #render-batch .list .act { position:static; flex:1 1 100%; } #render-batch .list tr {padding-inline-end:0;} #render-batch .act .actions {flex-wrap:wrap;} }
/* Disclosure */
.more > summary { display: flex; align-items: center; gap: 0.5rem; min-block-size: 2.75rem; padding-block: 0.375rem; list-style: none; color: var(--text); cursor: pointer; }
.more > summary:hover { text-decoration: underline; }
.more > summary::-webkit-details-marker { display: none; }
svg.fold { margin-inline: -0.25rem -0.125rem; }
[open] > summary > svg.fold { transform: rotate(90deg); }
.more > summary > .end { margin-inline-start: auto; color: var(--text-muted); font-weight: 400; text-align: end; }
.more > div { padding-block: 0.25rem 1rem; }

.kv { display: grid; align-items: baseline; grid-template-columns: max-content minmax(0, 1fr); gap: 0.375rem 1rem; font-size: var(--font-sm); }
.attributes { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:.5rem 1rem; padding:0; list-style:none; }
.attributes:has(> li > :nth-child(3)) { grid-template-columns:repeat(3,minmax(0,1fr)); }
.attributes:has(> li > :nth-child(4)) { grid-template-columns:repeat(4,minmax(0,1fr)); }
.attributes > li { display:grid; grid-column:1/-1; grid-template-columns:subgrid; row-gap:.25rem; align-items:baseline; }
.attributes > li > * { min-inline-size:0; overflow-wrap:anywhere; }
.attributes .r { text-align:end; }
.output-retention .attributes:has(> li) { grid-template-columns:minmax(0,1fr) minmax(0,1fr) fit-content(20%) minmax(0,2fr); }
.output-retention .attributes .kv { grid-template-columns:minmax(0,1fr); row-gap:0; }
@media(max-width:720px) {
  .attributes > li { grid-template-columns:minmax(0,1fr); }
  .attributes .r { text-align:start; }
}
.attributes .kv, .output-retention .kv, .go .kv, #batch-limits, dialog .kv { grid-template-columns:fit-content(45%) minmax(0,1fr); }
.kv dt { color: var(--text-muted); }
.id { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.125rem; }
.id .btn { min-block-size: var(--control); inline-size: var(--control); min-inline-size: var(--control); }


:is(main,dialog) details:not(.menu,.langs) > summary { cursor:pointer; color:var(--text); min-block-size:var(--control); padding-block:var(--space-1); list-style:none; }
:is(main,dialog) summary::-webkit-details-marker { display:none; }
:is(main,dialog) details:not(.menu,.langs,.more) > summary::before { content:""; display:inline-block; width:1.125rem; height:1.125rem; vertical-align:-.17em; margin-inline-end:var(--space-1); background:currentColor; mask:var(--disclose) center / contain no-repeat; }
:is(main,dialog) details[open]:not(.menu,.langs) > summary::before { transform:rotate(90deg); }
.production[open] > summary + .stack { margin-block-start: var(--space-2); }
:is(main,dialog) .menu[open] > summary [data-icon="expand"]::before, :is(main,dialog) .menu[open] > summary[data-icon="expand"]::before { transform:rotate(180deg); }
`;
