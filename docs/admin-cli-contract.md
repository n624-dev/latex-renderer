# Admin CLI contract

Run commands as `n624-latex admin …`. The CLI uses the
existing Admin API roles and scopes. Every command’s `--help` lists its arguments,
required options, and an example. Use `--help` or `--version` for text output.
The interactive menu opens when the command has no arguments and both stdin and
stdout are terminals. With redirected streams, specify a subcommand.

`users get <id>` includes the effective storage and active Job limits, their sources and usage. The terminal menu shows a table. For `max_user_active_jobs` and `max_user_storage_bytes`, select `system config set` or `reset` and specify `--user <id>`. Leaving that field empty changes the whole server. See [account limits](../ADMIN_GUIDE.md#set-limits-for-one-user).

## Terminal selection and server approval

The document CLI and the server launcher have separate prompts. Neither changes Admin API permissions.
With both input and output on a terminal, omit the ID in `n624-latex jobs download`, `get`, `cancel`, `delete`, `retry`, `retry-svg` or `manifest`. Move `>` with the up and down arrows and press Enter, or type a menu number. Long lists scroll. Names, local dates and translated statuses line up in columns. A short ID distinguishes matching names and dates on the same page. Choose More to load the next page. Esc or Ctrl+C cancels the current selection. In the menu, Jobs then Download opens recent jobs directly.

The same controls select a project before its saved revision, or a source for `source get` and `source download`. If a key cannot list targets, enter a known ID. The service still checks access and availability. Check the name and date before confirming permanent deletion. For a supplied ID, deletion still requires `--yes`. Keep any required plan hash and version arguments.

On the server, omit `--approval` in a terminal to review the plan for `ai https enable`, `ai https disable`, `config apply`, `ticket-keys rotate` or `ticket-keys remove`. Supply the same change options, including the required key change reason. Only a line containing exactly `y` approves. For `restore apply ARCHIVE`, type the exact archive name instead. The interactive review hides the approval value. Each operation rechecks it against the reviewed content before making changes. If the plan changes, review it again. OIDC, hostname changes and returns, and ingress policy retain their own confirmation steps.

Scripts should supply IDs and approvals explicitly. Redirecting either stream or requesting JSON with `--json` or `--format json` disables these prompts. Without an approval, HTTPS and ticket key operations then return their preview, while configuration and restore apply reject the request. Piped secrets still require a separate preview and approval.

## Select an admin target

With both streams on a terminal, omit the ID for users, sign-in requests, external identities, service accounts, API keys, jobs, sources, ticket key revocation, font update preferences, notifications and TeX operations. The numbered admin menu uses the same selector. Keep required options such as `--reason` and `--output`. For `update operation`, supply the ID from the update request. The update service has no history endpoint.

For `api-keys create`, choose an active service account and enter a name. The rendering preset grants `render:create` and `render:read:own`. Use advanced selection for individual render or admin scopes. Review the account, name and scopes before confirming. The picker shows the key state and uses the service account ID if its name is unavailable. `api-keys get` includes expired and revoked keys. `api-keys revoke` includes expired keys until revoked. Only active keys are offered for rotation. `api-keys rotate` immediately invalidates the old value. Use a private terminal and save the new value when it appears. It is shown only once.

When selecting a target, check its name and details before typing lowercase `y`. Supplying `--yes` before selecting a target does not confirm that selection. With explicit IDs, continue using the documented flags. If listing returns HTTP 403, enter a known ID. If the target lookup also returns 403, check the displayed ID before confirming. Other lookup errors, mismatched IDs and ineligible targets stop the operation. The server still checks write permission and target state.

For `system apply-retention`, omit `--plan-hash` to review the same kind, account and cursor. For `backup retention set`, specify all three limits before `set` and omit `--preview-token`. Review the limits and permanent deletions. Only `y` submits the internal plan hash or preview token for the displayed plan. A stale plan requires a new review. The first server policy also supports review by omitting `--confirm` from `server config backup-retention`.

To obtain an approval for a script, specify the archive in `server restore preview ARCHIVE`. Omit the archive in `server restore preview` or `server restore apply` to select by time, byte size and filename. Apply still requires the exact filename. After an interruption, select `RECOVER` in the setup restore menu and type `RECOVER` to confirm. Recovery is available even when the archive list cannot load. Omit the key ID in `server ticket-keys remove --reason TEXT` to select a removable key. Active and waiting keys are shown separately.

## Review font updates

`system font-updates --json` makes one `GET /system/font-updates` with
`admin:system:read`. There is no account selector. The result is the
[Admin snapshot](font-supply-contract.md#b22-administration-snapshot).
Provider IDs identify existing targets, including unavailable sources. The CLI cannot select a download source. Fonts owned by regular users are excluded from weekly updates.
`truncated` and each `historyTruncated` flag mean older entries were omitted.
Text shows the ten-target limit once if needed and the ten-operation limit
only on each shortened history.
JSON preserves `failure` and the optional `cancellationReason`. Text output
explains a storage change only when the reason is `storage_changed`.
JSON keeps `retired: true` only when present. Text keeps the success status
and explains why you cannot roll back to the removed version.
Each target may include `retirement`. Text labels the fixed collection value once
per reporting target. It cannot establish current retirement activity.
When `lastDeferral` is present and non-null, text also shows
the past reason and UTC time. JSON preserves the fixed reason code and
millisecond timestamp. For `upload_protection_unknown`, text explains that
the server could not confirm the backup had finished reading fonts.
An upload in progress or a failed upload does not block retirement.
Missing data makes no safety claim.
Use `--format text` for a localized summary. Check `notifications list`
separately for visible notices. No notice is marked seen by this command.

`system set-font-updates 1 --expected-revision 0 --enabled on --normal-updates on --security-updates off --reason Review --yes`
makes one `PATCH /system/font-updates` with `admin:system:write`. Replace
the ID, revision and audit reason. All options are required. Use decimal
integers and `on` or `off`. The CLI checks the returned ID, next revision,
saved choices and fixed compatibility fields before printing. Saving starts
no update. [Weekly checks](font-fetch.md#update-authorization) require permission to
download from the source and both the target and normal updates enabled by
its owner. Security updates alone do not qualify.
After a conflict or uncertain response, read again. See [target preferences](font-supply-contract.md#b15b22-target-preferences).

## Review a Fontsource pause after restore

`system status` includes `fontsourcePaused: true` only during the pause.
`system preview-fontsource` posts an empty object to `/system/fontsource/preview`.
Read the localized `message` and keep the returned `previewToken` for this
review. [Confirm once](../CLI_GUIDE.md#fontsource-after-restore) with
`system confirm-fontsource --preview-token TOKEN --yes`. This sends only
`previewToken` to `POST /system/fontsource/confirm` with the same key.
Both steps require `admin:system:write`. Success returns
`{"fontsourcePaused":false}`. After an interrupted request, read status.
Never replay an approval automatically.

## Apply shorter retention periods to existing data

Both commands use `POST /system/retention`. Set the shell variable `USER_ID` to
the target account's ID. Omit `--user "$USER_ID"` from both commands only for
a server-wide review. Keep the kind, user selection and cursor identical
when planning and applying a page.

Review the [proposed changes](../ADMIN_GUIDE.md#apply-shorter-retention-periods-to-existing-data)
for each page before applying. Check the affected users, deadlines and files
that would expire immediately. Expired files cannot be restored by changing
the settings back. Set `REASON` to the reason for the change in the audit log.

### Outputs

Plan the output changes.

```sh
n624-latex admin system plan-retention outputs --user "$USER_ID" --json
```

After reviewing the page, set `PLAN_HASH` to its `planHash`. Apply only if you
approve the changes.

```sh
n624-latex admin system apply-retention outputs --user "$USER_ID" --plan-hash "$PLAN_HASH" --reason "$REASON" --yes
```

### Sources

Plan the Source changes separately.

```sh
n624-latex admin system plan-retention sources --user "$USER_ID" --json
```

Review this page and replace `PLAN_HASH` with its own `planHash` before
applying the approved changes.

```sh
n624-latex admin system apply-retention sources --user "$USER_ID" --plan-hash "$PLAN_HASH" --reason "$REASON" --yes
```

### Pages and retries

For either kind, omit `--cursor` on the first page. For each subsequent page,
set `CURSOR` to the previous page's `nextCursor` and add `--cursor "$CURSOR"`
to both commands for that page.

Apply within 15 minutes, by `expiresAt`. If the review is stale (HTTP 409),
plan the same page again, review it and use the new `planHash`. To recover a
missing receipt, repeat the identical apply request within 24 hours, including
the original hash and reason.

## Output and errors

`notifications list` shows open entries, including those marked seen. Use
`--all` for retained history, `notifications get <id>` for one entry and
`notifications seen <id> --yes` for a shared acknowledgement. The default
text includes a localized message. Use `--json` for stable cause codes and
timestamps. See [notification access and recovery](notifications.md).

Most commands write one JSON value to stdout by default. Use `--json` for
automation. It also selects JSON for `auth login` (`{"stored":true}`) and
`system config` (effective limits with host defaults and Admin overrides).
Without a JSON flag, `auth login` and `system config` show human-readable output.
Use `system config preview <key> [value] --json` before setting a retention
override. Omit the value to preview a reset. Job duration changes apply to new
admissions. Source history and audit log settings apply at the next cleanup.

For `allow_project_artifact_pinning`, use `allow` or `deny`. For
`project_output_mode`, use `timed`, `final`, `individual`, `latest` or `all`.
The API and JSON use 1 for allow, 0 for deny and 1 through 5 for the modes
in that order. Numeric arguments still work.

For these two keys, `system config set`, `reset` and `preview` return JSON
by default outside the interactive menu. The default output, `--json` and
`--format json` all preserve the API's numeric values, including zero.
The interactive menu and `--format text` show the names. The permission label
refers to keeping conversion results without expiry. A denial at either server
or user level makes new projects start in `timed` mode regardless of the
default. Existing holds remain.

Use `set` or `reset` with
`--reason` and `--yes` to make an audited change without restarting services.

`--format json` is the same as `--json`. `--format text` prints lists as
aligned tables and other results as indented `key: value` lines, with control
characters removed. The text layout is for people and can change between
releases. Errors on stderr then stay in the text form. `--json` and `--format`
cannot be used together.

With `--json`, stderr emits JSON lines. An error line contains
`error.code`, `error.message`, and, when available, `error.status` and
`error.operationId`. Waits can emit `progress.operation`,
`progress.operationId`, and `progress.status` on preceding lines. Use
`error.code` for branching. The code is unlocalized. HTTP rejections preserve a
valid Admin API error code and HTTP status. Responses without a usable code use
`ADMIN_HTTP_ERROR`. Diagnostic text omits raw response bodies and rejected
command-line values.

| Exit | How to interpret it |
| --- | --- |
| `0` | The command succeeded. A status lookup or accepted request can return an in-progress or failed operation snapshot. Inspect its state. |
| `1` | All handled failures use the historical nonzero exit status. Use the stderr code to distinguish usage (`INVALID_ARGUMENTS`, `INVALID_OPTION`, `INPUT_REQUIRED`), authentication/scope errors (HTTP 401/403 or a local credential code), transport failures (`ADMIN_CONNECTION_FAILED`, `ADMIN_REQUEST_TIMEOUT`), and operation failure or unconfirmed state (`*_OPERATION_FAILED`, `*_OPERATION_UNCONFIRMED`, or an API recovery code). |

An unsuccessful wait can still return a terminal operation snapshot on stdout.
`sources create --render` can return a registered `sourceId` even if job
submission failed, and `backup retention set` can return a saved policy even
if pruning failed. Always check the exit code before using stdout.

## Non-interactive input and operation tracking

- Supply `--yes` where required. For `auth login` and password operations,
  redirect a private input stream, close it after sending the value, and use
  the corresponding `--api-key-stdin` or `--password-stdin` flag. The CLI
  allows up to 8 KiB and waits up to 30 seconds for EOF. The interactive menu
  has hidden secret prompts. API key issuance and rotation return the
  one-time key on stdout. Keep those results out of shared logs. If receipt
  is uncertain, follow the audit, lookup and revocation steps in the diagnostic.
- `auth logout` deletes the key that `auth login` stored on this computer. It
  sends no request and succeeds when no key is stored. With `--json` it returns
  `removed` and `environmentKey`. A key in `LATEX_RENDER_ADMIN_API_KEY` stays in
  use until you unset it. Use `api-keys revoke` to make a key invalid.
- `users requests list` returns `count` and `items` without subjects.
  Check the identity independently even if `emailConflict` is false.
  Approve with `users requests approve <id> --role user --yes` or, as an
  owner, use `--user <user-id>` instead of `--role` to link an account.
  `users requests decline <id> --yes` removes the request for review.
- `users`, `service-accounts`, `api-keys`, `jobs` and `sources` lists
  accept `--page-size` and an opaque `--cursor` from the previous response’s
  `nextCursor`. Keep filters the same when paging. `audit list` uses `--page`
  and `--page-size`. Each invocation returns one page.
  `sources get` pages through the related Jobs with the same two options.
- Pass `--expires-at` with an ISO 8601 time to `api-keys create` to limit how
  long the key is valid.
- Only an owner can issue or rotate a key for an owner’s service account. This includes render keys.
- For input files, an owner must grant the specific admin key access in the web interface. Use `sources download <id> --reason <reason> --output <path>` for the ZIP. Add `--file <path>` for one entry. Use `jobs download <id> --include-source --reason <reason> --output <path>` for the Job ZIP with `source.zip`, results and `manifest.json`. For Jobs, use `--reason` and `--include-source` together and omit `--artifact`.
- Use `jobs get` to find artifact names and `jobs download <id> --output <path>`
  to download an archive. Add `--artifact <name>` to select one entry. The
  destination must be new. stdout carries the JSON receipt and the file
  carries the bytes. For a PNG preview entry, one of `--dpi`,
  `--long-edge-px`, `--width-px` or `--height-px` selects the size.
- Ordinary Admin API requests have a 30-second deadline. Downloads and Source
  preparation/upload have a 30-minute deadline. For `sources create` or
  `sources render`, pass and retain an explicit `--idempotency-key` to
  reconcile the same request after a lost response. `jobs retry` and
  `jobs retry-svg` accept the same option.
- Use `jobs render-capabilities --json` with `admin:jobs:write` to discover
  the current Runtime's `engines` and per-engine PDF and SVG support in
  `engineOutputs`. `engineVerification: "unknown"` reports the LuaLaTeX
  fallback with `engineOutputs` omitted. Choose the engine with `--engine` on
  `sources render` or `sources create --render`. Omit it to use LuaLaTeX.
  The interactive menu offers the engines reported by the verified Runtime.
  A fresh render with an unavailable engine returns `RENDER_ENGINE_UNAVAILABLE`
  before a Source is reserved or a Job is queued. Keep the engine and other
  render options the same to replay an accepted request after a Runtime change.
- Use `tex images` to find a build. For `tex apply --image`, choose `latest`,
  a date (`YYYY-MM-DD`), a rebuild of that date (`YYYY-MM-DD-r2` through
  `-r99`), `weekly:YYYY-Www`, `monthly:YYYY-MM` or `sha256:<digest>`.
  Check the Debian snapshot in `tex status`. Use `tex history` for the last
  50 retained operations, newest first, and `tex operation <id>` for the log.
- `tex apply/rollback/revalidate/cleanup/refresh` and
  `update apply/rollback` submit once and poll the returned ID for up to
  90 minutes. Capture the ID from stderr and run `tex operation <id>` or
  `update operation <id>` to get its current snapshot after interruption or
  reconnect. An unconfirmed result may still be running. If no ID was
  received, check `tex status` or `update status` before another submission.
- `backup create/verify` returns the current controller status. Check
  `backup status` for completion, including after a lost response.
  Text output shows a pending check when the key returns. In JSON,
  `verification` describes the systemd unit and can reflect an older run.
  Use `verificationOutcome` for the newest completed archive. An omitted
  outcome gives no evidence of success or failure. In
  `automaticVerification`, `disabled` means the automatic trigger is off.
  With `unknown`, check the installed Updater before relying on automatic
  checks. Manual verification remains available if the unit is loaded and
  the key is present.
  `worker drain` is tracked with `worker status`. For queued render, retry,
  and cancellation work, use `jobs get <id>` with the returned or affected
  Job ID. `update refresh` can start an automatic update. If its result includes
  `operation.id`, use `update operation <id>`. Use `update status` after a lost
  refresh response.

See the [operation matrix](admin-operation-compatibility.md) for Web and CLI
coverage, and [Admin CLI authentication](admin-cli-authentication.md) for
credential setup.
