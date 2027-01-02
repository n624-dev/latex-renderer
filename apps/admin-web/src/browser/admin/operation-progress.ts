import { statusIcon } from "../status.js";
import type { AdminMessage } from "../../admin-messages.js";
import type { AdminView } from "./view.js";

// An operation as either manager reports it. An older manager sends no progress
// and a newer one can send steps this page does not know.
export interface ProgressOperation {
  id: string;
  status: string;
  type?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  progress?: unknown;
  log?: string;
  error?: string | null;
}

interface Step {
  id: string;
  status: string;
  startedAt?: unknown;
  finishedAt?: unknown;
  receivedBytes?: unknown;
  totalBytes?: unknown;
}

interface ProgressContext {
  target: Element;
  status: string;
  pending: boolean;
  /** The existing completion decision; the steps never decide it. */
  complete: boolean;
  reconnecting?: boolean;
  /** What the server reports as running, only from a reading after the operation ended. */
  current?: { label: string; version: string } | undefined;
  /** Name of the rollback action, only while it can be used. */
  rollback?: string | undefined;
}

type Kind = "application" | "tex";

const stepLabels: Readonly<
  Record<Kind, Readonly<Record<string, AdminMessage>>>
> = {
  application: {
    check: "stepCheck",
    download: "stepDownload",
    verify: "stepVerifySignature",
    build: "stepBuild",
    backup: "stepBackup",
    preflight: "stepPreflight",
    switch: "stepSwitch",
    health: "stepHealth",
    finalize: "stepFinalize",
    restore: "stepRestore",
    "updater-wait": "stepUpdaterWait",
    "updater-switch": "stepUpdaterSwitch",
    "updater-check": "stepUpdaterCheck",
  },
  tex: {
    check: "stepTexCheck",
    pull: "stepTexPull",
    build: "stepTexBuild",
    verify: "stepTexVerify",
    switch: "stepTexSwitch",
    health: "stepHealth",
    restore: "stepTexRestore",
  },
};

const stepStates: Readonly<Record<string, AdminMessage>> = {
  planned: "progressPlanned",
  running: "processing",
  succeeded: "progressDone",
  skipped: "progressSkipped",
  "not-run": "progressNotRun",
  failed: "failed",
  interrupted: "progressInterrupted",
  unconfirmed: "progressUnconfirmed",
};

const causes: Readonly<Record<string, AdminMessage>> = {
  check: "progressCauseCheck",
  download: "progressCauseDownload",
  pull: "progressCauseDownload",

  backup: "progressCausePrepare",
  preflight: "progressCausePrepare",
  switch: "progressCauseSwitch",
  health: "progressCauseHealth",
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
const time = (value: unknown) =>
  typeof value === "string" ? Date.parse(value) : Number.NaN;
const text = (value: unknown) => (typeof value === "string" ? value : "");
const size = (value: unknown) =>
  typeof value === "number" && value >= 0 ? value : undefined;

function readProgress(value: unknown) {
  if (!record(value) || !Array.isArray(value.steps)) return undefined;
  const steps = value.steps.filter(
    (step: unknown): step is Step =>
      record(step) &&
      typeof step.id === "string" &&
      // Accept future step names, using the manager's grammar for display.
      /^[a-z][a-z0-9-]{0,39}$/.test(step.id) &&
      typeof step.status === "string",
  );
  return {
    steps,
    from: text(value.fromVersion),
    to: text(value.toVersion),
    observedAt: time(value.observedAt),
  };
}

function duration(start: number, end: number): string {
  const seconds = Math.floor((end - start) / 1000);
  if (!(seconds >= 0)) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}:${pad(seconds % 60)}`
    : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(seconds % 60)}`;
}

/**
 * Shows one application or TeX operation. The same nodes are kept while the
 * operation ID stays the same, so focus, the open details and the log position
 * survive polling and page refreshes.
 */
