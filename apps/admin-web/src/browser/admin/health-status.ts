import type {
  HealthComponent,
  HealthComponents,
} from "../../../../../deploy/scripts/worker-health.mjs";
import type { AdminMessage } from "../../admin-messages.js";
import { resourceReasonMessages } from "./resource-status.js";
import type { AdminView } from "./view.js";

const stateMessages: Readonly<Record<string, AdminMessage>> = {
  running: "running",
  idle: "standbyStartsOnRequest",
  starting: "starting",
  stopped: "healthStopped",
  failed: "failed",
  unavailable: "unavailable",
  paused: "paused",
  draining: "waitingForRunningJobsToFinish",
  ready: "running",
  unverified: "healthUnverified",
};
const intakeMessages: Readonly<Record<string, AdminMessage>> = {
  accepting: "healthAccepting",
  blocked: "healthNotAccepting",
  unavailable: "unavailable",
};
const startMessages: Readonly<Record<string, AdminMessage>> = {
  ready: "resourceReady",
  blocked: "unavailable",
  held: "healthHeld",
  busy: "healthBusy",
  idle: "healthIdle",
  unavailable: "unavailable",
};
const reasonMessages: Readonly<Record<string, AdminMessage>> = {
  ...resourceReasonMessages,
  activation_wait: "workerActivationWait",
  health_outdated: "healthOutdated",
  measurement_outdated: "healthOutdated",
  status_unreadable: "couldNotVerifyStatus",
  maintenance: "maintenance",
  resource_shortage: "shortageLimit",
  queue_full: "healthQueueFull",
  configuration: "healthConfiguration",
  worker_paused: "paused",
  worker_draining: "waitingForRunningJobsToFinish",
  worker_unavailable: "healthWorkerUnavailable",
  docker_unavailable: "healthDockerUnavailable",
  output_unavailable: "healthOutputUnavailable",
};

/** Shows each state on its own, so that a normal standby, a fault and an
 * unknown value are not mixed up. */
export function healthStatus(
  { adminMessage: t, esc }: Pick<AdminView, "adminMessage" | "esc">,
  health: HealthComponents | null,
): string {
  if (!health) return `<p class="muted">${esc(t("healthUnreadable"))}</p>`;
  const locale = document.documentElement.lang || "en";
  const describe = (
    { state, reason, reasons = [], checkedAt }: HealthComponent,
    labels: Readonly<Record<string, AdminMessage>>,
    storageLow: AdminMessage = "resourceWaitStorageLow",
  ) =>
    [
      // The resource reasons already say that renders are waiting.
      state === "waiting" && reasons.length
        ? ""
        : t(labels[state] ?? "couldNotVerify"),
      ...[...(reason === undefined ? [] : [reason]), ...reasons].map((code) =>
        t(
          code === "storage_low"
            ? storageLow
            : (reasonMessages[code] ?? "unknown"),
        ),
      ),
      checkedAt === undefined ? "" : new Date(checkedAt).toLocaleString(locale),
    ]
      .filter(Boolean)
      .join(" · ");
  const service = (component: HealthComponent) =>
    describe(component, stateMessages);
  const rows: [string, string][] = [
    [t("rendererApi"), service(health.api)],
    [t("adminApi"), service(health.authentication)],
    ...(health.gateway
      ? [["Gateway", service(health.gateway)] satisfies [string, string]]
      : []),
    [t("worker"), service(health.worker)],
    ["Docker", service(health.docker)],
    [
      t("healthJobIntake"),
      describe(health.jobIntake, intakeMessages, "healthStorageLow"),
    ],
    [t("healthRenderStart"), describe(health.renderStart, startMessages)],
    [
      t("healthMetrics"),
      health.metrics.enabled
        ? `${t("enabled")} · ${t("healthMetricsHostOnly")}`
        : t("disabled"),
    ],
  ];
  return `<dl class="details">${rows.map(([name, value]) => `<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>`;
}
