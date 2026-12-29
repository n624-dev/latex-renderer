import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { URL } from "node:url";
export { openStorageFile as openBackupFile } from "../../packages/database/src/storage-file.ts";

const finalOutputPath =
  /^jobs\/job_[a-f0-9]{32}\/(?:output|outputs\/[1-9][0-9]*)\/(?:result\.pdf|svg\/(?:manifest\.json|objects\/(?:math|tikz)-[0-9]{6}\.svg))$/;
const backupFilePath =
  /^(?:manifest\.json|renderer\.sqlite3|fonts\/[a-f0-9]{64}|project-sources\/source_[a-f0-9]{32}\/source\.zip)$/;
const maxArchiveEntries = 1_000_000;

function hasKeptJobs(database) {
  return database
    .prepare("SELECT 1 FROM sqlite_schema WHERE name='project_kept_jobs'")
    .get();
}

export function availableUnbackedArtifactSql(database) {
  return `a.storage_available=1 AND NOT EXISTS (
    SELECT 1 FROM project_final_output_matches f WHERE f.job_id=a.job_id AND f.id=a.id
  )${
    hasKeptJobs(database)
      ? ` AND NOT EXISTS (
    SELECT 1 FROM project_kept_output_matches k WHERE k.job_id=a.job_id AND k.id=a.id
  )`
      : ""
  }`;
}

function fontStoragePath(sha256, size) {
  if (
    typeof sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > 32 * 1024 ** 2
  )
    throw new Error("Font backup metadata is invalid");
  return `fonts/${sha256}`;
}

export function fontBackupRows(database) {
  const objects = database
    .prepare(
      `SELECT name,type FROM sqlite_schema WHERE name IN
      ('schema_migrations','font_versions','font_registration_evidence','font_registration_blobs',
       'font_update_targets','font_update_operations','font_update_registrations',
       'idx_font_update_running','idx_font_update_slot',
       'immutable_font_update_request','retain_font_update_registration')`,
    )
    .all();
  const schema = new Map(objects.map(({ name, type }) => [name, type]));
  const hasStore = schema.has("font_versions");
  const hasEvidence =
    schema.has("font_registration_evidence") ||
    schema.has("font_registration_blobs");
  const updates = [
    "font_update_targets",
    "font_update_operations",
    "font_update_registrations",
  ];
  const hasUpdates = updates.some((name) => schema.has(name));
  if (
    hasUpdates &&
    (!hasEvidence ||
      updates.some((name) => schema.get(name) !== "table") ||
      schema.get("idx_font_update_running") !== "index" ||
      schema.get("idx_font_update_slot") !== "index" ||
      schema.get("immutable_font_update_request") !== "trigger" ||
      schema.get("retain_font_update_registration") !== "trigger")
  )
    throw new Error("Incomplete font backup schema");
  // Check the first absent migration before accepting a legacy shape.
  if (!hasUpdates && schema.has("schema_migrations")) {
    const missing = !hasStore
      ? "_font_store.sql"
      : !hasEvidence
        ? "_font_registration_evidence.sql"
        : "_font_updates.sql";
    const migrations = readdirSync(
      new URL("../migrations/", import.meta.url),
    ).filter((name) => /^\d{3}_/.test(name) && name.slice(3) === missing);
    if (
      schema.get("schema_migrations") !== "table" ||
      migrations.length !== 1 ||
      database
        .prepare("SELECT 1 FROM schema_migrations WHERE version>=? LIMIT 1")
        .get(Number(migrations[0].slice(0, 3)))
    )
      throw new Error("Incomplete font backup schema");
  }
  if (!hasStore && !hasEvidence) return [];
  if (
    schema.get("font_versions") !== "table" ||
    (hasEvidence &&
      (schema.get("font_registration_evidence") !== "table" ||
        schema.get("font_registration_blobs") !== "view"))
  )
    throw new Error("Incomplete font backup schema");

  // Setup also imports this boundary before the application is built.
  // Load the store's validator only for snapshots with registration evidence.
  if (hasUpdates)
    createRequire(import.meta.url)(
      "../../packages/database/dist/font-updates.js",
    ).validateFontUpdates(database);
  const rows = schema.has("font_registration_blobs")
    ? createRequire(import.meta.url)(
        "../../packages/database/dist/font-evidence.js",
      ).registrationBlobs(database)
    : database
        .prepare(
          "SELECT sha256,size FROM font_versions WHERE state IN ('ready','disabled')",
        )
        .iterate();
  const files = new Map();
  for (const { sha256, size } of rows) {
    const storagePath = fontStoragePath(sha256, size);
    const previous = files.get(sha256);
    if (previous && previous.size !== size)
      throw new Error("Font backup metadata is invalid");
    if (!previous) files.set(sha256, { sha256, size, storagePath });
  }
  return [...files.keys()].sort().map((sha256) => files.get(sha256));
}

