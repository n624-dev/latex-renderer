# Backup creation and font retirement

The [API](../apps/admin-api/src/services/font-startup.ts) pins the coordination
directory once at startup. The [transaction](../packages/database/src/font-generation-retention.ts)
requires both a verified backup and live exclusion. No separately issued
retirement files are read.

The installed [backup control service](../deploy/scripts/backup-control.mjs)
holds the host mutation and verification locks for a private status request.
The [host ACL](../deploy/scripts/privileged-runtime.py) stays unchanged.
The API checks the connection and the holder's process identity before
committing and closes its side after the decision. A lost holder or a
request lasting 30 seconds stops the decision before the service timeout.

## What the writer covers

The [coordinator](../deploy/scripts/backup.mjs) reads the timer stamp and
previous work record to decide whether to wait. After any resource wait it
takes a shared `flock` on the existing
`/run/latex-renderer-backup-coordination` directory. It retries contention
before writing `running`, reading the creation profile, inspecting staging
or estimating live data. Creation reads the database again under the
existing snapshot guard. A retry of the database copy stays in this same
run. The directory lock spans the copy lease, manifest, tar, validation,
encryption, publication, sync and closure of staging. Before releasing the
descriptor, the coordinator checks that the creation service's cgroup
contains only itself with no descendant groups. All live file reads and
creation commands have returned by then. Missing cgroup information or
another process at this point prevents retirement.

Managed creation adds `backup.archiveReady` to the existing work record
before starting any upload. It identifies the invocation, the archive by
name, device, inode, size and timestamps, the time of publication, the
snapshot's maintenance generation, release directory, selected updater
slot, coordination directory and the result of the reader check.
The record stays `running` through upload and cleanup while this invocation
owns it. A later `finished` preserves the publication, even on upload failure. Neither state alone
proves successful creation. A failure before publication has no such
entry. A missing entry after an upgrade requires the next managed creation
and verification.

Each coordinator takes a short exclusive lock on the work file itself
for each read and replacement. It checks that the locked inode still has
that name, retrying after replacement. After claiming the record, the
coordinator checks its PID and process start time before updating it.
The final rename publishes `finished` and sets or clears `backupFailure`
together for an identified run. A late sender cannot overwrite another
run's progress or outcome. No record lock spans an upload or a resource
wait. A failed save leaves the backup free to proceed.

The service runs creation as `latex-renderer-backup` with group
`latex-renderer`. The [legacy launcher](../deploy/scripts/privileged-runtime.py)
drops to the same account and calls `os.execve` in the systemd process.
The PID stays the same. An extra PID, even a parent, fails the reader check. The
[updater](../deploy/scripts/updater-slots.mjs) publishes its directory
with mode `0755` and its root-owned `state.json` with mode `0644`.
Creation reads the selected slot before and after the copy. An unreadable
state, pending switch, candidate or changed slot leaves the backup usable
for recovery but supplies no usable slot for font retirement.
Admin API runs as `latex-renderer`. It can read the group-readable
profile and work record and inspect archive metadata without reading the
encrypted contents or the private key.

The [run lock](../deploy/scripts/backup-run-lock.mjs) uses the existing
[descriptor lock](../deploy/scripts/mutation-lock.mjs). The snapshot
writer, both tar commands and encryption inherit the open file
description. Encryption retains its staging lock on descriptor 3. Closing
one reference leaves all the others intact. The kernel releases the lock
on last close, including process death. There is no unlock command, marker
file, expiry or stale-lock cleanup.

The [installed service](../deploy/systemd/latex-renderer-backup.service)
uses `--create-only`. The request, timer wait, WAL reader and audit hooks
are outside this interval. The separate
[retention command](../deploy/scripts/backup-retention.mjs) reads the
retention setting in SQLite, the verification receipt, retention state and
encrypted archive metadata. It does not open live font, Source or Job files.
It keeps its existing verification lock. The direct no-argument command
also runs retention inline before returning from creation. After a failed
upload the service does the same under the verification lock, because
systemd skips `ExecStartPost`.

