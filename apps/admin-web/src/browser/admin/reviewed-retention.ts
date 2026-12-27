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
import { formText, requireElement, type AdminView } from "./view.js";
import type { managementRefresh } from "./management-refresh.js";

function isPlan(v: unknown): v is RetentionCleanup {
  return (
    record(v) &&
    v.applied === false &&
    isString(v.planHash) &&
    /^[a-f0-9]{64}$/.test(v.planHash) &&
    isString(v.expiresAt) &&
    nullable(v.nextCursor, isString) &&
    [v.changed, v.expiresNow, v.estimatedReleaseBytes].every(isNumber) &&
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
  const reviewExisting = (
    kind: string,
    userId: string | undefined,
    plan: RetentionCleanup,
    currentCursor?: string,
  ) => {
    if (signal.aborted) return;
    const dialog = confirmDialog({
      title: t("existingRetention"),
      description: [
        t(kind === "outputs" ? "cleanupOutputs" : "inputFiles"),
        userId ? `${t("cleanupOneUser")} (${userId})` : t("cleanupAllUsers"),
      ].join(" — "),
      summary: `<p>${esc(t("cleanupImpact", { count: plan.changed, now: plan.expiresNow, size: formatBytes(plan.estimatedReleaseBytes) }))}</p>
        ${retentionReview(plan, document.documentElement.lang, t, {
          after: t("cleanupAfter"),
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
      submitLabel: t("applyChanges"),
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
          if (record(error) && error.code === "RETENTION_CHANGED")
            throw new Error(t("dailyChanged"), { cause: error });
          throw error;
        }
      },
      successMessage: t("completedSuccessfully"),
      afterSuccess: () => {
        if (plan.nextCursor) openReview(kind, userId, plan.nextCursor);
      },
    });
    const submit = requireElement<HTMLButtonElement>(dialog, '[type="submit"]');
    submit.disabled = !plan.changed;
    if (plan.nextCursor) {
      const next = document.createElement("button");
      next.type = "button";
      next.className = "btn";
      next.textContent = t("nextPage");
      next.onclick = () => {
        dialog.close();
        openReview(kind, userId, plan.nextCursor ?? undefined);
      };
      submit.before(next);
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
        const plan = await post("/system/retention", {
          kind: selected,
          userId: owner,
          cursor: after,
        });
        live.assertCurrent(dialog);
        if (!isPlan(plan))
          throw new Error(t("theServerReturnedAnInvalidResponse"));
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
