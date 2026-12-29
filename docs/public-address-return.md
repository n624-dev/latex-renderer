# Public address return

This is an internal transaction contract. Production dispatch stays disabled
until the owner evidence path and local confirmation are connected and the
disposable release checks pass in both directions. The authentication return
CLI remains separate.

`deploy/scripts/public-address-return.mjs` only plans a hostname change on
standalone custom HTTPS. It imports private setup snapshots through
`importServerSetupReview`. One canonical record contains the version, ingress
transaction ID, prior HTTPS origin and a digest binding both deployments to
that generation, machine, database and storage paths, and proxy trust.
Authentication policy, Admin API publication, scope, listener, port and ordered
LAN networks must stay the same. Only the origin goes into the ingress patch.
Rebuild it against today's settings with `preserveOmittedIdle: true`.

Pass the first `reviewSha256` back on recheck. It covers the exact record and
both validated reviews. Only the protected store can establish which
generation is current. The digest cannot authorize a change or verify live
credentials. Keep the [sign-in return](authentication-cutover.md) record
separate. Returning to an old origin may let its address check match again.
Every sign-in return still requires its own fresh review. Keep lockdown and
all account, session, key and grant revocations intact.

## Isolated storage

`deploy/scripts/public-address-return-store.mjs` reserves
`/etc/latex-renderer/installation-transaction/public-address-return.json`.
The installation adapter checks trusted ancestors and the private 0700
directory. The file must be a single-link regular file owned by root:root,
mode 0600, at most 1 KiB. Only a missing file in a verified directory counts
as absence. The slot is separate from `journal.json`, ingress reload, sign-in
return and every installation snapshot. Recovery can finish an existing
intent. Live setup and the CLI still have no path to create one.

Under the shared mutation lock, use `read` with the machine ID and current
environment. Validate the result with the planner at review. For a new change,
pass the exact `recordSha256` or explicit `null` to `preparePublication`. For a
return, pass the approved `reviewSha256` to `prepareConsumption`. Both prepare
operations are read-only. Supply the new ingress transaction ID as
`generation`, the machine ID and both environment snapshots separately.
Keep only the prior hash or absence, replacement bytes or deletion, consumed
generation if applicable and transition digest as intent. The digest detects
inconsistency. The protected journal must supply authority.

`complete` reconstructs the intent from the transaction, including the
consumed record from the reversed deployments and its original generation
even after unlink. It accepts only the expected prior state or exact result.
It rechecks staging and the destination before rename or unlink, syncs the
directory even on an already completed retry and verifies the result. A
conflict stops completion. Keep the committed journal for local recovery.
There is no generic discard operation for a stale or incompatible record.

## Before connecting setup

- Under the shared mutation lock, require idle setup and no ingress reload.
  Recheck the release, machine, database identity, owner readiness, live
  credentials, overrides, exact slot snapshots and destination at approval
  and before publication. Verify recovery ordering, services, interface,
  sockets, DNS and control of the old name. Check enabled OIDC providers and
  callback registration. Discovery alone cannot prove a login will work.
- Require verified managed ingress. Use `serverSetupEnvironmentFile` and
  `installationIngressFiles` with today's files. Respect opt-outs and stop on
  manual changes. Check the installed or separately supplied certificate and
  key, SAN, dates, chain, trust and staged Nginx. Require a working rollback
  through `preflightIngressRecovery`. Its same-endpoint forward repair cannot
  authorize a return. On missing evidence or an unavailable DNS, certificate
  or identity provider, stop before mutation and retain the local recovery
  record. External availability and successful login cannot be guaranteed.
- Exclude legacy ingress, Cloudflare, external proxies and automatic LAN HTTPS.
  Automatic LAN would also need the derived origin, exact networks, authority,
  issuer, terms, fallback, invitation availability, renewal, bridge and backend
  verified independently. Never retain an invitation or key in this record.

## Committed ingress recovery

