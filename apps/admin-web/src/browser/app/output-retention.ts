import { showSelectedName } from "../selected-name.js";
import { projectModeLabels as modes } from "../../../../../packages/server-setup-core/src/retention-options.mjs";
import { retentionLabel } from "@latex-renderer/shared/retention-labels";
import type {
  ProjectRetention,
  ProjectRetentionUpdate,
} from "@latex-renderer/contracts";
import { required } from "../admin/view.js";
import { dateHtml, formatBytes, formatDate } from "../format.js";
import { retentionReview } from "../retention-review.js";
import { json } from "./api.js";
import { type DetailRefresh, observeDisclosure } from "./detail-refresh.js";
import { showError } from "./errors.js";
import { escape, messageHtml as m } from "./html.js";
import { type Conversion, hasPdf } from "./job-actions.js";
import { appLanguage, appMessage as msg } from "./messages.js";
import { busy, invalidate, projectDialog, table } from "./project-view.js";

const actions = {
  ...modes,
  hours: "changeDuration",
  inherit: "inheritRetention",
  pin: "pinOutput",
  release: "releaseOutput",
  "release-all": "releaseAllOutputs",
  cleanup: "cleanupOutputs",
} as const;
type Action = keyof typeof actions;
type Plan = NonNullable<ProjectRetention["plan"]>;

function validCleanupPage(
  page: NonNullable<Plan["cleanup"]>,
  planHash: string,
  applied: boolean,
) {
  return (
    page.applied === applied &&
    page.planHash === planHash &&
    Number.isSafeInteger(page.changed) &&
    page.changed >= 0 &&
    (page.nextCursor === null ||
      (typeof page.nextCursor === "string" &&
        /^[A-Za-z0-9_-]{1,128}$/.test(page.nextCursor)))
  );
}

function durationMatches(
  input: ProjectRetentionUpdate,
  plan: Plan,
  hours: ProjectRetention["hours"],
) {
  if (!hours) return false;
  const limit = input.target ? hours.effective : hours.maximum;
  return (
    plan.proposedHours === (input.hours ?? limit) &&
    !plan.target &&
    !plan.releaseAll &&
    (input.target
      ? plan.job?.jobId === input.target.jobId &&
        plan.job.revisionId === input.target.revisionId &&
        typeof plan.job.expiresNow === "boolean"
      : !plan.job)
  );
}

export function outputDeadline(job: Conversion) {
  const value = job.retention ? job.retention.deadline : job.retentionExpiresAt;
  return value ? formatDate(value, appLanguage()) : "";
}

export function outputStateHtml(job: Conversion) {
  return dateHtml(outputDeadline(job), (stamp) => outputState(job, stamp));
}

export function outputState(job: Conversion, stamp = outputDeadline(job)) {
  if (
    job.retention?.state === "unknown" &&
    !job.retention.deadline &&
    Array.isArray(job.retention.reasons) &&
    job.retention.reasons.every((reason) => reason === "unknown")
  )
    return "";
  if (job.retention)
    return [
      job.retention.deadline &&
        msg("keptUntil", {
          date: stamp,
        }),
      retentionLabel(job.retention, appLanguage()),
      job.keptReason &&
        job.keptReason !== "individual" &&
        msg(modes[job.keptReason]),
    ]
      .filter(Boolean)
      .join(": ");
  const reasons = [
    job.isFinal && msg("finalVersion"),
    job.keptReason && msg(modes[job.keptReason]),
  ].filter(Boolean);
  if (reasons.length)
    return msg("keptOutput") + " (" + reasons.join(", ") + ")";
  return job.retentionExpiresAt
    ? msg("keptUntil", {
        date: stamp,
      })
    : "";
}

function retentionRows(
  current: Conversion | undefined,
  bytes: number | null,
  deadline: string | null,
  retention?: Conversion["retention"],
) {
  return `${current ? `<dt>${m("document")}</dt><dd>${escape(current.documentName ?? current.entrypoint)}</dd>` : ""}
    ${bytes === null ? "" : `<dt>${m("storageSize")}</dt><dd>${formatBytes(bytes)}</dd>`}
    <dt data-dated>${m("originalDeadline")}</dt><dd>${dateHtml(formatDate(deadline, appLanguage()), (stamp) => [stamp, retentionLabel(retention, appLanguage())].filter(Boolean).join(": "))}</dd>`;
}

