# Reviewed standalone HTTPS ingress

This connects the shared server setup Core to a read-only host preflight and a
scoped Nginx configuration generator (issue #52). It is not an automatic network
cutover or a completed CUI/Web wizard. Existing Cloudflare installations keep
their configuration and do not read standalone TLS secrets or contact a provider
through this code. No firewall, DNS, disk, certificate-renewal or service settings
are changed by these commands.

## Explicit exposure, no legacy inference

Keep the existing authentication selection and matching HTTPS
`PUBLIC_ORIGIN` / `RENDERER_PUBLIC_URL` / optional `ADMIN_API_URL`. Add ingress
settings only when an operator has reviewed the intended exposure:

```ini
DEPLOYMENT_MODE=standalone
PUBLIC_ORIGIN=https://renderer.example.test:8443
RENDERER_PUBLIC_URL=https://renderer.example.test:8443
AUTH_MODE=password
INGRESS_ACCESS_SCOPE=lan
INGRESS_TLS_PROVIDER=custom
INGRESS_LISTEN_ADDRESS=192.168.1.2
INGRESS_LAN_NETWORKS=192.168.1.0/24
```

Replace example addresses/origins with actual reviewed settings. This excerpt
is **not** a complete production EnvironmentFile. Do not drop existing storage,
renderer, internal tokens or secret-file references.

- `local`: bind explicitly to `127.0.0.1` or an assigned loopback IPv4/IPv6
  address such as `::1`. No wildcard/external listener or LAN network list.
- `lan`: bind to one assigned RFC1918 or IPv6 ULA address. Require 1–32 unique,
  private client CIDRs with zero host bits, including the server's subnet.
  Routed private client subnets can also be included. No wildcard, public or
  link-local CIDRs. No interface/address is guessed when one disappears.
- `internet`: explicitly bind to an assigned unicast address or `0.0.0.0` / `::`.
  This is not a firewall/NAT configuration. Wildcard IPv6 dual-stack behavior is
  a property of the operator's OS/Nginx and must be reviewed before applying.

Only HTTPS is generated, on the origin's port (default 443). The standalone
origin's hostname must be a literal IP or DNS labels (no trailing dot or Nginx
wildcard shorthand). Internal ports 3100–3199 are reserved and cannot be used
for ingress. The non-default origin
port is preserved in forwarded Host headers. All upstreams remain fixed
`127.0.0.1:3100`–`3105`; the generator cannot accept arbitrary upstreams.

Without any `INGRESS_*` keys, legacy profiles remain **unreviewed**, not
implicitly Internet/LAN/local. Existing deployment/authentication behavior is
preserved. Partial/new invalid settings fail production preflight before secret
generation. A Cloudflare ingress review may explicitly declare `internet` /
`cloudflare`, but cannot contain standalone listener/network settings.

`automatic` TLS is representable in a planning review, but **not implemented**:
active ENV export, production preflight and Nginx generation reject it with an
actionable error. There is no silent HTTP/custom-provider fallback or ACME call.
Certificate automation and renewal remain unfinished work.

## Custom PEM certificate and key

The privileged adapter reads only these fixed slots:

```text
/etc/latex-renderer/secrets/https-cert.pem
/etc/latex-renderer/secrets/https-key.pem
```

The certificate is PEM leaf first, optionally followed by its intermediate
chain. The private key is unencrypted PEM. Keep both as single-link regular
files owned by `root:latex-renderer`, mode `0440`, under root-owned directories
without group/other write permission. Final symlinks, hardlink aliases, FIFOs,
incorrect metadata and oversized files are rejected. Certificate limit: 512KiB
and 16 certificates; key limit: 16KiB. Reads use one no-follow, nonblocking file
descriptor and compare metadata/length before and after the bounded read.

Preflight checks parsing, key pairing, validity of each supplied certificate,
leaf-not-CA, server EKU when present, SAN hostname/IP (no CN fallback), supplied
chain ordering/signatures and creation of a TLS 1.2-or-newer context. Errors do
not echo PEM/key contents. The non-secret result contains certificate fingerprint,
expiry and origin; no private key/profile secret is part of a review.

A valid pair **does not prove public/client CA trust**, complete trust path,
revocation, DNS routing, renewal, reachability or working Nginx. Local/LAN clients
must explicitly trust their private CA when used. A Cloudflare Origin CA
certificate intended for Cloudflare-to-origin traffic is not a replacement for
a certificate trusted by standalone clients. Do not disable TLS verification.

## Change managed ingress

On a managed Standalone host, open `sudo n624-latex server setup --web --ingress`
or use `--cui --ingress`. Select the exposure, listener address, allowed LAN
networks and HTTPS method, then review the changes and affected services before
applying. For automation, use `server config preview --scope ingress` and
`server config apply --scope ingress` with `--set` or `--file`.

The [public address return planner](public-address-return.md) is internal and
read-only. Setup does not yet save a previous address for later return.

## Control automatic HTTPS configuration updates

