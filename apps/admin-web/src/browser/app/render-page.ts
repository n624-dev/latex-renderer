import {
  installRenderWorkflow,
  type AdminRenderText,
} from "../admin-render/workflow.js";
import { fetchRenderArtifact } from "../admin-render/api.js";
import { type Identity } from "../session-recovery.js";

import { fillMessage } from "../message-template.js";
import {
  batchActions,
  canSaveAllPdfs,
  confirmStop,
  conversionSelection,
  downloadPdfs,
} from "./batch-actions.js";
import { finishedPdf } from "../render/job-status.js";
import { statusLabel } from "./job-labels.js";
import { issueAccess, type Job } from "./job-access.js";

import { fontCheck, type MountFontReview } from "./font-check.js";
import { fontChoice } from "../font-choice.js";
import { required } from "../admin/view.js";
import type { ResourceLimits } from "@latex-renderer/shared/resource-limits";
import {
  type Fetcher,
  retryTicket,
  createProject,
  createSource,
  json,
  parseRender,
  retryRenderCapacity,
  withRequestKey,
} from "./api.js";
import { errorNodes, showError } from "./errors.js";
import { retryRefused, mutateConversion } from "./job-actions.js";
import { loadJobs } from "./job-list.js";
import { followJob } from "./job-result.js";
import { escape, messageHtml as m } from "./html.js";
import { statusBadge, statusIcon } from "../status.js";
import { appLanguage, appMessage, type AppBrowserConfig } from "./messages.js";
import { missingFileNotice } from "./missing-file-notice.js";
import { loadSourceDownloads } from "./source-downloads.js";
import { runBoundedBatch } from "../render/batch.js";
import { formatBytes, formatEngine } from "../format.js";
import { displayError } from "../errors.js";
import { populateRenderEngines } from "../render/capabilities.js";
import {
  addSourceFile,
  commonSourceFolder,
  omittedFileList,
  packSourceFiles,
  sourceFileList,
} from "../render/source-files.js";
import {
  type SourceSelection,
  droppedSourceFiles,
  isSupportedSourceFile,
  pickedSourceFiles,
} from "../render/source-selection.js";
import { inspectSourceZip } from "../render/zip-inspection.js";
import { zipSingleTex } from "../render/zip-writer.js";
import { UploadDiagnostic, type UploadMessages } from "../upload-messages.js";

const isZip = (path: string) => path.toLowerCase().endsWith(".zip");

const isLooseTex = (path: string) =>
  !path.includes("/") && path.toLowerCase().endsWith(".tex");

const isTogether = (mode: HTMLInputElement) =>
  mode.checked && mode.value === "together";

