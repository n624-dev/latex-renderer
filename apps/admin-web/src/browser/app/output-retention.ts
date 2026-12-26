import type {
  ProjectRetention,
  ProjectRetentionUpdate,
} from "@latex-renderer/contracts";
import { required } from "../admin/view.js";
import { formatBytes, formatDate } from "../format.js";
import { json } from "./api.js";
import { type DetailRefresh, observeDisclosure } from "./detail-refresh.js";
import { showError } from "./errors.js";
import { escape, messageHtml as m } from "./html.js";
import { type Conversion, hasPdf } from "./job-actions.js";
import { appLanguage, appMessage as msg } from "./messages.js";
import { busy, invalidate, projectDialog } from "./project-view.js";

const modes = {
  timed: "timedOutputs",
  final: "finalOnly",
  latest: "latestSuccess",
  all: "allSuccesses",
  individual: "individualOutputs",
} as const;
const actions = {
  ...modes,
  hours: "retentionHours",
  inherit: "inheritRetention",
  pin: "pinOutput",
  release: "releaseOutput",
  "release-all": "releaseAllOutputs",
} as const;
type Action = keyof typeof actions;
type Plan = NonNullable<ProjectRetention["plan"]>;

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

export function outputState(job: Conversion) {
  const reasons = [
    job.isFinal && msg("finalVersion"),
    job.keptReason && msg(modes[job.keptReason]),
  ].filter(Boolean);
  if (reasons.length) return [msg("keptOutput"), ...reasons].join(" · ");
  return job.retentionExpiresAt
    ? msg("keptUntil", {
        date: formatDate(job.retentionExpiresAt, appLanguage()),
      })
    : msg("unknownValue");
}

