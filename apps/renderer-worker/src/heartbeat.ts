import {
  writeWorkerHealth,
  writeWorkerMetrics,
  type ContainerEngineState,
} from "../../../deploy/scripts/worker-health.mjs";
import type { RendererDatabase } from "@latex-renderer/database";
import { nowIso } from "@latex-renderer/shared";
import type { RendererOutputState } from "../../../deploy/scripts/renderer-output-settings.mjs";

export function startWorkerHeartbeat(
  database: RendererDatabase,
  workerId: string,
  healthFile?: string,
  readOutput?: () => RendererOutputState | undefined,
  readEngine?: () => ContainerEngineState | undefined,
  readMetrics?: () => Readonly<Record<string, unknown>>,
): (() => void) & { refresh?: () => void } {
  let healthWriteFailed = false;
  let metricsWriteFailed = false;
  const heartbeat = (stopping = false) => {
    const at = nowIso();
    const output = readOutput?.();
    database.settings.upsert(
      "worker_heartbeat",
      { workerId, at, stopping, ...(output && { output }) },
      workerId,
      at,
    );
    if (healthFile) {
      try {
        writeWorkerHealth(healthFile, {
          at,
          stopping,
          mode: database.settings.value<string>("worker_mode", "running"),
          queues: database.worker.queueStatus(at),
          ...(output && { output }),
          engine: readEngine?.(),
        });
        healthWriteFailed = false;
      } catch {
        // A passive status record is not part of the job/lease heartbeat.
        // Keep processing, report once until recovery, and let stale health
        // become unavailable instead of presenting it as current.
        if (!healthWriteFailed)
          console.error(
            JSON.stringify({ event: "renderer_worker.passive_health_failed" }),
          );
        healthWriteFailed = true;
      }
      if (readMetrics) {
        try {
          writeWorkerMetrics(healthFile, { at, stopping, ...readMetrics() });
          metricsWriteFailed = false;
        } catch {
          // Outdated counters disappear from the output. Rendering continues.
          if (!metricsWriteFailed)
            console.error(
              JSON.stringify({ event: "renderer_worker.metrics_failed" }),
            );
          metricsWriteFailed = true;
        }
      }
    }
  };

  heartbeat();
  const refresh = () => {
    try {
      heartbeat();
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "renderer_worker.heartbeat_failed",
          message:
            error instanceof Error ? error.message : "Unknown heartbeat error",
        }),
      );
    }
  };
  const timer = setInterval(refresh, 10_000);
  timer.unref();

  return Object.assign(
    () => {
      clearInterval(timer);
      heartbeat(true);
    },
    { refresh },
  );
}
