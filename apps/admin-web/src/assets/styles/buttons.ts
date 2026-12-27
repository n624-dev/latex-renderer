export const buttons = `
/* Buttons */
:is(.btn, .button, button:where(:not(.item, .seg button))) { display: inline-flex; align-items: center; justify-content: center; gap: 0.375rem; min-block-size: var(--control); min-inline-size: var(--control); padding: 0.25rem 0.875rem; border: var(--border-control); border-radius: var(--radius); background: var(--bg); color: var(--text); box-shadow: var(--shadow-control); font: 500 var(--font-sm)/1.35 var(--font-ui); text-align: center; text-decoration: none; cursor: pointer; }
:is(.btn, .button, button:where(:not(.item, .seg button))):hover { background: var(--bg-subtle); }
:is(.btn, .button, button:where(:not(.item, .seg button))).primary { background: var(--action); border-color: var(--action-edge); color: var(--on-action); }
:is(.btn, .button, button:where(:not(.item, .seg button))).primary:where(:hover) { background: var(--action-hover); }
:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost) { border-color: transparent; background: transparent; box-shadow: none; }
:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost):hover { background: var(--bg-strong); }

:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost):where(:not(.icon, [data-icon], :has(svg))) { text-decoration: underline; text-underline-offset: 0.2em; }
:is(.btn, .button, button).danger:where(:enabled, a) { color: var(--danger); }
dialog button.danger.solid:enabled { background: var(--danger); border-color: var(--danger); color: var(--on-danger); }
:is(.btn, .button, button:where(:not(.item, .seg button))).icon { padding: 0; inline-size: var(--control); }
:is(.btn, .button, button:where(:not(.item, .seg button))):disabled { color: var(--text-muted); border-style: dashed; border-color: var(--line-control); background: transparent; box-shadow: none; cursor: not-allowed; }
:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost):disabled { border-color: transparent; text-decoration: none; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }


.actions > #select-all, .ops li > .actions > .quiet:first-child, #render-selection + .quiet { margin-inline-start:-.875rem; }
.actions-group { display:flex; flex-wrap:wrap; gap:var(--space-2); align-items:center; }
.actions > details:not(.menu) { flex:1 1 100%; }
`;
