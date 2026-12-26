import type { RendererDatabase } from "@latex-renderer/database";
import type { StageEvidence } from "@latex-renderer/contracts";

type Observation = ReturnType<
  RendererDatabase["jobs"]["stageObservations"]
>[number];
const stageMs = {
  unit: "ms",
  scope: "worker_stage",
  origin: "worker",
} as const;
const counter = {
  unit: "bytes",
  scope: "container_cumulative",
  origin: "cgroup",
} as const;
const snapshot = { ...counter, scope: "container_at_boundary" } as const;
const limit = {
  unit: "bytes",
  scope: "requested_container_limit",
  origin: "worker",
} as const;

// These keys describe the existing observation fields, including both the
// worker's last cgroup poll and the samples taken at Runtime phase boundaries.
export const measurements = {
  queueWaitMs: { ...stageMs, scope: "enqueue_to_claim" },
  rendererMs: stageMs,
  validationMs: stageMs,
  publicationMs: stageMs,
  sourcePrepareMs: stageMs,
  runtimePhaseSeconds: {
    unit: "s",
    scope: "phase_wall_clock",
    origin: "runtime",
  },
  sampledAtEpochSeconds: {
    unit: "unix_s",
    scope: "phase_boundary",
    origin: "runtime",
  },
  sampledAt: { unit: "iso8601", scope: "last_worker_poll", origin: "worker" },
  memoryPeakBytes: { ...counter, scope: "container_high_water" },
  cpuUsageUs: { ...counter, unit: "us" },
  oomKills: { ...counter, unit: "count" },
  ioReadBytes: counter,
  ioWriteBytes: counter,
  temporaryAllocatedBytes: {
    ...snapshot,
    scope: "tmp_and_output_at_boundary",
    origin: "runtime",
  },
  memoryAnonBytes: snapshot,
  memoryFileBytes: { ...snapshot, scope: "file_including_shmem_at_boundary" },
  memoryShmemBytes: snapshot,
  memoryBytes: limit,
  memoryAndSwapBytes: limit,
  temporaryBytes: { ...limit, scope: "requested_tmp_mount_limit" },
  cpus: { ...limit, unit: "cpu" },
  pids: { ...limit, unit: "count" },
} as const;

export function stageEvidence(
  record: Observation,
  durations: Record<string, number | null>,
) {
  const { telemetry, containerSample } = record;
  const missing: StageEvidence["missing"] = {};
  for (const field of [
    "queueWaitMs",
    "rendererMs",
    "validationMs",
    "publicationMs",
    "sourcePrepareMs",
  ] as const)
    if (record[field] === null) missing[field] = "not_recorded";
  if (!telemetry?.containerLimits) missing.containerLimits = "not_recorded";
  const unavailable = telemetry?.telemetryTruncated
    ? "stream_truncated"
    : "no_sample";
  function sample(
    path: string,
    value: unknown,
    reason: "no_sample" | "stream_truncated",
  ) {
    if (!value || typeof value !== "object") missing[path] = reason;
    else
      for (const [key, count] of Object.entries(value))
        if (count === null) missing[path + "." + key] = "counter_unavailable";
  }
  sample("containerSample", containerSample, "no_sample");
  const boundaries: Record<string, unknown> =
    telemetry?.runtimeBoundarySamples ?? {};
  for (const [phase, duration] of Object.entries(durations)) {
    if (duration === null)
      missing["runtimePhaseSeconds." + phase] = unavailable;
    sample("runtimeBoundarySamples." + phase, boundaries[phase], unavailable);
  }
  return {
    conditions: telemetry?.conditions ?? null,
    telemetryTruncated: telemetry?.telemetryTruncated ?? null,
    missing,
  };
}
