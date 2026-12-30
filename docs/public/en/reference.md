---
slug: reference
category: Operations and development
title: Operations and developer reference
description: Look up client storage and recovery behavior, MCP authentication, and migration procedures for older releases.
navOrder: 90
updated: "2026-12-30"
since: "v1.0.0"
revision: "11d6de7baadb"
translatedFrom: "568277fbfeac"
---

## Artifact storage and recovery {#成果物の保存-復旧の仕様}

> [!DETAILS] Specifications and procedures
>
> - **Atomic directory replacement.** The CLI and Local MCP keep paths such as `.render/result.pdf`, `job.json`, and previews stable. They verify every advertised size and SHA-256 and switch directories only when the complete set is ready. The directory may be briefly absent during the switch. External programs should read it after the command finishes.
> - **Automatic recovery.** A sibling directory named `<output-name>.latex-renderer-state` holds recovery state and is automatically excluded from source collection. Temporary data is removed on normal exit. After a forced exit, the next download restores the old set if the switch was uncommitted or retains the new set and cleans up the old one if committed. Leave the state directory in place during processing and before recovery.
> - **Locking and anomaly detection.** Concurrent saves to one destination stop with `OUTPUT_BUSY`. Elapsed time alone cannot displace an active process, and a reused PID causes a safe stop. Damaged metadata, unknown files, and external links require review before cleanup.
> - **User files and operating limits.** Ordinary user files are copied into the new set. If an edit is detected during download, publication stops and the edit is preserved. Use a dedicated destination when possible. Old and new sets are each limited to 1 GiB and 10,000 entries. Allow space for both sets and temporary files. Only local filesystems are supported. Paths containing symbolic links, hard links, or mounts from another filesystem are rejected. Locking on network shares and full atomicity during power loss are outside the guarantees. On Windows, an open file that blocks replacement leaves the old set intact.

## Web authentication boundaries {#web認証の境界}

> [!DETAILS] Specifications and procedures
>
> Server-side sessions protect `/app/`, `/admin/`, and their APIs. These paths are excluded from the public search index. Ordinary users can access `/app/`. Only admins and owners can access `/admin/`. Identity is based on the external provider’s `issuer + subject` or the password account’s `login name`. Email addresses and display names are unsuitable as authentication keys. ZIP uploads, jobs, artifacts, and TeX compilation are handled by the server-side renderer.
>
> > [!NOTE]
> > The browser does not persist short-lived job tickets. It obtains fresh tickets from the server-side session when needed. Never copy or share session cookies, CSRF tokens, or short-lived tickets.

## Remote MCP registration and diagnostics {#remote-mcpの登録-診断}

> [!DETAILS] Specifications and procedures
>
> - **Dynamic client registration (DCR).** Incomplete or inactive registrations are normally cleaned up after 30 days. Registrations referenced by valid authorization codes or token families are protected. The overall limit is 10,000. If cleanup causes `invalid_client`, register again from the AI client. Standard DCR requests may omit the client name. Name and redirect URI validation still apply.
> - **Temporary authorization requests (schema 20).** Requests interrupted by browser sign-in are saved under a short random ID so the server can restore the request without embedding a long OAuth `state` in the return URL. Requests expire after 10 minutes and can be used once when the authenticated browser and dedicated cookie match. Parallel tabs use separate IDs. The limits are 1,000 requests overall and 8 continuation cookies per browser. At capacity, the server returns `503` and preserves existing requests. The database stores only ID and cookie hashes. Restarting or restoring a backup does not extend expiration.
> - **IP rate limits and source headers.** DCR permits 10 registrations per trusted source IP in 15 minutes. Clients sharing a proxy egress IP share the limit. From the 11th request, the server returns HTTP `429`, `temporarily_unavailable`, and `Retry-After`. Invalid registration metadata does not consume quota. Missing or invalid source IPs return `503` so the operator can correct the proxy, without pooling unidentified clients. Keep the backend on loopback and configure the proxy to overwrite `X-Latex-Renderer-Client-IP` with the actual source IP. Arbitrary `X-Forwarded-For` values are ignored. The Cloudflare route also handles `CF-Connecting-IP` inside its trust boundary.
> - **Administrator connectivity check.** The command below tests public discovery and the `401` Bearer challenge without sending credentials, changing configuration, following redirects, or printing bodies, cookies, or secrets.
>   ```sh
>   node deploy/scripts/check-remote-mcp.mjs https://your-renderer.example
>   ```
> - **Correlating logs.** A `200` discovery response and a `401` challenge verify only those stages. For login or ChatGPT tool discovery failures, correlate the stage, time, and `X-Request-ID` with `remote_mcp.http_result`, `remote_mcp.oauth_stage`, `remote_mcp.protocol_error`, and `remote_mcp.rpc_result`. Keep OAuth codes, tokens, cookies, PKCE verifiers, source data, and user IDs out of logs and issues.
> - **Authentication succeeds but action discovery fails.** Check `initialize`, the initialization notification, and `tools/list` separately after token issuance. A JSON-RPC `error` is a failure even with HTTP `200`. `remote_mcp.rpc_result` records HTTP status, success classification, protocol version, tool count, response size, and the basic shape of the list. The inspection buffer is limited to 256 KiB. Larger responses are marked `inspection_limited` and pass through unchanged. An SSE response or a `405` to `GET` alone does not establish a fault. Check `Accept`, `Content-Type`, protocol negotiation, and whether requests reach the server through the proxy. External OIDC, Cloudflare policy, and a real ChatGPT account require separate verification in the deployed environment.

