import { claimAuxiliaryWork } from "./auxiliary-work.js";
import type { RendererDatabase } from "@latex-renderer/database";
import { AppError, nowIso } from "@latex-renderer/shared";
import type { WorkerConfig } from "./config.js";
import { assertDockerIsolation, RendererCleanupDeferred } from "./docker.js";
import { isArtifactStorageFull, recordFailure } from "./failure.js";
import { startWorkerHeartbeat } from "./heartbeat.js";
import { processJob } from "./job-processor.js";
import { createPeriodicLeaseRecovery } from "./periodic-recovery.js";
import { claimNextJob, workerClaimsAllowed } from "./queue.js";
import {
  assessHostResources,
  readHostResources,
  resourceWaitMessage,
} from "./admission.js";
import { planRenderMemory, rememberRenderMemory } from "./memory-plan.js";
import { diagnosticWriter } from "../../../deploy/scripts/service-diagnostics.mjs";
import { workerHasDemand } from "../../../deploy/scripts/worker-demand.mjs";
import { acquireInheritedMutationLockForPath } from "../../../deploy/scripts/inherited-mutation-lock.mjs";
import { performance } from "node:perf_hooks";
import { lstat, readlink, realpath } from "node:fs/promises";
import { join } from "node:path";
import { recoverStaleLeases } from "./recovery.js";
import {
  processPdfInspection,
  processDocumentProbe,
  recoverPdfInspections,
} from "./pdf-inspection.js";
import { processPreview, recoverPreviewRequests } from "./preview-processor.js";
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
  claim: () => T,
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
    return claim();
  } finally {
    await lock.release();
  }
}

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
  let isolationReady = false;
  if (!maintenanceOnly || workerHasDemand(database.raw)) {
    await assertDockerIsolation(config.apparmorProfile);
    isolationReady = true;
  }
  await recoverStaleLeases(database, config);
  await recoverPreviewRequests(database, config);
  await recoverPdfInspections(database, config);
  console.log(
    JSON.stringify({
      event: "renderer_worker.started",
      workerId: config.workerId,
    }),
  );
  const stopHeartbeat = startWorkerHeartbeat(
      database,
      config.workerId,
      config.healthFile,
    ),
    recoverExpiredLeases = createPeriodicLeaseRecovery(database, config);
  const isShuttingDown = () => signal.aborted;
  const diagnostic = diagnosticWriter(config.storageRoot, "renderer-worker");
  config.diagnostic = diagnostic;
  let nextResourceCheck = 0,
    previousAdmission = "";
  let resources = readHostResources();
  let admissionAfter: { queued_at: string; id: string } | undefined;
  let nextPreviewRecovery = 0;
  let nextSourceTreeCollection = 0;
  let lastClaimWasAuxiliary = false;
  try {
    while (!isShuttingDown()) {
      await recoverExpiredLeases();
      if (Date.now() >= nextSourceTreeCollection) {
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
      }
      if (Date.now() >= nextPreviewRecovery) {
        await recoverPreviewRequests(database, config);
        await recoverPdfInspections(database, config);
        nextPreviewRecovery = Date.now() + 10_000;
      }
      if (isShuttingDown()) break;
      if (idle && workerHasDemand(database.raw)) {
        lastWork = clock();
        maintenanceOnly = false;
        if (!isolationReady) {
          await assertDockerIsolation(config.apparmorProfile);
          isolationReady = true;
        }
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
        )
          awaitingRecovery.delete(id);
      }
      if (
        awaitingRecovery.size ||
        database.pdfInspections.hasRunning() ||
        database.documentProbes.running()
      ) {
        await idleDelay();
        continue;
      }
      if (
        !workerClaimsAllowed(database) ||
        (await runtimeActivationPending(config.runtimeActivationJournal))
      ) {
        await idleDelay();
        continue;
      }
      if (
        config.minimumAvailableMemoryBytes !== undefined &&
        Date.now() >= nextResourceCheck
      ) {
        resources = readHostResources();
        nextResourceCheck = Date.now() + 5000;
      }
      let candidates = database.worker.admissionCandidates(admissionAfter);
      if (!candidates.length && admissionAfter) {
        admissionAfter = undefined;
        candidates = database.worker.admissionCandidates();
      }
      const planned = candidates.map((candidate) => {
        const plan = planRenderMemory(
          database,
          candidate,
          config.image,
          config.minimumAvailableMemoryBytes,
          Date.now(),
          config.maximumMemoryBytes,
        );
        const state: ReturnType<typeof assessHostResources> =
          plan.minimum === undefined
            ? "ready"
            : assessHostResources(resources, plan.minimum);
        database.worker.setAdmissionReason(
          state !== "ready",
          nowIso(),
          candidate.id,
          resourceWaitMessage(
            state,
            resources,
            plan.minimum ?? 0,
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
          config.minimumAvailableMemoryBytes,
          Date.now(),
          config.maximumMemoryBytes,
        );
      const admission: ReturnType<typeof assessHostResources> =
        selected?.state ??
        planned[0]?.state ??
        (plan.minimum === undefined
          ? "ready"
          : assessHostResources(resources, plan.minimum));
      if (admission !== previousAdmission) {
        diagnostic({ event: "renderer_worker.admission", state: admission });
        database.settings.upsert(
          "worker_admission",
          {
            state: admission,
            checkedAt: nowIso(),
            availableBytes: resources.availableBytes,
            requiredBytes: plan.minimum ?? null,
            containerMemoryBytes: plan.limit,
          },
          "system",
          nowIso(),
        );
        previousAdmission = admission;
      }
      const queuedRender = database.worker.nextQueued();
      const renderReady = admission === "ready" && queuedRender !== undefined;
      const work =
        config.hostRuntimeRoot === undefined ||
        workerHasDemand(database.raw, { includeMaintenance: false })
          ? await withHostRuntimeAdmission(config.hostRuntimeRoot, () => {
              if (isShuttingDown()) return;
              const claimRender = () =>
                claimNextJob(
                  database,
                  config.workerId,
                  undefined,
                  selected?.candidate.id,
                );
              // Give renders a turn after an auxiliary claim. If the render
              // claim fails, auxiliary work can still use this slot.
              const preferRender = renderReady && lastClaimWasAuxiliary;
              if (preferRender) {
                const job = claimRender();
                if (job) return { job };
              }
              const minimum = config.minimumAvailableMemoryBytes;
              let allowPreview = true,
                allowProbe = true;
              if (minimum !== undefined) {
                const auxiliaryResources = readHostResources();
                allowPreview =
                  assessHostResources(auxiliaryResources, 384 * 1024 * 1024) ===
                  "ready";
                allowProbe =
                  assessHostResources(auxiliaryResources, minimum) === "ready";
              }
              const auxiliary = claimAuxiliaryWork(database, config, {
                renderReady:
                  renderReady &&
                  (!preferRender || database.worker.nextQueued() !== undefined),
                allowPreview,
                allowProbe,
              });
              if (auxiliary) return { auxiliary };
              if (!preferRender && admission === "ready")
                return { job: claimRender() };
            })
          : undefined;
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
      try {
        await processJob(database, executionConfig, job);
        const terminal = database.jobs.get(job.id);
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
            config.maximumMemoryBytes,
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
            config.maximumMemoryBytes,
          );
        diagnostic({
          event: "renderer_worker.memory_result",
          jobId: job.id,
          memoryPeakBytes: peak ?? null,
          memoryLimitBytes: plan.limit,
          additionalSwapLimitBytes: config.maximumSwapBytes ?? 0,
          result: terminal?.status ?? "unknown",
        });
      } catch (error) {
        if (error instanceof RendererCleanupDeferred) {
          awaitingRecovery.add(job.id);
          console.error(
            JSON.stringify({
              event: "renderer_worker.cleanup_deferred",
              jobId: job.id,
              reason: "container_state_unavailable",
            }),
          );
          continue;
        }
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
            config.maximumMemoryBytes,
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
                  database.outputStages.checkpoint(job.id) !== undefined ||
                  database.artifacts.hasPublishedPdf(job.id))
              ? error.code
              : "RENDERER_FAILED",
          rejected ? "rejected" : "failed",
        );
        console.error(
          JSON.stringify({
            event: "renderer_worker.job_failed",
            jobId: job.id,
            message,
          }),
        );
      }
      lastWork = clock();
    }
  } finally {
    stopHeartbeat();
  }
}
