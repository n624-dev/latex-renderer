import { boundedIntegerEnvironment } from "./environment.mjs";
import { acquireInheritedMutationLockForPath } from "./inherited-mutation-lock.mjs";
import { fstatSync, lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { parseEnv } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

// Both processes use the same database directory. Lock the directory, never
// the SQLite file, and keep Docker operations outside database transactions.
export async function tryPreviewRuntimeLock(databasePath, operation) {
  try {
    return await acquireInheritedMutationLockForPath(dirname(databasePath), {
      directory: true,
      allowGroupWrite: true,
      shared: operation === "preview",
    });
  } catch (error) {
    if (error?.code === "MUTATION_LOCK_BUSY") return undefined;
    throw error;
  }
}

// By default preserve the exact Runtime until artifact GC removes its PDF.
// A retention timeout is not proof that a running conversion has stopped.
// Missing/unreadable databases fail closed; pre-preview schemas have no pins.
export function retainedPreviewRuntimeIds(
  databasePath,
  keepPreviewRuntimes = true,
) {
  // SQLite can open a temporary or in-memory database with no preview rows.
  if (
    !databasePath ||
    databasePath === ":memory:" ||
    typeof keepPreviewRuntimes !== "boolean"
  )
    throw new Error("Invalid preview Runtime protection settings");
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    if (
      !db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='job_preview_documents'",
        )
        .get()
    )
      return new Set();
    // Schemas before migration 50 do not have pages with other PNG sizes.
    const variants = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='job_preview_variants'",
      )
      .get();
    const result = new Set();
    for (const row of db
      .prepare(
        `SELECT DISTINCT runtime_image, running FROM (
          SELECT d.runtime_image,
            EXISTS (SELECT 1 FROM job_preview_requests r WHERE r.job_id=d.job_id AND r.status='running')
            ${variants ? "OR EXISTS (SELECT 1 FROM job_preview_variants r WHERE r.job_id=d.job_id AND r.status='running')" : ""} AS running,
            EXISTS (SELECT 1 FROM artifacts a WHERE a.id=d.pdf_artifact_id AND a.job_id=d.job_id
              AND a.relative_path='result.pdf' AND a.type='pdf' AND a.sha256=d.pdf_sha256) AS retained
          FROM job_preview_documents d
        ) WHERE running OR retained`,
      )
      .iterate()) {
      if (
        typeof row.runtime_image !== "string" ||
        !/^sha256:[a-f0-9]{64}$/.test(row.runtime_image)
      )
        throw new Error("Invalid retained preview Runtime identity");
      // Validate even the PDF-only rows before relaxing protection.
      if (keepPreviewRuntimes !== false || row.running)
        result.add(row.runtime_image);
    }
    return result;
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [, , command, fallback, file, check, ...extra] = process.argv;
  const directoryOnly = command === "--preview-runtime-directory";
  if (
    (!directoryOnly && command !== "--retained-preview-runtimes") ||
    !fallback ||
    (check !== undefined &&
      (directoryOnly || check !== "--check-directory-fd=8")) ||
    extra.length
  )
    throw new Error(
      "usage: image-cleanup-policy.mjs (--retained-preview-runtimes | --preview-runtime-directory) DATABASE_PATH [RENDERER_ENV [--check-directory-fd=8]]",
    );
  const settings = file ? parseEnv(readFileSync(file, "utf8")) : process.env;
  const database = file ? (settings.DATABASE_PATH ?? fallback) : fallback;
  const policy = imageCleanupPolicy(settings);
  const directory = dirname(database);
  if (directoryOnly) {
    const info = lstatSync(directory);
    if (
      !isAbsolute(database) ||
      /[\r\n]/.test(database) ||
      !info.isDirectory() ||
      info.mode & 0o002
    )
      throw new Error("Invalid preview Runtime directory");
    process.stdout.write(directory);
  } else {
    if (check) {
      const locked = fstatSync(8, { bigint: true });
      const current = lstatSync(directory, { bigint: true });
      if (
        !current.isDirectory() ||
        current.dev !== locked.dev ||
        current.ino !== locked.ino
      )
        throw new Error("Preview Runtime directory changed during cleanup");
    }
    for (const id of retainedPreviewRuntimeIds(
      database,
      policy.keepPreviewRuntimes,
    ))
      process.stdout.write(`${id}\n`);
  }
}

export function imageCleanupPolicy(environment) {
  const keep = environment.IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES ?? "true";
  if (!["true", "false"].includes(keep))
    throw new Error(
      "IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES must be true or false",
    );
  return {
    keepPreviewRuntimes: keep === "true",
    intervalHours: boundedIntegerEnvironment(
      environment,
      "IMAGE_CLEANUP_INTERVAL_HOURS",
      24,
      0,
      720,
    ),
    retentionHours: boundedIntegerEnvironment(
      environment,
      "IMAGE_CLEANUP_RETENTION_HOURS",
      24,
      0,
      8760,
    ),
    cacheMaxGiB: boundedIntegerEnvironment(
      environment,
      "IMAGE_BUILD_CACHE_MAX_GIB",
      2,
      0,
      1024,
    ),
  };
}

// A short-lived manager must check due housekeeping before its idle deadline.
// Keep the original five-minute probe cadence for ordinary/15-minute use.
export function imageCleanupProbeInterval(idle) {
  return idle.enabled
    ? Math.min(5 * 60_000, Math.max(1000, Math.floor(idle.timeoutMs / 2)))
    : 5 * 60_000;
}

export function eligibleManagedImage(
  info,
  protectedIds,
  retentionHours,
  now = Date.now(),
) {
  if (!info?.Id || protectedIds.has(info.Id)) return false;
  const created = Date.parse(info.Created);
  if (!Number.isFinite(created) || now - created < retentionHours * 3_600_000)
    return false;
  const labels = info.Config?.Labels ?? {};
  const runtime = Boolean(
    labels["jp.n624.latex-renderer.base-image-id"] &&
    labels["jp.n624.latex-renderer.renderer-runtime-fingerprint"],
  );
  const base =
    labels["org.opencontainers.image.title"] === "latex-renderer-texlive" &&
    labels["jp.n624.latex-renderer.texlive.profile-kind"] ===
      "language-neutral-maximal" &&
    labels["jp.n624.latex-renderer.base-kind"] === "texlive-only-v1";
  return runtime || base;
}
