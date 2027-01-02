#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  stat,
  statfs,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { parseEnv } from "node:util";
import { fileURLToPath, URL } from "node:url";
import {
  backupPreflightFromEnvironment,
  DEFAULT_BACKUP_PREFLIGHT,
} from "../../packages/server-setup-core/src/backup-preflight.mjs";
import {
  StorageFileMismatchError,
  withStorageDirectory,
} from "../../packages/database/src/storage-file.ts";
import {
  assertBackupDatabase,
  availableUnbackedArtifactSql,
  openBackupFile,
  projectFinalArtifactRows,
  fontBackupRows,
  projectSourceRows,
  projectSourceStorageKey,
  readBackupApplicationIdentity,
  reconcileSnapshotJobs,
  validateBackupArchive,
} from "./backup-boundary.mjs";
import {
  backupRequestPath,
  runPostBackupRetention,
  verificationReceiptPath,
  withBackupStateLock,
} from "./backup-retention.mjs";
import { protectBackupFiles } from "./backup-source-protection.mjs";
import {
  acquireBackupRun,
  backupCompletion,
  creationReadersExited,
  saveBackupProgress,
} from "./backup-run-lock.mjs";
import { UpdaterSlots } from "./updater-slots.mjs";
import {
  backupRecords,
  backupTimerTrigger,
  backupWasRequested,
  createStartCheck,
  verificationIsRunning,
  decideStart,
  imageOperationIsRunning,
  processIdentity,
  readWorkRecords,
  waitForStart,
} from "./management-work.mjs";
import {
  closeBackupStaging,
  encryptedCandidate,
  openBackupStaging,
  reclaimBackupStaging,
} from "./backup-staging.mjs";

const invocationId = process.env.INVOCATION_ID;
// Only the coordinator needs this ID. Do not pass it on to upload commands.
delete process.env.INVOCATION_ID;
const databasePath = absolutePath(required("DATABASE_PATH"), "DATABASE_PATH");
const destination = absolutePath(
  required("BACKUP_DIRECTORY"),
  "BACKUP_DIRECTORY",
);
const mode = process.argv[2];
// One invocation per process. All creation commands inherit this same open
// description, including the snapshot writer. Upload only reads the archive.
let backupRun;
if (mode === "--retention-only") await retainBackups();
else if (mode === undefined || mode === "--create-only")
  await coordinateBackup();
else throw new Error("Unknown backup operation");

async function retainBackups(statePath, log) {
  const result = await runPostBackupRetention({
    databasePath,
    directory: destination,
    statePath,
    log,
  });
  if (result.status === "failed") process.exitCode = 1;
}

// A failed upload leaves a checked local archive, but fails the service before
// ExecStartPost. Prune here so that local archives stay within their limits.
// This account cannot save the run, so only an active policy deletes anything.
async function retainAfterFailedUpload(createOnly) {
  const retain = () => retainBackups(null, console.error);
  try {
    if (createOnly) await withBackupStateLock(verificationReceiptPath, retain);
    else await retain();
  } catch (error) {
    // Report the upload failure, not a failure to prune after it.
    console.error(error);
  }
}

// Only a start by the timer waits, and it does so before the backup takes any
// lock. Manual starts and the backup before an update run at once.
async function coordinateBackup() {
  const createOnly = mode === "--create-only";
  const directory = process.env.BACKUP_SOURCE_COORDINATION_DIR;
  if (!directory) return createBackup(createOnly);
  const path = backupRecords(directory);
  const previous = readWorkRecords(path, process.geteuid?.()).backup;
  const scheduled = backupTimerTrigger(previous);
  const record = {
    trigger: scheduled ?? previous?.trigger ?? null,
    process: processIdentity(),
  };
  const identified = /^[a-f0-9]{32}$/.test(invocationId ?? "");
  if (scheduled !== null) await waitForScheduledBackup(path, record, previous);
  backupRun = await acquireBackupRun(directory);
  try {
    await runCoordinatedBackup(path, record, identified, createOnly);
  } finally {
    await backupRun?.release();
  }
}

