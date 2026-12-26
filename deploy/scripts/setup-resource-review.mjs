import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { setupSettingsView } from "../../packages/server-setup-core/src/index.mjs";
import {
  readHostResources,
  reviewResourceSettings,
} from "./host-resources.mjs";

/** Warnings about a reviewed or installed configuration. They never block. */
export function setupReviewWarnings(shadowed, review, overrides, read) {
  return [
    ...shadowed.map(({ name }) => ({
      code: "HOST_VALUE_SHADOWED",
      setting: name,
    })),
    ...setupResourceFindings(review, overrides, read).map(
      ({ code, ...finding }) => ({
        code: code.toUpperCase(),
        ...finding,
      }),
    ),
  ];
}

/** Work that setup cannot do because it happens in a Cloudflare account. */
export function setupExternalSteps({ deployment }) {
  // Hosts set up before managed ingress have no ingress review.
  const { mode } = deployment.ingress ?? deployment.authentication.deployment;
  if (mode !== "cloudflare") return [];
  return [
    "configure-public-dns-and-https",
    "configure-and-run-tunnel-connector",
    ...(deployment.authentication.authentication.backend === "cloudflare-access"
      ? ["configure-access-applications-and-audiences"]
      : []),
  ];
}

/** Compares the reviewed settings with the capacity of this host. The result
 * only informs the administrator and never changes a setting. */
export function setupResourceFindings(
  review,
  overrides,
  read = readHostResources,
) {
  const settings = Object.fromEntries(
    setupSettingsView(review, overrides).map(({ name, effective }) => [
      name,
      effective,
    ]),
  );
  // The data directory does not exist before the initial setup.
  let path = review.runtime.storageRoot;
  while (path !== dirname(path) && !existsSync(path)) path = dirname(path);
  const { memory, cgroup, storage } = read({
    storage: [{ role: "data", path }],
  });
  return reviewResourceSettings(
    {
      startMemoryBytes: settings["runtime.minimumAvailableMemoryBytes"],
      maximumMemoryBytes: settings["runtime.maximumMemoryBytes"],
      maximumSwapBytes: settings["runtime.maximumSwapBytes"],
      minFreeStorageBytes: settings["runtime.minFreeStorageBytes"],
      psi: {
        memory: settings["operator.memoryPsiLimitPercent"],
        io: settings["operator.ioPsiLimitPercent"],
      },
    },
    {
      totalBytes: memory.totalBytes,
      swapTotalBytes: memory.swapTotalBytes,
      cgroupLimitBytes: cgroup.limitBytes,
      storageTotalBytes: storage[0]?.totalBytes ?? null,
    },
  );
}
