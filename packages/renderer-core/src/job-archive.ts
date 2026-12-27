import { createHash } from "node:crypto";
import { normalize, sep } from "node:path";
import { addAbortSignal, Readable } from "node:stream";
import { staleJobArchiveDescriptor } from "@latex-renderer/contracts";
import {
  ARTIFACT_DOWNLOAD_LEASE_MS,
  artifactHoursForJob,
  artifactRetentionExpiresAt,
  artifactStoragePath,
  bindArtifactDownloadLeases,
  ProjectOperations,
  type ProjectActor,
  type ArtifactRow,
  type JobRow,
  type RendererDatabase,
} from "@latex-renderer/database";
import { AppError, newId, nowIso } from "@latex-renderer/shared";
import type { DocumentRequirementInventory } from "./document-requirements.js";
import { jobArchiveManifest } from "./job-archive-manifest.js";
import yazl from "yazl";
import {
  assertRevisionJobMatch,
  openVerifiedProjectSource,
  openSizedDownload,
  openVerifiedDownload,
} from "./project-source.js";
import type { openSourceDownload } from "./source-download.js";

type OpenedSource = Pick<
  Awaited<ReturnType<typeof openSourceDownload>>,
  "stream" | "closed" | "size" | "sha256" | "expiresAt"
>;

const finishedStatuses: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "timeout",
  "canceled",
  "rejected",
]);

/**
 * One ZIP with the available outputs of a finished Job and, on request, its
 * original Source. Every file is verified before the first byte is sent.
 */