The coordinator releases its descriptor before invoking
`BACKUP_UPLOAD_EXECUTABLE`. It passes the configured arguments followed
by the published `.age` file. The command inherits the service environment,
including `STORAGE_ROOT` and `DATABASE_PATH`. Its input contract is the
self-contained archive. It has no role in reading registered fonts.
The sender and its children receive no creation descriptor. Sender exit,
the number of processes with the backup UID and the eventual service
result cannot establish whether creation finished reading fonts.
Upload errors still fail the service and retain their existing failure
record. The automatic verification trigger follows service success.
During a long upload or after failure, a separate verification of this
same archive is required if it has not already been verified.

## Offline transaction

The [internal adapter](../packages/database/src/font-retirement-exclusion.ts)
keeps the control read outside both the snapshot guard and SQLite.

1. Verify the dedicated service account, effective systemd creation command,
   coordination path, control group and selected release. Require the creation
   reader check from publication and an empty verification service cgroup.
   The backup UID identifies the record and archive owner. A sender can
   still be running under that UID. Only the installed managed writer is
   supported. A direct script without coordination cannot
   participate in exclusion.
2. Use the original directory handle with the prepared group, root owner,
   mode `2770` and a protected parent. Never open a new pin after replacement.
3. Call `withExclusiveBackupRun(directory, trusted, async (current) => …)`
   for the final decision only. It tries once. An unavailable lock or
   uncertain identity skips the callback and returns `undefined`. Callback
   failures propagate.
4. Under exclusive creation access, send the exact line `status retirement`
   over the existing [owner-only socket](../deploy/systemd/latex-renderer-backup-control.socket).
   The root [backup control](../deploy/scripts/backup-control.mjs) uses
   the existing status queries and nonblocking descriptor locks allowed by
   [the launcher](../deploy/scripts/updater-slot-entry.mjs). The service tries
   the mutation lock, checks the restore journal and tries the verification
   directory lock. All lock attempts are nonblocking. Require an inactive,
   successful verification unit and matching root start and success markers.
   Match the creation start marker to the live invocation during upload or
   to its result marker after service exit, including a failed result.
   Match that invocation to `backup.archiveReady` and the archive to the [verification receipt](../deploy/scripts/backup-retention.mjs).
   Check the receipt time inside the verification interval. The latest
   archive must still be present. Check the deployment, maintenance generation
   and directory identity. Missing fields in older records defer removal.
   The read-only `withBackupLeaseState` scan then tries `snapshot.lock` once.
   A busy guard, skipped callback, any active lease (even empty or unrelated)
   or an uncertain scan blocks retirement. Compare the work record and
   archive identities again through commit.
5. Repeat the rollout checks, both lock identities, the record and the
   [transaction conditions](font-supply-contract.md#offline-retirement-procedure)
   under the SQLite writer and after sealing. Every participating writer
   needs the same guard to register a lease. Revalidate that guard and the
   guarded scan through commit. A directory change during the scan or
   transaction also vetoes retirement. This can conservatively defer on
   unrelated activity. It cannot detect a program bypassing the protocol.
   Keep all locks through commit or rollback, then release the snapshot
   guard, end the control request and release creation.
   A managed start may retry during this interval. There is no duration
   guarantee for the filesystem scan or database validation.

### Deferral handoff

Only after rollback or refusal and release of the locks, the optional
`onBackupDeferral` receives one reason. The first failed check selects
`legacy_writers_unknown`, `writers_unknown`, `upload_protection_unknown`,
`exclusion_unavailable`, `run_record_unknown`, `lease_unknown`,
`backup_running` or `unknown`. Contention cannot establish activity.
Never send raw records, exceptions or paths. Observation, ordinary
ineligibility, SQLite contention, interruption and success produce no report.
Reporting failures never trigger retries. In isolated offline attempts,
`retireOffline` starts the [owner's historical record](font-retirement-deferral.md)
before either lock on a separate zero-timeout SQLite writer. The start
commits before admission. The fixed reason goes to that attempt's recorder
after release, even when no optional observer is installed. The
[recording tests](../tests/font-retirement-recording.test.ts) read the result
through the owner status query.

The [offline Linux cases](../tests/backup-run-lock.test.ts) use a disposable
database and local commands. They cover admission after a wait, contention,
record failure, directory replacement, parent death and surviving children.
A surviving sender leaves the lock free. A successful exclusive probe
alone cannot confirm a missing publication. The [transaction tests](../tests/font-retirement.test.ts)
exercise both guards, incomplete rollout, record loss and replacement, empty
leases, rollback after sealing and reporting after release.
