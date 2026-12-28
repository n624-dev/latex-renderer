export const login = `
/* Login */
.auth { display: grid; grid-template-columns: minmax(0, 1fr); justify-items: center; padding: clamp(2rem, 14vh, 8rem) 1.25rem 4rem; }
.auth > div { inline-size: 100%; max-inline-size: 22rem; }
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
.top.full .consent-account { gap: var(--space-2); font-size: var(--font-sm); overflow-wrap: anywhere; text-align: end; padding-block: var(--space-2); }
@media (max-width: 720px) {
  .top.full:has(> .consent-account) { padding-inline: 1.25rem; }
  .consent-account bdi { min-inline-size: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
}
.auth #login-methods { display:grid; gap:.5rem; margin-block-start: 0; }
.top.full:has(+ .auth) .menu > summary > .only-phone { display: none; }
.top.full:has(+ .auth) .menu > summary > .not-phone { display: inline-flex; white-space: normal; }
`;
