// Offline copy of the web tokens and form components. See tests/neutral-web-theme.test.ts.
export const consentStyle = `
:root {
  color-scheme: light dark;
  --bg: #ffffff; --bg-subtle: #fafafa; --bg-strong: #f0f0f0;
  --text: #171717; --text-muted: #666666; --line: #e5e5e5; --line-control: #8a8a8a;
  --action: #056dff; --action-hover: #045ede; --focus: #056dff;
  --success: #1d6f43; --success-soft: #f3faf5; --warning: #855600; --warning-soft: #fffaef;
  --danger: #b3261e; --danger-soft: #fdf1f0; --on-danger: #ffffff;
  --code-command: #624197; --code-brace: #393939; --code-math: #8a3d6b; --code-comment: #666666;
  --paper: #fff; --canvas: var(--bg-strong);
  --link: var(--text); --selected: var(--bg-strong); --on-action: #ffffff;
  --progress: #056dff; --action-edge: #056dff;
  --space-1: 0.25rem; --space-2: 0.5rem; --space-3: 0.75rem; --space-4: 1rem; --space-5: 1.5rem; --space-6: 2rem; --space-7: 3rem;
  --font-xs: 0.75rem; --font-sm: 0.875rem; --font-md: 1rem; --font-lg: 1.125rem; --font-xl: 1.5rem; --font-figure: 2rem;
  --radius: 0.5rem; --radius-lg: 0.75rem;
  --border: 1px solid var(--line); --border-control: 1px solid var(--line-control);
  --shadow-control: 0 1px 2px rgb(0 0 0 / 0.06);
  --shadow-overlay: 0 2px 4px rgb(0 0 0 / 0.12);
  --focus-ring: 2px solid var(--focus); --focus-offset: 2px;
  --control: 2.25rem; --header: 3.5rem; --shell: 72rem; --wide: 105.5rem; --gutter: 1.25rem;
  --font-ui: "Inter Variable", Inter, "Inter Web", var(--regional-ui-font, ui-sans-serif), system-ui, sans-serif;
  --font-code: ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", var(--regional-ui-font, monospace), monospace;
}
:root:lang(ja) { --regional-ui-font: "Noto Sans JP", "Noto Sans CJK JP", "Noto Sans JP Web"; }
@media (prefers-color-scheme: dark) { :root:where(:not([data-theme="light"])) {
  --bg: #0f0f0f; --bg-subtle: #080808; --bg-strong: #262626;
  --text: #f5f5f5; --text-muted: #a1a1a1; --line: #2b2b2b; --line-control: #737373;
  --action: #045ede; --action-hover: #034fbf; --focus: #579aff;
  --success: #7cc79a; --success-soft: #142219; --warning: #e2b65f; --warning-soft: #262014;
  --danger: #f3a199; --danger-soft: #2b1919; --on-danger: #35100d;
  --code-command: #d2b4f5; --code-brace: #d4d4d4; --code-math: #e6a3c8; --code-comment: #a1a1a1;
} }
:root[data-theme="dark"] { color-scheme: dark;
  --bg: #0f0f0f; --bg-subtle: #080808; --bg-strong: #262626;
  --text: #f5f5f5; --text-muted: #a1a1a1; --line: #2b2b2b; --line-control: #737373;
  --action: #045ede; --action-hover: #034fbf; --focus: #579aff;
  --success: #7cc79a; --success-soft: #142219; --warning: #e2b65f; --warning-soft: #262014;
  --danger: #f3a199; --danger-soft: #2b1919; --on-danger: #35100d;
  --code-command: #d2b4f5; --code-brace: #d4d4d4; --code-math: #e6a3c8; --code-comment: #a1a1a1;
}
:root[data-theme="light"] { color-scheme: light; }
@media (prefers-contrast: more) {
  :root, :root[data-theme] {
    --text-muted: var(--text); --line: var(--text); --line-control: var(--text);
    --action-edge: var(--text); --focus-ring: 3px solid var(--text);
    --code-command: var(--text); --code-brace: var(--text); --code-comment: var(--text); --code-math: var(--text);
  }
}
@media (forced-colors: active) { :root, :root[data-theme] { --focus-ring: 2px solid Highlight; } }
/* Touch devices and narrow screens keep 44px targets. */
@media (any-pointer: coarse), (max-width: 720px) { :root { --control: 2.75rem; --header: 3.25rem; } }
@media (max-width: 720px) { :root { --gutter: 1rem; } }
:root:lang(zh-CN) { --regional-ui-font: "Noto Sans SC", "Noto Sans CJK SC", "Noto Sans SC Web"; }
:root:lang(ko) { --regional-ui-font: "Noto Sans KR", "Noto Sans CJK KR", "Noto Sans KR Web"; }


*, *::before, *::after { box-sizing: border-box; }
html { background: var(--bg); color: var(--text); font-family: var(--font-ui); -webkit-text-size-adjust: 100%; scroll-padding-block: calc(var(--header) + 1rem) 1rem; }
body { background: var(--bg); margin: 0; min-block-size: 100svh; font: 400 var(--font-md)/1.6 var(--font-ui); overflow-wrap: anywhere; }
[hidden] { display: none !important; }
h1, h2, h3, p, dl, dd, ul, ol, pre, figure { margin: 0; }
ul[class], ol[class] { padding: 0; list-style: none; }
h1 { font-size: var(--font-xl); font-weight: 600; line-height: 1.35; }
h2 { font-size: var(--font-lg); font-weight: 600; line-height: 1.4; }
h3 { font-size: var(--font-md); font-weight: 600; }
a { color: var(--link); text-decoration-line: underline; text-underline-offset: 0.2em; text-decoration-thickness: 1px; }
a:hover { text-decoration-thickness: 2px; }
code, pre, .mono { font-family: var(--font-code); font-size: var(--font-sm); }
strong, b { font-weight: 500; }
h4, h5, h6 { font-weight: 600; }
input { accent-color: var(--text); }
progress { accent-color: var(--progress); }
@media (forced-colors: active) { input, progress { accent-color: auto; } }
small { font-size: var(--font-sm); }
@media (forced-colors: active), (prefers-contrast: more) {
  :where(a[aria-current],button[aria-current],button[aria-pressed=true],tr:has(input:checked)):not(:focus-visible) { outline: 1px solid currentColor; outline-offset: -2px; }
}
/* Lucide icons. The line is 1.5px wide at every size. */
svg.i { inline-size: 1.125rem; block-size: 1.125rem; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
svg.i * { vector-effect: non-scaling-stroke; }
@media (prefers-reduced-motion: no-preference) { .lucide-loader-circle { animation: turn 1s linear infinite; } }
@keyframes turn { to { transform: rotate(1turn); } }
:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); border-radius: var(--radius); }
.muted { color: var(--text-muted); }
.small { font-size: var(--font-sm); }
.nowrap { white-space: nowrap; }
.num { font-variant-numeric: tabular-nums; }
.sr { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.skip-link { position: absolute; z-index: 50; inset-block-start: 0.5rem; inset-inline-start: 0.75rem; padding: 0.5rem 0.875rem; background: var(--text); color: var(--bg); border-radius: var(--radius); transform: translateY(-200%); }
.skip-link:focus { transform: none; color: var(--bg); }


::selection { background: var(--text); color: var(--bg); }
main, section, article, fieldset, .card, .stack, .form-grid > *, .grid > *, label { min-inline-size:0; }
img, svg, video, button, .button, pre { max-inline-size:100%; }
time, td { font-variant-numeric: tabular-nums; }
.connection time { white-space:nowrap; }
pre { overflow:auto; padding:var(--space-3); border-radius:var(--radius); background:var(--bg-subtle); }
.job-technical code { white-space: pre-wrap; display:block; }
.touch { display: none; }
@media (hover: none), (max-width: 720px) { .touch { display: inline; } .mouse { display: none; } }
main :where(td, ul > li, dd) > a:only-child:where(:not(.btn,.button,.item)) { display:inline-flex; align-items:center; min-block-size:1.5rem; }
@media(any-pointer:coarse),(max-width:720px){
 main :where(td, ul > li, dd) > a:only-child:where(:not(.btn,.button,.item)) { min-block-size:var(--control); min-inline-size:var(--control); }
 td > input[type=checkbox]{width:var(--control);height:var(--control);}
}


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


.actions-group { display:flex; flex-wrap:wrap; gap:var(--space-2); align-items:center; }
.actions > details:not(.menu) { flex:1 1 100%; }


/* Fields */
.field { display: grid; gap: 0.25rem; min-inline-size: 0; }
.field > span, .field > label { font-size: var(--font-sm); font-weight: 500; }
.field > small { color: var(--text-muted); font-size: var(--font-sm); }
:where(.input, select, textarea, input:not([type=checkbox],[type=radio])) { inline-size: 100%; min-block-size: var(--control); padding: 0.25rem 0.625rem; border: var(--border-control); border-radius: var(--radius); background: var(--bg); color: var(--text); font: 400 var(--font-md)/1.5 var(--font-ui); }

:is(input, textarea)::placeholder { color: var(--text-muted); opacity: 1; }
.check { display: flex; gap: 0.625rem; align-items: flex-start; min-block-size: 1.75rem; padding-block: 0.125rem; cursor: pointer; }
.check input { inline-size: 1.0625rem; block-size: 1.0625rem; margin: 0.25rem 0 0; flex: none; }
@media (any-pointer: coarse), (max-width: 720px) { .input { font-size: 1rem; } .check { min-block-size: 2.75rem; align-items: center; } .check input { margin: 0; } }


label { display:grid; gap:var(--space-1); font-size:var(--font-sm); }
label :is(select,textarea,input) { font-size:var(--font-md); }
:where(main) :is(input,select,textarea) { min-inline-size:0; max-inline-size:28rem; }
input:disabled, select:disabled, textarea:disabled { background:var(--bg-subtle); color:var(--text-muted); border-style:dashed; cursor:not-allowed; }
input[type=file]::file-selector-button { font: inherit; font-weight:500; box-shadow:var(--shadow-control); min-height:var(--control); margin-inline-end:var(--space-2); padding:var(--space-1) var(--space-3); border:var(--border-control); border-radius:var(--radius); background:var(--bg); color:var(--text); cursor:pointer; }
input:is([type=checkbox],[type=radio]) { inline-size:1.125rem; block-size:1.125rem; flex:none; margin:0; }
label:has(> input:is([type=checkbox],[type=radio])) { display:flex; align-items:center; gap:var(--space-2); min-height:var(--control); cursor:pointer; }
.check > span { min-width:0; overflow-wrap:anywhere; }
.check > span > small { display:block; color:var(--text-muted); }
textarea { min-height:7rem; resize:vertical; }
fieldset { border:0; margin:0; padding:0; }
legend { font-weight:500; }
.inline-form, .filter-bar { display:flex; flex-wrap:wrap; align-items:end; gap:var(--space-2); }
:is(.inline-form, .filter-bar) > :is(input,select,label) { flex:1 1 14rem; max-inline-size:28rem; }
.form-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr)); gap:var(--space-4); align-items:end; }
.form-grid .wide { grid-column:1/-1; }
.png-size fieldset { display:flex; flex-wrap:wrap; align-items:end; gap:var(--space-2); margin-block-start:var(--space-3); }
.png-size fieldset > label { flex:1 1 12rem; }
@media (forced-colors:active) { select { appearance:auto; background-image:none; } }

header { display:flex; align-items:center; justify-content:space-between; gap:.5rem; min-block-size:var(--header); border-bottom:var(--border); padding-inline:var(--gutter); font-weight:600 }
header > span { display:flex; align-items:center; gap:var(--space-2); min-inline-size:0 }
header > span img { flex:none }
header bdi, form > *, dl > *, .permissions li { min-inline-size:0 }
h1,h2 { text-wrap:balance }
@media (max-width:720px) { h1 { font-size:1.375rem } }
main { width:min(100%,var(--shell)); margin:auto; padding:2rem var(--gutter) 5rem }
main > * + *, section > * + *, form > * + * { margin-block-start:1rem }
section { margin-block-start:2.25rem }
label { max-width:28rem; font-weight:500; margin-block-start:.75rem }
input,select,textarea { min-width:0; max-width:100%; font:400 1rem/1.5 var(--font-ui) }
label:has(input[type=checkbox]),label:has(input[type=radio]) { display:flex; align-items:center; gap:.5rem; min-height:var(--control); cursor:pointer }
summary { list-style:none; color:var(--text); min-block-size:var(--control); cursor:pointer; align-content:center }
summary::-webkit-details-marker { display:none }
summary::before { content:""; display:inline-block; width:.45rem; height:.45rem; border-block-start:2px solid; border-inline-end:2px solid; transform:rotate(45deg); margin-inline:.25rem .625rem; vertical-align:.125rem }
details[open] > summary::before {transform:rotate(135deg)}
summary:hover { text-decoration:underline }
small,dt { color:var(--text-muted) }
dl { display:grid; grid-template-columns:minmax(7rem,1fr) minmax(0,2fr); gap:.5rem 1rem }
@media(min-width:541px){html:lang(ja) dl { grid-template-columns:13em minmax(0,1fr) }}
@media(max-width:540px){dl { grid-template-columns:minmax(0,1fr); gap:.25rem } dd + dt { margin-top:.5rem }}

main { max-width:calc(28rem + 2 * var(--gutter)); padding-block-start:clamp(2rem,9vh,6rem) }
main:has(form + form) { max-width:var(--shell) }
main > form:has(#code) { max-inline-size:28rem }
form { display:flex; flex-wrap:wrap; align-items:center; gap:.75rem; justify-content:flex-end }
form > * { margin:0 }
form > :is(p,ul,dl,label,details,.field) { flex:1 1 100%; max-width:none; width:100% }
.gateway-brand { display:inline-flex; align-items:center; gap:var(--space-2) }
main:has(.connection-methods) { max-width:calc(48rem + 2 * var(--gutter)) }
form:has(.connection-methods) { justify-content:center; gap:var(--space-5); margin-block-start:var(--space-5) }
.connection-methods { width:100%; display:grid; grid-template-columns:minmax(0,1fr) 1px minmax(0,1fr); gap:var(--space-5) }
.connection-methods section { margin:0; display:flex; flex-direction:column; gap:var(--space-3) }
.connection-methods section > * { margin:0 }
.connection-methods button { flex:none; width:100% }
.connection-methods .or { border-inline-start:var(--border); font-size:0 }
@media(max-width:720px) {
  main:has(.connection-methods) { max-width:calc(28rem + 2 * var(--gutter)) }
  .connection-methods { grid-template-columns:minmax(0,1fr) }
  .connection-methods .or { display:flex; align-items:center; gap:.75rem; border:0; color:var(--text-muted); font-size:var(--font-sm) }
  .connection-methods .or::before, .connection-methods .or::after { content:""; flex:1; border-block-start:var(--border) }
}
form + form { border-top:var(--border); padding-top:1rem }
form button { flex:1 1 auto }
form:has(> button[value=approve]) { display:grid; grid-template-columns:minmax(0,1fr); gap:var(--space-2) }
form:has(> button[value=approve]) > :is(button,.btn) { width:100%; min-block-size:2.75rem }
main:has(button[value=approve]) { font-size:var(--font-sm) }
.field label { margin:0 }
.field input { max-width:100% }
form button.quiet { flex:0 1 auto }
[aria-invalid=true] { border-color:var(--danger) }
[role=alert] { color:var(--danger); font-size:var(--font-sm) }
details { border-top:var(--border); padding-block-start:var(--space-2) }
details > * + * { margin-block-start:var(--space-2) }
@media(min-width:541px) { dt:has(+ dd details) { padding-block-start:calc((var(--control) - 1lh) / 2) } }
dd details { border:0; padding:0 }
dd details small { display:block }
.code { white-space:nowrap; font:600 min(var(--font-figure), 10vw)/1.4 var(--font-code); letter-spacing:.06em; user-select:all; text-align:center; padding-block:var(--space-3); background:var(--bg-subtle); border:var(--border); border-radius:var(--radius) }
.code span { margin-inline-start:.45em }
.connection { border:var(--border); border-radius:var(--radius-lg); padding:var(--space-4); margin-block-start:var(--space-4) }
ul.permissions { display:grid; grid-template-columns:minmax(0,1fr); gap:var(--space-2); padding:0; }
.check.permission-choice input { align-self:flex-start; margin-block-start:0.125rem; min-block-size:0; }
.check.permission-choice small { font-weight:400; }
main > a, form > a { display:inline-flex; align-items:center; min-block-size:var(--control); min-inline-size:var(--control) }
button:is([value=approve],[value=status],[value=https],[value=claim],[value=confirm-reauthentication],[value=switch-https],[value=switch-confirm],[value=switch-status]) {
  background:var(--action); color:var(--on-action); border-color:var(--action-edge);
  &:hover { background:var(--action-hover); }
}
button:is([value=disconnect],[value=revoke],[value=forget]) { color:var(--danger); border-color:var(--danger) }
`;
