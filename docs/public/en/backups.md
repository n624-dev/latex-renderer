---
slug: backups
category: Self-hosting
title: Create, verify, and restore backups
description: Compare scheduled backups with update recovery points, verify an archive, and restore data.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "d2810c4eba7c"
translatedFrom: "225ea26d73c0"
---

## What each backup contains {#何が保存されるか}

Scheduled backups include the original PDF and SVG files kept long term. Deleting live files leaves existing backups intact until they expire.

| Type                                   | Contents                                                                                        | Main use                                                         |
| -------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **Scheduled backup**                   | SQLite database, retained Project PDFs and SVGs, and input ZIPs for active revisions, drafts and previews in progress | Protect the database, saved projects, and documents being edited |
| **Update recovery point**              | Pre-update SQLite database, all application storage, and pre-update version information         | Investigate failed updates and restore the pre-update state      |
| **Separate host configuration backup** | Configuration such as `/etc/latex-renderer/`, private keys, TLS certificates, and Akebi state   | Rebuild the host after server failure                            |

- The restore preview counts each file once in `finalFiles`.
- After restoring a scheduled backup, open each project in the editor to regenerate its preview. Scheduled backups exclude temporary job artifacts and working caches.
- Back up host settings, certificates, and the backup decryption key (age identity) separately. **Keep encrypted backups and their decryption keys in separate, secure locations so a single failure cannot destroy both.**

## Create a backup manually {#手動で作成する}

1. Sign in as an owner and open **[Administration → Backups](/admin/backups/)**.
2. Select **Create backup** and confirm. Check the time and size under **Latest backup**.
3. By default, the server verifies each new backup automatically if it has the decryption key. To verify again, select **Verify latest backup**. **Last successful check** shows when verification succeeded. Under **Stored backups**, check the creation date of the row marked **Verified**.
4. Review the dates under **Next cleanup**. Before saving new limits, check the dates under **Backups to delete** and **Backups to keep**.

### Create and verify a backup from the command line {#コマンドで作成-検証する}

Configure an owner's admin API key on your client, then request the backup.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

