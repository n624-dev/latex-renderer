# B19 backup exclusion before retirement

Retirement requires [backup and deployment checks](font-fetch.md#retirement-and-rollback).
See the [offline procedure](font-supply-contract.md#offline-retirement-procedure) for lock order and evidence requirements.
The [shared flock](../deploy/scripts/backup-run-lock.mjs) covers managed
creation on the coordination directory itself, separately from `snapshot.lock`.
A successful exclusive attempt alone cannot establish safe retirement. The
[grace-period observer](font-supply-contract.md#b19-final-reference-accounting)
can still measure references. Its result cannot authorize a final transaction.
The [API maintenance pass](../apps/admin-api/src/services/font-runtime.ts)
uses the existing backup coordination directory. It reads the update manager
state and compares the current deployment with the managed run.
After 30 continuous days without references, the observer
repeats the decision under the creation, host, verification and snapshot
locks. A restart, restore or lost witness
restarts the observation period. Compact mode may end a period early.
A successful decision seals the generation for the existing cleanup pass.
It preserves lookup records, observed hashes and Debian release history.

## Follow one managed invocation

All three entry points reach [the same oneshot](../deploy/systemd/latex-renderer-backup.service).

- The [timer](../deploy/systemd/latex-renderer-backup.timer) activates its
  matching service. A schedule override changes the calendar. The
  [coordinator](../deploy/scripts/backup.mjs) recognizes a recent, unconsumed
  timer stamp and can wait up to 30 minutes before taking any snapshot lock.
- Admin Web and CLI use the [Admin route](../apps/admin-api/src/routes/backups.ts)
  and the backup control socket. [Create](../deploy/scripts/backup-control.mjs)
  requests a nonblocking start, tries to store the request time, then tries
  to wake an existing waiter with SIGCONT after a process and cgroup check.
  A direct service start also reaches the oneshot.
- Before deployment, bootstrap upgrade or application rollback,
  [restartBackup](../deploy/scripts/update-manager-helper.mjs) waits for its
  SQLite reader, restarts the installed service and waits for the command
  before closing the reader. Initial installation skips this restart.
  The updater's mutation lock does not cover timer or manual starts.

| Order | Observable coverage |
| --- | --- |
| WAL reader dependency, then `ExecStartPre` | The reader finishes its query and holds a connection. The service attempts an audit start marker. Marker failures are ignored. |
| `ExecStart` with `--create-only` | After any resource wait, `coordinateBackup` acquires the shared flock before attempting to save `running`. It retries contention before reading the current preflight profile and live data. Staging recovery, live size estimate, initial capacity check and work directory creation can run before `snapshot.lock`. |
| Snapshot and copy | The guard covers the second capacity check, SQLite snapshot and lease registration. The ID lease protects validation and copies of the registration files. The writer releases it in a `finally` before hashing the snapshot for the manifest. |
| After the copy | Creation finishes the manifest, tar inspection, encryption, publication, sync and staging cleanup. The coordinator checks the creation children and saves `archiveReady` while holding the shared descriptor. |
| Optional external upload | The coordinator releases creation before passing the encrypted archive to the sender. The work record stays running. The final `finished` attempt preserves publication on success or failure. |
| Successful creation, then `ExecStartPost` | A separate privileged `--retention-only` invocation bypasses `coordinateBackup`. Its verification directory lock starts after the creation process has exited. After a failed upload, creation takes that lock and runs retention inline before it exits with the failure. |
| `ExecStopPost` | The service attempts the result marker, including on failure. After service exit the result must match the invocation. During upload the live invocation identifies its start. |

The [legacy override](../deploy/scripts/host-mutation-policy.mjs) also
separates creation and retention. The [runtime](../deploy/scripts/privileged-runtime.py)
checks the release and drops privileges for creation. Its generation pins
protect code and tools. Backup dispatch checks restore state without taking
the updater lock. Direct script use without a coordination directory skips
the shared flock and snapshot protection. The no-argument script can run retention
inline and has a different lifetime from the installed service.

## Why a snapshot scan alone can miss creation

1. B19 holds only `snapshot.lock`, finds no lease and sees an idle service or
   a prior `finished` record. A start can now run the pre-hook, enter
   shared ownership, record `running` and reach preflight before ever needing that guard. It can
   even fail and record completion while B19 still holds the guard.
2. [Work records](../deploy/scripts/management-work.mjs) share one replaceable
   `backup` slot. A failed save returns false and creation proceeds. A missing,
   invalid or unreadable record, a waiting owner, a PID/start mismatch or
   unreadable process metadata can all yield `backupIsRunning() === false`.
   Even a valid old completion can survive a failed replacement. A new
   creation can claim the record during an upload. The old coordinator
   then leaves that record alone. The work file lock covers each update
   only, so a snapshot scan still needs independent creation exclusion.
3. Once copying ends, a fresh guarded scan can find no leases while an
   unrecorded backup encrypts or publishes. The
   [destination lock](../deploy/scripts/backup-staging.mjs) covers staging
   registration and sweeping. The private staging lock reaches the encryption
   child and publication, then closes before upload. A parent can die while
   a child survives. PID liveness of the coordinator alone cannot cover it.
4. Even with perfect record writes, there is a gap between `finished` and
   the [retention lock](../deploy/scripts/backup-retention.mjs), and the
   record stays finished during retention. Taking that lock cannot exclude
   creation or either audit hook.

Control status samples `ActiveState`, `Result` and sometimes `InvocationID`
separately from audit receipts, queued jobs and waits. Concurrent Admin reads
may share an in-flight request. Job listing can fail and the
[request policy](../deploy/scripts/updater-slot-entry.mjs) restricts command
arguments. [Update recovery](../deploy/scripts/update-recovery-host.mjs)
stops timers and checks `ActiveState` and `Job` together during quiescence.
That observation cannot prevent another start after the read. Polling twice
or imposing a freshness interval leaves the same race.

## Conditions for a retirement transaction

The [startup adapter](../apps/admin-api/src/services/font-startup.ts) uses
the [installed host checks](../apps/admin-api/src/services/font-backup.ts).
It takes exclusive creation access and opens a fresh control request.
The control service holds the host mutation and verification locks, checks
restore state and reads the latest audit markers. The API matches the
creation start and live invocation or completed pair with `archiveReady`.
Verification must have succeeded for this exact published file. A failed
upload still has a failed service result. A changed release, updater slot,
maintenance generation or directory requires new creation and verification. The [lock order](backup-run-lock.md#offline-transaction)
keeps the control request outside SQLite. All lock attempts are nonblocking.

- Queued requests, timer resource waits and audit hooks are outside creation.
  A waiting record cannot confirm completion. A woken writer waits for
  shared ownership before reading fresh inputs. Never fail a backup to let
  retirement proceed. Separate retention currently reads policy, verification
  state and backup archives. Require shared ownership there only if it reads
  files subject to retirement. Inline retention runs after publication.
- Confirm that all writers participate, older invocations have exited and
  the trusted coordination directory remains pinned to the same inode.
  Creation passes the shared descriptor to the snapshot, tar and encryption
  children. Ownership ends on last close. Before starting any sender the
  coordinator confirms that only it remains in the creation service cgroup.
  The sender takes configured arguments and the encrypted archive path.
  It inherits storage and database settings but has no contract to read
  registered fonts. Its children do not inherit the creation descriptor.
- Defer by default on mixed versions, uncoordinated writers, unknown child
  behavior or missing evidence. Elapsed time and idle status cannot clear
  those conditions. The retirement check records a fixed reason category
  visible to the user for each deferral, including contention, uncertain
  rollout, incomplete reader checks and failed verification.
- Try exclusive ownership **without waiting**. Under it, reread the work
  record and scan leases with [withBackupLeaseState](../deploy/scripts/backup-source-protection.mjs)
  under the snapshot guard. If the guard is already held, never wait for
  the run lock since a shared owner may need the guard. Require a confirmed
  publication and `hasActiveLease === false`. A locked empty or unrelated
  lease blocks retirement. Defer on contention, skipped callbacks, errors,
  changed identity or uncertain state, even when `backupIsRunning()` is false.
- Hold all four locks through the independent SQLite write transaction and its
  commit or rollback. Repeat both clocks, update state, current, staged and
  last-good bindings, all project and saved selections, holds, dependencies
  and render checks there. Revalidate directory identity before commit.
  Release in reverse order. Never export reusable permission or reenter
  the guard.

## Offline verification

The [retirement session](../tests/font-retirement-session.test.ts) replaces
a finished record and checks that a retry still needs independent confirmation
of that publication. After commit, a new lease on a supporting document protects
the registration during the separate cleanup scan. The session never carries
the transaction's lease set into cleanup.

The [Linux boundary tests](../tests/backup-retirement-boundary.test.ts)
use disposable data and local encryption and upload substitutes. During
preflight, copy, encryption, publication, upload and cleanup, separate
`flock` processes open the directory under the snapshot guard. Shared access
must succeed throughout. Exclusive access must fail through publication,
even with a missing or stale record. It must succeed during upload and
cleanup, after success or preflight failure and during separate retention
while the verification directory is locked. The tests also cover record
overwrite and a live empty lease with no run lock.

The [creation lock tests](../tests/backup-run-lock.test.ts) cover waiting,
fresh inputs, directory identity and parent death. An encryption child
keeps creation locked after its parent dies. A surviving sender has no
creation descriptor. The tests also check late success and failure against
a newer running or finished backup. These fixtures cannot certify actual host rollout
or external programs.

The [compact transition](../deploy/ci/test-hosts/transition.mjs) checks
the candidate after systemd creates and automatically verifies a backup.
The installed Admin API client runs as the application account. It matches
the receipt to the live database generation and the selected slot while a
separate process tries to take each of the four locks. The host check
reads the database without retiring any version. The
[startup regression](../tests/font-retirement.test.ts) exercises the
30-day observation, refusal, rollback and successful seal in a test database.

For the installed hooks and overrides, see the
[host policy cases](../tests/host-mutation-policy.test.ts). The
[manual start](../tests/backup-control-start.test.ts),
[timer status](../tests/backup-timers.test.ts),
[work record](../tests/management-work.test.ts),
[update restart](../tests/update-manager-deployment.test.ts) and
[lease ownership](../tests/backup-source-protection.test.ts) cases cover
individual parts of the sequence.
