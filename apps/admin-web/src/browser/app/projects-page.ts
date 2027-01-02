import { fontCheck, type MountFontReview } from "./font-check.js";
import { positionMenu } from "../menus.js";
import { readRevisionPins, showRevisionPins } from "./pinned-fonts.js";
import { installRetention } from "./output-retention.js";
import { required } from "../admin/view.js";
import type {
  ProjectFinalVersion,
  ProjectFinalVersionUpdate,
} from "@latex-renderer/contracts";
import {
  type Fetcher,
  createProject,
  json,
  parseRender,
  withRequestKey,
} from "./api.js";
import type { RefreshSource } from "@latex-renderer/client-core/browser-refresh";
import { dateHtml, formatDate, formatEngine } from "../format.js";
import { statusBadge } from "../status.js";
import { errorNodes, showError } from "./errors.js";
import { displayError } from "../errors.js";
import { escape, messageHtml as t } from "./html.js";
import { jobStatusLabel } from "./job-labels.js";
import type { Job } from "./job-access.js";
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

interface Result {
  id: string;
  status: string;
  createdAt: string;
  outputs?: string[];
  stages?: Job["stages"];
}
interface Saved extends Revision {
  originalFilename: string;
  engine?: string;
  fontIds?: string[];
  jobs: Result[];
  jobCount: number;
  jobsNextCursor: string | null;
}
interface Detail extends Project {
  latestRevision?: Saved | null;
  revisions: Saved[];
  revisionsNextCursor: string | null;
}
interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

const base = "/app/api/v1/projects";
const actions = () => `<span class="sr">${t("actions")}</span>`;
const nameField = (value = "") =>
  `<label class="field"><span>${t("name")}</span><input class="input" name="displayName" required maxlength="200" value="${escape(value)}"></label>`;
const link = (id: string) => "/app/jobs/" + encodeURIComponent(id) + "/";
const badge = (job: Result) =>
  statusBadge(
    job.stages?.pdf.status === "succeeded" && job.status !== "succeeded"
      ? "partial"
      : job.status,
    jobStatusLabel(job.status, job.stages),
  );
const projectRow = (project: Project) => {
  const url = "/app/projects/" + encodeURIComponent(project.id) + "/";
  return `<td class="main"><a href="${url}">${escape(project.displayName)}</a></td><td class="sub when" data-dated>${escape(date(project.updatedAt))}</td><td class="sub num"><span class="phone-only">${escape(projectCount("projectRevisionCount", project.revisionCount))}</span><span class="wide-count">${project.revisionCount}</span></td><td class="act"><a class="btn quiet wide" href="${url}edit/" aria-label="${t("editTex")}: ${escape(project.displayName)}">${t("editTex")}</a></td>`;
};

