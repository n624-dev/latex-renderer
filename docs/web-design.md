# Web components

Public pages, guides, sign-in, the app, the editor and administration use `apps/admin-web/src/assets/styles.ts`. Edit the component that owns the layout. Define colours in `apps/admin-web/src/assets/styles/tokens.ts`. Keep the system theme and both explicit choices.

Setup and consent also run without the web assets. Mirror the tokens and relevant form rules in these files. The comparisons in `tests/neutral-web-theme.test.ts` cover all five stylesheets.

- `packages/setup-web/src/theme.ts`
- `deploy/scripts/server-setup-assets.mjs`
- `apps/public-mcp-gateway/src/consent-style.ts`
- `apps/remote-mcp/src/consent-style.ts`

## Colour and hierarchy

| Role | Light | Dark |
| --- | --- | --- |
| Page | `#ffffff` | `#0f0f0f` |
| Subtle surface | `#fafafa` | `#080808` |
| Strong surface and selection | `#f0f0f0` | `#262626` |
| Text and links | `#171717` | `#f5f5f5` |
| Muted text | `#666666` | `#a1a1a1` |
| Divider | `#e5e5e5` | `#2b2b2b` |
| Control outline | `#8a8a8a` | `#737373` |
| Main action | `#056dff` | `#045ede` |

Put the most important task first. Group related values in rows with spacing and thin dividers. Use 600 for headings, 500 for emphasis and 400 for body text. Keep tables at least 14 px and inputs at least 16 px. Document paper stays white in both themes. Check syntax colours on ordinary, active, matched and error lines.

- Underline links and use `--link`. Use buttons for actions. Give text-only quiet buttons an underline and icon-only buttons a translated accessible name.
- Give at most one action in a view the `primary` class. It uses `--action` with white text and darkens on hover. A modal has its own action. Keep repeated row and batch actions secondary. Reserve the remaining blue for `--progress` and `--focus`. The brighter dark-theme button edge and progress fill keep contrast against selected grey.
- Use `--selected` for current navigation, tabs and checked rows. Keep the text colour and a rounded background on current navigation. Checkboxes and switches use the text colour.
- Secondary buttons use the page background, a thin control outline and a small shadow. Quiet buttons have neither outline nor shadow at rest. Keep destructive actions neutral until confirmation. Change hover states immediately.
- Pair state text with a symbol. Limit green, red and amber to state indicators and faint tints. Give notices a thin border on all sides.

## Sizing and accessibility

Use `--control` as the minimum target size, 36 px for a mouse and 44 px on touch or narrow screens. Allow labels to wrap. Use 8 px corners on controls and 12 px on dialogs. Keep nested corners concentric by subtracting the inset from the outer radius. Use a small shadow on bordered overlays.

Keep text contrast at least 4.5:1 and large text, control edges and keyboard focus at least 3:1. Use `--focus-ring` and allow room for the offset. Check both themes, increased contrast, forced colours, touch, keyboard navigation, Japanese and a long translation. Open modal dialogs through `browser/dialogs.ts` so closing one returns focus even after a table refresh.

Choose icons by meaning in `assets/icons.ts`. Keep their SVG decorative and put the label on the control. For updates follow `icon-assets/README.md`. Ship the complete licence with every copy, including offline setup.
