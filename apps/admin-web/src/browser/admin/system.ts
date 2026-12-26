import type { MaintenanceMode } from "@latex-renderer/contracts";
import type { RendererOutputStatus } from "../../../../../deploy/scripts/renderer-output-settings.mjs";
import type {
  HealthComponents,
  WorkerHealth,
} from "../../../../../deploy/scripts/worker-health.mjs";
import type { AdmissionStatus } from "../../../../../deploy/scripts/host-resources.mjs";
import type { WaitingWork } from "../../../../../deploy/scripts/management-work.mjs";
import type { EffectiveRuntimeSetting } from "../../../../../packages/server-setup-core/src/runtime-settings.mjs";
import type { AdminMessage } from "../../admin-messages.js";
import { createBackups } from "./backups.js";
import { healthStatus } from "./health-status.js";
import { managementWork } from "./management-work.js";
import { resourceStatus, type ShortageLimit } from "./resource-status.js";
import { reverseProxyWarning } from "./reverse-proxy-warning.js";
import { formText, required, requireElement, type AdminView } from "./view.js";
import { workerUnavailableLabel } from "./worker-status.js";
import { outputStatusRows } from "../../../../../packages/server-setup-core/src/output-status-view.mjs";

type RuntimeLimit = EffectiveRuntimeSetting;

interface SystemStatus {
  maintenance: MaintenanceMode;
  worker: string;
  writeEnabled: boolean;
  reverseProxyWarning?: unknown;
  rendering?:
    | (Pick<WorkerHealth, "state" | "reason"> & {
        output?: RendererOutputStatus;
        admission?: AdmissionStatus | null;
        shortageLimit?: ShortageLimit;
      })
    | null;
  health?: HealthComponents | null;
  httpServices?: {
    managed: boolean;
    services: { service: string; state: string }[];
  } | null;
  managementWork?: WaitingWork[];
}

interface TicketKeys {
  activeKid: string;
  verificationKids: readonly string[];
}