function actionHint(change: string) {
  if (Object.hasOwn(modes, change)) return msg("newOutputsOnly");
  if (change === "release" || change === "release-all")
    return `${msg("releaseDeadlines")} ${msg("finalProtected")}`;
  return "";
}

function durationHtml(hours: number) {
  const lang = appLanguage();
  const text = new Intl.NumberFormat(lang, {
    style: "unit",
    unit: "hour",
    unitDisplay: "long",
  }).format(hours);
  return `<span class="nowrap">${escape(lang === "ja" ? text.replace(/\s/g, "") : text)}</span>`;
}

function currentSettings(value: ProjectRetention, current?: Conversion) {
  const hours = value.hours;
  const dated =
    current &&
    !current.keptReason &&
    !current.isFinal &&
    current.status !== "expired" &&
    outputDeadline(current);
  let state = "";
  if (current?.status === "expired") state = m("expired");
  else if (dated)
    state = dateHtml(dated, (stamp) =>
      [stamp, retentionLabel(current.retention, appLanguage())]
        .filter(Boolean)
        .join(": "),
    );
  else if (current) state = outputStateHtml(current);
  return `<h3>${m("currentSettings")}</h3>
    <dl class="kv">${current && state ? `<dt>${m(dated ? "cleanupBefore" : "conversionResult")}</dt><dd${dated ? " data-dated" : ""}>${state}</dd>` : ""}
      <dt>${m("projectMode")}</dt><dd><strong>${m(modes[value.mode])}</strong>${value.immediate ? `<p>${m("replaceImmediately")}</p>` : ""}</dd>
      ${hours ? `<dt>${m("projectDuration")}</dt><dd>${durationHtml(hours.effective)}${hours.override === null ? `<p class="muted">${m("defaultRetention")}</p>` : ""}</dd>` : ""}</dl>
    ${value.pinningAllowed === false ? `<p class="small">${m("pinningDisabled")}</p>` : ""}`;
}

function deadlineReview(
  job: NonNullable<Plan["job"]>,
  hours: number,
  current: Conversion,
  inherit: boolean,
) {
  const deadline = (
    date: string,
    count: number,
    retention?: Conversion["retention"],
  ) => {
    const reason = retentionLabel(retention, appLanguage());
    return `<dd data-dated>${dateHtml(formatDate(date, appLanguage()))} ${durationHtml(count)}${reason ? `<p class="muted">${escape(reason)}</p>` : ""}</dd>`;
  };
  return `<dl class="kv"><dt>${m("retentionTarget")}</dt><dd>${escape(current.documentName ?? current.entrypoint)}</dd>
    <dt>${m("storageSize")}</dt><dd>${formatBytes(job.bytes)}</dd>
    <dt>${m("cleanupBefore")}</dt>${deadline(job.currentExpiresAt, job.currentHours, job.currentRetention)}
    <dt>${m("newDeadline")}</dt>${deadline(job.proposedExpiresAt, hours, job.proposedRetention)}</dl>
    ${inherit ? `<p>${m("inheritRetention")}</p>` : ""}
    ${expiryCount(job.expiresNow ? 1 : 0)}`;
}

function releaseImpact(plan: Plan) {
  if (plan.change === "release-all") return plan.releaseAll;
  if (plan.change === "release" && plan.target)
    return {
      count: 1,
      bytes: plan.target.bytes,
      expireNow: plan.expiresOnRelease ? 1 : 0,
    };
}

function confirmAction(plan: Plan) {
  if (plan.change === "release" || plan.change === "release-all")
    return msg(actions[plan.change]);
  if (plan.job && (plan.change === "hours" || plan.change === "inherit"))
    return msg(plan.job.expiresNow ? "expireResultNow" : "changeDeadline");
  return msg("saveFile");
}

