import {
  managementRefresh,
  adminSource,
  invalidateDialog,
  updatePanel,
} from "./management-refresh.js";
import { formatBytes, formatDate, timeZoneLabel } from "../format.js";
import { statusBadge } from "../status.js";
import type { AdminMessage } from "../../admin-messages.js";
import { formText, requireElement, type AdminView } from "./view.js";

interface BackupUnitState {
  active: string;
  result: string;
}

interface BackupStatus {
  backup: BackupUnitState;
  verification: BackupUnitState;
  latestVerification: { archive: string; verifiedAt: string } | null;
}

interface RetentionLimits {
  maxAgeDays: number;
  maxGenerations: number;
  maxTotalBytes: number;
}

interface RetentionPlan {
  keep?: string[];
  keptBytes?: number;
  deletedBytes?: number;
  delete: string[];
  protected: string[];
  warnings: string[];
}

interface PruneResult {
  at?: string;
  deleted?: string[];
  status: "succeeded" | "failed";
  warnings: string[];
}

interface RetentionStatus {
  archives?: { name: string; bytes: number }[];
  schedule: string;
  freeBytes: number;
  latestBackup?: { archive: string; modifiedAt: string } | null;
  policy: RetentionLimits | null;
  candidates: RetentionLimits | null;
  plan: RetentionPlan;
  proposedPlan: RetentionPlan | null;
  previewToken?: string | null;
  confirmationRequired?: boolean;
  lastRun: PruneResult | null;
}

interface RetentionConfirmation {
  policy: RetentionLimits;
  prune: PruneResult;
}

const retentionPath = "/backups/retention";
const limitFields = [
  ["maxAgeDays", "retentionMaxAge", 1],
  ["maxGenerations", "retentionMaxGenerations", 1],
  ["maxTotalBytes", "retentionMaxBytes", 0],
] as const;
const warningMessages: Readonly<Partial<Record<string, AdminMessage>>> = {
  RETENTION_CONFIRMATION_REQUIRED: "retentionReview",
  PROTECTED_OVER_AGE: "retentionProtectedOverAge",
  PROTECTED_OVER_GENERATIONS: "retentionProtectedOverGenerations",
  PROTECTED_OVER_BYTES: "retentionProtectedOverBytes",
};
const scheduleMessages = {
  daily: "retentionDaily",
  "every-12-hours": "retentionEvery12Hours",
  weekly: "retentionWeekly",
  custom: "retentionCustomSchedule",
} as const satisfies Record<string, AdminMessage>;

