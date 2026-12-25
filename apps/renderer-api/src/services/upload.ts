import { createHash } from "node:crypto";
import { createWriteStream, renameSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  AppError,
  DEFAULT_RESOURCE_LIMITS,
  newId,
  nowIso,
} from "@latex-renderer/shared";
import type { SourceTicketClaims, TicketClaims } from "@latex-renderer/ticket";
import {
  assertMinimumFreeStorage,
  assertSourceWritable,
  defaultSourceOrphanRetentionMinutes,
} from "@latex-renderer/database";
import {
  isZipLimitError,
  validateAndExtract,
  withZipIntake,
  zipExtractionFootprint,
} from "@latex-renderer/zip-validation";
import {
  syncFile,
  syncPublishedAncestors,
  syncRemovedAncestors,
} from "../../../../deploy/scripts/durable-storage.mjs";
import type { RendererApiDependencies } from "../types.js";

// A body transfer holds an intake slot. Slow uploads may continue while they
// make progress, up to the same total time as the HTTP listener allows.
const bodyProgressIntervalMs = 30_000;
const minBodyProgressBytes = 64 * 1024;
const maxBodyIntervals = 10;

export async function uploadSource(
  deps: RendererApiDependencies,
  request: Request,
  jobId: string,
  claims: TicketClaims,
): Promise<void> {
  const job = deps.database.jobs.get(jobId);
  if (job === undefined)
    throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
  if (job.source_id === null)
    return uploadLegacyJobSource(deps, request, jobId, claims);
  const source = deps.database.sources.get(job.source_id);
  if (source === undefined)
    throw new AppError("SOURCE_NOT_FOUND", "Source does not exist", 404);
  await uploadSharedSource(deps, request, source.id, claims, {
    jobId,
    nonceKind: "job",
  });
}

export async function uploadSourceContent(
  deps: RendererApiDependencies,
  request: Request,
  sourceId: string,
  claims: SourceTicketClaims,
): Promise<void> {
  await uploadSharedSource(deps, request, sourceId, claims, {
    nonceKind: "source",
  });
}

