# Web components

Use `apps/admin-web/src/assets/styles.ts` for public, sign-in, app and admin pages. Add rules to the component that owns the layout. Use the tokens in `assets/styles/tokens.ts` for both themes. Keep the document paper white in either theme. Use `--control` as a minimum, allowing labels to wrap. Touch and narrow screens need the larger targets.

Use a link for navigation and a button for an action. Keep a visible cue before hover, such as an underline, accent text, border or familiar icon. Give icon-only controls a translated accessible name. Pair status colours with text and a symbol. Open modal dialogs through `browser/dialogs.ts` so closing one returns focus even after a table refresh.

Choose icons by meaning in `assets/icons.ts`. Keep their SVG decorative and put the label on the control. For updates follow `icon-assets/README.md`. Ship the complete licence with every copy, including offline setup. Check both themes, touch and keyboard navigation and a long translation before adding a component.
