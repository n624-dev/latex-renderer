import { claimAuxiliaryWork } from "./auxiliary-work.js";
import { nextFontRequest, processFontRequest } from "./font-intake.js";
import { recoverFontLease } from "./font-recovery.js";
import {
  previewAdmissionPublisher,
  type RendererDatabase,
} from "@latex-renderer/database";
import { AppError, nowIso } from "@latex-renderer/shared";
import {
  rendererOutputMemory,
  rendererRuntimeDigest,
  type WorkerConfig,
} from "./config.js";
import {
  assertDockerIsolation,
  assertRendererAdmission,
  diskOutputNeedsReset,
  RendererCleanupDeferred,
  RendererOutputProbeFailed,
  RendererOutputUnavailable,
} from "./docker.js";
import {
  rendererOutputLock,
  rendererOutputVolume,
  tmpfsOutputMemory,
  type RendererOutputBackend,
} from "../../../deploy/scripts/renderer-output-settings.mjs";
import { rendererStageOutputConfig } from "./renderer-output.js";
import { recoverOutputPools } from "./output-recovery.js";
import { setImmediate as nextTurn } from "node:timers/promises";
import { isArtifactStorageFull, recordFailure } from "./failure.js";
import { startWorkerHeartbeat } from "./heartbeat.js";
import { createWorkerMetrics } from "./metrics.js";
import { workerOutputHealth } from "./output-health.js";
import { processJob } from "./job-processor.js";
import { createPeriodicLeaseRecovery } from "./periodic-recovery.js";
import {
  claimNextJob,
  returnInterruptedJob,
  workerClaimsAllowed,
} from "./queue.js";
import {
  coversDeferredRender,
  createAdmissionPublisher,
  createWorkerResourceMonitor,
  readHostResources,
  resourceWaitMessage,
  storageNeeds,
  type AdmissionState,
} from "./admission.js";
import {
  planRenderMemory,
  rememberRenderMemory,
  RENDER_MEMORY_MAX,
} from "./memory-plan.js";
import { diagnosticWriter } from "../../../deploy/scripts/service-diagnostics.mjs";
import { resourceSampleMaxAgeMs } from "../../../deploy/scripts/host-resources.mjs";
import { workerHasDemand } from "../../../deploy/scripts/worker-demand.mjs";
import type { ContainerEngineState } from "../../../deploy/scripts/worker-health.mjs";
import {
  acquireInheritedMutationLockForPath,
  type InheritedMutationLock,
} from "../../../deploy/scripts/inherited-mutation-lock.mjs";
import { performance } from "node:perf_hooks";
import { lstat, readFile, readlink, realpath } from "node:fs/promises";
import { parseEnv } from "node:util";
import { join } from "node:path";
import { recoverStaleLeases } from "./recovery.js";
import {
  processPdfInspection,
  processDocumentProbe,
  recoverPdfInspections,
} from "./pdf-inspection.js";
import { processPreview, recoverPreviewRequests } from "./preview-processor.js";
import {
  hasCommittedRuntime,
  verifyManagerAdmission,
} from "./preview-runtime-policy.js";
import {
  collectSourceTrees,
  recoverSourceTreeReaders,
} from "./source-tree-cache.js";

async function runtimeActivationPending(
  journal: string | undefined,
): Promise<boolean> {
  if (journal === undefined) return false;
  try {
    await lstat(journal);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function withHostRuntimeAdmission<T>(
  root: string | undefined,
  claim: () => Promise<T>,
): Promise<T | undefined> {
  if (root === undefined) return claim();
  let lock;
  try {
    lock = await acquireInheritedMutationLockForPath(root, {
      directory: true,
      shared: true,
    });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return claim();
    if (code === "MUTATION_LOCK_BUSY") return undefined;
    throw error;
  }
  try {
    const pointer = (name: string) =>
      readlink(join(root, name)).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      });
    // A killed refresher releases its lock. An unconfirmed generation still
    // has to be recovered before the Worker can claim again.
    const active = await pointer("active");
    if (active !== (await pointer("confirmed"))) return;
    // Socket activation can start a Worker after the refresher snapshots
    // running services. Let systemd restart it if it started on the old Node.
    if (
      active !== undefined &&
      (await realpath(join(root, "active", "bin", "node"))) !== process.execPath
    )
      throw new Error(
        "Worker requires a restart after the host Node.js switch",
      );
    return await claim();
  } finally {
    await lock.release();
  }
}

