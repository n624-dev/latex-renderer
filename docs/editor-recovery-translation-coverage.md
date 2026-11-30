# Editor reload recovery translation coverage

The editor’s unsaved-edits dialog is checked in all 18 display languages: `en`,
`ja`, `zh-CN`, `ko`, `es`, `pt`, `fr`, `de`, `it`, `ru`, `tr`, `pl`, `cs`, `nl`,
`sv`, `no`, `da`, and `fi`.

| Screen | State | Checked strings and controls |
| --- | --- | --- |
| Unsaved-edits dialog | Ready to restore | Accessible dialog title, file label with `{path}`, Restore, Save a copy, Discard |
| Unsaved-edits dialog | Loading the saved file | Same labels and localized loading announcement. Restore and Discard are disabled. |
| Unsaved-edits dialog | File read failed | Same labels and localized retry or save-a-copy guidance. Restore and Discard are available again. |
| Unsaved-edits dialog | File is missing from the current draft | Same title and file label, localized missing-file guidance, Save a copy, Discard. Restore is hidden. |
| Editor | Return after a successful restore or discard | Unsaved status after Restore, saved status after Discard |
| Editor | Return after restoring edits based on an older draft | Conflict status, Review conflicting edits, Save a copy |

`tests/display-locale.test.ts` checks catalog keys, nonempty messages, and
placeholder parity. `tests/browser/project-editor.browser.ts` checks the full
visible dialog text against the selected catalog and flags English fallback.
It also checks the accessible dialog name, description references, live status,
and file path interpolation. Conflict review is a separate dialog with its own
behavioral tests.
