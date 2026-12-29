# Internal font contract for v1.13

The schemas in [@latex-renderer/contracts/font-supply](../packages/contracts/src/font-supply.ts)
define the handoffs below. Nothing consumes them in the running product yet.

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
- Deduplicate bytes only. Charge the owner and bind declarations, evidence, rights and scope to each registration. Review terms, exceptions, reserved names and notices per version. Unknown rights grant no new use. Require backup and restore for new persistent registrations, plus original distribution and shared use for sharing. Apply restrictions to outputs too. Preserve legacy selections and declarations.
- F2 stages new IDs. Registered `ready` becomes `usable` per Runtime digest, engine and face after access, integrity, cache and Worker load checks. Switch new selections atomically. Protect the last good set, `font_versions`, `job_fonts` and `revision_fonts` pins. Repair only identical hashes.
- F3 keeps `fontReportSchema` unchanged. `select.candidate` indexes visible candidates, `acquire` names one catalogue face and `tex_environment` gives local guidance. Conflicts require a choice. Dynamic or log-only evidence cannot trigger acquisition. External access starts disabled, then defaults to confirmation. No substitution. Pin only new Jobs or revisions. Keep PDF observations separate.

## Official pack wire format

1. `manifest.json` is exactly `officialFontPackManifestBytes` for `official-font-pack-v1`. Encode the strict schema output with ECMAScript `JSON.stringify` in declaration order recursively, arrays in supplied order, UTF-8 without BOM, normalization, extra whitespace or final LF. Cap input at 1 MiB before decoding. Require fatal UTF-8 decoding and byte equality after re-encoding, rejecting duplicate keys and alternate spellings. [Fixture](../tests/font-supply-contract.test.ts) fixes the bytes.
2. Pin each immutable pack by ID, stable X.Y.Z version and lowercase SHA-256 of those bytes. Reject conflicting pins, cycles and missing dependencies. Require an exact allowed Runtime digest. `sourceCommit` and `tools` describe the pack build. Each file records its own version and upstream pin. Only reviewed files explicitly cleared for pack redistribution qualify.
3. Attest the single subject `manifest.json` and its SHA-256 with GitHub Artifact Attestations (SLSA provenance v1). Keep one detached Sigstore bundle in `PROVENANCE.jsonl`. Store its raw hash and size beside the subject as `FontPackAttestation`. Verify against independent release pins and trust roots from the verified application release. Never accept pack-supplied roots. Offline checks cannot establish current revocation status.
4. Proposed pins for owner approval are `n624-dev/latex-renderer`, `.github/workflows/font-pack-release.yml`, `refs/tags/font-pack/<id>/v<version>` and the expected 40-hex source commit. Deny self-hosted runners. [Release verification](../deploy/scripts/release-attestation.mjs) currently fixes the server workflow and server tag syntax. Share its verification policy later with separate fixed pins. Keep official installs disabled until then.
5. Supply raw blobs at `blobs/sha256/<lowercase hex>` for the SPDX 2.3 JSON inventory, each original, UTF-8 licence text, evidence and accompanying documents. `source.artifact` is provenance only. No paths come from labels. Require one size per digest, verify every size and digest including cached bytes, and fetch only missing or damaged blobs. The detached proof and manifest sit outside this set. The unsigned [font-pack-v1](font-manager.md) LF-framed transfer remains a separate administrator operation with no official fallback.

## Persistence mismatch

[Backup enumeration](../deploy/scripts/backup-boundary.mjs) covers only ready
and disabled registration hashes. [Cleanup](../packages/database/src/font-cleanup.ts)
checks only registration references before unlinking. Before enabling new
writes, extend snapshot protection, enumeration, cleanup and restore verification
together for retained originals, outputs, options, evidence, documents, inventory,
manifests and proofs. Reuse `fonts/<sha256>` for stored blobs. Preserve old snapshots
including absent font lists. Check references and hashes after restore, then
rebuild disposable indexes and caches and repeat load checks before use.
