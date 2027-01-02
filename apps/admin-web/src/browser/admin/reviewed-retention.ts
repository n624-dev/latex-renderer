import { showSelectedName } from "../selected-name.js";
import { isUserRow } from "./list-responses.js";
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
  identityText,
  blockDialog,
  showActionError,
  formText,
  requireElement,
  type AdminView,
} from "./view.js";
import type { managementRefresh } from "./management-refresh.js";

function isPlan(v: unknown, userId?: string): v is RetentionCleanup {
  return (
    record(v) &&
    v.applied === false &&
    isString(v.planHash) &&
    /^[a-f0-9]{64}$/.test(v.planHash) &&
    isString(v.expiresAt) &&
    nullable(v.nextCursor, isString) &&
    optional(
      v.affectedUsers,
      arrayOf((id) => isString(id) && (!userId || id === userId)),
    ) &&
    isNumber(v.changed) &&
    Number.isSafeInteger(v.changed) &&
    v.changed >= 0 &&
    [v.expiresNow, v.estimatedReleaseBytes].every(isNumber) &&
    arrayOf(
      (x) =>
        record(x) &&
        isString(x.id) &&
        isString(x.userId) &&
        (!userId || x.userId === userId) &&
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
  const names = new Map<string, string>();
  async function preview(
    dialog: HTMLDialogElement,
    kind: string,
    userId?: string,
    cursor?: string,
    staleHash?: string,
  ) {
    const plan = await post("/system/retention", { kind, userId, cursor });
    live.assertCurrent(dialog);
    if (!isPlan(plan, userId) || plan.planHash === staleHash)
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
      summary: `${userId ? `<p><bdi>${esc(names.get(userId) ?? "")}</bdi></p>` : ""}<p>${impact}</p>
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
        showActionError(message, error);
        refresh.disabled = false;
      }
    }
  };
  function openReview(kind = "outputs", userId?: string, cursor?: string) {
    if (signal.aborted) return;
    let revision = 0;
    const dialog = formDialog<{
      selected: string;
      owner: string | undefined;
      after: string | undefined;
      plan: RetentionCleanup;
    }>({
      title: t("existingRetention"),
      reload: false,
      submitLabel: t("reviewChanges"),
      fields: `<label class="field"><span>${label("cleanupData")}</span>
            <select name="kind"><option value="outputs">${label("cleanupOutputs")}</option><option value="sources" ${kind === "sources" ? "selected" : ""}>${label("inputFiles")}</option></select>
          </label>
          <label class="field"><span>${label("cleanupScope")}</span>
            <select name="scope" required><option value=""></option><option value="user" ${userId ? "selected" : ""}>${label("cleanupOneUser")}</option><option value="server" ${cursor && !userId ? "selected" : ""}>${label("cleanupAllUsers")}</option></select></label>
          <fieldset data-owners hidden disabled>
            <label>${label("searchUsers")}<input data-owner-query maxlength="200" autocomplete="off"></label>
            <div class="actions"><button type="button" class="secondary" data-owner-search>${label("search")}</button>
            <button type="button" class="secondary" data-owner-next>${label("nextUsers")}</button></div>
            <p data-owner-error role="status"></p>
            <label>${label("user")}<select name="userId" required><option value="">${label("selectAnOption")}</option></select></label>
            <bdi class="small" hidden></bdi>
          </fieldset>`,
      onSubmit: async (form, dialog) => {
        const version = revision;
        const selected = formText(form, "kind");
        const owner =
          formText(form, "scope") === "user"
            ? formText(form, "userId")
            : undefined;
        if (
          formText(form, "scope") !== "server" &&
          (!owner || !names.has(owner) || loading())
        )
          throw new Error(t("selectAnOption"));
        const after =
          selected === kind && userId === owner ? cursor : undefined;
        const plan = await preview(dialog, selected, owner, after);
        if (
          version !== revision ||
          selected !== data.value ||
          owner !== (scope.value === "user" ? picker.value : undefined)
        )
          throw new Error(t("dailyChanged"));
        return { selected, owner, after, plan };
      },
      afterSuccess: ({ selected, owner, after, plan }) =>
        reviewExisting(selected, owner, plan, after),
    });
    const data = requireElement<HTMLSelectElement>(dialog, '[name="kind"]');
    const scope = requireElement<HTMLSelectElement>(dialog, '[name="scope"]');
    const group = requireElement<HTMLFieldSetElement>(dialog, "[data-owners]");
    const picker = requireElement<HTMLSelectElement>(group, "select");
    const query = requireElement<HTMLInputElement>(group, "input");
    const selectedName = requireElement<HTMLElement>(group, "bdi");
    const fullName = showSelectedName(picker, selectedName);
    dialog.addEventListener("close", () => fullName.disconnect(), {
      once: true,
    });
    const seen = new Map<string, string | null>();
    const loading = view.bindPagedChoices(dialog, {
      endpoint: "/users",
      isItem: isUserRow,
      initialCursor: null,
      prefix: "owner",
      select: picker,
      clearOnLoad: true,
      includeInactive: true,
      label(user, page) {
        const name = identityText(
          user.display_name + (user.email ? " (" + user.email + ")" : ""),
        );
        const first = seen.get(name);
        const duplicate =
          (first !== undefined && first !== user.id) ||
          page.some(
            (other) =>
              other.id !== user.id &&
              other.display_name === user.display_name &&
              (other.email || "") === (user.email || ""),
          );
        seen.set(name, duplicate ? null : user.id);
        const text =
          name + (duplicate ? " [" + identityText(user.id) + "]" : "");
        names.set(user.id, text);
        return text;
      },
      emptyLabel: t("noEligibleUsers"),
    });
    function changed() {
      revision++;
    }
    function reset() {
      picker.value = "";
      picker.dispatchEvent(new Event("change"));
    }
    function update() {
      group.hidden = group.disabled = scope.value !== "user";
      reset();
      if (!group.disabled)
        requireElement<HTMLButtonElement>(group, "[data-owner-search]").click();
    }
    data.onchange = changed;
    scope.onchange = update;
    picker.onchange = changed;
    query.oninput = reset;
    if (userId) {
      group.hidden = group.disabled = false;
      picker.add(new Option(names.get(userId), userId, true, true));
      picker.dispatchEvent(new Event("change"));
    } else update();
  }
  openReview();
}
