import {
  lstat,
  mkdir,
  opendir,
  readFile,
  realpath,
  rename,
  rm,
  statfs,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  plannedPreviewSize,
  previewRelativePath,
  previewResolutionLimits,
} from "@latex-renderer/contracts";
import {
  lockdownGeneration,
  artifactStoragePath,
  previewResolutionOf,
  protectArtifactDownloadLeases,
  ARTIFACT_DOWNLOAD_LEASE_MS,
  type RendererDatabase,
  type PreviewRequest,
} from "@latex-renderer/database";
import { AppError, newId, nowIso } from "@latex-renderer/shared";
import {
  syncArtifactTree,
  syncPublishedAncestors,
} from "../../../deploy/scripts/durable-storage.mjs";
import type { WorkerConfig } from "./config.js";
import { tryPreviewRuntimeLock } from "../../../deploy/scripts/image-cleanup-policy.mjs";
import {
  inspectOutputTree,
  publishArtifacts,
  readArtifactSinglePass,
} from "./artifact-validator.js";
import {
  dockerStopVerified,
  rendererContainerName,
  RendererCleanupDeferred,
  RendererOutputUnavailable,
} from "./docker.js";
import { runRendererStage } from "./renderer-stage.js";
import {
  assertVariantPixels,
  isFinalVariantFailure,
  pngPixels,
  previewVariantArguments,
  previewVariantFailure,
  previewVariantProgram,
  previewVariantTimeoutMs,
} from "./preview-variant.js";
import { readBoundedText } from "./metadata.js";
import { previewRuntimeSelection } from "./preview-runtime-policy.js";

// Separate from the small generations used by PDF/SVG, but still an exact JS
// and SQLite integer. Sequence+attempt makes publication paths immutable.
function paths(config: WorkerConfig, request: PreviewRequest) {
  if (
    !/^job_[a-f0-9]{32}$/.test(request.job_id) ||
    !Number.isSafeInteger(request.sequence) ||
    request.sequence < 1 ||
    request.attempt < 1 ||
    request.attempt > 3
  )
    throw new Error("Invalid preview identity");
  const variant = request.resolution_mode !== null;
  const generation =
    2 ** (variant ? 41 : 40) + request.sequence * 4 + request.attempt;
  if (!Number.isSafeInteger(generation) || request.sequence >= 2 ** 37)
    throw new Error("Invalid preview generation");
  const root = resolve(config.storageRoot),
    job = join(root, "jobs", request.job_id);
  return {
    root,
    job,
    generation,
    work: join(job, "preview-attempts", String(generation)),
    output: join(job, "outputs", String(generation)),
  };
}

/** No symlink ancestor, nested mount or device crossing.
 * Only called after the daemon is proven stopped; never deletes a referenced
 * immutable generation. The application-owned parent cannot be written by TeX. */
async function cleanup(
  db: RendererDatabase,
  config: WorkerConfig,
  request: PreviewRequest,
  owns: () => boolean,
  onlyWork = false,
) {
  const p = paths(config, request);
  for (const target of onlyWork ? [p.work] : [p.work, p.output]) {
    if (
      target === p.output &&
      db.artifacts.referencedGenerations(request.job_id).includes(p.generation)
    )
      continue;
    let info;
    try {
      info = await lstat(target);
    } catch (error) {
      if (code(error) === "ENOENT") continue;
      throw error;
    }
    const device = (await lstat(p.root)).dev;
    if (
      !info.isDirectory() ||
      info.dev !== device ||
      (await realpath(p.root)) !== p.root ||
      (await realpath(target)) !== target
    )
      throw new Error("Unsafe preview cleanup path");
    if (process.platform === "linux") {
      const mounts = (await readFile("/proc/self/mountinfo", "utf8"))
        .split("\n")
        .map((line) => line.split(" ")[4])
        .filter((v): v is string => v !== undefined)
        .map((v) =>
          v.replace(/\\([0-7]{3})/g, (_, n: string) =>
            String.fromCharCode(parseInt(n, 8)),
          ),
        );
      if (mounts.some((m) => m === target || m.startsWith(target + "/")))
        throw new Error("Unexpected preview mount");
    }
    // Current output limits can be lower than those of the abandoned attempt.
    const pending = [target];
    while (pending.length) {
      const directory = pending.pop();
      if (!directory) break;
      for await (const entry of await opendir(directory)) {
        const child = join(directory, entry.name),
          childInfo = await lstat(child);
        if (childInfo.dev !== device)
          throw new Error("Unexpected preview device");
        if (childInfo.isDirectory()) pending.push(child);
      }
    }
    if (!owns()) throw new Error("Preview ownership lost during cleanup");
    await rm(target, { recursive: true, force: true });
  }
}