async function uploadSharedSource(
  deps: RendererApiDependencies,
  request: Request,
  sourceId: string,
  claims: TicketClaims | SourceTicketClaims,
  context: { nonceKind: "job"; jobId: string } | { nonceKind: "source" },
): Promise<void> {
  const sizeError = validateUploadRequest(deps, request, claims);
  assertSourceWritable(deps.database);
  const source = deps.database.sources.get(sourceId);
  if (source === undefined)
    throw new AppError("SOURCE_NOT_FOUND", "Source does not exist", 404);
  if (source.status === "ready" && source.sha256 === claims.sha256) {
    if (sizeError) throw sizeError;
    return;
  }
  if (source.status !== "reserved")
    throw new AppError(
      "SOURCE_NOT_UPLOADABLE",
      "Source is not awaiting upload",
      409,
    );
  if (
    isAbsolute(source.storage_key) ||
    source.storage_key.split("/").includes("..")
  )
    throw new AppError(
      "SOURCE_STORAGE_INVALID",
      "Source storage path is invalid",
      500,
    );
  const limits = {
    maxExtractedBytes:
      deps.maxExtractedBytes ?? DEFAULT_RESOURCE_LIMITS.maxExtractedBytes,
    maxFileBytes: deps.maxUploadBytes,
    maxEntries: deps.maxZipEntries ?? DEFAULT_RESOURCE_LIMITS.maxZipEntries,
    maxFiles: deps.maxFileCount ?? DEFAULT_RESOURCE_LIMITS.maxFileCount,
    maxDepth: 10,
    maxNameLength: 200,
  };
  const finalPath = join(deps.storageRoot, source.storage_key),
    directory = dirname(finalPath);
  await withZipIntake(
    deps.storageRoot,
    claims.user_id,
    sizeError
      ? { bytes: 0, inodes: 0 }
      : {
          ...zipExtractionFootprint(limits),
          requestKey: `source:${sourceId}`,
          destination: { directory, bytes: source.size, inodes: 1 },
        },
    async (workspace) => {
      const nonce = claims.nonce as string,
        claimOwner = newId("upload"),
        claimUntil = new Date(Date.now() + 120_000).toISOString();
      deps.database.transaction(() => {
        assertSourceWritable(deps.database);
        if (context.nonceKind === "source")
          deps.database.claimSourceNonce(
            nonce,
            sourceId,
            claimOwner,
            claimUntil,
          );
        else {
          deps.database.claimNonce(
            nonce,
            context.jobId,
            claimOwner,
            claimUntil,
          );
          deps.database.transitionJob(context.jobId, ["reserved"], "uploading");
        }
        deps.database.sources.transition(
          sourceId,
          ["reserved"],
          "uploading",
          nowIso(),
        );
      });
      const heartbeat = startUploadClaimHeartbeat(
        deps,
        context.nonceKind,
        nonce,
        claimOwner,
      );
      const temporaryPath = `${finalPath}.${claimOwner}.tmp`,
        inspectionPath = join(workspace, "inspection");
      try {
        if (sizeError) throw sizeError;
        await mkdir(directory, { recursive: true, mode: 0o770 });
        await writeVerifiedBody(
          deps,
          request,
          temporaryPath,
          source.size,
          source.sha256,
        );
        const inspection = await validateAndExtract(
          temporaryPath,
          inspectionPath,
          limits,
          "",
        );
        await syncFile(temporaryPath);
        // Serialize promotion with stale-claim cleanup before making the ZIP durable.
        deps.database.transaction(() => {
          heartbeat.assertOwned();
          assertSourceWritable(deps.database);
          renameSync(temporaryPath, finalPath);
        });
        await syncPublishedAncestors(finalPath, deps.storageRoot);
        const timestamp = nowIso(),
          orphanRetentionMinutes = deps.database.settings.value(
            "source_orphan_retention_minutes",
            defaultSourceOrphanRetentionMinutes,
          ),
          expiresAt = new Date(
            Date.now() + orphanRetentionMinutes * 60_000,
          ).toISOString();
        deps.database.transaction(() => {
          assertSourceWritable(deps.database);
          if (context.nonceKind === "source")
            deps.database.consumeSourceNonce(nonce, claimOwner);
          else deps.database.consumeNonce(nonce, claimOwner);
          deps.database.sources.transition(
            sourceId,
            ["uploading"],
            "ready",
            timestamp,
            {
              uploaded_at: timestamp,
              expires_at: expiresAt,
              paths_json: JSON.stringify(inspection.paths),
            },
          );
          if (context.nonceKind === "job")
            deps.database.transitionJob(
              context.jobId,
              ["uploading"],
              "queued",
              {
                queued_at: timestamp,
              },
            );
          deps.database.audit({
            actorType: "service_account",
            actorId: claims.service_account_id,
            action: "source.uploaded",
            targetType: "source",
            targetId: sourceId,
            result: "success",
            metadata: {
              size: source.size,
              sha256: source.sha256,
              files: inspection.files,
            },
          });
        });
      } catch (error) {
        const limitError = uploadLimitError(error);
        await removeStagedUpload(temporaryPath);
        // A timed-out writer must never remove an archive or reset state owned by
        // a recovery/retry writer. Retain the durable claim before touching shared
        // state; otherwise leave recovery to the scheduled cleanup process.
        if (heartbeat.tryRetain()) {
          await rm(finalPath, { force: true }).catch(() => {});
          let discardError = limitError;
          if (
            limitError &&
            source.storage_key === `sources/${sourceId}/source.zip`
          ) {
            try {
              await rm(directory, { recursive: true, force: true });
              await syncRemovedAncestors(directory, deps.storageRoot);
            } catch {
              // Keep the reservation for scheduled cleanup if removal was not durable.
              discardError = undefined;
            }
          }
          deps.database.transaction(() => {
            const timestamp = nowIso(),
              released =
                context.nonceKind === "source"
                  ? deps.database.releaseSourceNonce(
                      nonce,
                      claimOwner,
                      timestamp,
                    )
                  : deps.database.releaseNonce(nonce, claimOwner, timestamp);
            if (released !== 1) return;
            if (discardError) {
              if (context.nonceKind === "source") {
                deps.database.raw
                  .prepare("DELETE FROM source_upload_nonces WHERE source_id=?")
                  .run(sourceId);
                deps.database.sources.discardReservation(sourceId);
              } else {
                deps.database.sources.transition(
                  sourceId,
                  ["uploading"],
                  "deleted",
                  timestamp,
                  {
                    deletion_status: "deleted",
                    deleted_at: timestamp,
                  },
                );
                rejectJobUpload(
                  deps,
                  context.jobId,
                  discardError,
                  timestamp,
                  sourceId,
                );
              }
              return;
            }
            deps.database.raw
              .prepare(
                "UPDATE sources SET status='reserved',updated_at=? WHERE id=? AND status='uploading'",
              )
              .run(timestamp, sourceId);
            if (context.nonceKind === "job")
              deps.database.jobs.restoreReservedAfterUploadFailure(
                context.jobId,
                timestamp,
              );
          });
        }
        throw error;
      } finally {
        heartbeat.stop();
      }
    },
  );
}