export function createOperationProgress(
  kind: Kind,
  {
    adminMessage,
    bytes,
    err,
  }: Pick<AdminView, "adminMessage" | "bytes" | "err">,
) {
  let view: ReturnType<typeof createCard> | undefined;

  function element<Tag extends keyof HTMLElementTagNameMap>(
    tag: Tag,
    className = "",
    label = "",
  ): HTMLElementTagNameMap[Tag] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (label) node.textContent = label;
    return node;
  }
  // Unchanged text is left alone so that it is not announced again.
  function setText(node: HTMLElement, value: string) {
    if (
      node.textContent !== value &&
      !document.getSelection()?.containsNode(node, true)
    )
      node.textContent = value;
  }
  function setOptional(node: HTMLElement, value: string) {
    setText(node, value);
    node.hidden = !value;
  }

  function createCard(id: string) {
    const card = element("article", "operation-progress");
    card.dataset.operationId = id;
    // The only live region: it changes with the state and the step, not the time.
    const heading = element("div", "lead-state");
    heading.setAttribute("role", "status");
    const status = element("strong");
    const current = element("h2");
    const headline = element("div");
    headline.append(status, current);
    heading.append(headline);
    const versions = element("p");
    const elapsed = element("p");
    const continues = element(
      "p",
      "muted continues",
      adminMessage("progressContinues"),
    );
    const list = element("ol");
    list.setAttribute("aria-label", adminMessage("progressSteps"));
    const failure = element("div", "notice warning");
    const details = element("details");
    const identifier = element("p", "muted mono");
    const error = element("p", "operation-error");
    const copy = element("button", "secondary", adminMessage("copyAllFields"));
    copy.type = "button";
    const log = element("pre", "update-log");
    log.tabIndex = 0;
    log.setAttribute("role", "region");
    log.setAttribute("aria-label", adminMessage("detailedLog"));
    details.append(
      element("summary", "", adminMessage("detailedLog")),
      identifier,
      error,
      copy,
      log,
    );
    const meta = element("div", "small muted opline");
    meta.append(elapsed);
    card.append(heading, versions, continues, failure, list, meta, details);
    const created = {
      id,
      card,
      heading,
      details,
      identifier,
      status,
      current,
      versions,
      elapsed,
      continues,
      list,
      failure,
      error,
      log,
      scrollTop: 0,
      stepIds: "",
      rows: [] as Array<
        Record<
          "item" | "icon" | "label" | "state" | "time" | "size",
          HTMLElement
        >
      >,
    };
    log.addEventListener("scroll", () => {
      created.scrollTop = log.scrollTop;
    });
    copy.addEventListener("click", () => {
      const lines = [status, identifier, error, log].map(
        (node) => node.textContent,
      );
      void Promise.resolve()
        .then(() =>
          navigator.clipboard.writeText(lines.filter(Boolean).join("\n\n")),
        )
        .catch(() => {
          err.textContent = adminMessage("copyFailedSelectTheTextIn");
        });
    });
    return created;
  }

  function restore(target: Element | null, id: string | null | undefined) {
    if (!view || !target || view.id !== id) return;
    if (target.firstElementChild === view.card) return;
    target.replaceChildren(view.card);
    view.log.scrollTop = view.scrollTop;
  }

  function stepLabel(id: string, rollback: boolean) {
    if (kind === "application" && rollback && id === "switch")
      return adminMessage("stepSwitchBack");
    const key = Object.hasOwn(stepLabels[kind], id)
      ? stepLabels[kind][id]
      : undefined;
    return key ? adminMessage(key) : adminMessage("stepOther", { step: id });
  }

  function stepDetails(step: Step, observedAt: number) {
    const state = Object.hasOwn(stepStates, step.status)
      ? stepStates[step.status]
      : undefined;
    const end = step.status === "running" ? observedAt : time(step.finishedAt);
    const received = size(step.receivedBytes);
    const total = size(step.totalBytes);
    const transferred =
      received === undefined
        ? ""
        : total
          ? `${bytes(received)} / ${bytes(total)} (${new Intl.NumberFormat(
              document.documentElement.lang,
              { style: "percent" },
            ).format(Math.min(received / total, 1))})`
          : bytes(received);
    return {
      state: adminMessage(state ?? "unknown"),
      time: duration(time(step.startedAt), end),
      size: transferred,
    };
  }

  // The first step that did not end well, or the last one known to be reached.
  function stoppedStep(steps: readonly Step[]) {
    return (
      steps.find((step) => step.status === "failed") ??
      steps.find(
        (step) =>
          ["interrupted", "unconfirmed"].includes(step.status) &&
          text(step.startedAt),
      ) ??
      steps.findLast((step) => step.status === "succeeded")
    );
  }

  function failureLines(
    operation: ProgressOperation,
    steps: readonly Step[],
    stopped: Step | undefined,
    { current, rollback }: ProgressContext,
  ) {
    const reached = (id: string) =>
      steps.some(
        (step) =>
          step.id === id &&
          !["planned", "not-run", "skipped"].includes(step.status),
      );
    const restored = steps.some(
      (step) => step.id === "restore" && step.status === "succeeded",
    );
    const unchanged =
      stopped?.status === "failed" &&
      !["switch", "health", "finalize", "restore"].some(reached);
    const cause =
      stopped?.status === "failed" && Object.hasOwn(causes, stopped.id)
        ? causes[stopped.id]
        : stopped?.status === "interrupted"
          ? "progressCauseInterrupted"
          : undefined;
    return [
      cause && adminMessage(cause),
      current && `${current.label}: ${current.version}`,
      adminMessage(
        restored
          ? "progressRestored"
          : unchanged
            ? "progressUnchanged"
            : "progressCheckRequired",
      ),
      rollback &&
        !restored &&
        !unchanged &&
        operation.status !== "succeeded" &&
        operation.type !== "rollback" &&
        adminMessage("progressRollbackAvailable", { action: rollback }),
    ].filter((line) => typeof line === "string" && line !== "") as string[];
  }

  function renderSteps(
    card: NonNullable<typeof view>,
    steps: readonly Step[],
    rollback: boolean,
    observedAt: number,
  ) {
    const ids = JSON.stringify(steps.map((step) => step.id));
    if (card.stepIds !== ids) {
      card.stepIds = ids;
      card.rows = steps.map((step) => {
        const item = element("li");
        const icon = element("span", "step-icon");
        icon.setAttribute("aria-hidden", "true");
        const label = element(
          "span",
          "step-label",
          stepLabel(step.id, rollback),
        );
        const state = element("span", "step-state muted");
        // Separate columns keep states, times and sizes aligned between steps.
        const time = element("span", "step-time muted");
        const size = element("span", "step-size muted");
        item.append(icon, label, state, time, size);
        return { item, icon, label, state, time, size };
      });
      card.list.replaceChildren(...card.rows.map((row) => row.item));
    }
    card.list.hidden = steps.length === 0;
    for (const [index, step] of steps.entries()) {
      const row = card.rows[index];
      if (!row) continue;
      row.item.dataset.step = step.id;
      row.item.dataset.status = step.status;
      if (step.status === "running")
        row.item.setAttribute("aria-current", "step");
      else row.item.removeAttribute("aria-current");
      row.icon.dataset.icon = statusIcon(step.status);
      const details = stepDetails(step, observedAt);
      setText(row.state, details.state);
      setText(row.time, details.time);
      setText(row.size, details.size);
      const total = size(step.totalBytes),
        received = size(step.receivedBytes);
      let meter = row.item.querySelector("progress");
      if (
        total &&
        received !== undefined &&
        step.status === "running" &&
        ["download", "pull"].includes(step.id)
      ) {
        if (!meter) {
          meter = element("progress");
          meter.setAttribute("aria-label", row.label.textContent);
          row.item.append(meter);
        }
        meter.max = total;
        meter.value = received;
      } else meter?.remove();
    }
  }

  function render(operation: ProgressOperation, context: ProgressContext) {
    const { target, pending, complete, reconnecting = false } = context;
    if (view?.id !== operation.id) {
      if (
        view &&
        (view.card.contains(document.activeElement) ||
          document.getSelection()?.containsNode(view.card, true))
      )
        return false;
      view = createCard(operation.id);
    }
    const card = view;
    restore(target, operation.id);
    const selection = document.getSelection();
    if (
      selection &&
      !selection.isCollapsed &&
      selection.containsNode(card.card, true)
    )
      return false;
    if (reconnecting) {
      // Keep the last confirmed progress as it is.
      card.heading.dataset.icon = "warning";
      card.status.hidden = false;
      card.continues.hidden = true;
      setText(card.status, adminMessage("reconnectingToAdminApi"));
      return;
    }
    card.heading.dataset.icon = pending
      ? "processing"
      : complete
        ? "success"
        : operation.status === "failed"
          ? "failure"
          : "warning";
    const progress = readProgress(operation.progress);
    const steps = progress?.steps ?? [];
    const rollback = operation.type === "rollback";
    const interrupted =
      operation.status === "failed" &&
      steps.some((step) => step.status === "interrupted");
    setText(
      card.status,
      interrupted && kind === "tex"
        ? adminMessage("progressInterrupted")
        : context.status,
    );
    // A running operation can fail without reporting any steps. Reveal its
    // error once, then respect a reader who closes the log during refresh.
    if (operation.status === "failed" && card.card.dataset.status !== "failed")
      card.details.open = true;
    card.card.dataset.status = pending ? "running" : operation.status;

    const running = pending
      ? steps.findLast((step) => step.status === "running")
      : undefined;
    const stopped = pending || complete ? undefined : stoppedStep(steps);
    // The application may have finished while its updater is still switching.
    // Only the ordinary running state is repeated by the step heading.
    card.status.hidden =
      (Boolean(running) && operation.status === "running") ||
      stopped?.status === "failed";
    setOptional(
      card.current,
      running?.id === "health"
        ? adminMessage("progressCheckingOperation")
        : running
          ? adminMessage("progressRunningStep", {
              step: stepLabel(running.id, rollback),
            })
          : stopped
            ? adminMessage(
                stopped.status === "failed"
                  ? "progressFailedStep"
                  : "progressLastStep",
                { step: stepLabel(stopped.id, rollback) },
              )
            : "",
    );
    const versions = [progress?.from, progress?.to]
      .filter(Boolean)
      .map((version) => (kind === "application" ? `v${version}` : version))
      .join(" → ");
    setOptional(
      card.versions,
      versions && `${adminMessage("version")}: ${versions}`,
    );
    const observedAt = progress?.observedAt || Date.now();
    const total = duration(
      time(operation.startedAt),
      operation.finishedAt
        ? time(operation.finishedAt)
        : operation.status === "running"
          ? observedAt
          : Number.NaN,
    );
    setOptional(
      card.elapsed,
      total && `${adminMessage("progressElapsed")}: ${total}`,
    );
    card.continues.hidden = !pending || operation.status === "unconfirmed";
    renderSteps(card, steps, rollback, observedAt);

    const lines =
      pending || complete
        ? []
        : failureLines(operation, steps, stopped, context);
    const guidance = lines.join("\n");
    if (card.failure.dataset.lines !== guidance) {
      card.failure.dataset.lines = guidance;
      card.failure.replaceChildren(
        ...lines.map((line) => element("p", "", line)),
      );
    }
    card.failure.hidden = lines.length === 0;

    setText(card.identifier, `${adminMessage("operationId")} ${operation.id}`);
    setOptional(card.error, operation.error ?? "");
    const log = operation.log || adminMessage("noLogEntriesYet");
    if (card.log.textContent !== log) {
      const left = card.log.scrollLeft;
      const { scrollTop, scrollHeight, clientHeight } = card.log;
      const following =
        scrollTop > 0 && scrollHeight - scrollTop - clientHeight < 8;
      const previous = card.log.textContent;
      if (previous && log.startsWith(previous))
        card.log.append(log.slice(previous.length));
      else card.log.textContent = log;
      card.log.scrollLeft = left;
      card.log.scrollTop = following ? card.log.scrollHeight : scrollTop;
      card.scrollTop = card.log.scrollTop;
    }
  }

  return { render };
}
