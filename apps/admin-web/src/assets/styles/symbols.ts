import { icon, type IconMeaning } from "../icons.js";

// CSS masks let dynamically created controls inherit text and forced colors.
export function mask(meaning: IconMeaning) {
  return `url("data:image/svg+xml,${encodeURIComponent(icon(meaning))}")`;
}
export const chevronBackground = mask("expand").replace(
  "currentColor",
  encodeURIComponent("#808080"),
);

const meanings = [
  "success",
  "failure",
  "warning",
  "partial",
  "info",
  "processing",
  "waiting",
  "stopped",
  "more",
  "copy",
  "eye",
  "eyeOff",
  "add",
  "close",
  "back",
  "next",
  "expand",
  "disclose",
] as const;
export const symbols = `
:root { --disclose:${mask("disclose")}; }
[data-icon]::before { content:""; display:inline-block; flex:none; width:1.125rem; height:1.125rem; background:currentColor; mask:var(--symbol) center / contain no-repeat; vertical-align:-.2em; }
:where(.state)[data-icon]::before { margin-block-start:calc((1lh - 1.125rem)/2); color:var(--text-muted); }
${meanings.map((key) => `[data-icon="${key}"] { --symbol:${mask(key)}; }`).join("\n")}
@media(prefers-reduced-motion:no-preference){ [data-icon="processing"]::before { animation:turn 1s linear infinite; } }
main:has(.livebar.stale:not([hidden])) [data-icon="processing"]::before { animation-play-state:paused; }
[data-icon="success"]::before { color:var(--success); }
[data-icon="failure"]::before { color:var(--danger); }
[data-icon="partial"]::before,[data-icon="warning"]::before { color:var(--warning); }
.notice[data-icon] {display:flex; color:var(--text);}
:is(.notice,.warnline)[data-icon]::before {margin-block-start:calc((1lh - 1.125rem)/2);}
@media(forced-colors:active){ [data-icon]::before, main summary::before {forced-color-adjust:none; background:CanvasText;} }
`;
