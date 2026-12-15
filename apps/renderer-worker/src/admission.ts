import { readFileSync } from "node:fs";
import { formatHostResourceWait } from "@latex-renderer/contracts/host-resource-wait";

export interface HostResources {
  availableBytes: number | null;
  memoryStallPercent: number;
  ioStallPercent: number;
}
export function assessHostResources(
  resources: HostResources,
  minimumBytes: number,
) {
  if (resources.availableBytes === null) return "metrics_unavailable";
  if (resources.availableBytes < minimumBytes) return "memory_low";
  if (resources.memoryStallPercent >= 10) return "memory_pressure";
  if (resources.ioStallPercent >= 50) return "io_pressure";
  return "ready";
}
export function readHostResources(): HostResources {
  let availableBytes: number | null = null;
  try {
    const match = /^MemAvailable:\s+(\d+) kB$/m.exec(
      readFileSync("/proc/meminfo", "utf8"),
    );
    if (match !== null && Number.isSafeInteger(Number(match[1]) * 1024))
      availableBytes = Number(match[1]) * 1024;
  } catch {
    /* Unknown is not spare capacity. */
  }
  const stall = (kind: string) => {
    try {
      return Number(
        /^full avg10=([\d.]+)/m.exec(
          readFileSync(`/proc/pressure/${kind}`, "utf8"),
        )?.[1] ?? 0,
      );
    } catch {
      return 0; /* PSI is optional on older kernels. */
    }
  };
  return {
    availableBytes,
    memoryStallPercent: stall("memory"),
    ioStallPercent: stall("io"),
  };
}

// Stores the reason code and numbers rather than a sentence in one language.
// Each client renders the record in its display language. A ready state is not
// stored, so it has no message.
export function resourceWaitMessage(
  state: ReturnType<typeof assessHostResources>,
  resources: HostResources,
  requiredBytes: number,
  longWait: boolean,
): string {
  if (state === "ready") return "";
  return formatHostResourceWait({
    reason: state,
    availableMiB:
      resources.availableBytes === null
        ? null
        : Math.floor(resources.availableBytes / 1024 ** 2),
    requiredMiB: Math.ceil(requiredBytes / 1024 ** 2),
    longWait,
  });
}
