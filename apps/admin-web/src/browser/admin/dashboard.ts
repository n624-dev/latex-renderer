import { dateHtml, formatDate } from "../format.js";
import { incompleteReadings, resourceIssues } from "./resource-status.js";
import { isOverview, isSystemStatus } from "./system-responses.js";
import { fontPauseNotice, serviceStatus } from "./health-status.js";
import type { AdminMessage } from "../../admin-messages.js";
import { dailyHeader, watchDaily, requireElement, busyField } from "./view.js";
import { jobTable, legacyJobNames, isJobRow } from "./jobs.js";
import { reverseProxyWarning } from "./reverse-proxy-warning.js";
import { workerModes, workerUnavailableLabel } from "./worker-status.js";

type Data = Readonly<Record<string, unknown>>;
type JobRow = Data & { id: string; status: string; created_at: string };
type Column = readonly [string, string | ((row: JobRow) => string)];

interface DashboardView {
  adminMessage: (
    key: AdminMessage,
    values?: Readonly<Record<string, string | number>>,
  ) => string;
  locale: string;
  out: Pick<HTMLElement, "innerHTML">;
  request: (path: string) => Promise<unknown>;
  esc: (value: unknown) => string;
  section: (heading: string, content: string) => string;
  table: (
    items: readonly JobRow[],
    columns: readonly Column[],
    action: (row: JobRow) => string,
  ) => string;
  bindAction: (selector: string, action: (button: HTMLElement) => void) => void;
  details: (row: JobRow, title: string) => void;
  fmt: (value: string) => string;
  jobLabel: (value: string) => string;
}

function object(value: unknown): Data | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Data)
    : undefined;
}

