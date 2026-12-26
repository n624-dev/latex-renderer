import { formatEngine } from "../format.js";
import { statusBadge as badge } from "../status.js";
import type {
  JobRetryResponse,
  JobStages,
  PreviewRecovery,
  RenderEngine,
  SourceRenderResponse,
  StructuredErrors,
} from "@latex-renderer/contracts";
import { describeHostResourceWait } from "@latex-renderer/contracts/host-resource-wait";
import {
  fetchRenderCapabilities,
  populateRenderEngines,
} from "../render/capabilities.js";
import { adminJobStatusMessages } from "../../assets/admin-render-messages.js";
import { jobStatusWait } from "../job-status-wait.js";
import { pngSizeControl } from "../png-size.js";
import { hasText, readPage } from "./list-responses.js";
import type { AdminInput, AdminView } from "./view.js";
import { formText, requireElement, required } from "./view.js";

interface AdminArtifact {
  type: string;
  relative_path: string;
  size: number;
  sha256: string;
  content_type: string;
  download_url: string;
  open_url: string | null;
}

interface JobRow {
  id: string;
  status: string;
  source_id: string | null;
  entrypoint: string | null;
  engine?: RenderEngine;
  source_size: number;
  created_at: string;
  stages?: JobStages;
  artifacts_available?: boolean;
  artifacts?: AdminArtifact[];
}

interface JobDetail extends JobRow {
  started_at: string | null;
  completed_at: string | null;
  duration_ms: number | null;
  retention_expires_at: string | null;
  retry_of_job_id: string | null;
  retries: { id: string }[];
  error_code: string | null;
  error_message: string | null;
  artifacts_available: boolean;
  artifacts: AdminArtifact[];
  previews: (AdminArtifact & { open_url: string })[];
  preview_page_count?: number;
  preview_recovery?: PreviewRecovery & { retryUrl: string | null };
}

interface SourceRow {
  id: string;
  status: string;
  size: number;
  entrypoints: string[];
  jobCount?: number;
  jobs?: unknown[];
  expires_at: string | null;
}

const isJobRow = (value: unknown): value is JobRow =>
  hasText(value, "id", "status", "created_at");
const isSourceRow = (value: unknown): value is SourceRow =>
  hasText(value, "id", "status") &&
  Array.isArray((value as Partial<SourceRow>).entrypoints);

interface SourceDetail extends SourceRow {
  owner_user_id: string;
  sha256: string;
  created_at: string;
  uploaded_at: string | null;
  paths: string[];
  jobs: Pick<
    JobRow,
    "id" | "status" | "entrypoint" | "engine" | "created_at"
  >[];
  jobsNextCursor?: string | null;
  deletable: boolean;
}

interface RenderTarget {
  apiKeyId: string;
  apiKeyName: string;
  userId: string;
  serviceAccountName: string;
  userLabel: string;
}

export function jobDocument(
  job: Pick<JobRow, "entrypoint" | "engine">,
  technical = false,
): string {
  const entrypoint = job.entrypoint || "—";
  return job.engine
    ? `${entrypoint} · ${technical ? job.engine : formatEngine(job.engine)}`
    : entrypoint;
}

export function adminJobLabel(
  adminMessage: AdminInput["adminMessage"],
  status: string,
): string {
  return Object.hasOwn(adminJobStatusMessages, status)
    ? adminMessage(
        adminJobStatusMessages[status as keyof typeof adminJobStatusMessages],
      )
    : status;
}

