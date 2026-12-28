import { SERVER_IDLE_DEFAULTS } from "../../packages/server-setup-core/src/idle-review.mjs";

export const setupRuntimeUnits = [
  "latex-renderer-status.socket",
  "latex-renderer-api.service",
  "latex-renderer-admin-api.service",
  "latex-renderer-remote-mcp.service",
  "latex-renderer-internal-api.service",
  "latex-renderer-worker.service",
  "latex-renderer-web.service",
  "latex-renderer-standalone-gateway.service",
];
export const setupIngressUnit = "latex-renderer-ingress.service";
export const setupMaintenanceUnits = [
  "backup",
  "audit-export",
  "cleanup",
  "image-log-cleanup",
  "image-operation-watchdog",
  "image-refresh",
  "update-refresh",
  "update-recovery-gc",
]
  .map((name) => `latex-renderer-${name}.timer`)
  .concat("latex-renderer-backup-control.socket");
export const setupManagerUnits = Object.freeze([
  "latex-renderer-image-manager.service",
  "latex-renderer-update-manager.service",
]);

export function installationSetupUnits(
  kind,
  review,
  idleChanged = false,
  previewPolicyChanged = false,
) {
  const first = kind === "initial";
  const idle = review.idle ?? SERVER_IDLE_DEFAULTS;
  // Hosts set up before managed ingress have no ingress review.
  const { authentication, ingress } = review.deployment;
  return [
    ...(first || idleChanged
      ? setupManagerUnits
      : previewPolicyChanged
        ? ["latex-renderer-image-manager.service"]
        : []),
    ...((ingress ?? authentication.deployment).mode === "standalone"
      ? [...setupRuntimeUnits, ...(ingress ? [setupIngressUnit] : [])]
      : setupRuntimeUnits.filter(
          (unit) => !unit.includes("standalone-gateway"),
        )),
    ...(first ? setupMaintenanceUnits : []),
    ...(first && idle.workerEnabled
      ? ["latex-renderer-worker-reconcile.timer"]
      : []),
    ...(first && idle.runtimeMode === "compact"
      ? ["latex-renderer-engine-idle.timer"]
      : []),
  ];
}
