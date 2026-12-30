# Single-Worker font repair (B17)

Automatic repair is off. Only an internal caller can supply a
[FontRepair](../packages/renderer-core/src/font-repair.ts) to
`RendererFontStore.diagnose`. The public inventory and expired-upload cleanup
keep their existing plans, limits and response fields. No route, timer,
configuration key or production adapter enables recovery.

## Recheck one registration (B17/B18)

1. In the internal Admin API service, call
   [Notifications.recheckFont](../apps/admin-api/src/services/notifications.ts)
   with the configured storage root for that database, the owning administrator's
   user ID and `{ fontId, expiresAt, signal, authorizationRevision }`. Use a
   live cancellation signal and an absolute deadline in Unix milliseconds.
   The synchronous revision lookup must check the existing diagnosis permission
   for this owner and registration on each call. Return a stable nonnegative
   integer, change it on access changes and return undefined when uncertain.
   No Manager reservation, privileged helper, Worker or remote source is needed.
2. The scoped scan checks a ready, selectable registration. It validates the
   recorded roles and reads each distinct local SHA-256 and length, including
   conversion options, licence files and documents. For legacy manual
   uploads and unsigned offline imports the saved output is the original.
   Follow the same-byte restore procedure below for manual loss. Run a fresh
   recheck after restoration or repair, once per affected registration even
   for identical files. Official updates also require the checks below.
3. The service uses scan start time and the latest stored observation for this
   registration. It revalidates ownership, authorization, metadata and file
   identities around the notification write in one transaction. On conflict,
   a tied or older timestamp, interruption or expiry (at most five minutes),
   discard the attempt and start a fresh authorized scan. Never replay a report
   with a new timestamp. A successful call may report damage. Only verified
   reads of every role close the damage incident. Compatibility needs its own
   check. Automatic repair failure needs a successful repair or explicit action.
   No schedule or public endpoint starts this procedure.

### Official pack recheck

1. For an official update supply a synchronous `currentPack(owner, fontId)`
   lookup alongside `authorizationRevision`. Return `undefined` on uncertainty
   or revocation. Otherwise return the approved `operationId`, independent
   current release `pins` (root first, including all dependencies) and a
   stable offline `verify(manifest, proof, signal)` function. The revision
   must cover access to the whole generation and changes to trust. The
   verifier must honor cancellation. Never derive approval from stored
   evidence, an archive check or a previous successful switch.
