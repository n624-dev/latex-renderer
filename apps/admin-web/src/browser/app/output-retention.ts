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
  pin: "pinOutput",
  release: "releaseOutput",
  "release-all": "releaseAllOutputs",
} as const;
type Action = keyof typeof actions;
type Plan = NonNullable<ProjectRetention["plan"]>;

// This view does not offer changes to the retention period.
const actionLabel = (change: Plan["change"]) =>
  change === "hours" || change === "inherit"
    ? "outputRetention"
    : actions[change];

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
  const target = plan.target,
    bulk = plan.releaseAll;
  const effect = target
    ? `<p><code>${escape(target.jobId)}</code> · ${formatBytes(target.bytes)}</p>
    <p>${m("originalDeadline")} · ${escape(formatDate(target.originalExpiresAt, appLanguage()))}</p>
    ${target.final ? `<p>${m("finalProtected")}</p>` : ""}`
    : bulk
      ? `<p>${m("storageSelected", { count: bulk.count, size: formatBytes(bulk.bytes) })}</p><p>${m("finalProtected")}</p>`
      : `<p>${m("newOutputsOnly")}</p>`;
  return `<p><strong>${m(actionLabel(plan.change))}</strong></p>${effect}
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
    const select = policy.querySelector("select"),
      checkbox = policy.querySelector("input");
    if (select) select.disabled = true;
    if (checkbox) checkbox.disabled = true;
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
        plan.target?.jobId !== input.target?.jobId ||
        plan.target?.revisionId !== input.target?.revisionId ||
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
          ? msg(actionLabel(plan.change))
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
          danger: plan.immediate || plan.change.startsWith("release"),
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
      if (select) select.disabled = false;
      if (checkbox) checkbox.disabled = false;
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
    const choices: Action[] = ["timed", "final", "latest", "all", "individual"];
    if (current?.revisionId) {
      if (separate) choices.push("release");
      else if (
        value.mode === "individual" &&
        hasPdf(current) &&
        current.hasOutputs !== false
      )
        choices.push("pin");
    }
    if (
      value.keptJobs.some((item) => item.reason !== "final") ||
      value.nextCursor
    )
      choices.push("release-all");
    policy.innerHTML = `${current ? `<p>${m("conversionResult")} · ${current.status === "expired" ? m("expired") : escape(outputState(current))}</p>` : ""}
      <p>${m("project")} · <strong>${m(modes[value.mode])}</strong>${value.immediate ? " · " + m("replaceImmediately") : ""}</p>
      <p class="small muted">${m("newOutputsOnly")}</p>
      <div class="inline-form"><label class="field"><span>${m("outputRetention")}</span>
      <select>${choices.map((change) => `<option value="${change}">${m(actions[change])}</option>`).join("")}</select></label>
      <button class="btn" data-mutation="retention">${m("preview")}…</button></div>
      <label class="check"><input type="checkbox"><span>${m("replaceImmediately")}</span></label>`;
    const select = required(policy.querySelector("select"), "select"),
      immediate = required(policy.querySelector("input"), "input"),
      button = required(policy.querySelector("button"), "button");
    select.value = value.mode;
    immediate.checked = value.immediate;
    const update = () => {
      required(immediate.parentElement, "label").hidden =
        select.value !== "latest";
      button.disabled =
        blocked() ||
        !!button.dataset.access ||
        (select.value === value.mode &&
          (select.value !== "latest" || immediate.checked === value.immediate));
    };
    select.onchange = update;
    immediate.onchange = update;
    update();
    button.onclick = () => {
      update();
      if (button.disabled) return;
      const change = select.value as ProjectRetentionUpdate["change"];
      const input: ProjectRetentionUpdate = { change };
      if (change === "latest") input.immediate = immediate.checked;
      if (change === "pin" || change === "release") {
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
