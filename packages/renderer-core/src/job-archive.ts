import { createHash } from "node:crypto";
import { normalize, sep } from "node:path";
import { addAbortSignal, Readable } from "node:stream";
import {
  ARTIFACT_DOWNLOAD_LEASE_MS,
  artifactHoursForJob,
  artifactRetentionExpiresAt,
  artifactStoragePath,
  bindArtifactDownloadLeases,
  type ArtifactRow,
  type JobRow,
  type RendererDatabase,
} from "@latex-renderer/database";
import { AppError, newId, nowIso } from "@latex-renderer/shared";
import yazl from "yazl";
import { openSizedDownload, openVerifiedDownload } from "./project-source.js";
import type { openSourceDownload } from "./source-download.js";

type OpenedSource = Awaited<ReturnType<typeof openSourceDownload>>;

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
  openSource?:
    ((sourceId: string, sha256: string) => Promise<OpenedSource>) | undefined;
  signal: AbortSignal;
  head?: boolean;
}): Promise<Response> {
  const { database, storageRoot, retentionHours, signal } = input;
  const readJob = () => {
    const job = input.readJob();
    requireJobOutputs(database, job, retentionHours);
    return job;
  };
  const { job, rows, leases } = database.transaction(() => {
    const job = readJob();
    const rows = [
      ...database.artifacts.listDownloadable(job.id, { retentionHours }),
      ...database.artifacts.listPreviewVariants(job.id, { retentionHours }),
    ];
    if (rows.length === 0) throw outputsUnavailable();
    for (const row of rows) assertStoredArtifactPath(row.relative_path);
    return {
      job,
      rows,
      leases: rows.map((row) => leaseArtifact(database, row)),
    };
  });
  let source: OpenedSource | undefined;
  let handedOff = false;
  try {
    if (input.openSource) {
      if (!job.source_id) throw sourceUnavailable();
      source = await input
        .openSource(job.source_id, job.source_sha256)
        .catch((error: unknown) => {
          throw error instanceof AppError && error.code === "SOURCE_NOT_FOUND"
            ? sourceUnavailable()
            : error;
        });
      // Checked below: the Source can be lost while the outputs are read.
      source.stream.once("error", () => undefined);
    }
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
    database.transaction(() => {
      readJob();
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
    });
    signal.throwIfAborted();
    if (source?.stream.destroyed)
      throw new AppError(
        "SOURCE_DOWNLOAD_INTERRUPTED",
        "Source download protection was lost",
        503,
      );
    const filename = `${job.id}-artifacts.zip`;
    if (input.head)
      return new Response(null, { headers: archiveHeaders(filename) });
    const response = artifactArchiveResponse(
      database,
      filename,
      leases,
      (archive, output) => {
        if (source) addSource(archive, output, source);
        addArtifacts(archive, storageRoot, rows);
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
) {
  if (
    job.deletion_status !== "retained" ||
    ["deleting", "deleted", "expired"].includes(job.status)
  )
    throw outputsUnavailable();
  if (!finishedStatuses.has(job.status))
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
    "This Job's Source is not available as a one-off download",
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
  { stream, size }: Pick<OpenedSource, "stream" | "size">,
) {
  stream.once("error", (error) => output.destroy(error));
  output.once("close", () => stream.destroy());
  archive.addReadStream(stream, "source.zip", { compress: false, size });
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
  const hash = createHash("sha256");
  let size = 0;
  try {
    const input = file.createReadStream({ signal });
    for await (const chunk of input as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > row.size) throw outputsUnavailable();
      hash.update(chunk);
      yield chunk;
    }
    if (size !== row.size || hash.digest("hex") !== row.sha256)
      throw outputsUnavailable();
  } finally {
    await file.close();
  }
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
