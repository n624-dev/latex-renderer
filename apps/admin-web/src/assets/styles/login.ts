export const login = `
/* Login */
.auth { display: grid; grid-template-columns: minmax(0, 1fr); justify-items: center; padding: clamp(2rem, 14vh, 8rem) 1.25rem 4rem; }
.auth > div { min-inline-size:0; grid-template-columns:minmax(0,1fr); inline-size: 100%; max-inline-size: 22rem; }
.auth > .stack:has(.consent-server) { max-inline-size:28rem; font-size:var(--font-sm); }
.auth:has(.consent-server) { padding-block-start:clamp(2rem,9vh,6rem); }
.auth:has(.consent-server) h1 { margin-block-end:var(--space-1); }
.auth .consent-server { display:flex; flex-wrap:wrap; gap:var(--space-1) var(--space-3); }
.auth .permissions { display:grid; grid-template-columns:minmax(0,1fr); gap:var(--space-2); padding:0; }
.auth .permission-choice input { align-self:flex-start; margin-block-start:0.125rem; min-block-size:0; }
.auth .permission-choice small { font-weight:400; }
.auth .notice { margin-block-end: 1.25rem; }
.auth .links { display: flex; flex-wrap: wrap; margin-block-start: 1.5rem; margin-inline: -0.6875rem; font-size: var(--font-sm); }
.auth .links a { display: inline-flex; align-items: center; padding-inline: 0.6875rem; min-block-size: var(--control); }
.auth h1 { margin-block-end: 1.5rem; }
.auth form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; }
.auth button { inline-size: 100%; min-block-size: 2.75rem; }
.auth input { min-block-size: 2.75rem; font-size: 1rem; }
.or { display: flex; align-items: center; gap: 0.75rem; margin-block: 1.25rem; color: var(--text-muted); font-size: var(--font-sm); }
#login-methods .or::before, #login-methods .or::after { content: ""; flex: 1; border-block-start: var(--border); }
.top.full .consent-account { max-inline-size:50%; min-inline-size:0; gap: var(--space-2); font-size: var(--font-sm); overflow-wrap: anywhere; text-align: end; padding-block: var(--space-2); }
@media (max-width: 720px) {
  .top.full:has(> .consent-account) { padding-inline: 1.25rem; }
  /* The account already reserves its own width. */
  .top.full:has(> .consent-account) .brand:has(bdi) { max-inline-size:100%; }
  .consent-account bdi { min-inline-size:0; white-space:normal; overflow-wrap:anywhere; }
}
.auth #login-methods { display:grid; grid-template-columns:minmax(0,1fr); gap:.5rem; margin-block-start: 0; }
@media (max-width:480px) {
  .top.full:has(+ .auth) { gap:var(--space-2); }
  .top.full:has(+ .auth) .top-end { max-inline-size:55%; }
  .top.full:has(+ .auth) .brand:not(:has(bdi)) { white-space:normal; min-inline-size:0; flex-shrink:1; }
  .auth .links a { max-inline-size:100%; }
}
@media (max-width:360px) {
  .auth .links { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); }
  .auth nav.links a { justify-content:flex-start; }
}
`;
