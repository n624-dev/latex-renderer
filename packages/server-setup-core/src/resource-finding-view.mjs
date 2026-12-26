const messages = {
  start_memory_exceeds_host: "resourceStartMemoryExceedsHost",
  start_memory_exceeds_cgroup: "resourceStartMemoryExceedsCgroup",
  render_memory_exceeds_host: "resourceRenderMemoryExceedsHost",
  start_memory_below_render_limit: "resourceStartMemoryBelowRenderLimit",
  swap_missing: "resourceSwapMissing",
  free_storage_exceeds_capacity: "resourceFreeStorageExceedsCapacity",
};
const limits = {
  memory_psi_relaxed: "memoryPsiLimit",
  io_psi_relaxed: "ioPsiLimit",
};

/** The text for one finding of reviewResourceSettings() in the reader's
 * language. `text` returns the catalog entry for a key. */
export function resourceFindingText({ code, requiredBytes, totalBytes }, text) {
  if (limits[code]) return `${text(limits[code])}: ${text("psiLimitRisk")}`;
  const mib = (bytes) => `${Math.floor(bytes / 1024 ** 2)} MiB`;
  return (
    text(messages[code]) +
    (requiredBytes === undefined
      ? ""
      : ` (${mib(requiredBytes)} / ${mib(totalBytes)})`)
  );
}
