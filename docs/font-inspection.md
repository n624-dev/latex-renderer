# Restricted font inspection

B2 provides [inspectFontIsolated](../apps/renderer-worker/src/font-inspection.ts)
for one TTF, OTF or TTC (including OTC saved as TTC) at a time through the store and Worker handoff.
The Worker must already have admitted the local Runtime and acquired the
engine lease. The function accepts trusted Worker settings, a simple filename,
a buffer and an abort signal. It takes a private copy before the first await.
Only the format and length reach the command line. Neither a document nor a
font can select a path, executable, daemon, registry or output directory.

## Isolation and verification

The dedicated Worker uses its local rootless socket and a pinned local image
ID with pulls disabled. It reuses renderer isolation, seccomp, process limits
and verified removal. The fixed container name limits concurrency to one per
daemon. A unique attempt label allows recovery of a lost create reply without
stopping another attempt. Cancellation during a control command waits for
that bounded command to settle. During transfer it kills the attached CLI.
Release the slot only after attempting cleanup by container ID. Unverified
removal fails the inspection.

The renderer image supplies Debian's timeout executable. Three read-only file
mounts supply the Worker's Node executable and the compiled reader and parser
from the same release. There is no shell, package installation, storage mount
or writable output. The [reader](../packages/renderer-core/src/font-inspector.ts)
checks its user, capabilities, no-new-privileges, seccomp, root mount, network
interfaces and cgroup v2 limits before reading stdin. Missing prerequisites
fail closed. The limits are 32 MiB of input, 32 faces, one CPU, 32 processes,
at most 512 MiB of RAM with no swap and 60 seconds. Lower Worker RAM and
time limits apply. Verified cleanup has its own existing deadline.

The [same structural parser](../packages/renderer-core/src/font-structure.ts)
checks the signature against the format and retains the unsigned OS/2
`fsType` on every face. Nonzero values do not prevent registration. For TTF,
OTF and TTC the only success output is one UTF-8 JSON object with fields
`format`, `size`, `sha256`, `faceCount` and `faces` in that order. The Worker
caps stdout at 512 KiB and discards up to 16 KiB of stderr. Excess output,
failed input transfer, abnormal exit or invalid metadata rejects the result.
The [verifier](../packages/database/src/font-inspection-result.ts) checks
the whole frame against the requested format, local byte count and SHA-256,
and the length of the validated face array. The host relies on the isolated
parser for structural facts. It never reads font tables to confirm them.
The returned bytes are the original snapshot. Both blob references are
identical, `unpack` is null and `fontEngines` sees every face. No result
confers rights, registers a font or establishes Runtime loadability.

## Embedded metadata

Every name record must point inside its table, even for unsupported encodings
and ignored IDs. The 2,048-record limit, language-tag checks, required family,
style and PostScript names and the 1,024-byte name limit still apply. The
reader decodes only the selected Unicode records. An absent, invalid or
oversized ID 5 yields an empty `faces[].version`. A missing version in an
older inspection is read the same way.

ID 13 supplies optional `licenseText` and, when recognizable, a literal
`licenseName` of up to 128 UTF-16 units. A title or URL alone supplies no
body. Ignore ID 14 and never resolve links. Descriptions are untrusted plain
text and may be incomplete. Allow tabs, CR and LF, reject other controls and
format characters. Omit the whole description above 24 KiB of UTF-16BE,
12 KiB of UTF-8 or when it takes a serialized face beyond 16 KiB minus
256 bytes. This reserves envelope space for every face in a 32-face load.

The store charges the serialized faces in the existing immutable registration.
Keep top-level declarations separate. On a fresh load or repair of identical
pinned bytes, compare all structural fields and every recorded metadata value.
Do not backfill missing fields in old registrations, revisions or Jobs.
Failed builds with an explicit embedding refusal carry diagnostic type
`font-embedding-restricted`. This is a log observation only.

## Web fonts and OTC

B4 adds `inspectFontSupplyIsolated` under the same admission, lease, journal,
mounts and deadlines. This internal path has no production caller. Supply
a trusted declaration with original filename, version, blob and optional licence
evidence, or the direct B6 acquisition fields `entry`, `member: null` and
`output` alongside the bytes. The [shared verifier](../packages/database/src/font-supply-inspection.ts)
snapshots the record and verifies the original before Docker. For a review,
the artifact must match that original and the output must match its pin,
ordered faces and engine eligibility. Archive members use the B5 path below.
Validate the format and unpack options before opening either web format.

