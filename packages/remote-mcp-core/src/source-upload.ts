import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  link,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createReadStream } from "node:fs";
import { dirname, join } from "node:path";
import {
  assertSourceWritable,
  registerReservedSourceBatch,
  type RendererDatabase,
  type SourceRow,
} from "@latex-renderer/database";
import {
  AppError,
  newId,
  nowIso,
  type ResourceLimits,
} from "@latex-renderer/shared";
import {
  isZipLimitError,
  validateAndExtract,
} from "@latex-renderer/zip-validation";
import {
  SOURCE_UPLOAD_CHUNK_MAX_BYTES,
  decodeSourceBase64,
  type RendererSourceStore,
  SOURCE_UPLOAD_MS,
  sha256File,
} from "@latex-renderer/renderer-core";
import { requireScope, type RemoteMcpIdentity } from "./oauth.js";
import { summarizeSource, type RemoteSourceSummary } from "./source-ingest.js";

const SOURCE_UPLOAD_LEASE_MS = 60_000;
const NATIVE_ATTACHMENT_UPLOAD_MS = 90 * 60_000;

interface UploadRequest {
  expectedBytes: number;
  sha256: string;
}

export interface RemoteSourceUpload {
  uploadId: string;
  sourceId: string;
  expectedBytes: number;
  receivedBytes: number;
  expiresAt: string;
  maxChunkBytes: number;
}

export class RemoteSourceUploads {
  constructor(
    private readonly database: RendererDatabase,
    private readonly storageRoot: string,
    private readonly sources: RendererSourceStore,
    private readonly resourceLimits: Readonly<ResourceLimits>,
    private readonly maxUserStorageBytes: number,
  ) {}

  async beginSourceUpload(
    identity: RemoteMcpIdentity,
    expectedBytes: number,
    sha256: string,
    nativeAttachment = false,
  ): Promise<RemoteSourceUpload> {
    requireScope(identity.scopes, "mcp:render");
    assertSourceWritable(this.database);
    this.validateUpload({ expectedBytes, sha256 });
    const existing = nativeAttachment
      ? undefined
      : this.database.sources.findReady(identity.userId, sha256, expectedBytes, nowIso());
    if (existing !== undefined)
      return {
        uploadId: existing.id,
        sourceId: existing.id,
        expectedBytes,
        receivedBytes: expectedBytes,
        expiresAt: existing.expires_at,
        maxChunkBytes: SOURCE_UPLOAD_CHUNK_MAX_BYTES,
      };
    const [upload] = await this.reserveUploads(
      identity.userId,
      { expectedBytes, sha256 },
      [],
      nativeAttachment,
    );
    return upload;
  }

  beginNativeAttachmentBatch(
    identity: RemoteMcpIdentity,
    inputs: readonly UploadRequest[],
  ): Promise<RemoteSourceUpload[]> {
    requireScope(identity.scopes, "mcp:render");
    assertSourceWritable(this.database);
    const [first, ...rest] = inputs;
    if (!first || inputs.length < 2 || inputs.length > 10)
      throw new AppError("SOURCE_UPLOAD_COUNT", "Supply between two and ten attachments", 400);
    for (const input of inputs) this.validateUpload(input);
    return this.reserveUploads(identity.userId, first, rest, true);
  }

  private validateUpload({ expectedBytes, sha256 }: UploadRequest): void {
    if (
      !Number.isSafeInteger(expectedBytes) ||
      expectedBytes < 1 ||
      expectedBytes > this.resourceLimits.maxUploadBytes
    )
      throw new AppError(
        "SOURCE_UPLOAD_SIZE",
        `Source upload size must be between 1 byte and ${this.resourceLimits.maxUploadBytes} bytes`,
        400,
      );
    if (!/^[a-f0-9]{64}$/.test(sha256))
      throw new AppError(
        "SOURCE_UPLOAD_HASH",
        "Source upload SHA-256 is invalid",
        400,
      );
  }

