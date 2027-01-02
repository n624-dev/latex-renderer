# CLI guide

The canonical user-facing CLI documentation is [`docs/public/cli.md`](docs/public/cli.md). Keep command inventory, options, setup behavior, output layout, and examples there so the repository does not maintain two independent CLI specifications.

Install from `https://latex-render.n624.jp/downloads/` and configure the canonical origin when using a non-default environment:

```text
LATEX_RENDER_BASE_URL=https://latex-render.n624.jp
```

Run `n624-latex` or `latex-render menu` in a terminal to choose a document. At `[y/N]`, only lowercase `y` confirms the action. For scripts, use subcommands. The example reads the key from a private shell variable.

```bash
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
n624-latex render /path/to/project
n624-latex jobs list --status succeeded
n624-latex jobs get job_...
n624-latex jobs download job_... --output .render
n624-latex jobs download job_... --bundle --output .render
n624-latex jobs download job_... --preview-page 2 --dpi 300 --output .render
```

`n624-latex auth status` shows the effective connection origin and the credential source, including the saved profile name, the environment variable `LATEX_RENDER_API_KEY`, or an indication that no credential is configured. The same information is available with `--json`.

`main.tex` is only the default when no entrypoint is specified. Any valid relative `.tex` path can be selected with `--entrypoint`. For multiple documents from the same directory or ZIP, upload the Source once and reuse its ID:

```bash
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Symlinks are rejected when packaging local projects. Use `--output` to select the artifact directory; `.render` is the default, not a fixed destination.

### Project final versions

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects unmark-final <project-id> <selection-revision>
```

Marking keeps the exact Job's published PDF and any successful SVG outputs
without expiry. Use `projects final` to get the current `selectionRevision`.
Pass that token to `unmark-final` or to
`mark-final ... --expected-selection-revision <token>` for a replacement or a
new mark after clearing a selection. Clearing or replacing it restores
the previous Job's original expiry and may make its outputs immediately
unavailable unless a separate hold still protects the Job. Before deletion,
clear the final selection and check `projects retention <project-id>`. Preview
`projects set-retention <project-id> release-all` for a Project or
`release <revision-id> <job-id>` for one Job. Check the immediate expirations
and repeat the same command with `--plan-hash <planHash>` to confirm. Use
`--json` for structured output. The rendering key needs `render:project:state:read`
to inspect the selection and `render:project:state:write` to change it.

Use `projects set-retention <project-id> cleanup` to review unprotected results, including trials after a final selection. Review `plan.cleanup` and repeat with `--plan-hash <planHash>` within 15 minutes. Each confirmed page expires immediately. Use `--cursor <nextCursor>` on both calls for another page. Saved revisions, PDF reviews, final versions and separate holds stay in place.

### Storage and revision cleanup

```sh
n624-latex projects storage <project-id>
n624-latex projects plan-cleanup <project-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> --plan-hash <planHash> --yes
```

A plan removes nothing. Cleanup accepts only the planned selection and refuses it
if a reference or protection has changed. Use `projects protect` to keep a saved
revision and `projects cleanup-status` to read the result again within 24 hours.

For the complete and current command reference, setup/repair flow, JSON contract, and artifact layout, use [`docs/public/cli.md`](docs/public/cli.md).