export async function recoverPreviewRequests(
  db: RendererDatabase,
  config: WorkerConfig,
): Promise<void> {
  for (const stale of db.previews.stale(nowIso())) {
    const recoveryOwner = config.workerId + ":preview-recovery",
      request = db.transaction(() =>
        db.previews.claimRecovery(stale, recoveryOwner, nowIso()),
      );
    if (!request) continue;
    const owns = () => db.previews.owns(request, recoveryOwner);
    try {
      await dockerStopVerified(
        rendererContainerName(
          request.job_id,
          request.attempt,
          request.page,
          request.resolution_mode === null ? undefined : request.sequence,
        ),
      );
      await cleanup(db, config, request, owns);
      db.transaction(() =>
        lockdownGeneration(db) !== request.lockdown_generation
          ? db.previews.requeue(request, recoveryOwner, nowIso())
          : db.previews.finish(
              request,
              recoveryOwner,
              nowIso(),
              "PREVIEW_INTERRUPTED",
            ),
      );
    } catch {
      // Retain the reservation and running state. Another attempt may not run
      // merely because the old lease expired or Docker cannot be contacted.
      config.diagnostic?.({
        event: "renderer_worker.preview_recovery_deferred",
        jobId: request.job_id,
        page: request.page,
      });
    }
  }
}

