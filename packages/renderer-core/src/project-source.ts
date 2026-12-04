import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import {
  ProjectOperations,
  type JobRow,
  type ProjectActor,
  type ProjectRevisionRow,
  type RendererDatabase,
  type SourceRow,
} from "@latex-renderer/database";
import { AppError } from "@latex-renderer/shared";

export async function downloadProjectSource(
  database: RendererDatabase,
  storageRoot: string,
  actor: ProjectActor,
  projectId: string,
  revisionId: string,
  signal: AbortSignal,
): Promise<Response> {
  const projects = new ProjectOperations(database);
  const { source } = projects.revision(actor, projectId, revisionId);
  const file = await openVerifiedProjectSource(storageRoot, source, signal);
  try {
    const current = projects.revision(actor, projectId, revisionId).source;
    if (source.id !== current.id || source.sha256 !== current.sha256)
      throw sourceUnavailable();
    // The open descriptor remains valid if the Project is deleted during delivery.
    const stream = file.createReadStream({ signal, start: 0 });
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(source.size),
        "X-Source-Zip-Size": String(source.size),
        "Content-Disposition": `attachment; filename="${revisionId}.zip"`,
        ETag: `"${source.sha256}"`,
        "Cache-Control": "private, no-store",
        "Cloudflare-CDN-Cache-Control": "no-store",
        "CDN-Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    await file.close();
    throw error;
  }
}

export function assertRevisionJobMatch(
  job: JobRow,
  revision: Pick<ProjectRevisionRow, "id" | "entrypoint" | "engine">,
  source: Pick<SourceRow, "id" | "sha256">,
): void {
  if (
    job.project_revision_id !== revision.id ||
    job.source_id !== source.id ||
    job.source_sha256 !== source.sha256 ||
    job.entrypoint !== revision.entrypoint ||
    job.engine !== revision.engine
  )
    throw new AppError(
      "DELIVERY_TARGET_MISMATCH",
      "The Job does not match the requested saved Source and revision",
      409,
    );
}

function sourceUnavailable() {
  return new AppError(
    "SOURCE_ARCHIVE_UNAVAILABLE",
    "Saved Source archive is unavailable",
    410,
  );
}

export function openVerifiedProjectSource(
  storageRoot: string,
  source: SourceRow,
  signal: AbortSignal,
) {
  if (source.storage_key !== `sources/${source.id}/source.zip`)
    throw new AppError(
      "SOURCE_STORAGE_INVALID",
      "Saved Source path is invalid",
      409,
    );
  return openVerifiedDownload(
    join(storageRoot, source.storage_key),
    source,
    signal,
    sourceUnavailable,
  );
}

export async function openSizedDownload(
  path: string,
  size: number,
  signal: AbortSignal,
  unavailable: () => AppError,
) {
  signal.throwIfAborted();
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP")
      throw unavailable();
    throw error;
  });
  try {
    const stat = await file.stat();
    signal.throwIfAborted();
    if (!stat.isFile() || stat.size !== size) throw unavailable();
    return { file, stat };
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function openVerifiedDownload(
  path: string,
  expected: { size: number; sha256: string },
  signal: AbortSignal,
  unavailable: () => AppError,
) {
  const { file, stat } = await openSizedDownload(
    path,
    expected.size,
    signal,
    unavailable,
  );
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(128 * 1024);
    let position = 0;
    while (position < stat.size) {
      signal.throwIfAborted();
      const read = await file.read(
        buffer,
        0,
        Math.min(buffer.length, stat.size - position),
        position,
      );
      if (read.bytesRead === 0) throw unavailable();
      hash.update(buffer.subarray(0, read.bytesRead));
      position += read.bytesRead;
    }
    const checked = await file.stat();
    signal.throwIfAborted();
    if (
      checked.size !== stat.size ||
      checked.mtimeMs !== stat.mtimeMs ||
      checked.ctimeMs !== stat.ctimeMs ||
      hash.digest("hex") !== expected.sha256
    )
      throw unavailable();
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}