## MCP results and resources {#mcpの結果とresource}

> [!DETAILS] Specifications and procedures
>
> Remote MCP responses have three layers.
> 1. **Standard `content`** includes the source ID, job ID, status, offset, cursor, availability, and bounded diagnostics needed for the AI’s next decision and tool call. Clients that lack `structuredContent` or custom resource support can still create, correct, and rerender a document.
> 2. **`structuredContent`** contains the full validated machine-readable result object.
> 3. **MCP resources (`latex-renderer://jobs/...`)** carry larger outputs such as the PDF, complete `compile.log`, raw JSON, `svg/manifest.json`, and `svg/objects/*.svg`. Only the same OAuth owner can read them, subject to ordinary artifact size and retention limits. All layers exclude API keys, OAuth tokens, tickets, source text, and raw base64.

## CLI waiting and retries {#cliの待機と再試行}

> [!DETAILS] Specifications and procedures
>
> While waiting for a job, the CLI retries temporary HTTP `502`, `503`, `504`, and invalid JSON responses only for status checks on the same job. It retries **up to 5 times** after 1, 2, 4, 8, and 8 seconds without extending the overall timeout. Job creation, uploads, token renewal, and artifact verification are not retried automatically. Authentication and authorization errors are returned immediately. A CLI wait error may leave the server job running.
>
> While a job waits for server resources, status checks become less frequent. Normally, the CLI and Local MCP check every second and web pages every 1–4 seconds. During a wait for resources they check every 3–5 seconds, and once the wait exceeds 2 minutes, every 10–15 seconds. The delay varies within each range. A hidden web page uses the next longer range, and a hidden editor pauses its checks. The start or end of processing can therefore take up to 5 seconds to appear, or up to 15 seconds after a 2-minute wait or on a hidden page that is waiting for resources. Checks return to the normal interval once a status change is seen. Showing the page again, refreshing it, or canceling the job triggers an immediate check. Deadlines stay the same. Remote MCP does not wait and returns the current status on each call.

## CLI JSON format {#cliのjson形式}

> [!DETAILS] Specifications and procedures
>
> With `--json`, standard output uses the following formats. Responses exclude API keys, `uploadTicket`, and `jobTicket`.
>
> - **Success (exit code `0`)**
>   ```json
>   {
>     "success": true,
>     "command": "auth.status",
>     "result": { "configured": true }
>   }
>   ```
> - **CLI or API error (exit code `1`)**
>   ```json
>   {
>     "success": false,
>     "command": "auth.login",
>     "error": {
>       "code": "INVALID_API_KEY",
>       "message": "Input is not a render API key",
>       "status": 400
>     }
>   }
>   ```
>   When Job admission is uncertain, render errors include `admissionUncertain` and `idempotencyKey`, plus the relevant Source, saved revision, or retry target identifiers. When a Job ID is available, `jobId` and `lastStatus` let you continue checking the Job. A null `lastStatus` means the client has yet to read its status.
> - **Completed job with an error such as failed LaTeX compilation (exit code `2`).** Returns `success: false` with job information and saved paths in `result`.

