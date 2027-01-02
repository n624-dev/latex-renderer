# Backup and restore

Target RPO is 24 hours and target RTO is 4 hours for the MVP. `latex-renderer-backup.timer` creates a WAL-consistent SQLite snapshot, manifest, and encrypted archive. The archive includes saved Project Sources and retained Project PDF and SVG outputs. The `projectFinalArtifacts` list includes final, latest, all and individually retained outputs. A Job retained for two reasons contributes one copy. Temporary results, logs, previews and Draft work caches are omitted. The snapshot clears preview requests and cache reservations so missing files do not count against storage limits.

The restore test checks each retained file against the database and reports
`projectFinalArtifactCount`. Restore each verified `projectFinalArtifacts`
entry at its `storagePath` relative to the storage root, including any
generation directory. Use the same snapshot for SQLite and the Source ZIPs.

Audit export is independently encrypted and uploaded to append-only/off-host storage.

The SQLite backup includes the display name and both regenerated icons in the single optional `system_settings` entry `server_branding`. The entry needs no schema migration. An older version that ignores the entry shows its own defaults. After restore or re-upgrade, load the login page and compare the name and icon URLs with the snapshot. Restoring an earlier snapshot also restores its earlier appearance.

## Schedule

The schedule uses the server time zone and adds up to 20 minutes of randomized delay.

| Preset            | Scheduled time               |
| ----------------- | ---------------------------- |
| `daily` (default) | Every day at 02:15           |
| `every-12-hours`  | Every day at 02:15 and 14:15 |
| `weekly`          | Sunday at 02:15              |

The weekly preset schedules backups a week apart, beyond the 24-hour recovery point target.
Choose the schedule in the Runtime section of Setup Web or CUI, or preview it with
`sudo n624-latex server config preview --set backupSchedule=weekly`.
Apply it with the same setting and `--approval` using the approval ID from
preview. To recover an interrupted change, use
`sudo n624-latex server config recover`.

## Local retention

Before the first prune, including after upgrading an installation with
an existing retention policy, an owner must review and confirm the deletion
list. Backups continue while confirmation is pending. Pruning runs immediately
on confirmation and after every completed local backup once retention is active,
even if its upload fails. The upload failure still fails the backup service.
Pruning follows the same limits whether or not an archive was uploaded. A
failed creation or archive check deletes nothing. Retention enforces the age,
generation count, and total byte limits on `BACKUP_DIRECTORY`. The newest local
archive and the latest restore-verified archive are always kept.
The plan warns if the protected archives alone exceed a limit. Uploaded copies
follow their own retention policy.

In **Administration → Backups**, check whether the latest backup passed
verification. The overview shows its creation time and size, the last successful
check, the schedule and free space. **Next cleanup** lists the dates of backups
due for deletion. Open **File name** in a backup's row to copy its name for a
restore on the host.

After a successful scheduled, manual or pre-update backup, systemd starts
`latex-renderer-backup-verify.service` through `OnSuccess=`. Creation receives
only the encryption recipient. Only the verifier receives the decryption
credential. If the key is kept off the server, the check and its notifications
are skipped. Use the separate-host procedure below.

The verifier waits up to 30 minutes for updates, recovery, creation and
[host resources](docs/runtime-resource-and-oauth-recovery.md). It releases
all work locks before sleeping. Verification has a separate 30-minute limit.
The verifier blocks updates and pruning during the check. It holds the
creation lock only while selecting the newest completed archive.
Concurrent starts join the same service. A timeout stops the check and
preserves the previous verification receipt. A failed check leaves creation
and update results intact. Use `n624-latex admin backup verify` to retry.

The Admin API checks at startup whether the latest backup still needs verification.

To turn off automatic checks while retaining manual verification, clear
`OnSuccess=` in a `[Unit]` drop-in for `latex-renderer-backup.service` and
reload systemd. Keep any unrelated success actions in the drop-in.
Disabling the creation timer only stops scheduled creation. A separate local
verification timer keeps its own schedule.

The managed verifier logs `restore_test.completed` only after the check and
cleanup succeed and the server saves the verification receipt. If the check
fails or the server cannot save the receipt, retention still protects the
previously verified archive. Running `restore-test.mjs` directly checks the
archive without updating the server's receipt.

Run `n624-latex admin backup status` to check `latestVerification` and the
service results, including failed off-host uploads. Run
`n624-latex admin backup retention` for the
schedule, free space, archive sizes, limits and last cleanup result. Its
`latestBackup.modifiedAt` is the encrypted archive's last write time.
If there are no completed archives, run `n624-latex admin backup
create` and wait for it to finish. The suggested byte limit is
`floor((free bytes on the backup filesystem + existing archive bytes - MIN_FREE_STORAGE_BYTES) / 4)`,
with a minimum of zero. Divide that budget by the size of the latest backup and
round down to get the suggested days and generations, each between 1 and 30.

