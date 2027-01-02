import { required } from "../admin/view.js";
import { formatDate, formatEngine } from "../format.js";
import { JOB_ID_PATTERN } from "../render/job-status.js";
import { json } from "./api.js";
import { type DetailRefresh, observeDisclosure } from "./detail-refresh.js";
import { showError } from "./errors.js";
import { escape, messageHtml as m, pageCountHtml } from "./html.js";
import { type Conversion, active, hasPdf } from "./job-actions.js";
import { appLanguage, appMessage } from "./messages.js";
import {
  fontComparison,
  readManifest,
  type ProductionResult,
} from "./production.js";

type Comparison = ProductionResult<"compare_render_quality">;
type Page = { items: Conversion[]; nextCursor: string | null };

function report(value: Comparison) {
  const observed = (result?: Comparison["visual"]) =>
    m(
      result === "same_observation"
        ? "pdfSame"
        : result === "changed_observation"
          ? "pdfChanged"
          : "pdfUnchecked",
    );
  const { comparedPages, changedPreviewPages, maxPageSidePixels } =
    value.visualCoverage;
  const link = (job: string, n: number, label: string) =>
    `<a class="link" href="/app/jobs/${encodeURIComponent(job)}/?page=${n}#preview"><span>${label} <span class="nowrap">${m("pageNumber", { page: n })}</span></span></a>`;
  return `<dl class="details">
    <dt>${m("pdfMetadata")}</dt><dd>${observed(value.pdfMetadata)}</dd>
    <dt>${m("pdfText")}</dt><dd>${observed(value.extractedText)}</dd>
    <dt>${m("pdfFontInfo")}</dt><dd>${observed(value.fontInventory)}</dd>
    <dt>${m("pdfPageInfo")}</dt><dd>${observed(value.pageInfo)}</dd>
    <dt>${m("pdfVisual")}</dt><dd>${observed(value.visual)}<br><span class="page-count">${pageCountHtml(comparedPages)}</span> <span class="nowrap">(${escape(maxPageSidePixels)} px)</span></dd>
    </dl>${fontComparison(value.fontDiff)}${
      changedPreviewPages.length
        ? `<h3>${m("changedPages")}</h3><ul class="files">${changedPreviewPages
            .filter(
              (n) => Number.isSafeInteger(n) && n > 0 && n <= comparedPages,
            )
            .map(
              (n) =>
                `<li class="actions">${link(value.before.jobId, n, m("otherPdf"))}${link(value.after.jobId, n, m("currentPdf"))}</li>`,
            )
            .join("")}</ul>`
        : ""
    }`;
}

