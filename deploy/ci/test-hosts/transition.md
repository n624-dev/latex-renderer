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
