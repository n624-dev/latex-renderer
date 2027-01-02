export const docs = `
/* Public pages */
.defs { display: grid; grid-template-columns: 14rem minmax(0, 1fr); gap: 0.5rem 1.5rem; font-size: var(--font-sm); }
.defs dt { font-weight: 500; }
.defs dt a { display: inline-flex; align-items: center; min-block-size: 1.5rem; min-inline-size: 1.5rem; }
#install, #extension, .docs-main :is(h1,h2,h3) { text-wrap: balance; }
.direct-files a { display:inline-flex; align-items:center; min-block-size:var(--control); max-inline-size:100%; }
ul.direct-files { padding-inline-start: 1.25rem; font-size: var(--font-sm); list-style: disc; }
.direct-files li + li { margin-block-start: 0.25rem; }
.back-home, [data-rendering-status] > * + * { margin-block-start: 0.75rem; }
[data-rendering-status] .lead-state { display: flex; gap: 0.625rem; }
[data-rendering-status] strong { font-size: var(--font-lg); line-height: 1.5; }
[data-rendering-status] p { font-size: var(--font-sm); }
[data-rendering-status] + .livebar { position:static; max-block-size:none; overflow:visible; }
[data-rendering-status] + .livebar time { display:inline-block; max-inline-size:100%; }
[data-rendering-status] + .livebar:empty { display: none; }
[data-rendering-status]:has(+ .stale) [data-icon="success"]::before { color: var(--text-muted); }
@media (any-pointer: coarse), (max-width: 720px) {
  .defs dt a { min-block-size: 2.75rem; }
}
@media (max-width: 720px) {
  .defs { grid-template-columns: minmax(0, 1fr); gap: 0; }
  .defs dd { margin-block-end: 0.75rem; }
  .list.duo tr { flex-wrap: nowrap; justify-content: space-between; }
  .list.duo .main { flex: 1 1 0; min-inline-size: 0; }
  .list.duo .st { min-inline-size:0; flex: 0 1 auto; max-inline-size: 60%; }
  .list.duo .state { max-inline-size:100%; }
  .list.duo .state > span { min-inline-size:0; word-break: normal; overflow-wrap: anywhere; }
}

.docs-layout {
  display: grid;
  grid-template-columns: 14rem minmax(0, 1fr);
  gap: 3rem;
  align-items: start;
}
.docs-sidebar {
  position: sticky;
  top: 5.75rem;
  max-height: calc(100dvh - 7rem);
  overflow-y: auto;
  overscroll-behavior: contain;
  display: grid;
  gap: 0.75rem;
  min-width: 0;
  padding: 4px;
  margin: -4px;
}
.docs-search-status { margin: 0; color: var(--text-muted); font-size: var(--font-sm); }
.docs-search-status:not(:empty) { margin-top: 0.45rem; }
.docs-search-results:not(:empty) {
  margin-top: 0.45rem;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 0.5rem 0.7rem;
  font-size: var(--font-sm);
}
.docs-search-results ul { margin: 0; padding-left: 1.2rem; }
.docs-search-results li + li { margin-top: 0.4rem; }
.docs-nav { margin-block-start: 1rem; }
.docs-nav .group h2 { padding-inline: 0; }
.docs-nav .group a:focus-visible { outline-offset: -3px; }
@media (min-width: 821px) { .docs-layout .docs-menu[open] > summary { display: none; } }
.docs-main { min-width: 0; }
.docs-main > p, .docs-content > :is(p, ol, ul) { max-inline-size: 44rem; }
.docs-content h2, .docs-content h3 { scroll-margin-top: 0.45rem; }
.docs-content h2 { margin: 2rem 0 0.5rem; font-size: var(--font-lg); }
.docs-content h3 { margin: 1.55rem 0 0.6rem; font-size: var(--font-md); }
.docs-content :is(ol, ul) { padding-inline-start: 1.5rem; }
.docs-content li + li { margin-top: 0.25rem; }
.docs-content li > p { margin-block: 0.5rem; }
.heading-permalink { margin-left: 0.45rem; font-size:var(--font-sm); }
.docs-main > .notice, .docs-content { margin-block-start: 1rem; }
.docs-toc a, .docs-search-results a { display: inline-flex; align-items: center; min-block-size: var(--control); }
.docs-toc nav { display: grid; gap: 0.45rem; padding: 0 0.9rem 0.85rem; }
.docs-toc .toc-depth-3 { padding-inline-start:1rem; font-size: 0.93rem; }
.docs-content .docs-details { background: var(--bg); padding-inline: 0.85rem; }
.docs-content .docs-details > summary { margin-inline: -0.85rem; }
.docs-content th { white-space: normal; }
.docs-content :is(th, td) { min-width: 6.5rem; }
.docs-content :is(pre, .table-wrap) { overscroll-behavior-inline: contain; }
.docs-content :is(pre, .table-wrap):focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }
.docs-content pre { font-size: 0.9rem; line-height: 1.6; tab-size: 2; }
.docs-content pre code { overflow-wrap: normal; }
.docs-content #font-updates ~ :is(pre, .code-block) code { white-space: pre-wrap; overflow-wrap: anywhere; }
@media screen {
  .docs-main :not(pre) > code {
    display:inline-block; vertical-align:bottom; max-inline-size:100%;
    white-space:pre; overflow-x:auto; overscroll-behavior-inline:contain;
  }
  .docs-main code:focus-visible { outline-offset:-2px; }
}
@media (max-width:720px) {
  .docs-main .responsive-table td { min-inline-size:0; inline-size:100%; }
  .docs-main .responsive-table td:not(:first-child):not(:empty)::before { display:block; }
}
.docs-content :not(pre) > code { background: var(--bg-subtle); padding-inline: 0.18em; border-radius: 0.2rem; }
.docs-main .pager a { display: inline-flex; align-items: center; min-block-size: var(--control); }
.docs-main .pager a:only-child { margin-inline-start: 0; }
.docs-meta { margin-block-start: 0.75rem; color: var(--text-muted); font-size: var(--font-sm); }
.code-block { min-width: 0; margin-block: 0.9rem; }
.code-toolbar {
  display: flex;
  justify-content: flex-end;
  padding: 0.4rem 0.4rem 0;
  border-radius: var(--radius-lg) var(--radius-lg) 0 0;
  background: var(--bg-subtle);
}
.code-block pre { margin: 0; border-radius: 0 0 var(--radius-lg) var(--radius-lg); }
.code-copy { padding: 0.3rem 0.5rem; font-size: 0.83rem; }

@media(max-width:820px) { .docs-layout { grid-template-columns: minmax(0, 1fr); } .docs-sidebar { position: static; max-height:none; overflow:visible; } }
.menu .docs-sidebar { margin:0; padding:var(--space-2); position:static; max-height:none; overflow:visible; }
.menu .docs-menu summary { cursor:pointer; min-height:var(--control); }
@media(max-height:30rem) { .docs-sidebar {position:static; max-height:none;} }
.api-docs .intro { margin-block-start:0.5rem; }
.api-docs td { vertical-align:top; }
.api-docs .docs-content { max-inline-size:52rem; }
#api-operations details { margin-block:0; }
#api-operations details p { margin-block-end:0.75rem; }
#api-operations summary { font-weight:600; }
#api-operations table { margin-block-end:1.25rem; }
#api-operations td:nth-child(2) > span { display:inline-block; max-inline-size:100%; vertical-align:top; white-space:pre; overflow-x:auto; }
#api-operations :is(th,td) { overflow-wrap:anywhere; }
#api-permissions :is(td,tr) { border:0; }
@media(min-width:721px) {
 .api-docs table { table-layout:fixed; }
 #api-operations th:nth-child(2) { width:24%; }
 #api-operations table:has(th:nth-child(6)) th:nth-child(3) { width:22%; }
 #api-operations table:has(th:nth-child(6)) th:nth-child(4) { width:14%; }
 #api-operations th:nth-child(3) { width:27%; }
 #api-operations th:last-child { width:12%; }
}
@media(max-width:720px) {
 #api-operations td:empty { display:none; }
 :is(.docs-content,#api-permissions,#api-operations) .responsive-table td { flex-basis:100%; }
}
@media print {
 #api-operations td:nth-child(2) > span { white-space:pre-wrap; overflow:visible; }
 body:has(.api-docs) :is(.top,.side-nav,.filter,.code-toolbar,.skip-link) { display:none; }
 .admin:has(.api-docs) { display:block; }
 .admin .api-docs { padding:0; }
 .api-docs .docs-content pre { white-space:pre-wrap; overflow:visible; }
 .api-docs .docs-content pre code { overflow-wrap:anywhere; }
 .api-docs :is(tr,pre) { break-inside:avoid; }
 .api-docs :is(h2,h3,summary) { break-after:avoid; }
 .api-docs details::details-content { content-visibility:visible; }
}
`;
