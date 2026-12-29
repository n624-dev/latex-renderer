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
any face. The only success output is one UTF-8 JSON object with fields
`format`, `size`, `sha256`, `faceCount` and `faces` in that order. The Worker
caps stdout at 512 KiB and discards up to 16 KiB of stderr. Excess output,
failed input transfer, abnormal exit or invalid metadata rejects the result.
The [verifier](../apps/renderer-worker/src/font-inspection-result.ts) checks
the whole frame against the requested format, local byte count and SHA-256,
and the length of the validated face array. The host relies on the isolated
parser for structural facts. It never reads font tables to confirm them.
The returned bytes are the original snapshot. Both blob references are
identical, `unpack` is null and `fontEngines` sees every face. No result
confers rights, registers a font or establishes Runtime loadability.

## Before connecting the store

- [Admin API](../apps/admin-api/src/routes/app.ts) and
  [Internal API](../apps/internal-api/src/routes.ts) run as `latex-renderer`.
  Both call `uploadStream` and `importPack` on
  [RendererFontStore](../packages/renderer-core/src/font-store.ts).
  The legacy importer validates LF framing and the unsigned manifest and
  hashes. Both paths and direct `upload` still reach in-process `inspectFont`
  in `publish`. There is no fallback from the isolated reader to this path.
- Only `latex-render-worker` controls the engine. Its
  [wake socket](../deploy/scripts/worker-demand.mjs) carries a wake hint and
  acknowledgement. B3 needs a bounded, ownership-checked request and result
  handoff with opaque IDs, staged bytes, hashes, cancellation, expiration,
  lease recovery and restart cleanup. Include a crash between create and
  start that leaves the fixed name occupied. Integrate with Worker demand,
  admission, Runtime activation and shutdown. Keep engine access with the Worker.
- Preserve buffered intake reservations and the aggregate 32 MiB and 16-file
  legacy pack bounds. Budget the entire transfer against the upload deadline.
  Verify all results before reserving registrations. Recheck actor, permission,
  writable state, quota and cancellation through atomic publication. Preserve
  declarations, metadata charges, per-registration origin and scope, and blob
  deduplication. Existing selections, backup data and unsigned transfers need
  no migration for B2. Rights and storage changes precede the cutover.
- Before enabling intake, confirm that release assembly and runtime refresh
  keep all three mounted files readable and pinned for the attempt on both
  architectures. Validate Node linkage inside supported Runtime images and
  cgroup delegation. No image, dependency or permission changes are included.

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