  private async reserveUploads(
    ownerUserId: string,
    first: UploadRequest,
    rest: readonly UploadRequest[],
    nativeAttachment: boolean,
  ): Promise<[RemoteSourceUpload, ...RemoteSourceUpload[]]> {
    const lifetime = nativeAttachment
      ? NATIVE_ATTACHMENT_UPLOAD_MS
      : SOURCE_UPLOAD_MS;
    const timestamp = nowIso();
    const expiresAt = new Date(Date.parse(timestamp) + lifetime).toISOString();
    const reservation = ({ expectedBytes, sha256 }: UploadRequest) => ({
      chunkUpload: true as const,
      nativeAttachment,
      sourceId: newId("source"),
      ownerUserId,
      size: expectedBytes,
      sha256,
      timestamp,
      expiresAt,
    });
    const head = reservation(first);
    const tail = rest.map(reservation);
    const reservations = [head, ...tail];
    const storageKeys = registerReservedSourceBatch(
      this.database,
      { maxUserStorageBytes: this.maxUserStorageBytes },
      reservations,
    );
    const paths = storageKeys.map((key) => join(this.storageRoot, key));
    try {
      for (const path of paths) {
        await mkdir(dirname(path), { recursive: true, mode: 0o770 });
        await writeFile(path, Buffer.alloc(0), { flag: "wx", mode: 0o660 });
        // Offset-addressed chunks stay immutable even if a writer loses its lease.
        await mkdir(join(dirname(path), ".chunks"), { mode: 0o770 });
      }
      this.database.transaction(() => {
        assertSourceWritable(this.database);
        const now = nowIso();
        for (const { sourceId } of reservations)
          this.database.sources.transitionBeforeExpiry(sourceId, ["reserved"], "uploading", now);
      });
    } catch (error) {
      this.database.transaction(() => {
        for (const { sourceId } of reservations)
          this.database.sources.discardReservation(sourceId);
      });
      await Promise.allSettled(paths.map((path) => rm(dirname(path), { recursive: true, force: true })));
      throw error;
    }
    const upload = ({ sourceId, size }: typeof head): RemoteSourceUpload => ({
      uploadId: sourceId,
      sourceId,
      expectedBytes: size,
      receivedBytes: 0,
      expiresAt,
      maxChunkBytes: SOURCE_UPLOAD_CHUNK_MAX_BYTES,
    });
    return [upload(head), ...tail.map(upload)];
  }

  async copyStagedAttachment(
    identity: RemoteMcpIdentity,
    uploadId: string,
    path: string,
    maxBytes: number,
  ): Promise<void> {
    requireScope(identity.scopes, "mcp:render");
    const source = this.sources.assertOwnedSource(identity.userId, uploadId);
    if (
      source.native_attachment !== 1 ||
      source.status !== "uploading" ||
      source.expires_at <= nowIso() ||
      source.upload_received_bytes !== source.size ||
      source.size > maxBytes
    )
      throw new AppError(
        "SOURCE_UPLOAD_MISMATCH",
        "A complete, unexpired native attachment within the size limit is required",
        422,
      );
    await assembleUploadChunks(this.sourceUploadChunkRoot(source), path, source.size);
    if (await sha256File(path) !== source.sha256)
      throw new AppError("SOURCE_UPLOAD_MISMATCH", "Attachment SHA-256 does not match", 422);
  }

  async discardStagedAttachment(identity: RemoteMcpIdentity, uploadId: string) {
    requireScope(identity.scopes, "mcp:render");
    const owner = randomUUID();
    const timestamp = nowIso();
    const leased = this.database.transaction(() => {
      const source = this.database.sources.getOwned(uploadId, identity.userId);
      if (
        source?.status !== "uploading" ||
        source.native_attachment !== 1 ||
        this.database.sources.blockingReferenceCount(uploadId) !== 0
      )
        return undefined;
      assertSourceWritable(this.database);
      return this.database.sources.claimUploadLease(
        uploadId,
        identity.userId,
        owner,
        timestamp,
        new Date(Date.parse(timestamp) + SOURCE_UPLOAD_LEASE_MS).toISOString(),
      );
    });
    if (!leased) return;
    try {
      await rm(dirname(this.sources.sourcePath(leased)), {
        recursive: true,
        force: true,
      });
      this.database.sources.discardReservation(uploadId);
    } finally {
      this.database.sources.releaseUploadLease(uploadId, owner);
    }
  }

  sourceUploadStatus(identity: RemoteMcpIdentity, uploadId: string) {
    requireScope(identity.scopes, "mcp:render");
    const source = this.database.sources.getVisible(uploadId);
    if (source?.owner_user_id !== identity.userId)
      throw new AppError(
        "SOURCE_NOT_FOUND",
        "Source upload does not exist",
        404,
      );
    const now = nowIso();
    const ready = this.database.sources.getOwnedReady(
      uploadId,
      identity.userId,
      now,
    );
    const status =
      ready !== undefined
        ? "ready"
        : source.status !== "deleted" &&
            source.status !== "deleting" &&
            source.expires_at <= now
          ? "expired"
          : source.status;
    return {
      ...uploadProgress(
        source,
        status === "ready" ? source.size : source.upload_received_bytes,
      ),
      status,
    };
  }

