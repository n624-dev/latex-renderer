import {
  compareReleaseVersions,
  validReleaseVersion,
  validStableVersion,
} from "../../../../../deploy/scripts/release-version.mjs";
import { statusBadge } from "../status.js";
import {
  managementRefresh,
  adminSource,
  invalidateDialog,
  updatePanel,
} from "./management-refresh.js";
import { updateCompletion } from "@latex-renderer/shared/update-completion";
import type { AdminInput, AdminView } from "./view.js";
import { formText, requireElement } from "./view.js";
import {
  isCheckedUpdate,
  isUpdateMode,
  isUpdateOperation,
  isUpdatePolicy,
  isUpdateState,
  updateReceiptId,
  type UpdateOperation,
  type UpdatePolicy,
  type UpdateState,
  type UpdateToolchain,
} from "./update-responses.js";
import { createOperationProgress } from "./operation-progress.js";

interface UpdateRequests {
  check: { version?: string };
  policy: UpdatePolicy & { reason: string };
  apply: { version?: string; reason: string };
  rollback: { reason: string };
}

export function updateOperationLabel(
  adminMessage: AdminInput["adminMessage"],
  operation: Pick<UpdateOperation, "status" | "outcome">,
): string {
  if (operation.status === "running") return adminMessage("processing");
  if (operation.status === "unconfirmed")
    return adminMessage("couldNotVerifyStatus");
  if (operation.status === "failed")
    return adminMessage(
      operation.outcome?.application === "interrupted"
        ? "applicationUpdateInterrupted"
        : "failed",
    );
  const completion = updateCompletion(operation.status, operation.outcome);
  if (completion === "complete") return adminMessage("completedSuccessfully");
  return adminMessage(
    completion === "activating"
      ? "applicationUpdatedWaitingForUpdaterTo"
      : "applicationUpdatedCheckUpdater",
  );
}

