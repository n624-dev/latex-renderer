# Backup and restore

Target RPO is 24 hours and target RTO is 4 hours for the MVP. `latex-renderer-backup.timer` creates a WAL-consistent SQLite snapshot, manifest, and encrypted archive. The archive includes saved Project Sources and retained Project PDF and SVG outputs. The existing `projectFinalArtifacts` list includes final, latest, all and individually retained outputs. A Job retained for two reasons contributes one copy. Temporary results, logs and previews are omitted. Audit export is independently encrypted and uploaded to append-only/off-host storage.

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
on confirmation and after every successful backup once retention is active. It
enforces the age, generation count, and total byte limits on `BACKUP_DIRECTORY`. The
newest local archive and the latest restore-verified archive are always kept.
The plan warns if the protected archives alone exceed a limit. Uploaded copies
follow their own retention policy.

Use Admin Web or run `n624-latex admin backup status` to see the latest service
results and the last successful restore verification. The backup retention
section and `n624-latex admin backup retention` show the configured schedule,
free space on the backup filesystem, the policy and suggested limits, and the
last pruning result. The latest local backup time comes from the encrypted
archive's last write time. Check the backup service result separately for
failures, including a failed off-host upload. The CLI also lists archive sizes.
If there are no completed archives, run `n624-latex admin backup
create` and wait for it to finish. The suggested byte limit is
`floor((free bytes on the backup filesystem + existing archive bytes - MIN_FREE_STORAGE_BYTES) / 4)`,
with a minimum of zero. Divide that budget by the size of the latest backup and
round down to get the suggested days and generations, each between 1 and 30.

In Admin Web, open the backup retention section, preview the limits, and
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

When the manifest contains `fonts`, restore the archive’s `fonts/` directory to `STORAGE_ROOT/fonts/` alongside the matching database while services are stopped. Restore storage ownership and read permissions for the worker. The encrypted archive includes private, shared and disabled font files. Restore verification checks each file against the database by size and SHA-256. See [Font storage](docs/font-manager.md).

Keep 14 daily and 3 monthly encrypted generations off-host. Alert if no successful backup or audit export appears within 30 hours. Encryption recipients/keys and upload credentials are systemd credentials, never repository files.

Quarterly, restore into a new temporary directory, decrypt, verify archive hashes and SQLite `PRAGMA integrity_check`, then start an isolated read-only Admin API against the restored DB. Record duration and row counts. Never overwrite the live DB during a test. A real restore requires stopped services, preserved failed media, atomic placement of the restored DB, correct ownership, migration verification, and health checks before the worker resumes.
