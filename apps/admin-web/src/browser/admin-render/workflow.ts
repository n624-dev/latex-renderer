import {
  canSaveAllPdfs,
  keyOptions,
  keyResults,
  confirmStop,
  downloadPdfs,
} from "../app/batch-actions.js";

import { jobFailure } from "../job-failure.js";
import { appMessage } from "../app/messages.js";
import { csrfToken, renewCsrfToken } from "../app/api.js";
import type { Identity } from "../session-recovery.js";
import {
  startRefresh,
  type RefreshEvent,
  type RefreshSource,
} from "@latex-renderer/client-core/browser-refresh";
import { createStatusInterval } from "@latex-renderer/client-core/status-interval";

import {
  showReference,
  afterSignIn,
  registerAdminSession,
  requireElement,
  shortId,
  connectionNotice,
  busyField,
} from "../admin/view.js";
import { statusBadge } from "../status.js";
import { formatEngine } from "../format.js";
import type {
  JobRetryResponse,
  RenderEngine,
  RenderOutput,
} from "@latex-renderer/contracts";
import { storageDiagnosticsPreference } from "@latex-renderer/contracts/storage-diagnostics";
import {
  type AdminRenderMessage,
  adminJobStatusMessages,
} from "../../assets/admin-render-messages.js";
import {
  type AdminRenderTarget,
  cancelRenderJob,
  createAdminSourceRef,
  createAdminSourceRenderTicket,
  createAdminSourceTicket,
  fetchAdminRenderTargets,
  fetchRenderArtifact,
  renderJobResponse,
  readAdminRenderTargets,
} from "./api.js";
import {
  type RenewableAdminJobTicket,
  withAdminJobTicket,
} from "./job-ticket.js";

import { runBoundedBatch } from "../render/batch.js";
import { sha256Hex } from "../render/bytes.js";
import {
  RenderDiagnostic,
  type RenderDiagnosticCode,
} from "../render/diagnostics.js";
import {
  type BrowserJobArtifact,
  type BrowserJobStatus,
  JOB_ID_PATTERN,
  TERMINAL_JOB_STATUSES,
  finishedPdf,
  parseJobStatus,
  resourceWaitLabel,
} from "../render/job-status.js";
import { type RenderFetch, responseJson } from "../render/responses.js";
import { uploadSourceZip } from "../render/source-ticket.js";
import type { UploadMessages } from "../upload-messages.js";

export type RenderInput = {
  choice?: HTMLLabelElement;
  label: string;
  entrypoint: string;
  bytes: Uint8Array<ArrayBuffer>;
  selected: boolean;
};
export type AdminRenderText = (
  key: AdminRenderMessage,
  values?: Readonly<Record<string, string | number>>,
) => string;

const localTaskStates: Readonly<Record<string, AdminRenderMessage>> = {
  waiting: "renderStateWaiting",
  preparing: "renderStatePreparing",
  "failed-local": "renderStateFailedLocal",
  "canceled-local": "canceled",
  canceling: "renderStateCanceling",
};

const renderDiagnosticMessages: Readonly<
  Record<RenderDiagnosticCode, AdminRenderMessage>
> = {
  INVALID_RESPONSE: "theServerReturnedAnInvalidResponse",
  UNEXPECTED_ENDPOINT: "unexpectedServerEndpoint",
  ARTIFACT_MISMATCH: "downloadedFileDoesNotMatch",
  SESSION_UNCONFIRMED: "sessionNotConfirmedAfterSignIn",
};