function pager(
  root: Element,
  id: string,
  cursor: string | null,
  load: (cursor: string) => Promise<string | null>,
) {
  const box = required(root.querySelector<HTMLElement>("#" + id), "value");
  let next = box.querySelector("button");
  if (!cursor) {
    next?.remove();
    return;
  }
  if (!next) {
    next = document.createElement("button");
    next.className = "btn";
    next.id = id + "-next";
    next.textContent = msg("nextPage");
    box.append(next);
  }
  const button = next;
  button.onclick = () => {
    if (!button.isConnected || button.disabled) return;
    button.disabled = true;
    const failure = root.querySelector<HTMLElement>(".dialog-error");
    void load(cursor)
      .then((more) => {
        if (!root.hasAttribute("data-changed")) failure?.replaceChildren();
        pager(root, id, more, load);
      })
      .catch((error: unknown) => {
        if (failure) displayError(failure, ...errorNodes(error));
        else showError(error);
      })
      .finally(() => {
        button.disabled = false;
      });
  };
}
function installList(fetcher: Fetcher, list: HTMLElement) {
  let loaded = false,
    appended = false;
  const path = base + "?pageSize=50";
  const page = document.createElement("div");
  page.innerHTML =
    table(
      "proj",
      [t("name"), t("projectUpdated"), t("projectRevisions"), actions()],
      "projects-list",
    ) + '<div class="pager" id="project-pages"></div>';
  const body = required(page.querySelector("tbody"), "tbody");
  const entries = rows<Project>(body, projectRow, (row, item) => {
    required(row.querySelector(".act a"), ".act a").setAttribute(
      "aria-label",
      msg("editTex") + ": " + item.displayName,
    );
    return (
      readout(row, ".main a", item.displayName) &&
      readout(row, ".when", date(item.updatedAt)) &&
      readout(
        row,
        ".phone-only",
        projectCount("projectRevisionCount", item.revisionCount),
      ) &&
      readout(row, ".wide-count", String(item.revisionCount))
    );
  });
  const controller = watchProjects(
    list,
    [
      {
        url: path,
        change(raw) {
          const { items, nextCursor } = raw as Page<Project>;
          if (!Array.isArray(items)) throw new Error();
          if (!loaded) {
            loaded = true;
            list.innerHTML = `<div><p>${t("noProjectsYet")}</p><p class="muted">${t("projectAuto")}</p></div>`;
            list.append(page);
          }
          const done = entries.apply(items, !nextCursor && !appended);
          page.hidden = !entries.current.size;
          (list.firstElementChild as HTMLElement).hidden = !page.hidden;
          if (!appended)
            pager(page, "project-pages", nextCursor, async (cursor) => {
              const more = (await json(
                fetcher,
                path + "&cursor=" + encodeURIComponent(cursor),
              )) as Page<Project>;
              appended = true;
              entries.insert(more.items, true);
              return more.nextCursor;
            });
          return done;
        },
      },
    ],
    fetcher,
  );
  required(
    document.querySelector<HTMLButtonElement>("#app-new-project"),
    "#app-new-project",
  ).onclick = () => {
    const dialog = projectDialog(
      msg("newProject"),
      nameField(),
      msg("create"),
      async (form) => {
        await createProject(
          fetcher,
          form,
          required(form.querySelector("input"), "displayName").value,
        );
        controller.refresh();
      },
      { editing: true },
    );
    required(dialog.querySelector("form"), "form").id = "app-project-create";
  };
}

