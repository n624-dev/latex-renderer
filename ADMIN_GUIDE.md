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

Use `GET /admin/api/v1/audit-logs?view=operations&outcome=failed` for one row per operation. The default view and encrypted JSONL export keep separate events. Match the completion’s `metadata_json.requestId` to the original ID after parsing the metadata. Exported outcomes reflect evidence available at export time. Later results are appended separately.

The Web UI covers dashboard/client registration, users, service accounts, API keys, jobs, worker control, maintenance, and audit logs. Admin CLI remains available for automation and advanced remote operations. Admin Local remains for break-glass recovery when network or Access authentication is unavailable.

Run `n624-latex admin notifications list` to review server problems. Only owners see backup, recent font failure and delivery notices. Open **Administration → Notifications** or run `n624-latex admin notifications list --all` for destination status and queue counts. Delivery is off by default. A host owner can choose events, configure one HTTPS webhook and one SMTP recipient, or send a fixed test in [server setup](docs/public/en/server-setup.md#notification-delivery). Marking a [notification](docs/notifications.md) as seen updates the shared record. It does not resolve the problem.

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

Open **New job** in Jobs or **Register input files** in Sources. Choose a ZIP
or use the folder picker if your browser offers it, then review the contents.
Select the render key for the user who will own the Source. **Render now** is
checked by default. Select the documents to render, or clear the checkbox to
register the Source for later. The results link to the Source and any Jobs
created. To render later, open the Source and choose **Convert this input**.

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
name and prefix. Open **Details** to verify the key ID, service account, and
scopes. Click **Revoke** on that row and confirm with **Revoke**. Then choose
**Issue API key**, select the service account, key type, and intended scopes,
enter a name, and click **Issue**. Use **Copy and close** to capture the secret.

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
`n624-latex admin`. Run `backup status --format text` or choose the same command in the terminal menu to see the next systemd starts for backup, verification and system cleanup. Verification is manual by default. In JSON, each entry in `nextRuns` is a UTC timestamp, `null` if unscheduled or `waiting` if delayed. Older hosts may omit these fields. System cleanup is separate from archive pruning.

Use `backup retention` to see the schedule, destination
free space, latest local archive, and retention status, or to preview proposed
limits. `backup retention set` confirms the limits and prunes local
archives immediately. See the preview and confirmation commands in the
[backup and restore guide](BACKUP_RESTORE.md#local-retention).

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
The CLI takes a user ID for linking.

```sh
n624-latex admin users requests list
n624-latex admin users requests approve "$request_id" --role user --yes
n624-latex admin users requests approve "$request_id" --user "$user_id" --yes
n624-latex admin users requests decline "$request_id" --yes
```

The queue holds up to 500 requests. At most 60 new requests per hour and
one per identity per hour are accepted. Requests expire after 14 days.
Declining blocks resubmission for 7 days. Manual registration remains possible.
