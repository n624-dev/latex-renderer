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

function healthServices(
  t: AdminView["adminMessage"],
  health: HealthComponents,
) {
  const services: [string, HealthComponent][] = [
    [t("rendererApi"), health.api],
    [t("adminApi"), health.authentication],
    [t("worker"), health.worker],
    // Docker sleeps together with an idle Worker, which starts it again.
    [
      "Docker",
      health.docker.state === "unverified" && health.worker.state === "idle"
        ? { ...health.docker, state: "idle" }
        : health.docker,
    ],
  ];
  if (health.gateway) services.push(["Gateway", health.gateway]);
  return services;
}

export function healthIssues(
  t: AdminView["adminMessage"],
  health: HealthComponents | null | undefined,
) {
  if (!health) return [t("healthUnreadable")];
  const issues: string[] = [];
  function check(
    name: string,
    item: HealthComponent,
    labels: typeof stateMessages,
  ) {
    if (
      !["running", "ready", "idle", "busy", "accepting"].includes(item.state)
    ) {
      const state = labels[item.state] ?? "needsAttention";
      issues.push(name + " " + t(state));
    }
  }
  for (const [name, item] of healthServices(t, health))
    check(name, item, stateMessages);
  check(t("healthJobIntake"), health.jobIntake, intakeMessages);
  check(t("healthRenderStart"), health.renderStart, startMessages);
  return issues;
}

/** Shows each state on its own, so that a normal standby, a fault and an
 * unknown value are not mixed up. */
export function healthStatus(
  { adminMessage: t, esc }: Pick<AdminView, "adminMessage" | "esc">,
  health: HealthComponents | null,
): string {
  if (!health) return `<p class="muted">${esc(t("healthUnreadable"))}</p>`;
  const locale = document.documentElement.lang || "en";
  const describe = (
    { state, reason, reasons = [] }: HealthComponent,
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
    ].filter(Boolean);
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
    const [state, ...notes] = describe(component, labels, storageLow);
    return `<tr role="row"><td class="main" role="cell">${esc(label)}</td><td role="cell">${statusBadge(icon, state ?? t("unknown"))}${notes.map((note) => `<p class="muted small">${esc(note)}</p>`).join("")}</td><td role="cell" class="sub num">${component.checkedAt === undefined ? "" : esc(formatDate(component.checkedAt, locale))}</td></tr>`;
  };
  const services = healthServices(t, health);
  const problem = services.some(
    ([, item]) => !["running", "ready", "idle"].includes(item.state),
  );
  const table = (body: string) =>
    `<table class="list health" role="table"><tbody role="rowgroup">${body}</tbody></table>`;
  const metrics = health.metrics.enabled
    ? `${t("enabled")} (${t("healthMetricsHostOnly")})`
    : t("disabled");
  const entries = services.map(([name, item]) => row(name, item)).join("");
  const summary = [...new Set(services.map(([, item]) => item.state))]
    .map(
      (state) =>
        `<span class="small muted">${esc(t(stateMessages[state] ?? "unknown"))} ${services.filter(([, item]) => item.state === state).length}</span>`,
    )
    .join(" ");
  const states = table(
    entries +
      `<tr role="row"><td class="main" role="cell">${esc(t("healthMetrics"))}</td><td role="cell">${esc(metrics)}</td><td role="cell"></td></tr>`,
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
    `<details data-service-list${problem ? " open" : ""}><summary>${esc(t("service"))} ${summary}</summary>${states}</details>`
  );
}

export function serviceStatus(
  t: (key: AdminMessage) => string,
  service: string,
  state: string,
) {
  const names = new Map([
    ["latex-renderer-web.service", "Web"],
    ["latex-renderer-admin-web.service", "Web"],
    ["latex-renderer-api.service", t("rendererApi")],
    ["latex-renderer-internal-api.service", t("internalApi")],
    ["latex-renderer-admin-api.service", t("adminApi")],
    ["latex-renderer-remote-mcp.service", t("aiIntegrations")],
  ]);
  const icon =
    state === "running" ? "success" : state === "idle" ? "info" : "warning";
  return {
    name: names.get(service) ?? service,
    icon,
    value: t(
      Object.hasOwn(stateMessages, state)
        ? (stateMessages[state] ?? "couldNotVerify")
        : "couldNotVerify",
    ),
  };
}