function expiryCount(count: number) {
  return count
    ? `<p class="notice" data-icon="warning">${m("expireNow", { count })}</p>`
    : "";
}

function impact(plan: Plan, current?: Conversion) {
  if (plan.cleanup) {
    const review = plan.cleanup;
    return `${
      review.changed
        ? `<p class="notice" data-icon="warning">${m("cleanupEffect")}</p>
      <p>${m("expireNow", { count: review.changed })}</p><p>${m("storageEstimate")} ${formatBytes(review.estimatedReleaseBytes)}</p>`
        : ""
    }
      ${retentionReview(review, appLanguage(), msg, { remove: msg("cleanupRemove"), result: msg("conversionResult") })}`;
  }
  if (plan.change === "hours" || plan.change === "inherit") {
    if (plan.proposedHours === undefined)
      throw new Error(msg("retentionChanged"));
    if (plan.job) {
      if (
        !current ||
        current.id !== plan.job.jobId ||
        current.revisionId !== plan.job.revisionId
      )
        throw new Error(msg("retentionChanged"));
      return deadlineReview(
        plan.job,
        plan.proposedHours,
        current,
        plan.change === "inherit",
      );
    }
    return `<dl class="kv"><dt>${m("retentionTarget")}</dt><dd>${m("futureOutputs")}</dd>
      <dt>${m("projectDuration")}</dt><dd><strong>${durationHtml(plan.proposedHours)}</strong>${plan.change === "inherit" ? `<p class="muted">${m("inheritRetention")}</p>` : ""}</dd></dl>`;
  }
  const target = plan.target,
    release = releaseImpact(plan);
  const action = `<p><strong>${m(actions[plan.change])}</strong></p>`;
  const effect = target
    ? `<dl class="kv">${retentionRows(current, release ? null : target.bytes, target.originalExpiresAt, target.originalRetention)}</dl>
    ${target.final && plan.change === "pin" ? `<p>${m("finalProtected")}</p>` : ""}`
    : "";
  if (release)
    return `${action}<p>${m("holdsToRelease", { count: release.count, size: formatBytes(release.bytes) })}</p>${effect}
      ${expiryCount(release.expireNow)}
      <p>${m("remainingDeadlines")} ${m("finalProtected")}</p>`;
  const hint = actionHint(plan.change);
  return `${action}${effect}
    ${hint ? `<p>${escape(hint)}</p>` : ""}
    ${plan.immediate ? `<p class="notice" data-icon="warning">${m("replaceImmediately")}</p>` : ""}`;
}

