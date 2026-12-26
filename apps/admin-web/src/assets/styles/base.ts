export const base = `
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
pre { overflow:auto; padding:var(--space-3); border-radius:var(--radius); background:var(--bg-subtle); }
.job-technical code { white-space: pre-wrap; display:block; }
.touch { display: none; }
@media (hover: none), (max-width: 720px) { .touch { display: inline; } .mouse { display: none; } }
main p a:not(.btn,.button,.item),main td a:not(.button,.btn),main li a:not(.btn,.button) {display:inline-block; min-block-size:1.5rem;line-height:1.5rem;}
@media(any-pointer:coarse),(max-width:720px){
 main :is(td,li,p,dd) a:not(.button,.btn) {min-block-size:var(--control); padding-block:.625rem;}
 td > input[type=checkbox]{width:var(--control);height:var(--control);}
}
`;
