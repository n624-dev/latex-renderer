import { retentionLabel } from "@latex-renderer/shared/retention-labels";
import { pinnedNames, showJobPins } from "./pinned-fonts.js";
import type { AppBrowserPage } from "../../browser-pages.js";
import { required } from "../admin/view.js";
import {
  installRetention,
  outputState,
  outputDeadline,
  outputStateHtml,
} from "./output-retention.js";
import { productionDetails } from "./production.js";
import { installComparison } from "./pdf-comparison.js";
import type { DetailRefresh } from "./detail-refresh.js";
import {
  type RefreshOptions,
  type RefreshSource,
  patchReadout,
} from "@latex-renderer/client-core/browser-refresh";
import { type Fetcher, json, parseRender } from "./api.js";
import { artifactButton } from "./artifact-download.js";
import { showError } from "./errors.js";
import { type Job, jobTracker } from "./job-access.js";
import { statusBadge, statusIcon } from "../status.js";
import { jobStatusLabel, statusLabel } from "./job-labels.js";
import { appLanguage, appMessage } from "./messages.js";
import { pngSizeControl } from "../png-size.js";
import {
  parseJobStatus,
  resourceWaitLabel,
  TERMINAL_JOB_STATUSES,
} from "../render/job-status.js";
import { escape, messageHtml as m, pageCountHtml } from "./html.js";
import { dateHtml, formatDate, formatEngine, formatBytes } from "../format.js";
import {
  type Conversion,
  active,
  editorUrl,
  invalidateConfirmation,
  jobActions,
} from "./job-actions.js";
import { watchConversion, held } from "./conversion-refresh.js";
import { loadSourceDownloads, sourceBundleLink } from "./source-downloads.js";
import {
  copyControl,
  readArtifact,
  showDiagnostics,
} from "./job-diagnostics.js";

declare const __APP_BROWSER_PAGE__: AppBrowserPage | "all" | undefined;

type Tracker = ReturnType<typeof jobTracker>;
export function previewForPage(job: Pick<Job, "previews">, page: number) {
  return job.previews.find(
    (i) =>
      Number(/^previews\/page-(\d+)\.png$/.exec(i.relativePath)?.[1]) === page,
  );
}
function expiryReason(retention: Conversion["retention"]) {
  if (!retention || !Array.isArray(retention.reasons)) return "";
  const reasons = retention.reasons.filter((reason) => reason !== "unknown");
  return retentionLabel({ ...retention, reasons }, appLanguage(), false);
}

function expiryNotice(
  key: "previewExpired" | "logExpired" | "auxiliaryExpired" | "pdfExpired",
  date: string,
  reason: string,
) {
  const notice = appMessage(key, { date });
  return reason ? notice + "\n" + reason : notice;
}

function requestedPage() {
  const page = Number(new URLSearchParams(location.search).get("page"));
  return Number.isSafeInteger(page) && page > 0 ? page : 0;
}
function pager(
  fetcher: Fetcher,
  tracker: Tracker,
  job: Job,
  root: HTMLElement,
) {
  const host = required(
    root.querySelector<HTMLElement>(".preview"),
    ".preview",
  );
  if (
    host.childElementCount ||
    (!job.previews.length && !job.previewPageCount && !job.previewRecovery)
  )
    return;
  host.hidden = false;
  const count = job.previewPageCount ?? Math.max(1, job.previews.length);
  host.innerHTML = `<div class="bar"><div class="actions"><button class="btn quiet icon" data-icon="back" aria-label="${m("previousPage")}"></button><select aria-label="${m("previewPage")}"></select><span class="small num"> / ${count}</span><button class="btn quiet icon" data-icon="next" aria-label="${m("nextPage")}"></button></div></div><div class="sheet"><img hidden alt="${m("preview")}"><div class="actions"></div></div>`;
  const select = required(host.querySelector("select"), "select"),
    prev = required(
      host.querySelector<HTMLButtonElement>('[data-icon="back"]'),
      '[data-icon="back"]',
    ),
    next = required(
      host.querySelector<HTMLButtonElement>('[data-icon="next"]'),
      '[data-icon="next"]',
    );
  const image = required(host.querySelector("img"), "img"),
    actions = required(
      host.querySelector<HTMLElement>(".sheet .actions"),
      ".sheet .actions",
    );
  for (let n = 1; n <= count; n++) select.add(new Option(String(n), String(n)));
  const page = () => Number(select.value);
  let current = job;
  const settings = pngSizeControl({
    message: appMessage,
    cancelLabel: appMessage("dialogCancel"),
    signInLabel: appMessage("login"),
    fetcher,
    jobUrl: "/app/api/v1/jobs/" + job.id,
    page,
    limitsForJob: () => current.previewLimits,
    savedSizes: () => current.previewVariants,
    pageSize: () => current.previewPageSizes?.[page() - 1],
    defaultSize: () =>
      image.hidden || !image.naturalWidth
        ? undefined
        : { width: image.naturalWidth, height: image.naturalHeight },
  });
  required(host.querySelector(".bar"), ".bar").append(settings.element);
  let version = 0;
  const update = () => {
    const n = page(),
      request = ++version;
    prev.disabled = n === 1;
    next.disabled = n === count;
    if (image.src) URL.revokeObjectURL(image.src);
    image.hidden = true;
    image.removeAttribute("src");
    actions.replaceChildren();
    settings.update();
    const existing = previewForPage(current, n);
    const path =
      existing?.relativePath ?? "previews/page-" + String(n) + ".png";
    const recovery =
      current.previewRecovery?.page === n ? current.previewRecovery : null;
    const show = (blob: Blob) => {
      if (request !== version || !image.isConnected) return;
      image.onload = () => {
        image.hidden = false;
        settings.update();
      };
      image.src = URL.createObjectURL(blob);
    };
    if (recovery) {
      actions.innerHTML = `<p class="notice" role="status" data-icon="warning">${m(recovery.state === "missing" ? "firstPagePreviewMissing" : "firstPagePreviewFailed")}</p>`;
      if (recovery.retryUrl) {
        const b = artifactButton(
          fetcher,
          tracker,
          current,
          path,
          appMessage("retryPreview"),
          {
            url: recovery.retryUrl,
            update(value) {
              current = value;
              if (request === version) update();
            },
          },
        );
        if (b) actions.append(b);
      }
      return;
    }
    if (existing)
      void readArtifact(fetcher, current, existing)
        .then(show)
        .catch((error: unknown) => {
          if (request === version) showError(error);
        });
    else {
      const lazy = artifactButton(
        fetcher,
        tracker,
        current,
        path,
        appMessage("preview"),
        undefined,
        show,
      );
      lazy?.click();
    }
    const open = artifactButton(
      fetcher,
      tracker,
      current,
      path,
      appMessage("preview"),
    );
    if (open) {
      open.className = "btn quiet";
      actions.append(open);
    }
  };
  if (root.id === "app-job-detail") {
    host.id = "preview";
    const requested = requestedPage();
    if (requested && requested <= count) {
      select.value = String(requested);
      if (location.hash === "#preview") select.focus();
    }
  }
  select.onchange = update;
  prev.onclick = () => {
    select.selectedIndex--;
    update();
  };
  next.onclick = () => {
    select.selectedIndex++;
    update();
  };
  update();
}

