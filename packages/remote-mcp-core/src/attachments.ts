import { requestSignal } from "@latex-renderer/database";
import { createReadStream } from "node:fs";
import { mkdir, open, realpath, rm, rmdir, stat } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import {
  assertSourceWritable,
  assertSourceArchivePresent,
  sourceArchivePresent,
  pdfInspectionUploadDirectory,
  pdfInspectionUploadResult,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  AppError,
  nowIso,
  sha256Hex,
  type ResourceLimits,
} from "@latex-renderer/shared";
import {
  validateAndExtract,
  validateEntrypointPath,
  validateSourceFilePath,
  withZipIntake,
} from "@latex-renderer/zip-validation";
import {
  pdfCropRequestSchema,
  type PdfCropRequest,
} from "@latex-renderer/contracts";
import {
  findOperationRequestRecord,
  operationRequest,
  sha256File,
  sourceFileKind,
  writeZipFiles,
  type RendererSourceStore,
} from "@latex-renderer/renderer-core";
import {
  syncFile,
  syncPublishedAncestors,
  syncRemovedAncestors,
} from "../../../deploy/scripts/durable-storage.mjs";
import { rendererMcpEnglishMessages } from "@latex-renderer/contracts/renderer-mcp-messages";
import {
  attachmentSettings,
  type AttachmentFormat,
} from "@latex-renderer/shared/attachment-download";
import {
  attachmentOriginForVerification,
  attachmentOrigins,
  downloadAttachment,
} from "./attachment-download.js";
import {
  readUploadedPdfInspection,
  validateUploadedPdf,
} from "./attachment-pdf.js";
import { requireScope, type RemoteMcpIdentity } from "./oauth.js";
import {
  summarizeSourceWithRetention,
  type RemoteSourceSummary,
} from "./source-ingest.js";
import {
  projectActor,
  recordRemoteOperationRequest,
} from "./operation-policy.js";

type Attachment = {
  download_url?: string;
  file_id: string;
  file_name?: string | undefined;
};
export type ReadStagedAttachment = (
  uploadId: string,
  path: string,
  maxBytes: number,
  signal: AbortSignal,
) => Promise<void>;
export type ReadRelayedAttachment = (
  handle: string,
  path: string,
  maxBytes: number,
  signal: AbortSignal,
) => Promise<void>;
type LooseAttachmentPlacement = {
  entrypoint: string;
  receipts: { originalName: string | null; path: string; sha256: string }[];
};

type SourceAttachmentReceipt = Partial<LooseAttachmentPlacement> & {
  archiveReceipt?: { originalName: string | null; sha256: string };
  nonUtf8Paths?: string[];
};

type SourceAttachmentResult = SourceAttachmentReceipt & {
  source: RemoteSourceSummary;
};

export type SourceAttachmentInput = {
  file?: Attachment | undefined;
  files?: readonly Attachment[] | undefined;
  paths?: readonly string[] | undefined;
  entrypoint?: string | undefined;
};

const sourceAttachmentOperation = "remote_mcp.import_source_attachment";

function looseZipError() {
  return new AppError(
    "SOURCE_ATTACHMENT_ZIP",
    rendererMcpEnglishMessages.sourceAttachmentInput,
    422,
  );
}

function assertStagedActive(signal?: AbortSignal) {
  if (!signal?.aborted) return;
  if (
    signal.reason instanceof AppError &&
    signal.reason.code === "LOCKDOWN" &&
    signal.reason.status === 503
  )
    throw signal.reason;
  // An abort reason or a concurrent validation failure must not invalidate
  // the gateway's upload state or cause the Renderer to discard the chunks.
  throw new AppError(
    "ATTACHMENT_UNAVAILABLE",
    "Could not retrieve this attachment",
    409,
  );
}