async function uploadLegacyJobSource(
  deps: RendererApiDependencies,
  request: Request,
  jobId: string,
  claims: TicketClaims,
): Promise<void> {
  const sizeError = validateUploadRequest(deps, request, claims);
  assertSourceWritable(deps.database);
  const current = deps.database.jobs.getUploadState(jobId),
    finalPath = join(deps.storageRoot, "jobs", jobId, "input", "source.zip");
  if (current?.status === "queued" && current.source_sha256 === claims.sha256) {
    if (sizeError) throw sizeError;
    return;
  }
  if (current?.status !== "reserved")
    throw new AppError("JOB_NOT_UPLOADABLE", "Job is not awaiting upload", 409);
  await withZipIntake(
    deps.storageRoot,
    claims.user_id,
    {
      bytes: 0,
      inodes: 0,
      requestKey: `job:${jobId}`,
      ...(!sizeError && {
        destination: {
          directory: dirname(finalPath),
          bytes: claims.size as number,
          inodes: 1,
        },
      }),
    },
    async () => {
      const claimOwner = newId("upload");
      deps.database.transaction(() => {
        assertSourceWritable(deps.database);
        deps.database.claimNonce(
          claims.nonce as string,
          jobId,
          claimOwner,
          new Date(Date.now() + 120_000).toISOString(),
        );
        deps.database.transitionJob(jobId, ["reserved"], "uploading");
      });
      const heartbeat = startUploadClaimHeartbeat(
        deps,
        "job",
        claims.nonce as string,
        claimOwner,
      );
      const temporaryPath = `${finalPath}.${claimOwner}.tmp`;
      try {
        if (sizeError) throw sizeError;
        await mkdir(dirname(finalPath), {
          recursive: true,
          mode: 0o770,
        });
        await writeVerifiedBody(
          deps,
          request,
          temporaryPath,
          claims.size as number,
          claims.sha256 as string,
        );
        await syncFile(temporaryPath);
        deps.database.transaction(() => {
          heartbeat.assertOwned();
          assertSourceWritable(deps.database);
          renameSync(temporaryPath, finalPath);
        });
        await syncPublishedAncestors(finalPath, deps.storageRoot);
        deps.database.transaction(() => {
          assertSourceWritable(deps.database);
          deps.database.consumeNonce(claims.nonce as string, claimOwner);
          deps.database.transitionJob(jobId, ["uploading"], "queued", {
            queued_at: nowIso(),
          });
        });
      } catch (error) {
        const limitError = uploadLimitError(error);
        await removeStagedUpload(temporaryPath);
        if (heartbeat.tryRetain()) {
          await rm(finalPath, { force: true }).catch(() => {});
          deps.database.transaction(() => {
            const timestamp = nowIso();
            if (
              deps.database.releaseNonce(
                claims.nonce as string,
                claimOwner,
                timestamp,
              ) === 1
            ) {
              if (limitError)
                rejectJobUpload(deps, jobId, limitError, timestamp, null);
              else
                deps.database.jobs.restoreReservedAfterUploadFailure(
                  jobId,
                  timestamp,
                );
            }
          });
        }
        throw error;
      } finally {
        heartbeat.stop();
      }
    },
  );
}