  async uploadSourceChunk(
    identity: RemoteMcpIdentity,
    uploadId: string,
    offset: number,
    base64: string,
  ): Promise<RemoteSourceUpload> {
    requireScope(identity.scopes, "mcp:render");
    assertSourceWritable(this.database);
    return this.appendSourceChunk(identity.userId, uploadId, offset, base64);
  }

  async finalizeSourceUpload(
    identity: RemoteMcpIdentity,
    uploadId: string,
  ): Promise<RemoteSourceSummary> {
    requireScope(identity.scopes, "mcp:render");
    assertSourceWritable(this.database);
    return this.completeSourceUpload(identity.userId, uploadId);
  }

  private async appendSourceChunk(
    userId: string,
    uploadId: string,
    offset: number,
    base64: string,
  ): Promise<RemoteSourceUpload> {
    const source = this.sources.assertOwnedSource(userId, uploadId);
    if (source.status === "ready")
      this.sources.resolveOwnedSource(userId, uploadId);
    if (source.status !== "ready" && source.expires_at <= nowIso())
      throw new AppError(
        "SOURCE_UPLOAD_EXPIRED",
        "Source upload has expired",
        410,
      );
    if (source.status !== "ready" && source.status !== "uploading")
      throw new AppError(
        "SOURCE_UPLOAD_STATE",
        "Source upload is not active",
        409,
      );
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new AppError(
        "SOURCE_UPLOAD_OFFSET",
        "Chunk offset is invalid",
        400,
      );
    const bytes = decodeSourceBase64(base64);
    if (
      bytes.byteLength < 1 ||
      bytes.byteLength > SOURCE_UPLOAD_CHUNK_MAX_BYTES
    )
      throw new AppError(
        "SOURCE_UPLOAD_CHUNK_SIZE",
        "Chunk must contain between 1 byte and 512 KiB",
        400,
      );
    if (source.status === "ready") {
      if (offset + bytes.byteLength > source.size)
        throw uploadOffsetMismatch(source.size);
      const handle = await open(this.sources.sourcePath(source), "r");
      try {
        const received = Buffer.alloc(bytes.byteLength);
        const { bytesRead } = await handle.read(
          received,
          0,
          received.length,
          offset,
        );
        if (bytesRead !== bytes.length || !received.equals(bytes))
          throw uploadOffsetMismatch(source.size);
      } finally {
        await handle.close();
      }
      return uploadProgress(source, source.size);
    }
    const leaseOwner = `remote-mcp:${process.pid}:${randomUUID()}`,
      timestamp = nowIso(),
      leaseExpiresAt = new Date(
        Date.now() + SOURCE_UPLOAD_LEASE_MS,
      ).toISOString(),
      leased = this.database.sources.claimUploadLease(
        uploadId,
        userId,
        leaseOwner,
        timestamp,
        leaseExpiresAt,
      );
    if (leased === undefined)
      throw new AppError(
        "SOURCE_UPLOAD_CONCURRENT",
        "Another chunk or finalize operation is using this upload",
        409,
      );
    try {
      const path = this.sources.sourcePath(leased),
        current = await stat(path),
        chunks = this.sourceUploadChunkRoot(leased),
        expectedOffset = leased.upload_received_bytes;
      // Pre-v15 partial uploads were written in place and cannot safely be
      // fenced after an upgrade. Fail closed rather than letting a stale
      // writer race a new instance; clients can begin a fresh upload.
      if (current.size !== 0)
        throw new AppError(
          "SOURCE_UPLOAD_STATE",
          "Source upload uses an unsafe legacy staging format; start a new upload",
          409,
        );
      try {
        if (!(await stat(chunks)).isDirectory())
          throw new Error("not a directory");
      } catch {
        throw new AppError(
          "SOURCE_UPLOAD_STATE",
          "Source upload uses an unsafe legacy staging format; start a new upload",
          409,
        );
      }
      if (offset < expectedOffset && offset + bytes.length <= expectedOffset) {
        const prior = await readFile(join(chunks, String(offset))).catch(
          (error: unknown) => {
            if (
              error instanceof Error &&
              "code" in error &&
              error.code === "ENOENT"
            )
              return undefined;
            throw error;
          },
        );
        if (prior?.equals(bytes)) return uploadProgress(leased, expectedOffset);
      }
      if (offset !== expectedOffset) throw uploadOffsetMismatch(expectedOffset);
      if (offset + bytes.byteLength > leased.size)
        throw new AppError(
          "SOURCE_UPLOAD_OVERFLOW",
          "Chunk exceeds the declared Source size",
          400,
        );
      await writeUploadChunk(chunks, offset, bytes);
      const nextOffset = offset + bytes.byteLength;
      if (
        this.database.transaction(() => {
          assertSourceWritable(this.database);
          return this.database.sources.commitUploadOffset(
            uploadId,
            leaseOwner,
            expectedOffset,
            nextOffset,
            nowIso(),
          );
        }) !== 1
      )
        throw new AppError(
          "SOURCE_UPLOAD_CONCURRENT",
          "Source upload lease expired or changed while writing",
          409,
        );
      return uploadProgress(leased, nextOffset);
    } finally {
      this.database.sources.releaseUploadLease(uploadId, leaseOwner);
    }
  }