export function projectFinalArtifactRows(database) {
  if (
    !database
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE name='project_final_versions'",
      )
      .get()
  )
    return [];
  const finals = retainedRows(database, false);
  if (!hasKeptJobs(database)) return finals;
  // Validate both snapshots, but copy and charge a shared generation once.
  const finalJobs = new Set(finals.map(({ jobId }) => jobId));
  return finals.concat(
    retainedRows(database, true).filter(({ jobId }) => !finalJobs.has(jobId)),
  );
}

function retainedRows(database, kept) {
  const jobs = kept ? "project_kept_jobs" : "project_final_versions";
  const files = kept
    ? "project_kept_artifacts"
    : "project_final_version_artifacts";
  const matches = kept
    ? "project_kept_output_matches"
    : "project_final_output_matches";
  const link = kept ? "s.job_id=f.job_id" : "s.project_id=f.project_id";
  const invalid = database
    .prepare(
      `SELECT f.project_id FROM ${jobs} f
    WHERE NOT EXISTS (
      SELECT 1 FROM jobs j JOIN project_revisions r ON r.id=j.project_revision_id
      JOIN projects p ON p.id=r.project_id JOIN sources src ON src.id=r.source_id
      WHERE j.id=f.job_id AND p.id=f.project_id AND p.deleted_at IS NULL
        AND j.user_id=p.owner_user_id AND src.owner_user_id=j.user_id
        AND j.source_id=src.id AND j.source_sha256=src.sha256 AND j.source_size=src.size
        AND src.status='ready' AND j.entrypoint=r.entrypoint AND j.engine=r.engine
        AND j.deletion_status='retained')
    OR NOT EXISTS (SELECT 1 FROM ${files} s
      WHERE ${link} AND s.type='pdf' AND s.relative_path='result.pdf')
    OR EXISTS (SELECT 1 FROM project_final_output_candidates a WHERE a.job_id=f.job_id
      AND NOT EXISTS (SELECT 1 FROM ${files} s
        WHERE ${link} AND s.relative_path=a.relative_path))
    LIMIT 1`,
    )
    .get();
  if (invalid)
    throw new Error(
      "Project final artifact selection is incomplete or changed",
    );
  return database
    .prepare(
      `SELECT f.project_id AS projectId,j.project_revision_id AS revisionId,j.source_id AS sourceId,
    f.job_id AS jobId,s.storage_generation AS generation,s.relative_path AS relativePath,s.size,s.sha256,m.id AS matchedId
    FROM ${jobs} f LEFT JOIN jobs j ON j.id=f.job_id
    JOIN ${files} s ON ${link}
    LEFT JOIN ${matches} m ON m.project_id=f.project_id AND m.job_id=f.job_id AND m.relative_path=s.relative_path
    ORDER BY f.project_id,f.job_id,s.relative_path`,
    )
    .all()
    .map(({ matchedId, ...row }) => {
      if (
        matchedId === null ||
        row.revisionId === null ||
        row.sourceId === null
      )
        throw new Error(
          "Project final artifact selection is incomplete or changed",
        );
      const output =
        row.generation === null ? "output" : `outputs/${row.generation}`;
      const storagePath = `jobs/${row.jobId}/${output}/${row.relativePath}`;
      if (
        !finalOutputPath.test(storagePath) ||
        !Number.isSafeInteger(row.size) ||
        row.size < 0 ||
        !/^[a-f0-9]{64}$/.test(row.sha256)
      )
        throw new Error("Project final artifact metadata is invalid");
      return { ...row, storagePath };
    });
}

// integrity_check does not check references: both are required, including for
// old format-1 database-only archives.
export function assertBackupDatabase(database) {
  const integrity = database.prepare("PRAGMA integrity_check").all();
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok")
    throw new Error("SQLite integrity_check failed");
  if (database.prepare("PRAGMA foreign_key_check").get())
    throw new Error("SQLite foreign_key_check failed");
  // Older archives have none of the request objects.
  const objects = database
    .prepare(
      "SELECT name FROM sqlite_schema WHERE name IN ('sign_in_requests','sign_in_limits','retire_sign_in_request')",
    )
    .all();
  if (objects.length !== 0 && objects.length !== 3)
    throw new Error("Incomplete access request schema");
}

