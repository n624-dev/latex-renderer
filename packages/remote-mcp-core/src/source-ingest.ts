import { join } from "node:path";
import {
  retentionFor,
  assertSourceWritable,
  createSourceReference,
  sourceRetentionDeadline,
  type RendererDatabase,
  type SourceRow,
} from "@latex-renderer/database";
import {
  AppError,
  nowIso,
  sha256Hex,
  type ResourceLimits,
} from "@latex-renderer/shared";
import { sourceZipSizeBound } from "@latex-renderer/shared/source-zip";
import {
  validateAndExtract,
  validateSourceFilePath,
  withZipIntake,
} from "@latex-renderer/zip-validation";
import {
  directSourceLimits,
  INLINE_SOURCE_MAX_BYTES,
  decodeSourceBase64,
  type RendererSourceStore,
  writeZipFiles,
} from "@latex-renderer/renderer-core";
import { requireScope, type RemoteMcpIdentity } from "./oauth.js";

export interface RemoteSourceFileInput {
  path: string;
  text?: string | undefined;
  base64?: string | undefined;
}

export interface RemoteSourceSummary {
  id: string;
  status: SourceRow["status"];
  size: number;
  sha256: string;
  paths: readonly string[];
  createdAt: string;
  expiresAt: string;
  retention?: import("@latex-renderer/contracts").Retention;
  revisionOf: string | null;
  downloadUnavailableReason?: "legacy_origin";
}

export class RemoteSourceIngest {
  constructor(
    private readonly database: RendererDatabase,
    private readonly storageRoot: string,
    private readonly sources: RendererSourceStore,
    private readonly resourceLimits: Readonly<ResourceLimits>,
  ) {}

  createSourceRef(userId: string, sourceId: string) {
    return createSourceReference(this.database, userId, sourceId);
  }

  createSourceReference(
    identity: RemoteMcpIdentity,
    sourceId: string,
  ): { sourceRef: string; expiresAt: string } {
    requireScope(identity.scopes, "mcp:render");
    return this.createSourceRef(identity.userId, sourceId);
  }

  resolveSourceRef(userId: string, sourceRef: string): SourceRow {
    const reference = this.database.sources.sourceRef(
      sourceRef,
      userId,
      nowIso(),
    );
    if (reference === undefined)
      throw new AppError(
        "SOURCE_REF_INVALID",
        "Source reference is invalid",
        404,
      );
    const source = this.database.sources.getOwnedReady(
      reference.source_id,
      userId,
      nowIso(),
    );
    if (source === undefined)
      throw new AppError(
        "SOURCE_NOT_READY",
        "Referenced Source is not ready",
        409,
      );
    return source;
  }

  async createSource(
    identity: RemoteMcpIdentity,
    files: readonly RemoteSourceFileInput[],
  ): Promise<RemoteSourceSummary> {
    requireScope(identity.scopes, "mcp:render");
    assertSourceWritable(this.database);
    const limits = directSourceLimits(this.resourceLimits);
    if (files.length < 1 || files.length > limits.files)
      throw new AppError(
        "SOURCE_FILE_COUNT",
        `A direct Source must contain between 1 and ${limits.files} files`,
        400,
      );
    const seen = new Set<string>(),
      prepared: Array<{ path: string; bytes: Buffer }> = [];
    let totalBytes = 0;
    for (const file of files) {
      const path = validateSourceFilePath(file.path),
        duplicateKey = path.normalize("NFC").toLowerCase();
      if (seen.has(duplicateKey))
        throw new AppError(
          "SOURCE_DUPLICATE_PATH",
          "Source contains a duplicate normalized path",
          422,
        );
      seen.add(duplicateKey);
      if ((file.text === undefined) === (file.base64 === undefined))
        throw new AppError(
          "SOURCE_FILE_CONTENT",
          "Each Source file must contain exactly one of text or base64",
          400,
        );
      const bytes =
        file.text === undefined
          ? decodeSourceBase64(file.base64 as string)
          : Buffer.from(file.text, "utf8");
      if (bytes.byteLength > limits.fileBytes)
        throw new AppError(
          "SOURCE_FILE_SIZE",
          `A direct Source file exceeds the ${limits.fileBytes}-byte limit`,
          400,
        );
      totalBytes += bytes.byteLength;
      if (totalBytes > limits.contentBytes)
        throw new AppError(
          "SOURCE_TOTAL_SIZE",
          `Direct Source content exceeds the ${limits.contentBytes}-byte limit`,
          400,
        );
      prepared.push({ path, bytes });
    }
    prepared.sort((left, right) => left.path.localeCompare(right.path));
    assertTexSource(prepared.map((file) => file.path));
    const source = await this.validateAndStoreSource(identity.userId, prepared);
    return {
      ...summarizeSourceWithRetention(this.database, source, null),
      ...(source.legacy_origin_unknown === 1 && source.one_off_download === 0
        ? { downloadUnavailableReason: "legacy_origin" }
        : {}),
    };
  }

