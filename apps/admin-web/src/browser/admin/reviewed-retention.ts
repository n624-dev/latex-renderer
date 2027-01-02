import { retentionReview } from "../retention-review.js";
import type { RetentionCleanup } from "@latex-renderer/contracts";
import {
  record,
  isNumber,
  isString,
  nullable,
  optional,
  strings,
  arrayOf,
  isRetention,
} from "./response-fields.js";
import type { AdminMessage } from "../../admin-messages.js";
import { formatBytes } from "../format.js";
import {
  blockDialog,
  formText,
  requireElement,
  type AdminView,
} from "./view.js";
import type { managementRefresh } from "./management-refresh.js";

function isPlan(v: unknown): v is RetentionCleanup {
  return (
    record(v) &&
    v.applied === false &&
    isString(v.planHash) &&
    /^[a-f0-9]{64}$/.test(v.planHash) &&
    isString(v.expiresAt) &&
    nullable(v.nextCursor, isString) &&
    isNumber(v.changed) &&
    Number.isSafeInteger(v.changed) &&
    v.changed >= 0 &&
    [v.expiresNow, v.estimatedReleaseBytes].every(isNumber) &&
    arrayOf(
      (x) =>
        record(x) &&
        isString(x.id) &&
        isString(x.userId) &&
        isNumber(x.bytes) &&
        strings(x.reasons) &&
        nullable(x.currentExpiresAt, isString) &&
        nullable(x.proposedExpiresAt, isString) &&
        optional(x.currentRetention, isRetention) &&
        optional(x.proposedRetention, isRetention),
    )(v.entries)
  );
}
export function reviewRetention(
  view: AdminView,
  live: ReturnType<typeof managementRefresh>,
  signal: AbortSignal,
) {
  const { adminMessage: t, esc, formDialog, confirmDialog } = view;
  const label = (key: AdminMessage) => esc(t(key));
  const post = (path: string, body: object) =>
    view.request(path, { method: "POST", ...view.jsonBody(body) });
  async function preview(
    dialog: HTMLDialogElement,
    kind: string,
    userId?: string,
    cursor?: string,
    staleHash?: string,
  ) {
    const plan = await post("/system/retention", { kind, userId, cursor });
    live.assertCurrent(dialog);
    if (!isPlan(plan) || plan.planHash === staleHash)
      throw new Error(t("theServerReturnedAnInvalidResponse"));
    return plan;
  }
  const reviewExisting = (
    kind: string,
    userId: string | undefined,
    plan: RetentionCleanup,
    currentCursor?: string,
    reason = "",
  ) => {
    if (signal.aborted) return;
    const outputs = kind === "outputs";
    const owners = new Map<string, number>();
    for (const entry of plan.entries) {
      if (!owners.has(entry.userId)) owners.set(entry.userId, owners.size + 1);
    }
    const ownerDetails = (id: string) =>
      `<p>${label("ownerId")}<code>${esc(id)}</code></p>`;
    const size = formatBytes(plan.estimatedReleaseBytes);
    const impact = t("cleanupImpact", {
      count: plan.changed,
      now: plan.expiresNow,
      size,
    })
      .split(size)
      .map(esc)
      .join(`<span class="nowrap">${esc(size)}</span>`);
    const dialog = confirmDialog({
      title: t("existingRetention"),
      description: [
        t(outputs ? "cleanupOutputs" : "inputFiles"),
        t(userId ? "cleanupOneUser" : "cleanupAllUsers"),
      ].join(" — "),
      summary: `<p>${impact}</p>
        ${userId && !owners.has(userId) ? `<details class="retention-ids"><summary>${label("showTargetIds")}</summary>${ownerDetails(userId)}</details>` : ""}
        ${retentionReview(plan, document.documentElement.lang, t, {
          after: t("cleanupAfter"),
          target: (item, index) => {
            const owner =
              owners.size > 1
                ? `<span>${label("user")} ${owners.get(item.userId)}</span>`
                : "";
            return `<div class="retention-target"><strong>${label(outputs ? "result" : "file")} ${index + 1}</strong>${owner}<span class="nowrap">${formatBytes(item.bytes)}</span></div>
              <details class="retention-ids"><summary>${label("showTargetIds")}</summary>
                <p>${label(outputs ? "jobId2" : "sourceId")}<code>${esc(item.id)}</code></p>
                ${ownerDetails(item.userId)}
              </details>`;
          },
          adminReasons: {
            revision_reference: t("cleanupRevision"),
            draft_reference: t("cleanupDraft"),
            draft_input_reference: t("cleanupDraft"),
            job_reference: t("cleanupJob"),
            source_reference: t("cleanupSourceRef"),
            owner_required: t("cleanupOwner"),
          },
        })}`,
      reload: false,
      reason: plan.changed > 0,
      danger: true,
      submitLabel: t("cleanupApplyPage", { count: plan.changed }),
      onSubmit: async (form) => {
        try {
          const applied = await post("/system/retention", {
            kind,
            userId,
            cursor: currentCursor,
            planHash: plan.planHash,
            reason: form.get("reason"),
          });
          if (
            !record(applied) ||
            applied.applied !== true ||
            applied.planHash !== plan.planHash
          )
            throw new Error(t("theServerReturnedAnInvalidResponse"));
        } catch (error) {
          if (record(error) && error.code === "RETENTION_CHANGED") {
            view.ok.textContent = "";
            blockDialog(dialog, t("dailyChanged"));
            // The form restores non-submit buttons after a failed request.
            next?.remove();
            const refresh = pageAction("cleanupReviewCurrent");
            refresh.dataset.review = "";
            refresh.onclick = () => refreshReview(refresh);
            refresh.focus({ preventScroll: true });
            refresh.scrollIntoView({ block: "center" });
          }
          throw error;
        }
      },
      successMessage: t("completedSuccessfully"),
      afterSuccess: () => {
        if (plan.nextCursor) openReview(kind, userId, plan.nextCursor);
      },
    });
    const submit = requireElement<HTMLButtonElement>(dialog, '[type="submit"]');
    if (!plan.changed) {
      dialog.dataset.blocked = "true";
      submit.disabled = true;
    } else if (reason) {
      requireElement<HTMLTextAreaElement>(
        dialog,
        "textarea[name=reason]",
      ).value = reason;
    }
    function pageAction(key: "cleanupSkipPage" | "cleanupReviewCurrent") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn";
      button.dataset.retentionReview = "";
      button.textContent = t(key);
      submit.before(button);
      return button;
    }
    const next = plan.nextCursor ? pageAction("cleanupSkipPage") : undefined;
    if (next) {
      next.onclick = () => {
        dialog.close();
        openReview(kind, userId, plan.nextCursor ?? undefined);
      };
    }

    async function refreshReview(refresh: HTMLButtonElement) {
      const message = requireElement<HTMLElement>(dialog, ".dialog-error");
      message.textContent = "";
      refresh.disabled = true;
      // A background settings change can also have invalidated this dialog.
      // Keep the old submission blocked while we request a new review.
      delete dialog.dataset.changed;
      try {
        const fresh = await preview(
          dialog,
          kind,
          userId,
          currentCursor,
          plan.planHash,
        );
        const savedReason = requireElement<HTMLTextAreaElement>(
          dialog,
          "textarea[name=reason]",
        ).value;
        reviewExisting(kind, userId, fresh, currentCursor, savedReason);
      } catch (error) {
        message.textContent =
          error instanceof Error ? error.message : String(error);
        refresh.disabled = false;
      }
    }
  };
  function openReview(kind = "outputs", userId?: string, cursor?: string) {
    if (signal.aborted) return;
    const dialog = formDialog({
      title: t("existingRetention"),
      reload: false,
      submitLabel: t("preview"),
      fields: `<label class="field"><span>${label("cleanupData")}</span>
            <select name="kind"><option value="outputs">${label("cleanupOutputs")}</option><option value="sources" ${kind === "sources" ? "selected" : ""}>${label("inputFiles")}</option></select>
            <small class="phone-only" data-selected="kind" aria-hidden="true"></small></label>
          <label class="field"><span>${label("cleanupScope")}</span>
            <select name="scope" required><option value=""></option><option value="user" ${userId ? "selected" : ""}>${label("cleanupOneUser")}</option><option value="server" ${cursor && !userId ? "selected" : ""}>${label("cleanupAllUsers")}</option></select>
            <small class="phone-only" data-selected="scope" aria-hidden="true"></small></label>
          <label>${label("ownerId")}<input name="userId" maxlength="128" value="${esc(userId ?? "")}"></label>`,
      onSubmit: async (form, dialog) => {
        const selected = formText(form, "kind");
        const owner =
          formText(form, "scope") === "user"
            ? formText(form, "userId")
            : undefined;
        if (!owner && formText(form, "scope") !== "server")
          throw new Error(t("ownerId"));
        const after =
          selected === kind && userId === owner ? cursor : undefined;
        const plan = await preview(dialog, selected, owner, after);
        return { selected, owner, after, plan };
      },
      afterSuccess: ({ selected, owner, after, plan }) =>
        reviewExisting(selected, owner, plan, after),
    });
    const data = requireElement<HTMLSelectElement>(dialog, '[name="kind"]');
    const scope = requireElement<HTMLSelectElement>(dialog, '[name="scope"]');
    const owner = requireElement<HTMLInputElement>(dialog, '[name="userId"]');
    const update = () => {
      for (const select of [data, scope]) {
        const selection = requireElement<HTMLElement>(
          dialog,
          `[data-selected="${select.name}"]`,
        );
        selection.textContent = select.selectedOptions[0]?.text ?? "";
        selection.hidden = !select.value;
      }
      owner.required = scope.value === "user";
      owner.disabled = !owner.required;
    };
    data.onchange = update;
    scope.onchange = update;
    update();
  }
  openReview();
}
