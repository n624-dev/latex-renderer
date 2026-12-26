import { statusBadge } from "../status.js";
import { formatDate } from "../format.js";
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
      checkedAt === undefined ? "" : formatDate(checkedAt, locale),
    ]
      .filter(Boolean)
      .join(" · ");
  const row = (
    label: string,
    component: HealthComponent,
    labels = stateMessages,
    storageLow?: AdminMessage,
  ) => {
    const icon = ["running", "ready", "accepting", "busy"].includes(
      component.state,
    )
      ? "success"
      : component.state === "idle"
        ? "info"
        : component.state === "failed"
          ? "failed"
          : "warning";
    return `<tr role="row"><td class="main" role="cell">${esc(label)}</td><td role="cell">${statusBadge(icon, describe(component, labels, storageLow))}</td></tr>`;
  };
  const services: [string, HealthComponent][] = [
    [t("rendererApi"), health.api],
    [t("adminApi"), health.authentication],
    [t("worker"), health.worker],
    ["Docker", health.docker],
  ];
  if (health.gateway) services.push(["Gateway", health.gateway]);
  const problem = services.some(
    ([, item]) => !["running", "ready", "idle"].includes(item.state),
  );
  const table = (body: string) =>
    `<table class="list" role="table"><tbody role="rowgroup">${body}</tbody></table>`;
  const metrics = health.metrics.enabled
    ? `${t("enabled")} · ${t("healthMetricsHostOnly")}`
    : t("disabled");
  const entries = services.map(([name, item]) => row(name, item)).join("");
  const summary = [...new Set(services.map(([, item]) => item.state))]
    .map(
      (state) =>
        t(stateMessages[state] ?? "unknown") +
        " " +
        String(services.filter(([, item]) => item.state === state).length),
    )
    .join(" · ");
  const states = table(
    entries +
      `<tr role="row"><td class="main" role="cell">${esc(t("healthMetrics"))}</td><td role="cell">${esc(metrics)}</td></tr>`,
  );
  return (
    table(
      row(
        t("healthJobIntake"),
        health.jobIntake,
        intakeMessages,
        "healthStorageLow",
      ) + row(t("healthRenderStart"), health.renderStart, startMessages),
    ) +
    `<details data-service-list${problem ? " open" : ""}><summary>${esc(t("service"))} · ${esc(summary)}</summary>${states}</details>`
  );
}
