import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { addAbortSignal, Readable } from "node:stream";
import {
  ARTIFACT_DOWNLOAD_LEASE_MS,
  protectDownloadLeases,
  type RendererDatabase,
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

export function sourceDownloadTarget(
  kind: "archive" | "file",
  query: URLSearchParams,
) {
  if (kind === "archive") return { kind } as const;
  const paths = query.getAll("path");
  const path = paths[0];
  if (paths.length !== 1 || !path)
    throw new AppError("INVALID_SOURCE_PATH", "One Source file path is required", 400);
  return { kind, path } as const;
}

export async function sourceDownloadResponse(
  input: Parameters<typeof openSourceDownload>[0],
) {
  const { stream, filename, size, sha256, mimeType } =
    await openSourceDownload(input);
  const encoded = encodeURIComponent(filename).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const fallback = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const body = Readable.toWeb(stream, {
    strategy: {
      highWaterMark: stream.readableHighWaterMark,
      size: (chunk: Buffer) => chunk.byteLength,
    },
  }) as ReadableStream<Uint8Array>;
  return new Response(body, {
    headers: {
      "Content-Type": mimeType,
      "Content-Length": String(size),
      "X-Source-Download-Size": String(size),
      "Content-Disposition": `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`,
      "Content-Digest": `sha-256=:${Buffer.from(sha256, "hex").toString("base64")}:`,
      ETag: `"${sha256}"`,
      "Cache-Control": "private, no-store",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function openSourceDownload(input: {
  database: RendererDatabase;
  storageRoot: string;
  limits: ResourceLimits;
  authorize: () => SourceDownloadOwner;
  sourceId: string;
  target: ReturnType<typeof sourceDownloadTarget>;
  signal: AbortSignal;
  expectedSha256?: string;
  inlineMaxBytes?: number;
}): Promise<{
  stream: Readable;
  closed: Promise<void>;
  filename: string;
  size: number;
  sha256: string;
  mimeType: "application/zip" | "application/octet-stream";
  expiresAt: string | null;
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
  const checkInlineSize = (size: number) => {
    if (input.inlineMaxBytes !== undefined && size > input.inlineMaxBytes)
      throw new AppError(
        "ARTIFACT_TOO_LARGE",
        "Source exceeds the MCP inline resource limit. Use the protected download link.",
        413,
      );
  };
  const authorizeSource = () => {
    const owner = input.authorize();
    const source = sources.getOwned(
      sourceId,
      owner.userId,
      owner.serviceAccountId,
      true,
    );
    if (source?.one_off_download !== 1)
      throw new AppError("SOURCE_NOT_FOUND", "Source does not exist", 404);
    if (source.status === "deleted" || source.status === "deleting")
      throw new AppError(
        "SOURCE_DELETED",
        "Source has been deleted or is being deleted",
        410,
      );
    if (source.status === "expired")
      throw new AppError("SOURCE_EXPIRED", "Source has expired", 410);
    if (source.status !== "ready")
      throw new AppError("SOURCE_NOT_READY", "Source is not ready", 409);
    return { owner, source };
  };
  const leaseId = newId("download");
  const { source, path } = database.transaction(() => {
    signal.throwIfAborted();
    const { owner, source } = authorizeSource();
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
    if (target.kind === "archive") checkInlineSize(source.size);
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
    const legacyKey = `jobs/job_${source.id.slice("source_".length)}/input/source.zip`;
    if (
      !/^source_[a-f0-9]{32}$/.test(source.id) ||
      source.size <= 0 ||
      (source.storage_key !== `sources/${source.id}/source.zip` &&
        source.storage_key !== legacyKey)
    )
      throw unavailable();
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
      checkInlineSize(size);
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
    if (input.expectedSha256 !== undefined && input.expectedSha256 !== sha256)
      throw new AppError(
        "SOURCE_DOWNLOAD_STALE",
        "Source digest changed. Request new download information.",
        409,
      );
    const stream =
      entry === undefined
        ? file.createReadStream({ start: 0, end: size - 1 })
        : await entry.openStream();
    const closed = new Promise<void>((resolve) => {
      stream.once("close", () => {
        resolve(close().catch(() =>
          process.emitWarning("Source download descriptor close failed"),
        ));
      });
    });
    handedOff = true;
    try {
      signal.throwIfAborted();
      const current = authorizeSource().source;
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
        closed,
        filename: path?.split("/").at(-1) ?? `${source.id}.zip`,
        size,
        sha256,
        mimeType: path === undefined ? "application/zip" : "application/octet-stream",
        expiresAt: sources.isRetained(source.id) ? null : current.expires_at,
      };
    } catch (error) {
      stream.destroy();
      await closed;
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