export async function jobArchiveResponse(input: {
  database: RendererDatabase;
  storageRoot: string;
  retentionHours: number;
  /** Authenticates and authorizes. Called again before the first byte. */
  readJob: () => JobRow;
  /** Same authorization as the revision ZIP route, also rechecked before streaming. */
  revisionActor?: () => ProjectActor;
  openSource?:
    ((sourceId: string, sha256: string) => Promise<OpenedSource>) | undefined;
  signal: AbortSignal;
  head?: boolean;
  publicOrigin?: string;
  inventory?: DocumentRequirementInventory;
  expectedManifestSha256?: string | undefined;
  onManifest?: (metadata: {
    manifestSha256: string;
    expiresAt: string | null;
  }) => void;
  /** The Web app also offers a committed PDF while the SVG stage runs. */
  web?: { audit: (rows: ArtifactRow[], sourceSha256?: string) => void };
}): Promise<Response> {
  const { database, storageRoot, retentionHours, signal } = input;
  const readJob = () => {
    const job = input.readJob();
    requireJobOutputs(database, job, retentionHours, !!input.web);
    return job;
  };
  function savedSource(job: JobRow) {
    if (!input.openSource || !job.project_revision_id) return;
    const actor = input.revisionActor?.();
    if (!actor || actor.userId !== job.user_id) throw sourceUnavailable();
    const projectId = database.projects.revisionOwned(
      job.project_revision_id,
      actor.userId,
    )?.project_id;
    if (!projectId) throw sourceUnavailable();
    const { revision, source } = new ProjectOperations(database).revision(
      actor,
      projectId,
      job.project_revision_id,
    );
    assertRevisionJobMatch(job, revision, source);
    return source;
  }
  const list = (id: string) => [
    ...database.artifacts.listDownloadable(id, { retentionHours }),
    ...database.artifacts.listPreviewVariants(id, { retentionHours }),
  ];
  const { job, rows, leases, saved } = database.transaction(() => {
    const job = readJob();
    const rows = list(job.id);
    if (!rows.length && input.web)
      throw new AppError(
        "ARTIFACT_NOT_FOUND",
        "No downloadable artifacts exist",
        404,
      );
    if (rows.length === 0) throw outputsUnavailable();
    for (const row of rows) assertStoredArtifactPath(row.relative_path);
    return {
      job,
      saved: savedSource(job),
      rows,
      leases: rows.map((row) => leaseArtifact(database, row)),
    };
  });
  let source: OpenedSource | undefined;
  let handedOff = false;
  try {
    const inventory = await input.inventory?.reference(job.runtime_digest);
    if (saved) {
      const file = await openVerifiedProjectSource(storageRoot, saved, signal);
      const stream = file.createReadStream({ signal, start: 0 });
      source = {
        stream,
        closed: new Promise<void>((resolve) => {
          stream.once("close", resolve);
        }),
        size: saved.size,
        sha256: saved.sha256,
        expiresAt: null,
      };
    } else if (input.openSource && job.source_id) {
      source = await input
        .openSource(job.source_id, job.source_sha256)
        .catch((error: unknown) => {
          throw error instanceof AppError && error.code === "SOURCE_NOT_FOUND"
            ? sourceUnavailable()
            : error;
        });
    }
    // Checked below: the Source can be lost while the outputs are read.
    source?.stream.once("error", () => undefined);
    for (const row of rows) {
      const file = await openVerifiedDownload(
        artifactStoragePath(storageRoot, row),
        row,
        signal,
        outputsUnavailable,
      );
      await file.close();
    }
    // Access can end and leases can expire while the files are read.
    const manifest = database.transaction(() => {
      const current = readJob();
      const selected = list(current.id);
      if (
        current.id !== job.id ||
        current.project_revision_id !== job.project_revision_id ||
        current.source_id !== job.source_id ||
        current.source_sha256 !== job.source_sha256 ||
        selected.length !== rows.length ||
        rows.some((row, i) => {
          const item = selected[i];
          return (
            !item ||
            item.id !== row.id ||
            item.sha256 !== row.sha256 ||
            item.size !== row.size ||
            item.storage_generation !== row.storage_generation ||
            item.relative_path !== row.relative_path
          );
        })
      )
        throw outputsUnavailable();
      if (saved && savedSource(current)?.id !== saved.id)
        throw sourceUnavailable();
      if (
        input.openSource &&
        !source &&
        !database.drafts.isPreviewJob(current.id)
      )
        throw sourceUnavailable();
      const now = Date.now();
      const renewed = leases.every((id) =>
        database.artifacts.renewLease(
          id,
          new Date(now).toISOString(),
          new Date(now + ARTIFACT_DOWNLOAD_LEASE_MS).toISOString(),
        ),
      );
      if (!renewed)
        throw new AppError(
          "ARTIFACT_DOWNLOAD_INTERRUPTED",
          "Output download protection was lost",
          503,
        );
      const manifest = jobArchiveManifest(
        database,
        current,
        retentionHours,
        input.publicOrigin ?? "https://localhost",
        {
          inventory: inventory ?? null,
          configuredDigest: input.inventory?.configuredDigest ?? null,
        },
        rows,
        source,
        !!input.openSource,
      );
      if (
        input.expectedManifestSha256 !== undefined &&
        input.expectedManifestSha256 !== manifest.manifestSha256
      )
        throw new AppError(
          staleJobArchiveDescriptor.code,
          staleJobArchiveDescriptor.message,
          409,
        );
      input.web?.audit(rows, source?.sha256);
      return manifest;
    });
    signal.throwIfAborted();
    if (source?.stream.destroyed)
      throw new AppError(
        "SOURCE_DOWNLOAD_INTERRUPTED",
        "Source download protection was lost",
        503,
      );
    input.onManifest?.({
      manifestSha256: manifest.manifestSha256,
      expiresAt: manifest.expiresAt,
    });
    const filename = `${job.id}-artifacts.zip`;
    if (input.head)
      return new Response(null, { headers: archiveHeaders(filename) });
    const response = artifactArchiveResponse(
      database,
      filename,
      leases,
      (archive, output) => {
        // Stable entry dates let a later relay transfer verify the ZIP digest.
        const mtime = new Date(job.created_at);
        if (source) addSource(archive, output, source, mtime);
        addArtifacts(archive, storageRoot, rows);
        archive.addBuffer(manifest.bytes, "manifest.json", {
          mtime,
          compress: false,
        });
      },
      signal,
    );
    handedOff = true;
    return response;
  } finally {
    if (!handedOff) {
      for (const id of leases) database.artifacts.deleteLease(id);
      if (source) {
        source.stream.destroy();
        await source.closed;
      }
    }
  }
}

function requireJobOutputs(
  database: RendererDatabase,
  job: JobRow,
  retentionHours: number,
  allowPublishedPdf: boolean,
) {
  if (
    job.deletion_status !== "retained" ||
    ["deleting", "deleted", "expired"].includes(job.status)
  )
    throw outputsUnavailable();
  if (!allowPublishedPdf && !finishedStatuses.has(job.status))
    throw new AppError(
      "JOB_NOT_FINISHED",
      "The Job is still running. Download its outputs after it finishes.",
      409,
    );
  const start = database.outputStages.retentionStart(
    job.id,
    job.completed_at ?? job.updated_at,
  );
  const expiresAt = artifactRetentionExpiresAt(
    start,
    artifactHoursForJob(job, retentionHours),
  );
  if (
    Date.parse(expiresAt) <= Date.now() &&
    !database.artifacts.hasKeptOutputs(job.id)
  )
    throw outputsUnavailable();
}

function outputsUnavailable() {
  return new AppError(
    "ARTIFACT_NOT_AVAILABLE",
    "The Job outputs are not available",
    410,
  );
}

function sourceUnavailable() {
  return new AppError(
    "SOURCE_NOT_FOUND",
    "This Job's original Source is unavailable",
    404,
  );
}

