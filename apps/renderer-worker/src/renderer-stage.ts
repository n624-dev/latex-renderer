import type { RendererDatabase, WorkerJobRow } from "@latex-renderer/database";
import type { RendererStageTelemetry } from "@latex-renderer/contracts";
import type { ContainerObservation } from "./container-memory.js";
import type { WorkerConfig } from "./config.js";
import { inspectOutputTree } from "./artifact-validator.js";
import { observeRendererTelemetry } from "./metadata.js";
import { resolveRenderDate } from "./render-date.js";
import {
  dockerStopVerified,
  RendererCleanupDeferred,
  rendererContainerLimits,
  spawnRenderer,
  type RendererStageOptions,
} from "./docker.js";

/** A single isolated stage. Never start the next stage until monitors, stop
 * requests, the Docker CLI and (on uncertain exit) the daemon are settled. */
export async function runRendererStage(
  database: RendererDatabase,
  config: WorkerConfig,
  job: Pick<WorkerJobRow, "id" | "lease_generation" | "entrypoint"> &
    Partial<Pick<WorkerJobRow, "engine">>,
  input: string,
  staging: string,
  options: RendererStageOptions,
  timeoutMs: number,
  lifecycle?: { owns: () => boolean },
): Promise<{
  exitCode: number;
  timedOut: boolean;
  stderr: string;
  observation?: ContainerObservation | undefined;
  telemetry?: RendererStageTelemetry;
}> {
  const compilesTex = options.mode === "pdf" || options.mode === "svg";
  const appliedReproducibility = compilesTex
    ? resolveRenderDate(database, job)
    : undefined;
  const renderer = spawnRenderer(
    appliedReproducibility
      ? { ...config, reproducibilityEpoch: appliedReproducibility.epochSeconds }
      : config,
    job.id,
    job.lease_generation,
    input,
    staging,
    job.entrypoint,
    options.outputs ?? ["pdf", "svg"],
    options,
    job.engine,
  );
  const state: {
    closed: boolean;
    uncertain: boolean;
    stopping?: Promise<void>;
  } = { closed: false, uncertain: false };
  let timedOut = false,
    stderr = "",
    monitorFailure: Error | undefined;
  let monitoring: Promise<void> | undefined;
  const requestStop = () =>
    (state.stopping ??= dockerStopVerified(renderer.containerName).finally(
      () => {
        if (!state.closed) renderer.process.kill("SIGKILL");
      },
    ));
  const readTelemetry = compilesTex
    ? observeRendererTelemetry(renderer.process.stdout)
    : undefined;
  if (!readTelemetry) renderer.process.stdout.resume();
  renderer.process.stderr.setEncoding("utf8");
  renderer.process.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-16384);
  });
  const exited = new Promise<number>((resolve, reject) => {
    renderer.process.once("error", reject);
    renderer.process.once("close", (code, signal) => {
      state.closed = true;
      state.uncertain = signal !== null || code !== 0;
      resolve(code ?? 125);
    });
  });
  const monitor = setInterval(() => {
    if (monitoring) return;
    monitoring = (async () => {
      const row = database.worker.runtimeState(job.id);
      if (
        lifecycle
          ? !lifecycle.owns()
          : !row ||
            row.lease_owner !== config.workerId ||
            row.lease_generation !== job.lease_generation ||
            row.status !== "running" ||
            row.cancel_requested_at !== null
      ) {
        await requestStop();
        return;
      }
      await inspectOutputTree(config, staging);
    })()
      .catch(async (error: unknown) => {
        monitorFailure ??=
          error instanceof Error
            ? error
            : new Error("Renderer stage monitor failed", { cause: error });
        await requestStop().catch(() => {});
      })
      .finally(() => {
        monitoring = undefined;
      });
  }, 1000);
  const timer = setTimeout(
    () => {
      timedOut = true;
      state.uncertain = true;
      void requestStop().catch(() => {});
    },
    Math.max(1, timeoutMs),
  );
  timer.unref();
  let exitCode = 125,
    failure: Error | undefined;
  try {
    exitCode = await exited;
    clearInterval(monitor);
    await monitoring;
    if (monitorFailure !== undefined) throw monitorFailure;
  } catch (error) {
    failure =
      error instanceof Error
        ? error
        : new Error("Renderer stage failed", { cause: error });
  } finally {
    clearInterval(monitor);
    clearTimeout(timer);
    await monitoring;
  }
  let cleanupFailure: RendererCleanupDeferred | undefined;
  try {
    if (!state.closed || state.uncertain || state.stopping) await requestStop();
  } catch (error) {
    cleanupFailure = new RendererCleanupDeferred(
      "Renderer stage cleanup could not be verified",
      { cause: error },
    );
  } finally {
    if (!state.closed) renderer.process.kill("SIGKILL");
  }
  if (cleanupFailure !== undefined) throw cleanupFailure;
  if (failure !== undefined) throw failure;
  return {
    exitCode,
    timedOut,
    stderr,
    observation: renderer.observation?.(),
    ...(readTelemetry && {
      telemetry: {
        ...readTelemetry(),
        ...(appliedReproducibility && { appliedReproducibility }),
        containerLimits: rendererContainerLimits(config),
      },
    }),
  };
}
