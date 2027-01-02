import type { HealthComponents } from "../../deploy/scripts/worker-health.mjs";

export function runningHealth(): HealthComponents {
  return {
    checkedAt: new Date().toISOString(),
    api: { state: "running" },
    authentication: { state: "running" },
    worker: { state: "running" },
    docker: { state: "running" },
    metrics: { enabled: false, access: "host-administrator" },
    jobIntake: { state: "accepting" },
    renderStart: { state: "ready" },
  };
}
