import {
  backupReason,
  backupTime,
  type BackupDetails,
} from "./backup-details.js";
import { browserFetch } from "../request-error.js";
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
import {
  managementRefresh,
  adminSource,
  invalidateDialog,
  updatePanel,
} from "./management-refresh.js";
import { formatBytes, formatDate, timeZoneLabel } from "../format.js";
import { statusBadge } from "../status.js";
import type { AdminMessage } from "../../admin-messages.js";
import { copyText, formText, requireElement, type AdminView } from "./view.js";

interface BackupUnitState {
  active: string;
  result: string;
}

interface BackupStatus extends BackupDetails {
  nextRuns?: Partial<
    Record<"backup" | "verification" | "cleanup", string | null>
  >;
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

function sameRun(a: PruneResult, b: PruneResult) {
  return (
    !!a.at &&
    a.at === b.at &&
    Number.isFinite(Date.parse(a.at)) &&
    a.status === b.status &&
    !!a.deleted &&
    !!b.deleted &&
    a.deleted.length === b.deleted.length &&
    a.deleted.every((name, index) => name === b.deleted?.[index])
  );
}

interface RetentionStatus {
  archives?: { name: string; bytes: number }[];
  latestVerification?: BackupStatus["latestVerification"];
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

const verification = (v: unknown) => hasText(v, "archive", "verifiedAt");
export function isBackupStatus(v: unknown): v is BackupStatus {
  return (
    record(v) &&
    hasText(v.backup, "active", "result") &&
    hasText(v.verification, "active", "result") &&
    (v.latestVerification === null || verification(v.latestVerification)) &&
    optional(
      v.nextRuns,
      (r) =>
        record(r) &&
        ["backup", "verification", "cleanup"].every((k) =>
          nullable(r[k], isString),
        ),
    )
  );
}
const limits = (v: unknown) =>
  record(v) && limitFields.every(([key]) => isNumber(v[key]));
const plan = (v: unknown) =>
  record(v) &&
  strings(v.warnings) &&
  strings(v.delete) &&
  strings(v.protected) &&
  optional(v.keep, strings) &&
  optional(v.keptBytes, isNumber) &&
  optional(v.deletedBytes, isNumber);
export function isRetentionStatus(v: unknown): v is RetentionStatus {
  return (
    record(v) &&
    isString(v.schedule) &&
    isNumber(v.freeBytes) &&
    plan(v.plan) &&
    nullable(v.policy, limits) &&
    nullable(v.candidates, limits) &&
    nullable(v.proposedPlan, plan) &&
    nullable(v.previewToken, isString) &&
    optional(v.confirmationRequired, isBoolean) &&
    optional(
      v.archives,
      arrayOf((a) => record(a) && isString(a.name) && isNumber(a.bytes)),
    ) &&
    nullable(v.latestVerification, verification) &&
    nullable(v.latestBackup, (b) => hasText(b, "archive", "modifiedAt")) &&
    nullable(
      v.lastRun,
      (r) =>
        record(r) &&
        (r.status === "succeeded" || r.status === "failed") &&
        strings(r.warnings) &&
        optional(r.deleted, strings) &&
        optional(r.at, isString),
    )
  );
}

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
  const warn = (key: AdminMessage) =>
    `<div class="notice warning" data-icon="warning"><span>${label(key)}</span></div>`;
  const count = (n: number) => esc(t("itemCount", { count: n }));
  function warnings(codes: string[]) {
    return codes.length
      ? `<div class="notice warning"><strong>${label("errorsAndWarnings")}</strong>
          <ul>${codes
            .map((code) => {
              if (code === "BACKUP_CONTROL_UNAVAILABLE")
                return `<li>${label("backupControlUnavailable")}<details><summary>${label("technicalInformation")}</summary><code>${esc(code)}</code></details></li>`;
              const key = Object.hasOwn(warningMessages, code)
                ? warningMessages[code]
                : undefined;
              return `<li>${key ? label(key) : esc(code)}</li>`;
            })
            .join("")}</ul></div>`
      : "";
  }

  function archiveDate(name: string, data: RetentionStatus, list = false) {
    const date =
      archiveTime(name) ??
      (data.latestBackup?.archive === name
        ? data.latestBackup.modifiedAt
        : undefined);
    return date ? dateTime(date, list) : "—";
  }