function technicalText(node: HTMLElement, text: string) {
  if (node.textContent !== text && !held(node)) node.textContent = text;
}
function technical(root: HTMLElement, job: Job) {
  const dl = required(root.querySelector("dl"), "dl");
  for (const [name, value, copy] of [
    [appMessage("engine"), job.engine && formatEngine(job.engine), false],
    ["TeX SHA-256", job.runtimeDigest, true],
    [appMessage("thisRerunUsedADifferentTex"), job.previousRuntimeDigest, true],
  ] as const) {
    if (
      !value ||
      [...dl.querySelectorAll("code")].some((code) => code.title === value)
    )
      continue;
    const dt = document.createElement("dt"),
      dd = document.createElement("dd"),
      code = document.createElement("code");
    dt.textContent = name;
    code.title = value;
    code.textContent = value.length > 22 ? value.slice(0, 14) + "…" : value;
    dd.className = "id";
    dd.append(code);
    if (copy)
      dd.append(...copyControl(code, appMessage("copy") + " " + name, value));
    dl.append(dt, dd);
  }
}

function partialResult(stages: Job["stages"]) {
  return (
    stages?.pdf.status === "succeeded" &&
    ["failed", "timeout", "canceled", "skipped"].includes(stages.svg.status)
  );
}
function stageText(stages: NonNullable<Job["stages"]>) {
  return (
    "PDF: " +
    statusLabel(stages.pdf.status) +
    "\nSVG: " +
    statusLabel(stages.svg.status)
  );
}
function svgRun(stages: Job["stages"]) {
  return stages && `${stages.svg.attempt} ${stages.svg.status}`;
}
function selected(node: Node) {
  const selection = document.getSelection();
  return (
    !!selection && !selection.isCollapsed && selection.containsNode(node, true)
  );
}
// Not every browser anchors the scroll position when content above it changes.
function keepPosition(root: HTMLElement, update: () => void) {
  const header =
    document.querySelector("header.top")?.getBoundingClientRect().bottom ?? 0;
  const reading = [...root.querySelectorAll(".head,.result,.sec > *")].find(
    (node) => node.getBoundingClientRect().bottom > Math.max(0, header),
  );
  const top = reading?.getBoundingClientRect().top;
  update();
  if (top === undefined || !reading?.getClientRects().length) return;
  const moved = reading.getBoundingClientRect().top - top;
  if (moved) window.scrollBy({ top: moved, behavior: "instant" });
}

