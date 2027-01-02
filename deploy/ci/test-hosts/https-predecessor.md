# Serving A before a supervised HTTPS update (#555)

The [installed transition workflow](../../../.github/workflows/installed-transition.yml)
adds this CI prerequisite to the [two-commit validation](https-builds.md)
only. It rehearses restoring A's encrypted data on A, then checks serving A.
Automatic HTTPS application remains disabled. No A-to-B result or host
qualification follows from this job.

## Guest and trust decisions

Reserve a **separate disposable guest** per native Debian classic cell and
case. The existing Apply path installs B over v1.7.4 and needs that exact
retained release for the historical `rollback-incompatible` check. It also
needs untouched ingress slots for the [single-archive controls](https-pair.md).
Installing A there would invalidate both checks. Keep ordinary restore, the
retained and expired handoff, compact and C6 hostname guests independent.

The [bootstrap notes](https-bootstrap.md) describe the installed checks
and the connection boundary.

- The [two-build transfer](https-builds.md) contains A's server archive and
  proof. Only B supplies a native Debian package. Confirm the B package's
  preflight and public bootstrap can select **A's** signed Updater before
  installing A. The first managed hop requires the running and selected
  Updater to match A. A guest verification alone grants no installed trust.
  Use the existing validation workflow and
  [installed controller fixture](../installed-update-apply.mjs) only if the
  installed guard and real verifier accept the exact inputs within the
  approved transport. Otherwise stop for review of a separately verified
  package or installation path. Never relabel B or supply a release receipt.
- Provision a supported managed runtime with real active and confirmed
  selectors and a controller using that executable. The historical guest
  registers independent tools. The private control selectors cannot change
  that fact. Only the dedicated guest provisions the managed layout
  after A is installed. Review the packed guard, installed
  caller and sandbox separately. The production profile still refuses
  qualified operation with `host-unproven`.

## In-process handoff

In the separate guest's Apply phase only, use the sealed driver with
`HTTPS_PREDECESSOR_GUEST=true` in addition to the existing non-hostname
branch checks and activation barrier. This flag separates jobs and grants
no authority. The [driver](https-serving-guest.mjs) passes both callbacks the
driver's private `root`, unchanged B `target`, and frozen `httpsBuilds`
returned by the finalizer from `verifyTransitionBuilds` after B extraction.
Never serialize or reconstruct this object from paths or a receipt.
Also pass the driver's `maintenance`, pinned historical release directory
as `historical`, original verified owner and Job `fixture` and sentinel
`data`. Preserve the pause record and verify its fixture hash on resume.

[Staging](https-predecessor.mjs) rechecks both private archives and proofs,
B's extracted package, A's archive layout, actual manifest, package blob,
Updater inventory and both update floors against the bundled policies.
Both manifests must retain
`rollbackCompatible=false`. It removes its own extraction on exit.
The driver calls `installA(context, a)` within this scope. Complete the
guarded historical-to-A installation, runtime rebuild if required and real
render smoke. Take a fresh encrypted **A** database and storage point
through the installed guarded recovery path. Return its verified
`{ id, sha256 }`. The point created by installing A belongs to the
historical application and cannot substitute for A's point. Do not clear
pending state, weaken retention or add a new recovery CLI verb.

[Guest preparation](https-predecessor-guest.mjs) drains maintenance before
and after installation. Under the mutation lock it checks publication,
package and runtime, controller and slot, retention, idle journals and the
decrypted point against the live database, owner, Job and sentinel. It
requires empty ingress slots and an inactive dedicated service. It uses the
existing guest PEM and the frozen custom template on loopback port 8443.
It resolves the installed Web service from the service and socket state,
including an idle legacy admin-web listener. After restarting the application
units, check the gateway before starting the dedicated ingress listener.
Repeat the gateway check after probing the routes.

Classic mode permits HTTP socket activation. Use the installed HTTP policy
and require matching socket unit state. For activation, PID 1 must hold the
unique root-owned listener on `127.0.0.1:3105`. For direct startup the
application account must own it. In both cases the gateway must run under
the application account and hold the same socket throughout both checks.
Never retry with a different owner.

The rehearsal binds fresh TLS requests to one worker, checks the exact peer certificate,
health, direct Gateway route and local denials, and rechecks protected state.
The old template has no challenge echo. Its evidence depends on the clean
start with the reviewed files and stable serving identities.

## Restoring A's data