Once ingress reaches `committed`, recovery keeps that phase until cleanup.
Foreground retries verify the owner and exact installed snapshot before and
after stopping consumers. They restart consumers, check activity before and
after health checks and verify the snapshot again. Boot relies on the health
checks recorded by the original commit because consumers depend on the boot
guard. Both paths retry persistent activation and timer restoration, then
recheck the owner and files before clearing the journal. A failed retry leaves
the commit in place. Neither path republishes files or rolls back edits.

For a journal with `publicAddressReturn`, the full ingress host must prove
that the operation holds the exclusive mutation lock on the protected inode.
The store must cover the complete standalone snapshot. Recovery checks the
record before pausing timers or changing services. A committed transaction
admits the exact prior state or its exact result. A conflicting generation,
an unsupported adapter or missing proof stops recovery for local review.

`finish` and both committed retries use `finalizeCommit`. After persistent
activation and timer restoration, `installationReturnRecovery` checks the
lock, owner, exact installed files and exact committed journal bytes. Reading
the journal verifies the current machine again. The protected `complete`
operation repeats these checks at rename or unlink and verifies the staged
and destination bytes. It can resync a prior successful operation without
another mutation. Recovery verifies the result and installation evidence
before cleanup and again at journal unlink. A failed check leaves the
journal available. A return never creates a reverse generation.

Before commit, recovery admits only the exact prior record or reviewed
absence. It restores `rollback` or `before` without changing the return
slot. Boot preserves the intent in `restoring-activation` and queues the
foreground check. Activation retries verify the restored files and prior
record again without republishing. Even a missing record that would be the
correct result of a committed return is a conflict during rollback.

Initial setup still needs a separate design. Starting a consumer or LAN
renewal can re-enter the boot guard while the installer holds the mutation
lock. `installationReadyForConsumerStart` only admits an initial `owner-ready`
journal with matching owner, exact files and stopped consumers.
`server-setup-initial-host.mjs` also checks standalone TLS and reads the
required keys before handing off. Initial foreground recovery still uses
`finish` to reach that state.

## Reviewed pending journal

The internal `installationConfirmation` adapter accepts a trusted provider
separately from setup input. Only the isolated fixtures supply one.
The ordinary factory omits it and keeps its existing confirmation order.
Ordinary apply does not consult the slot.

Under the same installation lock, the injected `applyConfirmed` accepts
only `publish` with an exact public origin or `consume` with no origin.
It reads the protected environment and prior record or verified absence.
Consumption derives the destination from the record. Publication cannot
target the recorded origin. Both rebuild the candidate from today's review,
preserve omitted idle settings and require the current managed template on
both sides. Manual edits, opt-outs and old templates require separate review.
The private installation directory must already be trustworthy.

The adapter passes the operation, a digest of the planned files and units,
and two trusted callbacks to `applyInstallation` outside the setup envelope
and credentials. The injected provider's `attest` must be the same function
bound to the locked installation observer. Its separate `available` check
receives only the destination origin and generation with a ten-second
deadline. Check availability, credentials, regenerated files, units,
overrides and the original slot selection before confirmation, afterwards
and at the first rename. Availability alone cannot authorize commit.
Preparation requires a new ingress transaction, successful preflight with
explicit `recoverForward: false`, and a fresh matching base. The installer
fixes the generation, units, snapshots and any alternate rollback first.

Under the existing exclusive lock, `prepareInstallationReturn` checks the
machine, protected slot and candidate against the destination snapshot.
The frozen review shows the operation, transaction generation, both origins
and the exact prior record hash or explicit `null`. Its digest also binds the
machine, all installation evidence and any prior return plan. The trusted
`approve` callback must return this digest after confirmation. The setup
adapter asks once before publication for a plan digest that also covers
the overrides, access scope, previous origin, units and names of changed
credentials and generated files.
Only an exact response authorizes the inner transaction digest. No keys,
credentials, database evidence or raw configuration enter this callback.
The planner digest alone cannot approve a transaction. A change to the recorded origin
must consume that record. Other eligible changes may publish a replacement.
Stale or incompatible records block both operations and stay for local review.