  function dateTime(date: string, list = false) {
    const value = list
      ? formatDate(date, document.documentElement.lang, "list")
      : fmt(date);
    return `<time datetime="${esc(date)}">${esc(value)}</time>`;
  }

  function fileDetails(name: string, copy = false) {
    return `<details><summary>${label("backupFileName")}</summary><code>${esc(name)}</code>${copy ? ` <button type="button" data-copy-backup>${label("copyCredential")}</button>` : ""}</details>`;
  }

  function archiveList(
    names: string[],
    data: RetentionStatus,
    confirm = false,
  ) {
    const sizes = new Map(
      data.archives?.map(({ name, bytes }) => [name, bytes]),
    );
    return `<ul class="attributes num">${names.map((name) => `<li><div>${archiveDate(name, data)}${confirm ? fileDetails(name) : ""}</div><span class="r">${formatBytes(sizes.get(name))}</span></li>`).join("")}</ul>`;
  }

  function deletionList(
    plan: RetentionPlan,
    data: RetentionStatus,
    confirm = false,
  ) {
    if (!plan.delete.length) return `<p>${label("retentionNoDeletions")}</p>`;
    return `<p class="num"><strong>${esc(t("retentionDeletionList", { count: plan.delete.length, size: formatBytes(plan.deletedBytes) }))}</strong></p>
      ${archiveList(plan.delete, data, confirm)}`;
  }

  function runDetails(run: PruneResult, data: RetentionStatus) {
    const failed = run.status === "failed";
    const result = run.at
      ? esc(
          t(failed ? "retentionRunFailed" : "retentionLastRun", {
            time: fmt(run.at),
          }),
        )
      : "";
    const deleted = !run.deleted
      ? ""
      : run.deleted.length
        ? esc(t("retentionDeletedArchives", { count: run.deleted.length }))
        : label("retentionNoDeletedArchives");
    return `${result || deleted ? `<p class="${failed ? "notice warning" : "small"}"><span>${result} ${deleted}</span></p>` : ""}${run.deleted?.length ? `<details><summary>${label("deletedBackups")}</summary><ul>${run.deleted.map((name) => `<li>${archiveDate(name, data)}</li>`).join("")}</ul></details>` : ""}`;
  }

  function limitsTable(
    policy: RetentionLimits | null,
    candidates: RetentionLimits | null,
    preview = false,
  ) {
    const suggested =
      candidates &&
      limitFields.some(([name]) => candidates[name] !== policy?.[name]);
    const rows = limitFields.map(([name, key]) => {
      const value = (limits: RetentionLimits) =>
        name === "maxTotalBytes" ? formatBytes(limits[name]) : limits[name];
      return `<tr><th scope="row">${label(name === "maxTotalBytes" ? "backupTotalSize" : key)}</th>
        <td data-retention-policy>${policy ? value(policy) : label("notSet")}</td>
        ${suggested ? `<td>${policy?.[name] === candidates[name] ? "" : value(candidates)}</td>` : ""}</tr>`;
    });
    return `<table class="backup-limits"><thead><tr><th scope="col">${label("backupLimit")}</th>
      <th scope="col">${label(preview ? "newValue" : "retentionCurrentPolicy")}</th>${suggested ? `<th scope="col">${label("retentionSuggestedLimits")}</th>` : ""}</tr></thead>
      <tbody>${rows.join("")}</tbody></table>`;
  }

  function runWarnings(codes: string[], data?: RetentionStatus) {
    const current = new Set(data?.plan.warnings);
    if (data?.confirmationRequired)
      current.add("RETENTION_CONFIRMATION_REQUIRED");
    return warnings([...new Set(codes)].filter((code) => !current.has(code)));
  }

