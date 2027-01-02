# Administrator guide

`/admin/` is exclusively for human users with the database role `owner` or `admin`.

- `owner`: role changes, owner lifecycle, admin-key issuance/rotation, ticket-key revocation, and all normal operations.
- `admin`: daily user, client, render-key, job, worker, maintenance, and audit operations, subject to protected owner-only actions.
- `user`: uses `/app/`, Remote MCP or CLI/Local MCP, but never `/admin/`.

### Keys for owner accounts

Only an owner can issue or rotate a key for an owner’s service account. This restriction includes render keys and applies independently of Source access.

### Downloading another user’s input files

In **Users** or **API keys**, open the row menu and choose **Input file download permission**. Check the user’s display name or key name, the ID and the current permission. Only a signed-in owner can grant or revoke access. Grant the browser user and each admin key separately, including for owners. Keys also need `admin:jobs:read`. Neither `admin:*` nor key rotation carries a grant.

An Administrator cannot download input files from an account with the Owner role, even with download permission. To download these files through the admin interface, the reviewer must also have the Owner role and separate download permission for their user account. For an admin API key, the account behind the key must have the Owner role and the key must have its own download permission.

**Allow downloads** is available for active administrators and owners. An admin key must also be unexpired and unrevoked, and its service account must be active and belong to an active administrator or owner. You can still choose **Withdraw download permission** after the key expires, the key is revoked or the service account is disabled. Withdrawing permission does not revoke the API key or change its expiry date.

Withdrawal stops downloads of other users’ input files through the selected user’s admin session or the selected API key. Personal downloads and separate grants are unaffected. Expand **Permission rules** to review the restrictions.

If another owner changes access before you confirm, close the dialog and open it again. Check the current setting before choosing **Allow downloads** or **Withdraw download permission**. Even a grant followed by a revocation invalidates an earlier confirmation.

For owner sessions, each admin key in `GET /admin/api/v1/api-keys` includes `canReviewContentAccess`. This indicates whether the menu can offer a grant or revocation. The admin page posts `type` and `id` to `/admin/api/v1/content-access` and receives `enabled`, `canEnable` and `version`. Both the review and the change use POST and require an owner session and a CSRF token. To change access, send the same subject, the desired `enabled` value and the reviewed `version` as `expectedVersion`. A missing version returns HTTP 400. A stale version returns HTTP 409 without changing access or recording a successful change. Review again before resubmitting.

On the Source detail page, choose a file or the original ZIP. On the Job detail page, choose **Input and results ZIP** to get `source.zip`, the available results and `manifest.json`. Give a reason without secrets, such as a case number. The audit log records the request before delivery and the outcome when it ends. Revocation stops transfers. Discard partial files.

If the browser asks where to save, choose a destination before the request starts. Canceling the picker sends no request. Keep the page open until the file finishes saving. The browser writes as it receives data and commits the file only after the transfer completes. A failed save may leave an empty new file. The server audit records delivery and cannot confirm a local save.

Without direct saving, the browser buffers up to 32 MiB per download, including ZIPs of unknown size. For larger downloads, use a browser with direct saving or stream to disk with the admin CLI below. The CLI needs its own authorized admin key with `admin:jobs:read` and input download permission.

```sh
n624-latex admin sources download <source-id> --file main.tex --reason Case123 --output main.tex
n624-latex admin sources download <source-id> --reason Case123 --output source.zip
n624-latex admin jobs download <job-id> --include-source --reason Case123 --output job.zip
```

Result files, result-only ZIPs, access tickets and render tickets keep their existing permissions and audit behavior. They require no Source grant or reason. Administrative Source downloads are unavailable through MCP and the public API.

### Emergency stop

Use **System → Emergency stop** or `n624-latex admin maintenance enable --mode lockdown --reason "Maintenance" --yes` to stop ordinary use. Views, new requests, previously issued download links and file transfers stop. Running renders go back to the queue without using a retry. A completed PDF stays available to the resumed SVG stage. The stop survives restarts. Only the audit log records the reason.