The injected `compatibility` check declares support for destination checks.
It cannot satisfy the health gate. The locked host must also supply the
observer before approval and retain it through the first rename. Reader
evidence comes from the locked installation host. The installer verifies the
adapter and owner, uses the protected read-only preparation and validates the
intent with fresh machine evidence before calling `saveJournal`. It rechecks
support, lock, owner, machine, base, prior record and journal absence at the
first rename. That first pending journal already carries the intent before
timers pause, consumers stop or overrides are checked. Override failure
requires unchanged evidence for cleanup. The same intent advances through
`owner-ready` and `committed`. The separate local commit decision is made
only during the foreground switch. Restart needs no approval callback.

## Installed recovery readers

`privileged-runtime.py` resolves the direct `/opt/latex-renderer/current`
link and pins the selected generation for setup and boot. Foreground setup
uses its own installed release. Boot runs the policy copy of
`host-mutation-boot.mjs` and passes that absolute release to the application
host as `recoveryRoot`. Queued finish retains the boot selection in
`LATEX_RENDERER_RECOVERY_RELEASE`. The standalone setup recovery entry also
resolves its own release. The confirmed Node runtime and Updater slots do
not identify the application reader.

Under the shared mutation lock, `public-address-return-readers.mjs` matches
the running release to the direct link and the launcher's shared generation
lock in this process. It probes the existing locks for other releases. An
older wizard can still hold one after a switch. A busy or unverifiable pin,
a queued or running finish, or a job changing the boot unit blocks approval.
The installed unit, overrides and loaded command must agree. The recovery
service must have completed its start.

The root retention ledger ranks successful releases. Capture records the
old selection before switching, and verified postflight promotes the new
one. The latest entry must match `current`. When present, `previous` must be
the preceding success and agree with Update Manager's `previousReleaseId`.
Initial publication by `n624-latex-server.mjs` creates no ledger. Allow
that absence only with a sole installed generation, no previous target
and the independent rollback prohibition below.

- With `rollbackCompatible: false`, the verified active manifest and the
  selected privileged helper independently exclude application downgrade.
  The controller must agree. A prior generation retained for cleanup can
  have an older reader if it is idle and unreachable. This is the current
  release policy. It permits review of a same-release hostname change.
- With `rollbackCompatible: true`, require the complete previous application
  reader as well. A controller flag cannot remove this requirement. A
  missing target or conflicting evidence blocks review. These checks
  never authorize a schema rollback.

Each reachable tree needs matching build and publication receipts. The verifier
reads their files as data and checks the exact journal codec, machine checks,
phase transitions, destination gate, serving and MCP probes, completion
and boot code against the reviewed SHA-256
digest. It requires matching dispatch and setup dependencies, the installed
boot policy, guard, recovery overrides and loaded boot command. Protocol 2,
a release number or a caller's compatibility flags cannot establish support.
The independent Updater's root state must select the active release's exact
envelope. Verify the slot payload, bootstrap modules and installed helper
launcher. Review changes to the ordered `protocolFiles` and `switchFiles`
before refreshing their respective digests from the SHA-256 of their
repository-relative `sha256sum` output.

An interrupted controller operation is marked failed on restart. The driver
restores services on the selected release. Automatic rollback after failed
deployment goes through the same locked helper as manual rollback. Pending
application recovery, publication, retention, direct deployment, Updater
activation or host policy work blocks review. Updater slot recovery can
restore controller state. Its previous slot is not an application fallback.

The approval digest binds reader evidence, including file and selector
identities. Parent directories contribute ownership, mode and inode identity.
Ordinary staging changes their timestamps and sizes. Rechecks run before
confirmation, after approval and inside the first rename guard. Recovery of
an existing journal remains independent of new admission checks. After the
controller releases the lock, the privileged helper acquires it and checks
both setup and ingress reload state. Controller downloads, operation records
and the existing rollback policy remain controller work. The controller
has no access to the private transaction directory.

