# Internal font contract for v1.13

The schemas in [@latex-renderer/contracts/font-supply](../packages/contracts/src/font-supply.ts)
define the handoffs below. Local diagnosis, the [restricted reader](font-inspection.md)
and pack verification use them internally. Product intake still uses the existing store.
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
- Move in-process inspection into the existing networkless sandbox. The parser and Worker accept TTF, OTF and TTC only. Rename OTC to TTC unchanged. Only lossless WOFF/WOFF2 unpacking may change bytes. Keep tool, options and both hashes. The host validates sizes, hashes and reported metadata.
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

## B21 read-only HTTP check

Web, internal and public `POST /fonts/check` accept an optional `diagnosis`
object on either existing input. Omit it for the original report. The API
client accepts both forms of response. The MCP input and output schemas
remain unchanged. Browser session and CSRF checks, both API read scopes,
Source and revision ownership, and registration visibility still apply.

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
simulate Worker replies. B3 still needs the restricted handoff and real cache
and load adapter. B15–16 must enforce cross-process exclusion, resource admission,
fresh access and rights checks, registration through F1 and atomic activation.
Confirm memory limits with both generations and Worker copies present. B17
owns repair in place and B19 owns durable retention and restore.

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
- B3 must verify all bytes and bind each declaration or review to the exact
  input before publication. Keep reservation, total quota checks and failure
  handling under the existing store lock. The reservation adds the encoded
  record and distinct additional local blobs to the usual charge per owner
  and registration. Recheck quota including that increment before commit.
  Keep production evidence writes off until F2 protects these blobs.

### F2 backup and retention handoff

Join `font_registration_blobs(font_id,role,sha256,size)` to the snapshot's
registrations. It includes every output (also legacy), plus original, options,
license, evidence and document references when present. Multiple roles or IDs
can point to one blob. Preserve all registration records and deduplicate only
the file list after checking sizes. The source artifact pin alone does not
require a local file. Use the old query for snapshots without the view.
Keep staging references during publication. Before collecting a registration,
save its blob list under the write lock. Deleting the parent cascades to its
evidence. Check every remaining role, retained ID, pack and backup lease under
the same guard before unlinking any digest, including a legacy output.

After interruption, retry startup on the same release. Earlier binaries reject
the new schema. Return only by stopping writers and restoring the verified
pre-upgrade release, database and storage together. Keep the migration ledger
intact and repeat the normal integrity, foreign key and storage checks.

[Backup enumeration](../deploy/scripts/backup-boundary.mjs) covers only ready
and disabled registration hashes. [Cleanup](../packages/database/src/font-cleanup.ts)
checks only registration references before unlinking. Before enabling new
writes, extend snapshot protection, enumeration, cleanup and restore verification
together for retained originals, outputs, options, evidence, documents, inventory,
manifests and proofs. Reuse `fonts/<sha256>` for stored blobs. Preserve old snapshots
including absent font lists. Check references and hashes after restore, then
rebuild disposable indexes and caches and repeat load checks before use.
