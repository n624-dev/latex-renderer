import { type Fetcher, json } from "./api.js";
import { showError } from "./errors.js";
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
    container.innerHTML = `<div class="table-wrap"><table class="responsive-table"><thead><tr><th>${escape(appMessage("document"))}</th><th>${escape(appMessage("project"))}</th><th>${escape(appMessage("status"))}</th><th>${escape(appMessage("date"))}</th><th>${escape(appMessage("actions"))}</th></tr></thead><tbody>${items
      .map(
        (item) =>
          `<tr><td data-label="${escape(appMessage("document"))}">${escape(item.documentName)}</td><td data-label="${escape(appMessage("project"))}">${escape(item.projectName ?? "—")}</td><td data-label="${escape(appMessage("status"))}">${escape(jobStatusLabel(String(item.status), item.stages))}</td><td data-label="${escape(appMessage("date"))}">${escape(new Date(String(item.createdAt)).toLocaleString(appLanguage()))}</td><td data-label="${escape(appMessage("actions"))}"><a class="button secondary" href="/app/jobs/${encodeURIComponent(String(item.id))}/">${escape(appMessage("result"))}</a></td></tr>`,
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
