import { retentionLabel } from "@latex-renderer/shared/retention-labels";
import {
  resolveDisplayLocale,
  sourceSearchNotice,
} from "@latex-renderer/shared/locale";
import { required } from "../admin/view.js";
import type { SourceDownloadPage } from "@latex-renderer/contracts";
import type { RefreshSource } from "@latex-renderer/client-core/browser-refresh";
import type { AppMessage } from "../../app-messages.js";
import { dateHtml, formatBytes as bytes } from "../format.js";
import { json, type Fetcher } from "./api.js";
import { showError } from "./errors.js";
import { escape, messageHtml as t } from "./html.js";
import { projectCount } from "./project-count.js";
import { appLanguage, appMessage as msg } from "./messages.js";
import {
  busy,
  date,
  invalidate,
  menu,
  projectDialog,
  readout,
  revisionName,
  rows,
  table,
  watchProjects,
  type Project,
  type Revision,
} from "./project-view.js";

interface Breakdown {
  sourceBytes: number;
  outputBytes: number;
  reservedOutputBytes: number;
  reservationCount: number;
}
interface Account extends Breakdown {
  activeJobs?: { used: number; limit: number };
  quotaBytes: number;
  quotaUsedBytes: number;
  outputReservationBytes: number;
  items: (Project & { sourceBytes: number })[];
  nextCursor: string | null;
  unassigned: { count: number; bytes: number };
}
interface Usage {
  project: Breakdown & {
    jobMetadataBytes: number;
    previewReservationBytes: number;
  };
  user: Account;
  measuredAt: string;
}
interface Entry {
  revisionId: string;
  sourceId: string;
  sourceBytes: number;
  reasons: string[];
}
interface Plan {
  entries: Entry[];
  planHash: string;
  estimatedSourceBytes: number;
  sharedSourceBytes: number;
}
interface Receipt {
  removed: string[];
  estimatedSourceBytes: number;
  retainedSources?: { sourceId: string; reasons: string[] }[];
}
interface Result {
  id: string;
  entrypoint: string | null;
  createdAt: string;
  outputBytes: number;
  projectName: string | null;
  projectId: string | null;
  isFinal: boolean;
  keptReason?: "latest" | "all" | "individual";
  sourceRetention?: import("@latex-renderer/contracts").Retention;
  sourceExpiresAt: string | null;
}
interface Choice {
  id: string;
  name: string;
  createdAt: string;
  size: number;
  reasons: string[];
  project?: string;
  expires?: string;
  expiryDate?: string;
  oneOff?: boolean;
}

const labels: Record<string, AppMessage> = {
  latest: "keepLatest",
  protected: "keepProtected",
  linked_job: "keepHistory",
  draft_origin: "keepDraft",
  reviewed: "keepReview",
  adopted: "keepAdopted",
  final: "finalVersion",
  kept: "keptOutput",
  revision_reference: "storageShared",
  draft_reference: "keepDraft",
  job_reference: "keepHistory",
  draft_input_reference: "keepDraft",
  job_lease: "converting",
  download_lease: "storageDownload",
  backup_check_pending: "storageBackup",
  backup_protection: "storageBackup",
  source_expiry: "storageExpiry",
  cleanup_retry: "storagePending",
  cleanup_failed: "storageFailed",
  awaiting_source_cleanup: "storagePending",
  plan_changed: "cleanupChanged",
  selection_protected: "keepProtected",
};
const reasons = (names: string[]) =>
  names.map((name) => msg(labels[name] ?? "cleanupChanged")).join("\n");
const explanations: Record<string, AppMessage> = {
  latest: "whyLatest",
  draft_origin: "whyDraft",
  linked_job: "whyHistory",
  protected: "whyProtected",
  adopted: "whyAdopted",
  reviewed: "whyReview",
};
const api = "/app/api/v1";
const sum = (items: Choice[]) =>
  items.reduce((total, item) => total + item.size, 0);
const estimate = (size: number, shared = 0) =>
  `<dt>${t("storageEstimate")}</dt><dd>${bytes(size)}</dd>` +
  (shared > 0 ? `<dt>${t("storageShared")}</dt><dd>${bytes(shared)}</dd>` : "");
const crumb = (url: string, title: string) =>
  `<a class="crumb" data-icon="back" href="${escape(url)}">${escape(title)}</a>`;
const summary = (project = false) =>
  `<section class="usage" aria-label="${t("storageTitle")}"><div><p class="left"><span></span></p><progress aria-label="${t("storageTitle")}"></progress><p class="num"></p><p class="small job-limit"></p><p class="small need"></p></div><div><dl class="kv">${project ? `<dt>${t("project")}</dt><dd class="total"></dd>` : ""}<dt>${t("conversionResult")}</dt><dd class="output"></dd><dt class="inputs"></dt><dd class="source-size"></dd><dt class="reserved"></dt><dd class="reserve"></dd><dt class="other">${t("storageOther")}</dt><dd class="other"></dd></dl></div></section><p class="after-block wait-note"></p>`;