### Deployment lock through release selection

The helper passes its locked file description on descriptor 3 for apply
and rollback. The deployment script copies it to 9 before entering
`privileged-runtime.py`. The guarded shell reserves 3 for Node and preserves
8 and 9 on the existing locked entry. The older controller environment
selects the same handoff and must supply the same proof. Forward deployment
uses the sealed assembly for admission and host preparation even when the
previous Updater is still installed. Automatic and explicit rollback use
the active Updater's driver and tools and retain the schema veto.

The installed guard checks before creating or changing the helper lock.
The helper verifies its own exclusive descriptor before progress, root
staging or backup. The root controller transition also checks before opening
the helper lock. An admission refusal is a preparation failure. It does
not request automatic rollback. Recovery point status and acknowledgement
stay independent.

Direct deployment and standalone preparation use the direct lock launcher.
An explicit preparation source selects files only. Initial deployment can
provision its first lock without an existing `current`. A preliminary
check precedes generation pins and first lock provisioning. The locked
check precedes refreshing a live lock's ACL or adopting a legacy lock.
First installation releases the shared lock before the deployment driver
acquires it, retaining initial installation serialization. Before creating an
account or installing directories, preparation verifies exclusive locks on
the expected inodes and checks journal absence under that lock. Capture
checks again before installing boot policy. The installation store checks
`journal.json`, `ingress-reload.json` and each `.server-setup-tmp` sibling
using metadata alone. Any entry, unsafe parent, uncertain absence or change
during inspection stops the switch and leaves the evidence in place.

The shell retains the descriptions while hiding them from subsequent host
commands. Immediately before changing `current`, it checks the original
device and inode identities, exclusive ownership, the installed protected
and compatibility names and journal absence. Adoption can move the shared
name to the legacy inode held on 8. Both locks must then still be held.
Cleanup closes its own descriptors so a parent or surviving child retains
exclusion. Recover with the selected compatible release first. Never strip
the intent to downgrade.

The v1.12.0-rc.1 helper can pass the lock to a newer driver, but its own
guard and helper can already have created locks, staged files or run backup.
Its preparation script lacks the final check. A wholly older rollback or
direct deployment cannot acquire these checks from a newer target. Confirm
the installed guard, active helper and every reachable driver before enabling
live changes. A late conflict can leave completed preparation work for review.

### Retention during stopped recovery

Stopped recovery can release mutation and generation locks before online
verification finishes. Until completion removes the journal, keep the
selected release, its fallback and the matching recovery data. A free
generation lock alone cannot authorize collection during that interval.

The installed guard checks the four installation entries before opening
the helper lock for periodic GC. The selected Updater verifies its inherited
exclusive mutation descriptor and checks again before initializing the
recovery store. Both capacity passes during point creation, post-update
cleanup and periodic collection check before discarding points or resuming
trash removal. A pending application recovery operation still defers GC.
Inspection, restoration of interrupted units and exact acknowledgement
remain available.

Deployment postflight uses the same tools as preparation and verifies the
original lock identities again. Only the retention reader receives the
deployment descriptors inside the prune script. Preview inspection and
Docker cleanup run with those descriptors hidden. Collection checks again
before rewriting the retention ledger, moving or removing generations,
resuming interrupted deletions and collecting pending copies or helper
stages. A late conflict leaves the last durable state for retry. Cleanup
cannot undo a deletion already completed. Review the evidence locally and
finish recovery before retrying.

An older installed guard can open the helper lock before a newer slot
refuses. A new guard protects timer admission even with an older slot,
but cannot add checks inside old point creation, direct scripts or
postflight tools. Verify those copies separately before enabling live
return. The unprivileged controller still expires its own downloads and
logs independently. It cannot inspect the private installation store.

### Independent Updater replacement

