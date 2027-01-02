import { required } from "../admin/view.js";
import {
  patchReadout,
  planRows,
} from "@latex-renderer/client-core/browser-refresh";
import { type Fetcher, json } from "./api.js";
import { showError } from "./errors.js";
import { statusBadge, statusIcon } from "../status.js";
import { dateHtml, formatDate, formatEngine } from "../format.js";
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
import { showJobPins } from "./pinned-fonts.js";
import { positionMenu } from "../menus.js";
import { sourceBundleLink } from "./source-downloads.js";
import { outputStateHtml } from "./output-retention.js";
import { watchConversion, held } from "./conversion-refresh.js";

type HistoryItem = Conversion & {
  results?: { pdf: boolean; svg: string[]; bundleEligible?: boolean } | null;
};
type Page = {
  items: HistoryItem[];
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
function covered(page: Page, item: Conversion) {
  const last = page.items.at(-1);
  return (
    !page.hasMore ||
    (last !== undefined &&
      (item.createdAt > last.createdAt ||
        (item.createdAt === last.createdAt && item.id >= last.id)))
  );
}
function label(item: Conversion) {
  return (
    jobStatusLabel(item.status, item.stages) +
    (item.status === "expired" && item.canRetry
      ? " (" + appMessage("retryAvailable") + ")"
      : "")
  );
}
function savePdfLink(id: string, style: string) {
  return `<a class="${style}" href="/app/api/v1/jobs/${encodeURIComponent(id)}/artifacts/result.pdf" download>${m("savePdf")}</a>`;
}

function sourceRetention(item: HistoryItem) {
  if (item.status === "deleted" || item.status === "deleting") return "";
  if (item.status === "expired")
    return `${m("expired")}: ${dateHtml(formatDate(item.expiredAt, appLanguage()))}`;
  if (item.results) return outputStateHtml(item);
  return !active(item.status) && item.retentionExpiresAt
    ? `${m("unavailableDeadline")}: ${dateHtml(formatDate(item.retentionExpiresAt, appLanguage()))}`
    : "";
}

function sourceResults(item: HistoryItem) {
  if (["deleted", "deleting", "expired"].includes(item.status)) return "";
  const base = "/app/api/v1/jobs/" + encodeURIComponent(item.id);
  const results = item.results;
  if (!results)
    return m(active(item.status) ? "filesAreNotReadyYetWait" : "noOutputFiles");
  const pdf = results.pdf ? savePdfLink(item.id, "btn quiet") : "";
  const svg = results.svg.length
    ? `<details><summary class="btn quiet">${m("svgArtifactsCount", { count: results.svg.length })}</summary><ul class="dl">${results.svg.map((path) => `<li><a href="${base}/artifacts/${encodeURIComponent(path)}" download>${escape(path.split("/").at(-1))}</a></li>`).join("")}</ul></details>`
    : item.stages && item.stages.svg.status !== "succeeded"
      ? `<span class="small muted">SVG: ${escape(statusLabel(item.stages.svg.status))}</span>`
      : "";
  const bundle = results.bundleEligible === true ? sourceBundleLink(base) : "";
  return `<div class="actions">${pdf}${svg}${bundle}</div>`;
}

export function loadJobs(
  fetcher: Fetcher,
  container: HTMLElement,
  limit = 50,
  sourceId?: string,
) {
  const current = controllers.get(container);
  if (current) {
    current.refresh();
    return Promise.resolve();
  }
  const recent = container.id === "app-recent-jobs";
  let refreshRecent = false;
  const filter =
    recent || sourceId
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
  const jobsUrl = (size: number) =>
    "/app/api/v1/jobs?pageSize=" +
    String(size) +
    (sourceId ? "&sourceId=" + encodeURIComponent(sourceId) : "") +
    (filter?.value ? "&status=" + encodeURIComponent(filter.value) : "");
  const url = jobsUrl(limit);
  const invalidPage = () =>
    new Error(appMessage("theServerReturnedAnInvalidResponse"));
  function readPage(raw: unknown) {
    const page = raw as Page;
    if (!Array.isArray(page.items)) throw invalidPage();
    // Older servers may ignore an unknown query parameter.
    if (
      sourceId &&
      (page.items.some((item) => item.sourceId !== sourceId) ||
        typeof page.hasMore !== "boolean" ||
        (page.hasMore
          ? !page.items.length ||
            typeof page.nextCursor !== "string" ||
            !page.nextCursor
          : page.nextCursor !== null))
    )
      throw invalidPage();
    return page;
  }
  const rows = new Map<
    string,
    { element: HTMLTableRowElement; item: HistoryItem }
  >();
  const pending = new Map<string, HistoryItem>();
  // Refresh the displayed history as one snapshot. New conversions can push
  // known Jobs past the first cursor even before the user loads another page.
  async function readHistory(_url: string, init: RequestInit) {
    const known = [...rows.values()]
      .map(({ item }) => item)
      .filter((item) => item.status !== "deleted")
      .concat([...pending.values()])
      .sort(newestFirst);
    const maxPageSize = 100;
    const size = Math.min(maxPageSize, Math.max(limit, known.length));
    const headers = new Headers(init.headers);
    async function read(path: string) {
      init.signal?.throwIfAborted();
      const result = await fetcher(path, { ...init, headers });
      if (result.status === 304 && !headers.has("If-None-Match"))
        throw invalidPage();
      return result;
    }
    // A cached first page cannot validate rows appended since the last refresh.
    if (appended || known.length > maxPageSize) headers.delete("If-None-Match");
    const response = await read(jobsUrl(size));
    const oldest = known.at(-1);
    if (response.status !== 200 || !oldest) return response;
    const page = readPage(await response.clone().json());
    const seen = new Set<string>();
    headers.delete("If-None-Match");
    for (const [index, item] of known.entries()) {
      // Read full batches through a burst. Once we reach known history,
      // request only the outstanding rows so small shifts keep the pager.
      while (!covered(page, item)) {
        if (!page.nextCursor) throw invalidPage();
        seen.add(page.nextCursor);
        const count =
          index === 0
            ? maxPageSize
            : Math.min(maxPageSize, known.length - index);
        const next =
          jobsUrl(count) + "&cursor=" + encodeURIComponent(page.nextCursor);
        const result = await read(next);
        if (result.status !== 200) return result;
        const more = readPage(await result.json());
        if (
          (more.nextCursor && seen.has(more.nextCursor)) ||
          more.items.some((row) => covered(page, row))
        )
          throw invalidPage();
        // A full batch may reach past the user's last page. Keep that
        // cursor when its boundary row is still present.
        if (cursor && count > known.length) {
          const end = more.items.findIndex((row) => row.id === oldest.id);
          if (end >= 0 && end + 1 < more.items.length) {
            more.items.length = end + 1;
            more.nextCursor = cursor;
            more.hasMore = true;
          }
        }
        page.items.push(...more.items);
        page.nextCursor = more.nextCursor;
        page.hasMore = more.hasMore;
      }
    }
    return seen.size ? Response.json(page) : response;
  }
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
  const columns = sourceId
    ? ([
        "document",
        "status",
        "engine",
        "date",
        "storageStatus",
        "result",
      ] as const)
    : (["document", "status", "project", "date"] as const);
  list.innerHTML = `<table class="list stack" role="table"><thead role="rowgroup"><tr role="row">${columns.map((k) => `<th scope="col" role="columnheader">${m(k)}</th>`).join("")}${recent || sourceId ? "" : `<th scope="col" role="columnheader"><span class="sr">${m("actions")}</span></th>`}</tr></thead><tbody role="rowgroup"></tbody></table><div class="pager"><span class="muted small"></span></div>`;
  const body = required(list.querySelector("tbody"), "tbody");
  let cursor: string | null = null,
    loaded = false,
    appended = false;
  function empty() {
    container.innerHTML = `<p>${m("noConversionHistory")}</p>${recent || sourceId ? "" : `<div class="actions"><a class="btn primary" href="/app/">${m("convertToPdf")}</a></div>`}`;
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
    const date = formatDate(item.createdAt, appLanguage());
    cell.innerHTML = `<details class="menu"><summary class="btn quiet icon" data-icon="more" aria-label="${m("actions")}: ${escape(item.documentName ?? item.entrypoint)} (${escape(date)})"></summary><div class="options"></div></details>`;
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
      options.insertAdjacentHTML("beforeend", savePdfLink(item.id, "item"));
    const edit = editorUrl(item);
    if (edit)
      options.insertAdjacentHTML(
        "beforeend",
        `<a class="item" href="${escape(edit)}">${m("editTex")}</a>`,
      );
    if (item.canRetry) {
      const menu = required(cell.querySelector("details"), "details");
      const pins = document.createElement("div");
      pins.className = "pinned-fonts label";
      pins.setAttribute("role", "status");
      options.append(pins);
      let read: AbortController | undefined;
      menu.ontoggle = () => {
        read?.abort();
        pins.replaceChildren();
        if (!menu.open) return;
        pins.textContent = appMessage("loading");
        read = new AbortController();
        const { signal } = read;
        void json(fetcher, "/app/api/v1/jobs/" + encodeURIComponent(item.id), {
          signal,
        })
          .catch(() => undefined)
          .then((owner) => {
            if (signal.aborted || !menu.open || !menu.isConnected) return;
            showJobPins(pins, item.id, owner as Conversion | undefined);
            positionMenu(menu);
          });
      };
      actions(item, options, "retry");
    }
    if (!item.isFinal && !item.keptReason) {
      if (options.children.length) options.append(document.createElement("hr"));
      actions(item, options, "remove");
    }
  }
  function renderOutputs(item: HistoryItem, tr: HTMLTableRowElement) {
    required(tr.cells[4], "storage").innerHTML = sourceRetention(item);
    const cell = required(tr.cells[5], "result");
    cell.innerHTML = sourceResults(item);
    for (const control of cell.querySelectorAll("a, summary"))
      control.setAttribute("aria-describedby", item.id);
  }
  function insert(
    items: HistoryItem[],
    place: "end" | "start" | "date" = "end",
  ) {
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      if (rows.has(item.id)) continue;
      const tr = document.createElement("tr");
      tr.setAttribute("role", "row");
      tr.innerHTML = `<td class="main" role="cell"><a href="/app/jobs/${encodeURIComponent(item.id)}/">${escape(item.documentName ?? item.entrypoint)}</a></td><td role="cell">${statusBadge(badge(item), label(item))}</td><td role="cell" class="sub">${escape(item.projectName)}</td><td role="cell" class="sub when"><time class="num nowrap">${escape(formatDate(item.createdAt, appLanguage()))}</time></td>`;
      if (sourceId) {
        const name = required(tr.querySelector("a"), "a");
        name.id = item.id;
        required(tr.cells[2], "engine").textContent = formatEngine(
          item.engine ?? "",
        );
        const storage = tr.insertCell();
        storage.className = "sub small muted";
        storage.dataset.dated = "";
        storage.setAttribute("role", "cell");
        const result = tr.insertCell();
        result.className = "outputs";
        result.setAttribute("role", "cell");
        renderOutputs(item, tr);
      } else if (!recent) {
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
    const page = readPage(raw);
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
      // An explicit batch refresh can arrive while the form above the list is in view.
      atTop: scrollY === 0 || (recent && (!rows.size || refreshRecent)),
      selected: document.getSelection()?.isCollapsed === false,
      focused: held(container) || held(news),
      dialogOpen: !!document.querySelector("dialog[open]"),
    });
    if (refreshRecent && !view.pending.length) {
      for (const item of view.prepend) pending.delete(item.id);
      refreshRecent = false;
    }
    let complete = true;
    for (const { id, row } of view.existing) {
      const previous = required(rows.get(id), "rows.get(id)");
      // Revoke before deferring a focused row. Its individual files stay usable.
      if (
        sourceId &&
        previous.item.results?.bundleEligible &&
        row?.results?.bundleEligible !== true
      ) {
        previous.element.querySelector("[data-bundle]")?.remove();
        previous.item.results.bundleEligible = false;
      }
      if (!row && !covered(page, previous.item)) continue;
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
      if (sourceId) {
        if (!row) tr.querySelector("a")?.removeAttribute("href");
        renderOutputs(item, tr);
        previous.item = item;
        continue;
      }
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
      (sourceId && !more.disabled) ||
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
      const incoming = new Set(page.items.map((item) => item.id));
      for (const [id, item] of pending) {
        if (covered(page, item)) {
          if (!incoming.has(id)) pending.delete(id);
        } else if (sourceId && item.results)
          item.results.bundleEligible = false;
      }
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
        const page = readPage(raw);
        const first = body.rows.length;
        insert(page.items);
        if (
          sourceId &&
          (document.activeElement === more ||
            document.activeElement === document.body)
        )
          body.rows[first]?.querySelector("a")?.focus();
        appended = true;
        cursor = page.nextCursor;
        if (!page.hasMore) more.remove();
        // Discard any in-flight snapshot of the shorter list.
        if (sourceId) controller.refresh();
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
      sources: [{ url, read: sourceId ? readHistory : fetcher, change: apply }],
      event(e) {
        if (sourceId)
          container.toggleAttribute(
            "data-history-stale",
            e.state !== "fresh" && e.state !== "recovered",
          );
        if (e.state === "forbidden" || e.state === "signed-out") {
          more.disabled = true;
          if (sourceId) {
            news.hidden = true;
            container.hidden = true;
          }
        }
      },
    },
    container,
  );
  controllers.set(container, {
    refresh() {
      refreshRecent = recent;
      controller.refresh();
    },
  });
  return Promise.resolve();
}
