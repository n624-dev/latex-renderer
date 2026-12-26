const dark = `--bg: #16181b; --bg-subtle: #1d2024; --bg-strong: #2b2f35; --text: #e7e9ec; --text-muted: #a8afb8; --line: #33383e; --line-control: #7a828d; --accent: #8dbbe8; --accent-hover: #a9ccef; --on-accent: #0f2336; --accent-soft: #1d2c3b; --success: #7cc79a; --danger: #f3a199; --danger-soft: #352120; --on-danger: #35100d; --warning: #e2b65f; --code-command: #8dbbe8; --code-brace: #c4aee8; --code-math: #e6a3c8; --code-comment: #a0a8b2; --canvas: #0f1113; --shadow-overlay: 0 8px 28px rgb(0 0 0 / 0.5);`;
export const tokens = `
:root {
  color-scheme: light dark;
  --paper: #fff; --bg: #ffffff; --bg-subtle: #f6f7f8; --bg-strong: #e9ebee; --text: #1b1f24; --text-muted: #59616b; --line: #dfe2e6; --line-control: #858d97; --accent: #1f5f99; --accent-hover: #184c7b; --on-accent: #ffffff; --accent-soft: #e9f1f8; --success: #1d6f43; --danger: #b3261e; --danger-soft: #fdf1f0; --on-danger: #ffffff; --warning: #855600; --code-command: #1a5f8f; --code-brace: #6b4a9e; --code-math: #8a3d6b; --code-comment: #626b75; --canvas: #eceef0;
  --space-1: 0.25rem; --space-2: 0.5rem; --space-3: 0.75rem; --space-4: 1rem; --space-5: 1.5rem; --space-6: 2rem; --space-7: 3rem;
  --font-xs: 0.75rem; --font-sm: 0.875rem; --font-md: 1rem; --font-lg: 1.125rem; --font-xl: 1.5rem; --font-figure: 2rem;
  --radius: 0.375rem; --radius-lg: 0.625rem;
  --border: 1px solid var(--line); --border-control: 1px solid var(--line-control);
  --shadow-overlay: 0 8px 28px rgb(0 0 0 / 0.16);
  --focus-ring: 2px solid var(--accent); --focus-offset: 2px;
  --control: 2.25rem; --header: 3.5rem; --shell: 72rem; --wide: 105.5rem; --gutter: 1.25rem;
  --font-ui: "Inter Variable", Inter, "Inter Web", var(--regional-ui-font, ui-sans-serif), system-ui, sans-serif;
  --font-code: ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", var(--regional-ui-font, monospace), monospace;
}
:root:lang(ja) { --regional-ui-font: "Noto Sans JP", "Noto Sans CJK JP", "Noto Sans JP Web"; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${dark} } }
:root[data-theme="dark"] { color-scheme: dark; ${dark} }
:root[data-theme="light"] { color-scheme: light; }
/* Touch devices and narrow screens keep 44px targets. */
@media (any-pointer: coarse), (max-width: 720px) { :root { --control: 2.75rem; --header: 3.25rem; } }
@media (max-width: 720px) { :root { --gutter: 1rem; } }
:root:lang(zh-CN) { --regional-ui-font: "Noto Sans SC", "Noto Sans CJK SC", "Noto Sans SC Web"; }
:root:lang(ko) { --regional-ui-font: "Noto Sans KR", "Noto Sans CJK KR", "Noto Sans KR Web"; }
`;
