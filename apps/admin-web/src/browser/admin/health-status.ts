import { statusBadge } from "../status.js";
import { formatDate } from "../format.js";
import type {
  HealthComponent,
  HealthComponents,
} from "../../../../../deploy/scripts/worker-health.mjs";
import type { AdminMessage } from "../../admin-messages.js";
import { resourceReasonMessages } from "./resource-status.js";
import { workerModes } from "./worker-status.js";
import type { AdminView } from "./view.js";

const stateMessages: Readonly<Record<string, AdminMessage>> = {
  ...workerModes,
  idle: "standbyStartsOnRequest",
  starting: "starting",
  stopped: "healthStopped",
  failed: "failed",
  unavailable: "unavailable",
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
  waiting: "healthWaiting",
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
  measurement_outdated: "resourceQueuedStale",
  status_unreadable: "couldNotVerifyStatus",
  maintenance: "maintenance",
  resource_shortage: "resourceIntakeStopped",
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
      const state = labels[item.state] ?? "couldNotVerify";
      issues.push(t("systemIssueState", { name, state: t(state) }));
    }
  }
  check(t("worker"), health.worker, stateMessages);
  for (const [name, item] of healthServices(t, health))
    check(name, item, stateMessages);
  for (const [name, item, labels] of [
    [t("healthJobIntake"), health.jobIntake, intakeMessages],
    [t("healthRenderStart"), health.renderStart, startMessages],
  ] as const) {
    if (["ready", "busy", "idle", "accepting"].includes(item.state)) continue;
    const reasons = item.reasons ?? [];
    if (!reasons.length) check(name, item, labels);
    for (const reason of reasons) {
      const key = reasonMessages[reason];
      if (reason === "storage_low" && item === health.jobIntake)
        issues.push(t("healthStorageLow"));
      else if (
        !key ||
        !Object.hasOwn(reasonMessages, reason) ||
        [
          "maintenance",
          "worker_paused",
          "worker_draining",
          "status_unreadable",
        ].includes(reason)
      )
        check(name, item, labels);
      else issues.push(t(key));
    }
  }
  return issues;
}

/** Shows each state on its own, so that a normal standby, a fault and an
 * unknown value are not mixed up. */
