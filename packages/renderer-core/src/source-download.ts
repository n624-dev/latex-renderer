import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { addAbortSignal, Readable } from "node:stream";
import {
  ARTIFACT_DOWNLOAD_LEASE_MS,
  protectDownloadLeases,
  type RendererDatabase,
  type SourceRow,
} from "@latex-renderer/database";
import { AppError, newId, type ResourceLimits } from "@latex-renderer/shared";
import {
  openValidatedSourceEntry,
  validateSourceFilePath,
} from "@latex-renderer/zip-validation";
import { openVerifiedDownload } from "./project-source.js";

interface SourceDownloadOwner {
  userId: string;
  serviceAccountId?: string;
}

function oneOffSourceStatus(source: SourceRow) {
  if (source.one_off_download !== 1) return "not_eligible";
  if (source.status === "deleted" || source.status === "deleting")
    return "deleted";
  if (source.status === "expired") return "expired";
  return source.status === "ready" ? "ready" : "not_ready";
}

function hasSourceArchive(source: SourceRow) {
  const legacyKey = `jobs/job_${source.id.slice("source_".length)}/input/source.zip`;
  return (
    /^source_[a-f0-9]{32}$/.test(source.id) &&
    source.size > 0 &&
    (source.storage_key === `sources/${source.id}/source.zip` ||
      source.storage_key === legacyKey)
  );
}

export function describeSourceDownload(
  database: RendererDatabase,
  sourceId: string,
  owner: SourceDownloadOwner,
  limits: ResourceLimits,
) {
  const { sources } = database;
  const source = sources.getOwned(
    sourceId,
    owner.userId,
    owner.serviceAccountId,
    true,
  );
  if (!source)
    throw new AppError("SOURCE_NOT_FOUND", "Source does not exist", 404);
  let availability: ReturnType<typeof oneOffSourceStatus> | "unavailable" =
    oneOffSourceStatus(source);
  if (availability === "ready") {
    if (
      !sources.getOwnedReady(
        sourceId,
        owner.userId,
        new Date().toISOString(),
        owner.serviceAccountId,
      )
    )
      availability = "expired";
    else if (!hasSourceArchive(source) || source.size > limits.maxUploadBytes)
      availability = "unavailable";
  }
  return {
    availability,
    expiresAt:
      availability === "ready" && !sources.isRetained(sourceId)
        ? source.expires_at
        : null,
    paths: availability === "ready" ? sources.paths(source) : [],
  };
}

interface SourceDownloadInput {
  database: RendererDatabase;
  storageRoot: string;
  limits: ResourceLimits;
  authorize: () => SourceDownloadOwner | Promise<SourceDownloadOwner>;
  sourceId: string;
  target: { kind: "archive" } | { kind: "file"; path: string };
  signal: AbortSignal;
}