function attachmentDelivery(
  ownUrls: readonly string[],
  readStaged?: ReadStagedAttachment,
  relay?: ReadRelayedAttachment,
) {
  if (relay) return relay;
  const origins = attachmentOrigins(process.env.REMOTE_MCP_FILE_ORIGINS);
  if (!readStaged && origins.size === 0)
    throw new AppError(
      "ATTACHMENT_UNSUPPORTED",
      "Attachment import is not configured for this connection",
      501,
    );
  return { origins, ownUrls };
}

async function receiveAttachment(
  file: Attachment,
  delivery: ReturnType<typeof attachmentDelivery>,
  path: string,
  maxBytes: number,
  format: AttachmentFormat,
  signal: AbortSignal,
  readStaged: ReadStagedAttachment | undefined,
  onPendingLookup: (pending: Promise<unknown>) => void,
) {
  if (readStaged) {
    signal.throwIfAborted();
    await readStaged(file.file_id, path, maxBytes, signal);
    signal.throwIfAborted();
    return;
  }
  try {
    if (!file.download_url) throw new Error("Missing attachment URL");
    if (typeof delivery === "function")
      return await delivery(file.download_url, path, maxBytes, signal);
    await downloadAttachment(
      file.download_url,
      delivery.origins,
      path,
      maxBytes,
      format,
      signal,
      onPendingLookup,
      delivery.ownUrls,
    );
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      "ATTACHMENT_UNAVAILABLE",
      format === "PDF"
        ? "Could not retrieve the PDF attachment"
        : "Could not retrieve this attachment. Attach the file again or upload it directly.",
      409,
    );
  }
}

async function isUtf8(path: string, signal?: AbortSignal): Promise<boolean> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for await (const chunk of createReadStream(path, { signal }))
      decoder.decode(chunk as Buffer, { stream: true });
    decoder.decode();
    return true;
  } catch (error) {
    if (
      error instanceof TypeError &&
      "code" in error &&
      error.code === "ERR_ENCODING_INVALID_ENCODED_DATA"
    )
      return false;
    throw error;
  }
}

export class RemoteAttachments {
  private readonly settings = attachmentSettings();
  private attachmentImportsInFlight = 0;

  constructor(
    private readonly database: RendererDatabase,
    private readonly storageRoot: string,
    private readonly sources: RendererSourceStore,
    private readonly resourceLimits: Readonly<ResourceLimits>,
    publicOrigin?: string,
  ) {
    // Fail at service startup, including when attachment tools are never listed.
    attachmentOrigins(process.env.REMOTE_MCP_FILE_ORIGINS);
    this.ownUrls = publicOrigin ? [publicOrigin] : [];
  }

  private readonly ownUrls: readonly string[];

  private importsFull() {
    return (
      this.attachmentImportsInFlight >=
      this.settings.REMOTE_MCP_MAX_ATTACHMENT_IMPORTS
    );
  }

  private downloadDeadline(caller?: AbortSignal) {
    const deadline = AbortSignal.timeout(
      this.settings.REMOTE_MCP_ATTACHMENT_TIMEOUT_MS,
    );
    return requestSignal(
      caller ? AbortSignal.any([deadline, caller]) : deadline,
    );
  }

  /** The OS resolver keeps working on a lookup after its import has timed out.
   * It takes over the place of that import until it ends. */
  private readonly holdForLookup = (pending: Promise<unknown>) => {
    this.attachmentImportsInFlight += 1;
    const release = () => {
      this.attachmentImportsInFlight -= 1;
    };
    void pending.then(release, release);
  };

  hasAttachmentImport(): boolean {
    return attachmentOrigins(process.env.REMOTE_MCP_FILE_ORIGINS).size > 0;
  }

  canVerifyAttachmentOrigin(identity: RemoteMcpIdentity): boolean {
    const verifier = process.env.REMOTE_MCP_ATTACHMENT_VERIFICATION_USER;
    return Boolean(verifier && identity.userId === verifier);
  }