export function installComparison(
  page: DetailRefresh,
  root: HTMLElement,
  project: string,
  current: string,
) {
  const details = root.appendChild(document.createElement("details"));
  details.className = "pdf-comparison";
  details.innerHTML = `<summary>${m("comparePdf")}</summary>
    <div class="stack"><div class="inline-form">
    <label class="field"><span>${m("otherPdf")}</span><select disabled></select></label>
    <button class="btn" data-more hidden>${m("fontMore")}</button>
    <button class="btn" data-compare disabled>${m("comparePdf")}</button></div>
    <div class="actions" data-selected hidden><bdi></bdi><span class="engine"></span></div>
    <div class="stack" role="status">${m("loading")}</div></div>`;
  const select = required(details.querySelector("select"), "select"),
    selection = required(
      details.querySelector<HTMLElement>("[data-selected]"),
      "selection",
    ),
    more = required(
      details.querySelector<HTMLButtonElement>("[data-more]"),
      "more",
    ),
    compare = required(
      details.querySelector<HTMLButtonElement>("[data-compare]"),
      "compare",
    ),
    output = required(
      details.querySelector<HTMLElement>("[role=status]"),
      "status",
    ),
    url =
      "/app/api/v1/jobs?pageSize=50&projectId=" + encodeURIComponent(project);
  let cursor: string | null = null,
    appended = false,
    pending = false;
  const options = new Map<string, HTMLOptionElement>();
  function labelOptions() {
    // A later page can add a collision with a previously unique minute.
    const minutes = new Map<string, number>();
    for (const { dataset } of options.values()) {
      const minute = dataset.minute ?? "";
      minutes.set(minute, (minutes.get(minute) ?? 0) + 1);
    }
    const groups = new Map<string, HTMLOptionElement[]>();
    for (const option of options.values()) {
      const { minute = "", createdAt, document: name, engine } = option.dataset;
      const label =
        minutes.get(minute) === 1
          ? minute
          : [formatDate(createdAt, appLanguage(), "log"), name, engine]
              .filter(Boolean)
              .join(" ");
      const key = label
        .trim()
        .replace(/[ \t\r\n]+/g, " ")
        .normalize();
      const group = groups.get(key) ?? [];
      group.push(option);
      groups.set(key, group);
    }
    for (const [label, group] of groups) {
      group.forEach((option, index) => {
        // Only indistinguishable copies need a position within their group.
        const text = group.length === 1 ? label : `(${index + 1}) ${label}`;
        if (option.textContent !== text) option.textContent = text;
      });
    }
  }
  function describeSelection() {
    const selected = select.selectedOptions.item(0)?.dataset;
    required(selection.querySelector("bdi"), "document").textContent =
      selected?.document ?? "";
    required(selection.querySelector(".engine"), "engine").textContent =
      selected?.engine ?? "";
    selection.hidden = !selected;
  }
  function add(value: Page, first: boolean) {
    const selected = select.value;
    for (const item of value.items) {
      if (item.id === current || !JOB_ID_PATTERN.test(item.id)) continue;
      if (
        item.projectId !== project ||
        !hasPdf(item) ||
        active(item.status) ||
        item.hasOutputs === false
      ) {
        options.get(item.id)?.remove();
        options.delete(item.id);
        continue;
      }
      const option = options.get(item.id) ?? new Option("", item.id);
      option.dataset.dated = "";
      option.dataset.createdAt = item.createdAt;
      option.dataset.minute = formatDate(item.createdAt, appLanguage());
      option.dataset.document = item.documentName ?? item.entrypoint;
      option.dataset.engine = formatEngine(item.engine ?? "");
      if (!options.has(item.id)) {
        options.set(item.id, option);
        select.add(option);
      }
    }
    if (first && !value.nextCursor) {
      const ids = new Set(value.items.map((item) => item.id));
      for (const [id, option] of options)
        if (!ids.has(id)) {
          option.remove();
          options.delete(id);
        }
    }
    labelOptions();
    if (options.has(selected)) select.value = selected;
    if (!first || !appended || !value.nextCursor) cursor = value.nextCursor;
    more.hidden = !cursor;
    select.disabled = compare.disabled = !options.size;
    describeSelection();
    if (selected !== select.value || !selected)
      output.textContent = options.size ? "" : appMessage("noMatchingItems");
  }
  const stop = observeDisclosure(page, details, {
    url,
    change(raw) {
      if (pending || document.activeElement === select) return false;
      add(raw as Page, true);
    },
  });
  more.onclick = () => {
    if (!cursor || pending) return;
    pending = more.disabled = compare.disabled = true;
    void json(page.fetcher, url + "&cursor=" + encodeURIComponent(cursor))
      .then((raw) => {
        add(raw as Page, false);
        appended = true;
        if (more.hidden) select.focus();
      })
      .catch(showError)
      .finally(() => {
        pending = more.disabled = false;
        compare.disabled = !options.size;
      });
  };
  select.onchange = () => {
    describeSelection();
    output.replaceChildren();
  };
  async function target(jobId: string) {
    const manifest = await readManifest(page.fetcher, jobId, 0, 1);
    if (
      manifest.production?.projectId !== project ||
      !manifest.pdfSha256 ||
      !/^[a-f0-9]{64}$/.test(manifest.pdfSha256)
    )
      throw new Error(appMessage("changed"));
    return { jobId, pdfSha256: manifest.pdfSha256 };
  }
  compare.onclick = () => {
    const other = select.value;
    if (!options.has(other) || pending || root.closest("[data-readonly]"))
      return;
    pending = compare.disabled = more.disabled = select.disabled = true;
    output.textContent = appMessage("loading");
    void Promise.all([target(other), target(current)])
      .then(async ([before, after]) => {
        if (details.hidden || !details.isConnected) return;
        const result = (await json(
          page.fetcher,
          "/app/api/v1/pdf-inspections/compare",
          {
            method: "POST",
            body: JSON.stringify({ before, after }),
          },
        )) as Comparison;
        if (
          result.before.jobId !== other ||
          result.after.jobId !== current ||
          result.before.pdfSha256 !== before.pdfSha256 ||
          result.after.pdfSha256 !== after.pdfSha256
        )
          throw new Error(appMessage("changed"));
        output.innerHTML = report(result);
      })
      .catch((error: unknown) => {
        output.replaceChildren();
        showError(error);
      })
      .finally(() => {
        pending = compare.disabled = more.disabled = select.disabled = false;
      });
  };
  return stop;
}
