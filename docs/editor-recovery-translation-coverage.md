# Editor reload recovery translation coverage

The editor’s unsaved-edits dialog is checked in all 18 display languages: `en`,
`ja`, `zh-CN`, `ko`, `es`, `pt`, `fr`, `de`, `it`, `ru`, `tr`, `pl`, `cs`, `nl`,
`sv`, `no`, `da`, and `fi`.

| Screen | State | Checked strings and controls |
| --- | --- | --- |
| Unsaved-edits dialog | Ready to restore | Accessible dialog title, file label with `{path}`, Restore, Save a copy, Discard |
| Unsaved-edits dialog | Loading the saved file | Same labels and localized loading announcement. Restore and Discard are disabled. |
| Unsaved-edits dialog | File read failed | Same labels and localized retry or save-a-copy guidance. Restore and Discard are available again. |
| Unsaved-edits dialog | File is removed while the dialog is open | Same title and file label, localized missing-file guidance, Save a copy, Discard. Restore is hidden. |
| Editor | Return after restoring unsaved edits | Visible unsaved status |
| Editor | Return after Discard | The latest draft's editor is visible. The saved status is intentionally hidden. |
| Editor | Return after the draft changed while the dialog was open | Visible conflict status, Review conflicting edits, Save a copy. The review shows both copies with no automatic write. |

`tests/display-locale.test.ts` checks catalog keys, nonempty messages, and
placeholder parity. `tests/browser/project-editor.browser.ts` checks the full
visible dialog text against the selected catalog and flags English fallback.
It also checks the accessible dialog name, description references, live status,
and file path interpolation. Separate behavioral tests cover the conflict review
dialog in more detail.
