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
ordered faces and engine eligibility. Archive members await B5 verification.
Only an explicit unpack grant permits opening either web format.

- [WOFF](https://www.w3.org/TR/WOFF/) accepts stored and zlib tables.
  [WOFF2](https://www.w3.org/TR/WOFF2/#table_dir_format) accepts one Brotli
  stream with null transforms only. The mounted Node supplies both codecs.
  Transformed `glyf`, `loca` and `hmtx` require a pinned WOFF2 table decoder
  inside the reader with bounded reconstruction and independent preservation
  checks. They stay disabled. Wrapped collections, signatures, optional
  metadata and private blocks are also outside this profile.
- Require at most 128 tables, exact declared and computed lengths, bounded
  decompression with no trailing stream data, and at most 32 MiB of SFNT.
  Restore the same outline format and table bytes, rebuilding the directory,
  zero padding and whole-file checksum adjustment. WOFF uses physical order
  and WOFF2 uses directory order. Keep the entire original separately.
- OTC uses the existing TTC checks on the same bytes. Only the TeX filename
  ends in `.ttc`. The original name stays in `provenance`. There is no
  second payload or unpack record.

The reader sends a space-separated ASCII receipt (4 KiB maximum), LF,
the usual output frame (512 KiB maximum), LF and the exact web font output
bytes. Receipt fields are recipe version, input format, length, SHA-256,
Node version, codec version (a dash for OTC), output format and one
`glyphCount:cmapSha256` per face in order. The host checks the receipt
and rehashes the payload. Retain `originalBytes`, `bytes`, the exact
`optionsBytes` when present, `provenance`, `inspection` and `glyphs` together.
The count includes unmapped glyphs. A character-map digest identifies the
inspected subset and makes no coverage or shaping claim.

Before publication, B3 must bind these results and the supporting files
to the registration, account for every blob and recheck authorization,
rights and quota. Do not pass the extended frame through the legacy slot.
The [restricted fixtures](../tests/font-inspection-restricted.test.ts)
compare every reconstructed byte with the geometric input, including
variation, substitution and character-map data.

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
  the local image ID check. No permission or image changes are included.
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
the local `sha256:…` image ID in `FONT_INSPECTION_TEST_IMAGE`. The suite skips
only when the latter is absent. No existing workflow enables it. A successful
run requires the effective sandbox checks, full fixture metadata, hostile
input rejection and confirmed removal.

[Handoff fixtures](../tests/font-handoff.test.ts) use local intake slots and
SQLite with a simulated reader and wake hint. Run on unprivileged Linux
with procfs and flock. Before enabling production, also exercise distinct
service accounts in a disposable installation, including idle activation,
lost wakeups, Runtime refresh, termination between create and start, failed
cleanup and restart with an occupied name. Run the restricted suite separately
on amd64 and arm64 with an exclusive daemon per runner.