  private async completeSourceUpload(
    userId: string,
    uploadId: string,
  ): Promise<RemoteSourceSummary> {
    const source = this.sources.assertOwnedSource(userId, uploadId);
    if (source.status === "ready")
      return summarizeSource(
        this.database,
        this.sources.resolveOwnedSource(userId, uploadId),
        null,
      );
    if (source.expires_at <= nowIso())
      throw new AppError(
        "SOURCE_UPLOAD_EXPIRED",
        "Source upload has expired",
        410,
      );
    if (source.status !== "uploading")
      throw new AppError(
        "SOURCE_UPLOAD_STATE",
        "Source upload is not active",
        409,
      );
    const leaseOwner = `remote-mcp:${process.pid}:${randomUUID()}`,
      leased = this.database.sources.claimUploadLease(
        uploadId,
        userId,
        leaseOwner,
        nowIso(),
        new Date(Date.now() + SOURCE_UPLOAD_LEASE_MS).toISOString(),
      );
    if (leased === undefined)
      throw new AppError(
        "SOURCE_UPLOAD_CONCURRENT",
        "Another chunk or finalize operation is using this upload",
        409,
      );
    const heartbeatState: { error?: AppError } = {};
    const assertHeartbeat = (): void => {
      if (heartbeatState.error !== undefined) throw heartbeatState.error;
    };
    const renewLease = (): void => {
        assertSourceWritable(this.database);
        const timestamp = nowIso();
        if (
          this.database.sources.extendUploadLease(
            uploadId,
            leaseOwner,
            timestamp,
            new Date(Date.now() + SOURCE_UPLOAD_LEASE_MS).toISOString(),
          ) !== 1
        )
          throw new AppError(
            "SOURCE_UPLOAD_CONCURRENT",
            "Source upload lease expired or changed while finalizing",
            409,
          );
      },
      heartbeat = setInterval(
        () => {
          if (heartbeatState.error !== undefined) return;
          try {
            renewLease();
          } catch (error) {
            heartbeatState.error =
              error instanceof AppError
                ? error
                : new AppError(
                    "SOURCE_UPLOAD_CONCURRENT",
                    "Source upload lease could not be renewed",
                    409,
                  );
          }
        },
        Math.floor(SOURCE_UPLOAD_LEASE_MS / 3),
      );
    heartbeat.unref();
    try {
      const path = this.sources.sourcePath(leased),
        current = await stat(path);
      if (!current.isFile() || leased.upload_received_bytes !== leased.size)
        throw new AppError(
          "SOURCE_UPLOAD_MISMATCH",
          "Uploaded Source size does not match the durable upload offset",
          422,
        );
      if (current.size !== 0 && current.size !== leased.size)
        throw new AppError(
          "SOURCE_UPLOAD_MISMATCH",
          "Source upload storage does not match the durable upload offset",
          422,
        );
      const assembled =
        current.size === leased.size
          ? path
          : await assembleUploadChunks(
              this.sourceUploadChunkRoot(leased),
              `${path}.finalizing-${leaseOwner}`,
              leased.size,
            );
      let inspection: string | undefined;
      try {
        const digest = await sha256File(assembled),
          verified = await stat(assembled);
        assertHeartbeat();
        renewLease();
        if (verified.size !== leased.size || digest !== leased.sha256)
          throw new AppError(
            "SOURCE_UPLOAD_MISMATCH",
            "Uploaded Source size or SHA-256 does not match",
            422,
          );
        inspection = await mkdtemp(
          join(this.storageRoot, `.remote-source-${leased.id}-`),
        );
        const result = await validateAndExtract(
            assembled,
            inspection,
            this.sources.zipLimits(),
            "",
          ),
          timestamp = nowIso(),
          expiresAt = this.sources.sourceRetentionExpiresAt();
        assertHeartbeat();
        renewLease();
        if (assembled !== path) {
          await rename(assembled, path);
          await syncDirectory(dirname(path));
        }
        if (
          this.database.transaction(() => {
            assertSourceWritable(this.database);
            return this.database.sources.completeUpload(
              leased.id,
              leaseOwner,
              timestamp,
              expiresAt,
              JSON.stringify([...result.paths].sort()),
            );
          }) !== 1
        )
          throw new AppError(
            "SOURCE_UPLOAD_CONCURRENT",
            "Source upload lease expired or changed while finalizing",
            409,
          );
        clearInterval(heartbeat);
        await rm(this.sourceUploadChunkRoot(leased), {
          recursive: true,
          force: true,
        });
        const ready = this.database.sources.get(leased.id);
        if (ready === undefined)
          throw new AppError("SOURCE_CREATE_FAILED", "Source creation failed");
        return summarizeSource(this.database, ready, null);
      } finally {
        // The temporary assembled archive is only promoted after all checks.
        await Promise.all([
          ...(assembled !== path ? [rm(assembled, { force: true })] : []),
          ...(inspection !== undefined
            ? [rm(inspection, { recursive: true, force: true })]
            : []),
        ]);
      }
    } catch (error) {
      if (isZipLimitError(error)) {
        assertHeartbeat();
        renewLease();
        await rm(dirname(this.sources.sourcePath(leased)), {
          recursive: true,
          force: true,
        });
        this.database.transaction(() => {
          renewLease();
          this.database.sources.discardReservation(uploadId);
        });
      }
      throw error;
    } finally {
      clearInterval(heartbeat);
      this.database.sources.releaseUploadLease(uploadId, leaseOwner);
    }
  }