The APT bootstrap can replace the installed Python guard without moving
`current`. Its packaged guard now checks the private installation store
under the exclusive host mutation lock before opening the helper lock.
Upgrade, manual recovery and the retained boot and resume entries refuse
`journal.json`, `ingress-reload.json` and either `.server-setup-tmp` sibling.
They use the same metadata check as boot. Uncertain ownership, unsafe paths
and inspection failures stop replacement. No journal contents are needed.

The package entry verifies the inherited write lock against the protected
and compatibility names and uses the installation store again before
collection, publication and replay of either host policy image. The
provisioning lock alone cannot authorize replacement. Preflight checks
after verifying the shared layout. The policy installer checks before
replaying an interrupted installer or publishing tools under its caller's
lock. The initial host driver also guards direct copies on provisioned hosts.
Clean slot recovery, controller readiness and boot without a bootstrap intent
need no new lock. Resume cleanup still changes files and needs admission.

Live publication still requires a production observer and installed-host
review. The v1.12.0-rc.1 package passes lock descriptors but lacks this
interlock. Its preflight checks only the installation journal of these four
entries. A new package entry can verify an older guard's inherited lock
before changing policy. It cannot prevent earlier helper-lock maintenance
or retrofit a retained pair of older scripts. Updating the installed guard
alone leaves the APT launcher and retained copy independent. Verify each
reachable publisher before enabling live return. Keep conflicting files
and the matching recovery tools for local review.

## Owner readiness before the first save

The locked ingress adapter supplies `returnOwnerEvidence` independently of
`ownerState`. It checks the held lock against the protected inode and the
exact installation store. Both validated environments must use the prepared
database path, standalone custom HTTPS and the same authentication policy.
The adapter checks both sign-in plans in one read-only SQLite snapshot using
the existing active owner and enabled login method rules.

The approval digest binds the protected database file identity and permissions,
the audit database ID, active owner IDs and security versions, and registrations
for enabled methods. A second eligible owner cannot hide a revocation or
replacement. Ordinary login timestamps and unrelated WAL activity do not
invalidate the binding. Missing or changed evidence stops preparation before
approval, after confirmation or at the first guarded rename.

Only the combined review digest leaves the private check. No owner details,
credentials or database evidence are added to the intent or return record.
After the first save, ingress `ownerState` continues to read the durable
destination. Initial bootstrap and ordinary ingress keep their existing checks.

## A. Live destination checks before commit

Only a validated `publicAddressReturn` enters this gate. In `finish`, after
ordinary activation and health, the durable phase must still be
`owner-ready`. The locked host supplies `returnDestination` independently
of the review, credentials and setup envelope. The approval's private owner
and database binding stays in memory. The store checks the held lock,
owner, active units, exact installed files, prior record and machine-verified
journal before observation, afterwards and at the commit rename.

- `serving` supplies transport and worker inspection to `verifyServingRoutes`.
  Require the generated managed configuration, exact installed leaf on
  trusted TLS sockets for the destination, worker ownership, API health,
  direct Gateway rejection, the current template challenge, wrong-host
  denial and local-only MCP isolation. Recheck the worker generation and
  process identity through commit. Serving and candidate checks share
  the passive socket ownership checks in `ingress-socket-evidence.mjs`.
  The serving verifier has no dependency on the candidate launcher.
  The installation adapter opens a fresh observation for each foreground
  attempt. Under the held installation lock it rereads the exact journal
  and destination files between process samples. It requires one Nginx
  master and one worker in the dedicated systemd service's unified cgroup
  under `/system.slice`. It pins the group inode, executable, account,
  process IDs and start ticks, parentage, command lines and the unique
  listener shared by both processes. A pending reload or an overlapping
  worker blocks commit. The configuration, certificate and key must have
  the same file identities on the host and in the master's mount namespace.
  This uses passive process checks shared with reload recovery. It needs
  neither a reload journal nor a command runner.
