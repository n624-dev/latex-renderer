export const buttons = `
/* Buttons */
:is(.btn, .button, button:where(:not(.item, .seg button))) { display: inline-flex; align-items: center; justify-content: center; gap: 0.375rem; min-block-size: var(--control); min-inline-size: var(--control); padding: 0.25rem 0.875rem; border: var(--border-control); border-radius: var(--radius); background: var(--bg); color: var(--text); font: 400 var(--font-sm)/1.35 var(--font-ui); text-align: center; text-decoration: none; cursor: pointer; }
:is(.btn, .button, button:where(:not(.item, .seg button))):hover { background: var(--bg-subtle); color: var(--text); }
:is(.btn, .button, button:where(:not(.item, .seg button))).primary { font-weight: 600; background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
:is(.btn, .button, button:where(:not(.item, .seg button))).primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost) { border-color: transparent; background: transparent; }
:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost):hover { background: var(--bg-strong); }

:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost):where(:not(.icon, .danger, :has(svg))) { color: var(--accent); }
:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost):where(:not(.icon, .danger, :has(svg))):hover { color: var(--accent-hover); }
:is(.btn, .button, button:where(:not(.item, .seg button))).danger { color: var(--danger); border-color: var(--danger); }
:is(.btn, .button, button:where(:not(.item, .seg button))).danger.solid { background: var(--danger); color: var(--on-danger); }
:is(.btn, .button, button:where(:not(.item, .seg button))).icon { padding: 0; inline-size: var(--control); }
:is(.btn, .button, button:where(:not(.item, .seg button))):disabled { color: var(--text-muted); border-style: dashed; border-color: var(--line-control); background: transparent; cursor: not-allowed; }
:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost):disabled { border-color: transparent; opacity: 0.55; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }


.actions-group { display:flex; flex-wrap:wrap; gap:var(--space-2); align-items:center; }
.actions > details:not(.menu) { flex:1 1 100%; }
`;
