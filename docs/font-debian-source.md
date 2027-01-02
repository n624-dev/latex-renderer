# Debian main font intake

[debianFontSource](../packages/renderer-core/src/font-debian-source.ts) is
an offline adapter that requires explicit enablement. It has no network,
installation or storage step. The [production fetcher](font-fetch.md#debian)
requires [host trust and index inputs](font-fetch.md#debian-inputs). Never expose a policy, archive, internal path or raw error to a client.

## Independent verification and trust refresh

Supply one immutable policy per suite, codename and binary index architecture.
Obtain the single public key from an independently verified archive keyring.
Review its SHA-256, primary and signing fingerprints, bindings, expiry and
revocation information separately from the mirror. Pin all three identifiers
in the application trust record. Never take a key, replacement fingerprint,
clock or review from the release being checked. Set `trustExpiresAt` no later
than the next required trust check or either key's expiry. All policy times
are Unix milliseconds. Offline verification cannot discover a new revocation.

Check up to 64 supplied B6 records. Each item identifies one exact member under
`usr/share/fonts/`. Pin the binary name, package architecture, complete
Debian version in `entry.source.version`, pool path relative to
`pool/main/`, artifact, member, original, output, faces, optional licence metadata
and charge. Keep the font version in `entry.version`. Only the package
filename omits a version epoch. Use separate item IDs for members sharing
one package. The index cannot grant rights or add items.

## Verification and handoff

1. Call `refresh` with original bytes and exact paths under `dists/<codename>/`.
   Supply either `release` and `signature` for `Release` and `Release.gpg`,
   or `inRelease` for `InRelease`. Never mix forms or retry a failed signature
   with another form. The [shared verifier](../deploy/scripts/verify-detached.mjs)
   imports one public key into a fresh private home with key retrieval off.
   Require a single headerless ASCII-armored signature, the pinned primary
   and signer, and SHA-256, SHA-384 or SHA-512. Detached signatures must be
   binary document signatures. For cleartext signatures require one matching
   `Hash` header, LF framing, no trailing horizontal whitespace or dash escapes
   and no surrounding material. Parse only the separate `gpgv --output` bytes
   after an exact match to the body. `releaseSha256` always covers the payload.
   `signatureSha256` covers the whole InRelease or the detached signature file.
   Limit key and payload to 1 MiB each and signature armor to 64 KiB. Each
   GnuPG command has ten seconds, with 64 KiB limits on status and diagnostics.
   The home is removed on exit.
2. Require Debian origin and label, exact suite and codename, main and the
   chosen architecture. Require canonical UTC `Date` and `Valid-Until`.
   Enforce the trusted `minimumReleaseDate`, signature time between release
   and verification, and the earliest of signed expiry, seven days from
   release, signature expiry and trust expiry. Reject older releases and
   different payloads at the same date. A rejected refresh
   leaves the previous snapshot subject to its original deadline.
3. The [index reader](../packages/renderer-core/src/font-debian-index.ts)
   requires one signed SHA-256 and length for the exact plain
   `main/binary-<architecture>/Packages`. Pass `packages` with this path under
   the same directory and either `bytes` (64 MiB) or a synchronous iterable
   `chunks` (256 MiB total, up to 65,536 nonempty chunks of at most 1 MiB).
   The disposable host already uses APT's helper on its verified lists.
   Supply that plain output offline. The adapter runs no APT command or
   decompressor and takes no trust from the host's digest or keyring.
   It hashes and scans the same private bytes in a one-paragraph buffer.
   Nothing is published until EOF, signed length, digest and freshness pass.
   Scan at most 100,000 LF-framed paragraphs of 128 KiB and 256 lines each.
   Long `Depends` and `Provides` lines may use the paragraph budget.
   Each reviewed `fonts-*` binary must occur once in section `fonts` with
   its exact version, pool filename, size and SHA-256. Check the source
   directory against the source package. Require amd64 or arm64, allowing
   `all` only as an explicit package pin. No component fallback.
4. Create a fresh `forActor(authorize)` view after every accepted refresh.
   Bind the [B6 authorizer](font-supply-contract.md#b6-local-catalogue-and-source-boundary)
   to the current policy, actor and claimed operation. Recheck those
   conditions through publication. `acquire(pin, file, signal)` checks
   the exact pool path and a private copy of the opaque package (32 MiB
   maximum). Pass `bytes` and the remaining three fields together to
   [B5 isolated inspection](font-inspection.md#b5-archive-inspection).
   Only that reader can establish member presence and font structure.
   Never install the package, open its control archive or run its scripts.

## Offline B11 preparation

Use [prepareDebianFonts and debianPreparationAdmission](../packages/renderer-core/src/font-preparation-supply.ts)
only with recorded inputs. On each service construct an independent B8
source, verify the signed metadata locally and keep that instance alive.
Never reconstruct it from a receipt. Each preparation captures a view of
one accepted refresh. A successful refresh invalidates outstanding views,
even if the same files were submitted again.

1. The [review authority](../packages/renderer-core/src/font-debian-review.ts)
   must independently approve the complete catalogue, exact full pin and
   current signed snapshot. On every read require `complete: true`,
   `revoked: false`, the review window in Unix milliseconds
   (`observedAt` inclusive, `expiresAt` exclusive), the pin, `reviewSha256`,
   `snapshotSha256` and the highest accepted Release `date` and
   `releaseSha256` for this target. Both Release fields must match exactly.
   Withdraw approval on gaps, trust rotation, cancellation or revocation.
   Never use stored GitHub or Fontsource reviews, the request, a slot, a
   receipt or a download as approval. The operation owner must separately
   authenticate the preparation, lease, selected pin and credential on both
   services.
2. The internal `debianPreparationView` computes comparison values.
   `binding(pin)` uses B6's SHA-256 of the parsed record and of the JSON
   member string. The snapshot digest covers the target, Release date,
   payload digest, effective expiry, signed evidence including the signature
   and index pins, trust expiry, minimum Release date and the digest of all
   ordered reviews including binary names and architectures. Local check
   times can differ. Compare with independently retained values. Never
   approve the live result by echoing it. Keep literal paths server-side.
3. Supply the independently approved inspection and raw B3 frame digest
   through `expected(pin, reviewSha256)` on both sides. The signed index
   establishes neither the member nor the inspection, licence or intended
   uses. Missing evidence, incomplete or conflicting catalogue pages,
   a different member or a second file block preparation. Only Debian main
   may be enabled. Automatic acquisition is refused.
4. Follow the [durable B11 protocol](font-supply-contract.md#durable-b11-handoff).
   The common deadline must fit the credential grant, review and B8
   validity windows. After explicit confirmation and a committed hold,
   check the complete content budget and supplied licence evidence.
   Only then call the synchronous local `readPackage(signal)` once. Pass
   its recorded path and opaque bytes to B8 `acquire`. Do not supply the
   package in the evidence map. The API compares the handoff to the live
   approval before issuing the [single inspection claim](font-inspection.md#one-inspection-approval).
   Deliver only its UUID to the Worker. The Worker recomputes the plan,
   checks the hold and consumes the claim before the restricted B5 reader
   runs. The host never extracts a package. Only verified registration
   roles enter private staging. Cancellation or failure spends the committed
   preparation and releases any unexchanged hold.

## Outstanding evidence

Before activation, the owner must approve the targets, pins, refresh interval,
pinned versions and limits. Bind the returned
receipt to its reviews and retained evidence. Preserve item and version
bindings across replacements. Stage an independently verified replacement,
reverify it and invalidate old authorizations on rotation or revocation.

## Release history

Configure the same durable application database for every resolver.
The download resolver requires it. For the offline adapter pass it as
`database` in the trusted policy. An isolated offline fixture without a
database retains history only for its lifetime.

The verifier checks the saved date and payload digest by codename before
reading Packages. After validating the complete index, it advances the row
in one conditional write outside the registration transaction. A competing
newer date wins. Equal dates require identical payloads. Previously issued
handles check the current row again before use. Cancelling registration,
changing keys or switching architectures cannot lower the stored date.

Back up and restore the complete database. The later of the restored date
and the independent `minimumReleaseDate` is the lower bound. The digest
check still applies at the stored date. When no row exists the configured
date applies. A backup cannot recover newer observations. Set a trusted
floor before resuming, as described in the [migration guide](../MIGRATIONS.md#migration-072-debian-font-releases).

The [offline cases](../tests/font-debian-source.test.ts) simulate verifier
claims and the [index tests](../tests/font-debian-index.test.ts) use synthetic
plain data. [Linux CI](../tests/verify-tex-upstream.test.ts) exercises both
signature forms with disposable keys. These cannot establish that an actual
suite supplies one compatible signature, the required `Valid-Until`, matching
label and plain index entry, or that the host retained those exact bytes.
Multiple signatures, absent or expired deadlines and compressed input remain
unsupported. Confirm formats, index size and scan time, keyring refresh,
package layouts and restricted inspection on both architectures. These offline
cases do not establish that the target host can download a package.
