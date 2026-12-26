import { type Fetcher, json, parseRender, retryWholeJob } from "./api.js";
import { artifactButton } from "./artifact-download.js";
import { showError } from "./errors.js";
import { type Job, jobTracker } from "./job-access.js";
import { statusIcon } from "../status.js";
import { statusLabel } from "./job-labels.js";
import { appLanguage, appMessage } from "./messages.js";
import { jobStatusWait } from "../job-status-wait.js";
import { pngSizeControl } from "../png-size.js";
import { resourceWaitLabel } from "../render/job-status.js";

export function renderJobResult(
  container: HTMLElement,
  fetcher: Fetcher,
  tracker: ReturnType<typeof jobTracker>,
  job: Job,
  title: string,
  connection = "connected",
  onDetailStatus?: (status: string) => Promise<void>,
) {
  const technicalOpen =
    container.querySelector<HTMLDetailsElement>(".job-technical")?.open ??
    false;
  const svgOpen =
    container.querySelector<HTMLDetailsElement>(".svg-artifacts")?.open ??
    false;
  // Keep the settings and a running download when the Job state is refreshed.
  const previousPngSize = container.querySelector<HTMLElement>(".png-size"),
    focused = previousPngSize?.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : undefined;
  container.replaceChildren();
  const section = document.createElement("section"),
    heading = document.createElement("h2"),
    state = document.createElement("p"),
    actions = document.createElement("div");
  heading.textContent = title;
  state.className = "state";
  state.dataset.icon = statusIcon(job.status);
  state.textContent = `${statusLabel(job.status)}${resourceWaitLabel(job, appMessage, appLanguage())}${connection === "connected" ? "" : appMessage("connectionLostReconnecting")}`;
  if (job.stages) {
    const partial =
      job.stages.pdf.status === "succeeded" &&
      ["failed", "timeout", "canceled", "skipped"].includes(
        job.stages.svg.status,
      );
    if (partial) state.dataset.icon = "partial";
    state.textContent = `${partial ? appMessage("partialSuccess") : ""}PDF: ${statusLabel(job.stages.pdf.status)} / SVG: ${statusLabel(job.stages.svg.status)}${resourceWaitLabel(job, appMessage, appLanguage())}${connection === "connected" ? "" : appMessage("reconnecting")}`;
  }
  actions.className = "actions";
  const recovery = job.previewRecovery;
  const firstPreview = job.previews
    .filter((artifact) =>
      /^previews\/page-0*[1-9][0-9]*\.png$/.test(artifact.relativePath),
    )
    .sort(
      (left, right) =>
        Number(left.relativePath.match(/\d+/)?.[0]) -
        Number(right.relativePath.match(/\d+/)?.[0]),
    )[0]?.relativePath;
  const links: Array<readonly [string, string]> = [
    ["result.pdf", "PDF"],
    ...(!recovery && firstPreview && (job.previewPageCount ?? 1) <= 1
      ? [[firstPreview, appMessage("preview")] as const]
      : []),
    ["compile.log", appMessage("log")],
    ["errors.json", appMessage("errorDetails")],
    ["svg/compile.log", appMessage("svgLog")],
    ["svg/errors.json", appMessage("svgErrorDetails")],
  ];
  for (const [path, label] of links) {
    const button = artifactButton(fetcher, tracker, job, path, label);
    if (button) actions.append(button);
  }
  if (recovery?.retryUrl) {
    const retry = artifactButton(
      fetcher,
      tracker,
      job,
      `previews/page-${recovery.page}.png`,
      appMessage("retryPreview"),
      {
        url: recovery.retryUrl,
        update(current) {
          if (container.isConnected)
            renderJobResult(
              container,
              fetcher,
              tracker,
              current,
              title,
              connection,
              onDetailStatus,
            );
        },
      },
    );
    if (retry) actions.append(retry);
  }
  if ((job.previewPageCount ?? 0) > 1) {
    const label = document.createElement("label"),
      select = document.createElement("select"),
      selected = document.createElement("span");
    label.textContent = appMessage("previewPage");
    for (let page = 1; page <= (job.previewPageCount ?? 0); page++) {
      const option = document.createElement("option");
      option.value = String(page);
      option.textContent = String(page);
      select.append(option);
    }
    select.value = container.dataset.previewPage ?? "1";
    if (!select.value) select.value = "1";
    const update = () => {
      container.dataset.previewPage = select.value;
      const button =
        Number(select.value) === recovery?.page
          ? null
          : artifactButton(
              fetcher,
              tracker,
              job,
              `previews/page-${select.value}.png`,
              appMessage("preview"),
            );
      selected.replaceChildren(...(button ? [button] : []));
    };
    select.onchange = update;
    update();
    label.append(select);
    actions.append(label, selected);
  }
  const svgRuntimeChanged =
    job.errorCode === "SVG_RUNTIME_CHANGED" ||
    job.stages?.svg.errorCode === "SVG_RUNTIME_CHANGED";
  if (
    job.stages?.pdf.status === "succeeded" &&
    ["failed", "timeout", "canceled"].includes(job.stages.svg.status) &&
    ["failed", "timeout", "canceled"].includes(job.status) &&
    job.stages.svg.attempt < 8 &&
    job.retentionExpiresAt !== null &&
    Date.parse(job.retentionExpiresAt) > Date.now() &&
    !(svgRuntimeChanged && onDetailStatus)
  ) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "secondary";
    let fullRetry = svgRuntimeChanged;
    retry.textContent = fullRetry
      ? appMessage("generatePdfAndSvgInA")
      : appMessage("retrySvgOnly");
    const key = crypto.randomUUID();
    const wholeRetryKey = crypto.randomUUID();
    retry.onclick = () => {
      retry.disabled = true;
      void (async () => {
        try {
          if (fullRetry) {
            await retryWholeJob(fetcher, job.id, wholeRetryKey);
            return;
          }
          const ticket = parseRender(
            await json(
              fetcher,
              `/app/api/v1/jobs/${encodeURIComponent(job.id)}/retry-svg`,
              {
                method: "POST",
                headers: { "Idempotency-Key": key },
                body: "{}",
              },
            ),
          );
          await followJob(
            fetcher,
            job.id,
            container,
            title,
            ticket,
            onDetailStatus,
          );
        } catch (error) {
          retry.disabled = false;
          if (
            (error as { code?: string } | null)?.code === "SVG_RUNTIME_CHANGED"
          ) {
            if (onDetailStatus) retry.remove();
            else {
              fullRetry = true;
              retry.textContent = appMessage("generatePdfAndSvgInA");
            }
          }
          showError(error);
        }
      })();
    };
    actions.append(retry);
  }
  const svgArtifacts = job.artifacts.filter(
    (artifact) => artifact.type === "svg" || artifact.type === "svg_manifest",
  );
  if (svgArtifacts.length > 0) {
    const details = document.createElement("details"),
      summary = document.createElement("summary"),
      list = document.createElement("div");
    summary.textContent = appMessage("svgArtifactsCount", {
      count: svgArtifacts.length,
    });
    details.className = "svg-artifacts";
    details.open = svgOpen;
    list.className = "actions";
    for (const artifact of svgArtifacts) {
      const button = artifactButton(
        fetcher,
        tracker,
        job,
        artifact.relativePath,
        artifact.type === "svg_manifest"
          ? "manifest.json"
          : (artifact.relativePath.split("/").at(-1) ?? "SVG"),
      );
      if (button) list.append(button);
    }
    details.append(summary, list);
    actions.append(details);
  }
  const detail = document.createElement("details"),
    summary = document.createElement("summary"),
    code = document.createElement("code");
  summary.textContent = appMessage("showTechnicalDetails");
  detail.className = "job-technical";
  detail.open = technicalOpen;
  code.textContent = [
    appMessage("jobIdId", { id: job.id }),
    job.engine ? appMessage("engineEngine", { engine: job.engine ?? "" }) : "",
    job.runtimeDigest ? `Runtime: ${job.runtimeDigest}` : "",
    job.previousRuntimeDigest
      ? appMessage("previousRuntimeDigest", {
          digest: job.previousRuntimeDigest ?? "",
        })
      : "",
    job.errorCode ? `${job.errorCode}: ${job.errorMessage ?? ""}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  detail.append(summary, code);
  section.append(heading, state);
  if (recovery) {
    const notice = document.createElement("p");
    notice.setAttribute("role", "status");
    notice.textContent = appMessage(
      recovery.state === "missing"
        ? "firstPagePreviewMissing"
        : "firstPagePreviewFailed",
    );
    section.append(notice);
  }
  if (job.previousRuntimeDigest) {
    const runtimeChange = document.createElement("p");
    runtimeChange.textContent = appMessage("thisRerunUsedADifferentTex");
    section.append(runtimeChange);
  }
  section.append(actions);
  if (job.previewPageCount !== undefined) {
    const pngSize =
      previousPngSize?.dataset.jobId === job.id
        ? previousPngSize
        : pngSizeControl({
            message: appMessage,
            fetcher,
            jobUrl: `/app/api/v1/jobs/${encodeURIComponent(job.id)}`,
            page: () => Number(container.dataset.previewPage ?? "1"),
          }).element;
    pngSize.dataset.jobId = job.id;
    section.append(pngSize);
  }
  section.append(detail);
  container.append(section);
  focused?.focus();
}

export async function followJob(
  fetcher: Fetcher,
  id: string,
  container: HTMLElement,
  title: string,
  initial?: { jobTicket: string; expiresAt: string },
  onDetailStatus?: (status: string) => Promise<void>,
) {
  const tracker = jobTracker(fetcher, id, initial),
    waitForNextCheck = jobStatusWait(id);
  let failures = 0,
    last: Job | undefined;
  for (;;) {
    try {
      last = await tracker.get();
      failures = 0;
      renderJobResult(
        container,
        fetcher,
        tracker,
        last,
        title,
        "connected",
        onDetailStatus,
      );
      await onDetailStatus?.(last.status);
      if (
        [
          "succeeded",
          "failed",
          "timeout",
          "canceled",
          "rejected",
          "deleted",
          "expired",
        ].includes(last.status)
      )
        return true;
      await waitForNextCheck(last, 1500);
    } catch (error) {
      failures += 1;
      if (last)
        renderJobResult(
          container,
          fetcher,
          tracker,
          last,
          title,
          "reconnecting",
          onDetailStatus,
        );
      else
        container.textContent = appMessage(
          "lostConnectionToTheConversionService",
        );
      if (failures >= 8) {
        showError(error);
        return false;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(10_000, 500 * 2 ** failures)),
      );
    }
  }
}