Sign in to Administration and choose **Clear**, or run `n624-latex admin maintenance disable --yes`. The same system write permission applies to both actions. Health checks, administration and local host tools remain available. A paused Worker stays paused. Use `read-only` to keep reads available or `reject-new-jobs` to allow Source preparation as well. Both modes let queued work run.

In **Administration → Audit log**, choose an action and an outcome. Open Details for the original event, request time and completion time. A missing result means the server has no confirmed result or current activity for that operation. Names come from current records. Automatic work appears under **This server**.

Owners can filter by **Backup requested** and **Failed**. When the server confirms that data grew during that backup, the result includes “The data grew during the backup”.

Use `GET /admin/api/v1/audit-logs?view=operations&outcome=failed` for one row per operation. The default view and encrypted JSONL export keep separate events. Match the completion’s `metadata_json.requestId` to the original ID after parsing the metadata. Exported outcomes reflect evidence available at export time. Later results are appended separately.

The Web UI covers dashboard/client registration, users, service accounts, API keys, jobs, worker control, maintenance, and audit logs. Admin CLI remains available for automation and advanced remote operations. Admin Local remains for break-glass recovery when network or Access authentication is unavailable.

Run `n624-latex admin notifications list` to review server problems. Only owners see backup, font and delivery notices. Font notices group repeated findings by target and cause. A temporary failure expires after 24 hours. Confirmed damage stays open until a successful recheck. Open **Administration → Notifications** or run `n624-latex admin notifications list --all` for destination status and queue counts. The page shows whether each destination is enabled and flags failures separately. A queue count appears only when messages are pending, even if delivery is disabled. Expand **Set up destinations**, copy the command, run it in a terminal on the server and select **Notification delivery**. Delivery is off by default. A host owner can choose events, configure one HTTPS webhook and one SMTP recipient, or send a fixed test in [server setup](docs/public/en/server-setup.md#notification-delivery). Marking a [notification](docs/notifications.md) as seen updates the shared record. It does not resolve the problem.

Owners can check **Backups** and open **Notifications** for the last confirmed backup failure and the next automatic start, when known. The failure stays visible while another run waits or runs and clears on success. See the [failure categories](docs/public/en/backups.md) and [webhook fields](docs/public/en/server-setup.md#notification-delivery).

## User authentication and registration

Choose the identity explicitly: a local password login or the verified subject
of the configured external provider. Email alone does not grant access or link
an external identity automatically.

In **Administration → Users**, choose **Create user** or, as an owner,
**Change password**. For password sign-in, enter the login name and a password
of 12–1024 characters that omits the login name, or choose **Generate password**.
Use the eye button to check the password. Choose **Copy** for a generated
password and store it securely before submitting. You cannot view it later.

```bash
n624-latex admin users create \
  --email admin@example.com \
  --display-name "Example Admin" \
  --role admin \
  --authentication password --login-name example-admin --password-stdin
```

Supply the password through standard input, never as a command argument or in
logs. For external authentication, use `--authentication external --subject`
with the provider's subject instead. Only an owner can create another owner;
the server enforces duplicate identities, login names and account restrictions.
See [Admin CLI authentication](docs/admin-cli-authentication.md) for both modes.

Standalone installations do not require Cloudflare credentials. When Access is
enabled, its policy must also permit the identity: application registration
does not change that policy. Remote CLI calls through Access require both
`CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` in addition to the Admin key.

Existing legacy Access linkage details remain available for recovery. Linking,
unlinking, password reset and external identity changes must use the explicit
owner-authorized operations shown by the current authentication configuration.
Changing an application identity does not edit the external provider's policy
or terminate its independent session.

User creation and authentication changes are audited. Keep passwords, JWTs,
OTPs and API secrets out of audit reasons and comments.

API secrets are shown once. Never paste them into prompts, project files, logs, or issue comments.

## Register and render TeX inputs

Open **Convert to PDF** at `/app/`. **New job** in Jobs and **Register input files** in Sources open this page. Select TeX files, a folder or one ZIP. With multiple documents, choose the entrypoints to run. You can cancel unfinished conversions, retry failures and save available PDFs in a ZIP up to 512 MiB.

The default destination is **You**. Your results open in your personal history. To work for a key owner, expand the output options and select an API key. Check the displayed owner before continuing. The owner receives the Source and Jobs, and their limits apply. For another owner, only shared fonts are available. Open the links in the result rows to view the administrative Source or Job details.

Choose an API key and select **Register input files** to register the input without creating a Job. A shared archive is registered once. To render later, open the Source and choose **Convert this input**. You can also issue a short-lived reference for Remote MCP from the options for a selected key.

If the page loses the response, keep the tab open. Use **Resume monitoring**
when the row has a Job ID. Otherwise, **Retry with the same input** repeats
the request with its original key. Starting a new batch creates new keys.

In `n624-latex admin`, select **sources → create** in the interactive menu or
run the subcommand. Use `jobs render-targets` to look up the render API key ID.

```bash
n624-latex admin sources create ./project.zip --key key_... --yes --json
n624-latex admin sources create ./project --key key_... --render --entrypoint reports/main.tex --svg --idempotency-key example-render-20261128 --yes --json
n624-latex admin jobs render-capabilities --json
n624-latex admin sources render source_... --api-key-id key_... --entrypoint reports/main.tex --engine xelatex --yes
```

`--key` is required for every registration. Its user owns the Source from the
start, and its service account authorizes the upload. Add `--render` to queue a
Job. The default entrypoint is `main.tex`, the default engine is LuaLaTeX, and
`--svg` adds SVG output alongside PDF. Use `--engine` on either render path
to select an engine listed by `jobs render-capabilities`. The result contains
`sourceId` and includes `jobId` when a Job is queued.
If rendering fails after registration, the command exits with an error and
still prints `sourceId`. Repeat the same command with the same
`--idempotency-key` to reuse its reservation and Job while the requests are
retained. Later renders use a key owned by the Source's user.

## Recover an API key whose secret was never received

If issuance succeeded and the one-time secret never reached the recipient,
revoke the issued key and create a new one for the same service account with
the intended scopes. Capture the new secret when it appears and deliver it
through a secure channel.

In the Admin CLI, look up the issued key ID, service account, and scopes. The
example reissues a rendering key. Substitute your IDs, name, and scopes.

```bash
n624-latex admin api-keys list --query render-client
n624-latex admin api-keys get KEY_ID
n624-latex admin api-keys revoke KEY_ID --yes
n624-latex admin api-keys create --service-account SERVICE_ACCOUNT_ID \
  --name render-client --scope render:create render:read:own
```

In the Web UI, open **API keys** in `/admin/` and identify the issued key by
name and prefix. Open **Details** to verify the service account and permissions.
The key ID is in the detailed JSON. Click **Revoke** on that row and confirm
with **Revoke**. Then choose
**Issue API key**, select the service account, key type, and intended scopes,
enter a name, and click **Issue**. Use **Copy and close** to capture the secret.

For Local MCP, select **Find and add my fonts** when issuing a new render key
in the web form or CLI menu. In `api-keys create --scope` or the API, specify
`render:fonts:prepare`.
This unchecked permission covers only the key owner's private fonts from
sources allowed by the administrator. On the same key, select `render:create`, `render:project:read`, `render:fonts:read`
and `render:fonts:write`. Each scope grants its usual access independently.
Rotating a key preserves its scopes.

## Control access to Web and Remote MCP

The server manages the internal identities used for Web and Remote MCP
rendering. Use these controls to stop access.

- To stop the user's access across Web and Remote MCP, disable the user in
  **Users** in `/admin/` or run `n624-latex admin users disable USER_ID --yes`.
  This also blocks external API keys owned by that user.
- To stop a single Remote MCP integration, revoke its OAuth connection using
  the connection's disconnect control. For a public gateway connection, follow
  any prompt to revoke access at the Renderer as well. The user can authorize
  a new connection while their account is active.

## Recover an internal rendering identity

Run this procedure on the Renderer host as root or a configured recovery
group member. Use the deployment's database path and Admin Local executable.
These examples use the standard Linux installation paths.

1. Diagnose the affected identity.

   ```bash
   db=/var/lib/latex-renderer/renderer.sqlite3
   admin_local=/opt/latex-renderer/current/apps/admin-local/dist/index.js
   sudo env DATABASE_PATH="$db" /usr/local/bin/node "$admin_local" internal-principals diagnose
   ```

   In `issues`, locate the affected `channel` (`web` or `mcp`), `userId`,
   `accountId`, and internal `keyId`. Proceed with repair only if
   `validMapping` is `true` and `userStatus` is `active`. For an inconsistent
   mapping, investigate the database state before attempting recovery.

2. Find unrevoked, unexpired entries in `legacyKeys` for that `accountId`.
   For each entry, issue a key of the same kind with the intended scopes
   on a separate, active external service account owned by the same user.
   Use **Service accounts** and **API keys** in `/admin/`, or
   `service-accounts create` and `api-keys create` in the Admin CLI. Copy the
   secret when issued, update the client, and verify that it can perform the
   intended operations with the replacement.
3. Retire each replaced legacy key. Use the legacy `keyId` from `legacyKeys`
   and the ID returned by issuance. Confirm the cutover with `--yes`.

   ```bash
   sudo env DATABASE_PATH="$db" /usr/local/bin/node "$admin_local" internal-principals retire-legacy-key \
     LEGACY_KEY_ID --replacement-key REPLACEMENT_KEY_ID --yes
   ```

4. Repair the internal `keyId` from `issues`. Repair blocks re-enabling an
   internal account while another unrevoked, unexpired key is present.

   ```bash
   sudo env DATABASE_PATH="$db" /usr/local/bin/node "$admin_local" internal-principals repair INTERNAL_KEY_ID --yes
   ```

   Repair restores the existing internal account and key IDs, preserving
   Job ownership and historical audit attribution. Run `diagnose` again to
   verify the identity is gone from `issues` and any retired keys show
   `revokedAt`. Verify rendering through the affected channel.

## Change the server name and icon

In Administration, open Settings and edit Server name and icon. Preview the change, enter a reason and save. Administrators and owners can make this change. Use Restore defaults to return to LaTeX Renderer and its original icon. Anyone who can reach the login page can see both.

Use up to 48 Unicode characters on one line. Control and formatting characters are rejected. Right-to-left text is isolated from nearby labels. Choose a PNG, JPEG or WebP image. The browser keeps the proportions, adds transparent padding and scales the image to fit the upload limit. The 44 KiB limit applies to the converted square PNG. Use a design visible on white. The Worker checks the upload before saving. If the Worker is unavailable, retry later or change just the name. The preview shows the converted image. The saved icons have a white background and a dark edge.

If another administrator saves a change during inspection, select Reload. Compare the current setting with your draft name. Reselect the image if needed, enter a reason and save explicitly.

The change applies on the next page load and to subsequent notifications. A device may keep a previously installed home screen shortcut until you add it again. Verify the actual host on the connection approval page. A display name does not identify a server.

## Set limits for one user

Open **Users** and choose **Usage and limits** in the user's menu. The table shows usage, the effective limit, its source and the current host value. Choose **Edit** or **Return to host default** and enter the reason. A reset follows later changes to the host setting.

The same operations are available in the terminal menu and Admin API. Read `GET /users/{id}` with `admin:users:read`. For changes, send `userId`, `key` and `reason` to `PATCH /system/config` with a numeric `value`, or to `POST /system/config/reset` to clear that override. Both require `admin:system:write`. The audit record includes the user, key, previous and new effective values, overrides and reason.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Shared queue" --yes
n624-latex admin system config set max_user_storage_bytes 2147483648 --user user_example --reason "Large projects" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Project complete" --yes
```

Use 100 MiB to 100 GiB in bytes, or 1 to 1,000 unfinished Jobs. Administrators can lower a limit to the host value or below. Only owners can change an owner account or increase a limit, including by reset. An administrator's cap follows any lower host setting. An owner's override can exceed the host default. The global queue and service account limits always apply. A lower limit leaves existing files and accepted Jobs in place. See [resource limits](RESOURCE_LIMITS.md).

## Apply shorter retention periods to existing data

In **Administration → Settings**, enter retention periods in the unit shown beside the field. For example, enter 336 hours for 14 days. Choose **Review changes** to compare the current and proposed periods before saving. Converting the same input files again can extend their retention.

Changing the defaults affects new Jobs. In **Administration → Settings**, select **Apply retention to existing data**. Choose one account or all users, then review outputs and Sources separately. In the terminal menu choose **system** and use the corresponding commands.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason "Shorter retention" --yes
```

Use `sources` for previously used inputs. Omit `--user` in both commands for the server. The API requires `admin:jobs:write`. Only an owner can change owner data. A server review by an administrator skips those items.

Check each page of up to 25 items, including the users, proposed deadlines, protected items and estimated file bytes expiring now. A Source keeps its original upload deadline as a minimum. Each recorded use contributes its own deadline. Unexplained deadlines, active references, transfers, conversions and backups block changes. No deadline is extended.

Apply each page within 15 minutes, by the time shown in `expiresAt`. The review lists current and proposed file deadlines separately. Entries with reasons stay unchanged. Review again on a conflict. Repeat the identical apply request within 24 hours to recover a receipt. Use `--cursor <nextCursor>` on both commands for the next page. Review from the beginning to include new arrivals or revisit skipped items.

Expired files become unavailable immediately. Scheduled cleanup retries removal. The `retention.applied` audit entry records the reason and counts. Sum `freedBytes` from `retention.collected` entries with the same `planHash` for indexed file bytes removed after storage sync. Filesystem allocation and unrelated caches are excluded. Changing settings back cannot restore files.

## Adjust the start conditions for renders

The Worker postpones new renders while free memory is low, or while memory or
disk I/O pressure reaches its limit. The System page in Admin Web shows the
unmet conditions, the measured values and when they were read. An Owner can
raise a pressure limit or turn a check `off`. Lowering it needs only write
access.

```sh
n624-latex admin system config set renderer_memory_psi_limit_percent 15 --reason "Host review" --yes
n624-latex admin system config reset renderer_memory_psi_limit_percent --reason "Restore host default" --yes
```

A high limit or `off` allows starts while the host is short of memory or its
storage is overloaded. See [start conditions](docs/runtime-resource-and-oauth-recovery.md#ホストの資源が不足した場合)
for the defaults, the scope of each check and troubleshooting.

New Jobs are accepted during a shortage and wait. To stop accepting them after
no Job could start for 30 minutes in a row, turn on the automatic limit. It is
off by default. Only an Owner can turn it off again or set a longer time.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
```

The limit ends by itself and never changes a maintenance mode that you set. See
[the automatic limit](docs/runtime-resource-and-oauth-recovery.md#長い資源不足で新規受付を制限する).

## Read the operating states

**System → Operating states** in Admin Web and `health` in
`n624-latex admin system status --json` show the services, the Worker, Docker,
the intake of new Jobs and the start of renders separately. Standby is a normal
stop. A render that waits for host resources starts by itself and is not a
fault. Optional Prometheus metrics are off by default and only available to
administrators of the host. See [operating states and metrics](docs/health-and-metrics.md).

When the Worker and render start are idle with no work waiting, check the
last measurement time on **System**. The Worker measures again before the
next render. If the reading is old while work is queued, check the Worker.
Server Setup warns when the required free memory is below the render memory
limit. The API still includes this advice in `rendering.admission.findings`.

On standalone servers, **System → HTTPS configuration management** shows
how to check automatic updates locally. With `admin:system:read`, use
`n624-latex admin system status --format text` for the same guidance or
read `httpsManagement` in JSON. The update helper checks policy, eligibility
and pending recovery. A busy or older helper, a settings mismatch or a
timeout gives `unavailable`. Wait at least ten seconds before retrying. Direct Gateway
routes only confirm the paths tested. A managed policy alone cannot
qualify the host for updates. Follow the [local checks](docs/standalone-ingress.md#admin-status-and-recovery)
before changing setup. Continue managing independent proxies separately.

## Backups

Owners can use `backup status`, `backup create`, and `backup verify` in
`n624-latex admin`. Run `backup status --format text` or choose the same command in the terminal menu to see the next systemd starts for backup, verification and system cleanup. When the server has the decryption key it verifies the latest local archive after successful creation. Without a local key, the server explains why it skips automatic checks. When the key returns or pruning fails after creation, an unchecked archive waits for the next check. If the server cannot determine the verification result, the status is unknown. Check the installed Updater and verify manually. Use `backup verify` to retry a failed check. Owners receive separate verification failures through the existing backup failure subscription. In JSON, each entry in `nextRuns` is a UTC timestamp, `null` if unscheduled or `waiting` if delayed. Older hosts may omit these fields. System cleanup is separate from archive pruning.

Use `backup retention` to see the schedule, destination
free space, latest local archive, and retention status, or to preview proposed
limits. `backup retention set` confirms the limits and prunes local
archives immediately. See the preview and confirmation commands in the
[backup and restore guide](BACKUP_RESTORE.md#local-retention).

### External font permissions

Open **Administration → Fonts → External font downloads** to save the
download policy. Use the row menu to disable or delete a shared font. If the font is in use, the menu explains why deletion is unavailable. Expand a font name under **Automatic updates** to see why updates are off. For manual uploads, desktop rows show dashes for the result and check time. Phones omit both fields. Google Fonts uses
a name search. Enter the GitHub repository and choose a release file. For Fontsource choose a family and subset. Selecting a family includes
every style and all linked collection names. Check the list after a lost reply
before trying again.

Read `GET /admin/api/v1/system/font-fetch-policy` with `admin:system:read`.
On new and upgraded servers without a saved policy, `enabled` and `allowUsers`
are false and only Google Fonts is selected. To save, send all three choices
and the revision you read in one `PATCH` to the same path with
`admin:system:write`. For example, the first save for administrators only can use

```json
{"expectedRevision":0,"enabled":true,"providers":["google-fonts"],"allowUsers":false}
```

Other provider IDs are `github-releases` and `fontsource`.
The server keeps unavailable sources in saved settings and omits them from
the response. If none remain available, downloads are off.
Select at least one when enabling downloads. Each save records the previous
and new settings in the audit log. Reload after a conflict or an uncertain
response. The read-only `fontsourcePaused` flag takes precedence after restore.
In the browser, Fontsource is for administrators only. In MCP, authorized regular users may explicitly select Fontsource for a search. Weekly updates exclude fonts owned by regular users.
The server checks these settings during downloads and before publishing a weekly update. Manual uploads and API key permissions are independent.

The [browser transfer contract](docs/font-fetch.md#browser-handoff) covers
personal and shared additions. Sharing requires an administrator to confirm
the inspected names and embedding restrictions. Everyone can read shared
files through TeX. See [host setup](docs/font-fetch.md#host-setup) for weekly settings, backup checks and rollback.

### Font update status

The setup terminal explains the defaults and host requirements. It does
not read your account or the current download policy. Check **Administration
→ Fonts → External font downloads** for the saved server settings.

Check account storage in **Fonts** in the app. Administration shows shared
font names and the last available update result. Expand the corresponding row for
your operation history. The shared list gives the font version. History
identifies active and previous versions by their role, without internal numbers.
For your saved preferences and quota, use
`n624-latex admin system font-updates --format text` or
`GET /admin/api/v1/system/font-updates` with `admin:system:read`.
Use the CLI output for the target ID and revision when saving preferences.
Even owners see only their own targets and account quota. Usage includes
pending preparation reservations. Remaining quota does not guarantee disk space.

Standard installations support file uploads without external downloads.
For weekly updates, allow downloads from the source and have the owner
enable the target and weekly normal updates. The server checks each family
automatically. Fonts owned by regular users are excluded from weekly updates.

Retirement requires 30 continuous days without references. The server confirms
that the backup creator has checked and published the archive and finished
reading fonts. That same archive must pass verification in the current
generation. An upload can still be running or have failed. Upload failures
still trigger notifications. See
[what the services supply](docs/font-fetch.md#what-the-services-supply).

Each target can show the last recorded reason
for deferral and the check time even if the operation is outside recent
history. Admin Web uses the browser’s time zone. The CLI and API use UTC. The check describes past conditions.
The server left the old version in place at that check. Before another deletion
attempt it checks safety again. A missing record tells you
neither whether retirement was deferred nor whether it would be safe.

If a storage change interrupted an update, the history shows the recorded
reason alongside the cancellation. A cancellation alone does not identify its cause.
A successful update stays in history after its version is removed. The entry
explains why you cannot roll back to it. The API marks it with `retired: true`.

Use the [Admin CLI](CLI_GUIDE.md#check-your-font-updates) or
`PATCH /admin/api/v1/system/font-updates` with `admin:system:write` to
save your preferences. Target enablement, weekly normal updates and security
updates are independent and default to off. Manual registrations are
excluded. A save preserves pins, selections and the Fontsource pause.

The API keeps the fixed `collection` value for compatibility. The CLI
labels it as fixed. Administration omits it and shows recorded deferrals. Check the family list for current browser access and automatic
update status. A past success cannot confirm current Worker readiness.
The panel shows up to ten targets and ten recent operations per target.
Each list indicates when older entries are omitted. Active and last good
revisions can be older than the displayed history. Open **Notifications** or use `n624-latex admin notifications list` for
existing notices. Only owners see font alerts.

### Fontsource after restore

If **Fonts** shows a Fontsource pause, select **Check stored Fontsource files**.
The server rehashes remaining files locally. A mismatch or missing required
file blocks confirmation. Do not edit files or database rows to clear the pause.

Records made after the backup may be missing. For a versioned file with
no remaining record, the next download that passes inspection counts as
its first. Every surviving hash still has to match. Existing fonts, saved
documents and other sources are unaffected.

An administrator or owner can select **Lift the Fontsource pause** once,
or use the [CLI](CLI_GUIDE.md#fontsource-after-restore) instead. Both steps
require the same session with CSRF protection or the same administrator key
with `admin:system:write`. Read-only mode and lockdown block both steps.
If the response is lost, check System before starting a new review.
The change records `fontsource.continuity.confirmed` in the audit log.
It clears only the restore pause. Existing [download permissions](#external-font-permissions) still apply.

## External sign-in requests

In **Administration → Users → Create user**, copy the site address. Ask the
person to open it, sign in and choose **Request access**. If requests are off,
use **Add with an identifier** and enter the verified subject. When password
sign-in is enabled, the password form comes first.

Verify the person through an independent channel. **Details** shows the
issuer and subject. Approve with a role or decline. Only owners can grant
owner access or link a sign-in to an existing active user. Search by name or
email and confirm the account. A matching email never selects it. Linking
grants all the rights of that account. After approval, sign in again.
In the terminal menu, check the sign-in provider, provider ID, request time and role before typing lowercase `y`. The review distinguishes creating an account from linking one. If two accounts share a name and email, check the user ID. Scripts specify the user ID for linking.

```sh
n624-latex admin users requests list
n624-latex admin users requests approve "$request_id" --role user --yes
n624-latex admin users requests approve "$request_id" --user "$user_id" --yes
n624-latex admin users requests decline "$request_id" --yes
```

The queue holds up to 500 requests. At most 60 new requests per hour and
one per identity per hour are accepted. Requests expire after 14 days.
Declining blocks resubmission for 7 days. Manual registration remains possible.

## Outbound font requests

Fontsource requires [download permission](#external-font-permissions),
administrator access and a cleared restore pause. Check licence terms,
font inspection and Worker isolation before enabling it. These
[Fontsource destinations](docs/font-fetch.md#fontsource) use HTTPS on port 443.

| Host | Purpose |
| --- | --- |
| `api.fontsource.org` | List families and read metadata for a selected font. |
| `data.jsdelivr.com` | Check the package file size and SHA-256. |
| `cdn.jsdelivr.net` | Download the exact reviewed file under `/npm/@fontsource/` or `/npm/@fontsource-variable/` at a fixed package version. |

The installed service requests files for an administrator’s selection or
an eligible weekly update. Rendering and user documents cannot
trigger requests. These hosts can see the server IP and requested path.
Requests carry no credentials, installation name or telemetry and follow
no redirects.

Fontsource files are unsigned. The server retains the first inspected
SHA-256 for each versioned package file and rejects changed bytes. Preserve
these records with the database.