export function createUpdates(view: AdminView) {
  const {
    adminMessage,
    adminAction,
    beginManagerWatch,
    bytes,
    confirmDialog,
    err,
    esc,
    jsonBody,
    me,
    ok,
    out,
    request,
    formDialog,
  } = view;
  const t = adminMessage;
  let live: ReturnType<typeof managementRefresh>;
  let pending = false,
    stale = false;
  let last: UpdateOperation | undefined;
  let refreshDialog: HTMLDialogElement | undefined;
  let currentState: UpdateState | undefined;
  let operationRequestPending = false;
  // Only an ID from the POST can identify our operation. A missing ID
  // leaves the warning visible even after the server is idle again.
  let unconfirmedReceipt: string | null | undefined;

  function syncUpdateActions() {
    const state = currentState;
    const blocked =
      !state ||
      operationRequestPending ||
      stale ||
      pending ||
      Boolean(state.activeOperationId);
    for (const button of document.querySelectorAll<HTMLButtonElement>(
      "[data-update-action]",
    )) {
      button.disabled =
        blocked ||
        (button.id === "update-refresh" && !state.policy) ||
        (button.id === "update-rollback" &&
          (!state.previousReleaseId || !state.previousRollbackCompatible));
    }
    const warning = document.querySelector<HTMLElement>(
      "#update-receipt-warning",
    );
    if (warning) warning.hidden = unconfirmedReceipt === undefined;
    const review = document.querySelector<HTMLButtonElement>(
      "#update-policy-form [data-review]",
    );
    if (review && state) {
      review.hidden = !review.closest("dialog[data-changed]");
      review.disabled = blocked;
      review.textContent =
        t("review") +
        " (" +
        t("currentValue") +
        ": " +
        t(
          !state.policy
            ? "unknown"
            : automatic(state)
              ? "automaticallyUpdateToTheLatestVersion"
              : "checkAndNotifyOnlyDefault",
        ) +
        ")";
    }
  }

  function suspendUpdateActions() {
    currentState = undefined;
    syncUpdateActions();
  }

  function invalidResponse() {
    return new Error(adminMessage("theServerReturnedAnInvalidResponse"));
  }
  function post<Path extends keyof UpdateRequests>(
    path: Path,
    input: UpdateRequests[Path],
  ) {
    return request(`/updates/${path}`, { method: "POST", ...jsonBody(input) });
  }
  const operationTarget = (s: UpdateState) =>
    JSON.stringify([
      s.installed,
      s.available?.version,
      s.available?.unavailableReason,
      s.previousReleaseId,
      s.previousRollbackCompatible,
      s.activeOperationId,
      s.policy,
      s.policyReason,
    ]);
  async function postOperation<Path extends "apply" | "rollback">(
    path: Path,
    input: UpdateRequests[Path],
    state: UpdateState,
  ) {
    if (
      !currentState ||
      stale ||
      pending ||
      operationTarget(state) !== operationTarget(currentState) ||
      operationRequestPending
    )
      throw invalidResponse();
    operationRequestPending = true;
    syncUpdateActions();
    try {
      const operation = await request(`/updates/${path}`, {
        method: "POST",
        ...jsonBody(input),
        allowUnconfirmedOperationReceipt: true,
      });
      const id = updateReceiptId(operation);
      if (id !== null && isUpdateOperation(operation)) {
        unconfirmedReceipt = undefined;
        ok.textContent = adminMessage(
          path === "apply"
            ? "applicationUpdateOperationStarted"
            : "rollbackStarted",
        );
        renderUpdateOperation(operation);
        watchOperation(id, true);
        return;
      }
      unconfirmedReceipt = id;
      ok.textContent = "";
      if (id !== null) watchOperation(id, true);
      else watchState(true);
    } finally {
      operationRequestPending = false;
      syncUpdateActions();
    }
  }
  function rollbackVersion(id: string | null | undefined) {
    if (!id) return t("noPreviousWorkingVersion");
    // The manager appends the first 12 commit digits to the version tag.
    try {
      return updateVersion(
        validReleaseVersion(id.replace(/^v/, "").replace(/-[a-f0-9]{12}$/, "")),
      );
    } catch {
      return t("unknown");
    }
  }
  function updateVersion(value: string | null | undefined) {
    return value ? "v" + value : "—";
  }
  const operationProgress = createOperationProgress("application", {
    adminMessage,
    bytes,
    err,
  });
  // `state` is passed only when it was read after the operation ended.
  function renderUpdateOperation(
    operation: UpdateOperation,
    reconnecting = false,
    state?: UpdateState,
  ) {
    const target = document.querySelector("#update-operation");
    if (!target) return;
    return operationProgress.render(operation, {
      target,
      reconnecting,
      status: updateOperationLabel(adminMessage, operation),
      pending: updateOperationPending(operation),
      complete:
        updateCompletion(operation.status, operation.outcome) === "complete",
      current: state?.installed?.version
        ? {
            label: adminMessage("currentVersion"),
            version: updateVersion(state.installed.version),
          }
        : undefined,
      rollback:
        me.role === "owner" &&
        state?.previousReleaseId &&
        state.previousRollbackCompatible
          ? adminMessage("rollBackToPrevious")
          : undefined,
    });
  }
  function toolchainDetails(toolchain: UpdateToolchain | null | undefined) {
    if (!toolchain?.node && !toolchain?.update) return "";
    const { node, corepack, apt, update } = toolchain;
    // Only version numbers belong here. A manager can send additional diagnostic fields.
    function runtimeVersion(version?: string | null) {
      if (!version) return label("unknown");
      if (/^\d+$/.test(version) && Number.isSafeInteger(Number(version)))
        return esc(version);
      try {
        return esc(validStableVersion(version));
      } catch {
        return label("unknown");
      }
    }
    const versions = (
      nodeVersion?: string | null,
      corepackVersion?: string | null,
    ) =>
      `<dl class="kv"><dt>Node.js</dt><dd>${runtimeVersion(nodeVersion)}</dd><dt>Corepack</dt><dd>${runtimeVersion(corepackVersion)}</dd></dl>`;
    const candidate =
      apt && (apt.status === "available" || apt.status === "incompatible")
        ? `<h3>${label("updateCandidate")} (APT)</h3>${versions(apt.nodeVersion, apt.corepackVersion)}`
        : "";
    // Eligibility now is independent of the last recorded switch.
    const incompatible =
      node?.compatible === false
        ? warning(t("runtimeUnsupportedNode"))
        : apt?.status === "incompatible"
          ? warning(t("runtimeIncompatible"))
          : "";
    const restored = update?.status === "rolled-back";
    const failed = restored || update?.status === "failed";
    const applied = update?.status === "applied";
    const badge = applied
      ? statusBadge("success", t("completedSuccessfully"))
      : failed
        ? statusBadge("failed", t("failed"))
        : statusBadge("unknown", t("unknown"));
    const checked =
      update && Number.isFinite(Date.parse(update.checkedAt))
        ? `<dt>${label("checkedAt")}</dt><dd><time datetime="${esc(update.checkedAt)}">${esc(view.fmt(update.checkedAt))}</time></dd>`
        : "";
    const result = update
      ? `<dl class="kv after-block"><dt>${label("result")}</dt><dd>${badge}</dd>${checked}</dl>`
      : "";
    // Both interrupted switches and failed checks can restore a previous copy.
    const guidance = failed
      ? `<div class="after-block">${restored ? `<p>${label("runtimeRestored")}</p>` : ""}
    <p>${label("runtimeCheckLogs")}</p>
    <ul class="plain-ul"><li><code>latex-renderer-host-runtime-refresh.service</code></li><li><code>latex-renderer-host-runtime-recovery.service</code></li></ul></div>`
      : "";
    return `<details class="after-block" id="update-toolchain"${incompatible || failed ? " open data-confirmation-required" : ""}><summary>Node.js, Corepack</summary><h3>${label("currentVersion")}</h3>${versions(node?.version, corepack?.version)}${candidate}${incompatible}${result}${guidance}</details>`;
  }
  function updateOperationPending(operation: UpdateOperation) {
    return (
      operation.status === "running" ||
      updateCompletion(operation.status, operation.outcome) === "activating"
    );
  }
  const label = (key: Parameters<typeof t>[0]) => esc(t(key));
  const automatic = (state: UpdateState) => state.policy?.mode === "automatic";
  function warning(text: string) {
    return `<p class="warnline wide" data-icon="warning"><span>${esc(text)}</span></p>`;
  }
  function controls(state: UpdateState) {
    const owner = me.role === "owner";
    const current = updateVersion(state.installed?.version);
    const candidate = state.available?.version;
    const version = updateVersion(candidate);
    const blocked = state.available?.unavailableReason;
    const reason =
      blocked &&
      (/^Release v\S+ is mutable$/.test(blocked)
        ? t("mutableRelease")
        : /has no .* asset$|^GitHub release asset has no valid SHA-256 digest$|^Release asset URL is outside the trusted repository$|^Release bundle size is invalid or exceeds the configured limit$/.test(
              blocked,
            )
          ? t("progressCauseVerify")
          : "");
    const updater = state.updater;
    const ready = updater?.status === "ready";
    const switching = updater?.status === "activating";
    const policyReason = automatic(state)
      ? null
      : state.policyReason === "preflight"
        ? "policyPreflight"
        : state.policyReason === "rollback"
          ? "policyRollback"
          : null;
    const button = (id: string, name: string, primary = false) =>
      `<button type="button" class="btn ${primary ? "primary" : ""}" data-update-action id="update-${id}">${esc(name)}</button>`;
    let newer = false;
    if (candidate) {
      try {
        newer =
          !state.installed?.version ||
          compareReleaseVersions(candidate, state.installed.version) > 0;
      } catch {
        /* Unknown version formats still appear in the details. */
      }
    }
    const canApply = newer && !blocked;
    const install = t("updateToVersion", { version });
    const lead = blocked
      ? `<div class="lead-state" data-icon="warning"><div><strong>${label("thisVersionCannotBeApplied")} (${esc(version)})</strong><p>${reason ? esc(reason) : `<code>${esc(blocked)}</code>`}</p></div></div>`
      : canApply
        ? `<div class="lead-state" data-icon="info"><div><strong>${esc(t("availableVersion", { version }))}</strong><p>${label("currentVersion")} ${esc(current)}</p><p>${owner ? label("servicesRestartAfterBackupAndVerification") : ""}</p></div>${owner ? `<div class="actions">${button("candidate", install, true)}</div>` : ""}</div>`
        : candidate &&
            candidate === state.installed?.version &&
            !candidate.includes("-rc.")
          ? `<div class="lead-state" data-icon="success"><div><strong>${label("usingLatest")}</strong></div></div>`
          : "";
    return `${state.persistenceError ? `<div class="notice warning" data-icon="warning" role="alert"><p>${esc(state.persistenceError)}</p></div>` : ""}
    ${state.lastError ? `<div class="notice warning previous-failure" data-icon="warning"><div><strong>${label(state.lastOperationOutcome === "interrupted" ? "applicationUpdateInterrupted" : "applicationUpdatePreviousOperationFailed")}</strong><p>${esc(state.lastError)}</p></div></div>` : ""}
    ${!state.activeOperationId ? lead : ""}
    <div class="pair sec" id="update-versions">
    <section><h2>${label("version")}</h2><dl class="kv">
    <dt>${label("currentVersion")}</dt><dd><strong>${esc(current)}</strong></dd>
    <dt>${label("updateCandidate")}</dt><dd>${candidate ? esc(version) : label("none")}</dd>
    <dt>${label("recoveryTarget")}</dt><dd>${esc(rollbackVersion(state.previousReleaseId))}${state.previousReleaseId && !state.previousRollbackCompatible ? warning(t("cannotReturnToVersion")) : ""}</dd>
    <dt>${label("updateService")}</dt><dd>${statusBadge(ready ? "success" : switching ? "running" : "warning", t(ready ? "running" : switching ? "switchInProgressNotComplete" : "couldNotVerifyStatus"))}${!ready && !switching && owner ? `<p class="small">${label("updateServiceHint")}</p>` : ""}</dd></dl>
    ${owner ? `<div class="actions after-block">${button("check", t("checkForUpdates"))}${button("apply", t("specifyVersion"))}${button("rollback", t("rollBackToPrevious"))}</div><details id="update-candidates"><summary>${label("updateCandidate")}</summary>${button("refresh", t("updateFetchList"))}</details>` : ""}
    <details id="update-version-details"><summary>${label("versionDetails")}</summary>
    <dl class="kv"><dt>${label("currentReleaseId")}</dt><dd><code>${esc(state.installed?.releaseId ?? "—")}</code></dd>${state.previousReleaseId ? `<dt>${label("recoveryTarget")}</dt><dd><code>${esc(state.previousReleaseId)}</code></dd>` : ""}<dt>${label("updateService")}</dt><dd>${esc(updateVersion(updater?.running?.version))}</dd></dl></details></section>
    <section><h2>${label("updatePolicy")}</h2><dl class="kv"><dt>${label("stableUpdates")}</dt><dd>${label(!state.policy ? "unknown" : automatic(state) ? "automaticallyUpdateToTheLatestVersion" : "checkAndNotifyOnlyDefault")}</dd><dt>${label("updateChannel")}</dt><dd>${label("stableChannel")}</dd></dl>
    ${policyReason ? `<p class="notice">${label(policyReason)}</p>` : ""}
    ${owner ? `<div class="actions after-block">${button("policy", t("changeUpdatePolicy"))}</div>` : ""}</section></div>
    ${toolchainDetails(state.toolchain)}`;
  }

  function syncRefreshDialog(state: UpdateState) {
    if (!refreshDialog?.open) return;
    const auto = automatic(state);
    refreshDialog.dataset.mode = auto ? "automatic" : "notify";
    requireElement<HTMLElement>(refreshDialog, "[data-mode-warning]").hidden =
      !auto;
    requireElement<HTMLElement>(refreshDialog, "[data-mode-notify]").hidden =
      auto;
    requireElement<HTMLButtonElement>(
      refreshDialog,
      "button[type=submit]",
    ).textContent = t(auto ? "updateFetchRisk" : "updateFetch");
  }

  function display(state: UpdateState, preflight = false) {
    const old = currentState;
    if (old && operationTarget(old) !== operationTarget(state)) {
      if (refreshDialog?.open && state.policy && !state.activeOperationId)
        syncRefreshDialog(state);
      if (!preflight || state.activeOperationId) invalidateDialog(view);
    }
    currentState = state;
    if (!old) {
      out.innerHTML = `${me.role === "owner" ? "" : `<p class="meta">${label("ownerChanges")}</p>`}<p id="update-receipt-warning" class="notice warning" role="alert" hidden>${label("updateOperationReceiptUnconfirmed")}</p><div id="update-operation"></div><div id="update-info">${controls(state)}</div>`;
      out.onclick = (event) => {
        const id =
          event.target instanceof Element
            ? event.target.closest<HTMLButtonElement>(
                "button[data-update-action]",
              )?.id
            : undefined;
        if (id && currentState && me.role === "owner")
          openAction(id, currentState);
      };
    }
    const done =
      !old ||
      updatePanel(
        requireElement<HTMLElement>(out, "#update-info"),
        controls(state),
      );
    stale = false;
    syncUpdateActions();
    return done;
  }

  function watchState(now = false) {
    pending = now;
    syncUpdateActions();
    live.watch(
      "system",
      [
        adminSource("/updates/state", (value) => {
          if (!isUpdateState(value)) {
            stale = true;
            syncUpdateActions();
            throw invalidResponse();
          }
          pending = false;
          const done = display(value);
          const id = value.activeOperationId || value.lastOperationId;
          if (
            id &&
            (last?.id !== id ||
              (!value.activeOperationId && last.status === "unconfirmed") ||
              (last.status === "succeeded" &&
                updateCompletion(last.status, last.outcome) !== "complete"))
          )
            watchOperation(id, Boolean(value.activeOperationId));
          else if (last && id === last.id)
            renderUpdateOperation(last, false, value);
          return done;
        }),
      ],
      (state) => {
        stale = state !== "fresh" && state !== "recovered";
        if (!["forbidden", "signed-out"].includes(state)) syncUpdateActions();
      },
      now ? undefined : Date.now(),
    );
  }
  function watchOperation(id: string, started: boolean) {
    pending = true;
    syncUpdateActions();
    live.watch(
      "progress",
      [
        adminSource(
          "/updates/operations/" + encodeURIComponent(id),
          (value) => {
            if (!isUpdateOperation(value) || value.id !== id)
              throw invalidResponse();
            last = value;
            if (
              renderUpdateOperation(
                value,
                false,
                started ? undefined : currentState,
              ) === false
            )
              return false;
            if (updateOperationPending(value)) {
              started = true;
              return;
            }
            const complete =
              updateCompletion(value.status, value.outcome) === "complete";
            if (
              unconfirmedReceipt === id &&
              (complete || value.status === "failed")
            )
              unconfirmedReceipt = undefined;
            if (started && unconfirmedReceipt === undefined) {
              if (complete)
                ok.textContent = t("confirmedThatTheApplicationAndUpdater");
              else if (value.status === "failed") ok.textContent = "";
              else
                err.textContent =
                  value.error ||
                  t(
                    value.status === "succeeded"
                      ? "theApplicationHasBeenUpdatedUpdater"
                      : value.status === "unconfirmed"
                        ? "couldNotVerifyStatus"
                        : "applicationUpdateOperationFailed",
                  );
            }
            watchState(started);
          },
        ),
      ],
      (state) => {
        if (last?.id === id)
          renderUpdateOperation(last, state === "offline" || state === "stale");
      },
    );
  }
  async function check(selected = "") {
    const result = await post("check", selected ? { version: selected } : {});
    if (!isCheckedUpdate(result)) throw invalidResponse();
    const message = t("versionChecked", {
      version: updateVersion(result.version),
    });
    if (!selected) {
      ok.textContent = message;
      live.refresh();
    }
    return message;
  }
  const checkLatest = adminAction(() => check());
  function openAction(id: string, state: UpdateState) {
    if (pending || stale || operationRequestPending || state.activeOperationId)
      return;
    if (id === "update-check") {
      void checkLatest();
      return;
    }
    const reason = `<label class="wide">${label("reasonForThisActionSavedIn")}<textarea name="reason" required maxlength="500"></textarea><small>${label("doNotEnterSecretsOrApi")}</small></label>`;
    if (id === "update-policy") {
      let reviewed = state;
      const dialog = formDialog({
        title: t("changeUpdatePolicy"),
        fields: `<label class="wide">${label("stableUpdates")}<select name="mode" autofocus><option value="notify">${label("checkAndNotifyOnlyDefault")}</option><option value="automatic" ${automatic(state) ? "selected" : ""}>${label("automaticallyUpdateToTheLatestVersion")}</option></select></label>${warning(t("withAutomaticUpdatesServicesRestartAfter"))}${reason}`,
        submitLabel: t("savePolicy"),
        reload: false,
        successMessage: t("applicationUpdatePolicySaved"),
        onSubmit: async (form, dialog) => {
          live.assertCurrent(dialog);
          if (
            pending ||
            stale ||
            operationRequestPending ||
            !currentState ||
            operationTarget(reviewed) !== operationTarget(currentState)
          )
            throw new Error(t("managementChanged"));
          const mode = formText(form, "mode");
          if (!isUpdateMode(mode)) throw new Error(t("selectAnOption"));
          const result = await post("policy", {
            channel: "stable",
            mode,
            reason: formText(form, "reason").trim(),
          });
          if (!isUpdatePolicy(result)) throw invalidResponse();
          live.refresh();
        },
      });
      const select = requireElement<HTMLSelectElement>(dialog, "select");
      const change = () => {
        requireElement<HTMLElement>(dialog, ".warnline").hidden =
          select.value !== "automatic";
      };
      select.onchange = change;
      change();
      requireElement(dialog, "form").id = "update-policy-form";
      const review = document.createElement("button");
      review.type = "button";
      review.dataset.review = "";
      review.onclick = () => {
        if (!currentState || review.disabled) return;
        reviewed = currentState;
        delete dialog.dataset.changed;
        requireElement(dialog, ".dialog-error").textContent = "";
        requireElement<HTMLButtonElement>(dialog, "[type=submit]").disabled =
          false;
        review.hidden = true;
      };
      requireElement(dialog, ".dialog-actions").before(review);
      syncUpdateActions();
      return;
    }
    if (id === "update-refresh") {
      if (!state.policy) return;
      refreshDialog = confirmDialog({
        title: t("updateFetchList"),
        summary: `<div data-mode-warning>${warning(t("updateMayStart"))}</div><p>${label("updateListDescription")}</p><p data-mode-notify>${label("updateNotifyOnly")}</p>`,
        reason: true,
        submitLabel: t("updateFetch"),
        reload: false,
        onSubmit: async (form, dialog) => {
          const mode = dialog.dataset.mode;
          const latest = await request("/updates/state");
          live.assertCurrent(dialog);
          if (!isUpdateState(latest) || !latest.policy) throw invalidResponse();
          display(latest, true);
          syncRefreshDialog(latest);
          if (latest.activeOperationId || mode !== dialog.dataset.mode)
            throw new Error(t("managementChanged"));
          const result = await request("/updates/refresh", {
            method: "POST",
            ...jsonBody({ reason: formText(form, "reason").trim() }),
          });
          if (
            result &&
            typeof result === "object" &&
            "operation" in result &&
            isUpdateOperation(result.operation)
          ) {
            renderUpdateOperation(result.operation);
            watchOperation(result.operation.id, true);
          } else live.refresh();
        },
      });
      syncRefreshDialog(state);
      return;
    }
    const current = `<p>${label("currentVersion")} <strong>${esc(updateVersion(state.installed?.version))}</strong></p>`;
    if (id === "update-rollback") {
      if (!state.previousRollbackCompatible || !state.previousReleaseId) return;
      confirmDialog({
        title: t("restoreThePreviousApplicationVersion"),
        summary:
          current +
          warning(
            t("backUpAndRedeploy", { releaseId: state.previousReleaseId }),
          ),
        reason: true,
        submitLabel: t("rollBack"),
        danger: true,
        reload: false,
        onSubmit: (form) =>
          postOperation(
            "rollback",
            { reason: formText(form, "reason").trim() },
            state,
          ),
      });
      return;
    }
    const version =
      id === "update-candidate" ? state.available?.version : undefined;
    const dialog = formDialog({
      title: version
        ? t("updateToVersion", { version: updateVersion(version) })
        : t("specifyVersion"),
      fields: `<div class="wide">${current}</div>${version ? "" : `<label class="wide">${label("versionLeaveBlankForTheLatest")}<input name="version" pattern="v?(?:0|[1-9][0-9]*)[.](?:0|[1-9][0-9]*)[.](?:0|[1-9][0-9]*)(?:-rc[.][1-9][0-9]*)?" placeholder="vX.Y.Z" autofocus><small>${label("releaseCandidateVersionHint")}</small></label><div class="wide"><button type="button" id="check-version">${label("checkForUpdates")}</button><p role="status"></p></div>`}
        ${warning(t("servicesRestartAfterBackupAndVerification") + " " + t("someFailedUpdatesCannotBeRolled"))}${reason}`,
      submitLabel: t("downloadVerifyAndUpdate"),
      reload: false,
      onSubmit: (form) => {
        const selected = version ?? formText(form, "version", "").trim();
        return postOperation(
          "apply",
          {
            ...(selected ? { version: selected } : {}),
            reason: formText(form, "reason").trim(),
          },
          state,
        );
      },
    });
    const preflight = dialog.querySelector<HTMLButtonElement>("#check-version");
    if (preflight) {
      const input = requireElement<HTMLInputElement>(dialog, "input");
      const output = requireElement<HTMLElement>(dialog, "[role=status]");
      input.oninput = () => {
        output.textContent = "";
      };
      preflight.onclick = async () => {
        const version = input.value;
        if (!input.reportValidity()) return;

        preflight.disabled = true;
        try {
          const checked = await check(version.trim());
          if (input.value === version) output.textContent = checked;
        } catch (error) {
          output.textContent =
            error instanceof Error ? error.message : String(error);
        } finally {
          preflight.disabled = false;
        }
      };
    }
  }
  async function updates() {
    suspendUpdateActions();
    const signal = beginManagerWatch();
    live = managementRefresh(view, signal);
    const value = await request("/updates/state", {
      signal,
      retryInitialRead: true,
    });
    if (signal.aborted) return;
    if (!isUpdateState(value)) throw invalidResponse();
    display(value);
    const id = value.activeOperationId || value.lastOperationId;
    if (id) watchOperation(id, Boolean(value.activeOperationId));
    else watchState();
  }
  return { updates, suspendUpdateActions };
}
