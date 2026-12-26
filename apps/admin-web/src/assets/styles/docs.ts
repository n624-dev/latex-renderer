export const docs = `
.docs-layout {
  display: grid;
  grid-template-columns: minmax(195px, 235px) minmax(0, 1fr);
  gap: clamp(1.25rem, 3vw, 3rem);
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
.docs-search label { display: block; margin-bottom: 0.4rem; font-weight: 600; }
.docs-search input::placeholder { color: var(--text-muted); opacity: 1; }
.docs-search-status { margin: 0; color: var(--text-muted); font-size: var(--font-sm); }
.docs-search-status:not(:empty) { margin-top: 0.45rem; }
.docs-search-results:not(:empty) {
  margin-top: 0.45rem;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 0.5rem;
  padding: 0.5rem 0.7rem;
  font-size: var(--font-sm);
}
.docs-search-results ul { margin: 0; padding-left: 1.2rem; }
.docs-search-results li + li { margin-top: 0.4rem; }
.docs-nav { display: grid; gap: 0.9rem; padding: 0.4rem 0.6rem 0.7rem; }
.docs-nav-group { display: grid; gap: 0.2rem; padding: 0; margin: 0; border: 0; background: transparent; }
.docs-nav-group h2 { margin: 0 0.5rem 0.2rem; color: var(--text-muted); font-size: var(--font-xs); }
.docs-nav-group a {
  display: flex;
  align-items: center;
  min-height: var(--control);
  padding: 0.3rem 0.5rem;
  border-radius: 0.4rem;
  text-decoration: none;
  font-size: var(--font-sm);
}
.docs-nav-group a[aria-current="page"] { font-weight: 600; background: var(--accent-soft); }
.docs-nav-group a:hover { text-decoration: underline; }
.docs-nav-group a:focus-visible { outline-offset: -3px; }
.docs-menu { margin: 0; background: var(--bg); }
.docs-main { min-width: 0; max-width: 46rem; }
.docs-hero { padding-bottom: 1rem; border-bottom: 1px solid var(--line); margin-bottom: 1.4rem; }
.docs-hero h1 { margin: 0;  text-wrap: wrap; }
.docs-hero p { margin: 0.5rem 0 0; color: var(--text-muted); }
.docs-content { line-height: 1.72; }
.docs-content > :first-child { margin-top: 0; }
.docs-content h2, .docs-content h3 { text-wrap: wrap; scroll-margin-top: 0.45rem; }
.docs-content h2 { margin: 2rem 0 0.75rem; font-size: var(--font-lg); }
.docs-content h3 { margin: 1.55rem 0 0.6rem; font-size: var(--font-md); }
.docs-content :is(ol, ul) { padding-inline-start: 1.5rem; }
.docs-content li + li { margin-top: 0.45rem; }
.docs-content li > p { margin-block: 0.5rem; }
.heading-permalink { margin-left: 0.45rem; color:var(--accent); font-size:var(--font-sm); }
.heading-permalink:hover { text-decoration: underline; }
.notice.note { border-left-color: var(--accent); }
.docs-toc { background: var(--bg); margin: 0 0 1.5rem; }
.docs-toc nav { display: grid; gap: 0.45rem; padding: 0 0.9rem 0.85rem; }
.docs-toc .toc-depth-3 { padding-inline-start:1rem; font-size: 0.93rem; }
.docs-content .docs-details { background: var(--bg); padding-inline: 0.85rem; }
.docs-content .docs-details > summary { margin-inline: -0.85rem; }
.docs-content th { white-space: normal; }
.docs-content :is(th, td) { min-width: 6.5rem; }
.docs-content :is(pre, .table-wrap) { overscroll-behavior-inline: contain; }
.docs-content :is(pre, .table-wrap):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.docs-content pre { font-size: 0.9rem; line-height: 1.6; tab-size: 2; }
.docs-content pre code { overflow-wrap: normal; }
.docs-content :not(pre) > code { background: var(--bg-subtle); padding-inline: 0.18em; border-radius: 0.2rem; }
.docs-pager {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
  margin-top: 2rem;
}
.docs-pager a { min-block-size:var(--control); }
.docs-pager a:hover { text-decoration: underline; }
.docs-pager a[rel="next"] { text-align: end; }
.docs-pager small { display: block; color: var(--text-muted); }
.docs-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem 1.25rem;
  border-top: 1px solid var(--line);
  margin-top: 1.4rem;
  padding: 0.9rem 0 0;
  color: var(--text-muted);
  font-size: 0.88rem;
}
.docs-meta p { margin: 0; }
.code-block { min-width: 0; margin-block: 0.9rem; }
.code-toolbar {
  display: flex;
  justify-content: flex-end;
  padding-inline: 0.4rem;
  border: 1px solid var(--line);
  border-bottom: 0;
  border-radius: 0.75rem 0.75rem 0 0;
  background: var(--bg);
}
.code-block pre { margin: 0; border-radius: 0 0 0.75rem 0.75rem; }
.code-copy { padding: 0.3rem 0.5rem; font-size: 0.83rem; }

@media(max-width:820px) { .docs-layout { grid-template-columns:minmax(0,1fr); } .docs-sidebar { position:static; max-height:none; overflow:visible; } }
.menu .docs-sidebar { margin:0; padding:var(--space-2); position:static; max-height:none; overflow:visible; }
.menu .docs-menu summary { color:var(--accent); cursor:pointer; min-height:var(--control); }
@media(max-height:30rem) { .docs-sidebar {position:static; max-height:none;} }
`;