In the [server setup wizard](server-settings-wizard.md#https-configuration-updates),
open **Update setup-managed HTTPS configuration** in the browser overview or
terminal menu. The wizard and CLI use the same checks and approval rules.
To inspect the policy from the command line, run

```sh
sudo n624-latex server config ingress-policy status --format text
```

Only the dedicated standalone Nginx service is eligible. This includes custom
TLS and the private backend for automatic LAN HTTPS. Setup checks the active
service, its installed unit and effective commands, and the exact bytes of
`/etc/latex-renderer/ingress-nginx.conf`. The file must be a regular file owned
by `root:latex-renderer` with mode `0640` and no other links. Overrides, changed
files, invalid records and unverified settings block automatic updates.

- `managed` means the protected record matches the configuration, template and
  validated settings. New standalone installations start with this policy.
- `confirmation-required` means the file matches a known template but lacks a
  record. An administrator must confirm once that setup may manage this file.
  If you manage it yourself, leave it unconfirmed or choose `disable`.
- `disabled` keeps automatic updates off through setup and repairs.
- `unmanaged` means the checks could not establish eligibility. Inspect the
  service and files before proceeding. Cloudflare and external proxies are outside this policy.

Template `1.13.0` versions the connection, login and both API limit zones.
Older managed and disabled records remain tied to their exact installed bytes.
The private candidate renderer uses `[::1]` for custom IPv6 LAN TLS and
`127.0.0.1` otherwise, including the automatic LAN backend. It uses a
distinct port in 49152–65535 and isolates the PID and temporary files under
`/run/latex-renderer-ingress-candidate-<port>`.

The versioned template and its candidates also limit both OIDC locations
to 256-byte request bodies and keep their traffic out of Nginx temporary
files and location logs. Review the [browser recovery ingress checks](authentication-cutover.md#ingress-checks-before-enabling-browser-recovery)
for earlier parsing, the LAN bridge and other proxies.

The internal candidate adapter creates this directory exclusively. It gives
`latex-renderer` five seconds for the Nginx syntax check and five seconds
for a separate foreground instance to start. Before and after the 15-second
probe window it checks that the child owns the same listening socket through
Linux procfs. A collision or missing ownership evidence fails the check.
The callback opens a fresh connection to that loopback address for each
request. It stops on cancellation, redirects, a three-second request
deadline or a response body over 16 KiB. Custom TLS uses normal CA trust
and verifies the reviewed public hostname even during the wrong-Host check.

On completion, interruption or timeout the adapter stops only its child,
then removes its own files and empty directories. If termination cannot be
confirmed or an entry was replaced, cleanup reports failure and preserves
the uncertain paths. The guarded application update path uses this adapter.
Its live host qualification gate remains closed.

The probes check API health, a 421 for a wrong Host and local 404 responses
for the three private MCP relay routes. One operation per public Gateway
location uses the reserved diagnostic authorization value. A direct 401
must match the method, path, fresh request ID and expected error body.
The forwarding header identifies the old Renderer fallback and fails this check.

Custom LAN TLS requires 403 for ordinary loopback clients even with
forwarding headers. Allowed requests bind to the reviewed `listenAddress`.
An unavailable source fails the check. Automatic LAN tests use the private
HTTP listener and require an allowed bridge peer. Missing or disallowed
peers must receive 403.

After all 11 Gateway routes pass, the private candidate receives up to 28
additional diagnostic GETs to `/api/v1/environment`. The initial allowance
is 21 requests including the route checks, with one refill every 500 ms.
The check requires a local Nginx 429 followed by two ordinary GETs without
authorization. Both must reach the Gateway and return the expected 401
within one refill interval. The adapter rechecks listener ownership before
each added request. This phase has three seconds inside the existing
15-second window and sends no traffic to the public listener.

### Public automatic LAN bridge

The public bridge has a separate check. A TLS handshake can trigger Keyless
enrollment if the local certificate expires or becomes unavailable. The check
therefore opens no network socket for Keyless or optional fallback, even with
a currently valid saved certificate. It checks the local address, protected
installation files, systemd unit, executable and listener ownership passively.

The internal adapter in `deploy/scripts/ingress-lan-bridge.mjs` now checks
startup evidence. Guarded apply checks it for automatic LAN. Only the dedicated
online command policy for automatic LAN admits the exact `systemctl show --all`
property query listed below. The ordinary recovery filter still denies it. A front without
evidence remains unverified. The serving lock omits the fallback setting,
and a later file change does not change the running process.

On Linux amd64 and arm64, the Go front tries to hold one empty, sealed,
close-on-exec memfd after validation and listener setup. Its procfs link
target is exactly `/memfd:latex-renderer-lan-config-v1-sha256-<hex> (deleted)`.
The 64 lowercase hex digits encode SHA-256 of the same bytes passed to the
Go decoder, including whitespace and any final newline. Only the name carries
the digest. Certificate reloads leave it unchanged. The front closes the
descriptor on return and the kernel drops it on exit. Creation or sealing
errors leave serving unchanged.

The root observer holds one open procfs directory for the systemd main PID
through both probes. Each inspection checks the invocation, directory identity,
parent, start ticks, account, command line and unique listener. Both the installed
file and running executable must match the device, inode and change time of
the file verified against the release manifest.

Two scans per inspection read at most 256 descriptor links each without
following their targets. Exactly one marker must match the reviewed client
bytes, including the final newline. Its descriptor number and kernel `fdinfo`
must stay fixed, including the inode and close-on-exec flag. Process files
are limited to 16 KiB each. Unreadable, oversized, ambiguous or changing
evidence stops the check. The observer repeats these checks before connecting,
before TLS, before HTTP and after the probes. It closes the directory on
every exit and never reuses evidence across checks.

This assumes a trusted kernel and procfs, systemd, protected release tree,
launcher and Go front. The observer cannot verify descriptor origin or seals
from the link alone. The digest establishes neither readiness nor certificate
validity.

With that proof and fallback disabled, the check verifies the bridge owns
each accepted TCP connection before sending TLS. Two fresh requests to the
local numeric LAN address use normal certificate trust and the reviewed
hostname for SNI. API health must return 200 and a wrong Host must return
the bridge's own 421. Neither request follows redirects or retries.

To adopt an eligible older installation, review the preview and run the
displayed apply command only if you agree. Replace `ID` with the approval ID.

```sh
sudo n624-latex server config ingress-policy preview adopt --format text
sudo n624-latex server config ingress-policy apply adopt --approval ID
```

Use `disable` in both commands to opt out, or `enable` in both to opt back in.
Each change needs its own preview. If the host, policy, template, settings or
file changes, review again. Without `--format text`, output is JSON.

These commands change only the root-only management record and log the
decision. Adoption records the installed generation. It leaves Nginx running
with the same configuration. The policy allows future updates, but this
release does not automatically replace the file.

### Internal online reload transaction

`createIngressReload(manualOverride)` in
`deploy/scripts/ingress-reload-production.mjs` composes the internal root
adapter. Startup uses the dedicated preload and release entry described
below. Setup and updates do not invoke this factory. The trusted caller
supplies a synchronous policy check. Only an explicit `false` permits
inspection, and the protected record must independently authorize management.
The factory reads no override or lock flag from the environment.

Each `apply()`, online `recover()` or stopped `recover(true)` opens a fresh
store and host inside the host mutation lock. The caller must await the
operation inside any existing `withInheritedMutationLock` scope. The adapter
checks the restore guard, an exclusive whole-file flock on the actual
descriptor and its identity against the protected lock. The outer owner
retains a borrowed lock. A pending authentication change blocks entry.
Worker, challenge and rollback observations expire with the operation.

The reload store uses the installation store's
synced atomic writes for the fixed Nginx and management files. Its separate
`/etc/latex-renderer/installation-transaction/ingress-reload.json` requires
the existing private `0700` directory. The journal uses `root:root` ownership,
mode `0600`, a 192 KiB limit and a checksum. It contains the phase, both
ingress file pairs, validated review, group ID and TLS and generation digests.

Only a managed installation can proceed. After the private candidate passes,
automatic LAN also requires verified bridge coverage. The final rename guard
checks the original files, settings, TLS identity, unit and generation. Only
`latex-renderer-ingress.service` receives a reload. Before recording success,
a fresh connection must prove the requested routes and bind a new challenge
to the serving worker generation and its loaded configuration digest.

The injected host adapter checks the custom certificate chain and key pair
or the exact installed LAN client settings. It returns a TLS input digest
without exposing key material. Live inspection requires two consistent
readings of the systemd invocation, Nginx master and one direct worker
sharing the reviewed listener. Process identities include kernel start ticks.
Reused PIDs, ambiguous listeners and changed unit commands block reload.
Before startup the unit must be inactive with no main or control process.
There is no live generation in that mode.

Each signal requires a fresh check of the dedicated unit's effective
`ExecReload` and the generation saved before that signal. Forward reload
uses the original generation. After restoring both files, rollback saves
its own generation in the `rollback-reloading` phase. Both paths require
a replacement before probing.

During a transition the adapter polls procfs for up to 10 seconds, normally
at 100 ms intervals. For rollback it samples every 10 ms during the first
300 ms until overlap. It waits only for the unchanged worker or two verified
workers under the same master. It checks installation and unit evidence
around the wait. Each inspection or guarded reload has a 12 second budget.
The synchronous runner enforces the remaining timeout of 1–5000 ms with
`SIGKILL`, a 64 KiB output limit, ignored stdin and stderr, and only
`PATH=/usr/bin:/bin` and `LANG=C`. Unresolved overlap or invalid evidence
leaves the journal intact.

A successful signal or a changed worker cannot establish which
configuration served a request.
The separate route verifier allows 12 seconds for worker drain, socket
acceptance and four fresh local GETs. It checks the exact established TCP
tuple against the inspected worker before TLS and HTTP, and checks the
generation across requests. Custom TLS verifies the reviewed origin. Automatic
LAN uses only the private loopback backend. The checks cover health, one
direct Gateway rejection (projects on 1.7.2, environment on 1.8.0 and 1.10.1,
fonts on newer reviewed templates), wrong Host and a private relay denial.
For legacy templates these checks supply route evidence only.

Standalone 1.13 adds a challenge to the existing wrong-Host 421 denial.
The marker is SHA-256 of the fully wrapped production bytes before adding
the challenge directives. Candidates use that same marker. The management
record still hashes the final installed bytes. Only the reviewed local
probe address can receive an echo, subject to the existing access rules.
The private LAN backend uses the bridge peer identity for this check.

The verifier sends the marker and a fresh 128-bit nonce in
`X-Latex-Renderer-Template` only on the verified wrong-Host connection.
Nginx returns only the validated lowercase hex nonce and strips the header
in both proxy directions. The verifier accepts one response within the
same 12-second route deadline. It rejects missing, duplicate and replayed
echoes and still requires the final relay denial.

For 1.13, the injected `host.probe` checks the same journal, file pair,
reviewed inputs, TLS identity and serving generation throughout the four
requests. Only then does it return the digest of the regenerated production
file with the worker generation, route result and single-use transaction ID.
That ID stays local. Backend proof does not establish public LAN coverage.

### Historical rollback evidence

Only an exact recognized historical snapshot can use this path. Trusted
reads check the restored bytes and pin device, inode and nanosecond change
time in both the host and master's filesystem views. The adapter checks
the same journal, inputs, unit invocation, master and listener through
the signal, replacement and fresh version-specific routes.

This relies on the [Nginx master cycle](https://github.com/nginx/nginx/blob/release-1.24.0/src/os/unix/ngx_process_cycle.c)
for a stock Linux master with one worker, exclusive reload control, no
binary upgrade and no outside signals. The idle master unblocks HUP. After
the guarded HUP, the adapter must observe HUP blocked and the original and
new workers simultaneously alive on the same listener. An ordinary respawn
requires the old worker to exit first. The master's procfs read counter
must advance by at least the file size during the handoff. This corroborates
the reload but cannot identify the file by itself. The master must return
to idle and only the observed successor may serve the checks.

Missing the short overlap, unavailable procfs evidence or drift leaves
the journal pending. An absent 1.13 echo proves nothing. Handoff evidence
is single-use and stays in memory. Each online recovery waits for the
previous transition, durably binds the current worker against the exact
prior journal and restored files, then attempts one fresh guarded reload.
Stopped startup recovery sends no signal.

Recovery accepts only the exact file pairs possible at the saved phase.
It rechecks an interrupted reload, restores and verifies the previous service
if proof fails, and preserves unexpected changes and the journal for local
review. A durable commit is never rolled back by cleanup. Before startup,
recovery checks the stopped unit and restores uncommitted files without
signalling a service or opening probe sockets. A `pending-health` result
requires another recovery after start.

### Restricted runtime review before activation

The [disposable ingress rehearsal](../deploy/ci/test-hosts/transition.md#restricted-ingress-rehearsal)
is opt-in and has no production dispatch. Its permission checks cover a
custom PEM loopback fixture. A passing rehearsal still leaves automatic
updates disabled. In particular, the two historical rollback targets
predate the required guards, and registered tools alone cannot supply a
confirmed boot selector.

The compact and classic controllers use the same update-manager service.
Its strict filesystem view permits writes to the manager state and
`/run/latex-renderer`. A legacy override can also list the generation
locks. The argument-free sudo launcher asks PID 1 to start
the root helper in a separate transient service. Test the helper's actual
service properties for candidate access. Neither controller nor stopped
recovery should create the candidate directory. The authentication
oneshot has its own strict mount namespace and generation-lock override.
The online oneshot has its own restricted profile. With
`ingress_rehearsal=true`, the passive check copies that profile to
diagnose missing access. The same run must also observe the installed
timer and real completion service after restart. The default `false`
keeps the ordinary restore exercise.

The rehearsal checks both directions of cgroup v2 membership through
`/sys/fs/cgroup/system.slice/latex-renderer-ingress.service/cgroup.procs`
and the master and worker's `/proc/PID/cgroup`. These additional reads
belong to CI. They do not extend the restricted online procfs adapter.
Failures of either membership check, process or listener visibility,
exclusive creation, checked release selection or handoff verification
require investigation on the affected host. Keep all isolation settings
and the existing command inventories intact.

Review the selected release and its transitive imports, shipped units and
LAN binary manifest in the recovery and updater runtimes. Their current
command filters do not admit the ingress property queries, dedicated reload,
LAN query or candidate launch below. The updater slot also needs a reviewed
source inventory. Keep these capabilities scoped to the privileged operation.

The `host-boot auth` branch of `privileged-runtime.py` can select only
`STOPPED` through the dedicated launcher. A separate internal completion
owner selects only `ONLINE`. It has a boot timer and no public dispatch.
The privileged owner of a successful forward application update can select
only `APPLY` after the checks below. No live profile is qualified. There is
no ingress operation flag or separate updater command.
The trusted caller must choose exactly one `IngressOperation` member
(`STOPPED`, `ONLINE` or `APPLY`) from the admitted action and startup phase.
Never decode it from a command, module path, environment variable, journal
field or caller flag. The preload embeds that decision and the digest of
the compressed manifest. It rejects mixed dispatch, including the
`guarded_node` recovery filter and updater `action` or policy.

For production, use the existing checked server package at
`/usr/lib/n624-latex/server` and a pinned direct release generation.
Pass `(check_code_tree(SERVER), check_code_tree(release, release=True))`
to `snapshot_option` with `ingress=operation` and a clean `environment`.
Retain the executable, generation pins, descriptor checks, size limits and
final tree revalidation from `_run_node`. Launch a disposable Node process
with this sole preload and a fixed inert main, no caller options or other
preloads. It exits after cleanup on success or failure.

After `SNAPSHOT_LOADER` verifies both trees, only the server snapshot can
supply `deploy/scripts/ingress-preload.mjs`, `ingress-runtime-host.mjs`, `ingress-runtime.mjs`,
`ingress-runtime-checks.mjs`, `ingress-runtime-commands.mjs`, the candidate
host, planner, probe and their imports. The preload keeps the original
process primitives private, guards `execFileSync` and `spawn` and denies
other child APIs. It switches once to the release snapshot to import
`deploy/scripts/ingress-reload-entry.mjs`.
Process calls remain disabled during module evaluation. Dispatch never
returns to either ordinary filter.

The ordinary `ingress-reload-production.mjs` adapter supplies its existing
system dependencies and consults `inheritedMutationStdio` for each call.
Only that adapter imports the updater's `AsyncLocalStorage` lock context.
The dedicated entry shares the command runner, descriptor checks, reload
store, transaction and observer. It imports the installation and LAN
validators directly, without loading setup commands. Its preload binds
the protected descriptor before the release import. A different descriptor
fails even when it names the same inode. The dedicated entry checks the
restore markers, held flock, protected path and authentication status
before opening the installation store.

The preload binds the read-only checks from the trusted snapshot to the
protected handle. It supplies the same lock proof to the runtime and the
release entry. Only `self` and the bound descriptor are accepted. The
shared `mutation-lock.mjs` reader checks the regular file before reading
`fdinfo`, matches an advisory write flock from byte zero through EOF on
the same device and inode, then checks the descriptor again. The preload
pins that identity across proofs. The entry compares it with the protected
path. Lost or inaccessible evidence blocks the operation. Both checks
expire before host cleanup.

Under that lock the restricted authentication check accepts only verified
absence. It checks the root-owned directory chain before and after the
metadata lookups. An absent authentication directory is allowed under
stable, protected settings parents. An existing directory must have mode
`0700`. Any journal entry, including a committed, malformed or linked one,
or either interrupted staging entry blocks ingress. Uncertain lookups
also block it. The check never opens a journal, reads credentials or
removes files. The ordinary `authenticationChangeStatus` reader continues
to report the validated format and phase for existing callers.

**Boot ordering.** The installed host mutation override requires lock
provisioning before `latex-renderer-authentication-recovery.service`.
That oneshot runs `host-boot auth`. Both the dedicated ingress service and
the LAN front require it to succeed before they start. The front also
waits for ingress. A failure blocks startup. Recovery never starts a
dependent service or waits for one to start.

The launcher first checks protected metadata only. Clean startup can run
while deployment holds the mutation lock. Without a reload or staged write
it keeps the existing setup and authentication recovery paths, including
their own locking and legacy release checks. It checks again before
ordinary dispatch. A late reload blocks that dispatch.

Pending reload work takes the exclusive mutation lock before generation
pins. The launcher checks both journals and both staging entries again
under that lock. A competing setup transaction, either staging entry,
pending restore or uncertain evidence blocks admission. The Python owner
keeps the selected boot runtime and direct `current` release pinned. On
managed hosts it uses confirmed Node even if a newer generation is active. It
checks the recovery protocol, reuses that release snapshot, checks the
server package separately and rechecks selection before lending fd 3.
Only the dedicated stopped child runs. Its authentication veto remains
in force throughout admission. The ordinary recovery filter never receives
the loan or the dedicated commands.

**Stopped recovery.** For `recover-stopped` the trusted provider requires
root and rejects ambient lock admission. Fresh entry opens the fixed
protected handle. Before importing the release, fresh acquisition enables
only the guarded nonblocking flock for `acquireMutationLockOnHandle`.
The provider lends the exact descriptor once to `recover(true)`. Returning
the loan ends access to the store. The owner closes after revocation,
including on release import failure. Failed acquisition closes its handle
in the lock helper.

The checked host keeps the installation store private. After the restore,
lock and authentication guards, the renderer group must match the lock.
For a pending journal the host reads the protected management record
before each policy sample. Only a canonical enabled record gives an
explicit false veto. The release independently verifies both file generations,
the exact pair allowed at that phase, TLS settings and two stopped unit
observations. The host accepts only fixed read slots and uses the existing
reload store for rollback intents, guarded restoration and clearing an
unpublished intent. It preserves a committed or restored journal for
online health verification. No network or candidate adapter is supplied.

Boot requires provider protocol 2. The provider compares the installed
unit with the pinned release's checked unit bytes. It uses exclusive
staging and refuses stale temporary files. Before releasing the loan,
it rechecks the durable journal. Only an unpublished intent may be gone.
A committed or restored configuration retains its journal, including
after an interrupted rollback and retry.

CI copies the actual provider and release entry into separate snapshots.
Injected host evidence and isolated files exercise lock failures, vetoes,
conflicting journals, interrupted renames, retry and cleanup.

**Online recovery.** For `recover-online` the root provider requires the same
protected lock. During fresh acquisition only the fixed flock can run.
Under that lock the host checks restore and
authentication state and reads the protected journal with the lock group.
A setup journal or its staging file vetoes recovery. An absent reload
journal needs no installation reads or probes. Otherwise the host validates
the installed environment and LAN configuration and requires the resulting
standalone review to match the journal before selecting the TLS policy.
The same store checks the observed bytes again after release import.

The release borrows the descriptor once for `recover(false)`. Its entry
rechecks the restore markers, flock, authentication and renderer group.
The host checks management policy on each journal read and pins the installed
settings through the operation. The observer rechecks the unit invocation,
master, worker, listener, TLS inputs and allowed file pair. It receives
read-only procfs operations and interface enumeration. The checked host
supplies the sockets and HTTP client privately and accepts only the bound
review. Recovery can finish recording an already published generation or
restore the saved pair. Only a guarded rollback reload can signal the
dedicated service. Neither recovery mode can publish a candidate.

The preload binds the shipped units to the checked direct release, including
their digests, devices and inodes. The automatic LAN verifier uses that
release's manifest and architecture-specific executable. It checks the
manifest again, matches the executable's path, digest, device and inode,
then compares the running front with that file. An identical binary from
another generation fails. Synthetic CI fixtures cover both TLS modes,
unavailable procfs evidence, worker drift, interrupted signals, historical
handoff and descriptor cleanup.

**Protected boot handoff.** After a successful stopped check, the checked
host can retain a decision in `ingress-reload.json` itself. The only staging
name is `ingress-reload.json.server-setup-tmp`. Both files stay root-only
with mode `0600` in the private transaction directory. A legacy launcher
without a confirmed Node selector can still recover stopped files but
cannot issue this handoff.

The original canonical envelope and its checksum stay strict. A retained
envelope adds exactly one `continuity` object with `version` 1, `decision`
and a SHA-256 `proof`. The full envelope including its final newline must
fit the existing 192 KiB bound. The proof covers the exact canonical legacy
bytes, including phase and checksum, the decision, the checked generation
and lock evidence, and the staging file's device, inode and creation time.
Only the digest of host evidence is stored. No path, operation, descriptor,
credential or PEM data is added. File protection supplies authority. The
checksum and proof cannot authenticate a writer with root access.

The host exclusively creates the staging inode, syncs it and checks its
identity, bytes, both journals, protected pair and exclusions again before
rename. It syncs the directory and rereads the published record. An
interruption after rename can be retried by stopped recovery without
rewriting the record. An orphan staging entry blocks both owners. A copied
record, changed selection or different lock lifetime is refused, including
on stopped retry. Preserve that evidence for review. Do not automatically
replace an expired handoff on a subsequent boot.

**Post-start completion.** The internal `_complete_boot_ingress()` takes
no arguments. With no reload or staging entry it returns without locking
or loading either tree. Otherwise a separate process takes the nonblocking
exclusive mutation lock, rechecks both journals and staging paths, excludes
restore, and independently resolves and pins the direct current release
and confirmed Node. It rechecks the recovery protocol, executable digest,
selector identities and full host and release trees. The dedicated online
provider verifies the protected descriptor, authentication and restore
exclusions and reconstructs the expected record before release import.
Neither a plain legacy journal nor an ordinary online call authorizes
completion. The launcher waits for revocation before releasing its pins.

Continuity is scoped to the protected `/run/latex-renderer-mutation/mutation.lock`
on Linux tmpfs. The owner uses the open description's filesystem ID,
device, inode, size, change time and group, with a fresh whole-file
exclusive flock proof in each process. A persistent lock filesystem,
missing filesystem ID, unavailable journal creation time or changed
identity blocks the handoff. This proves continuity within the trusted
volatile lock lifetime. It cannot distinguish a privileged restoration
of all filesystem identities or prove an independent kernel boot ID.
No additional procfs paths are used.

Only `committed` with the complete new pair or `restoring` and
`rollback-reloading` with the complete original pair qualify. Online
completion cannot repair files, publish a generation or launch a candidate.
A commit requires serving proof without a signal. A rollback can record
one fresh worker baseline and issue the existing guarded ingress reload
once. Both require the selected routes, worker and applicable LAN evidence
before removal. A new rollback intent consumes the handoff. If interrupted,
it needs a fresh stopped check before a new process may continue.

**Apply.** The checked provider requires an exclusive mutation lock
and lends its verified descriptor once to `apply()`. Before release import
it requires both the setup and ingress journals and their staging files
to be absent. It also refuses leftover staging files for the configuration
and management record. Fresh writes use exclusive creation without removing
a prior writer's temporary file. Recovery retains its own staging rules.

Under that lock the provider pins the installed settings, standalone review
and exact managed file pair. Missing consent, opt-out or edited bytes block
apply. A private account lookup checks the group against the lock and binds
the service UID. The observer verifies the installed unit against the selected
release and checks the live account, TLS inputs, master, worker and listener.
An already current installation needs no candidate, journal write or reload.

Only apply imports `ingress-runtime-apply.mjs` and the checked candidate
probe. The host accepts one candidate check for the prepared review and
journal. It repeats the lock, restore, authentication and management checks
on transaction journal reads. The transaction samples the original generation
again after candidate cleanup and inside the rename guard. Automatic LAN
also requires the selected front before publication and during serving
verification. The host allows the forward reload only after candidate
success, guarded configuration replacement and durable `reloading` intent.
Rollback requires its own `rollback-reloading` intent and the observer's
historical handoff proof before clearing. Each phase permits one dedicated
reload. Failure to establish a safe file pair or generation leaves the
journal for recovery. CI exercises both TLS modes with synthetic candidate
children and sockets, including cancellation, port substitution, lost lock
evidence, changed service identity and a failed forward challenge.

**Online verification imports.** For online recovery and apply, the preload
loads `ingress-serving-routes.mjs` and `ingress-transport.mjs` from the
checked host before switching to the release. The transport shares the
interface, TLS name, CA policy and bounded response checks with the setup
adapter. The setup CLI and its in-memory certificate test stay outside
this import graph. Serving and candidate probes share
`ingress-route-evidence.mjs` and the Gateway marker implementation in
`packages/shared/src/standalone-probe.mjs`. Serving verification needs
neither a compiled Gateway module nor the candidate probe.

Only the automatic LAN binding adds `ingress-lan-bridge.mjs`. It loads
the LAN configuration validator directly and retains the startup digest,
service, executable and accepted-socket checks. The preload passes the
frozen checks as the fourth argument to the trusted provider's
`compose(factory, run, runtime, verification)`. They require the bound TLS
mode, held-lock proof and idle authentication check. Revocation prevents
further calls. Stopped recovery receives no verifier and works without
these modules. CI uses synthetic connections, TLS results, worker and LAN
evidence. It rejects missing host imports, release substitutes, compiled
`.js` imports and denied builtins.

**Checked APT payload.** Under `/usr/lib/n624-latex/server`, the package
ships the preload and providers in `deploy/scripts`, the LAN readers in
`deploy/lan-https/{binary,configuration}.mjs` and the Gateway marker in
`packages/shared/src/standalone-probe.mjs`. They share the existing lock,
installation and setup-core modules. `deploy/apt/server-files.mjs` lists the
host imports checked against source bytes. Directories and the Python guard
are root-owned `0755`. Modules are root-owned regular files with mode `0644`.
CI compares the static and lazy imports from both host roots with that list
and exercises the packaged guard and all three operations against a separate
release with synthetic host evidence. The installation transaction's lazy
hostname return verifier stays in the full release. Ingress checks only for
the presence of a setup journal or staging file.

**Compatibility and activation.** Earlier APT packages can lack these host
modules. An independently installed guard can also predate the handoff.
Require a compatible guard, host package and pinned release through cleanup.
The release must provide its own entry and imports, shipped units and, for
automatic LAN, its manifest and matching executable. Missing or changed
inputs must stop the operation. Never fill gaps from the other tree, an
updater slot or the legacy bootstrap. A clean boot does not require the
dedicated package or release entry.

The existing `ProtectSystem=strict` write allowance for `/run/latex-renderer`
does not cover the sibling candidate directory described below. Apply remains
blocked in that sandbox. Cross-user procfs visibility still needs verification
in the intended caller. The package changes no sandbox settings.
Keep the checked `.mjs` restriction and `node:async_hooks` denial in place.
The process guard assumes reviewed code in both snapshots. It does not
sandbox arbitrary JavaScript or restrict filesystem access.

**Inherited admission.** Inside the trusted Python owner's existing mutation
and generation scopes, `_run_nested_ingress(pins, operation, release)` takes
the protected descriptor from the owner's admission tuple. The owner must
choose one approved operation and a checked direct release. The helper
verifies a read-only descriptor for the protected file and an exclusive
whole-file flock. It pins the release and Node generation and waits for the
disposable child through revocation and cleanup. Only the child maps a
duplicate of the locked open file description to fd 3. Other admission,
generation and activation descriptors stay out of the Node process.

The checked preload binds the operation, owner and child PIDs, device,
inode, group and change time. The provider compares the loan with a separate
protected path check before release import. It rechecks identity and Linux
flock evidence on use. Node must have set close-on-exec on fd 3 before
any command. No helper or candidate receives the loan. Missing, stale,
substituted, unlocked or shared descriptors and operation changes fail
closed. The inherited path never attempts fresh acquisition. Cleanup closes
only the child's duplicate and never unlocks the shared description.

CI exercises all three operations with a real isolated flock and injected
host evidence. A competing reader must remain excluded after success,
cancellation and failure. The updater's `AsyncLocalStorage` scope cannot
cross a process boundary. The application update uses this handoff while
the trusted launcher still owns admission. No argv or environment field selects
the operation or supplies a descriptor.

`runIngressRuntime` binds the policy before calling the injected loader.
It calls only `recover(true)` for `recover-stopped`, `recover(false)` for
`recover-online` or `apply()` for `apply`, then revokes the adapter on
success or failure. The trusted host supplies the original primitives,
the protected handle and the inherited lock decision. Keep the handle open
and private. For fresh acquisition, pass that same handle to
`acquireMutationLockOnHandle` and route its original spawn through the
adapter. An inherited lock skips flock. Both paths require
`heldMutationIdentity` evidence before synchronous execution. Keep the
existing restore and journal guards under that lock.

Route the original calls through the adapter before Node normalizes options.
It rebuilds argv, environment, cwd, stdio, timeouts and output limits.
The direct group lookup's ten-second timeout is capped at five seconds.
Stopped recovery uses the existing reload store for the three protected
files. It has no file-writing command, live probe, reload or candidate.
Bind `automatic` from verified installation evidence for online operations.
Only apply takes the verified service UID/GID and selects one integer
port from 49152 through 65535 for both the planner and command policy.
The trusted host supplies the verified review, filesystem, signal source,
`checkRuntimeParent` and `probeIngressCandidate` through the private
selection result under the lock.
Use the resulting `checkIngressCandidate` as the transaction's candidate
check. It accepts one request during apply for that exact review. A commit
requires a completed check. Raw candidate spawn is denied in all modes.

`withIngressCandidate` creates the directory exclusively and rechecks the
staged entries before each launch. A collision ends the attempt. Only the
private launcher can run the two checked commands. It reconstructs the
options from the bound account and port. The probe requires one matching
listener and a matching socket descriptor on the live child. Inaccessible
or ambiguous procfs evidence fails the check.

Revocation aborts outstanding work and waits for shutdown before returning.
The host keeps each child handle private, checks it again before each
signal and never reads a PID from `nginx.pid`. It waits up to one second
after `SIGTERM` and another after `SIGKILL` for the exit event. If exit
cannot be confirmed it fails and preserves the directory for local review.
Cleanup checks inode and file type and never recursively removes contents.

- **Lock and accounts.** Open `/run/latex-renderer-mutation/mutation.lock`
  read-only. For acquisition use `/usr/bin/flock --exclusive --nonblock --conflict-exit-code 75 3`
  with the protected handle on fd 3. Inspect `/proc/self/fd/N` and
  `/proc/self/fdinfo/N` for the held descriptor. Check `pending.json` and
  `resume.json` under `/var/lib/latex-renderer-restore`. Account commands are
  `/usr/bin/getent group latex-renderer` and, online, `/usr/bin/id -u latex-renderer`.
- **Protected files.** Under `/etc/latex-renderer`, check ancestors and read
  `renderer.env`, `lan-https-client.json`, custom `secrets/https-cert.pem`
  and `secrets/https-key.pem`. Check only metadata for
  `authentication-transaction/journal.json`,
  `authentication-transaction/.journal.tmp` and `.authentication-env.tmp`.
  Check for `installation-transaction/journal.json` and its staging entry.
  Limit writes to `ingress-nginx.conf`, `ingress-management.json`,
  `installation-transaction/ingress-reload.json` and their exact
  `.server-setup-tmp` siblings. Atomic replacement requires exclusive creation,
  ownership and mode setting on staged files, rename, unlink and file and
  directory sync. Compare installed units in `/etc/systemd/system` with
  their shipped copies.
- **Dedicated unit.** Query systemd over the system bus with
  `/usr/bin/busctl --system --json=short get-property org.freedesktop.systemd1 /org/freedesktop/systemd1/unit/latex_2drenderer_2dingress_2eservice org.freedesktop.systemd1.INTERFACE PROPERTY`.
  For `Unit` allow `Id`, `LoadState`, `ActiveState`, `SubState`, `FragmentPath`,
  `DropInPaths`, `Transient`, `NeedDaemonReload` and, online, `InvocationID`.
  For `Service` allow `User`, `Group`, `MainPID`, `ControlPID`, `ExecStartPreEx`,
  `ExecStartEx` and `ExecReloadEx`. These read-only checks, lock, group and
  protected files suffice for stopped recovery.
- **Online operations.** The sole service mutation is
  `/usr/bin/systemctl reload latex-renderer-ingress.service`.
  Automatic LAN additionally reads
  `/usr/bin/systemctl show --all latex-renderer-lan-https.service --property=Id,FragmentPath,LoadState,ActiveState,SubState,NeedDaemonReload,Transient,DropInPaths,ControlPID,User,Group,MainPID,InvocationID`.
  Verify `deploy/lan-https/binaries.json` and the matching
  `bin/lan-https-linux-{amd64,arm64}` file.
- **Process and network evidence.** Read `/proc/net/tcp{,6}`, per-process
  `stat`, `status`, `cmdline`, `exe` and `fd` links, the master's
  `task/PID/children`, `io` and `root/etc/latex-renderer/ingress-nginx.conf`
  metadata. The bridge also pins its proc directory through `/proc/self/fd`,
  checks the filesystem type and reads marker `fdinfo`. Review cross-user
  procfs visibility. Permit interface enumeration, CA trust reads and local
  TCP connections to the reviewed HTTPS endpoint (loopback for wildcard
  binds), the automatic backend at `127.0.0.1:3180` and the private candidate.
  No external certificate request is required.
- **Apply only.** For the single selected high port let `D` denote
  `/run/latex-renderer-ingress-candidate-<port>`. Review exclusive creation,
  ownership, modes and cleanup of this directory, `nginx.conf`, `nginx.pid`
  and the five temporary directories `client`, `proxy`, `fastcgi`, `uwsgi`,
  `scgi`. The existing writable `/run/latex-renderer` does not cover this
  sibling. Spawn as the verified service UID/GID with cwd `D` and ignored
  stdio. The two allowed forms use
  `/usr/bin/setpriv --no-new-privs --pdeathsig KILL -- /usr/sbin/nginx [-t] -p D/ -e stderr -c D/nginx.conf -g 'daemon off; master_process off;'`
  with `-t` only for syntax checking. The child reads `/etc/nginx/mime.types`
  and applicable TLS files, binds loopback and reaches
  `/run/latex-renderer-status/status.sock` and the Gateway at `127.0.0.1:3105`.
  Require exclusive creation of `D`. Signal (`SIGTERM`, `SIGKILL`) and reap
  only this apply's own children. Clean up only entries this apply created
  after rechecking their identities. Recovery never launches a candidate.

Keep PEM material out of output, errors and journals. If the existing
namespaces, capabilities or procfs `hidepid` settings prevent verification,
block activation and report the missing access. Do not relax these controls.

**Setup and policy changes.** Under the exclusive host mutation lock, setup
checks `journal.json`, `ingress-reload.json` and each file's
`.server-setup-tmp` entry in `/etc/latex-renderer/installation-transaction`.
This covers application preparation, initial and existing setup, ingress
reconfiguration and repair, adoption, opt-out and re-enabling management.
The first host bootstrap uses its existing provisioning lock until the
application accounts and shared lock are available. Each later step that
owns the shared lock checks again after acquiring it.

Either staging entry, pending reload work, an unsafe path or uncertain
metadata blocks setup. Only setup recovery and the existing pending initial
credential retry may continue an installation transaction. Setup never
opens the reload journal. The reload store likewise refuses a setup journal
or its staging entry without parsing it. Preserve conflicting entries on
both sides for local review. Retrying setup cannot resolve that conflict.

**Standalone HTTP reconciliation and restore.** Both require all four
entries to be absent under the same exclusive lock. They check protected
directory and entry metadata without opening either transaction. Standalone
HTTP reconciliation checks on admission and after probing services, before
pausing refresh timers. Setup continues to run its own HTTP steps within
its transaction.

Restore preview and apply check before creating scratch space. Apply repeats
preflight after preview and checks again after collecting active units.
An interrupted restore can resume from its own records without repeating
backup preflight. If either transaction conflicts or absence is uncertain,
restore recovery leaves its records and scratch space in place for review.

**Confirmed Node generation.** The APT package path watcher and daily
retry run `runtime-refresh` through the checked launcher. The selected
release's refresh script verifies the exclusive flock against the protected
mutation inode and uses the setup store's metadata checks. Either journal,
either staging entry or uncertain absence defers normal refresh, including
repair of an earlier trial. It rechecks admission for collection, staging,
launcher and selector changes, service restarts and result publication.
Losing admission before confirmation leaves the trial for recovery.
Neither transaction is opened or cleared.

The boot prerequisite runs `runtime-refresh --recover` after lock
provisioning and before authentication recovery. Matching selectors need
no work. Even with a pending setup or reload it can restore only `active`
to the existing `confirmed` target. It holds both the mutation lock and
Worker admission lock, rechecks the selectors and launchers, and matches
the confirmed executable to the running checked Node inode. It leaves
`confirmed`, the generation and any pending handoff intact. It does not
start services, probe the database, collect generations or wait for
recovery. It writes a rollback result only with idle journals.

The refresh sandbox already permits metadata reads under `/etc`, a
read-only lock open and self procfs checks. No extra write access is
needed. A host package upgrade alone cannot add this guard to a previously
selected release. Verify the selected and rollback releases include the
guard before relying on it for automatic completion.

**Boot scheduling.** The handoff survives process exit. File identity checks
do not keep a generation installed. Retention must preserve the exact
release, confirmed runtime, selectors, checked host package and rollback
assets across the gap between owners. Prevent replacement and collection
while a decision or interrupted write is pending. Each owner holds its own
pins only through child cleanup. The existing `host-boot finish` belongs
to setup and authentication.

Host runtime recovery precedes authentication recovery. The API, internal
API and standalone Gateway sockets require authentication recovery and
start after it with `DefaultDependencies=no`. Ingress also requires that
oneshot. The conditional LAN front follows ingress. Waiting for a probe
from authentication recovery would therefore block its own prerequisites.

The server release ships `latex-renderer-ingress-completion.timer` and
its matching service. Forward host preparation installs a static link in
`timers.target.wants`. It never starts the timer. Both units refuse manual
starts. Conflicting local files
require review. Rollback leaves these units alone. The timer fires once
15 seconds after boot, or immediately if that time has passed. Only its
oneshot waits for `multi-user.target` and authentication recovery. Neither
unit requires a listener or starts LAN. No boot target, socket, listener,
update or recovery job waits for the oneshot. This also keeps a guarded
rollback reload out of its own startup dependency chain.

PID 1 executes exactly
`/usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py ingress-post-start`.
The guard requires root, parent PID 1, that original argument vector and
the dedicated system service's cgroup v2 path in `/proc/self/cgroup`.
There is no ingress operation argument. A clean check needs no mutation
lock or package. Pending work requires both installed unit files to match
the selected release under admission. The service keeps strict filesystem
protection, a private temporary directory, protected homes and no new
privileges. The only writable exception is the existing private transaction
directory. The stopped owner must already have created the generation
locks. No candidate directory, launcher or unit write is permitted.

Only initial mutation contention is retried, at most five one-second waits
outside admission. After the unit and installation checks, an empty Nginx
child list can wait up to two seconds within the first sample budget.
Missing visibility or failed trust checks abort verification. Route and
worker proofs remain mandatory. The service has a two-minute start timeout
and no restart policy. Never retry a signal from the scheduler.

Exit 75 reports busy or deferred work. Exit 78 reports an expired or
changed continuity proof. Other conflicts, drift or failed verification
require review of the pending transaction. Diagnostics omit child output
and file contents. Leave the evidence in place, including any interrupted
rollback intent. A later boot must not renew an expired decision.

The disposable guest starts PID 1 at `multi-user.target`. Its timer runs
relative to manager startup and may queue completion before the target
is active. Require the service to start after both events. In the
[first custom PEM cell](../deploy/ci/test-hosts/transition.md#first-custom-pem-cell),
a committed fixture without a handoff enters boot recovery. The installed
stopped owner must retain it for the timer on that boot. Require successful
completion and removal of the journal with the managed pair unchanged.
The separate expiry check on every guest requires exit 78.
The independent journal check must observe the store's continuity refusal
and the diagnostic owner must raise the specific expiry exception.
Generic failures cannot establish expiry. The preserved journal, file
pair and changed volatile lock distinguish this case from unrelated drift.

**Remaining activation evidence.** The scheduled refusal alone cannot
establish readiness or successful reload ordering.
The online owner must see the host interfaces, listeners, system bus and
cross-user procfs entries including worker descriptors, executable links,
master I/O and the configuration through the master's root. A restricted
procfs view or a private network can prevent that proof. Verify the intended
unit on a disposable host before activation. Do not relax isolation to
make a probe pass.

### Application update admission and recovery

The existing root helper owns the host mutation lock and helper lock in
that order. The controller's strict sandbox cannot create the candidate
directory. The controller, installer, bootstrap, direct deployment,
application rollback and updater activation receive no ingress privileges.
Both installation journals and their staging entries still block a switch,
including retained or expired boot evidence. The updater never clears or
renews that evidence.

`_update_helper` checks the dedicated configuration and record under
admission. The early checks can only veto. A missing record gives
`management-unconfirmed`. Use the existing policy preview and adopt once
only if setup reports `confirmation-required`. A matching enabled record
persists through later updates. Opt-out gives `disabled`, changed bytes
give `configuration-changed` and an independent proxy needs no action.
The checked provider still validates the exact template, ownership,
settings, dedicated unit, credentials and serving generation on every apply.

`_ingress_update_profile` currently refuses every live case. A missing
confirmed runtime, unsuitable sandbox or missing installed evidence gives
`runtime-unconfirmed`, `unsupported-sandbox` or `host-unproven`. Refused
hosts keep the ordinary helper execution path. Neither the rehearsal flag
nor a successful fixture can grant permission. Qualification requires a
separate review of the actual installed caller, both TLS modes, working
rollback generations, candidate ownership and cleanup, reload, serving
proof and interrupted recovery.

The first disposable custom PEM check runs the installed private candidate
after the historical application transition. Its managed pair is already
current. The nested apply is a no-op and the separate probe cannot publish.
The boot-only selectors and seeded commit exercise recovery only. Neither
can qualify the helper. Keep the existing command filters and service
permissions unchanged while awaiting compatible releases and hosted results.

For a qualified profile the owner preserves the existing bounded helper
request on stdin through a private socket pair. Only protocol 2
`apply-locked` with the expected current release can enter supervision.
The owner pins that rollback release and the running updater slot before
launching the unchanged helper. It waits through backup, deployment,
application smoke checks, retention and cutover scheduling. A failed or
interrupted helper never starts a candidate. Its exit goes to the existing
controller recovery path.

After success, while activation still waits for admission, the owner
checks the selected release, verified retention order, rollback guards,
installed package and completion units. The nominated updater can differ
from the running one. Its envelope must match the selected release and
both slots must carry compatible guards. Pending activation, an unknown
rollback reader or a changed file pair prevents publication. In particular
`rollback-incompatible` leaves the previous configuration in place.
The owner lends the mutation descriptor only to the checked apply child.
The existing transaction runs the candidate before changing the pair,
verifies the serving route and handles guarded rollback.

For bootstrap v1, each slot ID must match the SHA-256 of exactly one
checked release envelope. The guard verifies the slot inventory, version
and full commit against that release before reading `host-tools.mjs` as
data. It checks both Python sources against their originals and requires
the exact bytes and order from [the packager](../deploy/package-updater.mjs).
An independent slot without matching release evidence blocks publication.

The [disposable pair rehearsal](../deploy/ci/test-hosts/https-pair.md)
reports `guard=compatible` only when the same installed guard accepts
both the running and nominated slots with checked file identities.
Digest-only evidence or a damaged bundle gives `updater-incompatible`.
Historical predecessors must still give `rollback-incompatible`.
Both control inventories come from one archive. This check cannot prove
an update between commits, qualify a host or authorize HTTPS publication.

Application rollback remains unproven until a compatible release pair is
available. Both validation builds prohibit it. First verify restoration
from an encrypted backup and recovery of the HTTPS configuration separately
on amd64 and arm64. Require the installed verifier and launcher unchanged.
Keep automatic Apply disabled pending those checks, the activation journal
guards and a review of the results.

The update log reports a fixed `ingress-update=` result. `verified` includes a checked
current pair. `verification-failed` requires review and `recovery-required`
leaves the journal or staging evidence in place. These results cannot
turn a completed application deployment into a request for automatic code
rollback. Retain both release generations and their recovery points until
the decision is resolved. The update log is historical and cannot supply
current [Admin status](#admin-status-and-recovery).

## Admin status and recovery

With `admin:system:read`, Admin Web and `n624-latex admin system status --json`
read `GET /admin/api/v1/system/status`. On standalone hosts only, a null
`reverseProxyWarning` means the moved routes passed the direct Gateway checks.
A forwarding warning takes precedence over an inconclusive probe.
These results can be cached for 15 seconds. They establish neither ownership
nor consent. Cloudflare skips the probe and omits `httpsManagement`.

Admin requests a fresh observation from the update helper. Matching
installations can show policy, the reason updates are blocked and whether
local review is pending. A busy server, an older helper or a failed check
returns `unavailable`. Independent proxies remain under operator control.
Older servers can omit the object. Use `--format text`
for local guidance. An unavailable result gives no assurance about pending
work. Keep protected records, paths and error text on the host.

1. Run `sudo n624-latex server config ingress-policy status --format text`
   locally and [interpret the policy](#control-automatic-https-configuration-updates).
   Leave independent proxies under operator control.
2. After interrupted setup, run `sudo n624-latex server config status`.
   Use `sudo n624-latex server config recover` only for pending setup work.
   Initial setup waiting for credentials requires the original inputs.
3. For pending reload work, conflicts or uncertain records, stop and preserve
   the files for local review. Setup recovery cannot clear reload journals.
   The stopped and online reload routines are internal. There is no supported
   Admin or public CLI command to run them.

### Read-only status contract

The producer in `deploy/scripts/ingress-status.mjs` uses
`ingressInstallationEvidence` and the setup classifier. It compares two
observations including the active invocation, PID and exact file pair.
The helper's internal `_ingress_status_qualification` shares the update
decision with `_update_helper`. It can supply only a refusal. No status
result enables an update or authorizes a repair.

| Policy | Eligibility | Recovery |
| --- | --- | --- |
| `managed` | `host-unproven`, `runtime-unconfirmed` or `unsupported-sandbox` | `none` |
| `confirmation-required` | `management-unconfirmed` | `none` |
| `disabled` | `disabled` | `none` |
| `unmanaged` with a verified record and changed bytes | `configuration-changed` | `none` |
| `unavailable` | `unavailable` | `setup-pending`, `reload-pending` or `unavailable` |

The installation store checks the protected directory chain and both
journals and their staging entries before and after observation. A single
protected journal indicates pending review only. Its contents, phase and
continuity remain private and unverified by status. This includes retained
boot evidence. `none` means verified absence of those four entries only.
Staging, conflict, unsafe metadata, unsupported evidence or a changed
observation invalidates the whole report.

The configuration generation is SHA-256 of the canonical standalone ingress
review, the same input as setup's `inputSha256`. Admin derives it from its
loaded environment before and after the request. The helper derives it
independently from the protected settings. A change may require restarting
Admin before these match. The helper separately checks the mutation lock,
release selection, runtime selectors, package, settings, file identities
and journals around the observation. Pending restore, authentication or
bootstrap work prevents a report. No prior sample is reused.

The canonical version 1 JSON reply contains only `version`, `nonce`,
`generation`, `checkedAt` (Unix milliseconds) and `status` (the three
enumerations above). The controller and Admin bound receipt to 512 bytes,
reject noncanonical encodings and check the nonce and request interval.
Admin checks the generation, limits the whole read to one second and
exposes only the three states. The nonce and digest bind the observation
to this request. Authentication still relies on the protected socket,
service identities and existing bearer credential.

Upgrade the Admin readers before enabling a producer. Earlier System pages
that recognize this object accept only the three `unavailable` values.
The current readers also accept an omitted object from older servers.

### Production permission decision

The shipped [Admin API unit](../deploy/systemd/latex-renderer-admin-api.service)
runs as `latex-renderer` with `NoNewPrivileges=true`. It can see the
group-readable Nginx configuration. The management record is root-only
`0600` and the transaction directory is root-only `0700`. The public
passive health responder uses the same unprivileged account. Its socket
is mode `0666`. HTTP service snapshots supply neither consent nor recovery.

The [update controller](../deploy/systemd/latex-renderer-update-manager.service)
drops to `latex-renderer-update`. Its authenticated socket serves update
state. Its fixed sudo launcher starts a separate transient root helper only
for admitted operations. A completed operation cannot attest to later setup,
opt-out, manual edits or a reboot. The root authentication oneshot runs
before ingress. The [completion timer](../deploy/systemd/latex-renderer-ingress-completion.timer)
runs once per boot and the completion service can write only in the private
transaction directory. Neither owner provides an ongoing status feed.

The root Image Manager's [state handler](../deploy/scripts/image-manager.mjs)
serves TeX state. Its setup journal veto runs during offline initial
preparation. Its loopback bearer credential authenticates the caller and
does not prove the updater's execution context. The backup control socket
accepts only [backup operations](../deploy/scripts/backup-control.mjs).
Neither manager state scope nor backup authority grants ingress inspection.

**Approved authority change (#555).** The holder of the existing update
socket credential can request one additional observation. Admin uses
`GET /v1/ingress-status?nonce=<32 lowercase hex digits>` with a new random
128-bit value, no body and no other parameters. The controller admits one
request at a time, at most once per ten seconds per controller process,
with a 900 ms deadline. It skips active work and pending activation.
It compares the installed guard with its verified slot bundle (`host-tools.mjs`) before using the
unchanged argument-free sudo launcher. The only new stdin form is
`{"verb":"ingress-status","nonce":"<same value>"}` followed by one LF.
An older dispatcher rejects this unknown verb. Failure has no retry or
fallback to an update action.

The existing transient update helper handles the request before ordinary
lock maintenance. It has 750 ms, samples the existing mutation lock
and any existing helper lock nonblockingly, then releases both before the slower inspection. It never
creates a lock, pins a generation, writes a journal or controls a service.
The sealed server package must match the installed Python guard. Its
packaged Node runtime runs the checked observer against the selected
release's unit template. Only the existing group lookup and dedicated
ingress systemd property reads are admitted, each limited to 100 ms.
The separate package inventory keeps these modules out of ordinary
recovery and the updater slot. Admin rights, groups, file access, unit
sandboxes, sudo rules, workflow permissions and update command filters
stay unchanged. This grants no new action to public health, MCP, backup
or Image Manager clients. Automatic application remains off on all
unproven profiles.

## Application updates and older Nginx routes

Application updates leave the dedicated Nginx configuration in place. When
older rules still route font, environment, PDF comparison, or one-off Source download
requests through the Renderer, it forwards them to the Gateway with a
per-client limit of 120 requests per minute and a burst of 20.

Admin status reports **reverse proxy configuration is outdated** while the
configured HTTPS origin uses this forwarding path. Re-run
`sudo n624-latex server setup --web --ingress` and apply the reviewed ingress
settings, or merge the [current Standalone reverse proxy routes](../DEPLOYMENT.md#refresh-older-standalone-reverse-proxy-routes)
if you own the proxy configuration.

## Diagnose or generate configuration for a separately managed Nginx

Use Node 24+ and verified release source. These are root-only host commands;
the Core APIs used by CUI/Web consumers need neither root nor a host file read.
The environment input must be `root:latex-renderer` mode `0640`, regular,
single-link, no symlink, and at most 128KiB.

```sh
node deploy/scripts/server-ingress.mjs --review /etc/latex-renderer/renderer.env
node deploy/scripts/server-ingress.mjs --check /etc/latex-renderer/renderer.env
node deploy/scripts/server-ingress.mjs --nginx /etc/latex-renderer/renderer.env
```

`--review` emits the complete **non-secret format-3 review** (authentication
review plus ingress), certifying no files or service readiness. `--check` adds
custom TLS checks and assigned-interface checks, but labels the result
`preflight-only`. `--nginx` performs those checks and prints the http-context
configuration to stdout. It does **not** install the file, replace an existing
server, bind sockets, reload Nginx or rewrite the ENV. The legacy format-1 and
auth-only format-2 imports reject new ingress keys instead of silently losing
exposure settings. The format-3 environment map is still only selected non-secret
settings, not a replacement for a full EnvironmentFile.

For operator apply, keep the previous config recoverable, inspect the generated
output, include it **once** in the chosen Nginx http context, and run `nginx -t`
before any reload. Do not retain a competing old wildcard/HTTP vhost for the
same origin; review the complete listener set, not just this generated file.
Check for another service using the port and check OS/firewall exposure.
The config requires `ngx_http_realip_module`. No HTTP redirect listener is
generated. Client-IP ACLs, rate keys and upstream identity use the original
socket peer (`$realip_remote_addr`) even if an enclosing http context rewrites
`$remote_addr`. Forwarded/Cloudflare authentication headers from clients are
cleared; this renderer is for **direct standalone ingress**, not a trusted
forward-proxy/Cloudflare chained deployment.

After explicit operator apply/start:

```sh
node deploy/scripts/server-ingress.mjs --health /etc/latex-renderer/renderer.env
```

This GETs the exact configured HTTPS origin's `/api/v1/health`, using normal
system/client CA trust and explicit certificate verification (even if the caller
disabled it globally), a 5-second total deadline and 16KiB response bound.
Require HTTP 200 and `status: "ok"`; redirects, HTTP fallback, wrong hosts,
untrusted certificates and unavailable upstreams fail. Success proves only
that host's HTTPS health path. Also test from an intended client and a denied
network, confirm all application listeners remain loopback, and run existing
PDF/PNG/SVG/auth/Source acceptance before declaring setup complete. A failed
health check does not automatically revert or alter any configuration.

The existing privileged deployment preflight now checks custom TLS material and
the selected assigned interface
before proceeding; `--profile-plan` remains profile-only. Authentication cutover
also checks the existing custom TLS material/interface before changing methods. Their
authentication plan JSON and existing rollback semantics are unchanged. This
does not apply ingress live or provide an ingress transaction/recovery wizard.

## Tests and remaining scope

Normal tests generate small temporary EC certificates, enforce metadata on
actual file descriptors, and run isolated **non-root Nginx** on random loopback
ports. They validate every existing location/upstream mapping, actual trusted
TLS, forwarded-port preservation, forged-header handling, wrong Host rejection,
port conflicts, unavailable upstreams and LAN ACL denial even with inherited
real-IP rewriting. All temporary configuration, keys and Nginx processes are
removed. No production files/services are touched.

CI installs `nginx-light` in disposable hosted test runners and fails if actual
Nginx is unavailable. Locally the Nginx integration case is explicitly skipped
when no binary exists; the remaining Core/TLS tests still run. Install Nginx
separately if you intend to certify the full local integration suite.

```sh
pnpm exec vitest run tests/server-ingress-review.test.ts \
  tests/server-ingress-tls.test.ts tests/server-ingress-host.test.ts \
  tests/server-ingress-nginx.test.ts --maxWorkers 1
```

No live/root deployment, actual LAN NIC binding, external CA/IdP/Cloudflare,
firewall, certificate renewal or Internet exposure is certified by these fixtures.
Keep issue #52 open until the complete CUI/Web setup, explicit interface selection,
transactional apply/recovery and all relevant live readiness checks are finished.

Reference semantics: [Node 24 X509](https://nodejs.org/docs/latest-v24.x/api/crypto.html#class-x509certificate),
[Nginx geo](https://nginx.org/en/docs/http/ngx_http_geo_module.html) and
[original client address](https://nginx.org/en/docs/http/ngx_http_realip_module.html#var_realip_remote_addr).

## Automatic LAN certificates

See [Akebi LAN HTTPS](akebi-lan-https.md) for shared and self-hosted authorities, local ACME, optional Keyless, DNS delegation, certificate renewal and recovery. Automatic TLS is available only with an explicit LAN policy and private interface; existing custom TLS and Cloudflare profiles retain their existing configuration.