export async function sourceDownloadResponse(
  input: Omit<SourceDownloadInput, "target" | "signal">,
  request: Request,
  kind: "archive" | "file",
): Promise<Response> {
  const paths = new URL(request.url).searchParams.getAll("path");
  if (kind === "file" && (paths.length !== 1 || !paths[0]))
    throw new AppError(
      "INVALID_SOURCE_PATH",
      "One Source file path is required",
      400,
    );
  const { stream, filename, size, sha256 } = await openSourceDownload({
    ...input,
    target: kind === "archive" ? { kind } : { kind, path: paths[0] ?? "" },
    signal: request.signal,
  });
  const encoded = encodeURIComponent(filename).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const fallback = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const body = Readable.toWeb(stream, {
    strategy: {
      highWaterMark: stream.readableHighWaterMark,
      size: (chunk: Buffer) => chunk.byteLength,
    },
  }) as ReadableStream<Uint8Array>;
  // The router dispatches HEAD through GET but does not consume the stream.
  if (request.method === "HEAD") await body.cancel();
  return new Response(request.method === "HEAD" ? null : body, {
    headers: {
      "Content-Type":
        kind === "archive" ? "application/zip" : "application/octet-stream",
      "Content-Length": String(size),
      "X-Source-Download-Size": String(size),
      "Content-Disposition": `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`,
      "Content-Digest": `sha-256=:${Buffer.from(sha256, "hex").toString("base64")}:`,
      ETag: `"${sha256}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function openSourceDownload(input: SourceDownloadInput): Promise<{
  stream: Readable;
  filename: string;
  size: number;
  sha256: string;
}> {
  const { database, storageRoot, sourceId, limits, target } = input;
  const sources = database.sources;
  const lost = new AbortController();
  const deadline = AbortSignal.timeout(10 * 60_000);
  const signal = AbortSignal.any([input.signal, deadline, lost.signal]);
  const unavailable = () =>
    new AppError(
      "SOURCE_ARCHIVE_UNAVAILABLE",
      "Source archive is unavailable",
      410,
    );
  const protectionLost = () =>
    new AppError(
      "SOURCE_DOWNLOAD_INTERRUPTED",
      "Source download protection was lost",
      503,
    );
  const requireReadySource = (owner: SourceDownloadOwner) => {
    const source = sources.getOwned(
      sourceId,
      owner.userId,
      owner.serviceAccountId,
      true,
    );
    const status = source ? oneOffSourceStatus(source) : "not_eligible";
    if (!source || status === "not_eligible")
      throw new AppError("SOURCE_NOT_FOUND", "Source does not exist", 404);
    if (status === "deleted")
      throw new AppError(
        "SOURCE_DELETED",
        "Source has been deleted or is being deleted",
        410,
      );
    if (status === "expired")
      throw new AppError("SOURCE_EXPIRED", "Source has expired", 410);
    if (status !== "ready")
      throw new AppError("SOURCE_NOT_READY", "Source is not ready", 409);
    return source;
  };
  const leaseId = newId("download");
  const owner = await input.authorize();
  const { source, path } = database.transaction(() => {
    signal.throwIfAborted();
    const source = requireReadySource(owner);
    const now = Date.now();
    const timestamp = new Date(now).toISOString();
    if (
      !sources.getOwnedReady(
        source.id,
        owner.userId,
        timestamp,
        owner.serviceAccountId,
      )
    )
      throw new AppError("SOURCE_EXPIRED", "Source has expired", 410);
    const path =
      target.kind === "file" ? validateSourceFilePath(target.path) : undefined;
    if (target.kind === "file" && target.path !== path)
      throw new AppError(
        "INVALID_SOURCE_PATH",
        "Source path must use forward slashes",
        422,
      );
    if (source.size > limits.maxUploadBytes)
      throw new AppError(
        "SOURCE_ARCHIVE_SIZE",
        "Source archive exceeds the configured size limit",
        422,
      );
    sources.createLease(
      leaseId,
      source,
      timestamp,
      new Date(now + ARTIFACT_DOWNLOAD_LEASE_MS).toISOString(),
    );
    return { source, path };
  });
  const release = protectDownloadLeases(
    sources,
    [leaseId],
    () => lost.abort(protectionLost()),
    "Source",
  );
  let file: FileHandle | undefined;
  let entry: Awaited<ReturnType<typeof openValidatedSourceEntry>> | undefined;
  let handedOff = false;
  const close = async () => {
    try {
      entry?.close();
      await file?.close();
    } finally {
      release();
    }
  };
  try {
    if (!hasSourceArchive(source)) throw unavailable();
    file = await openVerifiedDownload(
      join(storageRoot, source.storage_key),
      source,
      signal,
      unavailable,
    );
    let { size, sha256 } = source;
    if (path !== undefined) {
      entry = await openValidatedSourceEntry({ file, size, signal }, path, {
        maxExtractedBytes: limits.maxExtractedBytes,
        maxFileBytes: Math.min(limits.maxUploadBytes, limits.maxExtractedBytes),
        maxEntries: limits.maxZipEntries,
        maxFiles: limits.maxFileCount,
        maxDepth: 10,
        maxNameLength: 200,
      });
      size = entry.size;
      const hash = createHash("sha256");
      let bytes = 0;
      for await (const chunk of addAbortSignal(
        signal,
        await entry.openStream(),
      ) as AsyncIterable<Buffer>) {
        bytes += chunk.length;
        if (bytes > size) throw unavailable();
        hash.update(chunk);
      }
      if (bytes !== size) throw unavailable();
      sha256 = hash.digest("hex");
    }
    const stream =
      entry === undefined
        ? file.createReadStream({ start: 0, end: size - 1 })
        : await entry.openStream();
    stream.once("close", () => {
      void close().catch(() =>
        process.emitWarning("Source download descriptor close failed"),
      );
    });
    handedOff = true;
    try {
      const current = requireReadySource(await input.authorize());
      signal.throwIfAborted();
      if (
        current.sha256 !== source.sha256 ||
        current.storage_key !== source.storage_key ||
        current.size !== source.size
      )
        throw unavailable();
      const now = Date.now();
      if (
        !sources.renewLease(
          leaseId,
          new Date(now).toISOString(),
          new Date(now + ARTIFACT_DOWNLOAD_LEASE_MS).toISOString(),
        )
      )
        throw protectionLost();
      return {
        stream: addAbortSignal(signal, stream),
        filename: path?.split("/").at(-1) ?? `${source.id}.zip`,
        size,
        sha256,
      };
    } catch (error) {
      stream.destroy();
      throw error;
    }
  } catch (error) {
    if (lost.signal.aborted) throw protectionLost();
    if (deadline.aborted)
      throw new AppError(
        "SOURCE_DOWNLOAD_TIMEOUT",
        "Source download timed out",
        503,
      );
    throw error;
  } finally {
    if (!handedOff) await close();
  }
}