export function installRender(
  fetcher: Fetcher,
  limits: Readonly<ResourceLimits>,
  jobDetails: string,
  upload: UploadMessages,
  batch: { me: Identity; labels: NonNullable<AppBrowserConfig["batch"]> },
  mountReview?: MountFontReview,
) {
  const form = document.querySelector<HTMLFormElement>("#app-render-form"),
    input = document.querySelector<HTMLInputElement>("#app-files"),
    svgOutput = document.querySelector<HTMLInputElement>("#app-render-svg"),
    options = document.querySelector<HTMLDetailsElement>("#app-render-options"),
    engineSelect =
      document.querySelector<HTMLSelectElement>("#app-render-engine"),
    engineNotice = document.querySelector<HTMLElement>(
      "#app-render-engine-notice",
    ),
    uploadOnly =
      document.querySelector<HTMLButtonElement>("#app-upload-source"),
    start = document.querySelector<HTMLButtonElement>("#app-render-start"),
    projectName = document.querySelector<HTMLInputElement>("#app-project-name"),
    projectSelect = document.querySelector<HTMLSelectElement>(
      "#app-project-select",
    ),
    projectNameField = document.querySelector<HTMLElement>(
      "#app-project-name-field",
    ),
    choices = document.querySelector<HTMLElement>("#app-entrypoints"),
    results = document.querySelector<HTMLElement>("#app-render-results"),
    items = document.querySelector<HTMLElement>("#app-render-items"),
    recent = document.querySelector<HTMLElement>("#app-recent-jobs"),
    drop = document.querySelector<HTMLElement>("#app-drop-zone"),
    directory = document.querySelector<HTMLInputElement>("#app-directory"),
    directoryField = directory?.closest("label"),
    fileMode = document.querySelector<HTMLFieldSetElement>("#app-file-mode"),
    selectionStatus = document.querySelector<HTMLElement>(
      "#app-selection-status",
    ),
    selectionFiles = document.querySelector<HTMLElement>(
      "#app-selection-files",
    );
  if (
    !form ||
    !input ||
    !svgOutput ||
    !start ||
    !projectName ||
    !projectSelect ||
    !projectNameField ||
    !choices ||
    !results ||
    !items ||
    !recent
  )
    return;
  const refreshRecent = () =>
    void loadJobs(fetcher, recent, 5).catch(showError);
  const picker = form.querySelector<HTMLDetailsElement>("#app-render-fonts");
  const fonts =
    picker && engineSelect
      ? fontChoice(
          picker,
          engineSelect,
          (url) => json(fetcher, url),
          appMessage,
        )
      : undefined;
  type Project = { id: string; displayName: string };
  type Submission = {
    bytes: Uint8Array<ArrayBuffer>;
    card: HTMLElement;
    project?: Project;
    multiple: boolean;
    extraFonts?: boolean;
    job?: Job;
    source?: string;
    retry?: { jobId: string; key: string };
    previousResult?: DocumentFragment;
    canceled?: boolean;
    localError?: boolean;
    state:
      | { kind: "pending" }
      | { kind: "unknown"; source: string; body: string }
      | { kind: "accepted"; source: string; jobId: string }
      | { kind: "finished" };
  };
  type Task = {
    origin: "generated" | "user";
    label: string;
    original: string;
    separate?: boolean;
    entrypoint: string;
    bytes: Uint8Array<ArrayBuffer>;
    selected: boolean;
    choice?: HTMLLabelElement;
    row?: HTMLDivElement;
    submission?: Submission;
  };
  const message: AdminRenderText = (key, values = {}) =>
    fillMessage(batch.labels[key], values);
  let admin: ReturnType<typeof installRenderWorkflow> | undefined;
  const summary = document.querySelector("#app-output-summary"),
    size = document.querySelector("#app-selection-size"),
    limit = document.querySelector("#app-limit"),
    reset = document.querySelector<HTMLButtonElement>("#app-reselect");
  if (limit)
    limit.textContent = appMessage("uploadLimit", {
      limit: formatBytes(limits.maxUploadBytes),
    });
  let namedByUser = false;
  const documentName = (task: Task) =>
    task.original.replace(/\.tex$/i, "").trim() || appMessage("document");
  function describe() {
    if (!summary || !projectSelect || !projectName || !svgOutput) return;
    if (admin?.describeOwner(summary)) return;
    const name = projectSelect.value
      ? (projectSelect.selectedOptions[0]?.text ?? "")
      : tasks.filter((task) => task.selected).length > 1
        ? appMessage("projectPerDocument")
        : projectName.value.trim()
          ? message("namedProjectDestination", {
              project: appMessage("newProject"),
              name: projectName.value.trim(),
            })
          : appMessage("newProject");
    summary.innerHTML = `<dt>${m("destination")}</dt><dd>${escape(name)}</dd>
      <dt>${m("engine")}</dt><dd>${escape(formatEngine(engineSelect?.value ?? "lualatex"))}</dd>
      <dt>${m("outputFormat")}</dt><dd>${svgOutput.checked && !svgOutput.disabled ? "PDF + SVG" : "PDF"}</dd>`;
  }
  projectName.oninput = () => {
    namedByUser = !!projectName.value.trim();
    describe();
  };
  svgOutput.onchange = describe;
  let addedBytes = 0;
  const describeSize = () => {
    if (size)
      size.textContent = formatBytes(
        selection.files.reduce((n, f) => n + f.file.size, addedBytes),
      );
  };
  const showSelection = (active: boolean) => {
    if (drop) drop.hidden = active;
    form.hidden = !active;
    describe();
  };
  const listFiles = (names: string[]) => {
    const list = document.createElement("ul");
    list.className = "files";
    for (const name of names) {
      const li = document.createElement("li");
      li.textContent = name;
      list.append(li);
    }
    const group = document.createElement("div");
    group.append(list);
    if (names.length > 4) {
      list.classList.add("long");
      const more = document.createElement("button");
      more.className = "btn quiet phone-only";
      more.type = "button";
      more.textContent = appMessage("moreMissingFiles", {
        count: names.length - 4,
      });
      more.onclick = () => {
        list.classList.add("all");
        more.remove();
      };
      group.append(more);
    }
    return group;
  };
  let fileNotices: ChildNode[] = [];
  let tasks: Task[] = [],
    generation = 0,
    busy = false;
  let selection: SourceSelection = { files: [], omitted: new Set() };
  // Several TeX files on their own can be separate documents or one document.
  const modes = [
    ...(fileMode?.querySelectorAll<HTMLInputElement>("input") ?? []),
  ];
  // A retry can outlive both its original selection and its result card's batch.
  const retained = new Map<Submission, Task>();
  // A new conversion cannot spend a retry slot, even if its row is unchecked.
  const holdsSlot = (submission: Submission | undefined) =>
    !!submission?.retry ||
    submission?.state.kind === "accepted" ||
    submission?.state.kind === "unknown";
  const retainedTask = (task: Task) =>
    !!task.submission && retained.has(task.submission);
  const availableSlots = () =>
    3 -
    retained.size -
    tasks.filter(
      (task) =>
        !task.selected && !retainedTask(task) && holdsSlot(task.submission),
    ).length;
  const singleArchive = () =>
    tasks.every((task) => task.bytes === tasks[0]?.bytes)
      ? tasks[0]?.bytes
      : undefined;
  const hint = document.createElement("p");
  hint.id = "app-start-hint";
  hint.className = "small muted";
  hint.setAttribute("role", "status");
  hint.hidden = true;
  start.after(hint);
  start.setAttribute("aria-describedby", hint.id);
  let toggle: HTMLButtonElement | undefined,
    chosenCount: HTMLElement | undefined;
  let svgUnavailable = false;
  const updateStart = () => {
    const delegated = admin?.active() ?? false;
    if (engineNotice) engineNotice.hidden = !svgUnavailable;
    svgOutput.disabled = svgUnavailable;
    fonts?.restrictToShared(!!admin?.foreign);
    const fields = form.querySelector<HTMLElement>("#app-project-fields");
    if (fields) fields.hidden = delegated;
    if (reset) reset.disabled = busy || !!admin?.running;
    admin?.setBusy(busy || adding !== undefined);
    const count = tasks.filter((task) => task.selected).length;
    if (toggle) {
      toggle.textContent = message(
        count === tasks.length ? "deselectAll" : "selectAll",
      );
      toggle.disabled = adding !== undefined || busy;
    }
    if (chosenCount)
      chosenCount.textContent = message("selectedCount", { count });
    const first = tasks.find((task) => task.selected);
    if (!namedByUser && first?.separate)
      projectName.value = documentName(first);
    describe();
    const blocked =
      !!form.closest("[data-readonly]") ||
      busy ||
      !!admin?.running ||
      adding !== undefined ||
      (delegated && (!admin?.valid || retained.size > 0));
    const selected = conversionSelection(tasks, retainedTask).length > 0;
    start.disabled = blocked || !selected || availableSlots() <= 0;
    hint.hidden = blocked || selected || tasks.length < 2 || retained.size > 0;
    hint.textContent = hint.hidden ? "" : appMessage("selectDocument");
    const resume = items.querySelector<HTMLButtonElement>(
      "[data-resume-batch]",
    );
    if (resume) resume.disabled = start.disabled || delegated;
    if (uploadOnly) {
      uploadOnly.hidden = !delegated && !singleArchive();
      uploadOnly.textContent = delegated
        ? message("registerInputFiles")
        : appMessage("uploadOnly");
      uploadOnly.disabled =
        blocked || uploadOnly.hidden || (!count && !singleArchive());
    }
    // Regrouping rebuilds the tasks and loses their receipt associations.
    for (const mode of modes)
      mode.disabled = busy || adding !== undefined || tasks.some(retainedTask);
    // Another choice would discard the file being added.
    for (const control of choices.querySelectorAll<HTMLInputElement>(
      ".document-row > label.check > input",
    ))
      control.disabled = busy || adding !== undefined;
  };
  document.addEventListener("conversion-resume", updateStart);
  if (
    batch.me.isAdmin &&
    (batch.me.role === "admin" || batch.me.role === "owner")
  )
    admin = installRenderWorkflow(
      batch.me,
      message,
      upload,
      fetcher,
      updateStart,
    );
  let looseBytes = 0;
  // Converting now would send the archive from before the addition.
  let adding: symbol | undefined;
  const additions = new Map<Task, HTMLDetailsElement>();
  const filesSummary = (count: number) => {
    if (!selectionStatus) return;
    selectionStatus.textContent = appMessage("filesToSend", { count });
  };
  const warnings = missingFileNotice(
    limits,
    upload,
    async (original, selected, isCurrent) => {
      const source = tasks.find((task) => task.bytes === original);
      if (!source) return;
      const shared = tasks.every((task) => task.bytes === original);
      if (!shared && looseBytes + selected.file.size > limits.maxExtractedBytes)
        throw UploadDiagnostic.create("totalSize", {
          limit: limits.maxExtractedBytes,
        });
      const addition = Symbol();
      adding = addition;
      updateStart();
      const updated = await addSourceFile(
        original,
        selected,
        limits,
        isCurrent,
        source.origin,
      ).finally(() => {
        if (adding !== addition) return;
        adding = undefined;
        updateStart();
      });
      if (!updated || !isCurrent()) return;
      check?.dispose();

      const names = updated.names.sort();
      for (const task of tasks) {
        if (task.bytes !== original) continue;
        task.bytes = updated.archive;
        if (!shared) additions.set(task, sourceFileList(task.label, names));
      }
      // These are no longer loose TeX files. Keep the chosen grouping.
      if (fileMode) fileMode.hidden = true;
      if (shared) {
        const list = listFiles(names);
        const manifest = selectionFiles?.querySelector(
          "details[data-manifest]",
        );
        if (manifest)
          manifest
            .querySelector("summary")
            ?.nextElementSibling?.replaceWith(list);
        else if (selectionFiles?.firstElementChild)
          selectionFiles.firstElementChild.replaceWith(list);
        else selectionFiles?.append(list);
        filesSummary(names.length);
      } else {
        looseBytes += selected.file.size;
        selectionFiles?.replaceChildren(...additions.values());
        if (selection.omitted.size) selectionFiles?.append(omissions());
      }
      addedBytes += selected.file.size;
      describeSize();
      const status = document.querySelector("#app-file-added");
      if (status)
        status.textContent = appMessage("fileAdded", { file: selected.path });
      start.focus();
      checkFiles();
    },
  );
  let check: ReturnType<typeof fontCheck> | undefined;
  if (mountReview) {
    svgOutput.addEventListener("change", () => check?.clear());
    projectSelect.addEventListener("change", () => check?.clear());
  }
  const checkFiles = () => {
    admin?.sync(tasks);
    void warnings.check(tasks.filter((task) => task.selected));
  };
  const restoreChoices = () => {
    if (results.parentElement !== choices) return;
    form.after(results);
    for (const task of tasks) {
      if (!task.row) continue;
      const card = task.row.querySelector(".render-result-card");
      if (card) task.row.before(card);
      choices.append(task.row);
    }
    start.classList.add("primary");
    for (const button of items.querySelectorAll(
      "#app-retry-failed-render, #app-check-retry, #app-download-successful-render",
    ))
      button.classList.remove("primary");
  };
  const beginSelection = () => {
    restoreChoices();
    check?.dispose();
    warnings.clear();
    const status = document.querySelector("#app-file-added");
    if (status) status.textContent = "";
    addedBytes = 0;
    if (!selection.files.length) showSelection(false);
    additions.clear();
    adding = undefined;
    for (const notice of fileNotices) notice.remove();
    fileNotices = [];
    tasks = [];
    toggle = undefined;
    chosenCount = undefined;
    admin?.sync(tasks);
    choices.replaceChildren();
    choices.hidden = true;
    selectionFiles?.replaceChildren();
    if (selectionStatus) selectionStatus.textContent = "";
    updateStart();
    return ++generation;
  };
  const omissions = () =>
    omittedFileList(
      appMessage("filesNotSent", { count: selection.omitted.size }),
      selection.files,
      selection.omitted,
    );
  const showSelectionError = (error: unknown) => {
    showSelection(false);
    tasks = [];
    start.disabled = true;
    if (selectionStatus) selectionStatus.textContent = "";
    const output = document.querySelector("#app-error");
    if (!output) return;
    fileNotices =
      error instanceof UploadDiagnostic
        ? [document.createTextNode(upload.error(error))]
        : error instanceof DOMException && error.name === "NotReadableError"
          ? [document.createTextNode(error.message)]
          : errorNodes(error);
    if (selection.omitted.size) fileNotices.push(omissions());
    if (output instanceof HTMLElement) {
      displayError(output, ...fileNotices);
      fileNotices = [...output.childNodes];
    }
  };
  const inspect = async () => {
    const current = beginSelection();
    try {
      const { files, omitted } = selection;
      if (files.length === 0 && omitted.size === 0) return;
      const uploadSizeError = () =>
        new Error(
          appMessage("zipArchiveSizeLimit", {
            limit: formatBytes(limits.maxUploadBytes),
          }),
        );
      const assertUploadSize = (bytes: number) => {
        if (bytes > limits.maxUploadBytes) throw uploadSizeError();
      };
      let inspectedTasks: Task[];
      let packedCount = 0;
      const lists: HTMLElement[] = [];
      const [first] = files;
      if (files.length === 1 && first && isZip(first.path)) {
        const { file } = first;
        assertUploadSize(file.size);
        const bytes = new Uint8Array(await file.arrayBuffer()),
          inspected = inspectSourceZip(bytes, limits),
          entrypoints = inspected.texFiles;
        lists.push(
          listFiles(inspected.members.map((member) => member.name).sort()),
        );
        inspectedTasks = entrypoints.map((entrypoint) => ({
          origin: "user",
          label: entrypoint,
          original: file.name,
          entrypoint,
          bytes,
          selected: entrypoint === "main.tex" || entrypoints.length === 1,
        }));
      } else if (
        files.length > 0 &&
        files.every(({ path }) => isLooseTex(path)) &&
        (files.length === 1 || !modes.some(isTogether))
      ) {
        if (files.length > 200)
          throw new Error(message("renderDocumentLimit", { limit: 200 }));
        for (const { file } of files) {
          if (files.length > 1 && !file.size)
            throw new Error(
              message("selectedFileIsEmpty", { name: file.name }),
            );
          assertUploadSize(file.size);
        }
        looseBytes = files.reduce((total, { file }) => total + file.size, 0);
        if (looseBytes > limits.maxExtractedBytes)
          throw UploadDiagnostic.create("totalSize", {
            limit: limits.maxExtractedBytes,
          });
        inspectedTasks = new Array<Task>(files.length);
        await runBoundedBatch(files, 3, async ({ file }, index) => {
          if (current !== generation) return;
          const bytes = zipSingleTex(new Uint8Array(await file.arrayBuffer()), {
            maxBytes: limits.maxUploadBytes,
            error: uploadSizeError,
          });
          inspectedTasks[index] = {
            origin: "generated",
            label: file.name,
            original: file.name,
            separate: files.length > 1,
            entrypoint: "main.tex",
            bytes,
            selected: true,
          };
        });
      } else {
        for (const { path } of files) {
          if (isZip(path)) throw UploadDiagnostic.create("mixedZipSelection");
          if (!isSupportedSourceFile(path))
            throw new Error(appMessage("fileTypeNotSupported", { name: path }));
        }
        if (selectionStatus)
          selectionStatus.textContent = appMessage("loading");
        const packed = await packSourceFiles(
          files,
          limits,
          (name) => new Error(appMessage("filePathUnavailable", { name })),
          () => current === generation,
        );
        if (packed === undefined) return;
        const { archive, names } = packed,
          entrypoints =
            names.includes("main.tex") &&
            !files.some((file) => file.path.includes("/"))
              ? ["main.tex"]
              : packed.entrypoints.sort();
        inspectedTasks = entrypoints.map((entrypoint) => ({
          origin: "generated",
          label: entrypoint,
          original: entrypoint.split("/").at(-1) ?? entrypoint,
          entrypoint,
          bytes: archive,
          selected: entrypoint === "main.tex" || entrypoints.length === 1,
        }));
        packedCount = names.length;
        lists.push(listFiles(names.sort()));
      }
      if (current !== generation) return;
      tasks = inspectedTasks;
      projectName.value ||=
        commonSourceFolder(files) ??
        (tasks[0]?.original ?? appMessage("document")).replace(
          /\.(?:zip|tex)$/i,
          "",
        );
      if (tasks.length > 1) {
        const shared = tasks[0]?.bytes === tasks[1]?.bytes;
        choices.hidden = false;
        const heading = document.createElement("legend");
        heading.id = "app-entrypoints-title";
        heading.textContent = shared
          ? appMessage("whichDocumentDoYouWantTo")
          : appMessage("documentsToConvert");
        choices.append(heading);
        const actions = document.createElement("div");
        actions.className = "actions";
        chosenCount = document.createElement("span");
        chosenCount.id = "chosen-count";
        chosenCount.setAttribute("role", "status");
        toggle = document.createElement("button");
        toggle.id = "toggle-choices";
        toggle.className = "btn quiet";
        toggle.type = "button";
        toggle.onclick = () => {
          const value = tasks.some((task) => !task.selected);
          for (const task of tasks) task.selected = value;
          for (const box of choices.querySelectorAll<HTMLInputElement>(
            ".document-row > label.check > input",
          ))
            box.checked = value;
          check?.clear();
          updateStart();
          checkFiles();
        };
        actions.append(toggle, chosenCount);
        choices.append(actions);
        tasks.forEach((task) => {
          const label = document.createElement("label"),
            checkbox = document.createElement("input");
          label.className = "check";
          checkbox.type = "checkbox";
          checkbox.checked = task.selected;
          checkbox.onchange = () => {
            if (mountReview) check?.clear();
            task.selected = checkbox.checked;
            updateStart();
            checkFiles();
          };
          const text = document.createElement("span");
          text.textContent = task.label;
          label.append(checkbox, text);
          task.choice = label;
          task.row = document.createElement("div");
          task.row.className = "document-row";
          task.row.append(label);
          choices.append(task.row);
        });
      }
      if (!lists.length && tasks.length <= 1)
        lists.push(listFiles(files.map((f) => f.path)));
      // Keep supporting files inspectable without repeating a list of just the documents.
      const entries = new Set(tasks.map((task) => task.entrypoint));
      if (tasks.length > 1 && lists.length === 1) {
        const listed = Array.from(lists[0]?.querySelectorAll("li") ?? []);
        if (
          listed.length === entries.size &&
          listed.every((file) => entries.has(file.textContent))
        )
          lists.length = 0;
      }
      if (
        tasks.length > 1 &&
        lists.length === 1 &&
        lists[0]?.querySelector("li")
      ) {
        const manifest = document.createElement("details");
        manifest.dataset.manifest = "";
        const title = document.createElement("summary");
        title.textContent = appMessage("showFileNames");
        manifest.append(title, ...lists);
        lists.splice(0, lists.length, manifest);
      }
      if (omitted.size) lists.push(omissions());
      selectionFiles?.replaceChildren(...lists);
      describeSize();
      showSelection(tasks.length > 0);
      if (packedCount) filesSummary(packedCount);
      else if (selectionStatus)
        selectionStatus.textContent =
          first && isZip(first.path)
            ? first.path
            : appMessage("filesToSend", { count: files.length });
      updateStart();
      checkFiles();
    } catch (error) {
      if (current === generation) showSelectionError(error);
      return;
    }
    document.dispatchEvent(
      new CustomEvent("latex-renderer:preflight-ready", {
        detail: { count: tasks.length },
      }),
    );
  };
  const select = (selected: SourceSelection) => {
    selection = selected;
    const { files } = selected;
    const choice =
      files.length > 1 && files.every(({ path }) => isLooseTex(path));
    if (fileMode) fileMode.hidden = !choice;
    // A main.tex among the files suggests one document.
    const together = choice && files.some(({ path }) => path === "main.tex");
    for (const mode of modes)
      mode.checked = mode.value === (together ? "together" : "separate");
    void inspect();
  };
  if (reset)
    reset.onclick = () => {
      input.value = "";
      if (directory) directory.value = "";
      namedByUser = false;
      projectName.value = "";
      select({ files: [], omitted: new Set() });
      input.focus();
    };
  for (const mode of modes) {
    mode.onchange = () => void inspect();
    // Some browsers stop at the ends of a native radio group. Keep the
    // selection and focus together when wrapping between the two choices.
    mode.onkeydown = (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return;
      const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
      const backward = event.key === "ArrowUp" || event.key === "ArrowLeft";
      const next =
        forward && mode === modes.at(-1)
          ? modes[0]
          : backward && mode === modes[0]
            ? modes.at(-1)
            : undefined;
      if (!next || next.disabled) return;
      event.preventDefault();
      next.focus();
      next.click();
    };
  }
  if (directory && directoryField && !Reflect.has(directory, "webkitdirectory"))
    directoryField.hidden = true;
  // The two pickers offer alternatives. The latest selection counts.
  input.onchange = () => {
    if (directory) directory.value = "";
    select(pickedSourceFiles(input.files));
  };
  if (directory)
    directory.onchange = () => {
      input.value = "";
      select(pickedSourceFiles(directory.files));
    };
  select(
    pickedSourceFiles(input.files?.length ? input.files : directory?.files),
  );
  if (options && engineSelect) {
    let loaded = false;
    let svgSupport: ReadonlyMap<string, boolean> = new Map();
    engineSelect.onchange = () => {
      svgUnavailable = svgSupport.get(engineSelect.value) === false;
      updateStart();
      describe();
    };
    options.ontoggle = () => {
      if (!options.open || loaded) return;
      loaded = true;
      void json(fetcher, "/app/api/v1/environment")
        .then((raw) => {
          svgSupport = populateRenderEngines(engineSelect, raw);
          engineSelect.dispatchEvent(new Event("change"));
        })
        .catch(() => {
          loaded = false;
        });
    };
  }
  // Earlier render pages have only the selector and the name field.
  const more =
    document.querySelector<HTMLButtonElement>("#app-project-more") ??
    document.createElement("button");
  if (!more.id) {
    more.type = "button";
    more.id = "app-project-more";
    more.className = "secondary";
    more.setAttribute("aria-controls", projectSelect.id);
    more.textContent = appMessage("loadMoreProjects");
    more.hidden = true;
    projectNameField.before(more);
  }
  const count =
    document.querySelector<HTMLElement>("#app-project-count") ??
    document.createElement("span");
  if (!count.id) {
    count.id = "app-project-count";
    count.setAttribute("role", "status");
    more.after(count);
  }
  projectSelect.onchange = () => {
    projectNameField.hidden = projectSelect.value !== "";
    describe();
  };
  const projects = new Set<string>();
  const appendProject = (project: Project) => {
    if (projects.has(project.id)) return;
    projects.add(project.id);
    projectSelect.add(new Option(project.displayName, project.id));
  };
  const seen = new Set<string>();
  let cursor: string | null = null;
  const loadProjects = async () => {
    if (more.ariaDisabled === "true") return;
    more.ariaDisabled = "true";
    count.textContent = appMessage("loading");
    try {
      const query = new URLSearchParams({ pageSize: "50" });
      if (cursor) query.set("cursor", cursor);
      const value = (await json(fetcher, `/app/api/v1/projects?${query}`)) as {
        items: Project[];
        hasMore: boolean;
        nextCursor: string | null;
      };
      if (value.hasMore && (!value.nextCursor || seen.has(value.nextCursor)))
        throw new Error("Project pagination did not advance");
      value.items.forEach(appendProject);
      cursor = value.hasMore ? value.nextCursor : null;
      if (cursor) seen.add(cursor);
      if (!cursor && document.activeElement === more) projectSelect.focus();
      more.hidden = !cursor;
      count.textContent = "";
    } catch (error) {
      more.hidden = false;
      count.replaceChildren(...errorNodes(error));
    } finally {
      more.ariaDisabled = "false";
    }
  };
  more.onclick = () => void loadProjects();
  void loadProjects();
  for (const target of [drop]) {
    if (!target) continue;
    target.ondragover = (event) => {
      event.preventDefault();
      target.classList.add("over");
    };
    target.ondragleave = () => target.classList.remove("over");
    target.ondrop = (event) => {
      event.preventDefault();
      target.classList.remove("over");
      const { dataTransfer } = event;
      if (!dataTransfer) return;
      // The entries are only available during the event.
      const entries = [...dataTransfer.items].flatMap((item) => {
        const entry = item.webkitGetAsEntry();
        return entry ? [entry] : [];
      });
      if (directory) directory.value = "";
      if (!entries.some((entry) => entry.isDirectory)) {
        input.files = dataTransfer.files;
        select(pickedSourceFiles(input.files));
        return;
      }
      input.value = "";
      if (fileMode) fileMode.hidden = true;
      const current = beginSelection();
      if (selectionStatus) selectionStatus.textContent = appMessage("loading");
      void droppedSourceFiles(entries, limits, () => current === generation)
        .then((selected) => {
          if (selected && current === generation) select(selected);
        })
        .catch((error: unknown) => {
          if (current === generation) showSelectionError(error);
        });
    };
  }
  if (uploadOnly)
    uploadOnly.onclick = async () => {
      if (
        uploadOnly.disabled ||
        busy ||
        adding ||
        form.closest("[data-readonly]")
      )
        return;
      if (admin?.active()) {
        if (admin.valid && !admin.running) {
          check?.dispose();
          admin.register();
        }
        return;
      }
      const bytes = singleArchive();
      if (!bytes) return;
      restoreChoices();
      busy = true;
      updateStart();
      document.querySelector("#app-error")?.replaceChildren();
      const card = document.createElement("div");
      card.className = "render-result-card";
      const message = document.createElement("p");
      message.setAttribute("role", "status");
      message.innerHTML = `${m("uploading")} <span class="small muted">${formatBytes(bytes.length)}</span>`;
      card.append(message);
      results.querySelector("#app-render-status")?.replaceChildren();
      check?.dispose();
      if (retained.size) {
        items.querySelector("[data-registration]")?.remove();
        card.dataset.registration = "";
        items.prepend(card);
      } else items.replaceChildren(card);
      results.hidden = false;
      try {
        const id = await createSource(fetcher, bytes);
        message.remove();
        const downloads = document.createElement("section");
        downloads.dataset.source = "";
        card.append(downloads);
        loadSourceDownloads(fetcher, downloads, id, true, (archive, paths) => {
          if (
            !archive ||
            !engineSelect ||
            !picker ||
            !fonts ||
            singleArchive() !== bytes ||
            !card.isConnected
          )
            return;
          const entries = tasks
            .filter((task) => paths?.includes(task.entrypoint))
            .map((task) => task.entrypoint);
          if (!entries.length) return;
          check = fontCheck(
            fetcher,
            {
              sourceId: id,
              paths: entries,
              render: {
                engine: engineSelect,
                picker,
                options: options ?? null,
                fonts,
              },
            },
            mountReview,
          );
          card.append(check.root);
        });
      } catch (error) {
        card.remove();
        results.hidden = !retained.size;
        showError(error);
      } finally {
        busy = false;
        updateStart();
      }
    };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (event.submitter && results.contains(event.submitter)) return;
    if (
      form.hidden ||
      busy ||
      adding ||
      form.closest("[data-readonly]") ||
      admin?.running
    )
      return;
    if (admin?.active()) {
      if (admin.valid && !retained.size) {
        const chosen = fonts?.selection();
        if (chosen === null) {
          if (options) options.open = true;
          picker?.querySelector<HTMLElement>("[role=status]")?.focus();
          return;
        }
        check?.dispose();
        admin.submit(chosen?.fontIds);
      }
      return;
    }
    const selected = conversionSelection(tasks, retainedTask);
    const slots = availableSlots();
    if (selected.length === 0 || slots <= 0) return;
    // A completed batch can be converted again. An interrupted batch keeps
    // its original requests even when the user selects only some cards.
    const continuing = tasks.some(
      (task) =>
        !retainedTask(task) &&
        task.submission &&
        task.submission.state.kind !== "finished",
    );
    const previous = (task: Task) =>
      continuing && task.submission?.bytes === task.bytes
        ? task.submission
        : undefined;
    // Replaying a saved body or following an accepted Job needs no new fonts.
    const selection = selected.some(
      (task) => (previous(task)?.state.kind ?? "pending") === "pending",
    )
      ? fonts?.selection()
      : undefined;
    if (selection === null) {
      if (options) options.open = true;
      picker?.querySelector<HTMLElement>("[role=status]")?.focus();
      return;
    }
    const projectId = projectSelect.value,
      explicitName = namedByUser,
      name = projectName.value.trim(),
      engine = engineSelect?.value ?? "lualatex",
      outputs =
        svgOutput.checked && !svgOutput.disabled ? ["pdf", "svg"] : ["pdf"];
    check?.dispose();
    busy = true;

    document.querySelector("#app-error")?.replaceChildren();
    updateStart();
    results.hidden = false;
    results.querySelector("#app-render-status")?.replaceChildren();
    restoreChoices();
    items.replaceChildren();
    const group = document.createElement("div");

    const multiple = selected.length + retained.size > 1;
    if (multiple) {
      if (!choices.hidden) choices.append(results);
      group.innerHTML = batchActions(message, "app-");
      items.append(group);
      for (const task of tasks) if (task.row) items.append(task.row);
      for (const [submission, task] of retained) {
        const row = task.row && items.contains(task.row) ? task.row : items;
        row.append(submission.card);
      }
    }
    const cards = selected.flatMap((task) => {
      let submission = previous(task);
      if (!submission) {
        const card = document.createElement("div");
        card.className = "render-result-card";
        submission = {
          bytes: task.bytes,
          card,
          multiple,
          state: { kind: "pending" },
        };
        task.submission = submission;
      }
      const { state } = submission;
      if (multiple && task.row) task.row.append(submission.card);
      else items.append(submission.card);
      if (state.kind === "finished") return [];
      const container = document.createElement("div");
      container.textContent = appMessage("taskWaitingToStart", {
        task: task.label,
      });
      submission.card.replaceChildren(container);
      return [{ task, submission, state, container }];
    });
    // Every entrypoint from a ZIP retains the same immutable byte array.
    // Share even a rejected promise, so a failed upload cannot cause a storm.
    const sources = new Map<Uint8Array<ArrayBuffer>, Promise<string>>();

    type Card = (typeof cards)[number];
    let downloading = false;
    const members = [
      ...Array.from(retained, ([submission, task]) => ({ task, submission })),
      ...selected.flatMap((task) =>
        task.submission ? [{ task, submission: task.submission }] : [],
      ),
    ];
    const pdfTasks = () =>
      members.map(({ task, submission }) => ({
        label: task.label,
        ...(submission.job ? { job: submission.job } : {}),
      }));
    const retryable = ({ submission: s }: (typeof members)[number]) =>
      !retained.has(s) &&
      !!s.job &&
      ["failed", "timeout", "rejected"].includes(s.job.status);
    // Replays reuse their own workers. Other unresolved requests still reserve theirs.
    const retrySlots = () => {
      const occupied = new Set([
        ...tasks.map((task) => task.submission),
        ...members.map((member) => member.submission),
      ]);
      let slots = 3;
      for (const submission of occupied)
        if (submission && !retained.has(submission) && holdsSlot(submission))
          slots--;
      return slots;
    };
    const unfinished = ({ submission: s }: (typeof members)[number]) =>
      s.state.kind !== "finished" && !s.localError && !s.canceled;
    const retry = group.querySelector<HTMLButtonElement>(
        "#app-retry-failed-render",
      ),
      download = group.querySelector<HTMLButtonElement>(
        "#app-download-successful-render",
      ),
      stop = group.querySelector<HTMLButtonElement>("#app-cancel-all-render");
    const closeHint = document.createElement("p");
    closeHint.className = "muted small";
    const retryNotice = document.createElement("p");
    retryNotice.className = "notice";
    retryNotice.dataset.icon = statusIcon("unconfirmed");
    retryNotice.setAttribute("role", "status");
    retryNotice.dataset.retryNotice = "";
    retryNotice.id = "app-retry-notice";
    const checkRetry = document.createElement("button");
    checkRetry.id = "app-check-retry";
    checkRetry.type = "button";
    checkRetry.dataset.mutation = "";
    checkRetry.setAttribute("aria-describedby", retryNotice.id);
    checkRetry.textContent = message("checkRetryAgain");
    const confirmation = document.createElement("div");
    confirmation.className = "actions";
    confirmation.append(retryNotice, checkRetry);
    group.append(closeHint, confirmation);
    function showUnconfirmed(task: Task, submission: Submission) {
      if (submission.previousResult) return;
      const previous = document.createDocumentFragment();
      previous.append(...submission.card.childNodes);
      submission.previousResult = previous;
      const row = document.createElement("div");
      row.dataset.run = "unconfirmed";
      row.className = "conversion";
      const jobId =
        submission.retry?.jobId ??
        (submission.state.kind === "accepted"
          ? submission.state.jobId
          : undefined);
      const title = jobId
        ? `<a href="/app/jobs/${encodeURIComponent(jobId)}/" title="${escape(jobDetails)}">${escape(task.label)}</a>`
        : escape(task.label);
      row.innerHTML = `<div class="head"><div><h2>${title}</h2><div class="meta">${statusBadge("unconfirmed", message("progressUnconfirmed"))}</div></div></div>`;
      submission.card.append(row);
    }
    const progress = () => {
      if (!retry || !download || !stop || !group.isConnected) return;
      const remaining = members.filter(unfinished).length;
      const dialog = document.querySelector<HTMLDialogElement>(
        "#cancel-batch[open]",
      );
      if (dialog && dialog.dataset.remaining !== String(remaining)) {
        required(
          dialog.querySelector<HTMLButtonElement>(".danger"),
          "stop",
        ).disabled = true;
        required(dialog.querySelector("[role=status]"), "status").textContent =
          message("dailyChanged");
      }
      const totals = new Map<string, number>();
      for (const { submission: s } of members) {
        const label = s.previousResult
          ? message("progressUnconfirmed")
          : s.localError
            ? message(holdsSlot(s) ? "resourceUnverified" : "failed")
            : s.canceled && s.state.kind === "finished"
              ? message("canceled")
              : s.job
                ? statusLabel(s.job.status)
                : s.state.kind === "finished"
                  ? message("deleted")
                  : s.state.kind === "pending"
                    ? message("renderStateWaiting")
                    : message("processing");
        totals.set(label, (totals.get(label) ?? 0) + 1);
      }
      const counts = required(group.querySelector(".counts"), "counts");
      const completed = members.filter(
        ({ submission }) =>
          (!submission.retry && submission.state.kind === "finished") ||
          (submission.localError && !holdsSlot(submission)),
      ).length;
      const overall = document.createElement("strong");
      overall.textContent = message("renderProgress", {
        completed,
        total: members.length,
      });
      const uploading = members.some(
        ({ submission }) =>
          submission.state.kind === "pending" ||
          submission.state.kind === "unknown",
      );
      closeHint.hidden =
        !busy ||
        !remaining ||
        members.some(({ submission }) => submission.localError);
      closeHint.textContent = uploading
        ? appMessage("keepOpen")
        : appMessage("canClose");
      counts.replaceChildren(
        overall,
        ...Array.from(totals, ([label, count]) => {
          const field = document.createElement("span");
          field.textContent = label + " " + String(count);
          return field;
        }),
      );
      const uncertain = members.filter(({ submission }) =>
        retained.has(submission),
      );
      confirmation.hidden = busy || !uncertain.length;
      if (!confirmation.hidden) {
        const names = uncertain.map(({ task }) => task.label);
        const language = appLanguage();
        const documents =
          language === "ja"
            ? names.join("、")
            : new Intl.ListFormat(language).format(names);
        const notice = message("retryUnconfirmed", { documents });
        if (retryNotice.textContent !== notice)
          retryNotice.textContent = notice;
      } else retryNotice.textContent = "";
      const slots = retrySlots();
      checkRetry.disabled =
        confirmation.hidden || !!form.closest("[data-readonly]") || slots <= 0;
      stop.hidden = !busy || !remaining;
      retry.hidden =
        busy ||
        !members.some(retryable) ||
        (uncertain.length > 0 && slots <= retained.size);
      const all =
        !busy &&
        !uncertain.length &&
        retry.hidden &&
        canSaveAllPdfs(pdfTasks());
      const saveLabel = message(
        all ? "saveAllPdfs" : "downloadAllSuccessfulPdfs",
      );
      if (download.textContent !== saveLabel) download.textContent = saveLabel;
      const attached = results.parentElement === choices;
      checkRetry.classList.toggle("primary", !confirmation.hidden);
      retry.classList.toggle(
        "primary",
        attached && confirmation.hidden && !retry.hidden,
      );
      download.classList.toggle("primary", attached && all);
      if (attached)
        start.classList.toggle(
          "primary",
          confirmation.hidden && retry.hidden && !all,
        );
      retry.disabled =
        retry.hidden ||
        !!form.closest("[data-readonly]") ||
        slots <= retained.size;
      download.hidden = !members.some(({ submission: s }) =>
        finishedPdf(s.job),
      );
      download.disabled = downloading || download.hidden;
    };
    const cancel = async (s: Submission) => {
      if (s.state.kind !== "accepted") return;
      try {
        await mutateConversion(fetcher, s.state.jobId, "cancel", "");
      } catch (error) {
        if ((error as { code?: string }).code !== "JOB_NOT_CANCELABLE") {
          delete s.canceled;
          progress();
          showError(error);
        }
      }
    };
    if (stop)
      stop.onclick = () => {
        const left = members.filter(unfinished);
        confirmStop(
          required(form.closest("main"), "main"),
          stop,
          message,
          left.length,
          () => {
            if (form.closest("[data-readonly]")) return;
            for (const member of left) {
              if (!unfinished(member)) continue;
              member.submission.canceled = true;
              void cancel(member.submission);
            }
            progress();
          },
        );
      };
    if (download)
      download.onclick = async () => {
        downloading = true;
        progress();
        try {
          await downloadPdfs(pdfTasks(), async ({ job }, artifact) => {
            if (!job) throw new Error(appMessage("artifactNotFound"));
            const access = await issueAccess(fetcher, job.id);
            return fetchRenderArtifact(
              fetcher,
              location.origin,
              access.jobTicket,
              artifact,
            );
          });
        } catch (error) {
          showError(
            error instanceof UploadDiagnostic
              ? new Error(upload.error(error))
              : error,
          );
        } finally {
          downloading = false;
          progress();
        }
      };
    const retryBatch = async (checking: boolean) => {
      if (busy || admin?.running || form.closest("[data-readonly]")) return;
      // Confirmation only reuses reserved slots. A separate retry spends free slots.
      const slots = retrySlots() - (checking ? 0 : retained.size);
      const targets = checking
        ? members.filter(({ submission }) => retained.has(submission))
        : members.filter(retryable);
      if (slots <= 0 || !targets.length) return;
      document.querySelector("#app-error")?.replaceChildren();
      results.querySelector("#app-render-status")?.replaceChildren();
      busy = true;
      updateStart();
      progress();
      try {
        await runBoundedBatch(
          targets,
          slots,
          async ({ task, submission }) => {
            try {
              let ticket: ReturnType<typeof parseRender> | undefined;
              if (submission.state.kind !== "accepted") {
                if (!submission.job) return;
                const request = (submission.retry ??= {
                  jobId: submission.job.id,
                  key: crypto.randomUUID(),
                });
                retained.set(submission, task);
                showUnconfirmed(task, submission);
                progress();
                ticket = await retryTicket(fetcher, request.jobId, request.key);
                submission.state = {
                  kind: "accepted",
                  source: submission.source ?? "",
                  jobId: ticket.jobId,
                };
                delete submission.retry;
                delete submission.job;
                delete submission.canceled;
              }
              delete submission.previousResult;
              const container = document.createElement("div");
              submission.card.replaceChildren(container);
              await run(
                { task, submission, state: submission.state, container },
                ticket,
              );
            } catch (error) {
              if (submission.retry && retryRefused(error)) {
                delete submission.retry;
                if (submission.previousResult)
                  submission.card.replaceChildren(submission.previousResult);
                delete submission.previousResult;
              }
              if (!submission.retry) showError(error);
            } finally {
              if (holdsSlot(submission)) showUnconfirmed(task, submission);
              else retained.delete(submission);
              progress();
            }
          },
          ({ submission }) => !holdsSlot(submission),
        );
      } finally {
        busy = false;
        updateStart();
        progress();
        refreshRecent();
      }
    };
    if (retry) retry.onclick = () => retryBatch(false);
    checkRetry.onclick = () => retryBatch(true);
    progress();
    function uploadCard({ task, submission, container }: Card) {
      const { bytes } = submission;
      container.className = "wait";
      container.innerHTML =
        '<p class="clock"><span class="state big" data-icon="processing"></span></p><p></p><p class="small muted"></p>';
      required(container.querySelector(".state"), ".state").textContent =
        appMessage("uploading");
      required(container.children[1], "container.children[1]").innerHTML =
        `${escape(task.label)} <span class="small muted">${formatBytes(bytes.length)}</span>`;
      required(container.children[2], "container.children[2]").textContent =
        multiple ? "" : appMessage("keepOpen");

      let sourcePromise = sources.get(bytes);
      if (!sourcePromise) {
        sourcePromise = createSource(fetcher, bytes);
        sources.set(bytes, sourcePromise);
      }

      return sourcePromise;
    }

    async function renderRequest({ task, submission }: Card, source: string) {
      // Retrying just one card must keep its original destination name.
      submission.extraFonts = !!selection?.fontIds?.length;
      const displayName =
        task.separate && !explicitName
          ? documentName(task)
          : submission.multiple
            ? `${name || appMessage("document")} - ${task.label}`
            : name || task.label;
      if (!projectId && submission.project?.displayName !== displayName)
        submission.project = await createProject(
          fetcher,
          submission,
          displayName,
        );
      if (submission.canceled) throw new DOMException("Canceled", "AbortError");
      return JSON.stringify({
        sourceId: source,
        entrypoint: task.entrypoint,
        projectId: projectId || submission.project?.id,
        displayName: task.label,
        originalFilename: task.original,
        ...selection,
        ...(engine !== "lualatex" ? { engine } : {}),
        outputs,
      });
    }

    async function admit(card: Card, source: string) {
      const { task, submission, state, container } = card;
      if (state.kind === "accepted")
        return { jobId: state.jobId, ticket: undefined };
      // Tie the key to the uncertain attempt. A refusal retires it even
      // when the next submission has exactly the same body.
      submission.state =
        state.kind === "unknown"
          ? state
          : {
              kind: "unknown",
              source,
              body: await renderRequest(card, source),
            };
      const { body } = submission.state;
      const ticket = await withRequestKey(
        submission.state,
        "app-job",
        body,
        async (key, forget) => {
          const admitted = parseRender(
            await retryRenderCapacity(
              () => {
                if (submission.canceled && state.kind !== "unknown") {
                  submission.state = { kind: "pending" };
                  throw new DOMException("Canceled", "AbortError");
                }
                return json(fetcher, "/app/api/v1/render-tickets", {
                  method: "POST",
                  headers: { "Idempotency-Key": key },
                  body,
                });
              },
              () => {
                container.textContent = appMessage(
                  "taskServerBusyWaitingToRetry",
                  { task: task.label },
                );
              },
            ),
          );
          forget();
          return admitted;
        },
      );

      const { jobId } = ticket;
      submission.state = { kind: "accepted", source, jobId };
      return { jobId, ticket };
    }

    const sendAgain = () => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn";
      button.textContent = appMessage("sendAgain");
      button.onclick = () => form.requestSubmit();
      return button;
    };
    // Resume existing Jobs before spending any slots on new documents.
    cards.sort(
      (a, b) =>
        Number(holdsSlot(b.submission)) - Number(holdsSlot(a.submission)),
    );
    let started = 0;
    async function run(card: Card, retried?: ReturnType<typeof parseRender>) {
      started++;
      const { task, submission, state, container } = card;
      const stopped = () => {
        if (!submission.canceled || submission.state.kind !== "pending")
          return false;
        submission.state = { kind: "finished" };
        container.textContent =
          task.label + " " + message("canceledBeforeStart");
        return true;
      };
      delete submission.localError;
      try {
        if (stopped()) return;
        const source =
          state.kind === "pending" ? await uploadCard(card) : state.source;
        if (stopped()) return;
        submission.source = source;
        const downloads = document.createElement("section");
        downloads.dataset.source = "";
        container.after(downloads);
        const refreshDownloads = loadSourceDownloads(
          fetcher,
          downloads,
          source,
          true,
        );

        const { jobId, ticket } = retried
          ? { jobId: retried.jobId, ticket: retried }
          : await admit(card, source);
        if (ticket) refreshRecent();
        if (submission.canceled) void cancel(submission);
        progress();
        container.className = "";
        const detailPath = `/app/jobs/${encodeURIComponent(jobId)}/`;
        const completion = followJob(
          fetcher,
          jobId,
          container,
          task.label,
          ticket,
          undefined,
          "",
          (job) => {
            const changed = submission.job?.status !== job.status;
            submission.job = job;
            if (changed) progress();
          },
          submission.extraFonts,
        );
        const detail = document.createElement("a");
        detail.href = detailPath;
        detail.textContent = multiple ? task.label : appMessage("resultLink");
        detail.title = jobDetails;
        if (multiple) {
          required(container.querySelector(".head h2"), "h2").replaceChildren(
            detail,
          );
        } else {
          required(
            container.querySelector(".head .meta"),
            ".head .meta",
          ).prepend(detail);
        }
        refreshDownloads?.();
        // A reload must not lose the other documents of a batch.
        if (!submission.multiple && !multiple)
          history.replaceState(null, "", detailPath);

        if (await completion) {
          submission.state = { kind: "finished" };
          delete submission.canceled;
        } else {
          submission.localError = true;
          const notice = document.createElement("p");
          notice.textContent = appMessage("taskTheStatusCheckWasInterrupted", {
            task: task.label,
          });
          container.append(notice);
        }
      } catch (error) {
        if (stopped()) return;
        submission.localError = true;
        if (submission.state.kind === "accepted") {
          showError(error);
          return;
        }
        if (submission.state.kind === "unknown" && retryRefused(error))
          submission.state = { kind: "pending" };
        if ((error as { code?: string } | null)?.code === "PROJECT_NOT_FOUND")
          delete submission.project;
        const failed = document.createElement("p");
        failed.textContent = appMessage(
          submission.state.kind === "unknown"
            ? "taskTheStatusCheckWasInterrupted"
            : "taskCouldNotStartConversion",
          {
            task: task.label,
          },
        );
        container.className = "";
        container.replaceChildren(failed);
        showError(error);
        if (
          (error as { code?: string } | null)?.code === "USER_STORAGE_QUOTA"
        ) {
          const action = document.createElement("a");
          action.className = "btn";
          action.href = "/app/storage/";
          action.textContent = appMessage("freeStorage");
          container.append(action);
        } else if (selected.length === 1) container.append(sendAgain());
      } finally {
        progress();
      }
    }
    void runBoundedBatch(
      cards,
      slots,
      (card) => run(card),
      ({ submission }) => !holdsSlot(submission),
    )
      .catch(showError)
      .finally(() => {
        busy = false;
        progress();
        const waiting =
          cards[started] ??
          (multiple
            ? cards.find(({ submission }) => holdsSlot(submission))
            : undefined);
        if (waiting) {
          const resume = sendAgain();
          resume.dataset.resumeBatch = "";
          waiting.container.after(resume);
        }
        updateStart();
        refreshRecent();
      });
  };
  refreshRecent();
}
