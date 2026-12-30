# Backup creation and font retirement

**Keep retirement and deletion disabled.** A free directory lock only rules
out cooperating writers on that inode. Only isolated tests supply the
evidence for the [offline transaction](../packages/database/src/font-generation-retention.ts).
Deployment coverage and the latest completion cannot be established on
the installed host from the lock and work record alone.

## What the writer covers

The [coordinator](../deploy/scripts/backup.mjs) reads the timer stamp and
previous work record to decide whether to wait. After any resource wait it
takes a shared `flock` on the existing
`/run/latex-renderer-backup-coordination` directory. It retries contention
before writing `running`, reading the creation profile, inspecting staging
or estimating live data. Creation reads the database again under the
existing snapshot guard. A retry of the database copy stays in this same
run. The directory lock spans the copy lease, manifest, tar, validation,
encryption, publication, optional upload, work cleanup and the attempt to
save `finished`, including failure paths. No record write is required to
keep the lock.

The [run lock](../deploy/scripts/backup-run-lock.mjs) uses the existing
[descriptor lock](../deploy/scripts/mutation-lock.mjs). The snapshot
writer, both tar commands, encryption and upload inherit the open file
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
also runs retention inline before returning from creation.

## Offline transaction

The [internal adapter](../packages/database/src/font-retirement-exclusion.ts)
obtains the evidence provider before entering either lock. All further
checks are synchronous inside the final decision. Keep the provider local,
read-only and independent of the retirement transaction.

1. Establish that all writers participate, including after rollback, and
   that earlier processes and descendants have exited. Exclude unmanaged
   starts without a coordination directory. Verify that upload programs
   retain the descriptor for their entire work and do not unlock it. A
   program can close extra descriptors or delegate to a detached process.
   If the parent dies then, a surviving upload may be invisible. Without
   evidence covering the installed programs, defer retirement.
2. Require a stable directory across writers and readers. Keep a trusted
   open directory handle from a known quiescent point. Supply it as
   `{ handle, rootUid: 0, gid }` with the prepared application group ID.
   The helper checks the parent, mode `2770`, ownership and device/inode.
   Reopening the name after a privileged replacement cannot reveal holders
   of the old inode. If the pin or continuity is lost, defer until all
   writers have drained again. A path check cannot prevent a privileged
   rename between the final check and commit.
3. Call `withExclusiveBackupRun(directory, trusted, async (current) => …)`
   for the final decision only. It tries once. An unavailable lock or
   uncertain identity skips the callback and returns `undefined`. Callback
   failures propagate. Inside, the read-only `withBackupLeaseState` scan
   takes `snapshot.lock` once. Both attempts are nonblocking.
   A busy guard, skipped callback, any active lease (even empty or unrelated)
   or an uncertain scan blocks retirement.
4. Under both locks, read the work record with the expected backup UID.
   Require a complete `finished` record and an independently witnessed
   latest publication. The fixture captures file identity, size and change
   and modification times when it publishes completion. Compare them before
   and after reading and across checks. They detect changes only. No age or
   PID test proves completion. A failed save can leave an old completion in
   place. The provider must withdraw its witness whenever a newer invocation
   might be unaccounted for. Reading the same path twice cannot supply that
   evidence. A waiting request is outside the shared lock, but a `waiting`
   record alone cannot confirm the last completion.
5. Repeat the rollout checks, both lock identities, the record and the
   [transaction conditions](font-supply-contract.md#offline-retirement-procedure)
   under the SQLite writer and after sealing. Every participating writer
   needs the same guard to register a lease. Revalidate that guard and the
   guarded scan through commit. A directory change during the scan or
   transaction also vetoes retirement. This can conservatively defer on
   unrelated activity. It cannot detect a program bypassing the protocol.
   Keep both locks through commit or rollback and release in reverse order.
   A managed start may retry during this interval. There is no duration
   guarantee for the filesystem scan or database validation.

### Deferral handoff

Only after rollback or refusal and release of both locks, the optional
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
through the owner status query. Production retirement stays disabled.

The [offline Linux cases](../tests/backup-run-lock.test.ts) use a disposable
database and local commands. They cover admission after a wait, contention,
record failure, directory replacement, parent death and surviving children.
The standalone and descriptor-closing cases demonstrate gaps even with a
successful exclusive probe. The [transaction tests](../tests/font-retirement.test.ts)
exercise both guards, incomplete rollout, record loss and replacement, empty
leases, rollback after sealing and reporting after release.
