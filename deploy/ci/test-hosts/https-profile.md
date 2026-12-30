# Installed HTTPS Apply review (#555, C1–C4)

**Automatic HTTPS updates remain off.** The installed guard always vetoes
supervision. A real application update can finish with the old managed
configuration. Neither that result nor a private candidate qualifies a host.

## One observation while A serves

The [caller check](https-profile.mjs) is independent and unwired. Its only
intended call site is inside the dedicated [serving A](https-predecessor.md)
driver after predecessor preparation releases mutation and before
`https-cleanup`. Use the same in-process context and serving result, with
maintenance timers paused, policy back on notify and activation fenced.
The extracted A staging tree is already gone. Never resume from JSONL.
The existing guest ends with listener shutdown and destruction.

`checkServingCaller(context, serving)` checks both sides of one authenticated
GET to the installed controller. It requires the native Debian classic
guest, A's idle selected and running slot, controller process and managed
Node, both selectors, package runtime hashes, old pair hashes and the same
active ingress invocation. It compares the installed controller fragment,
generated host overrides, existing [guest relay override](../install-github-relay.mjs),
sudo rule, launcher, guard, slot entry and both lock files with the
controller's mount view. Unknown overrides, bind mounts, changed identities
and extra controller write paths fail the check. It installs nothing.

Only a fresh nonce and matching ingress generation with
`managed / host-unproven / none` count. The [controller](../../scripts/update-manager.mjs)
compares the installed guard to its packed copy. The [guard](../../scripts/privileged-runtime.py)
dispatches status before lock maintenance. It samples mutation and the
existing helper lock nonblockingly before and after the packaged observer.
The check requires both files to exist. It must run outside any staging
lock. Busy, timeout, an older controller, missing evidence or any other
refusal stops the check. The controller allows one observation per ten
seconds with a 900 ms deadline. The helper has 750 ms. No retry, direct
invocation or fabricated reply.

This would demonstrate the actual status caller and the profile's early
checks at observation time. It cannot prove continuous lock ownership,
the effective transient unit properties during Apply, candidate access,
worker continuity or a change of serving generation. The [offline tests](../../../tests/ci-https-profile.test.ts)
check rejection and comparison only. No acceptance record is produced.

## What actually executes from A to B

1. For a managed-to-managed hop, A's Updater can prepare B.
   [requireTargetUpdater](../../scripts/updater-status.mjs) requires the
   target slot in advance only on the first managed hop. The controller
   checks the release and floors, records B's expected envelope, changes
   the request to protocol 2 `apply-locked` with A's exact release ID and
   releases its preparation lock before calling sudo. Use an explicit
   request only. The [controller service](../../systemd/latex-renderer-update-manager.service)
   drops to `latex-renderer-update`. Its strict write exceptions cover
   state, sockets and legacy generation locks, excluding the candidate
   directory and installation files.
2. The [sudo rule](../../sudoers.d/latex-renderer-update) names one
   [launcher](../../scripts/update-manager-helper-launcher.sh). The
   launcher rejects arguments. It asks PID 1 for a separate root exec
   service with pipes, wait and collection, control-group killing, a
   two-hour maximum, one-minute stop timeout and fixed environment removals.
   The command is `/usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py updater-helper`.
   A root EUID, parent PID 1, matching managed active and confirmed Node
   paths and cgroup v2 `/system.slice/run-*.service` still yield
   `host-unproven`. The name pattern alone cannot identify that command,
   its caller or its sandbox.
3. The guard bounds stdin at 32 KiB and replays it privately. Under
   mutation then helper exclusion, before generation pins, it checks
   restore and installation conflicts. Setup or reload journals and
   either staging entry block normal Apply. The special single-lock
   activation preparation cannot supervise. Missing consent requires
   explicit adoption even for exact legacy bytes. Opt-out and changed
   bytes veto HTTPS. On profile refusal `_update_helper` logs the
   reason and **execs the ordinary helper**. No waiting Python parent,
   post-deploy ingress check or nested Apply follows on this path.
4. The [slot entry](../../scripts/updater-slot-entry.mjs) matches inherited
   descriptions by device and inode. The [helper](../../scripts/update-manager-helper.mjs)
   rechecks protocol, settled state, activation and A under mutation,
   verifies and builds B, restarts backup and enters [full recovery protection](../../scripts/update-recovery-host.mjs).
   Writers including ingress stop for a fresh encrypted A database and
   storage point. The [driver](../../scripts/deploy-production-release.sh)
   moves inherited fd 3 to 9. It uses the live operation journal to detect
   prior ingress activity and restarts the listener on the old bytes for
   public smoke. Re-establish the old worker baseline **after** that
   restart. A different PID from before deployment proves no reload.
