// Keep setup advice in setup reviews and in the unmodified API response.
export function systemFinding(finding) {
  return finding?.code !== "start_memory_below_render_limit";
}

// Active jobs alone do not mean a render is waiting to start.
export function staleReadingMessage({ jobs, rendering, health }) {
  return (Array.isArray(jobs) &&
    jobs.some((row) => row?.status === "queued" && row.count > 0)) ||
    rendering?.queues?.render?.depth > 0 ||
    health?.renderStart?.reasons?.includes?.("measurement_outdated")
    ? "resourceQueuedStale"
    : "resourceStale";
}

// The Worker measures again on demand. Queue and health reads can race.
export function idleMeasurement(status) {
  const { rendering, health, jobs } = status;
  const admission = rendering?.admission;
  return (
    admission?.fresh === false &&
    rendering.state === "idle" &&
    health?.renderStart?.state === "idle" &&
    !rendering.shortageLimit?.active &&
    !health.renderStart.reasons?.length &&
    !admission.reasons?.length &&
    admission.waitSeconds == null &&
    !admission.blockedSince &&
    Array.isArray(jobs) &&
    !jobs.some(
      (row) =>
        ["queued", "validating", "running"].includes(row?.status) &&
        row.count > 0,
    ) &&
    !Object.values(rendering.queues ?? {}).some((queue) => queue?.depth > 0)
  );
}

const messages = {
  start_memory_exceeds_host: "resourceStartMemoryExceedsHost",
  start_memory_exceeds_cgroup: "resourceStartMemoryExceedsCgroup",
  render_memory_exceeds_host: "resourceRenderMemoryExceedsHost",
  start_memory_below_render_limit: "resourceStartMemoryBelowRenderLimit",
  swap_missing: "resourceSwapMissing",
  free_storage_exceeds_capacity: "resourceFreeStorageExceedsCapacity",
};
export const pressureLimitMessages = {
  memory_psi_relaxed: "memoryPsiLimit",
  io_psi_relaxed: "ioPsiLimit",
};

/** The text for one finding of reviewResourceSettings() in the reader's
 * language. `text` returns the catalog entry for a key. */
export function resourceFindingText({ code, requiredBytes, totalBytes }, text) {
  if (Object.hasOwn(pressureLimitMessages, code))
    return `${text(pressureLimitMessages[code])}: ${text("psiLimitRisk")}`;
  if (!Object.hasOwn(messages, code)) return "";
  const mib = (bytes) => `${Math.floor(bytes / 1024 ** 2)} MiB`;
  return (
    text(messages[code]) +
    (requiredBytes === undefined
      ? ""
      : ` (${mib(requiredBytes)} / ${mib(totalBytes)})`)
  );
}