export function readBackupApplicationIdentity(manifest) {
  if (manifest == null) return null;
  const {
    version,
    commit,
    rendererRuntimeFingerprint,
    rendererRuntimeIdentity,
  } = manifest;
  if (
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/.test(version) ||
    typeof commit !== "string" ||
    !/^[a-f0-9]{40}$/.test(commit) ||
    typeof rendererRuntimeFingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(rendererRuntimeFingerprint)
  )
    throw new Error("Invalid backup application release identity");
  if (
    rendererRuntimeIdentity !== undefined &&
    (rendererRuntimeIdentity?.schemaVersion !== 2 ||
      typeof rendererRuntimeIdentity.fingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(rendererRuntimeIdentity.fingerprint))
  )
    throw new Error("Invalid backup Runtime identity");
  return {
    version,
    commit,
    rendererRuntimeFingerprint,
    ...(rendererRuntimeIdentity === undefined
      ? {}
      : {
          rendererRuntimeIdentity: {
            schemaVersion: rendererRuntimeIdentity.schemaVersion,
            fingerprint: rendererRuntimeIdentity.fingerprint,
          },
        }),
  };
}

export function projectSourceStorageKey(source) {
  if (
    typeof source.id !== "string" ||
    !/^source_[a-f0-9]{32}$/.test(source.id) ||
    !Number.isSafeInteger(source.size) ||
    source.size < 0 ||
    typeof source.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(source.sha256)
  )
    throw new Error("Project Source metadata is invalid");
  const current = `sources/${source.id}/source.zip`;
  // Migration v3 retained the original job input and derived its Source ID
  // from exactly this job suffix. Do not allow arbitrary DB-supplied paths.
  const legacy = `jobs/job_${source.id.slice("source_".length)}/input/source.zip`;
  if (source.storage_key !== current && source.storage_key !== legacy)
    throw new Error("Project Source storage key is invalid");
  return source.storage_key;
}

function expectedBackupEntries(manifest) {
  const files = new Map([["manifest.json", null]]);
  const directories = new Set();
  const add = (path, size) => {
    if (
      typeof path !== "string" ||
      (!backupFilePath.test(path) && !finalOutputPath.test(path)) ||
      files.has(path) ||
      !Number.isSafeInteger(size) ||
      size < 0
    )
      throw new Error("Backup manifest file entries are invalid");
    files.set(path, size);
    // A directory entry is optional, but it must be an ancestor of a
    // recorded file. Siblings with many SVGs share the same directory budget.
    for (
      let end = path.lastIndexOf("/");
      end !== -1;
      end = path.lastIndexOf("/", end - 1)
    ) {
      const directory = path.slice(0, end + 1);
      if (directories.has(directory)) break;
      directories.add(directory);
    }
    if (files.size + directories.size > maxArchiveEntries)
      throw new Error("Backup archive exceeds its entry limit");
  };
  add("renderer.sqlite3", manifest.database?.size);
  if (manifest.format === 2) {
    if (!Array.isArray(manifest.projectSources?.sources))
      throw new Error("Project Source backup manifest is invalid");
    for (const source of manifest.projectSources.sources)
      add(source?.relativePath, source?.size);
  }
  const fonts = manifest.fonts ?? [];
  if (!Array.isArray(fonts)) throw new Error("Font backup manifest is invalid");
  for (const font of fonts) {
    if (fontStoragePath(font?.sha256, font?.size) !== font.storagePath)
      throw new Error("Font backup manifest is invalid");
    add(font.storagePath, font.size);
  }
  const artifacts = manifest.projectFinalArtifacts ?? [];
  if (!Array.isArray(artifacts))
    throw new Error("Project final artifact manifest is invalid");
  for (const artifact of artifacts) add(artifact?.storagePath, artifact?.size);
  return { files, directories };
}

