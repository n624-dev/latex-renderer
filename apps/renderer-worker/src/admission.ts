import {
  resourceMeasurementGapMs,
  type RendererDatabase,
} from "@latex-renderer/database";
import { nowIso } from "@latex-renderer/shared";
import { formatHostResourceWait } from "@latex-renderer/contracts/host-resource-wait";
import {
  createResourceMonitor,
  readHostResources,
  reviewResourceSettings,
  type AdmissionSnapshot,
  type ResourceAssessment,
  type ResourceNeed,
} from "../../../deploy/scripts/host-resources.mjs";
import {
  parsePsiLimit,
  PSI_LIMIT_DEFAULTS,
  type PsiLimit,
} from "../../../packages/server-setup-core/src/psi-limit.mjs";
import type { WorkerConfig } from "./config.js";

export { readHostResources };
export type AdmissionState = ResourceAssessment["state"];
type StorageNeed = NonNullable<ResourceNeed["storage"]>;

const admissionKey = "worker_admission";
const blockedRefreshMs = 10_000;
const readyRefreshMs = 60_000;

/** Administrator overrides apply without a Worker restart. */
export function effectivePsiLimits(
  database: Pick<RendererDatabase, "settings">,
  configured: WorkerConfig["psiLimits"] = PSI_LIMIT_DEFAULTS,
): { memory: PsiLimit; io: PsiLimit } {
  const override = (
    key: "renderer_memory_psi_limit_percent" | "renderer_io_psi_limit_percent",
    fallback: PsiLimit,
  ) => {
    try {
      const value = database.settings.value<unknown>(key, undefined);
      const limit = parsePsiLimit(value);
      return limit === value && limit !== undefined ? limit : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    memory: override("renderer_memory_psi_limit_percent", configured.memory),
    io: override("renderer_io_psi_limit_percent", configured.io),
  };
}

export function createWorkerResourceMonitor(
  database: RendererDatabase,
  config: WorkerConfig,
  read: typeof readHostResources,
) {
  let containerParent: string | undefined;
  config.observeContainerCgroup = (directory) => {
    containerParent = directory;
  };
  return createResourceMonitor({
    read: () =>
      read({
        containerParent,
        storage: [
          { role: "data", path: config.storageRoot, checkWritable: true },
          ...(config.dockerStorageRoot === undefined
            ? []
            : [{ role: "docker" as const, path: config.dockerStorageRoot }]),
        ],
      }),
    limits: () => effectivePsiLimits(database, config.psiLimits),
    previous: storedAdmission(database),
  });
}

/** A deferred attempt can still grow to its hard limits. Admit one unrelated
 * render only if fresh measurements cover both attempts, without relying on
 * the ordinary admission policy's tolerance of unknown readings. */
export function coversDeferredRender(
  monitor: ReturnType<typeof createWorkerResourceMonitor>,
  config: WorkerConfig,
  memoryCeiling: number,
  minimumMemory: number,
) {
  const needed =
    2 *
    (Math.max(memoryCeiling, minimumMemory) + (config.maximumSwapBytes ?? 0));
  if (!Number.isSafeInteger(needed)) return false;
  const { data, docker } = storageNeeds(config).render;
  if (!data || !docker) return false;
  monitor.sample(0);
  const result = monitor.assess({
    memoryBytes: needed,
    storage: {
      data: { bytes: 2 * data.bytes, inodes: 2 * data.inodes },
      docker: { bytes: 2 * docker.bytes, inodes: 2 * docker.inodes },
    },
  });
  return (
    result.state === "ready" &&
    result.cgroup.status === "ok" &&
    result.cgroup.availableBytes !== null &&
    result.cgroup.availableBytes >= needed &&
    result.storage.some((s) => s.roles.includes("data")) &&
    result.storage.some((s) => s.roles.includes("docker")) &&
    result.storage.every(
      (s) => s.result === "met" && s.availableInodes !== null,
    )
  );
}

/** Free space that one piece of work can use. It never exceeds the reserve
 * that was already required when the Job was accepted. */
export function storageNeeds(config: WorkerConfig): {
  render: StorageNeed;
  auxiliary: StorageNeed;
} {
  const reserve = config.minFreeStorageBytes ?? Number.MAX_SAFE_INTEGER;
  const outputEntries =
    config.maxOutputFileCount + config.maxOutputDirectoryCount;
  // Docker keeps the container's metadata and log outside the data directory.
  const docker = { bytes: Math.min(reserve, 64 * 1024 ** 2), inodes: 256 };
  return {
    render: {
      // The extracted Source, the staged output and its published copy.
      data: {
        bytes: Math.min(
          reserve,
          config.maxExtractedBytes +
            2 * config.maxOutputBytes +
            config.maxLogBytes,
        ),
        inodes: config.maxZipEntries + 2 * outputEntries,
      },
      docker,
    },
    auxiliary: {
      data: {
        bytes: Math.min(reserve, config.maxOutputBytes),
        inodes: outputEntries,
      },
      docker,
    },
  };
}

// Stores only the stable reason. Measured values would reveal host details to
// general users and would rewrite the row whenever a value changes. A ready
// state is not stored, so it has no message.
export function resourceWaitMessage(
  state: AdmissionState,
  longWait: boolean,
): string {
  return state === "ready"
    ? ""
    : formatHostResourceWait({ reason: state, longWait });
}

function storedAdmission(database: RendererDatabase) {
  try {
    return database.settings.value<Partial<AdmissionSnapshot> | null>(
      admissionKey,
      null,
    );
  } catch {
    return null;
  }
}

/** Publishes measurements for administrators. Changes are stored at once and
 * logged once. Unchanged states only refresh their values now and then. */
export function createAdmissionPublisher(
  database: RendererDatabase,
  settings: Omit<Parameters<typeof reviewResourceSettings>[0], "psi">,
  diagnostic: (record: Readonly<Record<string, unknown>>) => void,
) {
  const previous = storedAdmission(database);
  let blockedSince = previous?.blockedSince ?? null;
  let shortageSince = previous?.shortageSince ?? null;
  let measuredAt = Date.parse(previous?.checkedAt ?? "");
  let publishedKey = "";
  let publishedAt = 0;
  const failing = new Set<string>();
  return (assessment: ResourceAssessment, containerMemoryBytes: number) => {
    const time = Date.parse(assessment.checkedAt);
    const interrupted = !(
      Math.abs(time - measuredAt) <= resourceMeasurementGapMs
    );
    if (assessment.state === "ready" || interrupted) blockedSince = null;
    if (assessment.state !== "ready") blockedSince ??= assessment.checkedAt;
    // Unreadable values also hold work back, but they do not prove a shortage.
    const shortage = assessment.reasons.some(
      (reason) => reason !== "metrics_unavailable",
    );
    if (!shortage || interrupted) shortageSince = null;
    if (shortage) shortageSince ??= assessment.checkedAt;
    measuredAt = time;

    const { state, reasons, memory, memoryPsi, ioPsi, cgroup, storage } =
      assessment;
    const findings = reviewResourceSettings(
      { ...settings, psi: { memory: memoryPsi.limit, io: ioPsi.limit } },
      {
        totalBytes: memory.totalBytes,
        swapTotalBytes: memory.swapTotalBytes,
        cgroupLimitBytes: cgroup.limitBytes,
        storageTotalBytes:
          storage.find(({ roles }) => roles.includes("data"))?.totalBytes ??
          null,
      },
    );
    const summary = {
      state,
      reasons,
      memoryPsi: [memoryPsi.result, memoryPsi.status, memoryPsi.limit],
      ioPsi: [ioPsi.result, ioPsi.status, ioPsi.limit],
      cgroup: [cgroup.result, cgroup.status],
      storage: storage.map(({ roles, result }) => [roles.join("+"), result]),
      findings: findings.map(({ code }) => code),
    };
    const key = JSON.stringify(summary);
    const now = Date.now();
    const refresh = state === "ready" ? readyRefreshMs : blockedRefreshMs;
    if (key === publishedKey && Math.abs(now - publishedAt) < refresh) return;
    if (key !== publishedKey)
      diagnostic({ event: "renderer_worker.admission", ...summary });
    for (const [metric, { status, limit }] of Object.entries({
      memoryPsi,
      ioPsi,
    })) {
      if ((status === "failed" && limit !== "off") === failing.has(metric))
        continue;
      const recovered = failing.delete(metric);
      if (!recovered) failing.add(metric);
      console.error(
        JSON.stringify({
          event: recovered
            ? "renderer_worker.resource_measurement_recovered"
            : "renderer_worker.resource_measurement_failed",
          metric,
        }),
      );
    }
    const snapshot: AdmissionSnapshot = {
      ...assessment,
      blockedSince,
      shortageSince,
      availableBytes: memory.availableBytes,
      requiredBytes: memory.requiredBytes,
      containerMemoryBytes,
      findings,
    };
    database.settings.upsert(admissionKey, snapshot, "system", nowIso());
    publishedKey = key;
    publishedAt = now;
  };
}