For administrator uploads, run `n624-latex admin sources create ./project --key <apiKeyId> --yes --json`.
The command accepts a directory or ZIP and returns `sourceId`. The selected key
identifies the Source's owner. Add `--render` to queue a Job for that key and
include `jobId` in the result. See [administrator Source registration](ADMIN_GUIDE.md#register-and-render-tex-inputs).

For owner commands that create, verify, and manage backup retention, see the
[administrator guide](ADMIN_GUIDE.md#backups).

Use `n624-latex admin audit list --format text --outcome failed` for failed operations, including rejected requests and timeouts. The terminal menu offers the same list. Other filters are `succeeded`, `in_progress` and `no_result`. Cancellations appear in the unfiltered list. JSON retains each event, its original `action` and `result`, and adds `outcome`. Use `--action render.completed` or `--result timeout` to search stored values.

Add `--action backup.create_requested` to find failed backup requests. For an owner key with both `admin:audit:read` and `admin:system:read`, text output shows “The data grew during the backup” when the server confirms that reason.

## Server settings CLI

On a managed Linux server, use the privileged `n624-latex server config`
commands to inspect and change host settings.

```sh
sudo n624-latex server config schema
sudo n624-latex server config get runtime.maxQueueLength
sudo n624-latex server config preview --set idle.httpTimeoutSeconds=600
sudo n624-latex server config apply --approval "$approval" --set idle.httpTimeoutSeconds=600
sudo n624-latex server config status --format text
sudo n624-latex server config recover
```

Set `approval` to the ID from the preview after reviewing its diff and impact.
Apply repeats the same settings and private inputs. See
[server settings and automation](docs/server-settings-wizard.md#non-interactive-server-settings)
for the JSON and exit-code contract, input types, private channels, Ingress,
initial installation and the separate `server auth prepare-owner` operation.

Run `sudo n624-latex server auth oidc status` to check secret retention.
Use [interactive confirmation or discard](docs/server-settings-wizard.md#local-oidc-confirmation-and-discard)
on the installed server. If a secret leaks, revoke it at the provider immediately
and discard the retained copy locally.

Use `sudo n624-latex server auth return` on a private, unrecorded root
terminal to review the previous policy (`POLICY`) or confirmed previous OIDC
secret (`RETAINED`). Follow the [return runbook](docs/authentication-cutover.md#return-to-a-previous-sign-in-method)
to check edge logging and verify the public origin before pairing.
Owner selection and approval are interactive in both output formats.

With the default format, the JSON result has `format` and `ok`. Failures include a stable
`error.code`. Exit classes are success (0), invalid input or approval (2),
authentication or permission (3), operation failure (4), and recovery
required (5).

## Check your font updates

Run `n624-latex admin system font-updates --format text` with
`admin:system:read` to review your last ten targets, their saved settings,
account storage and up to ten operations each. Use `--json` for scripts.
Text marks each shortened list separately. The JSON fields `sources`,
`effective` and the optional `retirement.collection` have fixed compatibility
values. A value of `disabled` for collection tells you nothing about current
retirement activity. [Retirement](docs/font-fetch.md#retirement-and-rollback) requires at least
30 days without references. The server checks that the backup creator
has finished reading fonts and has created, inspected and published the
archive. The same archive must pass verification in the current generation.
An ongoing or failed upload does not block retirement. Upload failures still
trigger notifications.
When recorded, `lastDeferral.reason` and `lastDeferral.checkedAt` describe
a past check in UTC. A null `lastDeferral` or omitted `retirement` gives
no evidence of deferral or safety. Current backup activity is unknown.
Text output explains when a change in storage location interrupted an update.
In JSON, look for `cancellationReason` set to `storage_changed` on a failed
operation with `failure` set to `cancelled`. Older entries may omit the reason.
For a removed version, text explains why you cannot roll back. JSON keeps
`status` as `succeeded` and `role` as `retained` and adds `retired: true`.
Older servers omit the flag. Its absence gives no guarantee of availability.
External downloads default to off. You can still add local files. Check
**Administration → Fonts** for the current download policy and automatic
update status. The CLI changes preferences for existing targets only. It cannot select a download source. Fonts owned by regular users are excluded from weekly updates. Saving preferences starts no work. For [weekly updates](docs/font-fetch.md#update-authorization),
an administrator allows downloads from the source and the owner enables the
target and weekly normal updates. Automatic safety checks still apply.
Pinned versions and restore pauses stay in place. See
[font update status](ADMIN_GUIDE.md#font-update-status).

To save preferences with `admin:system:write`, replace the ID and revision
with values from the same target and give a reason for the audit log.

```sh
n624-latex admin system set-font-updates 1 --expected-revision 0 --enabled on --normal-updates on --security-updates off --reason Review --yes
```

This enables the target and weekly normal updates and turns security updates off. Only normal updates can run on the weekly schedule.
All three preferences start off. Read again after saving or if the
result is uncertain. A repeated revision is rejected.

## Fontsource after restore

If `n624-latex admin system status` shows `fontsourcePaused: true`, run
`n624-latex admin system preview-fontsource` with an administrator key
scoped for `admin:system:write`. Review the result before confirming.
Records created after backup may be missing. For a versioned file with
no surviving record, the next download that passes inspection counts as
the first. All surviving hashes remain binding.

Only after a successful check, use the same key and replace `TOKEN` with
the returned `previewToken` in
`n624-latex admin system confirm-fontsource --preview-token TOKEN --yes`.
Confirm once in either [System](ADMIN_GUIDE.md#fontsource-after-restore) or
the CLI. For an uncertain result check status first. A stale preview needs
a new check. No mismatch can be waived. This does not enable downloads.