function svgControls(
  root: HTMLElement,
  fetcher: Fetcher,
  tracker: Tracker,
  job: Job,
  canRetrySvg: boolean,
  runtimeChanged: (actions: HTMLElement, trigger?: HTMLButtonElement) => void,
  again: (ticket: ReturnType<typeof parseRender>) => void,
) {
  const partial = partialResult(job.stages);
  const notice = required(
    root.querySelector<HTMLElement>(".svg-notice"),
    ".svg-notice",
  );
  const items = job.artifacts.filter(
    (i) => i.type === "svg" || i.type === "svg_manifest",
  );
  if (items.length) {
    const section = required(
      root.querySelector<HTMLElement>(".svg-artifacts"),
      ".svg-artifacts",
    );
    section.hidden = false;
    required(section.querySelector("summary"), "summary").textContent =
      appMessage("svgArtifactsCount", {
        count: items.filter((i) => i.type === "svg").length,
      });
    const list = required(section.querySelector("ul"), "ul");
    list.replaceChildren();
    for (const item of items) {
      const b = artifactButton(
        fetcher,
        tracker,
        job,
        item.relativePath,
        item.relativePath.split("/").at(-1) ?? item.relativePath,
      );
      if (b) {
        b.className = "btn quiet";
        list.appendChild(document.createElement("li")).append(b);
      }
    }
  }
  const changed =
    job.errorCode === "SVG_RUNTIME_CHANGED" ||
    job.stages?.svg.errorCode === "SVG_RUNTIME_CHANGED";
  notice.hidden = true;
  notice.replaceChildren();
  if (
    !changed &&
    !partial &&
    !job.artifacts.some(
      (i) =>
        i.relativePath.startsWith("svg/") && ["log", "errors"].includes(i.type),
    )
  )
    return;
  notice.hidden = false;
  notice.innerHTML = `<div><div role="status"><strong>${partial ? m("svgFailed") : ""}</strong>${partial && job.stages?.svg.errorMessage ? `<p><code>${escape(job.stages.svg.errorMessage)}</code></p>` : ""}</div><div class="actions"></div></div>`;
  const actions = required(
    notice.querySelector<HTMLElement>("div.actions"),
    "div.actions",
  );
  const showChange = (trigger?: HTMLButtonElement) => {
    const message = required(notice.querySelector("strong"), "strong");
    message.textContent = appMessage("svgRuntimeChanged");
    runtimeChanged(actions, trigger);
  };
  if (changed) showChange();
  else if (
    canRetrySvg &&
    partial &&
    job.stages &&
    job.stages.svg.attempt < 8 &&
    ["failed", "timeout", "canceled"].includes(job.status) &&
    job.retentionExpiresAt &&
    Date.parse(job.retentionExpiresAt) > Date.now()
  ) {
    const retry = document.createElement("button"),
      key = crypto.randomUUID();
    retry.dataset.mutation = "retry-svg";
    retry.className = "btn";
    retry.textContent = appMessage("retrySvgOnly");
    retry.onclick = () => {
      if (retry.disabled || root.closest("[data-readonly]")) return;
      retry.disabled = true;
      void json(fetcher, "/app/api/v1/jobs/" + job.id + "/retry-svg", {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: "{}",
      })
        .then((value) => again(parseRender(value)))
        .catch((error: unknown) => {
          if ((error as { code?: string }).code === "SVG_RUNTIME_CHANGED") {
            showChange(retry);
            return;
          }
          retry.disabled = !!root.closest("[data-readonly]");
          showError(error);
        });
    };
    actions.append(retry);
  }
  for (const [file, key] of [
    ["svg/compile.log", "svgLog"],
    ["svg/errors.json", "svgErrorDetails"],
  ] as const) {
    const b = artifactButton(fetcher, tracker, job, file, appMessage(key));
    if (!b) continue;
    if (key === "svgLog") b.dataset.saveLog = "";
    actions.append(b);
  }
}

function frame(
  container: HTMLElement,
  meta: Conversion,
  detail: boolean,
  retriedFrom: string,
) {
  container.className = "conversion";
  container.innerHTML = `<div class="head"><div>
 ${detail ? `<a class="crumb" data-icon="back" href="/app/history/">${m("conversionHistory")}</a>` : ""}
 <${detail ? "h1" : "h2"}>${escape(meta.documentName ?? meta.entrypoint)}</${detail ? "h1" : "h2"}>
 <div class="meta">${statusBadge(meta.status, statusLabel(meta.status))}
 ${meta.projectId ? `<a class="link" href="/app/projects/${encodeURIComponent(meta.projectId)}/">${escape(meta.projectName)}</a>` : ""}
 ${meta.createdAt ? `<time>${escape(formatDate(meta.createdAt, appLanguage()))}</time>` : ""}
 <span class="engine">${escape(formatEngine(meta.engine ?? ""))}</span>
 ${meta.retryOfJobId && /^job_[a-f0-9]{32}$/.test(meta.retryOfJobId) ? `<span>${escape(retriedFrom)} <a href="/app/jobs/${meta.retryOfJobId}/">${m("conversionResult")}</a></span>` : ""}
 </div></div><div class="actions fill"><span class="primary-actions actions"></span><details hidden class="menu"><summary class="btn">${m("more")}<span data-icon="expand"></span></summary><div class="options"></div></details></div></div>
 <p class="notice gap runtime" role="status" data-icon="warning" hidden>${m("thisRerunUsedADifferentTex")}</p>
 <div class="notice gap svg-notice" data-icon="warning" hidden></div>
 <div class="pinned-fonts small" hidden></div>
 <div class="result"><div>
 <div class="wait" hidden><p class="clock num"></p><ol class="steps">${["queued", "validating", "running"].map((s, i) => `<li data-step="${s}" ${i ? 'data-icon="next"' : ""}>${escape(statusLabel(s))}</li>`).join("")}</ol><p class="reason"></p><p class="muted">${m("canClose")}</p></div>
 <p class="explanation"></p><div class="issues"></div><p class="oneoff after-block" hidden>${m("oneOff")}</p>
 <section class="preview" aria-label="${m("preview")}" hidden></section>
 </div><div class="side"><div class="block outputs" hidden><h2>${m("conversionResult")}</h2><p class="muted small"></p><ul class="dl"></ul></div><div class="block inputs"></div></div></div>
 <div class="sec"><details class="svg-artifacts" hidden><summary></summary><ul class="dl"></ul></details><div class="logs"><span class="log-expiry"></span></div>
 <details class="job-technical"><summary>${m("technicalInfo")}</summary><dl class="details"></dl><p class="stage small"></p><code class="diagnostic"></code></details></div>`;
}

