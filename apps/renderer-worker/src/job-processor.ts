import {
  assertRenderActive,
  renderInterrupted,
  returnInterruptedJob,
} from "./queue.js";
import { renderFonts } from "./render-fonts.js";
import console from "node:console";
import { chmod, copyFile, lstat, mkdir, rename, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  DRAFT_WORK_CACHE_VERSION,
  type RendererDatabase,
  type WorkerJobRow,
} from "@latex-renderer/database";
import { newId, nowIso } from "@latex-renderer/shared";
import {
  syncArtifactTree,
  syncDirectory,
  syncPublishedAncestors,
} from "../../../deploy/scripts/durable-storage.mjs";
import { prepareSourceInput } from "./source-tree-cache.js";
import {
  inspectOutputTree,
  inspectLiveScopedOutput,
  publishArtifacts,
  readArtifactSinglePass,
  validateArtifacts,
} from "./artifact-validator.js";
import type { WorkerConfig } from "./config.js";
import {
  assertRendererOutput,
  dockerStop,
  dockerStopVerified,
  observeRendererStderr,
  RendererCleanupDeferred,
  rendererContainerLimits,
  spawnRenderer,
} from "./docker.js";
import { generateMetadata, observeRendererTelemetry } from "./metadata.js";
import { containerOomKills } from "./metrics.js";
import {
  assertSourceDirectoriesFitOutput,
  listSourceDirectories,
} from "./renderer-output.js";
import { classifyRenderResult, documentFailure } from "./render-result.js";
import { resolveRenderDate } from "./render-date.js";
import { processStagedJob } from "./staged-job-processor.js";
import { previewMetadata } from "./preview-metadata.js";
import { warnIfRunningAffectedImage } from "./preview-runtime-policy.js";
import { rendererRuntimeDigest } from "./config.js";
import {
  identifyDraftWorkCache,
  loadDraftWorkCache,
  storeDraftWorkCache,
} from "./draft-work-cache.js";

export async function processJob(
  database: RendererDatabase,
  config: WorkerConfig,
  job: WorkerJobRow,
): Promise<void> {
  try {
    assertRenderActive(database, job.id);
    await runAttempt(database, config, job);
  } catch (error) {
    if (
      error instanceof RendererCleanupDeferred ||
      !returnInterruptedJob(database, config.workerId, job)
    )
      throw error;
  }
}