In **Administration → Backups**, preview the limits and
confirm the listed deletions. On the CLI, review `proposedPlan.delete` and
`proposedPlan.warnings` before setting them. For example, to keep up to seven
days, seven generations and 10 GiB, run these commands in order.

```sh
n624-latex admin backup retention \
  --max-age-days 7 --max-generations 7 --max-total-bytes 10737418240
n624-latex admin backup retention set \
  --max-age-days 7 --max-generations 7 --max-total-bytes 10737418240 \
  --preview-token '<previewToken from the preview>' --reason 'Local backup disk budget' --yes
```

For API clients, use `GET /admin/api/v1/backups/retention` with the three limit
query parameters to preview, then `POST` with those limits, the `previewToken`,
and a reason. A token may be omitted when the proposed deletion list is empty.
If the list changes before the first prune finishes, preview and confirm again.
Confirmation is recorded as `backup.retention.confirmed`. If immediate pruning
fails, the policy stays saved and the CLI prints the result and exits with
status 1. The server stores the last run beside the verification receipt at
`/var/lib/latex-renderer-backup-verification/retention.json`.

## Off-host copies and recovery

Backup verification still accepts published databases without a font store
and schemas 055 through 063 with font outputs only. After an interrupted
upgrade, retry startup on the same release before taking another backup.
Guided restore requires the same release and complete schema. To return to
v1.12.0, restore that release with its verified database and storage together.

