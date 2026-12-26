import { formatDate, formatEngine } from "../format.js";
import type {
  ProjectFinalVersion,
  ProjectFinalVersionUpdate,
} from "@latex-renderer/contracts";
import { type Fetcher, json, parseRender } from "./api.js";
import { showError, showInitialLoadError } from "./errors.js";
import { escape } from "./html.js";
import { jobStatusLabel } from "./job-labels.js";
import type { Job } from "./job-access.js";
import { appLanguage, appMessage } from "./messages.js";

export function installProjects(fetcher: Fetcher) {
  const list = document.querySelector<HTMLElement>("#app-projects"),
    create = document.querySelector<HTMLFormElement>("#app-project-create"),
    detail = document.querySelector<HTMLElement>("#app-project-detail");
  const load = async () => {
    if (!list) return;
    let cursor: string | null = null,
      items: Array<{
        id: string;
        displayName: string;
        revisionCount: number;
        updatedAt: string;
      }> = [];
    const loadPage = async (append = false) => {
      const query = new URLSearchParams({ pageSize: "50" });
      if (cursor) query.set("cursor", cursor);
      const value = (await json(fetcher, `/app/api/v1/projects?${query}`)) as {
        items: typeof items;
        nextCursor: string | null;
        hasMore: boolean;
      };
      items = append ? [...items, ...value.items] : value.items;
      cursor = value.nextCursor;
      list.innerHTML = items.length
        ? `<div class="grid">${items.map((project) => `<article><h2>${escape(project.displayName)}</h2><p>${escape(appMessage("countRevisionsDate", { count: project.revisionCount, date: formatDate(project.updatedAt, appLanguage()) }))}</p><a class="button secondary" href="/app/projects/${encodeURIComponent(project.id)}/">${escape(appMessage("open"))}</a></article>`).join("")}</div>${value.hasMore ? `<div class="actions"><button type="button" class="secondary" id="app-projects-next">${escape(appMessage("nextPage"))}</button></div>` : ""}`
        : appMessage("noProjectsYet");
      const next =
        document.querySelector<HTMLButtonElement>("#app-projects-next");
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
    await loadPage();
  };
  if (create) {
    let creating = false;
    create.onsubmit = (event) => {
      event.preventDefault();
      if (creating) return;
      creating = true;
      const data = new FormData(create);
      void json(fetcher, "/app/api/v1/projects", {
        method: "POST",
        body: JSON.stringify({ displayName: data.get("displayName") }),
      })
        .finally(() => {
          creating = false;
        })
        .then(() => {
          create.reset();
          return load();
        })
        .catch(showError);
    };
    void load().catch((error: unknown) => showInitialLoadError(list, error));
  }
  if (detail) {
    const match = /^\/app\/projects\/(project_[a-f0-9]{32})\/$/.exec(
      location.pathname,
    );
    const projectId = match?.[1];
    if (!projectId) return;
    let revisionCursor: string | null = null,
      project: {
        displayName: string;
        revisions: Array<{
          id: string;
          revisionNumber: number;
          displayName: string;
          originalFilename: string;
          entrypoint: string;
          engine?: string;
          createdAt: string;
          jobs: Array<{
            id: string;
            status: string;
            createdAt: string;
            outputs?: string[];
            stages?: Job["stages"];
          }>;
          jobCount: number;
          jobsHasMore: boolean;
          jobsNextCursor: string | null;
        }>;
        revisionsHasMore: boolean;
      } | null = null;
    const finalVersionPath = `/app/api/v1/projects/${projectId}/final-version`;
    let finalSelection: ProjectFinalVersion | null = null,
      pendingFinalVersion = false;
    const status = document.querySelector<HTMLElement>("#app-project-status");
    const loadFinalVersion = async () => {
      finalSelection = (await json(
        fetcher,
        finalVersionPath,
      )) as ProjectFinalVersion;
    };
    const updateFinalVersion = async (
      target: ProjectFinalVersionUpdate["target"],
    ) => {
      const selection = finalSelection;
      if (!selection || pendingFinalVersion) return;
      // The previous files can expire at once, so ask before they are released.
      if (
        selection.finalVersion &&
        !confirm(
          appMessage(
            target ? "confirmReplaceFinalVersion" : "confirmClearFinalVersion",
          ),
        )
      )
        return;
      pendingFinalVersion = true;
      status?.replaceChildren();
      document.querySelector("#app-error")?.replaceChildren();
      renderDetail();
      let failure: unknown;
      try {
        finalSelection = (await json(fetcher, finalVersionPath, {
          method: "PATCH",
          body: JSON.stringify({
            expectedSelectionRevision: selection.selectionRevision,
            target,
          }),
        })) as ProjectFinalVersion;
        if (status)
          status.textContent = appMessage(
            target ? "finalVersionSet" : "finalVersionCleared",
          );
      } catch (error) {
        failure = error;
        // The selection may have changed even if the reply was lost.
        finalSelection = null;
        await loadFinalVersion().catch(() => undefined);
      }
      pendingFinalVersion = false;
      renderDetail();
      if (failure !== undefined) showError(failure);
      detail.querySelector<HTMLElement>("#app-final-version-title")?.focus();
    };
    const finalVersionSection = (
      revisions: { id: string; revisionNumber: number; displayName: string }[],
    ) => {
      if (!finalSelection) return "";
      const selected = finalSelection.finalVersion;
      const revision = revisions.find(
        (item) => item.id === selected?.revisionId,
      );
      return `<section aria-labelledby="app-final-version-title"><h2 id="app-final-version-title" tabindex="-1">${escape(appMessage("finalVersion"))}</h2>${
        selected
          ? `<p>${revision ? `${escape(appMessage("revisionRevisionName", { revision: revision.revisionNumber, name: revision.displayName }))}・` : ""}<a href="/app/jobs/${encodeURIComponent(selected.jobId)}/">${escape(appMessage("finalVersionSelectedOn", { date: formatDate(selected.markedAt, appLanguage()) }))}</a></p><p>${escape(appMessage("finalVersionFilesKept", { count: selected.artifacts.length }))}</p><div class="actions"><button type="button" class="secondary" id="app-final-version-clear">${escape(appMessage("clearFinalVersion"))}</button></div>`
          : `<p>${escape(appMessage("noFinalVersion"))}</p>`
      }</section>`;
    };
    const finalVersionAction = (
      revisionId: string,
      job: { id: string; status: string; stages?: Job["stages"] },
    ) => {
      if (!finalSelection) return "";
      if (finalSelection.finalVersion?.jobId === job.id)
        return ` <strong>${escape(appMessage("finalVersion"))}</strong>`;
      return job.status === "succeeded" ||
        (["failed", "timeout", "canceled"].includes(job.status) &&
          job.stages?.pdf.status === "succeeded")
        ? ` <button type="button" class="secondary" data-final-job="${escape(job.id)}" data-final-revision="${escape(revisionId)}" aria-describedby="job-${escape(job.id)}">${escape(appMessage("setAsFinalVersion"))}</button>`
        : "";
    };
    const pendingJobPages = new Set<string>();
    const pendingRenders = new Set<string>();
    let pendingRevisionPage = false;
    const loadDetail = async (append = false) => {
      if (append && (!project?.revisionsHasMore || !revisionCursor)) return;
      if (pendingRevisionPage) return;
      pendingRevisionPage = true;
      const query = new URLSearchParams({ pageSize: "50" });
      if (append && revisionCursor) query.set("cursor", revisionCursor);
      let raw: unknown;
      try {
        raw = await json(fetcher, `/app/api/v1/projects/${projectId}?${query}`);
      } finally {
        pendingRevisionPage = false;
      }
      const value = raw as typeof project & {
        revisionsNextCursor: string | null;
        revisionsHasMore: boolean;
      };
      if (!append || project === null) project = value;
      else
        project = {
          ...value,
          revisions: [...project.revisions, ...value.revisions],
        };
      revisionCursor = value.revisionsNextCursor;
      renderDetail();
    };
    const renderDetail = () => {
      if (!project) return;
      const rerenderChoices = new Map(
        [
          ...detail.querySelectorAll<HTMLSelectElement>(
            'select[id^="outputs-"]',
          ),
        ].map((select) => [select.id, select.value] as const),
      );
      const currentProject = project;
      detail.innerHTML = `<div class="hero"><h1>${escape(project.displayName)}</h1><a class="button secondary" href="/app/projects/${encodeURIComponent(projectId)}/edit/">${escape(appMessage("editTex"))}</a></div>${finalVersionSection(project.revisions)}${
        project.revisions
          .map(
            (revision) =>
              `<section><div class="page-heading"><div><h2>${escape(appMessage("revisionRevisionName", { revision: revision.revisionNumber, name: revision.displayName }))}</h2><p>${escape(revision.originalFilename)}・${escape(formatEngine(revision.engine ?? "lualatex"))}・${escape(formatDate(revision.createdAt, appLanguage()))}</p></div><label>${escape(appMessage("outputFormat"))}<select id="outputs-${escape(revision.id)}"><option value="">${escape(appMessage("revisionDefault"))}</option><option value="pdf">PDF</option><option value="svg">PDF＋SVG</option></select></label><button type="button" class="secondary" data-rerender="${escape(revision.id)}">${escape(appMessage("convertAgain"))}</button><a class="button secondary" href="/app/projects/${encodeURIComponent(projectId)}/edit/?revision=${encodeURIComponent(revision.id)}">${escape(appMessage("editFromThisRevision"))}</a><a class="button secondary" href="/app/api/v1/projects/${encodeURIComponent(projectId)}/revisions/${encodeURIComponent(revision.id)}/source.zip" download>${escape(appMessage("downloadSourceZip"))}</a></div><ul>${revision.jobs.map((job) => `<li>${escape(jobStatusLabel(job.status, job.stages))}・${escape((job.outputs ?? []).join("＋").toUpperCase())} <a id="job-${escape(job.id)}" href="/app/jobs/${encodeURIComponent(job.id)}/">${escape(formatDate(job.createdAt, appLanguage()))}</a>${finalVersionAction(revision.id, job)}</li>`).join("") || `<li>${escape(appMessage("noConversionHistory"))}</li>`}</ul>${revision.jobsHasMore && revision.jobsNextCursor ? `<div class="actions"><button type="button" class="secondary" data-revision-jobs-next="${escape(revision.id)}">${escape(appMessage("showMoreHistoryForThisRevision"))}</button><span class="muted">${escape(appMessage("countTotal", { count: revision.jobs.length, total: revision.jobCount }))}</span></div>` : ""}</section>`,
          )
          .join("") ||
        `<section>${escape(appMessage("noRevisionsYet"))}</section>`
      }${project.revisionsHasMore ? `<div class="actions"><button type="button" class="secondary" id="app-revisions-next">${escape(appMessage("nextRevisionsPage"))}</button></div>` : ""}`;
      for (const button of detail.querySelectorAll<HTMLButtonElement>(
        "[data-revision-jobs-next]",
      )) {
        button.disabled = pendingJobPages.has(
          button.dataset.revisionJobsNext ?? "",
        );
        button.onclick = () => {
          if (button.disabled) return;
          const revision = currentProject.revisions.find(
            (item) => item.id === button.dataset.revisionJobsNext,
          );
          if (
            !revision?.jobsHasMore ||
            !revision.jobsNextCursor ||
            pendingJobPages.has(revision.id)
          )
            return;
          pendingJobPages.add(revision.id);
          button.disabled = true;
          const query = new URLSearchParams({
            pageSize: "50",
            cursor: revision.jobsNextCursor,
          });
          void json(
            fetcher,
            `/app/api/v1/projects/${projectId}/revisions/${encodeURIComponent(revision.id)}/jobs?${query}`,
          )
            .then((raw) => {
              const page = raw as {
                items: typeof revision.jobs;
                hasMore: boolean;
                nextCursor: string | null;
              };
              // Another revision page may have been loaded while waiting.
              // The revision object itself remains in the accumulated list.
              const known = new Set(revision.jobs.map((job) => job.id));
              revision.jobs.push(
                ...page.items.filter((job) => !known.has(job.id)),
              );
              revision.jobsHasMore = page.hasMore;
              revision.jobsNextCursor = page.nextCursor;
              pendingJobPages.delete(revision.id);
              renderDetail();
              detail
                .querySelector<HTMLButtonElement>(
                  `[data-revision-jobs-next="${CSS.escape(revision.id)}"], [data-rerender="${CSS.escape(revision.id)}"]`,
                )
                ?.focus();
            })
            .catch((error: unknown) => {
              pendingJobPages.delete(revision.id);
              const current = detail.querySelector<HTMLButtonElement>(
                `[data-revision-jobs-next="${CSS.escape(revision.id)}"]`,
              );
              if (current) current.disabled = false;
              showError(error);
            });
        };
      }
      for (const button of detail.querySelectorAll<HTMLButtonElement>(
        "[data-rerender]",
      )) {
        button.disabled = pendingRenders.has(button.dataset.rerender ?? "");
        button.onclick = () => {
          const revisionId = button.dataset.rerender;
          if (!revisionId || pendingRenders.has(revisionId)) return;
          pendingRenders.add(revisionId);
          button.disabled = true;
          const output = detail.querySelector<HTMLSelectElement>(
            `#outputs-${CSS.escape(revisionId)}`,
          )?.value;
          void json(
            fetcher,
            `/app/api/v1/projects/${projectId}/revisions/${encodeURIComponent(revisionId)}/render`,
            {
              method: "POST",
              headers: {
                "Idempotency-Key": `app-rerender-${crypto.randomUUID()}`,
              },
              body: JSON.stringify(
                output
                  ? { outputs: output === "svg" ? ["pdf", "svg"] : ["pdf"] }
                  : {},
              ),
            },
          )
            .then((value) => {
              const ticket = parseRender(value);
              location.assign(`/app/jobs/${encodeURIComponent(ticket.jobId)}/`);
            })
            .catch((error: unknown) => {
              pendingRenders.delete(revisionId);
              const current = detail.querySelector<HTMLButtonElement>(
                `[data-rerender="${CSS.escape(revisionId)}"]`,
              );
              if (current) current.disabled = false;
              showError(error);
            });
        };
      }
      const clearFinal = detail.querySelector<HTMLButtonElement>(
        "#app-final-version-clear",
      );
      if (clearFinal) {
        clearFinal.disabled = pendingFinalVersion;
        clearFinal.onclick = () => void updateFinalVersion(null);
      }
      for (const button of detail.querySelectorAll<HTMLButtonElement>(
        "[data-final-job]",
      )) {
        button.disabled = pendingFinalVersion;
        button.onclick = () =>
          void updateFinalVersion({
            revisionId: button.dataset.finalRevision ?? "",
            jobId: button.dataset.finalJob ?? "",
          });
      }
      const heading = detail.querySelector("h1");
      if (heading) {
        const actions = document.createElement("div"),
          rename = document.createElement("button"),
          remove = document.createElement("button");
        actions.className = "actions";
        rename.type = "button";
        rename.className = "secondary";
        rename.textContent = appMessage("rename");
        remove.type = "button";
        remove.className = "danger";
        remove.textContent = appMessage("deleteProject");
        rename.onclick = () => {
          const next = prompt(
            appMessage("newProjectName2"),
            currentProject.displayName,
          )?.trim();
          if (!next) return;
          void json(fetcher, `/app/api/v1/projects/${projectId}`, {
            method: "PATCH",
            body: JSON.stringify({ displayName: next }),
          })
            .then(() => location.reload())
            .catch(showError);
        };
        remove.onclick = () => {
          if (!confirm(appMessage("removeThisProjectFromYourList"))) return;
          void json(fetcher, `/app/api/v1/projects/${projectId}`, {
            method: "DELETE",
            body: "{}",
          })
            .then(() => location.assign("/app/projects/"))
            .catch(showError);
        };
        actions.append(rename, remove);
        heading.parentElement?.append(actions);
      }
      const nextRevision = document.querySelector<HTMLButtonElement>(
        "#app-revisions-next",
      );
      if (nextRevision) {
        nextRevision.disabled = pendingRevisionPage;
        nextRevision.onclick = () => {
          if (nextRevision.disabled) return;
          nextRevision.disabled = true;
          void loadDetail(true).catch((error: unknown) => {
            const current = document.querySelector<HTMLButtonElement>(
              "#app-revisions-next",
            );
            if (current) current.disabled = false;
            showError(error);
          });
        };
      }
      for (const [id, value] of rerenderChoices) {
        const select = detail.querySelector<HTMLSelectElement>(
          `#${CSS.escape(id)}`,
        );
        if (select) select.value = value;
      }
    };
    void loadDetail().then(
      // The history stays usable if only the final version cannot be read.
      () => loadFinalVersion().then(renderDetail).catch(showError),
      (error: unknown) => showInitialLoadError(detail, error),
    );
  }
}
