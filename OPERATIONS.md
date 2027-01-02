# Operations

Check `systemctl status` and JSON journal events for every application service enabled by [DEPLOYMENT.md](DEPLOYMENT.md):

- `latex-renderer-api.service`
- `latex-renderer-internal-api.service`
- `latex-renderer-admin-api.service`
- `latex-renderer-web.service`
- `latex-renderer-remote-mcp.service`
- `latex-renderer-worker.service`
- `latex-renderer-image-manager.service`
- `latex-renderer-update-manager.service`

Health endpoints are loopback `/health`; Renderer API also has `/ready`, which checks storage availability.
For monitoring, use the status socket. It keeps idle, waiting and failed parts apart and starts no service. See [operating states and metrics](docs/health-and-metrics.md).

- For a normal application Update Manager release, keep maintenance mode
  `normal`, let active jobs drain, and verify an encrypted backup before applying
  the exact version. Its production smoke submits a real Job. The Update
  Manager quiesces writers and takes a full recovery point; do not manually
  stop/restart its services. A non-normal mode is rejected before that point.
  Updates and rollbacks share about 60 seconds of lock waiting between the
  controller and the deployment helper. If the controller waits 15 seconds,
  the helper can wait another 45 seconds. Download and verification time do
  not count. After success, restart scheduling has a separate 60-second wait.
  A scheduling failure is logged and leaves the update marked successful.
  These waits never repeat a deployment or restart request.
- The Admin API and scheduled refresh allow 90 seconds for an update start
  request. The admin CLI allows 100 seconds. For an existing reverse proxy,
  allow at least 100 seconds for POST requests to the application update
  `apply`, `rollback` and `refresh` routes. See the [Caddy example](deploy/reverse-proxy/Caddyfile.example).
- For a separately planned manual database migration, follow
  [MIGRATIONS.md](MIGRATIONS.md): pause new work with `reject-new-jobs`, drain
  jobs, stop writers, back up, migrate, check health, and restore normal mode.