Use the existing [two-build procedure](https-builds.md#selecting-the-two-commits)
on Debian classic amd64 and arm64. Keep the separate ordinary restore run.
The ordinary transition restores its historical baseline and saved host
settings. In the dedicated guest, installing A first protects the historical
database. Only the subsequent guarded creation on running A supplies the
point for this rehearsal. Require its unique creation event and new ID and
ciphertext digest, with the prior inventory intact. Equal migration numbers
cannot identify a generation.

Before seeding the old HTTPS settings, [the rehearsal](https-encrypted-restore.mjs)
uses the private extraction from [the recovery verifier](../predecessor-recovery.mjs).
The store checks encrypted length and SHA-256. Successful age decryption,
the manifest, SQLite integrity, migrations, owner credential, original Job
and storage marker must agree with the selected point and live A.
Maintenance stays paused and the guest holds the mutation lock throughout.

1. Render an extra Job after the point. Stop the active application services
   and sockets and require idle writers. Reject pending work, an unexpected
   unit or an unsupported storage layout. Keep the controller on A in notify
   mode and recheck the installed generation and recovery inventory.
2. Stage the database and storage with the normal restore permissions on
   the guest data volume. Replace the marker and add a file, then exchange
   the data with the staged copy. Check every digest and directory, including
   empty directories, before restarting the original units. The old SQLite
   sidecars and extra file must be absent.
3. Check the restored ledger, seeded data and original owner password over
   the existing standalone HTTPS origin. Replay the session and log out.
   Require the extra Job to have disappeared and a fresh smoke Job to
   produce a PDF and PNG. Check Job deletion and credential revocation.
   Remove private staging and the decrypted extraction. Any failure,
   including cleanup, fails the case. Never resume a failed guest.

This exercises an update recovery point on the same installed A. It covers
neither scheduled backup import nor restoration after applying B. Application
rollback and HTTPS configuration recovery remain separate and unproven here.

## Reviewing the dedicated guest

Require a successful job and the separate one-day artifact ending in
`-serving-a` for each native CPU at the same B commit. The runner checks
[the guest records](https-serving-evidence.jq) against the separately
pinned receipt and the runner's own B package digest. Require exactly
these records in `transition.jsonl`, in order.

1. `paused` binds the fenced historical slot, regular verifier, passive
   package checks and B package version to both builds. The private pause
   record also binds the fixture hash, sentinel, original units and slot.
2. `serving-a` requires a new PID 1 invocation, a different slot and
   completed preflight. Top-level commit and digest identify B throughout.
   Compare `serving` and `previousRun` to the two run IDs, attempts, tags,
   commits, digests and transfer from the verify job. Compare `result` to
   A's archived Updater envelope, the B package, runtime generation and
   executable hashes, and the historical guest's old file hashes. Record
   the serving worker hash, schema, fresh A point ID and ciphertext digest.
   Require notify, render, TLS routes, decrypted recovery checks and listener
   shutdown. Worker and ciphertext identities belong to this guest alone.
3. `destroyed` requires successful removal of the guest, its three volumes
   and its image. The driver stops only the listener it attempted to start.
   The outer phase restores maintenance and removes private staging even
   on failure. Any failure, missing record or cleanup error disqualifies
   the case. Inspect the fixed failure stage. Never export credentials,
   PEM material, database contents, recovery archives or journals.

Also require one `https-encrypted-restore` line in each dedicated job log.
Match architecture, A version, commit, digest, point ID (`recovery`),
ciphertext SHA-256 and application schema against the build and serving
records. Record `sqliteUserVersion` separately. Require `storageFiles` at
least one and `database`, `ownerLogin`, `logout` and `freshRender` true.
Require `prerequisitesOnly=true`, `published=false` and `qualified=false`.
The line precedes listener shutdown and guest destruction. Discard it if
either fails. The existing `recoveryVerified` field alone cannot establish
restoration. Missing A, a failed admission or one CPU alone leaves the
two-architecture result unproven.

### Failure review

In rehearsal 1061, job 163842542391 reached `apply/https-bootstrap`
after the fenced retry and reported `destroyed`. That marker covered
everything from checking the historical host to checking the installed
release. It cannot establish that the installed verifier ran or refused A.
The [configuration recovery job](https-config-recovery.md) had already
applied B when it failed. The two failures have no demonstrated common
signature or recovery cause.

In rehearsal 1139, serving A stopped at `apply/https-deb` before the
installed package query. Both guests expected B at
`/repo/n624-latex_1.13.0~rc.906_amd64.deb`. The recovery guest read that
file. Its success there cannot establish the file owner, permissions or
link count in the serving guest.

Check `https-package-name` and `https-package-metadata` on the runner.
Before APT runs, `https-package-copy` saves the single build in a private
directory owned by root. `https-package-digest` compares it with the
runner build. During Apply, `https-deb` checks the directory.
`https-deb-file` checks for a regular file with one link.
`https-deb-owner` requires root ownership and group. `https-deb-mode`
requires mode 0644. `https-deb-match` compares the copy with the runner
digest again. Keep the signed installation and payload checks even if they match.

Rehearsal 1192 reached `apply/https-restart`. That stage also covered
readiness, executable checks, rendering and confirmation. For the Image
Manager, verify the running executable against the exact private tool file.
If it appears under `/usr/local/bin`, check the directory and file through
the process root. The guest launcher can point to a different file with
identical contents.

Read the fixed `apply/` stage in the artifact. The job log admits only
the two public record formats above. A stage identifies work in progress.

| Stage | Check |
| --- | --- |
| `https-preflight`, `https-historical` | Completed package policy, original slot and release |
| `https-deb` through `https-verifier` | B package metadata, unpacked payload, launcher, shared policy and verifier |
| `https-transfer`, `https-dispatch`, `https-updater` | A archive and proof, installed bootstrap, exact running Updater |
| `https-apply`, `https-deployed`, `https-publication` | Controller Apply, maintenance and readiness, receipt and envelope |
| `https-runtime` through `https-restart` | Deferred work, trial, preflight rebinding and bulk restart |
| `https-manager-socket`, `https-units-ready` | Controller socket and service readiness |
| `https-trial-check` through `https-manager-pids` | Trial selectors, controller, manager executables and stable process IDs |
| `https-trial-lock`, `https-confirm` | Reacquire both locks, check idle state and confirm the trial |
| `https-trial-smoke`, `https-post-smoke`, `https-host-recheck` | Render after releasing both locks, recheck the runtime and verify the host |
| `https-inventory` through `https-point-check` | Historical inventory, notify policy and new A point |
| `https-snapshot`, `https-decrypt`, `https-recovery` | Installed state, decrypted contents and live restore |
| `https-tls` through `https-services` | Guest certificate, old files and service restart |
| `https-gateway`, `https-gateway-pid`, `https-gateway-cwd`, `https-gateway-exe` | Gateway account, process ID, release directory and executable digest |
| `https-gateway-owner`, `https-gateway-unit` | Gateway process owner and socket activation state |
| `https-gateway-proc` | Read the TCP table |
| `https-gateway-activation-tcp`, `https-gateway-tcp` | Unique listener with the expected owner for socket activation or direct startup |
| `https-gateway-systemd-fd`, `https-gateway-fd` | Match the socket inode to PID 1 for activation and to the gateway in both modes |
| `https-ingress-files`, `https-ingress-confirm` | File identities, idle state and saved contents before listener startup |
| `https-listener`, `https-routes`, `https-recheck`, `https-gateway-inode` | Listener startup, routes, final checks and unchanged gateway socket |

Rehearsal 1251 stopped at `https-trial-smoke`. That record cannot identify
which smoke check failed. On later runs, a suffix identifies the last
checkpoint reported by the installed script, including cleanup failures.

The [offline restore tests](../../../tests/ci-https-encrypted-restore.test.ts)
exercise encrypted points, SQLite and file replacement with simulated host
services, login and rendering.
The [offline tests](../../../tests/ci-https-serving.test.ts) exercise
routing and evidence with substitutes for installed execution. Hosted
success on both architectures remains outstanding.

## Handoff for later supervised cases

Start each [supervised case](https-pair.md#evidence-still-required-on-both-native-architectures)
in a fresh guest on **both CPUs**. Extend the in-process handoff before
`https-cleanup` while A serves and maintenance stays paused. The staging
lock has been released. Revalidate A, the retained point, serving identities
and old bytes under the real admission locks. Never resume from exported
evidence. Stop on any need for new access or an unqualified installed caller.

- For success require protocol 2, a fresh protected backup, real Apply,
  smoke, B/A retention, isolated candidate checks, guarded reload, new
  worker, fresh TLS responses and settled journals before activation.
- For failure interrupt post-switch verification. Require both old files
  and old serving behavior restored with B still installed. Preserve
  unexpected edits and incomplete journals. Check encrypted full restoration
  separately. Matching schemas never override either application rollback veto.
- For interruption cover candidate testing, each rename, both sides of
  reload, restoration and commit. Compare PID 1, lock, journal and worker
  identities across restart. Require stopped recovery without signals,
  same-boot completion, expired handoff refusal and idempotent retry.
  Restarting this container retains the kernel boot ID.

Automatic LAN needs separate front and TLS evidence. The owner still
needs to review both architectures and the installed caller before activation.