export function healthStatus(
  { adminMessage: t, esc }: Pick<AdminView, "adminMessage" | "esc">,
  health: HealthComponents | null | undefined,
  {
    statusRows = [],
    startNote,
    http = [],
  }: {
    statusRows?: readonly (readonly [
      label: string,
      icon: string,
      state: string,
      component?: HealthComponent | undefined,
    ])[];
    startNote?: AdminMessage | undefined;
    http?: ReturnType<typeof serviceStatus>[];
  } = {},
): string {
  const renderRow = (
    label: string,
    icon: string,
    state: string,
    component?: HealthComponent,
    storageLow: AdminMessage = "resourceWaitStorageLow",
    showReasons = true,
  ) => {
    const { reason, reasons = [], checkedAt } = component ?? {};
    const notes = !showReasons
      ? []
      : [...(reason === undefined ? [] : [reason]), ...reasons]
          .map((code) =>
            t(
              code === "storage_low"
                ? storageLow
                : (reasonMessages[code] ?? "unknown"),
            ),
          )
          .filter((note) => note && note !== state);
    return {
      label,
      badge: statusBadge(icon, state),
      notes: [...new Set(notes)].join(" "),
      checkedAt,
    };
  };
  const overviewRows = statusRows.map(([name, icon, value, component]) =>
    renderRow(name, icon, value, component),
  );
  function statusTable(rows: ReturnType<typeof renderRow>[]) {
    const dates = rows.some((item) => item.checkedAt !== undefined);
    const reasons = rows.some((item) => item.notes);
    const heading = (key: AdminMessage) =>
      `<th scope="col" role="columnheader">${esc(t(key))}</th>`;
    const head = `<thead role="rowgroup"><tr role="row">${heading("target")}${heading("status")}${dates ? heading("checkedAt") : ""}${reasons ? heading("reason") : ""}</tr></thead>`;
    const body = rows
      .map(({ label, badge, notes, checkedAt }) => {
        const date =
          checkedAt === undefined
            ? ""
            : `<time datetime="${esc(checkedAt)}">${esc(formatDate(checkedAt, document.documentElement.lang || "en"))}</time>`;
        return `<tr role="row"><td class="main" role="cell">${esc(label)}</td><td role="cell">${badge}</td>
        ${dates ? `<td class="sub num named" role="cell" data-label="${esc(t("checkedAt"))}">${date}</td>` : ""}
        ${reasons ? `<td class="sub named" role="cell" data-label="${esc(t("reason"))}">${esc(notes)}</td>` : ""}</tr>`;
      })
      .join("");
    return `<table class="list health" role="table">${head}<tbody role="rowgroup">${body}</tbody></table>`;
  }

  const row = (
    label: string,
    component: HealthComponent,
    labels = stateMessages,
    storageLow?: AdminMessage,
  ) => {
    const note = component === health?.renderStart ? startNote : undefined;
    const icon =
      note === "healthWaiting"
        ? "warning"
        : note
          ? "info"
          : ["running", "ready", "accepting", "busy"].includes(component.state)
            ? "success"
            : component.state === "idle"
              ? "info"
              : component.state === "failed"
                ? "failed"
                : "warning";
    // The summary already explains why the render is waiting.
    return renderRow(
      label,
      icon,
      t(note ?? labels[component.state] ?? "couldNotVerify"),
      component,
      storageLow,
      note !== "healthWaiting",
    );
  };
  const status = health
    ? statusTable([
        ...overviewRows,
        row(
          t("healthJobIntake"),
          health.jobIntake,
          intakeMessages,
          "healthStorageLow",
        ),
        row(t("healthRenderStart"), health.renderStart, startMessages),
      ])
    : statusTable(overviewRows) +
      (health === null
        ? `<p class="muted">${esc(t("healthUnreadable"))}</p>`
        : "");
  const services = health ? healthServices(t, health) : [];
  if (!services.length && !http.length) return status;
  const problem =
    http.some((item) => item.icon === "warning") ||
    services.some(
      ([, item]) => !["running", "ready", "idle"].includes(item.state),
    );
  const counts = new Map<AdminMessage, number>();
  for (const { state } of [...services.map(([, item]) => item), ...http]) {
    const name = state === "idle" ? "serviceStandby" : serviceMessage(state);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const summary = [...counts]
    .map(
      ([name, count]) =>
        `<span class="small muted">${esc(t(name))}\u00a0${count}</span>`,
    )
    .join(" ");
  const entries = services.map(([name, item]) => row(name, item));
  const web = http.map(({ name, icon, value }) => {
    const label = services.some(([other]) => other === name)
      ? `${name} (HTTP)`
      : name;
    return renderRow(label, icon, value);
  });
  const metrics = health?.metrics.enabled
    ? `${t("enabled")} (${t("healthMetricsHostOnly")})`
    : t("disabled");
  entries.push(...web);
  if (health)
    entries.push({
      label: t("healthMetrics"),
      badge: esc(metrics),
      notes: "",
      checkedAt: undefined,
    });
  return (
    status +
    `<details data-service-list${problem ? " open" : ""}><summary>${esc(t("service"))} ${summary}</summary>${statusTable(entries)}</details>`
  );
}

export function serviceMessage(state: string): AdminMessage {
  return Object.hasOwn(stateMessages, state)
    ? (stateMessages[state] ?? "couldNotVerify")
    : "couldNotVerify";
}

export function serviceStatus(
  t: (key: AdminMessage) => string,
  service: string,
  state: string,
) {
  const names = new Map([
    ["web", "Web"],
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
    state,
    name: names.get(service) ?? service,
    icon,
    value: t(serviceMessage(state)),
  };
}

export function fontPauseNotice(
  { adminMessage: t, esc }: Pick<AdminView, "adminMessage" | "esc">,
  paused: unknown,
) {
  return paused === true
    ? `${esc(t("fontsourcePaused"))} <a href="/admin/fonts/">${esc(t("fonts"))}</a>`
    : "";
}