2. Only the owner's enabled target and active successful operation qualify.
   Check the ordered registrations, rights, target pin, generation digest
   and [B19 evidence](font-supply-contract.md#durable-official-pack-evidence)
   held by the first member even when checking another member. Check every
   local length and SHA-256. Use `packSwitchVerifier` to authenticate each
   release and rebuild the dependency graph, inventories and ordered file
   plan. Include reviews for duplicate originals.
3. The final transaction repeats the approval and registration lookups
   around the notification write. A changed approval, maintenance generation,
   file identity or competing observation invalidates the result. Only the
   requested registration's damage notification can close. This grants no
   repair, activation or Worker readiness. The [offline tests](../tests/font-pack-recheck.test.ts)
   supply test keys. No production trust source is connected.

## Operation handoff

1. After checking application update state, pass a fresh repair operation
   ID, one visible registration ID and the administrator
   who owns it. Supply the managed backup coordination directory, current
   authorization revision, an actor-bound [B6 catalogue](font-supply-contract.md#b6-local-catalogue-and-source-boundary),
   a restricted Worker lease, cache recipe digest and cancellation signal.
   The revision must cover the principal, existing write and share permissions,
   source policy, approved uses and permission to repair each affected ID.
   Return undefined on any uncertainty. Keep these capabilities server-side.
2. Call `diagnose(owner, undefined, target)` for a read-only scan of every
   local role. A clean file set gives no plan or readiness guarantee.
   For missing or damaged manual and unsigned originals, or lost supporting
   evidence or the entire font directory, `restore_same_bytes_from_backup`
   means to locate a verified backup
   containing exactly the recorded SHA-256 and length. Follow the existing
   [restore procedure](../BACKUP_RESTORE.md) with matching storage and
   database, then repeat diagnosis. A matching name or version is insufficient.
   Preserve damaged evidence before a restore. Never re-register a substitute.
3. Only after explicit confirmation call `diagnose(owner, plan, target)`.
   The second scan binds the observations and file identities to the complete
   review, membership, scope, owner security version, maintenance generation,
   policy, operation and Worker. The synchronous claim must consume the
   repair operation once across processes and survive a failed attempt.
   Keep it independent of a rollback of the store transaction. On failure or
   cancellation reconcile the operation and use a new ID and scan for a retry.
4. Only ready, selectable, reviewed provider records qualify. Check the
   active B16 binding and target policy where present. Official packs remain
   excluded from automatic repair even after a successful recheck. Check all
   references to original and output hashes, including hidden and temporary
   rows. Require the same owner, full provenance, version, inspection and
   licence for each ID. Check rights separately for each scope. An unrelated
   role, another owner, an unapproved registration or more than 16 IDs blocks
   the operation. Cap distinct local bytes at 64 MiB. The earlier of lease
   expiry and five minutes ends the attempt. Adapters must observe cancellation,
   bound their own resources and finish cleanup before settling.

## Storage and Worker boundaries

- A nonblocking flock on the pinned fonts directory serializes repairs.
  Under the existing read-only backup snapshot guard and SQLite write lock,
  reject unobservable protection and leases on **any** local role. Check
  free space including pending uploads. Move only stable regular single-link
  mismatches to a unique `damaged-<expected digest>-<UUID>` in the private
  sibling `.font-repair`. Sync both directories. Keep every occurrence,
  including after failure or a later success. The quarantine is outside the
  live hash inventory and ordinary GC. Backups still fail verification for
  missing live bytes. Preserve quarantine separately for investigation.
- Acquire once through the enabled catalogue using only the stored full pin.
  B6 owns transport limits and retries. Its binding covers the reviewed
  destination and exact member. The review authority must retain immutable
  historical mappings. No display label, alternate version or supplied URL
  can select bytes. Verify the outer artifact before dispatch. The trusted
  adapter must bind the transfer and response to this attempt using the
  [restricted handoff](font-inspection.md). Only the networkless, unprivileged
  reader may extract one exact regular member, unpack losslessly or inspect
  font structures. Return the original, output, unpack record and B3 frame.
  Compare both byte strings, tool, options and every face with the registration.
- Generate a fresh private cache for the pinned Runtime, engine and recipe.
  B14 checks the challenged input digest, ordered loaded faces and opaque cache
  bytes. The Worker must retain that verified generation under the same lease.
  B16 separately challenges a load from the private candidate for **every**
  affected ID, scope and face. Keep the lease current through final verification.
  Neither a successful download nor restored data grants Worker readiness.
- Sync and rehash each private pending file. Recheck authorization, membership,
  file identities, Worker and backup protection before publication. An exclusive
  hard link fails if another writer won. Remove the private name and sync the
  directories. Recheck all durable hashes and identities before auditing success.
  No registration, visibility, update role, Job or revision pin changes.

## Restart and evidence before activation

A crash can leave a missing file, a private `pending-<digest>`, or a completed
subset of exact bytes. A new confirmed attempt discards only owned single-link
pending files for the affected hashes. For a crash between link and unlink,
repair pins the regular file shared by the two names and checks its exact
size and SHA-256 in bounded reads. After Worker verification it rechecks
both names against the verified inode before removing only the private name.
Mismatches, uncertain reads and unexpected links leave both names intact.
A crash after publication can leave good bytes without a success audit.
Reconcile the repair record and recheck the Worker separately. A clean
scan alone cannot reconstruct a load.

[Offline fixtures](../tests/font-repair.test.ts) use local SQLite connections,
procfs, flock, synthetic bytes and simulated transfers and Worker responses.
Before activation demonstrate durable claims and restart reconciliation,
historical source and licence approval for all four providers, authenticated
B3–5 extraction and inspection, real B14 and B16 loads on each supported
architecture, cancellation and peak memory limits. Verify service ownership,
same-filesystem links, directory sync, space limits and concurrent backup,
collection and restore on a disposable installation. Approve quarantine
retention, access and capacity before scheduling any work. See [font notifications](notifications.md#フォントの対象別通知) for the evidence required by each cause.