const heading = (id: string, label: AppMessage) =>
  `<div class="sec-head"><h2 id="${id}">${t(label)} <span class="small muted"></span></h2></div>`;

function showUsage(
  root: HTMLElement,
  account: Account,
  usage?: Usage,
  project?: Project,
  reservations = 0,
) {
  const data = usage?.project ?? account;
  const {
    quotaUsedBytes: used,
    quotaBytes: limit,
    outputReservationBytes: reservation,
  } = account;
  const free = Math.max(0, limit - used),
    level = free < reservation ? "full" : free < reservation * 2 ? "near" : "";
  const total = usage
    ? data.outputBytes +
      data.sourceBytes +
      data.reservedOutputBytes +
      usage.project.jobMetadataBytes +
      usage.project.previewReservationBytes
    : used;
  const extra =
    total - data.outputBytes - data.sourceBytes - data.reservedOutputBytes;
  const meter = required(root.querySelector("progress"), "progress");
  meter.max = Math.max(limit, 1);
  meter.value = used;
  meter.className = level;
  const left = required(root.querySelector<HTMLElement>(".left"), ".left");
  left.className = "left " + level;
  if (level) left.dataset.icon = level === "full" ? "failure" : "warning";
  else delete left.dataset.icon;
  root
    .querySelectorAll<HTMLElement>(".other")
    .forEach((el) => (el.hidden = !extra));
  const values: Record<string, string> = {
    ".left span": msg("storageLeft", { size: bytes(free) }),
    ".usage .num": msg("storageUsed", {
      used: bytes(used),
      limit: bytes(limit),
    }),
    ".job-limit": account.activeJobs
      ? msg("activeJobsLimit", account.activeJobs)
      : "",
    ".need":
      (level === "full" ? msg("storageFull") + " " : "") +
      msg("storageNeeded", { size: bytes(reservation) }),
    ...(project
      ? {
          ".total":
            bytes(total) +
            " (" +
            String(used ? Math.round((100 * total) / used) : 0) +
            "%)",
        }
      : {}),
    ".output": bytes(data.outputBytes),
    ".inputs":
      msg("storageInputs") +
      (project
        ? ` (${projectCount("projectRevisionCount", project.revisionCount)})`
        : ""),
    ".source-size": bytes(data.sourceBytes),
    ".reserved": msg("storageReserved", {
      count: project ? reservations : account.reservationCount,
    }),
    ".reserve": bytes(data.reservedOutputBytes),
    "dd.other": bytes(extra),
    ".wait-note": level === "full" && !project ? msg("storageWait") : "",
    "#results-title span": bytes(data.outputBytes),
    "#cleanup-title span": bytes(data.sourceBytes),
  };
  return Object.entries(values)
    .map(([key, value]) => readout(root, key, value))
    .every(Boolean);
}
function choiceTable(project: boolean) {
  const headers = [
    `<span class="sr">${t("storageSelect")}</span>`,
    ...(project
      ? [t("projectRevisions")]
      : [t("conversionResult"), t("project")]),
    t("storageWhy"),
    t(project ? "projectSaved" : "date"),
    ...(project ? [] : [t("storageInputs")]),
    t(project ? "storageInputs" : "storageSize"),
    ...(project ? [`<span class="sr">${t("actions")}</span>`] : []),
  ];
  return (
    table("sel stack", headers, "storage-rows", project ? 4 : 6) +
    `<p id="storage-empty" hidden>${t(project ? "noRevisionsYet" : "noConversionHistory")}</p><div class="sum"><span role="status"></span><button class="btn primary" disabled>${t("storageReview")}</button></div><div class="pager"><span class="muted small" id="result-status" role="status"></span><a id="storage-next" class="btn" hidden>${t("nextPage")}</a></div>`
  );
}
function choices(root: HTMLElement, project: string | undefined) {
  const body = required(
    root.querySelector<HTMLTableSectionElement>("#storage-rows"),
    "#storage-rows",
  );
  const review = required(
    root.querySelector<HTMLButtonElement>(".sum button"),
    ".sum button",
  );
  let dialog: HTMLDialogElement | null = null,
    submitting = false;
  const render = (item: Choice) => {
    const id = escape(item.id),
      reason = escape(reasons(item.reasons));
    const actions = project
      ? menu(
          msg("actions") + ": " + item.name + " (" + date(item.createdAt) + ")",
          `<button class="item" data-protect>${t(item.reasons.includes("protected") ? "storageUnprotect" : "storageProtect")}</button><a class="item" href="/app/projects/${project}/edit/?revision=${encodeURIComponent(item.id)}">${t("editFromThisRevision")}</a>`,
        )
      : "";
    return `<td class="ck"><label class="check"><input type="checkbox" id="pick-${id}" ${reason ? "disabled" : ""} aria-describedby="why-${id}"></label></td><td class="main"><label for="pick-${id}">${escape(item.name)}</label></td>${project ? "" : `<td class="sub">${escape(item.project)}</td>`}<td class="sub why" id="why-${id}">${reason ? `<span class="phone-only">${t("storageWhy")}<br></span>${reason}` : ""}</td><td class="sub"><time>${escape(date(item.createdAt))}</time></td>${project ? "" : `<td class="sub source-expiry">${dateHtml(item.expiryDate ?? "", () => item.expires ?? "")}</td>`}<td class="r1 r num nowrap">${bytes(item.size)}</td>${project ? `<td class="act">${actions}</td>` : ""}`;
  };
  const entries = rows<Choice>(body, render, (row, item) => {
    const box = required(row.querySelector("input"), "input");
    if (
      row.querySelector("details[open]") ||
      (!document.getSelection()?.isCollapsed && busy(row))
    ) {
      box.dataset.changed = "true";
      return false;
    }
    delete box.dataset.changed;
    if (box.checked) invalidate(dialog);
    // A newly blocked selection remains checked until the user clears it.
    box.disabled = !box.checked && !!item.reasons.length;
    const why = required(row.querySelector(".why"), ".why");
    why.innerHTML = item.reasons.length
      ? `<span class="phone-only">${t("storageWhy")}<br></span>${escape(reasons(item.reasons))}`
      : "";
    const protect = row.querySelector("[data-protect]");
    if (protect)
      protect.textContent = msg(
        item.reasons.includes("protected")
          ? "storageUnprotect"
          : "storageProtect",
      );
    if (!project) {
      required(row.cells[2], "project").textContent = item.project ?? "";
      required(row.querySelector(".source-expiry"), "source expiry").innerHTML =
        dateHtml(item.expiryDate ?? "", () => item.expires ?? "");
    }
    required(row.querySelector(".r1"), ".r1").textContent = bytes(item.size);
    return true;
  });
  const selected = () =>
    [...body.querySelectorAll("input:checked")].map((box) =>
      required(
        entries.current.get(
          required(required(box.closest("tr"), "tr").dataset.id, "id"),
        ),
        "value",
      ),
    );
  const resultNumbers = new Map<string, string>();
  function update() {
    const chosen = selected();
    if (!project && !dialog?.open) {
      resultNumbers.clear();
      const counts = new Map<string, number>();
      for (const item of entries.current.values())
        counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
      for (const row of body.rows) {
        const item = entries.current.get(row.dataset.id ?? "");
        const label = row.querySelector(".main label");
        if (!item || !label) continue;
        const marker = label.querySelector(".result-number");
        if ((counts.get(item.name) ?? 0) < 2) marker?.remove();
        else {
          const number =
            marker ?? label.appendChild(document.createElement("span"));
          number.className = "result-number muted";
          const text = "#" + String(row.sectionRowIndex + 1);
          resultNumbers.set(item.id, text);
          if (number.textContent !== text) number.textContent = text;
        }
      }
    }

    review.disabled =
      submitting ||
      !chosen.length ||
      chosen.length > 50 ||
      chosen.some((item) => item.reasons.length) ||
      !!body.querySelector("input[data-changed]:checked") ||
      !!review.dataset.access;
    readout(
      root,
      ".sum span",
      msg("storageSelected", {
        count: chosen.length,
        size: bytes(sum(chosen)),
      }),
    );
  }
  body.onchange = (e) => {
    const box = e.target as HTMLInputElement;
    if (!box.checked) {
      const row = required(box.closest("tr"), "tr");
      const id = required(row.dataset.id, "id");
      if (row.dataset.offPage) {
        entries.current.delete(id);
        row.remove();
        root.querySelector<HTMLSelectElement>("#storage-sort")?.focus();
      } else if (entries.current.get(id)?.reasons.length) box.disabled = true;
    }
    update();
  };
  update();
  return {
    body,
    entries,
    review,
    selected,
    resultNumbers,
    setDialog(value: HTMLDialogElement) {
      dialog = value;
    },
    sending(value: boolean) {
      submitting = value;
      update();
    },
    show(items: Choice[], complete: boolean, reorder = false) {
      const chosen = selected();
      if (reorder && entries.current.size) {
        // Keep checked rows visible even if they fall outside the new page.
        for (const row of [...body.rows]) {
          if (row.querySelector("input:checked")) continue;
          entries.current.delete(required(row.dataset.id, "id"));
          row.remove();
        }
        entries.insert(items);
        const nodes = new Map(
          [...body.rows].map((row) => [row.dataset.id, row]),
        );
        body.prepend(...items.map(({ id }) => required(nodes.get(id), "row")));
      }
      for (const item of chosen) {
        const changed = items.find((next) => next.id === item.id);
        const row = document.getElementById("pick-" + item.id)?.closest("tr");
        if (row && changed) delete row.dataset.offPage;
        else if (row && reorder && !complete) row.dataset.offPage = "true";
        if (
          changed ? JSON.stringify(item) !== JSON.stringify(changed) : complete
        )
          invalidate(dialog);
        if (!changed && complete) {
          item.reasons = ["plan_changed"];
          if (row && document.getSelection()?.isCollapsed)
            required(row.querySelector(".why"), "why").textContent =
              msg("deleted");
        }
      }
      const applied = entries.apply(items, complete, !project);
      required(
        root.querySelector<HTMLElement>("#storage-empty"),
        "#storage-empty",
      ).hidden = !!entries.current.size;
      update();
      return applied;
    },
  };
}

