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
  cancelRenderJob,
  createAdminSourceRef,
  createAdminSourceRenderTicket,
  createAdminSourceTicket,
  fetchAdminRenderTargets,
  fetchRenderArtifact,
  fetchRenderJob,
} from "./api.js";
import {
  type RenewableAdminJobTicket,
  withAdminJobTicket,
} from "./job-ticket.js";
import { checkJobStatusNow, jobStatusWait } from "../job-status-wait.js";
import { runBoundedBatch } from "../render/batch.js";
import { formatBytes, sha256Hex } from "../render/bytes.js";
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
    return globalThis.fetch(input, { ...init, headers });
  };
  const origin = globalThis.location.origin,
    renderTargets = fetchAdminRenderTargets(fetcher, origin),
    sleep = (ms: number) =>
      new Promise((resolve) => globalThis.setTimeout(resolve, ms));
  const updateStart = () => {
    const chosen = prepared.filter((item) => item.selected);
    const registerOnly = !renderNow.checked,
      svgUnavailable = svgSupport.get(engineSelect.value) === false;
    start.textContent = message(
      registerOnly ? "registerInputFiles" : "startSelectedDocuments",
    );
    start.disabled =
      running ||
      !targetsReady ||
      target.value === "" ||
      (registerOnly && sharedBlob
        ? prepared.length === 0
        : chosen.length === 0);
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
    text.textContent = `${item.label}（${formatBytes(item.size)}）`;
    label.append(box, text);
    selection.append(label);
  };
  const inspectSelected = async () => {
    if (running) return;
    const { files, omitted } = pickedSourceFiles([
        ...(input.files ?? []),
        ...(directory.files ?? []),
      ]),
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
    // Build an isolated selection; publish it only if it is still current.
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
        if (omitted.size > 0)
          details.append(
            omittedFileList(
              message("filesNotSent", { count: omitted.size }),
              files,
              omitted,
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
      selection.append(details);
      prepared.forEach(addChoice);
      summary.hidden = false;
      status.textContent = upload.text("candidatesReady", {
        count: prepared.length,
      });
      document.dispatchEvent(
        new CustomEvent("latex-renderer:preflight-ready", {
          detail: { count: prepared.length },
        }),
      );
    } catch (caught) {
      if (current === generation) {
        status.textContent = "";
        error.textContent = errorText(caught);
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
  const renderRows = () => {
    rows.replaceChildren();
    for (const task of tasks) {
      const row = document.createElement("tr"),
        name = document.createElement("td"),
        state = document.createElement("td"),
        job = document.createElement("td"),
        actions = document.createElement("td");
      name.dataset.label = message("document");
      state.dataset.label = message("status");
      job.dataset.label = message("jobId2");
      actions.dataset.label = message("actions");
      actions.className = "actions-cell";
      name.textContent = task.job?.engine
        ? `${task.label} · ${formatEngine(task.job.engine)}`
        : task.label;
      state.textContent =
        task.message ??
        (task.state === "registered"
          ? message("sourceRegistered")
          : jobStatusLabel(task.state));
      if (task.job?.stages && task.state !== "failed-local") {
        const { pdf, svg } = task.job.stages,
          partial =
            pdf.status === "succeeded" &&
            ["failed", "timeout", "canceled"].includes(svg.status);
        state.textContent =
          (partial ? `${message("partialSuccess")} ` : "") +
          `PDF: ${jobStatusLabel(pdf.status)} / SVG: ${jobStatusLabel(svg.status)}`;
      }
      if (task.job)
        state.textContent += resourceWaitLabel(
          task.job,
          message,
          document.documentElement.lang || "en",
        );
      job.textContent = task.jobId ?? "—";
      if (task.sourceId) {
        const source = document.createElement("a");
        source.href = `/admin/sources/?source=${encodeURIComponent(task.sourceId)}`;
        source.textContent = task.sourceId;
        source.className = "button secondary";
        actions.append(source);
      }
      if (!taskFinished(task.state) && task.state !== "failed-local") {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "secondary";
        button.textContent = message("cancel");
        button.addEventListener("click", () => void cancelTask(task));
        actions.append(button);
      }
      if (task.job && task.jobTicket) {
        for (const [path, label] of [
          ["result.pdf", "PDF"],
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
      if (task.jobId) {
        if (task.state === "failed-local" && task.jobTicket) {
          const resume = document.createElement("button");
          resume.type = "button";
          resume.className = "secondary";
          resume.textContent = message("resumeMonitoring");
          resume.disabled = running;
          resume.addEventListener("click", () => void resumeMonitoring(task));
          actions.append(resume);
        }
        const detail = document.createElement("a");
        detail.className = "button secondary";
        detail.href = `/admin/jobs/?job=${encodeURIComponent(task.jobId)}`;
        detail.textContent = message("result");
        actions.append(detail);
      }
      row.append(name, state, job, actions);
      rows.append(row);
    }
    const succeeded = tasks.filter(
        (task) => task.state === "succeeded" || task.state === "registered",
      ).length,
      completed = tasks.filter(
        (task) => taskFinished(task.state) || task.state === "failed-local",
      ).length,
      failed = completed - succeeded,
      active = tasks.length - completed;
    batchSummary.replaceChildren();
    for (const [label, value] of [
      [message("succeeded"), succeeded],
      [message("failed"), failed],
      [message("processing"), active],
    ] as const) {
      const item = document.createElement("div"),
        title = document.createElement("strong"),
        count = document.createElement("p");
      title.textContent = label;
      count.textContent = String(value);
      item.append(title, count);
      batchSummary.append(item);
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
    if (running) {
      status.textContent = message("renderProgress", {
        completed,
        total: tasks.length,
        limit: 3,
      });
    }
  };
  const cancelTask = async (task: Task) => {
    task.canceled = true;
    if (task.jobId && task.jobTicket) {
      task.message = message("requestingCancellation");
      renderRows();
      try {
        await withTicket(task, (ticket, jobId) =>
          cancelRenderJob(fetcher, origin, jobId, ticket),
        );
        if (!TERMINAL_JOB_STATUSES.has(task.state)) task.state = "canceling";
        checkJobStatusNow(task.jobId);
      } catch (caught) {
        if (
          TERMINAL_JOB_STATUSES.has(task.state) ||
          (task.state !== "failed-local" &&
            (caught as { code?: unknown } | null)?.code ===
              "JOB_NOT_CANCELABLE")
        ) {
          // The Job ended before the request. Its monitoring shows the result.
          delete task.message;
          checkJobStatusNow(task.jobId);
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
  const reserveSource = async (task: Task, apiKeyId: string) => {
    const key = `source-${task.sourceKey}`,
      ticket = await bounded(() =>
        createAdminSourceTicket(
          fetcher,
          origin,
          apiKeyId,
          task.size,
          task.sha256,
          key,
          csrfToken,
        ),
      );
    if (ticket.uploadRequired) {
      // Other documents may still need the Source of a canceled one.
      if (!task.canceled) task.state = "uploading";
      renderRows();
      await bounded(() => uploadSourceZip(fetcher, ticket, task.blob));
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
  const poll = async (task: Task, current: number) => {
    let failures = 0;
    const waitForNextCheck = jobStatusWait(task.jobId ?? "");
    while (current === generation && task.jobId && task.jobTicket) {
      try {
        const job = await withTicket(task, (ticket, jobId) =>
          fetchRenderJob(fetcher, origin, jobId, ticket),
        );
        failures = 0;
        task.state =
          task.canceled && !TERMINAL_JOB_STATUSES.has(job.status)
            ? "canceling"
            : job.status;
        task.job = job;
        delete task.message;
        renderRows();
        if (TERMINAL_JOB_STATUSES.has(job.status)) return;
        await waitForNextCheck(job, 1500);
      } catch (caught) {
        failures += 1;
        if (failures >= 3) throw caught;
        await sleep(1500);
      }
    }
  };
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
    if (isCanceled()) return;
    try {
      task.state = "preparing";
      renderRows();
      const sourceId =
        task.sourceId ?? (await reserveBatchSource(task, apiKeyId));
      if (sourceId === undefined || isCanceled()) {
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
          fetcher,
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
      }
      renderRows();
    }
  };
  const runBatch = async (
    apiKeyId: string,
    current: number,
    render: RenderSettings | undefined,
  ) => {
    const selected = tasks;
    try {
      if (sharedBlob && selected.length > 1) {
        const shared = selected[0] as Task;
        try {
          const sourceId = await reserveSource(shared, apiKeyId);
          for (const item of selected) item.sourceId = sourceId;
        } catch (caught) {
          for (const item of selected) {
            if (item.canceled) continue;
            item.state = "failed-local";
            item.message = errorText(caught);
          }
          renderRows();
          return;
        }
      }
      await runBoundedBatch(selected, 3, async (task) => {
        if (!task.canceled) await runTask(task, apiKeyId, current, render);
      });
      status.textContent =
        current === generation &&
        selected.every((task) => taskFinished(task.state))
          ? selected.every((task) => task.state === "registered")
            ? message("sourceRegistered")
            : message("allProcessingFinished")
          : message("someResultsUnconfirmed");
    } finally {
      setRunning(false);
      renderRows();
    }
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void inspectSelected();
  });
  input.addEventListener("change", () => {
    if ((input.files?.length ?? 0) > 0) directory.value = "";
    reset();
  });
  directory.addEventListener("change", () => {
    if ((directory.files?.length ?? 0) > 0) input.value = "";
    reset();
  });
  target.addEventListener("change", updateStart);
  renderNow.addEventListener("change", updateStart);
  engineSelect.addEventListener("change", updateStart);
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
    void (async () => {
      try {
        const ticket = await createAdminSourceTicket(
          fetcher,
          origin,
          apiKeyId,
          source.size,
          source.sha256,
          `remote-mcp-source-${globalThis.crypto.randomUUID()}`,
          csrfToken,
        );
        if (ticket.uploadRequired)
          await uploadSourceZip(fetcher, ticket, source.blob);
        // Another selection has replaced this one.
        if (prepared !== issued) return;
        const reference = await createAdminSourceRef(
          fetcher,
          origin,
          apiKeyId,
          ticket.sourceId,
          csrfToken,
        );
        if (prepared !== issued) return;
        sourceRefOutput.textContent = message("sourceReferenceExpires", {
          reference: reference.sourceRef,
          expiresAt: new Date(reference.expiresAt).toLocaleString(
            document.documentElement.lang || undefined,
          ),
        });
      } catch (caught) {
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
    error.textContent = "";
    status.textContent = message("processingBatch", {
      count: tasks.length,
      limit: 3,
    });
    renderRows();
    updateStart();
    void runBatch(apiKeyId, current, render);
  });
  cancelAll.addEventListener("click", () => {
    for (const task of tasks)
      if (!taskFinished(task.state) && task.state !== "failed-local")
        void cancelTask(task);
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
  globalThis.addEventListener("pagehide", () => {
    generation += 1;
    clearTickets();
    input.value = "";
    directory.value = "";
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
  void renderTargets
    .then(({ items }) => {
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
            `${item.userLabel} / ${item.serviceAccountName} / ${item.apiKeyName} (${item.apiKeyId})`,
            item.apiKeyId,
          ),
        );
      target.value = "";
      targetsReady = items.length > 0;
      target.disabled = !targetsReady;
      updateStart();
    })
    .catch((caught: unknown) => {
      target.replaceChildren(
        new Option(message("couldNotLoadRenderTargets"), ""),
      );
      error.textContent = errorText(caught);
    });
}
