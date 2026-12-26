export const fields = `
/* Fields */
.field { display: grid; gap: 0.25rem; min-inline-size: 0; }
.field > span, .field > label { font-size: var(--font-sm); font-weight: 600; }
.field > small { color: var(--text-muted); font-size: var(--font-sm); }
:where(.input, select, textarea, input:not([type=checkbox],[type=radio])) { inline-size: 100%; min-block-size: var(--control); padding: 0.25rem 0.625rem; border: var(--border-control); border-radius: var(--radius); background: var(--bg); color: var(--text); font: inherit; }
select { appearance: none; padding-inline-end: 1.875rem; background: var(--bg) url("/assets/icons/chevron.svg") no-repeat right 0.5rem center / 1.125rem; text-overflow: ellipsis; }
:is(input, textarea)::placeholder { color: var(--text-muted); opacity: 1; }
.check { display: flex; gap: 0.625rem; align-items: flex-start; min-block-size: 1.75rem; padding-block: 0.125rem; cursor: pointer; }
.check input { inline-size: 1.0625rem; block-size: 1.0625rem; margin: 0.25rem 0 0; flex: none; accent-color: var(--accent); }
@media (any-pointer: coarse), (max-width: 720px) { .input { font-size: 1rem; } .check { min-block-size: 2.75rem; align-items: center; } .check input { margin: 0; } }


label { display:grid; gap:var(--space-1); font-size:var(--font-sm); }
label :is(select,textarea,input) { font-size:var(--font-md); }
:where(main) :is(input,select,textarea) { min-inline-size:0; max-inline-size:28rem; }
input:disabled, select:disabled, textarea:disabled { background:var(--bg-subtle); color:var(--text-muted); border-style:dashed; cursor:not-allowed; }
input[type=file]::file-selector-button { font: inherit; min-height:var(--control); margin-inline-end:var(--space-2); padding:var(--space-1) var(--space-3); border:var(--border-control); border-radius:var(--radius); background:var(--bg); color:var(--text); cursor:pointer; }
input:is([type=checkbox],[type=radio]) { inline-size:1.125rem; block-size:1.125rem; flex:none; margin:0; accent-color:var(--accent); }
label:has(> input:is([type=checkbox],[type=radio])) { display:flex; align-items:center; gap:var(--space-2); min-height:var(--control); cursor:pointer; }
.check > span { min-width:0; overflow-wrap:anywhere; }
.check > span > small { display:block; color:var(--text-muted); }
textarea { min-height:7rem; resize:vertical; }
fieldset { border:0; margin:0; padding:0; }
legend { font-weight:600; }
.inline-form, .filter-bar { display:flex; flex-wrap:wrap; align-items:end; gap:var(--space-2); }
:is(.inline-form, .filter-bar) > :is(input,select,label) { flex:1 1 14rem; max-inline-size:28rem; }
.form-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr)); gap:var(--space-4); align-items:end; }
.form-grid .wide { grid-column:1/-1; }
.png-size fieldset { display:flex; flex-wrap:wrap; align-items:end; gap:var(--space-2); margin-block-start:var(--space-3); }
.png-size fieldset > label { flex:1 1 12rem; }
@media (forced-colors:active) { select { appearance:auto; background-image:none; } }
`;