export function createJobs({
  adminMessage,
  bindAction,
  bytes,
  confirmDialog,
  details,
  err,
  esc,
  fmt,
  formDialog,
  jsonBody,
  nextPage,
  out,
  request,
  section,
  table,
}: AdminView) {
  const jobActive = new Set([
      "reserved",
      "uploading",
      "queued",
      "validating",
      "running",
    ]),
    jobTerminal = new Set([
      "succeeded",
      "failed",
      "timeout",
      "canceled",
      "rejected",
      "expired",
    ]);
  let adminJobWatchGeneration = 0;
  // Kept while the same Job is refreshed.
  let pngSize: ReturnType<typeof pngSizeControl> | undefined;
  const jobLabel = (status: string) => adminJobLabel(adminMessage, status);
  const duration = (v: number | null | undefined) =>
    v == null
      ? "—"
      : v < 1000
        ? String(v) + " ms"
        : v < 60000
          ? (v / 1000).toFixed(1) + (" " + adminMessage("s"))
          : (v / 60000).toFixed(1) + (" " + adminMessage("min"));
  // A queued Job waiting for host resources stores a language-neutral record.
  const jobErrorSummary = (job: JobDetail) =>
    job.status === "queued" && job.error_code === "HOST_RESOURCE_WAIT"
      ? describeHostResourceWait(
          job.error_message,
          adminMessage,
          document.documentElement.lang || "en",
        )
      : (job.error_message ?? "");
  const statusBadge = (status: string) => badge(status, jobLabel(status));
  function openSourceRenderDialog(
    sourceId: string,
    entryOptions: string,
    targetOptions: string,
  ) {
    const engineLabel = document.body.dataset.renderEngineLabel ?? "Engine";
    const dialog = formDialog({
      title: adminMessage("convertInputFiles"),
      description: sourceId,
      fields: `<label>${esc(adminMessage("targetFile"))}<select name="entrypoint" autofocus>${entryOptions}</select></label>
      <label>${esc(adminMessage("renderTarget"))}<select name="apiKeyId">${targetOptions}</select></label>
      <label>${esc(engineLabel)}<select name="engine"><option value="lualatex">LuaLaTeX</option></select></label>`,
      submitLabel: adminMessage("startRendering"),
      reload: false,
      onSubmit: (form) =>
        request(`/sources/${encodeURIComponent(sourceId)}/render`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          },
          body: JSON.stringify({
            entrypoint: form.get("entrypoint"),
            apiKeyId: form.get("apiKeyId"),
            engine: form.get("engine"),
            outputs: ["pdf"],
          }),
        }) as Promise<SourceRenderResponse>,
      afterSuccess: (result) =>
        location.assign(`/admin/jobs/?job=${encodeURIComponent(result.jobId)}`),
    });
    const select = requireElement<HTMLSelectElement>(
      dialog,
      'select[name="engine"]',
    );
    void fetchRenderCapabilities()
      .then((capabilities) => {
        if (dialog.open) populateRenderEngines(select, capabilities);
      })
      .catch(() => {
        // Keep LuaLaTeX available if Runtime discovery fails.
      });
  }

  function fetchArtifactResponse(url: string) {
    return fetch(url, { credentials: "same-origin", cache: "no-store" });
  }

  async function readArtifact(response: Response) {
    if (!response.ok)
      throw new Error(
        adminMessage("artifactResponseStatus", { status: response.status }),
      );
    return new Uint8Array(await response.arrayBuffer());
  }

  async function verifyArtifact(
    a: AdminArtifact,
    data: Uint8Array<ArrayBuffer>,
  ) {
    // Keep accepting JSON sizes that can be coerced to the declared size.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-conversion
    if (Number(a.size) !== data.byteLength)
      throw new Error(adminMessage("artifactSizeMismatch"));
    const digest = [
      ...new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
    ]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("");
    if (digest !== a.sha256)
      throw new Error(adminMessage("artifactSha256Mismatch"));
    return data;
  }

  async function fetchArtifact(a: AdminArtifact) {
    return verifyArtifact(
      a,
      await readArtifact(await fetchArtifactResponse(a.download_url)),
    );
  }
  function saveBytes(
    data: Uint8Array<ArrayBuffer>,
    name: string,
    type = "application/octet-stream",
  ) {
    const url = URL.createObjectURL(new Blob([data], { type })),
      link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  async function downloadArtifact(a: AdminArtifact) {
    saveBytes(
      await fetchArtifact(a),
      a.relative_path.split("/").pop() ?? "",
      a.content_type,
    );
  }
  // The click handler relies on a rejected promise to display download errors.
  // eslint-disable-next-line @typescript-eslint/require-await
  async function downloadAll(job: JobDetail) {
    const all = [...job.artifacts, ...job.previews];
    if (!all.length) throw new Error(adminMessage("noArtifactsToDownload"));
    const link = document.createElement("a");
    link.href = "/admin/api/v1/jobs/" + encodeURIComponent(job.id) + "/archive";
    link.download = job.id + "-artifacts.zip";
    document.body.append(link);
    link.click();
    link.remove();
  }
  function svgStageActions(job: JobRow) {
    if (!job.stages) return "";
    const p = job.stages.pdf,
      s = job.stages.svg,
      partial =
        p.status === "succeeded" &&
        ["failed", "timeout", "canceled"].includes(s.status);
    const label =
      (partial ? adminMessage("partialSuccess") + " " : "") +
      "PDF: " +
      jobLabel(p.status) +
      " / SVG: " +
      jobLabel(s.status);
    const retry =
      p.status === "succeeded" &&
      ["failed", "timeout", "canceled"].includes(job.status) &&
      ["failed", "timeout", "canceled"].includes(s.status) &&
      s.attempt < 8 &&
      job.artifacts_available;
    const logs = job.artifacts?.some(
      (a) => a.relative_path === "svg/compile.log",
    );
    return (
      '<span role="status">' +
      esc(label) +
      "</span>" +
      (retry
        ? '<button class="secondary" data-j-svg-retry="' +
          esc(job.id) +
          ('">' + esc(adminMessage("retrySvgOnly")) + "</button>")
        : "") +
      (logs
        ? '<button class="secondary" data-j-svg-log="' +
          esc(job.id) +
          ('">' + esc(adminMessage("getSvgLog")) + "</button>")
        : "")
    );
  }
  function bindSvgRetryMutations() {
    bindAction("[data-j-svg-retry]", (b) =>
      confirmDialog({
        title: adminMessage("retrySvgOnly"),
        description: b.dataset.jSvgRetry,
        summary:
          "<p>" + esc(adminMessage("onlySvgIsProcessedAgainThe")) + "</p>",
        submitLabel: adminMessage("retrySvgOnly"),
        reload: false,
        onSubmit: () =>
          request(
            "/jobs/" +
              encodeURIComponent(
                required(b.dataset.jSvgRetry, "SVG retry job ID"),
              ) +
              "/retry-svg",
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Idempotency-Key": crypto.randomUUID(),
              },
              body: "{}",
            },
          ),
        afterSuccess: () =>
          location.assign(
            "/admin/jobs/?job=" +
              encodeURIComponent(
                required(b.dataset.jSvgRetry, "SVG retry job ID"),
              ),
          ),
      }),
    );
    bindAction("[data-j-svg-log]", async (b) => {
      const job = (await request(
          "/jobs/" +
            encodeURIComponent(required(b.dataset.jSvgLog, "SVG log job ID")),
        )) as Pick<JobDetail, "artifacts">,
        log = job.artifacts.find((a) => a.relative_path === "svg/compile.log");
      if (!log) throw new Error(adminMessage("svgLogUnavailable"));
      saveBytes(await fetchArtifact(log), "svg-compile.log", log.content_type);
    });
  }
  function jobActionButtons(job: JobRow) {
    return (
      svgStageActions(job) +
      (jobActive.has(job.status)
        ? '<button class="secondary" data-j-cancel="' +
          esc(job.id) +
          ('">' + esc(adminMessage("cancelJob")) + "</button>")
        : "") +
      (jobTerminal.has(job.status) && job.source_id
        ? '<button class="secondary" data-j-retry="' +
          esc(job.id) +
          ('">' + esc(adminMessage("retryWithTheSameInput")) + "</button>")
        : "") +
      (jobTerminal.has(job.status)
        ? '<button class="danger" data-j-delete="' +
          esc(job.id) +
          ('">' + esc(adminMessage("delete")) + "</button>")
        : "")
    );
  }
  function bindJobMutations() {
    bindSvgRetryMutations();
    bindAction("[data-j-cancel]", (b) =>
      confirmDialog({
        title: adminMessage("cancelJob"),
        description: b.dataset.jCancel,
        summary:
          "<p>" +
          esc(adminMessage("requestThatTheRunningOperationStop")) +
          "</p>",
        submitLabel: adminMessage("requestCancellation"),
        danger: true,
        successMessage: adminMessage("cancellationRequested"),
        onSubmit: () =>
          request("/jobs/" + String(b.dataset.jCancel) + "/cancel", {
            method: "POST",
            ...jsonBody({}),
          }),
      }),
    );
    bindAction("[data-j-retry]", (b) =>
      confirmDialog({
        title: adminMessage("retryJob"),
        description: b.dataset.jRetry,
        summary: "<p>" + esc(adminMessage("createANewJobWithThe")) + "</p>",
        submitLabel: adminMessage("runAgain"),
        successMessage: adminMessage("newJobCreatedForTheRetry"),
        reload: false,
        onSubmit: () =>
          request("/jobs/" + String(b.dataset.jRetry) + "/retry", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": crypto.randomUUID(),
            },
            body: "{}",
          }) as Promise<JobRetryResponse | null>,
        afterSuccess: (v) => {
          if (v?.id)
            location.assign("/admin/jobs/?job=" + encodeURIComponent(v.id));
        },
      }),
    );
    bindAction("[data-j-delete]", (b) =>
      confirmDialog({
        title: adminMessage("deleteJob"),
        description: b.dataset.jDelete,
        summary:
          '<div class="notice warning">' +
          esc(adminMessage("markTheInputAndArtifactsFor")) +
          "</div>",
        submitLabel: adminMessage("delete"),
        danger: true,
        successMessage: adminMessage("deletionRequested"),
        onSubmit: () =>
          request("/jobs/" + String(b.dataset.jDelete), { method: "DELETE" }),
      }),
    );
  }
  async function watchAdminJob(
    id: string,
    initial: JobDetail,
    generation: number,
  ) {
    const stamp = (j: JobDetail) =>
      JSON.stringify([
        j.status,
        j.stages?.pdf.status,
        j.stages?.svg.status,
        j.artifacts.length,
        j.previews.length,
      ]);
    const waitForNextCheck = jobStatusWait(id);
    let status = stamp(initial),
      failures = 0,
      observed: JobDetail | undefined = initial;
    for (;;) {
      await waitForNextCheck(
        observed && { status: observed.status, errorCode: observed.error_code },
        1500,
      );
      if (generation !== adminJobWatchGeneration) return;
      try {
        const current = (await request(
          "/jobs/" + encodeURIComponent(id),
        )) as JobDetail;
        if (generation !== adminJobWatchGeneration) return;
        failures = 0;
        observed = current;
        if (stamp(current) !== status) {
          status = stamp(current);
          await jobDetail(id, current);
        } else {
          const badge = document.querySelector(".job-status-badge");
          if (badge) badge.textContent = jobLabel(current.status);
        }
        if (!jobActive.has(current.status)) return;
      } catch {
        observed = undefined;
        failures++;
        if (failures >= 8) {
          err.textContent = adminMessage(
            "jobStatusCouldNotRefreshAutomatically",
          );
          return;
        }
      }
    }
  }
  async function jobs() {
    const generation = ++adminJobWatchGeneration,
      params = new URLSearchParams(location.search),
      requested = params.get("job");
    if (requested && /^job_[a-f0-9]{32}$/.test(requested)) {
      const initial = await jobDetail(requested);
      if (jobActive.has(initial.status))
        void watchAdminJob(requested, initial, generation);
      return;
    }
    const status = params.get("status") || "",
      query = params.get("query") || "",
      sourceId = params.get("sourceId") || "",
      api = new URLSearchParams();
    if (status) api.set("status", status);
    if (query) api.set("query", query);
    if (sourceId) api.set("sourceId", sourceId);
    const cursor = params.get("cursor");
    if (cursor) api.set("cursor", cursor);
    const d = readPage(
      await request("/jobs" + (api.size ? "?" + api.toString() : "")),
      isJobRow,
      adminMessage("theServerReturnedAnInvalidResponse"),
    );
    out.innerHTML = section(
      "",
      '<form id="job-filter" class="filter-bar"><label>' +
        esc(adminMessage("status")) +
        '<select name="status"><option value="">' +
        esc(adminMessage("all")) +
        "</option>" +
        [
          "reserved",
          "uploading",
          "queued",
          "validating",
          "running",
          "succeeded",
          "failed",
          "timeout",
          "canceled",
          "rejected",
          "expired",
        ]
          .map(
            (v) =>
              '<option value="' +
              v +
              '"' +
              (status === v ? " selected" : "") +
              ">" +
              esc(jobLabel(v)) +
              "</option>",
          )
          .join("") +
        ("</select></label><label>" +
          esc(adminMessage("search")) +
          '<input name="query" type="search" value="') +
        esc(query) +
        ('" placeholder="' +
          esc(adminMessage("jobIdInputIdDocumentName")) +
          '"></label><button type="submit">' +
          esc(adminMessage("filter")) +
          '</button><a class="button secondary" href="/admin/jobs/">' +
          esc(adminMessage("clear2")) +
          '</a><a class="button" href="/admin/render/">' +
          esc(adminMessage("newJob")) +
          "</a></form>") +
        table(
          d.items,
          [
            ["ID", "id"],
            [adminMessage("input"), (x) => x.source_id || "—"],
            [adminMessage("document"), jobDocument],
            [adminMessage("status"), (x) => jobLabel(x.status)],
            [adminMessage("inputSize"), (x) => bytes(x.source_size)],
            [adminMessage("created"), (x) => fmt(x.created_at)],
          ],
          (x) =>
            '<a class="button secondary" href="/admin/jobs/?job=' +
            encodeURIComponent(x.id) +
            ('">' + esc(adminMessage("result")) + "</a>") +
            jobActionButtons(x),
        ) +
        nextPage(d.nextCursor),
    );
    const form = requireElement<HTMLFormElement>(document, "#job-filter");
    form.onsubmit = (e) => {
      e.preventDefault();
      const f = new FormData(form),
        next = new URLSearchParams();
      if (sourceId) next.set("sourceId", sourceId);
      for (const key of ["status", "query"]) {
        const v = formText(f, key, "").trim();
        if (v) next.set(key, v);
      }
      location.assign(
        "/admin/jobs/" + (next.size ? "?" + next.toString() : ""),
      );
    };
    bindJobMutations();
  }

  function previewSection() {
    return section(
      adminMessage("preview"),
      `<figure class="render-preview">
      <img id="job-preview" alt="" hidden>
      <figcaption class="preview-controls">
        <button id="preview-prev" class="secondary" aria-label="${esc(adminMessage("previousPage"))}">←</button>
        <span id="preview-count"></span>
        <button id="preview-next" class="secondary" aria-label="${esc(adminMessage("nextPage"))}">→</button>
      </figcaption>
      <p id="preview-message" role="status"></p>
      <button id="preview-retry" class="secondary" hidden>${esc(adminMessage("retryPreview"))}</button>
    </figure><div id="png-size-slot"></div>`,
    );
  }

  function bindJobPreview(
    job: JobDetail,
    savedIndex: number,
    verifiedPreview?: Blob,
  ) {
    const count = job.preview_page_count || job.previews.length || 1;
    const img = requireElement<HTMLImageElement>(out, "#job-preview");
    const message = requireElement<HTMLElement>(out, "#preview-message");
    const retry = requireElement<HTMLButtonElement>(out, "#preview-retry");
    const prev = requireElement<HTMLButtonElement>(out, "#preview-prev");
    const next = requireElement<HTMLButtonElement>(out, "#preview-next");
    const counter = requireElement<HTMLElement>(out, "#preview-count");
    const jobPath = "/jobs/" + encodeURIComponent(job.id);
    if (job.preview_page_count) {
      if (pngSize?.element.dataset.jobId !== job.id) {
        const image = () => out.querySelector<HTMLImageElement>("#job-preview");
        pngSize = pngSizeControl({
          message: adminMessage,
          fetcher: (...args) => fetch(...args),
          jobUrl: "/admin/api/v1" + jobPath,
          page: () => Number(image()?.dataset.page ?? 0) + 1,
          pageSize: () => {
            const shown = image();
            return shown && !shown.hidden && shown.naturalWidth > 0
              ? { width: shown.naturalWidth, height: shown.naturalHeight }
              : undefined;
          },
        });
        pngSize.element.dataset.jobId = job.id;
      }
      requireElement<HTMLElement>(out, "#png-size-slot").append(
        pngSize.element,
      );
    }
    let index = Math.min(savedIndex, count - 1);
    let previewToken = 0;

    function showPreview() {
      const token = ++previewToken;
      const isCurrent = () => token === previewToken && img.isConnected;
      const page = index + 1;
      img.dataset.page = String(index);
      img.hidden = true;
      pngSize?.update();
      img.alt = adminMessage("previewPageNumber", { page });
      counter.textContent = `${page} / ${count}`;
      prev.disabled = index === 0;
      next.disabled = index === count - 1;
      retry.hidden = true;
      retry.disabled = false;

      const recovery = job.preview_recovery;
      if (recovery?.page === page) {
        const notice = adminMessage(
          recovery.state === "missing"
            ? "firstPagePreviewMissing"
            : "firstPagePreviewFailed",
        );
        message.textContent = notice;
        const retryUrl = recovery.retryUrl;
        if (retryUrl) {
          retry.hidden = false;
          retry.onclick = () => {
            retry.disabled = true;
            err.textContent = "";
            message.textContent = adminMessage("waitingForPreviewGeneration");
            void recoverPreview(retryUrl, isCurrent)
              .catch((error: unknown) => {
                if (isCurrent())
                  err.textContent =
                    error instanceof Error ? error.message : String(error);
              })
              .finally(() => {
                if (!isCurrent()) return;
                message.textContent = notice;
                retry.disabled = false;
              });
          };
        }
        return;
      }

      const preview = job.previews[index];
      const objectUrl =
        page === 1 && verifiedPreview
          ? URL.createObjectURL(verifiedPreview)
          : undefined;
      if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
      const url =
        objectUrl ??
        (job.preview_page_count
          ? "/admin/api/v1" + jobPath + `/previews/page-${page}.png`
          : required(preview, "job preview page").open_url);
      message.textContent = adminMessage("loadingPreview");
      let attempts = 0;
      img.onload = () => {
        if (!isCurrent()) return;
        img.hidden = false;
        pngSize?.update();
        message.textContent = "";
      };
      img.onerror = () => {
        if (!isCurrent()) return;
        if (!objectUrl && ++attempts < 6) {
          message.textContent = adminMessage("waitingForPreviewGeneration");
          setTimeout(() => {
            if (isCurrent()) img.src = url + "?attempt=" + String(attempts);
          }, 2000);
        } else {
          message.textContent = adminMessage("notAvailableYetThePdfIs");
          retry.hidden = false;
        }
      };
      img.src = url;
      retry.onclick = showPreview;
    }

    async function recoverPreview(url: string, isCurrent: () => boolean) {
      for (let attempt = 0; attempt < 5 && isCurrent(); attempt++) {
        const response = await fetchArtifactResponse(url);
        if (!isCurrent() || (response.status === 503 && attempt < 4)) {
          await response.body?.cancel();
          if (isCurrent())
            await new Promise((resolve) => setTimeout(resolve, 2000));
          continue;
        }
        if (response.status === 409) {
          await response.body?.cancel();
          const current = (await request(jobPath)) as JobDetail;
          if (isCurrent()) await jobDetail(job.id, current);
          return;
        }
        const data = await readArtifact(response);
        const current = (await request(jobPath)) as JobDetail;
        const published = required(
          current.previews.find(
            (a) => a.relative_path === "previews/page-1.png",
          ),
          "first-page preview artifact",
        );
        await verifyArtifact(published, data);
        if (isCurrent())
          await jobDetail(
            job.id,
            current,
            new Blob([data], { type: "image/png" }),
          );
        return;
      }
    }

    prev.onclick = () => {
      index--;
      showPreview();
    };
    next.onclick = () => {
      index++;
      showPreview();
    };
    showPreview();
  }
  async function jobDetail(
    id: string,
    existing?: JobDetail,
    verifiedPreview?: Blob,
  ) {
    const active = document.activeElement,
      saved =
        out.dataset.jobId === id
          ? {
              details: [
                ...out.querySelectorAll<HTMLDetailsElement>("details[id]"),
              ].map((node) => [node.id, node.open] as const),
              logScroll: out.querySelector("#log-view")?.scrollTop || 0,
              preview: Number(
                out.querySelector<HTMLImageElement>("#job-preview")?.dataset
                  .page || 0,
              ),
              focus: active && out.contains(active) ? active.id : null,
            }
          : null;
    const job =
        existing ||
        ((await request("/jobs/" + encodeURIComponent(id))) as JobDetail),
      pdf = job.artifacts.find((a) => a.type === "pdf"),
      log = job.artifacts.find((a) => a.type === "log"),
      errors = job.artifacts.find((a) => a.type === "errors"),
      available = job.artifacts_available,
      hasPreview =
        job.previews.length > 0 || job.preview_recovery !== undefined,
      links = [];
    if (pdf && available)
      links.push(
        '<a class="button" href="' +
          esc(pdf.open_url) +
          ('" target="_blank" rel="noopener">' +
            esc(adminMessage("openPdf")) +
            "</a>"),
        '<button class="secondary" data-download="' +
          esc(pdf.relative_path) +
          ('">' + esc(adminMessage("savePdf")) + "</button>"),
      );
    if (available && job.artifacts.length + job.previews.length)
      links.push(
        '<button class="secondary" id="download-all">' +
          esc(adminMessage("downloadAllAsZip")) +
          "</button>",
      );
    const relation =
      (job.retry_of_job_id
        ? "<p>" +
          esc(adminMessage("retriedFrom")) +
          ' <a href="/admin/jobs/?job=' +
          encodeURIComponent(job.retry_of_job_id) +
          '"><code>' +
          esc(job.retry_of_job_id) +
          "</code></a></p>"
        : "") +
      (job.retries.length
        ? "<p>" +
          esc(adminMessage("retryJobs")) +
          " " +
          job.retries
            .map(
              (x) =>
                '<a href="/admin/jobs/?job=' +
                encodeURIComponent(x.id) +
                '"><code>' +
                esc(x.id) +
                "</code></a>",
            )
            .join(" / ") +
          "</p>"
        : "");
    const expired =
      !available &&
      [
        "succeeded",
        "failed",
        "timeout",
        "canceled",
        "rejected",
        "expired",
      ].includes(job.status)
        ? '<div class="notice warning"><strong>' +
          esc(adminMessage("artifactRetentionHasExpired")) +
          "</strong></div>"
        : "";
    const diagnostics =
      (errors
        ? '<details id="errors-panel" open><summary>' +
          esc(adminMessage("errorsAndWarnings")) +
          '</summary><div id="errors-view" class="diagnostics"><p>' +
          esc(adminMessage("loading")) +
          "</p></div></details>"
        : "") +
      (log
        ? '<details id="log-panel"><summary>' +
          esc(adminMessage("compileLog")) +
          '</summary><pre id="log-view" tabindex="0" role="region" aria-label="' +
          esc(adminMessage("compileLog")) +
          '">' +
          esc(adminMessage("loading")) +
          "</pre></details>"
        : "");
    const artifactRows = [...job.artifacts, ...job.previews];
    out.innerHTML =
      '<div class="page-heading"><div><p><a href="/admin/jobs/">' +
      esc(adminMessage("jobs2")) +
      "</a></p><h1>" +
      esc(adminMessage("conversionResult")) +
      '</h1></div><div class="actions">' +
      links.join("") +
      jobActionButtons(job) +
      "</div></div>" +
      expired +
      section(
        adminMessage("status"),
        '<div class="result-state">' +
          statusBadge(job.status) +
          (job.error_message
            ? '<p class="error-summary">' + esc(jobErrorSummary(job)) + "</p>"
            : "") +
          "</div>" +
          relation,
      ) +
      (hasPreview ? previewSection() : "") +
      section(
        adminMessage("inputAndProcessing"),
        "<p>" +
          esc(adminMessage("retentionDeadline")) +
          " " +
          esc(fmt(job.retention_expires_at)) +
          ('</p><details id="job-technical"><summary>' +
            esc(adminMessage("technicalInformation")) +
            '</summary><dl class="summary-grid"><div><dt>' +
            esc(adminMessage("inputFiles")) +
            "</dt><dd>") +
          (job.source_id
            ? '<a href="/admin/sources/?source=' +
              encodeURIComponent(job.source_id) +
              '"><code>' +
              esc(job.source_id) +
              "</code></a>"
            : "—") +
          ("</dd></div><div><dt>" +
            esc(adminMessage("targetFile")) +
            "</dt><dd><code>") +
          esc(jobDocument(job, true)) +
          ("</code></dd></div><div><dt>" +
            esc(adminMessage("inputSize")) +
            "</dt><dd>") +
          esc(bytes(job.source_size)) +
          ("</dd></div><div><dt>" +
            esc(adminMessage("created")) +
            "</dt><dd>") +
          esc(fmt(job.created_at)) +
          ("</dd></div><div><dt>" +
            esc(adminMessage("started")) +
            "</dt><dd>") +
          esc(fmt(job.started_at)) +
          ("</dd></div><div><dt>" +
            esc(adminMessage("finished")) +
            "</dt><dd>") +
          esc(fmt(job.completed_at)) +
          ("</dd></div><div><dt>" +
            esc(adminMessage("duration")) +
            "</dt><dd>") +
          esc(duration(job.duration_ms)) +
          ("</dd></div><div><dt>" +
            esc(adminMessage("retentionDeadline2")) +
            "</dt><dd>") +
          esc(fmt(job.retention_expires_at)) +
          ("</dd></div></dl><p>" + esc(adminMessage("jobId")) + " <code>") +
          esc(job.id) +
          "</code></p></details>",
      ) +
      (diagnostics ? section(adminMessage("diagnostics"), diagnostics) : "") +
      section(
        adminMessage("artifacts"),
        '<details id="artifact-panel"><summary>' +
          esc(adminMessage("allFilesAndVerificationDetails")) +
          "</summary>" +
          (artifactRows.length
            ? table(
                artifactRows,
                [
                  [adminMessage("file"), "relative_path"],
                  [adminMessage("type"), "type"],
                  [adminMessage("size"), (x) => bytes(x.size)],
                  ["SHA-256", (x) => x.sha256.slice(0, 16) + "…"],
                ],
                (a) =>
                  '<button class="secondary" data-artifact-info="' +
                  esc(a.relative_path) +
                  ('">' +
                    esc(adminMessage("verificationDetails")) +
                    '</button><button class="secondary" data-download="') +
                  esc(a.relative_path) +
                  ('">' + esc(adminMessage("download")) + "</button>") +
                  (a.open_url
                    ? '<a class="button secondary" href="' +
                      esc(a.open_url) +
                      ('" target="_blank" rel="noopener">' +
                        esc(adminMessage("open")) +
                        "</a>")
                    : ""),
              )
            : '<p class="empty">' +
              esc(adminMessage("noArtifactsAvailable")) +
              "</p>") +
          "</details>",
      );
    out.dataset.jobId = id;
    if (saved) {
      for (const [key, open] of saved.details) {
        const node = document.getElementById(key);
        if (node instanceof HTMLDetailsElement) node.open = open;
      }
      if (saved.focus !== null) document.getElementById(saved.focus)?.focus();
    }
    const byPath = new Map(artifactRows.map((a) => [a.relative_path, a]));
    bindAction("[data-download]", (b) =>
      downloadArtifact(
        required(
          byPath.get(required(b.dataset.download, "artifact path")),
          "artifact for download",
        ),
      ),
    );
    const all = document.querySelector<HTMLButtonElement>("#download-all");
    if (all)
      all.onclick = () =>
        downloadAll(job).catch((e: unknown) => {
          err.textContent = e instanceof Error ? e.message : String(e);
        });
    if (hasPreview) bindJobPreview(job, saved?.preview || 0, verifiedPreview);
    bindAction("[data-artifact-info]", (b) =>
      details(
        byPath.get(required(b.dataset.artifactInfo, "artifact details path")),
        adminMessage("fileVerificationDetails"),
      ),
    );
    bindJobMutations();
    if (errors) void loadErrors(errors);
    if (log) void loadLog(log, saved?.logScroll || 0);
    return job;
  }
  async function loadErrors(a: AdminArtifact) {
    const view = requireElement<HTMLElement>(document, "#errors-view");
    try {
      const raw = new TextDecoder().decode(await fetchArtifact(a)),
        value = JSON.parse(raw) as StructuredErrors,
        items = [
          ...(Array.isArray(value.errors) ? value.errors : []),
          ...(Array.isArray(value.warnings) ? value.warnings : []),
        ];
      view.replaceChildren();
      if (!items.length) {
        view.textContent = adminMessage("noStructuredErrors");
        return;
      }
      for (const item of items) {
        const article = document.createElement("article"),
          heading = document.createElement("strong"),
          message = document.createElement("p");
        article.className = "diagnostic";
        heading.textContent = item.file
          ? item.file + (item.line ? ":" + String(item.line) : "")
          : ("type" in item && item.type) || adminMessage("diagnostics");
        message.textContent = item.message || JSON.stringify(item);
        article.append(heading, message);
        view.append(article);
      }
    } catch (e) {
      view.textContent = e instanceof Error ? e.message : String(e);
    }
  }
  async function loadLog(a: AdminArtifact, scrollTop = 0) {
    const view = requireElement<HTMLPreElement>(document, "#log-view");
    try {
      const text = new TextDecoder().decode(await fetchArtifact(a));
      view.textContent =
        text.length > 120000
          ? text.slice(0, 120000) + ("\n\n…" + adminMessage("logPreviewLimit"))
          : text;
      view.scrollTop = scrollTop;
    } catch (e) {
      view.textContent = e instanceof Error ? e.message : String(e);
    }
  }
  async function sources() {
    const params = new URLSearchParams(location.search),
      id = params.get("source");
    if (id && /^source_[a-f0-9]{32}$/.test(id)) {
      await sourceDetail(id);
      return;
    }
    const query = params.get("query") || "",
      sourceApi = new URLSearchParams();
    if (query) sourceApi.set("query", query);
    const cursor = params.get("cursor");
    if (cursor) sourceApi.set("cursor", cursor);
    const d = readPage(
      await request(
        "/sources" + (sourceApi.size ? "?" + sourceApi.toString() : ""),
      ),
      isSourceRow,
      adminMessage("theServerReturnedAnInvalidResponse"),
    );
    out.innerHTML = section(
      "",
      '<form id="source-filter" class="filter-bar"><label>' +
        esc(adminMessage("search")) +
        '<input name="query" type="search" value="' +
        esc(query) +
        ('" placeholder="Source ID / SHA-256"></label><button type="submit">' +
          esc(adminMessage("search")) +
          '</button><a class="button secondary" href="/admin/sources/">' +
          esc(adminMessage("clear2")) +
          '</a><a class="button" href="/admin/render/">' +
          esc(adminMessage("registerInputFiles")) +
          "</a></form>") +
        table(
          d.items,
          [
            ["ID", "id"],
            [adminMessage("status"), "status"],
            [adminMessage("size"), (x) => bytes(x.size)],
            [
              adminMessage("targetFile"),
              (x) => x.entrypoints.join(", ") || "—",
            ],
            [
              adminMessage("convert"),
              (x) => String(x.jobCount ?? x.jobs?.length ?? 0),
            ],
            [adminMessage("retentionDeadline2"), (x) => fmt(x.expires_at)],
          ],
          (x) =>
            '<a class="button secondary" href="/admin/sources/?source=' +
            encodeURIComponent(x.id) +
            ('">' + esc(adminMessage("details")) + "</a>"),
        ) +
        nextPage(d.nextCursor),
    );
    const form = requireElement<HTMLFormElement>(document, "#source-filter");
    form.onsubmit = (e) => {
      e.preventDefault();
      const q = formText(new FormData(form), "query", "").trim();
      location.assign(
        "/admin/sources/" + (q ? "?query=" + encodeURIComponent(q) : ""),
      );
    };
  }
  async function sourceDetail(id: string) {
    const detailParams = new URLSearchParams(location.search);
    detailParams.delete("source");
    const detailQuery = detailParams.size ? "?" + detailParams.toString() : "";
    const [source, targets] = await Promise.all([
      request(
        "/sources/" + encodeURIComponent(id) + detailQuery,
      ) as Promise<SourceDetail>,
      request("/jobs/render-targets") as Promise<{ items: RenderTarget[] }>,
    ]);
    const targetOptions = targets.items
        .filter((x) => x.userId === source.owner_user_id)
        .map(
          (x) =>
            '<option value="' +
            esc(x.apiKeyId) +
            '">' +
            esc(
              x.userLabel +
                " / " +
                x.serviceAccountName +
                " / " +
                x.apiKeyName +
                " (" +
                x.apiKeyId +
                ")",
            ) +
            "</option>",
        )
        .join(""),
      entryOptions = source.entrypoints
        .map((x) => '<option value="' + esc(x) + '">' + esc(x) + "</option>")
        .join("");
    out.innerHTML =
      '<div class="page-heading"><div><p><a href="/admin/sources/">' +
      esc(adminMessage("inputFiles2")) +
      "</a></p><h1>" +
      esc(adminMessage("inputFiles")) +
      '</h1></div><div class="actions"><button id="source-render"' +
      (!entryOptions || !targetOptions ? " disabled" : "") +
      (">" +
        esc(adminMessage("convertThisInput")) +
        '</button><button id="source-ref" class="secondary"') +
      (!targetOptions ? " disabled" : "") +
      (">" +
        esc(adminMessage("issueAReferenceForAiIntegration")) +
        "</button>") +
      (source.deletable
        ? '<button id="source-delete" class="danger">' +
          esc(adminMessage("delete")) +
          "</button>"
        : "") +
      "</div></div>" +
      section(
        adminMessage("overview"),
        '<dl class="details"><dt>' +
          esc(adminMessage("status")) +
          "</dt><dd>" +
          statusBadge(source.status) +
          ("</dd><dt>" + esc(adminMessage("size")) + "</dt><dd>") +
          esc(bytes(source.size)) +
          ("</dd><dt>" +
            esc(adminMessage("retentionDeadline2")) +
            "</dt><dd>") +
          esc(fmt(source.expires_at)) +
          ("</dd></dl><details><summary>" +
            esc(adminMessage("technicalInformation")) +
            '</summary><dl class="details"><dt>' +
            esc(adminMessage("sourceId")) +
            "</dt><dd><code>") +
          esc(source.id) +
          "</code></dd><dt>SHA-256</dt><dd><code>" +
          esc(source.sha256) +
          ("</code></dd><dt>" + esc(adminMessage("created")) + "</dt><dd>") +
          esc(fmt(source.created_at)) +
          ("</dd><dt>" + esc(adminMessage("uploadedAt")) + "</dt><dd>") +
          esc(fmt(source.uploaded_at)) +
          "</dd></dl></details>",
      ) +
      section(
        adminMessage("file"),
        '<ul class="source-tree">' +
          source.paths
            .map((x) => "<li><code>" + esc(x) + "</code></li>")
            .join("") +
          "</ul>",
      ) +
      section(
        adminMessage("relatedConversions"),
        table(
          source.jobs,
          [
            ["ID", "id"],
            [adminMessage("status"), (x) => jobLabel(x.status)],
            [adminMessage("targetFile"), jobDocument],
            [adminMessage("created"), (x) => fmt(x.created_at)],
          ],
          (x) =>
            '<a class="button secondary" href="/admin/jobs/?job=' +
            encodeURIComponent(x.id) +
            ('">' + esc(adminMessage("result")) + "</a>"),
        ) + nextPage(source.jobsNextCursor),
      );
    const render = document.querySelector<HTMLButtonElement>("#source-render");
    if (render)
      render.onclick = () =>
        openSourceRenderDialog(source.id, entryOptions, targetOptions);
    const ref = document.querySelector<HTMLButtonElement>("#source-ref");
    if (ref)
      ref.onclick = () =>
        formDialog({
          title: adminMessage("issueAReferenceForAiIntegration"),
          description: adminMessage("aShortLivedReferenceForPassing"),
          fields:
            "<label>" +
            esc(adminMessage("renderTarget")) +
            '<select name="apiKeyId" autofocus>' +
            targetOptions +
            "</select></label>",
          submitLabel: adminMessage("issue"),
          reload: false,
          onSubmit: (f) =>
            request("/sources/" + source.id + "/source-ref", {
              method: "POST",
              ...jsonBody({ apiKeyId: f.get("apiKeyId") }),
            }),
          afterSuccess: (v) =>
            details(v, adminMessage("inputReferenceForAiIntegration")),
        });
    const del = document.querySelector<HTMLButtonElement>("#source-delete");
    if (del)
      del.onclick = () =>
        confirmDialog({
          title: adminMessage("deleteInputFiles"),
          description: source.id,
          summary:
            '<div class="notice warning">' +
            esc(adminMessage("markTheStoredInputFileFor")) +
            "</div>",
          submitLabel: adminMessage("delete"),
          danger: true,
          reload: false,
          onSubmit: () =>
            request("/sources/" + source.id, { method: "DELETE" }),
          afterSuccess: () => location.assign("/admin/sources/"),
        });
  }

  return { jobs, sources };
}