export function followJob(
  fetcher: Fetcher,
  id: string,
  root: HTMLElement,
  title: string,
  initial?: { jobTicket: string; expiresAt: string },
  detail?: Conversion,
  retriedFrom = "",
  changed?: (job: Job) => void,
  extraFonts?: boolean,
) {
  const path = "/app/api/v1/jobs/" + id,
    tracker = jobTracker(fetcher, id, initial);
  let meta: Conversion = detail ?? {
    id,
    documentName: title,
    entrypoint: title,
    status: "queued",
    createdAt: new Date().toISOString(),
    updatedAt: "",
  };
  const sourcePanel = root.parentElement?.querySelector("section[data-source]");
  frame(root, meta, !!detail, retriedFrom);
  const get = (selector: string) =>
    required(root.querySelector<HTMLElement>(selector), selector);
  const compact = !!root.closest(".document-row");
  if (compact) {
    get(".wait .muted").textContent = "";
    const more = document.createElement("details");
    more.className = "row-details";
    more.innerHTML = `<summary class="btn">${m("more")}<span data-icon="expand"></span></summary>`;
    const result = get(".result");
    const technical = get(".sec");
    root.append(more);
    more.append(result, technical);
    get(".head .meta").after(get(".issues"));
    root.insertBefore(get(".reason"), more);
    root.insertBefore(get(".explanation"), more);
    more.append(get(".pinned-fonts"));
  }
  const pins = get(".pinned-fonts");
  const names = detail ? pinnedNames() : undefined;
  let shownPins: string | undefined;
  function updatePins(owner?: Conversion) {
    const key = JSON.stringify([
      owner?.id,
      owner?.status,
      owner?.fontIds,
      owner?.fontEvidence?.pinned,
    ]);
    if (key === shownPins) return;
    shownPins = key;
    names?.reset();
    const ids = owner?.fontIds;
    const evidence = owner?.fontEvidence?.pinned;
    if (
      // Older completed job summaries can omit both fields. The manifest
      // still has its own recorded pins, so do not infer a version failure.
      (detail &&
        owner?.id === id &&
        owner.status === "succeeded" &&
        ids === undefined &&
        evidence === undefined) ||
      (((!detail && extraFonts === false) ||
        (owner?.id === id &&
          Array.isArray(ids) &&
          !ids.length &&
          !evidence &&
          extraFonts !== true)) &&
        (ids === undefined || (Array.isArray(ids) && !ids.length)) &&
        (!evidence ||
          (Array.isArray(evidence.items) && !evidence.items.length)))
    ) {
      pins.replaceChildren();
      pins.hidden = true;
      return;
    }
    showJobPins(pins, id, owner, detail ? fetcher : undefined, names);
    pins.hidden = !pins.hasChildNodes();
  }
  if (detail) updatePins(detail);
  const primary = get(".primary-actions"),
    options = get(".options"),
    menu = get(".menu");
  let refresh = () => {},
    archive: string | null = null;
  const add = jobActions(fetcher, root, () => refresh(), true);
  // A one-off Source may outlive the saved revision required by this Job.
  // Verify the actual archive only when the user opens the menu.
  let archiveCheck: AbortController | undefined;
  function updateArchive() {
    archiveCheck?.abort();
    const zip = options.querySelector<HTMLAnchorElement>("[data-bundle]");
    if (!zip) return;
    zip.hidden = true;
    const candidate = meta.hasOutputs && (meta.revisionId || archive);
    menu.hidden =
      !candidate && !options.querySelector("button,a:not([hidden])");
    if (!candidate || !menu.hasAttribute("open")) return;
    archiveCheck = new AbortController();
    const { signal } = archiveCheck;
    void fetcher(zip.href, {
      method: "HEAD",
      redirect: "error",
      cache: "no-store",
      signal,
    })
      .then((response) => {
        if (
          !signal.aborted &&
          response.ok &&
          response.headers.get("Content-Type") === "application/zip"
        )
          zip.hidden = false;
      })
      .catch(() => undefined);
  }
  menu.addEventListener("toggle", updateArchive);
  if (!detail && sourcePanel) get(".inputs").append(sourcePanel);
  if (detail)
    loadSourceDownloads(
      fetcher,
      get(".inputs"),
      meta.sourceId ?? null,
      true,
      (url) => {
        if (!meta.revisionId) {
          archive = url;
          updateArchive();
        }
      },
      meta.projectId && meta.revisionId
        ? "/app/api/v1/projects/" +
            encodeURIComponent(meta.projectId) +
            "/revisions/" +
            encodeURIComponent(meta.revisionId) +
            "/source.zip"
        : undefined,
      meta.projectId,
    );
  let failures = 0,
    lastSuccess = Date.now(),
    lost = false;
  const clock = () => {
    const elapsed = Math.max(
      0,
      Math.floor(
        ((lost ? lastSuccess : Date.now()) - Date.parse(meta.createdAt)) / 1000,
      ),
    );
    if (Number.isFinite(elapsed))
      patchReadout(
        get(".clock"),
        appMessage("elapsed", {
          time:
            String(Math.floor(elapsed / 60)) +
            ":" +
            String(elapsed % 60).padStart(2, "0"),
        }),
      );
  };
  const timer = setInterval(clock, 1000);
  let hasSvg = false;
  let ownerRead: ReturnType<typeof watchConversion> | undefined;
  function reportExpiry(job: Job, now: number, initial = false) {
    if (meta.status === "expired") return;
    const preview =
      primary.querySelector("[data-pdf]") &&
      (!initial || !job.previews.length) &&
      meta.previewExpiresAt &&
      Date.parse(meta.previewExpiresAt) <= now
        ? meta.previewExpiresAt
        : null;
    const log =
      (!initial ||
        !job.artifacts.some((item) => item.relativePath === "compile.log")) &&
      meta.logExpiresAt &&
      Date.parse(meta.logExpiresAt) <= now
        ? meta.logExpiresAt
        : null;
    const previewReason = expiryReason(meta.previewRetention),
      logReason = expiryReason(meta.logRetention);
    const together = log === preview && previewReason === logReason;
    if (preview) {
      const stamp = formatDate(preview, appLanguage());
      patchReadout(
        get(".explanation"),
        expiryNotice(
          together ? "auxiliaryExpired" : "previewExpired",
          stamp,
          previewReason,
        ),
        stamp,
      );
      if (!held(get(".preview")))
        for (const control of root.querySelectorAll<
          HTMLButtonElement | HTMLSelectElement
        >(".preview button,.preview select"))
          control.disabled = true;
    }
    if (log) {
      const stamp = formatDate(log, appLanguage());
      patchReadout(
        get(".log-expiry"),
        together ? "" : expiryNotice("logExpired", stamp, logReason),
        stamp,
      );
      for (const save of root.querySelectorAll<HTMLButtonElement>(
        "[data-save-log]",
      ))
        if (!held(save)) save.disabled = true;
    }
  }
  function removeOutputs() {
    primary.querySelector("[data-pdf]")?.remove();
    get(".outputs").hidden = true;
    for (const button of root.querySelectorAll<
      HTMLButtonElement | HTMLSelectElement
    >(
      ".preview button,.preview select,.logs button:not([data-icon]),.svg-notice button,.svg-artifacts button",
    ))
      button.disabled = true;
  }
  function showExpired() {
    removeOutputs();
    const expired = meta.expiredAt;
    get(".explanation").innerHTML = expired
      ? dateHtml(formatDate(expired, appLanguage()), (stamp) =>
          expiryNotice("pdfExpired", stamp, expiryReason(meta.retention)),
        )
      : m("thisConversionResultHasExpiredAnd");
  }
  function showDeleted() {
    pins.replaceChildren();
    pins.hidden = true;
    invalidateConfirmation(id);
    root.setAttribute("data-readonly", "");
    root.dataset.run = "deleted";
    get(".wait").hidden = true;
    menu.hidden = true;
    primary.querySelector('[data-mutation="cancel"]')?.remove();
    removeOutputs();
    for (const b of root.querySelectorAll<HTMLButtonElement>("[data-mutation]"))
      b.disabled = true;
    patchReadout(get(".meta .state span"), appMessage("deleted"));
    get(".meta .state").dataset.icon = statusIcon("deleted");
    get(".explanation").textContent = appMessage(
      "couldNotLoadConversionResult",
    );
  }
  function showSvg(job: Job, owner: Conversion) {
    svgControls(
      root,
      fetcher,
      tracker,
      job,
      !!owner.canRetry && !owner.isFinal,
      runtimeChanged,
      (ticket) => {
        ownerRead?.stop();
        delete root.dataset.run;
        void followJob(
          fetcher,
          id,
          root,
          title,
          ticket,
          detail ? { ...meta, status: "queued" } : undefined,
          retriedFrom,
          changed,
          extraFonts,
        );
      },
    );
  }
  function updateSvg(job: Job, owner: Conversion) {
    const notice = get(".svg-notice"),
      section = get(".svg-artifacts"),
      focused = document.activeElement;
    hasSvg = job.artifacts.some((item) => item.relativePath.startsWith("svg/"));
    technicalText(
      get(".diagnostic"),
      [job.errorCode, job.errorMessage].filter(Boolean).join("\n"),
    );
    if (runtimeActions) {
      runtimeActions = undefined;
      offerRerun();
    }
    const inside = notice.contains(focused) || section.contains(focused);
    showSvg(job, owner);
    if (!inside || focused?.isConnected) return;
    const same = [
      ...root.querySelectorAll<HTMLElement>(
        ".svg-notice button,.svg-artifacts button",
      ),
    ].find((button) => button.textContent === focused?.textContent);
    (
      same ??
      (section.hidden
        ? primary.querySelector<HTMLElement>("[data-pdf]")
        : section.querySelector("summary"))
    )?.focus({ preventScroll: true });
  }
  function showStatus(owner: Conversion) {
    if (!held(get(".meta"))) {
      patchReadout(
        get(".meta .state span"),
        jobStatusLabel(owner.status, owner.stages),
      );
      get(".meta .state").dataset.icon = statusIcon(
        TERMINAL_JOB_STATUSES.has(owner.status) &&
          owner.status !== "expired" &&
          partialResult(owner.stages)
          ? "partial"
          : owner.status,
      );
    }
    if (owner.stages) technicalText(get(".stage"), stageText(owner.stages));
    const notice = get(".svg-notice");
    if (
      active(owner.status) &&
      !notice.contains(document.activeElement) &&
      !selected(notice)
    )
      notice.hidden = true;
  }
  // After the worker stops, keep the owner's access and retention in sync.
  // The preview, diagnostics and log are local reads and stay in place.
  function observeResult(job: Job) {
    let latest = meta,
      shownSvg = svgRun(job.stages);
    // SVG can be retried on the same Job from another tab, the admin page or MCP.
    const svgResult: RefreshSource = {
      url: "/api/v1/jobs/" + id,
      ready: () =>
        !!latest.stages &&
        TERMINAL_JOB_STATUSES.has(latest.status) &&
        latest.status !== "expired" &&
        svgRun(latest.stages) !== shownSvg,
      async read(url, init) {
        const response = await tracker.read(url, init);
        // The owner's read tells an expired result from a deleted Job.
        if (response.status !== 404 && response.status !== 410) return response;
        await response.body?.cancel();
        return Response.json(null);
      },
      change(raw) {
        if (raw === null) return;
        const next = parseJobStatus(raw, id);
        if (
          !next.stages ||
          !TERMINAL_JOB_STATUSES.has(next.status) ||
          next.status === "expired"
        )
          return;
        if (selected(get(".svg-notice")) || selected(get(".svg-artifacts")))
          return false;
        shownSvg = svgRun(next.stages);
        keepPosition(root, () => {
          updateSvg(next, latest);
        });
      },
    };
    const observation = {
      mode: "list",
      sources: [
        {
          async read(url, init) {
            const response = await fetcher(url, init);
            // A 304 can cross an auxiliary deadline while the PDF is still available.
            if (
              (response.ok || response.status === 304) &&
              !init.signal?.aborted &&
              root.isConnected
            ) {
              const time = Date.parse(response.headers.get("Date") ?? "");
              reportExpiry(job, Number.isFinite(time) ? time : Date.now());
            }
            return response;
          },
          url: path,
          change(raw) {
            const owner = raw as Conversion;
            updatePins(owner);
            const next = { ...owner, id };
            latest = next;
            if (
              next.status === meta.status &&
              next.canRetry === meta.canRetry &&
              JSON.stringify(next.retention) ===
                JSON.stringify(meta.retention) &&
              next.isFinal === meta.isFinal &&
              next.keptReason === meta.keptReason &&
              next.retentionExpiresAt === meta.retentionExpiresAt &&
              next.hasOutputs === meta.hasOutputs &&
              next.projectName === meta.projectName &&
              next.projectId === meta.projectId &&
              (!next.stages || svgRun(next.stages) === svgRun(meta.stages))
            )
              return;
            invalidateConfirmation(id);
            keepPosition(root, () => {
              showStatus(next);
            });
            if (
              held(menu) ||
              held(primary) ||
              held(get(".meta")) ||
              held(get(".outputs")) ||
              held(get(".explanation")) ||
              held(get(".preview"))
            )
              return false;
            const prior = meta;
            meta = next;
            const project = root.querySelector<HTMLElement>(".meta .link");
            if (project) {
              project.hidden = !meta.projectId;
              patchReadout(project, meta.projectName ?? "");
            }
            if (!meta.projectId) primary.querySelector("[data-edit]")?.remove();
            if (meta.status === "expired" && prior.status !== "expired")
              showExpired();
            if (meta.projectId !== prior.projectId) retention?.stop();
            if (
              meta.projectId !== prior.projectId ||
              meta.status === "expired" ||
              meta.hasOutputs === false
            )
              compare?.();
            if (
              JSON.stringify(meta.retention) !==
                JSON.stringify(prior.retention) ||
              meta.isFinal !== prior.isFinal ||
              meta.keptReason !== prior.keptReason ||
              meta.retentionExpiresAt !== prior.retentionExpiresAt ||
              meta.status !== prior.status
            ) {
              const stamp = outputDeadline(meta);
              patchReadout(get(".outputs p"), outputState(meta, stamp), stamp);
              retention?.changed();
            }
            for (const node of root.querySelectorAll(
              '[data-mutation="retry"],[data-mutation="final"],[data-mutation="svg"]',
            ))
              node.remove();
            if (
              !active(meta.status) &&
              (!meta.canRetry || meta.isFinal || meta.status === "expired")
            )
              root.querySelector('[data-mutation="retry-svg"]')?.remove();
            if (meta.status === "expired" && meta.canRetry) {
              primary.querySelector(".primary")?.classList.remove("primary");
              add(meta, primary, "retry", true);
            }
            keepPosition(root, () => {
              const cancel = primary.querySelector('[data-mutation="cancel"]');
              if (!active(meta.status)) {
                cancel?.remove();
                terminalActions();
              } else {
                menu.hidden = true;
                if (!cancel) add(meta, primary, "cancel");
              }
            });
          },
        },
        svgResult,
      ],
      event(e) {
        if (e.status === 401 || e.status === 403) updatePins();
        if (e.status !== 404) return;
        ownerRead?.stop();
        retention?.stop();
        compare?.();
        showDeleted();
      },
    } satisfies RefreshOptions;
    const page: DetailRefresh = {
      fetcher,
      sources: observation.sources,
      refresh: () => ownerRead?.refresh(),
    };
    const section = get(".sec");
    section.append(productionDetails(fetcher, id, names));
    const compare =
      meta.projectId && primary.querySelector("[data-pdf]")
        ? installComparison(page, section, meta.projectId, id)
        : undefined;
    const retention = meta.projectId
      ? installRetention(page, section, meta.projectId, () => meta)
      : undefined;
    ownerRead = watchConversion(observation);
  }
  let runtimeActions: HTMLElement | undefined;
  function offerRerun() {
    if (
      !meta.canRetry ||
      meta.status === "expired" ||
      root.closest("[data-readonly]")
    )
      return;
    const button = add(meta, runtimeActions ?? options, "retry");
    if (runtimeActions) {
      button.textContent = appMessage("generatePdfAndSvgInA");
      runtimeActions.prepend(button);
    }
    return button;
  }
  function runtimeChanged(actions: HTMLElement, trigger?: HTMLButtonElement) {
    runtimeActions = actions;
    const focused =
      trigger &&
      (document.activeElement === trigger ||
        document.activeElement === document.body);
    trigger?.remove();
    options.querySelector('[data-mutation="retry"]')?.remove();
    const button = offerRerun();
    if (focused)
      (button ?? primary.querySelector<HTMLElement>("[data-pdf]"))?.focus();
  }
  function terminalActions() {
    menu.hidden = false;
    options.replaceChildren();
    const pdf = !!primary.querySelector("[data-pdf]"),
      edit = editorUrl(meta);
    if (pdf && edit && !meta.isFinal) add(meta, options, "final");
    offerRerun();
    if (
      edit &&
      pdf &&
      !hasSvg &&
      (!meta.stages || meta.stages.svg.status === "not_requested")
    )
      add(meta, options, "svg");
    options.insertAdjacentHTML("beforeend", sourceBundleLink(path, true));
    if (!meta.keptReason && !meta.isFinal) {
      options.append(document.createElement("hr"));
      add(meta, options, "remove");
    }
    updateArchive();
  }
  return new Promise<boolean>((resolve) => {
    const end = (success: boolean, job?: Job) => {
      clearInterval(timer);
      if (
        success &&
        detail &&
        job &&
        (typeof __APP_BROWSER_PAGE__ === "undefined" ||
          __APP_BROWSER_PAGE__ === "all" ||
          __APP_BROWSER_PAGE__ === "history")
      )
        observeResult(job);
      if (success && job) changed?.(job);
      resolve(success);
    };
    // The PDF button stays in place when the SVG stage finishes.
    function cancelHeld() {
      const cancel = primary.querySelector('[data-mutation="cancel"]');
      return cancel && held(cancel);
    }
    function render(job: Job) {
      const terminal = TERMINAL_JOB_STATUSES.has(job.status);
      const state = get(".meta .state");
      const partial = partialResult(job.stages) && job.status !== "expired";
      const failed =
        !partial && ["failed", "timeout", "rejected"].includes(job.status);
      if (root.dataset.run !== job.status) invalidateConfirmation(id);
      if (
        !patchReadout(
          get(".meta .state span"),
          jobStatusLabel(job.status, job.stages),
        )
      )
        return false;
      state.dataset.icon = statusIcon(partial ? "partial" : job.status);
      if (job.engine) patchReadout(get(".engine"), formatEngine(job.engine));
      const wait = get(".wait");
      if (terminal && (held(wait) || cancelHeld() || held(menu))) return false;
      root.dataset.run = job.status;
      root.classList.toggle("failed", failed);
      wait.hidden = !active(job.status);
      if (!wait.hidden) {
        clock();
        for (const step of wait.querySelectorAll<HTMLElement>("li")) {
          if (step.dataset.step === job.status)
            step.setAttribute("aria-current", "step");
          else step.removeAttribute("aria-current");
        }
        patchReadout(
          get(".reason"),
          resourceWaitLabel(job, appMessage, appLanguage()).replace(/^ — /, ""),
        );
        if (detail && !primary.querySelector("[data-mutation]"))
          add(meta, primary, "cancel");
      }
      if (terminal) patchReadout(get(".reason"), "");
      if (job.stages) technicalText(get(".stage"), stageText(job.stages));
      const runtimeDigest = job.runtimeDigest ?? meta.runtimeDigest;
      const previousRuntimeDigest =
        job.previousRuntimeDigest ?? meta.previousRuntimeDigest;
      get(".runtime").hidden =
        !previousRuntimeDigest ||
        !runtimeDigest ||
        previousRuntimeDigest === runtimeDigest;
      technicalText(
        get(".diagnostic"),
        [job.errorCode, job.errorMessage].filter(Boolean).join("\n"),
      );
      technical(root, {
        ...job,
        ...(runtimeDigest && { runtimeDigest }),
        ...(previousRuntimeDigest && { previousRuntimeDigest }),
      });
      const pdf = job.artifacts.find((i) => i.relativePath === "result.pdf");
      if (pdf && !primary.querySelector("[data-pdf]")) {
        const save = required(
          artifactButton(
            fetcher,
            tracker,
            job,
            "result.pdf",
            appMessage("savePdf"),
          ),
          "PDF",
        );
        save.className = detail ? "btn primary" : "btn";
        save.dataset.pdf = "";
        primary.prepend(save);
        const out = get(".outputs");
        out.hidden = false;
        required(out.querySelector("ul"), "ul").innerHTML =
          `<li><a href="${path}/artifacts/result.pdf" download>${escape(title.replace(/\.tex$/i, ""))}.pdf</a><span class="nowrap">${job.previewPageCount ? pageCountHtml(job.previewPageCount) : ""}</span><span class="num r">${formatBytes(pdf.size)}</span></li>`;
        // PDF access can outlive page previews. Keep the requested page reachable.
        const page = requestedPage();
        if (detail && page) {
          const link = out.appendChild(document.createElement("a"));
          link.className = "btn";
          link.href =
            path +
            "/artifacts/result.pdf?disposition=inline&sha256=" +
            pdf.sha256 +
            "#page=" +
            String(page);
          link.textContent =
            "PDF (" + appMessage("previewPage") + " " + String(page) + ")";
          if (
            location.hash === "#preview" &&
            (!job.previewPageCount ||
              page > job.previewPageCount ||
              (meta.previewExpiresAt &&
                Date.parse(meta.previewExpiresAt) <= Date.now()))
          )
            link.focus();
        }
        required(out.querySelector("p"), "p").innerHTML = outputStateHtml({
          ...meta,
          retentionExpiresAt: meta.retentionExpiresAt ?? job.retentionExpiresAt,
        });
      }
      if (
        !meta.previewExpiresAt ||
        Date.parse(meta.previewExpiresAt) > Date.now() ||
        job.previews.length
      ) {
        const more = root.querySelector<HTMLDetailsElement>(".row-details");
        if (more && !more.open) {
          more.ontoggle = () => {
            if (more.open) {
              more.ontoggle = null;
              pager(fetcher, tracker, job, root);
            }
          };
        } else pager(fetcher, tracker, job, root);
      }
      if (!terminal) return;
      primary.querySelector('[data-mutation="cancel"]')?.remove();
      hasSvg = job.artifacts.some((item) =>
        item.relativePath.startsWith("svg/"),
      );
      const expired = job.status === "expired";
      const edit = editorUrl(meta);
      const fixIsPrimary = !!detail && failed && !pdf;
      if (expired) {
        showExpired();
        if (meta.canRetry) {
          add(meta, primary, "retry", !!detail);
          get(".explanation").append("\n" + appMessage("retryAvailable"));
        }
      } else {
        reportExpiry(job, Date.now(), true);
      }
      if (edit)
        primary.insertAdjacentHTML(
          "beforeend",
          `<a class="btn ${fixIsPrimary ? "primary" : ""}" data-edit href="${escape(edit)}">${m("editTex")}</a>`,
        );
      if (failed) {
        const fix = `<a class="btn ${fixIsPrimary && !edit ? "primary" : ""}" data-choose-fixed href="/app/">${m("chooseFixed")}</a>`;
        primary.insertAdjacentHTML("beforeend", fix);
        if (compact)
          get(".row-details > summary").insertAdjacentHTML("afterend", fix);
        get(".oneoff").hidden = !!edit || !detail;
      }
      if (detail) {
        if (job.stages) meta.stages = job.stages;
        terminalActions();
      }
      showSvg(job, meta);
      void showDiagnostics(fetcher, tracker, job, meta, root, failed).catch(
        showError,
      );
      const status = document.querySelector("#app-render-status");
      if (status && !detail)
        status.textContent =
          title + ", " + jobStatusLabel(job.status, job.stages);
    }
    const expiredJob: Job = {
      id,
      status: "expired",
      retentionExpiresAt: null,
      artifacts: [],
      previews: [],
      errorCode: null,
      errorMessage: null,
    };
    if (meta.status === "expired") {
      refresh = () => ownerRead?.refresh();
      render(expiredJob);
      end(true, expiredJob);
      return;
    }
    let ownerOnly = false;
    async function readStatus(url: string, init: RequestInit) {
      if (!ownerOnly) {
        const response = await tracker
          .read(url, init)
          .catch((error: unknown) => {
            const status = (error as { status?: number }).status;
            if (
              status === 401 ||
              status === 403 ||
              status === 404 ||
              status === 410
            )
              return new Response(null, { status });
            throw error;
          });
        if (response.status !== 404 && response.status !== 410) return response;
        init.signal?.throwIfAborted();
        ownerOnly = true;
      }
      // Only history can distinguish expired outputs from a removed job.
      // Never send a renderer validator or retry the ticket on a deferred read.
      const headers = new Headers(init.headers);
      headers.delete("If-None-Match");
      const response = await fetcher(path, { ...init, headers });
      return response.status === 404 || response.status === 410
        ? Response.json({ status: "deleted" })
        : response;
    }
    const controller = watchConversion({
      mode: "progress",
      sources: [
        {
          async read(url, init) {
            try {
              const response = await readStatus(url, init);
              if (response.status === 401 || response.status === 403)
                return response;
              if (response.ok || response.status === 304) {
                failures = 0;
                lastSuccess = Date.now();
              } else if (!init.signal?.aborted) failures++;
              return response;
            } catch (error) {
              if (!init.signal?.aborted) failures++;
              throw error;
            } finally {
              if (failures >= 8 && !detail) {
                controller.stop();
                showError(new Error(appMessage("offline")));
                end(false);
              }
            }
          },
          url: "/api/v1/jobs/" + id,
          change(raw) {
            const owner = ownerOnly ? (raw as Conversion) : undefined;
            const job = owner ? expiredJob : parseJobStatus(raw, id);
            if (!TERMINAL_JOB_STATUSES.has(job.status)) {
              changed?.(job);
              return render(job);
            }
            invalidateConfirmation(id);
            if (
              cancelHeld() ||
              held(menu) ||
              held(get(".wait")) ||
              document.getSelection()?.containsNode(get(".meta"), true)
            )
              return false;
            controller.stop();
            if (owner?.status === "deleted" || owner?.status === "deleting") {
              showDeleted();
              end(true);
              return;
            }
            void (async () => {
              if (owner) {
                if (owner.status !== "expired")
                  throw new Error(appMessage("couldNotLoadConversionResult"));
                updatePins(owner);
                meta = { ...meta, ...owner, id };
              } else if (!detail || detail.status !== job.status) {
                try {
                  const updated = (await json(fetcher, path, {
                    headers: { "X-Background-Refresh": "1" },
                  })) as Conversion;
                  updatePins(updated);
                  if (
                    updated.status === job.status ||
                    updated.status === "expired"
                  )
                    meta = { ...meta, ...updated, id };
                } catch (error) {
                  updatePins();
                  if ((error as { status?: number }).status === 404) {
                    showDeleted();
                    end(true);
                    return;
                  }
                  showError(error);
                }
              }
              // A selection may have started while the owner metadata was in flight.
              const apply = () => {
                if (!root.isConnected) {
                  end(false);
                  return;
                }
                if (
                  render(meta.status === "expired" ? expiredJob : job) === false
                ) {
                  setTimeout(apply, 500);
                  return;
                }
                end(true, job);
              };
              apply();
            })().catch((error: unknown) => {
              showError(error);
              end(false);
            });
          },
        },
      ],
      event(e) {
        lost = e.state !== "fresh" && e.state !== "recovered";
        get(".wait .muted").hidden = lost;
        if (lost) {
          lastSuccess = e.lastSuccess ?? lastSuccess;
          clock();
        }
        if ((detail && e.state === "signed-out") || e.state === "forbidden") {
          updatePins();
          end(false);
        }
      },
    });
    refresh = () => (ownerRead ?? controller).refresh();
  });
}
