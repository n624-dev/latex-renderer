---
slug: updates
category: Self-hosting
title: Update or roll back the server
description: Apply a stable release, verify the update, and choose a recovery or rollback procedure if it fails.
navOrder: 68
updated: "2026-12-22"
since: "v1.3.6"
---

## Before updating {#更新する前に}

| What you want to change | Where to change it |
| --- | --- |
| Server application | **Administration → Updates** |
| TeX Live version or languages | **Administration → TeX environment**. See [Configure the TeX environment](/en/docs/self-hosting/#tex環境の初期設定). |
| Local `n624-latex` APT package | [Update the APT package](/en/docs/client/#apt-版の更新) |

Check these three things before starting.

1. [Create and verify an encrypted backup](/en/docs/backups/#手動で作成する).
2. Choose a time when few users have active conversion jobs.
3. Leave maintenance mode at `normal`. The updater stops and starts the necessary services and runs a test conversion.

## Before upgrading (v1.7.4–v1.7.8) {#update-preflight}

1. Install the [`n624-latex`](/en/docs/client/#debian-ubuntu-の-apt-パッケージ) package from the signed APT repository. Installing the package alone leaves your server unchanged. [Prepare the server](/en/docs/self-hosting/#準備するもの)
2. Run `sudo /usr/bin/n624-latex server update-preflight`. Then run `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION` with the published target version in place of `VERSION`.
3. Wait for the Updater to activate before applying the server release. Updates stay in **Check and notify only** until you choose to restore automatic apply.

On v1.7.2 or earlier, first apply v1.7.3 and wait for its Updater to activate. On v1.7.3, explicitly select and apply v1.7.4, then wait for its Updater to activate before starting preflight.

If the old update page shows `Release vX has no latex-renderer-server-X.tar.gz asset`, your host needs preflight. If you tried to apply the release, run a successful update check before continuing.

If preflight pauses, finish any pending work or required recovery and rerun the same command. If preflight reports a host requirement, repair or reinstall the listed tool from a trusted package, then retry.

## Apply a stable release {#正式版を適用する}

Supported upgrades start from a published release.

1. Sign in as an owner and open **Administration → Updates** (`/admin/updates/`).
2. Leave the version field empty and choose **Check for updates** to see the current version and available stable release.
3. Choose **Download, verify, and update**, enter the reason for the change, and choose **Start update**.
4. Record the **Operation ID** and check that the operation completes successfully.
   - If the app has updated and the updater switchover is pending, check the results for the same operation and open the updater details.
   - Closing the browser does not stop the update. If a service restart briefly returns `502`, wait for the interface to reconnect automatically.
5. Sign in from another browser or a private window. Compile a representative document, download the PDF, and check both the application and updater versions.

Run `n624-latex admin update status --json` to inspect `toolchain.node`, which reports the Node.js version used by the running updater and the supported major versions. `toolchain.corepack` reports the installed Corepack version when available.

### Standalone reverse proxies when upgrading from v1.7.2

The application updater leaves installed proxy rules in place. The upgraded Renderer API on port 3100 forwards the environment, PDF comparison, and one-off Source download requests that v1.7.2 proxies still send there to the Standalone Gateway. The forwarding path allows 120 requests per minute with a burst of 20 per client address, then returns HTTP `429`.

If the Admin Web dashboard or System screen, `n624-latex admin system status`, or the Admin API system status reports **reverse proxy configuration is outdated**, refresh the rules. For setup-managed ingress, including Akebi LAN HTTPS, re-run `sudo /usr/bin/n624-latex server setup --web --ingress` and apply the reviewed settings.

If you manage Nginx, Caddy, or Apache yourself, merge the matching rules from the upgraded release's `deploy/reverse-proxy/` example and validate and reload your proxy. The new rules send `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare`, and `/api/v1/sources/downloads/*` directly to `127.0.0.1:3105`. Preserve your hostname, TLS settings, and access controls.

## Notifications and automatic updates {#通知と自動更新}

Under **Update policy**, choose between checking and notifying only (the default) and automatically applying verified updates.

- Automatic updates apply only to stable releases.
- To test a release candidate in a dedicated test environment, enter its published tag explicitly in the form `vX.Y.Z-rc.N`.

## If an update fails {#更新が失敗した場合}

Open the detailed log and check the operation ID and failed stage. Check the current application and updater versions, whether sign-in and conversion work, and whether a recovery review is required. The displayed version number alone cannot establish the outcome.

- **`UPDATE_MAINTENANCE_ACTIVE`.** Check for ongoing maintenance work. Return maintenance mode to `normal` before starting the update.
- **`RECOVERY_REVIEW_REQUIRED`.** Follow [Review a recovery point after an unsuccessful update](/en/docs/backups/#更新失敗後の復旧点を確認する).

## Roll back to the previous version {#前の版へ戻す}

Rollback to v1.7.4 requires a supported, root-owned `/usr/local/bin/gh` regular executable.

- **Application-only rollback is available.** In **Administration → Updates**, check the rollback target and choose **Roll back to previous** if available. Afterward, test sign-in and PDF conversion.
- **The database change is incompatible.** Restore the database and storage together from the matching recovery point. Follow [Restore data](/en/docs/backups/#データを復旧する場合).

Returning to v1.7.2 requires recovering the verified pre-upgrade database and complete storage together with the matching v1.7.2 release. The newer database schema prevents application-only rollback. Follow the [v1.7.2 recovery procedure](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172) to preserve the configured Runtime and record the pause in the recovery log.

While v1.7.2 is active, signed TeX advisory checks, activation safeguards, automatic fixes and retries, and automatic image refresh are paused. Avoid **Check for the latest version**, **Apply**, and **TeX rollback**. These manual operations can replace the Runtime without a signed check.

To restore protection, upgrade to a release that supports signed advisories. Open **Administration → TeX environment** to see the recheck result. The Image Manager checks the active Runtime against the current signed checkpoint. If it cannot safely replace an affected Runtime, rendering continues, a warning appears, and automatic security updates retry if enabled.

The worker account and its rootless Docker daemon are trusted to build and run TeX Runtimes. Rendering uses that daemon, so a compromise of the account or daemon also makes the signed-fix evidence the Image Manager recorded from it unreliable. A manager-owned builder is planned in [issue #553](https://github.com/n624-dev/latex-renderer/issues/553).

See [Migration and special recovery procedures](/en/docs/reference/#旧版からの移行と特殊復旧) and the [updater specification and retention policy](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
