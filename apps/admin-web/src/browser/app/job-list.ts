import { type Fetcher, json } from "./api.js";
import { showError } from "./errors.js";
import { statusBadge } from "../status.js";
import { formatDate, timeZoneLabel } from "../format.js";
import { escape } from "./html.js";
import { jobStatusLabel } from "./job-labels.js";
import { appLanguage, appMessage } from "./messages.js";

export async function loadJobs(
  fetcher: Fetcher,
  container: HTMLElement,
  limit = 50,
) {
  let cursor: string | null = null;
  const render = (items: Array<Record<string, unknown>>, hasMore: boolean) => {
    if (items.length === 0) {
      container.textContent = appMessage("noConversionHistory");
      return;
    }
    container.innerHTML = `<p class="tz">${escape(appMessage("date"))} (${escape(timeZoneLabel(appLanguage()))})</p><div class="table-wrap"><table role="table" class="responsive-table"><thead role="rowgroup"><tr role="row"><th role="columnheader">${escape(appMessage("document"))}</th><th role="columnheader">${escape(appMessage("project"))}</th><th role="columnheader">${escape(appMessage("status"))}</th><th role="columnheader">${escape(appMessage("date"))}</th><th role="columnheader">${escape(appMessage("actions"))}</th></tr></thead><tbody role="rowgroup">${items
      .map(
        (item) =>
          `<tr role="row"><td role="cell" data-label="${escape(appMessage("document"))}">${escape(item.documentName)}</td><td role="cell" data-label="${escape(appMessage("project"))}">${escape(item.projectName ?? "—")}</td><td role="cell" data-label="${escape(appMessage("status"))}">${statusBadge(String(item.status), jobStatusLabel(String(item.status), item.stages))}</td><td role="cell" data-label="${escape(appMessage("date"))}">${escape(formatDate(String(item.createdAt), appLanguage(), "list"))}</td><td role="cell" data-label="${escape(appMessage("actions"))}"><a class="button secondary" href="/app/jobs/${encodeURIComponent(String(item.id))}/">${escape(appMessage("result"))}</a></td></tr>`,
      )
      .join(
        "",
      )}</tbody></table></div>${hasMore ? `<div class="actions"><button type="button" class="secondary" id="app-jobs-next">${escape(appMessage("nextPage"))}</button></div>` : ""}`;
    const next = document.querySelector<HTMLButtonElement>("#app-jobs-next");
    if (next)
      next.onclick = () => {
        if (next.disabled) return;
        next.disabled = true;
        void loadPage(true).catch((error: unknown) => {
          if (next.isConnected) next.disabled = false;
          showError(error);
        });
      };
  };
  let items: Array<Record<string, unknown>> = [];
  const loadPage = async (append = false) => {
    const query = new URLSearchParams({ pageSize: String(limit) });
    if (cursor) query.set("cursor", cursor);
    const value = (await json(fetcher, `/app/api/v1/jobs?${query}`)) as {
      items: Array<Record<string, unknown>>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    items = append ? [...items, ...value.items] : value.items;
    cursor = value.nextCursor;
    render(items, value.hasMore);
  };
  await loadPage();
}