export async function processPreview(
  db: RendererDatabase,
  config: WorkerConfig,
  request: PreviewRequest,
): Promise<void> {
  const p = paths(config, request),
    resolution = previewResolutionOf(request),
    { maxFileBytes } = previewResolutionLimits,
    limit = Math.min(
      config.maxOutputBytes -
        (db.jobs.get(request.job_id)?.output_size ?? 0) -
        // Other sizes leave the last part of the Job budget to default pages.
        (resolution === undefined
          ? 0
          : Math.min(maxFileBytes, Math.floor(config.maxOutputBytes / 10))),
      maxFileBytes,
    ),
    policy = { retentionHours: config.artifactRetentionHours ?? 24 },
    owns = () => db.previews.owns(request, config.workerId);
  let transfer: ReturnType<typeof protectArtifactDownloadLeases> | undefined,
    lost = false,
    deferred = false,
    requeue = false;
  let failure: string | undefined;
  let reducedPixelLimit = false as boolean;
  try {
    const document = db.previews.document(request.job_id);
    if (!document)
      throw new AppError("ARTIFACT_NOT_FOUND", "PDF no longer available", 404);
    if (
      config.keepPreviewRuntimes === false &&
      document.runtime_image !== config.image
    ) {
      // The running row already protects this claim from future removals.
      // Cross the lock once to exclude an earlier removal still in progress.
      const guard = await tryPreviewRuntimeLock(config.databasePath, "preview");
      if (!guard) {
        requeue = true;
        await delay(250);
        return;
      }
      await guard.release();
    }
    const points = db.previews.pageSizes(document)?.[request.page - 1];
    const planned =
      points && resolution ? plannedPreviewSize(points, resolution) : undefined;
    const pdf = db.transaction(() => {
      const row = db.previews.verifiedPdf(request.job_id, policy);
      if (!row || !owns())
        throw new AppError(
          "ARTIFACT_NOT_FOUND",
          "PDF no longer available",
          404,
        );
      const job = db.jobs.get(request.job_id);
      if (
        !job ||
        limit < 1 ||
        (job.output_size ?? 0) + limit > config.maxOutputBytes ||
        !db.previews.reserve(
          request,
          config.workerId,
          limit,
          config.maxUserStorageBytes ?? 1024 ** 3,
        )
      )
        throw new AppError(
          "USER_STORAGE_QUOTA_EXCEEDED",
          "No preview storage budget",
          503,
        );
      const lease = newId("preview_download");
      db.artifacts.createLease({
        id: lease,
        jobId: request.job_id,
        artifactId: row.id,
        createdAt: nowIso(),
        expiresAt: new Date(
          Date.now() + ARTIFACT_DOWNLOAD_LEASE_MS,
        ).toISOString(),
      });
      return { row, lease };
    });
    transfer = protectArtifactDownloadLeases(db.artifacts, [pdf.lease], () => {
      lost = true;
    });
    const filesystem = await statfs(config.storageRoot);
    if (
      filesystem.bavail * filesystem.bsize <
      (config.minFreeStorageBytes ?? 5 * 1024 * 1024 * 1024) +
        3 * limit +
        1024 * 1024
    )
      throw new AppError(
        "INSUFFICIENT_STORAGE",
        "No preview working space",
        503,
      );
    const source = artifactStoragePath(config.storageRoot, pdf.row),
      info = await lstat(source);
    if (
      (await realpath(source)) !== source ||
      (await readArtifactSinglePass(source, "pdf", info)).sha256 !==
        pdf.row.sha256
    )
      throw new AppError("PDF_CHECKSUM_MISMATCH", "Stored PDF changed", 409);
    const input = join(p.work, "input"),
      staging = join(p.work, "staging"),
      candidate = join(p.work, "candidate");
    const lifecycle = {
      generation: request.lockdown_generation,
      owns: () =>
        owns() &&
        !lost &&
        Boolean(db.previews.verifiedPdf(request.job_id, policy)) &&
        Date.parse(
          db.previews.get(request.job_id, request.page, resolution)
            ?.lease_expires_at ?? "",
        ) > Date.now(),
    };
    const selection = await previewRuntimeSelection(
      config,
      document.runtime_image,
    );
    const job = {
      id: request.job_id,
      lease_generation: request.attempt,
      entrypoint: "main.tex",
    };
    const path = previewRelativePath(request.page, resolution);
    async function prepareConversion() {
      if (
        !lifecycle.owns() ||
        !db.previews.renew(request, config.workerId, nowIso())
      )
        throw new Error("Preview ownership lost");
      await mkdir(input, { recursive: true, mode: 0o770 });
      await mkdir(staging, { recursive: true, mode: 0o770 });
    }
    async function convert(image: string) {
      if (!lifecycle.owns()) throw new Error("Preview ownership lost");
      const limits =
        resolution && db.previews.checkVariant(resolution, planned);
      reducedPixelLimit =
        !!limits &&
        (limits.maxPixels < previewResolutionLimits.maxPixels ||
          limits.maxEdgePixels < previewResolutionLimits.maxEdgePixels);
      const result = await runRendererStage(
        db,
        { ...config, image, maxOutputBytes: limit },
        job,
        input,
        staging,
        {
          mode: "preview",
          page: request.page,
          pdfDirectory: dirname(source),
          ...(resolution && {
            variant: {
              sequence: request.sequence,
              script: previewVariantProgram,
              arguments: previewVariantArguments(
                request.page,
                resolution,
                limit,
                limits,
                planned,
              ),
            },
          }),
        },
        resolution === undefined ? 65_000 : previewVariantTimeoutMs,
        lifecycle,
      );
      if (!lifecycle.owns() || result.exitCode !== 0 || result.timedOut)
        throw resolution !== undefined && lifecycle.owns()
          ? previewVariantFailure(result)
          : new AppError(
              "PREVIEW_CONVERSION_FAILED",
              "Preview conversion failed",
              503,
            );
      await inspectOutputTree({ ...config, maxOutputBytes: limit }, staging);
      const file = join(staging, path);
      const pngInfo = await lstat(file);
      const validated = await readArtifactSinglePass(file, "preview", pngInfo);
      if (pngInfo.size > limit)
        throw new AppError("OUTPUT_LIMIT", "Preview exceeds limit");
      const pixels =
        resolution === undefined ? undefined : await pngPixels(file);
      if (resolution !== undefined && pixels !== undefined)
        assertVariantPixels(
          resolution,
          pixels,
          await readBoundedText(join(staging, "geometry"), 64, ""),
          planned,
        );
      return {
        path,
        type: "preview",
        size: pngInfo.size,
        sha256: validated.sha256,
        pixels,
      };
    }

    await prepareConversion();
    let artifact;
    try {
      artifact = await convert(selection.image);
    } catch (error) {
      if (
        lockdownGeneration(db) !== request.lockdown_generation ||
        !selection.usePinned ||
        !lifecycle.owns() ||
        (resolution !== undefined && isFinalVariantFailure(error)) ||
        error instanceof RendererCleanupDeferred ||
        ["ENOSPC", "EDQUOT"].includes(String(code(error)))
      )
        throw error;
      await cleanup(db, config, request, lifecycle.owns, true);
      await prepareConversion();
      artifact = await convert(selection.usePinned());
    }
    await publishArtifacts(staging, candidate, [artifact]);
    await syncArtifactTree(candidate, [artifact.path]);
    await mkdir(dirname(p.output), { recursive: true, mode: 0o770 });
    if (!lifecycle.owns()) throw new Error("Preview ownership lost");
    await rename(candidate, p.output);
    await syncPublishedAncestors(p.output, config.storageRoot);
    // Leave no unaccounted duplicate after the final transaction, even if the
    // process is killed immediately after committing its published pointer.
    await cleanup(db, config, request, lifecycle.owns, true);
    db.transaction(() => {
      if (resolution) db.previews.checkVariant(resolution, artifact.pixels);
      if (
        lockdownGeneration(db) !== request.lockdown_generation ||
        !lifecycle.owns() ||
        !db.previews.finish(request, config.workerId, nowIso())
      )
        throw new Error("Preview publication fence lost");
      db.artifacts.insert({
        id: newId("artifact"),
        job_id: request.job_id,
        type: "preview",
        relative_path: path,
        size: artifact.size,
        sha256: artifact.sha256,
        created_at: nowIso(),
        storage_generation: p.generation,
      });
      db.previews.charge(request.job_id, artifact.size);
      if (artifact.pixels)
        db.previews.recordVariantSize(request, artifact.pixels);
      db.audit({
        actorType: "system",
        actorId: config.workerId,
        action: "render.preview_generated",
        targetType: "job",
        targetId: request.job_id,
        result: "success",
        metadata: {
          page: request.page,
          size: artifact.size,
          ...(resolution && { resolution, pixels: artifact.pixels }),
        },
      });
    });
  } catch (error) {
    requeue =
      error instanceof RendererOutputUnavailable || code(error) === "LOCKDOWN";
    if (!requeue && error instanceof RendererCleanupDeferred) {
      deferred = true;
      throw error;
    }
    failure =
      error instanceof AppError
        ? error.code === "PREVIEW_PIXEL_LIMIT" &&
          (reducedPixelLimit || error.details?.previewLimits)
          ? "PREVIEW_CONFIG_PIXEL_LIMIT"
          : error.code
        : ["ENOSPC", "EDQUOT"].includes(String(code(error)))
          ? "INSUFFICIENT_STORAGE"
          : "PREVIEW_FAILED";
  } finally {
    if (!deferred) {
      // Success has released ownership, but only its work directory remains;
      // published files are protected by DB references. Failures retain their
      // fence until cleanup has actually completed.
      try {
        await cleanup(
          db,
          config,
          request,
          () =>
            owns() ||
            db.previews.get(request.job_id, request.page, resolution)
              ?.status === "succeeded",
        );
      } catch {
        deferred = true;
      }
      if (requeue && !deferred)
        db.previews.requeue(request, config.workerId, nowIso());
      else if (failure && !deferred)
        db.transaction(() => {
          if (lockdownGeneration(db) !== request.lockdown_generation)
            return db.previews.requeue(request, config.workerId, nowIso());
          if (db.previews.finish(request, config.workerId, nowIso(), failure))
            db.audit({
              actorType: "system",
              actorId: config.workerId,
              action: "render.preview_failed",
              targetType: "job",
              targetId: request.job_id,
              result: "failed",
              metadata: {
                page: request.page,
                errorCode: failure,
                ...(resolution && { resolution }),
              },
            });
        });
    }
    transfer?.();
  }
  if (deferred)
    throw new RendererCleanupDeferred("Preview cleanup could not be verified");
}

function code(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;
}
