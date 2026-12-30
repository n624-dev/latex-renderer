import { watchFontUpdates } from "./font-updates.js";
import {
  record,
  isString,
  isBoolean,
  optional,
  nullable,
  arrayOf,
  strings,
  readResponseField,
  isNumber,
} from "./response-fields.js";
import { hasText } from "./list-responses.js";
import { isSystemStatus } from "./system-responses.js";
import { httpsStatusMessages } from "../../../../../packages/server-setup-core/src/https-management.mjs";
import {
  retentionWord,
  retentionCode,
  retentionAudit,
} from "../../../../../packages/server-setup-core/src/retention-options.mjs";
import {
  auditActionOptions,
  auditChoices,
  describeAudit,
  type AuditLabels,
  type AuditEntry,
} from "@latex-renderer/shared/audit";
import {
  patchReadout,
  planRows,
} from "@latex-renderer/client-core/browser-refresh";
import {
  managementRefresh,
  adminSource,
  invalidateDialog,
  updatePanel,
} from "./management-refresh.js";
import { formatBytes, formatDate, timeZoneLabel } from "../format.js";
import { statusBadge } from "../status.js";
import { reviewRetention } from "./reviewed-retention.js";
import type { EffectiveRuntimeSetting } from "../../../../../packages/server-setup-core/src/runtime-settings.mjs";
import type { AdminMessage } from "../../admin-messages.js";
import { createBackups } from "./backups.js";
import { healthStatus, serviceStatus, healthIssues } from "./health-status.js";
import { managementWork } from "./management-work.js";
import { resourceReasonMessages, resourceStatus } from "./resource-status.js";
import { reverseProxyWarning } from "./reverse-proxy-warning.js";
import {
  blockDialog,
  formText,
  required,
  requireElement,
  type AdminView,
  projectPinningHelp,
  retentionSelect,
  retentionSettingLabel,
  selectOptions,
} from "./view.js";
import { workerUnavailableLabel } from "./worker-status.js";
import {
  outputStatusFields,
  outputWarning,
} from "../../../../../packages/server-setup-core/src/output-status-view.mjs";

type RuntimeLimit = EffectiveRuntimeSetting;

interface TicketKeys {
  activeKid: string;
  verificationKids: readonly string[];
}