  async createInlineSource(
    userId: string,
    content: string,
    entrypoint: string,
    outputReservationBytes: number,
  ): Promise<SourceRow> {
    assertSourceWritable(this.database);
    const contentBytes = Buffer.byteLength(content, "utf8");
    if (contentBytes < 1 || contentBytes > INLINE_SOURCE_MAX_BYTES)
      throw new AppError(
        "INLINE_SOURCE_SIZE",
        "Inline source must be between 1 byte and 64 KiB",
        400,
      );
    const limits = directSourceLimits(this.resourceLimits);
    if (contentBytes > limits.fileBytes)
      throw new AppError(
        "SOURCE_FILE_SIZE",
        "Inline Source exceeds the configured file limit",
        400,
      );
    if (contentBytes > limits.contentBytes)
      throw new AppError(
        "SOURCE_TOTAL_SIZE",
        "Inline Source exceeds the configured content limit",
        400,
      );
    return this.validateAndStoreSource(
      userId,
      [{ path: entrypoint, bytes: Buffer.from(content, "utf8") }],
      outputReservationBytes,
    );
  }

  private async validateAndStoreSource(
    userId: string,
    files: readonly { path: string; bytes: Buffer }[],
    outputReservationBytes = 0,
  ): Promise<SourceRow> {
    const limits = this.sources.zipLimits();
    const archiveBytes = Math.min(
      limits.maxArchiveBytes,
      sourceZipSizeBound(files),
    );
    const inputBytes = files.reduce(
      (sum, file) => sum + file.bytes.byteLength,
      0,
    );
    const depth = Math.max(...files.map(({ path }) => path.split("/").length));
    return withZipIntake(
      this.storageRoot,
      userId,
      {
        ...this.sources.archivePublicationFootprint({
          ...limits,
          maxArchiveBytes: archiveBytes,
          maxExtractedBytes: Math.min(limits.maxExtractedBytes, inputBytes),
          maxFiles: Math.min(limits.maxFiles, files.length),
          maxEntries: Math.min(limits.maxEntries, files.length),
          maxDepth: Math.min(limits.maxDepth, depth),
        }),
        requestKey: `files:${sha256Hex(
          JSON.stringify(
            files.map(({ path, bytes }) => [path, sha256Hex(bytes)]),
          ),
        )}`,
      },
      async (workspace) => {
        const archivePath = join(workspace, "source.zip");
        await writeZipFiles(files, archivePath, {
          ...limits,
          maxArchiveBytes: archiveBytes,
        });
        const verified = await validateAndExtract(
          archivePath,
          join(workspace, "inspection"),
          limits,
          "",
        );
        return this.sources.storeReadySourceArchive(
          userId,
          archivePath,
          verified.paths,
          {
            oneOffDownload: true,
            allowUnknownLegacyOrigin: true,
            outputReservationBytes,
          },
        );
      },
    );
  }
}

export function summarizeSourceWithRetention(
  database: RendererDatabase,
  source: SourceRow,
  revisionOf: string | null,
): RemoteSourceSummary {
  return {
    ...summarizeSource(database, source, revisionOf),
    retention: retentionFor(database, { kind: "source", id: source.id }),
  };
}

// Older attachment handlers rebuild staged receipts with this export during
// rollback. Their strict output schema accepts only the original fields.
export function summarizeSource(
  database: RendererDatabase,
  source: SourceRow,
  revisionOf: string | null,
): RemoteSourceSummary {
  return {
    id: source.id,
    status: source.status,
    size: source.size,
    sha256: source.sha256,
    paths: database.sources.paths(source),
    createdAt: source.created_at,
    expiresAt: sourceRetentionDeadline(source),
    revisionOf,
  };
}

export function assertTexSource(paths: readonly string[]): void {
  if (!paths.some((path) => path.toLowerCase().endsWith(".tex")))
    throw new AppError(
      "TEX_ENTRYPOINT_MISSING",
      "Source must contain at least one .tex file",
      422,
    );
}
