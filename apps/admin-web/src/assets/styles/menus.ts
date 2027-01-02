import { chevronBackground } from "./symbols.js";

export const menus = `
/* Menus: overlays, so they never push the page down. */
.menu { position: relative; }
/* Closed details can retain layout boxes before the menu is measured on open. */
.top .menu:not([open]) > div, .top .langs:not([open]) > ul { display:none; }
.menu > summary { list-style: none; }
.menu > summary::-webkit-details-marker { display: none; }
.menu[open] > summary { background: var(--bg-strong); }
.menu > div { position: absolute; z-index: 30; inset-inline-end: 0; inset-block-start: calc(100% + 0.25rem); min-inline-size: 13rem; max-inline-size: calc(100vw - 2rem); max-block-size: calc(100dvh - 5rem); overflow: auto; padding: var(--space-1); border: var(--border); border-radius: var(--radius-lg); background: var(--bg); box-shadow: var(--shadow-overlay); text-align: start; }
/* A long menu fades out at the bottom and shows an arrow until its end is reached. */
.menu > .more-below { scroll-padding-block-end: 3rem; }
.menu > .more-below::after { content: ""; position: sticky; inset-block-end: -0.25rem; display: block; block-size: 3rem; margin: -3rem -0.25rem -0.25rem; pointer-events: none; background: ${chevronBackground} center calc(100% - 0.5rem) / 1.125rem no-repeat, linear-gradient(transparent, var(--bg) 60%); }
.menu:has(.seg) > div { min-inline-size: 16.5rem; }
.menu.start > div { inset-inline-end: auto; inset-inline-start: 0; }
.menu.up > div { inset-block: auto calc(100% + 0.25rem); }
.item { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; inline-size: 100%; min-block-size: var(--control); padding: 0.25rem 0.625rem; border: 0; border-radius: var(--radius); background: none; color: var(--text); font: 400 var(--font-sm)/1.4 var(--font-ui); text-align: start; text-decoration: none; cursor: pointer; }
.item:hover { background: var(--bg-strong); color: var(--text); }
.item:has(> svg) { justify-content: flex-start; gap: 0.625rem; }
.item > svg { color: var(--text-muted); }
.item[aria-current] > svg { color: inherit; }
.item[aria-current] { background: var(--selected); color: var(--text); font-weight: 500; text-decoration: underline; text-underline-offset: 0.2em; }
.menu hr { margin: 0.375rem 0.625rem; border: 0; border-block-start: var(--border); }
.menu-head { padding: 0.375rem 0.625rem; }
.menu-head strong { display: block; font-weight: 500; font-size: var(--font-sm); }
.menu-head span { color: var(--text-muted); font-size: var(--font-sm); }
.seg { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 2px; padding: 2px; border-radius: calc(var(--radius) + 2px); background: var(--bg-subtle); }
.seg button { min-block-size: var(--control); padding: 0.125rem 0.5rem; border: 1px solid transparent; border-radius: var(--radius); background: none; color: var(--text-muted); font: 400 var(--font-sm)/1.3 var(--font-ui); white-space: nowrap; cursor: pointer; }
/* Fit translated choices on every layout, including font and selection changes. */
.seg:has(> [data-theme-set]) { display:flex; flex-wrap:wrap; }
.seg > button[data-theme-set] { flex:1 0 auto; min-inline-size:0; max-inline-size:100%; white-space:normal; overflow-wrap:anywhere; }
.seg button[aria-pressed="true"] { background: var(--selected); color: var(--text); border-color: var(--line-control); font-weight: 500; }
.menu .seg { margin: 0.25rem 0.625rem 0.5rem; }
.menu .label { padding: 0.375rem 0.625rem 0; color: var(--text-muted); font-size: var(--font-sm); }
.langs > summary { list-style: none; }
.langs > summary::-webkit-details-marker { display: none; }
.langs ul { max-block-size: 14rem; overflow: auto; margin-block: 0.25rem; border-block: var(--border); }


.menu > div { inline-size:max-content; overscroll-behavior:contain; }
.menu:has(.seg) > div { inline-size:min(19rem,100vw - 2rem); min-inline-size:0; }
`;
