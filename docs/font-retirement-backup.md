# B19 backup exclusion before retirement

**Keep retirement disabled pending a safety report and owner approval.**
See the [offline procedure](font-supply-contract.md#offline-retirement-procedure) for lock order and evidence requirements.
The [shared flock](../deploy/scripts/backup-run-lock.mjs) covers managed
creation on the coordination directory itself, separately from `snapshot.lock`.
A successful exclusive attempt alone cannot establish safe retirement. The
[grace-period observer](font-supply-contract.md#b19-final-reference-accounting)
can still measure references. Its result cannot authorize a final transaction.
This investigation adds no writer, permission token or production caller.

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
| Snapshot and copy | The guard covers the second capacity check, SQLite snapshot and lease registration. The ID lease protects validation, copies and pack checks. The writer releases it in a `finally` before hashing the snapshot for the manifest. |
| After the copy | Manifest, tar, archive validation, encryption, sync, publication by hard link, directory sync, staging close, optional upload, completion log and work directory cleanup precede the attempt to save `finished`. The coordinator also attempts `finished` on failure, then closes its run descriptor on either outcome. |
| Successful creation, then `ExecStartPost` | A separate privileged `--retention-only` invocation bypasses `coordinateBackup`. Its verification directory lock starts after the creation process has exited. |
| `ExecStopPost` | The service attempts the result marker, including on failure. A missing marker or an incomplete pair cannot establish idleness. |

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
   Even a valid old completion can survive a failed replacement. Another
   writer can overwrite a live owner. The single unit normally serializes its
   own invocations, but the file itself provides no such exclusion.
3. Once copying ends, a fresh guarded scan can find no leases while an
   unrecorded backup encrypts, publishes or uploads. The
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

## Conditions for a future retirement transaction

- Queued requests, timer resource waits and audit hooks are outside creation.
  A waiting record alone does not block retirement. A woken writer waits for
  shared ownership before reading fresh inputs. Never fail a backup to let
  retirement proceed. Separate retention currently reads policy, verification
  state and backup archives. Require shared ownership there only if it reads
  files subject to retirement. Inline retention runs inside creation.
- Confirm that all writers participate, older invocations have exited and
  the trusted coordination directory remains pinned to the same inode.
  Creation passes the shared descriptor to children, including encryption
  and upload. Rely on the kernel releasing ownership at the last close.
  Never forcibly unlock or expire it. An external uploader can close extra
  descriptors or delegate work that survives its parent. Require evidence
  of inheritance through completion, including after parent death.
- Defer by default on mixed versions, uncoordinated writers, unknown child
  behavior or missing evidence. Elapsed time and idle status cannot clear
  those conditions. A future caller must record a fixed reason category
  visible to the user for each deferral, including contention, uncertain
  rollout, unverified inheritance and failed checks. No caller or reporting
  path is enabled here.
- Try exclusive ownership **without waiting**. Under it, reread the work
  record and scan leases with [withBackupLeaseState](../deploy/scripts/backup-source-protection.mjs)
  under the snapshot guard. If the guard is already held, never wait for
  the run lock since a shared owner may need the guard. Require a known
  non-running state and `hasActiveLease === false`. A locked empty or unrelated
  lease blocks retirement. Defer on contention, skipped callbacks, errors,
  changed identity or uncertain state, even when `backupIsRunning()` is false.
- Hold both locks through the independent SQLite write transaction and its
  commit or rollback. Repeat both clocks, update state, current, staged and
  last-good bindings, all project and saved selections, holds, dependencies
  and render checks there. Revalidate directory identity before commit.
  Release in reverse order. Never export reusable permission or reenter
  the guard.

## Offline verification

The [retirement session](../tests/font-retirement-session.test.ts) replaces
a finished record and checks that a retry still needs independent confirmation
of that publication. After commit, a new lease on a detached proof protects
the registration during the separate cleanup scan. The session never carries
the transaction's lease set into cleanup.

The [Linux boundary tests](../tests/backup-retirement-boundary.test.ts)
use disposable data and local encryption and upload substitutes. During
preflight, copy, encryption, publication, upload and cleanup, separate
`flock` processes open the directory under the snapshot guard. A shared
attempt must succeed and an immediate exclusive attempt must report
contention even with a missing or stale record. Exclusive acquisition must
succeed after success or preflight failure and during separate retention
while the verification directory is locked. The tests also cover record
overwrite and a live empty lease with no run lock.

The [creation lock tests](../tests/backup-run-lock.test.ts) cover waiting,
fresh inputs, directory identity, parent death and a surviving uploader
that keeps or closes its descriptor. These fixtures cannot certify actual
host rollout or external programs.

For the installed hooks and overrides, see the
[host policy cases](../tests/host-mutation-policy.test.ts). The
[manual start](../tests/backup-control-start.test.ts),
[timer status](../tests/backup-timers.test.ts),
[work record](../tests/management-work.test.ts),
[update restart](../tests/update-manager-deployment.test.ts) and
[lease ownership](../tests/backup-source-protection.test.ts) cases cover
individual parts of the sequence.