// The user can act on these causes, for example by using smaller images.
const outputLimitCodes: ReadonlySet<string> = new Set([
  "OUTPUT_LIMIT",
  "OUTPUT_FILE_LIMIT",
  "OUTPUT_DIRECTORY_LIMIT",
]);

export async function runWorker(
  database: RendererDatabase,
  config: WorkerConfig,
  signal: AbortSignal,
  {
    idleDelay = () => new Promise<void>((resolve) => setTimeout(resolve, 1000)),
    idle,
  }: {
    idleDelay?: () => Promise<void>;
    idle?: {
      timeoutMs: number;
      now?: () => number;
      initialMaintenance?: boolean;
    };
  } = {},
): Promise<void> {
  const clock = idle?.now ?? (() => performance.now());
  let lastWork = clock(),
    maintenanceHealthy = true,
    maintenanceOnly = idle?.initialMaintenance === true;
  const previousHeartbeat = database.settings.value<{
    workerId?: unknown;
  } | null>("worker_heartbeat", null);
  if (
    previousHeartbeat !== null &&
    typeof previousHeartbeat.workerId !== "string"
  )
    throw new Error("Worker heartbeat identity is invalid");
  // A killed worker can leave a still-valid lease. Wait for recovery, not just
  // for the next process to start, before creating another daemon container.
  const awaitingRecovery = new Set(
    previousHeartbeat?.workerId === undefined
      ? []
      : database.worker.ownedActiveJobIds(previousHeartbeat.workerId as string),
  );
  // Processing time of this process's Jobs whose result recovery decides.
  const deferredJobMs = new Map<string, number>();
  await recoverStaleLeases(database, config);
  // Recovery can take over an orphan whose original heartbeat was lost.
  for (const id of database.worker.ownedActiveJobIds(config.workerId))
    awaitingRecovery.add(id);
  await recoverPreviewRequests(database, config);
  await recoverPdfInspections(database, config);
  console.log(
    JSON.stringify({
      event: "renderer_worker.started",
      workerId: config.workerId,
    }),
  );
  const isShuttingDown = () => signal.aborted;
  const diagnostic = diagnosticWriter(config.storageRoot, "renderer-worker");
  config.diagnostic = diagnostic;
  const outputHealth = workerOutputHealth(config);
  let engine: ContainerEngineState | undefined;
  const recordEngine = (state: ContainerEngineState["state"]) => {
    engine = { state, checkedAt: nowIso() };
  };
  const metrics = config.metricsEnabled
    ? createWorkerMetrics(clock)
    : undefined;
  if (metrics)
    config.observeContainerOomKills = (count) =>
      metrics.containerFinished(count);
  const stopHeartbeat = startWorkerHeartbeat(
      database,
      config.workerId,
      config.healthFile,
      () => outputHealth.read(),
      () => engine,
      metrics && (() => metrics.read()),
    ),
    recoverExpiredLeases = createPeriodicLeaseRecovery(database, config);
  const outputMemory = rendererOutputMemory(config);
  const minimumMemory =
    config.minimumAvailableMemoryBytes === undefined
      ? undefined
      : config.minimumAvailableMemoryBytes + outputMemory;
  const memoryCeiling =
    (config.maximumMemoryBytes ?? RENDER_MEMORY_MAX) + outputMemory;
  const monitor =
    minimumMemory === undefined
      ? undefined
      : createWorkerResourceMonitor(database, config, readHostResources);
  const publishPreviewAdmission = previewAdmissionPublisher(database);
  const publishAdmission = createAdmissionPublisher(
    database,
    {
      startMemoryBytes: minimumMemory ?? 0,
      maximumMemoryBytes: memoryCeiling,
      maximumSwapBytes: config.maximumSwapBytes ?? 0,
      minFreeStorageBytes: config.minFreeStorageBytes ?? 0,
    },
    diagnostic,
  );
  const storageNeed = storageNeeds(config);
  const assessWork = (
    memoryBytes: number | undefined,
    storage: typeof storageNeed.render,
  ) =>
    monitor === undefined || memoryBytes === undefined
      ? undefined
      : monitor.assess({ memoryBytes, storage });
  const admissionProbe: {
    image?: string | undefined;
    backend?: RendererOutputBackend | undefined;
    retryAt: number;
    pending?: Promise<void> | undefined;
    diskLease?: InheritedMutationLock;
  } = { retryAt: 0 };
  let legacyDiskLease: InheritedMutationLock | undefined;
  const outputLease = async () => {
    if (admissionProbe.diskLease) return;
    const primary = await acquireInheritedMutationLockForPath(
      rendererOutputLock,
      { directory: true },
    ).catch((error: unknown) => {
      if (
        (error as NodeJS.ErrnoException).code !== "ENOENT" ||
        config.outputDisk ||
        config.outputPools?.length
      )
        throw error;
    });
    if (!primary) return;
    try {
      legacyDiskLease = await acquireInheritedMutationLockForPath(
        rendererOutputVolume,
        { directory: true },
      ).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return undefined;
      });
      admissionProbe.diskLease = primary;
      config.outputLockFd = primary.fd;
    } catch (error) {
      await primary.release();
      throw error;
    }
  };
  const recoverOutput = async (activeOnly = false) => {
    if (!config.outputPools?.length) return;
    await outputLease();
    await recoverOutputPools(config, { activeOnly });
  };
  let diskFailures = 0;
  const hasAdmission = (image: string) => admissionProbe.image === image;
  const retryDisk = (
    image: string,
    error: unknown,
    probingFallback = false,
  ) => {
    const message =
      error instanceof Error
        ? error.message
        : "Renderer disk output is unavailable";
    const mountFailure = error instanceof RendererOutputProbeFailed;
    const base = mountFailure ? 30_000 : 5_000;
    const backoff = Math.min(base * 2 ** diskFailures, 120_000);
    diskFailures = Math.min(diskFailures + 1, 5);
    outputHealth.rejectMount(
      image,
      message,
      probingFallback ? Infinity : Date.now() + backoff,
    );
    return backoff;
  };
  config.outputVerificationFailed = (message) => {
    admissionProbe.image = undefined;
    if (config.outputDisk)
      retryDisk(config.image, new RendererOutputUnavailable(message));
    else outputHealth.recordProbe(message);
    stopHeartbeat.refresh?.();
    diagnostic({ event: "renderer_worker.output_wait", message });
  };
  const assertEngine = async () => {
    try {
      await assertDockerIsolation(config);
      await verifyManagerAdmission(config);
      recordEngine("ready");
    } catch (error) {
      recordEngine("failed");
      throw error;
    }
  };
  const canClaim = async () => {
    const journal = config.runtimeActivationJournal;
    let activating = await runtimeActivationPending(journal);
    if (config.rendererEnvironmentFile !== undefined && !activating) {
      const environment = await readFile(
        config.rendererEnvironmentFile,
        "utf8",
      ).catch(() => "");
      activating = await runtimeActivationPending(journal);
      if (!activating) {
        const image = parseEnv(environment).RENDERER_IMAGE;
        if (image === undefined || rendererRuntimeDigest(image) === null)
          return false;
        config.image = image;
      }
    }
    // Keep using a committed Runtime during activation. Recovery may publish
    // a different image, which must pass admission before it can run jobs.
    if (activating && !(await hasCommittedRuntime(config))) return false;
    const image = config.image;
    if (admissionProbe.pending) {
      await Promise.race([admissionProbe.pending, nextTurn()]);
      return false;
    }

    const backend = outputHealth.select();
    if (backend === "unavailable") {
      admissionProbe.image = undefined;
      return false;
    }
    if (admissionProbe.backend !== backend) {
      admissionProbe.image = undefined;
      admissionProbe.retryAt = 0;
      admissionProbe.backend = backend;
    }
    if (hasAdmission(image) && !diskOutputNeedsReset(config)) return true;
    if (Date.now() < admissionProbe.retryAt) return false;
    admissionProbe.image = undefined;
    admissionProbe.pending = (async () => {
      try {
        if (config.outputDisk !== undefined) {
          await outputLease();
          await recoverOutput(true);
        }
        await assertEngine();
        await assertRendererAdmission({ ...config, image });
        if (config.outputDisk) {
          const stage = rendererStageOutputConfig({
            ...config,
            image,
            maxOutputBytes: Math.min(config.maxOutputBytes, 4 * 1024 ** 2),
          });
          if (stage.outputTmpfs) await assertRendererAdmission(stage);
        }
      } catch (error) {
        if (
          !config.outputDisk ||
          !(
            error instanceof RendererOutputProbeFailed ||
            error instanceof RendererOutputUnavailable
          )
        )
          throw error;
        const auto = config.outputState?.configuredMode === "auto";
        const backoff = retryDisk(image, error, auto);
        if (!auto) throw error;
        admissionProbe.backend = outputHealth.select();
        try {
          await assertEngine();
          await assertRendererAdmission({ ...config, image });
        } finally {
          outputHealth.retryMountAt(image, Date.now() + backoff);
        }
      }
      if (config.image !== image || isShuttingDown()) return;
      if (outputHealth.select() !== admissionProbe.backend) return;
      if (config.outputDisk) diskFailures = 0;
      outputHealth.recordProbe(undefined, admissionProbe.backend);
      stopHeartbeat.refresh?.();
      admissionProbe.image = image;
    })()
      .catch((error: unknown) => {
        admissionProbe.retryAt = Date.now() + 5000;
        const message =
          error instanceof Error
            ? error.message
            : "Renderer admission probe failed";
        outputHealth.recordProbe(message, admissionProbe.backend);
        stopHeartbeat.refresh?.();
        diagnostic({ event: "renderer_worker.output_wait", message });
      })
      .finally(() => {
        admissionProbe.pending = undefined;
      });
    await Promise.race([admissionProbe.pending, nextTurn()]);
    return hasAdmission(image);
  };
  let hostState: AdmissionState | undefined;
  let admissionAfter: { queued_at: string; id: string } | undefined;
  let nextPreviewRecovery = 0;
  let nextSourceTreeCollection = 0;
  let lastClaimWasAuxiliary = false;
  let recoverNow = false;
  try {
    while (!isShuttingDown()) {
      metrics?.waitEnded();
      await recoverExpiredLeases(recoverNow);
      recoverNow = false;
      const inspectionUid = config.fontInspection?.apiUid ?? config.iconApiUid;
      if (inspectionUid) {
        try {
          await recoverFontLease(config);
        } catch {
          diagnostic({ event: "renderer_worker.font_cleanup_deferred" });
          await idleDelay();
          continue;
        }
      }
      const font = inspectionUid
        ? await nextFontRequest(
            config.storageRoot,
            inspectionUid,
            !config.fontInspection,
          )
        : undefined;
      if (font) maintenanceOnly = false;
      if (Date.now() >= nextSourceTreeCollection) {
        const starting = nextSourceTreeCollection === 0;
        try {
          await recoverSourceTreeReaders(database);
          await collectSourceTrees(
            database.raw,
            config.storageRoot,
            false,
            32,
            config.sourceTreeMaxBytes ?? 64 * 1024 ** 2,
            config.sourceTreeUserMaxBytes ?? 32 * 1024 ** 2,
          );
          if (!admissionProbe.pending)
            await recoverOutput().catch((error: unknown) => {
              diagnostic({
                event: "renderer_worker.output_cleanup_deferred",
                message:
                  error instanceof Error
                    ? error.message
                    : "Output cleanup was deferred",
              });
            });
          maintenanceHealthy = true;
          database.settings.upsert(
            "worker_maintenance",
            { completedAt: nowIso() },
            "system",
            nowIso(),
          );
        } catch {
          maintenanceHealthy = false;
          diagnostic({ event: "renderer_worker.source_tree_gc_failed" });
        }
        nextSourceTreeCollection = Date.now() + 15 * 60_000;
        // A maintenance-only activation has no work to admit. Probing output
        // would start a container and wake the engine an idle host keeps asleep.
        if (
          starting &&
          (config.outputTmpfs || config.outputDisk) &&
          !isShuttingDown() &&
          !(maintenanceOnly && !workerHasDemand(database.raw)) &&
          !awaitingRecovery.size &&
          !database.pdfInspections.hasRunning() &&
          !database.documentProbes.running()
        )
          await canClaim();
      }
      if (Date.now() >= nextPreviewRecovery) {
        await recoverPreviewRequests(database, config);
        await recoverPdfInspections(database, config);
        nextPreviewRecovery = Date.now() + 10_000;
      }
      if (isShuttingDown()) break;
      if (idle && (font || workerHasDemand(database.raw))) {
        lastWork = clock();
        maintenanceOnly = false;
      } else if (
        idle &&
        maintenanceHealthy &&
        clock() - lastWork >= (maintenanceOnly ? 0 : idle.timeoutMs)
      ) {
        console.log(JSON.stringify({ event: "renderer_worker.idle_exit" }));
        return;
      }
      for (const id of awaitingRecovery) {
        const row = database.worker.runtimeState(id);
        if (
          !row ||
          (!["running", "validating"].includes(row.status) &&
            !(row.status === "canceled" && row.lease_owner !== null))
        ) {
          awaitingRecovery.delete(id);
          const elapsed = deferredJobMs.get(id);
          if (elapsed !== undefined) {
            metrics?.jobFinished(row?.status, elapsed);
            diagnostic({
              event: "renderer_worker.cleanup_settled",
              jobId: id,
              status: row?.status ?? "missing",
              leaseGeneration: row?.lease_generation,
            });
          }
          deferredJobMs.delete(id);
          // The failed cleanup is over. Docker is unverified until its next use.
          if (!awaitingRecovery.size) engine = undefined;
        }
      }
      // A previous process may have used different limits. Its unknown
      // reservations, shared output mounts and auxiliary work stay exclusive.
      const pendingCleanup = awaitingRecovery.size > 0;
      if (
        (pendingCleanup &&
          (awaitingRecovery.size !== 1 ||
            deferredJobMs.size !== 1 ||
            !monitor ||
            minimumMemory === undefined ||
            !config.outputTmpfs ||
            !hasAdmission(config.image) ||
            !database.worker.nextQueued() ||
            !coversDeferredRender(
              monitor,
              config,
              memoryCeiling,
              minimumMemory,
            ))) ||
        database.pdfInspections.hasRunning() ||
        database.documentProbes.running()
      ) {
        await idleDelay();
        continue;
      }
      if (!workerClaimsAllowed(database)) {
        await idleDelay();
        continue;
      }
      if (pendingCleanup) {
        try {
          await assertEngine();
        } catch {
          await idleDelay();
          continue;
        }
      }
      if (
        (config.hostRuntimeRoot !== undefined &&
          !font &&
          !workerHasDemand(database.raw, { includeMaintenance: false })) ||
        !(await canClaim())
      ) {
        await idleDelay();
        continue;
      }
      if (isShuttingDown()) break;
      // Work that is about to start needs a current reading. While the host
      // holds every Job back, one reading serves several turns.
      const sampled = monitor?.sample(
        hostState === "ready" ? 1000 : resourceSampleMaxAgeMs,
      );
      const host = assessWork(minimumMemory, storageNeed.render);
      const previousState = hostState;
      hostState = host?.state ?? "ready";
      if (host) publishAdmission(host, memoryCeiling);
      if (hostState === "ready") {
        if (previousState !== "ready")
          database.worker.setAdmissionReason(false, nowIso());
      } else if (sampled || hostState !== previousState) {
        // Every render needs at least this much, so no Job can start. Mark the
        // queue once for each reading instead of checking Jobs one by one.
        database.worker.setQueuedAdmissionReason({
          message: resourceWaitMessage(hostState, false),
          longWaitMessage: resourceWaitMessage(hostState, true),
          longWaitBefore: new Date(
            Date.now() - (config.admissionWaitTimeoutMs ?? 900000),
          ).toISOString(),
          timestamp: nowIso(),
        });
      }
      let candidates =
        hostState === "ready"
          ? database.worker.admissionCandidates(admissionAfter)
          : [];
      if (!candidates.length && admissionAfter) {
        admissionAfter = undefined;
        if (hostState === "ready")
          candidates = database.worker.admissionCandidates();
      }
      const planned = candidates.map((candidate) => {
        const plan = planRenderMemory(
          database,
          candidate,
          config.image,
          minimumMemory,
          Date.now(),
          config.maximumMemoryBytes,
        );
        const state: AdmissionState =
          assessWork(plan.minimum, storageNeed.render)?.state ?? "ready";
        if (state !== "ready")
          database.worker.setAdmissionReason(
            true,
            nowIso(),
            candidate.id,
            resourceWaitMessage(
              state,
              Date.now() - Date.parse(candidate.queued_at) >=
                (config.admissionWaitTimeoutMs ?? 900000),
            ),
          );
        // Preserve literal states on the returned object; annotating the local
        // variable alone still allows map's mutable properties to widen.
        return { candidate, plan, state } as const;
      });
      const selected = planned.find((p) => p.state === "ready");
      admissionAfter = selected ? undefined : candidates.at(-1);
      const plan =
        selected?.plan ??
        planned[0]?.plan ??
        planRenderMemory(
          database,
          undefined,
          config.image,
          minimumMemory,
          Date.now(),
          config.maximumMemoryBytes,
        );
      const admission: AdmissionState =
        selected?.state ?? planned[0]?.state ?? hostState;
      const renderReady =
        admission === "ready" && database.worker.nextQueued() !== undefined;
      if (metrics && admission !== "ready" && database.worker.nextQueued())
        metrics.waitStarted();
      let previewAssessment: ReturnType<typeof assessWork>;
      const auxiliaryAllowed = () => {
        if (pendingCleanup) return { allowPreview: false, allowProbe: false };
        if (minimumMemory === undefined)
          return { allowPreview: true, allowProbe: true };
        const auxiliaryOutputMemory = config.outputDisk
          ? tmpfsOutputMemory(Math.min(config.maxOutputBytes, 10 * 1024 ** 2))
          : outputMemory;
        const assess = (memoryBytes: number) =>
          assessWork(
            memoryBytes + auxiliaryOutputMemory,
            storageNeed.auxiliary,
          );
        previewAssessment = assess(384 * 1024 * 1024);
        return {
          allowPreview: previewAssessment?.state === "ready",
          allowProbe: assess(minimumMemory - outputMemory)?.state === "ready",
        };
      };
      let auxiliaryAdmission = auxiliaryAllowed();
      if (
        (auxiliaryAdmission.allowPreview || auxiliaryAdmission.allowProbe) &&
        monitor?.sample(1000)
      )
        auxiliaryAdmission = auxiliaryAllowed();
      publishPreviewAdmission(previewAssessment);
      if (
        admission !== "ready" &&
        !auxiliaryAdmission.allowPreview &&
        !auxiliaryAdmission.allowProbe
      ) {
        await idleDelay();
        continue;
      }
      const work =
        config.hostRuntimeRoot === undefined ||
        font ||
        workerHasDemand(database.raw, { includeMaintenance: false })
          ? await withHostRuntimeAdmission(config.hostRuntimeRoot, async () => {
              if (
                (await runtimeActivationPending(
                  config.runtimeActivationJournal,
                )) &&
                !(await hasCommittedRuntime(config))
              )
                return;
              if (isShuttingDown()) return;
              // Isolation checks and the runtime lock can block. Do not use
              // a capacity reading from before that wait to allow overlap.
              if (
                pendingCleanup &&
                (!monitor ||
                  minimumMemory === undefined ||
                  !coversDeferredRender(
                    monitor,
                    config,
                    memoryCeiling,
                    minimumMemory,
                  ))
              )
                return;
              const claimRender = () => {
                if (
                  pendingCleanup &&
                  (!selected || awaitingRecovery.has(selected.candidate.id))
                )
                  return;
                return claimNextJob(
                  database,
                  config.workerId,
                  undefined,
                  selected?.candidate.id,
                );
              };
              // Give renders a turn after an auxiliary claim. If the render
              // claim fails, auxiliary work can still use this slot.
              const preferRender = renderReady && lastClaimWasAuxiliary;
              if (preferRender) {
                const job = claimRender();
                if (job) return { job };
              }
              const auxiliary = claimAuxiliaryWork(database, config, {
                renderReady:
                  renderReady &&
                  (!preferRender || database.worker.nextQueued() !== undefined),
                ...auxiliaryAdmission,
              });
              if (auxiliary) return { auxiliary };
              // Keep the shared host Runtime lock across all reader mounts.
              // Require a fresh auxiliary assessment including host buffers.
              if (
                font &&
                !pendingCleanup &&
                auxiliaryAdmission.allowProbe &&
                monitor &&
                !preferRender &&
                workerClaimsAllowed(database)
              ) {
                monitor.sample(0);
                if (
                  assessWork(
                    Math.max(minimumMemory ?? 0, 640 * 1024 ** 2),
                    storageNeed.auxiliary,
                  )?.state === "ready"
                )
                  return {
                    font: await processFontRequest(
                      database,
                      config,
                      font,
                      signal,
                    ),
                  };
              }
              if (!preferRender && admission === "ready")
                return { job: claimRender() };
            })
          : undefined;
      if (work?.font !== undefined) {
        if (!work.font) await idleDelay();
        lastClaimWasAuxiliary = true;
        lastWork = clock();
        continue;
      }
      const { auxiliary, job } = work ?? {};
      if (auxiliary) {
        lastClaimWasAuxiliary = true;
        try {
          switch (auxiliary.kind) {
            case "inspection":
              await processPdfInspection(database, config, auxiliary.request);
              break;
            case "preview":
              await processPreview(database, config, auxiliary.request);
              break;
            case "probe":
              await processDocumentProbe(database, config, auxiliary.request);
              break;
          }
        } catch (error) {
          if (!(error instanceof RendererCleanupDeferred)) throw error;
          diagnostic({
            event: "renderer_worker.auxiliary_cleanup_deferred",
            kind: auxiliary.kind,
          });
        }
        lastWork = clock();
        continue;
      }
      if (job === undefined) {
        await idleDelay();
        continue;
      }
      lastClaimWasAuxiliary = false;
      const samples = new Map<string, number>();
      const completeRun = !database.artifacts.hasPublishedPdf(job.id);
      const executionConfig: WorkerConfig = {
        ...config,
        containerMemoryBytes: plan.limit,
      };
      if (config.minimumAvailableMemoryBytes !== undefined)
        executionConfig.observeContainerMemory = (container, peak) => {
          samples.set(container, Math.max(samples.get(container) ?? 0, peak));
        };
      const began = clock();
      try {
        await processJob(database, executionConfig, job);
        const terminal = database.jobs.get(job.id);
        if (terminal?.status === "succeeded") recordEngine("ready");
        const requiredSamples = job.outputs_json.includes('"svg"') ? 2 : 1;
        const peak =
          samples.size >= requiredSamples
            ? Math.max(...samples.values())
            : undefined;
        if (
          terminal?.status === "succeeded" &&
          terminal.lease_generation === job.lease_generation &&
          completeRun
        )
          rememberRenderMemory(
            database,
            selected?.plan.key,
            peak,
            true,
            Date.now(),
            memoryCeiling,
          );
        else if (
          terminal?.error_code === "RENDERER_MEMORY_LIMIT" ||
          terminal?.error_code === "SVG_MEMORY_LIMIT"
        )
          rememberRenderMemory(
            database,
            selected?.plan.key,
            undefined,
            false,
            Date.now(),
            memoryCeiling,
          );
        diagnostic({
          event: "renderer_worker.memory_result",
          jobId: job.id,
          memoryPeakBytes: peak ?? null,
          memoryLimitBytes: plan.limit + outputMemory,
          additionalSwapLimitBytes: config.maximumSwapBytes ?? 0,
          result: terminal?.status ?? "unknown",
        });
      } catch (error) {
        if (error instanceof RendererCleanupDeferred) {
          // The processor has stopped renewing this lease. Hand it to
          // fenced recovery now. Expiry alone never authorizes reuse.
          recoverNow =
            database.worker.expireRecoveryClaim(
              job.id,
              config.workerId,
              job.lease_generation,
              nowIso(),
            ) === 1;
          if (!(error instanceof RendererOutputUnavailable))
            recordEngine("failed");
          awaitingRecovery.add(job.id);
          deferredJobMs.set(job.id, clock() - began);
          console.error(
            JSON.stringify({
              event: "renderer_worker.cleanup_deferred",
              jobId: job.id,
              reason: "container_state_unavailable",
              leaseGeneration: job.lease_generation,
              recoveryRequested: recoverNow,
              stage:
                database.outputStages.checkpoint(job.id)?.pdf_status ===
                "succeeded"
                  ? "svg"
                  : "pdf",
              ...error.details,
            }),
          );
          continue;
        }
        if (returnInterruptedJob(database, config.workerId, job)) continue;
        const storageFull = isArtifactStorageFull(error);
        const message = storageFull
            ? "Renderer artifact storage is full"
            : error instanceof Error
              ? error.message.slice(0, 1000)
              : "Unknown renderer error",
          rejected = error instanceof AppError && error.status === 422;
        if (
          error instanceof AppError &&
          ["RENDERER_MEMORY_LIMIT", "SVG_MEMORY_LIMIT"].includes(error.code)
        )
          rememberRenderMemory(
            database,
            selected?.plan.key,
            undefined,
            false,
            Date.now(),
            memoryCeiling,
          );
        await recordFailure(
          database,
          config,
          job,
          message,
          storageFull
            ? "INSUFFICIENT_STORAGE"
            : error instanceof AppError &&
                (rejected ||
                  outputLimitCodes.has(error.code) ||
                  database.outputStages.checkpoint(job.id) !== undefined ||
                  database.artifacts.hasPublishedPdf(job.id))
              ? error.code
              : "RENDERER_FAILED",
          rejected ? "rejected" : "failed",
        );
        if (returnInterruptedJob(database, config.workerId, job)) continue;
        console.error(
          JSON.stringify({
            event: "renderer_worker.job_failed",
            jobId: job.id,
            message,
          }),
        );
      }
      if (metrics) {
        const finished = database.worker.runtimeState(job.id);
        if (finished?.lease_generation === job.lease_generation)
          metrics.jobFinished(finished.status, clock() - began);
      }
      lastWork = clock();
    }
  } finally {
    stopHeartbeat();
    await admissionProbe.pending;
    delete config.outputLockFd;
    try {
      await legacyDiskLease?.release();
    } finally {
      await admissionProbe.diskLease?.release();
    }
  }
}