interface AuditPage {
  items: {
    id: string;
    created_at: string;
    actor_type: string;
    action: string;
    target_type: string;
    target_id: string;
    result: string;
  }[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

const auditActorLabels: Readonly<Record<string, AdminMessage>> = {
  user: "user",
  password: "password",
  oauth: "aiIntegrations",
  api_key: "apiKeys",
  admin_key: "auditAdminKey",
  service_account: "serviceAccounts",
  local: "auditLocal",
  system: "system",
};
const auditTargetLabels: Readonly<Record<string, AdminMessage>> = {
  ...auditActorLabels,
  "auth-configuration": "authentication",
  application_update: "applicationUpdate",
  job: "jobs",
  oauth_client: "auditOauthClient",
  project: "auditProject",
  project_revision: "auditProjectRevision",
  remote_mcp_tool: "auditMcpTool",
  render: "jobs",
  source: "inputFiles",
  system_setting: "settings",
  tex_environment: "texEnvironment",
  ticket_key: "auditSigningKey",
};

export function auditTypeLabel(kind: "actor" | "target", type: string) {
  const labels = kind === "actor" ? auditActorLabels : auditTargetLabels;
  return Object.hasOwn(labels, type) ? labels[type] : undefined;
}

export function createSystem(view: AdminView) {
  const {
    adminMessage: t,
    bindAction,
    confirmDialog,
    details,
    displayLabel,
    esc,
    formDialog,
    me,
    out,
    request,
    section,
    table,
  } = view;
  const { backups } = createBackups(view);
  const label = (key: AdminMessage) => esc(t(key));
  const panel = (key: AdminMessage, content: string) =>
    section(t(key), content);
  const post = (path: string, value: object) =>
    request(path, { method: "POST", ...view.jsonBody(value) });

  async function system() {
    const [status, configResponse, keys] = await Promise.all([
      request("/system/status") as Promise<SystemStatus>,
      request("/system/config") as Promise<{
        effective?: RuntimeLimit[] | null;
      }>,
      request("/system/ticket-keys") as Promise<TicketKeys>,
    ]);
    const settingLabels: Readonly<Record<string, string>> = {
      max_queue_length: t("maximumQueueLength"),
      max_user_active_jobs: t("concurrentConversionLimitPerUser"),
      max_service_account_active_jobs: t(
        "concurrentConversionLimitPerServiceAccount",
      ),
      max_user_storage_bytes: t("storageQuotaPerUser"),
      renderer_memory_psi_limit_percent: t("memoryPsiLimit"),
      renderer_io_psi_limit_percent: t("ioPsiLimit"),
      resource_shortage_limit_minutes: t("shortageLimit"),
      source_orphan_retention_minutes: t("retentionForUnusedInputFiles"),
      artifact_retention_hours: t("oneOffArtifactRetention"),
      source_retention_hours: t("oneOffSourceRetention"),
      project_artifact_retention_hours: t("projectArtifactRetention"),
      preview_retention_hours: t("renderPreviewRetention"),
      log_retention_hours: t("renderLogRetention"),
      draft_preview_retention_hours: t("draftPreviewRetention"),
      draft_preview_keep_generations: t("retentionMaxGenerations"),
      draft_preview_max_retained_bytes_per_project: t("draftPreviewSizeLimit"),
      job_history_retention_days: t("jobHistoryRetention"),
    } satisfies Record<RuntimeLimit["key"], string>;
    const sourceLabels: Record<RuntimeLimit["source"], string> = {
      database: t("adminOverride"),
      host: t("hostSetting"),
      default: t("builtInDefault"),
    };
    const configs = (configResponse.effective ?? []).map((entry) => {
      const { key, value, fallback, minimum, maximum } = entry;
      const isBytes = entry.unit === "bytes";
      const mib = 1024 ** 2;
      // An open-ended maximum such as Number.MAX_SAFE_INTEGER is not a whole
      // MiB. Choose the unit from the values an operator sets and sees, and
      // round the maximum down to the largest whole unit below it.
      const scale =
        isBytes &&
        [value, fallback, minimum].every((n) => Number(n) % mib === 0)
          ? mib
          : 1;
      let unit = "";
      if (isBytes) unit = scale === mib ? "MiB" : "B";
      if (entry.unit === "minutes") unit = t("min");
      if (entry.unit === "percent") unit = "%";
      const timeUnit =
        entry.unit === "hours" ? "hour" : entry.unit === "days" ? "day" : null;
      const time =
        timeUnit &&
        new Intl.NumberFormat(document.documentElement.lang || undefined, {
          style: "unit",
          unit: timeUnit,
        });
      const format = (n: number | "off") =>
        n === "off" || (n === 0 && entry.minimumEnabled !== undefined)
          ? t("resourceOff")
          : time
            ? time.format(n)
            : unit
              ? `${n / scale} ${unit}`
              : String(n / scale);
      return {
        ...entry,
        label: settingLabels[key] ?? key,
        value: value === "off" ? value : value / scale,
        min: minimum / scale,
        max: Math.floor(maximum / scale),
        scale,
        unit,
        format,
        display: format(value),
        fallbackDisplay: format(fallback),
      };
    });
    const settingsTable = table(
      configs,
      [
        [t("settings"), "label"],
        [t("effectiveValue"), "display"],
        [t("configurationSource"), (config) => sourceLabels[config.source]],
        [t("hostDefault"), "fallbackDisplay"],
      ],
      (config) => `
        <button class="secondary" data-config="${esc(config.key)}">${label("edit")}</button>
        ${config.source === "database" ? `<button class="secondary" data-config-reset="${esc(config.key)}">${label("returnToHostDefault")}</button>` : ""}
      `,
    );
    const renderingLabels: Readonly<Record<string, string>> = {
      idle: t("standbyStartsOnRequest"),
      starting: t("starting"),
      unavailable: t("unavailable"),
    };
    const serviceStates: Readonly<Record<string, string>> = {
      running: t("running"),
      ...renderingLabels,
    };
    const serviceLabels: Readonly<Record<string, string>> = {
      "latex-renderer-web.service": "Web",
      "latex-renderer-admin-web.service": "Web",
      "latex-renderer-api.service": t("rendererApi"),
      "latex-renderer-internal-api.service": t("internalApi"),
      "latex-renderer-admin-api.service": t("adminApi"),
      "latex-renderer-remote-mcp.service": t("aiIntegrations"),
    };
    const httpServices = status.httpServices?.managed
      ? panel(
          "httpServices",
          table(status.httpServices.services, [
            [t("service"), ({ service }) => serviceLabels[service] || service],
            [
              t("status"),
              ({ state }) => serviceStates[state] || t("couldNotVerify"),
            ],
          ]),
        )
      : "";
    const workerLabel =
      workerUnavailableLabel(
        status.rendering?.state,
        status.rendering?.reason,
        t,
      ) ??
      (renderingLabels[status.rendering?.state ?? ""] ||
        displayLabel(status.worker));
    const output = status.rendering?.output;
    const keySummary = keys.verificationKids.length
      ? `<button id="ticket-revoke" class="danger">${label("revokeOldSigningKey")}</button>`
      : `<p class="muted">${label("noVerificationKeysAreAvailableTo")}</p>`;
    const statusSection = panel(
      "status",
      `<dl class="details">
        <dt>${label("maintenance")}</dt><dd>${esc(displayLabel(status.maintenance))}</dd>
        <dt>${label("worker")}</dt><dd>${esc(workerLabel)}</dd>
        <dt>${label("writes")}</dt><dd>${status.writeEnabled ? t("enabled") : t("paused")}</dd>
        ${
          output?.lastVerification
            ? outputStatusRows(output, t)
                .map(
                  ([name, value]) =>
                    `<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`,
                )
                .join("")
            : ""
        }
      </dl>${output?.effectiveMode === "monitoring" ? `<p class="notice warning">${label("outputMonitoringWarning")}</p>` : output?.configuredMode === "tmpfs" ? `<p class="notice warning">${label("outputTmpfsWarning")}</p>` : output?.warning ? `<p class="notice warning">${esc(output.warning)}</p>` : ""}<details><summary>${label("detailedDataJson")}</summary><pre id="system-json" tabindex="0" role="region" aria-label="${label("detailedDataJson")}"></pre></details>`,
    );
    out.innerHTML =
      reverseProxyWarning(view, status.reverseProxyWarning) +
      statusSection +
      (status.health === undefined
        ? ""
        : panel("healthStates", healthStatus(view, status.health))) +
      (status.rendering?.admission === undefined
        ? ""
        : panel(
            "resourceStatus",
            resourceStatus(
              view,
              status.rendering.admission,
              status.rendering.shortageLimit,
            ),
          )) +
      (status.managementWork?.length
        ? panel(
            "managementWorkWaiting",
            managementWork(view, status.managementWork),
          )
        : "") +
      httpServices +
      panel("settings", settingsTable) +
      panel(
        "maintenance",
        `<p><strong>${label("readOnly2")}</strong> ${label("stopNewWorkAndAllowReads")} <strong>${label("emergencyLockdown2")}</strong> ${label("stopAllUse")} <strong>${label("clear")}</strong> ${label("returnToNormalOperation")}</p>
        <div class="actions"><button data-maint="read-only">${label("readOnly")}</button><button data-maint="lockdown" class="danger">${label("emergencyLockdown")}</button><button data-maint="normal" class="secondary">${label("clear2")}</button></div>`,
      ) +
      panel(
        "worker",
        `<p class="muted">${label("pauseStopsTheWorkerFromTaking")}</p>
        <div class="actions"><button data-worker="pause">${label("pause")}</button><button data-worker="drain">${label("drain")}</button><button data-worker="resume">${label("resume")}</button></div>`,
      ) +
      (me.role === "owner"
        ? panel(
            "advancedActions",
            `<details><summary>${label("signingKeyRevocation")}</summary>
          <div class="notice warning"><strong>${esc(t("cannotRevokeActiveKey", { keyId: keys.activeKid }))}</strong> ${label("switchToANewKeyAnd")}</div>
          <div class="actions">${keySummary}</div></details>`,
          )
        : "");
    const statusJson = requireElement(out, "#system-json");
    statusJson.textContent = JSON.stringify(status, null, 2);

    const setConfig = (
      key: string,
      value: number | string,
      reason: FormDataEntryValue | null,
    ) =>
      request("/system/config", {
        method: "PATCH",
        ...view.jsonBody({ key, value, reason }),
      });
    const resetConfig = (key: string, reason: FormDataEntryValue | null) =>
      post("/system/config/reset", { key, reason });
    async function retentionImpact(key: string, value?: number) {
      const query = new URLSearchParams({ key });
      if (value !== undefined) query.set("value", String(value));
      return (await request("/system/config/preview?" + query.toString())) as {
        currentValue: number;
        proposedValue: number;
        existingItemsChanged: number;
        effectiveHours?: {
          oneOff: { current: number; proposed: number };
          project: { current: number; proposed: number };
        };
        sharedSourceDeadlineMayExtend?: true;
      };
    }
    function confirmRetention(
      config: (typeof configs)[number],
      impact: Awaited<ReturnType<typeof retentionImpact>>,
      value?: number,
    ) {
      const reset = value === undefined;
      const title = reset ? t("returnToHostDefault") : t("saveSettings");
      const range = (current: number, proposed: number) =>
        `${config.format(current)} → ${config.format(proposed)}`;
      const { effectiveHours } = impact;
      const configured = range(impact.currentValue, impact.proposedValue);
      confirmDialog({
        title,
        description: config.label,
        summary: `<p>${esc(effectiveHours ? t("retentionConfigured") + " · " + configured : configured)}</p>
          ${
            effectiveHours
              ? `
            <p>${esc(t("retentionOneOffEffective") + " · " + range(effectiveHours.oneOff.current, effectiveHours.oneOff.proposed))}</p>
            <p>${esc(t("retentionProjectEffective") + " · " + range(effectiveHours.project.current, effectiveHours.project.proposed))}</p>`
              : ""
          }
          <p>${esc(t("retentionImpact", { count: impact.existingItemsChanged }))}</p>
          ${impact.sharedSourceDeadlineMayExtend ? `<p>${esc(t("retentionSharedSource"))}</p>` : ""}`,
        reason: true,
        submitLabel: title,
        successMessage: t(reset ? "settingReset" : "settingsUpdated"),
        onSubmit: (form) =>
          reset
            ? resetConfig(config.key, form.get("reason"))
            : setConfig(config.key, value, form.get("reason")),
      });
    }
    bindAction("[data-config]", (button) => {
      const config = required(
        configs.find((entry) => entry.key === button.dataset.config),
        "runtime setting",
      );
      const range = config.appliesToNewJobs
        ? `${config.maximum === Number.MAX_SAFE_INTEGER ? `≥ ${config.format(config.minimum)}` : `${config.format(config.minimum)} – ${config.format(config.max * config.scale)}`}${config.minimum === 0 ? ` · 0 = ${t("disabled")}` : ""}`
        : config.minimumEnabled !== undefined
          ? t("shortageLimitHelp")
          : t("ownerRequiredToIncreaseLimit", {
              min: config.min,
              max: config.max,
              unit: config.unit,
            });
      const title = t("editSetting", { setting: config.label });
      if (config.allowOff) {
        formDialog({
          title,
          description: t("currentValue2") + " " + config.display,
          fields: `<label>${label("newValue")} (%)
            <input name="value" pattern="off|[0-9]{1,3}([.][0-9]{1,2})?" maxlength="6" autocomplete="off" value="${esc(config.value)}" required autofocus>
            <small>${label("psiLimitHelp")}</small></label>
            <p class="notice warning wide">${label("psiLimitRisk")}</p>
            <label class="wide">${label("reasonForChange")}<input name="reason" required maxlength="500"></label>`,
          submitLabel: t("saveSettings"),
          successMessage: t("settingsUpdated"),
          onSubmit: (form) => {
            const value = form.get("value");
            return setConfig(
              config.key,
              value === "off" ? value : Number(value),
              form.get("reason"),
            );
          },
        });
        return;
      }
      const field = `<label>${label("newValue")}${config.unit ? " (" + esc(config.unit) + ")" : ""}
        <input name="value" type="number" min="${esc(config.min)}" max="${esc(config.max)}" value="${esc(config.value)}" required autofocus>
        <small>${esc(range)}</small></label>`;
      if (config.appliesToNewJobs) {
        formDialog({
          title,
          description: config.display,
          fields: field,
          submitLabel: t("preview"),
          reload: false,
          onSubmit: async (form) => {
            const value = Number(form.get("value")) * config.scale;
            return { value, impact: await retentionImpact(config.key, value) };
          },
          afterSuccess: ({ value, impact }) =>
            confirmRetention(config, impact, value),
        });
        return;
      }
      formDialog({
        title,
        description: t("currentValue2") + " " + config.display,
        fields:
          field +
          `<label class="wide">${label("reasonForChange")}<input name="reason" required maxlength="500"></label>`,
        submitLabel: t("saveSettings"),
        successMessage: t("settingsUpdated"),
        onSubmit: (form) =>
          setConfig(
            config.key,
            Number(form.get("value")) * config.scale,
            form.get("reason"),
          ),
      });
    });
    bindAction("[data-config-reset]", async (button) => {
      const config = required(
        configs.find((entry) => entry.key === button.dataset.configReset),
        "runtime setting",
      );
      if (config.appliesToNewJobs) {
        confirmRetention(config, await retentionImpact(config.key));
        return;
      }
      const title = t("returnToHostDefault");
      confirmDialog({
        title,
        description: config.label,
        summary: `<dl class="details">
          <dt>${label("effectiveValue")}</dt><dd>${esc(config.display)}</dd>
          <dt>${label("hostDefault")}</dt><dd>${esc(config.fallbackDisplay)}</dd>
        </dl>`,
        reason: true,
        submitLabel: title,
        successMessage: t("settingReset"),
        onSubmit: (form) => resetConfig(config.key, form.get("reason")),
      });
    });
    bindAction("[data-maint]", (button) => {
      const mode = button.dataset.maint;
      if (mode === "normal") {
        confirmDialog({
          title: t("returnToNormalOperation2"),
          summary: `<p>${label("exitMaintenanceModeAndResumeAccepting")}</p>`,
          submitLabel: t("returnToNormalOperation2"),
          successMessage: t("maintenanceModeChanged"),
          onSubmit: () => post("/system/maintenance/disable", {}),
        });
        return;
      }
      const lockdown = mode === "lockdown";
      formDialog({
        title: t(lockdown ? "startEmergencyLockdown" : "enableReadOnlyMode"),
        description: t(lockdown ? "stopAllUse" : "stopNewWorkAndAllowReads"),
        fields: `<div class="wide notice warning">${
          lockdown
            ? `<strong>${label("thisAffectsAllAccessIncludingThe")}</strong>`
            : t("newRenderingRequestsWillNoLonger")
        }</div><label class="wide">${label("reasonForStarting")}<input name="reason" required maxlength="500" autofocus></label>`,
        submitLabel: t(lockdown ? "emergencyLockdown" : "enableReadOnlyMode"),
        danger: lockdown,
        successMessage: t("maintenanceModeChanged"),
        onSubmit: (form) =>
          post("/system/maintenance/enable", {
            mode,
            reason: form.get("reason"),
          }),
      });
    });
    bindAction("[data-worker]", (button) => {
      const action = required(button.dataset.worker, "worker action");
      const labels: Readonly<Record<string, string>> = {
        pause: t("pause"),
        drain: t("drain"),
        resume: t("resume"),
      };
      const actionLabel = required(labels[action], "worker action label");
      confirmDialog({
        title: t("workerAction", { action: actionLabel }),
        summary: `<p>${esc(t("confirmWorkerState", { state: actionLabel }))}</p>`,
        submitLabel: actionLabel,
        danger: action === "pause",
        successMessage: t("workerStateChanged"),
        onSubmit: () => post("/worker/" + action, {}),
      });
    });
    const ticketButton = out.querySelector<HTMLButtonElement>("#ticket-revoke");
    if (ticketButton)
      ticketButton.onclick = () => {
        const expiryDate = new Date(Date.now() + 86400000);
        const defaultExpiry = new Date(
          expiryDate.getTime() - expiryDate.getTimezoneOffset() * 60000,
        )
          .toISOString()
          .slice(0, 16);
        const options = keys.verificationKids
          .map((kid) => `<option value="${esc(kid)}">${esc(kid)}</option>`)
          .join("");
        formDialog({
          title: t("revokeOldSigningKey"),
          description: t("activeKeyCannotBeSelected", {
            keyId: keys.activeKid,
          }),
          fields: `<div class="wide notice warning"><strong>${label("thisOperationAffectsExistingTokens")}</strong> ${label("keepTheRevocationRecordForAt")}</div>
          <label>${label("oldKeyId")}<select name="kid" autofocus>${options}</select></label>
          <label>${label("revocationRecordExpiry")}<input name="expiresAt" type="datetime-local" value="${defaultExpiry}" required></label>
          <label class="wide">${label("reason")}<input name="reason" required maxlength="500"></label>`,
          submitLabel: t("revokeOldSigningKey"),
          danger: true,
          successMessage: t("signingKeyRevoked"),
          onSubmit: (form) => {
            const kid = encodeURIComponent(formText(form, "kid"));
            return post(`/system/ticket-keys/${kid}/revoke`, {
              reason: form.get("reason"),
              expiresAt: new Date(formText(form, "expiresAt")).toISOString(),
            });
          },
        });
      };
    // Backup status can take long. The page is complete without it, so other
    // changes are confirmed and the refresh time is shown meanwhile.
    if (me.role === "owner")
      void backups().catch((error: unknown) => {
        view.err.textContent =
          error instanceof Error ? error.message : String(error);
      });
  }

  async function audit() {
    out.innerHTML =
      panel(
        "filters",
        `<form id="audit-filter" class="form-grid">
      <label>${label("actions")}<input name="action" placeholder="render."></label>
      <label>${label("actor")}<input name="actor" placeholder="user / ID"></label>
      <label>${label("target")}<input name="target" placeholder="job / ID"></label>
      <label>${label("result")}<select name="result">
        <option value="">${label("all")}</option><option value="success">${label("succeeded")}</option>
        <option value="failure">${label("failed")}</option><option value="requested">${label("requested")}</option>
        <option value="failed">${label("operationFailed")}</option><option value="rejected">${label("rejected")}</option>
      </select></label>
      <label>${label("startDateAndTime")}<input name="from" type="datetime-local"></label>
      <label>${label("endDateAndTime")}<input name="to" type="datetime-local"></label>
      <button>${label("search")}</button><button type="reset" class="secondary">${label("clear2")}</button>
    </form>`,
      ) + panel("auditLog", '<div id="audit-table"></div>');
    const form = requireElement<HTMLFormElement>(out, "#audit-filter");
    const reportError = (error: unknown) => {
      view.err.textContent =
        error instanceof Error ? error.message : String(error);
    };
    let page = 1;
    const render = async () => {
      const values = new FormData(form);
      const query = new URLSearchParams({ page: String(page), pageSize: "50" });
      for (const key of ["action", "actor", "target", "result"]) {
        const value = formText(values, key, "").trim();
        if (value) query.set(key, value);
      }
      for (const key of ["from", "to"]) {
        const value = formText(values, key, "");
        if (value) query.set(key, new Date(value).toISOString());
      }
      const path = "/audit-logs?" + query.toString();
      const data = (await request(path)) as AuditPage;
      const { items, total, pageSize, totalPages } = data;
      const first = total === 0 ? 0 : (data.page - 1) * pageSize + 1;
      const last = Math.min(data.page * pageSize, total);
      const typeLabel = (kind: "actor" | "target", type: string) => {
        const key = auditTypeLabel(kind, type);
        return key ? t(key) : type;
      };
      const results = requireElement<HTMLElement>(out, "#audit-table");
      results.innerHTML =
        `<p class="muted">${esc(t("auditPageRange", { first, last, total }))}</p>` +
        table(
          items,
          [
            [t("date"), (item) => view.fmt(item.created_at)],
            [t("actor"), (item) => typeLabel("actor", item.actor_type)],
            [
              t("actions"),
              (item) =>
                item.action === "application_update.policy_switched"
                  ? t("systemPolicySwitch")
                  : item.action,
            ],
            [t("target"), (item) => typeLabel("target", item.target_type)],
            [t("result"), (item) => displayLabel(item.result)],
          ],
          (item) =>
            `<button class="secondary" data-log="${esc(item.id)}">${label("details")}</button><button class="secondary" data-copy-log="${esc(item.target_id)}">${label("copyId")}</button>`,
        ) +
        `<div class="actions"><button id="audit-prev" class="secondary"${data.page <= 1 ? " disabled" : ""}>${label("previousPageLink")}</button><span>${data.page} / ${Math.max(totalPages, 1)}${label("page")}</span><button id="audit-next" class="secondary"${data.page >= totalPages ? " disabled" : ""}>${label("nextPageLink")}</button></div>`;
      bindAction("[data-log]", (button) => {
        const item = items.find((item) => item.id === button.dataset.log);
        details(item, t("auditLogDetails"));
      });
      for (const button of results.querySelectorAll<HTMLElement>(
        "[data-copy-log]",
      )) {
        button.addEventListener("click", () => {
          const id = required(button.dataset.copyLog, "audit target ID");
          void navigator.clipboard.writeText(id).then(() => {
            view.ok.textContent = t("targetIdCopied");
          });
        });
      }
      const previous = requireElement<HTMLButtonElement>(
        results,
        "#audit-prev",
      );
      const next = requireElement<HTMLButtonElement>(results, "#audit-next");
      previous.onclick = () => changePage(page - 1);
      next.onclick = () => changePage(page + 1);
    };
    function changePage(nextPage: number) {
      page = nextPage;
      void render().catch(reportError);
    }
    form.onsubmit = (event) => {
      event.preventDefault();
      changePage(1);
    };
    form.onreset = () => setTimeout(() => changePage(1));
    await render();
  }

  return { system, audit };
}