interface AuditPage {
  items: AuditEntry[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export function isTicketKeys(v: unknown): v is TicketKeys {
  return record(v) && isString(v.activeKid) && strings(v.verificationKids);
}
export function isSettings(v: unknown): v is { effective: RuntimeLimit[] } {
  return (
    record(v) &&
    arrayOf(
      (x) =>
        record(x) &&
        hasText(x, "key", "unit", "source") &&
        ["database", "default", "host"].includes(x.source) &&
        isNumber(x.minimum) &&
        isNumber(x.maximum) &&
        x.minimum <= x.maximum &&
        optional(x.minimumEnabled, isNumber) &&
        optional(x.allowOff, isBoolean) &&
        optional(x.appliesToNewJobs, isBoolean) &&
        [x.value, x.fallback].every(
          (n) => isNumber(n) || (n === "off" && x.allowOff === true),
        ),
    )(v.effective)
  );
}
export function isAuditPage(v: unknown): v is AuditPage {
  return (
    record(v) &&
    [v.page, v.pageSize, v.total, v.totalPages].every(Number.isSafeInteger) &&
    arrayOf(
      (x) =>
        record(x) &&
        hasText(
          x,
          "id",
          "created_at",
          "actor_type",
          "action",
          "target_type",
          "target_id",
          "result",
        ) &&
        [
          "actor_id",
          "actor_name",
          "target_name",
          "metadata_json",
          "outcome",
        ].every((k) => nullable(x[k], isString)) &&
        nullable(
          x.completion,
          (c) =>
            record(c) &&
            hasText(c, "result", "created_at") &&
            nullable(c.metadata_json, isString),
        ),
    )(v.items)
  );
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
  external: "auditApplicant",
};
const auditTargetLabels: Readonly<Record<string, AdminMessage>> = {
  ...auditActorLabels,
  "auth-configuration": "authentication",
  application_update: "applicationUpdate",
  font: "fonts",
  font_update_target: "auditFontUpdateTarget",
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
  "sign-in-request": "sign_in_pending",
};

export function auditTypeLabel(kind: "actor" | "target", type: string) {
  const labels = kind === "actor" ? auditActorLabels : auditTargetLabels;
  return Object.hasOwn(labels, type) ? labels[type] : undefined;
}

export function createSystem(view: AdminView, auditCatalog?: AuditLabels) {
  const {
    adminMessage: t,
    confirmDialog,
    details,
    displayLabel,
    esc,
    formDialog,
    me,
    out,
    request,
  } = view;
  const { backups } = createBackups(view);
  const label = (key: AdminMessage) => esc(t(key));
  const panel = (key: AdminMessage, content: string) =>
    `<section class="sec"${key === "resourceStatus" ? ' id="storage"' : ""}><h2>${label(key)}</h2>${content}</section>`;
  const post = (path: string, value: object) =>
    request(path, { method: "POST", ...view.jsonBody(value) });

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
    draft_preview_keep_generations: t("draftGenerations"),
    draft_preview_max_retained_bytes_per_project: t("draftPreviewSizeLimit"),
    source_history_retention_days: t("inputHistory"),
    audit_log_retention_days: t("auditRetention"),
    project_output_mode: t("projectOutputMode"),
    allow_project_artifact_pinning: t("pinningSetting"),
    job_history_retention_days: t("jobHistoryRetention"),
    preview_max_dpi: t("pngSizeDpi"),
    preview_max_edge_pixels: t("pngEdgeLimit"),
    preview_max_pixels: t("pngSizeValuePixels"),
    preview_max_variants_per_page: t("pngPageLimit"),
    preview_max_variants_per_job: t("pngJobLimit"),
  } satisfies Record<RuntimeLimit["key"], string>;

  function settingName(item: AuditEntry) {
    if (item.target_type !== "system_setting") return;
    return Object.hasOwn(settingLabels, item.target_id)
      ? settingLabels[item.target_id]
      : retentionSettingLabel(item.target_id, t);
  }
  async function settings() {
    const signal = view.beginManagerWatch();
    const live = managementRefresh(view, signal);
    let previous = "";
    const source = adminSource("/system/config", (value) => {
      const response = readResponseField(
        value,
        isSettings,
        t("theServerReturnedAnInvalidResponse"),
      );
      const next = JSON.stringify(response.effective);
      if (previous === next) return;
      if (previous) invalidateDialog(view);
      if (!render(response.effective)) return false;
      previous = next;
    });
    const initial = await request("/system/config", {
      signal,
      retryInitialRead: true,
    });
    if (signal.aborted) return;
    source.change(initial);
    live.watch("return", [source], undefined, Date.now());
    function render(entries: RuntimeLimit[]) {
      const sourceLabels: Record<RuntimeLimit["source"], string> = {
        database: t("adminOverride"),
        host: t("hostSetting"),
        default: t("builtInDefault"),
      };
      const configs = entries.map((entry) => {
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
        if (entry.unit === "px" || entry.unit === "DPI" || entry.unit === "PNG")
          unit = entry.unit;
        const timeUnit =
          entry.unit === "hours"
            ? "hour"
            : entry.unit === "days"
              ? "day"
              : null;
        const time =
          timeUnit &&
          new Intl.NumberFormat(document.documentElement.lang || undefined, {
            style: "unit",
            unit: timeUnit,
          });
        const format = (n: number | "off") =>
          retentionWord(key, n, t) ??
          (n === "off" || (n === 0 && entry.minimumEnabled !== undefined)
            ? t("resourceOff")
            : isBytes && scale === mib
              ? view.bytes(n)
              : timeUnit === "hour" && n > 0 && n % 24 === 0
                ? new Intl.NumberFormat(document.documentElement.lang, {
                    style: "unit",
                    unit: "day",
                  }).format(n / 24)
                : time
                  ? time.format(n)
                  : unit
                    ? `${n / scale} ${unit}`
                    : String(n / scale));
        return {
          ...entry,
          label: settingLabels[key] ?? key,
          value: value === "off" ? value : value / scale,
          min: minimum / scale,
          max: Math.floor(maximum / scale),
          scale,
          unit:
            timeUnit === "hour"
              ? t("hourUnit")
              : timeUnit === "day"
                ? t("dayUnit")
                : unit,
          format,
          display: format(value),
          fallbackDisplay: format(fallback),
        };
      });
      const groups = [
        [
          "queueSettings",
          [
            "max_queue_length",
            "max_user_active_jobs",
            "max_service_account_active_jobs",
            "resource_shortage_limit_minutes",
          ],
        ],
        [
          "serverLoad",
          [
            "renderer_memory_psi_limit_percent",
            "renderer_io_psi_limit_percent",
          ],
        ],
        [
          "capacitySettings",
          [
            "max_user_storage_bytes",
            "draft_preview_max_retained_bytes_per_project",
            "draft_preview_keep_generations",
          ],
        ],
        [
          "pngLimits",
          [
            "preview_max_dpi",
            "preview_max_edge_pixels",
            "preview_max_pixels",
            "preview_max_variants_per_page",
            "preview_max_variants_per_job",
          ],
        ],
        [
          "historyAuditRetention",
          ["source_history_retention_days", "audit_log_retention_days"],
        ],
        [
          "projectArtifactRetention",
          ["project_output_mode", "allow_project_artifact_pinning"],
        ],
        [
          "retentionSettings",
          [
            "source_orphan_retention_minutes",
            "artifact_retention_hours",
            "source_retention_hours",
            "project_artifact_retention_hours",
            "preview_retention_hours",
            "log_retention_hours",
            "draft_preview_retention_hours",
            "job_history_retention_days",
          ],
        ],
      ] as const;
      const html = groups
        .map(([heading, keys]) => {
          const rows = keys
            .map((key) => configs.find((c) => c.key === key))
            .filter((c) => c !== undefined);
          if (!rows.length) return "";
          const display = (value: string) =>
            heading === "pngLimits"
              ? `<span class="nowrap">${esc(value)}</span>`
              : esc(value);
          return `<section class="sec"><h2>${label(heading)}</h2>${heading === "retentionSettings" ? `<p class="small muted">${label("newJobsOnly")}</p><button class="btn" data-retention>${label("existingRetention")}</button>` : ""}<table class="list set" role="table"><thead role="rowgroup"><tr role="row">${(["settings", "effectiveValue", "configurationSource", "hostDefault", "actions"] as const).map((key) => `<th role="columnheader">${label(key)}</th>`).join("")}</tr></thead><tbody role="rowgroup">${rows.map((c) => `<tr role="row"><td class="main" role="cell">${esc(c.label)}</td><td role="cell" class="val named" data-label="${label("effectiveValue")}">${display(c.display)}</td><td role="cell" class="${c.source === "database" ? "over" : "sub"}">${esc(sourceLabels[c.source])}</td><td class="sub named" data-label="${label("hostDefault")}" role="cell">${display(c.fallbackDisplay)}</td><td role="cell" class="act"><button class="btn quiet" data-config="${esc(c.key)}" aria-label="${esc(t("editSetting", { setting: c.label }))}">${label("edit")}</button></td></tr>`).join("")}</tbody></table></section>`;
        })
        .join("");
      if (previous) {
        if (!updatePanel(out, html)) return false;
      } else out.innerHTML = html;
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
        const result = await request(
          "/system/config/preview?" + query.toString(),
        );
        const hours = (x: unknown) =>
          record(x) && isNumber(x.current) && isNumber(x.proposed);
        if (
          !record(result) ||
          !isNumber(result.currentValue) ||
          !isNumber(result.proposedValue) ||
          !optional(
            result.effectiveHours,
            (h) => record(h) && hours(h.oneOff) && hours(h.project),
          ) ||
          !optional(result.sharedSourceDeadlineMayExtend, isBoolean)
        )
          throw new Error(t("theServerReturnedAnInvalidResponse"));
        return result as {
          currentValue: number;
          proposedValue: number;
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
          summary: `${
            effectiveHours
              ? `<dl class="kv">
            <dt>${label("retentionConfigured")}</dt><dd>${esc(configured)}</dd>
            <dt>${label("retentionOneOffEffective")}</dt><dd>${esc(range(effectiveHours.oneOff.current, effectiveHours.oneOff.proposed))}</dd>
            <dt>${label("retentionProjectEffective")}</dt><dd>${esc(range(effectiveHours.project.current, effectiveHours.project.proposed))}</dd></dl>`
              : `<p>${esc(configured)}</p>`
          }
          <p>${label("newJobsOnly")}</p>
          ${impact.sharedSourceDeadlineMayExtend ? `<p>${esc(t("retentionSharedSource"))}</p>` : ""}`,
          reason: true,
          submitLabel: title,
          reload: false,
          afterSuccess: () => live.refresh(),
          successMessage: t(reset ? "settingReset" : "settingsUpdated"),
          onSubmit: (form) =>
            reset
              ? resetConfig(config.key, form.get("reason"))
              : setConfig(config.key, value, form.get("reason")),
        });
      }
      out.onclick = (event) => {
        if (
          event.target instanceof Element &&
          event.target.closest("[data-retention]")
        ) {
          reviewRetention(view, live, signal);
          return;
        }
        const button =
          event.target instanceof Element
            ? event.target.closest<HTMLButtonElement>("[data-config]")
            : null;
        if (!button) return;
        const config = required(
          configs.find((entry) => entry.key === button.dataset.config),
          "runtime setting",
        );
        const range = config.appliesToNewJobs
          ? `${config.maximum === Number.MAX_SAFE_INTEGER ? `≥ ${config.min} ${config.unit}` : `${config.min} – ${config.max}`}${config.minimum === 0 ? ` (0 = ${t("disabled")})` : ""}`
          : config.minimumEnabled !== undefined
            ? t("shortageLimitHelp")
            : t("ownerRequiredToIncreaseLimit", {
                min: config.min,
                max: config.max,
                unit: config.unit,
              });
        const title =
          config.key === "allow_project_artifact_pinning"
            ? config.label
            : t("editSetting", { setting: config.label });
        const choice = retentionSelect(
          config.key,
          config.value,
          me.role === "owner"
            ? config.max
            : Math.min(config.max, Number(config.value)),
          t,
        );
        const help = projectPinningHelp(config.key, t);
        const field = `<dl class="kv wide"><dt>${label("currentValue")}</dt><dd>${esc(config.display)}</dd><dt>${label("configurationSource")}</dt><dd>${esc(sourceLabels[config.source])}</dd><dt>${label("hostDefault")}</dt><dd>${esc(config.fallbackDisplay)}</dd></dl>
      <label class="wide">${label("newValue")} ${config.unit ? "(" + esc(config.unit) + ")" : ""}
      ${
        choice ??
        `<input name="value" ${config.allowOff ? 'pattern="off|[0-9]{1,3}([.][0-9]{1,2})?" maxlength="6" autocomplete="off"' : `type="number" min="${config.min}" max="${config.max}"`} value="${esc(config.value)}" required autofocus>
      <small>${config.allowOff ? label("psiLimitHelp") + " " + esc(range) : esc(range)}</small>`
      }</label>
      ${help}
      ${config.allowOff ? `<p class="wide warnline" data-icon="warning">${label("psiLimitRisk")}</p>` : ""}
      ${config.appliesToNewJobs ? "" : `<label class="wide">${label("reasonForThisActionSavedIn")}<input name="reason" required maxlength="500"><small>${label("doNotEnterSecretsOrApi")}</small></label>`}
      ${config.source === "database" ? `<button class="quiet wide" data-config-reset="${esc(config.key)}" type="button">${label("returnToHostDefault")}</button>` : ""}`;
        const dialog = formDialog({
          title,
          fields: field,
          reload: false,
          submitLabel: t(config.appliesToNewJobs ? "preview" : "saveChanges"),
          onSubmit: async (form, dialog) => {
            const raw = formText(form, "value");
            const value =
              raw === "off"
                ? "off"
                : (retentionCode(config.key, raw) ??
                  Number(raw) * config.scale);
            if (
              value !== "off" &&
              ((config.allowOff && (value <= 0 || value > 100)) ||
                (config.minimumEnabled !== undefined &&
                  value !== 0 &&
                  value < config.minimumEnabled))
            )
              throw new Error(config.allowOff ? t("psiLimitHelp") : range);
            if (config.appliesToNewJobs && value !== "off") {
              const impact = await retentionImpact(config.key, value);
              live.assertCurrent(dialog);
              return { value, impact };
            }
            await setConfig(config.key, value, form.get("reason"));
            return null;
          },
          afterSuccess: (result) => {
            if (result) confirmRetention(config, result.impact, result.value);
            else {
              view.ok.textContent = t("settingsUpdated");
              live.refresh();
            }
          },
        });
        const reset = dialog.querySelector<HTMLButtonElement>(
          "[data-config-reset]",
        );
        if (reset)
          reset.onclick = view.adminAction(async () => {
            if (config.appliesToNewJobs) {
              const impact = await retentionImpact(config.key);
              live.assertCurrent(dialog);
              confirmRetention(config, impact);
              return;
            }
            const title = t("returnToHostDefault");
            confirmDialog({
              title,
              description: config.label,
              summary: `<dl class="details">
          <dt>${label("effectiveValue")}</dt><dd>${esc(config.display)}</dd>
          <dt>${label("hostDefault")}</dt><dd>${esc(config.fallbackDisplay)}</dd>
        </dl>${help}`,
              reason: true,
              submitLabel: title,
              reload: false,
              afterSuccess: () => live.refresh(),
              successMessage: t("settingReset"),
              onSubmit: (form) => resetConfig(config.key, form.get("reason")),
            });
          });
      };
      return true;
    }
  }
  async function system() {
    const signal = view.beginManagerWatch();
    const initial = { signal, retryInitialRead: true };
    const invalid = t("theServerReturnedAnInvalidResponse");
    const refresh =
      out.parentElement?.querySelector<HTMLButtonElement>("#refresh");
    const aborted = () => signal.aborted;
    const failedRead = (error: unknown) => {
      if (error instanceof Error && error.message === invalid) return null;
      throw error;
    };
    function unreadable(message: AdminMessage): never {
      // The automatic watcher cannot start until the initial reads validate.
      out.replaceChildren();
      if (refresh) {
        refresh.hidden = false;
        refresh.setAttribute("aria-describedby", "error");
      }
      throw new Error(t(message));
    }
    const rawStatus = await request("/system/status", initial).catch(
      failedRead,
    );
    if (aborted()) return;
    if (!isSystemStatus(rawStatus)) unreadable("systemStatusInvalid");
    let status = rawStatus;
    let checking = false;
    const canWriteFonts = () =>
      status.writeEnabled &&
      status.maintenance !== "lockdown" &&
      status.maintenance !== "read-only";
    const canReview = () => status.fontsourcePaused && canWriteFonts();
    const rawKeys =
      me.role === "owner"
        ? await request("/system/ticket-keys", initial).catch(failedRead)
        : null;
    if (signal.aborted) return;
    let keys =
      me.role === "owner"
        ? isTicketKeys(rawKeys)
          ? rawKeys
          : unreadable("ticketKeysInvalid")
        : null;
    if (refresh) {
      refresh.hidden = true;
      refresh.removeAttribute("aria-describedby");
    }
    const live = managementRefresh(view, signal);
    const editingFont = () =>
      document.querySelector("dialog[open][data-font-editor]");
    const sources = [
      adminSource("/system/status", (value) => {
        const next = readResponseField(value, isSystemStatus, invalid);
        if (
          status.maintenance !== next.maintenance ||
          status.writeEnabled !== next.writeEnabled ||
          (!editingFont() &&
            (JSON.stringify(status.revokedTicketKids) !==
              JSON.stringify(next.revokedTicketKids) ||
              status.fontsourcePaused !== next.fontsourcePaused ||
              status.worker !== next.worker))
        )
          invalidateDialog(view);
        status = next;
        for (const button of out.querySelectorAll<HTMLButtonElement>(
          "[data-font-edit]",
        ))
          button.disabled = !canWriteFonts();
        return renderStatus(false);
      }),
    ];
    if (keys)
      sources.push(
        adminSource("/system/ticket-keys", (value) => {
          const next = readResponseField(value, isTicketKeys, invalid);
          if (!editingFont() && JSON.stringify(keys) !== JSON.stringify(next))
            invalidateDialog(view);
          keys = next;
          return renderStatus(false);
        }),
      );
    renderStatus(true);
    const storage = out.querySelector("#storage");
    if (storage && location.hash === "#storage") storage.scrollIntoView();
    live.watch(
      "overview",
      sources,
      watchFontUpdates(view, signal, canWriteFonts),
      Date.now(),
    );
    function renderStatus(first: boolean) {
      const renderingLabels: Readonly<Record<string, string>> = {
        idle: t("standbyStartsOnRequest"),
        starting: t("starting"),
        unavailable: t("unavailable"),
      };
      const services = status.httpServices?.managed
        ? status.httpServices.services.map(({ service, state }) =>
            serviceStatus(t, service, state),
          )
        : [];
      const httpServices = services.length
        ? `<table class="list" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">${label("service")}</th><th role="columnheader">${label("status")}</th></tr></thead><tbody role="rowgroup">${services.map(({ name, icon, value }) => `<tr role="row"><td class="main" role="cell">${esc(name)}</td><td role="cell">${statusBadge(icon, value)}</td></tr>`).join("")}</tbody></table>`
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
      const storageWarning = output && outputWarning(output, t);
      const recorded = status.revokedTicketKids ?? [];
      const keySummary = keys?.verificationKids.some(
        (id) => id !== keys?.activeKid && !recorded.includes(id),
      )
        ? `<button id="ticket-revoke" class="danger">${label("revokeOldSigningKey")}</button>`
        : "";
      const admission = status.rendering?.admission;
      const health = status.health;
      const serviceIssues = services.filter((item) => item.icon === "warning");
      const serviceProblem = serviceIssues.length > 0;
      const causes = serviceIssues.map(({ name, value }) => name + " " + value);
      if (!status.writeEnabled) causes.push(t("writes") + " " + t("disabled"));
      if (
        status.rendering?.state === "unavailable" ||
        status.rendering?.state === "starting"
      )
        causes.push(t("worker") + " " + workerLabel);
      causes.push(...healthIssues(t, health));
      if (admission?.fresh === false) causes.push(t("resourceNotCurrent"));
      if (admission?.findings.length || admission?.reasons.length)
        causes.push(t("resourceStatus"));
      if (output?.lastVerification.result === "failed")
        causes.push(t("outputProtection") + " " + t("failed"));
      else if (output?.warning || output?.effectiveMode === "monitoring")
        causes.push(t("outputProtection"));
      const recovery = status.httpsManagement?.recovery;
      if (recovery === "setup-pending" || recovery === "reload-pending")
        causes.push(
          t(
            recovery === "setup-pending"
              ? "httpsSetupPending"
              : "httpsReloadPending",
          ),
        );
      const problems = Boolean(
        causes.length || status.reverseProxyWarning || status.fontsourcePaused,
      );
      const count = status.jobs?.reduce(
        (n, row) =>
          n +
          ([
            "reserved",
            "uploading",
            "queued",
            "validating",
            "running",
          ].includes(row.status)
            ? row.count
            : 0),
        0,
      );
      const warning = (body: string) =>
        `<div class="notice warning" data-icon="warning"><div>${body}</div></div>`;
      const maintenance = status.maintenance;
      const maintenanceLabel =
        maintenance === "reject-new-jobs"
          ? t("rejectNewJobs")
          : displayLabel(maintenance);
      const maintenanceText =
        maintenance === "reject-new-jobs"
          ? t("newRenderingRequestsWillNoLonger")
          : maintenance === "lockdown"
            ? t("stopAllUse")
            : t("stopNewWorkAndAllowReads");
      const workerPaused = status.worker !== "running";
      const lead = (icon: string, title: string, body: string, action = "") =>
        `<div class="lead-state" data-icon="${icon}"><div><strong ${icon === "success" ? "data-healthy" : ""}>${title}</strong><p>${body}</p></div>${action ? `<div class="actions">${action}</div>` : ""}</div>`;
      const normal = `<button data-maint="normal">${label("returnToNormalOperation2")}</button>`;
      const resume = `<button data-worker="resume">${label("resume")}</button>`;
      const reviewButton = canReview()
        ? `<div class="actions"><button id="fontsource-preview" ${checking ? "disabled" : ""}>${label("fontsourcePreview")}</button></div>`
        : "";
      const overview = `${maintenance !== "normal" ? lead("warning", esc(maintenanceLabel), esc(maintenanceText), normal) : ""}
    ${workerPaused ? lead("warning", label("worker") + " (" + esc(workerLabel) + ")", label("returnToNormalOperation"), resume) : ""}
    ${!workerPaused && maintenance === "normal" ? lead(problems ? "warning" : "success", label(problems ? "needsAttention" : "healthy"), [...new Set(causes), count === undefined ? "" : t("runningOrQueuedCount", { count })].filter(Boolean).map(esc).join("<br>")) : ""}
    ${admission?.reasons.length ? warning(esc(admission.reasons.map((reason) => t(resourceReasonMessages[reason] ?? "unknown")).join(" "))) : ""}
    ${storageWarning ? warning(esc(storageWarning)) : ""}${output?.configuredMode === "tmpfs" ? warning(label("outputTmpfsWarning")) : ""}
    ${reverseProxyWarning(view, status.reverseProxyWarning)}
    <div id="fontsource-review"${status.fontsourcePaused ? "" : " hidden"}>${status.fontsourcePaused ? warning(label("fontsourcePaused") + reviewButton) : ""}</div>
    <section class="sec"><div class="sec-head"><h2>${label("status")}</h2><div class="actions"><a href="/admin/settings/">${label("settings")}</a>${me.role === "owner" ? `<a href="/admin/backups/">${label("backups")}</a>` : ""}</div></div>
    <table class="list" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">${label("target")}</th><th role="columnheader">${label("status")}</th></tr></thead><tbody role="rowgroup">${[
      [
        t("maintenance"),
        maintenance === "normal" ? "success" : "warning",
        maintenanceLabel,
      ],
      [
        t("worker"),
        workerPaused
          ? "disabled"
          : status.rendering?.state === "unavailable"
            ? "failed"
            : status.rendering?.state === "running"
              ? "success"
              : "info",
        workerLabel,
      ],
      [
        t("writes"),
        status.writeEnabled ? "success" : "disabled",
        t(status.writeEnabled ? "enabled" : "disabled"),
      ],
    ]
      .map(
        ([title, icon, value]) =>
          `<tr role="row"><td role="cell" class="main">${esc(title)}</td><td role="cell">${statusBadge(String(icon), String(value))}</td></tr>`,
      )
      .join("")}</tbody></table>
    ${health === undefined ? "" : healthStatus(view, health)}
    ${httpServices ? `<details data-service-list${serviceProblem ? " open" : ""}><summary>${label("httpServices")}</summary>${httpServices}</details>` : ""}</section>
    ${
      status.httpsManagement
        ? panel(
            "httpsManagement",
            `<p>${status.reverseProxyWarning === null ? label("httpsDirect") + " " : ""}${httpsStatusMessages(status.httpsManagement).map(label).join(" ")} ${label("httpsOperator")}</p>
      <p>${label("httpsRoot")}</p>
      <dl class="defs"><dt>${label("httpsInspect")}</dt><dd><code>n624-latex server config ingress-policy status --format text</code></dd>
      <dt>${label("httpsInterrupted")}</dt><dd><code>n624-latex server config status</code></dd>
      <dt>${label("httpsRecover")}</dt><dd><code>n624-latex server config recover</code></dd></dl>
      <p class="small muted">${label("httpsConflict")}</p>`,
          )
        : ""
    }
    ${admission === undefined ? "" : panel("resourceStatus", resourceStatus(view, admission, status.rendering?.shortageLimit))}
    ${status.managementWork?.length ? panel("managementWorkWaiting", managementWork(view, status.managementWork)) : ""}
    ${
      output?.lastVerification
        ? panel(
            "outputProtection",
            `<dl class="kv">${outputStatusFields(output, t, formatBytes)
              .map(
                ([name, value, detail, shared]) =>
                  `<dt>${esc(name)}</dt><dd>${esc(value)}${detail && !shared ? `<p class="small muted">${esc(detail)}</p>` : ""}</dd>${shared ? `<dt>${esc(shared)}</dt><dd>${esc(detail)}</dd>` : ""}`,
              )
              .join("")}</dl>`,
          )
        : ""
    }`;
      const actions = `<section class="sec"><h2>${label("actions")}</h2><ul class="ops">
      <li><div><strong>${label("maintenance")}</strong><p><strong>${label("readOnly")}</strong> ${label("stopNewWorkAndAllowReads")}</p><p><strong>${label("emergencyLockdown")}</strong> ${label("stopAllUse")}</p></div>
      <div class="actions">${maintenance !== "normal" ? normal : ""}${maintenance !== "read-only" ? `<button data-maint="read-only">${label("readOnly")}</button>` : ""}${maintenance !== "lockdown" ? `<button data-maint="lockdown" class="danger">${label("emergencyLockdown")}</button>` : ""}</div></li>
      <li><div><strong>${label("worker")}</strong><p><strong>${label("pause")}</strong> ${label("pauseStopsTheWorkerFromTaking")}</p><p><strong>${label("drain")}</strong> ${label("drainHelp")}</p></div><div class="actions">${workerPaused ? resume : `<button data-worker="pause">${label("pause")}</button><button data-worker="drain">${label("drain")}</button>`}</div></li>
      ${keys && me.role === "owner" && (keySummary || recorded.length) ? `<li><div><strong>${label("signingKeyRevocation")}</strong><p>${esc(t("cannotRevokeActiveKey", { keyId: keys.activeKid }))} ${label("switchToANewKeyAnd")} ${keySummary ? label("keepTheOldKeyFileFor") : ""}</p>${recorded.map((id) => `<p>${label("revokedState")} ${esc(id)}</p>`).join("")}</div><div class="actions">${keySummary}</div></li>` : ""}
    </ul></section>`;
      if (first)
        out.innerHTML = `<div id="overview">${overview}</div><div id="operate">${actions}</div><details class="sec"><summary>${label("detailedDataJson")}</summary><pre id="system-json" tabindex="0" role="region" aria-label="${label("detailedDataJson")}"></pre></details>`;
      const shown =
        first || updatePanel(requireElement(out, "#overview"), overview);
      const active =
        first || updatePanel(requireElement(out, "#operate"), actions);
      const json = requireElement<HTMLElement>(out, "#system-json");
      const data = JSON.stringify(status, null, 2);
      if (first) json.textContent = data;
      else if (!patchReadout(json, data)) {
        const details = json.closest("details");
        if (details && !details.open)
          details.ontoggle = () => {
            if (details.open)
              patchReadout(json, JSON.stringify(status, null, 2));
          };
        else return false;
      }
      return shown && active;
    }
    async function reviewFontsource(button: HTMLButtonElement) {
      if (checking || !canReview()) return;
      checking = true;
      button.disabled = true;
      view.err.textContent = "";
      view.ok.textContent = "";
      const send = (path: string, body: object) =>
        request("/system/fontsource/" + path, {
          method: "POST",
          signal,
          ...view.jsonBody(body),
        });
      try {
        const preview = await send("preview", {});
        if (
          signal.aborted ||
          !button.isConnected ||
          !canReview() ||
          document.querySelector("dialog[open]")
        )
          return;
        if (
          !record(preview) ||
          !isString(preview.previewToken) ||
          !/^[a-f0-9]{64}$/.test(preview.previewToken)
        )
          throw new Error(invalid);
        const { previewToken } = preview;
        confirmDialog({
          title: t("fontsourceConfirm"),
          danger: true,
          summary: `<p>${label("fontsourceRisk")}</p>`,
          submitLabel: t("fontsourceConfirm"),
          successMessage: t("fontsourceConfirmed"),
          reload: false,
          afterSuccess: () => live.refresh(),
          onSubmit: async (_, dialog) => {
            live.assertCurrent(dialog);
            try {
              const result = await send("confirm", { previewToken });
              if (!record(result) || result.fontsourcePaused !== false)
                throw new Error(invalid);
              // The dialog may restore focus synchronously on close. Its
              // trigger is going away on the next verified status read.
              if (dialog.open) button.disabled = true;
            } catch (error) {
              blockDialog(dialog, t("fontsourceFailed"));
              live.refresh();
              throw error;
            }
          },
        });
      } catch {
        if (!signal.aborted) {
          view.err.textContent = t("fontsourceFailed");
          live.refresh();
        }
      } finally {
        checking = false;
        button.disabled = false;
      }
    }
    function maintain(button: HTMLElement) {
      const mode = button.dataset.maint;
      if (mode === "normal") {
        confirmDialog({
          title: t("returnToNormalOperation2"),
          summary: `<p>${label("exitMaintenanceModeAndResumeAccepting")}</p>`,
          submitLabel: t("returnToNormalOperation2"),
          successMessage: t("maintenanceModeChanged"),
          reload: false,
          afterSuccess: () => live.refresh(),
          onSubmit: () => post("/system/maintenance/disable", {}),
        });
        return;
      }
      const lockdown = mode === "lockdown";
      formDialog({
        title: t(lockdown ? "startEmergencyLockdown" : "enableReadOnlyMode"),
        description: lockdown ? "" : t("stopNewWorkAndAllowReads"),
        fields: `<div class="wide notice warning">${
          lockdown
            ? `<strong>${label("stopAllUse")}</strong>`
            : t("newRenderingRequestsWillNoLonger")
        }</div><label class="wide">${label("reasonForStarting")}<input name="reason" required maxlength="500" autofocus></label>`,
        submitLabel: t(lockdown ? "emergencyLockdown" : "enableReadOnlyMode"),
        danger: lockdown,
        successMessage: t("maintenanceModeChanged"),
        reload: false,
        afterSuccess: () => live.refresh(),
        onSubmit: (form) =>
          post("/system/maintenance/enable", {
            mode,
            reason: form.get("reason"),
          }),
      });
    }
    function worker(button: HTMLElement) {
      const action = required(button.dataset.worker, "worker action");
      const labels: Readonly<Record<string, string>> = {
        pause: t("pause"),
        drain: t("drain"),
        resume: t("resume"),
      };
      const actionLabel = required(labels[action], "worker action label");
      confirmDialog({
        title: t("workerAction", { action: actionLabel }),
        summary: `<p>${esc(t("confirmWorkerState", { state: actionLabel }))}</p><p>${label(action === "resume" ? "returnToNormalOperation" : action === "drain" ? "drainHelp" : "pauseStopsTheWorkerFromTaking")}</p>`,
        submitLabel: actionLabel,
        danger: action === "pause",
        successMessage: t("workerStateChanged"),
        reload: false,
        afterSuccess: () => live.refresh(),
        onSubmit: () => post("/worker/" + action, {}),
      });
    }
    out.onclick = (event) => {
      const button =
        event.target instanceof Element ? event.target.closest("button") : null;
      if (!button) return;
      if (button.id === "fontsource-preview")
        return void reviewFontsource(button);
      if (button.dataset.maint) return maintain(button);
      if (button.dataset.worker) return worker(button);
      if (button.id === "ticket-revoke" && keys) {
        const expiryDate = new Date(Date.now() + 86400000);
        const defaultExpiry = new Date(
          expiryDate.getTime() - expiryDate.getTimezoneOffset() * 60000,
        )
          .toISOString()
          .slice(0, 16);
        const options = keys.verificationKids
          .filter(
            (kid) =>
              kid !== keys?.activeKid &&
              !status.revokedTicketKids?.includes(kid),
          )
          .map((kid) => `<option value="${esc(kid)}">${esc(kid)}</option>`)
          .join("");
        formDialog({
          title: t("revokeOldSigningKey"),
          description: t("activeKeyCannotBeSelected", {
            keyId: keys.activeKid,
          }),
          fields: `<div class="wide notice warning"><strong>${label("thisOperationAffectsExistingTokens")}</strong> ${label("keepTheRevocationRecordForAt")}</div>
          <label>${label("oldKeyId")}<select name="kid" autofocus>${options}</select></label>
          <label>${label("revocationRecordExpiry")} (${esc(timeZoneLabel(document.documentElement.lang))})<input name="expiresAt" type="datetime-local" value="${defaultExpiry}" required></label>
          <label class="wide">${label("reason")}<input name="reason" required maxlength="500"></label>`,
          submitLabel: t("revokeOldSigningKey"),
          danger: true,
          successMessage: t("signingKeyRevoked"),
          reload: false,
          afterSuccess: () => live.refresh(),
          onSubmit: (form) => {
            const kid = encodeURIComponent(formText(form, "kid"));
            return post(`/system/ticket-keys/${kid}/revoke`, {
              reason: form.get("reason"),
              expiresAt: new Date(formText(form, "expiresAt")).toISOString(),
            });
          },
        });
      }
    };
  }

  function audit() {
    const locale = document.documentElement.lang;
    const catalog = required(auditCatalog, "audit labels");
    const options = (entries: [string, string][]) =>
      `<option value="">${label("all")}</option>` + selectOptions(entries);

    out.innerHTML = `<form id="audit-filter" class="filter audit">
      <label class="field">${label("actions")}<select name="action">${options(auditActionOptions(catalog, document.documentElement.lang))}</select></label>
      <label class="field">${label("actor")}<input name="actor" placeholder="${label("user")} / ID"></label>
      <label class="field">${label("target")}<input name="target" placeholder="${label("jobs")} / ID"></label>
      <label class="field">${label("result")}<select name="outcome">${options(auditChoices.map((value) => [value, catalog.text[value] ?? value]))}</select></label>
      <label class="field">${label("startDateAndTime")} (${esc(timeZoneLabel(locale))})<input name="from" type="datetime-local"></label>
      <label class="field">${label("endDateAndTime")} (${esc(timeZoneLabel(locale))})<input name="to" type="datetime-local"></label>
      <div class="actions"><button>${label("filter")}</button><button type="reset" class="quiet">${label("clear2")}</button></div>
    </form><div id="audit-table"></div><div class="livebar only-btn" role="status" id="audit-new"></div>`;
    const form = requireElement<HTMLFormElement>(out, "#audit-filter");
    const signal = view.beginManagerWatch();
    const live = managementRefresh(view, signal);
    const results = requireElement<HTMLElement>(out, "#audit-table");
    const news = requireElement<HTMLElement>(out, "#audit-new");
    const link = (
      type: string,
      id: string | undefined | null,
      name: string,
      exists: boolean,
    ) => {
      const text = esc(name);
      if (!exists || !id) return text;
      const key = encodeURIComponent(id);
      let href = "";
      switch (type) {
        case "job":
        case "render":
          href = "/admin/jobs/?job=" + key;
          break;
        case "source":
          href = "/admin/sources/?source=" + key;
          break;
        case "oauth":
          if (!id.startsWith("user_")) break;
          href = "/admin/users/?query=" + key;
          break;
        case "user":
          href = "/admin/users/?query=" + key;
          break;
        case "admin_key":
        case "api_key":
          href = "/admin/api-keys/?query=" + key;
          break;
        case "service_account":
          href = "/admin/service-accounts/?query=" + key;
          break;
        case "application_update":
          href = "/admin/updates/";
          break;
        case "tex_environment":
          href = "/admin/tex-environment/";
          break;
        case "system_setting":
          href = "/admin/settings/";
          break;
        case "backup":
          href = "/admin/backups/";
          break;
      }
      return href ? `<a href="${esc(href)}">${text}</a>` : text;
    };
    type Entry = AuditEntry;
    const row = (item: Entry) => {
      const {
        action: title,
        outcome,
        result,
        actor,
        target,
      } = describeAudit(item, catalog, me.role === "owner");
      const name = settingName(item);
      const transitions = retentionAudit(item, t)
        ?.transitions.map((change) => {
          const values = [change.before, change.after]
            .filter(Boolean)
            .join(" → ");
          return esc(
            `${retentionSettingLabel(change.name, t) ?? change.name}: ${values}`,
          );
        })
        .join("<br>");
      const actorLabel = auditTypeLabel("actor", item.actor_type);
      const targetLabel = auditTypeLabel("target", item.target_type);
      return `<tr role="row"><td role="cell" class="main">${esc(title)}${transitions ? `<br>${transitions}` : ""}</td>
      <td role="cell">${statusBadge(outcome === "in_progress" ? "running" : outcome, result)}</td>
      <td class="sub" role="cell">${!item.actor_id && !item.actor_name ? esc(actorLabel ? t(actorLabel) : item.actor_type) : link(item.actor_type, item.actor_id, actor, Boolean(item.actor_name))}</td>
      <td class="sub" role="cell">${name ? link("system_setting", item.target_id, name, true) : item.target_name === undefined && target === item.target_id ? esc(targetLabel ? t(targetLabel) : item.target_type) : link(item.action.startsWith("backup.") ? "backup" : item.target_type, item.target_id, target, item.target_name !== null)}</td>
      <td class="when num" role="cell">${esc(formatDate(item.created_at, locale, "list"))}</td>
      <td class="act" role="cell"><details class="menu"><summary class="btn quiet icon" data-icon="more" aria-label="${label("moreActions")}: ${esc(title)}"></summary><div><button class="item" data-log="${esc(item.id)}">${label("details")}</button><button class="item" data-copy-log="${esc(item.target_id)}">${label("copyId")}</button></div></details></td></tr>`;
    };
    let page = 1;
    let filters = new URLSearchParams();
    let shown: Entry[] = [];
    function show(data: AuditPage, patch = false) {
      shown = data.items;
      const { items, total, pageSize, totalPages } = data;
      const first = total === 0 ? 0 : (data.page - 1) * pageSize + 1;
      const last = Math.min(data.page * pageSize, total);
      news.replaceChildren();
      const html = `${items.length ? `<p class="tz">${esc(t("dailyZone", { zone: timeZoneLabel(locale) }))}</p><table role="table" class="list stack auditlist"><thead role="rowgroup"><tr role="row">${(["actions", "result", "actor", "target", "date", "actions"] as const).map((key) => `<th role="columnheader">${label(key)}</th>`).join("")}</tr></thead><tbody role="rowgroup">${items.map(row).join("")}</tbody></table>` : `<p>${label("auditEmpty")}</p>`}
      <div class="pager"><span>${esc(t("auditPageRange", { first, last, total }))}</span><div class="actions"><button id="audit-prev" ${page <= 1 ? "disabled" : ""}>${label("previousPageLink")}</button><button id="audit-next" ${page >= totalPages ? "disabled" : ""}>${label("nextPageLink")}</button></div></div>`;
      if (patch) updatePanel(results, html);
      else results.innerHTML = html;
    }
    results.onclick = (event) => {
      const button =
        event.target instanceof Element ? event.target.closest("button") : null;
      if (!button) return;
      if (button.id === "audit-prev") return changePage(page - 1);
      if (button.id === "audit-next") return changePage(page + 1);
      if (button.dataset.log) {
        const item = shown.find((entry) => entry.id === button.dataset.log);
        if (item)
          details(
            item,
            describeAudit(item, catalog).action,
            undefined,
            settingName(item),
          );
      }
      if (button.dataset.copyLog) {
        const id = button.dataset.copyLog;
        void Promise.resolve()
          .then(() => navigator.clipboard.writeText(id))
          .then(() => {
            view.ok.textContent = t("targetIdCopied");
          })
          .catch(() => {
            view.err.textContent = t("copyFailedSelectTheTextIn") + " " + id;
          });
      }
    };
    function changePage(number: number) {
      page = number;
      news.replaceChildren();
      const query = new URLSearchParams({
        page: String(page),
        pageSize: "50",
        view: "operations",
      });
      for (const [key, value] of filters) query.set(key, value);
      let first = true;
      live.watch("system", [
        adminSource("/audit-logs?" + query.toString(), (value) => {
          const data = readResponseField(
            value,
            isAuditPage,
            t("theServerReturnedAnInvalidResponse"),
          );
          if (first) {
            first = false;
            show(data);
            return;
          }
          if (
            shown.length === data.items.length &&
            shown.every((entry, i) => entry.id === data.items[i]?.id)
          ) {
            show(data, true);
            return;
          }
          if (page !== 1) return;
          const plan = planRows(
            shown.map((entry) => entry.id),
            data.items,
            {
              atTop: window.scrollY === 0,
              selected: !document.getSelection()?.isCollapsed,
              focused: out.contains(document.activeElement),
              dialogOpen: Boolean(
                document.querySelector(
                  "dialog[open],#audit-table details[open]",
                ),
              ),
            },
          );
          if (plan.pending.length) {
            const button =
              news.querySelector("button") ?? document.createElement("button");
            button.textContent = t("auditNew", { count: plan.pending.length });
            button.onclick = () => {
              show(data);
              window.scrollTo(0, 0);
            };
            if (!button.isConnected) news.replaceChildren(button);
          } else if (
            plan.prepend.length ||
            (!out.contains(document.activeElement) &&
              !document.querySelector(
                "dialog[open],#audit-table details[open]",
              ) &&
              document.getSelection()?.isCollapsed)
          )
            show(data);
        }),
      ]);
    }
    form.onsubmit = (event) => {
      event.preventDefault();
      const values = new FormData(form);
      filters = new URLSearchParams();
      for (const key of [
        "action",
        "actor",
        "target",
        "outcome",
        "from",
        "to",
      ]) {
        const value = formText(values, key, "").trim();
        if (value)
          filters.set(
            key,
            key === "from" || key === "to"
              ? new Date(value).toISOString()
              : value,
          );
      }
      changePage(1);
    };
    form.onreset = () => {
      filters = new URLSearchParams();
      changePage(1);
    };
    changePage(1);
  }
  return { system, settings, backups, audit };
}
