# Restricted font inspection

B2 provides [inspectFontIsolated](../apps/renderer-worker/src/font-inspection.ts)
for one TTF, OTF or TTC at a time. It has no production caller yet.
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
checks the signature against the format and rejects embedding restrictions on
any face. For TTF, OTF and TTC the only success output is one UTF-8 JSON object with fields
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

## Web fonts and OTC

B4 adds `inspectFontSupplyIsolated` under the same admission, lease, journal,
mounts and deadlines. This internal path has no production caller. Supply
a trusted declaration with original filename, version, blob and licence
evidence, or the direct B6 acquisition fields `entry`, `member: null` and
`output` alongside the bytes. The [Worker](../apps/renderer-worker/src/font-supply-inspection.ts)
snapshots the record and verifies the original before Docker. For a review,
the artifact must match that original and the output must match its pin,
ordered faces and engine eligibility. Archive members use the B5 path below.
Only an explicit unpack grant permits opening either web format.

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
  ends in `.ttc`. The original name stays in `provenance`. There is no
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
to the registration, account for every blob and recheck authorization,
rights and quota. Do not pass the extended frame through the legacy slot.
The [restricted fixtures](../tests/font-inspection-restricted.test.ts)
compare null-transform outputs byte for byte and repeat transformed
decodes, checking metrics, variation, character maps and face evidence.

## B5 archive inspection

Call [inspectFontArchiveIsolated](../apps/renderer-worker/src/font-inspection.ts)
under the same admission, lease, journal and cancellation rules. One restricted
invocation shares the existing 60-second and 512 MiB ceilings across the archive
and every font. This internal path has no production caller.

- For manual ZIP, supply a trusted declaration with a simple `.zip` filename,
  version, `original` for the whole ZIP and licence evidence applying to every
  font. No member selector is accepted. All font files must pass. Basenames
  must meet the usual filename rules and the resulting TeX names must be
  distinct even across directories.
- For [B6](font-supply-contract.md#b6-local-catalogue-and-source-boundary),
  pass the bytes and the exact remaining fields of the authorized acquisition.
  Only `github-releases` selects reviewed ZIP and only `debian-main` selects
  Debian. Never construct a review from a client request. B7–9 still own
  publisher, signature, expiry and source policy checks.
- Both require explicit unpack permission. The [Worker verifier](../apps/renderer-worker/src/font-archive-inspection.ts)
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
all from the same release under `/work`. Check release assembly, service
visibility, XZ and B4 decoder availability, effective limits and cleanup
on both architectures. Run the [archive fixtures](../tests/font-archive-restricted.test.ts)
separately from the other restricted suite on each exclusive daemon using
the same disposable CI prerequisites below. The [frame fixtures](../tests/font-archive-inspection.test.ts)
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

B3 is wired for isolated validation. Production constructs neither side with
`fontInspection`. There is no environment switch or client field. The
[Admin API](../apps/admin-api/src/routes/app.ts) and
[Internal API](../apps/internal-api/src/routes.ts) still use legacy inspection
until cutover. A [store](../packages/renderer-core/src/font-store.ts) configured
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
`FONT_INSPECTION_REQUIRED=1` requires a verified local ID and the complete
suite. A separate run of the packaged Node records effective cgroup, identity,
privilege, mount, network and process limits. Each real reader also enforces
its own checks before input. Require both transformed fixtures to repeat
byte for byte, with unchanged originals, matching image pins, rejection of
hostile inputs and verified cleanup.

[Handoff fixtures](../tests/font-handoff.test.ts) use local intake slots and
SQLite with a simulated reader and wake hint. Run on unprivileged Linux
with procfs and flock. The separate [guest handoff](../deploy/ci/test-hosts/font-handoff.mjs)
uses the installed API and Worker accounts, compiled store and request
processor, a private database and a direct TTF. The API has no Docker
environment. The extended supply frame remains outside B3. Before enabling
production, exercise both actual service units, normal admission, idle
activation, lost wakeups, Runtime refresh, termination between create and
start, failed cleanup and restart with an occupied name.