function impact(plan: Plan) {
  if (plan.change === "hours" || plan.change === "inherit") {
    const job = plan.job;
    return `<p><strong>${m("retentionHours")} · ${escape(plan.proposedHours)}</strong>${plan.change === "inherit" ? " · " + m("inheritRetention") : ""}</p>
      ${
        job
          ? `<p><code>${escape(job.jobId)}</code> · ${formatBytes(job.bytes)}</p>
        <p>${m("originalDeadline")} · ${escape(formatDate(job.currentExpiresAt, appLanguage()))}</p>
        <p>${m("keptUntil", { date: formatDate(job.proposedExpiresAt, appLanguage()) })}</p>`
          : `<p>${m("futureOutputs")}</p>`
      }
      <p${job?.expiresNow ? ' class="notice" data-icon="warning"' : ""}>${m("expireNow", { count: job?.expiresNow ? 1 : 0 })}</p>`;
  }
  const target = plan.target,
    bulk = plan.releaseAll;
  const effect = target
    ? `<p><code>${escape(target.jobId)}</code> · ${formatBytes(target.bytes)}</p>
    <p>${m("originalDeadline")} · ${escape(formatDate(target.originalExpiresAt, appLanguage()))}</p>
    ${target.final ? `<p>${m("finalProtected")}</p>` : ""}`
    : bulk
      ? `<p>${m("storageSelected", { count: bulk.count, size: formatBytes(bulk.bytes) })}</p><p>${m("finalProtected")}</p>`
      : `<p>${m("newOutputsOnly")}</p>`;
  return `<p><strong>${m(actions[plan.change])}</strong></p>${effect}
    ${plan.immediate ? `<p class="notice" data-icon="warning">${m("replaceImmediately")}</p>` : ""}
    ${plan.expiresOnRelease || bulk ? `<p class="notice" data-icon="warning">${m("expireNow", { count: bulk?.expireNow ?? 1 })}</p>` : ""}`;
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
  if (job) root.append(details);
  else {
    details.classList.add("gap");
    required(root.querySelector(".head"), "head").after(details);
  }
  details.innerHTML = `<summary>${m("outputRetention")}</summary><div class="stack">
    <p role="status">${m("loading")}</p><div class="stack" data-policy></div>
    <ul class="stack"></ul><div class="actions"><button class="btn" hidden>${m("more")}</button></div></div>`;
  const policy = required(
      details.querySelector<HTMLElement>("[data-policy]"),
      "policy",
    ),
    status = required(details.querySelector("p"), "status"),
    list = required(details.querySelector("ul"), "ul"),
    more = required(details.querySelector("button"), "button");
  let state: ProjectRetention | undefined,
    cursor: string | null = null,
    saving = false,
    dialog: HTMLDialogElement | null = null;
  const outdated = () => new Error(msg("retentionChanged"));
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
        blocked() ||
        !details.open ||
        !button.isConnected ||
        preview.mode !== state.mode ||
        preview.immediate !== state.immediate
      )
        throw outdated();
      dialog = projectDialog(
        msg("outputRetention"),
        `<p>${m(modes[preview.mode])}${preview.immediate ? " · " + m("replaceImmediately") : ""}</p>` +
          impact(plan),
        plan.change.startsWith("release")
          ? msg(actions[plan.change])
          : msg("saveFile"),
        async () => {
          if (dialog?.dataset.changed || blocked()) throw outdated();
          saving = true;
          try {
            const result = await patch({ ...input, planHash: plan.planHash });
            if (result.plan) throw outdated();
            render(result);
            status.textContent = msg("retentionSaved");
          } finally {
            saving = false;
            page.refresh();
          }
        },
        {
          trigger: button,
          danger:
            plan.immediate ||
            !!plan.job?.expiresNow ||
            plan.change.startsWith("release"),
        },
      );
      const submit = required(
        dialog.querySelector<HTMLButtonElement>("[type=submit]"),
        "confirm",
      );
      submit.dataset.mutation = "retention";
    } catch (error) {
      showError(error);
    } finally {
      for (const control of controls) control.disabled = false;
      saving = false;
      button.disabled = blocked();
    }
  }
  function append(value: ProjectRetention) {
    for (const item of value.keptJobs) {
      const row = list.appendChild(document.createElement("li"));
      const reason =
        item.reason === "final"
          ? m("finalVersion")
          : m(modes[item.reason]) +
            (item.final ? " · " + m("finalVersion") : "");
      row.innerHTML = `<a href="/app/jobs/${encodeURIComponent(item.jobId)}/">${escape(item.jobId)}</a>
        <p class="small">${m("keptOutput")} · ${reason} · ${formatBytes(item.bytes)} · ${escape(formatDate(item.keptAt, appLanguage()))}</p>
        <p class="muted small">${m("originalDeadline")} · ${escape(formatDate(item.originalExpiresAt, appLanguage()))}</p>`;
    }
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
    policy.innerHTML = `${current ? `<p>${m("conversionResult")} · ${current.status === "expired" ? m("expired") : escape(outputState(current))}</p>` : ""}
      <p>${m("project")} · <strong>${m(modes[value.mode])}</strong>${value.immediate ? " · " + m("replaceImmediately") : ""}</p>
      ${hours ? `<p>${m("retentionHours")} · ${escape(hours.effective)}${hours.override === null ? " · " + m("inheritRetention") : ""}</p>` : ""}
      <p class="small muted" data-mode>${m("newOutputsOnly")}</p>
      <div class="inline-form"><label class="field"><span>${m("outputRetention")}</span>
      <select>${choices.map((change) => `<option value="${change}">${m(actions[change])}</option>`).join("")}</select></label>
      ${
        choices.includes("hours")
          ? `<label class="field" hidden><span>${m("retentionHours")} (1–${escape(limit)})</span>
      <input type="number" min="1" max="${escape(limit)}" step="1" required value="${escape(hours?.effective)}"></label>`
          : ""
      }
      <button class="btn" data-mutation="retention">${m("preview")}…</button></div>
      <p data-duration hidden>${m(current ? "conversionResult" : "futureOutputs")}${current ? " · " + escape(current.id) : ""}</p>
      <label class="check"><input type="checkbox"><span>${m("replaceImmediately")}</span></label>`;
    const select = required(policy.querySelector("select"), "select"),
      immediate = required(
        policy.querySelector<HTMLInputElement>("[type=checkbox]"),
        "input",
      ),
      duration = policy.querySelector<HTMLInputElement>("[type=number]"),
      modeHint = required(
        policy.querySelector<HTMLElement>("[data-mode]"),
        "mode",
      ),
      scope = required(
        policy.querySelector<HTMLElement>("[data-duration]"),
        "scope",
      ),
      button = required(policy.querySelector("button"), "button");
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
      scope.hidden = select.value !== "hours" && select.value !== "inherit";
      modeHint.hidden = !scope.hidden;
      button.disabled =
        blocked() ||
        !select.value ||
        (select.value === "hours" && !duration?.validity.valid) ||
        !!button.dataset.access ||
        (select.value === value.mode &&
          (select.value !== "latest" || immediate.checked === value.immediate));
    };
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
    status.textContent = "";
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
      invalidate(dialog, msg("retentionChanged"));
      if (busy(policy) || busy(list) || more.disabled) return false;
      render(value);
    },
  });
  return {
    stop() {
      stop();
      invalidate(dialog, msg("retentionChanged"));
    },
    changed() {
      if (!saving) invalidate(dialog, msg("retentionChanged"));
      if (state) render(state);
    },
  };
}
