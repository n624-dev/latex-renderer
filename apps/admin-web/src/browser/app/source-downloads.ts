import { retentionLabel } from "@latex-renderer/shared/retention-labels";
import { formatDate } from "../format.js";
import type { AppMessage } from "../../app-messages.js";
import { type Fetcher, json } from "./api.js";
import { escape, messageHtml as m } from "./html.js";
import { appLanguage, appMessage } from "./messages.js";
import { held, watchConversion } from "./conversion-refresh.js";
import { patchReadout } from "@latex-renderer/client-core/browser-refresh";

const unavailable = {
  expired: "sourceDownloadExpired",
  deleted: "sourceDownloadDeleted",
  not_eligible: "sourceDownloadNotEligible",
  not_ready: "filesAreNotReadyYetWait",
  unavailable: "sourceDownloadUnavailable",
} as const satisfies Record<string, AppMessage>;

export function sourceBundleLink(jobPath: string, menu = false) {
  return `<a class="${menu ? "item" : "btn quiet"}"${menu ? " hidden" : ""} data-bundle href="${escape(jobPath)}/archive?includeSource=true">${m("downloadSourceAndResults")}</a>`;
}

export function loadSourceDownloads(
  fetcher: Fetcher,
  panel: HTMLElement,
  sourceId: string | null,
  resultPage = false,
  onReady?: (archive: string | null, paths?: string[]) => void,
  revisionZip?: string,
  projectId?: string | null,
) {
  const status =
    panel.querySelector<HTMLElement>('[role="status"]') ??
    panel.appendChild(document.createElement("p"));
  status.setAttribute("role", "status");
  status.className = "small muted";
  if (resultPage) {
    panel.classList.add("source-downloads");
    status.insertAdjacentHTML(
      "beforebegin",
      `<h2>${m("inputArchiveFiles")}</h2>`,
    );
  }
  const body = panel.appendChild(document.createElement("div")),
    actions = panel.querySelector<HTMLElement>(".head .actions");
  const project = projectId
    ? `<a href="/app/projects/${encodeURIComponent(projectId)}/">${m("projectDetails")}</a>`
    : "";
  const saved = revisionZip
    ? `<a class="btn" href="${escape(revisionZip)}" download>${m("inputZip")}</a>`
    : "";
  if (!sourceId || !/^source_[a-f0-9]{32}$/.test(sourceId)) {
    body.innerHTML = saved || project;
    if (!saved) status.textContent = appMessage("sourceDownloadNotEligible");
    return;
  }
  const base = "/app/api/v1/sources/" + sourceId;
  const failure = resultPage
    ? null
    : new URLSearchParams(location.search).get("download");
  const permanent =
    failure === "expired" || failure === "deleted" || failure === "unavailable"
      ? failure
      : null;
  const detail = resultPage
    ? `<a class="btn quiet" href="/app/sources/${sourceId}/">${m("inputDetails")}</a>`
    : "";
  let previous = "";
  let archive: string | null = null;
  let paths: string[] = [];
  status.textContent = appMessage("loading");
  function apply(raw: unknown) {
    const source = raw as {
      availability: "ready" | keyof typeof unavailable;
      retention?: import("@latex-renderer/contracts").Retention;
      expiresAt: string | null;
      paths: string[];
    };
    const availability = permanent ?? source.availability;
    const signature = JSON.stringify([availability, source.paths]);
    const ready = availability === "ready";
    const nextArchive = ready ? base + "/archive" : null;
    if (signature !== previous) {
      archive = nextArchive;
      paths = ready ? source.paths : [];
      onReady?.(archive, paths);
    }
    const stamp =
      ready && source.expiresAt !== null
        ? formatDate(source.expiresAt, appLanguage())
        : "";
    const text =
      availability === "not_eligible" && saved
        ? ""
        : ready
          ? source.expiresAt === null
            ? source.retention?.state === "unknown"
              ? ""
              : appMessage("sourceDownloadRetained")
            : appMessage("sourceDownloadExpiresAt", {
                date: stamp,
              })
          : appMessage(unavailable[availability]);
    if (
      signature !== previous &&
      previous &&
      (held(body) || (actions && held(actions)))
    )
      return false;
    const reason = ready
      ? retentionLabel(source.retention, appLanguage(), false)
      : "";
    if (
      !patchReadout(
        status,
        text && reason ? `${text} (${reason})` : text || reason,
        stamp,
      )
    )
      return false;
    status.toggleAttribute("data-dated", ready && !!source.expiresAt);
    if (!resultPage && ready && source.paths.length) {
      const heading = panel.querySelector("h1");
      if (heading)
        heading.textContent =
          source.paths.find((path) => path === "main.tex") ??
          source.paths[0] ??
          appMessage("inputs");
    }
    if (previous === signature) return;
    previous = signature;
    actions?.replaceChildren();
    if (availability === "not_eligible" && saved) {
      body.innerHTML = saved;
      return;
    }
    if (!ready) {
      status.className = "notice";
      status.dataset.icon = "warning";
      body.innerHTML = resultPage
        ? availability === "not_eligible"
          ? project
          : detail
        : `<a class="btn primary" href="/app/">${m("convertToPdf")}</a>`;
      return;
    }
    status.className = "small muted";
    delete status.dataset.icon;
    const zip = `<a class="btn ${resultPage ? "" : "primary"}" href="${base}/archive">${m("inputZip")}</a>`;
    const files = source.paths
      .map((path) => {
        const url = base + "/file?path=" + encodeURIComponent(path);
        return resultPage
          ? `<li><a aria-label="${m("downloadSourceFile", { path })}" href="${url}">${escape(path)}</a></li>`
          : `<tr role="row"><td role="cell" class="main mono">${escape(path)}</td><td role="cell" class="act"><a class="btn quiet wide" aria-label="${m("saveFile")}: ${escape(path)}" href="${url}">${m("saveFile")}</a></td></tr>`;
      })
      .join("");
    if (actions) actions.innerHTML = zip;
    body.innerHTML = resultPage
      ? `<ul class="dl">${files}</ul><div class="actions">${zip}${detail}</div>`
      : `${failure === "failed" ? `<p class="notice" data-icon="failure" role="alert">${m("sourceDownloadUnavailable")}</p>` : ""}<table class="list set" role="table"><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">${m("files")}</th><th role="columnheader"><span class="sr">${m("actions")}</span></th></tr></thead><tbody role="rowgroup">${files}</tbody></table>`;
  }
  if (!resultPage) {
    const from = document.referrer ? new URL(document.referrer) : null;
    const fromJob =
      from?.origin === location.origin &&
      /^\/app\/jobs\/job_[a-f0-9]{32}\/$/.test(from.pathname);
    panel
      .querySelector("h1")
      ?.insertAdjacentHTML(
        "beforebegin",
        `<a class="crumb" data-icon="back" href="${fromJob ? from.pathname : "/app/storage/?inputs=true"}">${m(fromJob ? "conversionResult" : "storageInputs")}</a>`,
      );
    const controller = watchConversion({
      mode: "list",
      sources: [{ url: base, read: fetcher, change: apply }],
      event(e) {
        onReady?.(
          e.state === "fresh" || e.state === "recovered" ? archive : null,
          paths,
        );
        if (!e.lastSuccess)
          status.textContent = appMessage("sourceDownloadUnavailable");
        if (e.status === 404) {
          controller.stop();
          apply({ availability: "unavailable" });
        }
      },
    });
    return controller.refresh;
  }
  let pending: AbortController | undefined;
  const refresh = async () => {
    pending?.abort();
    pending = new AbortController();
    const { signal } = pending;
    try {
      const raw = await json(fetcher, base, { signal });
      if (!signal.aborted) apply(raw);
    } catch {
      if (!signal.aborted && !previous)
        status.textContent = appMessage("sourceDownloadUnavailable");
    }
  };
  void refresh();
  return refresh;
}
