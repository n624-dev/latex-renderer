import type { RendererStageTelemetry } from "@latex-renderer/contracts";
import type { ContainerObservation } from "./container-memory.js";

// Upper bounds in seconds. The default Job timeout is 420 seconds.
const jobDurationBounds = [5, 15, 30, 60, 120, 300, 600, 1800] as const;
const jobResults = [
  "succeeded",
  "failed",
  "timeout",
  "canceled",
  "rejected",
] as const;
type JobResult = (typeof jobResults)[number];

/** Counters of one Worker process for the optional metrics output. They are
 * kept in memory only and start at zero with every process. `clock` returns
 * monotonic milliseconds. */
export function createWorkerMetrics(
  clock: () => number,
  startedAt = Date.now(),
) {
  let waitedMs = 0;
  let waitingSince: number | undefined;
  let oomContainers: number | undefined;
  const jobs = Object.fromEntries(
    jobResults.map((result) => [
      result,
      { buckets: jobDurationBounds.map(() => 0), sum: 0, count: 0 },
    ]),
  ) as Record<JobResult, { buckets: number[]; sum: number; count: number }>;
  const elapsedWait = () =>
    waitingSince === undefined ? 0 : Math.max(0, clock() - waitingSince);

  return {
    /** Host resources hold back every queued render from now on. */
    waitStarted() {
      waitingSince ??= clock();
    },
    waitEnded() {
      waitedMs += elapsedWait();
      waitingSince = undefined;
    },
    jobFinished(status: string | undefined, elapsedMs: number) {
      const result = jobResults.find((item) => item === status);
      if (result === undefined) return;
      const seconds = Math.max(0, elapsedMs) / 1000;
      const job = jobs[result];
      job.sum += seconds;
      job.count += 1;
      jobDurationBounds.forEach((bound, index) => {
        if (seconds <= bound)
          job.buckets[index] = (job.buckets[index] ?? 0) + 1;
      });
    },
    /** `oomKills` is the kernel's own count for one render container. */
    containerFinished(oomKills: number) {
      oomContainers = (oomContainers ?? 0) + (oomKills > 0 ? 1 : 0);
    },
    read() {
      return {
        startTimeSeconds: startedAt / 1000,
        resourceWaitSeconds: Math.round(waitedMs + elapsedWait()) / 1000,
        // Without a readable kernel counter the number is unknown, not zero.
        ...(oomContainers !== undefined && { oomContainers }),
        jobDurationBounds,
        jobDurations: Object.fromEntries(
          jobResults.map((result) => [
            result,
            {
              ...jobs[result],
              sum: Math.round(jobs[result].sum * 1000) / 1000,
            },
          ]),
        ),
      };
    },
  };
}

/** The highest OOM kill count that the kernel reported for one container, or
 * undefined without a readable count. An exit code is not evidence. */
export function containerOomKills(
  observation: ContainerObservation | undefined,
  telemetry: RendererStageTelemetry | undefined,
): number | undefined {
  const counts = [
    observation?.oomKills,
    ...Object.values(telemetry?.runtimeBoundarySamples ?? {}).map(
      ({ oomKills }) => oomKills,
    ),
  ].filter((count) => typeof count === "number");
  return counts.length ? Math.max(...counts) : undefined;
}
