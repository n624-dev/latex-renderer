# Independent Updater and release upgrade E2E

The application and Updater have independent lifetimes and separate update and
recovery paths.

## Browser and architecture validation boundaries

Run the shipped Web regression suite after building its workspace dependencies:

```sh
pnpm --filter @latex-renderer/web... build
pnpm exec playwright install chromium webkit
pnpm test:browser:built
TEST_BROWSER=webkit TEST_BROWSER_TOUCH=1 pnpm test:browser:built
```

Browser system libraries must already be installed on a development host. The
dedicated GitHub-hosted WebKit job installs its own prerequisites on its
disposable runner; it does not reconfigure an application host. A matching
[official Playwright container](https://playwright.dev/docs/docker) is another
option when the development host lacks those libraries.

Both engines exercise production HTML/CSS and built scripts. App uploads reach
a loopback HTTP receiver so the tests compare actual received ZIP bytes, sizes
and hashes even when browser interception cannot expose a Blob request body.
The other App/Admin APIs remain fixtures: this suite is not a real IdP, TeX
rendering or physical-device acceptance test. Layout zoom and viewport rotation
exercise reflow, not physical Safari pinch zoom or an on-screen keyboard.

Native ARM application CI and dual-architecture renderer CI are separate from
signed real-systemd host upgrade/recovery acceptance. The release and signed
branch workflows retain both historical amd64 baselines and add a native ARM64
host starting from immutable `v1.5.0-rc.1`, the first native-capable baseline.
The ARM host uses the same full deployment, owner/storage preservation,
English/Japanese rendering, independent Updater activation, startup-failure and
interruption recovery path; it is not an updater-only mock or a QEMU job.
It requires a published two-platform Base. Publish and anonymously verify a new
Base date via the [daily pipeline](texlive-ci-mirror.md#multi-platform-base-publication)
before dispatching the full signed acceptance gate. Existing amd64-only
dates and historical signed baselines are never rewritten to fake ARM support.
Before provisioning, each host checks native availability and pins the public
Base digest for its entire baseline-to-candidate test, so a concurrent daily
promotion cannot silently change the tested renderer underneath it.

The compact-origin baseline uses published `v1.5.8`, enables compact mode and
wakes its actual installed controller through the inherited listener before
deployment. Acceptance requires that controller's PID to survive host
preparation until the independent cutover. This supplements the historical
ordinary-startup baselines and catches self-update listener disruptions.

Disposable update hosts measure free space on `/var/lib` before provisioning.
Some GitHub-hosted images start with only about 14 GiB free, which is insufficient
for the frozen baseline and target Runtime builds. On an empty GitHub-hosted
runner only, preparation removes an explicit list of unused optional SDK
directories toward 48 GiB of measured free space, with a 32 GiB provisioning guard. It
preserves Node, the tool cache, container images and application data, skips
symlinks and mount roots, and does not cross nested filesystem boundaries.
An existing application host or persistent runner is rejected before cleanup.
If actual free space remains insufficient, provisioning stops with
`RUNNER_CAPACITY_BLOCKED`; apparent SDK sizes are never counted as reclaimed
space. This CI preparation does not change production storage or memory limits.
The guard is a provisioning threshold, not a guarantee of every workload's peak.

## Layout and authority

Activation and its systemd `ExecStopPost` cleanup both respect the controller's
operation completion barrier under the shared mutation lock. A pre-cutover
timeout, malformed state response or interrupted activation must not stop a
controller that is still saving an application update. The authenticated
`/v1/activation-state` endpoint reports only the active operation and last error;
historical slots can still use `/v1/state`. Transient listener failures are
retried within the existing activation deadline, while authentication and state
validation failures remain errors. Unknown state never authorizes a cutover.

The disposable real-systemd activation test stalls a state response, interrupts
the waiting gate and rejects a malformed state response. It verifies that the
controller PID and nominated slot remain unchanged until operation completion,
then permits the normal independent cutover. These deterministic fault cases do
not require memory or disk pressure on a host.

The application continues to use /opt/latex-renderer/current. Separately,
/opt/latex-renderer/updater contains bootstrap-v1 (root-owned modules),
slots/<sha256> (immutable controller/helper files), state.json (atomic activation
journal), and controller-state-backup.json (root-only controller recovery data).

The controller runs as `latex-renderer-update`. Its only sudo permission is
the fixed argument-free `/usr/local/libexec/latex-renderer-update-helper`.
The installer publishes the root-owned `latex-renderer-updater-slot-entry.mjs`
atomically under `/usr/local/libexec`, outside the seven frozen bootstrap-v1
modules. Both the controller service and the transient helper use the isolated
Python guard and this entry. Each checks the selected slot independently,
compares the current identity with the locked selection, calls
`UpdaterSlots.verify()`, checks the module snapshot against the envelope and
sets the working directory to the slot. The checked Node process imports the
controller or helper directly. The recovery CLI and its GC timer use the same
slot checks. GC waits for a slot supporting generation locks. A socket-capable
controller keeps the inherited listener. A classic controller binds its own
listener. The privileged pre-start command deposits the generation locks
in systemd's file descriptor store. The main guard checks the returned
descriptors against its selections and closes its copies before dropping
credentials. The controller inherits only the activation sockets.

Two root monitors in the unit watch the original controller and one another
through pidfds. They ignore group `SIGTERM` during graceful shutdown. A
surviving monitor kills the controller if its peer dies. Systemd then applies
`Restart=on-failure`. If both monitors die together, even during startup,
the controller can continue. PID 1 retains the locks until service shutdown.
A subsequent start replaces the previous invocation's stored descriptors
while holding the new locks. An absent store or a selection mismatch stops
startup before controller code runs. Boot recovery uses the confirmed runtime
even during a trial.

With the guarded entry, the published v1.7.2, v1.7.4 and v1.7.5 through v1.7.8
controllers can start and answer the authenticated `/v1/state` health check
on their supported runtime. This does not establish application-update
compatibility. Their verification flow calls `/usr/local/bin/gh` directly and
uses `find` through PATH. The guard rejects both calls. Application verification
requires an updated controller that pins the GitHub CLI descriptor and uses
the system find executable. Use the explicit-tag upgrade below before the first managed application update.

Node.js 26 LTS
is recommended; Node.js 24 LTS remains supported. The envelope retains Node 24
as the minimum so existing controllers can stage the migration release. Install
the updated controller before switching a host from 24 to 26: historical
controllers required an exact Node 24 runtime. New bundles explicitly declare
`supportedNodeMajors: [24, 26]`; on Node 26 an older bundle without that declaration
is rejected before activation. When reverting an entire host to a Node-24-only
controller, restore its supported Node runtime as well. Ordinary application
updates do not replace the operating system's Node installation. Slots contain no database, credentials or application dependencies.
After changing the host runtime, restart services through
`/opt/latex-renderer/current/deploy/scripts/http-services.mjs`. Its bulk restart
orders managers before their consumers and the Worker last. Classic service
restarts preserve systemd `PartOf=` propagation; splitting a manager restart
into a separate stop and start can leave its dependent Worker stopped.

On a prepared host whose controller has already been updated, restart the
application services after installing the supported Node runtime:

```sh
sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs restart \
  latex-renderer-image-manager.service latex-renderer-update-manager.service \
  latex-renderer-api.service latex-renderer-web.service \
  latex-renderer-admin-api.service latex-renderer-internal-api.service \
  latex-renderer-remote-mcp.service latex-renderer-standalone-gateway.service \
  latex-renderer-worker.service
sudo /bin/sh /opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh
```

### Generation retention

Collection retains the active, previous and prepared candidate slots and
reclaims interrupted staging. Identical payload and envelope data reuse a slot.
A running process can keep an additional generation until a later collection.
Cleanup requires valid state, sealed paths and a single filesystem.

The host keeps one lock file per canonical generation path under the sealed,
root-owned `/opt/latex-renderer/generation-locks` directory. The filename is
the SHA-256 of the path followed by `.lock`. Keep those files outside all
collection roots and preserve their inodes across cleanup. A guarded launch
takes a shared lock for each selected release, Updater slot and managed
runtime, then checks the selected identities again. The service retains the
locks for its lifetime so later imports use the same generation.

Release retirement takes a nonblocking exclusive lock before renaming a
generation and holds it through deletion and the ledger checkpoint. A retry
uses the original path recorded by the journal even if only trash remains
or deletion already finished. If that lock is busy after the rename, the
journal keeps the trash name until a later collection can finish. Runtime
and slot collection take the corresponding exclusive lock before removal.
The guarded collectors defer busy generations, including during a manual
Updater upgrade or recovery. These locks are independent of the host
mutation lock, so a deployment can start services while it holds that lock.
TeX and GHCR retention have their own policies.

## Release publication I/O and runtime dependencies

Release publication hashes every file and synchronizes data and permissions
before writing a completion receipt. File synchronization runs in batches of at
most four open descriptors. Each directory waits for outstanding file syncs
before its own durability barrier; all barriers complete before the receipt,
rename and parent-directory sync. A sync failure drains in-flight work and
prevents publication. Interrupted copies remain private and are checked or
reclaimed on retry. Existing immutable releases are never rewritten.

The controller downloads the release and checks its metadata. The root helper
independently verifies the signed archive and launches the build in a transient
service with its own UID and private workspace. The service records the archive
digest and the digest of the complete output tree. The helper compares both to
the verified archive and sealed copy before preparing any host changes. The
publisher checks the final sealed tree again before making it available.

`deploy/runtime-dependencies.json` selects the transitive production dependencies
of every workspace, installed optional/peer dependencies, and explicitly retained
client-signing/verification and deployment tools. Development-only package slots,
links and executable wrappers are removed only from the private assembly, before
sealing and immutable publication. Source manifests and the frozen lockfile are
retained. Older releases without the policy use the full dependency layout.

Build and recovery operations continue to use a separate writable tree. Their
normal `deployment-pnpm.sh` frozen install restores development dependencies
before compilation; no dependency installation runs in an immutable release.
Update-time installs use one package worker, four concurrent network requests,
one lifecycle child and a 256 MiB JavaScript heap setting. This heap setting is
not a total process memory limit and applies only to installation. Production
workspace builds run one workspace at a time; client compilation and application
services do not inherit the installation heap setting. The helper and
deployment/recovery shell use the same step-local settings.

Cloudflare deployment verifies the prepared MCPB signature and distribution
hashes before service cutover, prepares static assets from that distribution,
and deploys them without rebuilding or re-signing the client. Normal development
and release builds still generate the client normally. Post-deployment download,
signature and renderer checks remain mandatory.

Recovery GC returns its verified surviving points for reporting under the same
management lock, avoiding a second full archive hash just to print a count.
Every new GC/status invocation still verifies archives; no persistent verification
cache or cross-operation trust is introduced. Corrupt state prevents collection,
and restore and decrypted-backup checks are unchanged.

Release CI verifies the reduced assembly, runtime tool resolution and an actual
non-root frozen install plus production/client rebuild from a writable copy.
The update checks also cover backups, archive provenance, rendering and recovery.
Older Updaters must activate a new independent slot before applying a release
that requires the build receipt.

## Normal application update

Use the existing authenticated update operation for a published immutable
release. Controller and root helper independently verify archive digest,
publisher workflow, tag, source commit and Sigstore provenance. Renderer identity,
encrypted backup and production validation remain mandatory.

GitHub CLI version/help probes and attestation verification use private HOME,
config, cache, data and state directories outside the release tree. Setup probes
use a disposable temporary directory, and update operations use their existing
bounded staging lifecycle. CLI telemetry is disabled. Random machine state must
not become part of a release's immutable content identity: unexpected files in
that tree still cause verification to fail, including files below `.local`.

Deployment diagnostic/validation CLIs must work through the application's
`/opt/latex-renderer/current` symlink as well as a resolved release path. Node
resolves `import.meta.url` but normally preserves the invoked `process.argv[1]`;
comparing their path spelling can silently skip the CLI and return success with
empty output. Shared `is-main-module.mjs` compares canonical file identities;
importing a module still does not execute its CLI. It is a declared, hash-pinned
Updater dependency, not a new bootstrap protocol.

Unit tests execute aliased valid/invalid production-plan and PDF/SVG validation
CLIs, including `--preserve-symlinks-main`. Signed update E2E additionally runs
the real root production-plan CLI through `current`, requires nonempty parsed
output, and checks both hosting-mode fields without reconfiguring Cloudflare.
Standalone E2E is not proof that a real Cloudflare production deployment passed.

Client installation, doctor and removal checks capture JSON-mode failures before
temporary-file cleanup. Each command has a two-minute deadline and a combined
64 KiB stdout/stderr budget, with JSON nesting limited to 32 levels.
A failed child retains its nonzero exit status;
timeouts and output overflow remain failures even if a TERM handler exits zero.
The private process group is terminated before cleanup. Only successful,
validated JSON is written to an exclusively created private temporary receipt.
Invalid/missing JSON and sensitive credential/ticket fields fail the check.

Failure logs contain a fixed step, exit status and allowlisted diagnostic hints:
installer phase, known network/TLS/filesystem error code, exact HTTP failure
status or checksum/body failure category when available. Arbitrary error text,
stderr, URLs, paths, headers, arguments and provider codes are not logged. Older
clients without structured hints still fail safely, but may provide only the
step and exit status. No permanent client-output archive or retry is added;
diagnostics follow the existing bounded Updater operation-log retention.
Keep a failed operation and its protected recovery point for operator review;
successful independent health checks do not rewrite that operation as succeeded.

After building client distributions, run `pnpm test:client:deployment` for a real
loopback manifest/ZIP download, isolated install, doctor and uninstall using the
same deployment JSON runner. It also verifies a rejected HTTP request produces
bounded diagnostics without a failure receipt. The test uses private temporary
installation/configuration paths, no API key and no external hosting service;
it removes its own files after completion. Native amd64/ARM64 application CI and
both signed validation workflows require this check in addition to the
existing real-systemd, signature/provenance and rendering gates. It is not a
Cloudflare, certificate, IdP or production-network acceptance test.

The Admin CLI prints the operation ID immediately and polls only that original
operation. A service restart may temporarily disconnect the Admin API while a
Runtime is rebuilt: reconnects have a ten-minute continuous-outage budget and
the whole wait has a ninety-minute monotonic deadline. Each operation GET also
has a thirty-second timeout, capped by the remaining overall deadline, so one
stalled HTTP request cannot prevent reconnect/deadline handling. Successful contacts reset
only the outage budget. Reaching either limit reports **unconfirmed**, not a
failed deployment, and prints `update operation ID` to resume checking. It never
reissues apply or changes the requested version. Application `succeeded` alone
does not finish the CLI wait: it continues while the independent Updater is
activating, and exits successfully only after the server confirms the complete
outcome. Missing/legacy outcomes, historical results and `needs-attention` return
an unconfirmed error with the original operation ID, not a claim that the
application deployment failed. Only a terminal `failed` result from the server
is treated as an application update failure.
If the initial update response has no operation ID, the CLI reports an
unconfirmed result and directs the operator to `update status`; it does not
claim success or repeat the POST.

The initial migration captures the installed old controller into a sealed slot
before changing service paths. The new controller is staged separately. A
delayed systemd service activates it after application deployment succeeds and
the original controller has committed its final operation record. Releasing the
helper's mutation lock alone does not mean that record has been saved: helper
cleanup and controller log processing can still be running. The root-owned
activation gate waits up to two hours without stopping a busy controller. It
checks the authenticated controller state and sealed candidate identity under
the shared mutation lock, stops the idle controller while still holding that
lock, and then lets the unchanged frozen bootstrap acquire the lock to perform
its journaled activation. A failed or unreadable operation blocks activation;
its history is not rewritten. Interruption invokes bootstrap recovery before
restarting management. Busy/failed activation is
retried at most three times, 30 seconds apart. Application operation success and
Updater activation success are distinct: inspect both results.

The installed guard checks setup and ingress recovery twice under the
mutation lock. `updater-activation-step` checks before the socket and
controller can stop. Exit 76 releases the lock and pins. `updater-activate`
acquires the lock again and repeats the check before bootstrap can back up
state or select a slot. Either journal, either `.server-setup-tmp` entry
or uncertain metadata blocks that attempt before generation pinning.
The guard leaves the evidence and nomination intact. Resolve the conflict
locally before retrying. A durable conflict skips the two-hour retry loop.

If evidence appears between the two checks, the parent still runs
`updater-recover` before starting management. A committed slot needs only
read-only verification. Pending slot recovery still requires admission
and pauses on conflicting evidence. Failed recovery prevents restart.
On interruption, systemd runs recovery and then `updater-resume` in
`ExecStopPost`. Resume restores transport for the committed slot and
cannot select a candidate. With conflicting or unreadable evidence it
leaves a running controller alone, even if idle. It can still restore
the compact listener or classic service when management is stopped.
If the parent already restarted the service, socket supervision can wait
until the next clean activation. These checks grant no ingress actions
and do not request application rollback.

New controllers expose both outcomes in the management API/UI. New helpers also
acquire bounded, decrypt-verified full-data recovery points before deployment.
See [update recovery points](update-recovery.md) for limits, migration and failure
handling; an old controller's completed operation remains explicitly unconfirmed.

Activation stops the old controller, backs up its bounded state JSON as its
non-root owner, journals the switch, starts the candidate, and checks its process
directory plus authenticated socket. Only successful health checks commit it.
Failure restores the previous controller and its state. A boot oneshot recovers
uncommitted switches before Update/Image Managers start.

Application DB/storage are NEVER restored by Updater recovery. Automatic
application rollback requires explicit compatibility in the active release;
rollback into pre-independent-Updater layouts is refused. An application
rollback keeps the active Updater and reapplies its host mutation policy before
selecting the previous application release.

## Upgrade only the Updater

Install the matching signed APT package. On v1.7.4 through v1.7.8, complete the
[installed host preflight](#installed-v174-update-preflight) first. Then run

```sh
sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION
```

Use an explicit published version, with an optional `v` prefix. The package
checks the release ID, immutable tag, commit, archive digest and provenance. Releases
after v1.7.8 use `latex-renderer-server-VERSION-managed.tar.gz`. Historical
downloads through v1.7.8 use `latex-renderer-server-VERSION.tar.gz`. Both
extract into `latex-renderer-server-VERSION`. A release must have exactly one
server archive. The upload check and guarded clients reject drafts or releases
with both names. The uploaded draft must contain all nine expected assets.
Remove stale assets from a reused draft and rerun the upload check before
publication.

Allow 4 GiB free on the Updater filesystem. The package stages the signed
Updater envelope and its declared files under the host mutation and helper
locks. It publishes the target host tools through the host policy journal.
During activation and recovery the guarded entry stops the compact listener
before the controller, restores the selected transport and coordinates slot
collection. The command verifies the selected process and
authenticated controller state. Wait for the ready target slot with no
pending activation before applying the same application version. Application
data and migrations are separate from this command.

Upgrade and recovery pause if setup or ingress reload has a journal, an
unfinished journal write or uncertain file metadata. Keep both transactions,
the retained recovery directory and the installed tools intact for local
review. Resolve the conflict on the host before retrying. A package upgrade
leaves previously retained recovery code in place. See the
[replacement checks and older package limits](public-address-return.md#independent-updater-replacement).

Before recording a manual cutover, the package checks authenticated readiness
again after staging. Resolve any outstanding application error first. A failed
readiness check leaves no new activation or recovery job.

The shared host policy journal records the slot identities, controller
transport and five guarded host entries. The verified policy stays in place
until the target passes activation. The package syncs the private intent,
starts a transient systemd service and installs temporary boot drop-ins before
publishing the intent and stopping the listener. Recovery uses the root-owned
copy in `/opt/latex-renderer/updater/bootstrap-recovery`. It checks ownership,
permissions and the pinned digest before each launch, even if the CLI package
has changed. A waiting service rechecks the retained directory after acquiring
admission and exits if another upgrade has replaced it. The next upgrade or
recovery collects interrupted staging files. At boot the retained entry prepares
the lock and reconciles the selection before the normal host provider runs its
guard. A timeout or launch error gets one shorter retry. If the check still
cannot run, or the selected guard exits with an error while provisioning the
host or setting mutation lock permissions, recovery restores the previous
guarded pair.

An unfinished switch returns to the previous slot. Recovery checks the
pending process against the recorded target and can stop it before it serves
requests. Stopping a committed controller requires authenticated idle state.
Recovery restores changed entries, brings the recorded transport back with
its original enablement, and checks readiness before retiring the journal
and temporary definitions. When the controller state already matches the backup
in content, ownership and mode, recovery syncs the existing file and directory.
Managed controllers pause application operations, including automatic Apply,
until the activation journal and host policy intent have both cleared.
A historical controller can still accept Apply during recovery. The helper
refuses deployment while the intent exists. Recovery can finish if the
authenticated error matches a terminal failure before deployment in the
operation journal. It leaves the error visible for the operator. Resolve it
before starting another upgrade. Authenticated status queries remain
available while the controller is running.

The independent job retries after 5, 20 and 60 seconds. If the controller
failure could not be verified, check that the controller account can read
its state and the matching operation journal. Do not edit the journal.

If recovery remains paused, check the system journal, restore free space or repair
the reported host requirement, reinstall the matching signed CLI if needed, and run
`sudo /usr/bin/n624-latex server updater-bootstrap recover`. If the command reports a
nomination without a pending switch, the current controller stays selected.
Retry the exact `updater-bootstrap upgrade VERSION` command printed by recovery
when that release is available for download again. Check the running slot in
the Update Manager before applying the application. Keep
updates in **Check and notify only** until application cutover. A rollback
also returns updates to this mode.

For a repeatable SIGKILL check on a disposable systemd guest, see
[`bootstrap-interruption.py`](../deploy/ci/test-hosts/bootstrap-interruption.py).
The probe waits for systemd to restore service before checking the controller.

On split-manager hosts that predate `bootstrap-v1`, including `v1.3.3`, use the
installed Update Manager to apply published `v1.3.4` explicitly and wait for its
Updater activation. Confirm `v1.3.4` is running in the Update Manager. This installs
the bootstrap through the historical controller and helper.

### Application rollout

`v1.7.3` is the transition release. The installed Updater applies it in the
existing deployment format and automatically activates the new slot after the
application update succeeds. Hosts using automatic updates receive it when it
becomes Latest. Hosts using notifications can apply it through the normal Web or
CLI update command. The deployment checks that `/etc/latex-renderer/update-manager.env`
selects an existing non-root `UPDATE_DEPLOY_USER` with the deployment credentials
and a different UID from `latex-renderer-update`.

Beginning with `v1.7.4`, the release requires a build receipt. Hosts that missed
the transition must explicitly apply `v1.7.3`, wait for its Updater to activate,
and then apply the requested release. Older Updaters reject the new manifest
before entering deployment recovery. They may report a metadata mismatch. The
release notes for the receipt release should name `v1.7.3` as the prerequisite.

Publish `v1.7.3` as Latest first and allow automatic installations to pick it up
before publishing `v1.7.4` as Latest. The hosted predecessor gate reads
`buildReceiptTransitionVersion` from both the signed manifest and the bundled
`deploy/release-policy.json`. The builder writes `minimumSourceVersion` to the
manifest for the transition release and its RCs, and
`minimumApplicationVersion` for later releases. Both values come from
`minimumSourceVersion` in the bundled policy.

The predecessor gate uses the installed controller's `/v1/apply` endpoint and
waits for the nominated Updater slot to activate before the second apply.
Receipt-format candidates require the immutable `v1.7.3` server asset for that
first hop. The transition deployment driver accepts the receipt-free assembly
from the older helper and calls `--check-deployment-account` before the
deployment can nominate the new slot.

If a previous attempt reported a missing build receipt, review the pending
point with the recovery `status` command and verify the active release, migration
state and service health. Acknowledge the exact point only after determining
that data restoration is unnecessary. Keep its protection if restoration is
needed. See [update recovery points](update-recovery.md#failure-inspection-and-recovery).

```sh
sudo n624-latex server recovery status
sudo n624-latex server recovery acknowledge POINT_ID
```

For a configured MCPB signer, set `MCPB_SIGNING_CERT_FILE` and
`MCPB_SIGNING_KEY_FILE` in `/etc/latex-renderer/update-manager.env`. Use absolute
paths to root-owned files and mode `0600` for the key. The helper signs and
verifies the publisher certificate after importing the isolated build.
Compatible code rollback requires a verified publication with a build receipt.
A transition publication created by an older helper requires
[full recovery](update-recovery.md#failure-inspection-and-recovery).

### RC8 / RC9 cleanup dependency

The `1.5.0-rc.8` and `1.5.0-rc.9` Updater envelopes omit
`deploy/scripts/image-cleanup-policy.mjs`, which their sealed pruning script
requires. Updating the application can pass rendering checks and still stop at
`artifact-pruning` with `MODULE_NOT_FOUND`. An active application is not proof
that its Updater switch or deployment transaction completed.

Before another application update, use the documented bootstrap `upgrade`
operation above with a **published fixed release** whose verified Updater
envelope includes `image-cleanup-policy.mjs`. Verify its signature, provenance
and complete envelope. Merely activating the
pending RC9 candidate does not fix this omission. Never append files to an
existing immutable slot or disable the cleanup protection check.

If the previous application update failed, preserve its recovery journal and
point. Check the actual application and Updater identities, database integrity,
saved inputs, configuration and service health. Only after explicit operator
review may the exact pending point be acknowledged using
[the recovery procedure](update-recovery.md#failure-inspection-and-recovery).
Do not restore the database or force a code rollback merely to bypass this
missing-file failure. Apply the fixed application release through the standard
Updater after the independently updated controller is healthy.

The privileged application helper must not assume that copying a controller-
owned bundle as root changes its owner. It exclusively creates a new copy in a
canonical root-owned private directory, sets only that copy to root:root/0600,
and checks its single inode before rehashing and independently verifying
provenance/archive limits. It never changes the controller's input or relaxes
the extraction ownership check. The root integration probe exercises this same
copy function with a genuinely non-root-owned fixture as well as the restricted
non-root extractor. This covers a preparation path that the pre-publication
`deploySealedAssembly` test alone does not run.

The schema-1 envelope pins version, commit, Node major and each file's size/hash.
deploy/updater-files.json may change internal modules without changing this
protocol. At most 64 files of 4 MiB each are accepted within allowed package/
script paths. Bootstrap protocol or Node-major changes require an explicit,
tested bootstrap/OS migration. Installation accepts exact matches and explicitly supported predecessor
modules, identified by their content hashes. The normal application update
installs those migrations before switching the independent controller slot.

The shared lock module now also reads the held descriptor's flock evidence.
The installer recognizes the exact preceding `mutation-lock.mjs` digest.
The legacy holder keeps its existing interface. The bootstrap file list
and the 64-entry envelope are unchanged.

Verify the selected tools before starting the service. Boot and runtime refresh
require isolated system Python 3.11 or newer and a root-owned Node executable.
The release builder packages the two Python sources listed in
`deploy/updater-files.json` together as `host-tools.mjs` for the 64-entry
bootstrap-v1 envelope. Worker ID preparation uses the application release copy.
The host installer publishes the original Python files as root-owned executables
in `/usr/local/libexec` before installing the service definitions. The APT copy
stays under `/usr/lib/n624-latex` until explicit setup or update preflight. Published
Updater versions through v1.7.4 still require the shell installer in the release.

### Register independent tools

Ordinary launches select the active runtime. Boot recovery and its children
use the confirmed runtime. On hosts with independently installed Node.js
and Corepack, **verified registration is a host requirement for setup,
boot recovery, deployment and Updater startup**. Earlier installations
may have working local commands without this record. Complete registration
before enabling guarded units or rebooting. Update preflight can create a
missing registration before it changes the update policy or stops services.
It downloads the official archives pinned in the signed package's
`/usr/lib/n624-latex/server/node-runtime.json` and compares the executable
and every Corepack file. It leaves existing registrations and tools in place.

For a first manual installation with the guarded `install-host.sh`, keep the
verified server archive beside its extracted directory as in the
[manual procedure](public/en/self-hosting.md). The installer checks the archive
against the immutable release digest fetched from GitHub and runs the driver
from a private root-owned extraction. If both local launchers are absent, it
installs a managed runtime using the Node.js and Corepack archive pins in
`deploy/apt/node-runtime.json`. It can register preinstalled tools automatically
only when the executable and complete Corepack package match those archives.
For other supported versions, register the verified packages before running
the installer. The installer never replaces an existing registration.

1. As administrator, obtain Node.js 24 or 26 and Corepack from authenticated
   distribution packages or verify the upstream archives against trusted
   release digests. Record the package identities or archive digests. If
   provenance is unknown, provision fresh copies from these verified sources.
2. Install the executable and Corepack tree under root-owned directories.
   Remove group and other write access throughout, including ancestors.
   `/usr/local/bin/node` can be the executable or a direct link to it.
   Point `/usr/local/bin/corepack` directly at the package's declared
   `bin.corepack` entry. Keep the package tree free of symlinks.
3. Prepare a JSON object with `node` and `corepack` records. Each needs
   a nonempty `source` identifying the verified package or archive, the
   exact `version` without a leading `v`, and a canonical absolute `path`.
   Use the executable path for Node and the directory containing
   `package.json` for Corepack. Set `node.sha256` to the executable digest.
   Set `corepack.files` to an object mapping every regular file's relative
   path, including `package.json`, to its digest. Compute lowercase hex
   SHA-256 digests from the verified payloads and compare the installed
   files with them. Hashing an unknown local installation cannot establish
   provenance.
4. Publish the verified record atomically as a root-owned, mode 0644 file
   at `/usr/local/libexec/latex-renderer-runtime.json`. Check the reported
   Corepack version with the signed package's guard as shown below.
   Repeat verification and registration when changing either package.

For manual registration, choose the procedure below that matches your source.
Both require the updated signed APT package and installed Node.js and Corepack
tools. If a registration already exists, check it against the verified
packages and resolve any discrepancy before continuing.

#### Manual registration from official upstream archives

This block performs steps 3 and 4 only for the official upstream archives.
Put the official Linux Node.js archive
for this CPU in `/root/node.tar.xz` and the npm Corepack archive in
`/root/corepack.tgz`. You can transfer both from another machine.
For the pinned versions, run the block as is. For other versions, uncomment
the two assignments and fill in both versions without `v`, the Node.js
archive's SHA-256 from the verified release checksums and the Corepack
archive's base64 SHA-512 from the trusted npm integrity value without
`sha512-`. Use independent checksums even when working offline.

```sh
sudo /usr/bin/python3 -I -B -S - <<'PY'
import os, runpy, shutil, tempfile
server = "/usr/lib/n624-latex/server"
guard = runpy.run_path(server + "/deploy/scripts/privileged-runtime.py")
policy = guard["runtime_policy"](server + "/node-runtime.json")
arch = {"x86_64": "amd64", "aarch64": "arm64"}[os.uname().machine]
# policy.update(version="NODE_VERSION", sha256={arch: "NODE_SHA256"})
# policy["corepack"] = {"version": "COREPACK_VERSION", "sha512": "COREPACK_SHA512"}
with tempfile.TemporaryDirectory(dir="/root") as stage:
    for name in ("node.tar.xz", "corepack.tgz"):
        shutil.copyfile("/root/" + name, stage + "/" + name)
    verified = guard["verified_runtime"](stage, policy, download=False)
    guard["register_runtime"]("/usr/local/libexec/latex-renderer-runtime.json", *verified)
PY
```

#### Manual registration from authenticated distribution packages

Extract the authenticated packages for the installed versions and CPU into
a fresh root-only directory, for example with `sudo dpkg-deb -x PACKAGE.deb
/root/payload` for each verified Debian package. Locate the regular Node.js
executable and the self-contained Corepack directory containing `package.json`
in the extracted payload. If the distribution splits out dependencies or
uses links inside that tree, use a complete, link-free package instead.

In the following block, adjust the two payload paths, replace both package
IDs with the authenticated package names, revisions and architectures, and
set the exact upstream versions without `v` or distribution suffixes. The
guard hashes the extracted files, compares them with the installed tools
from step 2 and publishes the record only if they match.

```sh
sudo /usr/bin/python3 -I -B -S - <<'PY'
import runpy
guard = runpy.run_path("/usr/lib/n624-latex/server/deploy/scripts/privileged-runtime.py")
node = "/root/payload/usr/bin/node"
root = "/root/payload/usr/lib/node_modules/corepack"
node_id, node_version = "NODE_PACKAGE_ID", "NODE_VERSION"
corepack_id, corepack_version = "COREPACK_PACKAGE_ID", "COREPACK_VERSION"
with guard["open_sealed"](node, executable=True) as (_, fd):
    digest = guard["sha256"](fd)
package = guard["select_corepack"](root, corepack_version)
files = {path.removeprefix(root + "/"): value for path, value in package.tree.digests.items()}
guard["register_runtime"]("/usr/local/libexec/latex-renderer-runtime.json",
    package.entry.removeprefix(root + "/"), {
        "node": {"source": node_id, "version": node_version, "sha256": digest},
        "corepack": {"source": corepack_id, "version": corepack_version, "files": files},
    })
PY
```

#### Check either registration

After the registration command succeeds, check the reported Corepack version.

```sh
sudo /usr/bin/python3 -I -B -S /usr/lib/n624-latex/server/deploy/scripts/privileged-runtime.py corepack-check
```

Once the version matches, continue with the command for your host.

- **Fresh setup** — Run `sudo /usr/bin/n624-latex server setup --plan` and
  follow the [setup guide](public/en/self-hosting.md).
- **Upgrade from v1.7.4–v1.7.8** — Check the [preflight connectivity requirements](#installed-v174-update-preflight)
  and run `sudo /usr/bin/n624-latex server update-preflight`.

The guard checks the Node alias and digest, then runs `--version` on the
verified descriptor. Its result must match the exact registered version.
Resolution and version errors identify the registration file.

### Generation lock lifetime

For every selected release, Updater slot and managed runtime the guard
takes a shared `flock` under `/opt/latex-renderer/generation-locks` and
rechecks identity. Collectors need an exclusive lock on that same file.
Linux retains the shared lock until the last reference to its open file
description closes. A waiting parent can die at any time, so each execution
path keeps a reference for the lifetime of the code that can use it.

The descriptor handoff requires **systemd 246 or later** for
[`BARRIER=1` and `FDPOLL=0`](https://man7.org/linux/man-pages/man3/sd_notify.3.html).
The unit must allow pre-start notifications with `NotifyAccess=exec`.
If startup reports `Missing systemd generation store` or
`Missing systemd generation descriptors`, check the systemd version
and the installed Update Manager unit. Re-run `prepare-host.sh` for the
verified release or repeat the sudo deployment to install the matching
guard and unit definitions and reload systemd.

- Privileged Node commands inherit the descriptors listed in
  `LATEX_RENDERER_GENERATION_FDS`. Recovery passes them explicitly to
  nested root commands. Deployment and setup guards exec the shell in
  place with the verified Node inode on descriptor 3 and pins on 4 through
  7 as needed. Root descendants use `/proc/self/fd/3` even if the shell
  exits. Account switches close these descriptors. Mutation descriptors
  8 and 9 keep their separate handoff rules.
- For the controller, isolated build and deployment package commands,
  the privileged pre-start stores the shared descriptions with PID 1
  using `FDSTORE=1`. A barrier orders delivery before pre-start exits.
  The isolated guard checks the descriptors returned to the service and
  closes them before application or package code runs. The service's
  mount namespace hides the manager notification socket. The controller
  still execs Node in place with its original PID, activation descriptors
  starting at 3 and corresponding `LISTEN_*` values.
  If a task remains in uninterruptible sleep (D state) past the final
  `SIGKILL` timeout, the unit can fail while that task still exists.
  With no restart pending, [systemd releases the store](https://man7.org/linux/man-pages/man5/systemd.service.5.html).
  Check for surviving processes and resolve the blocked I/O before
  collecting generations. The host policy cannot assume systemd 254,
  which introduced `FileDescriptorStorePreserve=yes`.
- The `lr-build-*` DynamicUser worker retains its existing `After=` and
  `BindsTo=` relationship to `lr-pins-*`. Losing that holder triggers a
  group kill. The worker unit's own store excludes collection throughout
  the delay between holder death and worker termination. Deployment
  package commands keep the `runuser` handoff. Their filtered environment
  travels over a private pipe to avoid exposing credentials in unit metadata.
  Each pinned command runs in its own `lr-deploy-*.service`. On `SIGINT`,
  `SIGTERM`, `SIGHUP` or a failed wait, the guard asks systemd to stop
  that unit and waits for the stop job before returning to the driver.
- The transient Runtime recovery service starts isolated Python and
  independently pins the queued release and confirmed runtime. It compares
  the executable identity and rebuilt manifest with the boot selection
  before descriptor execution. A missing generation or changed snapshot
  fails the job. The restore shell uses the checked descriptor on both
  managed and independently registered hosts.

The controller, helper, installer, activation gate and privileged backup
commands accept only the defined host operations and argument lists.
Nested Node verification uses the checked executable and module snapshot.
The helper starts isolated builds with the selected runtime and uses
absolute system commands for service management, files and archives.

In v1.13, only `backup request` can use these additional read-only queries
for the next automatic backup, the effective success trigger and the last
verification result. Each requires the exact argument order and property list.

```sh
/usr/bin/systemctl show --property=LoadState,UnitFileState,ActiveState,NextElapseUSecRealtime latex-renderer-backup.timer
/usr/bin/systemctl show --property=ActiveState,Result,InvocationID,OnSuccess latex-renderer-backup.service
/usr/bin/systemctl show --timestamp=us --property=ActiveState,Result,InvocationID,InactiveExitTimestamp,LoadState latex-renderer-backup-verify.service
```

The request cannot list jobs, query other timers or change timers. Start
permissions are unchanged. The verification start is the transition out of
inactive or failed, before credential setup. A finish time alone cannot
identify the archive if another backup completed during the check.

Each request uses the host entry in
`/usr/local/libexec/latex-renderer-updater-slot-entry.mjs`. A forward
deployment runs `install-updater.mjs` from `prepare-host.sh` before switching
the application. It publishes that entry atomically before nominating the
new controller. An in-flight request can still use its original snapshot.
Restarting the controller does not replace a pinned older policy. Application
rollback can preserve the verified host policy. A matching installation or
pending Updater activation installs the entry again.

The v1.12.2 policy permits the basic service state and result, optionally
with the invocation ID. It cannot establish the effective trigger or the
verification start time. While those reads are denied, status reports
`unknown`, automatic catch-up is suspended and verification incidents stay
unchanged. The success trigger and explicit manual starts still work.

The signed APT launcher can provision an empty host with its bundled tools.
For an installed host it enters the guard for root commands and forwards
unprivileged `server config` and `server auth` requests to the managed
`/usr/local/bin/n624-latex` launcher.
When config apply publishes the first release, the package passes the reviewed
request over stdin to a guarded continuation with both trees snapshotted.
Interactive compact setup checks transport through `updater-check`.

Both launchers dispatch recovery before consulting `current`. Acknowledgement
requires `rp-`, 13 decimal digits, a hyphen and 12 lowercase hexadecimal digits.

| Exit | Meaning |
| --- | --- |
| 64 | Invalid server verb, recovery argument count or point ID. Correct the request. |
| 69 | Required host guard or managed launcher unavailable. Restore the verified file named in the diagnostic. |
| 75 | Temporary generation contention. Retry after collection completes. |
| 1 | Validation or execution failure. Check the diagnostic before retrying. |

The server entry preserves child exit codes, including temporary failures.
Privileged setup pins the release and runtime for the server entry, wizard
and Image Manager. Deployment restoration reads allowlisted renderer settings
after Node starts. For v1.7.4 through v1.7.8 rollback, the driver adapts
the two known restore scripts in memory by hash to keep their original
arguments and use the same settings loader and pinned Node.

Protocol 2 requires
the sealed recovery modules and a compressed, base64-encoded manifest within
the host launch limit. Publication reserves 64 KiB of the 1 MiB manifest
budget for installed modules. Hosts with smaller argument limits also reserve
128 KiB for arguments and the service environment. For v1.7.5 through v1.7.8
the guard supplies private probe directories for the released GitHub CLI
interface. It adapts the verified restore script in memory to accept the checked executable on descriptor 3.
Runtime refresh leaves independently installed Node launchers unchanged.

The guard accepts earlier recovery commands only from v1.7.2 and v1.7.4.
Publication and boot both validate the full release, check the tagged
contents of `deploy/scripts` and the setup and LAN HTTPS modules, and apply
the recovery manifest budget. Only runtime refresh checks the scripts
alone. Compact transport also requires the installed bootstrap-v1 hashes
to match. Recovery children use the system search path without
`/usr/local/bin`, including Docker and user systemctl launched via
`runuser` and `env -i`.

Predecessor recovery takes its own mutation lock. A journal-free boot can
also run while deployment holds that lock. To avoid recursive acquisition,
the guard passes a Node preload to the released recovery commands and their
setup and authentication children. It binds setup resolution, HTTP activation
probes, compact transport, the restore launcher and the Update Manager socket wait
to the checked release directory. A queued finish carries that directory in
`LATEX_RENDERER_RECOVERY_RELEASE` and runs the guard again, even if the
systemd override has not yet loaded. The previous shell launcher can call the
new boot module during installation. The module sends that call back through
the already installed Python guard for release selection.

### Repeated unit starts

The image, watchdog, engine and output units start through the guard's
`legacy-unit` command. Every start walks the whole release and the selected
tools and checks ownership, modes, links and directory contents. It reads a
file again only if the file changed since an earlier start. The digests are in
`/run/latex-renderer-checked/files.json`, so the first start after a reboot
reads every file. An entry matches only the same path, device, inode, size,
modification and change times, mode, owner, group and link count. Files
changed within the last ten seconds are not recorded.

Only `latex-renderer-engine-idle.service` and
`latex-renderer-image-operation-watchdog.service` can write the record, through
their `RuntimeDirectory=`. The other units read it. The directory must be
root-owned with mode `0700` and the file with mode `0600`. If the record is
missing, belongs to another guard version or cannot be used, the start reads
every file. It is safe to delete it. Node.js still compares each module with
its digest when it loads the verified release. Boot, recovery, setup,
deployment, Updater, scheduled backup and backup verification commands never
use the record.

The backup controls of Admin Web and the CLI (`backup request`) read the
record but cannot write it, because the application account can start them.
Creating or verifying a backup through them only starts the systemd unit,
which reads every file itself. Pruning runs in the control process, whose
modules Node.js compares with their digests. Without a record, for example
after a reboot or an update, a request reads every file. The unit therefore
has 60 seconds. The database reader that starts before it can wait 30 seconds
for a busy database, so Admin API waits 100 seconds. A change first waits up to
15 seconds for another change to finish. The CLI waits 235 seconds, since
confirming retention limits uses two requests. Cloudflare ends a request
that exceeds its own limit with error 524, but the change can still finish.
Reload the retention status before you try again.

Steps without work in the selected runtime mode return before the release
check. These are the two `ExecStartPre=` commands of the Image Manager in
compact mode and the engine check in classic mode.

### Installed v1.7.4 update preflight

The same preflight transaction prepares published v1.7.5 through v1.7.8
installations for the guarded Updater. Their protocol 2 recovery support
remains in place. On v1.7.3, apply v1.7.4 explicitly and wait for its Updater
activation before starting preflight.

Install the matching `n624-latex` package from the signed APT repository.
Allow maintenance time for the Update Manager, Image Manager and dependent
services. Finish any setup, authentication, application recovery or independent
Updater activation first. For independently installed tools, see
[automatic and manual registration](#register-independent-tools).

Automatic registration needs HTTPS access to Node.js and the npm registry.
Even with registered or managed tools, preflight needs HTTPS access to
GitHub Releases if it cannot reuse the pinned GitHub CLI. Before working
offline, install the matching Linux `gh` binary as a regular file at
`/usr/local/bin/gh` owned by `root:root` with mode 0755. Compare its SHA-256
with the `verifier` entry for `uname -m` in the signed package's
`/usr/lib/n624-latex/server/deploy/scripts/preflight.json`. It must report
the pinned version and support `gh attestation verify --help`.
Preflight checks or stages the verifier before changing policy or stopping
services. A failed download leaves a new attempt's services untouched.
On a paused host, repair the tools or restore connectivity and retry the
same command to finish restoring services.

If you use a backup upload hook, set
`BACKUP_UPLOAD_EXECUTABLE` in `/etc/latex-renderer/backup.env` to a trusted
executable outside `/usr/local/bin`. The backup unit's private tool directory
hides other programs at that path. Check that the backup account can run
the upload command.

If an explicit Apply on v1.7.4 reported that the release has no
`latex-renderer-server-X.tar.gz` asset, run a successful update check in
Admin Web to clear the displayed error. Leave the operation history intact.
Preflight accepts a finished failure before deployment, including this
missing asset, even if the error is still displayed. Complete the check
before Updater activation. For an interrupted deployment or a request for
operator review, follow [update recovery](update-recovery.md) first.

If Apply stopped because the backup failed, correct the backup error and
run a successful update check in Admin Web. Preflight accepts a failed
`latex-renderer-backup.service` once the process has exited and no job is
queued, including a failure recorded by an earlier Updater. It restores the
backup timer without rerunning the backup. The next
Apply requires a successful backup before deployment.

Run

```sh
sudo /usr/bin/n624-latex server update-preflight
```

The command checks the selected slot, helper, queued jobs and saved policy.
It queries an active controller over its authenticated local socket. If it
reports an additional dependent unit, review its systemd dependencies and
arrange for it to be managed separately during maintenance. A busy host returns 75. Wait for
the operation to finish and retry. Resolve a reported recovery requirement
before retrying. The command needs Linux access ACLs on `/run`. Root and
`latex-renderer-update` can open the mutation lock through either name.
The host must support Linux file leases when adopting a separate predecessor
lock. Provisioning and adoption share an exclusive lock on the protected
directory. Wait for existing readers to finish before retrying adoption.

Installed operations take the mutation lock first, then the helper lock when
needed, then generation pins. This order applies to preflight, the helper,
the root controller transition and every recovery-point command, including
`status`. Activation releases its pins between admission attempts. The
controller's read-only HTTP status queries and idle Updater recovery require
no admission lock.

The durable record is
`/opt/latex-renderer/updater/host-mutation-v1/preflight.json`. Its phases are
`started`, `fenced`, `quiesced`, `installed`, `notify` and `complete`.
Preflight first records the original snapshot in `intent.json`. On v1.7.4
through v1.7.8 it switches the controller to **Check and notify only**
before recording `started`.
A running controller commits the change through its authenticated policy
endpoint. Preflight starts a sleeping controller for this exchange when
its listener or refresh timer is active. With both triggers and the
controller inactive, the Updater account writes the state.
Both paths verify the saved setting.

Preflight then stops the affected services. An active render can finish first,
which takes up to 15 minutes. If a service does not stop, preflight changes no
host policy file and restarts the services that were running. The Updater and
maintenance timers stay paused until a retry completes.

After an interruption, timeout or reboot, rerun the same command with the
recorded package or a newer signed package supporting the same host policy
version. Keep the records and the systemd drop-ins intact. A
remaining `completing` marker requires a retry even if the record says
`complete`. Retry uses the original snapshot, checks the published files
and repeats the readiness check. The original transport, affected services
including workers and ingress, sockets and active timers return after readiness.
Socket requests and persistent timers may wake idle services immediately.
An inactive timer stays inactive even if enabled. Preflight leaves the
application and slot selected.
Upgrade the independent Updater before the first application apply and keep
automatic apply off until cutover.

When preparing v1.7.4 through v1.7.8 with automatic updates enabled, preflight
records the time and a unique ID in the intent and publishes a root-owned receipt at
`/opt/latex-renderer/updater/preflight-policy.json` before the switch.
The controller can read this file. A later preflight seeing notify leaves it
intact. Keep it with the controller state across reboot and recovery.
It sits alongside the slot journal, outside the installed tool inventory
and the application database and storage backups.

The controller records the receipt ID, the reason for notify and up to 16
system policy changes in its existing state. Only a managed Apply started
with that receipt can restore automatic updates. The application and expected
Updater must both be confirmed, with no pending activation or recovery
review. An owner saving either mode or a manual rollback cancels the return.
Until the new Updater runs, the earlier controller cannot record that choice.
Save **Check and notify only** again after the Updater switch to keep it.
The next scheduled check decides whether to update. The Admin API imports
the events by ID on startup, hourly while running and on update status requests.
A sleeping API catches up on its next activation.

Check `n624-latex admin update status` or **Administration → Updates** for
the reason. Hosts upgraded using v1.8.x have no receipt. Check the policy
once and choose the desired mode explicitly.

The versioned host policy includes the private read-only `/usr/local/bin`
view for retained services. The unit names a specific checked directory under
`/opt/latex-renderer/legacy-tools` for all its commands. After changing host
tools, rerun preflight to verify and publish the replacement. After completion
a newer CLI supporting the installed policy version can perform this refresh.

Once the application is a managed release, a refresh leaves the saved update
mode and any earlier cutover receipt intact. The `notify` phase still marks
controller readiness checks in either mode. A retry honors any policy change
the owner made during the interruption. The mutation lock and persistent
service fences protect publication. The controller also checks `intent.json`
and `completing` before starting an automatic update, so a timer that wakes
during an interrupted refresh cannot start one. Controllers through v1.8.2 lack
this check. The privileged helper then refuses the update before it changes the
application, and the failed attempt does not block a retry. The normal schedule resumes
without a separate application update.

Backup creation and update refresh validate and pin that directory before
running as their service accounts. Existing tool generations remain on disk.
Preflight, Updater installation and application rollback share the verified
policy in `/opt/latex-renderer/updater/host-policy-verified.json`. Keep it
and any pending policy journal in place. Failed publication restores the
previous verified files. Use trusted packages to repair the listed
host requirement and retry. Rollback to v1.7.4 requires a supported, root-owned
`/usr/local/bin/gh` regular executable. Check advisory refresh and backup
verification after rollback and confirm the independent Updater and transport.

Application and Updater rollback retain this policy. Installing, reinstalling,
downgrading or removing the CLI package leaves the installed guard, policy
and record in place. For permanent host retirement, first complete any
pending recovery, take a verified backup, disable and stop the server units
and remove their definitions and sudoers entry. Remove the corresponding
host-policy overrides, helper and guard files listed in the record only after
retiring all their consumers. Reload systemd and remove the retained tool
generations and policy directory last. Do not use retirement for a retry.

#### Retained recovery requirements

Preflight waits for an idle host. It defers migration if a legacy installation
journal remains or an earlier finish is queued or running. The older setup
host cannot pin its installation journal to the selected release. A finish
queued without a selected release cannot establish which generation to use.
Complete both with their original setup or authentication recovery procedure.
The installed finish entry still requires the recorded release. The startup
fence covers existing units while their command overrides are installed.

The v1.7.4 Image Manager service can use the checked verifier in its private
view for advisory refresh. The normal service and its cold-start script run
from the verified release. A separate, transient legacy setup recovery still
requires the restricted command set. Its Docker inventory and language probes
need shell entrypoints, its advisory call needs a staging working directory
and a fixed verifier, and its smoke checks need scripts by pathname. That
transient job has no service tool view or checked command contract for those
forms. Restore, confirmation or replacement requiring any of them remains
unavailable through that entry. Complete the original recovery before
preflight. The retained backup entry maps the published restore-test command
to the selected Node executable and carries the verified module snapshot.

The host must preserve the recovery manifest socket on descriptor 3 and the
selected Node executable on descriptor 4 through `runuser -u`. The systemd
container lane checks both after switching to the application account. With
systemd as PID 1 it also sends a manifest through `systemd-run --pipe`,
requires a matching import in the transient job, checks rejection of a
different digest and compares the selected runtime in `ExecStartPre`,
`ExecStart` and `ExecStartPost`.

Protocol 1 also fixes the controller/helper entry filenames, authenticated
/v1/state health endpoint, and the bounded controller state.json recovery file.
Keep compatibility with the old application's management API during migration.
Incompatible new mutable Updater stores need their own transactional migration
or a bootstrap protocol upgrade; restoring this JSON is not a general database
rollback mechanism.

## Recovery

### Bounded diagnostic retention

Update Manager diagnostic `.log` files expire seven days after their last write.
The controller collects at startup, before/after operations and every 15 minutes
while running, even when there are no new updates. A stopped host collects on
the next controller startup. The active operation is protected until final log
writes and restart scheduling finish. Completed/orphan logs are removed oldest
first to enforce a default 40 MiB budget. One 4 MiB operation-log allowance is
reserved, so idle retained logs may be reduced to 36 MiB before the next update.
If old protected data alone exceeds the budget, it is not forcibly removed.

Configure `UPDATE_LOG_RETENTION_DAYS` and `UPDATE_LOG_TOTAL_MAX_BYTES` in the
root-owned Update Manager environment file; the total must accommodate
`UPDATE_MAX_OPERATION_LOG_BYTES` (default 4 MiB). New updates do not start if
their preflight log collection fails. Periodic errors are reported on state
changes rather than every tick. Links/special files and cross-device entries are
rejected; this collector never recursively deletes directories.

Only diagnostic logs expire. Small operation result JSON (including failed
status) and controller state remain for recovery and the management API; an old
operation can return an empty log after collection. No additional permanent
diagnostic archive is created, and no response body or credentials are added to
these diagnostics. This policy does not manage journald, application backups,
TeX snapshots or GHCR.

### Persistent host policy during upgrades

First install and every application upgrade install the same
`deploy/tmpfiles.d/latex-renderer-image-manager.conf` through
`install-manager-tmpfiles.mjs`. The historical filename is deliberately reused:
adding a second configuration would leave conflicting old ownership rules in
place. Replacement is atomic and durable before `systemd-tmpfiles --create`;
an apply failure stops preparation before changing the application pointer.
Retrying reinstalls the same policy. No age-based cleanup runs during deployment.

Repairing directory ownership alone is insufficient. An older root-owned staging
rule can undo that repair on a subsequent OS tmpfiles pass, making the non-root
controller fail to start. Update Manager staging and operation logs are collected
by the controller, not tmpfiles; operation JSON and recovery state are not deleted
by OS age rules. Image Manager's existing retention rules are unchanged.

The isolated local test applies the real policy twice with `systemd-tmpfiles
--root` (Linux/systemd required), without touching host accounts or services.
Both legacy and installed-bootstrap release E2E scenarios deliberately restore
the obsolete policy before the candidate update, then apply tmpfiles again and
check real service-account ownership and controller activation. A newly
provisioned CI host alone cannot cover this persistent-host migration failure.

This is an application host-preparation migration, not a bootstrap-v1 change or
an Updater-only slot activation side effect. Existing frozen bootstrap hashes,
release verification, and rollback boundaries remain unchanged.

### Failed deployment checks

Application deployment logs identify validation checkpoints with
`Deployment check: NAME`. A failing command records
`Deployment failed: step=NAME exit=CODE` before temporary-file cleanup and local
service recovery. INT/TERM/HUP are failures (130/143/129), not successful exits.
The post-MCPB installer, downloads, client install/doctor/uninstall, local pages,
health and rendering checks have separate names. Do not enable shell tracing or
dump temporary client JSON to diagnose a failure: it may contain credentials.

Small HTTP checks and installer-script downloads require a complete HTTP 200
response, with 10-second connection / 30-second total timeouts and a 4 MiB body
limit per request. Redirects and partial transfers are rejected even if their
body contains the expected text. Diagnostic output includes only the static
check name, curl exit code, HTTP status or a missing-content reason, not the URL
or body. The existing public-status check still retries at most ten times with
two-second intervals; client installation and other mutations are not retried.
Archive signature/checksum checks and real rendering validation are unchanged.
The production render smoke submits a real job, so application deployment
requires maintenance mode `normal`. Do not enable `reject-new-jobs`, `read-only`
or `lockdown` before an application update; a non-normal mode is rejected by the
Admin API and, for direct/automatic updates, before writer quiescence and the
full recovery point, then checked again immediately before host preparation.
If maintenance is enabled after that check, the smoke may still fail after
cutover and require the documented recovery-point review. An Updater-only slot
activation does not submit a render job.

These diagnostics do not retroactively identify failures from older releases.
If an application operation failed after cutover, separately inspect the active
application, services and Updater status; a working application does not turn
the recorded failed operation into a successful one. Do not edit operation
history, automatically activate a candidate, or bypass validation to clear it.

Inspect latex-renderer-updater-activate.service and its journal before retrying.
The status command shows current/previous/candidate IDs and any pending switch.
Do not edit the journal, delete protected slots, or remove a busy lock file.

For an interrupted standalone upgrade, follow [Updater recovery and retry](#upgrade-only-the-updater).
For a candidate nominated by a completed application Apply with no pending
switch, start `latex-renderer-updater-activate.service` after the operation
finishes. Unknown/corrupt state requires restoring
verified control state under administrator supervision. A failed application
database migration needs that release's recovery procedure and encrypted backup,
not merely an old code symlink.

## Release-only CI

On a fresh sudo installation, the helper uses the invoking non-root account
until `prepare-host.sh` persists `UPDATE_DEPLOY_USER`. An explicit or persisted
account still takes precedence. CI therefore builds and deploys as `runner`,
without assuming that an `ubuntu` account or its pnpm installation exists.

The recovery dependency verifies a clean committed Updater slot read-only.
It does not reacquire the application deployment lock unless an interrupted
activation journal exists. Pending recovery still acquires the shared lock,
rechecks state, restores controller data, and collects unused slots before
the service starts. A corrupt state or committed slot remains a hard failure.

The shared lock helper waits on a pipe owned by its caller, not an independent
infinite sleep. If a manual bootstrap is terminated (including SIGKILL), EOF
releases its kernel lock without relying on JavaScript cleanup or a VPS reboot.

server-release runs on explicit RC/stable release dispatch, not ordinary PRs:

1. Build/attest once and transfer by an immutable Actions artifact ID retained
   for three days. This is not an Actions build cache.
2. In a separate GitHub-hosted runner with read-only repository/attestation
   permissions, provision standalone/password/TLS. Portable signature bundles
   are transferred with the artifacts, so root verification requires no GitHub
   login or token. No production secrets,
   Cloudflare credentials or mirror leases are provided. Provisioning refuses
   an existing installation and records a sealed run/boot marker; the CI
   deployment entry also checks this marker.
   Each Ubuntu 24.04 native amd64/ARM64 CI host registers the [official Docker APT repository](https://docs.docker.com/engine/install/ubuntu/)
   with a dedicated `Signed-By` keyring and refreshes package indexes before
   installing `docker-ce-rootless-extras`. Runner images need not retain that
   repository even when Docker is preinstalled. This provisioning is restricted
   to disposable CI hosts; it is not a production installation command.
   The fixture uses `latex-renderer-ci.test` consistently in `/etc/hosts`, TLS
   certificate identity, proxy headers and application origins. It validates the
   generated environment with the normal production-profile validator before
   package installation; example placeholders are never exempted for CI.
   Before service-account sessions start, the disposable host removes per-user
   XDG/Docker assignments from `/etc/environment` and its provisioning process.
   This is CI-only: [hosted image defaults](https://github.com/actions/runner-images/blob/main/images/ubuntu/scripts/build/configure-environment.sh)
   can otherwise direct other users into runner directories through PAM.
   Both new production deployments and CI use `configure-rootless-docker.sh`,
   which sets the worker's XDG/Docker directories after `runuser`, clears caller
   Docker endpoint/context overrides and checks the actual worker daemon reports
   rootless mode. [Docker's installer](https://github.com/moby/moby/blob/master/contrib/dockerd-rootless-setuptool.sh)
   uses `XDG_CONFIG_HOME` ahead of `HOME`; changing `HOME` alone is insufficient.
   CI performs this setup before deploying the immutable RC.5 baseline, whose
   original driver then reuses the prepared Docker service. The signed baseline
   source and existing production environments/services are not modified.
3. Install the frozen previous signed immutable RC, create an owner and persistent
   storage data, and render English/Japanese PDF/PNG. Apply the signed candidate
   through the same sealed-assembly deployment function used by production.
   Verify data/rendering and independent Updater activation; exercise intentional
   startup failure and interrupted activation recovery. Failure blocks upload.
4. The publishing job downloads the SAME artifact ID, rechecks checksums and
   source-pinned attestations, then uploads those exact bytes to Draft without
   rebuilding. Existing stable promotion and Base-only GHCR policy are unchanged.

The historical baselines are pinned in `deploy/ci/update-baseline.mjs`. Review
them when changing the migration floor and keep them fixed during promotion.
On the disposable CI host, a runtime-only systemd condition skips automatic
activation while the CI host marker exists. The positive cutover test temporarily
uses the real installed activation service with an authenticated controller
fixture that delays completion for longer than the original ten-second timer.
The controller process and selected slot must remain unchanged until the fixture
commits, then the signed candidate must become healthy. The condition is restored
before negative fixtures, which invoke the unchanged bootstrap synchronously,
retaining its normal mutation lock. Startup-failure recovery requires a per-attempt marker
written by the broken controller in its actual slot, the expected health failure,
and fully restored current/previous state with no candidate or pending journal.
A lock conflict is not evidence of recovery. Production units are unchanged.
The standalone driver verifies downloads against `client-dist`; it does not
require a Workers build. Bootstrap also generates the static-site assets as the
unprivileged build user for older signed drivers (including the frozen RC.5)
which expect `apps/public-web/dist/downloads`. This copies already-built client
bytes without re-signing them, deploying Workers, or modifying signed source.

CI is not a production “allow Draft” switch. Old production Updaters still reject
unpublished releases. Prepublication CI enters the shared post-verification
pipeline separately. After publication, the actual old-Updater-to-new-release
path must still pass on the designated host before stable promotion. One RC can
cover the transition with these separate pieces of evidence.

## Verification status

### Branch-only update validation (no Release or Git tag)

Before dispatch, run the same portable checks locally with Node.js 26 LTS and the
repository's pinned pnpm (the test prerequisites include `age` and `acl`):

```sh
pnpm check
pnpm build:client
```

These run type checks, workspace builds, documentation checks, fixture tests,
lint, and the real client build. The package fixture also exercises both release
and tagless validation packaging and removes its temporary directory afterward.
They do not prove multi-UID permissions, systemd/PAM/rootless Docker integration,
or GitHub-issued provenance. Do not bypass the disposable-host guards to run
provisioning or the full update E2E on an existing production VPS.

After `server-update-validation.yml` is merged into the default branch, run it
manually from Actions or with:

```sh
gh workflow run server-update-validation.yml --ref YOUR_BRANCH
```

Use a branch in this repository with an RC package version. Keep that version
unchanged while fixing validation failures; no RC tag or Draft is created. This
workflow does not run on pull-request events and receives no production or
Cloudflare secrets. A branch commit is pinned at dispatch, fully checked and
packaged by the shared builder with `--validation-only`. Its manifest is marked
`validationOnly: true`. Sigstore verification pins the dedicated validation
workflow, branch ref and exact commit before the shared E2E imports any artifact
code. Production/release verification still requires the release workflow and
tag; branch-validation proofs are not a release publication authority.

Both E2E workflows require separate disposable runners for the historical
`v1.3.3` to `v1.3.4` transition and the installed bootstrap in `v1.3.5-rc.1`.
They also run native ARM64 from `v1.5.0-rc.1`. The installed and ARM64 cases
verify the baseline slot and frozen bootstrap before applying the candidate.
Draft upload waits for the entire update matrix and the installed transitions.

### Update from current Stable

The `current-stable` amd64 cell runs for both release kinds and for branch
validation with `baseline=all`. To rehearse only this update path after the
shared build and verification jobs, run

```sh
gh workflow run server-update-validation.yml --ref YOUR_BRANCH -f baseline=current-stable
```

The cell reads `docs/self-hosting-release.json` at the tested RC or branch
commit. Stable promotion advances that file before publication, so the Stable
job reads it at the verified `candidate_tag`. The pointer must identify an
older, immutable published Stable with a managed Updater. A missing or invalid
predecessor fails the run. The historical `previous-stable` cell stays pinned.

The runner deploys v1.7.4, runs the published Stable's preflight and Updater
bootstrap, then applies Stable. It reuses the verified archive and attestation
for that hop. On the running Stable host, an owner enables automatic updates
and explicitly requests the exact target through `/admin/api/v1/updates/apply`.
The installed controller and helper verify the target. After the operation
commits, the installed systemd service activates the nominated slot.

Check the `release.update_e2e.passed` log entry for both tags, commits and
slots. The cell compares all bootstrap modules against each signed archive,
checks the running application and Updater, preserves the policy and data,
verifies the encrypted recovery point, and requires a clean recovery journal,
successful rendering and no failed systemd units.

### Disposable host setup and downloads

During first installation, a signed driver that includes and invokes
`application-database-file.mjs` owns database creation after its read-only
preflight. The bootstrap leaves the database absent until then; creating a
zero-byte file earlier would incorrectly trigger the existing-database
maintenance check. Historical signed drivers without that helper retain
exclusive file creation with shared SQLite permissions. Both paths refuse any
existing database or SQLite sidecar, and mismatched preparation modules/calls
fail closed. A separate initial-install lock under the root-owned staging
directory serializes this preparation and deployment without blocking the Image
Manager's first-start mutation lock. It releases on completion, failure or
process termination. Existing-host maintenance checks and signed baseline bytes are
unchanged. An interrupted first installation with a remaining database is not
silently retried as a clean installation.

The hosted update and installed-transition tests run the HTTPS relay on
the disposable runner. The transition guest uses Docker's host gateway
across all three boots. Only the public certificate crosses into the guest.
The direct update tests use runner loopback. The workflow pipes
`CI_RELEASE_GITHUB_TOKEN` to the relay once before starting product services.
The direct tests and privileged Docker guest run only trusted project code
because both can potentially access the short-lived, read-only job token
in the runner relay's memory.

The relay resolves api.github.com before installing the test hosts entry,
verifies upstream TLS against Node's bundled roots and never follows redirects.
Only GET requests for the project's release metadata, tag references and
objects, attestations, advisory publication branch, and `/rate_limit` can use
the read-only Actions token. The application, release downloader, asset
requests and provenance verifier receive no relay credential.

The CI downloader uses the same `deploy/scripts/managed-release.mjs` verifier
as package setup and guarded bootstrap.
On the first download, the CI helper wraps the process's current `fetch` and
leaves the wrapper installed for the life of the process. `AsyncLocalStorage`
limits retries to the matching asset request in each active download. Metadata
and unrelated requests pass through to the wrapped `fetch`.
Each asset gets up to three attempts within 120 seconds of its first request.
The helper buffers each attempt up to the asset's declared size before handing
it to verification. HTTP 429, HTTP 5xx, and transient connection or body-stream
errors can trigger a retry. Size and checksum failures end the download.

The bootstrap installer recognizes the published layouts from v1.3.4-rc.6,
v1.3.5-rc.1, and v1.3.5-rc.2. Installation checks the legacy file against
the live lock descriptor before binding that inode at the protected location
under `/run/latex-renderer-mutation`. The directory is root-owned with mode
`0750`. The application group can open the lock read-only. Boot preparation
recreates the lock and binds its compatibility path before starting recovery
and socket consumers.
Credentials are opaque Bearer tokens using the
[RFC 6750 section 2.1 syntax](https://www.rfc-editor.org/rfc/rfc6750.html#section-2.1),
not a fixed GitHub prefix or an alphanumeric-only format; whitespace and control
characters are rejected. API failures report
only HTTP status and bounded numeric rate-limit headers, not response bodies
or credentials; a 403 alone does not prove rate limiting. Check these headers
and job permissions before retrying, without bypassing integrity verification.

The artifact is transferred by immutable Actions artifact ID, not build cache,
and retained for one day. All runners are disposable. E2E staging and temporary
DB probes are removed in `finally` blocks. Interrupted runner execution is
reclaimed with the runner. There is no release-upload job or contents-write
permission. Passing this workflow does not replace the release-only E2E: the
final tagged, signed bytes still pass that gate before Draft creation, followed
by separate designated-host validation after publication.

### Hosted GitHub checks

Before enabling the relay, the legacy cell exercises the product's anonymous
metadata lookup for v1.3.4. It accepts an exhausted public allowance only on
HTTP 403 or 429 with `x-ratelimit-remaining: 0`. Installed controllers and
helpers then use the relay. The sealed fixtures still supply simulated
releases. The harness never repeats a failed Apply. It can repeat a request
refused before an operation starts because the host mutation lock is busy.

The final log line and job summary distinguish confirmed GitHub allowance,
GitHub 5xx and runner network failures from product/test failures. For
relayed requests the harness checks the terminal error against the client,
API route, status and operation window in the relay's last 64 requests.
Missing or ambiguous evidence counts as a product/test failure. Both categories fail the cell.

### Node.js 24 compatibility phase

CI targets Node.js 26 LTS. The update and recovery E2E jobs of
`server-release.yml` and `server-update-validation.yml` additionally install
Node.js 24.15.0, solely to reproduce historical controllers, which required an
exact Node 24 runtime. The disposable host starts on Node 24. The E2E migrates
the controller first, then switches the disposable host to Node 26, restarts
the services and repeats the candidate health and render smoke. The switch runs
after all historical rollback and recovery checks. This compatibility phase
does not downgrade the release runtime policy. The two installed-transition
cells starting from v1.7.8 switch to the pinned Node.js binary and an
unregistered npm-style Corepack installation before preflight. Both check
that preflight publishes the registration before the first reboot.

### Initial database permissions

SQLite's default creation mode does not grant shared-group write even with
umask 0007. Deployment explicitly prepares the database as
`latex-renderer:latex-renderer`, mode 0660, before the first CLI migration, and
repairs existing WAL/SHM/journal modes without truncating data. It rejects
symlinks, multiply linked files and non-regular entries. Initial CI deployment
uses exclusive creation before invoking the frozen historical driver and still
refuses an existing database. No live database has been repaired by these code
changes alone.

Disposable-host provisioning also checks two distinct real service UIDs against
a temporary SQLite database, reproducing readonly failure at 0640 and verifying
successful writes with live WAL/SHM after preparation. This runs before the slow
TeX build; its success is separate from local fixture/mode tests and must not be
claimed until that CI step actually passes.

Fixture tests cover independent file lifetime, identity reuse, activation,
recovery, retention, state corruption, unsafe paths and protocol rejection.
Mocks do not establish actual Sigstore/systemd/Docker success. The real release
E2E runs only upon RC/stable dispatch; it and the production migration must not
be reported successful until results exist.

On 2026-09-09, [branch validation run 34329605991](https://github.com/n624-dev/latex-renderer/actions/runs/34329605991)
passed for commit `de5494988ae8dd3c7a162844309a43321e700279`. It verified
GitHub-issued branch provenance, distinct service-UID database writes, the
unchanged RC.5 baseline upgrade, owner/storage preservation, English/Japanese
PDF/PNG rendering, failed Updater startup recovery and interrupted activation
recovery. Build took about 2 minutes 9 seconds and the disposable-host E2E job
about 10 minutes 19 seconds. This is validation-only evidence, not a published
RC.9 artifact or a successful update of the production VPS. The final RC.10
tagged artifacts and designated-host update still require their own results.
