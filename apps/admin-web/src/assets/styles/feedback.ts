export const feedback = `
/* Discrete visibility keeps the text and focus targets out of the first
   paint. These delays also work when neither script finishes loading. */
#session-pending .session-reload { display: grid; justify-items: start; gap: var(--space-3); }
#session-pending :is(noscript, .session-reload) > p { text-wrap: balance; }
#session-pending > :is(noscript:has(p), [role="alert"]:not(:empty)) + .session-reload { margin-block-start: var(--space-3); }
#session-pending > [role="status"] { display: none; }
#session-pending:not([data-session-state="failed"]):not(:has(noscript > p)) {
  display: grid;
  align-items: start;
}
#session-pending:not([data-session-state="failed"]):not(:has(noscript > p)) > [role="status"] {
  display: block;
  grid-area: 1 / 1;
  visibility: hidden;
  animation: session-loading 9.5s step-end .5s;
}
#session-pending:not([data-session-state="failed"]):not(:has(noscript > p)) > .session-reload {
  grid-area: 1 / 1;
  visibility: hidden;
  animation: session-reload 10s step-end forwards;
}
@keyframes session-loading { from { visibility: visible; } to { visibility: hidden; } }
@keyframes session-reload { from { visibility: hidden; } to { visibility: visible; } }

/* State: shape and text carry the meaning; colour only supports it. */
.state { display: inline-flex; align-items: flex-start; gap: 0.375rem; color: var(--text); font-size: var(--font-sm); white-space: normal; vertical-align: middle; }
/* Grid rows align to the label’s first baseline, even with a tall icon. */
.job-status-badge { vertical-align:baseline; }
.job-status-badge > span { align-self:baseline; }
.state svg { margin-block-start: calc((1lh - 1.125rem) / 2); color: var(--text-muted); }
.state.ok svg { color: var(--success); }
.state.bad svg { color: var(--danger); }
.state.warn svg { color: var(--warning); }
.state.big { font-weight: 500; }

/* Notices */
.notice { display: flex; gap: 0.625rem; padding: 0.75rem 0.875rem; border: var(--border); border-radius: var(--radius); background: var(--bg-subtle); font-size: var(--font-sm); }
.notice.warn svg { color: var(--warning); }
.notice.bad svg { color: var(--danger); }
.notice > svg { margin-block-start: calc((1lh - 1.125rem) / 2); }
.notice strong { font-weight: 500; }

.steps li { display: inline-flex; align-items: center; gap: 0.75rem; }
.steps [aria-current] { color: var(--text); font-weight: 500; }
.wait { display: grid; gap: 0.5rem; }
.wait .clock { font-size: var(--font-xl); font-weight: 500; }
.count { margin-block-end: 0.25rem; color: var(--text-muted); font-size: var(--font-sm); }
.issue.lead h2 { display: flex; gap: 0.5rem; font-size: var(--font-xl); line-height: 1.4; }
.issue.lead h2 svg, .issue.lead h2::before { color: var(--danger); }
#job-message:has(.error-summary):has(+ #errors-view .issue) { display:none; }
.issue.lead > div { padding-inline-start: 2rem; }
.issue.lead p:not(.small, .orig) { font-size: var(--font-md); }
/* On a failed result the cause leads, not the file name. */
.failed .head h1 { font-size: var(--font-lg); }
.warnrow { display: grid; grid-template-columns: 5rem minmax(0, 1fr); gap: 0 1rem; padding-block: 0.25rem; font-size: var(--font-sm); }
.issue h3 { display: flex; gap: 0.5rem; }
.issue.err h3 svg { color: var(--danger); } .issue.wrn h3 svg { color: var(--warning); }
.issue > div { padding-inline-start: 1.625rem; }
.issue p { font-size: var(--font-sm); }
.issue .where { color: var(--text); }
.issue .stop { margin-block: 0.5rem 0.25rem; padding: 0.625rem 0.75rem; border-radius: var(--radius); background: var(--bg-subtle); white-space: pre-wrap; line-height: 1.7; font-size: var(--font-sm); }
.issue .stop mark { background: none; color: var(--danger); font-weight: 500; text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 0.25em; }
.issue .stop .rest { color: var(--text-muted); }
.issue .help { margin-block-start: 0.5rem; }
.issue .orig { margin-block-start: 0.5rem; color: var(--text-muted); }
.issue .orig code { color: var(--text); }
.issue h3 .where { font-size: var(--font-sm); font-weight: 400; }
.log { max-block-size: 22rem; overflow: auto; padding: 0.75rem 0; border-radius: var(--radius); background: var(--bg-subtle); line-height: 1.7; }
.log span { display: block; padding-inline: 0.875rem; white-space: pre; min-inline-size: fit-content; min-block-size: 1.7em; }
#job-log .actions, #job-log:not(:empty) + details { margin-block-start:.75rem; }
.log .hit { background: var(--danger-soft); color: var(--danger); font-weight: 500; }

.alerts { display: grid; gap: 1.25rem; margin-block-end: 1.5rem; padding: 0; list-style: none; }
.alerts li { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 0.25rem 0.625rem; align-items: start; }
.alerts svg { color: var(--warning); }
.alerts strong { font-size: var(--font-lg); font-weight: 600; line-height: 1.4; }
.alerts p { font-size: var(--font-sm); }
.counts { display: flex; flex-wrap: wrap; align-items: center; gap: 0 1.5rem; }
.counts a { display: inline-block; padding-block: 0.625rem; font-size: var(--font-sm); font-variant-numeric: tabular-nums; line-height: 1.5rem; }
.counts b { font-weight: 500; font-variant-numeric: tabular-nums; }
.counts .state { font-size: var(--font-lg); }
.counts .less { font-size: var(--font-sm); }
.counts .last { margin-inline-start: auto; }
.key { padding: 0.75rem; border: var(--border-control); border-radius: var(--radius); background: var(--bg-subtle); font-size: var(--font-sm); user-select: all; }
.copied:empty { display: none; }
/* The result of a copy is spoken; a failure is also shown. */
.said { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); }
.failed-copy .said { position: static; inline-size: auto; block-size: auto; clip-path: none; flex: 1 1 100%; color: var(--danger); }
.id .btn.done svg:first-child, .id .btn:not(.done) svg + svg { display: none; }
.id .btn.done { color: var(--success); }
/* Keep connection messages in the page flow above the affected content. */
.livebar { margin-block: 1rem; min-inline-size: 0; border-radius: var(--radius); background: var(--bg); box-shadow: var(--shadow-overlay); }
.livebar:empty { display: none; }
@media (max-height: 25rem) { .livebar { max-block-size: 2.75rem; overflow: auto; } }
/* New rows wait behind one button in the same place. */
.livebar.only-btn { inline-size: fit-content; margin-inline: auto; }

/* The summary above has the symbol; the text of the items starts where its text starts. */
.alerts.plain { padding-inline-start: 2.125rem; } .alerts.plain li { grid-template-columns: minmax(0, 1fr) auto; }
@media (max-width: 720px) { .alerts.plain li { grid-template-columns: minmax(0, 1fr); } .alerts.plain li > .btn { grid-column: 1; } }
/* While the connection is lost nothing on the page is called healthy in green. */
main:has(.livebar.stale) .state.ok, main:has(.livebar.stale) .state.ok svg, main:has(.livebar.stale) .lead-state.ok > svg { color: var(--text-muted); }
@media (min-width: 721px) { .list.set td.act:nth-child(3) { inline-size: 1%; } }

.check.notice { align-items:flex-start; }
.notice:not(.check,[data-icon],:has(>svg)) { display:block; }
.notice:is(.warn,.warning,[data-icon=warning],[data-icon=partial]) { background:var(--warning-soft); }
.notice:is(.ok,.success,[data-icon=success]) { background:var(--success-soft); }
.notice:is(.bad,.error,[data-icon=failure]) { background:var(--danger-soft); }
:is(#error,#app-error,#login-message,#session-error,#password-error,.dialog-error):not(:empty):where(:not(:has(> .notice:only-child))), #success:not(:empty) { color:var(--text); background:var(--danger-soft); border:var(--border); border-radius:var(--radius); padding:var(--space-3); white-space:pre-wrap; margin-block:var(--space-3); }
#login-message:not([data-request-state])[role=status] { background:var(--bg-subtle); }
#success:not(:empty) { background:var(--success-soft); }
.dialog-json { max-height: min(65vh, 720px); }
.update-log { max-height: 24rem; }
:is(#error,#app-error,#login-message,#session-error,#password-error,.dialog-error) > .notice:only-child {margin-block:var(--space-3)}
.notice > div:has(> .technical-details) { min-inline-size:0; overflow-wrap:anywhere; }
.notice .technical-details { margin-block-start:var(--space-2); }
.notice .technical-details > code { display:block; white-space:pre-wrap; }
.operation-progress :is(h3, p, ol) { margin-block: 0.5rem 0; }
/* Bound the cells against the list width before sizing the shared columns.
   Only the transfer column takes spare space, keeping the meter full width. */
.operation-progress ol { container-type: inline-size; display: grid; grid-template-columns: 1.25rem repeat(3, max-content) minmax(0, 1fr); gap: 0.35rem 0; list-style: none; padding: 0; }
.operation-progress li { display: grid; min-inline-size: 0; grid-column: 1 / -1; grid-template-columns: subgrid; row-gap: 0.25rem; }
.operation-progress li[aria-current] .step-label { font-weight: 500; }
.operation-progress .step-icon { text-align: center; }
.operation-progress .step-label { min-inline-size: 0; max-inline-size: 45cqi; padding-inline-start: 0.5rem; }
.operation-progress .step-state { grid-area: 1 / 3; min-inline-size: 0; max-inline-size: 25cqi; padding-inline-start: 1.5rem; }
.operation-progress .step-time { grid-area: 1 / 4; padding-inline-start: 1.5rem; text-align: end; }
.operation-progress .step-size { grid-area: 1 / 5; padding-inline-start: 1.5rem; }
.operation-progress :is(.step-size, .step-time) { font-variant-numeric: tabular-nums; }
.operation-progress .notice { margin-top: 0.8rem; }
.operation-progress .notice > :first-child { margin-top: 0; }
`;