async function runAttempt(
  database: RendererDatabase,
  config: WorkerConfig,
  job: WorkerJobRow,
): Promise<void> {
  const subject = database.worker.subjectState(job.id);
  if (
    subject === undefined ||
    subject.user_status !== "active" ||
    subject.sa_status !== "active" ||
    subject.revoked_at !== null ||
    (subject.expires_at !== null && subject.expires_at <= nowIso())
  ) {
    database.transaction(() => {
      assertRenderActive(database, job.id);
      const timestamp = nowIso();
      if (
        database.worker.transitionOwned(
          job.id,
          config.workerId,
          job.lease_generation,
          ["validating"],
          "rejected",
          timestamp,
          {
            render_status: "rejected",
            completed_at: timestamp,
            error_code: "ACCOUNT_INACTIVE",
            error_message: "Job owner, service account, or API key is inactive",
            lease_owner: null,
            lease_expires_at: null,
          },
        ) !== 1
      )
        return;
      database.audit({
        actorType: "system",
        actorId: config.workerId,
        action: "render.failed",
        targetType: "job",
        targetId: job.id,
        result: "rejected",
        metadata: { code: "ACCOUNT_INACTIVE" },
      });
    });
    return;
  }
  await warnIfRunningAffectedImage(config);
  if (renderOutputs(job.outputs_json).includes("svg"))
    return processStagedJob(database, config, job);
  const lease = { lost: false };
  const leaseIsLost = (): boolean => lease.lost;
  const renewLease = () => {
      if (
        database.worker.heartbeat(
          job.id,
          config.workerId,
          job.lease_generation,
          nowIso(),
          new Date(Date.now() + 30_000).toISOString(),
        ) !== 1
      )
        lease.lost = true;
    },
    leaseHeartbeat = setInterval(renewLease, 10_000);
  leaseHeartbeat.unref();
  const root = join(config.storageRoot, "jobs", job.id),
    source =
      job.source_storage_key === null
        ? join(root, "input", "source.zip")
        : join(config.storageRoot, job.source_storage_key),
    attempt = join(root, "attempts", String(job.lease_generation)),
    work = join(attempt, "work"),
    extracted = join(work, "input"),
    staging = join(attempt, "staging"),
    candidateOutput = join(attempt, "output"),
    output = join(root, "outputs", String(job.lease_generation));
  let published = false,
    committed = false,
    workCacheStored = false;
  const attemptState = { removed: false };
  let rendererInput = extracted,
    releaseInput = () => {};
  const needsOutputCleanup = (): boolean => published && !committed;
  const needsWorkCacheRelease = (): boolean =>
    workCacheStored && (!published || !committed);
  const rendererState: {
    spawned?: ReturnType<typeof spawnRenderer>;
    closed: boolean;
    uncertain: boolean;
    timedOut: boolean;
  } = { closed: false, uncertain: false, timedOut: false };
  const rendererClosed = () => rendererState.closed;
  let processingFailed = false,
    processingError: unknown;
  try {
    await (async () => {
      const outputs = renderOutputs(job.outputs_json);
      const prepareBegan = performance.now();
      await rm(attempt, { recursive: true, force: true });
      await mkdir(work, { recursive: true, mode: 0o770 });
      await chmod(work, 0o770);
      await mkdir(staging, { recursive: true, mode: 0o770 });
      await chmod(staging, 0o770);
      const prepared = await prepareSourceInput(
        database,
        config,
        job,
        source,
        extracted,
      );
      rendererInput = prepared.input;
      releaseInput = prepared.release;
      // The renderer mirrors the Source directories beneath its output root.
      // List them from the validated tree so output accounting can tell them
      // apart from directories the build creates.
      const renderConfig: WorkerConfig = {
        ...config,
        ...(job.hasFonts
          ? {
              renderFonts: await renderFonts(
                database,
                config.storageRoot,
                job.id,
              ),
            }
          : {}),
        outputSourceDirectories: await listSourceDirectories(rendererInput),
      };
      assertSourceDirectoriesFitOutput(
        renderConfig,
        job.entrypoint,
        job.engine,
      );
      assertRenderActive(database, job.id);
      const startedAt = nowIso();
      const sourcePrepareMs = Math.round(performance.now() - prepareBegan);
      if (
        leaseIsLost() ||
        database.worker.transitionOwned(
          job.id,
          config.workerId,
          job.lease_generation,
          ["validating"],
          "running",
          startedAt,
          {
            started_at: startedAt,
            runtime_digest: rendererRuntimeDigest(config.image),
          },
        ) !== 1
      )
        return;
      const deferFirstPreview = database.drafts.isPreviewJob(job.id);
      const workCache = deferFirstPreview
        ? await identifyDraftWorkCache(database, config, job, rendererInput)
        : undefined;
      const seed =
        workCache && (await loadDraftWorkCache(database, config, workCache));
      const warm = seed === "loaded";
      const date = resolveRenderDate(database, job);
      const appliedReproducibility = date?.appliedReproducibility;
      assertRenderActive(database, job.id);
      const spawned = spawnRenderer(
        appliedReproducibility
          ? {
              ...renderConfig,
              reproducibilityEpoch: appliedReproducibility.epochSeconds,
            }
          : renderConfig,
        job.id,
        job.lease_generation,
        rendererInput,
        staging,
        job.entrypoint,
        outputs,
        deferFirstPreview
          ? {
              mode: "pdf",
              deferFirstPreview: true,
              ...(warm ? { reuseInputChecks: true } : {}),
            }
          : undefined,
        job.engine,
      );
      rendererState.spawned = spawned;
      const readTelemetry = observeRendererTelemetry(
        spawned.telemetry ?? spawned.process.stdout,
        {
          runtimeDigest: rendererRuntimeDigest(config.image),
          sourceTreeReused: prepared.hit,
          datePolicyVersion: date?.datePolicyVersion ?? null,
        },
      );
      observeRendererStderr(spawned.process, job.id, "pdf", rendererState);
      let monitoring = false,
        monitorFailure: unknown,
        monitorRun: Promise<void> | undefined;
      const renderBegan = performance.now();
      const supersedeAfter = config.draftPreviewSupersedeAfterMs ?? 0;
      const monitor = setInterval(() => {
        if (monitoring) return;
        monitoring = true;
        monitorRun = (async () => {
          if (renderInterrupted(database, job.id)) {
            await dockerStop(spawned.containerName).catch(() => undefined);
            if (!rendererClosed()) spawned.process.kill("SIGKILL");
            return;
          }
          if (
            deferFirstPreview &&
            supersedeAfter > 0 &&
            performance.now() - renderBegan >= supersedeAfter
          )
            database.drafts.requestOutdatedPreviewStop(
              job.id,
              config.workerId,
              job.lease_generation,
              nowIso(),
            );
          if (!rendererClosed() && spawned.process.exitCode !== 0)
            spawned.verifyOutput?.();
          if (config.outputMonitored)
            await inspectOutputTree(renderConfig, staging);
          if (spawned.monitoredDirectory)
            await inspectLiveScopedOutput(
              renderConfig,
              spawned.monitoredDirectory,
              () =>
                spawned.process.exitCode !== null ||
                spawned.process.signalCode !== null,
            );
          await monitorJob(database, config, job, spawned.containerName);
        })()
          .catch(async (error: unknown) => {
            monitorFailure ??= error;
            console.error(
              JSON.stringify({
                event: "renderer_worker.monitor_failed",
                jobId: job.id,
                ...(error instanceof RendererCleanupDeferred
                  ? error.details
                  : { message: "Renderer monitor failed" }),
              }),
            );
            await dockerStop(spawned.containerName).catch(() => undefined);
            if (!rendererClosed()) spawned.process.kill("SIGKILL");
          })
          .finally(() => {
            monitoring = false;
          });
      }, 1000);
      const timeout = setTimeout(() => {
        rendererState.timedOut = true;
        rendererState.uncertain = true;
        // Docker's daemon may be unavailable. Bound the stop commands and then
        // terminate the CLI too; never await a disconnected CLI indefinitely.
        void dockerStop(spawned.containerName)
          .catch(() => undefined)
          .finally(() => {
            if (!rendererClosed()) spawned.process.kill("SIGKILL");
          });
      }, config.jobTimeoutMs);
      timeout.unref();
      const exited = new Promise<number>((resolve, reject) => {
        spawned.process.once("error", reject);
        spawned.process.once("close", (code, signal) => {
          rendererState.closed = true;
          if (signal !== null || code !== 0) rendererState.uncertain = true;
          resolve(code ?? 125);
        });
      }).finally(() => {
        clearInterval(monitor);
      });
      let exitCode: number, rendererOutput: boolean | Error | undefined;
      try {
        exitCode = await exited;
      } finally {
        rendererOutput = await spawned.output;
        clearTimeout(timeout);
      }
      await monitorRun;
      const oomKills = containerOomKills(
        spawned.observation?.(),
        readTelemetry(),
      );
      if (oomKills !== undefined) config.observeContainerOomKills?.(oomKills);
      // A failed Docker CLI is not proof that its daemon container stopped.
      // Do this before cancel/finalization can release the durable Job lease.
      if (rendererState.uncertain || spawned.releaseOutput) {
        try {
          await dockerStopVerified(
            spawned.containerName,
            !rendererState.uncertain,
          );
          rendererState.uncertain = false;
          await spawned.releaseOutput?.();
        } catch (error) {
          throw new RendererCleanupDeferred(
            "Renderer container cleanup could not be verified",
            { cause: error },
            { stage: "pdf", exitCode, timedOut: rendererState.timedOut },
          );
        }
      }
      const runtime = database.worker.runtimeState(job.id);
      if (runtime === undefined)
        throw new Error("Renderer job disappeared during processing");
      if (
        leaseIsLost() ||
        runtime.lease_owner !== config.workerId ||
        runtime.lease_generation !== job.lease_generation
      )
        return;
      assertRenderActive(database, job.id);
      if (monitorFailure !== undefined)
        throw monitorFailure instanceof Error
          ? monitorFailure
          : new Error("Renderer output monitoring failed");
      if (
        runtime.cancel_requested_at !== null ||
        runtime.status === "canceled"
      ) {
        // Keep the Draft lease until the attempt is gone. The cleanup below
        // finalizes cancellation, including after a deferred cleanup retry.
        if (deferFirstPreview) return;
        database.worker.markCanceled(
          job.id,
          config.workerId,
          job.lease_generation,
          nowIso(),
        );
        return;
      }
      if (!rendererState.timedOut)
        assertRendererOutput(rendererOutput, exitCode, config);
      const result = classifyRenderResult(exitCode, rendererState.timedOut);
      const validationBegan = performance.now();
      const compileMs = Math.round(validationBegan - renderBegan);
      config.diagnostic?.({
        event: "renderer_worker.render_result",
        jobId: job.id,
        exitCode,
        result: result.status,
        code: result.errorCode,
        elapsedMs: Math.max(0, Date.now() - Date.parse(startedAt)),
      });
      await inspectOutputTree(renderConfig, staging);
      // A renderer that exits abnormally may stop before it publishes its
      // log. Keep the classified failure and publish a host-written
      // diagnostic instead of treating the missing log as a separate fault.
      // An existing log keeps its own messages, and a successful render
      // still has to provide its log itself.
      const compileLogMissing =
        result.status !== "succeeded" &&
        (await lstat(join(staging, "compile.log")).then(
          () => false,
          (error: unknown) => {
            if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT")
              return true;
            throw error;
          },
        ));
      const parsed = await generateMetadata(
        staging,
        result.status === "timeout" && exitCode === 0 ? 124 : exitCode,
        config.maxLogBytes,
        job.entrypoint,
        result.status === "timeout" ||
          result.errorCode === "RENDERER_MEMORY_LIMIT" ||
          compileLogMissing
          ? (result.errorMessage ?? undefined)
          : undefined,
      );
      result.errorMessage = documentFailure(result, parsed);
      const artifacts = await validateArtifacts(
        renderConfig,
        staging,
        result.status === "succeeded",
        result.status === "succeeded" && outputs.includes("svg"),
      );
      const metadataForPreview =
        result.status === "succeeded"
          ? await previewMetadata(staging, artifacts, deferFirstPreview)
          : undefined;
      const publishBegan = performance.now();
      await publishArtifacts(staging, candidateOutput, artifacts);
      const publicBytes = artifacts.reduce((sum, item) => sum + item.size, 0);
      const mapName = basename(job.entrypoint).replace(
        /\.[tT][eE][xX]$/,
        ".synctex.gz",
      );
      const sourceMapPath = join(staging, mapName);
      const mapLimit = Math.min(
        8 * 1024 ** 2,
        config.maxOutputBytes - publicBytes,
      );
      const sourceMapInfo =
        result.status === "succeeded" && mapLimit > 0
          ? await lstat(sourceMapPath).catch((error: unknown) => {
              if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT")
                return undefined;
              throw error;
            })
          : undefined;
      let sourceMap: { size: number; sha256: string } | undefined;
      if (
        sourceMapInfo?.isFile() &&
        sourceMapInfo.nlink === 1 &&
        sourceMapInfo.size > 0 &&
        sourceMapInfo.size <= mapLimit
      ) {
        const target = join(candidateOutput, "result.synctex.gz");
        const { sha256 } = await readArtifactSinglePass(
          sourceMapPath,
          "synctex",
          sourceMapInfo,
        );
        await copyFile(sourceMapPath, target, constants.COPYFILE_EXCL);
        const copied = await lstat(target);
        if (
          copied.size !== sourceMapInfo.size ||
          (await readArtifactSinglePass(target, "synctex", copied)).sha256 !==
            sha256
        )
          throw new Error("SyncTeX map changed during publication");
        sourceMap = { size: copied.size, sha256 };
      }
      if (workCache && result.status === "succeeded")
        workCacheStored = await storeDraftWorkCache(
          database,
          config,
          workCache,
          job,
          staging,
          candidateOutput,
        );
      await syncArtifactTree(candidateOutput, [
        ...artifacts.map(({ path }) => path),
        ...(sourceMap === undefined ? [] : ["result.synctex.gz"]),
      ]);
      renewLease();
      if (leaseIsLost()) return;
      await mkdir(join(root, "outputs"), { recursive: true, mode: 0o770 });
      await rename(candidateOutput, output);
      published = true;
      await syncPublishedAncestors(output, config.storageRoot);
      // A terminal job no longer has a lease for recovery to clean its attempt.
      await rm(attempt, { recursive: true, force: true });
      attemptState.removed = true;
      await syncDirectory(dirname(attempt));
      committed = database.transaction(() => {
        assertRenderActive(database, job.id);
        const finalRuntime = database.worker.runtimeState(job.id);
        if (finalRuntime === undefined)
          throw new Error("Renderer job disappeared during finalization");
        if (
          leaseIsLost() ||
          finalRuntime.lease_owner !== config.workerId ||
          finalRuntime.lease_generation !== job.lease_generation
        )
          return false;
        if (
          finalRuntime.cancel_requested_at !== null ||
          finalRuntime.status === "canceled"
        ) {
          // No Draft artifacts were registered. Treat the renamed directory
          // and its cache reservation as uncommitted until removed.
          if (deferFirstPreview) return false;
          return (
            database.worker.markCanceled(
              job.id,
              config.workerId,
              job.lease_generation,
              nowIso(),
              artifacts.reduce((sum, item) => sum + item.size, 0),
            ) === 1
          );
        }
        const timestamp = nowIso();
        const sourceMapPaths =
          sourceMap !== undefined && deferFirstPreview
            ? database.drafts.renderInput(job.id)?.files.map(({ path }) => path)
            : undefined;
        let sourceMapArtifactId: string | undefined;
        for (const artifact of artifacts) {
          const artifactId = newId("artifact");
          database.artifacts.insert({
            id: artifactId,
            job_id: job.id,
            type: artifact.type,
            relative_path: artifact.path,
            storage_generation: job.lease_generation,
            size: artifact.size,
            sha256: artifact.sha256,
            created_at: timestamp,
          });
          if (artifact.type === "pdf" && sourceMap !== undefined)
            sourceMapArtifactId = artifactId;
          if (artifact.type === "pdf" && metadataForPreview !== undefined)
            database.previews.register({
              job_id: job.id,
              pdf_artifact_id: artifactId,
              pdf_sha256: artifact.sha256,
              ...metadataForPreview,
              runtime_image: config.image,
              created_at: timestamp,
            });
        }
        const telemetry = readTelemetry();
        if (!warm) {
          delete telemetry.workCacheFallbackReason;
          if (seed !== undefined) telemetry.workCacheFallbackReason = seed;
        }
        database.jobs.recordStageObservation({
          jobId: job.id,
          stage: "pdf",
          generation: job.lease_generation,
          queueWaitMs: job.queueWaitMs,
          errorCode: result.errorCode,
          rendererMs: compileMs,
          sourcePrepareMs,
          validationMs: Math.round(publishBegan - validationBegan),
          publicationMs: Math.round(performance.now() - publishBegan),
          workCacheUsed: warm,
          ...(warm ? { draftWorkCacheVersion: DRAFT_WORK_CACHE_VERSION } : {}),
          containerSample: spawned.observation?.(),
          telemetry: {
            ...telemetry,
            ...(appliedReproducibility && { appliedReproducibility }),
            containerLimits: rendererContainerLimits(config),
          },
        });
        const total = publicBytes + (sourceMap?.size ?? 0);
        if (
          database.worker.transitionOwned(
            job.id,
            config.workerId,
            job.lease_generation,
            ["running"],
            result.status,
            timestamp,
            {
              render_status: result.status,
              completed_at: timestamp,
              output_size: total,
              exit_code: exitCode,
              error_code: result.errorCode,
              error_message: result.errorMessage,
              lease_owner: null,
              lease_expires_at: null,
              heartbeat_at: timestamp,
            },
          ) !== 1
        )
          throw new Error("Worker lease was fenced during finalization");
        if (sourceMap !== undefined && sourceMapArtifactId !== undefined)
          database.artifacts.recordSourceMap(
            sourceMapArtifactId,
            sourceMap.sha256,
            sourceMap.size,
            sourceMapPaths,
            config.maxUserStorageBytes ?? 1024 ** 3,
          );
        database.audit({
          actorType: "system",
          actorId: config.workerId,
          action: result.auditAction,
          targetType: "job",
          targetId: job.id,
          result: result.status === "succeeded" ? "success" : "failed",
          metadata: {
            outputSize: total,
            artifactCount: artifacts.length,
            exitCode,
          },
        });
        return true;
      });
      if (committed && deferFirstPreview && result.status === "succeeded") {
        const queuedAt = database.jobs.get(job.id)?.queued_at;
        config.diagnostic?.({
          event: "renderer_worker.draft_preview_completed",
          jobId: job.id,
          ...(queuedAt
            ? {
                queueAndPrepareMs: Math.max(
                  0,
                  Date.parse(startedAt) - Date.parse(queuedAt),
                ),
              }
            : {}),
          sourcePrepareMs,
          compileMs,
          validationMs: Math.round(publishBegan - validationBegan),
          publishMs: Math.round(performance.now() - publishBegan),
          workCacheHit: warm,
        });
      }
    })();
  } catch (error) {
    processingFailed = true;
    processingError = error;
  }
  clearInterval(leaseHeartbeat);
  const rendered = rendererState.spawned;
  if (processingError instanceof RendererCleanupDeferred) {
    if (rendered && !rendererClosed()) rendered.process.kill("SIGKILL");
    throw processingError;
  }
  if (rendered && (!rendererClosed() || rendererState.uncertain)) {
    try {
      await dockerStopVerified(rendered.containerName);
      await rendered.releaseOutput?.();
    } catch (error) {
      // Leave storage and the lease intact. Startup/periodic recovery must
      // prove the daemon container is gone before requeue or cleanup.
      throw new RendererCleanupDeferred(
        "Renderer container cleanup could not be verified",
        { cause: error },
      );
    } finally {
      if (!rendererClosed()) rendered.process.kill("SIGKILL");
    }
  }
  try {
    // A late error can leave the committed generation selected in SQLite.
    if (
      needsOutputCleanup() &&
      database.artifacts
        .referencedGenerations(job.id)
        .includes(job.lease_generation)
    )
      committed = true;
    if (needsOutputCleanup())
      await rm(output, { recursive: true, force: true });
    if (!attemptState.removed)
      await rm(attempt, { recursive: true, force: true });
    if (needsWorkCacheRelease())
      database.drafts.releaseWorkCache(job.id, job.lease_generation);
    releaseInput();
  } catch (cause) {
    throw new RendererCleanupDeferred(
      "Attempt cleanup deferred",
      { cause },
      { reason: "attempt_cleanup" },
    );
  }
  const finalState = database.worker.runtimeState(job.id);
  if (
    finalState?.cancel_requested_at != null ||
    finalState?.status === "canceled"
  )
    database.worker.markCanceled(
      job.id,
      config.workerId,
      job.lease_generation,
      nowIso(),
    );
  if (processingFailed) throw processingError;
}

function renderOutputs(value: string): string[] {
  const outputs: unknown = JSON.parse(value);
  if (!Array.isArray(outputs))
    throw new Error("Stored render outputs are invalid");
  const values: unknown[] = outputs;
  if (
    values.length < 1 ||
    values.length > 2 ||
    values.some((item) => item !== "pdf" && item !== "svg") ||
    !values.includes("pdf") ||
    new Set(values).size !== values.length
  )
    throw new Error("Stored render outputs are invalid");
  return values.map((item) => (item === "pdf" ? "pdf" : "svg"));
}

async function monitorJob(
  database: RendererDatabase,
  config: WorkerConfig,
  job: WorkerJobRow,
  containerName: string,
): Promise<void> {
  const row = database.worker.runtimeState(job.id),
    shouldStop =
      row === undefined ||
      row.lease_owner !== config.workerId ||
      row.lease_generation !== job.lease_generation ||
      row.cancel_requested_at !== null ||
      row.status !== "running";
  if (shouldStop) await dockerStop(containerName);
}