- `request` must use verified HTTPS for the exact destination. Requests
  omit credentials, bypass caches and refuse redirects, cookies and MCP
  session IDs. Check open access and the exact origin, backend, login path
  and enabled methods at `/auth/config`. Both standalone Admin API aliases
  must challenge anonymous reads even when `ADMIN_API_URL` is absent.
  The anonymous route probe `checkRemoteMcp` checks resource and issuer
  metadata, OAuth endpoints, PKCE and the anonymous challenge.
  Require API and worker readiness at
  `/health/rendering`. An idle worker may be ready without having rendered.
  Only those fixed GETs and the anonymous MCP challenge POST are allowed.
  Each request connects directly to the selected local listener, verifies
  the accepted socket in the pinned worker before and after TLS negotiation,
  and checks the reviewed hostname and installed leaf before sending HTTP.
  Connections are never pooled. Each application probe has at most 12
  seconds within the shared deadline, with 16 KiB limits on headers and
  body. Abort and failure close the sockets. The worker is sampled again
  after the response and at the commit guard.

### Fresh owner evidence and local confirmation

The server probes retain their 30-second cap. The entire confirmation has
a single five-minute limit, starting before provisional file replacement.
Activation, health, owner interaction, review and the last staged-file read
all spend that time. Use the earlier limit from wall and monotonic clocks.
Do not extend the window on activity or persist it across restart.

After these probes, `attest(challenge, signal, "collect")` requests new
owner actions from the intended network at the exact target. Only the
locked host can supply this reader. The challenge includes the origin,
scope, transaction generation, issue and expiry times in Unix milliseconds
and an opaque digest. A random nonce, those fields, the machine-bound
transition, phase, owner database snapshot and serving worker identity
feed that digest. Only isolated fixtures currently implement the reader.

`DestinationEvidence` describes private observations. The reader must
verify the target, trusted TLS leaf, direct routes and scope. It must
derive the events from the actual authentication and Admin API paths,
bind them to this challenge at the source and check live session validity
on every read. Never accept these records from setup input, an operator,
a browser assertion, a historical audit lookup or a previous session.

- Require a new session for every enabled method after challenge issuance.
  An unused method has a null event. Require a password login for password
  and a completed OIDC callback creating its own session for OIDC. Check
  the exact callback URL and the digest of the configured issuer and client
  ID. Discovery and redirect registration alone cannot satisfy this.
- Each event contains the challenge digest, event time, SHA-256 of the
  active owner ID and an opaque session digest. Both methods must identify
  the same owner with distinct sessions. Use the session creation time for
  login events. A refreshed or last-seen timestamp cannot supply it.
  The protected SQLite check
  verifies that this owner has every required registration while still
  binding the full owner set. Ordinary authentication readiness is unchanged.
- Require the same owner to read `GET /admin/api/v1/me` successfully
  with one of these sessions after the sign-ins. Check the exact URL,
  200 response, owner role and configured Admin API publication. The server
  checks the separate anonymous refusals on both aliases.

The reader's `"recheck"` operation must return the same events from
current authoritative state or refuse, including after revocation. It
must never issue another login or extend a session. Check before asking
the administrator, after confirmation and at the commit rename. Recheck
the installation, owner, record, lock and worker with those reads.

The locked host separately supplies `confirmReturnDestination`. The local
OS administrator must explicitly match the current and destination origins,
scope, generation, successful methods and Admin API read before expiry.
Only the exact confirmation digest covering this review and the checked
evidence authorizes the single rename attempt. The earlier plan digest,
a yes flag and oral confirmation cannot authorize commit. Keep owner and
session identifiers, credentials, evidence and confirmation out of the
journal, return record, audit and Web interface.

On decline, timeout, mismatch or restart before commit, use the existing
rollback snapshot and verify the restored files, service activation and old
HTTPS route. Keep the prior return slot. Preserve conflicting evidence and
the journal for local recovery if verification fails. Never reverse a
revocation. A committed foreground retry takes a new binding and repeats
the destination checks without another local decision. Failure leaves
the commit intact. Boot relies on the original commit. Neither path reopens
rollback. A later return starts a separate transaction targeting the
previous origin and must repeat A.

## B. Mandatory disposable release acceptance

