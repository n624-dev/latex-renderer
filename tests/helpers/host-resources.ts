import type { HostResources } from "../../deploy/scripts/host-resources.mjs";

/** Host readings without real load. Pressure is given in percent. */
export function hostResources(
  availableBytes: number | null,
  {
    memory = 0,
    io = 0,
    ...overrides
  }: { memory?: number; io?: number } & Partial<
    Pick<HostResources, "memoryPsi" | "ioPsi" | "cgroup" | "storage">
  > = {},
): HostResources {
  return {
    memory: { availableBytes, totalBytes: 16 * 1024 ** 3, swapTotalBytes: 0 },
    memoryPsi: { status: "ok", percent: memory },
    ioPsi: { status: "ok", percent: io },
    cgroup: {
      status: "unsupported",
      limitBytes: null,
      availableBytes: null,
      highBytes: null,
      memoryPsiPercent: null,
      ioPsiPercent: null,
      oomKills: null,
    },
    storage: [],
    ...overrides,
  };
}