Scheduled backups include private, shared and disabled registered fonts.
When a registration has evidence, the backup also includes its original,
unpack options, licence text, supporting documents and evidence files. Guided
`server restore` checks saved selections, file sizes and SHA-256 hashes against
the database. It also checks [internal font update references](docs/font-supply-contract.md#font-update-records)
when present. A [verified private update](docs/font-supply-contract.md#hidden-registration-and-selection-b16)
keeps its full file set and original deadline across restore. An unfinished
reservation contributes no files and cannot be selected.
Full backups carry the exact files of older retained generations, including
originals and any supporting documents. Restore rejects missing or changed
bytes even if a newer generation is available. A backup lease blocks retirement
only while held. Daily backups leave the 30-day clock running.
After restore, [font retention](docs/font-supply-contract.md#b19-final-reference-accounting)
requires a fresh 30 continuous days without references.
The `fontFiles` count includes each distinct file once.
When `restoreFonts` is true, it saves
the previous `storage/fonts/` and installs the verified directory with storage
ownership and permissions. A backup without font entries shows
`restoreFonts: false` and leaves the current directory untouched. The same
release and schema checks still apply. See [Font storage](docs/font-manager.md).

Guided restore keeps first-inspection hashes from both databases. A conflict
for the same versioned Fontsource file stops restore before the switch.
If the result includes `fontsourcePaused: true`, only Fontsource downloads
and updates need [administrator confirmation](docs/font-supply-contract.md#fontsource-snapshots-and-recovery).
Existing fonts, saved selections and documents remain usable after lockdown.
After lockdown, [check the stored files and confirm once](ADMIN_GUIDE.md#fontsource-after-restore)
in **Administration → Fonts** or the Admin CLI. A failed check keeps the pause in place.
Confirmation leaves download permissions unchanged.

For [font retirement](docs/font-fetch.md#retirement-and-rollback), the backup
service records archive creation, inspection and publication and the end of
font reads before starting external delivery. Verify that same archive on
the current deployment and maintenance generation. If automatic verification
has not run, an owner can request it with `n624-latex admin backup verify`.
An ongoing or failed upload does not block retirement. Upload failures
still trigger notifications.

Keep 14 daily and 3 monthly encrypted generations off-host. Alert if no successful backup or audit export appears within 30 hours. Encryption recipients/keys and upload credentials are systemd credentials, never repository files.

Quarterly, restore into a new temporary directory, decrypt, verify archive hashes and SQLite `PRAGMA integrity_check`, then start an isolated read-only Admin API against the restored DB. Record duration and row counts. Never overwrite the live DB during a test. A real restore requires stopped services, preserved failed media, atomic placement of the restored DB, correct ownership, migration verification, and health checks before the worker resumes.

## Guided restore on a managed host

Use a trusted local scheduled archive. Age protects confidentiality and detects
damage, but anyone with the public recipient can produce a new archive. Check
provenance separately. Keep the host isolated from users, preserve external
evidence and configuration, and drain work first. Run as root on the server.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

Use the complete published file name under `BACKUP_DIRECTORY`. The existing
host's `server setup --cui` menu offers the same review and confirmation.
There is no remote restore endpoint. Use `recover` only after interruption.

Preview, apply and recovery check for competing setup and ingress reload
transactions under the host mutation lock. A journal, a staged journal write
or unsafe directory metadata blocks admission. If an interrupted restore
also needs recovery, keep the host isolated and preserve all records for
local review. Retry recovery once the conflict is resolved.

1. **Preview** uses private temporary files. It validates the encrypted file,
   tar inventory, manifest, hashes, SQLite integrity and foreign keys, complete
   migration history, release identity, an active owner, Project revision and
   draft inputs (including legacy ZIP paths), and retained outputs. The preview
   field `finalFiles` counts each file once across final versions, individually
   retained Jobs and the latest and all policies. Only format 2 from the
   installed release and schema qualifies. Older archives and full update
   recovery points still use the separate manual procedure. The database,
   storage and rollback directory must share a filesystem with room for
   staging, a private live database copy including WAL and the configured
   free space reserve. No services, live SQLite files or receipts change.
   In the snapshot, active Jobs without archived inputs are canceled with
   `BACKUP_INPUT_UNAVAILABLE`. Draft previews can use their frozen input files
   even when the Job has no single Source. The same rule applies to older
   snapshots during guided restore.
   `ownerReadiness` reports a boolean for each sign-in method enabled on the
   current host. At least one active owner in the backup must have a valid
   login name and password hash format or an explicit identity for the
   configured provider and issuer. One ready method suffices when both are
   enabled. Otherwise restore stops with `OWNER_NOT_READY`. Email addresses
   never establish a match.
2. **Review** the timestamp, replacement paths and current rows absent or
   different in the snapshot. `newer` counts those with creation, update or
   selection dates later than the manifest timestamp. `lostOrChanged` also
   includes newer records even if timestamps
   are equal or clocks disagree. The entire database rolls back, including
   accounts, sessions, keys, settings, retention and audit history. Previously
   revoked access could return. The jobs and sources directories are replaced
   wholesale. Ordinary files, previews, logs and unarchived inputs disappear.
   Host secrets, settings files, external audit checkpoints and backups stay
   in place. Review audit replay under [Operations](OPERATIONS.md).
3. **Stopping** requires the exact approval from preview. It covers the archive,
   release, live state, last operation, owner readiness, host authentication
   settings and required credentials. Apply takes the host mutation lock
   used by updates, checks for pending recovery and repeats verification.
   A running or queued backup, cleanup or export blocks replacement. A durable
   journal records active units before stopping timers, listeners and writers.
   Persistent systemd conditions prevent reactivation across a reboot. A
   second check after stopping rejects changes. Apply checks host authentication
   before stopping and rechecks it alongside staged owner readiness before
   switching. Restore cannot verify that the current password pepper matches
   the original pepper used to create the stored hashes. Keep maintenance
   active until the owner has checked access.
   The staged database enters `lockdown` with a
   fresh generation, even when the backup was in normal mode. The old
   database retains its original mode for undo. Keep the management network
   isolated too, since administrators can still sign in during lockdown.
4. **Switching** saves the previous database, sidecars and file trees by
   same-filesystem rename before publishing staged replacements. Each rename
   syncs both parents. The journal records the original set before any move.
   Verify installed bytes and SQLite before allowing work. A failure or
   interruption before commit restores the original set, including absent
   paths. Repeating recovery after interruption during undo is safe.
5. **Resuming** starts only previously active units after a durable decision.
   After commit, recovery finishes resumption only. Rolling back after clients
   can write would discard new work. On any recovery error, keep the host
   isolated and retry `recover` after correcting the fault. Never remove the
   journal, bypass the conditions or run concurrent manual maintenance.
   The private `/var/lib/latex-renderer-restore.stage` directory holds temporary
   plaintext. Recovery also clears it after an interrupted preview. Under
   `/var/lib/latex-renderer-restore`, `pending.json` gates starts and
   `resume.json` records an outstanding restart. Both journals block updates,
   configuration writes and maintenance. During restart, the original services,
   sockets and timers can start, but backup, cleanup and other timer jobs stay
   blocked. If a service fails to start, correct the fault and run
   `sudo n624-latex server restore recover`. Recovery rechecks maintenance and
   unit state without requiring the archive or key. Certificate renewal is a
   one-shot task. Wait for it before restoring and let its timer run it again.
   **Complete** records the consumed approval only after every required unit
   is active. Maintenance can then run and the host removes the conditions.
   A fresh preview is required for another operation. Root keeps
   `/var/lib/latex-renderer-restore/last.json` and the previous unencrypted files in a private directory named by the
   approval ID under the same parent. These are outside archive retention.
   After sign-off, archive or dispose of them under the site's data policy.
   Before reopening, an owner must sign in with a fresh session and verify
   administration access. Check service health, access revocations, a
   saved Project, final downloads, audit export and a fresh verified backup
   before reopening access.

## Ticket keys

Scheduled archives contain database revocations. The destination retains its signing ID, verification files and retirement times. Guided restore merges key revocations from both databases before switching, keeping the later expiry for each ID. A deleted key file stays deleted. On another host, check its key IDs and revocations before lifting lockdown. Never copy a compromised key.
