import { retentionLabel } from "@latex-renderer/shared/retention-labels";
import type { Retention, RetentionCleanup } from "@latex-renderer/contracts";
import type { AdminMessage } from "../../admin-messages.js";
import { formatBytes, formatDate } from "../format.js";
import { formText, requireElement, type AdminView } from "./view.js";
import type { managementRefresh } from "./management-refresh.js";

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
    const reasons: Record<string, AdminMessage> = {
      revision_reference: "cleanupRevision",
      draft_reference: "cleanupDraft",
      draft_input_reference: "cleanupDraft",
      job_reference: "jobs",
      source_reference: "inputFileReference",
      owner_required: "ownerChanges",
      job_lease: "dailyRunning",
      download_lease: "download",
      backup_check_pending: "backups",
      backup_protection: "backups",
      unchanged: "cleanupUnchanged",
      expired: "expired",
      pdf_review: "review",
      missing_history: "noRecord",
    };
    const deadline = (date: string | null, retention?: Retention) => {
      const { lang } = document.documentElement;
      const reason = retentionLabel(retention, lang);
      return esc(formatDate(date, lang) + (reason ? ` (${reason})` : ""));
    };
    const dialog = confirmDialog({
      title: t("existingRetention"),
      description:
        (kind === "outputs"
          ? t("oneOffArtifactRetention")
          : t("oneOffSourceRetention")) +
        ": " +
        (userId ?? t("cleanupAllUsers")),
      summary: `<p>${esc(t("cleanupImpact", { count: plan.changed, now: plan.expiresNow, size: formatBytes(plan.estimatedReleaseBytes) }))}</p>
            <p>${label("expires")} ${esc(formatDate(plan.expiresAt, document.documentElement.lang))}</p>
            <ul class="attributes small">${plan.entries
              .map(
                (item) => `<li><code>${esc(item.id)}</code>
            <span>${esc(item.userId)} (${formatBytes(item.bytes)})</span>
            <span>${deadline(item.currentExpiresAt, item.currentRetention)} → ${item.reasons.length ? item.reasons.map((code) => label(reasons[code] ?? "unknown")).join(", ") : deadline(item.proposedExpiresAt, item.proposedRetention)}</span></li>`,
              )
              .join("")}</ul>`,
      reload: false,
      reason: plan.changed > 0,
      danger: true,
      submitLabel: t("applyChanges"),
      onSubmit: async (form) => {
        try {
          const applied = (await post("/system/retention", {
            kind,
            userId,
            cursor: currentCursor,
            planHash: plan.planHash,
            reason: form.get("reason"),
          })) as RetentionCleanup;
          if (!applied.applied || applied.planHash !== plan.planHash)
            throw new Error(t("theServerReturnedAnInvalidResponse"));
        } catch (error) {
          if ((error as { status?: number }).status === 409)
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
      fields: `<label>${label("retentionSettings")}<select name="kind"><option value="outputs">${label("oneOffArtifactRetention")}</option><option value="sources" ${kind === "sources" ? "selected" : ""}>${label("oneOffSourceRetention")}</option></select></label>
          <label>${label("user")}<select name="scope" required><option value=""></option><option value="user" ${userId ? "selected" : ""}>${label("user")}</option><option value="server" ${cursor && !userId ? "selected" : ""}>${label("cleanupAllUsers")}</option></select></label>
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
        const plan = (await post("/system/retention", {
          kind: selected,
          userId: owner,
          cursor: after,
        })) as RetentionCleanup;
        live.assertCurrent(dialog);
        if (plan.applied || !/^[a-f0-9]{64}$/.test(plan.planHash))
          throw new Error(t("theServerReturnedAnInvalidResponse"));
        return { selected, owner, after, plan };
      },
      afterSuccess: ({ selected, owner, after, plan }) =>
        reviewExisting(selected, owner, plan, after),
    });
    const scope = requireElement<HTMLSelectElement>(dialog, '[name="scope"]');
    const owner = requireElement<HTMLInputElement>(dialog, '[name="userId"]');
    const update = () => {
      owner.required = scope.value === "user";
      owner.disabled = !owner.required;
    };
    scope.onchange = update;
    update();
  }
  openReview();
}