function nextPage(
  root: HTMLElement,
  id: string,
  param: string,
  cursor: string | null,
) {
  const next = required(
    root.querySelector<HTMLAnchorElement>("#" + id),
    "value",
  );
  if (cursor) {
    const url = new URL(location.href);
    url.searchParams.set(param, cursor);
    next.href = url.href;
  }
  if (document.activeElement !== next) next.hidden = !cursor;
}
const names = (items: Choice[]) =>
  `<ul class="planlist">${items.map((item) => `<li><bdi>${escape(item.name)}</bdi> <time class="muted">${escape(date(item.createdAt))}</time></li>`).join("")}</ul>`;
function installInputs(
  root: HTMLElement,
  fetcher: Fetcher,
  query: URLSearchParams,
) {
  const cursor = query.get("cursor") ?? "";
  const params = new URLSearchParams({
    inputs: "true",
    pageSize: "50",
    inputCursor: cursor,
  });
  let searching = false;
  for (const key of ["fileName", "project"]) {
    const value = query.get(key);
    if (value) {
      params.set(key, value);
      searching = true;
    }
  }
  const locale = resolveDisplayLocale({ selected: appLanguage() });
  const day = query.get("date") ?? "";
  // Local midnights can be 23 or 25 hours apart.
  const localDay = (instant: Date) => {
    const start = new Date(instant);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setHours(24, 0, 0, 0);
    return { start, end };
  };
  if (day) {
    searching = true;
    const midnight = new Date(day + "T00:00:00");
    if (
      /^\d{4}-\d{2}-\d{2}$/.test(day) &&
      Number.isFinite(midnight.getTime()) &&
      new Date(day + "T00:00:00Z").toISOString().startsWith(day)
    ) {
      const { start, end } = localDay(midnight);
      params.set("createdFrom", start.toISOString());
      params.set("createdBefore", end.toISOString());
    } else params.set("date", day);
  }
  const showPath = params.has("fileName");
  const headers = [t("createdTime"), t("storageStatus"), t("storageSize")];
  if (showPath) headers.unshift(t("sourceFileNameColumn"));
  root.innerHTML = `<div class="head"><div>${crumb("/app/storage/", msg("storageTitle"))}<h1>${t("storageInputs")}</h1></div></div>
  <form method="get" class="filter-bar">
    <input type="hidden" name="inputs" value="true">
    <label class="field"><span>${t("sourceFileName")}</span><input type="search" name="fileName" maxlength="2560"></label>
    <label class="field"><span>${t("sourceProject")}</span><input type="search" name="project" maxlength="200"></label>
    <label class="field"><span>${t("sourceDate")}</span><input data-dated type="date" name="date"></label>
    <button class="btn primary">${t("search")}</button>
  </form>
  <div class="after-block">${searching ? "" : `<h2>${t("storageUnassigned")}</h2>`}</div>
  ${table("stack", headers, "inputs", headers.length - 1)}<p id="search-notice" role="status"></p><p id="no-inputs" hidden>${t("noMatchingItems")}</p><p id="unassigned"></p><div class="pager"><a class="btn" id="inputs-next" hidden>${t("nextPage")}</a></div>`;
  // The address may hold any text, so it never becomes part of the markup.
  for (const [name, value] of Object.entries({
    fileName: params.get("fileName"),
    project: params.get("project"),
    date: day,
  }))
    required(
      root.querySelector<HTMLInputElement>(`.filter-bar [name=${name}]`),
      name,
    ).value = value ?? "";
  const availability = (item: SourceDownloadPage["items"][number]) =>
    [
      item.availability === "ready"
        ? item.expiresAt
          ? msg("sourceDownloadExpiresAt", { date: date(item.expiresAt) })
          : item.retention
            ? ""
            : item.retentionReason === "project"
              ? msg("sourceKeptProject")
              : item.retentionReason === "job"
                ? msg("sourceKeptJob")
                : msg("sourceDownloadRetained")
        : item.availability === "expired"
          ? msg("sourceDownloadExpired")
          : msg("sourceDownloadUnavailable"),
      retentionLabel(item.retention, document.documentElement.lang),
    ]
      .filter(Boolean)
      .join(": ");
  const files = rows<SourceDownloadPage["items"][number]>(
    required(root.querySelector("#inputs"), "inputs"),
    (item) => {
      const created = dateHtml(date(item.createdAt));
      const path = showPath && item.matchedPath;
      const link = `<a href="/app/sources/${encodeURIComponent(item.id)}/">${path ? escape(path) : created}</a>`;
      return `${showPath ? `<td class="main">${path ? link : ""}</td>` : ""}<td class="${path ? "sub" : "main"}">${path ? created : link}</td><td class="sub availability">${dateHtml(item.expiresAt ? date(item.expiresAt) : "", () => availability(item))}</td><td class="r1 r num nowrap">${bytes(item.size)}</td>`;
    },
    (row, item) =>
      readout(
        row,
        ".availability",
        availability(item),
        item.expiresAt ? date(item.expiresAt) : "",
      ) && readout(row, ".r1", bytes(item.size)),
  );
  watchProjects(
    root,
    [
      {
        url: api + "/storage-usage?" + params.toString(),
        change(raw) {
          const { inputs, unassigned } = raw as Account & {
            inputs: SourceDownloadPage;
          };
          nextPage(root, "inputs-next", "cursor", inputs.nextCursor);
          const empty = inputs.items.length === 0 && !inputs.hasMore;
          const notice = sourceSearchNotice(
            locale,
            inputs.skippedFileNameCount,
            empty,
          );
          required(
            root.querySelector<HTMLElement>("#no-inputs"),
            "empty",
          ).hidden = !empty || !!notice;
          const applied = files.apply(
            inputs.items,
            !inputs.nextCursor && !cursor,
          );
          return (
            readout(root, "#search-notice", notice) &&
            readout(
              root,
              "#unassigned",
              searching
                ? ""
                : msg("storageExpires", {
                    count: unassigned.count,
                    size: bytes(unassigned.bytes),
                  }),
            ) &&
            applied
          );
        },
      },
    ],
    fetcher,
  );
}
function resultReview(items: Choice[], numbers: ReadonlyMap<string, string>) {
  function row(item: Choice) {
    const number = numbers.get(item.id);
    const project = item.oneOff ? "" : `<bdi>${escape(item.project)}</bdi> `;
    return `<li>${project}<bdi>${escape(item.name)}</bdi> <span class="muted"><time>${escape(date(item.createdAt))}</time>${number ? ` <bdi>${escape(number)}</bdi>` : ""}</span></li>`;
  }
  function group(oneOff: boolean) {
    const jobs = items.filter((item) => !!item.oneOff === oneOff);
    if (!jobs.length) return "";
    const label = oneOff ? "storage-lose-tex" : "storage-keep-tex";
    const warning = oneOff
      ? `<strong>${escape(projectCount("storageLoseTex", jobs.length))}</strong>`
      : t("storageKeepTex");
    return `<div><p id="${label}">${warning}</p><ul class="planlist" aria-labelledby="${label}">${jobs.map(row).join("")}</ul></div>`;
  }
  return group(true) + group(false);
}
function installAccount(
  root: HTMLElement,
  fetcher: Fetcher,
  query: URLSearchParams,
) {
  root.innerHTML = `<div class="head"><h1>${t("storageTitle")}</h1></div>${summary()}
 <section class="sec" aria-labelledby="results-title">${heading("results-title", "storageResults")}<p>${t("storageOrder")}</p>
 <label class="field after-block"><span>${t("storageSort")}</span><select id="storage-sort" autocomplete="off">
 <option value="size">${t("storageLargest")}</option><option value="newest">${t("storageNewest")}</option><option value="oldest">${t("storageOldest")}</option>
 </select></label>${choiceTable(false)}</section>
 <section class="sec" aria-labelledby="cleanup-title">${heading("cleanup-title", "storageRevisions")}<p>${t("storageChooseProject")}</p>${table("stack after-block", [t("project"), t("projectRevisions"), t("storageInputs")], "storage-projects", 2)}<div class="pager"><a class="btn" id="projects-next" hidden>${t("nextPage")}</a></div></section>
 <section class="sec"><h2>${t("storageUnassigned")}</h2><p id="unassigned"></p><a class="btn" href="?inputs=true">${t("storageInputs")}</a></section>`;
  const selection = choices(root, undefined);
  const projects = rows<Account["items"][number]>(
    required(root.querySelector("#storage-projects"), "#storage-projects"),
    (item) =>
      `<td class="main"><a href="/app/projects/${encodeURIComponent(item.id)}/storage/">${escape(item.displayName)}</a></td><td class="sub num"><span class="phone-only">${escape(projectCount("projectRevisionCount", item.revisionCount))}</span><span class="wide-count">${item.revisionCount}</span></td><td class="r1 r num nowrap">${bytes(item.sourceBytes)}</td>`,
    (row, item) =>
      readout(row, "a", item.displayName) &&
      readout(
        row,
        ".phone-only",
        projectCount("projectRevisionCount", item.revisionCount),
      ) &&
      readout(row, ".wide-count", String(item.revisionCount)) &&
      readout(row, ".r1", bytes(item.sourceBytes)),
  );
  const accountCursor = query.get("projects") ?? "";
  const sort = required(
    root.querySelector<HTMLSelectElement>("#storage-sort"),
    "sort",
  );
  let nextProjects: string | null = null;
  const account: RefreshSource = {
    url:
      api +
      "/storage-usage?pageSize=50&cursor=" +
      encodeURIComponent(accountCursor),
    change(raw) {
      const data = raw as Account;
      nextProjects = data.nextCursor;
      nextPage(root, "projects-next", "projects", nextProjects);
      const applied = projects.apply(
        data.items,
        !data.nextCursor && !accountCursor,
      );
      return (
        showUsage(root, data) &&
        readout(
          root,
          "#unassigned",
          msg("storageExpires", {
            count: data.unassigned.count,
            size: bytes(data.unassigned.bytes),
          }),
        ) &&
        applied
      );
    },
  };
  function results(params: URLSearchParams): RefreshSource {
    const jobCursor = params.get("results") ?? "";
    const order = params.get("sort");
    sort.value = order === "newest" || order === "oldest" ? order : "size";
    let first = true;
    return {
      url:
        api +
        "/jobs?sort=" +
        sort.value +
        "&pageSize=50&cursor=" +
        encodeURIComponent(jobCursor),
      change(raw) {
        const page = raw as { items: Result[]; nextCursor: string | null };
        nextPage(root, "storage-next", "results", page.nextCursor);
        const reorder = first;
        first = false;
        return selection.show(
          page.items.map((job) => ({
            id: job.id,
            name: job.entrypoint || msg("conversionResult"),
            createdAt: job.createdAt,
            size: job.outputBytes,
            oneOff: !job.projectId,
            project: job.projectName ?? msg("storageNoProject"),
            expiryDate: job.sourceExpiresAt ? date(job.sourceExpiresAt) : "",
            expires:
              job.projectName == null && job.sourceExpiresAt
                ? [
                    job.sourceRetention?.state !== "none" &&
                      msg("sourceDownloadExpiresAt", {
                        date: date(job.sourceExpiresAt),
                      }),
                    retentionLabel(
                      job.sourceRetention,
                      document.documentElement.lang,
                    ),
                  ]
                    .filter(Boolean)
                    .join(": ")
                : "",
            reasons: [
              ...(job.isFinal ? ["final"] : []),
              ...(job.keptReason ? ["kept"] : []),
            ],
          })),
          !page.nextCursor && !jobCursor,
          reorder,
        );
      },
    };
  }
  const sources = [account, results(query)];
  const controller = watchProjects(root, sources, fetcher);
  function changeOrder() {
    // A new source starts with no cached response or ETag for the previous URL.
    sources[1] = results(new URLSearchParams(location.search));
    nextPage(root, "storage-next", "results", null);
    nextPage(root, "projects-next", "projects", nextProjects);
    controller.refresh();
  }
  sort.onchange = () => {
    const url = new URL(location.href);
    url.searchParams.set("sort", sort.value);
    url.searchParams.delete("results");
    history.pushState(null, "", url);
    changeOrder();
    sort.focus();
  };
  window.addEventListener("popstate", changeOrder);
  selection.review.onclick = () => {
    const items = selection.selected();
    const title = projectCount("storageDeleteResults", items.length);
    selection.setDialog(
      projectDialog(
        projectCount("storageResultsQuestion", items.length),
        `${resultReview(items, selection.resultNumbers)}<dl class="kv end">${estimate(sum(items))}</dl><p>${t("storageEffect")}</p>`,
        title,
        async () => {
          selection.sending(true);
          let failure: unknown;
          for (const item of items) {
            try {
              await json(
                fetcher,
                api + "/jobs/" + encodeURIComponent(item.id),
                { method: "DELETE", body: "{}" },
              );
              document
                .getElementById("pick-" + item.id)
                ?.closest("tr")
                ?.remove();
              selection.entries.current.delete(item.id);
            } catch (error) {
              failure = error;
            }
          }
          if (selection.selected().length < items.length)
            readout(root, "#result-status", msg("storagePending"));
          if (failure) showError(failure);
          selection.sending(false);
          controller.refresh();
        },
        { danger: true },
      ),
    );
  };
}