export function leaseArtifact(
  database: RendererDatabase,
  row: ArtifactRow,
): string {
  const id = newId("download");
  database.artifacts.createLease({
    id,
    jobId: row.job_id,
    artifactId: row.id,
    expiresAt: new Date(Date.now() + ARTIFACT_DOWNLOAD_LEASE_MS).toISOString(),
    createdAt: nowIso(),
  });
  return id;
}

/** The Source has a limited transfer time, so add it before the outputs. */
export function addSource(
  archive: yazl.ZipFile,
  output: Readable,
  { stream, size, sha256 }: Pick<OpenedSource, "stream" | "size" | "sha256">,
  mtime = new Date(),
) {
  stream.once("error", (error) => output.destroy(error));
  const checked = Readable.from(verifiedBytes(stream, { size, sha256 }), {
    objectMode: false,
  });
  checked.once("error", (error) => output.destroy(error));
  output.once("close", () => {
    stream.destroy();
    checked.destroy();
  });
  archive.addReadStream(checked, "source.zip", {
    compress: false,
    size,
    mtime,
  });
}

export function addArtifacts(
  archive: yazl.ZipFile,
  storageRoot: string,
  rows: readonly ArtifactRow[],
) {
  const controller = new AbortController();
  archive.outputStream.once("close", () => controller.abort());
  for (const row of rows) {
    const path = artifactStoragePath(storageRoot, row);
    archive.addReadStreamLazy(
      row.relative_path,
      { compress: false, size: row.size, mtime: new Date(row.created_at) },
      (ready) => {
        const { signal } = controller;
        const stream = Readable.from(artifactBytes(path, row, signal), {
          objectMode: false,
          signal,
        });
        stream.once("error", (error) => archive.emit("error", error));
        ready(null, stream);
      },
    );
  }
}

// Preflight closes each file. Check the bytes actually handed to the ZIP
// writer before it can finish this entry and move on to the next file.
async function* artifactBytes(
  path: string,
  row: ArtifactRow,
  signal: AbortSignal,
) {
  const { file } = await openSizedDownload(
    path,
    row.size,
    signal,
    outputsUnavailable,
  );
  try {
    yield* verifiedBytes(file.createReadStream({ signal }), row);
  } finally {
    await file.close();
  }
}

async function* verifiedBytes(
  input: Readable,
  row: { size: number; sha256: string },
) {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of input as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > row.size) throw outputsUnavailable();
    hash.update(chunk);
    yield chunk;
  }
  if (size !== row.size || hash.digest("hex") !== row.sha256)
    throw outputsUnavailable();
}

export function artifactArchiveResponse(
  database: RendererDatabase,
  filename: string,
  leases: readonly string[],
  fill: (archive: yazl.ZipFile, output: Readable) => void,
  signal?: AbortSignal,
): Response {
  const archive = new yazl.ZipFile();
  const output = archive.outputStream as unknown as Readable;
  const cleanup = bindArtifactDownloadLeases(
    database.artifacts,
    leases,
    output,
  );
  // Propagate ZIP and entry failures to the response before it can finish.
  archive.on("error", (error: Error) => {
    output.destroy(error);
    cleanup();
  });
  try {
    signal?.throwIfAborted();
    if (signal) addAbortSignal(signal, output);
    fill(archive, output);
    archive.end();
  } catch (error) {
    output.destroy();
    cleanup();
    throw error;
  }
  // Pull chunks so canceling cannot race a pending Node 'data' event.
  const chunks = output[
    Symbol.asyncIterator
  ]() as AsyncIterableIterator<Uint8Array>;
  let canceled = false;
  const responseBody = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const chunk = await chunks.next();
        if (canceled) return;
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      },
      async cancel() {
        canceled = true;
        output.destroy();
        cleanup();
        await chunks.return?.();
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(responseBody, { headers: archiveHeaders(filename) });
}

export function archiveHeaders(filename: string): Record<string, string> {
  return {
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "private, no-store, no-cache, max-age=0, must-revalidate",
    "Cloudflare-CDN-Cache-Control": "no-store",
    "CDN-Cache-Control": "no-store",
    Pragma: "no-cache",
    Expires: "0",
    "X-Content-Type-Options": "nosniff",
    // Without this, a reverse proxy may store the whole ZIP before sending it.
    "X-Accel-Buffering": "no",
  };
}

export function assertStoredArtifactPath(path: string, expected = path): void {
  const normalized = normalize(path);
  if (
    normalized.startsWith("..") ||
    normalized.includes(`${sep}..${sep}`) ||
    normalized.startsWith(sep) ||
    normalized !== path ||
    normalized !== expected
  )
    throw new AppError(
      "ARTIFACT_PATH_INVALID",
      "Stored artifact path is invalid",
    );
}
