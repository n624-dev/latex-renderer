# HTTPS configuration recovery rehearsal (#555 C4)

**Recovery only.** [The module](https-config-recovery.mjs) runs inside a
separate disposable transition guest. Automatic HTTPS application remains off.
The historical helper must still refuse with `rollback-incompatible`.
The installed forward profile still returns `host-unproven`. See the
[Apply review](https-profile.md) and [control pair](https-pair.md).

This case tests recovery alone. The historical application transition
already installed B. The custom PEM fixture starts on the current template.
The old pair comes from the frozen reviewed configuration. No old worker
was serving before an A-to-B HTTPS switch in this case. The negative
control uses a real observer and a seeded uncommitted journal. It cannot
establish a successful publication, a failed supervised update, automatic
eligibility or application rollback.

## Hosted procedure

Run the existing [branch validation](../../../.github/workflows/server-update-validation.yml)
on `test/v1.13-hosts` twice at the same reviewed commit. Select
`baseline=transition`, `ingress_rehearsal=true` and one `transition_cell`
per run, first `debian-amd64-classic` and then `debian-arm64-classic`.
The [installed transition](../../../.github/workflows/installed-transition.yml)
adds one native runner per dispatch with the earliest baseline (v1.7.4),
hostname acceptance off and its own guest and volumes. The `all` selection,
release workflow and other branches have no recovery guest. The normal
two-build verification still applies whenever the caller supplies the pins.
Keep historical retention and expiry, compact, serving-A, encrypted restore,
C6, fonts and ordinary transition cases separate. Never consume their journals
or append to their acceptance streams. Keep the existing verifier, package,
runtime, network, trust, time limits and cleanup. No live host or local run.

1. Keep [transition.mjs](transition.mjs) through candidate smoke, the
   `applied` record, maintenance pause and `rehearsePair`. In this separate
   case pass the verified in-process `target`, current `slot` and
   `historical` baseline root to [rehearseIngress](ingress-fixture.mjs).
   After writing the pair and environment, enable only the listener under
   the same mutation lock. Let systemd reload the unit definitions before
   the first completion timer check. Restart the application
   units with the installed Web service to load the new port 8443 origin.
   Prepare the observer before starting the listener.
2. Continue only after Python `access` succeeds. Classic returns no worker
   digest. Measure the live worker without changing unit files or reloading
   systemd between probes. With both journals idle, stage the confirmed
   runtime under the mutation lock. Release the lock.
3. **Before stopping the listener**, outside `fixtureStore.locked`, call
   `stageConfigRecovery({ target, slot, historical, journal, seed })` with
   that fixture's unused in-memory template and exclusive seed function.
   The module acquires mutation itself. It checks the actual installation,
   B receipt, slot, ledger, authority, current routes, template nonce and
   guest certificate. It seeds only `recording` with both new files in place
   and the live worker as the baseline. The real observer must withhold
   that worker and reject the probe. It fails before sending a second route
   request. An arbitrary exception or unavailable listener fails the case.
   Never convert an existing commit or synthesize a worker.
4. Keep the returned pending record with the trusted runner for this
   attempt. Compare its commit, archive, architecture, boot and slot with
   `applied` and both old hashes and current configuration with the control.
   Stop the fixture listener as usual.
   Do not enter the original second seed, `pending` or `retain` branches.
   Leave the unsealed journal for the installed boot owners. Never restart
   authentication recovery on the old boot for the success case.
5. Use the existing clean container restart, persistent volumes and new
   volatile lock in [transition-container.sh](transition-container.sh).
   Continue the same restricted Apply case with its original branch and
   guest environment. Call `observeConfigRecovery` once
   the dedicated service is running, **before the completion timer fires**.
   The [watcher](https-recovery-watch.py) starts alongside the normal boot
   wait. It reads the installed timer's monotonic deadline and requires
   the locked sample to finish and release mutation at least one second
   before that deadline, within a 15-second window. It checks for a waiting
   timer, zero last trigger and zero service start on both sides. A queued
   job counts as late even if the service has yet to run. A missed
   sample, lock conflict or incomplete proof fails the attempt. Do not hold
   up the timer, change dependencies, start the completion unit manually,
   call internal dispatch or relax TLS checks.
6. Require exactly one matched pending and final record per fresh guest
   and verified destruction. Bind them to the original run ID, attempt,
   ref, archive and native package. Keep only the bounded public fields,
   never the journal, environment, private material, HTTP data or raw
   exceptions. The [guest and runner checks](https-recovery-guest.mjs)
   verify the five prerequisite records and the pending line before restart.
   The private runner copy (16 KiB maximum) goes to the observer on stdin.
   Require identical bytes in the guest before and after observation.

## Review within one day

Require a successful job and inspect `transition.jsonl` in
`transition-<commit>-debian-<architecture>-classic-earliest-<attempt>-config-recovery`.
Accept only these three lines in order, with no failure or extra record.

1. `recording` reports `failure=unchanged-worker`. The `controlGuard=compatible`
   result applies only to the private control pair. Match the run ID,
   attempt, source ref, tag, commit, archive, native package digest and
   architecture to this run. Keep the old hashes and current hashes separate.
2. `https-config-recovered` binds the exact first line including its newline
   by `pendingDigest`. Require unchanged application, slot, peer and old pair,
   new boot and lock, three distinct worker hashes across the two records,
   and true `beforeTimer`, `scheduled`, `routes` and `cleared`. Require
   `recoveryOnly=true`, `published=false`, `qualified=false` and
   `applicationRollbackProven=false`.
3. `destroyed` confirms removal of the guest, all three volumes and image.
   A missing line or failed removal invalidates the run.