function installCleanup(
  root: HTMLElement,
  fetcher: Fetcher,
  id: string,
  cursor: string,
) {
  const path = api + "/projects/" + id,
    projectUrl = "/app/projects/" + id + "/",
    cleanup = path + "/revision-cleanup";
  root.innerHTML = `<div class="head"><div>${crumb(projectUrl, msg("project"))}<h1>${t("projectStorage")}</h1></div></div>${summary(true)}
 <section class="sec" aria-labelledby="results-title">${heading("results-title", "storageResults")}<p>${t("storageKeepTex")}</p><div class="actions after-block"><a class="btn" href="/app/storage/">${t("storagePickResults")}</a></div></section>
 <section class="sec" aria-labelledby="cleanup-title">${heading("cleanup-title", "storageRevisions")}<p>${t("storageDelay")}</p>
 <details class="more reasons"><summary data-icon="disclose">${t("storageWhy")}</summary><div><dl class="kv">${Object.entries(
   explanations,
 )
   .map(
     ([key, label]) => `<dt>${escape(reasons([key]))}</dt><dd>${t(label)}</dd>`,
   )
   .join("")}</dl></div></details>
 ${choiceTable(true)}</section>`;
  const selection = choices(root, id);
  type Detail = Project & {
    revisions: Revision[];
    cleanupEntries: Entry[];
    revisionsNextCursor: string | null;
    reservationCount: number;
  };
  let account: Account | undefined,
    usage: Usage | undefined,
    project: Detail | undefined;
  const renderUsage = () =>
    !account ||
    !usage ||
    !project ||
    showUsage(
      root,
      { ...account, ...usage.user },
      usage,
      project,
      project.reservationCount,
    );
  const sources: RefreshSource[] = [
    {
      url: api + "/storage-usage?pageSize=1",
      change(raw) {
        account = raw as Account;
        return renderUsage();
      },
    },
    {
      url: path + "/storage-usage",
      change(raw) {
        usage = raw as Usage;
        return renderUsage();
      },
    },
    {
      url:
        path + "?cleanup=true&pageSize=50&cursor=" + encodeURIComponent(cursor),
      change(raw) {
        project = raw as Detail;
        const { displayName, revisions, cleanupEntries, revisionsNextCursor } =
          project;
        nextPage(root, "storage-next", "revisions", revisionsNextCursor);
        const applied = selection.show(
          revisions.map((revision) => {
            const entry = required(
              cleanupEntries.find((e) => e.revisionId === revision.id),
              "value",
            );
            return {
              id: revision.id,
              name: revisionName(revision),
              createdAt: revision.createdAt,
              size: entry.sourceBytes,
              reasons: entry.reasons,
            };
          }),
          !revisionsNextCursor && !cursor,
        );
        return renderUsage() && readout(root, ".crumb", displayName) && applied;
      },
    },
  ];
  const controller = watchProjects(root, sources, fetcher);
  const post = (route: string, body: object) =>
    json(fetcher, route, { method: "POST", body: JSON.stringify(body) });
  selection.body.onclick = (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>(
      "[data-protect]",
    );
    if (!button || button.disabled) return;
    const revisionId = required(
        required(button.closest("tr"), "tr").dataset.id,
        "id",
      ),
      item = required(selection.entries.current.get(revisionId), "value");
    button.disabled = true;
    const details = required(button.closest("details"), "details");
    details.open = false;
    details.querySelector("summary")?.focus();
    void post(path + "/revision-protection", {
      revisionId,
      protected: !item.reasons.includes("protected"),
    })
      .then(() => controller.refresh())
      .catch(showError)
      .finally(() => {
        button.disabled = false;
      });
  };
  const notice = document.createElement("div");
  notice.setAttribute("role", "status");
  notice.tabIndex = -1;
  notice.hidden = true;
  root.querySelector(".sec:last-child")?.prepend(notice);
  function report(message: string, icon: string, body = "") {
    notice.hidden = false;
    notice.className = "notice";
    notice.dataset.icon = icon;
    notice.innerHTML = `<div><strong>${escape(message)}</strong>${body}</div>`;
    notice.focus();
  }
  const name = (items: Choice[], revisionId: string) =>
    items.find((item) => item.id === revisionId)?.name ??
    msg("projectRevisions");
  function outcome(message: string, icon: string, body = "") {
    controller.stop();
    root.innerHTML = `<div class="head"><div>${crumb(location.pathname, msg("projectStorage"))}<h1>${t("storageRevisions")}</h1></div></div><div class="notice" role="status" data-icon="${icon}"><div><strong>${escape(message)}</strong></div></div>${body}<div class="actions after-block"><a class="btn" href="${escape(location.pathname)}">${t("projectRevisions")}</a></div>`;
  }
  function success(items: Choice[], plan: Plan, result: Receipt) {
    const retained = result.retainedSources ?? [];
    const report = retained.length
      ? `<section class="sec"><h2>${t("storagePending")}</h2><table class="list"><thead><tr><th>${t("projectRevisions")}</th><th>${t("storageWhy")}</th><th class="r">${t("storageSize")}</th></tr></thead><tbody>${retained
          .map((source) => {
            const entries = plan.entries.filter(
              (entry) => entry.sourceId === source.sourceId,
            );
            return `<tr><td>${escape(entries.map((entry) => name(items, entry.revisionId)).join(", "))}</td><td>${escape(reasons(source.reasons))}</td><td class="r">${bytes(entries[0]?.sourceBytes)}</td></tr>`;
          })
          .join("")}</tbody></table></section>`
      : "";
    outcome(
      projectCount("storageDone", result.removed.length),
      "success",
      report +
        `<dl class="kv after-block">${estimate(result.estimatedSourceBytes)}</dl>`,
    );
  }
  function changed(
    items: Choice[],
    entries: { revisionId: string; reasons: string[] }[],
  ) {
    const messages = entries
      .filter((entry) => entry.reasons.length)
      .map(
        (entry) =>
          `<dt>${escape(name(items, entry.revisionId))}</dt><dd>${escape(reasons(entry.reasons))}</dd>`,
      );
    report(
      msg("cleanupChanged"),
      "warning",
      `<dl class="kv">${messages.join("")}</dl>`,
    );
    controller.refresh();
  }
  async function apply(items: Choice[], plan: Plan) {
    selection.sending(true);
    selection.body.inert = true;
    report(projectCount("storageWorking", items.length), "processing");
    try {
      const result = (await post(cleanup + "/apply", {
        revisionIds: items.map((item) => item.id),
        planHash: plan.planHash,
      })) as Receipt;
      success(items, plan, result);
    } catch (error) {
      const conflict = error as {
        status?: number;
        code?: string;
        cleanupRetention?: { retainedRevisions: Entry[] };
      };
      if (conflict.status === 409) {
        selection.body.inert = false;
        selection.sending(false);
        changed(items, conflict.cleanupRetention?.retainedRevisions ?? []);
        return;
      }
      // Maintenance answers before anything is deleted, so a retry is safe.
      if (conflict.code === "MAINTENANCE") {
        notice.hidden = true;
        selection.body.inert = false;
        selection.sending(false);
        showError(error);
        return;
      }
      if (conflict.status && conflict.status < 500) {
        outcome(msg("storageFailed"), "failure");
        showError(error);
        return;
      }
      // A lost reply must never turn into another apply.
      outcome(msg("storageUnknown"), "warning");
      const expires = Date.now() + 24 * 60 * 60 * 1000;
      const lookup = watchProjects(
        root,
        [
          {
            url:
              cleanup + "/status?planHash=" + encodeURIComponent(plan.planHash),
            change(raw) {
              const { cleanup: receipt } = raw as { cleanup: Receipt | null };
              if (receipt) {
                lookup.stop();
                success(items, plan, receipt);
              } else if (Date.now() >= expires) {
                lookup.stop();
                outcome(msg("storageUnconfirmed"), "warning");
              } else return false;
            },
          },
        ],
        fetcher,
      );
    }
  }
  selection.review.onclick = () => {
    if (selection.review.disabled) return;
    notice.hidden = true;
    const items = selection.selected();
    selection.sending(true);
    void post(cleanup + "/plan", { revisionIds: items.map((item) => item.id) })
      .then((raw) => {
        const plan = raw as Plan;
        if (plan.entries.some((entry) => entry.reasons.length)) {
          changed(items, plan.entries);
          return;
        }
        if (JSON.stringify(selection.selected()) !== JSON.stringify(items))
          return;
        const title = projectCount("storageDeleteRevisions", items.length);
        selection.setDialog(
          projectDialog(
            projectCount("storageRevisionsQuestion", items.length),
            `${names(items)}<dl class="kv end">${estimate(plan.estimatedSourceBytes, plan.sharedSourceBytes)}</dl><p>${t("storageDelay")}</p>`,
            title,
            () => {
              void apply(items, plan);
            },
            { danger: true, trigger: selection.review },
          ),
        );
      })
      .catch(showError)
      .finally(() => selection.sending(false));
  };
}

export function installStorage(fetcher: Fetcher) {
  const root = required(
    document.querySelector<HTMLElement>("#app-storage"),
    "#app-storage",
  );
  const query = new URLSearchParams(location.search);
  const id = /^\/app\/projects\/(project_[a-f0-9]{32})\/storage\/$/.exec(
    location.pathname,
  )?.[1];
  if (id) installCleanup(root, fetcher, id, query.get("revisions") ?? "");
  else if (query.get("inputs") === "true") installInputs(root, fetcher, query);
  else installAccount(root, fetcher, query);
}
