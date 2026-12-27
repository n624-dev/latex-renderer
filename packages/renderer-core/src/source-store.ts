import { constants } from "node:fs";
import { copyFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  assertSourceWritable,
  assertSourceArchivePresent,
  sourceStoragePath,
  sourceOrphanRetentionMinutes,
  assertUserStorageQuota,
  type RendererDatabase,
  type SourceRow,
} from "@latex-renderer/database";
import {
  AppError,
  newId,
  nowIso,
  sha256Hex,
  type ResourceLimits,
} from "@latex-renderer/shared";
import { zipIntakeFootprint } from "@latex-renderer/zip-validation";
import {
  syncFile,
  syncPublishedAncestors,
  syncRemovedAncestors,
} from "../../../deploy/scripts/durable-storage.mjs";
import { sha256File, type SourceZipLimits } from "./source-archive.js";

export const SOURCE_UPLOAD_MS = 10 * 60_000;

interface SourcePublicationOptions {
  oneOffDownload: boolean;
  allowUnknownLegacyOrigin?: boolean;
  outputReservationBytes?: number;
  onReady?: (sourceId: string) => void;
}

export class RendererSourceStore {
  constructor(
    private readonly database: RendererDatabase,
    readonly storageRoot: string,
    readonly resourceLimits: Readonly<ResourceLimits>,
    private readonly maxUserStorageBytes: number,
  ) {}

