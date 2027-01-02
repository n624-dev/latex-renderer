---
slug: updates
category: Self-hosting
title: Update or roll back the server
description: Apply a stable release, verify the update, and choose a recovery or rollback procedure if it fails.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "094e9ce6a545"
translatedFrom: "5a02f5715f50"
---

## Permission changes since v1.12.2 Stable {#permission-changes}

Two optional permissions cover downloading and registering your own private fonts only. Shared fonts and other users’ fonts are excluded. Both default to off. Updates, reconnection and key rotation never add them automatically to existing approvals, legacy `mcp` grants or keys.

- For Remote and public MCP, reconnect, select **Allow personal font downloads and registration** (`mcp:fonts:prepare`) on the Renderer consent page, approve and refresh the tool list.
- `render:fonts:prepare` — Local MCP will fetch and register only the key owner's private fonts. Without this permission the tool stays off the list. Until the tool is available, the admin web form for issuing keys hides this permission. The tool also requires `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Existing keys never gain this permission through rotation, updates or reconnection.

If you skip the permission, the tool will stay hidden even after release. Only your choice is saved.

Administrators can save all external font settings in one Admin API request. Downloads and access for regular users default to off, including on existing servers. Only Google Fonts is preselected. Saving does not start downloads or automatic updates.

For server administrators, only `backup request` gains read access to four properties of `latex-renderer-backup.timer` (`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`) to show the next automatic backup time. It cannot change timers, query other timers or list jobs. Older policies may leave the time unavailable.

The only write exception for `latex-renderer-ingress-completion.service`, which checks HTTPS recovery after boot, is `/etc/latex-renderer/installation-transaction`. Users gain no privileges.

## Before updating {#更新する前に}

In [Administration](/admin/fonts/), choose the sources for shared fonts and check the latest update results. Open [Fonts](/app/fonts/) in the app for your storage usage.

To disable or delete a shared font, open the menu at the end of its row. Expand the font name to see why automatic updates are off. Fonts added manually are excluded.

You can add files with downloads off. Account usage includes active holds. Remaining quota does not guarantee free disk space.

An administrator allows downloads from the source. The owner enables the target and weekly normal updates. Safety checks run automatically. Pinned versions and pauses after restore stay in place.

If a change in storage location cancelled an update, the operation history shows that reason.

History keeps the successful update and shows when you can no longer roll back because the version was removed.

Old versions stay protected for 30 days after the last reference is removed. The server checks that backup creation, inspection and publication are complete and that the backup process has finished reading fonts. The same archive must pass verification in the current generation.

The server does not wait for the upload to finish before removing old versions. Upload failures still trigger notifications.

Even with shortened history, each target can show the last recorded reason for deferral and the check time. Current backup activity is unknown. A missing record establishes neither a deferral nor safe conditions for removal.

The command shows up to 10 targets and the last 10 operations for each. The fixed value for removing old versions does not show whether the server is currently removing them.

`n624-latex admin system font-updates --format text`

