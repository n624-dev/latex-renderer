import { chevronBackground } from "./symbols.js";

export const fields = `
/* Fields */
/* The input keeps its own end space for a password manager. */
.secret-field { display:grid; grid-template-columns:minmax(0,1fr) auto; min-inline-size:0; max-inline-size:28rem; border:var(--border-control); border-radius:var(--radius); background:var(--bg); }
.secret-field > :is(input,textarea) { min-inline-size:0; border:0; }
.secret-field > input { padding-inline-end:2rem; }
.secret-field > input::-ms-reveal { display:none; }
.secret-field > button.icon { min-inline-size:max(44px,var(--control)); min-block-size:max(44px,var(--control)); align-self:center; }
.secret-field > :focus-visible { outline:var(--focus-ring); outline-offset:-2px; }

.field { display: grid; gap: 0.25rem; min-inline-size: 0; }
.field > span, .field > label { font-size: var(--font-sm); font-weight: 500; }
.field > small { color: var(--text-muted); font-size: var(--font-sm); }
:where(select, textarea, input:not([type=checkbox],[type=radio])) { inline-size: 100%; min-block-size: var(--control); padding: 0.25rem 0.625rem; border: var(--border-control); border-radius: var(--radius); background: var(--bg); color: var(--text); font: 400 var(--font-md)/1.5 var(--font-ui); }
select { appearance: none; padding-inline-end: 1.875rem; background: var(--bg) ${chevronBackground} no-repeat right 0.5rem center / 1.125rem; text-overflow: ellipsis; }
:is(input, textarea)::placeholder { color: var(--text-muted); opacity: 1; }
.check { display: flex; gap: 0.625rem; align-items: flex-start; min-block-size: 1.75rem; padding-block: 0.125rem; cursor: pointer; }
.check input { inline-size: 1.0625rem; block-size: 1.0625rem; margin: 0.25rem 0 0; flex: none; }
@media (any-pointer: coarse), (max-width: 720px) { :is(input,select,textarea).input { font-size: 1rem; } .check { min-block-size: 2.75rem; } }


label { display:grid; gap:var(--space-1); font-size:var(--font-sm); }
label :is(select,textarea,input) { font-size:var(--font-md); }
:where(main) :is(input,select,textarea) { min-inline-size:0; max-inline-size:28rem; }
input:disabled, select:disabled, textarea:disabled { background:var(--bg-subtle); color:var(--text-muted); border-style:dashed; cursor:not-allowed; }
input[type=file]::file-selector-button { font: inherit; font-weight:500; box-shadow:var(--shadow-control); min-height:var(--control); margin-inline-end:var(--space-2); padding:var(--space-1) var(--space-3); border:var(--border-control); border-radius:var(--radius); background:var(--bg); color:var(--text); cursor:pointer; }
input:is([type=checkbox],[type=radio]) { inline-size:1.125rem; block-size:1.125rem; flex:none; margin:0; }
label:has(> input:is([type=checkbox],[type=radio])) { display:flex; align-items:center; gap:var(--space-2); min-height:var(--control); cursor:pointer; }
label.check:has(> input:not([aria-label])) { align-items:flex-start; min-inline-size:0; }
label.check > input:is([type=checkbox],[type=radio]):not([aria-label]) { font:inherit; margin-block-start:max(0px, (1lh - 1.125rem) / 2); }
#app-render-fonts .font-options { grid-template-columns:auto minmax(0,1fr); }
#app-render-fonts .font-options > label > :not(input) { grid-column:2; text-align:start; }
.font-options { display:grid; grid-template-columns:auto minmax(0,2fr) repeat(2,minmax(0,1fr)) fit-content(25%); gap:.5rem; }
.font-options > label.check { display:grid; min-inline-size:0; grid-column:1/-1; grid-template-columns:subgrid; align-items:start; }
.font-options > label > small { min-inline-size:0; text-align:end; font-variant-numeric:tabular-nums; }
@media(max-width:720px) {
  .font-options { grid-template-columns:auto minmax(0,1fr); }
  .font-options > label > :not(input) { grid-column:2; text-align:start; }
}
.check > span { min-width:0; overflow-wrap:anywhere; }
.check > span > small { display:block; color:var(--text-muted); }
textarea { min-height:7rem; resize:vertical; }
fieldset { border:0; margin:0; padding:0; }
legend { font-weight:500; }
.inline-form, .filter-bar { display:flex; flex-wrap:wrap; align-items:end; gap:var(--space-2); }
:is(.inline-form, .filter-bar) > :is(input,select,label) { flex:1 1 14rem; max-inline-size:28rem; }
.pdf-comparison .inline-form > label, .pdf-comparison select { max-inline-size:100%; }
.output-retention [data-selected] { overflow-wrap:anywhere; }
@media (max-width:720px) {
  .pdf-comparison .inline-form > label { flex-basis:100%; }
  .pdf-comparison .details { grid-template-columns:fit-content(55%) minmax(0,1fr); column-gap:.75rem; }
  .output-retention .inline-form > label:has(select) { flex-basis:100%; max-inline-size:100%; }
  .output-retention select { max-inline-size:100%; }
  .output-retention [data-policy] .kv { grid-template-columns:minmax(0,1fr); row-gap:0; }
  .output-retention .kv dd + dt { margin-block-start:.5rem; }
}
.pdf-comparison [data-selected], #app-environment-results { overflow-wrap:anywhere; }
.form-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr)); gap:var(--space-4); align-items:end; }
.form-grid .wide { grid-column:1/-1; }
.png-size fieldset { display:flex; flex-wrap:wrap; align-items:end; gap:var(--space-2); margin-block-start:var(--space-3); }
.png-size fieldset > label { flex:1 1 12rem; }
@media (forced-colors:active) { select { appearance:auto; background-image:none; } }
`;
