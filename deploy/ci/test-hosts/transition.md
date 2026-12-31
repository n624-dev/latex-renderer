# Installed transition coverage

## Which cells to run

| Event | Required cells | How to run |
| --- | --- | --- |
| Pull request | None | PR CI runs the contract and package tests below. |
| Rehearsal | One affected cell for debugging, all ten for full coverage | Dispatch `server-update-validation` with `baseline=transition` and e.g. `transition_cell=debian-amd64-compact`. The cell defaults to `all`. The `baseline=all` selection also includes this lane. |
| Release | All ten | Draft upload requires the same run's verified assets, tagged commit and successful evidence upload from every cell. Branch results cannot satisfy this gate. |

Rehearse on a branch declaring a managed RC version newer than v1.7.8.
The branch attestation checks the version in that exact commit. No tag or
release is needed. Each cell provisions once and uses the same container
for three boots, with one extra boot in the first custom PEM rehearsal below.
Debian 13 and Ubuntu 24.04 each run classic and compact
on native amd64 and arm64, starting at v1.7.4. Two more cells of a full run
start at v1.7.8, reached from v1.7.4 by an automatic update: Debian amd64 classic and Ubuntu arm64 compact. The ceiling
is 360 runner-minutes for one cell or 3,600 for all ten, plus the shared build and verification jobs. Record
actual durations in the first hosted rehearsal.

## Evidence by scenario

If provisioning stops during the TeX Live pull, check the final Docker
error. In rehearsal 1192 the registry reported a missing compressed layer
after the native image was selected. The download helper retries that
specific error up to twice with the same digest. It keeps each error in
the log. A missing manifest, permission failure or digest mismatch still
stops the pull. If the layer remains unavailable, check the published
image before repeating the rehearsal.

| Scenario | CI coverage | Scope |
| --- | --- | --- |
| Earlier versions | The predecessor jobs check automatic deferral on v1.7.3 before the explicit hop to v1.7.4. PR CI runs `frozen-bootstrap.test.ts` and `managed-bootstrap.test.ts`. | The installed matrix starts at v1.7.4 and v1.7.8. |
| Prior Stable as Latest | A v1.7.4 host with automatic policy may apply v1.7.8, which has been Latest since 2026-12-16. The cells that start at v1.7.8 install v1.7.4, let its automatic policy apply the published v1.7.8 as Latest, and then complete the transition. | `apt-promotion.test.ts` covers eligibility under the historical archive name. Operators who need to stay on v1.7.4 should select Check and notify only before rollout. |
| Publication and automatic policy | PR CI checks promotion evidence and release binding. Each installed cell checks the operation journal for both simulated Latest responses and compares the application, slot, policy files, renderer units and invocation IDs across APT installation. | `installedLatest=up-to-date` models v1.7.4 itself. `managedLatest=unavailable` models a newer Stable with the managed archive name. |
| Busy host, interruption and retry | Each installed cell checks lock contention, interrupts public preflight after fencing, restarts PID 1 and retries. PR fixtures check transaction boundaries. | The separate, manually dispatched `test-host-hardening` workflow runs `preflight.py` in a supplementary KVM guest and `transient-manifest.py` in containers. |
| Legacy verifier, bootstrap and rollback | Each cell checks verifier repair, public bootstrap, Apply, data and rendering, encrypted recovery with the guarded slot retained, live advisory refresh (or its recorded absence before the first publication), verification of a new backup and another boot. | Classic starts with a verifier symlink and compact with only the system verifier. See the schema limitation below. |
| Fresh setup and recovery | PR CI runs `check-apt-package.sh` on a clean host. Validation and release jobs run `fresh-setup-preflight.mjs` with `setup-boot-recovery.mjs`. Installed cells check status and acknowledgement using a disposable journal for a verified point. | The lane checks effective recovery and controller commands and the live controller identity. Other privileged process identities have separate fixture coverage. |
| Runtime and installer contracts | PR CI runs `update-privileged-runtime.test.ts`, `privileged-runtime-fixtures.py`, `update-helper-github-cli.test.ts` and `install-github-cli.test.ts`. | `check-package.mjs` inspects extracted contents and skips installed preflight. |