Save preferences for an existing target of your own. This example enables the target and weekly normal updates and leaves security updates off. All three default to off. Replace the ID, revision and reason. Read again after a conflict. Saving preferences starts no updates. Only weekly normal updates can run automatically. Saving requires `admin:system:write`.

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates on --security-updates off --reason Review --yes`

| What you want to change | Where to change it |
| --- | --- |
| Server application | **Administration → Software updates** |
| TeX Live version or languages | **Administration → TeX environment**. See [Configure the TeX environment](/en/docs/self-hosting/#tex環境の初期設定). |
| Local `n624-latex` APT package | [Update the APT package](/en/docs/client/#apt-版の更新) |

[≤ v1.6.9](/en/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Create and verify an encrypted backup](/en/docs/backups/#手動で作成する).
2. Choose a time when few users have active conversion jobs.
3. Leave maintenance mode at `normal`. The updater stops and starts the necessary services and runs a test conversion.

## Before upgrading (v1.7.4–v1.7.8) {#update-preflight}

1. Install the [`n624-latex`](/en/docs/client/#debian-ubuntu-の-apt-パッケージ) package from the signed APT repository. Installing the package alone leaves your server unchanged. [Prepare the server](/en/docs/self-hosting/#準備するもの)
2. Run `sudo /usr/bin/n624-latex server update-preflight`. Then run `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION` with the published target version in place of `VERSION`.
3. Once the Updater is active, [update the application](#正式版を適用する) to the same `VERSION`. If automatic updates were on, preflight pauses them until the application and Updater both succeed. Saving a policy or rolling back manually cancels the automatic return.

Preflight automatically registers separately installed tools when the Node.js executable and the entire Corepack package match the specified official archives. For other supported versions or offline hosts, [register verified tools manually](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) and rerun preflight. If preflight cannot reuse the required GitHub CLI, it needs access to GitHub Releases to download it.

## Older versions {#旧版からの更新}

Check the active Updater version after each step.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Save a copy, v1.7.2](/en/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [steps above](#update-preflight)

## If an update stops {#更新が失敗した場合}

The page shows **Failed step** or **Last confirmed step**, the cause, the current version, and what you can do next. Open **Detailed log** to view and copy the operation ID, technical error, and log.

- If the old update page shows `Release vX has no latex-renderer-server-X.tar.gz asset`, your host needs preflight. If you tried to apply the release, run a successful update check before continuing.
- `Update preflight paused.` Finish any pending work or required recovery and rerun the same command. Repair or reinstall any listed tool from a trusted package before retrying.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Check for ongoing maintenance work. Return maintenance mode to `normal` before starting the update.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Follow [Review a recovery point after an unsuccessful update](/en/docs/backups/#更新失敗後の復旧点を確認する).

## Apply a stable release {#正式版を適用する}

1. Sign in as an owner and open **Administration → Software updates** (`/admin/updates/`).
2. Select **Check for updates**. Checking only looks for a newer version. Refreshing the list can start an automatic update.
3. Choose the offered version or use **Specify a version** to enter and check the exact version. Verify the target, enter a reason and select **Download, verify, and update**.
4. Follow the steps and elapsed time until the status is **Completed successfully**. The operation ID appears beside the elapsed time.
   - If the app has updated and the updater switchover is pending, check the results for the same operation and open the updater details.
   - Closing the browser does not stop the update. If a service restart briefly returns `502`, wait for the interface to reconnect automatically. Until it reconnects, the page keeps the last confirmed progress.
   - If the updater running the operation does not record steps yet, only the status and log appear. Updates and rollbacks under **Administration → TeX environment** show their progress in the same way.
   - If the reply was lost, another owner or the automatic updater may have started the operation shown. Check the current version and log before retrying.
5. Sign in from another browser or a private window. Compile a representative document, download the PDF, and check both the application and updater versions.

Run `n624-latex admin update status --json` to inspect `toolchain.node`, which reports the Node.js version used by the running updater and the supported major versions. `toolchain.corepack` reports the installed Corepack version, or `null` when it cannot be determined.

### Standalone reverse proxies when upgrading from v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

The application updater leaves installed proxy rules in place. The upgraded Renderer API on port 3100 forwards the environment, PDF comparison, and one-off Source download requests that v1.7.2 proxies still send there to the Standalone Gateway. The forwarding path allows 120 requests per minute with a burst of 20 per client address, then returns HTTP `429`.

With proxy rules through v1.10.x, the Renderer API also forwards font requests. Preserve `Content-Length` for uploads.

If the Admin Web dashboard or System screen, `n624-latex admin system status`, or the Admin API system status reports **reverse proxy configuration is outdated**, refresh the rules. For setup-managed ingress, including Akebi LAN HTTPS, re-run `sudo /usr/bin/n624-latex server setup --web --ingress` and apply the reviewed settings.

If you manage Nginx, Caddy, or Apache yourself, merge the matching rules from the upgraded release's `deploy/reverse-proxy/` example and validate and reload your proxy. The new rules send `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare`, and `/api/v1/sources/downloads/*` directly to `127.0.0.1:3105`. Preserve your hostname, TLS settings, and access controls.

## Notifications and automatic updates {#通知と自動更新}

Under **Update policy**, choose between checking and notifying only (the default) and automatically applying verified updates.

- Automatic updates apply only to stable releases.
- When an automatic update starts, its systemd service waits for that update to finish. It succeeds once both the application and the updater have switched over, and it records a failure if the update stops or fails.
- To test a release candidate in a dedicated test environment, enter its published tag explicitly in the form `vX.Y.Z-rc.N`.

## Roll back to the previous version {#前の版へ戻す}

This release does not allow application-only rollback. Restore the database and all storage from the verified pre-upgrade recovery point with the attested release recorded in its manifest. [Restore data](/en/docs/backups/#データを復旧する場合)

The highest `schema_migrations.version` must match the last file number in that release’s `deploy/migrations` (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Signed TeX advisories are supported. Remove any remaining v1.7.2 Runtime overrides and let Image Manager clear any existing pause after rechecking. The pause can persist until an advisory catalog is published. In that case, it ends after publication or after you update to v1.8 or later.

Only when restoring **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)**, use the overrides to preserve the Runtime and save the output of `--record-recovery-pause` in the recovery log.

While v1.7.2 is active, signed TeX advisory checks, activation safeguards, automatic fixes and retries, and automatic image refresh are paused. Avoid **Check for the latest version**, **Apply**, and **TeX rollback**. These manual operations can replace the Runtime without a signed check.

To restore protection, upgrade to v1.8 or later. On v1.7.3–v1.7.8, the pause can persist until an advisory catalog is published. Open **Administration → TeX environment** to see the recheck result. The Image Manager checks the active Runtime against the current signed checkpoint. If it cannot safely replace an affected Runtime, rendering continues, a warning appears, and automatic security updates retry if enabled.

The worker account and its rootless Docker daemon are trusted to build and run TeX Runtimes. Rendering uses that daemon, so a compromise of the account or daemon also makes the signed-fix evidence the Image Manager recorded from it unreliable. A manager-owned builder is planned in [issue #553](https://github.com/n624-dev/latex-renderer/issues/553).

See [Migration and special recovery procedures](/en/docs/reference/#旧版からの移行と特殊復旧) and the [updater specification and retention policy](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