async function runCoordinatedBackup(path, record, identified, createOnly) {
  const claimed = await saveBackupProgress(
    path,
    { ...record, state: "running" },
    { claim: true },
  );
  let failure = identified ? null : undefined;
  try {
    const managed = identified && createOnly;
    const slot = managed ? await selectedSlot() : null;
    await createBackup(createOnly, async (output, generation) => {
      // No creation child or live file read follows this point. Preserve the
      // usual running/finished and failure reports for the entire service.
      if (managed && claimed) {
        record.archiveReady = backupCompletion(
          backupRun.fd,
          invocationId,
          output,
          generation,
          await creationReadersExited(),
          slot && slot === (await selectedSlot()) ? slot : null,
        );
        await saveBackupProgress(path, { ...record, state: "running" });
      }
      await backupRun.release();
      backupRun = undefined;
    });
  } catch (error) {
    if (identified) failure = { invocationId, reason: failureReason(error) };
    throw error;
  } finally {
    // A trigger during this backup joined it and is not a start of its own.
    if (claimed) {
      const trigger = backupTimerTrigger(record) ?? record.trigger;
      await saveBackupProgress(
        path,
        { ...record, trigger, state: "finished" },
        { failure },
      );
    }
  }
}

async function selectedSlot() {
  try {
    const state = await new UpdaterSlots(
      "/opt/latex-renderer/updater",
      0,
    ).state();
    if (!state.pending && !state.candidate) return state.current;
  } catch {
    // Startup and legacy backups can predate the installed updater.
  }
  return null;
}

// Never classify by stderr, paths or error messages. Copies and the SQLite
// snapshot wrap the original exception with context for the local log.
function failureReason(error) {
  for (let cause = error; cause; cause = cause.cause) {
    if (cause instanceof StorageFileMismatchError) return "mismatch";
    if (cause.code === "BACKUP_DATA_GROWTH") return "data_growth";
    if (cause.code === "ENOSPC" || cause.code === "EDQUOT")
      return "insufficient_space";
    if (cause.code === "ETIMEDOUT") return "timeout";
    if (cause.code === "BACKUP_RECIPIENT") return "key";
    if (
      cause.code === "MUTATION_LOCK_BUSY" ||
      (cause.code === "EEXIST" && cause.syscall === "link")
    )
      return "conflict";
    if (cause.code === "ERR_SQLITE_ERROR") {
      // Primary SQLite result codes (also for extended errors).
      const primary = cause.errcode & 0xff;
      if (primary === 13) return "insufficient_space"; // SQLITE_FULL
      if (primary === 5 || primary === 6) return "conflict"; // BUSY or LOCKED
    }
  }
  return "other";
}

async function waitForScheduledBackup(path, record, previous) {
  const requested = new globalThis.AbortController();
  // A request to create a backup now ends the wait. See backup-control.mjs.
  const request = () => requested.abort();
  process.on("SIGCONT", request);
  try {
    const profile = process.env.BACKUP_PREFLIGHT_PROFILE;
    const environment = profile
      ? parseEnv(await readFile(profile, "utf8"))
      : process.env;
    const since = new Date().toISOString();
    let waited = false;
    const { outcome, reasons } = await waitForStart({
      work: "backup",
      check: createStartCheck({
        environment,
        databasePath,
        previous,
        otherWork: () =>
          imageOperationIsRunning(environment.IMAGE_MANAGER_STATE_ROOT) ||
          verificationIsRunning(),
      }),
      async onWait(result) {
        const { until } = decideStart("backup", result, since);
        if (!waited)
          console.log(
            JSON.stringify({
              event: "backup.waiting",
              reasons: result.reasons,
              until,
            }),
          );
        const saved = await saveBackupProgress(
          path,
          {
            ...record,
            ...result,
            state: "waiting",
            since,
            until,
            checkedAt: new Date().toISOString(),
          },
          { claim: !waited },
        );
        waited = true;
        // A request before this record sent no signal.
        if (
          backupWasRequested(
            backupRequestPath(verificationReceiptPath),
            record.trigger,
          )
        )
          request();
        return saved;
      },
      requested: requested.signal,
    });
    if (waited || outcome !== "ready")
      console.log(
        JSON.stringify({ event: "backup.wait_ended", outcome, reasons }),
      );
  } finally {
    process.off("SIGCONT", request);
  }
}

