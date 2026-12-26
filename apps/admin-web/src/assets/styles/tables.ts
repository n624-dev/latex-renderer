export const tables = `
/* Tables become two-line lists on narrow screens. */
.list { inline-size: 100%; border-collapse: collapse; font-size: var(--font-sm); }
.list tbody tr:first-child td { border-block-start-color: var(--line-control); }
.tz { color: var(--text-muted); font-size: var(--font-sm); }
.list th { padding: 0.375rem 0.75rem; color: var(--text-muted); font-size: var(--font-sm); font-weight: 400; text-align: start; white-space: nowrap; }
.list td { padding: 0.5rem 0.75rem; border-block-start: var(--border); block-size: 2.875rem; vertical-align: middle; }
.list :is(th, td):first-child { padding-inline-start: 0; }
.list :is(th, td):last-child { padding-inline-end: 0; }
.list tbody tr:has(.main a):hover { background: var(--bg-subtle); box-shadow: -0.5rem 0 var(--bg-subtle), 0.5rem 0 var(--bg-subtle); }
.list .main { font-weight: 600; }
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
.list .btn { min-block-size: 2.25rem; }
.list .btn.wide { padding-inline: 0.5rem; margin-inline-end: -0.5rem; color: var(--accent); }
.list .reason { color: var(--text-muted); }
.list .main small { display: block; color: var(--text-muted); font-size: var(--font-sm); font-weight: 400; }
.pager > :last-child { margin-inline-start: auto; }
.pager { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; margin-block-start: 0.75rem; }

/* The project list shares its width between all columns. */
@media (min-width: 721px) { .list.proj th:nth-child(1) { inline-size: 48%; } .list.proj th:nth-child(2) { inline-size: 24%; } .list.proj th:nth-child(3) { inline-size: 14%; } }

.usage-note, h2 .muted { font-weight: 400; }
.filter { display: flex; flex-wrap: wrap; align-items: end; gap: 0.75rem; margin-block-end: 0.75rem; }
.filter .field { flex: 0 1 11rem; }
.filter .field.q { flex: 1 1 16rem; max-inline-size: 26rem; }


.table-wrap { max-inline-size:100%; overflow-x:auto; overscroll-behavior-inline:contain; }
table { border-collapse:collapse; inline-size:100%; font-size:var(--font-sm); }
table.wide-table { min-width:44rem; }
th,td { text-align:start; padding:var(--space-2) var(--space-3); vertical-align:middle; }
th { color:var(--text-muted); font-weight:400; }
tbody td { border-block-start:var(--border); }
:is(th,td):first-child { padding-inline-start:0; }
:is(th,td):last-child { padding-inline-end:0; }
.actions-cell { min-inline-size:11rem; }
.actions-cell .actions-group { justify-content:flex-end; }
@media(max-width:720px) {
 .table-wrap:has(.responsive-table) { overflow:visible; }
 .responsive-table, .responsive-table tbody,.responsive-table td { display:block; min-inline-size:0; }
 .responsive-table thead { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
 .responsive-table tr { display:flex; flex-wrap:wrap; gap:var(--space-1) var(--space-3); padding-block:var(--space-3); align-items:baseline; }
 .responsive-table tr + tr { border-block-start:var(--border); }
 .responsive-table td { border:0; padding:0; max-inline-size:100%; }
 .responsive-table td:first-child { font-weight:600; }
 .responsive-table td:not(:first-child,.actions-cell):not(:empty)::before { content:attr(data-label) " "; color:var(--text-muted); }
 .responsive-table td:has(button,.button) { flex-basis:100%; }
}
`;
