import { assertRenderActive } from "./queue.js";
import type { RendererDatabase, WorkerJobRow } from "@latex-renderer/database";
import type { RendererStageTelemetry } from "@latex-renderer/contracts";
import { rendererStageOutputConfig } from "./renderer-output.js";
import type { ContainerObservation } from "./container-memory.js";
import { rendererRuntimeDigest, type WorkerConfig } from "./config.js";
import { observeRendererTelemetry } from "./metadata.js";
import { containerOomKills } from "./metrics.js";
import {
  inspectLiveScopedOutput,
  inspectOutputTree,
} from "./artifact-validator.js";
import { resolveRenderDate } from "./render-date.js";
import {
  assertRendererOutput,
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
  options: RendererStageOptions & { sourceTreeReused?: boolean },
  timeoutMs: number,
  lifecycle?: { owns: () => boolean; generation?: string },
): Promise<{
  exitCode: number;
  timedOut: boolean;
  stderr: string;
  observation?: ContainerObservation | undefined;
  telemetry?: RendererStageTelemetry;
}> {
  config = rendererStageOutputConfig(config);
  const compilesTex = options.mode === "pdf" || options.mode === "svg";
  const date = compilesTex ? resolveRenderDate(database, job) : undefined;
  const appliedReproducibility = date?.appliedReproducibility;
  assertRenderActive(database, job.id, lifecycle?.generation);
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
    timedOut: boolean;
    stopping?: Promise<void>;
  } = { closed: false, uncertain: false, timedOut: false };
  let stderr = "",
    monitorFailure: Error | undefined;
  let monitoring: Promise<void> | undefined;
  const requestStop = (checkFirst = false) =>
    (state.stopping ??= dockerStopVerified(
      renderer.containerName,
      checkFirst,
    ).finally(() => {
      if (!state.closed) renderer.process.kill("SIGKILL");
    }));
  const readTelemetry = compilesTex
    ? observeRendererTelemetry(
        renderer.telemetry ?? renderer.process.stdout,
        options.sourceTreeReused === undefined
          ? undefined
          : {
              runtimeDigest: rendererRuntimeDigest(config.image),
              sourceTreeReused: options.sourceTreeReused,
              datePolicyVersion: date?.datePolicyVersion ?? null,
            },
      )
    : undefined;
  if (!renderer.output && !readTelemetry) renderer.process.stdout.resume();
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
      assertRenderActive(database, job.id, lifecycle?.generation);
      if (!state.closed) renderer.verifyOutput?.();
      if (config.outputMonitored) await inspectOutputTree(config, staging);
      if (renderer.monitoredDirectory)
        await inspectLiveScopedOutput(
          config,
          renderer.monitoredDirectory,
          () =>
            state.closed ||
            renderer.process.exitCode !== null ||
            renderer.process.signalCode !== null,
        );
      const row = database.worker.runtimeState(job.id);
      if (
        lifecycle
          ? !lifecycle.owns()
          : !row ||
            row.lease_owner !== config.workerId ||
            row.lease_generation !== job.lease_generation ||
            row.status !== "running" ||
            row.cancel_requested_at !== null
      )
        await requestStop();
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
      state.timedOut = true;
      state.uncertain = true;
      void requestStop().catch(() => {});
    },
    Math.max(1, timeoutMs),
  );
  timer.unref();
  let exitCode = 125,
    rendererOutput: boolean | Error | undefined,
    failure: Error | undefined;
  try {
    exitCode = await exited;
  } catch (error) {
    failure =
      error instanceof Error
        ? error
        : new Error("Renderer stage failed", { cause: error });
  } finally {
    clearInterval(monitor);
    rendererOutput = await renderer.output;
    clearTimeout(timer);
    await monitoring;
  }
  const oomKills = containerOomKills(
    renderer.observation?.(),
    readTelemetry?.(),
  );
  if (oomKills !== undefined) config.observeContainerOomKills?.(oomKills);
  failure ??= monitorFailure;
  const stopRequested = state.stopping !== undefined;
  let cleanupFailure: RendererCleanupDeferred | undefined;
  try {
    if (
      !state.closed ||
      state.uncertain ||
      state.stopping ||
      renderer.releaseOutput
    )
      await requestStop(state.closed && !state.uncertain);
    await renderer.releaseOutput?.();
  } catch (error) {
    cleanupFailure = new RendererCleanupDeferred(
      "Renderer stage cleanup could not be verified",
      { cause: error },
    );
  } finally {
    if (!state.closed) renderer.process.kill("SIGKILL");
  }
  if (cleanupFailure !== undefined) throw cleanupFailure;
  assertRenderActive(database, job.id, lifecycle?.generation);
  if (failure !== undefined) throw failure;
  if (!state.timedOut && !stopRequested)
    assertRendererOutput(rendererOutput, exitCode, config);
  if (
    config.outputMonitored &&
    exitCode === 0 &&
    !state.timedOut &&
    !stopRequested
  )
    await inspectOutputTree(config, staging);
  return {
    exitCode,
    timedOut: state.timedOut,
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
