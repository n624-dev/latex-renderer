import { formatDate } from "../format.js";
import type { AppMessage } from "../../app-messages.js";
import { type Fetcher, json } from "./api.js";
import { escape } from "./html.js";
import { appLanguage, appMessage } from "./messages.js";

const sourceUnavailableMessages = {
  expired: "sourceDownloadExpired",
  deleted: "sourceDownloadDeleted",
  not_eligible: "sourceDownloadNotEligible",
  not_ready: "filesAreNotReadyYetWait",
  unavailable: "sourceDownloadUnavailable",
} as const satisfies Record<string, AppMessage>;

export function loadSourceDownloads(
  fetcher: Fetcher,
  panel: HTMLElement,
  sourceId: string | null,
  resultPage = false,
  jobSet?: HTMLAnchorElement,
) {
  const validId = sourceId !== null && /^source_[a-f0-9]{32}$/.test(sourceId);
  const status =
    panel.querySelector<HTMLElement>('[role="status"]') ??
    panel.appendChild(document.createElement("p"));
  status.setAttribute("role", "status");
  if (resultPage)
    status.insertAdjacentHTML(
      "beforebegin",
      `<h2>${escape(appMessage("sourceDownloads"))}</h2>`,
    );
  const actions = panel.appendChild(document.createElement("div"));
  if (!validId) {
    status.textContent = appMessage("sourceDownloadNotEligible");
    return;
  }
  const base = `/app/api/v1/sources/${sourceId}`;
  const detail = resultPage
    ? `<a href="/app/sources/${sourceId}/">${escape(appMessage("sourceDetails"))}</a>`
    : "";
  const failure = resultPage
    ? null
    : new URLSearchParams(location.search).get("download");
  const permanentFailure =
    failure === "expired" || failure === "deleted" || failure === "unavailable"
      ? failure
      : undefined;
  let pending: AbortController | undefined;
  const refresh = async () => {
    pending?.abort();
    pending = new AbortController();
    const { signal } = pending;
    try {
      const source = (await json(fetcher, base, { signal })) as {
        availability: "ready" | keyof typeof sourceUnavailableMessages;
        expiresAt: string | null;
        paths: string[];
      };
      if (signal.aborted) return;
      const availability = permanentFailure ?? source.availability;
      if (availability !== "ready") {
        status.textContent = appMessage(
          sourceUnavailableMessages[availability],
        );
        actions.innerHTML = detail;
        return;
      }
      status.textContent =
        source.expiresAt === null
          ? appMessage("sourceDownloadRetained")
          : appMessage("sourceDownloadExpiresAt", {
              date: formatDate(source.expiresAt, appLanguage()),
            });
      const files = source.paths.map(
        (path) =>
          `<a href="${base}/file?path=${encodeURIComponent(path)}">${escape(appMessage("downloadSourceFile", { path }))}</a>`,
      );
      actions.innerHTML = `
        ${failure === "failed" ? `<p role="alert">${escape(appMessage("sourceDownloadUnavailable"))}</p>` : ""}
        <div class="actions"><a class="button secondary" href="${base}/archive">${escape(appMessage("downloadSourceZip"))}</a>
        ${files.length === 1 ? files[0] : ""}${detail}</div>
        ${files.length > 1 ? `<ul>${files.map((link) => `<li>${link}</li>`).join("")}</ul>` : ""}`;
      if (jobSet) actions.querySelector(".actions")?.append(jobSet);
    } catch {
      if (signal.aborted) return;
      status.textContent = appMessage(
        sourceUnavailableMessages[permanentFailure ?? "unavailable"],
      );
      actions.replaceChildren();
    }
  };
  status.textContent = appMessage("loading");
  void refresh();
  return refresh;
}
