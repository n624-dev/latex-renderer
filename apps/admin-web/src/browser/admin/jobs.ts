import {
  isRetention,
  record,
  isString,
  isBoolean,
  optional,
  nullable,
  arrayOf,
  strings,
  isNumber,
} from "./response-fields.js";
import {
  defaultPreviewDpi,
  previewResolutionLimits,
  previewResolutionModes,
} from "@latex-renderer/contracts/preview-resolution-limits";
import { retentionLabel } from "@latex-renderer/shared/retention-labels";
import {
  splitWarnings,
  publicRenderMessage,
} from "@latex-renderer/contracts/render-messages";
import {
  downloadPicker,
  reviewedBufferLimit,
  reviewedDownload,
} from "./reviewed-download.js";
import { browserFetch } from "../request-error.js";
import { jobFailure } from "../job-failure.js";
import { dateHtml, formatDate, formatEngine, formatBytes } from "../format.js";
import { runBoundedBatch } from "../render/batch.js";
import { statusBadge as badge } from "../status.js";
import type {
  JobRetryResponse,
  JobStages,
  PreviewRecovery,
  PreviewResolutionLimits,
  PreviewSize,
  PreviewVariant,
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
import { createStatusInterval } from "@latex-renderer/client-core/status-interval";
import { texErrorHtml, texErrorKey } from "../errors.js";
import { escape } from "../html.js";
import {
  showReference,
  refreshDaily,
  dailyHeader,
  dailyList,
  searchForm,
  watchDaily,
  rowMenu,
  shortId,
  listDate,
  copyText,
  busyField,
  blockDialog,
} from "./view.js";
import { pngSizeControl } from "../png-size.js";
import { hasText, readPage } from "./list-responses.js";
import type { AdminInput, AdminView } from "./view.js";
import { formText, requireElement, required } from "./view.js";

interface AdminArtifact {
  type: string;
  relative_path: string;
  size: number | string;
  sha256: string;
  content_type?: string;
  download_url?: string;
  open_url: string | null;
}

export interface JobRow {
  user_id?: string;
  user_display_name?: string;
  job_user_name?: string | null;
  job_user_deleted?: boolean;
  error_code?: string | null;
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
  contentAccess?: boolean;
  started_at: string | null;
  completed_at: string | null;
  duration_ms: number | null;
  retention?: import("@latex-renderer/contracts").Retention;
  retention_expires_at: string | null;
  retry_of_job_id: string | null;
  retries: { id: string }[];
  error_code: string | null;
  error_message: string | null;
  artifacts_available: boolean;
  artifacts: AdminArtifact[];
  previews: (AdminArtifact & { open_url: string })[];
  preview_page_count?: number;
  preview_page_sizes?: (PreviewSize | null)[];
  preview_limits?: PreviewResolutionLimits;
  preview_variants?: PreviewVariant[];
  preview_recovery?: PreviewRecovery & { retryUrl: string | null };
}

interface SourceRow {
  id: string;
  status: string;
  size: number;
  entrypoints: string[];
  jobCount?: number;
  jobs?: unknown[];
  retention?: import("@latex-renderer/contracts").Retention;
  expires_at: string | null;
}

const stages = (s: unknown) =>
  record(s) &&
  hasText(s.pdf, "status") &&
  record(s.svg) &&
  isString(s.svg.status) &&
  Number.isSafeInteger(s.svg.attempt);

const artifact = (v: unknown) =>
  record(v) &&
  hasText(v, "type", "relative_path", "sha256") &&
  (isNumber(v.size) ||
    (isString(v.size) &&
      /^\d+$/.test(v.size) &&
      Number.isSafeInteger(Number(v.size)))) &&
  nullable(v.open_url, isString) &&
  optional(v.content_type, isString) &&
  optional(v.download_url, isString) &&
  (isString(v.download_url) || isString(v.open_url));
const relatedJob = (v: unknown) =>
  record(v) &&
  hasText(v, "id", "status", "created_at") &&
  nullable(v.entrypoint, isString) &&
  nullable(v.engine, isString) &&
  nullable(v.error_code, isString) &&
  optional(v.stages, stages);
export const isJobRow = (v: unknown): v is JobRow =>
  record(v) &&
  relatedJob(v) &&
  nullable(v.user_id, isString) &&
  nullable(v.user_display_name, isString) &&
  nullable(v.job_user_name, isString) &&
  optional(v.job_user_deleted, isBoolean) &&
  nullable(v.source_id, isString) &&
  optional(v.source_size, isNumber) &&
  optional(v.artifacts_available, isBoolean) &&
  optional(
    v.artifacts,
    arrayOf((x) => hasText(x, "relative_path")),
  );
export const isSourceRow = (v: unknown): v is SourceRow =>
  record(v) &&
  hasText(v, "id", "status") &&
  strings(v.entrypoints) &&
  isNumber(v.size) &&
  optional(v.jobCount, isNumber) &&
  optional(v.jobs, Array.isArray) &&
  nullable(v.expires_at, isString) &&
  optional(v.retention, isRetention);

const resolution = (x: unknown) =>
  record(x) &&
  previewResolutionModes.some((mode) => mode === x.mode) &&
  isNumber(x.value);
export function isJobDetail(v: unknown): v is JobDetail {
  return (
    record(v) &&
    isJobRow(v) &&
    isNumber(v.source_size) &&
    isBoolean(v.artifacts_available) &&
    optional(v.contentAccess, isBoolean) &&
    [
      "started_at",
      "completed_at",
      "retention_expires_at",
      "retry_of_job_id",
      "error_message",
    ].every((k) => nullable(v[k], isString)) &&
    nullable(v.duration_ms, isNumber) &&
    optional(v.retention, isRetention) &&
    arrayOf((x) => hasText(x, "id"))(v.retries) &&
    arrayOf(artifact)(v.artifacts) &&
    arrayOf((x) => artifact(x) && hasText(x, "open_url"))(v.previews) &&
    optional(
      v.preview_page_count,
      (n) => isNumber(n) && Number.isInteger(n) && n > 0 && n <= 100,
    ) &&
    optional(
      v.preview_page_sizes,
      arrayOf(
        (x) =>
          x === null ||
          (record(x) &&
            isNumber(x.width) &&
            x.width > 0 &&
            isNumber(x.height) &&
            x.height > 0),
      ),
    ) &&
    optional(
      v.preview_limits,
      (x) =>
        record(x) &&
        Object.entries(previewResolutionLimits).every(([key, maximum]) => {
          const value = x[key];
          return (
            isNumber(value) &&
            Number.isInteger(value) &&
            value >= (key === "maxDpi" ? defaultPreviewDpi : 1) &&
            value <= maximum
          );
        }),
    ) &&
    optional(
      v.preview_variants,
      arrayOf(
        (x) =>
          record(x) &&
          isNumber(x.page) &&
          isNumber(x.pixelWidth) &&
          isNumber(x.pixelHeight) &&
          resolution(x.resolution),
      ),
    ) &&
    optional(
      v.preview_recovery,
      (x) =>
        record(x) &&
        x.page === 1 &&
        (x.state === "missing" || x.state === "failed") &&
        isBoolean(x.retryable) &&
        (x.errorCode === null || isString(x.errorCode)) &&
        (x.retryUrl === null || isString(x.retryUrl)),
    )
  );
}
export function isSourceDetail(v: unknown): v is SourceDetail {
  return (
    record(v) &&
    isSourceRow(v) &&
    optional(v.contentAccess, isBoolean) &&
    optional(v.owner_user_id, isString) &&
    isString(v.sha256) &&
    optional(v.created_at, isString) &&
    nullable(v.uploaded_at, isString) &&
    strings(v.paths) &&
    arrayOf(relatedJob)(v.jobs) &&
    nullable(v.jobsNextCursor, isString) &&
    isBoolean(v.deletable)
  );
}

/** Names an input by its usual main file, so a book with many TeX files keeps
 * one short line. The detail page lists every file. */
function sourceName(
  adminMessage: AdminInput["adminMessage"],
  { id, entrypoints }: SourceRow,
) {
  const name = entrypoints.includes("main.tex") ? "main.tex" : entrypoints[0];
  if (name === undefined) return id;
  return entrypoints.length === 1
    ? name
    : adminMessage("dailyMoreFiles", {
        name,
        count: entrypoints.length - 1,
      });
}

interface SourceDetail extends SourceRow {
  contentAccess?: boolean;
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

type RenderTarget = Omit<
  import("../admin-render/api.js").AdminRenderTarget,
  "serviceAccountId"
>;

export const isRenderTarget = (v: unknown): v is RenderTarget =>
  hasText(
    v,
    "apiKeyId",
    "apiKeyName",
    "userId",
    "serviceAccountName",
    "userLabel",
  ) &&
  v.apiKeyId.length > 0 &&
  v.userId.length > 0;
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

export function jobState(
  t: AdminInput["adminMessage"],
  job: Pick<JobRow, "status" | "stages" | "error_code">,
  detail = false,
) {
  const partial =
    job.stages?.pdf.status === "succeeded" &&
    ["failed", "timeout", "canceled"].includes(job.stages.svg.status);
  const reason =
    !detail && job.status === "failed" && job.error_code
      ? '<br><span class="small muted">' +
        escape(
          job.error_code === "LATEX_COMPILE_FAILED"
            ? t("dailyTexError")
            : t(jobFailure(job.error_code, job.status)),
        ) +
        "</span>"
      : "";
  return partial
    ? badge(
        "partial",
        t("partialSuccess") +
          " (SVG " +
          adminJobLabel(t, job.stages?.svg.status ?? "failed") +
          ")",
      )
    : badge(
        job.status,
        job.status === "running"
          ? t("dailyRunning")
          : adminJobLabel(t, job.status),
      ) + reason;
}

function jobUser(job: JobRow, t: AdminInput["adminMessage"]) {
  if (job.job_user_deleted === true) return escape(t("deleted"));
  if (job.job_user_name !== undefined)
    return escape(job.job_user_name?.trim() || t("unknown"));
  const name = job.user_display_name?.trim();
  if (name) return escape(name);
  const id = job.user_id;
  const unknown = escape(t("unknown"));
  return id?.trim()
    ? `<span data-user="${escape(id)}">${unknown}</span>`
    : unknown;
}

export function jobTable(
  t: AdminInput["adminMessage"],
  items: JobRow[],
  locale: string,
  actions?: (job: JobRow) => string,
  afterUpdate?: () => void,
) {
  const list = dailyList(
    t,
    items,
    [
      ...(actions
        ? [
            [
              t("select"),
              "pick",
              (job: JobRow) =>
                `<label class="check"><input type="checkbox" data-select="${escape(job.id)}" aria-label="${escape(t("selectRow", { id: job.id }))}"></label>`,
              "pick",
            ] as const,
          ]
        : []),
      [
        t("document"),
        "main",
        (job) =>
          `<a href="/admin/jobs/?job=${encodeURIComponent(job.id)}">${escape(job.entrypoint || job.id)}</a>`,
      ],
      [t("status"), "", (job) => jobState(t, job), "job-status"],
      [t("user"), "sub named job-user", (job) => jobUser(job, t), "job-user"],
      [
        t("dailyEngine"),
        "sub hide",
        (job) => escape(formatEngine(job.engine ?? "—")),
        "job-engine",
      ],
      [
        t("inputSize"),
        "sub r hide num",
        (job) => formatBytes(job.source_size),
        "r job-size",
      ],
      ...(actions
        ? [
            [
              t("jobId2"),
              "sub hide jid",
              (job: JobRow) => shortId(job.id),
            ] as const,
          ]
        : []),
      [
        t("created"),
        "sub when num",
        (job) =>
          `<time datetime="${escape(job.created_at)}">${escape(formatDate(job.created_at, locale))}</time>`,
        "job-created",
      ],
      ...(actions
        ? [[t("actions"), "act", actions, "job-actions"] as const]
        : []),
    ],
    {
      classes: "jobs",
      newLabel: "dailyNewJobs",
      ...(afterUpdate ? { afterUpdate } : {}),
    },
  );
  return list;
}

// Older responses only identify the owner. Never overwrite a resolved credential label.
export function legacyJobNames(
  request: AdminInput["request"],
  out: HTMLElement,
) {
  const names = new Map<string, { name: string; expiresAt: number }>();
  let pending = Promise.resolve();
  async function fill() {
    if (!("ownerDocument" in out)) return;
    const cells = new Map<string, HTMLElement[]>();
    for (const cell of out.querySelectorAll<HTMLElement>("[data-user]")) {
      const id = cell.dataset.user;
      if (!id) continue;
      const group = cells.get(id) ?? [];
      group.push(cell);
      cells.set(id, group);
    }
    await runBoundedBatch([...cells], 6, async ([id, group]) => {
      if (!out.isConnected) return;
      let cached = names.get(id);
      if (!cached || cached.expiresAt <= Date.now()) {
        const user = await request("/users/" + encodeURIComponent(id), {
          headers: {
            "X-Background-Refresh": "1",
            "X-Requested-With": "XMLHttpRequest",
          },
          redirect: "error",
        }).catch(() => null);
        if (
          hasText(user, "display_name", "id") &&
          user.id === id &&
          user.display_name.trim()
        ) {
          cached = {
            name: user.display_name,
            expiresAt: Date.now() + 5 * 60_000,
          };
          names.set(id, cached);
        }
      }
      const name = cached?.name;
      if (name)
        for (const cell of group)
          if (
            cell.isConnected &&
            cell.dataset.user === id &&
            cell.textContent !== name &&
            !busyField(cell)
          )
            cell.textContent = name;
    });
  }
  // A list refresh can arrive while the previous page is still resolving.
  return () => (pending = pending.then(fill));
}

function deadlineHtml(
  value: string | null | undefined,
  retention: Parameters<typeof retentionLabel>[0],
) {
  const stamp =
    !retention || retention.state === "timed" ? listDate(value) : "";
  return dateHtml(stamp, (date) =>
    [date, retentionLabel(retention, document.documentElement.lang)]
      .filter(Boolean)
      .join(": "),
  );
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
  openAdminDialog,
  out,
  request,
  section,
  table,
}: AdminView) {
  const invalid = adminMessage("theServerReturnedAnInvalidResponse");
  function readJob(value: unknown, id: string) {
    if (!isJobDetail(value) || value.id !== id) throw new Error(invalid);
    return value;
  }
  function readSource(value: unknown, id: string) {
    if (!isSourceDetail(value) || value.id !== id) throw new Error(invalid);
    return value;
  }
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
  const names = legacyJobNames(request, out);
  // Kept while the same Job is refreshed.
  let pngSize: ReturnType<typeof pngSizeControl> | undefined;
  const jobLabel = (status: string) =>
    status === "running"
      ? adminMessage("dailyRunning")
      : adminJobLabel(adminMessage, status);
  function duration(ms: number | null | undefined) {
    if (ms == null) return "—";
    const locale = document.documentElement.lang || "en";
    const [value, unit] =
      ms < 1000
        ? [ms, "millisecond"]
        : ms < 60000
          ? [ms / 1000, "second"]
          : [ms / 60000, "minute"];
    // Japanese narrow units can be "m" and "s", while short units add a space.
    if (locale === "ja" && unit !== "millisecond") {
      const amount = new Intl.NumberFormat(locale, {
        maximumFractionDigits: 1,
      }).format(value);
      return amount + adminMessage(unit === "minute" ? "min" : "s");
    }
    return new Intl.NumberFormat(locale, {
      style: "unit",
      unit,
      maximumFractionDigits: 1,
      unitDisplay: /^(ja|zh|ko)/.test(locale) ? "narrow" : "short",
    }).format(value);
  }
  // A queued Job waiting for host resources stores a language-neutral record.
  const jobErrorSummary = (job: JobDetail) =>
    job.status === "queued" && job.error_code === "HOST_RESOURCE_WAIT"
      ? describeHostResourceWait(
          job.error_message,
          adminMessage,
          document.documentElement.lang || "en",
        )
      : (job.error_message ?? "");
  const statusBadge = (status: string) =>
    status === "ready"
      ? badge("active", adminMessage("dailyReady"))
      : badge(status, jobLabel(status));
  function openSourceRenderDialog(
    sourceId: string,
    entryOptions: string,
    targetOptions: string,
  ) {
    const engineLabel = document.body.dataset.renderEngineLabel ?? "Engine";
    // Sending the same choices again after a lost reply must not start another Job.
    let sent: { body: string; key: string } | undefined;
    const dialog = formDialog({
      title: adminMessage("convertInputFiles"),
      description: sourceId,
      fields: `<label>${esc(adminMessage("targetFile"))}<select name="entrypoint" autofocus>${entryOptions}</select></label>
      <label>${esc(engineLabel)}<select name="engine"><option value="lualatex">LuaLaTeX</option></select></label>
<label>${esc(adminMessage("renderingKey"))}<select name="apiKeyId">${targetOptions}</select></label><label class="check"><input name="svg" type="checkbox">${esc(adminMessage("includeSvgOutput"))}</label>`,
      submitLabel: adminMessage("startRendering"),
      reload: false,
      onSubmit: (form) => {
        const body = JSON.stringify({
          entrypoint: form.get("entrypoint"),
          apiKeyId: form.get("apiKeyId"),
          engine: form.get("engine"),
          outputs: form.has("svg") ? ["pdf", "svg"] : ["pdf"],
        });
        if (sent?.body !== body) sent = { body, key: crypto.randomUUID() };
        return request(`/sources/${encodeURIComponent(sourceId)}/render`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": sent.key,
          },
          body,
        }) as Promise<SourceRenderResponse>;
      },
      afterSuccess: (result) =>
        location.assign(`/admin/jobs/?job=${encodeURIComponent(result.jobId)}`),
    });
    const select = requireElement<HTMLSelectElement>(
      dialog,
      'select[name="engine"]',
    );
    void fetchRenderCapabilities()
      .then((capabilities) => {
        if (dialog.open) {
          const support = populateRenderEngines(select, capabilities);
          const svg = requireElement<HTMLInputElement>(dialog, "[name=svg]");
          const update = () => {
            svg.disabled = support.get(select.value) === false;
          };
          select.onchange = update;
          update();
        }
      })
      .catch(() => {
        // Keep LuaLaTeX available if Runtime discovery fails.
      });
  }

  function fetchArtifactResponse(url: string) {
    return browserFetch(url, { credentials: "same-origin", cache: "no-store" });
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
    const url = a.download_url ?? a.open_url;
    if (!url) throw new Error(invalid);
    return verifyArtifact(
      a,
      await readArtifact(await fetchArtifactResponse(url)),
    );
  }
  function saveBytes(
    data: Uint8Array<ArrayBuffer>,
    name: string,
    type = "application/octet-stream",
  ) {
    saveBlob(new Blob([data], { type }), name);
  }
  function saveBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob),
      link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function reviewDownload(
    resource: "jobs" | "sources",
    id: string,
    name: string,
    selection: Record<string, unknown>,
    size?: number,
  ) {
    const filename = name.split("/").at(-1) ?? name;
    const fallback = !downloadPicker();
    // Job ZIPs also contain the manifest and ZIP headers. Individual Source
    // entries have no size in the listing, even when the ZIP size is known.
    const bundle = resource === "jobs";
    const tooLarge =
      fallback &&
      size !== undefined &&
      (bundle ? size >= reviewedBufferLimit : size > reviewedBufferLimit);
    const amount =
      size === undefined
        ? adminMessage("unknown")
        : (bundle ? "> " : "") +
          (size % (1024 * 1024) === 0
            ? bytes(size)
            : new Intl.NumberFormat(
                document.documentElement.lang || undefined,
              ).format(size) + " B");
    const summary =
      `<p><code>${esc(id)}</code></p><p>${esc(name)}</p><p>${esc(adminMessage("size"))} ${esc(amount)}</p>` +
      (fallback
        ? `<p class="notice${tooLarge ? " warn" : ""}">${esc(adminMessage("reviewedDownloadLimit"))}</p>`
        : "");
    if (tooLarge) {
      openAdminDialog(adminMessage("dailySizeLimit"), summary);
      return;
    }
    confirmDialog({
      title: adminMessage("download"),
      summary,
      reason: true,
      reload: false,
      submitLabel: adminMessage("download"),
      onSubmit: (form) =>
        reviewedDownload(
          filename,
          () =>
            request(
              "/" + resource + "/" + encodeURIComponent(id) + "/download",
              {
                method: "POST",
                download: true,
                redirect: "error",
                ...jsonBody({ ...selection, reason: formText(form, "reason") }),
              },
            ),
          adminMessage,
        ),
      afterSuccess: (blob) => {
        if (blob) saveBlob(blob, filename);
      },
    });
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
  const svgRetryAvailable = (job: JobRow) =>
    job.stages?.pdf.status === "succeeded" &&
    ["failed", "timeout", "canceled"].includes(job.status) &&
    ["failed", "timeout", "canceled"].includes(job.stages.svg.status) &&
    job.stages.svg.attempt < 8 &&
    job.artifacts_available !== false;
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
    const retry = svgRetryAvailable(job);
    const logs = job.artifacts?.some(
      (a) => a.relative_path === "svg/compile.log",
    );
    return (
      '<span class="small">' +
      esc(label) +
      "</span>" +
      (retry
        ? '<button class="item" data-j-svg-retry="' +
          esc(job.id) +
          ('">' + esc(adminMessage("retrySvgOnly")) + "</button>")
        : "") +
      (logs
        ? '<button class="item" data-j-svg-log="' +
          esc(job.id) +
          ('">' + esc(adminMessage("getSvgLog")) + "</button>")
        : "")
    );
  }
  function bindSvgRetryMutations() {
    bindAction("[data-j-svg-retry]", async (b) => {
      const id = required(b.dataset.jSvgRetry, "SVG retry job ID");
      // The list has stage metadata only. Check retention before confirmation.
      const details = readJob(
        await request("/jobs/" + encodeURIComponent(id)),
        id,
      );
      if (!b.isConnected) return;
      if (!details.artifacts_available)
        throw new Error(adminMessage("artifactRetentionHasExpired"));
      if (details.id !== id || !svgRetryAvailable(details))
        throw new Error(adminMessage("dailyChanged"));
      const key = crypto.randomUUID();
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
                "Idempotency-Key": key,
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
      });
    });
    bindAction("[data-j-svg-log]", async (b) => {
      const id = required(b.dataset.jSvgLog, "SVG log job ID");
      const job = readJob(await request("/jobs/" + encodeURIComponent(id)), id);
      const log = job.artifacts.find(
        (a) => a.relative_path === "svg/compile.log",
      );
      if (!log) throw new Error(adminMessage("svgLogUnavailable"));
      saveBytes(await fetchArtifact(log), "svg-compile.log", log.content_type);
    });
  }
  function jobActionButtons(job: JobRow) {
    return (
      svgStageActions(job) +
      (jobActive.has(job.status)
        ? '<button class="item" data-j-cancel="' +
          esc(job.id) +
          ('">' + esc(adminMessage("cancelJob")) + "</button>")
        : "") +
      (jobTerminal.has(job.status) && job.source_id
        ? '<button class="item" data-j-retry="' +
          esc(job.id) +
          ('">' + esc(adminMessage("retryWithTheSameInput")) + "</button>")
        : "") +
      (jobTerminal.has(job.status)
        ? '<button class="item danger" data-j-delete="' +
          esc(job.id) +
          ('">' + esc(adminMessage("delete")) + "</button>")
        : "")
    );
  }
  // Compare every visible row, including unselected jobs and resolved legacy names.
  function markDuplicates() {
    if (document.querySelector("dialog[open] .job-selection")) return;
    const groups = new Map<string, HTMLTableRowElement[]>();
    for (const row of out.querySelectorAll<HTMLTableRowElement>(
      ".jobs tbody tr:not([data-removed])",
    )) {
      const key = JSON.stringify(
        [".main a", ".when", ".job-user"].map((selector) =>
          row
            .querySelector(selector)
            ?.textContent.trim()
            .replace(/\s+/g, " ")
            .normalize(),
        ),
      );
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      for (const row of group) {
        const cell = requireElement(row, ".main");
        const marker = cell.querySelector(".result-number");
        if (group.length === 1) marker?.remove();
        else {
          const number =
            marker ?? cell.appendChild(document.createElement("span"));
          if (!marker) number.className = "result-number muted";
          const text = "#" + String(row.sectionRowIndex + 1);
          if (number.textContent !== text) number.textContent = text;
        }
      }
    }
  }

  function deletionSummary(rows: HTMLTableRowElement[]) {
    const warning = `<div class="notice warn" data-icon="warning">${esc(adminMessage("markTheInputAndArtifactsFor"))}</div>`;
    if (!rows.length) return warning;
    markDuplicates();
    return (
      warning +
      `<ul class="attributes job-selection">${rows
        .map((row) => {
          const time = requireElement<HTMLTimeElement>(row, ".when time");
          const marker = row.querySelector(".result-number")?.textContent;
          return `<li><div><bdi>${esc(requireElement(row, ".main a").textContent)}</bdi>${marker ? ` <span class="result-number muted">${esc(marker)}</span>` : ""}<div class="small muted job-owner" dir="auto">${esc(requireElement(row, ".job-user").textContent)}</div></div><span><time datetime="${esc(time.dateTime)}">${esc(time.textContent)}</time></span></li>`;
        })
        .join("")}</ul>`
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
    bindAction("[data-j-retry]", (b) => {
      const key = crypto.randomUUID();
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
              "Idempotency-Key": key,
            },
            body: "{}",
          }) as Promise<JobRetryResponse | null>,
        afterSuccess: (v) => {
          if (v?.id)
            location.assign("/admin/jobs/?job=" + encodeURIComponent(v.id));
        },
      });
    });
    bindAction("[data-j-delete]", (b) => {
      const row = b.closest<HTMLTableRowElement>("tr[data-row]");
      if (row && row.dataset.row !== b.dataset.jDelete) return;
      const dialog = confirmDialog({
        title: adminMessage("deleteJob"),
        description: row ? "" : b.dataset.jDelete,
        summary: deletionSummary(row ? [row] : []),
        submitLabel: adminMessage("delete"),
        danger: true,
        successMessage: adminMessage("deletionRequested"),
        onSubmit: () =>
          request("/jobs/" + String(b.dataset.jDelete), { method: "DELETE" }),
      });
      if (row) dialog.addEventListener("close", markDuplicates, { once: true });
    });
  }
  async function jobs() {
    const params = new URLSearchParams(location.search),
      requested = params.get("job");
    if (requested && /^job_[a-f0-9]{32}$/.test(requested)) {
      dailyHeader(out, "", true);
      await jobDetail(requested);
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
    const path = "/jobs" + (api.size ? "?" + api.toString() : "");
    const parse = (value: unknown) => {
      const page = readPage(value, isJobRow, invalid);
      const total = record(value) ? value.total : undefined;
      if (total !== undefined && !isNumber(total)) throw new Error(invalid);
      return { ...page, total };
    };
    const d = parse(await request(path));
    const total = d.total;
    const filter = `<label class="field"><span>${esc(adminMessage("status"))}</span><select class="input" name="status"><option value="">${esc(adminMessage("all"))}</option>${[...jobActive, ...jobTerminal].map((v) => `<option value="${v}" ${status === v ? "selected" : ""}>${esc(jobLabel(v))}</option>`).join("")}</select></label>`;
    dailyHeader(
      out,
      `<a data-primary class="btn primary" href="/app/">${esc(adminMessage("newJob"))}</a>`,
    );
    const list = jobTable(
      adminMessage,
      d.items,
      document.documentElement.lang,
      (job) =>
        rowMenu(
          adminMessage,
          (job.entrypoint || job.id) +
            " (" +
            listDate(job.created_at) +
            (job.entrypoint ? ", " + job.id : "") +
            ")",
          sourceLink(job) +
            `<button class="item" data-copy-job="${esc(job.id)}">${esc(adminMessage("copyId"))}</button><hr>` +
            jobActionButtons(job),
        ),
      markDuplicates,
    );
    out.innerHTML =
      searchForm(
        adminMessage,
        "job",
        query,
        adminMessage("jobIdInputIdDocumentName"),
        filter,
        !!(status || query || sourceId),
      ) +
      `<div class="actions job-selection-actions"><button class="quiet" id="select-all">${esc(adminMessage("selectAll"))}</button><button class="quiet" id="select-none">${esc(adminMessage("deselectAll"))}</button><button class="danger" id="delete-selected" hidden></button></div>${list.html}${nextPage(d.nextCursor, `<span id="jobs-total" class="muted small num">${typeof total === "number" ? esc(adminMessage("itemCount", { count: total })) : ""}</span>`)}`;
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
    bindAction("[data-copy-job]", (b) =>
      copyText(b, String(b.dataset.copyJob), adminMessage),
    );
    if (!("ownerDocument" in out)) return;
    const resolveNames = () => {
      if (out.querySelector("[data-user]")) void names().then(markDuplicates);
    };
    markDuplicates();
    resolveNames();
    const selected = () => [
      ...out.querySelectorAll<HTMLInputElement>(
        "[data-select]:enabled:checked",
      ),
    ];
    const remove = requireElement<HTMLButtonElement>(out, "#delete-selected");
    const sync = () => {
      const count = selected().length;
      remove.hidden = !count;
      remove.disabled = count > 100;
      const label = adminMessage(
        count === 1 ? "deleteSelectedJob" : "deleteSelectedJobs",
        { count },
      );
      if (remove.textContent !== label) remove.textContent = label;
    };
    out.onchange = sync;
    for (const all of [true, false])
      requireElement<HTMLButtonElement>(
        out,
        all ? "#select-all" : "#select-none",
      ).onclick = () => {
        for (const box of out.querySelectorAll<HTMLInputElement>(
          "[data-select]:enabled",
        ))
          box.checked = all;
        sync();
      };
    remove.onclick = () => {
      const boxes = selected(),
        ids = boxes.map((box) => String(box.dataset.select));
      if (!ids.length || ids.length > 100) return;
      const rows = boxes.map((box) =>
        required(box.closest<HTMLTableRowElement>("tr[data-row]"), "job row"),
      );
      if (rows.some((row, i) => row.dataset.row !== ids[i])) return;
      const dialog = confirmDialog({
        title: adminMessage(
          ids.length === 1 ? "deleteOneJob" : "markJobsForDeletion",
          { count: ids.length },
        ),
        summary: deletionSummary(rows),
        danger: true,
        reload: false,
        submitLabel: adminMessage("delete"),
        onSubmit: () =>
          request("/jobs/bulk-delete", {
            method: "POST",
            ...jsonBody({ ids }),
          }) as Promise<{
            accepted: string[];
            rejected: { id: string; message: string }[];
          }>,
        afterSuccess: (result) => {
          for (const box of boxes)
            if (result.accepted.includes(String(box.dataset.select)))
              box.checked = false;
          sync();
          const failures = ids
            .filter((id) => !result.accepted.includes(id))
            .map(
              (id) =>
                `<dt>${esc(id)}</dt><dd>${esc(
                  result.rejected.find((x) => x.id === id)?.message ??
                    adminMessage("couldNotVerifyStatus"),
                )}</dd>`,
            )
            .join("");
          err.innerHTML = failures ? `<dl class="kv">${failures}</dl>` : "";
          if (result.accepted.length)
            requireElement<HTMLElement>(document, "#success").textContent =
              adminMessage("bulkDeletionRequested");
          refreshDaily();
        },
      });
      dialog.dataset.rows = ids.join(",");
      dialog.addEventListener("close", markDuplicates, { once: true });
    };
    watchDaily(out, adminMessage, {
      mode: "list",
      sources: [
        {
          url: "/admin/api/v1" + path,
          unchanged: resolveNames,
          change(value) {
            const page = parse(value);
            const updated = list.update(
              page.items,
              !status &&
                !cursor &&
                !query &&
                !sourceId &&
                !page.nextCursor &&
                !d.nextCursor,
            );
            sync();
            resolveNames();
            const count = page.total;
            if (typeof count === "number") {
              const field = requireElement<HTMLElement>(out, "#jobs-total");
              if (busyField(field)) return false;
              field.textContent = adminMessage("itemCount", { count });
            }
            return updated;
          },
        },
      ],
    });
  }
  function sourceLink(job: JobRow, style = "item") {
    return job.source_id
      ? `<a class="${style}" href="/admin/sources/?source=${encodeURIComponent(job.source_id)}">${esc(adminMessage("dailyOpenSource"))}</a>`
      : "";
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

  let previewGeneration = 0;
  let previewJob: JobDetail;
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
    previewJob = job;
    if (job.preview_page_count) {
      if (pngSize?.element.dataset.jobId !== job.id) {
        const image = () => out.querySelector<HTMLImageElement>("#job-preview");
        pngSize = pngSizeControl({
          message: adminMessage,
          fetcher: (...args) => browserFetch(...args),
          jobUrl: "/admin/api/v1" + jobPath,
          page: () => Number(image()?.dataset.page ?? 0) + 1,
          pageSize: () =>
            previewJob.preview_page_sizes?.[Number(image()?.dataset.page ?? 0)],
          limitsForJob: () => previewJob.preview_limits,
          savedSizes: () => previewJob.preview_variants,
          defaultSize: () => {
            const shown = image();
            return shown && !shown.hidden && shown.naturalWidth > 0
              ? { width: shown.naturalWidth, height: shown.naturalHeight }
              : undefined;
          },
        });
        pngSize.element.dataset.jobId = job.id;
      }
      if (!pngSize.element.isConnected)
        requireElement<HTMLElement>(out, "#png-size-slot").append(
          pngSize.element,
        );
    }
    let index = Math.min(savedIndex, count - 1);
    const generation = ++previewGeneration;
    let previewToken = 0;

    function showPreview() {
      const token = ++previewToken;
      const isCurrent = () =>
        generation === previewGeneration &&
        token === previewToken &&
        img.isConnected;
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
        if (
          !isCurrent() ||
          (response.status === 503 &&
            response.headers.get("X-Renderer-Error") !== "LOCKDOWN" &&
            attempt < 4)
        ) {
          await response.body?.cancel();
          if (isCurrent())
            await new Promise((resolve) => setTimeout(resolve, 2000));
          continue;
        }
        if (response.status === 409) {
          await response.body?.cancel();
          const current = readJob(await request(jobPath), job.id);
          if (isCurrent()) await jobDetail(job.id, current);
          return;
        }
        const data = await readArtifact(response);
        const current = readJob(await request(jobPath), job.id);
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
  let displayedJob = "",
    displayedPreview = "",
    displayedLogs = "";
  async function jobDetail(
    id: string,
    existing?: JobDetail,
    verifiedPreview?: Blob,
  ) {
    const slot = (id: string) => requireElement<HTMLElement>(out, "#" + id);
    const job =
        existing ||
        readJob(await request("/jobs/" + encodeURIComponent(id)), id),
      pdf = job.artifacts.find((a) => a.type === "pdf"),
      log = job.artifacts.find((a) => a.type === "log"),
      errors = job.artifacts.find((a) => a.type === "errors"),
      available = job.artifacts_available,
      hasPreview =
        job.previews.length > 0 || job.preview_recovery !== undefined,
      links = [];
    if (pdf && available)
      links.push(
        pdf.open_url
          ? '<a class="button" href="' +
              esc(pdf.open_url) +
              ('" target="_blank" rel="noopener">' +
                esc(adminMessage("openPdf")) +
                "</a>")
          : "",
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
    if (
      job.contentAccess &&
      available &&
      job.source_id &&
      job.artifacts.length + job.previews.length
    )
      links.push(
        `<button class="secondary" id="download-bundle">${esc(adminMessage("contentBundle"))}</button>`,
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
    const artifactRows = [...job.artifacts, ...job.previews];
    if (!existing) {
      displayedPreview = displayedLogs = "";
      out.innerHTML = `<div class="head"><div><a class="crumb" data-icon="back" href="/admin/jobs/">${esc(adminMessage("jobs"))}</a><h1>${esc(job.entrypoint || job.id)}</h1><div class="meta"><span id="job-state" role="status"></span><span id="job-user"></span><time>${esc(fmt(job.created_at))}</time></div></div><div id="job-actions" class="actions"></div></div>
      <div class="job-result"><div class="stack"><div id="job-message"></div><div id="errors-view"></div><div id="job-paper"></div></div>
      <div class="stack"><h2>${esc(adminMessage("jobDetails"))}</h2><dl class="kv" id="job-info"></dl><div id="relation"></div></div></div>
      <div class="sec"><div id="job-log"></div><details id="job-technical"><summary>${esc(adminMessage("technicalInformation"))}</summary><dl class="kv"><dt>${esc(adminMessage("jobId2"))}</dt><dd class="id copy-value">${shortId(id)} <button class="btn quiet icon" data-icon="copy" id="copy-job-id" aria-label="${esc(adminMessage("copyId"))}"></button></dd>
      <dt>${esc(adminMessage("inputFiles"))}</dt><dd>${job.source_id ? `<a href="/admin/sources/?source=${encodeURIComponent(job.source_id)}">${esc(job.source_id)}</a>` : "—"}</dd>
      <dt>${esc(adminMessage("targetFile"))}</dt><dd><code>${esc(job.entrypoint || "—")}</code></dd><dt>${esc(adminMessage("dailyEngine"))}</dt><dd><code>${esc(job.engine || "—")}</code></dd><dt>${esc(adminMessage("result"))}</dt><dd id="job-code"></dd><dt id="job-reason-label" hidden>${esc(adminMessage("reason"))}</dt><dd id="job-reason" hidden></dd></dl></details>
      <details id="artifact-panel"><summary>${esc(adminMessage("allFilesAndVerificationDetails"))}</summary><div id="artifact-list"></div></details></div>`;
      slot("copy-job-id").onclick = () =>
        copyText(slot("copy-job-id"), id, adminMessage);
    }
    const previewStamp = JSON.stringify([
      job.previews,
      job.preview_page_count,
      job.preview_limits,
      job.preview_variants,
      job.preview_page_sizes,
      job.preview_recovery,
    ]);
    const logStamp = JSON.stringify([log, errors]);
    const update = (key: string, value: string) => {
      const element = slot(key);
      if (element.innerHTML !== value) element.innerHTML = value;
    };
    const user = jobUser(job, adminMessage);
    update("job-user", user);
    update("job-state", jobState(adminMessage, job, true));
    const buttons =
      (job.source_id && job.status !== "expired"
        ? `<button class="item" data-job-reference="${esc(job.source_id)}">${esc(adminMessage("issueAReferenceForAiIntegration"))}</button>`
        : "") + jobActionButtons(job);
    const sourceActions =
      sourceLink(job, "btn") +
      (buttons
        ? `<details class="menu"><summary class="btn">${esc(adminMessage("moreActions"))}<span data-icon="expand"></span></summary><div>${buttons}</div></details>`
        : "");
    update(
      "job-actions",
      links.join("") +
        (sourceActions
          ? `<div class="actions-group">${sourceActions}</div>`
          : ""),
    );
    update(
      "job-message",
      expired +
        (["failed", "timeout", "rejected"].includes(job.status) &&
        job.stages?.pdf.status !== "succeeded"
          ? `<h2 class="error-summary">${esc(adminMessage(jobFailure(job.error_code, job.status)))}</h2>${jobFailure(job.error_code, job.status) === "conversionFailed" ? `<p>${esc(adminMessage("renderFailureHelp"))}</p>` : ""}`
          : job.status === "queued" && job.error_code === "HOST_RESOURCE_WAIT"
            ? `<p class="error-summary">${esc(jobErrorSummary(job))}</p>`
            : ""),
    );
    update("relation", relation);
    update("job-code", esc(job.error_code || job.error_message || "—"));
    const reason = job.error_code && job.error_message;
    update("job-reason", esc(reason || ""));
    slot("job-reason-label").hidden = !reason;
    slot("job-reason").hidden = !reason;
    update(
      "job-info",
      `<dt>${esc(adminMessage("user"))}</dt><dd>${user}</dd>` +
        [
          [adminMessage("dailyEngine"), esc(formatEngine(job.engine ?? "—"))],
          [adminMessage("inputSize"), esc(bytes(job.source_size))],
          [adminMessage("started"), dateHtml(fmt(job.started_at))],
          [adminMessage("finished"), dateHtml(fmt(job.completed_at))],
          [adminMessage("duration"), esc(duration(job.duration_ms))],
          [
            adminMessage("retentionDeadline2"),
            deadlineHtml(job.retention_expires_at, job.retention),
          ],
        ]
          .map(([key, value]) => `<dt>${esc(key)}</dt><dd>${value ?? ""}</dd>`)
          .join(""),
    );
    void names();
    const paper = slot("job-paper");
    if (displayedPreview !== previewStamp || verifiedPreview) {
      const page = Number(
        paper.querySelector<HTMLImageElement>("img")?.dataset.page ?? 0,
      );
      displayedPreview = previewStamp;
      if (!hasPreview || !paper.querySelector("figure"))
        paper.innerHTML = hasPreview ? previewSection() : "";
      if (!job.preview_page_count) pngSize?.element.remove();
      if (hasPreview) bindJobPreview(job, page, verifiedPreview);
    }
    const logs = slot("job-log");
    if (displayedLogs !== logStamp) {
      displayedLogs = logStamp;
      const open =
        logs.querySelector("details")?.open ?? job.status === "failed";
      const scroll = logs.querySelector("pre")?.scrollTop;
      logs.innerHTML = log
        ? `<details id="log-panel" ${open ? "open" : ""}><summary>${esc(adminMessage("compileLog"))}</summary><pre class="log" id="log-view" tabindex="0" role="region" aria-label="${esc(adminMessage("compileLog"))}"></pre><div class="actions"><button id="log-copy">${esc(adminMessage("copyCredential"))}</button><button data-download="${esc(log.relative_path)}">${esc(adminMessage("download"))}</button></div></details>`
        : "";
      slot("errors-view").replaceChildren();
      if (errors || log) void diagnostics(errors, log, scroll);
    }
    update(
      "artifact-list",
      artifactRows.length
        ? table(
            artifactRows,
            [
              [adminMessage("file"), "relative_path"],
              [adminMessage("type"), "type"],
              [adminMessage("size"), (x) => bytes(Number(x.size))],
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
            "</p>",
    );
    displayedJob = JSON.stringify(job);
    const byPath = new Map(artifactRows.map((a) => [a.relative_path, a]));
    bindAction("[data-download]", (b) =>
      downloadArtifact(
        required(
          byPath.get(required(b.dataset.download, "artifact path")),
          "artifact for download",
        ),
      ),
    );
    bindAction("#download-bundle", () => {
      // jobArchiveResponse stores these entries without compression.
      const payload = [
        ...job.artifacts,
        ...job.previews,
        ...(job.preview_variants ?? []),
      ].reduce((sum, entry) => {
        const size = Number(entry.size);
        return Number.isSafeInteger(size) && size > 0 ? sum + size : sum;
      }, job.source_size);
      reviewDownload(
        "jobs",
        job.id,
        job.id + "-bundle.zip",
        {
          includeSource: true,
        },
        payload,
      );
    });
    const all = document.querySelector<HTMLButtonElement>("#download-all");
    if (all)
      all.onclick = () =>
        downloadAll(job).catch((e: unknown) => {
          err.textContent = e instanceof Error ? e.message : String(e);
        });
    bindAction("[data-artifact-info]", (b) =>
      details(
        byPath.get(required(b.dataset.artifactInfo, "artifact details path")),
        adminMessage("fileVerificationDetails"),
      ),
    );
    bindJobMutations();
    bindAction("[data-job-reference]", async (ref) => {
      const sourceId = required(ref.dataset.jobReference, "source");
      const [source, targets] = await Promise.all([
        request("/sources/" + encodeURIComponent(sourceId)),
        request("/jobs/render-targets"),
      ]);
      if (!ref.isConnected || document.querySelector("dialog[open]")) return;
      if (!hasText(source, "id", "status", "owner_user_id"))
        throw new Error(invalid);
      if (source.id !== sourceId || source.status !== "ready")
        throw new Error(adminMessage("dailyChanged"));
      const options = ownerTargets(source, targets);
      if (!options) throw new Error(adminMessage("noSourceOwnerKeys"));
      referenceDialog(ref, source, options);
    });
    if (!existing) {
      let current = job;
      const interval = createStatusInterval();
      watchDaily(out, adminMessage, {
        mode: jobActive.has(job.status) ? "progress" : "list",
        minimumDelay: () =>
          jobActive.has(current.status)
            ? interval(
                { status: current.status, errorCode: current.error_code },
                1200,
              )
            : 15000,
        sources: [
          {
            url: "/admin/api/v1/jobs/" + encodeURIComponent(id),
            unchanged: () => void names(),
            change(value) {
              const next = readJob(value, id);
              current = next;
              if (JSON.stringify(next) === displayedJob) {
                void names();
                return true;
              }
              const dialog =
                document.querySelector<HTMLDialogElement>("dialog[open]");
              if (dialog) {
                blockDialog(dialog, adminMessage("dailyChanged"));
                return false;
              }
              if (
                [
                  "job-state",
                  "job-actions",
                  "job-info",
                  "relation",
                  "job-message",
                  "artifact-list",
                ].some((key) => busyField(slot(key))) ||
                document.getSelection()?.toString() ||
                (displayedLogs !==
                  JSON.stringify([
                    next.artifacts.find((a) => a.type === "log"),
                    next.artifacts.find((a) => a.type === "errors"),
                  ]) &&
                  (busyField(slot("errors-view")) ||
                    slot("job-log").contains(document.activeElement))) ||
                (displayedPreview !==
                  JSON.stringify([
                    next.previews,
                    next.preview_page_count,
                    next.preview_limits,
                    next.preview_variants,
                    next.preview_page_sizes,
                    next.preview_recovery,
                  ]) &&
                  (busyField(
                    slot("job-paper").querySelector("figure") ??
                      slot("job-paper"),
                  ) ||
                    (!next.preview_page_count && busyField(slot("job-paper")))))
              )
                return false;
              void jobDetail(id, next);
              return true;
            },
          },
        ],
      });
    }
    return job;
  }

  async function diagnostics(
    errors: AdminArtifact | undefined,
    log: AdminArtifact | undefined,
    scroll?: number,
  ) {
    const view = requireElement<HTMLElement>(out, "#errors-view"),
      pre = out.querySelector<HTMLPreElement>("#log-view");
    const marker = document.createElement("p");
    marker.textContent = adminMessage("loading");
    view.append(marker);
    const read = async (artifact: AdminArtifact) =>
      new TextDecoder().decode(await fetchArtifact(artifact));
    const [data, output] = await Promise.allSettled([
      errors ? read(errors) : "",
      log ? read(log) : "",
    ]);
    if (!marker.isConnected) return;
    marker.remove();
    let hit = 0;
    const text = output.status === "fulfilled" ? output.value : "";
    if (errors)
      try {
        if (data.status === "rejected") throw data.reason;
        const value = JSON.parse(data.value) as Partial<StructuredErrors>;
        const issues = value.errors ?? [],
          { current: warnings, earlier } = splitWarnings(value.warnings ?? []);
        const hints = new Map([
          ["Undefined control sequence.", adminMessage("dailySpelling")],
          ["Missing $ inserted.", adminMessage("dailyMath")],
          ["Missing } inserted.", adminMessage("dailyBrace")],
          ["Too many }'s.", adminMessage("dailyExtraBrace")],
          [
            "LaTeX Error: Missing \\begin{document}.",
            adminMessage("dailyPreamble"),
          ],
        ]);
        hit = issues[0]?.logLine ?? 0;
        view.innerHTML =
          issues
            .map((item) => {
              const where = [item.file, item.line].filter(Boolean).join(":");
              const original =
                publicRenderMessage(item.message, value.exitCode ?? null) ?? "";
              const message = texErrorKey(original);
              const help = hints.get(message);
              const reason =
                message === "Undefined control sequence."
                  ? adminMessage("dailyUndefined")
                  : help;
              return `<div class="issue err lead"><h2 data-icon="failure">${esc(reason || original)}</h2><div><p class="where">${esc(where)}</p>${texErrorHtml(text, item.logLine ?? -1)}${help && reason !== help ? `<p class="help">${esc(help)}</p>` : ""}${reason ? `<p class="orig"><code>${esc(original)}</code></p>` : ""}</div></div>`;
            })
            .join("") +
          (
            [
              ["errorsAndWarnings", warnings],
              ["earlierWarnings", earlier],
            ] as const
          )
            .map(([label, group]) =>
              group.length
                ? `<details><summary>${esc(adminMessage(label))} <span class="small muted">${group.length}</span></summary>${group.map((item) => `<div class="warnrow"><span>${esc([item.file, item.line].filter(Boolean).join(":") || item.type)}</span><code>${esc(item.message)}</code></div>`).join("")}</details>`
                : "",
            )
            .join("");
        if (!issues.length && !warnings.length && !earlier.length)
          view.textContent = adminMessage("noStructuredErrors");
      } catch (e) {
        view.textContent = e instanceof Error ? e.message : String(e);
      }
    if (!pre) return;
    if (output.status === "rejected") {
      pre.textContent = String(output.reason);
      return;
    }
    pre.innerHTML =
      text
        .slice(0, 120000)
        .split(/\r?\n/)
        .map(
          (line, i) =>
            `<span${hit && i >= hit - 1 && i <= hit + 1 ? ' class="hit"' : ""}>${esc(line)}</span>`,
        )
        .join("") +
      (text.length > 120000 ? esc(adminMessage("logPreviewLimit")) : "");
    const highlighted = pre.querySelector<HTMLElement>(".hit");
    pre.scrollTop =
      scroll ??
      (highlighted
        ? highlighted.offsetTop - pre.offsetTop - pre.clientHeight / 2
        : 0);
    const copy = requireElement<HTMLElement>(out, "#log-copy");
    copy.onclick = () => copyText(copy, text, adminMessage);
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
    const path =
      "/sources" + (sourceApi.size ? "?" + sourceApi.toString() : "");
    const parse = (v: unknown) =>
      readPage(
        v,
        isSourceRow,
        adminMessage("theServerReturnedAnInvalidResponse"),
      );
    const d = parse(await request(path));
    dailyHeader(
      out,
      `<a class="btn primary" data-primary href="/app/">${esc(adminMessage("registerInputFiles"))}</a>`,
    );
    const list = dailyList(
      adminMessage,
      d.items,
      [
        [
          adminMessage("targetFile"),
          "main",
          (x) =>
            `<a href="/admin/sources/?source=${encodeURIComponent(x.id)}">${esc(sourceName(adminMessage, x))}</a>`,
        ],
        [adminMessage("status"), "nowrap", (x) => statusBadge(x.status)],
        [adminMessage("sourceId"), "sub hide jid nowrap", (x) => shortId(x.id)],
        [adminMessage("size"), "sub r r1 nowrap", (x) => bytes(x.size)],
        [
          adminMessage("convert"),
          "sub named",
          (x) => String(x.jobCount ?? x.jobs?.length ?? "—"),
        ],
        [
          adminMessage("retentionDeadline2"),
          "sub num named",
          (x) => deadlineHtml(x.expires_at, x.retention),
        ],
      ],
      { empty: adminMessage("dailyNoSources") },
    );
    out.innerHTML =
      searchForm(
        adminMessage,
        "source",
        query,
        new Intl.ListFormat(document.documentElement.lang || "en", {
          type: "disjunction",
        }).format([adminMessage("sourceId"), "SHA-256"]),
      ) +
      list.html +
      nextPage(d.nextCursor);
    watchDaily(out, adminMessage, {
      mode: "list",
      sources: [
        {
          url: "/admin/api/v1" + path,
          change(v) {
            const page = parse(v);
            return list.update(
              page.items,
              !cursor && !d.nextCursor && !page.nextCursor && !query,
            );
          },
        },
      ],
    });
    const form = requireElement<HTMLFormElement>(document, "#source-filter");
    form.onsubmit = (e) => {
      e.preventDefault();
      const q = formText(new FormData(form), "query", "").trim();
      location.assign(
        "/admin/sources/" + (q ? "?query=" + encodeURIComponent(q) : ""),
      );
    };
  }
  function ownerTargets(
    source: Pick<SourceDetail, "owner_user_id">,
    targets: unknown,
  ) {
    return readPage(targets, isRenderTarget, invalid)
      .items.filter((x) => x.userId === source.owner_user_id)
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
      .join("");
  }
  function referenceDialog(
    ref: HTMLElement,
    source: Pick<SourceDetail, "id">,
    targetOptions: string,
  ) {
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
        showReference(
          v as { sourceRef: string; expiresAt: string },
          {
            title: adminMessage("inputReferenceForAiIntegration"),
            copy: adminMessage("copyCredential"),
            close: adminMessage("close"),
            failed: adminMessage("copyFailedSelectTheTextIn"),
          },
          ref.closest("details")?.querySelector("summary") ?? ref,
        ),
    });
  }
  async function sourceDetail(id: string) {
    const detailParams = new URLSearchParams(location.search);
    detailParams.delete("source");
    const detailQuery = detailParams.size ? "?" + detailParams.toString() : "";
    dailyHeader(out, "", true);
    const path = "/sources/" + encodeURIComponent(id) + detailQuery;
    const [raw, targets] = await Promise.all([
      request(path),
      request("/jobs/render-targets").catch((error: unknown) => {
        if (error instanceof Error && error.message === invalid) throw error;
        err.textContent = adminMessage("couldNotLoadRenderTargets");
        return { items: [] };
      }),
    ]);
    const source = readSource(raw, id);
    const targetOptions = ownerTargets(source, targets),
      entryOptions = source.entrypoints
        .map((x) => '<option value="' + esc(x) + '">' + esc(x) + "</option>")
        .join("");
    const list = dailyList(
      adminMessage,
      source.jobs,
      [
        [
          adminMessage("targetFile"),
          "main",
          (x) =>
            `<a href="/admin/jobs/?job=${encodeURIComponent(x.id)}">${esc(x.entrypoint || x.id)}</a>`,
        ],
        [adminMessage("status"), "", (x) => jobState(adminMessage, x)],
        [
          adminMessage("dailyEngine"),
          "sub hide",
          (x) => esc(formatEngine(x.engine ?? "—")),
        ],
        [
          adminMessage("created"),
          "sub when num",
          (x) => esc(listDate(x.created_at)),
        ],
      ],
      { newLabel: "dailyNewJobs", empty: adminMessage("dailyUnused") },
    );
    const meta = (x: SourceDetail) =>
      `${statusBadge(x.status)}<span>${bytes(x.size)}</span><span>${esc(adminMessage("retentionDeadline2"))} ${deadlineHtml(x.expires_at, x.retention)}</span>`;
    out.innerHTML = `<div class="head"><div><a class="crumb" data-icon="back" href="/admin/sources/">${esc(adminMessage("inputFiles"))}</a><h1>${esc(sourceName(adminMessage, source))}</h1><div class="meta" id="source-meta">${meta(source)}</div></div>
    <div class="actions"><button hidden id="source-zip">${esc(adminMessage("download"))} ZIP</button><div class="actions-group"><button class="primary" id="source-render" ${!entryOptions || !targetOptions ? "disabled" : ""}>${esc(adminMessage("convertThisInput"))}</button>
    <details class="menu"><summary class="btn">${esc(adminMessage("moreActions"))}<span data-icon="expand"></span></summary><div><button class="item" id="source-ref" ${targetOptions ? "" : "disabled"}>${esc(adminMessage("issueAReferenceForAiIntegration"))}</button><button class="item danger" id="source-delete">${esc(adminMessage("delete"))}</button></div></details></div></div></div>
    ${!targetOptions ? `<p class="notice warn" data-icon="warning">${esc(adminMessage("noSourceOwnerKeys"))}</p>` : ""}
    <section class="sec"><h2>${esc(adminMessage("relatedConversions"))}</h2>${list.html}${nextPage(source.jobsNextCursor)}<p id="source-used">${esc(adminMessage("dailyInUse"))}</p></section>
    <section class="sec"><h2>${esc(adminMessage("files"))} <span class="small muted">${source.paths.length}</span></h2><ul class="source-tree">${source.paths.map((x) => `<li><code>${esc(x)}</code> <button hidden class="secondary" data-source-file="${esc(x)}">${esc(adminMessage("download"))}</button></li>`).join("")}</ul></section>
    <details class="sec"><summary>${esc(adminMessage("technicalInformation"))}</summary><dl class="kv">${[
      [adminMessage("sourceId"), source.id],
      ["SHA-256", source.sha256],
    ]
      .map(
        ([label, value]) =>
          `<dt>${esc(label)}</dt><dd class="id copy-value">${shortId(value ?? "")} <button class="btn quiet icon" data-icon="copy" aria-label="${esc(adminMessage("copyCredential") + ": " + String(label))}" data-copy-source="${esc(value)}"></button></dd>`,
      )
      .join("")}
    <dt>${esc(adminMessage("created"))}</dt><dd><time>${esc(fmt(source.created_at))}</time></dd><dt>${esc(adminMessage("uploadedAt"))}</dt><dd id="source-uploaded">${esc(fmt(source.uploaded_at))}</dd></dl></details>`;
    bindAction("#source-zip", () =>
      reviewDownload(
        "sources",
        source.id,
        source.id + ".zip",
        {
          sha256: source.sha256,
        },
        source.size,
      ),
    );
    bindAction("[data-source-file]", (b) => {
      const file = required(b.dataset.sourceFile, "source file");
      reviewDownload("sources", source.id, file, {
        file,
        sha256: source.sha256,
      });
    });
    bindAction("[data-copy-source]", (b) =>
      copyText(b, String(b.dataset.copySource), adminMessage),
    );
    function sync(x: SourceDetail) {
      const ready = x.status === "ready";
      for (const button of out.querySelectorAll<HTMLButtonElement>(
        "#source-zip,[data-source-file]",
      ))
        button.hidden =
          !ready || !x.contentAccess || x.sha256 !== source.sha256;
      requireElement<HTMLButtonElement>(out, "#source-render").disabled =
        !ready || !entryOptions || !targetOptions;
      requireElement<HTMLButtonElement>(out, "#source-ref").disabled =
        !ready || !targetOptions;
      requireElement<HTMLElement>(out, "#source-delete").hidden = !x.deletable;
      requireElement<HTMLElement>(out, "#source-used").hidden =
        x.deletable || !x.jobs.length;
    }
    sync(source);
    let previous = JSON.stringify(source);
    watchDaily(out, adminMessage, {
      mode: "list",
      sources: [
        {
          url: "/admin/api/v1" + path,
          change(value) {
            const next = readSource(value, source.id);
            const dialog =
              document.querySelector<HTMLDialogElement>("dialog[open]");
            if (dialog && previous !== JSON.stringify(next))
              blockDialog(dialog, adminMessage("dailyChanged"));
            if (busyField(requireElement(out, ".head"))) return false;
            sync(next);
            previous = JSON.stringify(next);
            requireElement<HTMLElement>(out, "#source-meta").innerHTML =
              meta(next);
            if (busyField(requireElement(out, "#source-uploaded")))
              return false;
            requireElement<HTMLElement>(out, "#source-uploaded").textContent =
              fmt(next.uploaded_at);
            return list.update(
              next.jobs,
              !next.jobsNextCursor &&
                !source.jobsNextCursor &&
                !detailParams.has("cursor"),
            );
          },
        },
      ],
    });
    const render = document.querySelector<HTMLButtonElement>("#source-render");
    if (render)
      render.onclick = () =>
        openSourceRenderDialog(source.id, entryOptions, targetOptions);
    const ref = document.querySelector<HTMLButtonElement>("#source-ref");
    if (ref) ref.onclick = () => referenceDialog(ref, source, targetOptions);
    const del = document.querySelector<HTMLButtonElement>("#source-delete");
    if (del)
      del.onclick = () =>
        confirmDialog({
          title: adminMessage("deleteInputFiles"),
          description: sourceName(adminMessage, source),
          summary:
            `<dl class="kv"><dt>${esc(adminMessage("inputSize"))}</dt><dd>${esc(bytes(source.size))}</dd><dt>ID</dt><dd>${esc(source.id)}</dd></dl>` +
            '<div class="notice warn" data-icon="warning">' +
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