The administration page and terminal show the next backup, verification and system cleanup times from systemd. [Permission changes since v1.12.2 Stable](/en/docs/updates/#permission-changes)

Owners can check the reason on the Backups page and in open notifications. The previous failure stays visible while the next run waits or runs. It clears after success. The next automatic start appears only when known.

| Field | Meaning |
| --- | --- |
| `insufficient_space` | There was not enough free space. |
| `timeout` | The backup timed out. |
| `mismatch` | The comparison found a mismatch. |
| `key` | There was a problem with the backup key. |
| `conflict` | Another operation conflicted with the backup. |
| `data_growth` | The data grew during the backup. |
| `other` | The backup failed for another reason. |

To verify again, run `n624-latex admin backup verify`. Use `n624-latex admin backup status` to check the file name and time in `latestVerification`. The server saves the backup in `BACKUP_DIRECTORY`, which defaults to `/var/lib/latex-renderer/backups`. On older clients that lack the `backup` command, use the administration page above.

In the Runtime section of server setup, choose daily at 02:15 (the default), every 12 hours at 02:15 and 14:15, or weekly on Sunday at 02:15. All times use the server time zone.

On first install, the setup wizard can create the first backup and suggest retention limits based on its size and available disk space. Review and confirm the limits and deletion list to enable cleanup. You can finish setup and return to this step later. For non-interactive installation, use [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

Use `n624-latex admin backup retention` to see the configured schedule, suggested limits, and current local retention plan. Supply `--max-age-days`, `--max-generations`, and `--max-total-bytes` together to preview the deletion list and warnings. After reviewing the preview, use `backup retention set` with the same limits, `--preview-token` set to the returned `previewToken`, `--reason`, and `--yes`. On upgrade, existing policies wait for this confirmation before pruning. Confirmation prunes immediately and enables pruning after successful backups. The newest archive and the latest restore-verified archive are protected. Uploaded copies follow their own retention policy.

To leave free space for other workloads, open **Capacity and time limits** → **Advanced settings** in server setup. Set the backup temporary and destination reserves in bytes. Both default to `0` and are added to the estimated backup space. If both locations share one filesystem, the check adds the two space estimates and uses the larger reserve. The next backup uses the new settings. For the corresponding `sudo n624-latex server config` settings, see the [server configuration reference](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Verify on a separate host {#別のホストで検証する}

1. Copy the resulting `.tar.age` archive to a Linux verification host. Prepare GNU `tar`, `age`, a supported Node.js version (24 or 26) with `node:sqlite`, and the decryption key. For long-term storage, keep the archive and key separately.
2. [Download, verify, and extract the server distribution](/en/docs/self-hosting/#v1-6-9をダウンロードして検証) for the application version that created the backup. Set `version=` to that version and `asset=` to its archive name. Set `release_dir` to the extracted directory and run the script from the distribution.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

Verification is complete when you see `restore_test.completed`. The test checks input ZIPs and retained files against the database in temporary storage. For recent backups, `application.version` and `application.commit` identify the release that created the backup. For older backups with `application: null`, check your records for the release in use when the backup was made. To verify an off-site backup, retrieve it from storage and run the same test.

- `projectFinalArtifactCount` — Number of retained PDF and SVG files verified

## v1.7.2 Save a copy {#save-172}

After the first update to v1.7.3, copy the verified v1.7.2 point outside managed retention before continuing. Only two points are kept by default. Replace `POINT_ID` with the ID for `release.version = 1.7.2`.

```sh
sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
id=POINT_ID
src=/var/lib/latex-renderer-update-recovery/points/$id
sudo jq -e '.release.version == "1.7.2" and .storageIncluded' "$src/summary.json" &&
  dst=$(sudo mktemp -d /root/recovery-1.7.2.XXXXXX) &&
  sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/" &&
  sudo cmp "$src/recovery.tar.age" "$dst/recovery.tar.age" &&
  sudo cmp "$src/summary.json" "$dst/summary.json" &&
  echo "$dst"
```

## Review a recovery point after an unsuccessful update {#更新失敗後の復旧点を確認する}

If `RECOVERY_REVIEW_REQUIRED` appears after an application update fails, use administrative privileges to check the recovery point.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Check status on older versions
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Before preflight)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Compare the recovery point ID (`POINT_ID`), application and updater versions, database schema, and running services. If data recovery is needed, first copy the archive and current configuration to separate storage.
2. Run `acknowledge` only after investigating and determining that data restoration is unnecessary and protection can be removed from this recovery point.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Before preflight)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` ends the recovery review and resumes services when conditions allow. If you need to restore data, keep the recovery point protected and follow the steps below.

## Restore data {#データを復旧する場合}

**Restore a backup**

`sudo n624-latex server setup --cui`

Use only a local archive from a trusted location. Decryption with `age` and integrity checks do not prove who created it.

Replaces the database, accounts, jobs and sources. Newer changes and files outside the backup will be lost. On the server, use the local backup name and the same release. Review `lostOrChanged` before copying `approval` into `ID`. After interruption run `recover`. Check access before lifting lockdown.

`server restore` replaces `storage/fonts/` with verified registered fonts from the same backup as the database. If an older backup has no fonts, the preview shows `restoreFonts: false` and the current fonts stay in place.

If the restore result shows `fontsourcePaused: true`, some first inspection records may be missing. Only Fontsource downloads and updates are paused. Restored fonts and documents remain usable.

Records made after the backup may be missing. If a versioned file has no remaining record, its next successfully inspected download counts as its first. All remaining hashes still apply.

In Admin, open [Fonts](/admin/fonts/) and check the stored files. Alternatively, run `n624-latex admin system preview-fontsource`. After the check succeeds, confirm once in the same interface. In the CLI, use `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` with the returned token. A mismatch blocks confirmation.

`BACKUP_INPUT_UNAVAILABLE` — The Job was canceled because the backup did not include its input.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Changes made since the backup will be lost. This release does not allow application-only rollback. Before restoring data in production, rehearse the procedure on a test host.

1. **Identify the target and preserve current data.** Identify the backup and the application version compatible with its database schema. Make separate copies of the current database, storage, and configuration before working on production.
2. **Stop services.** Under the shared management lock, stop every service and timer that writes to the database or storage to avoid conflicts with updates and scheduled cleanup.
3. **Extract and verify.** Decrypt and extract the archive in an empty private working directory and verify its integrity. For an update recovery point, also compare the root-managed `summary.json` with the internal manifest.
4. **Restore one consistent point in time.** Restore SQLite and input/artifact storage from **the same recovery point**. For a scheduled backup, place each input ZIP at the verified `storage_key` specified by the restored database. Match the application version, configuration files, ownership, and permissions. Restore each file in `projectFinalArtifacts` at its verified `storagePath` under the storage root.
5. **Restore registered fonts.** Restore each font in `manifest.fonts` at its verified `storagePath` relative to the storage root. Use the same owner and permissions as for other storage files. For older backups without fonts, leave `storage/fonts/` untouched.
6. **Start services and verify.** Test sign-in, recompilation of a saved project, artifact downloads, and a new backup. If audit export stops because the output position differs, follow [Recover audit logs](/en/docs/reference/#監査ログの復旧).

See [Operational backup format and verification requirements](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) and the [update recovery point design](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Ticket signing keys {#ticket-keys}

Restore keeps this host’s keys and the later revocation expiry from either database.
