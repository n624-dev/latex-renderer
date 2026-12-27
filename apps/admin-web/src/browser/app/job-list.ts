import { required } from "../admin/view.js";
import {
  patchReadout,
  planRows,
} from "@latex-renderer/client-core/browser-refresh";
import { type Fetcher, json } from "./api.js";
import { showError } from "./errors.js";
import { statusBadge, statusIcon } from "../status.js";
import { formatDate, timeZoneLabel } from "../format.js";
import { escape, messageHtml as m } from "./html.js";
import { jobStatusLabel, statusLabel } from "./job-labels.js";
import { appLanguage, appMessage } from "./messages.js";
import {
  type Conversion,
  active,
  editorUrl,
  hasPdf,
  invalidateConfirmation,
  jobActions,
} from "./job-actions.js";
import { watchConversion, held } from "./conversion-refresh.js";

type Page = {
  items: Conversion[];
  nextCursor: string | null;
  hasMore: boolean;
  historyRetentionDays?: number;
};
const controllers = new WeakMap<HTMLElement, { refresh(): void }>();
const badge = (item: Conversion) =>
  item.status !== "expired" &&
  item.status !== "deleted" &&
  item.stages?.pdf.status === "succeeded" &&
  ["failed", "timeout", "canceled"].includes(item.stages.svg.status)
    ? "partial"
    : item.status;
// The server lists conversions by date and then by ID, newest first.
const newestFirst = (a: Conversion, b: Conversion) =>
  b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