  function retentionSummary(
    data: RetentionStatus,
    busy: boolean,
    matched: boolean,
  ) {
    const { policy, candidates, plan, lastRun, confirmationRequired } = data;
    return `<section><div class="sec-head"><h2>${label("retentionTitle")}</h2>
      <div class="actions">${candidates ? `<button id="retention-edit" ${busy ? "disabled" : ""}>${label(confirmationRequired ? "retentionConfirm" : "changeLimits")}</button>` : ""}</div></div>
      <div>${policy || candidates ? limitsTable(policy, candidates) : label("retentionFirstBackupRequired")}</div>
      <div>${confirmationRequired ? warn("retentionReview") : ""}${warnings(plan.warnings.filter((code) => !confirmationRequired || code !== "RETENTION_CONFIRMATION_REQUIRED"))}</div>
      <h3>${label("backupNextCleanup")}</h3>
      <div>${deletionList(plan, data)}</div>
      ${policy && !confirmationRequired ? `<p class="small muted">${label("backupCleanupWhen")}</p>` : ""}
      <div>${lastRun && !matched ? runDetails(lastRun, data) + runWarnings(lastRun.warnings, data) : ""}</div></section>`;
  }

  function archives(
    data: RetentionStatus,
    verified: string | undefined,
    visible: number,
  ) {
    if (!data.archives?.length) return "";
    const entries = data.archives;
    const locale = document.documentElement.lang;
    const rows = entries.slice(0, visible).map(({ name, bytes }) => {
      const reasons: string[] = [];
      if (data.plan.protected.includes(name)) {
        const latest =
          name === (data.latestBackup?.archive ?? entries[0]?.name);
        if (latest) reasons.push(label("retentionLatestLocalBackup"));
        // Only the last verified archive can be protected besides the newest.
        if (name === verified || !latest)
          reasons.push(label("backupKeepVerified"));
      }
      return `<tr role="row" id="backup-${esc(archiveTime(name) ?? name)}"><td class="main num" role="cell">${archiveDate(name, data, true)}</td>
      <td class="r1 r num" role="cell">${formatBytes(bytes)}</td><td role="cell">${reasons.length ? `<span class="phone-only muted">${label("backupKeepReason")} </span>${reasons.join("<br>")}` : label(data.plan.delete.includes(name) ? "backupWillDelete" : "backupWillKeep")}</td><td role="cell">${fileDetails(name, true)}</td></tr>`;
    });
    return `<section class="sec" id="stored-backups"><div class="sec-head"><h2>${label("storedBackups")} <span class="small muted">${count(entries.length)} (${formatBytes(entries.reduce((sum, item) => sum + item.bytes, 0))})</span></h2><span class="tz">${esc(t("dailyZone", { zone: timeZoneLabel(locale) }))}</span></div>
      <table class="list stack" role="table"><thead role="rowgroup"><tr role="row">${(["created", "size", "backupKeepReason", "details"] as const).map((key) => `<th role="columnheader" scope="col" class="${key === "size" ? "r" : ""}">${label(key)}</th>`).join("")}</tr></thead><tbody role="rowgroup">${rows.join("")}</tbody></table>
      <button type="button" class="after-block" id="backup-more" ${visible >= entries.length ? "hidden" : ""}>${label("backupShowMore")}</button></section>`;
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
    const invalid = t("theServerReturnedAnInvalidResponse");
    // A failed request and a successful but malformed answer both leave the other panel usable.
    const unavailable = Symbol();
    const failedRead = (error: unknown) =>
      error instanceof Error && error.message === invalid ? null : unavailable;
    const statusInput = await request("/backups/status").catch(failedRead);
    let status = isBackupStatus(statusInput) ? statusInput : null;
    let invalidStatus = !status && statusInput !== unavailable;
    if (leftPage()) return;
    let checkedAt = new Date().toISOString();
    const pageSize = 20;
    let visible = pageSize;
    const retentionInput = await request(retentionPath).catch(failedRead);
    let retention = isRetentionStatus(retentionInput) ? retentionInput : null;
    let invalidRetention = !retention && retentionInput !== unavailable;
    if (leftPage()) return;
    const newestFirst = (data: RetentionStatus) => {
      data.archives?.sort((a, b) => b.name.localeCompare(a.name));
    };
    if (retention) newestFirst(retention);
    const live = managementRefresh(view, signal);
    const running = (unit?: BackupUnitState) =>
      unit?.active === "activating" || unit?.active === "active";
    const failed = (unit: BackupUnitState) =>
      unit.active === "failed" || !["success", "unknown"].includes(unit.result);
    const busy = () => running(status?.backup) || running(status?.verification);
    const latestSize = () =>
      retention?.archives?.find(
        (item) => item.name === retention?.latestBackup?.archive,
      )?.bytes;
    const low = () => retention && retention.freeBytes < (latestSize() ?? 0);

    function operation(unit: BackupUnitState, verify: boolean) {
      if (running(unit))
        return statusBadge(
          "running",
          t(verify ? "backupChecking" : "backupCreating"),
        );
      if (!failed(unit)) return "";
      if (unit.result === "timeout")
        return statusBadge(
          "failed",
          t(verify ? "backupVerifyTimeout" : "backupCreateTimeout"),
        );
      const reason =
        !verify || ["success", "unknown"].includes(unit.result)
          ? ""
          : ` (${unit.result})`;
      return statusBadge(
        "failed",
        t(verify ? "backupCheckFailed" : "backupCreateFailed") + reason,
      );
    }

    function readWarnings() {
      if (status && retention) return "";
      return `<div class="head">
        <div class="stack" id="backup-read-warnings" role="status">${status ? "" : warn(invalidStatus ? "backupStatusInvalid" : "backupStatusUnavailable")}${retention ? "" : warn(invalidRetention ? "retentionInvalid" : "retentionUnavailable")}</div>
        <div class="actions"><button type="button" id="backup-refresh" aria-describedby="backup-read-warnings">${label("refresh")}</button></div>
      </div>`;
    }

    function creation(data: BackupStatus) {
      const unit = data.backup;
      const waiting = data.nextRuns?.backup === "waiting";
      const underway = running(unit) || unit.active === "deactivating";
      const reason = backupReason(data.backupFailure);
      const progress = !waiting && running(unit) ? operation(unit, false) : "";
      if (
        reason &&
        (underway ||
          unit.active === "failed" ||
          (unit.active === "inactive" && failed(unit)))
      )
        return [
          progress,
          statusBadge("failed", t("backupPreviousFailure") + " " + t(reason)),
        ]
          .filter(Boolean)
          .join("<br>");
      return underway ? progress : operation(unit, false);
    }

    function headline(data: BackupStatus, verified: boolean) {
      const lead = !retention
        ? ""
        : !retention.latestBackup
          ? statusBadge("info", t("backupEmpty"))
          : verified
            ? statusBadge("success", t("latestVerified"))
            : statusBadge("partial", t("backupNotVerified"));
      const actions = [
        creation(data),
        data.nextRuns?.verification === "waiting"
          ? ""
          : operation(data.verification, true),
      ].filter(Boolean);
      // The units have no start or finish time. Label the time of the status read.
      return `<div class="head"><div><div class="counts" role="status">${lead}</div>
        ${actions.length ? `<div class="small">${actions.join("<br>")}<p class="muted">${esc(t("backupStatusChecked", { time: fmt(checkedAt) }))}</p>${busy() ? `<p class="continues">${label("progressContinues")}</p>` : ""}</div>` : ""}</div>
        <div class="actions"><button data-backup="verify" ${busy() || (retention && !retention.latestBackup) ? "disabled" : ""}>${label("verifyLatestBackup")}</button><button class="primary" data-backup="create" ${busy() ? "disabled" : ""}>${label("createBackup")}</button></div></div>`;
    }

    function nextRuns(data: BackupStatus) {
      const runs = data.nextRuns ?? {};
      const next = backupTime(data.nextBackupAt);
      const row = (key: AdminMessage, run: string | null | undefined) => {
        if (run === undefined) return "";
        const value =
          run === null
            ? label("notScheduled")
            : run === "waiting"
              ? label("workWaiting")
              : dateTime(run);
        return `<dt>${label(key)}</dt><dd>${value}</dd>`;
      };
      const rows =
        (next && runs.backup !== "waiting"
          ? ""
          : row("nextBackup", runs.backup)) +
        row("nextAutomaticBackup", next) +
        row("nextBackupVerification", runs.verification) +
        row("nextSystemCleanup", runs.cleanup);
      return rows ? `<dl class="kv num">${rows}</dl>` : "";
    }

    function overview(
      data: RetentionStatus,
      last: BackupStatus["latestVerification"],
      verified: boolean,
    ) {
      const schedule = Object.hasOwn(scheduleMessages, data.schedule)
        ? label(
            scheduleMessages[data.schedule as keyof typeof scheduleMessages],
          )
        : esc(data.schedule);
      const latest = data.latestBackup;
      return `<section><h2>${label("overview")}</h2><dl class="kv num">
        <dt>${label("retentionLatestLocalBackup")}</dt><dd>${latest ? `${archiveDate(latest.archive, data)} <strong>${formatBytes(latestSize())}</strong>` : label("noRecord")}</dd>
        <dt>${label("backupLastCheck")}</dt><dd>${last ? `${esc(fmt(last.verifiedAt))}<p>${label(verified ? "retentionLatestLocalBackup" : "backupOther")}</p>` : label("noRecord")}</dd>
        <dt>${label("retentionSchedule")}</dt><dd>${schedule}</dd>
        <dt>${label("retentionFreeBytes")}</dt><dd>${formatBytes(data.freeBytes)}</dd>
        </dl>${low() ? warn("backupSpaceRisk") : ""}</section>`;
    }

    let saved: PruneResult | undefined;
    let refreshed = false;
    function html(matched = false) {
      const last = status
        ? status.latestVerification
        : (retention?.latestVerification ?? null);
      const verified =
        !!last && last.archive === retention?.latestBackup?.archive;
      return `<div>${readWarnings()}</div>
      <div>${status ? headline(status, verified) + nextRuns(status) : ""}</div>
      <div class="pair" id="retention-summary">${retention ? overview(retention, last, verified) + retentionSummary(retention, busy(), matched) : ""}</div>
      ${retention ? archives(retention, retention.latestVerification === undefined ? last?.archive : retention.latestVerification?.archive, visible) : ""}`;
    }
    root.innerHTML = `<div id="retention-result" role="status"></div><div id="backup-state" tabindex="-1" role="region" aria-label="${label("backups")}">${html()}</div>`;
    const panel = requireElement<HTMLElement>(root, "#backup-state");
    const update = () => {
      // Release the focused retry before updatePanel removes its warning group.
      if (status && retention && panel.querySelector("#backup-refresh:focus"))
        panel.focus({ preventScroll: true });
      const latest = retention?.lastRun;
      const matched = saved && latest && sameRun(saved, latest) ? latest : null;
      const applied = updatePanel(panel, html(!!matched));
      if (!saved) return applied;
      // A partial patch can leave the previous plan on screen. Keep the
      // receipt self-contained until the new reasons have been displayed.
      const codes = [...saved.warnings, ...(matched?.warnings ?? [])];
      const notices = requireElement<HTMLElement>(
        root,
        "#retention-result-warnings",
      );
      return (
        updatePanel(
          notices,
          runWarnings(
            codes,
            applied && refreshed && retention ? retention : undefined,
          ),
        ) && applied
      );
    };
    let progress = busy();
    const watch = (immediate = false) => {
      progress = busy();
      live.watch(
        progress ? "progress" : "system",
        [
          {
            ...adminSource(
              "/backups/status",
              (value) => {
                const next = readResponseField(value, isBackupStatus, invalid);
                invalidStatus = false;
                const target = (s: BackupStatus | null) => [
                  s?.backup,
                  s?.verification,
                  s?.latestVerification,
                ];
                if (
                  JSON.stringify(target(next)) !==
                  JSON.stringify(target(status))
                )
                  invalidateDialog(view);
                status = next;
                checkedAt = new Date().toISOString();
                const applied = update();
                if (progress !== busy()) watch(true);
                return applied;
              },
              () => {
                if (status) return false;
                invalidStatus = true;
                update();
                return true;
              },
            ),
            async read(path, init) {
              const response = await browserFetch(path, init);
              // The status control can be unavailable while retention still
              // works. Leave sign-in and explicit backoff to the controller.
              if (
                !status &&
                response.status === 503 &&
                !response.headers.has("Retry-After")
              ) {
                void response.body?.cancel().catch(() => undefined);
                throw new Error(t("backupStatusUnavailable"));
              }
              return response;
            },
            // Let the independent retention read proceed on a connection failure.
            // The refresh controller still records the failed pass as stale.
            failed(error) {
              if (status) throw error;
              invalidStatus = false;
              update();
            },
          },
          adminSource(
            retentionPath,
            (value) => {
              const next = readResponseField(value, isRetentionStatus, invalid);
              invalidRetention = false;
              newestFirst(next);
              const target = (s: RetentionStatus | null) => [
                s?.policy,
                s?.confirmationRequired,
                s?.archives,
                s?.plan,
                s?.latestBackup,
              ];
              if (
                JSON.stringify(target(retention)) !==
                JSON.stringify(target(next))
              )
                invalidateDialog(view);
              // Keep an expanded or focused row in the visible set when newer
              // backups arrive at the front of the list.
              for (const code of panel.querySelectorAll(
                "#stored-backups details:is([open],:focus-within) code",
              )) {
                const index =
                  next.archives?.findIndex(
                    (item) => item.name === code.textContent,
                  ) ?? -1;
                visible = Math.max(visible, index + 1);
              }
              retention = next;
              refreshed = true;
              return update();
            },
            () => {
              if (retention) return false;
              invalidRetention = true;
              update();
              return true;
            },
          ),
        ],
        (state) => {
          if (state === "signed-out" || state === "forbidden")
            root.hidden = true;
          if (state === "fresh" || state === "recovered") root.hidden = false;
        },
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
          const preview = readResponseField(
            await request(retentionPath + "?" + query.toString()),
            isRetentionStatus,
            invalid,
          );
          const { proposedPlan, previewToken } = preview;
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
            preview,
            previewToken: previewToken ?? undefined,
          };
        },
        afterSuccess: ({ limits, plan, previewToken, preview }) => {
          const deleting = plan.delete.length;
          const confirm = confirmDialog({
            title: deleting
              ? t("backupDelete", { count: deleting })
              : t("retentionConfirm"),
            summary: `<div id="retention-preview">${limitsTable(limits, null, true)}
              ${plan.keep ? `<p class="num">${label("storedBackups")} ${count(plan.keep.length)} (${formatBytes(plan.keptBytes)})</p>` : ""}
              ${deletionList(plan, preview, true)}
              ${plan.protected.length ? `<p>${label("retentionProtection")}</p>${archiveList(plan.protected, preview, true)}` : ""}
              ${warnings(plan.warnings)}${deleting ? warn("retentionImmediateDeletion") : warn("backupAutoPrune")}</div>`,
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
              saved = prune;
              refreshed = false;
              result.innerHTML = `${prune.status === "failed" ? warn("retentionSavedPruneFailed") : statusBadge("success", t("retentionSavedPruneSucceeded"))}${runDetails(prune, preview)}<div id="retention-result-warnings"></div>`;
              if (retention) retention.policy = policy;
              update();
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
      if (!button) return;
      if (button.id === "backup-refresh") {
        live.refresh();
        return;
      }
      if (button.id === "backup-more") {
        const first = visible;
        visible += pageSize;
        // Release focus before the last page hides the trigger.
        if (button === document.activeElement)
          panel.focus({ preventScroll: true });
        update();
        const rows = panel.querySelectorAll<HTMLElement>("tbody summary");
        rows[first]?.focus();
        return;
      }
      if (button.hasAttribute("data-copy-backup")) {
        const code = button.closest("details")?.querySelector("code");
        if (code) copyText(button, code.textContent, t, { source: code });
        return;
      }
      if (busy()) return;
      if (button.id === "retention-edit" && retention?.candidates) {
        edit(retention, retention.policy ?? retention.candidates);
        return;
      }
      const action = button.dataset.backup;
      if (!status || (action !== "create" && action !== "verify")) return;
      const latest = retention?.latestBackup;
      confirmDialog({
        title: t(action === "create" ? "createBackup" : "verifyLatestBackup"),
        summary: `<dl class="kv">${action === "create" ? `<dt>${label("retentionFreeBytes")}</dt><dd>${formatBytes(retention?.freeBytes)}</dd>` : ""}
        ${latest && retention ? `<dt>${label("retentionLatestLocalBackup")}</dt><dd>${archiveDate(latest.archive, retention)} (${formatBytes(latestSize())})${fileDetails(latest.archive)}</dd>` : ""}</dl>${action === "create" && low() ? warn("backupSpaceRisk") : ""}`,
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