  async storeReadySource(
    userId: string,
    archive: Buffer,
    paths: readonly string[],
    {
      oneOffDownload,
      allowUnknownLegacyOrigin = false,
      outputReservationBytes = 0,
      onReady,
    }: SourcePublicationOptions,
  ): Promise<SourceRow> {
    assertSourceWritable(this.database);
    const sha256 = sha256Hex(archive),
      sourceId = newId("source"),
      storageKey = `sources/${sourceId}/source.zip`,
      path = join(this.storageRoot, storageKey),
      timestamp = nowIso(),
      expiresAt = this.sourceRetentionExpiresAt(),
      stagingExpiresAt = new Date(Date.now() + SOURCE_UPLOAD_MS).toISOString();
    const existing = this.database.transaction(() => {
      assertSourceWritable(this.database);
      const match = this.database.sources.findReady(
        userId,
        sha256,
        archive.byteLength,
        nowIso(),
        { oneOffDownload, allowUnknownLegacyOrigin },
      );
      const legacyMatch = oneOffDownload && match?.one_off_download === 0;
      if (match !== undefined && !legacyMatch) {
        assertSourceArchivePresent(this.storageRoot, match);
        onReady?.(match.id);
        return match;
      }
      const fallback = this.reuseLegacySourceIfNeeded(
        userId,
        archive.byteLength,
        match,
        outputReservationBytes,
      );
      if (fallback !== undefined) {
        onReady?.(fallback.id);
        return fallback;
      }
      this.database.sources.insertReserved({
        id: sourceId,
        ownerUserId: userId,
        size: archive.byteLength,
        sha256,
        storageKey,
        timestamp,
        expiresAt: stagingExpiresAt,
        oneOffDownload,
      });
      return undefined;
    });
    if (existing !== undefined) return existing;
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o770 });
      await writeFile(path, archive, {
        flag: "wx",
        mode: 0o660,
        flush: true,
      });
      await syncPublishedAncestors(path, this.storageRoot);
      this.database.transaction(() => {
        assertSourceWritable(this.database);
        this.database.sources.transitionBeforeExpiry(
          sourceId,
          ["reserved"],
          "ready",
          nowIso(),
          {
            uploaded_at: nowIso(),
            expires_at: expiresAt,
            paths_json: JSON.stringify(paths),
          },
        );
        onReady?.(sourceId);
      });
    } catch (error) {
      await this.discardUnpublished(sourceId, path);
      throw error;
    }
    const source = this.database.sources.get(sourceId);
    if (source === undefined)
      throw new AppError("SOURCE_CREATE_FAILED", "Source creation failed");
    return source;
  }

  /** Promote an archive that was streamed to local storage. */
  async storeReadySourceArchive(
    userId: string,
    archive: string,
    paths: readonly string[],
    {
      oneOffDownload,
      allowUnknownLegacyOrigin = false,
      outputReservationBytes = 0,
      onReady,
      expectedSha256,
    }: SourcePublicationOptions & { expectedSha256?: string },
  ): Promise<SourceRow> {
    assertSourceWritable(this.database);
    const metadata = await stat(archive);
    if (
      !metadata.isFile() ||
      !Number.isSafeInteger(metadata.size) ||
      metadata.size < 1 ||
      metadata.size > this.resourceLimits.maxUploadBytes
    )
      throw new AppError(
        "SOURCE_ARCHIVE_SIZE",
        "Source archive size is invalid",
        422,
      );
    const sha256 = await sha256File(archive),
      verified = await stat(archive);
    if (!verified.isFile() || verified.size !== metadata.size)
      throw new AppError(
        "SOURCE_FILE_CHANGED",
        "Source changed while its revision was being archived",
        409,
      );
    if (expectedSha256 !== undefined && sha256 !== expectedSha256)
      throw new AppError(
        "SOURCE_FILE_CHANGED",
        "Source archive does not match the expected SHA-256",
        409,
      );
    const findMatch = () =>
      this.database.sources.findReady(userId, sha256, metadata.size, nowIso(), {
        oneOffDownload,
        allowUnknownLegacyOrigin,
      });
    const canReuseLegacySource = oneOffDownload && allowUnknownLegacyOrigin;
    const existing = canReuseLegacySource ? undefined : findMatch();
    if (existing !== undefined) {
      assertSourceArchivePresent(this.storageRoot, existing);
      if (onReady !== undefined)
        this.database.transaction(() => onReady(existing.id));
      return existing;
    }
    const sourceId = newId("source"),
      storageKey = `sources/${sourceId}/source.zip`,
      path = join(this.storageRoot, storageKey),
      timestamp = nowIso(),
      expiresAt = this.sourceRetentionExpiresAt(),
      stagingExpiresAt = new Date(Date.now() + SOURCE_UPLOAD_MS).toISOString();
    const reused = this.database.transaction(() => {
      if (canReuseLegacySource) assertSourceWritable(this.database);
      const match = canReuseLegacySource ? findMatch() : undefined;
      if (match?.one_off_download === 1) {
        assertSourceArchivePresent(this.storageRoot, match);
        onReady?.(match.id);
        return match;
      }
      const fallback = this.reuseLegacySourceIfNeeded(
        userId,
        metadata.size,
        match,
        outputReservationBytes,
      );
      if (fallback !== undefined) {
        onReady?.(fallback.id);
        return fallback;
      }
      assertSourceWritable(this.database);
      this.database.sources.insertReserved({
        id: sourceId,
        ownerUserId: userId,
        size: metadata.size,
        sha256,
        storageKey,
        timestamp,
        expiresAt: stagingExpiresAt,
        oneOffDownload,
      });
      return undefined;
    });
    if (reused !== undefined) return reused;
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o770 });
      await syncFile(archive);
      try {
        await rename(archive, path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
        const staged = `${path}.tmp`;
        await copyFile(archive, staged, constants.COPYFILE_EXCL);
        await syncFile(staged);
        await rename(staged, path);
      }
      await syncPublishedAncestors(path, this.storageRoot);
      this.database.transaction(() => {
        assertSourceWritable(this.database);
        this.database.sources.transitionBeforeExpiry(
          sourceId,
          ["reserved"],
          "ready",
          nowIso(),
          {
            uploaded_at: nowIso(),
            expires_at: expiresAt,
            paths_json: JSON.stringify(paths),
          },
        );
        onReady?.(sourceId);
      });
    } catch (error) {
      await this.discardUnpublished(sourceId, path);
      throw error;
    }
    const source = this.database.sources.get(sourceId);
    if (source === undefined)
      throw new AppError("SOURCE_CREATE_FAILED", "Source creation failed");
    return source;
  }

  /** Remove a reserved Source which was not published, files before the row. */
  async discardUnpublished(sourceId: string, archive: string): Promise<void> {
    // A failed return from the publishing transaction can follow COMMIT.
    // Only this writer's private reservation is safe to remove.
    if (this.database.sources.get(sourceId)?.status !== "reserved") return;
    const directory = dirname(archive);
    try {
      await rm(directory, { recursive: true, force: true });
      await syncRemovedAncestors(directory, this.storageRoot);
    } catch {
      // Leave a row for scheduled cleanup if removal was not durable.
      if (this.database.sources.get(sourceId)?.status !== "reserved") return;
      const now = nowIso();
      this.database.sources.transition(sourceId, ["reserved"], "expired", now, {
        expires_at: now,
      });
      return;
    }
    this.database.cleanupTransaction(() => {
      this.database.sources.discardReservation(sourceId);
    });
  }

  private reuseLegacySourceIfNeeded(
    userId: string,
    size: number,
    legacySource: SourceRow | undefined,
    outputReservationBytes: number,
  ): SourceRow | undefined {
    try {
      // Leave room for inline render output when deciding whether to copy a legacy Source.
      this.assertStorageQuota(
        userId,
        size + (legacySource === undefined ? 0 : outputReservationBytes),
      );
      return undefined;
    } catch (error) {
      if (
        legacySource === undefined ||
        !(error instanceof AppError) ||
        error.code !== "USER_STORAGE_QUOTA"
      )
        throw error;
      assertSourceArchivePresent(this.storageRoot, legacySource);
      return legacySource;
    }
  }

  assertStorageQuota(userId: string, bytes: number): void {
    assertUserStorageQuota(
      this.database,
      userId,
      this.maxUserStorageBytes,
      bytes,
    );
  }

  zipLimits(): SourceZipLimits {
    return {
      maxArchiveBytes: this.resourceLimits.maxUploadBytes,
      maxExtractedBytes: this.resourceLimits.maxExtractedBytes,
      maxFileBytes: this.resourceLimits.maxUploadBytes,
      maxEntries: this.resourceLimits.maxZipEntries,
      maxFiles: this.resourceLimits.maxFileCount,
      maxDepth: 10,
      maxNameLength: 200,
    };
  }

  archivePublicationFootprint(limits: SourceZipLimits) {
    return {
      ...zipIntakeFootprint(limits, limits.maxArchiveBytes),
      // A cross-mount rename requires both the validated archive and its copy.
      destination: {
        directory: join(this.storageRoot, "sources"),
        bytes: limits.maxArchiveBytes,
        inodes: 2, // The Source directory and a staged archive.
      },
    };
  }

  assertOwnedSource(userId: string, sourceId: string): SourceRow {
    const source = this.database.sources.getOwned(sourceId, userId);
    if (source === undefined)
      throw new AppError("SOURCE_NOT_FOUND", "Source does not exist", 404);
    return source;
  }

  resolveOwnedSource(userId: string, sourceId: string): SourceRow {
    const source = this.assertOwnedSource(userId, sourceId);
    if (
      this.database.sources.getOwnedReady(source.id, userId, nowIso()) ===
      undefined
    )
      throw new AppError("SOURCE_NOT_READY", "Source is not ready", 409);
    return source;
  }

  sourcePath(source: SourceRow): string {
    return sourceStoragePath(this.storageRoot, source.storage_key);
  }

  sourceRetentionExpiresAt(): string {
    const minutes = this.database.settings.value(
      "source_orphan_retention_minutes",
      sourceOrphanRetentionMinutes(),
    );
    return new Date(Date.now() + minutes * 60_000).toISOString();
  }
}