export async function validateBackupArchive(path, manifest) {
  const { files, directories } = expectedBackupEntries(manifest);
  // GNU tar escapes control characters in names. Parse each verbose line once
  // and match its member type, exact path and size against the backup boundary.
  const listing = spawn(
    "/usr/bin/tar",
    ["-tvf", path, "--numeric-owner", "--full-time", "--quoting-style=escape"],
    {
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      env: { ...process.env, LC_ALL: "C" },
    },
  );
  let error = "";
  listing.stderr.setEncoding("utf8").on("data", (chunk) => {
    if (error.length < 8192) error += chunk.slice(0, 8192 - error.length);
  });
  const finished = new Promise((resolve, reject) => {
    listing.once("error", reject);
    listing.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`tar failed: ${error}`));
    });
  });
  const lines = createInterface({ input: listing.stdout, crlfDelay: Infinity });
  try {
    await Promise.all([
      finished,
      (async () => {
        for await (const line of lines) {
          const fields =
            /^([-d])\S{9}\s+\d+\/\d+\s+(\d+)\s+\S+\s+\S+ (.+)$/.exec(line);
          if (!fields)
            throw new Error(
              "Backup archive contains an unsafe or duplicate entry",
            );
          const [, type, bytes, entry] = fields;
          const size = Number(bytes);
          if (type === "d" && size === 0 && directories.delete(entry)) continue;
          if (
            type === "-" &&
            Number.isSafeInteger(size) &&
            files.has(entry) &&
            (files.get(entry) === null || files.get(entry) === size)
          )
            files.delete(entry);
          else
            throw new Error(
              "Backup archive contains an unsafe or duplicate entry",
            );
        }
      })(),
    ]);
    if (files.size)
      throw new Error("Backup archive is missing files listed in its manifest");
  } finally {
    lines.close();
    if (listing.exitCode === null && listing.signalCode === null)
      listing.kill();
    await finished.catch(() => {});
  }
}

// Only run on private copies. A Draft preview reads its frozen files instead
// of jobs.source_id. Terminal transitions release those files via the same
// triggers used by the Worker, so collect the archive inventory afterwards.
export function reconcileSnapshotJobs(database, at) {
  database.exec("BEGIN");
  database.exec(`
    UPDATE jobs SET lease_owner=NULL,lease_expires_at=NULL,heartbeat_at=NULL
    WHERE lease_owner IS NOT NULL AND status='canceled'
  `);
  const cancel = `UPDATE jobs AS j SET status='canceled',render_status='canceled',
    error_code='BACKUP_INPUT_UNAVAILABLE',error_message='Job input was not backed up',
    completed_at=:at,updated_at=:at,lease_owner=NULL,lease_expires_at=NULL,
    heartbeat_at=NULL,reserved_output_bytes=0,output_size=0
    WHERE status IN ('reserved','uploading','queued','validating','running')`;
  database
    .prepare(
      `${cancel} AND source_id IS NULL AND NOT (
    status IN ('queued','validating','running')
    AND EXISTS (SELECT 1 FROM job_draft_input_files f
      WHERE f.job_id=j.id AND f.path=j.entrypoint)
    AND NOT EXISTS (SELECT 1 FROM job_draft_input_files f
      LEFT JOIN sources s ON s.id=f.source_id
      WHERE f.job_id=j.id AND (s.owner_user_id IS NOT j.user_id OR s.status<>'ready'))
  )`,
    )
    .run({ at });
  database
    .prepare(
      `${cancel} AND source_id IS NOT NULL
    AND source_id NOT IN (${projectSourceIds(database)})`,
    )
    .run({ at });
  database.exec("COMMIT");
}

function projectSourceIds(database) {
  const hasDrafts =
    database
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='project_draft_files'",
      )
      .get() !== undefined;
  const hasPreviewInputs =
    database
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='job_draft_input_files'",
      )
      .get() !== undefined;
  return `SELECT r.source_id FROM project_revisions r JOIN projects p ON p.id=r.project_id
       WHERE p.deleted_at IS NULL
       ${
         hasDrafts
           ? `UNION
       SELECT f.source_id FROM project_draft_files f JOIN projects p ON p.id=f.project_id
       WHERE p.deleted_at IS NULL`
           : ""
       }
       ${
         hasPreviewInputs
           ? `UNION
       SELECT f.source_id FROM job_draft_input_files f JOIN jobs j ON j.id=f.job_id
       WHERE j.status IN ('queued','validating','running') OR j.lease_owner IS NOT NULL`
           : ""
       }`;
}

export function projectSourceRows(database) {
  return database
    .prepare(
      `SELECT s.id,s.storage_key,s.size,s.sha256 FROM sources s WHERE s.id IN (
       ${projectSourceIds(database)}
     ) ORDER BY s.id`,
    )
    .all();
}
