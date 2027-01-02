---
slug: server-setup
category: Self-hosting
title: Server setup wizard
description: Configure authentication, HTTPS, and execution limits on a prepared server from a browser or terminal.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "11f9e29a72cc"
translatedFrom: "8d2377fb6e50"
---

## Choose a setup procedure {#どの手順を使うか}

For a new installation, [prepare the server](/en/docs/self-hosting/#準備するもの), then open the wizard in a **browser**. On an existing server, use the same wizard to change sign-in methods or execution limits.

- Run `sudo /usr/bin/n624-latex server setup --plan` on the server to check required packages and free space. Address any missing requirements and rerun it.
- Initial setup has five steps. After installation, check status on the overview and apply one group of settings at a time. Use `--ingress` to open Network and HTTPS directly. Automatic checks do not extend the session. It closes after 10 minutes of inactivity or 30 minutes in total.
- If Docker reports missing kernel modules on a minimal host, follow the instructions shown and retry. For example, if `nf_tables` is required, an administrator runs `sudo modprobe nf_tables`.

## Open the wizard in a browser {#ブラウザで開く}

Connect over SSH using the non-root deployment account and run the command below. **Keep the terminal open until setup finishes.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. On a new installation, review the preparation plan and enter `PREPARE` to proceed. Wait for the signed release download, service setup, and initial TeX runtime build and verification.
2. Copy the one-time URL shown in the terminal. It is valid for **5 minutes**.
3. Open the URL on the server or use **SSH port forwarding** to reach the same port from your computer. For example, if setup shows port `41234`, run the following command in a second terminal on your computer, then open the wizard’s URL in your browser.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Keep the setup URL private. Do not expose the setup port to the internet or through a reverse proxy.

## Preview and apply settings {#プレビューから適用まで}

1. **Choose how to expose the service and sign in.** For a new installation, configure HTTPS and the first owner account. Enter passwords and OIDC client secrets in their dedicated hidden fields.
2. **Review the changes.** Check the changed settings, affected services and any sessions that will be invalidated. If the target sign-in method needs an Owner credential, the wizard prompts for it and prepares it before applying the switch.
3. **Apply the settings.** Wait for services to start or restart.
4. **Sign in and create a PDF.** Use a separate browser window to [verify the installation](/en/docs/self-hosting/#導入完了の確認).

To enable both password and OIDC sign-in on a new installation, first register the owner with a password, then add the OIDC `issuer` and `subject` to that owner. In the execution limits, the memory startup threshold is the free RAM required before a job starts. The running memory limit is the RAM the container may use.

On by default for Access, off for OIDC. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Approval links only the verified identity. Sending a request requires the exact origin and creates no session.

If the wizard warns that it could not write to the audit log, check the operation result. A missing log entry does not undo an applied change.

On an existing standalone server, open **Update setup-managed HTTPS configuration** in the browser overview or terminal menu. You can turn updates off or back on for verified dedicated Nginx settings. An older file without a record needs an exact match and one administrator confirmation. Leave it unconfirmed if you manage it yourself. Any change you approve applies to future updates. The running Nginx configuration stays the same.

[Admin Web](/admin/system/) — **HTTPS configuration management**

`n624-latex admin system status --json` shows HTTPS management status. If the update helper cannot verify the current state, the result is `unavailable`. A `managed` policy alone does not authorize automatic updates. Keep managing your own proxy separately.

- Check policy on the server — `sudo n624-latex server config ingress-policy status --format text`
- Check after setup stops unexpectedly — `sudo n624-latex server config status`
- Only if setup needs recovery — `sudo n624-latex server config recover`

If a reload is pending or records conflict, stop and keep the records for local review.

## Review an interrupted change {#中断した変更を確認する}

- If the browser or another connection drops after you start applying settings, first check the result of the same operation.
- If the wizard process itself stopped, restart it for the same target and choose **Recover** in the browser or from the terminal menu. If the owner is already registered, setup uses the existing registration and resumes at confirmation. Configuration recovery does not roll the database back to a previous backup.
- Recovery files may contain TLS or OIDC secrets. Leave them unedited. When requesting support, provide only the displayed error code and the stage where it occurred.

## Open the wizard in a terminal {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Open a category and select the items you want to change. Press Enter to keep a value. Return to the menu to review your changes. To use automatic LAN HTTPS, select it in Network and HTTPS.

First setup shows requirements and free space. You can register the agent or skip it. On an installed server, check readiness and update recovery, manage the agent or choose local recovery. Review the target before typing `APPLY`. Revoking all external keys also disables render keys. In `n624-latex admin`, choose `tex` → `history` for reasons and results.

In a terminal, omit `--approval` for `config apply`, HTTPS relay changes and ticket key rotation or removal. Review the plan and type `y` to apply. For `restore apply`, type the exact backup name.

After an interrupted restore, choose `RECOVER` in the restore menu and type `RECOVER` to confirm, even if the archive list cannot load.

### Non-interactive setup {#non-interactive-server-settings}

Use the non-interactive commands for initial custom HTTPS or Cloudflare setup and to change authentication, publication, Runtime limits or idle policy. Check the schema, review the diff and impact, then set `approval` to the returned ID and repeat the same change.

For [initial setup](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`), omit `--reason`. This example changes the queue limit on an existing server.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

JSON is the default. Use `--format text` for tables. Exit codes are 0 for success, 2 for invalid input or approval, 3 for authentication or permission, 4 for operation failure and 5 when recovery is required. After an interruption, check `server config status` and use `server config recover` if needed. Use `server auth prepare-owner` to prepare the Owner before switching methods. Supply secrets through stdin or private files. [Initial setup, private input and JSON reference](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Interactive sign-in recovery {#interactive-auth-recovery}

Use `server auth oidc status` to check OIDC secrets. In a terminal, start `server auth oidc confirm --owner-id ID` before signing in again as owner. Use `server auth oidc discard` to delete the previous local copy. If a secret leaks, revoke it at the provider immediately. Discard the retained copy locally.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Use a private, unrecorded root terminal. For OIDC, disable edge logging of bodies, queries, headers and responses first. Type `POLICY` for the previous sign-in policy or `RETAINED` for the confirmed previous OIDC secret. Input is hidden. `Ctrl+C` cancels before approval.

**OIDC**  In a private window, open `/login/recovery/` on the trusted public site. Verify the HTTPS host and port before entering the one-time code. Check the provider address before signing in.

### Change the queue limit on a running server {#稼働中のキュー上限を変更する}

Use `system config` to see each setting's effective value, source, host default, unit, and allowed range. For example, to limit all unfinished jobs, including queued and running jobs, to 50, run these commands.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

To clear the override and restore the host default, run this command.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Settings](/admin/settings/) → **Maximum queue length** → **Edit**. To clear an override, choose **Return to host default**, enter a reason, and confirm. Setting and clearing an override require write access to the admin API. Only an owner can raise a limit.

In Administration → Users, open **Usage and limits** to see storage and unfinished Jobs, their limits and where they come from. Only owners can raise limits, including by a reset. Lowering a limit keeps files and accepted Jobs. Users can check their limits in Storage or with `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Conditions for starting a render {#start-conditions}

Before a render starts, the Worker checks free RAM, memory pressure, disk I/O pressure and free storage. While any of them falls short, new jobs stay queued. They start automatically once all conditions are met. Running jobs continue. The checks do not reserve memory or change the memory limit of a running render.

Pressure (Linux PSI) is the share of the last 10 seconds during which all active tasks were stalled waiting for memory or disk I/O. The default limits are 10% for memory and 50% for disk I/O. Enter a percentage above 0 and up to 100, or `off` to skip that check. The free RAM check still applies.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

The key for memory pressure is `renderer_memory_psi_limit_percent`. With a high limit or `off`, work can start while the host is short of memory or its storage is overloaded. Rendering can then slow down other services or run out of memory. Only an owner can raise a limit or turn a check off. On hosts without PSI support, these checks are skipped.

Scheduled backups, scheduled TeX updates, automatic image cleanup and extra cleanup passes for expired files also check this load before they start. A backup and image work also avoid starting at the same time. A scheduled backup waits up to 30 minutes. TeX updates and image cleanup wait up to 24 hours. After that they start even under load, but a TeX update reports an error if free storage is still too low. Extra cleanup passes are left to the hourly cleanup, which always runs. Security updates, recovery, application updates and work that you start manually do not wait. The [System page](/admin/system/) lists waiting tasks and the reasons.

### Operating states and metrics {#operating-states}

The **Operating states** panel on the admin web System page and `health` in `n624-latex admin system status --json` show the services, the Worker, Docker, the intake of new jobs and the start of renders separately.

- Standby is a normal stop. The next request or job starts the service.
- While host resources are short, renders wait and start on their own once the resources recover. This is not a fault, and no service needs a restart.
- **Not checked** means that there is no current information. Docker is checked only when the Worker uses it.

The server can also provide Prometheus metrics for a monitoring system. They are off by default. Once enabled, only administrators of this host can read them through a local socket. They are not available on the website or through the API. The server keeps no history and sends nothing out. Applying the setting restarts the Worker.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

See [operating states and metrics](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md) for the meaning of each value, an example for the Prometheus node exporter and the limits.

### Build with Image Manager {#runtime-builder}

Off by default. Prepare the builder before enabling it. The active Runtime stays in use. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Keep older rendering images for previews {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Turn this off to save space. If the original image is gone, new previews use the current image and may look different. Saved PDFs and existing previews stay unchanged.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Limit new jobs during a long shortage {#shortage-limit}

By default, the server keeps accepting jobs during a resource shortage and lets them wait. You can also have it stop accepting new jobs once no job could start for a set number of minutes in a row. Enter 5 to 1440 minutes. The default `0` turns this off.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

While the limit is active, new jobs, new draft previews and retries return `503 RESOURCE_SHORTAGE`. Accepted jobs keep waiting, and you can still check or cancel jobs and download results. The limit ends when a reading shows that work can start, when resources cannot be read, or when there has been no reading for two minutes. It becomes active again only after the full time has passed. Maintenance modes are separate, and the limit never changes them.

The [System page](/admin/system/) shows whether the limit is active. Only an owner can set a longer time or turn the limit off. The 30 minutes above are an example, not a measured recommendation. Observe **Waiting time** on that page and choose a time longer than the usual shortages on your host.

### Render and Source retention {#render-retention-controls}

**Apply retention to existing data** — `POST /system/retention`, `admin:jobs:write`

- **Data to change** — Outputs (`outputs`) / Input files (`sources`)
- **Applies to** — One user (`--user <user-id>`) / All users

In Administration, you can skip a page without changing any deadlines. If you confirm, only the deadlines counted on that page change. If the data changes before you confirm, review the same page again and confirm the new plan.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Change hours and long-term storage under user limits. Only an owner can extend history retention, including by reset.

- Next cleanup — Input history retention (`source_history_retention_days`), Audit log retention (`audit_log_retention_days`).
- New projects (`project_output_mode`) — Timed `timed`, Final version only `final`, Selected conversions `individual`, Latest successful conversion `latest`, All successful conversions `all`
- Allow users to keep conversion results without expiry (`allow_project_artifact_pinning`) — Yes `allow`, No `deny`

If server or user settings block indefinite storage, new projects start with timed results regardless of the default.

Use `--user` for a user limit within the server limit. Set `allow_project_artifact_pinning` to `deny` to block new holds. Existing holds remain. Only an owner can lift the ban.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

Open [Settings in Admin](/admin/settings/) to review the active settings and preview changes, or use `n624-latex admin system config preview <key> [value]`. Adjust one-off and Project artifact retention and one-off Source retention separately. New Jobs record these settings at admission. Draft previews also record their retention settings at admission. Applies to newly accepted jobs. When older records lack a stored retention value, cleanup uses the host default. See [render retention and active downloads](/en/docs/api/#render-retention).

### Older releases and manual installations {#旧版-手動配置の場合}

> [!DETAILS] Run server-setup.mjs directly
>
> For a server prepared without APT using a dedicated user, Node.js, rootless Docker, and a verified release manually installed at `/opt/latex-renderer/current`, invoke `server-setup.mjs` directly. See [manual self-hosting instructions](/en/docs/self-hosting/#現在の提供状況) for an unprepared server.
>
> | Task                                                    | Startup argument | Requirements                                                                              |
> | ------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------- |
> | Change existing authentication or execution limits      | `--existing`     | Registered owner and healthy running services                                             |
> | Configure the installation and register its first owner | `--initial`      | Prepared release and runtime, with no production configuration or database yet            |
> | Change managed dedicated HTTPS                          | `--ingress`      | Existing dedicated standalone HTTPS. Migration from shared Nginx is a separate operation. |
>
> - **Open the terminal interface**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Open the browser interface**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

For implementation details, see the [wizard input and recovery specification](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).

## Ticket signing keys {#ticket-keys}

Rotate keys in server setup. `server setup --web` / `server setup --cui`. Allow a few minutes for API restarts. Running renders continue. Normally, remove the old key after 35 minutes. If it leaked, an owner should revoke it now under Administration → System. This ends its open tickets.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Recovery pending — `sudo n624-latex server config recover`

## Font settings and requirements {#font-status}

On an existing server, the **Font settings and requirements** terminal menu option explains how to check updates.

**Sign in as an administrator → [Fonts](/admin/fonts/) → External font downloads**

External downloads are off by default. Only Google Fonts is preselected. With downloads off, users can still add personal fonts from local files and administrators can add shared fonts.

Select **Allow downloads** and choose the sources. To include regular users, select **Allow regular users to download fonts too** before saving.

An administrator allows downloads from the source. The owner enables the target and weekly normal updates. Safety checks run automatically. Pinned versions and pauses after restore stay in place.

Old versions stay protected for 30 days after the last reference is removed. The server checks that backup creation, inspection and publication are complete and that the backup process has finished reading fonts. The same archive must pass verification in the current generation.

The server does not wait for the upload to finish before removing old versions. Upload failures still trigger notifications.

To check your own update targets and history, run this command with your own admin key. The key needs `admin:system:read` permission to read system information. The fixed value for removing old versions does not show whether the server is currently removing them.

`n624-latex admin system font-updates --format text`

## Notification delivery {#notification-delivery}

Delivery is off by default. After installation, the host owner can select events per destination in the browser or terminal, save and send a test. Use HTTPS with an HMAC key of at least 32 characters or SMTP. For SMTP, choose TLS from the start (usually port 465) or STARTTLS (usually port 587).

Choose each font event separately. Messages omit personal font names, filenames, documents and projects.

Select events. Leave all destination fields blank to keep the saved destination. Replacing or disabling it clears pending messages. If you keep the destination, only pending messages for deselected events are deleted.

Tests use the saved destination. Apply changes to that channel first. Check the ID before confirming. It changes when you replace the destination and reveals no address.

Queued means the server accepted the test. Check the destination for receipt. If acceptance is uncertain, check delivery status in Admin Web under Notifications before retrying.

If the saved destination or events for this channel change during review, setup cancels the save, disable or test request. Reopen notification delivery and check the current settings.

The server sends openings and resolutions and tries up to five times. Owners can check failures and queue counts, correct the settings and send a test.

**Webhook (JSON)**

| Field | Meaning |
| --- | --- |
| `id` | Event ID |
| `kind` | Notification type |
| `state` | State |
| `severity` | Severity |
| `time` | Event time |
| `text` | Message |
| `link` | Link to notifications |
| `backupFailure` | [Failure reason (optional)](/en/docs/backups/). Example — `data_growth` (The data grew during the backup) |
| `nextBackupAt` | Next automatic backup (UTC, optional) |

Only `backup_failed` events in the `opened` state can include the last two fields.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