The former live assertions `remoteMcpReady` and `renderOutputVerified`
are retired separately. The first requires a real authorized Remote MCP
protected operation and denial without the required permission. The second
requires distinct fresh input, a new render job and verification of the
actual output. Anonymous discovery, the initial challenge and passive
rendering readiness remain server checks in A. They cannot pass B.

Run A and both B checks from an external test client after changing the
hostname and again after returning. Use isolated data and short-lived
credentials, revoke them and destroy the environment. Results apply only
to the tested build, host package and configuration for that candidate.
Repeat on any change. Missing or failing B blocks release. These checks are
pending and supply no proof for an individual production installation.

## Remaining integration

Keep ordinary Web, CUI and config dispatch disconnected. The future
integration must supply the same trusted reader to the ingress adapter
as `attestReturnDestination` and to `installationConfirmation` with its
availability check. The root CLI owns the local decision. Web is limited
to status and the command. Production supplies neither reader nor decision.
The local probes cannot establish DNS or reachability from the intended
network. Require verified old-name control, DNS, certificates, callback
registration and recovery before switching. Verify the reachable APT guards,
worker visibility and protected installation lock without widening access.
Leave initial setup, same-endpoint repair and unrelated changes outside
this flow. Keep incompatible records for local review.

## Strict installation journal readers

The optional format-1 field `publicAddressReturn` is private journal metadata.
An absent field retains the existing behavior. A present field must match
exactly one of these two forms.

| Operation | `replacesSha256` | `consumedGeneration` | `contents` |
| --- | --- | --- | --- |
| Publish | Prior record hash or explicit `null` for absence | `null` | Exact canonical record for this transaction |
| Consume | Hash of the reconstructed prior record | Original generation, distinct from the transaction ID | `null` |

Both require `transitionSha256`. The installation context binds that digest
to the machine, transaction ID, both exact file maps, optional rollback and
ordered units. The phase can advance independently. Keep file order stable.
Neither the machine ID nor any credential is copied into the intent. A
standalone preparation without the installation context cannot be attached.
The rollback environment must be byte-identical to the original. Reject
initial setup, forward repair, unchanged endpoints and combined policy changes.

The release reconstructs the intent with `readSetupMachineId` and the
existing record codec, including after an interrupted rename or unlink.
Reading the journal alone never reads or modifies the sibling record.
**Live writers still omit the field.** Inspection for a new apply stops
on an outstanding intent. Recovery alone may finish that transaction.

- `server-install-transaction.mjs` shares the exact shape check between
  synchronous `validateInstallationJournal` for existing writers and
  asynchronous `validateStoredInstallationJournal` for machine-bound
  validation. Recovery validates again. The synchronous path rejects
  intents. Existing journal encodings remain readable. New journals require
  the writer's exact JSON encoding to reject duplicate keys.
- `server-install-store.mjs` validates on `journal()` and `saveJournal()` and
  checks file slot names. Keep the new metadata out of those maps. The full
  store in `server-setup-initial-host.mjs` serves inspection, apply, owner
  checks, recovery and the consumer handoff. `host-mutation-boot.mjs`
  delegates parsing to that host in the selected release.
- `server-setup-operations.mjs` uses `installationJournalSlots` for status,
  idle and sign-in guards, recovery dispatch and pending initial settings.
  `n624-latex-server.mjs` uses the installed release's store in
  `pendingSetupScope`. Preserve `legacyJournalReader` for older launchers
  supplying eight null slots. It only handles slot compatibility.
- `deploy/ci/setup-boot-recovery.mjs` also reads through the release store.
  The setup preparation, authentication, restore, HTTP service, production
  profile, legacy upgrade and ingress reload guards only check for presence.
- The APT launcher, standalone Updater and dedicated ingress preload share
  installation modules with smaller import sets. The return verifier loads
  only for an intent in the full release. Keep the preload's checked host
  and release trees, built-in restrictions and presence-only guard intact.
  Earlier release parsers reject the new key. Keep the verified release
  available until recovery and cleanup finish.