function installDetail(
  fetcher: Fetcher,
  detail: HTMLElement,
  id: string,
  mountReview?: MountFontReview,
) {
  const path = base + "/" + id,
    url = "/app/projects/" + id + "/",
    finalPath = path + "/final-version",
    first = path + "?pageSize=50";
  const zip = (revision: Revision) =>
    path + "/revisions/" + encodeURIComponent(revision.id) + "/source.zip";
  const status = required(
    document.querySelector<HTMLElement>("#app-project-status"),
    "#app-project-status",
  );
  let project: Detail | undefined,
    selection: ProjectFinalVersion | undefined,
    appended = false,
    saving = false;
  let dialog: HTMLDialogElement | null = null;
  const jobs = new Map<string, Saved>();
  const renders = new Set<string>();
  const revisionRow = (revision: Saved) => {
    const rid = encodeURIComponent(revision.id),
      job = revision.jobs[0],
      label = escape(revisionName(revision));
    return `<td class="main">${job ? `<a href="${link(job.id)}">${label}</a>` : label}</td><td class="latest">${job ? badge(job) : t("noConversionHistory")}</td><td class="sub when" data-dated>${escape(date(revision.createdAt))}</td><td class="act">${menu(
      msg("actions") + ": " + revisionName(revision),
      `<a class="item" href="${url}edit/?revision=${rid}">${t("editFromThisRevision")}</a>
   <button class="item" data-font-check>${t("checkFonts")}</button><div class="pinned-fonts label" role="status"></div><button class="item" data-rerender="default">${t("convertAgain")}</button><button class="item" data-rerender="pdf">${t("convertAgain")} (PDF)</button><button class="item" data-rerender="svg">${t("projectSvg")}</button>
   <a class="item" href="${zip(revision)}" download>${t("projectRevisionZip")}</a><hr><button class="item" data-history ${selection ? "" : "disabled"}>${t("projectHistory")}</button>`,
    )}</td>`;
  };
  // Share one owner read between the open menu and the dialog it launches.
  const reads = new WeakMap<
    HTMLDetailsElement,
    ReturnType<typeof readRevisionPins>
  >();
  detail.addEventListener(
    "toggle",
    (event) => {
      const menu = event.target;
      if (!(menu instanceof HTMLDetailsElement)) return;
      const box = menu.querySelector<HTMLElement>(".pinned-fonts");
      const revision = jobs.get(menu.closest("tr")?.dataset.id ?? "");
      if (!box || !revision) return;
      reads.delete(menu);
      box.replaceChildren();
      if (!menu.open) return;
      box.textContent = msg("loading");
      const read = readRevisionPins(fetcher, id, revision);
      reads.set(menu, read);
      void read.then((pins) => {
        if (!menu.open || !menu.isConnected || reads.get(menu) !== read) return;
        showRevisionPins(box, revision.fontIds, pins);
        positionMenu(menu);
      });
    },
    true,
  );

  function revisionDetails(
    before: Element,
    revision: Saved,
    read: ReturnType<typeof readRevisionPins>,
  ) {
    const section = document.createElement("details"),
      summary = document.createElement("summary"),
      box = document.createElement("div");
    section.className = "pinned-fonts";
    summary.textContent = msg("extraFonts");
    box.className = "small";
    box.setAttribute("role", "status");
    box.textContent = msg("loading");
    section.append(summary, box);
    before.before(section);
    section.ontoggle = () => {
      if (!section.open) return;
      section.ontoggle = null;
      void read.then((pins) => {
        if (box.closest("dialog[open]:not([data-changed])") && box.isConnected)
          showRevisionPins(box, revision.fontIds, pins, fetcher);
      });
    };
  }
  function remember(revision: Saved) {
    const old = jobs.get(revision.id);
    if (
      old &&
      old.jobs.length > revision.jobs.length &&
      revision.jobsNextCursor
    ) {
      const known = new Set(revision.jobs.map((job) => job.id));
      revision.jobs.push(...old.jobs.filter((job) => !known.has(job.id)));
      revision.jobsNextCursor = old.jobsNextCursor;
    }
    jobs.set(revision.id, revision);
  }
  function renderHead() {
    detail.innerHTML = `<div class="head"><div><a class="crumb" data-icon="back" href="/app/projects/">${t("projects")}</a><h1></h1><div class="meta"><span></span><span class="project-updated"></span></div></div><div class="actions fill"><a class="btn primary" href="${url}edit/">${t("editTex")}</a><a class="btn" href="/app/">${t("projectConvertFiles")}</a><details class="menu"><summary class="btn">${t("projectMore")}<span data-icon="expand"></span></summary><div><button class="item" data-rename>${t("rename")}</button><a class="item" href="${url}storage/">${t("projectStorage")}</a><hr><button class="item danger" data-delete disabled>${t("deleteProject")}</button></div></details></div></div>
   <section class="gap" aria-labelledby="app-final-version-title" hidden><h2 id="app-final-version-title">${t("finalVersion")}</h2><div class="fin"></div></section>
   <section aria-labelledby="rev-title"><div class="sec-head"><h2 id="rev-title">${t("projectRevisions")}</h2></div><p>${t("projectRevisionHelp")}</p><p id="empty-revisions">${t("noRevisionsYet")}</p><div id="revision-list">${table("stack revs", [t("projectRevisions"), t("recentConversions"), t("projectSaved"), actions()], "revisions")}<div class="pager" id="app-revisions"></div></div></section>`;
    installRetention(
      { fetcher, sources, refresh: () => controller.refresh() },
      detail,
      id,
    );
    return rows<Saved>(
      required(detail.querySelector("tbody"), "tbody"),
      revisionRow,
      (row, item, previous) => {
        if (busy(row)) return false;
        const job = item.jobs[0];
        if (job?.id !== previous.jobs[0]?.id)
          required(row.cells[0], "row.cells").innerHTML = job
            ? `<a href="${link(job.id)}">${escape(revisionName(item))}</a>`
            : escape(revisionName(item));
        required(row.cells[1], "row.cells").innerHTML = job
          ? badge(job)
          : t("noConversionHistory");
        return true;
      },
    );
  }
  let entries: ReturnType<typeof renderHead>;
  function finalSection(next: ProjectFinalVersion) {
    const output = required(detail.querySelector<HTMLElement>(".fin"), ".fin");
    if (busy(output)) return false;
    const selected = next.finalVersion;
    if (!selection) {
      for (const button of detail.querySelectorAll<HTMLButtonElement>(
        "[data-delete],[data-history]",
      ))
        if (!button.dataset.access) button.disabled = false;
    }
    selection = next;
    required(output.parentElement, "parentElement").hidden = !selected;
    required(
      required(output.parentElement, "parentElement").nextElementSibling,
      "nextElementSibling",
    ).classList.toggle("sec", !!selected);
    if (!selected) {
      output.replaceChildren();
      return true;
    }
    const revision = jobs.get(selected.revisionId);
    const pdf = selected.artifacts.find((file) => file.type === "pdf");
    const download = pdf
      ? `<a class="btn" download href="/app/api/v1/jobs/${encodeURIComponent(selected.jobId)}/artifacts/${pdf.relativePath.split("/").map(encodeURIComponent).join("/")}?sha256=${encodeURIComponent(pdf.sha256)}">${t("savePdf")}</a>`
      : "";
    output.innerHTML = `<p>${revision ? escape(revisionName(revision)) : dateHtml(formatDate(selected.markedAt, appLanguage()), (date) => msg("finalVersionSelectedOn", { date }))}</p>${pdf ? `<p class="muted small">${escape(pdf.relativePath)}</p>` : ""}<p class="muted small">${t("finalVersionFilesKept", { count: selected.artifacts.length })}</p><div class="actions">${download}${menu(msg("actions") + ": " + msg("finalVersion"), `<a class="item" href="${link(selected.jobId)}">${t("conversionResult")}</a><hr><button class="item" id="app-final-version-clear">${t("clearFinalVersion")}</button>`)}</div>`;
    return true;
  }
  async function update(target: ProjectFinalVersionUpdate["target"]) {
    if (!selection || saving) return;
    saving = true;
    status.replaceChildren();
    document.querySelector("#app-error")?.replaceChildren();
    try {
      const next = (await json(fetcher, finalPath, {
        method: "PATCH",
        body: JSON.stringify({
          expectedSelectionRevision: selection.selectionRevision,
          target,
        }),
      })) as ProjectFinalVersion;
      finalSection(next);
      status.textContent = msg(
        target ? "finalVersionSet" : "finalVersionCleared",
      );
    } catch (error) {
      selection = undefined;
      try {
        finalSection((await json(fetcher, finalPath)) as ProjectFinalVersion);
      } catch {
        required(
          required(detail.querySelector<HTMLElement>(".fin"), ".fin")
            .parentElement,
          "parentElement",
        ).hidden = true;
      }
      showError(error);
    } finally {
      saving = false;
      controller.refresh();
    }
  }
  function release(trigger?: HTMLElement) {
    dialog = projectDialog(
      msg("clearFinalVersion"),
      `<p>${t("confirmClearFinalVersion")}</p>`,
      msg("clearFinalVersion"),
      () => update(null),
      { danger: true, ...(trigger ? { trigger } : {}) },
    );
  }
  function remove() {
    const trigger = required(
      detail.querySelector<HTMLElement>(".head summary"),
      ".head summary",
    );
    if (selection?.finalVersion) {
      dialog = projectDialog(
        msg("projectReleaseFirst"),
        `<p>${escape(required(project, "project").displayName)}</p>`,
        msg("clearFinalVersion"),
        () => {
          dialog?.close();
          release(trigger);
        },
      );
      return;
    }
    const latest =
      required(project, "project").latestRevision ??
      required(project, "project").revisions[0];
    const explanation = msg("removeThisProjectFromYourList")
      .split("\n\n")
      .map((paragraph) => `<p>${escape(paragraph)}</p>`)
      .join("");
    dialog = projectDialog(
      msg("projectDeleteQuestion"),
      `<p><strong>${escape(required(project, "project").displayName)}</strong></p>${explanation}${latest ? `<div><a class="btn" download href="${zip(latest)}">${t("projectLatestZip")}</a></div>` : ""}`,
      msg("deleteProject"),
      async () => {
        await json(fetcher, path, { method: "DELETE", body: "{}" });
        location.assign("/app/projects/");
      },
      { danger: true },
    );
  }
  function history(revision: Saved, read: ReturnType<typeof readRevisionPins>) {
    const trigger = required(
      detail.querySelector<HTMLElement>(
        `tr[data-id="${CSS.escape(revision.id)}"] summary`,
      ),
      "value",
    );
    const view = projectDialog(
      revisionName(revision),
      `<dl class="kv"><dt>${t("file")}</dt><dd>${escape(revision.originalFilename)}</dd><dt>${t("engine")}</dt><dd>${escape(formatEngine(revision.engine ?? "lualatex"))}</dd></dl><ul class="attributes"></ul><div class="pager" id="revision-history"></div>`,
    );
    view.classList.add("wide");
    dialog = view;
    const list = required(view.querySelector("ul"), "ul");
    revisionDetails(list, revision, read);
    const add = (items: Result[]) => {
      for (const job of items) {
        const eligible =
          job.status === "succeeded" ||
          (["failed", "timeout", "canceled"].includes(job.status) &&
            job.stages?.pdf.status === "succeeded");
        const action =
          selection?.finalVersion?.jobId === job.id
            ? `<strong>${t("finalVersion")}</strong>`
            : eligible && selection
              ? `<button class="btn" data-final-job="${escape(job.id)}" type="button">${t("setAsFinalVersion")}</button>`
              : "";
        list.insertAdjacentHTML(
          "beforeend",
          `<li>${badge(job)}<span>${escape(job.outputs?.join("＋").toUpperCase())}</span> <a class="link" data-dated href="${link(job.id)}">${escape(formatDate(job.createdAt, appLanguage()))}</a><span>${action}</span></li>`,
        );
      }
    };
    add(revision.jobs);
    if (!revision.jobs.length) list.textContent = msg("noConversionHistory");
    list.onclick = (e) => {
      const jobId = (e.target as HTMLElement).dataset.finalJob;
      if (!jobId || saving || !selection || view.dataset.changed) return;
      const target = { revisionId: revision.id, jobId };
      view.close();
      if (selection.finalVersion)
        dialog = projectDialog(
          msg("setAsFinalVersion"),
          `<p>${t("confirmReplaceFinalVersion")}</p>`,
          msg("setAsFinalVersion"),
          () => update(target),
          { danger: true, trigger },
        );
      else void update(target);
    };
    pager(view, "revision-history", revision.jobsNextCursor, async (cursor) => {
      const more = (await json(
        fetcher,
        path +
          "/revisions/" +
          encodeURIComponent(revision.id) +
          "/jobs?pageSize=50&cursor=" +
          encodeURIComponent(cursor),
      )) as Page<Result>;
      const items = more.items.filter(
        (item) => !revision.jobs.some((old) => old.id === item.id),
      );
      revision.jobs.push(...items);
      revision.jobsNextCursor = more.nextCursor;
      add(items);
      return more.nextCursor;
    });
  }
  detail.onclick = (event) => {
    const button = (event.target as HTMLElement).closest("button");
    if (!button || !project || button.disabled) return;
    if (button.hasAttribute("data-rename")) {
      dialog = projectDialog(
        msg("projectRename"),
        nameField(project.displayName),
        msg("rename"),
        async (form) => {
          await json(fetcher, path, {
            method: "PATCH",
            body: JSON.stringify({
              displayName: new FormData(form).get("displayName"),
            }),
          });
          controller.refresh();
        },
        { editing: true },
      );
    } else if (button.hasAttribute("data-delete")) remove();
    else if (button.id === "app-final-version-clear") release();
    const revision = jobs.get(button.closest("tr")?.dataset.id ?? "");
    if (!revision) return;
    const pins = () =>
      reads.get(required(button.closest("details"), "menu")) ??
      readRevisionPins(fetcher, id, revision);
    if (button.hasAttribute("data-font-check")) {
      const view = projectDialog(
        msg("checkFonts"),
        `<p>${escape(revisionName(revision))}</p>`,
        undefined,
        undefined,
        { immediate: true },
      );
      dialog = view;
      const check = fontCheck(
        fetcher,
        {
          projectId: id,
          revisionId: revision.id,
          engine: revision.engine ?? "lualatex",
        },
        mountReview,
      );
      required(view.querySelector(".dialog-error"), "dialog").before(
        check.root,
      );
      revisionDetails(check.root, revision, pins());
      const edit = document.createElement("a");
      edit.href = url + "edit/?revision=" + encodeURIComponent(revision.id);
      edit.textContent = msg("editFromThisRevision");
      check.root.after(edit);
      view.addEventListener("close", check.dispose, { once: true });
      check.root.querySelector("input")?.focus();
      return;
    }
    if (button.hasAttribute("data-history")) history(revision, pins());
    const choice = button.dataset.rerender;
    if (choice && !renders.has(revision.id)) {
      const body = JSON.stringify(
        choice === "default"
          ? {}
          : { outputs: choice === "svg" ? ["pdf", "svg"] : ["pdf"] },
      );
      renders.add(revision.id);
      void withRequestKey(button, "app-rerender", body, (key) =>
        json(
          fetcher,
          path + "/revisions/" + encodeURIComponent(revision.id) + "/render",
          { method: "POST", headers: { "Idempotency-Key": key }, body },
        ),
      )
        .then((raw) => location.assign(link(parseRender(raw).jobId)))
        .catch((error: unknown) => {
          renders.delete(revision.id);
          showError(error);
        });
    }
  };
  const sources: RefreshSource[] = [
    {
      url: first,
      change(raw) {
        const value = raw as Detail;
        if (!Array.isArray(value.revisions)) throw new Error();
        if (!project) entries = renderHead();
        else if (
          project.updatedAt !== value.updatedAt ||
          project.displayName !== value.displayName
        )
          invalidate(dialog);
        project = value;
        value.revisions.forEach(remember);
        const applied = entries.apply(
          value.revisions,
          !value.revisionsNextCursor && !appended,
        );
        required(
          detail.querySelector<HTMLElement>("#empty-revisions"),
          "#empty-revisions",
        ).hidden = !!entries.current.size;
        required(
          detail.querySelector<HTMLElement>("#revision-list"),
          "#revision-list",
        ).hidden = !entries.current.size;
        if (!appended)
          pager(
            detail,
            "app-revisions",
            value.revisionsNextCursor,
            async (cursor) => {
              const next = first + "&cursor=" + encodeURIComponent(cursor);
              const more = (await json(fetcher, next)) as Detail;
              appended = true;
              more.revisions.forEach(remember);
              entries.insert(more.revisions, true);
              // Conversions of older revisions change too.
              sources.push({
                url: next,
                read: fetcher,
                change(raw) {
                  const known = (raw as Detail).revisions.filter((revision) =>
                    entries.current.has(revision.id),
                  );
                  known.forEach(remember);
                  return entries.apply(known, false);
                },
              });
              return more.revisionsNextCursor;
            },
          );
        const stamp = date(value.updatedAt);
        return (
          applied &&
          readout(detail, "h1", value.displayName) &&
          readout(
            detail,
            ".meta span",
            projectCount(
              "projectRevisionCount",
              Number.isSafeInteger(value.revisionCount)
                ? value.revisionCount
                : value.revisions.length,
            ),
          ) &&
          readout(
            detail,
            ".meta .project-updated",
            msg("projectUpdated") + " " + stamp,
            stamp,
          )
        );
      },
    },
    {
      url: finalPath,
      change(raw) {
        const next = raw as ProjectFinalVersion;
        if (saving) return false;
        if (selection && selection.selectionRevision !== next.selectionRevision)
          invalidate(dialog, msg("finalVersionChangedElsewhere"));
        return finalSection(next);
      },
    },
  ];
  const controller = watchProjects(detail, sources, fetcher);
}

export function installProjects(
  fetcher: Fetcher,
  mountReview?: MountFontReview,
) {
  const list = document.querySelector<HTMLElement>("#app-projects"),
    detail = document.querySelector<HTMLElement>("#app-project-detail");
  if (list) installList(fetcher, list);
  const id = /^\/app\/projects\/(project_[a-f0-9]{32})\/$/.exec(
    location.pathname,
  )?.[1];
  if (detail && id) installDetail(fetcher, detail, id, mountReview);
}