export function createBackups(view: AdminView) {
  const {
    adminMessage,
    formDialog,
    confirmDialog,
    esc,
    fmt,
    jsonBody,
    me,
    out,
    request,
  } = view;
  const label = (key: AdminMessage) => esc(adminMessage(key));
  const t = adminMessage;
  const count = (n: number) => esc(t("itemCount", { count: n }));
  function archiveList(archives: string[]) {
    return `<ul>${archives.map((archive) => `<li>${esc(archive)}</li>`).join("")}</ul>`;
  }

  function warnings(codes: string[]) {
    return codes.length
      ? `<div class="notice warning"><strong>${label("errorsAndWarnings")}</strong>
          <ul>${codes
            .map((code) => {
              const key = Object.hasOwn(warningMessages, code)
                ? warningMessages[code]
                : undefined;
              return `<li>${key ? label(key) : esc(code)}</li>`;
            })
            .join("")}</ul></div>`
      : "";
  }

  function deletionList(plan: RetentionPlan) {
    return `<p><strong>${label("retentionDeletionList")}</strong></p>
      ${plan.delete.length ? archiveList(plan.delete) : `<p>${label("retentionNoDeletions")}</p>`}`;
  }

  function planSummary(plan: RetentionPlan) {
    return `${deletionList(plan)}
      <p>${label("retentionProtection")}</p>
      ${plan.protected.length ? archiveList(plan.protected) : ""}
      ${warnings(plan.warnings)}`;
  }

  function runDetails(run: PruneResult) {
    const deleted = run.deleted?.length
      ? `<p>${label("retentionDeletedArchives")}</p>${archiveList(run.deleted)}`
      : `<p>${label("retentionNoDeletedArchives")}</p>`;
    return `${run.at ? `<p>${esc(fmt(run.at))}</p>` : ""}
      ${run.deleted ? deleted : ""}
      ${warnings(run.warnings)}`;
  }

  function limitsSummary(limits: RetentionLimits) {
    return esc(
      t("backupLimits", {
        days: limits.maxAgeDays,
        generations: limits.maxGenerations,
        size: formatBytes(limits.maxTotalBytes),
      }),
    );
  }

  function stateLabel({ active, result }: BackupUnitState) {
    if (active === "activating" || active === "active")
      return statusBadge("running", t("running"));
    if (result !== "success" && result !== "unknown")
      return statusBadge("failed", t("failed") + " (" + result + ")");
    if (active === "failed") return statusBadge("failed", t("failed"));
    return active === "inactive" && result === "success"
      ? statusBadge("queued", t("backupIdle"))
      : statusBadge("unconfirmed", t("unknown"));
  }
  function retentionSummary(status: RetentionStatus) {
    const schedule = Object.hasOwn(scheduleMessages, status.schedule)
      ? label(
          scheduleMessages[status.schedule as keyof typeof scheduleMessages],
        )
      : esc(status.schedule);
    const latest = status.latestBackup;
    return `<dl class="kv">
      <dt>${label("retentionSchedule")}</dt><dd>${schedule}</dd>
      <dt>${label("retentionFreeBytes")}</dt><dd>${formatBytes(status.freeBytes)}</dd>
      <dt>${label("retentionLatestLocalBackup")}</dt><dd>${latest ? `${esc(fmt(latest.modifiedAt))} ${esc(latest.archive)}` : label("noRecord")}</dd>
      <dt>${label("retentionCurrentPolicy")}</dt><dd data-retention-policy>${status.policy ? limitsSummary(status.policy) : label("retentionUnconfirmed")}</dd>
      <dt>${label("retentionSuggestedLimits")}</dt><dd>${status.candidates ? limitsSummary(status.candidates) : label("retentionFirstBackupRequired")}</dd>
      </dl>
      <div>${warnings(status.plan.warnings.filter((code) => code !== "RETENTION_CONFIRMATION_REQUIRED"))}</div><details${status.confirmationRequired ? " open data-confirmation-required" : status.plan.delete.length ? " open" : ""}><summary>${label("retentionCurrentPlan")}</summary>${planSummary({ ...status.plan, warnings: [] })}</details>
      <h4>${label("retentionLastRun")}</h4>
      ${status.lastRun ? `<p>${label(status.lastRun.status === "succeeded" ? "succeeded" : "failed")}</p>${runDetails(status.lastRun)}` : `<p>${label("noRecord")}</p>`}`;
  }

  function archives(status: RetentionStatus) {
    if (!status.archives) return "";
    const entries = status.archives;
    const locale = document.documentElement.lang;
    const rows = entries.map(({ name, bytes }) => {
      const date = archiveTime(name);
      return `<tr role="row"><td class="main num" role="cell">${date ? esc(formatDate(date, locale, "list")) : "—"}</td>
      <td role="cell">${status.plan.protected.includes(name) ? label("protectedArchive") : ""}</td>
      <td class="r1 num" role="cell">${formatBytes(bytes)}</td><td role="cell" class="sub mono">${esc(name)}</td></tr>`;
    });
    const table = (body: string[]) =>
      `<table class="list stack" role="table"><thead role="rowgroup"><tr role="row">${(["created", "status", "size", "file"] as const).map((key) => `<th role="columnheader">${label(key)}</th>`).join("")}</tr></thead><tbody role="rowgroup">${body.join("")}</tbody></table>`;
    return `<section class="sec"><div class="sec-head"><h2>${label("storedBackups")} · ${count(entries.length)} · ${formatBytes(entries.reduce((sum, item) => sum + item.bytes, 0))}</h2><span class="tz">${label("date")} · ${esc(timeZoneLabel(locale))}</span></div>${entries.length ? table(rows.slice(0, 5)) : label("noRecord")}
    ${entries.length > 5 ? `<details><summary>${label("olderBackups")} · ${count(entries.length - 5)}</summary>${table(rows.slice(5))}</details>` : ""}
    <p class="muted small">${label("retentionProtection")}</p></section>`;
  }
  async function backups() {
    if (me.role !== "owner") {
      out.textContent = t("ownerBackups");
      return;
    }
    const signal = view.beginManagerWatch();
    out.innerHTML = `<div id="backups-content"><p class="muted">${label("loading")}</p></div>`;
    const root = requireElement<HTMLElement>(out, "#backups-content");
    const leftPage = () => signal.aborted || !root.isConnected;
    let status = await (
      request("/backups/status") as Promise<BackupStatus>
    ).catch(() => null);
    if (leftPage()) return;
    let retention = await (
      request(retentionPath) as Promise<RetentionStatus>
    ).catch(() => null);
    if (leftPage()) return;
    const live = managementRefresh(view, signal);
    const running = (unit?: BackupUnitState) =>
      unit?.active === "activating" || unit?.active === "active";
    const failed = (unit: BackupUnitState) =>
      unit.active === "failed" || !["success", "unknown"].includes(unit.result);
    const busy = () => running(status?.backup) || running(status?.verification);
    const low = () => {
      const bytes = retention?.archives?.find(
        (item) => item.name === retention?.latestBackup?.archive,
      )?.bytes;
      return retention && bytes !== undefined && retention.freeBytes < bytes;
    };
    const warn = (key: AdminMessage) =>
      `<div class="notice warning" data-icon="warning"><span>${label(key)}</span></div>`;
    function headline(data: BackupStatus) {
      const verified =
        data.latestVerification?.archive === retention?.latestBackup?.archive &&
        Boolean(data.latestVerification);
      const action =
        running(data.verification) ||
        (!busy() && failed(data.verification) && !failed(data.backup))
          ? "verifyLatestBackup"
          : "createBackup";
      const lead = busy()
        ? statusBadge("running", t(action) + " · " + t("processing"))
        : failed(data.backup) || failed(data.verification)
          ? statusBadge("failed", t(action) + " · " + t("failed"))
          : verified
            ? statusBadge("success", t("latestVerified"))
            : retention && !retention.latestBackup
              ? statusBadge("info", t("backupEmpty"))
              : "";
      return `<div class="head"><div>${lead}${busy() ? `<p class="continues">${label("progressContinues")}</p>` : ""}${low() ? warn("backupSpaceRisk") : ""}</div>
      <div class="actions"><button data-backup="verify" ${busy() || (retention && !retention.latestBackup) ? "disabled" : ""}>${label("verifyLatestBackup")}</button><button class="primary" data-backup="create" ${busy() ? "disabled" : ""}>${label("createBackup")}</button></div></div>`;
    }
    // Keep both sets of optional warnings in stable slots. A refresh must
    // update the open plan and the focused summary controls in place.
    function html() {
      const last = status?.latestVerification;
      return `${status ? headline(status) : warn("backupStatusUnavailable")}
      <div>${retention?.lastRun?.status === "failed" ? warn("retentionSavedPruneFailed") : ""}
      ${retention?.confirmationRequired ? warn("retentionReview") : ""}</div>
      <div class="pair" id="retention-summary"><section><h2>${label("status")}</h2>
      ${status ? `<dl class="kv"><dt>${label("createBackup")}</dt><dd>${stateLabel(status.backup)}</dd><dt>${label("verifyLatestBackup")}</dt><dd>${stateLabel(status.verification)}</dd><dt>${label("lastVerification")}</dt><dd>${last ? esc(fmt(last.verifiedAt)) + " " + esc(last.archive) : label("noRecord")}</dd></dl>` : ""}
      </section><section><h2>${label("retentionTitle")}</h2>${retention ? retentionSummary(retention) : warn("retentionUnavailable")}
      ${retention?.candidates ? `<div class="actions after-block"><button id="retention-edit" ${busy() ? "disabled" : ""}>${label(retention.confirmationRequired ? "retentionConfirm" : "changeLimits")}…</button></div>` : ""}</section></div>
      ${retention ? archives(retention) : ""}`;
    }
    root.innerHTML = `<div id="retention-result" role="status"></div><div id="backup-state">${html()}</div>`;
    const panel = requireElement<HTMLElement>(root, "#backup-state");
    const update = () => updatePanel(panel, html());
    let progress = busy();
    const watch = (immediate = false) => {
      progress = busy();
      live.watch(
        progress ? "progress" : "system",
        [
          adminSource("/backups/status", (value) => {
            if (
              !value ||
              typeof value !== "object" ||
              !("backup" in value) ||
              !("verification" in value) ||
              !value.backup ||
              !value.verification
            )
              throw new Error(t("theServerReturnedAnInvalidResponse"));
            const next = value as BackupStatus;
            if (JSON.stringify(next) !== JSON.stringify(status))
              invalidateDialog(view);
            status = next;
            const applied = update();
            if (progress !== busy()) watch(true);
            return applied;
          }),
          adminSource(retentionPath, (value) => {
            if (
              !value ||
              typeof value !== "object" ||
              !("plan" in value) ||
              !value.plan
            )
              throw new Error(t("theServerReturnedAnInvalidResponse"));
            const next = value as RetentionStatus;
            const target = (s: RetentionStatus | null) => [
              s?.policy,
              s?.confirmationRequired,
              s?.archives,
              s?.plan,
              s?.latestBackup,
            ];
            if (
              JSON.stringify(target(retention)) !== JSON.stringify(target(next))
            )
              invalidateDialog(view);
            retention = next;
            return update();
          }),
        ],
        undefined,
        immediate ? undefined : Date.now(),
        120_000,
      );
    };
    watch();
    function edit(data: RetentionStatus, defaults: RetentionLimits) {
      const scale =
        defaults.maxTotalBytes > 0 && defaults.maxTotalBytes % 2 ** 30 === 0
          ? 2 ** 30
          : 1;
      const dialog = formDialog({
        title: t(
          data.confirmationRequired ? "retentionConfirm" : "changeLimits",
        ),
        fields:
          limitFields
            .map(([name, key, min]) => {
              const unit = name === "maxTotalBytes" ? scale : 1;
              return `<label class="wide">${label(unit === 1 ? key : "backupGiB")}<input type="number" name="${name}" value="${defaults[name] / unit}" min="${min}" max="${Math.floor(Number.MAX_SAFE_INTEGER / unit)}" step="1" required></label>`;
            })
            .join("") + `<p class="wide small">${label("previewOnly")}</p>`,
        submitLabel: t("preview"),
        reload: false,
        onSubmit: async (fields, dialog) => {
          const limits = {
            maxAgeDays: Number(fields.get("maxAgeDays")),
            maxGenerations: Number(fields.get("maxGenerations")),
            maxTotalBytes: Number(fields.get("maxTotalBytes")) * scale,
          };
          const query = new URLSearchParams();
          for (const [key] of limitFields) query.set(key, String(limits[key]));
          const snapshot = JSON.stringify([...fields]);
          const { proposedPlan, previewToken } = (await request(
            retentionPath + "?" + query.toString(),
          )) as RetentionStatus;
          live.assertCurrent(dialog);
          if (!proposedPlan || (proposedPlan.delete.length && !previewToken))
            throw new Error(t("theServerReturnedAnInvalidResponse"));
          if (
            snapshot !==
            JSON.stringify([
              ...new FormData(requireElement<HTMLFormElement>(dialog, "form")),
            ])
          )
            throw new Error(t("managementChanged"));
          return {
            limits,
            plan: proposedPlan,
            previewToken: previewToken ?? undefined,
          };
        },
        afterSuccess: ({ limits, plan, previewToken }) => {
          const deleting = plan.delete.length;
          const confirm = confirmDialog({
            title: deleting
              ? t("backupDelete", { count: deleting })
              : t("retentionConfirm"),
            summary: `<div id="retention-preview"><p>${limitsSummary(limits)}</p>
              ${plan.keep ? `<p>${label("storedBackups")} · ${count(plan.keep.length)} · ${formatBytes(plan.keptBytes)}</p>` : ""}
              <p>${label("delete")} · ${count(deleting)} · ${formatBytes(plan.deletedBytes)}</p>
              ${planSummary(plan)}${deleting ? warn("retentionImmediateDeletion") : warn("backupAutoPrune")}</div>`,
            submitLabel: deleting
              ? t("backupDelete", { count: deleting })
              : t("retentionConfirm"),
            danger: Boolean(deleting),
            reason: true,
            reload: false,
            onSubmit: (fields) => {
              const reason = formText(fields, "reason", "").trim();
              if (!reason) throw new Error(t("retentionReasonRequired"));
              return request(retentionPath, {
                method: "POST",
                ...jsonBody({ ...limits, reason, previewToken }),
              }) as Promise<RetentionConfirmation>;
            },
            afterSuccess: ({ policy, prune }) => {
              if (signal.aborted) return;
              const result = requireElement<HTMLElement>(
                root,
                "#retention-result",
              );
              result.innerHTML = `${prune.status === "failed" ? warn("retentionSavedPruneFailed") : statusBadge("success", t("retentionSavedPruneSucceeded"))}${runDetails(prune)}`;
              if (retention) {
                retention.policy = policy;
                update();
              }
              live.refresh();
            },
          });
          requireElement(confirm, "button[type=submit]").id =
            "retention-confirm";
        },
      });
      requireElement(dialog, "form").id = "retention-form";
    }
    root.onclick = (event) => {
      const button =
        event.target instanceof Element ? event.target.closest("button") : null;
      if (!button || busy()) return;
      if (button.id === "retention-edit" && retention?.candidates) {
        edit(retention, retention.policy ?? retention.candidates);
        return;
      }
      const action = button.dataset.backup;
      if (!status || (action !== "create" && action !== "verify")) return;
      const latest = retention?.latestBackup;
      const size = retention?.archives?.find(
        (item) => item.name === latest?.archive,
      )?.bytes;
      confirmDialog({
        title: t(action === "create" ? "createBackup" : "verifyLatestBackup"),
        summary: `<dl class="kv">${action === "create" ? `<dt>${label("retentionFreeBytes")}</dt><dd>${formatBytes(retention?.freeBytes)}</dd>` : ""}
        ${latest ? `<dt>${label("retentionLatestLocalBackup")}</dt><dd>${esc(latest.archive)}</dd><dt>${label("size")}</dt><dd>${formatBytes(size)}</dd>` : ""}</dl>${action === "create" && low() ? warn("backupSpaceRisk") : ""}`,
        submitLabel: t(
          action === "create" ? "createBackup" : "verifyLatestBackup",
        ),
        reload: false,
        successMessage: t("operationStarted"),
        onSubmit: () =>
          request("/backups/" + action, { method: "POST", ...jsonBody({}) }),
        afterSuccess: () => live.refresh(),
      });
    };
  }
  return { backups };
}

export function archiveTime(name: string) {
  const match =
    /^latex-renderer-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d\.\d{3}Z)\.tar\.age$/.exec(
      name,
    );
  if (!match) return;
  const value = `${match[1]}:${match[2]}:${match[3]}`;
  if (
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  )
    return value;
}