export function installRenderWorkflow(
  me: Identity,
  message: AdminRenderText,
  upload: UploadMessages,
  request: RenderFetch,
  update: () => void,
) {
  const jobStatusLabel = (status: string): string => {
    const key =
      localTaskStates[status] ??
      (Object.hasOwn(adminJobStatusMessages, status)
        ? adminJobStatusMessages[status as keyof typeof adminJobStatusMessages]
        : undefined);
    return key === undefined ? status : message(key);
  };
  const errorText = (caught: unknown): string => {
    if (caught instanceof RenderDiagnostic)
      return message(renderDiagnosticMessages[caught.code]);
    const value = caught as { code?: unknown; status?: unknown } | null;
    if (value?.code === "HTTP_ERROR" && typeof value.status === "number")
      return message("theServerReturnedHttpStatus", { status: value.status });
    return upload.error(caught);
  };
  const main = requireElement<HTMLElement>(document, "main"),
    form = requireElement<HTMLFormElement>(main, "#app-render-form"),
    input = requireElement<HTMLInputElement>(main, "#app-files"),
    directory = requireElement<HTMLInputElement>(main, "#app-directory"),
    error = requireElement<HTMLElement>(main, "#app-error"),
    engineSelect = requireElement<HTMLSelectElement>(
      form,
      "#app-render-engine",
    ),
    svgOutput = requireElement<HTMLInputElement>(form, "#app-render-svg");
  // Keep the controls detached until the write-protected targets read succeeds.
  const panel = document.createElement("div"),
    output = document.createElement("div");
  panel.className = "stack";
  panel.innerHTML = keyOptions(message);
  output.innerHTML = keyResults(message);
  const target = requireElement<HTMLSelectElement>(panel, "#render-target"),
    ownerStatus = requireElement<HTMLElement>(panel, "#result-owner"),
    references = requireElement<HTMLElement>(panel, "#reference-options"),
    createRef = requireElement<HTMLButtonElement>(panel, "#create-source-ref"),
    sourceRefOutput = requireElement<HTMLElement>(panel, "#source-ref-output"),
    noKey = requireElement<HTMLElement>(panel, "#no-key"),
    status = requireElement<HTMLElement>(output, "#render-status"),
    batchSection = requireElement<HTMLElement>(output, "#render-batch"),
    rows = requireElement<HTMLElement>(output, "#render-items"),
    batchSummary = requireElement<HTMLElement>(output, "#render-batch-summary"),
    downloadSuccessful = requireElement<HTMLButtonElement>(
      output,
      "#download-successful-render",
    ),
    retryFailed = requireElement<HTMLButtonElement>(
      output,
      "#retry-failed-render",
    ),
    cancelAll = requireElement<HTMLButtonElement>(output, "#cancel-all-render"),
    warning = requireElement<HTMLElement>(output, "#batch-warning"),
    resetButton = requireElement<HTMLButtonElement>(
      output,
      "[data-batch-reset]",
    );
  let keyWatch: ReturnType<typeof startRefresh> | undefined;
  type Prepared = {
    choice?: HTMLLabelElement;
    label: string;
    entrypoint: string;
    blob: Blob;
    size: number;
    bytes: Uint8Array<ArrayBuffer>;
    selected: boolean;
  };
  type Task = Prepared & {
    id: string;
    state: string;
    jobId?: string;
    jobTicket?: string;
    expiresAt?: string;
    renewal?: Promise<void>;
    retryKey?: string;
    replay?: () => void;
    job?: BrowserJobStatus;
    message?: string;
    canceled: boolean;
    sourceKey: string;
    sourceId?: string;
  };
  type RenderSettings = {
    engine: RenderEngine;
    outputs: RenderOutput[];
    fontIds: readonly string[] | undefined;
  };
  let prepared: Prepared[] = [],
    tasks: Task[] = [],
    converting = true,
    sharedArchive = false,
    generation = 0,
    targetsReady = false,
    running = false,
    issuingReference = false;
  const fetcher: RenderFetch = (input, init) => {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    headers.set("Accept-Language", document.documentElement.lang || "en");
    headers.set("Prefer", storageDiagnosticsPreference);
    return request(input, { ...init, headers });
  };
  const origin = globalThis.location.origin,
    sleep = (ms: number) =>
      new Promise((resolve) => globalThis.setTimeout(resolve, ms));
  const renderTargets = fetchAdminRenderTargets(fetcher, origin);
  const targetsByKey = new Map<string, AdminRenderTarget>();
  const ownKeys = new Set<string>();
  const blobs = new WeakMap<Uint8Array<ArrayBuffer>, Blob>();
  const hashes = new WeakMap<Blob, Promise<string>>();
  function digest(source: Prepared) {
    let hash = hashes.get(source.blob);
    if (!hash) {
      hash = sha256Hex(source.bytes);
      hashes.set(source.blob, hash);
    }
    return hash;
  }
  const active = () => panel.isConnected && !!target.value;
  const keyName = (item: AdminRenderTarget) =>
    `${message("name")}: ${item.apiKeyName}`;
  const accountName = (item: AdminRenderTarget) =>
    `${message("serviceAccount")}: ${item.serviceAccountName}`;
  function updateStart() {
    references.hidden = !target.value;
    update();
  }
  const setRunning = (value: boolean) => {
    running = value;
    if (value) monitorDenied = false;
    input.disabled = directory.disabled = resetButton.hidden = value;
    target.disabled = value || !targetsReady;
    updateStart();
  };
  target.onchange = updateStart;

  const withTicket = <T>(
    task: Task,
    operation: (ticket: string, jobId: string) => Promise<T>,
    poll?: RequestInit,
  ) => {
    const jobId = task.jobId;
    if (!jobId || !task.jobTicket) throw new Error(message("missingJobTicket"));
    return withAdminJobTicket(
      fetcher,
      origin,
      csrfToken,
      task as Task & RenewableAdminJobTicket,
      (ticket) => operation(ticket, jobId),
      renewCsrfToken,
      me,
      poll?.signal,
      poll !== undefined,
    );
  };
  const clearTickets = () => {
    for (const task of tasks)
      if (task.jobTicket !== undefined) task.jobTicket = "";
  };
  resetButton.onclick = () => {
    if (running) return;
    generation++;
    clearTickets();
    tasks = [];
    rows.replaceChildren();
    batchSummary.replaceChildren();
    retryFailed.textContent = message("retryFailedJobsOnly");
    downloadSuccessful.before(retryFailed);
    batchSection.hidden = true;
    status.classList.remove("sr");
    status.textContent = "";
    form.hidden = false;
    target.value = "";
    converting = true;
    requireElement<HTMLButtonElement>(form, "#app-reselect").click();
  };
  const retryable = (caught: unknown) => {
    const value = caught as { code?: unknown; status?: unknown };
    return (
      value.code === "QUEUE_FULL" ||
      value.code === "ACCOUNT_QUEUE_LIMIT" ||
      value.code === "USER_QUEUE_LIMIT" ||
      (typeof value.status === "number" && value.status >= 500)
    );
  };
  const ambiguous = (caught: unknown) => {
    const status = (caught as { status?: unknown } | null)?.status;
    return typeof status !== "number" || status === 408 || status >= 500;
  };
  const reserveFetch: RenderFetch = (url, init) =>
    fetcher(url, { ...init, signal: AbortSignal.timeout(30_000) });
  const bounded = async <T>(operation: () => Promise<T>): Promise<T> => {
    let last: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await operation();
      } catch (caught) {
        last = caught;
        if (!retryable(caught) || attempt === 3) throw caught;
        const { retryAfterMs = 0 } = caught as { retryAfterMs?: number };
        await sleep(Math.max(retryAfterMs, 300 * 2 ** attempt));
      }
    }
    throw last;
  };
  const taskFinished = (state: string) =>
    TERMINAL_JOB_STATUSES.has(state) ||
    state === "registered" ||
    state === "canceled-local";
  const failedJob = (task: Task) =>
    !!task.jobId && ["failed", "timeout", "rejected"].includes(task.state);
  const rendered = new WeakMap<
    Task,
    {
      state: string;
      job: Task["job"];
      message: Task["message"];
      source: Task["sourceId"];
      id: Task["jobId"];
      running: boolean;
    }
  >();
  let downloading = false;
  const renderRows = () => {
    for (const [index, task] of tasks.entries()) {
      const last = rendered.get(task);
      if (
        last &&
        last.state === task.state &&
        last.job === task.job &&
        last.message === task.message &&
        last.source === task.sourceId &&
        last.id === task.jobId &&
        last.running === running
      )
        continue;
      let deferred = false;
      const row = document.createElement("tr"),
        name = document.createElement("td"),
        state = document.createElement("td"),
        engine = document.createElement("td"),
        job = document.createElement("td"),
        actions = document.createElement("td");
      name.dataset.label = message("document");
      state.dataset.label = message("status");
      engine.dataset.label = message("dailyEngine");
      engine.className = "sub hide";
      job.dataset.label = message(converting ? "jobId2" : "sourceId");
      actions.dataset.label = message("actions");
      actions.className = "act";
      name.className = "main";
      job.className = "sub hide";
      name.textContent = task.label;
      engine.hidden = !converting;
      engine.textContent = task.job?.engine
        ? formatEngine(task.job.engine)
        : "—";
      let label =
        task.message ??
        (task.state === "registered"
          ? message("sourceRegistered")
          : jobStatusLabel(task.state));
      if (task.job?.stages && task.state !== "failed-local") {
        const { pdf, svg } = task.job.stages,
          partial =
            pdf.status === "succeeded" &&
            ["failed", "timeout", "canceled"].includes(svg.status);
        label =
          (partial ? `${message("partialSuccess")} ` : "") +
          `PDF: ${jobStatusLabel(pdf.status)}  SVG: ${jobStatusLabel(svg.status)}`;
      }
      if (task.job)
        label += resourceWaitLabel(
          task.job,
          message,
          document.documentElement.lang || "en",
        );
      const partial =
        task.job?.stages?.pdf.status === "succeeded" &&
        ["failed", "timeout", "canceled"].includes(task.job.stages.svg.status);
      const icon = partial
        ? "partial"
        : task.state === "failed-local"
          ? task.jobId || task.replay
            ? "unconfirmed"
            : "failed"
          : task.state === "registered"
            ? "active"
            : task.state === "waiting"
              ? "queued"
              : task.state === "canceled-local"
                ? "canceled"
                : task.state;
      state.innerHTML = statusBadge(icon, label);
      if (tasks.length > 1) {
        const checked = task.choice?.querySelector("input");
        if (checked && !rows.children[index]) {
          checked.disabled = true;
          checked.setAttribute("aria-label", task.label);
          name.prepend(checked);
        }
        if (task.jobId) {
          const link = document.createElement("a");
          link.href = `/admin/jobs/?job=${encodeURIComponent(task.jobId)}`;
          link.textContent = task.label;
          name.lastChild?.replaceWith(link);
        }
        if (
          task.job &&
          !partial &&
          ["failed", "timeout", "rejected"].includes(task.state)
        ) {
          const reason = document.createElement("p");
          reason.className = "small";
          reason.textContent = appMessage(
            jobFailure(task.job.errorCode, task.state),
          );
          state.append(reason);
          const fix = document.createElement("button");
          fix.type = "button";
          fix.dataset.primaryAction = "";
          fix.textContent = appMessage("chooseFixed");
          fix.disabled = running;
          fix.onclick = () => {
            if (!running) {
              resetButton.click();
              input.click();
            }
          };
          actions.append(fix);
        }
      }
      const id = task.jobId ?? task.sourceId;
      job.innerHTML = id ? shortId(id) : "—";
      if (task.sourceId) {
        const source = document.createElement("a");
        source.href = `/admin/sources/?source=${encodeURIComponent(task.sourceId)}`;
        source.textContent = message("dailyOpenSource");
        source.className = "button secondary";
        actions.append(source);
      }
      if (!taskFinished(task.state) && task.state !== "failed-local") {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "secondary";
        button.dataset.primaryAction = "";
        button.textContent = message("cancel");
        button.addEventListener("click", () => void cancelTask(task));
        actions.append(button);
      }
      if (task.job && task.jobTicket) {
        for (const [path, label] of [
          ["result.pdf", message("savePdf")],
          ["compile.log", message("compileLog")],
          ["errors.json", message("errorsAndWarnings")],
          ["svg/compile.log", message("svgCompileLog")],
          ["svg/errors.json", message("svgErrorsAndWarnings")],
        ] as const) {
          const artifact = task.job.artifacts.find(
            (item) => item.relativePath === path,
          );
          if (artifact) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "secondary";
            if (path === "result.pdf") button.dataset.primaryAction = "";
            button.textContent = label;
            button.addEventListener(
              "click",
              () => void download(task, artifact, path),
            );
            actions.append(button);
          }
        }
        const svgArtifacts = task.job.artifacts.filter(
          (artifact) =>
            artifact.type === "svg" || artifact.type === "svg_manifest",
        );
        if (svgArtifacts.length > 0) {
          const details = document.createElement("details"),
            summary = document.createElement("summary"),
            list = document.createElement("div");
          const objects = svgArtifacts.filter(({ type }) => type === "svg");
          summary.textContent = `SVG (${objects.length})`;
          list.className = "actions";
          for (const artifact of svgArtifacts) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "secondary";
            button.textContent =
              artifact.type === "svg_manifest"
                ? "manifest.json"
                : (artifact.relativePath.split("/").at(-1) ?? "SVG");
            button.addEventListener(
              "click",
              () => void download(task, artifact, artifact.relativePath),
            );
            list.append(button);
          }
          details.append(summary, list);
          actions.append(details);
        }
        const preview = task.job.previews[0];
        if (preview) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "secondary";
          button.textContent = message("preview");
          button.addEventListener(
            "click",
            () => void download(task, preview, "page-1.png"),
          );
          actions.append(button);
        }
      }
      if (task.replay) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "secondary";
        button.textContent = message("retryWithTheSameInput");
        button.disabled = running;
        button.onclick = () => {
          if (!running && task.replay) {
            button.disabled = true;
            task.replay();
          }
        };
        actions.append(button);
      }
      if (task.jobId) {
        if (task.state === "failed-local" && task.jobTicket) {
          const resume = document.createElement("button");
          resume.type = "button";
          resume.className = "secondary";
          resume.dataset.primaryAction = "";
          resume.textContent = message("resumeMonitoring");
          resume.disabled = running;
          resume.addEventListener("click", () => void resumeMonitoring(task));
          actions.append(resume);
        }
        if (task.state === "canceled") {
          const again = document.createElement("button");
          again.type = "button";
          again.textContent = message("runAgain");
          again.disabled = running;
          again.onclick = () => retryJobs([task]);
          actions.append(again);
        }
        if (tasks.length === 1) {
          const detail = document.createElement("a");
          detail.className = "button secondary";
          detail.href = `/admin/jobs/?job=${encodeURIComponent(task.jobId)}`;
          if (task.state !== "succeeded" && taskFinished(task.state))
            detail.dataset.primaryAction = "";
          detail.textContent = message("result");
          actions.append(detail);
        }
      }
      const group = document.createElement("div");
      group.className = "actions";
      const menu = document.createElement("details");
      menu.className = "menu";
      const trigger = document.createElement("summary");
      trigger.className = "btn quiet icon";
      trigger.dataset.icon = "more";
      trigger.setAttribute(
        "aria-label",
        message("actions") + ": " + task.label,
      );
      const options = document.createElement("div");
      for (const item of Array.from(actions.children)) {
        if (
          item.hasAttribute("data-primary-action") ||
          task.state === "registered" ||
          !task.jobId
        ) {
          group.append(item);
          continue;
        }
        if (!(item instanceof HTMLDetailsElement)) item.className = "item";
        options.append(item);
      }
      if (options.childElementCount) {
        menu.append(trigger, options);
        group.append(menu);
      }
      actions.append(group);
      const cells = [name, state, engine, job, actions];
      for (const cell of cells) cell.setAttribute("role", "cell");
      const existing = rows.children[index];
      if (existing instanceof HTMLTableRowElement) {
        for (const [i, cell] of cells.entries()) {
          const old = existing.cells[i];
          if (old && i === 0 && tasks.length > 1) {
            const box = old.querySelector("input");
            if (box) cell.prepend(box.cloneNode());
          }
          if (!old || old.isEqualNode(cell)) continue;
          if (busyField(old)) {
            deferred = true;
            if (old === existing.cells[4] && taskFinished(task.state))
              for (const button of old.querySelectorAll<HTMLButtonElement>(
                "button.secondary",
              ))
                if (button.textContent === message("cancel"))
                  button.disabled = true;
            continue;
          }
          old.replaceChildren(...cell.childNodes);
        }
      } else {
        row.setAttribute("role", "row");
        row.append(...cells);
        rows.append(row);
      }
      if (!deferred)
        rendered.set(task, {
          state: task.state,
          job: task.job,
          source: task.sourceId,
          message: task.message,
          id: task.jobId,
          running,
        });
    }
    const succeeded = tasks.filter(
        (task) => task.state === "succeeded" || task.state === "registered",
      ).length,
      completed = tasks.filter(
        (task) => taskFinished(task.state) || task.state === "failed-local",
      ).length,
      unknown = tasks.filter(
        (task) => task.state === "failed-local" && (task.jobId || task.replay),
      ).length,
      canceled = tasks.filter(
        (task) => task.state === "canceled" || task.state === "canceled-local",
      ).length,
      failed = completed - succeeded - unknown - canceled,
      active = tasks.length - completed;
    const totals = [
      [message("succeeded"), succeeded],
      [message("failed"), failed],
      [message("canceled"), canceled],
      [message("processing"), active],
      [message("resourceUnverified"), unknown],
    ] as const;
    for (const [i, [label, value]] of totals.entries()) {
      const field = batchSummary.children[i] ?? document.createElement("span");
      field.toggleAttribute("hidden", !value && i > 1);
      const text = label + " " + String(value);
      if (field.textContent !== text && !busyField(field))
        field.textContent = text;
      if (!field.isConnected) batchSummary.append(field);
    }
    cancelAll.hidden = !running || !active;
    warning.hidden = !running && !unknown;
    status.classList.toggle("sr", tasks.length > 1 && !unknown);
    const caution = message(
      tasks.some((task) => task.replay)
        ? "retryWithTheSameInput"
        : unknown
          ? "dailyUnconfirmed"
          : "dailyKeepOpen",
    );
    if (warning.textContent !== caution && !busyField(warning))
      warning.textContent = caution;
    const confirm = main.querySelector<HTMLDialogElement>(
      "#cancel-batch[open]",
    );
    if (confirm && confirm.dataset.remaining !== String(active)) {
      requireElement<HTMLButtonElement>(confirm, ".danger").disabled = true;
      requireElement<HTMLElement>(confirm, "[role=status]").textContent =
        message("dailyChanged");
    }
    downloadSuccessful.disabled =
      downloading ||
      !tasks.some((task) => task.jobTicket && finishedPdf(task.job));
    retryFailed.disabled = running || !tasks.some(failedJob);
    retryFailed.hidden = retryFailed.disabled;
    downloadSuccessful.hidden = downloadSuccessful.disabled;
    const all =
      !running &&
      tasks.every((task) => task.state === "succeeded" && task.jobTicket) &&
      canSaveAllPdfs(tasks);
    downloadSuccessful.classList.toggle("primary", all);
    const saveLabel = message(
      all ? "saveAllPdfs" : "downloadAllSuccessfulPdfs",
    );
    if (downloadSuccessful.textContent !== saveLabel)
      downloadSuccessful.textContent = saveLabel;
    if (tasks.length === 1 && !retryFailed.disabled) {
      retryFailed.textContent = message("runAgain");
      batchSection.insertBefore(retryFailed, resetButton);
    }
    const title = requireElement<HTMLElement>(
      batchSection,
      "#render-batch-title",
    );
    const progress =
      tasks.length > 1
        ? message("renderProgress", {
            completed: completed - unknown,
            total: tasks.length,
          })
        : message("message3Progress");
    title.hidden = tasks.length < 2;
    if (title.textContent !== progress && !busyField(title))
      title.textContent = progress;
  };
  let sharedUpload: AbortController | undefined;
  const cancelTask = async (task: Task) => {
    task.canceled = true;
    if (sharedUpload && tasks.every((item) => item.canceled))
      sharedUpload.abort();
    if (task.jobId && task.jobTicket) {
      task.message = message("requestingCancellation");
      renderRows();
      try {
        await withTicket(task, (ticket, jobId) =>
          cancelRenderJob(fetcher, origin, jobId, ticket),
        );
        if (!TERMINAL_JOB_STATUSES.has(task.state)) task.state = "canceling";
        monitor?.refresh();
      } catch (caught) {
        if (
          TERMINAL_JOB_STATUSES.has(task.state) ||
          (task.state !== "failed-local" &&
            (caught as { code?: unknown } | null)?.code ===
              "JOB_NOT_CANCELABLE")
        ) {
          // The Job ended before the request. Its monitoring shows the result.
          delete task.message;
          monitor?.refresh();
        } else {
          task.state = "failed-local";
          task.message = message("couldNotConfirmCancellation", {
            error: errorText(caught),
          });
        }
      }
    } else {
      task.state = "canceled-local";
      task.message = message("canceledBeforeStart");
    }
    renderRows();
  };
  const download = async (
    task: Task,
    artifact: BrowserJobArtifact,
    name: string,
  ) => {
    if (!task.jobTicket) return;
    try {
      const blob = await withTicket(task, (ticket) =>
          fetchRenderArtifact(fetcher, origin, ticket, artifact),
        ),
        url = URL.createObjectURL(blob),
        anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${task.label}-${name.split("/").at(-1) ?? "artifact"}`;
      anchor.rel = "noopener";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      globalThis.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (caught) {
      error.textContent = errorText(caught);
    }
  };
  const reserveSource = async (
    task: Task,
    apiKeyId: string,
    signal?: AbortSignal,
  ) => {
    const key = `source-${task.sourceKey}`,
      sha = await digest(task),
      ticket = await bounded(() => {
        signal?.throwIfAborted();
        return createAdminSourceTicket(
          reserveFetch,
          origin,
          apiKeyId,
          task.size,
          sha,
          key,
          csrfToken,
        );
      });
    if (ticket.uploadRequired) {
      signal?.throwIfAborted();
      // Other documents may still need the Source of a canceled one.
      if (!task.canceled) task.state = "uploading";
      renderRows();
      const send: RenderFetch = signal
        ? (url, init) => fetcher(url, { ...init, signal })
        : fetcher;
      await bounded(() => {
        signal?.throwIfAborted();
        return uploadSourceZip(send, ticket, task.blob);
      });
      if (ticket.uploadTicket) ticket.uploadTicket = "";
    }
    task.sourceId = ticket.sourceId;
    return ticket.sourceId;
  };
  const sourceReservations = new Set<Promise<void>>();
  const reserveBatchSource = async (task: Task, apiKeyId: string) => {
    while (sourceReservations.size >= 2) await Promise.race(sourceReservations);
    if (task.canceled) return;
    const reservation = reserveSource(task, apiKeyId);
    const settled = reservation.then(
      () => {},
      () => {},
    );
    sourceReservations.add(settled);
    try {
      return await reservation;
    } finally {
      sourceReservations.delete(settled);
    }
  };
  // All active jobs share the screen's conditional reader. Each source owns
  // its renewable ticket and resolves exactly one bounded batch slot.
  type JobSource = RefreshSource & { deny(): void };
  const sources: JobSource[] = [];
  let monitorDenied = false;
  let monitor: ReturnType<typeof startRefresh> | undefined;
  const waitingUntil = new Map<RefreshSource, number>();
  let recovery: ReturnType<typeof afterSignIn>;
  function connection(event: RefreshEvent, resume: () => void) {
    if (event.state === "forbidden") {
      panel.remove();
      target.replaceChildren();
      targetsByKey.clear();
      ownKeys.clear();
      targetsReady = false;
      update();
      monitorDenied = true;
      for (const source of [...sources]) source.deny();
    }
    connectionNotice(main, message, event);
    if (event.state === "signed-out")
      recovery = afterSignIn(resume, () =>
        connection(
          {
            ...event,
            state: "forbidden",
            status: 403,
          },
          resume,
        ),
      );
  }
  function watchJobs() {
    monitor = startRefresh({
      mode: "progress",
      sources,
      minimumDelay: () =>
        waitingUntil.size < sources.length
          ? 1200
          : Math.max(1200, Math.min(...waitingUntil.values()) - Date.now()),
      event: (event) => connection(event, watchJobs),
    });
  }
  const poll = (task: Task, current: number) =>
    new Promise<void>((resolve, reject) => {
      if (!task.jobId || !task.jobTicket || current !== generation) {
        resolve();
        return;
      }
      const id = task.jobId;
      if (monitorDenied) {
        reject(new Error(message("couldNotConfirmJobState")));
        return;
      }
      const interval = createStatusInterval();
      let failures = 0;
      function done(error?: unknown) {
        const index = sources.indexOf(source);
        if (index < 0) return;
        sources.splice(index, 1);
        waitingUntil.delete(source);
        if (!sources.length) {
          monitor?.stop();
          monitor = undefined;
          main.querySelector("[data-connection]")?.remove();
        }
        if (error)
          reject(error instanceof Error ? error : new Error(errorText(error)));
        else resolve();
      }
      function failed(error: unknown) {
        if (++failures >= 3) done(error);
      }
      function scheduleNext(job: BrowserJobStatus) {
        const delay = interval(job, 1200);
        if (delay > 1200 && !task.canceled)
          waitingUntil.set(source, Date.now() + delay);
        else waitingUntil.delete(source);
      }
      const source: JobSource = {
        deny: () => done(new Error(message("couldNotConfirmJobState"))),
        url: "/api/v1/jobs/" + encodeURIComponent(id),
        ready: () =>
          task.canceled || Date.now() >= (waitingUntil.get(source) ?? 0),
        failed,
        async read(_url, init) {
          const response = await withTicket(
            task,
            (ticket) => renderJobResponse(fetcher, origin, id, ticket, init),
            init,
          ).catch((error: unknown) => {
            const status = (error as { status?: unknown } | null)?.status;
            if (status === 401 || status === 403)
              return new Response(null, { status });
            throw error;
          });
          if (response.status === 401 || response.status === 403)
            return response;
          if (!response.ok && response.status !== 304) {
            const error = new Error(
              message("theServerReturnedHttpStatus", {
                status: response.status,
              }),
            );
            if (!init.signal?.aborted) failed(error);
          } else {
            if (response.status === 304) failures = 0;
            // Unchanged bodies and 304s bypass change().
            if (task.job && waitingUntil.has(source)) scheduleNext(task.job);
          }
          return response;
        },
        change(value) {
          if (current !== generation || task.jobId !== id) {
            done();
            return;
          }
          const job = parseJobStatus(value, id);
          failures = 0;
          task.state =
            task.canceled && !TERMINAL_JOB_STATUSES.has(job.status)
              ? "canceling"
              : job.status;
          task.job = job;
          delete task.message;
          renderRows();
          if (TERMINAL_JOB_STATUSES.has(job.status)) {
            done();
            return;
          }
          scheduleNext(job);
        },
      };
      sources.push(source);
      if (!monitor) watchJobs();
      else monitor.enqueue(source);
    });
  const resumeMonitoring = async (task: Task) => {
    if (running || main.dataset.readonly) return;
    setRunning(true);
    delete task.message;
    task.state = task.canceled ? "canceling" : "waiting";
    renderRows();
    try {
      if (task.canceled) await cancelTask(task);
      await poll(task, generation);
    } catch (caught) {
      task.state = "failed-local";
      task.message = errorText(caught);
    } finally {
      setRunning(false);
      renderRows();
      status.textContent = TERMINAL_JOB_STATUSES.has(task.state)
        ? message("jobFinalStateConfirmed")
        : message("couldNotConfirmJobState");
    }
  };
  const runTask = async (
    task: Task,
    apiKeyId: string,
    current: number,
    render: RenderSettings | undefined,
  ) => {
    // Cancellation can be changed by another event handler while awaiting a
    // reservation. Read through a function instead of narrowing it once.
    const isCanceled = () => task.canceled;
    const recoveringCancellation =
      isCanceled() &&
      task.sourceId !== undefined &&
      task.state === "failed-local";
    if (isCanceled() && !recoveringCancellation) return;
    try {
      delete task.message;
      task.state = "preparing";
      renderRows();
      const sourceId =
        task.sourceId ?? (await reserveBatchSource(task, apiKeyId));
      if (sourceId === undefined || (isCanceled() && !recoveringCancellation)) {
        renderRows();
        return;
      }
      if (render === undefined) {
        task.state = "registered";
        renderRows();
        return;
      }
      const ticket = await bounded(() =>
        createAdminSourceRenderTicket(
          reserveFetch,
          origin,
          apiKeyId,
          sourceId,
          task.entrypoint,
          `job-${task.id}`,
          csrfToken,
          render.outputs,
          render.engine === "lualatex" ? undefined : render.engine,
          render.fontIds,
        ),
      );
      task.jobId = ticket.jobId;
      task.jobTicket = ticket.jobTicket;
      task.expiresAt = ticket.expiresAt;
      if (isCanceled()) {
        await cancelTask(task);
        if (task.state !== "failed-local") await poll(task, current);
        return;
      }
      task.state = "queued";
      renderRows();
      await poll(task, current);
    } catch (caught) {
      // Without a Source no Job was submitted, so the cancellation stands.
      if (!isCanceled() || task.sourceId !== undefined) {
        task.state = "failed-local";
        task.message = errorText(caught);
        if (!task.jobId && ambiguous(caught))
          task.replay = () => replay([task], apiKeyId, current, render);
      }
      renderRows();
    }
  };
  const replay = (
    selected: Task[],
    apiKeyId: string,
    current: number,
    render: RenderSettings | undefined,
  ) => {
    if (running || current !== generation) return;
    for (const item of selected) {
      delete item.replay;
      if (item.canceled) continue;
      delete item.message;
      item.state = "waiting";
    }
    setRunning(true);
    status.textContent = message("processingBatch", {
      count: selected.length,
      limit: 3,
    });
    renderRows();
    void runBatch(selected, apiKeyId, current, render);
  };
  const runBatch = async (
    selected: Task[],
    apiKeyId: string,
    current: number,
    render: RenderSettings | undefined,
  ) => {
    try {
      if (sharedArchive && selected.length > 1) {
        const shared = selected[0] as Task;
        sharedUpload = new AbortController();
        try {
          const sourceId = await reserveSource(
            shared,
            apiKeyId,
            sharedUpload.signal,
          );
          for (const item of selected) item.sourceId = sourceId;
        } catch (caught) {
          for (const item of selected) {
            if (item.canceled) continue;
            item.state = "failed-local";
            item.message = errorText(caught);
            if (ambiguous(caught))
              item.replay = () => replay(selected, apiKeyId, current, render);
          }
          status.textContent = message(
            selected.every((item) => item.canceled)
              ? "allProcessingFinished"
              : "couldNotVerifyStatus",
          );
          renderRows();
          return;
        } finally {
          sharedUpload = undefined;
        }
      }
      await runBoundedBatch(selected, 3, async (task) => {
        await runTask(task, apiKeyId, current, render);
      });
      status.textContent =
        current === generation &&
        tasks.every((task) => taskFinished(task.state))
          ? tasks.every((task) => task.state === "registered")
            ? message("sourceRegistered")
            : message("allProcessingFinished")
          : message(
              tasks.some((task) => task.replay)
                ? "couldNotVerifyStatus"
                : "someResultsUnconfirmed",
            );
    } finally {
      setRunning(false);
      renderRows();
    }
  };
  type ReferenceRequest = { key: string; sourceId?: string };
  const referenceRequests = new WeakMap<Blob, Map<string, ReferenceRequest>>();
  createRef.addEventListener("click", () => {
    const apiKeyId = target.value;
    if (
      main.dataset.readonly ||
      !targetsByKey.has(apiKeyId) ||
      createRef.disabled ||
      apiKeyId === ""
    )
      return;
    const issued = prepared,
      source = issued.find((item) => item.selected);
    if (source === undefined) return;
    issuingReference = true;
    updateStart();
    sourceRefOutput.textContent = message("preparingSource");
    error.textContent = "";
    const requests =
      referenceRequests.get(source.blob) ?? new Map<string, ReferenceRequest>();
    referenceRequests.set(source.blob, requests);
    const request: ReferenceRequest = requests.get(apiKeyId) ?? {
      key: `remote-mcp-source-${globalThis.crypto.randomUUID()}`,
    };
    requests.set(apiKeyId, request);
    void (async () => {
      try {
        if (!request.sourceId) {
          const ticket = await createAdminSourceTicket(
            reserveFetch,
            origin,
            apiKeyId,
            source.size,
            await digest(source),
            request.key,
            csrfToken,
          );
          if (ticket.uploadRequired)
            await uploadSourceZip(fetcher, ticket, source.blob);
          request.sourceId = ticket.sourceId;
        }
        // Another selection has replaced this one.
        if (prepared !== issued || target.value !== apiKeyId) return;
        const reference = await createAdminSourceRef(
          fetcher,
          origin,
          apiKeyId,
          request.sourceId,
          csrfToken,
        );
        requests.delete(apiKeyId);
        if (prepared !== issued || target.value !== apiKeyId) return;
        sourceRefOutput.textContent = "";
        showReference(
          reference,
          {
            title: message("inputReferenceForAiIntegration"),
            copy: message("copyCredential"),
            close: message("close"),
            failed: message("copyFailedSelectTheTextIn"),
          },
          createRef,
        );
      } catch (caught) {
        const code = (caught as { code?: unknown } | null)?.code;
        if (
          (!request.sourceId && !ambiguous(caught)) ||
          code === "SOURCE_NOT_READY" ||
          code === "SOURCE_NOT_FOUND"
        )
          requests.delete(apiKeyId);
        if (prepared !== issued || target.value !== apiKeyId) return;
        sourceRefOutput.textContent = "";
        error.textContent = errorText(caught);
      } finally {
        issuingReference = false;
        updateStart();
      }
    })();
  });
  function submit(fontIds?: readonly string[], shouldRender = true) {
    const apiKeyId = target.value;
    if (
      running ||
      !targetsReady ||
      apiKeyId === "" ||
      !targetsByKey.has(apiKeyId)
    )
      return;
    converting = shouldRender;
    const chosen =
      !shouldRender && sharedArchive
        ? prepared.slice(0, 1)
        : prepared.filter((item) => item.selected);
    if (chosen.length === 0) return;
    const render: RenderSettings | undefined = shouldRender
      ? {
          engine: engineSelect.value as RenderEngine,
          fontIds,
          outputs:
            svgOutput.checked && !svgOutput.disabled ? ["pdf", "svg"] : ["pdf"],
        }
      : undefined;
    const current = ++generation;
    tasks = chosen.map((item, index) => ({
      ...item,
      id: `${current}-${index}-${globalThis.crypto.randomUUID()}`,
      state: "waiting",
      canceled: false,
      sourceKey: `${current}-${index}-${globalThis.crypto.randomUUID()}`,
    }));
    setRunning(true);
    batchSection.classList.toggle("multi", tasks.length > 1);
    form.hidden = true;
    requireElement<HTMLElement>(main, "#app-render-results").hidden = true;
    requireElement<HTMLElement>(batchSection, ".sec-head").hidden =
      tasks.length < 2;
    batchSection.tabIndex = -1;
    batchSection.hidden = false;
    batchSection.focus();
    requireElement<HTMLElement>(main, "#batch-engine").hidden = !shouldRender;
    requireElement<HTMLElement>(main, "#batch-id").textContent = message(
      shouldRender ? "jobId2" : "sourceId",
    );
    error.textContent = "";
    status.textContent =
      tasks.length === 1
        ? message("processing")
        : message("processingBatch", {
            count: tasks.length,
            limit: 3,
          });
    renderRows();
    updateStart();
    void runBatch(tasks, apiKeyId, current, render);
  }
  cancelAll.addEventListener("click", () => {
    const remaining = tasks.filter(
      (task) => !taskFinished(task.state) && task.state !== "failed-local",
    );
    confirmStop(main, cancelAll, message, remaining.length, () => {
      for (const task of remaining)
        if (!taskFinished(task.state) && task.state !== "failed-local")
          void cancelTask(task);
    });
  });
  downloadSuccessful.addEventListener("click", () => {
    downloading = downloadSuccessful.disabled = true;
    error.textContent = "";
    void (async () => {
      try {
        await downloadPdfs(tasks, (task, artifact) =>
          withTicket(task, (ticket) =>
            fetchRenderArtifact(fetcher, origin, ticket, artifact),
          ),
        );
      } catch (caught) {
        error.textContent = errorText(caught);
      } finally {
        downloading = false;
        renderRows();
      }
    })();
  });
  function retryJobs(selected: Task[]) {
    if (running || main.dataset.readonly) return;
    setRunning(true);
    retryFailed.disabled = true;
    error.textContent = "";
    void (async () => {
      const created: Task[] = [];
      try {
        for (const task of selected) {
          if (!task.jobId) continue;
          const response = await fetcher(
            `${origin}/admin/api/v1/jobs/${encodeURIComponent(task.jobId)}/retry`,
            {
              method: "POST",
              credentials: "same-origin",
              cache: "no-store",
              headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
                "X-CSRF-Token": csrfToken,
                "Idempotency-Key": (task.retryKey ??=
                  globalThis.crypto.randomUUID()),
              },
              body: "{}",
            },
          );
          const value = (await responseJson(
            response,
          )) as Partial<JobRetryResponse>;
          if (
            typeof value.id !== "string" ||
            !JOB_ID_PATTERN.test(value.id) ||
            value.retryOfJobId !== task.jobId
          )
            throw new RenderDiagnostic(
              "INVALID_RESPONSE",
              "Invalid retry job response",
            );
          task.jobId = value.id;
          task.state = "queued";
          task.canceled = false;
          delete task.job;
          delete task.retryKey;
          task.expiresAt = new Date(0).toISOString();
          task.message = message("retryJobCreated", { id: value.id });
          created.push(task);
        }
        status.textContent = message("retryJobsCreated", {
          count: created.length,
        });
        renderRows();
      } catch (caught) {
        error.textContent = errorText(caught);
        renderRows();
      } finally {
        // Even when a later reservation fails, monitor Jobs already created.
        await runBoundedBatch(created, 3, async (task) => {
          try {
            await poll(task, generation);
          } catch (caught) {
            task.state = "failed-local";
            task.message = errorText(caught);
          }
        });
        setRunning(false);
        renderRows();
      }
    })();
  }
  retryFailed.addEventListener("click", () =>
    retryJobs(tasks.filter(failedJob)),
  );
  rows.addEventListener("focusout", () => setTimeout(renderRows, 0));
  rows.addEventListener(
    "toggle",
    (e) => {
      if (e.target instanceof HTMLDetailsElement && !e.target.open)
        setTimeout(renderRows, 0);
    },
    true,
  );
  globalThis.addEventListener("pagehide", (event) => {
    // A cached document is suspended, not discarded. Its readers pause on
    // visibilitychange and still own the promises awaited by the batch.
    if (event.persisted) return;
    recovery?.stop();
    keyWatch?.stop();
    monitor?.stop();
    generation += 1;
    clearTickets();
    input.value = "";
    directory.value = "";
  });
  globalThis.addEventListener("renderer:session-restored", () => {
    keyWatch?.refresh();
    monitor?.refresh();
  });
  const populate = ({ items }: Awaited<typeof renderTargets>) => {
    if (targetsReady || running) return;
    if (!panel.isConnected) {
      requireElement<HTMLElement>(form, "#app-render-options .stack").prepend(
        panel,
      );
      form.after(output);
    }
    target.replaceChildren(new Option(message("dailySelf"), ""));
    for (const item of items) {
      targetsByKey.set(item.apiKeyId, item);
      if (item.userId === me.userId) ownKeys.add(item.apiKeyId);
      const option = new Option(
        message("renderKeyOption", {
          key: item.apiKeyName,
          owner: item.userLabel,
          account: item.serviceAccountName,
        }),
        item.apiKeyId,
      );
      option.title = `${keyName(item)} — ${message("owner")}: ${item.userLabel} — ${accountName(item)}`;
      option.setAttribute("aria-label", option.title);
      target.append(option);
    }
    target.value = "";
    targetsReady = items.length > 0;
    noKey.hidden = targetsReady;
    target.disabled = !targetsReady;
    updateStart();
    if (targetsReady) {
      keyWatch?.stop();
      main.querySelector("[data-connection]")?.remove();
    }
  };
  registerAdminSession(me, renewCsrfToken);
  let targetsFailed = false;
  const watchKeys = () => {
    keyWatch = startRefresh({
      mode: "overview",
      ...(targetsFailed
        ? { initialFailure: null }
        : { initialSuccess: Date.now() }),
      onFocus: true,
      sources: [
        {
          url: "/admin/api/v1/jobs/render-targets",
          change(value) {
            const result = readAdminRenderTargets(value);

            populate(result);
            if (targetsFailed) {
              targetsFailed = false;
              error.textContent = "";
            }
          },
        },
      ],
      event(e) {
        connection(e, () => {
          watchKeys();
          keyWatch?.refresh();
          updateStart();
        });
      },
    });
  };
  void renderTargets
    .then((result) => {
      populate(result);
      if (!result.items.length) watchKeys();
    })
    .catch((caught: unknown) => {
      if ((caught as { status?: unknown } | null)?.status === 403) return;
      error.textContent = errorText(caught);
      targetsFailed = true;
      watchKeys();
    });
  return {
    active,
    submit,
    register() {
      submit(undefined, false);
    },
    setBusy(busy: boolean) {
      target.disabled = running || busy || !targetsReady;
      const chosen = prepared.filter((item) => item.selected).length;
      createRef.disabled =
        busy ||
        running ||
        issuingReference ||
        !target.value ||
        !!main.dataset.readonly ||
        !chosen ||
        (!sharedArchive && chosen !== 1);
    },
    get running() {
      return running;
    },
    get valid() {
      return targetsReady && !!target.value;
    },
    describeOwner(summary: Element) {
      if (!active()) {
        if (!panel.contains(ownerStatus)) {
          ownerStatus.replaceChildren();
          ownerStatus.removeAttribute("aria-label");
          references.before(ownerStatus);
        }
        return false;
      }
      // The selector and the collapsed options share one live description.
      if (!summary.contains(ownerStatus)) {
        const label = document.createElement("dt");
        label.textContent = message("resultOwner");
        ownerStatus.setAttribute("aria-label", message("resultOwner"));
        const value = document.createElement("dd");
        value.append(ownerStatus);
        summary.replaceChildren(label, value);
      }
      const selected = targetsByKey.get(target.value);
      const description = selected?.userLabel ?? message("chooseRenderKey");
      if (ownerStatus.textContent !== description)
        ownerStatus.textContent = description;
      return true;
    },
    get foreign() {
      return !!target.value && !ownKeys.has(target.value);
    },
    sync(inputs: RenderInput[]) {
      sharedArchive =
        inputs.length > 0 &&
        inputs.every((item) => item.bytes === inputs[0]?.bytes);
      prepared = inputs.map((item) => {
        const { bytes } = item;
        return {
          ...item,
          size: bytes.byteLength,
          get blob() {
            let blob = blobs.get(bytes);
            if (!blob) {
              blob = new Blob([bytes], { type: "application/zip" });
              blobs.set(bytes, blob);
            }
            return blob;
          },
        };
      });
      sourceRefOutput.textContent = "";
      updateStart();
    },
  };
}
