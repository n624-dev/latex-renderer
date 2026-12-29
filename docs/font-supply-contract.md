# Internal font contract for v1.13

The schemas in [@latex-renderer/contracts/font-supply](../packages/contracts/src/font-supply.ts)
define the handoffs below. Local diagnosis, the [restricted reader and store handoff](font-inspection.md)
and pack verification use them internally. Production cutover is pending validation.
The HTTP font check projects a bounded subset of the local findings.

## Ownership and migration order

| Worktree | Reservation after 063 | Writes and handoff |
| --- | --- | --- |
| F1 (B1–9) | 064 | Reviewed sources and catalogue snapshots, acquisition records, isolated inspection, original and output blob references, per-registration evidence and rights. Owns intake through the existing font store, including manual uploads and legacy imports. |
| F2 (B12–19) | 065 | Pack versions, proofs and dependencies, update targets and operations, active and retained registration IDs, health, cache and Worker load evidence. Owns backup, restore and collection changes. Uses F1 intake for every file. |
| F3 (B10–11, B20–22) | None | Reads visible registrations, the local catalogue and readiness. Maps guidance to existing report items. Requests F1 acquisition or F2 preparation. Owns later interface integration. |

These are integration reservations only. Each branch uses the next free number
on its base. Renumber at merge in the order above, skipping unused reservations.
Startup rejects gaps, duplicates and a mismatched `latestDatabaseMigration`.
Follow [migration policy](../deploy/migrations/README.md), including checks on
a database copy, WAL-consistent backup and restore rehearsal. Keep
`rollbackCompatible: false` and recover release, database and storage together.

## Local records and decisions