Two fixtures are manual only. `preflight-installed.py` needs the
`stage-preflight.sh` overlay, fixed account IDs and a separate two-boot guest
with seeded state. `bootstrap-interruption.py` needs a fresh snapshot of a
preflighted guest and a newer published version. It temporarily changes the
installed package during publication. Neither can reuse the release cell's
live host and unpublished candidate.

## Reviewing a run

Every cell deploys its published baseline in classic mode. Compact cells then reconcile
the installed services and authenticate through the active listener.
The branch fixture supplies release metadata and the workflow bundle only
inside the guest. The verifier checks the workflow, ref, commit and digest.

The five JSON lines cover paused preflight, ready independent Updater,
applied application, restored application and final boot. On failure, read
the last line for the stage and exit status. Completed records and failure
details each have a 16 KiB limit. When the guest is available, the failure
record includes unit results and up to 40 recent journal lines from renderer
and test host units with tokens and home paths redacted.

Schema 50 cannot be rolled back to schema 49 by switching code alone.
The controller checks this before verifier layout. All three layouts must
refuse rollback. The cell restores the verified encrypted point and host
snapshot taken after guarded bootstrap. Verifier-specific refusal is covered
by injected tests in `update-helper-github-cli.test.ts` and
`update-manager-deployment.test.ts`. Installed verifier-specific refusal and
successful application-only rollback to v1.7.4 remain unproven with this schema.

## Restricted font inspection

Use the branch transition with `ingress_rehearsal=false`
and `transition_cell=all`, or select `debian-amd64-classic` and
`debian-arm64-classic` separately at one commit. Only the earliest baseline
in those two cells runs [the fixture](font-guest.sh). It follows the final
boot and validation of all five restore records. It uses up to 60 minutes
of unused phase time inside the existing deadline. Exhaustion fails the
cell. Release, compact, latest, Ubuntu and ingress guests keep their
existing assertions and execution paths.

Before rollback, after the candidate smoke test, the applied record saves
`fontRuntime` from the committed Image Manager state and the Worker's local
image. Check the configured ID, native platform, LuaLaTeX capability and
Runtime identity against the verified candidate archive's renderer files.
Recovery restores the predecessor's Manager state. A failed capture records
the unavailable check and fails the font phase after ordinary recovery.

The final boot runs the predecessor. The fixture checks the candidate
package's Node against the executable under `/usr/lib/n624-latex/runtime`
and builds a separate frozen workspace under `/opt/font-test` from the same
archived checkout. It drains maintenance and stops the restored Worker and
Image Manager. The [disposable image build](font-images.mjs) uses the
Worker's existing native rootless engine. Acquisition ends before inspection.
Run the [direct and web suite](../../../tests/font-inspection-restricted.test.ts)
first (600 seconds), then the [archive suite](../../../tests/font-archive-restricted.test.ts)
(900 seconds), then the distinct-account handoff. Both suites use the same
compiled Worker, socket, daemon ID, Debian inspection image ID and exclusive
container name. After the handoff, recheck the applied Runtime on that
daemon against the checkout and run the [load suite](../../../tests/font-load-restricted.test.ts)
as the Worker (360 seconds). Only the full local candidate ID goes into
`FONT_LOAD_TEST_IMAGE`. Missing images, incompatible Node linkage or a
different daemon require investigation. Never pull, rebuild, add library
mounts or substitute the restored image for this check.
Each deadline is subordinate to the remaining guest budget.
The installed services receive no test settings. The guest and volumes
must be discarded. No image is selected for rendering or pushed.

In run 1032 the recovered Debian amd64 guest reached the load suite with
`libatomic1` missing from the Apply image. The subsequent destroy record
did not identify the failing operation. Elapsed time alone cannot establish
a timeout. For `font-inspection`, check the destroy record's `guest` and
`volumes` booleans and the fixed `destroy-guest-*` and `destroy-volume-*`
diagnostics. Only status 124 produces the timeout suffix. Within the 150s
outer grace, subtract failure reporting and guest removal from 105s and cap
volume removal at 90s. The remaining 45s cover forced termination, the
volume listing, image cleanup and scheduling slack. Require guest removal,
successful volume removal and a successful empty listing for the guest
prefix. Successful cleanup preserves the original failure status.

