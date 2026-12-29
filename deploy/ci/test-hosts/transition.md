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
for three boots. Debian 13 and Ubuntu 24.04 each run classic and compact
on native amd64 and arm64, starting at v1.7.4. Two more cells of a full run
start at v1.7.8, reached from v1.7.4 by an automatic update: Debian amd64 classic and Ubuntu arm64 compact. The ceiling
is 360 runner-minutes for one cell or 3,600 for all ten, plus the shared build and verification jobs. Record
actual durations in the first hosted rehearsal.

## Evidence by scenario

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
cell. Release, compact, latest, Ubuntu and both ingress guests keep their
existing assertions and execution paths.

The final boot runs the predecessor. The fixture checks the candidate
package's Node against the guest executable, builds a separate frozen
workspace from the same archived checkout and stops the restored Worker.
The [disposable image build](font-images.mjs) uses its native rootless
engine. Build acquisition ends before the [restricted suite](../../../tests/font-inspection-restricted.test.ts).
The installed services receive no test settings. The guest and volumes
must be discarded. No image is selected for rendering or pushed.

Require a successful job and the separate seven-day artifact
`font-proof-<commit>-<architecture>-<attempt>` for **each** architecture.
Record the workflow run, attempt and artifact digest. Check `images.json`
against the commit and archive in `transition.jsonl` and verify the file
hashes. Check `result.json` against the image record digest and candidate ID.
It contains passing test names, effective limit observations, two transformed
receipts, the distinct service IDs, shared group and cleanup result. Missing,
partial or skipped evidence cannot establish isolation. The measurements
cover [Debian-stage images](../../../renderer/PROVENANCE.md#disposable-image-measurements)
and a [direct handoff](../../../docs/font-inspection.md#disposable-ci).
Full release, service-unit and production load evidence remain outstanding.

## Restricted ingress rehearsal

All cells below still require hosted results. Use the same reviewed branch
and record its full commit, run ID, attempt and artifact digest. Substitute
the branch name for `BRANCH`. The `host_test` relay has one ingress flag.
With `baseline=transition`, `ingress_rehearsal=true` requires the passive
diagnostics and installed scheduler together, plus a separate guest for
the hostname checks below. Start with one cell, then
cover all ten. Use `false` (the default) separately for ordinary restore.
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
artifact's `transition.jsonl` against `ingress-evidence.jq`. Require all
four additional records, in order, and no failure record. Ordinary
restore keeps its separate `transition-evidence.jq` contract.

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
   launch, listener ownership and cleanup. The callback sends no requests.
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
   tmpfs. Stopped retry must fail. Before any diagnostic manager reload,
   the guest checks the installed fragments, link, effective restrictions,
   dependency edges and trigger in both directions. The timer can fire
   while the guest is booting. The service's monotonic start must follow
   both the trigger and entry into `multi-user.target`. The timer must
   settle in `elapsed` and the unmodified completion service must report
   `Result=exit-code` with `ExecMainStatus=78`.
   The independent store read must signal a continuity mismatch. The
   copied authentication recovery profile then calls the internal online
   owner and requires its specific expiry exception (`diagnosticRefused`).
   A generic nested failure, missing selector or busy lock fails the run.
   The journal and file pair must keep their bytes and identities across
   restart and the diagnostic.
   The guest is then discarded.

A container restart preserves the kernel boot ID. The KVM job currently
checks general reboot infrastructure only. No cell establishes a positive
same-boot online completion, automatic LAN front
visibility, live route verification, publication, guarded reload or rollback.
Repeat the installed matrix with a valid same-boot handoff, both TLS paths and
a compatible rollback pair before activation. See the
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
