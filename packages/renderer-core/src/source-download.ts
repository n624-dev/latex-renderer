import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { addAbortSignal, Readable } from "node:stream";
import {
  retentionFor,
  ARTIFACT_DOWNLOAD_LEASE_MS,
  protectDownloadLeases,
  type RendererDatabase,
  type SourceRow,
} from "@latex-renderer/database";
import type {
  SourceDownloadDetail,
  SourceDownloadPage,
  SourceSearch,
} from "@latex-renderer/contracts";
import {
  AppError,
  attachmentDisposition,
  newId,
  type ResourceLimits,
} from "@latex-renderer/shared";
import {
  listValidatedSourceFiles,
  openValidatedSourceEntry,
  validateSourceFilePath,
} from "@latex-renderer/zip-validation";
import { openVerifiedDownload } from "./project-source.js";

// Leaves room for the other fields in the Gateway's 1 MiB reply limit.
const SOURCE_PATHS_PAGE_BYTES = 512 * 1024;

interface SourceDownloadOwner {
  userId: string;
  serviceAccountId?: string;
}

function oneOffSourceStatus(
  source: Pick<SourceRow, "status" | "one_off_download">,
  reviewed = false,
) {
  if (!reviewed && source.one_off_download !== 1) return "not_eligible";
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

function sourceArchiveUnavailable() {
  return new AppError(
    "SOURCE_ARCHIVE_UNAVAILABLE",
    "Source archive is unavailable",
    410,
  );
}

function sourceDownloadZipLimits(limits: ResourceLimits) {
  return {
    maxExtractedBytes: limits.maxExtractedBytes,
    maxFileBytes: Math.min(limits.maxUploadBytes, limits.maxExtractedBytes),
    maxEntries: limits.maxZipEntries,
    maxFiles: limits.maxFileCount,
    maxDepth: 10,
    maxNameLength: 200,
  };
}

// Keep the original single reason for clients that predate detailed retention.
function sourceRetentionReason(
  availability: SourceDownloadDetail["availability"],
  retention: NonNullable<SourceDownloadDetail["retention"]>,
): Pick<SourceDownloadDetail, "retentionReason"> {
  if (availability !== "ready" || retention.state !== "none") return {};
  if (retention.reasons.includes("revision"))
    return { retentionReason: "project" };
  return retention.reasons.includes("job") ? { retentionReason: "job" } : {};
}

export async function describeSourceDownload(
  database: RendererDatabase,
  storageRoot: string,
  sourceId: string,
  owner: SourceDownloadOwner,
  limits: ResourceLimits,
  signal: AbortSignal,
): Promise<
  Pick<SourceDownloadDetail, "availability" | "expiresAt" | "retention"> & {
    paths: readonly string[];
  }
> {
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
  let paths: readonly string[] = [];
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
    else {
      paths = sources.paths(source);
      const archivePath = join(storageRoot, source.storage_key);
      try {
        const file = await openVerifiedDownload(
          archivePath,
          source,
          signal,
          sourceArchiveUnavailable,
        );
        try {
          // Migration 003 left legacy Job inputs without a path index.
          if (paths.length === 0) {
            const entries = await listValidatedSourceFiles(
              { file, size: source.size, signal },
              sourceDownloadZipLimits(limits),
            );
            paths = entries.map(({ path }) => path);
          }
        } finally {
          await file.close();
        }
      } catch {
        signal.throwIfAborted();
        availability = "unavailable";
      }
    }
  }
  const retention = retentionFor(database, { kind: "source", id: sourceId });
  return {
    availability,
    retention,
    expiresAt: availability === "ready" ? retention.deadline : null,
    paths: availability === "ready" ? paths : [],
  };
}

/** Reads metadata only. The stored archive is checked when details are read. */
export function listSourceDownloads(
  database: RendererDatabase,
  owner: SourceDownloadOwner,
  options: SourceSearch & {
    cursor?: string | undefined;
    limit: number;
    exclude?: readonly string[];
  },
): SourceDownloadPage {
  const page = database.readSnapshot(() =>
    database.sources.listOneOffDownloads(
      owner.userId,
      new Date().toISOString(),
      { ...options, serviceAccountId: owner.serviceAccountId },
    ),
  );
  return {
    ...page,
    items: page.items.map((source) => {
      const retention = retentionFor(database, {
        kind: "source",
        id: source.id,
        evidence: source,
      });
      const status = oneOffSourceStatus(source);
      const availability =
        status === "ready" && source.available === 0 ? "expired" : status;
      return {
        ...sourceDownloadIdentity(source),
        ...(source.matched_path !== null && {
          matchedPath: source.matched_path,
        }),
        availability,
        ...sourceRetentionReason(availability, retention),
        retention,
        expiresAt: availability === "ready" ? retention.deadline : null,
      };
    }),
  };
}