export function installRetention(
  page: DetailRefresh,
  root: HTMLElement,
  projectId: string,
  job?: () => Conversion,
) {
  const url =
    "/app/api/v1/projects/" +
    encodeURIComponent(projectId) +
    "/output-retention";
  const details = document.createElement("details");
  details.className = "output-retention";
  root.append(details);
  details.innerHTML = `<summary>${m("outputRetention")}</summary><div class="stack">
    <p role="status">${m("loading")}</p><div class="stack" data-policy></div>
    ${table("stack", [m("conversionResult"), m("keptOutput"), m("projectSaved"), m("originalDeadline"), m("storageSize")], "kept-results", 4)}<div class="actions"><button class="btn" hidden>${m("fontMore")}</button></div></div>`;
  const policy = required(
      details.querySelector<HTMLElement>("[data-policy]"),
      "policy",
    ),
    status = required(details.querySelector("p"), "status"),
    results = required(details.querySelector("table"), "table"),
    list = required(results.querySelector("tbody"), "tbody"),
    more = required(details.querySelector("button"), "button");
  results.hidden = true;
  let selectedName: ResizeObserver | undefined;
  let cleanupCursor: string | undefined;
  let state: ProjectRetention | undefined,
    cursor: string | null = null,
    saving = false,
    dialog: HTMLDialogElement | null = null;
  const outdated = () =>
    new Error(
      msg(dialog?.open ? "retentionPreviewChanged" : "retentionChanged"),
    );
  const blocked = () =>
    !details.isConnected ||
    !!details.hidden ||
    !!details.closest("[data-readonly]");
  async function patch(input: ProjectRetentionUpdate) {
    if (blocked()) throw outdated();
    try {
      const result = (await json(page.fetcher, url, {
        method: "PATCH",
        body: JSON.stringify(input),
      })) as ProjectRetention;
      if (result.projectId !== projectId) throw outdated();
      return result;
    } catch (error) {
      if ((error as { status?: number }).status === 409) {
        page.refresh();
        throw outdated();
      }
      throw error;
    }
  }

  async function review(
    input: ProjectRetentionUpdate,
    button: HTMLButtonElement,
  ) {
    if (saving || blocked() || dialog?.open) return;
    status.textContent = "";
    const controls = policy.querySelectorAll<
      HTMLInputElement | HTMLSelectElement
    >("select, input");
    for (const control of controls) control.disabled = true;
    saving = button.disabled = true;
    try {
      const preview = await patch(input);
      const plan = preview.plan;
      if (
        !state ||
        !plan ||
        !/^[a-f0-9]{64}$/.test(plan.planHash) ||
        plan.change !== input.change ||
        plan.immediate !== !!input.immediate ||
        (input.change === "hours" || input.change === "inherit"
          ? !durationMatches(input, plan, state.hours) ||
            preview.hours?.maximum !== state.hours?.maximum ||
            preview.hours?.effective !== state.hours?.effective ||
            preview.hours?.override !== state.hours?.override
          : plan.target?.jobId !== input.target?.jobId ||
            plan.target?.revisionId !== input.target?.revisionId) ||
        (input.change === "release-all" && !plan.releaseAll) ||
        (input.change === "cleanup" &&
          (!plan.cleanup ||
            !validCleanupPage(plan.cleanup, plan.planHash, false))) ||
        blocked() ||
        !details.open ||
        !button.isConnected ||
        preview.mode !== state.mode ||
        preview.immediate !== state.immediate
      )
        throw outdated();
      const current = job?.();
      dialog = projectDialog(
        msg("outputRetention"),
        (plan.job ? "" : currentSettings(preview, current)) +
          `<h3>${m("proposedChange")}</h3>` +
          impact(plan, current),
        plan.cleanup
          ? msg("cleanupDeletePage", { count: plan.cleanup.changed })
          : confirmAction(plan),
        async () => {
          if (dialog?.dataset.changed || blocked()) throw outdated();
          saving = true;
          try {
            const result = await patch({ ...input, planHash: plan.planHash });
            if (result.plan) throw outdated();
            let cleanupStatus: string | undefined;
            if (plan.cleanup) {
              const receipt = result.cleanup;
              if (!receipt || !validCleanupPage(receipt, plan.planHash, true))
                throw outdated();
              cleanupCursor = receipt.nextCursor ?? undefined;
              cleanupStatus = msg(
                cleanupCursor ? "cleanupPageMore" : "cleanupPageLast",
                { count: receipt.changed },
              );
              delete result.cleanup;
            }
            render(result);
            // Confirmation rechecks the hash covering these totals and returns no plan.
            const release = releaseImpact(plan);
            status.textContent = release
              ? msg(release.expireNow ? "holdsReleased" : "holdsReleasedOnly", {
                  count: release.count,
                  size: formatBytes(release.bytes),
                  expired: release.expireNow,
                })
              : (cleanupStatus ?? msg("retentionSaved"));
          } finally {
            saving = false;
            page.refresh();
          }
        },
        {
          trigger: button,
          danger:
            !!plan.cleanup ||
            plan.immediate ||
            !!plan.job?.expiresNow ||
            plan.change.startsWith("release"),
        },
      );
      dialog.classList.add("retention-review");
      const submit = required(
        dialog.querySelector<HTMLButtonElement>("[type=submit]"),
        "confirm",
      );
      submit.dataset.mutation = "retention";
      if (plan.cleanup) {
        submit.hidden = submit.disabled = plan.cleanup.changed === 0;
        const next = plan.cleanup.nextCursor;
        if (next) {
          const more = document.createElement("button");
          more.type = "button";
          more.className = "btn";
          more.textContent = msg("cleanupSkipPage");
          more.onclick = () => {
            if (saving || dialog?.dataset.changed) return;
            dialog?.close();
            void review({ change: "cleanup", cursor: next }, button);
          };
          submit.before(more);
        }
      }
    } catch (error) {
      showError(error);
    } finally {
      for (const control of controls) control.disabled = false;
      saving = false;
      button.disabled = blocked();
    }
  }
  function append(value: ProjectRetention) {
    const reasonList = new Intl.ListFormat(appLanguage());
    for (const item of value.keptJobs) {
      const row = list.insertRow();
      row.setAttribute("role", "row");
      const reasons = [
        ...(item.reason === "final" ? [] : [msg(modes[item.reason])]),
        ...(item.final || item.reason === "final" ? [msg("finalVersion")] : []),
      ];
      row.innerHTML = `<td class="main"><a href="/app/jobs/${encodeURIComponent(item.jobId)}/">${m("conversionResult")} #${list.rows.length}</a></td>
        <td class="sub named" data-label="${m("keptOutput")}">${escape(reasonList.format(reasons))}</td>
        <td class="sub named" data-dated data-label="${m("projectSaved")}">${dateHtml(formatDate(item.keptAt, appLanguage()))}</td>
        <td class="sub named" data-label="${m("originalDeadline")}">${dateHtml(formatDate(item.originalExpiresAt, appLanguage()), (stamp) => [stamp, retentionLabel(item.originalRetention, appLanguage())].filter(Boolean).join(": "))}</td>
        <td class="r1 r num">${formatBytes(item.bytes)}</td>`;
      for (const cell of row.cells) cell.setAttribute("role", "cell");
    }
    results.hidden = !list.rows.length;
    cursor = value.nextCursor;
    more.hidden = !cursor;
  }
  function render(value: ProjectRetention) {
    state = value;
    const current = job?.();
    const kept =
      current && value.keptJobs.find((item) => item.jobId === current.id);
    const separate = current?.keptReason || (kept && kept.reason !== "final");
    const allowPinning = value.pinningAllowed !== false;
    const choices: Action[] = ["timed", "final"];
    if (allowPinning) choices.push("latest", "all", "individual");
    if (!current) choices.push("cleanup");
    const hours = value.hours;
    const limit = current ? hours?.effective : hours?.maximum;
    const available =
      current?.revisionId && hasPdf(current) && current.hasOutputs !== false;
    if (
      hours &&
      (!current ||
        (available && !current.isFinal && !kept && !current.keptReason))
    )
      choices.push("hours", "inherit");
    if (current?.revisionId) {
      if (separate) choices.push("release");
      else if (allowPinning && value.mode === "individual" && available)
        choices.push("pin");
    }
    if (
      value.keptJobs.some((item) => item.reason !== "final") ||
      value.nextCursor
    )
      choices.push("release-all");
    policy.innerHTML = `${currentSettings(value, current)}
      <div class="inline-form"><label class="field"><span>${m("proposedChange")}</span>
      <select>${choices.map((change) => `<option value="${change}">${m(actions[change])}</option>`).join("")}</select>
      <small data-selected aria-hidden="true"></small></label>
      ${
        choices.includes("hours")
          ? `<label class="field" hidden><span>${m("retentionHours")} (1–${escape(limit)})</span>
      <input type="number" min="1" max="${escape(limit)}" step="1" required value="${escape(hours?.effective)}"></label>`
          : ""
      }
      <button class="btn" data-mutation="retention">${m("reviewChanges")}</button></div>
      <p class="small muted" data-hint></p>
      <dl class="kv" data-duration hidden><dt>${m("retentionTarget")}</dt><dd>${current ? escape(current.documentName ?? current.entrypoint) : m("futureOutputs")}</dd></dl>
      ${cleanupCursor ? `<button type="button" class="btn" data-mutation="retention" data-continue>${m("cleanupReviewRemaining")}</button>` : ""}
      <label class="check"><input type="checkbox"><span>${m("replaceImmediately")}</span></label>`;
    const select = required(policy.querySelector("select"), "select"),
      immediate = required(
        policy.querySelector<HTMLInputElement>("[type=checkbox]"),
        "input",
      ),
      duration = policy.querySelector<HTMLInputElement>("[type=number]"),
      selection = required(
        policy.querySelector<HTMLElement>("[data-selected]"),
        "selection",
      ),
      hint = required(policy.querySelector<HTMLElement>("[data-hint]"), "hint"),
      scope = required(
        policy.querySelector<HTMLElement>("[data-duration]"),
        "scope",
      ),
      button = required(policy.querySelector("button"), "button");
    const resume = policy.querySelector<HTMLButtonElement>("[data-continue]");
    if (resume)
      resume.onclick = () =>
        void review({ change: "cleanup", cursor: cleanupCursor }, resume);
    if (choices.includes(value.mode)) select.value = value.mode;
    else {
      const stored = new Option(msg(modes[value.mode]), "");
      stored.disabled = true;
      select.add(stored, 0);
      select.value = "";
    }
    immediate.checked = value.immediate;
    const update = () => {
      required(immediate.parentElement, "label").hidden =
        select.value !== "latest";
      if (duration)
        required(duration.parentElement, "label").hidden =
          select.value !== "hours";
      scope.hidden = !["hours", "inherit", "pin", "release"].includes(
        select.value,
      );
      hint.textContent = actionHint(select.value);
      hint.hidden = !hint.textContent;
      button.disabled =
        blocked() ||
        !select.value ||
        (select.value === "hours" && !duration?.validity.valid) ||
        !!button.dataset.access ||
        (select.value === value.mode &&
          (select.value !== "latest" || immediate.checked === value.immediate));
    };
    selectedName?.disconnect();
    selectedName = showSelectedName(select, selection);
    select.onchange = update;
    immediate.onchange = update;
    if (duration) duration.oninput = update;
    update();
    button.onclick = () => {
      update();
      if (button.disabled) return;
      const change = select.value as ProjectRetentionUpdate["change"];
      const input: ProjectRetentionUpdate = { change };
      if (change === "latest") input.immediate = immediate.checked;
      if (change === "hours" && duration) input.hours = duration.valueAsNumber;
      if (
        change === "pin" ||
        change === "release" ||
        (current && (change === "hours" || change === "inherit"))
      ) {
        if (!current?.revisionId) return;
        input.target = { jobId: current.id, revisionId: current.revisionId };
      }
      void review(input, button);
    };
    list.replaceChildren();
    append(value);
  }
  more.onclick = () => {
    if (!cursor || more.disabled) return;
    more.disabled = true;
    const previous = state;
    void json(page.fetcher, url + "?cursor=" + encodeURIComponent(cursor))
      .then((raw) => {
        const result = raw as ProjectRetention;
        if (previous !== state || result.projectId !== projectId)
          throw outdated();
        append(result);
        if (more.hidden) list.lastElementChild?.querySelector("a")?.focus();
      })
      .catch(showError)
      .finally(() => {
        more.disabled = false;
      });
  };
  const stop = observeDisclosure(page, details, {
    url,
    change(raw) {
      const value = raw as ProjectRetention;
      if (value.projectId !== projectId || !Array.isArray(value.keptJobs))
        throw outdated();
      if (saving) return false;
      if (JSON.stringify(state) === JSON.stringify(value)) return true;
      invalidate(dialog, msg("retentionPreviewChanged"));
      if (busy(policy) || busy(list) || more.disabled) return false;
      status.textContent = "";
      render(value);
    },
  });
  return {
    stop() {
      selectedName?.disconnect();
      stop();
      invalidate(dialog, msg("retentionPreviewChanged"));
    },
    changed() {
      if (!saving) invalidate(dialog, msg("retentionPreviewChanged"));
      if (state) render(state);
    },
  };
}