async function removeStagedUpload(path: string): Promise<void> {
  try {
    await rm(path, { force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
  }
}

function uploadLimitError(error: unknown): AppError | undefined {
  return isZipLimitError(error) ||
    (error instanceof AppError && error.code === "UPLOAD_TOO_LARGE")
    ? error
    : undefined;
}

function rejectJobUpload(
  deps: RendererApiDependencies,
  jobId: string,
  error: AppError,
  timestamp: string,
  sourceId: string | null,
): void {
  if (deps.database.jobs.getUploadState(jobId)?.status === "uploading")
    deps.database.transitionJob(jobId, ["uploading"], "rejected", {
      completed_at: timestamp,
      error_code: error.code,
      error_message: error.message,
      ...(sourceId === null ? { source_size: 0 } : {}),
    });
}

function startUploadClaimHeartbeat(
  deps: RendererApiDependencies,
  kind: "job" | "source",
  nonce: string,
  owner: string,
): { assertOwned(): void; tryRetain(): boolean; stop(): void } {
  let lost = false;
  const extend = (): boolean => {
      if (lost) return false;
      const timestamp = nowIso(),
        claimUntil = new Date(Date.now() + 120_000).toISOString();
      try {
        const changed =
          kind === "source"
            ? deps.database.extendSourceNonceClaim(
                nonce,
                owner,
                timestamp,
                claimUntil,
              )
            : deps.database.extendNonceClaim(
                nonce,
                owner,
                timestamp,
                claimUntil,
              );
        if (changed !== 1) lost = true;
      } catch {
        lost = true;
      }
      return !lost;
    },
    timer = setInterval(extend, 30_000);
  timer.unref();
  return {
    assertOwned() {
      if (!extend())
        throw new AppError(
          "UPLOAD_CLAIM_LOST",
          "Upload ownership was lost and the upload must be retried",
          409,
        );
    },
    tryRetain() {
      return extend();
    },
    stop() {
      clearInterval(timer);
    },
  };
}

function validateUploadRequest(
  deps: RendererApiDependencies,
  request: Request,
  claims: TicketClaims | SourceTicketClaims,
): AppError | undefined {
  if (
    typeof claims.size !== "number" ||
    typeof claims.sha256 !== "string" ||
    typeof claims.nonce !== "string"
  )
    throw new AppError(
      "UPLOAD_CLAIMS_INVALID",
      "Upload ticket claims are incomplete",
      401,
    );
  if (claims.size > deps.maxUploadBytes)
    return new AppError(
      "UPLOAD_TOO_LARGE",
      "Upload exceeds configured limit",
      413,
    );
  const declaredLength = request.headers.get("Content-Length");
  // A missing header (for example a chunked body) needs a different client
  // fix than a wrong byte count, so report each case with its own code.
  if (declaredLength === null)
    throw new AppError("LENGTH_REQUIRED", "Content-Length is required", 411);
  if (!/^(?:0|[1-9][0-9]{0,9})$/.test(declaredLength))
    throw new AppError(
      "INVALID_CONTENT_LENGTH",
      "Content-Length is invalid",
      400,
    );
  if (Number(declaredLength) !== claims.size)
    throw new AppError(
      "CONTENT_LENGTH_MISMATCH",
      "Content-Length does not match ticket",
      400,
    );
  if (
    request.headers.get("Content-Type")?.split(";", 1)[0] !== "application/zip"
  )
    throw new AppError(
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/zip",
      415,
    );
  return undefined;
}

async function writeVerifiedBody(
  deps: RendererApiDependencies,
  request: Request,
  path: string,
  claimedSize: number,
  claimedHash: string,
): Promise<void> {
  assertMinimumFreeStorage(
    deps.storageRoot,
    deps.minFreeStorageBytes,
    deps.readFreeStorageBytes,
  );
  if (request.body === null)
    throw new AppError("UPLOAD_BODY_REQUIRED", "ZIP body is required", 400);
  let received = 0;
  const digest = createHash("sha256"),
    meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > claimedSize || received > deps.maxUploadBytes)
          callback(
            new AppError("UPLOAD_TOO_LARGE", "Upload exceeds ticket size", 413),
          );
        else {
          digest.update(chunk);
          callback(null, chunk);
        }
      },
    });
  // A small file need not reach the usual rate, only finish in the total time.
  const minProgress = Math.min(
    minBodyProgressBytes,
    Math.ceil(claimedSize / maxBodyIntervals),
  );
  let checked = 0,
    intervals = 0;
  const progress = setInterval(() => {
    intervals += 1;
    if (
      received - checked < minProgress ||
      intervals >= maxBodyIntervals
    )
      meter.destroy(
        new AppError(
          "UPLOAD_TIMEOUT",
          "Upload did not finish in time. Retry the upload.",
          408,
          { retryable: true },
        ),
      );
    checked = received;
  }, bodyProgressIntervalMs);
  try {
    await pipeline(
      Readable.fromWeb(
        request.body as unknown as Parameters<typeof Readable.fromWeb>[0],
      ),
      meter,
      createWriteStream(path, { flags: "wx", mode: 0o660 }),
      { signal: request.signal },
    );
  } finally {
    clearInterval(progress);
  }
  if (received !== claimedSize || digest.digest("hex") !== claimedHash)
    throw new AppError(
      "UPLOAD_INTEGRITY_FAILED",
      "Upload size or SHA-256 mismatch",
      422,
    );
}