function label(item: Conversion) {
  return (
    jobStatusLabel(item.status, item.stages) +
    (item.status === "expired" && item.canRetry
      ? " (" + appMessage("retryAvailable") + ")"
      : "")
  );
}
export function loadJobs(fetcher: Fetcher, container: HTMLElement, limit = 50) {
  const current = controllers.get(container);
  if (current) {
    current.refresh();
    return Promise.resolve();
  }
  const recent = container.id === "app-recent-jobs";
  const filter = recent
    ? null
    : document.querySelector<HTMLSelectElement>("#app-history-status");
  if (filter) {
    for (const option of filter.options)
      if (option.value) option.textContent = statusLabel(option.value);
    const current = new URL(location.href);
    filter.value = current.searchParams.get("status") ?? "";
    if (!filter.value) filter.value = "";
    filter.onchange = () => {
      if (filter.value) current.searchParams.set("status", filter.value);
      else current.searchParams.delete("status");
      location.assign(current.href);
    };
  }
  const url =
    "/app/api/v1/jobs?pageSize=" +
    String(limit) +
    (filter?.value ? "&status=" + encodeURIComponent(filter.value) : "");
  const rows = new Map<
    string,
    { element: HTMLTableRowElement; item: Conversion }
  >();
  const pending = new Map<string, Conversion>();
  const news = document.createElement("div");
  news.className = "livebar only-btn";
  news.hidden = true;
  news.setAttribute("role", "status");
  const reveal = document.createElement("button");
  reveal.className = "btn";
  news.append(reveal);
  const more = document.createElement("button");
  more.className = "btn";
  more.id = "app-jobs-next";
  more.textContent = appMessage("nextPage");
  const list = document.createElement("div");
  list.innerHTML = `<p class="tz">${m("datesIn", { zone: timeZoneLabel(appLanguage()) })}</p><table class="list stack" role="table"><thead role="rowgroup"><tr role="row">${(["document", "status", "project", "date"] as const).map((k) => `<th scope="col" role="columnheader">${m(k)}</th>`).join("")}${recent ? "" : `<th scope="col" role="columnheader"><span class="sr">${m("actions")}</span></th>`}</tr></thead><tbody role="rowgroup"></tbody></table><div class="pager"><span class="muted small"></span></div>`;
  const body = required(list.querySelector("tbody"), "tbody");
  let cursor: string | null = null,
    loaded = false,
    appended = false;
  function empty() {
    container.innerHTML = `<p>${m("noConversionHistory")}</p>${recent ? "" : `<div class="actions"><a class="btn primary" href="/app/">${m("convertToPdf")}</a></div>`}`;
  }
  const actions = jobActions(fetcher, container, (removed) => {
    if (removed) {
      const tr = rows.get(removed)?.element;
      const neighbor = tr?.nextElementSibling ?? tr?.previousElementSibling;
      const focused = tr?.contains(document.activeElement);
      tr?.remove();
      rows.delete(removed);
      if (!rows.size && !cursor) empty();
      if (focused)
        (neighbor ?? container)
          .querySelector<HTMLElement>("a[href],button")
          ?.focus();
    }
    controller.refresh();
  });
  function menu(item: Conversion, cell: HTMLElement) {
    const date = formatDate(item.createdAt, appLanguage(), "list");
    cell.innerHTML = `<details class="menu"><summary class="btn quiet icon" data-icon="more" aria-label="${m("actions")}: ${escape(item.documentName ?? item.entrypoint)} (${escape(date)}, ${escape(item.id.slice(-8))})"></summary><div class="options"></div></details>`;
    const options = required(
      cell.querySelector<HTMLElement>(".options"),
      ".options",
    );
    if (active(item.status)) {
      actions(item, options, "cancel");
      return;
    }
    if (["deleted", "deleting"].includes(item.status)) {
      cell.replaceChildren();
      return;
    }
    if (hasPdf(item))
      options.insertAdjacentHTML(
        "beforeend",
        `<a class="item" href="/app/api/v1/jobs/${encodeURIComponent(item.id)}/artifacts/result.pdf" download>${m("savePdf")}</a>`,
      );
    const edit = editorUrl(item);
    if (edit)
      options.insertAdjacentHTML(
        "beforeend",
        `<a class="item" href="${escape(edit)}">${m("editTex")}</a>`,
      );
    if (item.canRetry) actions(item, options, "retry");
    if (!item.isFinal && !item.keptReason) {
      if (options.children.length) options.append(document.createElement("hr"));
      actions(item, options, "remove");
    }
  }
  function insert(
    items: Conversion[],
    place: "end" | "start" | "date" = "end",
  ) {
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      if (rows.has(item.id)) continue;
      const tr = document.createElement("tr");
      tr.setAttribute("role", "row");
      tr.innerHTML = `<td class="main" role="cell"><a href="/app/jobs/${encodeURIComponent(item.id)}/">${escape(item.documentName ?? item.entrypoint)}</a></td><td role="cell">${statusBadge(badge(item), label(item))}</td><td role="cell" class="sub">${escape(item.projectName)}</td><td role="cell" class="sub when"><time class="num nowrap">${escape(formatDate(item.createdAt, appLanguage(), "list"))}</time></td>`;
      if (!recent) {
        const cell = tr.insertCell();
        cell.className = "act";
        cell.setAttribute("role", "cell");
        menu(item, cell);
      }
      const [next] =
        place === "date"
          ? [...rows.values()]
              .filter((row) => newestFirst(item, row.item) < 0)
              .sort((a, b) => newestFirst(a.item, b.item))
          : [];
      rows.set(item.id, { element: tr, item });
      if (next) next.element.before(tr);
      else fragment.append(tr);
    }
    if (place === "start") body.prepend(fragment);
    else body.append(fragment);
    if (recent)
      while (body.rows.length > limit) {
        const last = required(
          body.rows[body.rows.length - 1],
          "body.rows[body.rows.length - 1]",
        );
        for (const [id, row] of rows) if (row.element === last) rows.delete(id);
        last.remove();
      }
    if (body.rows.length && !list.isConnected) container.replaceChildren(list);
    if (recent) {
      const link = container.previousElementSibling?.querySelector("a");
      if (link) link.hidden = !rows.size;
    }
  }
  function apply(raw: unknown) {
    const page = raw as Page;
    if (!Array.isArray(page.items))
      throw new Error(appMessage("theServerReturnedAnInvalidResponse"));
    // Older conversions fill the page after a deletion. They are not news.
    const [newest] = [...rows.values()]
      .map((row) => row.item)
      .sort(newestFirst);
    if (newest && !(recent && rows.size >= limit))
      insert(
        page.items.filter((item) => newestFirst(newest, item) < 0),
        "date",
      );
    const view = planRows([...rows.keys()], page.items, {
      atTop: scrollY === 0,
      selected: document.getSelection()?.isCollapsed === false,
      focused: held(container) || held(news),
      dialogOpen: !!document.querySelector("dialog[open]"),
    });
    // Match the history cursor. Older rows may simply have moved to another page.
    const last = page.items.at(-1);
    const covered = (item: Conversion) =>
      !page.hasMore ||
      (last !== undefined &&
        (item.createdAt > last.createdAt ||
          (item.createdAt === last.createdAt && item.id >= last.id)));
    let complete = true;
    for (const { id, row } of view.existing) {
      const previous = required(rows.get(id), "rows.get(id)");
      if (!row && !covered(previous.item)) continue;
      if (!row && filter?.value) {
        if (held(previous.element)) {
          complete = false;
          continue;
        }
        invalidateConfirmation(id);
        previous.element.remove();
        rows.delete(id);
        if (!rows.size && !page.items.length) empty();
        continue;
      }
      const item = row ?? {
        ...previous.item,
        status: "deleted",
        canRetry: false,
      };
      if (JSON.stringify(item) === JSON.stringify(previous.item)) continue;
      invalidateConfirmation(id);
      const tr = previous.element;
      if (held(tr)) {
        complete = false;
        continue;
      }
      const state = required(tr.querySelector<HTMLElement>(".state"), ".state");
      patchReadout(required(state.querySelector("span"), "span"), label(item));
      state.dataset.icon = statusIcon(badge(item));
      patchReadout(
        required(tr.cells[2], "tr.cells[2]"),
        item.projectName ?? "",
      );
      const name = tr.querySelector("a");
      if (name) {
        patchReadout(name, item.documentName ?? item.entrypoint);
        if (!row) name.removeAttribute("href");
      }
      if (!recent) menu(item, required(tr.cells[4], "tr.cells[4]"));
      previous.item = item;
    }
    if (
      !loaded ||
      (!appended && !more.disabled && (!cursor || !page.hasMore))
    ) {
      cursor = page.nextCursor;
      if (!cursor && document.activeElement !== more) more.remove();
      if (!recent && page.hasMore)
        required(list.querySelector(".pager"), ".pager").append(more);
    }
    if (!recent && page.historyRetentionDays)
      patchReadout(
        required(list.querySelector(".pager span"), ".pager span"),
        appMessage("historyDays", { days: page.historyRetentionDays }),
      );
    if (!loaded && !page.items.length) empty();
    if (!loaded) insert(page.items);
    else {
      for (const item of view.pending) pending.set(item.id, item);
      for (const item of view.prepend)
        if (pending.has(item.id)) pending.set(item.id, item);
      for (const [id, item] of pending)
        if (covered(item) && !page.items.some((r) => r.id === id))
          pending.delete(id);
      const immediate = view.prepend.filter((item) => !pending.has(item.id));
      if (immediate.length && !pending.size) insert(immediate, "start");
      else for (const item of immediate) pending.set(item.id, item);
      news.hidden = !pending.size;
      if (pending.size)
        reveal.textContent = appMessage("newConversions", {
          count: pending.size,
        });
    }
    loaded = true;
    return complete;
  }
  reveal.onclick = () => {
    insert([...pending.values()].sort(newestFirst), "start");
    pending.clear();
    news.hidden = true;
    body.querySelector<HTMLAnchorElement>("a[href]")?.focus();
    window.scrollTo(0, 0);
  };
  more.onclick = () => {
    if (!cursor || more.disabled) return;
    more.disabled = true;
    void json(fetcher, url + "&cursor=" + encodeURIComponent(cursor))
      .then((raw) => {
        const page = raw as Page;
        insert(page.items);
        appended = true;
        cursor = page.nextCursor;
        if (!page.hasMore) more.remove();
      })
      .catch(showError)
      .finally(() => {
        more.disabled = false;
      });
  };
  document.querySelector("main")?.append(news);
  const controller = watchConversion(
    {
      mode: recent ? "return" : "list",
      sources: [{ url, read: fetcher, change: apply }],
      event(e) {
        if (e.state === "forbidden" || e.state === "signed-out")
          more.disabled = true;
      },
    },
    container,
  );
  controllers.set(container, controller);
  return Promise.resolve();
}
