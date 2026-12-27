# Storage durability

## Host filesystem baseline

Use a persistent local Linux filesystem for the live database, Source and
artifact storage, and Runtime activation files. The documented baseline is
**ext4 with the default `data=ordered` mode and write barriers enabled** on local
block storage. Keep cache flushes enabled throughout the storage stack, including
any hypervisor, controller, and drive caches. A successful `fsync` depends on
that stack honoring flushes or protecting acknowledged writes against power
loss. Keep the ext4 defaults and avoid `data=writeback`, `barrier=0`, and
`nobarrier` for this baseline. An ext4 mount may omit options that use defaults
from the displayed option list. [Linux ext4 mount options](https://docs.kernel.org/admin-guide/ext4.html)

NFS, SMB/CIFS, and other network filesystems are outside this deployment
baseline. SQLite WAL requires all clients to share the same host and use working
file locks and shared memory. `tmpfs` is suitable for disposable render scratch
space. Keep durable paths on the persistent host mount, outside container
writable layers. XFS, Btrfs, and other local filesystems require verification of
the same semantics and recovery on the intended kernel, mount options, and
storage stack before relying on them for this guarantee. [SQLite WAL requirements](https://sqlite.org/wal.html)

After provisioning, inspect the mount backing each existing parent directory.
Substitute the actual configured paths if they differ from these defaults.

| Data                       | Default path                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `DATABASE_PATH`            | `/var/lib/latex-renderer/renderer.sqlite3` with sibling `-wal` and `-shm` files when in use |
| `STORAGE_ROOT`             | `/var/lib/latex-renderer/storage`                                                           |
| `IMAGE_MANAGER_STATE_ROOT` | `/var/lib/latex-renderer-image-manager` for the activation journal and state                |
| `RENDERER_ENV_FILE`        | `/etc/latex-renderer/renderer.env`                                                          |

```sh
findmnt -T /var/lib/latex-renderer -o TARGET,SOURCE,FSTYPE,OPTIONS
findmnt -T /var/lib/latex-renderer/storage -o TARGET,SOURCE,FSTYPE,OPTIONS
findmnt -T /var/lib/latex-renderer-image-manager -o TARGET,SOURCE,FSTYPE,OPTIONS
findmnt -T /etc/latex-renderer -o TARGET,SOURCE,FSTYPE,OPTIONS
```

Provision the storage root and the Runtime file parents before starting the
services. Keep each staging-to-final rename within one mount. In particular, keep
Worker attempt and output directories on the same mount, and mount Runtime
configuration by directory so `renderer.env` can be replaced. The DB, storage
root, and Runtime config can live on separate conforming mounts because each
publication waits for its barriers in order.

### Filesystems without directory sync

Some filesystems reject `fsync` on a directory with `EINVAL` or `ENOTSUP`. The
shared storage helpers then continue, because the filesystem offers no stronger
barrier, and each process logs one `storage.directory_sync_unsupported` warning
with the first affected path. File contents are still synced. The service keeps
working, but a power loss can undo a rename or removal that was already recorded
as complete, so such a mount is outside the baseline above. Every other
directory sync error, such as `EIO` or `ENOSPC`, and every file sync error fails
the operation. [Shared helpers](../deploy/scripts/durable-storage.mjs)

## Publication boundaries

`rename` makes the new name visible atomically on the same mount. File `fsync`
flushes file data and metadata. Directory `fsync` persists changes to entries
such as rename and unlink. Newly created directory entries also need their
parents synced up to the provisioned root. For moves between directories, sync
each parent whose change needs to survive a crash. [Linux fsync](https://man7.org/linux/man-pages/man2/fsync.2.html), [Linux rename](https://man7.org/linux/man-pages/man2/rename.2.html)

For a staged replacement, publication follows this order.

1. Write to a temporary name and sync the file contents.
2. Rename to the final name.
3. Sync each changed directory once, from the leaf through the storage root.
4. Commit the database row as `ready` or published.

For removal, the files are removed, the parent directories are synced, and only
then is the row deleted or marked `deleted`. If a step fails, the row stays so
that a later cleanup run can finish the removal. A recovery journal is durable
before the change it protects and is removed only after that change is durable.

- **Source uploads.** The Renderer API verifies the temporary archive, syncs
  it, renames it to `source.zip`, and syncs the destination directories from the
  leaf through `STORAGE_ROOT`. Only then does it commit the Source as `ready`,
  consume the upload claim, and queue an associated Job, when present. The
  legacy direct Job upload also syncs the archive and destination directories
  before queuing. A failed publication returns an error. Scheduled cleanup
  reconciles expired upload claims and removes their unpublished files.
  [Upload implementation](../apps/renderer-api/src/services/upload.ts), [Cleanup](../deploy/scripts/cleanup.mjs)
- **Direct Sources and Drafts.** A fresh random Source ID gives the writer
  a private directory. Buffered uploads and streamed Draft additions can
  write the final name there while the row is still reserved. They flush
  the file and sync its ancestors before the transaction publishes it.
  A streamed archive is synced before rename. Across mounts the writer
  copies to a temporary sibling and syncs that copy before rename.
  A crash before commit leaves a reservation for cleanup. If the caller
  receives an error after commit, cleanup checks that the row is still
  reserved before removing anything.
  [Source store](../packages/renderer-core/src/source-store.ts), [Drafts](../packages/renderer-core/src/drafts.ts)
- **Reuse and replay.** Before skipping an upload, the services check
  that the stored ZIP is a regular file of the recorded size. Fresh requests exclude
  missing or wrong-sized ZIPs from deduplication and try the next match.
  If none remains, a new upload uses the usual quota. The original Source
  keeps its ID, ownership, history and storage charge. Replaying its reservation, checking its
  completed chunked upload or retrying its upload returns `SOURCE_NOT_READY`.
  Same-size corruption still requires the existing hash verification on
  read. [Source lifecycle](../packages/database/src/source-lifecycle.ts)
- **Remote MCP chunked Source uploads.** The service syncs the empty archive
  and its directory hierarchy before reporting a new upload as `uploading`.
  Each immutable offset chunk is synced and linked, and its directory is
  synced before advancing the SQLite offset. Finalization syncs the assembled
  archive, renames it, and syncs its ancestors through `STORAGE_ROOT`. A retry
  that finds the archive already renamed syncs the file and the same ancestors
  before continuing. Once the archive is durable, finalization removes the
  chunks, syncs their parent, and commits `ready`. A failed finalization can
  resume from the chunks or the validated archive. A per-Source filesystem
  lock excludes a live finalizer even after its SQLite lease expires. A retry
  holding the lock removes abandoned assembly and inspection files. Reservation
  rollback removes each staging directory and syncs its ancestors before
  deleting the reservation row. Failed removals stay eligible for scheduled
  Source cleanup, which syncs the removal before recording deletion.
  [Chunked upload implementation](../packages/remote-mcp-core/src/source-upload.ts), [Cleanup](../deploy/scripts/cleanup.mjs)
- **Worker artifacts.** The Worker syncs validated files and their candidate
  directories before renaming the candidate to a generation-specific output
  directory. It then syncs the destination ancestors through `STORAGE_ROOT`
  before the lease-fenced DB transaction publishes artifact rows and Job or stage
  state. On-demand previews use the same ordering. A file can be present on disk
  before publication. Only a committed row selects a downloadable generation.
  Error cleanup checks committed artifact and stage references before removing
  a generation whose transaction did not return normally. Stale-lease
  recovery can remove the unpublished generation after confirming
  the writer has stopped.
  [Worker publication](../apps/renderer-worker/src/job-processor.ts), [Staged publication](../apps/renderer-worker/src/staged-job-processor.ts), [Preview publication](../apps/renderer-worker/src/preview-processor.ts), [Recovery](../apps/renderer-worker/src/recovery.ts)
- **PDF inspection reports.** The Worker saves reports for Job PDFs in SQLite.
  For an attached PDF, it syncs the staged report, renames it into the private
  upload directory, and syncs the destination ancestors through `STORAGE_ROOT`
  before committing the inspection as `ready`. Recovery removes an unpublished
  report before making an interrupted request eligible for retry.
  [PDF inspection](../apps/renderer-worker/src/pdf-inspection.ts)
- **Attached PDFs.** Remote MCP syncs a received PDF and its directories through
  `STORAGE_ROOT` before recording its hash and queuing the inspection. A failed
  upload is removed, and its reservation is dropped once the removal is durable.
  Otherwise the reservation stays until it expires, and the Worker removes the
  files again. [Attached PDFs](../packages/remote-mcp-core/src/attachments.ts)
- **Discarded and expired files.** An unpublished Source, a retired Job, an
  expired attached PDF, and a cached Source tree keep their row until the removal
  of their files is durable. Files removed inside a Job directory that still has
  a row, such as an unpublished output generation or an expired log, are not
  synced separately. If they reappear after a power loss, no row selects them for
  download, and they are removed together with the Job.
  [Cleanup](../deploy/scripts/cleanup.mjs), [Source tree cache](../deploy/scripts/source-tree-gc.mjs)
- **Caches.** The extracted Source tree and Draft working-state caches are not
  synced. The Source tree cache checks the hash of every file and the Draft cache
  checks its receipt before use. An incomplete entry is a cache miss.
- **Runtime activation.** The Image Manager writes each replacement to a
  sibling temporary file, syncs it, renames it, and syncs its parent. It makes
  `activation-journal.json` durable before changing `renderer.env`. After any
  required consumer restart and verification, it persists `state.json`, unlinks
  the journal, and syncs the journal's parent. A rollback also syncs the removal
  of inventory files before clearing the journal. On restart with a pending
  journal, it checks the configured image, syncs the parent of `renderer.env` in
  case the previous process stopped after the rename, and compares the image
  IDs with saved state. A matching activation operation ID, image and base
  digest preserve the committed selection. Recovery verifies consumers and
  syncs the state directory before unlink, even if the operation already
  ended. Otherwise it restores and verifies the previous Runtime. On first
  install a configured candidate is verified and completed. A restored
  placeholder means the installation is still unconfigured. Recovery stops
  consumers, clears the derived inventory and persists the previous state.
  Offline recovery leaves service control to startup. A conflicting image
  or failed verification keeps mutations blocked and reports
  `image_manager.activation_recovery_required`. An invalid journal can fail
  startup. Inspect the Image Manager service journal and preserve the activation
  journal for recovery. [Image Manager](../deploy/scripts/image-manager.mjs)

### SQLite

Application schema initialization and migration set `journal_mode=WAL`.
`RendererDatabase` sets `synchronous=FULL` on each writable connection and a
5,000 ms busy timeout. `FULL` syncs the WAL at each write commit. `NORMAL` can lose
commits after a system crash or power loss. `synchronous` is connection-local,
so check it on the writer being investigated. Cleanup and other maintenance
scripts use the default of the SQLite bundled with Node.js, which is also
`FULL`. A standalone `sqlite3` session
reports its own value. `WAL` persists in the DB file. Keep the database and its
sidecars together on local storage and use the documented backup procedure for
a live database. [Application connection](../packages/database/src/index.ts), [Schema](../packages/database/src/schema.ts), [SQLite synchronous modes](https://www.sqlite.org/pragma.html#pragma_synchronous), [Backup and restore](../BACKUP_RESTORE.md)

On the measurement host, a fresh `RendererDatabase` opened and migrated on the
benchmark mount returned `journal_mode=wal`, `synchronous=2` (`FULL`),
`busy_timeout=5000`, `foreign_keys=1`, and `wal_autocheckpoint=1000` pages.

Restoring a schema 040 or 041 backup preserves the recorded application time
of migration 040. Migration 042 uses that time as an inclusive cutoff for
legacy Source reuse. Clock rollback can put a newer Project Source inside the
cutoff, and a fast clock can put a pre-040 Source outside it. The resulting
flag permits same-owner reuse of matching ready archives. One-off downloads
still require download eligibility. [Migration 042](../MIGRATIONS.md#migration-042-legacy-source-origin)

## Measure barrier cost

Run this from a checkout with Node.js 24 or later. Choose `TMPDIR` on the mount
you want to measure and use a writable scratch directory with no live app files.
Record the kernel, mount options, storage medium, and Node/SQLite versions with
the result. The script needs no Docker, service access, or package build and
removes the scratch tree it creates.

```sh
uname -srmo
findmnt -T "$TMPDIR" -o TARGET,SOURCE,FSTYPE,OPTIONS
node deploy/ci/storage-barrier-benchmark.mjs "$TMPDIR" 200
```

Each workload runs serially with 20 warm-up and 200 measured samples per mode,
alternating which mode runs first in each pair. The file workloads run the same
mutations in both modes and add explicit sync calls only in the durable mode.
Source and artifact cases use the production sync helpers. The `pages` case
publishes 200 files of 16 KiB, like a large SVG or preview set, with a tenth of
the samples. The `removal` case removes a published Job tree. The Runtime case
models three 4 KiB metadata writes and a journal unlink. The file timings
exclude DB commits, fixture preparation and cleanup of the scratch tree, as well
as ZIP/PDF validation, rendering, Docker, and service restarts. The separate
SQLite workload times one implicit write transaction per inserted row in a
scratch WAL database, with auto-checkpointing disabled in both modes to isolate
per-commit WAL sync.
The lower-durability comparison modes apply only to the scratch data.
[Benchmark implementation](../deploy/ci/storage-barrier-benchmark.mjs)

### Host result

2026-11-30 JST, application baseline `dc3e3605`, Linux `7.0.14-31-pve` x86_64,
Node.js `24.20.0`, SQLite `3.53.4`. The worktree's scratch directory was on
an NVMe-backed ext4 mount with reported options
`rw,nosuid,nodev,relatime,errors=remount-ro`. The values below are elapsed
milliseconds per operation from one run, with no Docker or service workload
included in the benchmark.

| Workload                                         | Comparison p50 / p95 | Durable p50 / p95 | p50 increase |
| ------------------------------------------------ | -------------------: | ----------------: | -----------: |
| Source publication, 1 MiB                        |        0.665 / 5.131 |    3.271 / 29.963 |        2.606 |
| Worker artifact publication, 16 × 64 KiB         |        2.540 / 3.518 |   12.606 / 18.235 |       10.066 |
| Runtime journal, env, state, and journal removal |        0.894 / 2.595 |    5.777 / 14.485 |        4.883 |
| SQLite WAL commit, `NORMAL` vs `FULL`            |        0.029 / 0.060 |     0.849 / 3.702 |        0.820 |

2026-12-24 JST, Linux `7.0.14-36-pve` x86_64, Node.js `24.20.0`, SQLite
`3.53.4`, on an NVMe-backed ext4 mount with reported options
`rw,relatime,errors=remount-ro`, 100 samples. Other workloads kept the 4-core
host at a load average of about 18, so compare the columns with each other and
not with the table above.

| Workload                                         | Comparison p50 / p95 | Durable p50 / p95 | p50 increase |
| ------------------------------------------------ | -------------------: | ----------------: | -----------: |
| Source publication, 1 MiB                        |       5.614 / 20.433 |   24.163 / 55.436 |       18.549 |
| Worker artifact publication, 16 × 64 KiB         |      14.277 / 47.831 |  56.583 / 121.552 |       42.306 |
| Worker artifact publication, 200 × 16 KiB        |     99.298 / 412.969 | 328.699 / 783.387 |      229.401 |
| Job removal, 16 files                            |        2.860 / 8.991 |    5.486 / 12.829 |        2.626 |
| Runtime journal, env, state, and journal removal |        2.316 / 8.456 |   12.317 / 29.353 |       10.001 |
| SQLite WAL commit, `NORMAL` vs `FULL`            |        0.033 / 0.055 |     1.104 / 3.024 |        1.071 |

File contents are synced four at a time, and each directory is synced once per
publication regardless of the number of files.

These host-specific latencies include filesystem and scheduler effects. For
deployment estimates, repeat on the target mounts with representative file
counts, sizes, and writer load.

## Recovery coverage

Renderer bind-mounted output work is reconciled with the existing Worker
maintenance pass. Recovery checks daemon state before removing a named
attempt, and never walks published artifact generations to reclaim quota
space. Active and retired pool identities survive renderer mode changes.
Update recovery archives retain published artifacts and inspection reports
and omit renderer attempt and transfer staging. The external mount, dataset,
or subvolume remains under operator management.

The publication tests inject errors and stop processes at write, file sync,
rename, directory sync, and commit boundaries for ordinary Source uploads,
legacy direct Job uploads, Worker PDF and staged SVG artifacts, on-demand
previews, and attached-PDF inspection reports. They exercise recovery before
commit and verify files referenced by committed rows after a stop. A job-backed
Source also has a rename-stop case. Remote MCP chunk finalization tests exercise
the same boundaries, including retry after a visible rename, chunk removal,
and cleanup of abandoned staging. The storage tests cover attached-PDF
publication, removals that cannot be confirmed, unsupported directory sync, and
the SQLite settings above. The Runtime tests model the loss of unsynced
changes at journal, env, state, and unlink boundaries and exercise errors and
ambiguous recovery.
[Source tests](../tests/source-sharing.test.ts), [Chunked Source tests](../tests/remote-mcp.test.ts), [Worker tests](../tests/renderer-artifact-publication-faults.test.ts), [Storage tests](../tests/storage-durability.test.ts), [Runtime tests](../tests/runtime-activation-journal.test.ts)

### Physical power-loss validation (outstanding)

Validate separately on a disposable deployment with the intended filesystem,
mount options, and storage hardware. After each cut and reboot, check SQLite
integrity, verify acknowledged Sources and published artifact hashes, confirm
cleanup preserves committed generations, and reconcile Runtime env, state, and
live consumers. Include a previously durable generation and both sides of each
publication boundary. Record the hardware, storage configuration, cut point,
and recovery outcome. Process termination, simulated storage loss, and the
barrier benchmark leave the physical power-loss check open.
