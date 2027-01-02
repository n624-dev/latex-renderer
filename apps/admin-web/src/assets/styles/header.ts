export const header = `
/* Header */
.top { position: sticky; inset-block-start: 0; z-index: 20; display: flex; align-items: center; gap: var(--space-5); min-block-size: var(--header); padding-inline: max(var(--gutter), 50% - var(--shell) / 2 + var(--gutter)); border-block-end: var(--border); background: var(--bg); }
.brand { display: inline-flex; align-items: center; min-block-size: var(--control); gap: 0.5rem; color: var(--text); font-weight: 600; text-decoration: none; white-space: nowrap; }
.brand:has(bdi) { min-inline-size:0; flex-shrink:1; padding-block:var(--space-1); }
.brand img, .brand-preview img { flex:none; }
.brand-preview bdi, .brand-reason { display:block; min-inline-size:0; overflow-wrap:anywhere; text-wrap:balance; }
.actions.brand-preview { margin-block:var(--space-3); flex-wrap:nowrap; }
.stack.brand-file { gap:0; grid-template-columns:minmax(0,1fr); }
.brand-file input { min-inline-size:0; }
#brand-icon-error:not(:empty) { margin-block-start:var(--space-2); padding:var(--space-2); background:var(--danger-soft); border:var(--border); border-radius:var(--radius); overflow-wrap:anywhere; }
.brand bdi { min-inline-size:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.top:has(.brand bdi) .top-end, .brand small { flex-shrink:0; }
#brand-name-error:empty { display:none; }
.top .brand:has(bdi) { max-inline-size:100%; }
@media(max-width:480px){ .top .brand:has(bdi){grid-template-columns:auto minmax(0,1fr); max-inline-size:calc(100% - 7rem); } }
.brand:hover { color: var(--text); }
.brand small { color: var(--text-muted); font-size: var(--font-sm); font-weight: 400; }
.tabs { display: flex; align-items: center; gap: 0.25rem; min-inline-size: 0; }
.tabs a { display: flex; align-items: center; min-block-size: var(--control); padding-inline: 0.625rem; border-radius: var(--radius); font-size: var(--font-sm); text-decoration: none; white-space: nowrap; }
.tabs a:hover, .group a:hover { background: var(--bg-strong); }
.tabs a[aria-current], .group a[aria-current] { background: var(--selected); color: var(--text); font-weight: 500; }
.top-end { display: flex; align-items: center; gap: 0.25rem; margin-inline-start: auto; }
.top.full, .admin { --admin-sidebar:14.5rem; --admin-gutter:2rem; }
.top.full { padding-inline: 1.25rem max(1.25rem, 100% - var(--admin-sidebar) - var(--wide) + 1.25rem); }
.top.solo-top { padding-inline: 1.25rem; }
.top .btn { min-block-size: var(--control); }
.tabs, .brand, .top-end > .btn { flex-shrink: 0; }
.top-end, .top-end > .menu, .top-end > .menu > summary { min-inline-size: 0; max-inline-size: 100%; }
.name { max-inline-size: 10rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Let the account and its neighbouring link take only the space they need. */
.top:has(.tabs):has([data-name]) { container:account-header / inline-size; }
.top-end > .btn + .menu > summary { justify-content:flex-end; }
@media (min-width:1101px) {
  /* Put the chevron, gap and button border in the admin page gutter. */
  .top.full:has(+ .admin) {
    padding-inline-end:calc(max(0px, 100% - var(--admin-sidebar) - var(--wide)) + var(--admin-gutter) - 1.125rem - var(--space-2) - 1px);
  }
  .top.full .top-end > .btn + .menu > summary { padding-inline-end:0; }
}
@media (min-width:1200px) {
  /* Long translated tabs can wrap at word boundaries before crowding the link. */
  #session-content > .top:has(.tabs) { gap:var(--space-3); }
  #session-content > .top .tabs { flex-shrink:1; min-inline-size:min-content; }
  #session-content > .top .tabs a { padding-inline:var(--space-2); white-space:normal; overflow-wrap:normal; text-wrap:balance; }
}
html:has(#session-content > .top, [data-admin-session]) { scrollbar-gutter: stable; }
.only-phone { display: none; }

/* Admin */
/* The API guide stays readable while the optional account lookup runs. */
html[data-guide-pending] [data-admin-session], html[data-guide-pending] [data-admin-session] + .admin > .side-nav { visibility: hidden; }
[data-admin-session=""] [data-session-logout] { display: none; }
.admin { display: grid; grid-template-columns: var(--admin-sidebar) minmax(0, 1fr); }
.side-nav { position: sticky; inset-block-start: var(--header); align-self: start; block-size: calc(100dvh - var(--header)); overflow: auto; padding: 1rem 0.625rem; border-inline-end: var(--border); background: var(--bg-subtle); }
/* A heading is a small label. A link is larger, starts with its icon and is set in from the heading. */
.group + .group { margin-block-start: 1.25rem; }
.group h2 { padding: 0 0.625rem 0.25rem; color: var(--text-muted); font-size: var(--font-xs); font-weight: 600; line-height: 1.35; }
.group a { display: flex; align-items: center; gap: 0.625rem; min-block-size: var(--control); padding: 0.1875rem 0.625rem; border-radius: var(--radius); color: var(--text); font-size: var(--font-sm); line-height: 1.35; text-decoration: none; }
.group a svg { color: var(--text-muted); }
.group a:hover svg { color: var(--text); }
.group a[aria-current] svg { color: inherit; }
.group a:has(> .menu-count) { gap: var(--space-1); }
.group a:has(> .menu-count) > svg { margin-inline-end: 0.375rem; }
.group .menu-count { flex: none; inline-size: 3ch; block-size: 1lh; font-weight: 500; text-align: start; white-space: nowrap; }
.side-nav .notification-link:lang(de) { container: notification / inline-size; padding-inline-end: var(--space-1); }
.side-nav .notification-link:lang(de) > svg { margin-inline-end: 0; }
.side-nav .notification-link:lang(de) .menu-count { font-size: var(--font-xs); }
/* A non-overlay sidebar scrollbar can take another digit or two of space. */
@container notification (max-width: 12rem) { .notification-link > span { font-size: var(--font-xs); } }
.admin .page { max-inline-size: var(--wide); margin-inline: 0; padding: 1.75rem var(--admin-gutter) 4rem; }
@media (max-width: 900px) {
  .top, .top.full { gap: 0.75rem; padding-inline: var(--gutter) 0.5rem; }
  .admin .page { padding: 1.25rem var(--gutter) 3rem; }
}
/* The admin tables need the full width below 1100px, so the sidebar moves into the menu button. */
@media (max-width: 1100px) {
  .admin { grid-template-columns: minmax(0, 1fr); }
  .side-nav, .top.full .not-phone { display: none; }
  .top.full .only-phone { display: block; }
  .menu .group h2 { padding-block-start: 0.75rem; }
  .menu .group a { min-block-size: 2.75rem; }
  .menu .group + .group { margin-block-start: 0.25rem; }
}
@media (max-width: 480px) { .brand { display: inline-grid; grid-template-columns: auto auto; gap: 0 0.5rem; align-content: center; line-height: 1.3; } .brand img { grid-row: 1 / span 2; } .brand:not(:has(small)) img { grid-row: 1; } .brand small { grid-column: 2; line-height: 1.2; } }
@media (max-width: 1199px) { .tabs { display: none; } .top:has(.tabs) .only-phone { display: block; } .top:has(.tabs) .not-phone { display: none; } }

.top-end .btn { white-space:nowrap; }
.top-end summary { padding-inline:var(--space-2); }
@media (max-width:480px) { .top-end summary { white-space:normal; padding-inline:var(--space-1); } }
@media (max-height:30rem) { .top, .side-nav { position:static; block-size:auto; } }
 .top-end .menu > summary > span:not(.only-phone, .not-phone), .top-end .menu > summary > .not-phone { display:inline-flex; align-items:center; gap:var(--space-2); min-inline-size:0; }
@media(max-width:1199px) { .top:has(.tabs) .menu > summary > .not-phone {display:none;} .top:has(.tabs) summary > .only-phone {display:inline-flex; align-items:center; gap:var(--space-2);} }
@media(max-width:1100px) { .top.full .menu > summary > .not-phone {display:none;} .top.full summary > .only-phone {display:inline-flex; align-items:center; gap:var(--space-2);} }
/* Page zoom can leave less space than the viewport breakpoint suggests. */
@container account-header (width < 64rem) {
  .top:has(.tabs) .tabs, .top:has(.tabs) .not-phone, .top:has(.tabs) .menu > summary > .not-phone { display:none; }
  .top:has(.tabs) .only-phone { display:block; }
  .top:has(.tabs) summary > .only-phone { display:inline-flex; align-items:center; gap:var(--space-2); }
}
main:has(#content h1) #admin-title > h1 { display:none; }
main:has(#content h1) #admin-title { justify-content:flex-end; }
`;