- [WOFF](https://www.w3.org/TR/WOFF/) accepts stored and zlib tables.
  [WOFF2](https://www.w3.org/TR/WOFF2/#table_dir_format) accepts one Brotli
  stream. The mounted Node supplies both codecs. Wrapped collections,
  signatures, optional metadata and private blocks stay outside this profile.
- Require at most 128 tables, exact declared and computed lengths, bounded
  decompression with no trailing stream data, and at most 32 MiB of SFNT.
  WOFF and null-transform WOFF2 rebuild the directory, padding and checksum
  adjustment in physical and directory order respectively.
- For TrueType transforms, check the paired `glyf` and `loca` flags, glyph
  stream sizes and `hmtx` bearing flags. Cap the expanded stream separately
  at 32 MiB. Only inside the restricted reader, pass the original to the
  [Debian decoder](../renderer/PROVENANCE.md#woff2-inspection) by pipe.
  Its fixed memory sink allows 32 MiB, independent of the declared SFNT
  size. The subprocess has 30 seconds within the existing outer deadline
  and shares the container memory limit. Both file size limits must be zero.
  Missing tools and abnormal exits fail closed. No scratch files are needed.
  Glyph encoding and padding can change. Compare every unchanged table
  byte for byte except the checksum adjustment, inspect the complete output
  like a direct TTF and retain the entire original separately.
- OTC uses the existing TTC checks on the same bytes. Only the TeX filename
  ends in `.ttc`. Preserve the original name in the acquisition evidence
  and `originalFilename`. Local uploads keep it in `font_collection_names`.
  Reject collisions before publishing any files. There is no
  second payload or unpack record.

The reader sends a space-separated ASCII receipt (4 KiB maximum), LF,
the usual output frame (512 KiB maximum), LF and the exact web font output
bytes. Receipt fields are recipe version, input format, length, SHA-256,
Node version, codec version (a dash for OTC), output format and one
`glyphCount:cmapSha256` per face in order. Only transformed WOFF2 uses
recipe 2. Between the output format and the single glyph record it adds
the transform set, signed snapshot timestamp, Debian versions of `libwoff1`
and `libbrotli1`, and the adapter SHA-256. The host checks the receipt
and rehashes the payload. Retain `originalBytes`, `bytes`, the exact
`optionsBytes` when present, `provenance`, `inspection` and `glyphs` together.
The count includes unmapped glyphs. A character-map digest identifies the
inspected subset and makes no coverage or shaping claim.

Before publication, B3 must bind these results and the supporting files
to the registration, account for every blob and recheck
authorization and quota. Do not pass the extended frame through the legacy slot.
The [restricted fixtures](../tests/font-inspection-restricted.test.ts)
compare null-transform outputs byte for byte and repeat transformed
decodes, checking metrics, variation, character maps and face evidence.

## B5 archive inspection

Call [inspectFontArchiveIsolated](../apps/renderer-worker/src/font-inspection.ts)
under the same admission, lease, journal and cancellation rules. One restricted
invocation shares the existing 60-second and 512 MiB ceilings across the archive
and every font. This internal path has no production caller.

- For manual ZIP, supply a trusted declaration with a simple `.zip` filename,
  version, `original` for the whole ZIP and optional licence evidence applying to every
  font. No member selector is accepted. All font files must pass. Basenames
  must meet the usual filename rules and the resulting TeX names must be
  distinct even across directories.
- For [B6](font-supply-contract.md#b6-local-catalogue-and-source-boundary),
  pass the bytes and the exact remaining fields of the authorized acquisition.
  Only `github-releases` selects reviewed ZIP and only `debian-main` selects
  Debian. Never construct a review from a client request. B7–9 still own
  publisher, signature, expiry and source policy checks.
- The [shared verifier](../packages/database/src/font-archive-inspection.ts)
  snapshots the declaration or review and checks the outer size and SHA-256
  before Docker. A binary stdin prefix contains that digest and, for a review,
  SHA-256 of the exact UTF-8 member spelling, original digest and four-byte
  original length. Only mode and outer length reach the command line.
  The [reader](../packages/renderer-core/src/font-archive.ts) verifies the
  artifact again, scans all entries and binds exactly one reviewed regular
  member by name digest, size and hash before any WOFF decoding. The Worker
  compares the returned spelling literally and rechecks original and output
  bytes, faces and engines against the review.

### Accepted archives

- The [ZIP reader](../packages/renderer-core/src/font-zip.ts) accepts classic
  single-disk stored or raw DEFLATE entries, optional signed data descriptors
  and extended timestamps. Require directory order to cover every local
  record exactly. Check headers, names, attributes, lengths, compressed stream
  end and CRC even on unselected entries. Reject comments, other extra fields,
  encryption, split and ZIP64 records. Cap the artifact and individual files
  at 32 MiB, expanded bytes at 64 MiB, entries including directories at 64
  and manual fonts at 16. Each inflation is capped by the verified remaining
  budget and its entry length. Count actual bytes and separately cap the
  inspected batch at 64 MiB.
- [Debian](../packages/renderer-core/src/font-debian.ts) accepts the fixed
  three-member ar envelope with `debian-binary` version 2.0. Skip the bounded
  control member as opaque bytes, including maintainer scripts. Only the
  internal data member can use plain TAR, simple gzip or XZ. The local image
  already supplies `/usr/bin/xz` from `xz-utils`. Run it by pipe with fixed
  arguments, an empty environment, one thread, 64 MiB decoder memory and a
  30-second deadline. Cap actual data including headers and padding at 64 MiB.
  Allow up to 256 short GNU or ustar regular files and directories with valid
  checksums and zero padding. A consistent leading `./` is package framing.
  Review the exact spelling after that prefix. Reject mixed forms, links,
  extensions, sparse entries, Zstandard and trailing records. No standalone
  TAR input, filesystem extraction, shell, package manager or script execution.
- Only Debian data may also contain opaque `changelog.Debian.gz` and
  `changelog.gz` directly under `usr/share/doc/<package>/`. The single
  package component must match `[a-z0-9][a-z0-9+.-]{1,254}`. Each must be
  a regular non-executable file of 20 bytes to 256 KiB with the gzip magic,
  DEFLATE method and zero flags. The usual path, duplicate, TAR checksum,
  padding, entry count and aggregate byte checks still apply. Skip these
  files before font selection. Never inflate them, trust their claimed
  expanded size or return them as members. Both ZIP modes reject them.
- Both walks reuse the Source path and collision checks, including implicit
  parents, depth 10 and Unicode normalization. Refuse backslashes, ambiguous
  names, executable files, nested archives and special files. Apart from the
  Debian exception, admit only supported font signatures and small UTF-8
  accompanying texts such as licences and README files. Check each proposed
  artifact for unsupported metadata or links before enabling its review.

### Hosted isolation handoff

Keep the three existing mounts. Archive modes also need the read-only
compiled files `font-archive.js`, `font-zip.js` and `font-debian.js` from
`packages/renderer-core/dist` and `source-path.js` from `packages/shared/dist`,
all from the same release under `/work`. In the hosted rehearsal the limits
probe checks all seven read-only binds against their guest hashes and checks
the image's executable `/usr/bin/xz`. The [archive fixtures](../tests/font-archive-restricted.test.ts)
then use the compiled Worker on each exclusive daemon. The transformed ZIP
member must reproduce B4's original, output and options. The reviewed XZ
member must match the checkout's `Axis.ttf`. Require raw and gzip data members,
opaque changelogs, exact reviewed paths, hostile ZIP and Debian rejections
including damaged XZ, unchanged inputs and cleanup after each attempt.
Check release assembly and actual service visibility separately before use.
The [frame fixtures](../tests/font-archive-inspection.test.ts)
use opaque data and need no daemon.

The reply starts with a one-byte count. Each record has big-endian lengths
for member name (2 bytes), original (4) and inspection response (4), then
32 digest bytes, UTF-8 name, original and unchanged B3 or B4 response.
Budget for a manual reply of up to 137 MiB on the Worker plus private
input and result snapshots. Measure peak memory and latency before admission.
Keep `artifactBytes` and outer `provenance` private alongside each verified
`files` result, including member spelling, per-file provenance, original,
output and any B4 options and glyph evidence. Never expose a shared artifact.
Discard the entire batch on failure. Do not send this frame through the
legacy slot. Publication, evidence reservation and retention remain separate.

## Store and Worker handoff

The [Admin API](../apps/admin-api/src/server.ts), [Internal API](../apps/internal-api/src/server.ts)
and [Worker](../apps/renderer-worker/src/index.ts) bind `fontInspection`
at startup using the distinct local accounts `latex-renderer` and
`latex-render-worker` in `/etc/passwd`. An unavailable or ambiguous identity
disables transfers. There is no environment switch or client field.
The [store](../packages/renderer-core/src/font-store.ts) configured
with the expected Worker UID uses the handoff for direct and streamed uploads
and unsigned imports. No failure can select the legacy parser.

1. The store holds the existing buffered intake slot until publication or
   failure. The 120-second upload budget covers queueing, body intake, every
   reader and publication. Existing progress and body deadlines still apply.
   The store checks the LF declaration or canonical unsigned `font-pack-v1`
   manifest, including member hashes, 16 files and 32 MiB in aggregate.
2. The [API](../packages/renderer-core/src/font-dispatch.ts) locks and publishes
   one request in the slot. It contains a random UUID, absolute expiry, digest
   of the entire transfer and ordered filenames, sizes and digests. Its lock
   dies with the API. The [wake socket](../deploy/scripts/worker-demand.mjs)
   carries only the existing hint. The waiting API repeats the hint on idle
   installations to cover lost notifications and a racing idle exit.
3. The [Worker](../apps/renderer-worker/src/font-intake.ts) checks the fixed
   intake slots for live requests, including during maintenance activation.
   It rechecks the chosen digest after normal claim, resource and Runtime
   checks. It holds Runtime protection and the engine lease across the
   batch. The [file checks](../packages/database/src/font-handoff.ts) pin
   directories, reject links, check service ownership, group and modes and
   cap reads. The Worker verifies the transfer and every slice before
   passing individual buffers to the reader. It monitors the request lease,
   expiry, maintenance generation and shutdown.
4. The Worker publishes one result by rename. The first line binds the
   exact request digest. Each following line is a bounded reader frame.
   The API requires Worker ownership, checks each frame against its own
   snapshot and rechecks the transfer before reserving anything. The store
   rechecks authorization, writable state, cancellation and quota including
   metadata. All registrations become ready together. Each keeps its own
   declaration, origin and private scope even when blobs deduplicate.
   This path writes no registration evidence and changes no selection.

## Reviewed direct web font handoff

[dispatchFontSupply](../packages/renderer-core/src/font-supply-dispatch.ts)
uses one buffered B3 slot for one reviewed WOFF or WOFF2 in direct mode.
This internal inspection has no production caller. Direct mode accepts no
declaration, collection, archive, member selector or batch. The original must be the source artifact,
the output must have a different digest and the review must grant unpacking.

1. The trusted operation owner supplies [the same live review](../packages/database/src/font-supply-handoff.ts)
   independently to the caller and Worker. Bind the user, operation, fresh
   one-use claim UUID, approved review digest, observation and expiry times
   in Unix milliseconds, and the exact B6 `entry`, `member: null` and `output`.
   Each synchronous `current()` must check the actor, source policy, approval
   and operation lease. Return nothing on cancellation, replacement or
   revocation. Never recover that authority from the slot or wake hint.
2. Reserve space for the upload, request, journal and maximum reply. The
   earlier of review expiry and the 120-second B3 deadline covers intake,
   inspection and verification. The upload begins with `font-supply-v1`,
   a space, the SHA-256 of the schema-ordered review JSON and LF. Only
   the original follows. The separately tagged request binds the complete
   transfer and one file with a new random B3 attempt UUID on every dispatch.
3. After normal resource and Runtime admission, pass `FontSupplyAdmission`
   to [processFontRequest](../apps/renderer-worker/src/font-intake.ts).
   Combine cancellation with shutdown. The Worker recomputes the header
   from its own review and checks the locked transfer. Its synchronous
   `claim(claimId)` consumes the trusted claim once across
   slots and restarts. Keep the running claim readable through completion.
   Even failure consumes it. An abandoned running file cannot be resumed.
   Only `inspectFontSupplyIsolated` sees the input under the B3 engine lease
   and recovery journal. The standard limits and cleanup checks apply.
4. The Worker rechecks the transfer and writes the request digest and LF,
   the 32-byte SHA-256 of the complete reader response, the 32-byte SHA-256
   of its exact options bytes, then the unchanged B4 response. File ownership
   authenticates the sender. The read cap is 129 bytes plus B4 metadata
   (4 KiB + 512 KiB + two LFs) and the reviewed output size, at most 32 MiB.
   Both sides check live authority during the wait and at completion.
   The caller rechecks its upload, verifies the receipt, output and faces
   against its own snapshot and requires identical recipe bytes by digest.
   Retain the original, output, options, provenance, review digest, inspection,
   engines, glyphs and exact `receipt` and `frame` lines without LF together.
   This grants no publication or load authority.

### One inspection approval

Use the [internal database adapter](../packages/database/src/font-supply-claims.ts)
for direct web fonts and reviewed archive members. The [B11 preparation claim](font-supply-contract.md#durable-b11-handoff)
spends one preparation and holds quota for the whole plan. This approval
spends one reader attempt for one exact file. It reserves no storage and
cannot confirm a plan, start a download or exchange a B11 hold. Keep the
existing B11 direct TTF, OTF and OTC batch separate.

1. At authorization, capture `fontSupplyGeneration(db)`, a fresh server
   operation ID for this inspection and a fixed absolute deadline within
   120 seconds and the review window. Keep all three fixed across retries.
   Each service needs its own trusted `FontSupplyOwner`. Its synchronous
   `current()` must reauthenticate the credential, execution rights, enabled
   source, exact selection, policy and operation lease on every read, even
   under the SQLite write lock. Withdraw the grant on cancellation or loss
   of authority. For a preparation also require the live confirmed or
   automatic B11 plan and its hold. Never run during rendering.
2. Resolve `approved()` independently from current source data. Verify
   the [source evidence](font-supply-contract.md#supplied-github-releases)
   and digest before returning the exact review window, digest and supply.
   Never echo a selection or derive approval from a request, slot, digest
   or receipt. Session and key checks in the adapter are additional guards.
   Render keys need the existing B11 scopes and matching service account.
   For Fontsource only an explicit administrator session selection is in
   scope here. Keep document actions excluded and require B9 authorization.
3. Call `issueFontSupply(db, owner, signal)` once on the API side. Pass the
   returned handle to `dispatchApprovedFontSupply`. If dispatch cannot start,
   call `revoke()`. Convey only the fresh claim UUID through the authenticated
   operation channel to the independently authorized Worker. After normal
   admission, pass `fontSupplyAdmission(db, owner, claimId, signal)` to
   `processFontRequest` on that same Worker connection. Propagate cancellation
   on both sides. The raw dispatch callback remains for protocol tests.
4. The private operation key in `idempotency_records` is global across
   actors. The request hash binds the full review, UUID, owner, credential,
   security versions, operation, deadline and generation. The Worker commits
   pending to spent before calling the reader. Only the winner and waiting
   issuer can continue checking the spent receipt. Acceptance requires a
   spent receipt and fresh authorization. Completion or withdrawal clears
   the resource ID and retains the operation key through ordinary cleanup.
   The 24-hour receipt outlives the grant. A missing row always denies a
   claim and issuance never takes a caller-supplied UUID.

After interruption or a lost reply discard partial results and outstanding
handles. Never reconstruct or retry an operation from a backup. Guided restore
changes the lockdown generation. Replacing the SQLite file also changes the
identity bound at authorization. An in-place rollback that preserves both
cannot be detected here. Keep inspection disabled after unmanaged recovery
until old operations are invalidated. No migration or extra backup files are
required.

[Offline protocol tests](../tests/font-supply-handoff.test.ts) use a simulated
reader. The [guest evidence tests](../tests/ci-font-handoff.test.ts) check
the direct and archive fixture reviews and reject partial or inconsistent reports.
Before enabling this path, collect both native guest results and prove the
independent grant and atomic single-use claim across service restarts under
real admission. Measure peak memory, disk and latency at both size limits,
interrupt each transfer and verify recovery, revocation, slot reclamation
and container removal. Keep production disabled until the operation owner
and publication checks are in place.

## Reviewed archive handoff

Use the same internal `dispatchFontSupply` with opaque outer bytes and
independent live verification on each side. A non-null B6 `member` selects
one exact regular file in a GitHub Releases ZIP or a Debian main package.
Debian names must start with `usr/share/fonts/` after package framing.
The owner checks publisher and package identity, expiry and operation
permissions. Consume the claim atomically across restarts. The internal
[B11 adapter](font-supply-contract.md#supplied-github-releases) connects
the verified source snapshot to private staging for supplied GitHub Releases assets.
The [Debian B11 adapter](font-debian-source.md#offline-b11-preparation)
uses the same handoff after confirmation, a committed hold and B8
verification of one recorded package. Live retrieval, public upload and
manual ZIP selection remain outside both preparation paths.

The same slot, request lock, ownership checks, deadlines, admission, lease,
journal, cancellation and replay rules apply. Both the request kind and
the upload header use `font-archive-v1`. The single file descriptor binds
the outer size and digest under a fixed label (`artifact.zip` or
`artifact.deb`). The header digest binds the whole review including the
literal member, original, output and optional metadata. No path or review is supplied
by the request. Only [the restricted B5 reader](#b5-archive-inspection)
opens the archive or parses fonts. Both services verify the outer bytes
and check the transfer again before completing.

The Worker returns the unchanged single-record B5 response behind the
same 129-byte prefix. Hash the entire B5 response and the exact B4 options
(empty bytes for unchanged fonts). Reserve and cap the response at one
count byte, 42 header bytes, up to 2048 name bytes, B4 metadata, the
reviewed original size and, only for WOFF or WOFF2, the reviewed output
size. Each of artifact, original and output is limited to 32 MiB.
Both services independently check the spelling, original and output
identities, frame, ordered faces, engines and applicable receipt and recipe.
Keep `artifactBytes` and `member` private alongside the direct evidence.
TTF, OTF and TTC have a null receipt. OTC keeps its receipt and glyphs
with unchanged bytes. Reject the entire result on any mismatch.

The [offline cases](../tests/font-supply-handoff.test.ts) simulate the
reader with opaque bytes. Before any production use, repeat the direct
handoff checks for both archive modes, including peak memory and disk for
the largest combined input and reply. Verify both the Worker and shared
verifier hashes from the same release. Inspection grants no right to
publish, install or activate a font.

## Single-Worker readiness (B16)

This validation path covers one provider registration on one local Runtime.
LuaLaTeX covers every collection face. XeLaTeX has the narrower family
selection described below. The existing B3 transfer and restricted
reader limit this attempt to **32 MiB of input and 32 faces total**.
Reject larger sets without splitting them across attempts. The same limits
apply to rollback. This single-registration check alone cannot activate a font.
For production family updates see [scheduled work](font-fetch.md#scheduled-work-and-release-requirements).
Uploads and unsigned packs cannot request a switch.

1. After staging, use [dispatchFontSwitch](../packages/renderer-core/src/font-dispatch.ts)
   in a fresh reserved B3 workspace. The v1 header binds the operation,
   revision, expected active operation, action, owner, registration ID,
   scope, engine and Runtime. One digest, request lock and 120-second deadline cover the
   whole transfer. The Worker needs the exact selection and synchronous
   authorization **independently** under normal resource and
   host Runtime admission. Check the font operation, actor, target, source
   policy and cancellation through commit. Pass shutdown and cancellation
   together. Never construct authority from request bytes or a wake hint.
2. The Worker takes its own [shared lock on the fonts directory](font-update-restart.md)
   before the Runtime and inspection leases. It checks the running operation
   for activation or the last good success and an empty running slot for rollback.
   It repeats these checks with live authorization inside the switch transaction
   and holds the lock through reply and cleanup, including on failure.
   [The Worker](../apps/renderer-worker/src/font-update.ts) checks the
   full order, owner, scope, filename, size, digest and faces against the
   registration rows. Activation requires private `staging` rows in the exact
   prepared operation before its deadline. Rollback requires `ready` rows.
   The load reply describes the probe result and cannot publish an ID.
   The Worker also compares the environment image with the committed
   Manager image and checks the Worker heartbeat and maintenance state.
   It rejects pending activation and changed Runtime files. Only the live
   storage and engine lease owns the random lease ID. Restart loses it.
   A previous running marker consumes the attempt even after recovery.
3. Only the load mode adds the read-only compiled
   [font-load-probe.js](../packages/renderer-core/src/font-load-probe.ts)
   mount and a private 128 MiB noexec tmpfs with 1024 inodes and 32 MiB
   per file. All loads share one container, attachment, CPU and memory
   budget. The entire probe has 60 seconds or the tighter Worker deadline.
   Before warmup the probe rejects missing, blank or repeated PostScript
   names across the inspected faces. The Worker independently applies
   the existing selection checks across registrations before starting the
   probe and across returned frames. Ordinary inspections are unchanged.
   The reader accepts only canonical formats and byte lengths for a batch.
   The probe writes hash-derived filenames and runs the selected engine
   with shell escape disabled. No supplied name enters TeX source.
   For LuaLaTeX the original protocol is unchanged.
   It warms all faces and sends the private luaotfload entries as opaque
   Check the cache before issuing the challenge.
4. On the same attachment the Worker sends the 32-byte SHA-256 of the
   dispatch and fresh verifier challenge, including the lease, nonce,
   ordered registration faces, Runtime, engine and cache digest. Each
   face gets a new process. For LuaLaTeX, `FontIndex` requests the collection face.
   Lua checks the loaded filename and reports the PostScript name. Their
   exact match to the unique inspected pair identifies the face. The numeric index
   is not independently observed. Require each process to read the selected
   file's cache and leave every monitored entry unchanged. The reader returns
   SHA-256 over the challenge bytes, cache and ordered B3 frames, then those
   frames separated by LF with no trailing delimiter (512 KiB total).
   The Worker checks every frame, verified removal, durable files and live
   handoff. The existing database transaction rechecks authority, membership
   and the lease before rotating visibility once. Discard the cache and
   load response after the attempt.
5. The Worker-owned result contains the request digest, LF and
   `FONT_SWITCHED` only after commit. A lost reply can follow a committed
   switch. Reconcile the operation and active pointer before retrying.
   Never infer current readiness from a reply, restored pointer or heartbeat.

### Restricted XeLaTeX selection

Use `engine: "xelatex"` on the independently admitted selection. Keep the same
lease, deadlines, B19 checks and limits. There is no retry with LuaLaTeX.

- Limit the attempt to single-face static TTF and CFF1 OTF files. Require
  Regular, weight 400, upright, normal width and one family spelling.
  Use up to 80 ASCII letters, digits and single separating spaces, starting
  with a letter. Reject collections including renamed OTC, variable and
  colour faces, different legacy names and other styles. This fixed request
  cannot prove a collection index or a separate style selection. The
  existing `Pair.ttc` rejection still applies. Job eligibility is unchanged.
- Follow [Job family selection](../apps/renderer-worker/src/render-fonts.ts).
  Check installed families before adding the complete private directory to
  Fontconfig. Require `fc-match` for each family and style to resolve to
  its hash-derived file and index zero. Use the family as character data
  for a fixed `fontspec` document. This exercises family lookup. Job-specific
  Source collisions and original filename lookup still require Job checks.
- Warm every file with `xelatex -no-pdf`. For this engine the opaque cache is
  `xelatex-fc-v1`, LF, the ordered binary output hashes and the one nonempty
  private Fontconfig cache containing all staged filenames. Verify the prefix
  before the challenge. Each new XeLaTeX process must read the unchanged
  cache and the selected file after access times are reset. Recheck the cache
  bytes and all file hashes before returning.
- Require the fresh challenge marker on the single XDV 7 page and the same
  native font definition on the page and in its postamble. Only one unmodified
  definition with the exact resolved absolute path and face zero is accepted.
  Walk the page at instruction boundaries within the 64 KiB limit. Require
  one separate challenge special. Skip other special payloads by length.
  Check that XeTeX selected that font number and emitted the fixed glyph.
  Reject unknown instructions, duplicate evidence and truncated operands.
  A successful exit, echoed request, cache hit or Fontconfig match alone
  cannot establish that load. Prefix the usual receipt hash input with
  `xelatex-xdv7`, NUL and each observed path followed by `#0` and LF in order.
  The Worker independently derives the expected paths from the input bytes.
- On `renderer_worker.font_load_rejected`, check the recorded reason.
  `collection` and `ineligible_face` require a different selection.
  For `unverified_selection_cache_or_load`, check the family restrictions,
  installed conflicts, private cache, XDV layout and cleanup on the pinned
  Runtime. Keep the prior selection. Never import probe files or log font
  names, raw diagnostics, cache data or challenges.

[Handoff](../tests/font-handoff.test.ts) and [attachment](../tests/font-inspection.test.ts)
fixtures simulate the restricted boundary. The [installed rehearsal](../deploy/ci/test-hosts/transition.md#restricted-font-inspection)
runs the [load fixture](../tests/font-load-restricted.test.ts) after the
direct and archive handoffs. It passes the verified pre-rollback candidate Runtime ID
in `FONT_LOAD_TEST_IMAGE` alone with `FONT_INSPECTION_REQUIRED=1`. The
minimal inspection image lacks TeX. During the challenge the fixture checks
the running reader's image, attempt label, four read-only binds and tmpfs.
Required suite hooks exercise mixed LuaLaTeX TTC and OTF loading, XeLaTeX
OTF and TTF loading, cancellation with each engine and rejection of a variable
TTF before the Xe challenge. Each has its own 90-second deadline, as do the original
single-file attempts. All share the existing 360-second hosted suite limit.
Require removal after every attempt. The four report titles and three
single-file receipts stay unchanged. Before cutover collect
amd64 and arm64 evidence for mixed loads, XDV paths, cache naming, access-time updates,
exact collection selection, worst-case aggregate limits and cleanup.
Exercise lost claims and interruption around commit with distinct service
accounts. Confirm the font authorization and Worker write boundary before enabling either
side. This check makes no glyph, shaping or PDF embedding guarantee.

## Interruption and production prerequisites

- A lost API releases both locks. Normal intake scanning and cleanup reclaim
  its workspace. A Worker restart rejects a partial result. Retry as a new
  upload. Existing staging expiry and collection cover interrupted publication.
- The [Worker lease](../apps/renderer-worker/src/font-recovery.ts) serializes
  inspection and recovery on the storage directory inode. Before create, the
  Worker syncs its random container label to `.font-inspection` outside the
  slot. A restart checks stopped containers too. Only the matching fixed
  name and label authorize removal by full ID. Failed verification retains
  the receipt and holds claims. Investigate an unknown occupant separately.
  Never remove a container by name alone.
- Before cutover, verify the distinct service UIDs, shared group, existing
  storage permissions, flock and directory sync under both service units.
  Verify that release assembly and host refresh keep all three mounts
  readable and pinned on both architectures. Check Node linkage, cgroup
  delegation, actual memory use and worst-case transfer latency. Coordinate
  enabling both sides together. Registry references alone cannot satisfy
  the local image ID check. Transformed WOFF2 requires the decoder image.
- Keep evidence writes disabled until publication reserves and verifies
  all [registration files](font-supply-contract.md) before commit. The handoff itself needs no schema
  change or durable queue. Exclude temporary slots and local container
  receipts from restored data.

## Disposable CI

[Ordinary fixtures](../tests/font-inspection.test.ts) simulate Docker replies,
control failures and cancellation. For [actual execution](../tests/font-inspection-restricted.test.ts),
use an unprivileged disposable Linux runner with the normal compiled workspace,
a compatible Node executable, existing rootless Docker and an already loaded
validation Runtime. Set `DOCKER_HOST` to the runner's
`unix:///run/user/<uid>/docker.sock`, leave `DOCKER_CONTEXT` unset and supply
the local `sha256:…` image ID in `FONT_INSPECTION_TEST_IMAGE`. Ordinary unit
runs without that ID skip the Docker fixtures. In the
[installed rehearsal](../deploy/ci/test-hosts/transition.md#restricted-font-inspection),
`FONT_INSPECTION_REQUIRED=1` requires verified local IDs and all three suites
in sequence on each architecture. Separate single-file reports must match
the expected paths and required cases, with every assertion passing and
no pending or skipped tests. A separate run of the packaged Node records effective cgroup, identity,
privilege, mount, network and process limits. Each real reader also enforces
its own checks before input. Require both transformed fixtures to repeat
byte for byte, with unchanged originals, matching image pins, rejection of
hostile inputs and verified cleanup.

[Handoff fixtures](../tests/font-handoff.test.ts) use local intake slots and
SQLite with a simulated reader and wake hint. Run on unprivileged Linux
with procfs and flock. The separate [guest handoff](../deploy/ci/test-hosts/font-handoff.mjs)
uses the installed API and Worker accounts, compiled store and request
processor and a private database. The API has no Docker environment. Require
the original private `Axis.ttf` upload to remain the only registration and
stored blob. Then check the tagged channel with direct WOFF and transformed
WOFF2 from the same B4 suite. Follow these with the [reviewed archive handoff](#reviewed-archive-handoff)
for the B5 ZIP and Debian XZ fixtures. The Worker receives only its reviews
through a separate descriptor and must read each input from the locked slot.
Use the same compiled dispatch and request processor, Worker database,
shutdown signal, verified image, daemon and sandbox throughout.

The [guest fixture](../deploy/ci/test-hosts/font-handoff-proof.mjs) uses
the earlier isolated observations as test pins. It issues fresh, short-lived
reviews for the geometric fixtures only. All three sources are synthetic.
Licence metadata is optional for all fixtures. Check the outer
bytes and the literal member separately from the reviewed filename. Require
the ZIP member to reproduce the direct transformed response and the Debian
member to reproduce the checkout TTF and the earlier inspection frame.
The [guest procedure](../deploy/ci/test-hosts/transition.md#restricted-font-inspection)
describes the evidence and deadlines. Each claim lives in one Worker process. Repeating the dispatch
with a fresh request UUID must reach the same claim and fail before decoding.
This supplies no durable approval, source authentication or restart evidence.
Before enabling production, exercise both actual service units, normal admission, idle
activation, lost wakeups, Runtime refresh, termination between create and
start, failed cleanup and restart with an occupied name.