Rehearsal 1061 job 163842542492 reported both `apply/config-recording`
and `destroy`. Neither record identifies the failed check or proves
that the journal was written. The original recording stage began after
the helper and observer checks. A shared failure with serving A remains
unconfirmed.

Rehearsal 1139 stopped at `apply/config-sample` before the certificate
check or journal creation. Read `config-sample` for the management record
and `config-environment` for the installed settings. Check
`config-installation`, `config-unit`, `config-nginx` and `config-service`
to locate a failure in the installation reader. At `config-classify`,
require an active managed listener on the local test origin at port 8443.
At `config-pair`, compare both files with the reviewed pair. Expect
template `1.13.0` before recording and `1.11.0-rc.2` after rollback.

In rehearsal 1192, `apply/config-service` placed the failure after the
management record check. It did not identify the systemd property.
Check `config-service-state` for unit state, `config-service-reload` for
stale definitions and `config-service-pid` for process identity.
The suffixes `pre`, `start` and `hup` identify the three command checks.

Rehearsal 1251 reported only `apply`. That record does not establish
whether the guest reached the service checks. Check `config-fixture`
for the saved data and `config-smoke` for the installed render test.
`config-resume`, `config-applied` and `config-pause` distinguish maintenance
changes from writing the applied record. The pair and ingress checks
report their own stages. Check `config-copy` if the runner could not
copy and validate the guest records.

Rehearsal 1320 stopped at `ingress-timer-stale`. For subsequent runs,
`prepare` marks the check before observer installation and `live` marks
the check with the listener running. A `query` failure means the property
could not be read. A `stale` result means systemd requested a reload.
An `invalid` result means the answer was missing or unexpected.

On failure use only the fixed stage and status. During Apply, distinguish
guest admission and selection (`config-guest` through `config-selection`),
the live service, TLS, worker and files (`config-sample` through
`config-files`), and the intent, routes and observer (`config-intent`,
`config-routes`, `config-inspect`). Only then can `config-seed` create
the journal. `config-journal`, `config-rejection` and `config-recheck`
cover the independent read, unchanged-worker refusal and final checks.
`config-binding` and `config-append` cover the evidence handoff.
Check `config-pending` for
the first two boot identities and the handoff, `config-observe` for early
sampling or scheduled completion, `evidence` for the final comparison and
`destroy` for disposal. Do not reuse records from a previous attempt.

Both 1139 guests reported `destroy/volumes-timeout`. That stage
covered both removal and the subsequent check. Now `destroy/volumes`
identifies removal and `destroy/volume-check` identifies the listing.
Only a timeout adds `-timeout`. Require successful removal and an empty
listing. Reject any `destroy` failure, including `destroy/guest`,
`destroy/image` or `destroy/files`. Keep the earlier Apply failure.

Both guests use the [existing cleanup budget](transition.md).
Subtract failure collection and guest removal from 105 seconds. Allow
up to 90 seconds for volume removal. Reserve the remaining 45 seconds
of the 150-second grace period for termination, listing and image cleanup.

## Evidence and retry rules

- [Stopped recovery](../../scripts/privileged-runtime.py) runs through
  `host-boot auth` after runtime recovery. The inherited lock and checked
  runtime select `recover-stopped`. [The transaction](../../scripts/ingress-reload.mjs)
  restores the record first and then Nginx under their respective intents.
  It returns `pending-health` without a signal or probe. The protected
  [store](../../scripts/ingress-reload-store.mjs) retains the decision.
  Require changed PID 1 invocation evidence from stage0 and a new lock.
  The container kernel boot ID can stay unchanged.
- Observe the canonical `restoring` envelope, checksum, restored decision,
  original transaction and both old files before completion. This checks
  shape and continuity of the sampled data. Only the installed owner
  authenticates the seal against its binding and file identity. Release
  mutation before waiting. Reuse [scheduled_result](ingress_evidence.py)
  for the actual service, timer, sandbox, ordering and successful exit.
- [Online recovery](../../scripts/ingress-runtime-host.mjs) must use the
  same boot and lock. It records `rollback-reloading`, issues a guarded
  reload and requires the [historical handoff](../../scripts/ingress-legacy-reload.mjs)
  and fresh route verification before clearing. Require the same master,
  listener and file identities with a different worker. Independently
  check the old canonical record, actual peer fingerprint, verified chain
  and hostname, health, direct Gateway and denials on fresh worker-owned
  sockets via `verifyOldRoutes`. A missing echo cannot identify the old
  template. Require empty journals and staging and unchanged B selection.
- Preserve only the allowed failure evidence. No automatic reset, reseed or cleanup
  of operator edits. Missing consent requires confirmation. Changed bytes,
  ownership, permissions, links, unit, TLS inputs or opt-out veto recovery.
  A durable commit stays committed. The scheduled owner retries only busy
  admission with unchanged evidence. An interruption after advancing to an
  unsealed rollback intent needs a fresh stopped decision before scheduled
  completion. Never replay a retained seal across lock replacement. Keep
  the original expiry test and require a separate expired restoration case.

[Offline tests](../../../tests/ci-https-config-recovery.test.ts) use the
transaction and observer with simulated files, commands, procfs and sockets.
They include a failed current-template challenge, interrupted renames,
stopped retries, online handoff, probe failure and edit protection. They
cannot attest PID 1, installed admission or physical durability.
[Runner tests](../../../tests/ci-https-recovery-guest.test.ts) intercept
Docker and exercise the evidence filter and destruction trap. The
[watcher tests](test_https_recovery_watch.py) simulate timer and lock-release
timing. The owner still needs to review hosted evidence on both CPUs.
Real supervision, interruption during candidate execution and publication,
live edit and expiry cases, automatic LAN front and TLS, and a compatible
application rollback remain open. Keep encrypted full restoration independent.