async function createBackup(createOnly, published) {
  const storageRoot = absolutePath(required("STORAGE_ROOT"), "STORAGE_ROOT");
  let recipientFile;
  try {
    recipientFile = absolutePath(
      required("BACKUP_AGE_RECIPIENT_FILE"),
      "BACKUP_AGE_RECIPIENT_FILE",
    );
  } catch (error) {
    error.code = "BACKUP_RECIPIENT";
    throw error;
  }

  const temporaryRoot = tmpdir();
  const profile = process.env.BACKUP_PREFLIGHT_PROFILE;
  const reserve = {
    ...DEFAULT_BACKUP_PREFLIGHT,
    ...backupPreflightFromEnvironment(
      new Map(
        Object.entries(
          profile ? parseEnv(await readFile(profile, "utf8")) : process.env,
        ),
      ),
    ),
  };
  await reclaimBackupStaging(destination);
  const estimate = estimateLiveBackupBytes();
  checkBackupCapacity(
    await readBackupCapacity(temporaryRoot, reserve),
    estimate,
  );
  await mkdir(destination, { recursive: true, mode: 0o700 });
  const work = await mkdtemp(join(temporaryRoot, "latex-renderer-backup-"));
  const stamp = new Date().toISOString().replaceAll(":", "-");
  const snapshot = join(work, "renderer.sqlite3");

  try {
    const protection = await protectBackupFiles(
      process.env.BACKUP_SOURCE_COORDINATION_DIR,
      async () => {
        await createSnapshot(snapshot, temporaryRoot, reserve, estimate);
        const copy = new DatabaseSync(snapshot);
        try {
          const version = copy
            .prepare("SELECT MAX(version) AS version FROM schema_migrations")
            .get()?.version;
          // The copy is discarded on failure and needs no rollback journal,
          // which would grow outside the size limit of the snapshot writer.
          copy.exec("PRAGMA journal_mode=OFF");
          if (version >= 43)
            reconcileSnapshotJobs(copy, new Date().toISOString());
          return {
            version,
            fonts: fontBackupRows(copy),
            sources: projectSourceRows(copy),
            artifacts: projectFinalArtifactRows(copy),
          };
        } finally {
          copy.close();
        }
      },
      ({ sources, artifacts, fonts }) => [
        ...fonts.map(({ sha256 }) => `font_${sha256}`),
        ...sources.map(({ id }) => id),
        ...artifacts.map(({ jobId }) => jobId),
      ],
    );
    const {
      sources,
      artifacts,
      fonts,
      version: schemaVersion,
    } = protection.files;
    let projectBoundary;
    let generation;
    try {
      // Node 24.15.0 / SQLite 3.51.3 returned "ok" for a CHECK violation on a
      // read-only database in our fixture. Only the private copy is writable.
      const snapshotDatabase = new DatabaseSync(snapshot);
      try {
        assertBackupDatabase(snapshotDatabase);
        // Use the generation in the actual snapshot. Older databases or
        // malformed settings cannot supply retirement metadata.
        try {
          const row = snapshotDatabase
            .prepare(
              "SELECT value_json FROM system_settings WHERE key='lockdown_generation'",
            )
            .get();
          generation = row ? JSON.parse(row.value_json) : "";
        } catch {
          generation = undefined;
        }
        if (schemaVersion >= 43) reconcileSnapshotOutputs(snapshotDatabase);
        const revisions = projectRevisionRows(snapshotDatabase);
        const snapshotBytes = BigInt((await stat(snapshot)).size);
        const remaining = estimateArchiveBytes(
          snapshotBytes,
          [...sources, ...artifacts, ...fonts],
          revisions.length,
        );
        // The capacity probe already reflects the space used by the snapshot.
        remaining.temporaryBytes -= snapshotBytes;
        checkBackupCapacity(
          await readBackupCapacity(temporaryRoot, reserve),
          remaining,
        );
        projectBoundary = await copyProjectSources(
          sources,
          revisions,
          work,
          storageRoot,
        );
        if (fonts.length) await mkdir(join(work, "fonts"), { mode: 0o700 });
        for (const { storagePath, size, sha256 } of fonts)
          await copyVerifiedRegularFile(
            storagePath,
            join(work, storagePath),
            size,
            sha256,
            () => openBackupFile(storageRoot, storagePath),
            "Font",
          );
        await copyProjectFinalArtifacts(artifacts, work, storageRoot);
      } finally {
        snapshotDatabase.close();
      }
    } finally {
      await protection.release();
    }

    const snapshotStat = await stat(snapshot);
    const digest = await sha256(snapshot);
    const manifest = {
      format: 2,
      createdAt: new Date().toISOString(),
      database: {
        name: "renderer.sqlite3",
        size: snapshotStat.size,
        sha256: digest,
      },
      artifactsIncluded: artifacts.length > 0,
      ...(fonts.length ? { fonts } : {}),
      projectFinalArtifacts: artifacts,
      application: readBackupApplicationIdentity(
        await readFile(".latex-renderer-release.json", "utf8").then(
          JSON.parse,
          (error) => {
            if (error?.code !== "ENOENT") throw error;
            return null;
          },
        ),
      ),
      databaseSchemaVersion: schemaVersion,
      projectSources: {
        included: true,
        directory: "project-sources",
        sources: projectBoundary.sources,
        revisions: projectBoundary.revisions,
      },
    };
    await writeFile(
      join(work, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { mode: 0o600 },
    );

    const tarPath = join(work, `latex-renderer-${stamp}.tar`);
    const entries = ["renderer.sqlite3", "manifest.json"];
    if (projectBoundary.sources.length > 0) entries.push("project-sources");
    if (fonts.length) entries.push("fonts");
    if (artifacts.length > 0) entries.push("jobs");
    await run("tar", ["-C", work, "-cf", tarPath, ...entries]);
    // Do not publish a backup that the shared restore boundary cannot inspect.
    await validateBackupArchive(tarPath, manifest, backupRun?.fd);
    const output = join(destination, `${basename(tarPath)}.age`);
    const pending = await openBackupStaging(destination);
    try {
      const candidate = join(pending.path, encryptedCandidate);
      // An encryption child that survives its parent has to keep the lock, too.
      await run(
        "age",
        ["-R", recipientFile, "-o", candidate, tarPath],
        [pending.handle.fd],
      ).catch(async (error) => {
        // age may also fail while reading the archive or writing ciphertext.
        if (error.code) throw error;
        const recipient = await stat(recipientFile).catch((cause) => {
          if (["ENOENT", "EACCES", "ENOTDIR"].includes(cause.code)) return null;
          return undefined;
        });
        if (recipient === null || (recipient?.isFile() && recipient.size === 0))
          error.code = "BACKUP_RECIPIENT";
        throw error;
      });
      const handle = await open(candidate, "r");
      try {
        if ((await handle.stat()).size === 0)
          throw new Error("Encrypted backup is empty");
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Atomic create-only publication on the destination filesystem. A name
      // collision must never replace a previously completed backup.
      await link(candidate, output);
      const directory = await open(destination, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } finally {
      await closeBackupStaging(pending);
    }
    await published?.(output, generation);
    try {
      await uploadIfConfigured(output);
    } catch (error) {
      await retainAfterFailedUpload(createOnly);
      throw error;
    }
    console.log(
      JSON.stringify({
        event: "backup.completed",
        file: output,
        projectSourceCount: projectBoundary.sources.length,
        projectRevisionCount: projectBoundary.revisions.length,
        projectFinalArtifactCount: artifacts.length,
      }),
    );
    if (!createOnly) await retainBackups(null);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

function reconcileSnapshotOutputs(database) {
  // Schemas before migration 50 do not have pages with other PNG sizes.
  const variants = database
    .prepare(
      "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='job_preview_variants'",
    )
    .get();
  database.exec(`
    BEGIN;
    -- Preview files and work directories are omitted. Release their row
    -- identities and request slots so retained PDFs can generate fresh pages.
    DELETE FROM artifact_download_leases
      WHERE artifact_id IN (SELECT id FROM artifacts WHERE type='preview');
    DELETE FROM artifacts WHERE type='preview';
    DELETE FROM draft_work_cache;
    DELETE FROM job_preview_requests;
    ${variants ? "DELETE FROM job_preview_variants;" : ""}

    UPDATE artifacts AS a SET storage_available=0
      WHERE ${availableUnbackedArtifactSql(database)};
    DELETE FROM pdf_source_maps WHERE artifact_id IN (
      SELECT id FROM artifacts WHERE storage_available=0
    );
    UPDATE jobs AS j SET output_size=(
      SELECT COALESCE(SUM(a.size),0) FROM artifacts a
      WHERE a.job_id=j.id AND a.storage_available=1
    )
    WHERE j.status IN ('succeeded','failed','timeout','canceled','rejected','expired','deleting');
    COMMIT;
  `);
}

function projectRevisionRows(database) {
  return database
    .prepare(
      `SELECT r.id AS revision_id,r.project_id,r.source_id
       FROM project_revisions r
       JOIN projects p ON p.id=r.project_id
       WHERE p.deleted_at IS NULL
       ORDER BY r.project_id,r.revision_number,r.id`,
    )
    .all();
}

function estimateLiveBackupBytes() {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    database.exec("PRAGMA busy_timeout=30000; BEGIN");
    const files = [
      ...fontBackupRows(database),
      ...projectSourceRows(database),
      ...projectFinalArtifactRows(database),
    ];
    const revisions = projectRevisionRows(database);
    // Account for committed pages in the WAL, but omit pages VACUUM INTO discards.
    const pageCount = BigInt(
      database.prepare("PRAGMA page_count").get().page_count,
    );
    const freePages = BigInt(
      database.prepare("PRAGMA freelist_count").get().freelist_count,
    );
    const databaseBytes =
      (pageCount - freePages) *
      BigInt(database.prepare("PRAGMA page_size").get().page_size);
    return {
      databaseBytes,
      ...estimateArchiveBytes(databaseBytes, files, revisions.length),
    };
  } finally {
    database.close();
  }
}

function estimateArchiveBytes(databaseBytes, files, revisionCount) {
  let dataBytes = databaseBytes;
  for (const file of files) {
    // Invalid metadata is handled by the existing snapshot validation.
    if (Number.isSafeInteger(file.size) && file.size >= 0)
      dataBytes += BigInt(file.size);
  }

  // Allow for the manifest, tar framing, and allocation of Source files
  // and directories. The staging tree and plaintext tar coexist.
  const metadataBytes =
    64n * 1024n +
    BigInt(files.length) * 16n * 1024n +
    BigInt(revisionCount) * 512n;
  const tarBytes = dataBytes + metadataBytes;
  return {
    temporaryBytes: 2n * tarBytes,
    // age adds a recipient header and a 16-byte tag per 64 KiB chunk.
    encryptedBytes: tarBytes + 64n * 1024n + 16n * (tarBytes / 65_536n + 1n),
  };
}

async function readBackupCapacity(temporaryRoot, reserve) {
  const temporaryReserve = BigInt(reserve.temporaryReserveBytes);
  const destinationReserve = BigInt(reserve.destinationReserveBytes);
  // A new destination will use the filesystem of its nearest existing parent.
  let destinationProbe = destination;
  let destinationInfo;
  for (;;) {
    try {
      destinationInfo = await stat(destinationProbe);
      break;
    } catch (error) {
      const parent = dirname(destinationProbe);
      if (error.code !== "ENOENT" || parent === destinationProbe) throw error;
      destinationProbe = parent;
    }
  }
  const [temporaryInfo, temporaryFs, destinationFs] = await Promise.all([
    stat(temporaryRoot),
    statfs(temporaryRoot, { bigint: true }),
    statfs(destinationProbe, { bigint: true }),
  ]);
  const temporaryFree = temporaryFs.bavail * temporaryFs.bsize;
  const destinationFree = destinationFs.bavail * destinationFs.bsize;
  if (temporaryInfo.dev === destinationInfo.dev) {
    return {
      temporary: {
        label: `shared filesystem (${temporaryRoot} and ${destination})`,
        availableBytes:
          temporaryFree < destinationFree ? temporaryFree : destinationFree,
        reserveBytes:
          temporaryReserve > destinationReserve
            ? temporaryReserve
            : destinationReserve,
        blockSize: temporaryFs.bsize,
      },
    };
  }
  return {
    temporary: {
      label: `temporary filesystem (${temporaryRoot})`,
      availableBytes: temporaryFree,
      reserveBytes: temporaryReserve,
      blockSize: temporaryFs.bsize,
    },
    destination: {
      label: `destination filesystem (${destination})`,
      availableBytes: destinationFree,
      reserveBytes: destinationReserve,
    },
  };
}

function checkBackupCapacity(space, { temporaryBytes, encryptedBytes }) {
  if (space.destination === undefined) {
    assertBackupSpace(space.temporary, temporaryBytes + encryptedBytes);
  } else {
    assertBackupSpace(space.temporary, temporaryBytes);
    assertBackupSpace(space.destination, encryptedBytes);
  }
}

function assertBackupSpace(
  { label, availableBytes, reserveBytes },
  estimatedBytes,
) {
  const requiredBytes = estimatedBytes + reserveBytes;
  if (availableBytes < requiredBytes)
    throw Object.assign(
      new Error(
        `Insufficient space for backup on ${label}: requires at least ${requiredBytes} free bytes, ${availableBytes} available (estimated ${estimatedBytes}, reserve ${reserveBytes})`,
      ),
      { code: "ENOSPC" },
    );
}

function snapshotLimit(space, databaseBytes) {
  const { availableBytes, reserveBytes, blockSize } = space;
  // The empty SQLite target can also write a rollback journal header.
  const allocated = (bytes) =>
    ((bytes + blockSize - 1n) / blockSize) * blockSize;
  const journalBytes = allocated(64n * 1024n);
  // A loss of free space while waiting for the guard must not look like growth.
  assertBackupSpace(space, journalBytes + allocated(databaseBytes));
  return (
    ((availableBytes - reserveBytes - journalBytes) / blockSize) * blockSize
  );
}

async function createSnapshot(snapshot, temporaryRoot, reserve, estimate) {
  // Both attempts run under the same snapshot guard, before lease registration.
  let space = await readBackupCapacity(temporaryRoot, reserve);
  for (let attempt = 1; attempt <= 2; attempt++) {
    const maximumBytes = snapshotLimit(space.temporary, estimate.databaseBytes);
    try {
      await run("/usr/bin/prlimit", [
        `--fsize=${maximumBytes}:${maximumBytes}`,
        "--core=0",
        "--",
        process.execPath,
        fileURLToPath(new URL("./backup-snapshot.mjs", import.meta.url)),
        databasePath,
        snapshot,
      ]);
      return;
    } catch (error) {
      const failure = new Error(
        `Could not create the SQLite snapshot with a ${maximumBytes}-byte file limit: ${error.message}`,
        { cause: error },
      );
      // Require the writer's actual limit signal, a full target and committed
      // DB pages crossing this attempt's limit. Never interpret child stderr.
      // The snapshot child reserves exit 74 for an observed SIGXFSZ with IOERR.
      if (
        !(error.signal === "SIGXFSZ" && error.exitCode === null) &&
        !(error.signal === null && error.exitCode === 74)
      )
        throw failure;
      failure.message += " (SIGXFSZ)";
      const partial = await lstat(snapshot, { bigint: true });
      if (
        !partial.isFile() ||
        partial.nlink !== 1n ||
        partial.size !== maximumBytes
      )
        throw failure;

      // The writer has closed. Discard only this private target and its
      // sidecars before measuring free blocks, never credit their nominal size.
      for (const suffix of ["-journal", "-wal", "-shm", ""])
        await rm(snapshot + suffix, { force: true });
      estimate = estimateLiveBackupBytes();
      if (estimate.databaseBytes <= maximumBytes) throw failure;
      if (attempt === 2)
        throw Object.assign(failure, { code: "BACKUP_DATA_GROWTH" });

      space = await readBackupCapacity(temporaryRoot, reserve);
      try {
        checkBackupCapacity(space, estimate);
      } catch (cause) {
        throw new Error(`${failure.message}\n${cause.message}`, { cause });
      }
    }
  }
}

async function copyProjectSources(sources, revisions, work, storageRoot) {
  const copied = [];
  for (const source of sources) {
    const storageKey = projectSourceStorageKey(source);
    const relativePath = `project-sources/${source.id}/source.zip`;
    const directory = join(work, "project-sources", source.id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const destinationPath = join(work, relativePath);
    await copyVerifiedRegularFile(
      storageKey,
      destinationPath,
      source.size,
      source.sha256,
      () => openBackupFile(storageRoot, storageKey),
    );
    copied.push({
      id: source.id,
      relativePath,
      size: source.size,
      sha256: source.sha256,
    });
  }
  return {
    sources: copied,
    revisions: revisions.map((revision) => ({
      revisionId: revision.revision_id,
      projectId: revision.project_id,
      sourceId: revision.source_id,
    })),
  };
}

async function copyProjectFinalArtifacts(artifacts, work, storageRoot) {
  // An SVG directory can contain hundreds of files. Reuse its descriptor for
  // the batch, then check that the directory chain still matches.
  const directories = Map.groupBy(artifacts, ({ storagePath }) =>
    dirname(storagePath),
  );
  for (const [directory, files] of directories) {
    await mkdir(join(work, directory), { recursive: true, mode: 0o700 });
    await withStorageDirectory(
      storageRoot,
      directory.split("/"),
      async (openFile) => {
        for (const { storagePath, size, sha256: hash } of files) {
          await copyVerifiedRegularFile(
            storagePath,
            join(work, storagePath),
            size,
            hash,
            () => openFile(basename(storagePath)),
            "Project final artifact",
          );
        }
      },
    );
  }
}

async function copyVerifiedRegularFile(
  storageKey,
  destinationPath,
  expectedSize,
  expectedSha256,
  openSource,
  label = "Project Source",
) {
  let source;
  let destinationHandle;
  try {
    source = await openSource();
    const sourceStat = await source.stat();
    if (!sourceStat.isFile() || sourceStat.nlink !== 1)
      throw new StorageFileMismatchError(
        `${label} must be a single-link regular file`,
      );
    if (sourceStat.size !== expectedSize)
      throw new StorageFileMismatchError(
        `${label} size does not match the database snapshot`,
      );
    destinationHandle = await open(destinationPath, "wx", 0o600);
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(Math.min(expectedSize, 1024 * 1024));
    let readPosition = 0;
    while (readPosition < expectedSize) {
      const { bytesRead } = await source.read(
        buffer,
        0,
        Math.min(buffer.length, expectedSize - readPosition),
        readPosition,
      );
      if (bytesRead === 0)
        throw new StorageFileMismatchError(
          `${label} was truncated during backup`,
        );
      hash.update(buffer.subarray(0, bytesRead));
      let written = 0;
      while (written < bytesRead) {
        const result = await destinationHandle.write(
          buffer,
          written,
          bytesRead - written,
          readPosition + written,
        );
        if (result.bytesWritten === 0)
          throw new Error(`${label} backup write made no progress`);
        written += result.bytesWritten;
      }
      readPosition += bytesRead;
    }
    await destinationHandle.sync();
    const after = await source.stat();
    if (
      readPosition !== expectedSize ||
      hash.digest("hex") !== expectedSha256 ||
      after.size !== sourceStat.size ||
      after.mtimeMs !== sourceStat.mtimeMs ||
      after.ctimeMs !== sourceStat.ctimeMs ||
      after.nlink !== 1
    )
      throw new StorageFileMismatchError(
        `${label} content does not match the database snapshot`,
      );
  } catch (error) {
    // Only a missing input contradicts the snapshot, not a missing destination.
    const CopyError =
      !source && error.code === "ENOENT" ? StorageFileMismatchError : Error;
    throw new CopyError(`Could not back up ${label} ${storageKey}: ${error}`, {
      cause: error,
    });
  } finally {
    await source?.close().catch(() => {});
    await destinationHandle?.close().catch(() => {});
  }
  const copiedStat = await stat(destinationPath);
  if (copiedStat.size !== expectedSize)
    throw new StorageFileMismatchError(
      `${label} changed while the backup was being created: ${storageKey}`,
    );
}

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function uploadIfConfigured(path) {
  const executable = process.env.BACKUP_UPLOAD_EXECUTABLE;
  if (!executable) return;
  const args = JSON.parse(process.env.BACKUP_UPLOAD_ARGS_JSON ?? "[]");
  if (!Array.isArray(args) || !args.every((value) => typeof value === "string"))
    throw new Error("BACKUP_UPLOAD_ARGS_JSON must be a string array");
  await run(executable, [...args, path]);
}

function run(command, args, inherited = []) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      stdio: [
        "ignore",
        "ignore",
        "pipe",
        ...inherited,
        ...(backupRun ? [backupRun.fd] : []),
      ],
      shell: false,
    });
    let error = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      if (error.length < 8192) error += chunk;
    });
    child.once("error", reject);
    child.once("close", (code, signal) =>
      code === 0
        ? resolvePromise()
        : reject(
            Object.assign(
              new Error(
                `${command} failed${signal ? ` (${signal})` : ""}: ${error}`,
              ),
              { exitCode: code, signal },
            ),
          ),
    );
  });
}

function absolutePath(value, name) {
  if (!value.startsWith("/") || resolve(value) !== value)
    throw new Error(`${name} must be an absolute normalized path`);
  return value;
}

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}
