# Installed transition coverage

The table records the starting point at Stage 5. The last column identifies
the evidence needed beyond the existing scenarios.

| Approved scenario | Existing checks | Gap |
| --- | --- | --- |
| Earlier versions | update-e2e.mjs applies the receipt transition and explicitly reaches v1.7.4 in its predecessor cases. frozen-bootstrap.test.ts and managed-bootstrap.test.ts cover the fixed modules and guarded selection. | Exercise automatic deferral on v1.7.3 before the explicit hop. |
| Publication and automatic policy | apt-promotion.test.ts checks signed evidence, release binding and promotion. managed-bootstrap.test.ts runs the tagged controller logic. check-apt-package.sh installs on a clean host. | Check the actual journal with both Latest responses and compare selection, slot and units across APT install on a running server. |
| Busy host, interruption and retry | preflight.py probes refresh, locks, pending state, partial stop, reboot and timer/socket restoration. privileged-runtime-fixtures.py covers transaction boundaries. preflight-installed.py checks process locks and both transports. bootstrap-interruption.py exercises interrupted manual publication. | Run a busy refusal and a durable pause with the package launcher, restart PID 1 and retry. |
| Legacy verifier, bootstrap and rollback | installed-update-apply.mjs stages a package substitute. update-e2e.mjs checks rendering and data, rehearses compatible rollback separately and restores a predecessor including its old Updater. stage-preflight.sh uses an advisory fixture. | Use APT and the public launcher, check verifier repair, retain the guarded slot through full application recovery, exercise live advisory and backup verification and boot again. |
| Fresh setup and recovery | check-apt-package.sh checks the plan. fresh-setup-preflight.mjs and setup-boot-recovery.mjs exercise setup. transient-manifest.py checks generated execution. preflight-installed.py checks effective commands and encrypted backup verification. | Check installed recovery status and acknowledgement, effective unit commands and live identities through the transition. |
| Runtime and installer contracts | update-privileged-runtime.test.ts, privileged-runtime-fixtures.py, update-helper-github-cli.test.ts, install-github-cli.test.ts and frozen-bootstrap.test.ts run in PR CI. check-package.mjs inspects extracted contents and explicitly skips installed preflight. | Keep these checks separate from the native package and systemd evidence. |

## Running and reviewing the lane

Dispatch `server-update-validation` with `baseline=transition` on a branch
whose source declares the managed RC version. No tag or release is needed.
The existing branch attestation checks the version in that exact commit.
The `all` selection also includes the lane. Each release run builds its own
evidence from the verified assets of the tagged commit. Draft upload depends
on successful completion and upload in all eight jobs. The branch run cannot
supply that dependency.

The two architectures, two distributions and two transports run in parallel.
Each cell provisions once and uses the same container for three boots. The
upper bound is 8 × 90 runner-minutes, excluding the existing build and
verification jobs. Record actual durations in the first hosted rehearsal.
The separate `test-host-hardening` KVM probe has a 25-minute limit.

The five JSON lines cover the interrupted preflight, ready independent
Updater, applied application, restored application and final boot. Latest
is modeled first as the installed Stable and then as the managed Stable.
An intervening newer release with the historical archive name remains
eligible for automatic updates. The branch fixture supplies release metadata
and the workflow bundle only inside the test guest. The real verifier
checks the corresponding workflow, source ref, commit and file digest.

Schema 49 cannot be rolled back to schema 48 by switching code alone.
The controller checks this before verifier layout. Expect refusal for all
three layouts and use the verified encrypted point plus the host snapshot
taken after guarded bootstrap. The verifier-specific refusal is covered in
`update-helper-github-cli.test.ts`. For a compatible release the installed
probe instead requires verifier refusal and then successful public rollback.
The acknowledgement probe uses a disposable journal for the verified point.