const maintenanceLabels: Readonly<Record<string, AdminMessage>> = {
  normal: "normalOperation",
  "reject-new-jobs": "rejectNewJobs",
  "read-only": "readOnly",
  lockdown: "emergencyLockdown",
};
const workerLabels: Readonly<Record<string, AdminMessage>> = {
  ...workerModes,
  idle: "standbyStartsOnRequest",
  starting: "starting",
  unavailable: "unavailable",
};
export function createDashboard(view: DashboardView) {
  const { adminMessage: t, esc, request } = view;

  function label(
    value: unknown,
    vocabulary: Readonly<Record<string, AdminMessage>>,
  ): string {
    if (typeof value !== "string" || !value) return t("notSet");
    const key = Object.hasOwn(vocabulary, value)
      ? vocabulary[value]
      : undefined;
    return key === undefined ? value : t(key);
  }

  async function dashboard() {
    const [statusInput, jobsInput, usersInput] = await Promise.all([
      request("/system/status"),
      request("/jobs?pageSize=20"),
      request("/users?pageSize=1"),
    ]);
    const out = view.out as HTMLElement;
    dailyHeader(out);
    const read = (value: unknown) => {
      const page = object(value);
      if (
        !page ||
        !Array.isArray(page.items) ||
        !page.items.every((row) => object(row) !== undefined) ||
        (page.total !== undefined && !Number.isSafeInteger(page.total))
      )
        throw new Error(t("theServerReturnedAnInvalidResponse"));
      return {
        items: page.items as unknown[],
        count: typeof page.total === "number" ? page.total : page.items.length,
      };
    };
    const readJobs = (value: unknown) => {
      const page = read(value);
      if (!page.items.every(isJobRow))
        throw new Error(t("theServerReturnedAnInvalidResponse"));
      return { items: page.items, count: page.count };
    };
    const jobs = readJobs(jobsInput),
      users = read(usersInput);
    const recent = jobTable(t, jobs.items, view.locale);
    const names = legacyJobNames(request, out);
    let lastStatus = statusInput,
      stale = "";
    function health(input: unknown) {
      const status = object(input);
      if (!isOverview(status))
        throw new Error(t("theServerReturnedAnInvalidResponse"));
      const rendering = status.rendering;
      const workerState =
        typeof rendering?.state === "string" &&
        Object.hasOwn(workerLabels, rendering.state)
          ? rendering.state
          : status.worker;
      const workerLabel =
        workerUnavailableLabel(rendering?.state, rendering?.reason, t) ??
        label(workerState, workerLabels);
      const httpServices = status.httpServices;
      const count = (key: string) =>
        status.jobs?.find((row) => row.status === key)?.count ?? 0;
      const proxy = reverseProxyWarning(view, status.reverseProxyWarning);
      const issues: [string, string][] = [];
      if (status.maintenance !== "normal")
        issues.push([
          t("maintenance"),
          label(status.maintenance, maintenanceLabels),
        ]);
      if (!status.writeEnabled) issues.push([t("writes"), t("disabled")]);
      if (
        status.worker !== "running" ||
        rendering?.operational === false ||
        workerState === "unavailable" ||
        workerState === "starting"
      )
        issues.push([
          t("worker"),
          status.worker !== "running"
            ? label(status.worker, workerLabels)
            : rendering?.operational === false && workerState === "running"
              ? t("unavailable")
              : workerLabel,
        ]);
      if (httpServices?.managed === true)
        for (const service of httpServices.services) {
          const { name, value, icon } = serviceStatus(
            t,
            service.service,
            service.state,
          );
          if (icon === "warning") issues.push([name, value]);
        }
      let partial = false;
      if (isSystemStatus(status)) {
        partial = incompleteReadings(status.rendering?.admission);
        for (const issue of resourceIssues(t, status))
          issues.push([t("resourceStatus"), issue]);
      }
      const fontPause = fontPauseNotice(view, status.fontsourcePaused);
      const healthy = !issues.length && !fontPause;
      const ok = healthy && !proxy;
      const details = issues.length
        ? `<dl class="kv">${issues.map(([name, value]) => `<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>`
        : "";
      const action = issues.length
        ? `<a class="btn" href="/admin/system/">${esc(t("viewStatusAndSettings"))}</a>`
        : "";
      const alerts = healthy
        ? ""
        : `<ul class="alerts"><li data-icon="warning"><div><strong>${esc(t("needsAttention"))}</strong>${fontPause ? `<p>${fontPause}</p>` : ""}${details}</div>${action}</li></ul>`;
      return `${alerts}${proxy}<div class="counts"${ok && stale && !partial ? " data-dated" : ""}>${ok ? `<span data-icon="${stale || partial ? "info" : "success"}" class="state big"><span>${dateHtml(stale, () => (partial ? t("resourcePartial") : stale ? t("dailyHealthyAt", { time: stale }) : t("dailyHealthy")))}</span></span>` : ""}<a href="/admin/jobs/?status=running">${esc(t("dailyRunning"))} ${esc(count("running"))}</a><a href="/admin/jobs/?status=queued">${esc(t("queued"))} ${esc(count("queued"))}</a><a class="less" href="/admin/jobs/">${esc(t("jobs"))} ${jobs.count}</a><a class="less" href="/admin/users/">${esc(t("users"))} ${users.count}</a><a class="last" href="/admin/system/">${esc(t("systemStatus"))}</a></div>`;
    }
    out.innerHTML = `<div id="dashboard-status">${health(lastStatus)}</div><section class="sec"><div class="sec-head"><h2>${esc(t("recentJobs"))}</h2><a class="small" href="/admin/jobs/">${esc(t("dailyAllJobs"))}</a></div>${recent.html}</section>`;
    if (!("ownerDocument" in out)) return;
    void names();
    const summary = requireElement<HTMLElement>(out, "#dashboard-status");
    const update = () => {
      const html = health(lastStatus);
      if (busyField(summary)) return false;
      if (summary.innerHTML !== html) summary.innerHTML = html;
      return true;
    };
    watchDaily(
      out,
      t,
      {
        mode: "overview",
        sources: [
          {
            url: "/admin/api/v1/system/status",
            change(value) {
              health(value);
              lastStatus = value;
              return update();
            },
          },
          {
            url: "/admin/api/v1/jobs?pageSize=20",
            unchanged: () => void names(),
            change(value) {
              const page = readJobs(value);
              jobs.count = page.count;
              const applied = recent.update(page.items);
              void names();
              return update() && applied;
            },
          },
          {
            url: "/admin/api/v1/users?pageSize=1",
            change(value) {
              users.count = read(value).count;
              return update();
            },
          },
        ],
      },
      (event) => {
        stale =
          event.state === "fresh" || event.state === "recovered"
            ? ""
            : formatDate(event.lastSuccess ?? Date.now(), view.locale);
        update();
      },
    );
  }
  return { dashboard };
}