  verifyAttachmentOrigin(identity: RemoteMcpIdentity, downloadUrl: string) {
    requireScope(identity.scopes, "mcp:read");
    if (!this.canVerifyAttachmentOrigin(identity))
      throw new AppError(
        "ATTACHMENT_UNSUPPORTED",
        "Attachment verification is disabled",
        404,
      );
    return {
      origin: attachmentOriginForVerification(downloadUrl, this.ownUrls),
    };
  }

  sourceAttachmentStatus(identity: RemoteMcpIdentity, idempotencyKey: string) {
    requireScope(identity.scopes, "mcp:render");
    const timestamp = nowIso();
    const receipt = this.database.security.idempotency(
      "oauth",
      identity.userId,
      sourceAttachmentOperation,
      sha256Hex(idempotencyKey),
      timestamp,
    );
    if (!receipt) return { status: "unknown" as const };
    const source =
      receipt.resource_id &&
      this.database.sources.getOwnedReady(
        receipt.resource_id,
        identity.userId,
        timestamp,
      );
    if (!source || !sourceArchivePresent(this.storageRoot, source))
      return { status: "unavailable" as const };
    const metadata = receipt.response_json
      ? (JSON.parse(receipt.response_json) as SourceAttachmentReceipt)
      : undefined;
    return {
      status: "accepted" as const,
      source: summarizeSourceWithRetention(this.database, source, null),
      ...metadata,
    };
  }