5. [Preparation](../../scripts/prepare-host.sh) captures A before moving
   current, stages and nominates B and checks the completion units.
   After smoke, pruning verifies the locked selection and records B.
   Require [retention](../../scripts/release-retention.mjs) with successful
   entries starting B, A, previous A and no deletions. Generation pins
   expire with their owners. Recheck both A points and their referenced
   releases through recovery. Point collection can remove older points
   under age, count or space pressure. Scheduling cutover after ten seconds
   proves neither helper success nor activation. The [activation gate](../../scripts/updater-activation.mjs)
   needs mutation, an idle controller without an error and B's envelope.
   The guest barrier separately prevents scheduled cutover.

## Blockers before supervision

- **Caller and trust.** The [branch transport](../installed-update-apply.mjs)
  overrides controller startup, binds a different launcher and runs
  `installed.py` with a transport import prepended to the snapshot loader.
  Even the nested snapshot would inherit that change. The real verifier
  still checks branch provenance through the adapter. This is different
  from installed release trust. The [historical probe](ingress_evidence.py)
  substitutes a Python payload under the launcher properties. Keep its
  independent `rollback-incompatible` refusal and the [single-archive controls](https-pair.md).
  Neither supplies a stock supervised caller. Require an admitted pair
  with unchanged dispatch and the existing verifier and build access.
- **Rollback.** Both validation manifests require `rollbackCompatible=false`.
  B prevents automatic code rollback on deployment failure and the
  controller records `previousRollbackCompatible=false` on success.
  The rollback helper independently checks the active manifest. Equal
  schema numbers or matching readers grant no exception. Test encrypted
  full restoration, owner access and rendering separately. Application
  rollback success needs a genuinely eligible release pair. HTTPS
  restoration must leave B installed.
- **Dormant supervisor.** Only after qualification would `_update_helper`
  check the forward request, pin A and its slot, then use `_wait_for_update`
  to wait for the ordinary helper under both locks. A failed child
  exits before any candidate. Preparation exit 75 leaves A in place.
  After zero exit, `_apply_update_ingress` and `_require_update_selection`
  must recheck the direct B release, retention, unchanged pair, runtime,
  installed guard, completion units, current A slot and nominated B with
  no pending activation. Both need exact unique envelopes and packed tools.
  The [reader checks](../../../docs/standalone-ingress.md#application-update-admission-and-recovery)
  compare recovery, lock, template, host and slot bytes. They do not read
  the schema rollback flag. Profile refusal remains in the later checks.
- **Publication and recovery.** Require every [native case](https-pair.md#evidence-still-required-on-both-native-architectures)
  on both CPUs. The supervisor lends only mutation on fd 3 to the
  nested child and retains both locks and generation pins. Prove exact
  management and TLS inputs, exclusive non-root loopback candidate,
  denials, rate limits and cleanup, journaled configuration rename,
  dedicated reload, fresh worker and TLS proof before recording success.
  On failure require old pair and historical serving proof or preserved
  evidence for local recovery. Check edits and interruptions at every
  phase. A hard kill can prevent candidate cleanup in `finally`. Check
  the child and private directory separately. LAN also needs independent
  front evidence without enrollment or external certificate requests.
  Boot runtime recovery precedes stopped authentication recovery. Only
  the scheduled online owner can finish a valid same-boot handoff.
  Require expiry refusal across a replaced volatile lock even if the
  container retains the kernel boot ID. Setup retry must preserve conflicts.

## Owner decision

Keep the veto. Review a separate change restricted to the existing
protocol 2 forward supervisor. Require original argv and installed bytes,
PID 1's exact transient main process, invocation, effective command,
properties and sandbox, plus evidence linking it to the checked controller.
Fail closed if that link cannot be established. Verify the helper's own
mounts, candidate and journal access, system bus, host network and
cross-user procfs visibility under existing permissions. Add no selector,
credential, test exception or new command.

The [Updater guard](../../../docs/independent-updater.md) checks for
pending setup and ingress recovery under the mutation lock before stopping
the controller. It repeats the check after reacquiring the lock and before
selecting the candidate slot. If a conflict appears between checks, resume
preserves a running controller and refuses an uncommitted slot.

Keep the installed verifier and launcher unchanged. Verify encrypted restore
and HTTPS configuration recovery separately on both architectures.
Application rollback remains unproven until a compatible pair is available.
An HTTPS failure after deployment cannot request application rollback.
