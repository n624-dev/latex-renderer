import {
  readHttpServicesSnapshot,
  type HttpServicesSnapshot,
} from "../../../deploy/scripts/http-services.mjs";
import {
  readPassiveWorkerHealth,
  type WorkerHealth,
} from "../../../deploy/scripts/worker-health.mjs";
import type { ClientDistribution } from "./client-distribution.js";
import type { WebConfig } from "./config.js";

export interface StatusSnapshot {
  api: boolean;
  rendering: boolean;
  downloads: boolean;
  checkedAt: string;
  apiIdle?: boolean;
  workerReason?: WorkerHealth["reason"];
}
export type StatusProbe = () => Promise<StatusSnapshot>;
interface ProbeDependencies {
  services?: () => HttpServicesSnapshot | Promise<HttpServicesSnapshot>;
  worker?: () => WorkerHealth | Promise<WorkerHealth>;
}
// Every visitor sees the same snapshot for this long after a probe settles.
const statusSnapshotTtlMs = 5_000;
// The unit query (5 s) and the passive worker read (3 s + 4 s) carry their own
// limits; HTTP health checks add the configured probe timeout.
const statusProbeFixedLimitsMs = 12_000;
// Concurrent requests share the probe in flight instead of starting their own.
// A probe that has not settled within deadlineMs is reported as unavailable,
// and a later request starts a new one.
function shareStatusProbe(probe: StatusProbe, deadlineMs: number): StatusProbe {
  let latest: Promise<StatusSnapshot> | undefined,
    startedAt = 0,
    settledAt: number | undefined;
  return () => {
    const now = Date.now(),
      age = now - (settledAt ?? startedAt),
      limit = settledAt === undefined ? deadlineMs : statusSnapshotTtlMs;
    if (latest && age >= 0 && age < limit) return latest;
    const current = withDeadline(probe(), deadlineMs);
    const settle = () => {
      if (latest === current) settledAt = Date.now();
    };
    latest = current;
    startedAt = now;
    settledAt = undefined;
    current.then(settle, settle);
    return current;
  };
}
function withDeadline(
  snapshot: Promise<StatusSnapshot>,
  deadlineMs: number,
): Promise<StatusSnapshot> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      resolve({
        api: false,
        rendering: false,
        downloads: false,
        checkedAt: new Date().toISOString(),
      });
    }, deadlineMs);
    timer.unref();
    snapshot.then(resolve, reject).finally(() => {
      clearTimeout(timer);
    });
  });
}

// Only an explicit stop replaces the app shell during a rolling update.
export async function appAvailable(
  config: Pick<WebConfig, "renderingHealthUrl" | "statusProbeTimeoutMs">,
) {
  try {
    const response = await fetch(
      new URL("/auth/config", config.renderingHealthUrl),
      {
        signal: AbortSignal.timeout(config.statusProbeTimeoutMs),
        redirect: "error",
      },
    );
    void response.body?.cancel().catch(() => {});
    return !(
      response.ok && response.headers.get("X-Renderer-Access") === "stopped"
    );
  } catch {
    return true;
  }
}

export function createStatusProbe(
  config: WebConfig,
  distribution: ClientDistribution,
  dependencies: ProbeDependencies = {},
): StatusProbe {
  return shareStatusProbe(async () => {
    const snapshot = await (
      dependencies.services ?? readHttpServicesSnapshot
    )();
    const downloads =
      distribution.archive.byteLength > 0 &&
      distribution.manifest.byteLength > 0 &&
      distribution.installer.byteLength > 0;
    if (snapshot.managed) {
      const api = snapshot.services.find(
        (entry) => entry.service === "latex-renderer-api.service",
      );
      const admin = snapshot.services.find(
        (entry) => entry.service === "latex-renderer-admin-api.service",
      );
      const [apiHealthy, rendering, worker] = await Promise.all([
        api?.state === "running"
          ? healthy("http://127.0.0.1:3100/health", config.statusProbeTimeoutMs)
          : Promise.resolve(api?.state === "idle"),
        admin?.state === "running"
          ? healthy(config.renderingHealthUrl, config.statusProbeTimeoutMs)
          : false,
        admin?.state === "idle"
          ? (dependencies.worker ?? readPassiveWorkerHealth)()
          : undefined,
      ]);
      return {
        api: apiHealthy,
        rendering: worker?.operational ?? rendering,
        ...(worker?.reason && { workerReason: worker.reason }),
        downloads,
        checkedAt: new Date().toISOString(),
        apiIdle: api?.state === "idle",
      };
    }
    // Ordinary local development has no systemd listeners or runtime health file.
    const [api, rendering] = await Promise.all([
      healthy(
        new URL("/api/v1/health", config.publicOrigin).toString(),
        config.statusProbeTimeoutMs,
      ),
      healthy(config.renderingHealthUrl, config.statusProbeTimeoutMs),
    ]);
    return { api, rendering, downloads, checkedAt: new Date().toISOString() };
  }, statusProbeFixedLimitsMs + config.statusProbeTimeoutMs);
}
async function healthy(url: string, timeoutMs: number): Promise<boolean> {
  try {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: "application/json" },
    });
    return response.ok;
  } catch {
    return false;
  }
}