  async importSourceAttachment(
    identity: RemoteMcpIdentity,
    input: SourceAttachmentInput,
    idempotencyKey: string,
    readStaged?: ReadStagedAttachment,
    relay?: ReadRelayedAttachment,
    caller?: AbortSignal,
  ): Promise<SourceAttachmentResult> {
    requireScope(identity.scopes, "mcp:render");
    const delivery = attachmentDelivery(this.ownUrls, readStaged, relay);
    // Native retries have the same upload IDs even after the chunks are gone.
    const stagedRequest =
      readStaged &&
      operationRequest(
        "remote_mcp.import_staged_source_attachment",
        idempotencyKey,
        input,
      );
    const stagedEncodingRequest = stagedRequest && {
      ...stagedRequest,
      operation: "remote_mcp.import_staged_source_attachment_encoding" as const,
    };
    const actor = projectActor(identity);
    // Staged files are already local. Only the caller and maintenance can stop them.
    const stagedSignal = readStaged ? requestSignal(caller) : undefined;
    const replayStaged = (timestamp = nowIso()) => {
      if (!stagedRequest) return undefined;
      const accepted = findOperationRequestRecord(
        this.database,
        actor,
        stagedRequest,
        timestamp,
      );
      if (!accepted) return undefined;
      const replay = this.acceptedImport(identity.userId, accepted);
      const encoding = findOperationRequestRecord(
        this.database,
        actor,
        stagedEncodingRequest,
        timestamp,
      );
      if (encoding?.resourceId !== accepted.resourceId) return replay;
      const metadata = JSON.parse(encoding.responseJson ?? "{}") as Pick<
        SourceAttachmentReceipt,
        "nonUtf8Paths"
      >;
      return { ...replay, ...metadata };
    };
    const recordStaged = (
      sourceId: string,
      timestamp: string,
      placement: LooseAttachmentPlacement | undefined,
      nonUtf8Paths: string[] | undefined,
    ) => {
      // Both receipt backfill and new Source publication run in a transaction.
      stagedSignal?.throwIfAborted();
      // The previous release spreads this receipt into a strict MCP result.
      recordRemoteOperationRequest(
        this.database,
        identity.userId,
        stagedRequest,
        sourceId,
        timestamp,
        placement,
      );
      if (nonUtf8Paths !== undefined)
        recordRemoteOperationRequest(
          this.database,
          identity.userId,
          stagedEncodingRequest,
          sourceId,
          timestamp,
          { nonUtf8Paths },
        );
    };
    const stagedReplay = replayStaged();
    if (stagedReplay) return stagedReplay;
    assertStagedActive(stagedSignal);
    if (this.importsFull())
      throw new AppError(
        "ATTACHMENT_IMPORT_BUSY",
        "Attachment import capacity is in use. Retry shortly.",
        503,
        { retryAfterSeconds: 2 },
      );
    this.attachmentImportsInFlight += 1;
    try {
      const limits = this.sources.zipLimits();
      return await withZipIntake(
        this.storageRoot,
        identity.userId,
        {
          ...this.sources.archivePublicationFootprint(limits),
          requestKey: `attachment:${sha256Hex(idempotencyKey)}`,
        },
        async (root) => {
          stagedSignal?.throwIfAborted();
          const archive = join(root, "source.zip");
          const loose =
            input.file === undefined
              ? await this.assembleLooseAttachments(
                  input,
                  delivery,
                  root,
                  archive,
                  stagedSignal ?? this.downloadDeadline(caller),
                  readStaged,
                )
              : undefined;
          if (input.file !== undefined)
            await receiveAttachment(
              input.file,
              delivery,
              archive,
              this.resourceLimits.maxUploadBytes,
              "ZIP",
              this.downloadDeadline(caller),
              undefined,
              this.holdForLookup,
            );
          stagedSignal?.throwIfAborted();
          const sha256 = await sha256File(archive, stagedSignal);
          stagedSignal?.throwIfAborted();
          const request = operationRequest(
            sourceAttachmentOperation,
            idempotencyKey,
            { sha256, ...loose },
          );
          const findReplay = (timestamp: string) => {
            const accepted = findOperationRequestRecord(
              this.database,
              actor,
              request,
              timestamp,
              // Older records used the URL. Their owned Source retains the ZIP digest.
              (id, responseJson) =>
                loose === undefined &&
                responseJson === null &&
                this.database.sources.getOwned(id, identity.userId)?.sha256 ===
                  sha256,
            );
            if (!accepted) return undefined;
            const replay = this.acceptedImport(identity.userId, accepted);
            if (replay.source.sha256 !== sha256)
              throw new AppError(
                "SOURCE_FILE_CHANGED",
                "The accepted Source does not match the attachment",
                409,
              );
            return replay;
          };
          const replay = findReplay(nowIso());
          if (replay) {
            // A completion recorded before native reservations were discarded
            // can still be verified from the original chunks on its first retry.
            if (stagedRequest)
              return this.database.transaction(() => {
                const timestamp = nowIso();
                const existing = replayStaged(timestamp);
                if (existing) return existing;
                recordStaged(
                  replay.source.id,
                  timestamp,
                  loose,
                  replay.nonUtf8Paths,
                );
                return replay;
              });
            return replay;
          }
          assertSourceWritable(this.database);
          const inspectionRoot = join(root, "inspection");
          const validated = await validateAndExtract(
            archive,
            inspectionRoot,
            limits,
            loose?.entrypoint ?? "",
          );
          const nonUtf8Paths: string[] = [];
          for (const path of validated.paths) {
            stagedSignal?.throwIfAborted();
            if (
              sourceFileKind(path) === "text" &&
              !(await isUtf8(join(inspectionRoot, path), stagedSignal))
            )
              nonUtf8Paths.push(path);
          }
          const receipt: SourceAttachmentReceipt = {
            ...loose,
            ...(input.file && {
              archiveReceipt: {
                originalName: input.file.file_name || null,
                sha256,
              },
            }),
            nonUtf8Paths,
          };
          let accepted: SourceAttachmentResult | undefined;
          stagedSignal?.throwIfAborted();
          return await this.sources
            .storeReadySourceArchive(
              identity.userId,
              archive,
              validated.paths,
              {
                oneOffDownload: true,
                expectedSha256: sha256,
                onReady: (sourceId) => {
                  const timestamp = nowIso();
                  accepted = replayStaged(timestamp) ?? findReplay(timestamp);
                  if (accepted !== undefined && accepted.source.id !== sourceId)
                    throw new AppError(
                      "ATTACHMENT_REPLAY",
                      "The attachment was already accepted",
                      409,
                    );
                  if (accepted !== undefined) return;
                  if (stagedRequest) {
                    recordStaged(sourceId, timestamp, loose, nonUtf8Paths);
                    return;
                  }
                  recordRemoteOperationRequest(
                    this.database,
                    identity.userId,
                    request,
                    sourceId,
                    timestamp,
                    receipt,
                  );
                },
              },
            )
            .then(
              (source) =>
                accepted ?? {
                  source: summarizeSourceWithRetention(
                    this.database,
                    source,
                    null,
                  ),
                  ...receipt,
                },
            )
            .catch((error: unknown) => {
              if (
                error instanceof AppError &&
                error.code === "ATTACHMENT_REPLAY" &&
                accepted !== undefined
              )
                return accepted;
              throw error;
            });
        },
      );
    } catch (error) {
      // Another completion may have published the result and removed the chunks.
      const replay = replayStaged();
      if (replay) return replay;
      assertStagedActive(stagedSignal);
      if (
        !readStaged &&
        error instanceof AppError &&
        error.code === "ATTACHMENT_EXPIRED"
      )
        throw new AppError(
          error.code,
          rendererMcpEnglishMessages.sourceAttachmentExpired,
          error.status,
        );
      throw error;
    } finally {
      this.attachmentImportsInFlight -= 1;
    }
  }