## Migration and special recovery procedures {#旧版からの移行と特殊復旧}

When upgrading from v1.7.4 through v1.7.8, run preflight and upgrade the Updater first. [Before upgrading](/en/docs/updates/#update-preflight)

> [!DETAILS] 履歴資料　Migrate an older updater or recover from extraction errors
>
> ### Prerequisites for upgrading older versions (≤ v1.6.9) {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> No in-place upgrade is covered for v1.0.0–v1.1.6 / v1.3.0. Keep the old host and its data intact. [Set up a separate server](/en/docs/self-hosting/#初回導入の順序).
>
> **v1.2.x / v1.3.1–v1.3.3** — Node.js 24, Corepack, `/usr/local/bin/gh` ≥ 2.98.0 (root:root, 0755)
>
> In `/etc/latex-renderer/update-manager.env`, set `UPDATE_DEPLOY_USER` to an existing non-root account with deployment credentials and a different UID from `latex-renderer-update`.
>
> When deploying v1.3.3–v1.3.4, the deployment account must be able to run `$HOME/.local/share/pnpm/bin/pnpm` at version `11.24.0`.
>
> **v1.2.x / v1.3.1–v1.3.9** — Install these packages before the first update. v1.7.3 requires `/usr/bin/bsdtar`.
>
> ```bash
> sudo apt-get install acl libarchive-tools unzip
> ```
>
> **v1.2.x / v1.3.1–v1.6.9** — Use the commands below to create and verify the backup instead of using the Admin interface.
>
> Before each step, save storage and configuration separately. Verify the new archive from `BACKUP_DIRECTORY` with the trusted installed version. Wait for `restore_test.completed`. v1.2.x backs up only SQLite.
>
> ```bash
> sudo systemctl start latex-renderer-backup.service
> sudo journalctl -u latex-renderer-backup.service -n 10 -o cat
> ARCHIVE=/path/to/backup.tar.age  # backup.completed → file
> sudo BACKUP_AGE_IDENTITY_FILE=/etc/latex-renderer/secrets/backup-age-identity \
>   /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/restore-test.mjs "$ARCHIVE"
> ```
>
> **v1.2.x (User=root) → v1.3.3**
>
> Use the [v1.3.3 server distribution](https://github.com/n624-dev/latex-renderer/releases/tag/v1.3.3) for this one-time migration. As a regular user, follow [Download and verify the release](/en/docs/self-hosting/#v1-6-9をダウンロードして検証), setting `version=1.3.3` and `asset="latex-renderer-server-$version.tar.gz"`. Stay in the same terminal to reuse the `bundle_root` set during verification and extraction.
>
> ```bash
> VERSION=1.3.3
> sudo sh "${bundle_root:?}/deploy/scripts/bootstrap-update-manager-transition.sh" "$VERSION"
> ```
>
> **v1.3.1–v1.3.2 → v1.3.3** — Admin Web → Updates → `1.3.3` (v1.3.1 + `/usr/local/bin/pnpm` 11.24.0)
>
> The web interface and API receive neither sudo privileges nor GitHub tokens.
>
> **v1.3.3** — `User=latex-renderer-update`, `ActiveState=active`
>
> ```bash
> readlink -f /opt/latex-renderer/current
> systemctl show latex-renderer-update-manager.service -p User -p ActiveState
> ```
>
> [Updates](/en/docs/updates/#正式版を適用する) → v1.3.4 (`bootstrap-v1`) → v1.7.3 → v1.7.4 → [APT](/en/docs/updates/#update-preflight)
>
> ### GNU tar extraction stops with Function not implemented {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> On Ubuntu systems where GNU `tar` uses `openat2`, the updater’s `RestrictSUIDSGID=true` setting can cause nested archive extraction to fail with `ENOSYS` (Function not implemented). The fixed updater retains GNU `tar` inspection and signature verification, then extracts with `/usr/bin/bsdtar` into an empty private staging directory without importing owners, ACLs, or extended attributes. It keeps `RestrictSUIDSGID` enabled and preserves the system `tar`.
>
> The old updater can fail while unpacking its own fix. First confirm there are no active operations, the application and database are healthy, and an encrypted backup has been verified. Then use the installed `bootstrap-v1` to **update only the independent updater to a published release containing the fix**. This check and any permitted rollback to v1.7.4 require a supported, root-owned regular executable at `/usr/local/bin/gh`.
>
> ```bash
> sudo apt-get install --no-install-recommends libarchive-tools
> VERSION=1.7.3
> sudo /usr/local/bin/node \
>   /opt/latex-renderer/updater/bootstrap-v1/updater-bootstrap.mjs upgrade "$VERSION"
> ```
>
> Check the new updater version and `ready` / `pending=false`, then apply the same version to the application with the normal web or Admin CLI `update apply` operation.
>
> The `v1.4.0-rc.3` updater has a known issue where a bundle copied as root retains non-root ownership, causing `Release extraction requires a private regular bundle`. Keep the checks enabled, update only the updater to a newer published release containing the ownership fix, then apply the application. To test extraction under root and systemd separately, run `sudo /usr/local/bin/node deploy/ci/restricted-release-extraction.mjs`.

> [!DETAILS] Investigate locks on updates or TeX changes
>
> ### The mutation lock is busy {#mutation-lockが使用中と表示される場合}
>
> `MUTATION_LOCK_BUSY` prevents application updates and TeX changes from running concurrently. Wait for active work to finish. **Never delete `/run/latex-renderer/mutation.lock` itself.** Doing so allows two independent locks to coexist. If the error occurs during internal TeX runtime restoration within an application update, it may be self-contention. Inspect logs and stopped services before trying again.
>
> Only when no operation is running and logs show the previous operation completed, stop both managers and inspect the process holding the lock.
>
> ```bash
> sudo systemctl stop latex-renderer-image-manager.service \
>   latex-renderer-update-manager.service
> sudo fuser --verbose /run/latex-renderer/mutation.lock
> ```
>
> Terminate the process and restart the managers only after confirming it is an orphaned lock helper from a completed operation.
>
> ```bash
> sudo fuser --kill /run/latex-renderer/mutation.lock
> sudo systemctl start latex-renderer-image-manager.service \
>   latex-renderer-update-manager.service
> ```

## Renderer identity in earlier release candidates {#過去rcのrenderer識別情報}

> [!DETAILS] 履歴資料　v1.3.4 release candidates
>
> The update from `v1.3.4-rc.3` to `v1.3.4-rc.4` failed before the service switchover because the renderer identity hash began covering 6 files instead of 5. For this migration, use `v1.3.4-rc.5`, which includes compatibility information for the old version. The full distribution checksum and provenance signature also verify the added file.

## Updater execution environments {#updaterの実行領域}

> [!DETAILS] Specifications and procedures
>
> The Update Manager separates the root-owned `verified` tree containing the verified release, the non-root `build` tree for dependency installation and builds, and the root-owned `assembly` tree containing only allowed outputs. Root always runs the verified deployment script from `assembly`. Operations such as Cloudflare publication under the deployment user use a temporary `deployment-build` copy after root checks. Rollback follows the same rules.

## Windows installation paths and protection {#windowsの配置と保護}

> [!DETAILS] Specifications and procedures
>
> Changing the installation path on Windows moves the default command directory to its `bin` subfolder. Set `LATEX_RENDER_BIN_DIRECTORY` to place managed launchers elsewhere. The user PATH and Local MCP both use this location. Setup preserves existing alternative launchers. `setup repair` can correct the previous installation’s recorded path while retaining the old PATH entry for other programs. Use an absolute path without semicolons, quotes, or control characters. If `--open` or GUI launch cannot open a viewer or browser, the saved PDF remains available.

## Saved project sharing and retention {#保存プロジェクトの共有-保持}

> [!DETAILS] Sharing and retention rules
>
> - The web app (`/app/`), CLI, public API, Local MCP, and Remote MCP share each user’s saved projects and immutable revision history. Multiple API keys or service accounts belonging to the same user can view and update them. Temporary source and job workflows can operate independently of projects.
> - A revision is identified by its input, main document, engine, and output formats. Revisions with different output formats may share input. Outputs chosen in **Convert again** apply only to that run. Choose the initial settings to use the revision’s stored formats.
> - **Project deletion.** Once deletion commits, the project disappears. The same transaction removes its draft, clears revision change descriptions and PDF review notes, and removes document conditions that no change or review references. Referenced condition text and the revision, review, and audit records are retained. For projects deleted before migration 034, scheduled cleanup applies the same scrub to up to 100 projects per run.
> - **Source files and quota.** Input ZIPs used by active revisions, drafts, or retained jobs can outlive their own expiry. On expiry, automatic cleanup can remove a ZIP once active references and backup protection clear. If an administrator requests an allowed Source deletion, cleanup removes the file. Project metadata is outside the storage quota. Source bytes count until file deletion completes.
> - **Source database rows.** A row becomes eligible for cleanup 30 days after file deletion by default (`SOURCE_HISTORY_RETENTION_DAYS`). Cleanup removes up to 1,000 rows per run. References, including revisions of deleted projects and unexpired replay records, keep the row. Rows whose files have been deleted use no storage quota.
> - **Recovery.** Users have no undelete action for projects. Earlier backups can contain data that was still present when they were taken, for as long as those backups are retained. [Create, verify, and restore backups](/en/docs/backups/)

## Display language {#表示言語}

The editor saves **Display language** to your account. If unset, it checks your browser’s languages in order and falls back to English if none match. Configure the document’s engine and text encoding separately.

| Area | Translation coverage |
| --- | --- |
| Web and setup | Actions, operation status, confirmations and diagnostics. |
| CLI and MCP | CLI help and prompts use the terminal language. Remote MCP descriptions use the account language. |
| Editor | Editing, search and replace, saving and conflicts, compilation status, and preview controls are available in 18 languages. |
| Public guides | All guides are available in the 18 languages listed below. Use Display language at the top of the page to switch. |

The editor supports English, Japanese, Simplified Chinese, Korean, Spanish, Portuguese, French, German, Italian, Russian, Turkish, Polish, Czech, Dutch, Swedish, Norwegian Bokmål, Danish, and Finnish. Messages from TeX itself and third-party packages keep their original wording for troubleshooting.

## Audit log {#監査ログ}

Administration shows one row per operation with the actor, target and outcome. Details show both times. A missing result does not imply failure.

As an owner, filter the audit log for failed backup requests. If the server confirmed that data grew during a backup, the reason appears next to Failed.

`GET /admin/api/v1/audit-logs?view=operations&outcome=failed`

Succeeded (`succeeded`), Failed (`failed`), In progress (`in_progress`), No result recorded (`no_result`)

## Recover audit logs {#監査ログの復旧}

After a database restore, the audit export position (`export_database_id`, row sequence `export_sequence`, and `export_token`) may no longer match the database. Audit log export and cleanup stop to protect the data.

1. Stop the audit export and cleanup services and timers during investigation and recovery.
2. Copy the restored database, existing encrypted exports, and all current and legacy checkpoint files to separate storage. Verify database integrity, foreign keys, and migration state.
3. If no compatible checkpoint exists and you decide to export the audit rows remaining in the database again, move the checkpoint files out of their active paths. Check `AUDIT_EXPORT_CHECKPOINT` if set. Preserve the audit rows, SQLite sequences, and `export.lock`.
4. Run one manual export using the production service credentials. Verify that the encrypted output can be decrypted and a new format 3 checkpoint exists, then restart the timers.

Only rows still present in the restored database are exported again. To match duplicates with past output, use the combination of `export_database_id`, `export_sequence`, and `export_token`. Timestamps alone cannot identify duplicates.

## Ticket signing keys {#ticket-keys}

`TICKET_SIGNING_KID` (`v1`) / `TICKET_SIGNING_KEY_DIR` (`/etc/latex-renderer/ticket-keys`). Use the standard ticket-keys directory without TICKET_SIGNING_KEY_FILE. Rotate keys in server setup. `sudo n624-latex server ticket-keys status --format text`