Require a successful job and the separate artifact
`font-proof-<commit>-<architecture>-<attempt>` for **each** architecture.
Branch validation on `test/v1.13-hosts` keeps font and transition evidence
for one day. Other callers retain the existing seven-day window.
Record the workflow run, attempt and artifact digest. Check `images.json`
against the commit and archive in `transition.jsonl` and verify the file
hashes. Check `result.json` against the image record digest and candidate ID.
It contains passing test names for all three files, effective limit and mount
observations, two transformed receipts, the ZIP and Debian XZ receipts,
the distinct service IDs, shared group and cleanup result. Missing,
partial or skipped evidence cannot establish isolation. The measurements
cover [Debian-stage images](../../../renderer/PROVENANCE.md#disposable-image-measurements)
and the [two-account handoff](../../../docs/font-inspection.md#disposable-ci).

Require `handoff.json` alongside `result.json`. Compare the image, architecture,
`imagesSha256`, service IDs, group and `Axis.ttf` with the existing result.
Require `approval: fixture-only` and exactly two ordered web results.

- WOFF uses recipe 1 and must reproduce the checkout's `Axis.ttf` byte for byte.
- WOFF2 uses recipe 2. Compare its original, output and glyphs with the
  `glyf+loca+hmtx` result in `transforms`. Check the receipt against the
  decoder snapshot, packages and hash in `images.json`.
- Both must match the earlier isolated reader's exact recipe and response
  hashes, including the receipt, face frame and binary output. Require
  ProofAxis, its weight axis, LuaLaTeX eligibility, seven glyphs and the
  same cmap digest. Require `claims: [true, false]`, `replayRejected: true`
  and `removed: true` for each. The API checks slot cleanup and the Worker
  checks its journal and fixed container name after each attempt.

Require two more entries in `handoff.json` under `archives`, in order.
Compare each outer `artifact`, `original` and `output` with the corresponding
`result.json` archive receipt. Compare `memberSha256` with the SHA-256 of
its exact UTF-8 member name without a newline. Check `archiveWorkerSha256`
and `archiveVerifierSha256` in `images.json` against the compiled Worker
and database copies of `font-archive-inspection.js`.

- `zip` uses a synthetic GitHub Releases review of `fonts/Axis.woff2`.
  Require the direct transformed WOFF2 recipe, receipt, glyphs and
  `responseSha256` for the complete member response.
- `debian` uses a synthetic Debian main review of
  `usr/share/fonts/truetype/Axis.ttf` from `data.tar.xz`. Require unchanged
  checkout bytes, null recipe, options, receipt and glyphs, and
  `responseSha256` equal to the earlier Debian `frameSha256`.
- Require the same ProofAxis face, engines, claim sequence, replay denial
  and cleanup checks as the web results. Require exactly backup, restore,
  server and unpack in `grants`. Keep the inputs, reviews, claim IDs and
  raw frames outside the artifact. The guest rechecks both reports after
  the load suite and the runner requires both files after copying.

All five transfers and the four replay attempts share the existing
135-second API and 125-second Worker windows. The reviews expire after
120 seconds and the Worker shutdown signal still fires after 80 seconds
from the first request. Treat missing inputs, skipped checks, timeouts
and either account's failure as a failed cell. Discard private inputs with
the guest. The in-memory claims do not establish production authorization
or replay protection after a restart.

Compare `runtime.json` with the applied record and the Runtime in
`result.json`. Its bytes are Docker's local image size including TeX and
languages. `runtime-packages.txt` lists installed Debian versions from
`dpkg-query` in that image. Check its digest and the three load receipts,
including both ordered TTC faces, cache sizes and hashes, and cancellation
after warmup. The separate `images.json` delta covers only the two Debian
stages. Neither measurement gives a full Runtime size delta, compressed
transfer size or TeX package SBOM. Both native results, service-unit
validation and production load evidence remain outstanding.

For B14 require a separate `result.json.b14` object on both architectures.
The required load hook uses the compiled Worker and core under the storage
lease. Root supplies a fixture-only approval and isolated state and environment
files pointing at the verified Apply image. These files have no service role.
The recipe binds the Runtime, mounted tools, Worker, lease and cache modules,
seccomp profile, container IDs and timeout. The input binds the ordered F1
records and a challenge derived from this run's `imagesSha256`.

Check `approval` equals `fixture-only`, the Runtime and image record digests,
LuaLaTeX, recipe and input hashes, then `originals` and `loaded` in order
(Pair.ttc faces 0 and 1, Features.otf face 0). Require the measured cache
size and SHA-256 and `removed: true`. The guest checks the actual cache
groups, reader removal and both journal paths before accepting the summary.
Keep bytes, claims and challenge material out of artifacts. The four titles
and three single-file receipts alone cannot pass B14. Report a timeout with
the architecture, run and attempt. Keep the shared 360-second limit and
all existing mixed, XeLaTeX and cancellation checks. This rehearsal grants
no registration, switch or production readiness.

## Restricted ingress rehearsal

All cells below still require hosted results. Use the same reviewed branch
and record its full commit, run ID, attempt and artifact digest. Substitute
the branch name for `BRANCH`. The `host_test` relay has one ingress flag.
With `baseline=transition`, `ingress_rehearsal=true` requires the passive
diagnostics and installed scheduler together, plus a separate guest for
the hostname checks below. Start with one cell, then
cover all ten. Use `false` (the default) separately for ordinary restore.
On `test/v1.13-hosts`, an individually selected Debian classic rehearsal
from 1.13.0 RC 2 onward in that RC series also requires the
[two verified HTTPS builds](https-builds.md) for #555. In those cells
require a third runner with the [serving A evidence](https-predecessor.md#reviewing-the-dedicated-guest).
It gets its own 360-minute job and stops after the second boot. It cannot
satisfy the historical, C6 or ordinary recovery contracts.
The last command runs independent hardening contracts, four container
cells and the supplementary KVM job.

```sh
gh workflow run server-update-validation.yml --ref BRANCH -f baseline=transition -f transition_cell=debian-amd64-compact -f ingress_rehearsal=true
gh workflow run server-update-validation.yml --ref BRANCH -f baseline=transition -f transition_cell=all -f ingress_rehearsal=true
gh workflow run server-update-validation.yml --ref BRANCH -f baseline=transition -f transition_cell=all -f ingress_rehearsal=false
gh workflow run test-host-hardening.yml --ref BRANCH
```

| Fixture | Debian 13 | Ubuntu 24.04 |
| --- | --- | --- |
| Installed from v1.7.4 | amd64 and arm64, each classic and compact | amd64 and arm64, each classic and compact |
| Installed through v1.7.8 | amd64 classic | arm64 compact |
| Hardening container | amd64 and arm64 | amd64 and arm64 |
| Supplementary KVM | amd64 | No job |

Hardening runs `/usr/bin/python3 -I -B -S -m unittest discover -s deploy/ci/test-hosts`
including the refusal and artifact tests. The PR suite includes
`pnpm exec vitest run tests/ci-ingress-rehearsal.test.ts tests/ci-test-hosts.test.ts tests/public-address-return-readers.test.ts tests/ingress-boot.test.ts tests/http-boot-order.test.ts tests/ingress-preload.test.ts tests/ingress-reload-host.test.ts tests/ingress-runtime-candidate.test.ts tests/ingress-runtime-commands.test.ts`.
Neither hardening nor those isolated tests produce installed ingress evidence.

The opt-in branch forks after the usual paused, ready and applied records.
It replaces the remaining restore exercise on that disposable guest. Use
the default run separately for recovery and release validation. Inspect each
`transition-<commit>-<image>-<architecture>-<mode>-<baseline>-<attempt>`
artifact's `transition.jsonl` against `ingress-evidence.jq`. Require the
four common records below in order, the three additional records described
under [custom PEM](#first-custom-pem-cell) in the selected cell and no failure record. Ordinary
restore keeps its separate `transition-evidence.jq` contract.

The two individual Debian classic cells on `test/v1.13-hosts` also run an
independent [HTTPS configuration recovery guest](https-config-recovery.md).
Review its `-config-recovery` artifact separately from the records below.

After candidate smoke, resume all paused maintenance timers before recording
`applied`. Periodic GC can run during this window. After maintenance settles,
both rehearsal lanes require the root-owned, root-group `0600` ledger with
the current and previous releases still ranked first and second.

1. **ingress-helper** checks the protected ledger, current release, selected
   slot and installed launcher. The checked current and rollback trees are
   compared with the checkout's refresh, journal, lock and recovery modules.
   The expected historical result is `selected=true` and `rollback=false`.
   Even one different or missing guard file prevents a match. Inside the
   transient helper, the installed post-update check must independently
   return `updateRefusal=rollback-incompatible` with both locks held, unchanged
   file identities and idle journals. A generic failure fails the cell.
   The fixture installs the managed pair after application deployment, so
   this checks refusal after the switch. It cannot prove a supervised
   forward deployment, host eligibility or publication.
2. The helper record also requires a current-pair no-op through the installed
   nested apply preload. A separate apply runtime in the same transient
   service exercises exclusive candidate creation, syntax and foreground
   launch, listener ownership and cleanup. Only the first custom PEM cell
   sends requests to the private candidate.
   **ingress-observer** repeats the passive service, procfs and cgroup checks
   in a CI-only unit. The guest loads this copy of the installed completion
   profile before starting the listener. Both probes require the original
   `ExecStartEx` PID to match the live master, so the fixture avoids a
   manager reload between probes. It checks the copy's bytes and compares
   effective properties before and after the probe. A successful
   `completion-copy` record cannot prove scheduler dispatch. Both
   probes use the installed command policy. The guest keeps its predecessor
   proxy and uses the CI leaf and key for a dedicated listener on
   `127.0.0.1:8443`. No PEM or raw command output goes into these records.
   On failure, the last stage identifies the timer or service check,
   observer setup or start, access check, or property compared before or
   after execution. For example, `ingress-access-exec-start` identifies
   the command lookup or validation. It does not identify which field failed.
3. **ingress-retained** requires a verified commit handoff from the real
   stopped authentication service. The historical hosts use registered
   tools. Only after the helper checks, the fixture exclusively creates
   a managed generation and selectors from the installed APT runtime.
   It leaves the launchers untouched. Under the mutation lock it seeds
   a synthetic committed journal for the current pair and recognized
   historical bytes. The actual store must accept the retained proof
   with the confirmed selector and the original volatile lock.
4. **ingress-expired** requires a new PID 1 invocation and lock on fresh
   tmpfs. The boot marker can appear while stopped recovery is running.
   The guest waits for the scheduled check, then verifies that stopped
   recovery failed with exit 1 before that check started.
   Before any diagnostic manager reload,
   the guest checks the installed fragments, link, effective restrictions,
   dependency edges and trigger in both directions. The timer can fire
   while the guest is booting. The service's monotonic start must follow
   both the trigger and entry into `multi-user.target`. The timer must
   settle in `elapsed` and the unmodified completion service must report
   `Result=exit-code` with `ExecMainStatus=78`.
   The independent store read must signal a continuity mismatch. The
   copied completion service profile then calls the internal online
   owner and requires its specific expiry exception (`diagnosticRefused`).
   A generic nested failure, missing selector or busy lock fails the run.
   The journal and file pair must keep their bytes and identities across
   restart and the diagnostic.
   The guest is then discarded.

### First custom PEM cell

Only the non-hostname `debian-amd64-compact` guest from v1.7.4 inserts
these records between `ingress-observer` and `ingress-retained`. Allow
15 minutes of unused phase time inside the existing deadline. A missing
record, exhausted budget or failed check fails the cell. Keep the native
package digest with the commit, archive digest, slot, run and attempt.

1. **ingress-candidate** requires the validation release, retained predecessor,
   selected updater envelope and installed completion units. With the real
   registered runtime, the helper must independently report
   `runtime-unconfirmed` before and after the candidate. The historical
   post-update check must still refuse `rollback-incompatible`. The separate
   candidate diagnostic acquires the mutation lock afresh. It keeps the
   installed probe and service CA policy for the loopback HTTPS listener,
   including direct Gateway responses, local denials and separate rate
   limits. It checks cleanup and the original worker on both sides.
   `published=false` is mandatory.
2. **ingress-pending** records an explicitly seeded commit with that
   worker's generation digest. The fixture stops the listener, stages
   the existing boot-only selectors and verifies the canonical journal
   without a continuity proof. It enables the installed loopback listener
   for startup. Neither owner is invoked manually on this pass.
3. **ingress-online** requires a fresh PID 1 and volatile lock, successful
   authentication recovery, the active listener, and exit 0 from the actual
   timer's completion service. Check the trigger and target ordering,
   unchanged configuration and management file identities, selected build
   and empty journals. The stopped and online owners must complete on
   this same boot. An idle service exit alone gives no evidence. Only then
   does the guest stop the listener and seed a separate commit for the
   retained and expired checks. Those must still prove refusal on the
   following boot.

A container restart preserves the kernel boot ID. The KVM job currently
checks general reboot infrastructure only. These records cannot prove
that an application update published a configuration. Both available
baselines predate the guards. A supervised trial needs two independently
verified releases with compatible rollback readers, a managed runtime
and a separately reviewed host profile. The guest has no enrolled automatic
LAN front. Do not substitute a backend-only success for its binary,
startup marker, listener ownership and TLS evidence. Repeat both TLS paths,
including guarded reload, rollback and interruption, before activation. See the
[restricted runtime review](../../../docs/standalone-ingress.md#restricted-runtime-review-before-activation)
for the required permissions and exclusions.

## Disposable hostname acceptance

The same branch relay selection runs two jobs per cell, including the
two additional baselines for `all`. Allow up to 720 runner-minutes per
selected cell. The second job adds `-hostname` to the artifact name.
It starts from its own applied candidate because the first guest must
retain the expired C4 handoff. Neither job supplies restore evidence.

The second job prepares a managed custom HTTPS listener on the guest
bridge address at port 8443. Only the guest and runner bridge addresses
are allowed. Both test names resolve directly inside the guest. The
runner uses the inspected address, verifies the name and pins the same
disposable TLS leaf on every connection. No port is published.

During activation the guest reads the peer leaf once per HTTPS request
from the authorized socket whose ownership it verified. The health check
and the installation observer each compare that fingerprint with their
own expected leaf. The observation expires when the synchronous send
returns. Later probes must verify their own connection. The regression
fixture returns no certificate on a second lookup so a successful change
requires both checks to use the first observation. A missing first leaf,
a different socket or a mismatch with either pin must stop the request.

Require `hostname-evidence.jq` to accept the three transition records
followed by all six hostname records in order.

1. `hostname-change` and `hostname-return` exercise the password owner.
2. The guest then links two separate owners to its disposable HTTPS
   issuer on port 9443. The runner follows the normal OIDC authorization
   code flow and callback with a separate cookie jar. The issuer accepts
   only the two registered callbacks and one-use login tickets. Admin
   verifies the signed ID token through discovery, PKCE and the issuer's
   public key. No external provider or stored workflow secret is used.
3. `dual-wrong-owner` requires successful password and OIDC sign-ins
   as different owners. A commit prompt fails this check. `dual-expired`
   signs in as the same owner twice and leaves the commit prompt unanswered.
   Both checks wait for the actual deadline and require terminal failure,
   unchanged files and return slot, restored HTTPS, provisional hostname
   refusal and rejection of both revoked sessions.
4. `dual-change` and `dual-return` require both methods as the same owner
   in separate sessions, the authenticated Admin read and timely approval.

After each of the four commits the runner checks
the protected return slot, the retired name's refusal and a fresh OAuth
authorization with PKCE for each permission set. A read-only grant must
fail to create the Job with `INSUFFICIENT_SCOPE`. A read and render grant
must create it. The read-only grant must retrieve its PDF. The runner
checks the bytes and extracts the exact random text with `pdftotext`.
The installed database repositories revoke the disposable owners' grants
and sessions even on a lost response. Check rejection over HTTPS before
continuing. The guest retires the issuer, identities, client credential
and password before disposal.

Keep the commit, archive and native package digests, run and attempt,
configuration digests and all six results together. Require successful
cleanup and artifact upload. Repeat after any change. Missing results,
partial runs and failures leave B unproven and block acceptance.
The branch workflow does not authorize publication or attest to a live
installation.

This lane covers password alone and password with OIDC. OIDC alone
requires independent proof. The isolated fixtures in `test_hostname_acceptance.py`
run through `tests/ci-ingress-rehearsal.test.ts` and hardening discovery.
They cannot produce hosted results.