  private acceptedImport(
    userId: string,
    accepted: { resourceId: string; responseJson: string | null },
  ): SourceAttachmentResult {
    const source = this.sources.resolveOwnedSource(userId, accepted.resourceId);
    assertSourceArchivePresent(this.storageRoot, source);
    const receipt = JSON.parse(
      accepted.responseJson ?? "{}",
    ) as SourceAttachmentReceipt;
    return {
      source: summarizeSourceWithRetention(this.database, source, null),
      ...receipt,
    };
  }

  private async assembleLooseAttachments(
    { files = [], paths, entrypoint }: SourceAttachmentInput,
    delivery: ReturnType<typeof attachmentDelivery>,
    root: string,
    archive: string,
    signal: AbortSignal,
    readStaged?: ReadStagedAttachment,
  ): Promise<LooseAttachmentPlacement> {
    const limits = this.sources.zipLimits();
    if (files.length > Math.min(limits.maxFiles, limits.maxEntries))
      throw new AppError(
        "ZIP_TOO_MANY_FILES",
        "Source archive exceeds the configured entry count",
        422,
      );
    if (paths !== undefined && paths.length !== files.length)
      throw new AppError(
        "SOURCE_ATTACHMENT_PATHS",
        rendererMcpEnglishMessages.sourceAttachmentPaths,
        422,
      );
    const placements = files
      .map((file, index) => {
        const originalName = file.file_name || null;
        const target = paths?.[index] ?? originalName;
        if (!target || Buffer.from(target).toString() !== target)
          throw new AppError(
            "SOURCE_ATTACHMENT_PATHS",
            rendererMcpEnglishMessages.sourceAttachmentPaths,
            422,
          );
        if (originalName && extname(originalName).toLowerCase() === ".zip")
          throw looseZipError();
        return {
          file,
          originalName,
          path: validateSourceFilePath(target, limits),
        };
      })
      .sort((left, right) =>
        Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)),
      );
    const texPaths = placements.filter(
      ({ path }) => extname(path).toLowerCase() === ".tex",
    );
    const selected =
      entrypoint ?? (texPaths.length === 1 ? texPaths[0]?.path : undefined);
    if (selected === undefined)
      throw new AppError(
        "SOURCE_ATTACHMENT_ENTRYPOINT",
        rendererMcpEnglishMessages.sourceAttachmentEntrypoint,
        422,
      );
    const validatedEntrypoint = validateEntrypointPath(selected, limits);

    let remaining = limits.maxExtractedBytes;
    const entries: { path: string; absolutePath: string; size: number }[] = [];
    const receipts: LooseAttachmentPlacement["receipts"] = [];
    const stagedSignal = readStaged ? signal : undefined;
    for (const { file, originalName, path } of placements) {
      const absolutePath = join(root, `file-${entries.length}`);
      const maxBytes = Math.min(remaining, limits.maxFileBytes);
      await receiveAttachment(
        file,
        delivery,
        absolutePath,
        maxBytes,
        "loose",
        signal,
        readStaged,
        this.holdForLookup,
      );
      const { size } = await stat(absolutePath);
      remaining -= size;
      const handle = await open(absolutePath, "r");
      try {
        const header = Buffer.alloc(4);
        const { bytesRead } = await handle.read(header);
        stagedSignal?.throwIfAborted();
        if (
          bytesRead === 4 &&
          [0x04034b50, 0x06054b50, 0x08074b50].includes(header.readUInt32LE())
        )
          throw looseZipError();
      } finally {
        await handle.close();
      }
      entries.push({ path, absolutePath, size });
      receipts.push({
        originalName,
        path,
        sha256: await sha256File(absolutePath, stagedSignal),
      });
    }
    stagedSignal?.throwIfAborted();
    await writeZipFiles(entries, archive, limits, stagedSignal);
    stagedSignal?.throwIfAborted();
    for (const { absolutePath } of entries) await rm(absolutePath);
    return { entrypoint: validatedEntrypoint, receipts };
  }

  async requestAttachedPdfInspection(
    identity: RemoteMcpIdentity,
    attachment: Attachment,
    idempotencyKey: string,
    readStaged?: ReadStagedAttachment,
    relay?: ReadRelayedAttachment,
    caller?: AbortSignal,
  ) {
    requireScope(identity.scopes, "mcp:render");
    const delivery = attachmentDelivery(this.ownUrls, readStaged, relay);
    assertSourceWritable(this.database);
    if (this.importsFull())
      throw new AppError(
        "ATTACHMENT_IMPORT_BUSY",
        "Attachment import capacity is in use",
        503,
      );
    const stagedSignal = readStaged ? requestSignal(caller) : undefined;
    const { upload, existing } = this.database.transaction(() => {
      const reservation = this.database.pdfInspections.reserveUpload(
        identity.userId,
        sha256Hex(idempotencyKey),
        sha256Hex(attachment.file_id),
        nowIso(),
      );
      if (!reservation.existing) assertStagedActive(stagedSignal);
      return reservation;
    });
    if (existing) {
      if (upload.pdf_sha256 === null)
        throw new Error("Existing PDF upload is incomplete");
      const row = this.database.transaction(() => {
        if (stagedSignal?.aborted) {
          const committed = this.database.pdfInspections.forUpload(upload);
          if (committed) return committed;
          assertStagedActive(stagedSignal);
        }
        return this.database.pdfInspections.requestUpload(upload, nowIso());
      });
      return {
        uploadId: upload.id,
        pdfSha256: upload.pdf_sha256,
        expiresAt: upload.expires_at,
        state: row.status,
        errorCode: row.error_code,
        report: null,
      };
    }
    const directory = pdfInspectionUploadDirectory(this.storageRoot, upload.id);
    const original = join(directory, "original");
    const path = join(original, "result.pdf");
    let created = false;
    this.attachmentImportsInFlight += 1;
    try {
      const parent = dirname(directory);
      await mkdir(parent, { mode: 0o770, recursive: true });
      if ((await realpath(parent)) !== parent)
        throw new Error("Invalid PDF upload directory");
      await mkdir(directory, { mode: 0o770 });
      created = true;
      await mkdir(original, { mode: 0o770 });
      const maxBytes = Math.min(
        this.resourceLimits.maxUploadBytes,
        20 * 1024 ** 2,
      );
      await receiveAttachment(
        attachment,
        delivery,
        path,
        maxBytes,
        "PDF",
        stagedSignal ?? this.downloadDeadline(caller),
        readStaged,
        this.holdForLookup,
      );
      const pdf = await validateUploadedPdf(path, maxBytes, stagedSignal);
      stagedSignal?.throwIfAborted();
      await syncFile(path);
      stagedSignal?.throwIfAborted();
      await syncPublishedAncestors(path, this.storageRoot);
      const row = this.database.transaction(() => {
        assertSourceWritable(this.database);
        stagedSignal?.throwIfAborted();
        const timestamp = nowIso();
        const completed = this.database.pdfInspections.completeUpload(
          upload.id,
          pdf.sha256,
          pdf.size,
          timestamp,
        );
        stagedSignal?.throwIfAborted();
        return this.database.pdfInspections.requestUpload(completed, timestamp);
      });
      return {
        uploadId: upload.id,
        pdfSha256: pdf.sha256,
        expiresAt: upload.expires_at,
        state: row.status,
        errorCode: row.error_code,
        report: null,
      };
    } catch (error) {
      if (created) {
        await rm(path, { force: true });
        await rmdir(original).catch((failure: unknown) => {
          if ((failure as NodeJS.ErrnoException).code !== "ENOENT")
            throw failure;
        });
        await rmdir(directory);
        // Without a durable removal, expiry has to find this upload again.
        await syncRemovedAncestors(directory, this.storageRoot);
      }
      this.database.pdfInspections.discardUpload(upload.id);
      assertStagedActive(stagedSignal);
      throw error;
    } finally {
      this.attachmentImportsInFlight -= 1;
    }
  }

  async attachedPdfInspection(
    identity: RemoteMcpIdentity,
    uploadId: string,
    sha256: string,
    crop?: PdfCropRequest,
  ) {
    requireScope(identity.scopes, "mcp:read");
    const lookup = () => {
      const upload = this.database.pdfInspections.upload(uploadId);
      if (
        !upload ||
        upload.user_id !== identity.userId ||
        upload.pdf_sha256 === null
      )
        throw new AppError(
          "PDF_UPLOAD_NOT_FOUND",
          "The uploaded PDF is unavailable",
          404,
        );
      if (upload.expires_at <= nowIso())
        throw new AppError(
          "PDF_INSPECTION_EXPIRED",
          "The uploaded PDF has expired",
          410,
        );
      if (upload.pdf_sha256 !== sha256)
        throw new AppError(
          "PDF_CHECKSUM_MISMATCH",
          "The attached PDF does not match the requested digest",
          409,
        );
      return upload;
    };
    const row = crop
      ? this.database.transaction(() => {
          const upload = lookup();
          const params = pdfCropRequestSchema.parse(crop);
          return (
            this.database.pdfInspections.forUpload(upload, params) ??
            this.database.pdfInspections.requestUpload(upload, nowIso(), params)
          );
        })
      : this.database.pdfInspections.forUpload(lookup());
    const upload = lookup();
    let report: unknown = null;
    if (row?.status === "ready") {
      const directory = pdfInspectionUploadDirectory(
        this.storageRoot,
        upload.id,
      );
      try {
        if ((await realpath(directory)) !== directory)
          throw new Error("Invalid PDF upload directory");
        report = await readUploadedPdfInspection(
          pdfInspectionUploadResult(directory, row.id),
        );
      } catch {
        throw new AppError(
          "PDF_INSPECTION_UNAVAILABLE",
          "The PDF inspection report is unavailable",
          410,
        );
      }
      lookup();
    }
    return {
      uploadId: upload.id,
      pdfSha256: sha256,
      expiresAt: upload.expires_at,
      state: row?.status ?? ("not_requested" as const),
      errorCode: row?.error_code ?? null,
      report,
    };
  }
}
