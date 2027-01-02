# Font supply and saved registrations

Registration and sharing use the authenticated operation, storage limits and
inspection result. Licence metadata describes the file. It grants no
authority and its absence does not block registration, sharing, backup or
recovery. Neither the application release nor a restored database contains
a list of approved fonts. No signed collection, assembly, distribution or
update protocol is required.

The [browser transfer API](font-fetch.md#browser-handoff) checks the current
session and policy and records source observations before family registration.
Local files require no external policy. The
[service entry points](font-fetch.md#scheduled-work-and-release-requirements)
accept verified inputs independently. Each external switch also commits a
[provider lookup](font-fetch.md#provider-lookup-after-restart) that follows
the generation through rollback, retirement and restore.

## External font policy

The [Admin API](../ADMIN_GUIDE.md#external-font-permissions) stores server permissions independently of personal update preferences. Use `FontFetchPolicyView` and `fontFetchPolicyViewSchema` from `@latex-renderer/contracts/font-supply` for both replies. Bind the three controls to `enabled`, `providers` and `allowUsers`. Send only these and `expectedRevision` in `SaveFontFetchPolicy` (`saveFontFetchPolicySchema`). Use the same `X-Expected-Admin-Actor` header as the update page and a CSRF token for browser writes. Reload on `409 FONT_FETCH_POLICY_CONFLICT`. Keep `fontsourcePaused` separate from the saved selection.

Only Google Fonts, GitHub Releases and Fontsource can be selected. A policy read omits legacy Debian selections and reports downloads off if no source remains. A write retains any hidden selection from the current stored revision. Explicit Debian requests are rejected even with trusted host inputs.

The server policy replaces any catalogue review prerequisite for the new external path. It does not start that path. For each operation use `fontFetchAccess(db, authorize)` from `@latex-renderer/database`. The synchronous callback must reauthenticate the same credential and return a live `FontFetchGrant` or `undefined`. Bind `connectionId` to the session, key and account version, remote grant or scheduled check and active generation. Check ownership, cancellation, operation permissions and any sharing grant each time. Never take this grant from a request body.

- Pass the returned `enabled` as the provider list to the fetcher. Recreate it when the policy changes. Pass `current` with the caller's abort signal to each search, cached read and acquisition. The provider type is `FontSource["source"]`.
- For registration and updates, recheck the exact provider with `current(provider)` inside the final write transaction along with the transfer, inspection, quota and ownership checks. Abort the whole operation on denial. Keep network waits outside database snapshots.
- Use `web` for an explicit browser choice, `render` for private preparation with the five Local scopes and `mcp` for private preparation with current effective Remote scopes. Existing local searches and uploads keep their original permissions. Fontsource requires a direct administrator choice on the web, an explicit MCP search with `requestedProvider` set to `fontsource`, or a matching authorized update. An `update` grant must match the running operation, owner, revision, provider and pin. Restoration can pause Fontsource independently of the policy.


## Registration evidence and recovery

Use the published schema through 063 as the upgrade boundary. Preserve
`font_versions`, `job_fonts`, `revision_fonts` and the ordered selections
on project revisions. Keep existing charges, owner, scope, state, bytes
and declarations. Do not infer provenance or populate missing evidence.
Older face records may omit fields. Read an absent face version as an
empty string without changing saved JSON.

Keep the unsigned `font-pack-v1` import and export format for existing
administrative transfers. Verify its framing, sizes, filenames, hashes
and font structures. Import creates private registrations. No transfer
can supply a trusted origin, permissions, Worker admission or update pin.

New provider registrations bind the owner, ID, provider, immutable source
version and artifact, original, output and any unpack recipe. Verify the
canonical registration record together with the filename and stored faces.
Keep supplied licence evidence and supporting documents associated with
their own registration. Check their hashes and lengths when present. A
record digest detects inconsistency. Publisher authentication still belongs
to the source adapter.

Charge every registration independently, including metadata, the 64 bytes
of the hexadecimal record digest when present and additional distinct stored
blobs. Reserve space before writes. Validate each role
before deduplicating content for backup. Retain every referenced original,
output, options file and supporting document through cleanup and restore.
A missing provider record or a mismatched blob invalidates recovery.
See [backup and restore](../BACKUP_RESTORE.md) and [upgrade and rollback](../MIGRATIONS.md).

Sharing requires the owning administrator, applicable share
permission, an available registration, conflict checks and audit. Explain
that all users can use a shared font and TeX can read its original bytes.
Preserve existing shares and pins. Permission to manage a disabled font
does not make it selectable.

## B6 local catalogue and source boundary

Build a bounded, complete snapshot from provider data. Index exact source
identities, destinations and members. Reject conflicting records and
ambiguous matches. Filter visibility and acquisition by the authenticated
actor and enabled source on every lookup. A search result cannot authorize
a download. Keep paths and connection details out of client input.

Require a provider-specific identity and version, allowed destinations,
public addresses at connection time, bounded sizes and deadlines, and
independent verification of the artifact digest and available signatures.
Reject arbitrary URLs and incomplete responses. The external fetch client
allows one redirect per file for [GitHub assets](font-fetch.md#github-releases)
and [internal Debian verification downloads](font-fetch.md#debian) to their respective fixed hosts.
Preserve Debian Release signature, validity, index and package checks. A Google Fonts
observation pins the repository revision. See [Debian](font-debian-source.md).

### Supplied GitHub Releases

The API and Worker independently check bounded, operation-local observations
against a supplied digest, repository name and ID, tag, asset metadata,
size, expiry and exact archive member. Recheck the current observation and
operation before dispatch and publication. A missing observation, changed
source or expired deadline stops the attempt. No application catalogue is
imported or merged at restore.

### Fontsource snapshots and recovery

Keep first-inspection hashes for exact versioned unsigned files. Preserve
the hash of the source observation alongside the file hash. Guided restore
checks both histories for conflicts and retains the union. A gap pauses
new Fontsource downloads and updates until the administrator verifies and
confirms the stored files. Existing registrations remain usable.
See [Fontsource after restore](../ADMIN_GUIDE.md#fontsource-after-restore).
The administrator's `POST /admin/api/v1/system/fontsource/preview` and
`POST /admin/api/v1/system/fontsource/confirm` resolve only this pause.
Neither grants permission to download fonts.

## Durable B11 handoff

Use [isolated inspection](font-inspection.md) for supplied files. Enforce
byte, file, face, time and memory limits, exact member selection, structural
checks and ordered face results. Preserve the raw OS/2 fsType value and
optional metadata. A nonzero value alone does not indicate corruption.
Never override engine embedding restrictions. Verify the output and load
all required faces under a current Worker lease.

Recheck the input length and SHA-256 when accepting the reader response.
For a direct file the artifact must match the original. For an archive
verify the outer artifact, exact member and member bytes separately.
Repeated copies of the same original in one intake must yield identical
ordered faces, including fsType. Bind selected registration records to
the confirmation and recheck them before reserving space. A change to
the observed faces invalidates the selection even when the file ID and
hash are unchanged.

The [preparation session](font-preparation-session.md) binds identity,
generation, document, exact plan, storage hold, deadline and cancellation.
A single-use approval authorizes one operation or Worker attempt. It gives
no standing approval to a typeface or provider. Recovery keeps spent
claims spent and prevents stale sessions from publishing.

### Offline private registration

Stage verified files privately against the owner's quota. Recheck the
actor, exact plan, inspection, selection, cancellation and lease before
publishing. Roll back incomplete changes and protect blobs still in use.

### B21 personal font permission

Personal acquisition requires explicit operation permissions, including
`mcp:fonts:prepare` and `render:fonts:prepare` where applicable. Existing
accounts, keys and grants gain no additional rights. The operation cannot
share a registration or prepare for someone else.

### Personal confirmation details and outcomes B11 B2021

Present the document, existing selection, proposed additions, source,
version, storage cost and available metadata. Keep conflicts and missing
information visible. Recheck the exact plan on confirmation. A changed
plan requires a fresh preview. See [personal preparation](personal-font-preparation.md).

### Process-local confirmation references B11 B2021

Bind each reference to the connection, actor and plan digest. Expiry,
cancellation or restart invalidates the pending action. A result lookup
cannot repeat publication. See [result lookup](local-font-preparation-result.md).

## Font update records

Each internal update targets a specific owner's provider item. Bind the
operation to the target revision, source pin, storage directory and
generation. Preserve the current, last good and retained registrations.
A restart with insufficient information leaves the operation blocked.
See [restart and reconciliation](font-update-restart.md).

### Hidden registration and selection B16

Stage each selected [family](font-fetch.md#family-selection-and-display)
privately in one operation. Keep every per-file source pin and verify the
ordered manifest again for activation, rollback and restore. Legacy targets
still require exactly one matching source pin. Only a fully prepared stage
enters backup and it keeps its deadline. Verify a fresh Worker load and
every file, inspected face, operation, owner and live authority before
activation or rollback. Switch visibility atomically. Existing Jobs and
saved revisions continue to refer to their original IDs.

### B22 administration snapshot

The Admin Fonts page and CLI use `GET /admin/api/v1/system/font-updates`
with an administrator session or a key with `admin:system:read`. The
snapshot contains the administrator’s targets, quota, recent operations
and saved preferences. The fixed `sources`, `effective` and
`retirement.collection` fields preserve compatibility. Use the
[external font policy](#external-font-policy) for download settings and
[family status](font-fetch.md#automatic-update-status) field `automaticActive` for automatic updates.
Reading this information cannot start an update.
Admin Web sends `X-Expected-Admin-Actor` on reads, including conditional
requests, and writes. Discard cached results when the actor changes.

### B15B22 target preferences

Use `PATCH /admin/api/v1/system/font-updates` with the administrator
session and CSRF token or a key with `admin:system:write`. Save choices
against the current target revision with audit. With downloads and the source allowed,
`enabled` and `normalUpdates` authorize weekly checks for eligible families.
Fonts owned by regular users are excluded from weekly updates.
Fixed versions and paused sources remain protected. The security preference
alone starts no work. See [scheduled checks](font-fetch.md#scheduled-work-and-release-requirements).

## B19 final reference accounting

Protect active, last good, held and referenced generations. Retirement
requires 30 continuous days without references. Start the count again
after a restart, restore or new reference from a Job, revision or saved
selection. A backup lease prevents retirement while held and leaves the
count running. Collection requires [backup and deployment checks](font-fetch.md#retirement-and-rollback).

### Offline retirement procedure

The production [API maintenance pass](../apps/admin-api/src/services/font-runtime.ts)
uses the same `retireOffline` transaction as the offline tests after checking
the observation period and the current deployment generation. The backup
creator must have finished reading fonts and published the checked archive.
A successful verification record must match that archive and generation. Delivery can continue during retirement.

Under [backup coordination](font-retirement-backup.md), recheck references,
generation order and storage ownership in the retirement transaction.
The managed backup must have finished reading registered fonts and published
the same archive that passed verification. External delivery uses the
published archive and can continue during retirement.
Only revisions of deleted projects stop protecting a font. Keep each
revision's saved selection and every Job reference, including Jobs from
deleted projects. Release stale revision links in the sealing transaction.
Defer on uncertainty and keep every blob required by another registration.

### Retired generation history

Seal the original successful operation and its declarations before
detaching live references. Verify the history on retry and restore.
History cannot reactivate a removed registration or claim storage by itself.
For a release downgrade restore the matching verified pre-upgrade database,
storage and binaries together.