- Resolve `(source, itemId, version, artifact.sha256)` through reviewed records for Google Fonts commits, signed Debian main metadata, vetted official GitHub release assets or Fontsource versions with known subsets. No user URLs or external name searches.
- For ZIP and Debian packages, assign a separate opaque `itemId` to each font member. The reviewed server record binds the full pin to one exact internal member name and its expected `original` hash and size. Verify the outer artifact first. Require exactly one matching regular member and verify its bytes before unpacking WOFF. Reject missing, duplicate or ambiguous matches. Neither caller paths nor the display filename select a member.
- Catalogue and signed faces carry only index, family, style, PostScript name and weight. Keep the complete `inspectFont` face list for registration and run `fontEngines` over the entire list. Any colour face excludes both engines, and variable fonts require LuaLaTeX. Validate zero `fsType` on every face.
- Keep the structural parser and legacy handoff limited to TTF, OTF and TTC. The separate [B4 Worker path](font-inspection.md#web-fonts-and-otc) accepts unchanged OTC under a TTC name and lossless WOFF or WOFF2 unpacking with explicit unpack rights. Transformed WOFF2 retains its own decoder recipe and still requires the exact reviewed output when supplied. Bind both hashes, tool, options and the original review or declaration to the result.
- Deduplicate bytes only. Charge the owner and bind declarations, evidence, rights and scope to each registration. Review terms, exceptions, reserved names and notices per version. Unknown rights grant no new use. Require backup and restore for new persistent registrations. Sharing also requires server use, third-party rendering, shared use and original distribution. Apply restrictions to outputs too. Preserve legacy selections and declarations.
- F2 stages new IDs. Registered `ready` becomes `usable` per Runtime digest, engine and face after access, integrity, cache and Worker load checks. Switch new selections atomically. Protect the last good set, `font_versions`, `job_fonts` and `revision_fonts` pins. Repair only identical hashes.
- F3 keeps `fontReportSchema` unchanged. `select.candidate` indexes visible candidates, `acquire` names one catalogue face and `tex_environment` gives local guidance. Conflicts require a choice. Dynamic or log-only evidence cannot trigger acquisition. External access starts disabled, then defaults to confirmation. No substitution. Pin only new Jobs or revisions. Keep PDF observations separate.

## B10 local diagnosis

[`localFontDiagnosis`](../packages/renderer-core/src/local-font-diagnosis.ts)
accepts the unmodified actor-scoped `checkFonts` result and observations for
that same check. Keep the result beside the report in memory. Item positions
index requests. Only candidate positions listed on that item can be selected.
Never reuse either map across actors, revisions, reports or Runtime changes.
An incomplete scan, unavailable pin or uncertain indexed request cannot
justify replacing a registration. At most 64 requests and 64 candidates are
considered. `logFontDiagnosis` references up to 16 existing `missingFonts`
observations by position only. Log text and dynamic names authorize no action.

- **F1** supplies a complete local match set per literal request, up to 64
  validated `FontCatalogueEntry` records of at most 32 faces each. Mark
  incomplete results explicitly, including overflow. Preserve all pins and
  conflicts. Include engine eligibility for the whole file. A unique
  `acquire` suggestion identifies a face only. B11 still needs a fresh check
  of the pin, rights, permissions, policy, capacity and confirmation before
  any external access. A missing licence grants no rights.
- **F2** supplies current `FontAvailability` by visible report candidate
  position after access, integrity, cache and Worker checks. Only `usable`
  with matching ID, scope, output hash, face, engine and Runtime digest
  supports selection. Invalidate stale observations on any change.
- **F3** supplies only evidenced literal face constraints and matching
  `DocumentRequirementInventory.check` observations. A missing metric or
  definition points to the TeX environment without guessing a provider.
  Name a package only for an explicit related requirement observed absent
  in the matching inventory. Family coverage counts isolated code points
  and retains missing and unchecked points separately. Availability alone
  establishes neither MATH support nor shaping, load or PDF embedding.
  For primary `\setmathfont` requests, keep Runtime MATH support unchecked
  and retain missing glyphs. A unique catalogue name cannot justify acquisition.
  Selection requires a usable registered face with a verified MATH table.

For B21 keep full entries, licence evidence and source material server-side.
Use compact indexes or connection-scoped references and paged details.
Measure the complete serialized UTF-8 tool catalogue in every locale against
the [existing headroom check](../tests/remote-mcp-catalog.test.ts) and bound
individual replies separately. Do not inline these internal types into MCP.

## B21 read-only HTTP and MCP checks

Web, internal and public `POST /fonts/check` accept an optional `diagnosis`
object on either existing input. Omit it for the original report. The API
client accepts both forms of response. Browser session and CSRF checks,
both API read scopes, Source and revision ownership, and registration
visibility still apply.

- `diagnosis: {}` requests findings in the same order as `items`. The
  extension contains no paths, requested font names, licence records,
  pins or catalogue entries. Original report locations remain visible to
  authorized callers. Missing metrics and encoded definitions can indicate
  `tex_environment`. Only earlier explicit entrypoint preamble imports of
  `fontspec`, `unicode-math`, `xeCJK` or `luatexja-fontspec` for related commands
  can name a missing Runtime package. A matching local package file or
  generated files suppress that hint.
- `diagnosis.characters` supplies one optional sample of at most 32 UTF-16
  code units. The gateway's 1 KiB request limit still applies. Only a unique
  Runtime face can supply sample coverage. `checked` counts distinct isolated
  code points including misses. Sequences may remain unchecked even when
  their components also occur alone. Omitting the sample makes no glyph
  claim. The sample does not establish which text TeX assigns to each font.
- `DocumentRequirementInventory` checks the configured Runtime identity.
  Keep evidence maps local to the authorized report. F1 catalogue and F2
  readiness maps are absent. Registration alone gives no load assurance.
  The read-only projection excludes acquisition and selection actions.
  Preparation, confirmation and any network access remain disabled here.

Local, direct Remote and public MCP use the same extension under
`search_fonts.check` and return `report.diagnosis`. Omission keeps the old
result. `check_fonts` still looks up installed names only. Local uses the
existing API key and both read scopes. Direct and relayed checks run as the
authorized OAuth user with `mcp:read`. The gateway opens Source, Project,
revision and font references on the selected connection and seals report IDs
before producing public text. A TeX `packageId` is a package name.
Repeat calls recheck access and current local observations. They never
consume a confirmation or start preparation.

## B11 offline preparation

[`prepareFonts`](../packages/renderer-core/src/font-preparation.ts) runs only
against injected local observations. No source is enabled initially. Manual
policy leaves individual additions to existing tools. Enabling a reviewed
source defaults to confirmation. Automatic policy skips only the prompt.
Both paths rerun B10 and require every unresolved request to have one exact
approved match. An incomplete or ambiguous result blocks the whole batch.
Repeated faces of one pinned file count once. Existing selections and new
outputs together must fit 16 files and 64 MiB.

- **F3** owns the preparation ID, immutable input digest, current authenticated
  actor (including service account), document access, existing render and
  font permissions, selection, requested uses and Runtime observations.
  Keep the preview and single-use confirmation function server-side. Show
  the file, version, faces, licence, scope and cost before accepting the
  digest. Reject changes and consume even a rejected confirmation. B20–21
  still need expiring connection-bound references and cancellation on
  disconnect. Never accept a client snapshot, policy, URL or log request.
- **F1 B1 and B6** supply a complete validated catalogue and resolve each full
  pin to one active approved record. Supply reviewed rights covering original
  and output, archive status, expected output hash and size, and the full
  owner charge. Missing estimates block preparation. Require PDF embedding
  and subsetting, plus SVG and third-party use when requested. Sharing
  requires third-party rendering rights even for a first-party Job, along
  with administrator status, share permission, shared use and original
  distribution rights.
  Archive extraction and lossless WOFF/WOFF2 unpacking require unpack
  rights. Format conversion is out of scope. For WOFF/WOFF2 the expected
  output hash must differ from the original. B11 checks that the owner
  charge covers both blobs, while only the output counts toward Job bytes.
  F1 accounts for evidence, options and metadata in the full charge.
- **F1 B3 and the preparation owner** still need a durable atomic claim
  across retries and processes. Keep it consumed on failure or cancellation.
  Revalidate before external access and publication, honour the abort signal,
  reserve capacity atomically and discard partial work on failure. Resolve
  only server pins, inspect in isolation and compare actual results and costs
  with the plan. The offline attempt returns no registration or readiness
  guarantee. Require F2 load evidence and existing selection validation before
  pinning IDs to a new Job or revision. Leave saved versions untouched.

## Official pack wire format

1. `manifest.json` is exactly `officialFontPackManifestBytes` for `official-font-pack-v1`. Encode the strict schema output with ECMAScript `JSON.stringify` in declaration order recursively, arrays in supplied order, UTF-8 without BOM, normalization, extra whitespace or final LF. Cap input at 1 MiB before decoding. Require fatal UTF-8 decoding and byte equality after re-encoding, rejecting duplicate keys and alternate spellings. [Fixture](../tests/font-supply-contract.test.ts) fixes the bytes.
2. Pin each immutable pack by ID, stable X.Y.Z version and lowercase SHA-256 of those bytes. Reject conflicting pins, cycles and missing dependencies. Require an exact allowed Runtime digest. `sourceCommit` and `tools` describe the pack build. Each file records its own version and upstream pin. Only reviewed files explicitly cleared for pack redistribution qualify.
3. Attest the single subject `manifest.json` and its SHA-256 with GitHub Artifact Attestations (SLSA provenance v1). Keep one detached Sigstore bundle in `PROVENANCE.jsonl`. Store its raw hash and size beside the subject as `FontPackAttestation`. Verify against independent release pins and trust roots from the verified application release. Never accept pack-supplied roots. Offline checks cannot establish current revocation status.
4. Proposed pins for owner approval are `n624-dev/latex-renderer`, `.github/workflows/font-pack-release.yml`, `refs/tags/font-pack/<id>/v<version>` and the expected 40-hex source commit. Deny self-hosted runners. The [internal policy](../packages/renderer-core/src/font-pack-provenance.ts) derives publisher, predicate, source digest and runner requirements from the frozen [release verifier](../deploy/scripts/release-attestation.mjs). Only the font workflow and tag differ. No command runs.
5. Supply raw blobs at `blobs/sha256/<lowercase hex>` for the SPDX 2.3 JSON inventory, each original, UTF-8 licence text, evidence and accompanying documents. `source.artifact` is provenance only. No paths come from labels. Require one size per digest, verify every size and digest including cached bytes, and fetch only missing or damaged blobs. The detached proof and manifest sit outside this set. The unsigned [font-pack-v1](font-manager.md) LF-framed transfer remains a separate administrator operation with no official fallback.

## Offline assembly and verification (B12–13)

The [internal entry points](../packages/renderer-core/src/official-font-pack.ts)
have no product caller. The publisher supplies the reviewed file records, a
UTC creation time to whole seconds, and bytes keyed by SHA-256.
`assembleOfficialFontPack` checks redistribution and content, generates the
[SPDX inventory](../packages/renderer-core/src/font-pack-inventory.ts) and
returns its bytes, the canonical manifest and the subject pin for signing.
The inventory describes each distinct original, licence, review and document
once in first-use order. SHA-1 is included for SPDX file metadata only.
The verifier regenerates the inventory from the signed records, creation time
and checked bytes. Per-file terms remain on each manifest entry.

`verifyOfficialFontPack` takes the expected Runtime and independent release
pins, root first. Each pin includes the subject, source commit and raw proof
digest and length. A separate map by pack ID supplies only the two byte
strings for manifest and provenance. A trusted offline adapter must verify
the exact pair against application trust roots, reject ambiguous or malformed
bundles, and return authenticated identity and statement claims. The
[signature fixtures](../tests/official-font-pack.test.ts) use synthetic
claims and test keys. They do not exercise GitHub or establish Sigstore trust.
No production adapter, signing, retrieval or installation is enabled.

Provisional limits are 17 packs including the root, 1 MiB per detached
single-record proof, 256 KiB per inventory and 64 MiB of distinct required
blobs across the dependency graph. No result is returned until all release
pins, proofs, dependencies, Runtime conditions and required bytes agree.
The result is metadata in dependency order. Before activation, approve the
publisher pins, independent release record and offline root refresh process,
confirm limits with representative packs, and pass originals through F1
intake before registration.

## Differential preparation (B14)

[FontPackCache](../packages/renderer-core/src/font-pack-cache.ts) holds one
disposable candidate per admitted update target. It has no product caller.
Supply the B13 pins and offline verifier, trusted storage root, pinned Runtime,
engine, SHA-256 of the approved cache tools and settings, cancellation signal
and a synchronous `isCurrent` check covering the operation, authorization,
target revision and Worker lease. Keep the same slot through retries.

1. [Retrieval](../packages/renderer-core/src/font-pack-retrieval.ts) verifies
   every release and the complete dependency graph before reading blobs.
   It checks the prior snapshot and then `fonts/<sha256>` using the storage
   verifier. Only absence and stable size or digest mismatches qualify for
   replacement. Unsafe links, concurrent changes detected during a read and
   other I/O errors stop preparation. A verified copy survives later collection.
2. The injected offline reader gets only a digest, expected size and signal.
   Read each missing or damaged digest once, sequentially, in nonempty chunks.
   Reject overflow, truncation and substitution. Recheck the full B13 inventory
   and licence content. The returned plan counts each digest once across all
   roles. Keep every signed review separate.
3. Require server use and pack redistribution for every entry. Prepare at
   most 16 distinct TTF, OTF or TTC originals within the 64 MiB graph budget.
   Repeated originals must agree on filename and faces. Bind `inspect` to
   [F1 restricted inspection](font-inspection.md) after admission. Recheck
   unchanged bytes, all signed faces, engine eligibility and selection conflicts.
4. The restricted Worker adapter must generate a fresh private cache and
   actually load each face in order. Bind its reply to the Runtime, engine and
   input hash covering the recipe and ordered inspections. Check the loaded
   hashes and indexes and the opaque cache length and SHA-256 (32 MiB maximum).
   Adapters must honour the five-minute attempt deadline, cap their own I/O
   and finish cleanup before settling, including on cancellation.

Only a complete, still-current attempt replaces the in-memory candidate.
Overlapping attempts on the slot fail. Handed-out snapshots keep their own
generation alive, so release them promptly. Process loss drops disposable
state. Retry from verified storage. No registration, active selection, retained
file or backup changes. The [fixtures](../tests/font-pack-cache.test.ts)
simulate Worker replies. Pack preparation still needs to use the restricted
handoff and a real cache and load adapter. B16 requires a fresh load for
the actual registration IDs after publication to the hidden set.
Confirm memory limits with both generations and Worker copies present. See
[single-Worker repair](font-repair.md) for B17. B19 owns durable retention
and restore.

## Registration evidence and recovery

B1 adds an optional second argument to `db.fonts.reserve(row, evidence)`.
Only a trusted intake process can supply this record. The existing upload
and unsigned transfer routes still reserve without it. No public interface
records rights yet. A new share through either API fails with `403 FORBIDDEN`
until the registration has the necessary evidence. Existing shares, including
pins on disabled versions, keep their previous behaviour. Administrator
transfer of an owned original in `font-pack-v1` carries no rights to the new ID.

- The reservation and its immutable `font_registration_evidence` row commit
  together. Read `db.fonts.rights(ownerUserId, fontId)` for the owner's ready
  or disabled registration. Never expose the record through listing or search.
  The declaration, original scope at reservation (private), current scope,
  faces and rendered file identity come from `font_versions`. The record
  binds the same ID, owner, origin, version and output to the source pin,
  original, optional unpack details and complete licence evidence. Keep
  per-use decisions with the reviewed version, including exceptions and notices.
  Changing evidence requires a new registration.
- Absent records yield `unknown` for every use. No backfill or hash lookup
  grants rights. Evidence requires explicit backup and restore permission.
  A changed output requires authorized lossless unpacking. New sharing also
  requires server use, third-party rendering, shared use and distribution of
  the original. The same limits apply to the unpacked file. Only an explicit
  review can clear redistribution in an official pack. These checks do not
  establish legal validity, permission to act as a user or Worker readiness.
- B3 binds each declaration to the exact transfer and checks every file
  before publication. Keep reservation, total quota checks and failure
  handling under the existing store lock. The reservation adds the encoded
  record and distinct additional local blobs to the usual charge per owner
  and registration. Recheck quota including that increment before commit.
  Production writes remain off pending B3 publication and recovery checks.

### F2 backup and retention handoff

The [backup boundary](../deploy/scripts/backup-boundary.mjs) uses the same
inventory for capacity, snapshot leases, copying and restore verification.
For ready and disabled IDs it checks saved selections, the stored declaration
and each `font_registration_blobs` role against the registration. Original,
output, unpack options, licence text, supporting documents and evidence use
`fonts/<sha256>`. The upstream artifact pin alone requires no local bytes.
Keep each registration and its rights in SQLite. Only files with matching
hashes and sizes share a manifest entry. Verification rejects missing or
changed files. Older schemas use the output query. An absent font list still
leaves live font storage untouched when the snapshot requires no files.

B3 must reserve all references before publishing the first file and keep the
registration in staging until all files are durable and verified. Unfinished
and deleting rows can have missing files and do not add files to a backup.
[Collection](../packages/database/src/font-cleanup.ts) defers the whole ID
for a lease on any role or a Job or revision pin. Under the snapshot guard
and SQLite write lock it captures the references before the cascade, checks
all remaining registrations in every state and syncs the directory before
commit. A retry reads the references again, tolerating files already removed.

After interruption, retry startup on the same release. Earlier binaries reject
the new schema. Return only by stopping writers and restoring the verified
pre-upgrade release, database and storage together. Keep the migration ledger
intact and repeat the normal integrity, foreign key and storage checks.

### Font update records

[FontUpdates](../packages/database/src/font-updates.ts) has no production
writer. The migration creates empty tables. A target belongs to one owner
and one reviewed provider item or official pack. External intake, normal
updates and security updates each start disabled. No source-wide wildcard,
manual registration or unsigned transfer qualifies. An optional hold fixes
the entire source or pack pin, including the digest. Security requests
always fail until a verifier can authenticate a signed link between a
specific issue, affected version and fix. Pack provenance alone cannot do so.

- Pass the Update Manager's `updop_` ID and `apply` or `automatic-apply`
  type. Use its daily scheduled refresh. Normal automatic admission consumes
  one week from the start of an attempt, even on failure. No second timer,
  host lock or privileged operation is installed. SQLite serializes policy
  changes and admission by target revision and permits one running font
  operation. History shows the latest 50 operations per target.
- Pin the exact version at admission. For a pack supply B14's ordered file
  plan. A conflicting version, changed membership or reuse of a successful
  version fails. See the [operation fixtures](../tests/font-updates.test.ts).

### Hidden registration and selection (B16)

1. Pass 1–16 restricted inspection results, reviewed sources and licences,
   a local blob reader, cancellation and a current authorization check to
   [RendererFontStore.stageUpdate](../packages/renderer-core/src/font-store.ts).
   Only internal callers can supply these inputs. The store generates private
   IDs. `FontUpdates.stage` reserves them with their evidence and binds the
   ordered set to the running operation in one transaction. Existing IDs
   cannot be adopted. Quota includes the additional evidence and files.
2. The store writes and verifies every distinct local blob through the
   existing publication path. `finishStage` commits the complete set as
   `ready` under the staged role. Backup includes these files. Incomplete
   reservations remain in staging and may have missing files. The operation
   protects both states from collection. On interruption the Manager must
   reconcile the running ID under its mutation lock, record `interrupted`
   and retry with fresh IDs and revision. Failure unbinds and marks the set
   for backup-aware cleanup in one commit.
3. Only an active success is available for new selections. Ordinary list,
   lookup, diagnosis, sharing and export enforce the same rule. Registrations
   outside updates keep their existing behaviour. Saved Job and revision
   pins, retries and inherited selections may refer to earlier successes.
   The existing disabled checks still apply. Switching never copies a scope,
   re-enables a font or rewrites a pin.
4. `switchSelection` requires the operation, target revision, expected active
   operation and a trusted [Worker adapter](../packages/database/src/font-update-readiness.ts).
   Its synchronous `current` check must cover authorization, live lease and
   verified cache for the requested Runtime and engine. The adapter must
   authenticate a fresh challenge and load each exact registration and face
   in order. Check the nonce, lease, cache digest, ID, scope, output hash and
   size, face, Runtime digest and engine. The earlier of lease expiry and five
   minutes ends the attempt. Recheck every durable blob outside the write
   lock. Revalidate the operation, owner, rights, active set and lease inside
   the same write transaction that rotates visibility. No load result is
   persisted or reconstructed from a backup.
5. Rollback requires the exact last good operation and another verified load.
   The replaced success remains retained for pins. Its registration digest
   becomes SHA-256 of `rolled-back:` followed by the original lowercase digest.
   Validation recomputes both values to skip that generation when restoring
   the previous good order. Rollback advances the target revision. The
   [switch fixtures](../tests/font-update-switch.test.ts) simulate Worker
   replies and interleave separate SQLite connections.

### Before enabling writes

1. Connect the Manager's existing schedule, mutation lock, journal and
   restart recovery to an authorized unprivileged writer. Recheck the
   source allowlist, actor, quota, rights and target revision under lock.
   Keep confirmation as the default for enabled sources. The Manager has
   no new database, font storage or Worker permissions.
2. Supply an authenticated restricted Worker adapter with a non-reusable
   lease and a verified cache bound to the admitted plan. Confirm the lease
   authority, timeout and supported Runtime and engine combinations. Recheck
   each combination before reporting usable faces. The active pointer alone
   cannot establish current availability after a restart or Runtime change.
3. Persist and verify manifests, release pins, inventories, proofs and
   dependencies. Include those files in inventory, leases, restore and
   collection under the same locks. The stored plan digest cannot replace
   those bytes. Invalidate restored readiness, rebuild disposable caches
   and repeat access, integrity and Worker checks before use.
4. B19 must track when the final reference disappears before applying the
   30-day grace period. Keep older successes protected until that accounting
   and interrupted cleanup are covered. Always preserve last good, Job,
   revision and backup pins.

## B6 local catalogue and source boundary

[Local catalogue](../packages/renderer-core/src/font-catalogue.ts) is an
internal in-memory snapshot. There is no production registry, scheduler,
network route or durable cache. Missing enablement disables every source.
Only trusted adapter code may supply a complete snapshot of
`ReviewedFontRecord` values. The schema validates shape. It cannot establish
who published an asset, who reviewed it or whether its licence permits a use.

- B7–9 must independently approve publishers, paths, versions, evidence and
  expected results. Keep immutable reviews across refreshes. Never repoint
  an existing item and version, including its archive member. Reject a
  conflicting refresh and keep the last verified snapshot. Bound input
  before decoding. The index accepts up to 4096 rows and 8 MiB of encoded
  records. A duplicate pin, inconsistent size, conflicting destination,
  ambiguous archive path or invalid row invalidates the snapshot.
- Reviewed relative paths use Google Fonts under the pinned commit in
  `google/fonts`, Debian under `deb.debian.org/debian/pool/main/`, or the
  exact vetted GitHub owner, repository, release tag and asset. GitHub
  also requires the reviewed relative asset path at
  `release-assets.githubusercontent.com`. Only a single 302 or 307 there
  may carry a transient query. Fontsource provisionally uses versioned
  `@fontsource` or `@fontsource-variable` files under `cdn.jsdelivr.net/npm/`.
  Confirm that delivery origin and the GitHub path format before enabling.
  Official metadata, signed Debian indexes and expiry, publisher checks,
  licence documents and subset verification remain adapter responsibilities.
- F3 constructs a fresh actor view with `localFontCatalogue(snapshot)(authorize)`.
  Bind authorization to the authenticated principal, scopes, live source
  policy, intended uses and operation. Return `hidden`, `read`, `acquire`
  or undefined for an unresolved decision. Pass `matches(item.name)` as
  request catalogue evidence and `reviewed` as the preparation lookup.
  Matching uses the same filename, family and PostScript aliases as diagnosis.
  Keep all visible versions, faces and engine conflicts. Uncertain reads or
  over 64 visible entries return an empty incomplete page. Never serialize
  internal reviews or share views between actors. Recheck the full charge
  under the store lock, including options, metadata and evidence.
- Only a claimed, authorized operation may call `acquire(pin, signal)`.
  Bind its authorizer to the current plan and cancellation. This returns
  verified outer bytes, exact member or null, entry and expected output
  for isolated intake. B5 must enforce one regular member, exact spelling,
  original size and digest, then verify the inspection output. Never expose
  a shared archive to the requester. No host parsing or extraction occurs.
- F2 keeps independent retention and operation records. Use the same full
  pin for repair. A verified download establishes neither registration nor
  Worker readiness. The process allows one active transfer, 24 starts per
  rolling minute including redirects and retries, 30 seconds total and
  32 MiB per artifact. A 502, 503 or 504 permits one retry after one second.
  Retry-After on those responses or a 429 imposes an origin cooldown instead.
  Only the last verified direct response with a strong ETag can satisfy a
  matching conditional request. Recheck cached bytes. Do not rely on this
  volatile cache for recovery, retention or proof.