  private sourceUploadChunkRoot(source: SourceRow): string {
    return join(dirname(this.sources.sourcePath(source)), ".chunks");
  }
}

function uploadProgress(
  source: SourceRow,
  receivedBytes: number,
): RemoteSourceUpload {
  return {
    uploadId: source.id,
    sourceId: source.id,
    expectedBytes: source.size,
    receivedBytes,
    expiresAt: source.expires_at,
    maxChunkBytes: SOURCE_UPLOAD_CHUNK_MAX_BYTES,
  };
}

function uploadOffsetMismatch(expectedOffset: number): AppError {
  return new AppError(
    "SOURCE_UPLOAD_OFFSET",
    "Chunk does not match the accepted Source data or offset",
    409,
    { expectedOffset },
  );
}

async function writeUploadChunk(
  root: string,
  offset: number,
  bytes: Buffer,
): Promise<void> {
  const temporary = join(root, `.pending-${randomUUID()}`),
    target = join(root, String(offset));
  try {
    const handle = await open(temporary, "wx", 0o660);
    try {
      let written = 0;
      while (written < bytes.byteLength) {
        const result = await handle.write(
          bytes,
          written,
          bytes.byteLength - written,
          written,
        );
        if (result.bytesWritten <= 0)
          throw new AppError(
            "SOURCE_UPLOAD_IO",
            "Failed to write Source chunk",
            503,
          );
        written += result.bytesWritten;
      }
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      // link(2) is create-only: unlike rename it cannot replace a chunk left
      // by a stale writer whose lease has expired.
      await link(temporary, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        // A writer may have linked the exact same chunk just before losing
        // its lease. Its DB CAS will fail, but an identical client retry can
        // safely adopt those immutable bytes and advance the durable offset.
        const existing = await readFile(target);
        if (existing.byteLength !== bytes.byteLength || !existing.equals(bytes))
          throw new AppError(
            "SOURCE_UPLOAD_CONCURRENT",
            "Source upload chunk was written by another instance",
            409,
          );
      } else {
        throw error;
      }
    }
    await syncDirectory(root);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function assembleUploadChunks(
  root: string,
  archive: string,
  expectedBytes: number,
): Promise<string> {
  // A failed exclusive open must never unlink another writer's archive.
  const output = await open(archive, "wx", 0o660);
  let offset = 0;
  try {
    try {
      while (offset < expectedBytes) {
        const path = join(root, String(offset)),
          metadata = await stat(path);
        if (
          !metadata.isFile() ||
          !Number.isSafeInteger(metadata.size) ||
          metadata.size < 1 ||
          metadata.size > SOURCE_UPLOAD_CHUNK_MAX_BYTES ||
          offset + metadata.size > expectedBytes
        )
          throw new AppError(
            "SOURCE_UPLOAD_MISMATCH",
            "Uploaded Source chunks do not match the durable offset",
            422,
          );
        for await (const chunk of createReadStream(path)) {
          await output.writeFile(chunk as Buffer);
        }
        offset += metadata.size;
      }
      await output.sync();
    } finally {
      await output.close();
    }
    return archive;
  } catch (error) {
    await rm(archive, { force: true });
    throw error;
  }
}
