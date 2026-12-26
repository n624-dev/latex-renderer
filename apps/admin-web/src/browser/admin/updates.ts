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

export function createUpdates({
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
  section,
  watchManagerOperation,
}: AdminView) {
  let currentState: UpdateState | undefined;
  let operationRequestPending = false;
  let receiptRecovery:
    { id: string | null; previousId: string | null } | undefined;

  function syncUpdateActions() {
    const state = currentState;
    const blocked = !state || operationRequestPending;
    for (const button of document.querySelectorAll<HTMLButtonElement>(
      "#update-policy-form button, #update-check, #update-apply, #update-rollback",
    )) {
      const startsOperation =
        button.id === "update-apply" || button.id === "update-rollback";
      button.disabled =
        blocked ||
        (startsOperation && receiptRecovery !== undefined) ||
        (button.id === "update-rollback" &&
          (!state.previousReleaseId || !state.previousRollbackCompatible));
    }
    const warning = document.querySelector<HTMLElement>(
      "#update-receipt-warning",
    );
    if (warning) warning.hidden = receiptRecovery === undefined;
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
  async function postOperation<Path extends "apply" | "rollback">(
    path: Path,
    input: UpdateRequests[Path],
    state: UpdateState,
  ) {
    if (state !== currentState || operationRequestPending || receiptRecovery)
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
        ok.textContent = adminMessage(
          path === "apply"
            ? "applicationUpdateOperationStarted"
            : "rollbackStarted",
        );
        startUpdateOperation(operation);
        return;
      }
      receiptRecovery = {
        id,
        previousId: state.activeOperationId ?? state.lastOperationId ?? null,
      };
      ok.textContent = "";
      if (id !== null) watchUnconfirmedReceipt(id);
      else void adminAction(updates)();
    } finally {
      operationRequestPending = false;
      syncUpdateActions();
    }
  }
  async function readOperation(id: string, signal: AbortSignal) {
    const operation = await request(
      "/updates/operations/" + encodeURIComponent(id),
      { signal },
    );
    if (!isUpdateOperation(operation) || operation.id !== id)
      throw invalidResponse();
    return operation;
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
    operationProgress.render(operation, {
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
    if (!toolchain?.node) return "";
    const running = `Node.js ${esc(toolchain.node.version || "—")} · Corepack ${esc(toolchain.corepack?.version || "—")}`;
    const apt = toolchain.apt;
    const candidate =
      apt && apt.status !== "current"
        ? `<p>${esc(adminMessage("updateCandidate"))} (APT) <strong>Node.js ${esc(apt.nodeVersion)} · Corepack ${esc(apt.corepackVersion)}</strong></p>`
        : "";
    const incompatible =
      apt?.status === "incompatible"
        ? `<p class="error-summary">${esc(adminMessage("thisVersionCannotBeApplied"))}</p>`
        : "";
    const update = toolchain.update;
    const result = update
      ? `<p>${esc(adminMessage(update.status === "applied" ? "completedSuccessfully" : "failed"))} · <time datetime="${esc(update.checkedAt)}">${esc(new Date(update.checkedAt).toLocaleString(document.documentElement.lang))}</time></p>`
      : "";
    return `<details><summary>Node.js / Corepack</summary><p>${esc(adminMessage("currentVersion"))} <strong>${running}</strong></p>${candidate}${incompatible}${result}</details>`;
  }
  async function updates() {
    suspendUpdateActions();
    const signal = beginManagerWatch();
    const aborted = () => signal.aborted;
    const state = await request("/updates/state", { signal }).catch(
      (error: unknown) => {
        if (!signal.aborted) throw error;
        return undefined;
      },
    );
    if (aborted()) return;
    if (!isUpdateState(state)) throw invalidResponse();
    const installed = state.installed || {},
      available = state.available || null,
      policy = state.policy || { channel: "stable", mode: "notify" };
    const updater = state.updater || {},
      running = updater.running || {};
    const updaterCard =
      "<details><summary>" +
      esc(adminMessage("updaterDetails")) +
      "</summary><p>Updater: <strong>" +
      esc(updateVersion(running.version)) +
      "</strong></p><p>" +
      esc(
        updater.status === "ready"
          ? adminMessage("switchAndRunningStateVerified")
          : updater.status === "activating"
            ? adminMessage("switchInProgressNotComplete")
            : adminMessage("couldNotVerifyStatus"),
      ) +
      "</p></details>";
    const unavailable =
      available && available.unavailableReason
        ? '<div class="notice warning"><strong>' +
          esc(adminMessage("thisVersionCannotBeApplied")) +
          "</strong><p>" +
          esc(available.unavailableReason) +
          "</p></div>"
        : "";
    const persistenceWarning = state.persistenceError
      ? `<div class="notice warning" role="alert"><p>${esc(state.persistenceError)}</p></div>`
      : "";
    const stateCards =
      '<div class="grid"><article class="card"><h3>' +
      esc(adminMessage("currentVersion")) +
      "</h3><p><strong>" +
      esc(updateVersion(installed.version)) +
      ('</strong></p></article><article class="card"><h3>' +
        esc(adminMessage("updateCandidate")) +
        "</h3><p><strong>") +
      esc(updateVersion(available && available.version)) +
      "</strong></p><p>" +
      (policy.mode === "automatic"
        ? adminMessage("applyAutomatically")
        : adminMessage("notifyOnly")) +
      ("</p></article></div><details><summary>" +
        esc(adminMessage("versionDetails")) +
        "</summary><p>" +
        esc(adminMessage("currentReleaseId")) +
        " <code>") +
      esc(installed.releaseId || "—") +
      ("</code></p><p>" + esc(adminMessage("updateChannel")) + " <code>") +
      esc(policy.channel) +
      ("</code></p><p>" + esc(adminMessage("recoveryTarget")) + " <code>") +
      esc(state.previousReleaseId || adminMessage("noPreviousWorkingVersion")) +
      "</code></p></details>";
    const reason =
      policy.mode !== "notify"
        ? null
        : state.policyReason === "preflight"
          ? adminMessage("policyPreflight")
          : state.policyReason === "rollback"
            ? adminMessage("policyRollback")
            : null;
    const policyNotice = reason ? `<p class="notice">${esc(reason)}</p>` : "";
    const owner = me.role === "owner";
    const policyForm =
      '<form id="update-policy-form" class="form-grid"><label>' +
      esc(adminMessage("stableUpdates")) +
      '<select name="mode"><option value="notify"' +
      (policy.mode === "notify" ? " selected" : "") +
      (">" +
        esc(adminMessage("checkAndNotifyOnlyDefault")) +
        '</option><option value="automatic"') +
      (policy.mode === "automatic" ? " selected" : "") +
      (">" +
        esc(adminMessage("applyAutomaticallyAfterVerification")) +
        '</option></select></label><label class="wide">' +
        esc(adminMessage("reasonForTheChangeSavedIn")) +
        '<textarea name="reason" required minlength="1" maxlength="500"></textarea><small>' +
        esc(adminMessage("doNotEnterSecretsOrApi")) +
        '</small></label><p class="wide">' +
        esc(adminMessage("withAutomaticUpdatesServicesRestartAfter")) +
        "</p><button>" +
        esc(adminMessage("savePolicy")) +
        "</button></form>");
    const operationForm =
      '<form id="update-version-form" class="form-grid"><label>' +
      esc(adminMessage("versionLeaveBlankForTheLatest")) +
      '<input name="version" pattern="v?(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-rc\\.[1-9]\\d*)?" placeholder="vX.Y.Z"></label><small class="wide">' +
      esc(adminMessage("releaseCandidateVersionHint")) +
      '</small><div class="actions wide"><button type="button" id="update-check" class="secondary">' +
      esc(adminMessage("checkForUpdates")) +
      '</button><button type="button" id="update-apply">' +
      esc(adminMessage("downloadVerifyAndUpdate")) +
      '</button><button type="button" id="update-rollback" class="danger"' +
      (state.previousReleaseId && state.previousRollbackCompatible
        ? ""
        : " disabled") +
      (">" +
        esc(adminMessage("rollBackToPrevious")) +
        '</button></div></form><div id="update-operation" class="stack"></div>');
    operationProgress.remember();
    const lastErrorHeading =
      state.lastOperationOutcome === "interrupted"
        ? "applicationUpdateInterrupted"
        : "applicationUpdatePreviousOperationFailed";
    const receiptWarning = `<p id="update-receipt-warning" class="notice warning" role="alert" hidden>${esc(adminMessage("updateOperationReceiptUnconfirmed"))}</p>`;
    out.innerHTML =
      section(
        adminMessage("status"),
        persistenceWarning +
          stateCards +
          updaterCard +
          toolchainDetails(state.toolchain) +
          unavailable +
          (state.lastError
            ? '<div class="notice warning"><strong>' +
              esc(adminMessage(lastErrorHeading)) +
              "</strong><p>" +
              esc(state.lastError) +
              "</p></div>"
            : ""),
      ) +
      section(
        adminMessage("updatePolicy"),
        policyNotice +
          (owner
            ? policyForm
            : `<p>${esc(adminMessage(policy.mode === "automatic" ? "applyAutomaticallyAfterVerification" : "checkAndNotifyOnlyDefault"))}</p><p>${esc(adminMessage("ownerChanges"))}</p>`),
      ) +
      (owner
        ? section(adminMessage("actions"), receiptWarning + operationForm)
        : '<div id="update-operation" class="stack"></div>');
    const operationId = state.activeOperationId || state.lastOperationId;
    operationProgress.restore(
      document.querySelector("#update-operation"),
      operationId,
    );
    currentState = state;
    syncUpdateActions();
    if (owner) {
      const version = () =>
        formText(
          new FormData(
            requireElement<HTMLFormElement>(document, "#update-version-form"),
          ),
          "version",
          "",
        ).trim();
      const form = requireElement<HTMLFormElement>(
        document,
        "#update-policy-form",
      );
      form.onsubmit = adminAction<[SubmitEvent]>(async () => {
        if (state !== currentState || operationRequestPending)
          throw invalidResponse();
        const data = new FormData(form);
        const mode = formText(data, "mode");
        if (!isUpdateMode(mode))
          throw new Error(adminMessage("selectAnOption"));
        const result = await post("policy", {
          channel: "stable",
          mode,
          reason: formText(data, "reason", "").trim(),
        });
        if (!isUpdatePolicy(result)) throw invalidResponse();
        ok.textContent = adminMessage("applicationUpdatePolicySaved");
        await updates();
      });
      requireElement<HTMLButtonElement>(document, "#update-check").onclick =
        adminAction(async () => {
          if (state !== currentState || operationRequestPending)
            throw invalidResponse();
          const selected = version();
          const result = await post(
            "check",
            selected ? { version: selected } : {},
          );
          if (!isCheckedUpdate(result)) throw invalidResponse();
          ok.textContent = adminMessage("versionChecked", {
            version: updateVersion(result.version),
          });
          await updates();
        });
      requireElement<HTMLButtonElement>(document, "#update-apply").onclick =
        () => {
          const selected = version();
          confirmDialog({
            title: adminMessage("updateApplication"),
            description: adminMessage(
              "servicesRestartAfterBackupAndVerification",
            ),
            summary: `<p>${esc(adminMessage("target2"))} <strong>${esc(selected || adminMessage("latestStableRelease"))}</strong></p><p>${esc(adminMessage("someFailedUpdatesCannotBeRolled"))}</p>`,
            reason: true,
            submitLabel: adminMessage("startUpdate"),
            reload: false,
            onSubmit: (form) =>
              postOperation(
                "apply",
                {
                  ...(selected ? { version: selected } : {}),
                  reason: formText(form, "reason", "").trim(),
                },
                state,
              ),
          });
        };
      requireElement<HTMLButtonElement>(document, "#update-rollback").onclick =
        () =>
          confirmDialog({
            title: adminMessage("restoreThePreviousApplicationVersion"),
            summary: `<p>${esc(adminMessage("backUpAndRedeploy", { releaseId: state.previousReleaseId || "" }))}</p>`,
            reason: true,
            submitLabel: adminMessage("rollBack"),
            danger: true,
            reload: false,
            onSubmit: (form) =>
              postOperation(
                "rollback",
                { reason: formText(form, "reason", "").trim() },
                state,
              ),
          });
    }
    if (owner && receiptRecovery?.id) {
      watchUnconfirmedReceipt(receiptRecovery.id, signal);
      return;
    }
    if (operationId && operationId !== receiptRecovery?.previousId) {
      const operation = await readOperation(operationId, signal).catch(
        (error: unknown) => {
          if (!signal.aborted) throw error;
          return undefined;
        },
      );
      if (aborted() || operation === undefined) return;
      if (updateOperationPending(operation))
        startUpdateOperation(operation, signal);
      else renderUpdateOperation(operation, false, state);
    }
  }
  function updateOperationPending(operation: UpdateOperation) {
    return (
      operation.status === "running" ||
      updateCompletion(operation.status, operation.outcome) === "activating"
    );
  }
  function watchUnconfirmedReceipt(id: string, signal?: AbortSignal) {
    const placeholder: UpdateOperation = { id, status: "unconfirmed" };
    startUpdateOperation(
      placeholder,
      signal,
      (operation) =>
        operation === placeholder || updateOperationPending(operation),
    );
  }
  function startUpdateOperation(
    operation: UpdateOperation,
    signal?: AbortSignal,
    pending = updateOperationPending,
  ) {
    const target = document.querySelector("#update-operation");
    if (!target) return;
    void adminAction(() =>
      watchManagerOperation(operation, {
        signal: signal || beginManagerWatch(),
        read: readOperation,
        target,
        pending,
        render: renderUpdateOperation,
        reconnectMessage: adminMessage("couldNotReconnectToTheAdmin2"),
        maxFailures: 120,
        finish: async (operation) => {
          const completed =
            updateCompletion(operation.status, operation.outcome) ===
            "complete";
          if (
            receiptRecovery?.id === operation.id &&
            (completed || operation.status === "failed")
          )
            receiptRecovery = undefined;
          if (receiptRecovery?.id === null) return;
          if (completed) {
            ok.textContent = adminMessage(
              "confirmedThatTheApplicationAndUpdater",
            );
          } else if (operation.status === "succeeded") {
            err.textContent = adminMessage(
              "theApplicationHasBeenUpdatedUpdater",
            );
          } else {
            err.textContent =
              operation.error ||
              adminMessage(
                operation.outcome?.application === "interrupted"
                  ? "applicationUpdateInterrupted"
                  : operation.status === "unconfirmed"
                    ? "couldNotVerifyStatus"
                    : "applicationUpdateOperationFailed",
              );
          }
          if (!receiptRecovery) await updates();
        },
      }),
    )();
  }

  return { updates, suspendUpdateActions };
}