- Alert on queue depth, free space, stale leases, render failure/timeout rate, audit export lag, backup failure, and Tunnel health.
- When Jobs wait with `HOST_RESOURCE_WAIT`, read `rendering.admission` from `n624-latex admin system status --json`. It lists every unmet start condition, the measured values and their age. See [start conditions](docs/runtime-resource-and-oauth-recovery.md#ホストの資源が不足した場合).
- Cleanup runs hourly and must skip active artifact download leases. Backups and audit exports run daily; perform the documented restore test quarterly.
- A scheduled TeX image refresh deferred by an application/Image Manager
  mutation is normal; the next timer run retries. Other refresh failures still
  require investigation.
- Do not print credential files, request authorization headers, source ZIPs, PDFs, or raw unescaped logs during diagnosis.
- Application update state and redacted logs are available from `n624-latex admin update status` and `n624-latex admin update operation <id>`. The helper accepts only immutable public project releases; do not bypass that check with a mutable source archive.
- `latex-renderer-update-refresh.timer` checks stable releases daily with jitter. While another host operation holds the mutation lock, an automatic update retries every five minutes for up to one hour. Its default `notify` policy never applies code; `automatic` must be explicitly selected in Web or with `n624-latex admin update policy --mode automatic --reason "Approve automatic verified updates" --yes`.
  An interrupted automatic update records `application_update.interrupted` in the journal and exits with status 10. Ordinary update failures exit with status 1.
- A daily image run that fails at **Verify GHCR package write access** must not be retried until the package's **Manage Actions access** list grants the workflow repository the **Write** role. Repository linking and ordinary package **Manage access** are separate settings.
- After changing that setting, run `gh workflow run ghcr-publish-access.yml --ref main` and require success before starting the long daily image workflow. This check mounts an already-linked config blob back into the same package; it creates no tag, layer, image, or package version.

Use `journalctl -u UNIT --since ... -o cat` and filter structured event names. Emergency containment is described in [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md).

See [storage durability](docs/storage-durability.md) for publication failures,
Runtime activation recovery, and the host barrier benchmark.

## Server Node.js and Corepack updates

To update the managed Node.js and Corepack copy on the server, use the configured
signed APT repository for patch and security updates.

```sh
sudo apt update
sudo apt install --only-upgrade n624-latex
```

`latex-renderer-host-runtime-refresh.path` watches installed package changes and
starts `latex-renderer-host-runtime-refresh.service`. The service applies eligible
updates automatically, independently of the application Update Manager policy.
It accepts stable versions within the running Node.js major (24 or 26) when at
least one component is newer and neither is downgraded. It stages a server-owned
copy and checks both executables against the package version metadata. Removing
the APT client leaves the server copy usable. Reinstall the package to resume
receiving runtime updates through APT.

The refresh defers while an application or TeX environment mutation holds the
shared mutation lock, a Job is validating, running or still leased, or a page
preview, PDF inspection or document probe is running. The Worker takes a shared
admission lock through each claim. To switch, the refresh takes the exclusive
lock and checks for active work again. New work can still be queued and waits
for the switch and service checks to finish. The daily retry in
`latex-renderer-host-runtime-refresh.timer` covers deferred updates.

Pending setup or ingress reload work also defers refresh, including removal
of old generations. This includes interrupted journal writes and cases where
the server cannot verify that the journals are absent. Leave the files in
place for recovery. The daily timer retries after recovery finishes.

The refresh switches to the staged copy and restarts and validates the running
services that used the previous managed Node.js. If those checks fail, it restores
the previous confirmed copy and restarts and verifies the services again. If an
interrupted switch leaves the active copy unconfirmed, the Worker leaves work
queued until a later refresh or the boot unit
`latex-renderer-host-runtime-recovery.service` restores the confirmed copy.
At boot this service can reset the active link before setup and authentication
recovery without changing the confirmed link or restarting services.

Open **Software updates → Node.js, Corepack** in `/admin/updates/`
for the current versions, an APT candidate when applicable and the last recorded
result. Use `n624-latex admin update status --json` for details.

- `toolchain.node` and `toolchain.corepack` show the versions and their sources.
  `toolchain.node.supportedMajors` lists the supported Node.js majors.
- `toolchain.apt.status` is `available` for an eligible installed update,
  `current` for matching versions or `incompatible` for an ineligible candidate.
- `toolchain.update.status` is `applied` after successful activation or
  `rolled-back` after successful restoration, with `toolchain.update.checkedAt`
  recording the result time. For `rolled-back`, **Failed** refers to the switch.
  The page confirms that the previous versions were restored. A deferral
  leaves the previous result in place, if any.

The result does not distinguish an interrupted switch from failed service
checks. The current APT candidate may have changed since then. Check the
refresh and recovery journals around the recorded time and address the cause
before the next automatic attempt. Use the same journals if the candidate
stays `available`.

```sh
journalctl -u latex-renderer-host-runtime-refresh.service -u latex-renderer-host-runtime-recovery.service
```

## Updater metadata retries and recovery versions

The application Update Manager and its independent privileged
helper retry **public GitHub JSON GETs only** (release, tag and attestation
metadata). Each request allows at most three attempts, 30 seconds per attempt
including the response body, a 95-second total time budget, and 8 MiB of response
data per attempt. Transient HTTP 408/500/502/503/504 and selected temporary
network/time-out failures use 1- then 2-second backoff. No persistent cache is
created. Failed attempt bodies are discarded, not combined.

Rate-limit responses honor `Retry-After` and `x-ratelimit-reset`; a requested wait
longer than five seconds, an unusable rate-limit hint, or an exhausted total
budget ends this operation for later retry rather than contacting GitHub early.
Authentication/permission/not-found errors, invalid JSON, oversized responses,
TLS certificate failures and checksum/provenance/identity failures are not
retried. `update.github_retry` events contain bounded attempt/reason/delay data,
not response bodies, credentials or URLs. See
[GitHub's rate-limit guidance](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#handle-rate-limit-errors-appropriately).

This does **not** retry deployments, mutations, asset transfers, `gh` verification,
or the frozen bootstrap-v1 downloader. The already installed old Updater handles
the first transition; its behavior is not retroactively changed. If that update
fails, inspect the real operation and recovery state before explicitly retrying.
Do not edit sealed slots or bypass backup/signature checks to obtain the fix.

New full-recovery format-1 summaries and encrypted manifests record
`applicationSchemaVersion` from the copied DB's `schema_migrations` and
`sqliteUserVersion` from `PRAGMA user_version` separately. The old `schema` field
remains a legacy alias of `sqliteUserVersion`, **not** the application's migration
number. Missing migration tables produce `applicationSchemaVersion: null`
(unknown); an existing empty history produces zero. Invalid histories fail
closed. Private snapshot/decrypted copies undergo SQLite integrity and FK checks;
the live source retains read-only access. These metadata fields do not prove
code-only rollback compatibility.

Historical format-1 points lacking the new fields remain readable without
rewriting any summary or encrypted archive. Do not infer their application
version from `schema`; inspect a private decrypted DB copy if needed. Recovery
configuration must be a plain object containing only the documented own keys;
arrays and inherited-name keys such as `constructor` are rejected. Capacity and
retention defaults are unchanged, and recovery storage remains separate from the
TeX Live CI mirror's 15 GiB budget.

## Source retention and request replay

Ready Sources remain reusable while the same owner's Jobs (all states except
`deleted` and `expired`) or undeleted Project revisions reference them. The
stored `expires_at` is the orphan deadline, not a hard lifetime for retained
input. Removing the last reference does not grant a new retention window;
expired input is no longer reusable and the next cleanup may remove it. Failed
or completed Jobs still retain input until their normal deletion. Uploading,
deleting, deleted and expired Sources never become ready through a reference.

Lookup, deduplication, queued-Job admission and cleanup share the database
package's Source reference predicate. Cleanup conservatively protects even a
malformed cross-owner reference, but that reference does not extend reuse.
Do not repair such inconsistencies by deleting storage manually. Build the
database package before directly running `deploy/scripts/cleanup.mjs` from a
source checkout (`pnpm --filter @latex-renderer/database build`); normal CI and
production deployment already build it before starting cleanup services.

`cleanup.completed` and Admin `/system/status` report `cleanupBacklog.count`
and `cleanupBacklog.oldestPendingSeconds` for the budgeted Job and Source
batches. Wait is measured from retention expiry, the scheduled retry time, or
the last update for explicit or interrupted deletion. The count includes
Sources that are eligible in the database but delayed by backup coordination.
When the count is zero, the oldest wait is `null`. If the cleanup run cannot
read the backlog, it logs a partial result with `cleanupBacklog: null`.

Each run processes up to two Job batches and two Source batches, with up to 100
items per batch. Cleanup stops starting batches at the `CLEANUP_MAX_RUN_SECONDS`
deadline (600 seconds by default) and finishes any batch it has started. Each
batch takes a turn across owners before taking more items from any one owner.
Within each owner's queue, interrupted deletions take precedence over other
eligible items.

When deletion made progress and reclaimable items of the same kind remain,
cleanup sets `jobCleanupFollowUp` or `sourceCleanupFollowUp` in its completion log.
Moving a Job to a scheduled retry or terminal deletion failure counts as progress.
The systemd service uses `--schedule-cleanup-follow-up` to return status 75 in
either case and arm `latex-renderer-cleanup-follow-up.timer` for one minute.
This timer requires the hourly cleanup timer to be active. Update recovery stops
the hourly timer and cancels any pending follow-up before checking for running or
queued cleanup. The hourly timer also covers work waiting on backup coordination,
active leases or a future retry. Direct invocations opt in to status 75 with
`--schedule-cleanup-follow-up`. The legacy `--schedule-source-follow-up` option
still returns 75 for Source follow-ups.

Each pass marks up to 100 eligible Draft previews for deletion, taking a turn
across owners before selecting more from the same owner. A full Draft batch can
trigger a Job follow-up even when all marked Jobs were deleted during that pass.
The Job backlog counts Draft previews once marked for deletion or eligible under
the general artifact retention policy.

Completed-Source request deduplication is remembered for a fixed 24 hours in
Web/Internal API; an unfinished upload reservation still lasts ten minutes.
Replay does not renew either deadline or pin Source bytes. Expired request keys
can be atomically replaced without waiting for scheduled metadata cleanup;
unexpired keys remain actor/operation-scoped and cannot be overwritten. Source
availability is rechecked inside the request-record write transaction. No DB
migration, physical ZIP rewrite, quota change or retention extension is needed.

MCP deduplicated begin/finalize returns the retained ready Source without
rewriting it. Unfinished upload expiry, integrity validation and writer leases
remain mandatory. A Source reference lasts at most 15 minutes and is not itself
a retaining reference; resolving it rechecks the Source's availability.

## Backup and restore boundaries

The scheduled format-2 backup includes a WAL-consistent database, Sources
referenced by undeleted Project revisions, and the PDF, SVG files and SVG manifest
of each marked final Job and each Job kept by a Project policy. The manifest records the exact output paths, hashes,
generations and links to their Project, revision, Job and Source. Ordinary Job
artifacts, previews and logs stay outside the backup. The database snapshot
keeps their historical metadata and marks their files unavailable for download.
It accepts both current `sources/<source_id>/source.zip` and migration-3 legacy
`jobs/job_<matching-source-suffix>/input/source.zip` keys. Repeated revisions of
one Source share one archive entry. Arbitrary database-supplied paths are refused.
The independent Updater's full DB/storage recovery points remain a separate system.

Each completed local backup applies the retention policy from its database
snapshot after any configured upload, including a failed one. All local archives
are kept until an administrator confirms the policy. Retention protects the
newest archive and the latest successfully verified archive. Uploaded copies are
outside its scope.

Before staging a backup, the runner counts committed SQLite pages including
the WAL, excluding freelist pages that `VACUUM INTO` drops. It adds Sources,
retained artifacts and fonts. The estimate allows 64 KiB for fixed metadata
and tar framing, 16 KiB per file for entries and filesystem allocation, and
512 bytes per revision for the manifest. Staging and the plaintext tar need
two copies of this estimate. The destination needs one plus 64 KiB for the
age header and 16 bytes per 64 KiB chunk including a final tag. Each filesystem
must also retain its configured reserve. A shared filesystem needs the sum of
both estimates plus the larger reserve.

Under the snapshot lock the runner checks free space again. The tar does
not exist during the copy, so the writer can use that space for DB growth.
After leaving the reserve and a block-rounded 64 KiB for the journal header,
the runner rounds the remaining budget down to whole blocks. The estimated
DB must fit and `prlimit` enforces this file limit. Other writers can still
consume free space.

Only a writer terminated by `SIGXFSZ` or reporting that signal alongside a
SQLite I/O error (reserved exit 74), with a single-link regular snapshot exactly
at its limit qualifies for a growth check. The runner removes that private
copy and its SQLite sidecars and repeats the live estimate. If committed
in-use pages now exceed the limit, it checks both storage budgets again
before one retry under the same lock with a fresh limit. Insufficient space
stops the run. A second confirmed growth failure records `data_growth` in
the internal `backupFailure` record. Only a successful snapshot proceeds to
lease registration and the capacity check using its actual size and contents.

Before measuring free space, a new run reclaims inactive `.pending-backup-*`
directories with the backup account's ownership, private mode, and expected
contents. A lock protects the staging directory through encryption and
publication, including while an encryption child outlives a killed parent.
Reclaiming a staging file linked to a published archive leaves the published
name intact. Use the installed runner for backups sharing a destination so all
writers take the staging lock. The managed backup's temporary workspace is
under systemd `PrivateTmp`.

Both backup and `restore-test.mjs` require Linux `/proc/self/fd`, GNU tar and age.
Directory descriptors pin the Source path; symbolic links, hardlinks, special
files, size/hash mismatches and SQLite integrity/foreign-key failures are errors.
The live database remains read-only. Integrity checks use only a private writable
snapshot/decrypted copy: Node 24.15.0 / SQLite 3.51.3 was observed to omit CHECK
constraint failures when opened read-only. No live schema or data is repaired.

Backup and restore check tar paths, types, sizes, and duplicate entries against
the manifest before publication or extraction. The verifier reads one listing
entry at a time. It also checks that every retained selection still has the same
PDF and SVG artifact identities recorded when it was marked. Run the decrypt/restore
test before migration and periodically thereafter. Format 1 remains DB-only.

For a same-release local archive, follow [guided host restore](BACKUP_RESTORE.md#guided-restore-on-a-managed-host). After interruption run `sudo n624-latex server restore recover` before any other host change. Check the audit checkpoint below and review restored accounts before lifting lockdown.

During a manual operator-approved restore, stop writers and validate the archive first.
Restore its DB, Source ZIPs and `jobs/` files as one recovery point. Copy retained
artifacts to the storage root using the `storagePath` recorded in the manifest.
Unmarking a final version or deleting live files does not remove them from
already published backups. The archive's canonical
`project-sources/<source_id>/source.zip` entry must go to that Source's **validated
database `storage_key`**, including the matching legacy Job input path; do not
blindly move all ZIPs to the current layout. Preserve configuration, secrets and
any separately required full storage backup.

An installed older backup script may already reject legacy Source keys. Since
the Updater runs the installed backup before switching application releases, such
a host can stop before receiving this fix. Do not bypass the backup gate or edit
sealed releases. Stop the update and arrange an explicitly reviewed, complete and
decrypt-verified recovery point plus a supported deployment/recovery procedure.

## Audit export sequence and recovery

Migration 18 gives each audit INSERT a durable increasing sequence, database
identity and row token; wall-clock timestamps and random audit IDs are no longer
export positions. Audit rows are append-only. Export adds `export_sequence`
(decimal string), `export_token` and `export_database_id` to the existing JSONL
fields. Consumers can use this tuple to recognize retries, including DB forks.

On the first run after migration, a valid legacy checkpoint causes **all retained
DB audit rows to be replayed once**. Some may duplicate previous exports. Missing
checkpoints also start from zero; corrupt checkpoints fail closed. No timestamp
can safely recover the old export position. Ordinary successful retries do not
replay acknowledged rows, but a crash or upload/checkpoint failure after durable
export can duplicate a batch: delivery is at-least-once, not exactly-once.

The exporter retains read-only DB access and uses a kernel `flock` in the audit
directory to reject concurrent runs. Do not unlink `export.lock`; the kernel
releases the lock when all owning descriptors close, including on process death.
Encrypted output and its directory are synced before checkpoint advancement;
the configured uploader must also report success first. Keep the uploader bounded
and idempotent. Existing batch/count bounds still apply; check `backlogMayRemain`
and `legacyReplay` in completion events when draining the migration backlog.

Audit pruning requires a validated format-3 checkpoint. It deletes only exported
rows older than `AUDIT_LOG_RETENTION_DAYS` (default 365), up to
`AUDIT_PRUNE_BATCH_SIZE` per run. Unexported rows remain protected even with old
timestamps. Obsolete sequence entries are reclaimed in bounded batches, retaining
live rows and the current checkpoint token; no permanent sequence history is kept.
An invalid checkpoint records an `audit-prune` failure without pruning audit rows.

The DB and external checkpoint are separate recovery state. After restoring an
older/different DB, a future position or mismatched token/identity stops export
and audit pruning. Do not hand-edit a sequence or checksum to make it pass:

1. Stop audit export and cleanup timers/services while reviewing the recovery.
2. Preserve the DB, existing encrypted exports and both current and legacy
   checkpoint files as evidence. Confirm the restored DB integrity, foreign keys
   and migration 18 using the private-copy preflight.
3. If the matching checkpoint is not trustworthy, explicitly approve replay of
   all audit rows **still present** in the restored DB. Move the current checkpoint
   and the old `BACKUP_DIRECTORY/audit-export.checkpoint` out of their active paths;
   account for any configured `AUDIT_EXPORT_CHECKPOINT`. Do not delete audit rows,
   reset SQLite sequence state, or remove the kernel lock file.
4. Run export with the installed service credentials, decrypt-check the new
   output and confirm the format-3 checkpoint. Resume timers and check completion
   events. Reconcile duplicate exports by database/sequence/token, not timestamps.

This cannot reconstruct rows absent from the restored DB; retain the older
encrypted exports according to the existing backup policy. Checkpoint replay does
not disable backup retention or create a permanent cache. Migration rollback is
described in [018_audit_export_sequence.rollback.md](deploy/migrations/018_audit_export_sequence.rollback.md).

## Ticket signing keys

Allow a few minutes. API requests and downloads may be interrupted while the renderer API, internal API and admin API restart. The worker continues running renders. Wait for updates and restores to finish.

1. Check `sudo n624-latex server ticket-keys status`. In [server setup](docs/server-settings-wizard.md#ticket-signing-keys), select **Ticket signing keys** or run `sudo n624-latex server ticket-keys rotate --reason routine`. Review the IDs and services, then repeat with `--approval ID`.
2. For routine rotation, let tickets expire. After 30 minutes plus 5 minutes for clock skew, preview `sudo n624-latex server ticket-keys remove KID --reason expired` and confirm with `--approval ID`. A legacy key without a known retirement time requires revocation first.
3. For a leak, immediately revoke the previous ID as owner under Administration → System. This invalidates its outstanding tickets. Remove it while revocation is in force. Never revoke the active ID.

After interruption run `sudo n624-latex server config recover`. An uncommitted rotation restores the prior signer. A new key that could have signed tickets remains available for verification for the same grace period.
