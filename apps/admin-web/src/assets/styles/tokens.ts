const dark = `
  --bg: #0f0f0f; --bg-subtle: #080808; --bg-strong: #262626;
  --text: #f5f5f5; --text-muted: #a1a1a1; --line: #2b2b2b; --line-control: #737373;
  --action: #045ede; --action-hover: #034fbf; --focus: #579aff;
  --success: #7cc79a; --success-soft: #142219; --warning: #e2b65f; --warning-soft: #262014;
  --danger: #f3a199; --danger-soft: #2b1919; --on-danger: #35100d;
  --code-command: #d2b4f5; --code-brace: #d4d4d4; --code-math: #e6a3c8; --code-comment: #a1a1a1;
`;
export const tokens = `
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
@media (prefers-color-scheme: dark) { :root:where(:not([data-theme="light"])) {${dark}} }
:root[data-theme="dark"] { color-scheme: dark;${dark}}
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
`;