export async function readSourceDownload(
  ...[
    database,
    storageRoot,
    sourceId,
    owner,
    limits,
    signal,
    offset = 0,
    pathBytes = SOURCE_PATHS_PAGE_BYTES,
  ]: [
    ...Parameters<typeof describeSourceDownload>,
    offset?: number,
    pathBytes?: number,
  ]
): Promise<SourceDownloadDetail> {
  const { paths, ...state } = await describeSourceDownload(
    database,
    storageRoot,
    sourceId,
    owner,
    limits,
    signal,
  );
  const source = database.sources.getOwned(
    sourceId,
    owner.userId,
    owner.serviceAccountId,
    true,
  );
  // Match the download routes: Sources outside the contract stay unnamed.
  if (!source || state.availability === "not_eligible")
    throw new AppError("SOURCE_NOT_FOUND", "Source does not exist", 404);
  let end = offset;
  for (let bytes = 0; end < paths.length; end++) {
    bytes += Buffer.byteLength(JSON.stringify(paths[end])) + 1;
    if (bytes > pathBytes && end > offset) break;
  }
  return {
    ...sourceDownloadIdentity(source),
    ...state,
    ...(state.retention &&
      sourceRetentionReason(state.availability, state.retention)),
    paths: paths.slice(offset, end),
    nextOffset: end < paths.length ? end : null,
  };
}

function sourceDownloadIdentity(
  source: Pick<SourceRow, "id" | "size" | "sha256" | "created_at">,
) {
  return {
    id: source.id,
    size: source.size,
    sha256: source.sha256,
    createdAt: source.created_at,
  };
}

export function sourceDownloadTarget(
  kind: "archive" | "file",
  query: URLSearchParams,
) {
  if (kind === "archive") return { kind } as const;
  const paths = query.getAll("path");
  const path = paths[0];
  if (paths.length !== 1 || !path)
    throw new AppError(
      "INVALID_SOURCE_PATH",
      "One Source file path is required",
      400,
    );
  return { kind, path } as const;
}

export async function sourceDownloadResponse(
  input: Parameters<typeof openSourceDownload>[0],
  head = false,
) {
  const { stream, closed, filename, size, sha256, mimeType } =
    await openSourceDownload(input);
  const body = Readable.toWeb(stream, {
    strategy: {
      highWaterMark: stream.readableHighWaterMark,
      size: (chunk: Buffer) => chunk.byteLength,
    },
  }) as ReadableStream<Uint8Array>;
  // Hono dispatches HEAD through GET and does not consume the body.
  if (head) {
    await body.cancel();
    await closed;
  }
  return new Response(head ? null : body, {
    headers: {
      "Content-Type": mimeType,
      "Content-Length": String(size),
      "X-Source-Download-Size": String(size),
      "Content-Disposition": attachmentDisposition(filename),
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
  authorize: (options: { recordUsage: boolean }) => SourceDownloadOwner;
  reauthenticate?: () => Promise<SourceDownloadOwner>;
  /** Separately authorized administrative reads may also cover retained project inputs. */
  reviewedAdminRead?: boolean;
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
  const requireReadySource = (owner: SourceDownloadOwner) => {
    const source = sources.getOwned(
      sourceId,
      owner.userId,
      owner.serviceAccountId,
      true,
    );
    const status = source
      ? oneOffSourceStatus(source, input.reviewedAdminRead)
      : "not_eligible";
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
  // Reject invalid credentials and scopes before waiting for the writer lock.
  input.authorize({ recordUsage: false });
  const leaseId = newId("download");
  const { source, path } = database.transaction(() => {
    signal.throwIfAborted();
    const owner = input.authorize({ recordUsage: true });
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
    if (!hasSourceArchive(source)) throw sourceArchiveUnavailable();
    file = await openVerifiedDownload(
      join(storageRoot, source.storage_key),
      source,
      signal,
      sourceArchiveUnavailable,
    );
    let { size, sha256 } = source;
    if (path !== undefined) {
      entry = await openValidatedSourceEntry(
        { file, size, signal },
        path,
        sourceDownloadZipLimits(limits),
      );
      size = entry.size;
      checkInlineSize(size);
      const hash = createHash("sha256");
      let bytes = 0;
      for await (const chunk of addAbortSignal(
        signal,
        await entry.openStream(),
      ) as AsyncIterable<Buffer>) {
        bytes += chunk.length;
        if (bytes > size) throw sourceArchiveUnavailable();
        hash.update(chunk);
      }
      if (bytes !== size) throw sourceArchiveUnavailable();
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
        resolve(
          close().catch(() =>
            process.emitWarning("Source download descriptor close failed"),
          ),
        );
      });
    });
    handedOff = true;
    try {
      const owner = input.reauthenticate
        ? await input.reauthenticate()
        : input.authorize({ recordUsage: true });
      signal.throwIfAborted();
      const current = requireReadySource(owner);
      if (
        current.sha256 !== source.sha256 ||
        current.storage_key !== source.storage_key ||
        current.size !== source.size
      )
        throw sourceArchiveUnavailable();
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
        mimeType:
          path === undefined ? "application/zip" : "application/octet-stream",
        expiresAt: retentionFor(database, { kind: "source", id: source.id })
          .deadline,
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
