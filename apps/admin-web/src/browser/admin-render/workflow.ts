import { browserFetch } from "../request-error.js";
import type { Identity } from "../session-recovery.js";
import {
  startRefresh,
  type RefreshEvent,
  type RefreshSource,
} from "@latex-renderer/client-core/browser-refresh";
import { createStatusInterval } from "@latex-renderer/client-core/status-interval";
import { openDialog } from "../dialogs.js";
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
import { escape } from "../html.js";
import { formatBytes, formatEngine } from "../format.js";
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
  fetchRenderCapabilities,
  populateRenderEngines,
} from "../render/capabilities.js";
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
import {
  omittedFileList,
  packSourceFiles,
  sourceFileList,
} from "../render/source-files.js";
import {
  isSupportedSourceFile,
  pickedSourceFiles,
  droppedSourceFiles,
  type SourceSelection,
} from "../render/source-selection.js";
import { uploadSourceZip } from "../render/source-ticket.js";
import { inspectZipCandidates } from "../render/zip-inspection.js";
import { zipSingleTex, zipStoredFiles } from "../render/zip-writer.js";
import { UploadDiagnostic, type UploadMessages } from "../upload-messages.js";

// The browser holds every PDF and the finished ZIP in memory.
const maxBulkDownloadBytes = 512 * 1024 * 1024;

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
  csrfToken: string,
  me: Identity,
  message: AdminRenderText,
  upload: UploadMessages,
): void {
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
  const form = document.querySelector<HTMLFormElement>("#render-preflight"),
    input = document.querySelector<HTMLInputElement>("#project-files"),
    directory = document.querySelector<HTMLInputElement>("#project-directory"),
    inspect = document.querySelector<HTMLButtonElement>("#inspect-files"),
    error = document.querySelector<HTMLElement>("#render-error"),
    status = document.querySelector<HTMLElement>("#render-status"),
    summary = document.querySelector<HTMLElement>("#render-summary"),
    selection = document.querySelector<HTMLElement>("#render-selection"),
    startForm = document.querySelector<HTMLFormElement>("#render-start"),
    renderNow = document.querySelector<HTMLInputElement>("#render-now"),
    engineSelect = document.querySelector<HTMLSelectElement>("#render-engine"),
    engineNotice = document.querySelector<HTMLElement>("#render-engine-notice"),
    svgOutput = document.querySelector<HTMLInputElement>("#render-svg"),
    target = document.querySelector<HTMLSelectElement>("#render-target"),
    start = document.querySelector<HTMLButtonElement>("#start-render"),
    createRef = document.querySelector<HTMLButtonElement>("#create-source-ref"),
    sourceRefOutput =
      document.querySelector<HTMLOutputElement>("#source-ref-output"),
    batchSection = document.querySelector<HTMLElement>("#render-batch"),
    rows = document.querySelector<HTMLElement>("#render-items"),
    batchSummary = document.querySelector<HTMLElement>("#render-batch-summary"),
    downloadSuccessful = document.querySelector<HTMLButtonElement>(
      "#download-successful-render",
    ),
    retryFailed = document.querySelector<HTMLButtonElement>(
      "#retry-failed-render",
    ),
    cancelAll = document.querySelector<HTMLButtonElement>("#cancel-all-render");
  if (
    !form ||
    !input ||
    !directory ||
    !inspect ||
    !error ||
    !status ||
    !summary ||
    !selection ||
    !startForm ||
    !renderNow ||
    !engineSelect ||
    !engineNotice ||
    !svgOutput ||
    !target ||
    !start ||
    !createRef ||
    !sourceRefOutput ||
    !batchSection ||
    !rows ||
    !batchSummary ||
    !downloadSuccessful ||
    !retryFailed ||
    !cancelAll
  )
    return;
  if (!Reflect.has(directory, "webkitdirectory"))
    directory.closest("label")?.setAttribute("hidden", "");

  const main = requireElement<HTMLElement>(document, "main");
  const steps = main.querySelectorAll(".steps li");
  const noKey = requireElement<HTMLElement>(main, "#no-key");
  const count = requireElement<HTMLElement>(main, "#chosen-count");
  const toggle = requireElement<HTMLButtonElement>(main, "#toggle-choices");
  const warning = requireElement<HTMLElement>(main, "#batch-warning");
  const resets = main.querySelectorAll<HTMLButtonElement>("[data-batch-reset]");
  function step(index: number) {
    steps.forEach((node, i) => {
      if (i === index) node.setAttribute("aria-current", "step");
      else node.removeAttribute("aria-current");
    });
  }
  let keyWatch: ReturnType<typeof startRefresh> | undefined;
  type Prepared = {
    label: string;
    entrypoint: string;
    blob: Blob;
    size: number;
    sha256: string;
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
  type RenderSettings = { engine: RenderEngine; outputs: RenderOutput[] };
  let prepared: Prepared[] = [],
    tasks: Task[] = [],
    sharedBlob: Blob | undefined,
    generation = 0,
    targetsReady = false,
    running = false,
    issuingReference = false,
    svgSupport: ReadonlyMap<string, boolean> = new Map();
  const fetcher: RenderFetch = (input, init) => {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    headers.set("Accept-Language", document.documentElement.lang || "en");
    headers.set("Prefer", storageDiagnosticsPreference);
    return browserFetch(input, { ...init, headers });
  };
  const origin = globalThis.location.origin,
    sleep = (ms: number) =>
      new Promise((resolve) => globalThis.setTimeout(resolve, ms));
  let renderTargets = fetchAdminRenderTargets(fetcher, origin);
  const hint = document.createElement("small");
  hint.id = "render-start-hint";
  hint.setAttribute("role", "status");
  start.after(hint);
  start.setAttribute("aria-describedby", hint.id);
  const updateStart = () => {
    const chosen = prepared.filter((item) => item.selected);
    const registerOnly = !renderNow.checked,
      svgUnavailable = svgSupport.get(engineSelect.value) === false;
    count.textContent = message("selectedCount", { count: chosen.length });
    toggle.textContent = message(
      chosen.length === prepared.length ? "deselectAll" : "selectAll",
    );
    start.textContent = registerOnly
      ? message("registerInputFiles")
      : message("dailyStart", { count: chosen.length });
    start.disabled =
      running ||
      !targetsReady ||
      target.value === "" ||
      (registerOnly && sharedBlob
        ? prepared.length === 0
        : chosen.length === 0);
    hint.hidden = running || !targetsReady || !start.disabled;
    hint.textContent = hint.hidden
      ? ""
      : message(target.value === "" ? "chooseRenderKey" : "selectDocument");
    engineSelect.disabled = running || registerOnly;
    svgOutput.disabled = engineSelect.disabled || svgUnavailable;
    engineNotice.hidden = registerOnly || !svgUnavailable;
    createRef.disabled =
      running ||
      issuingReference ||
      !targetsReady ||
      target.value === "" ||
      chosen.length === 0 ||
      (sharedBlob === undefined && chosen.length !== 1);
  };
  const setRunning = (value: boolean) => {
    running = value;
    if (value) monitorDenied = false;
    for (const reset of resets) reset.hidden = value;
    input.disabled = value;
    directory.disabled = value;
    target.disabled = value || !targetsReady;
    renderNow.disabled = value;
    inspect.disabled =
      value ||
      (input.files?.length ?? 0) + (directory.files?.length ?? 0) === 0;
    updateStart();
  };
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
      (renewed) => {
        csrfToken = renewed;
      },
      me,
      poll?.signal,
      poll !== undefined,
    );
  };
  const clearTickets = () => {
    for (const task of tasks)
      if (task.jobTicket !== undefined) task.jobTicket = "";
  };
  const reset = () => {
    if (running) return;
    generation += 1;
    clearTickets();
    prepared = [];
    tasks = [];
    form.hidden = false;
    step(0);
    sharedBlob = undefined;
    running = false;
    summary.hidden = true;
    batchSection.hidden = true;
    selection.replaceChildren();
    rows.replaceChildren();
    error.textContent = "";
    status.textContent = "";
    sourceRefOutput.textContent = "";
    batchSummary.replaceChildren();
    downloadSuccessful.disabled = true;
    retryFailed.disabled = true;
    inspect.disabled =
      (input.files?.length ?? 0) + (directory.files?.length ?? 0) === 0;
    input.disabled = false;
    directory.disabled = false;
    target.disabled = !targetsReady;
    updateStart();
  };
  const addChoice = (item: Prepared) => {
    const label = document.createElement("label"),
      box = document.createElement("input"),
      text = document.createElement("span");
    box.type = "checkbox";
    box.checked = item.selected;
    box.addEventListener("change", () => {
      item.selected = box.checked;
      updateStart();
    });
    text.textContent = item.label;
    const size = document.createElement("span");
    size.className = "muted num";
    size.textContent = formatBytes(item.size);
    label.className = "render-selection-row";
    label.append(box, text, size);
    selection.append(label);
  };
  const inspectSelected = async (dropped?: SourceSelection) => {
    if (running) return;
    const { files, omitted } =
        dropped ??
        pickedSourceFiles([...(input.files ?? []), ...(directory.files ?? [])]),
      current = ++generation;
    prepared = [];
    sharedBlob = undefined;
    selection.replaceChildren();
    summary.hidden = true;
    error.textContent = "";
    sourceRefOutput.textContent = "";
    status.textContent = message("loading");
    inspect.disabled = true;
    updateStart();
    const omissions = () =>
      omittedFileList(
        message("filesNotSent", { count: omitted.size }),
        files,
        omitted,
      );
    // Publish the selection only if it is still current.
    const commitSelection = (items: Prepared[], blob: Blob | undefined) => {
      prepared = items;
      sharedBlob = blob;
    };
    try {
      const { sourceLimits } = await renderTargets;
      if (current !== generation) return;
      let prepared: Prepared[] = [],
        sharedBlob: Blob | undefined,
        sharedSize = 0;
      const details = document.createElement("div");
      if (files.length === 0 && omitted.size === 0)
        throw new Error(message("selectFilesToConvert"));
      const zips = files.filter(({ path }) =>
        path.toLowerCase().endsWith(".zip"),
      );
      if (zips.length > 0 && files.length > 1)
        throw UploadDiagnostic.create("mixedZipSelection");
      const unsupported = zips[0]
        ? undefined
        : files.find(({ path }) => !isSupportedSourceFile(path));
      if (unsupported)
        throw new Error(
          message("fileTypeNotSupported", { name: unsupported.path }),
        );
      if (zips[0]) {
        const { file } = zips[0];
        if (file.size === 0) throw UploadDiagnostic.create("zipInvalid");
        if (file.size > sourceLimits.maxUploadBytes)
          throw UploadDiagnostic.create("zipSize", {
            limit: sourceLimits.maxUploadBytes,
          });
        const bytes = new Uint8Array(await file.arrayBuffer()),
          found = inspectZipCandidates(bytes, sourceLimits),
          sha = await sha256Hex(bytes);
        sharedBlob = new Blob([bytes], {
          type: "application/zip",
        });
        sharedSize = bytes.length;
        prepared = found.texFiles.map((entrypoint) => ({
          label: entrypoint === "main.tex" ? file.name : entrypoint,
          entrypoint,
          blob: sharedBlob as Blob,
          size: sharedSize,
          sha256: sha,
          selected:
            entrypoint === "main.tex" ||
            (!found.hasMainTex && found.texFiles.length <= 20),
        }));
      } else if (
        files.length > 0 &&
        files.every(
          ({ path }) =>
            !path.includes("/") && path.toLowerCase().endsWith(".tex"),
        )
      ) {
        if (files.length > 200)
          throw new Error(message("renderDocumentLimit", { limit: 200 }));
        let totalBytes = 0;
        for (const { file } of files) {
          if (file.size <= 0)
            throw new Error(
              message("selectedFileIsEmpty", { name: file.name }),
            );
          const archiveTooLarge = () =>
            new Error(
              message("zippedFileTooLarge", {
                name: file.name,
                limit: sourceLimits.maxUploadBytes,
              }),
            );
          if (file.size > sourceLimits.maxUploadBytes) throw archiveTooLarge();
          totalBytes += file.size;
          if (totalBytes > sourceLimits.maxExtractedBytes)
            throw UploadDiagnostic.create("totalSize", {
              limit: sourceLimits.maxExtractedBytes,
            });
          const archive = zipSingleTex(
            new Uint8Array(await file.arrayBuffer()),
            {
              maxBytes: sourceLimits.maxUploadBytes,
              error: archiveTooLarge,
            },
          );
          const blob = new Blob([archive], {
            type: "application/zip",
          });
          prepared.push({
            label: file.name,
            entrypoint: "main.tex",
            blob,
            size: archive.length,
            sha256: await sha256Hex(archive),
            selected: true,
          });
        }
      } else {
        const packed = await packSourceFiles(
          files,
          sourceLimits,
          (name) => new Error(message("filePathUnavailable", { name })),
          () => current === generation,
        );
        if (packed === undefined || current !== generation) return;
        const { archive, names, entrypoints } = packed;
        sharedBlob = new Blob([archive], {
          type: "application/zip",
        });
        sharedSize = archive.length;
        const sha = await sha256Hex(archive);
        details.append(
          sourceFileList(
            message("filesToSend", { count: names.length }),
            names,
          ),
        );
        prepared = entrypoints.map((entrypoint) => ({
          label: entrypoint,
          entrypoint,
          blob: sharedBlob as Blob,
          size: sharedSize,
          sha256: sha,
          selected: entrypoint === "main.tex" || entrypoints.length === 1,
        }));
      }
      if (current !== generation) return;
      commitSelection(prepared, sharedBlob);
      prepared.forEach(addChoice);
      if (omitted.size) details.append(omissions());
      selection.append(details);
      form.hidden = true;
      step(1);
      summary.hidden = false;
      status.textContent = "";
      document.dispatchEvent(
        new CustomEvent("latex-renderer:preflight-ready", {
          detail: { count: prepared.length },
        }),
      );
    } catch (caught) {
      if (current === generation) {
        status.textContent = "";
        error.textContent = errorText(caught);
        if (omitted.size) error.append(omissions());
      }
    } finally {
      if (current === generation) {
        inspect.disabled = false;
        updateStart();
      }
    }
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
      job.dataset.label = message(renderNow.checked ? "jobId2" : "sourceId");
      actions.dataset.label = message("actions");
      actions.className = "act";
      name.className = "main";
      job.className = "sub hide";
      name.textContent = task.label;
      engine.hidden = !renderNow.checked;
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
          `PDF: ${jobStatusLabel(pdf.status)} / SVG: ${jobStatusLabel(svg.status)}`;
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
          summary.textContent = `SVG (${svgArtifacts.length})`;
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
        const detail = document.createElement("a");
        detail.className = "button secondary";
        detail.href = `/admin/jobs/?job=${encodeURIComponent(task.jobId)}`;
        if (task.state !== "succeeded" && taskFinished(task.state))
          detail.dataset.primaryAction = "";
        detail.textContent = message("result");
        actions.append(detail);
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
    downloadSuccessful.disabled = !tasks.some(
      (task) => task.jobTicket && finishedPdf(task.job),
    );
    retryFailed.disabled =
      running ||
      !tasks.some(
        (task) =>
          task.jobId &&
          ["failed", "timeout", "canceled", "rejected"].includes(task.state),
      );
    retryFailed.hidden = retryFailed.disabled;
    downloadSuccessful.hidden = downloadSuccessful.disabled;
    const title = requireElement<HTMLElement>(main, "#render-batch-title");
    const progress = running
      ? message("renderProgress", {
          completed,
          total: tasks.length,
          limit: 3,
        })
      : message("message3Progress");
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
      ticket = await bounded(() => {
        signal?.throwIfAborted();
        return createAdminSourceTicket(
          reserveFetch,
          origin,
          apiKeyId,
          task.size,
          task.sha256,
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
    if (running) return;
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
      if (sharedBlob && selected.length > 1) {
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
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void inspectSelected();
  });
  for (const button of resets)
    button.onclick = () => {
      if (!running) {
        input.value = "";
        directory.value = "";
        reset();
        input.focus();
      }
    };
  toggle.onclick = () => {
    const checked = prepared.some((item) => !item.selected);
    for (const box of selection.querySelectorAll<HTMLInputElement>(
      "input[type=checkbox]",
    ))
      box.checked = checked;
    for (const item of prepared) item.selected = checked;
    updateStart();
  };
  for (const picker of [input, directory])
    picker.addEventListener("change", () => {
      if (running) return;
      if (picker.files?.length)
        (picker === input ? directory : input).value = "";
      reset();
      if (!inspect.disabled) void inspectSelected();
    });
  const drop = requireElement<HTMLElement>(form, ".batch-drop");
  drop.ondragover = (event) => {
    event.preventDefault();
    drop.classList.add("over");
  };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = async (event) => {
    event.preventDefault();
    drop.classList.remove("over");
    if (!event.dataTransfer || running) return;
    input.value = "";
    directory.value = "";
    reset();
    const files = Array.from(event.dataTransfer.files);
    const entries = Array.from(event.dataTransfer.items)
      .map((item) =>
        typeof item.webkitGetAsEntry === "function"
          ? item.webkitGetAsEntry()
          : null,
      )
      .filter((entry): entry is FileSystemEntry => !!entry);
    const current = generation;
    try {
      const { sourceLimits } = await renderTargets;
      const selected = entries.length
        ? await droppedSourceFiles(
            entries,
            sourceLimits,
            () => current === generation,
          )
        : pickedSourceFiles(files);
      if (selected && current === generation) await inspectSelected(selected);
    } catch (e) {
      if (current === generation) error.textContent = errorText(e);
    }
  };
  target.addEventListener("change", updateStart);
  renderNow.addEventListener("change", updateStart);
  engineSelect.addEventListener("change", updateStart);
  type ReferenceRequest = { key: string; sourceId?: string };
  const referenceRequests = new WeakMap<Blob, Map<string, ReferenceRequest>>();
  createRef.addEventListener("click", () => {
    const apiKeyId = target.value;
    if (createRef.disabled || apiKeyId === "") return;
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
            source.sha256,
            request.key,
            csrfToken,
          );
          if (ticket.uploadRequired)
            await uploadSourceZip(fetcher, ticket, source.blob);
          request.sourceId = ticket.sourceId;
        }
        // Another selection has replaced this one.
        if (prepared !== issued) return;
        const reference = await createAdminSourceRef(
          fetcher,
          origin,
          apiKeyId,
          request.sourceId,
          csrfToken,
        );
        requests.delete(apiKeyId);
        if (prepared !== issued) return;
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
        if (prepared !== issued) return;
        sourceRefOutput.textContent = "";
        error.textContent = errorText(caught);
      } finally {
        issuingReference = false;
        updateStart();
      }
    })();
  });
  startForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const apiKeyId = target.value;
    if (running || !targetsReady || apiKeyId === "") return;
    const shouldRender = renderNow.checked;
    const chosen =
      !shouldRender && sharedBlob
        ? prepared.slice(0, 1)
        : prepared.filter((item) => item.selected);
    if (chosen.length === 0) return;
    const render: RenderSettings | undefined = shouldRender
      ? {
          engine: engineSelect.value as RenderEngine,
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
    summary.hidden = true;
    batchSection.hidden = false;
    step(2);
    requireElement<HTMLElement>(main, "#batch-engine").hidden = !shouldRender;
    requireElement<HTMLElement>(main, "#batch-id").textContent = message(
      shouldRender ? "jobId2" : "sourceId",
    );
    error.textContent = "";
    status.textContent = message("processingBatch", {
      count: tasks.length,
      limit: 3,
    });
    renderRows();
    updateStart();
    void runBatch(tasks, apiKeyId, current, render);
  });
  cancelAll.addEventListener("click", () => {
    const remaining = tasks.filter(
      (task) => !taskFinished(task.state) && task.state !== "failed-local",
    );
    if (!remaining.length || main.querySelector("#cancel-batch")) return;
    const dialog = document.createElement("dialog");
    dialog.id = "cancel-batch";
    dialog.dataset.remaining = String(remaining.length);
    dialog.setAttribute("aria-labelledby", "stop-title");
    dialog.innerHTML = `<h2 id="stop-title">${escape(message("dailyStop", { count: remaining.length }))}</h2><p role="status"></p><div class="dialog-actions"><button autofocus>${escape(message("cancel"))}</button><button class="danger solid">${escape(message("cancelAll"))}</button></div>`;
    main.append(dialog);
    requireElement<HTMLButtonElement>(dialog, "button").onclick = () =>
      dialog.close();
    requireElement<HTMLButtonElement>(dialog, ".danger").onclick = () => {
      dialog.close();
      for (const task of remaining)
        if (!taskFinished(task.state) && task.state !== "failed-local")
          void cancelTask(task);
    };
    dialog.onclose = () => dialog.remove();
    openDialog(dialog, { trigger: cancelAll });
  });
  downloadSuccessful.addEventListener("click", () => {
    downloadSuccessful.disabled = true;
    error.textContent = "";
    void (async () => {
      try {
        const files: { name: string; bytes: Uint8Array }[] = [];
        const finished = tasks.flatMap((task, index) => {
          const artifact = task.jobTicket ? finishedPdf(task.job) : undefined;
          return artifact ? [{ task, index, artifact }] : [];
        });
        if (
          finished.reduce((total, { artifact }) => total + artifact.size, 0) >
          maxBulkDownloadBytes
        )
          throw UploadDiagnostic.create("totalSize", {
            limit: maxBulkDownloadBytes,
          });
        for (const { task, index, artifact } of finished) {
          const blob = await withTicket(task, (ticket) =>
            fetchRenderArtifact(fetcher, origin, ticket, artifact),
          );
          files.push({
            name: `${String(index + 1).padStart(2, "0")}-${task.label.replace(/[^A-Za-z0-9._-]+/g, "_")}.pdf`,
            bytes: new Uint8Array(await blob.arrayBuffer()),
          });
        }
        const archive = zipStoredFiles(files, files.length),
          url = URL.createObjectURL(
            new Blob([archive], { type: "application/zip" }),
          ),
          anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "latex-renderer-pdfs.zip";
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        globalThis.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } catch (caught) {
        error.textContent = errorText(caught);
      } finally {
        renderRows();
      }
    })();
  });
  retryFailed.addEventListener("click", () => {
    if (running) return;
    setRunning(true);
    retryFailed.disabled = true;
    error.textContent = "";
    void (async () => {
      const created: Task[] = [];
      try {
        for (const task of tasks) {
          if (
            !task.jobId ||
            !["failed", "timeout", "canceled", "rejected"].includes(task.state)
          )
            continue;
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
  });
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
  globalThis.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    recovery?.refresh();
    keyWatch?.refresh();
    monitor?.refresh();
  });
  reset();
  void fetchRenderCapabilities(fetcher)
    .then((capabilities) => {
      svgSupport = populateRenderEngines(engineSelect, capabilities);
      updateStart();
    })
    .catch(() => {
      // The default LuaLaTeX path remains available without Runtime discovery.
    });
  const populate = ({ items, sourceLimits }: Awaited<typeof renderTargets>) => {
    if (targetsReady || running) return;
    requireElement<HTMLElement>(main, "#batch-limits").innerHTML =
      `<dt>${escape(message("dailyFileLimit"))}</dt><dd>${escape(sourceLimits.maxFileCount)}</dd>
    <dt>${escape(message("dailySizeLimit"))}</dt><dd>${formatBytes(sourceLimits.maxUploadBytes)}</dd>`;
    target.replaceChildren();
    const placeholder = new Option(
      message(items.length ? "selectSourceOwnerKey" : "noSourceOwnerKeys"),
      "",
    );
    placeholder.disabled = true;
    target.append(placeholder);
    for (const item of items)
      target.append(
        new Option(
          `${item.apiKeyName} (${item.serviceAccountName}, ${item.userLabel})`,
          item.apiKeyId,
        ),
      );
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
  registerAdminSession(me, (token) => {
    csrfToken = token;
  });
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
            renderTargets = Promise.resolve(result);
            populate(result);
            if (targetsFailed) {
              targetsFailed = false;
              error.textContent = "";
              if (!inspect.disabled) void inspectSelected();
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
      target.replaceChildren(
        new Option(message("couldNotLoadRenderTargets"), ""),
      );
      error.textContent = errorText(caught);
      targetsFailed = true;
      watchKeys();
    });
  if (!inspect.disabled) void inspectSelected();
}
