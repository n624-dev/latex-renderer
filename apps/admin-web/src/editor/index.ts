import { openDialog } from "../browser/dialogs.js";
import { Compartment, EditorState, Text } from "@codemirror/state";
import {
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import type {
  RenderEngine,
  RenderOutput,
  StructuredErrors,
} from "@latex-renderer/contracts";
import {
  displayLocales,
  matchDisplayLocale,
} from "@latex-renderer/shared/locale";
import { isHostResourceWait } from "@latex-renderer/client-core/status-interval";
import {
  checkJobStatusNow,
  jobStatusWait,
} from "../browser/job-status-wait.js";
import {
  formatEditorMessage,
  loadEditorCatalog,
  type EditorMessage as CatalogMessage,
} from "./messages.js";
import {
  editorChrome,
  isEditorChromeMessage,
  type EditorChromeMessage,
} from "./chrome-messages.js";
import { EditorPreview } from "./preview.js";
import { downloadDraftCopy, installDraftRecovery } from "./draft-recovery.js";
import { unsavedFileStorage, type UnsavedFile } from "./reload-recovery.js";
import { editorTools } from "./tex-support.js";

type Api = (url: string, init?: RequestInit) => Promise<unknown>;
type Draft = {
  version: number;
  entrypoint: string;
  engine: RenderEngine;
  outputs?: RenderOutput[];
  files: { path: string; sourceId: string; sourcePath: string }[];
};
type Job = {
  id: string;
  status: string;
  errorCode: string | null;
  pdfPageCount?: number | null;
};
type Preview = { jobId: string; version: number };
type PreviewFormat = "pdf" | "png";
type PreviewActivity = {
  latest: (Preview & { status: string }) | null;
  successful: (Preview & { pageCount: number | null }) | null;
};
const settleMs = 1500;
const maximumSaveRetries = 5;
const previewLoadTimeoutMs = 12_000;
const previewFormatPreference = "latex-renderer-editor-preview-format";
const editable = /\.(?:tex|sty|cls|bib|bst|csv|dat|txt)$/i;
const jobLabels = new Set([
  "queued",
  "validating",
  "running",
  "succeeded",
  "failed",
  "timeout",
  "rejected",
  "canceled",
  "expired",
]);
const building = new Set(["queued", "validating", "running"]);
const buildFailures = new Set(["failed", "timeout", "rejected"]);
type EditorMessage = CatalogMessage | EditorChromeMessage;
type MessageArgs = Readonly<Record<string, string | number>>;

function measureEditor(name: string, start: number) {
  const metric = `latex-renderer:editor:${name}`;
  performance.clearMeasures(metric);
  performance.measure(metric, { start, end: performance.now() });
}

function element(id: string): HTMLElement;
function element<T extends HTMLElement>(id: string, type: { new (): T }): T;
function element(
  id: string,
  type: typeof HTMLElement = HTMLElement,
): HTMLElement {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`Missing editor element: ${id}`);
  return node;
}

export async function installEditor(
  api: Api,
  accountLocale?: string,
  userId?: string,
): Promise<void> {
  const section = element("app-editor");
  const projectId = section.dataset.projectId;
  const recoveryStorage = unsavedFileStorage(userId, projectId);
  const language = element("editor-language", HTMLSelectElement);
  let locale =
    matchDisplayLocale(accountLocale ?? document.documentElement.lang) ?? "en";
  let catalog = await loadEditorCatalog(locale).catch(async () => {
    locale = "en";
    return loadEditorCatalog(locale);
  });
  let numbers = new Intl.NumberFormat(locale);
  const text = (key: EditorMessage, args?: MessageArgs) =>
    isEditorChromeMessage(key)
      ? editorChrome[locale][key]
      : formatEditorMessage(catalog, key, args, numbers);
  const translated = new Map<
    HTMLElement,
    { key: EditorMessage; args?: MessageArgs | undefined }
  >();
  const setText = (
    node: HTMLElement,
    key: EditorMessage,
    args?: MessageArgs,
  ) => {
    translated.set(node, { key, args });
    node.dataset.state = key;
    const message = text(key, args);
    if (node.textContent !== message) node.textContent = message;
  };
  const themeToggle = document.querySelector<HTMLButtonElement>(
    "[data-theme-toggle]",
  );
  const regionalWebFonts = JSON.parse(
    document.querySelector<HTMLMetaElement>('meta[name="regional-web-fonts"]')
      ?.content ?? "{}",
  ) as Partial<Record<string, string>>;
  const displayTheme = () => {
    if (!themeToggle) return;
    const preference = document.documentElement.dataset.themePreference;
    const theme = text(
      preference === "light"
        ? "themeLight"
        : preference === "dark"
          ? "themeDark"
          : "themeSystem",
    );
    themeToggle.textContent = text("themeLabel", { theme });
    themeToggle.setAttribute("aria-label", text("themeLabelAria", { theme }));
  };
  const displayLanguage = () => {
    section.lang = locale;
    document.documentElement.lang = locale;
    const regionalFont =
      document.querySelector<HTMLLinkElement>("#regional-web-font");
    const href = regionalWebFonts[locale];
    if (!href) regionalFont?.remove();
    else if (regionalFont) {
      if (regionalFont.getAttribute("href") !== href) regionalFont.href = href;
    } else {
      const link = document.createElement("link");
      link.id = "regional-web-font";
      link.rel = "stylesheet";
      link.href = href;
      document.head.append(link);
    }
    document.title = `${text("title")} | LaTeX Renderer`;
    for (const node of document.querySelectorAll<HTMLElement>(
      "[data-editor-message]",
    )) {
      const key = node.dataset.editorMessage as EditorMessage;
      if (!translated.has(node)) setText(node, key);
    }
    for (const [node, value] of translated)
      node.textContent = text(value.key, value.args);
    for (const node of document.querySelectorAll<HTMLElement>(
      "[data-editor-aria]",
    ))
      node.setAttribute(
        "aria-label",
        text(node.dataset.editorAria as EditorMessage),
      );
    displayTheme();
  };
  displayLanguage();
  for (const option of displayLocales) {
    const name =
      new Intl.DisplayNames([option], { type: "language" }).of(option) ??
      option;
    language.add(new Option(name, option));
  }
  language.value = locale;
  const phrases = new Compartment();
  const base = `/app/api/v1/projects/${encodeURIComponent(projectId ?? "")}/draft`;
  const scope = "/app/api/v1/jobs";
  const files = element("editor-files", HTMLSelectElement);
  const engines = element("editor-engine", HTMLSelectElement);
  const templateField = element("editor-template-field");
  const template = element("editor-template", HTMLSelectElement);
  const auto = element("editor-auto", HTMLInputElement);
  const build = element("editor-build", HTMLButtonElement);
  const cancel = element("editor-cancel", HTMLButtonElement);
  const newFile = element("editor-new-file", HTMLButtonElement);
  const upload = element("editor-upload", HTMLInputElement);
  const renameFile = element("editor-rename-file", HTMLButtonElement);
  const removeFile = element("editor-remove-file", HTMLButtonElement);
  const entrypoint = element("editor-entrypoint", HTMLButtonElement);
  const revision = element("editor-save-revision", HTMLButtonElement);
  const fileDialog = element("editor-file-dialog", HTMLDialogElement);
  const settingsDialog = element("editor-settings-dialog", HTMLDialogElement);
  const revisionOutputs = element("editor-revision-outputs", HTMLSelectElement);
  const saveStatus = element("editor-save-status");
  const retrySave = element("editor-retry-save", HTMLButtonElement);
  const reviewConflict = element("editor-review-conflict", HTMLButtonElement);
  const saveCopy = element("editor-save-copy", HTMLButtonElement);
  const previewStatus = element("editor-preview-status");
  const previewVersion = element("editor-preview-version");
  const previewMode = element("editor-preview-mode", HTMLSelectElement);
  const previewNotice = element("editor-preview-notice");
  try {
    if (localStorage.getItem(previewFormatPreference) === "png")
      previewMode.value = "png";
  } catch {
    // A browser that restricts storage can still use either preview mode.
  }
  const zoom = element("editor-zoom", HTMLSelectElement);
  const canvas = element("editor-canvas", HTMLCanvasElement);
  const detail = element("editor-build-detail", HTMLAnchorElement);
  const errorDetail = element("editor-error-detail", HTMLAnchorElement);
  const layout = element("editor-layout");
  const splitter = element("editor-split", HTMLInputElement);
  const panels = element("editor-panels");
  const errorTab = element("editor-error-tab", HTMLButtonElement);
  const actions = element("editor-source-actions");
  const search = element("editor-search", HTMLButtonElement);
  const diagnosticsStatus = element("editor-diagnostics-status");
  const errorList = element("editor-error-list");
  const source = element("editor-source");
  const smallViewport = matchMedia("(max-width: 720px)");
  const nonce = element("app-editor-script", HTMLScriptElement).nonce;
  const preview = new EditorPreview(
    canvas,
    {
      previous: element("editor-prev", HTMLButtonElement),
      next: element("editor-next", HTMLButtonElement),
      download: element("editor-pdf", HTMLAnchorElement),
      error: element("editor-pdf-error"),
    },
    (key) => text(key),
    (page) => {
      if (!lastSuccess) return;
      switchToPng();
      void showResult(
        lastSuccess,
        AbortSignal.timeout(previewLoadTimeoutMs),
        page,
      );
    },
  );
  const request = <T>(url: string, init?: RequestInit) =>
    api(url, init) as Promise<T>;
  const write = <T>(url: string, method: string, data: unknown) =>
    request<T>(url, { method, body: JSON.stringify(data) });
  const uploadContent = (path: string, version: number, content: Blob) => {
    const query = new URLSearchParams({
      path,
      version: String(version),
      size: String(content.size),
    });
    return request<Draft>(`${base}/file/content?${query}`, {
      method: "PUT",
      headers: { "Content-Type": content.type },
      body: content,
    });
  };

  const revisionId = new URLSearchParams(location.search).get("revision");
  let draft = await request<Draft | null>(base);
  if (!draft) {
    draft = await write<Draft>(base, "POST", revisionId ? { revisionId } : {});
  } else if (revisionId && window.confirm(text("confirmReplace"))) {
    draft = await write<Draft>(base + "/replace", "POST", {
      revisionId,
      version: draft.version,
    });
  }
  if (revisionId) historyReplaceEditorUrl();
  const supported = await request<{ engines: RenderEngine[] }>(
    "/app/api/v1/environment",
  );
  for (const engine of new Set([draft.engine, ...supported.engines]))
    engines.add(new Option(engine, engine));
  const refreshDraftSettings = (value: Draft) => {
    if (
      !Array.from(engines.options).some(
        (option) => option.value === value.engine,
      )
    )
      engines.add(new Option(value.engine, value.engine));
    engines.value = value.engine;
    revisionOutputs.value = value.outputs?.includes("svg") ? "svg" : "pdf";
  };
  refreshDraftSettings(draft);
  engines.disabled = false;
  const refreshFileList = (value: Draft) =>
    files.replaceChildren(
      ...value.files.map(
        ({ path }) =>
          new Option(
            value.files.length > 1 && path === value.entrypoint
              ? text("mainFile", { path })
              : path,
            path,
          ),
      ),
    );
  refreshFileList(draft);

  let selected = "",
    timer: number | undefined;
  let savedDocument: Text | undefined;
  let recoveredVersion: number | undefined;
  let saveRetries = 0;
  let retryDelay: number | undefined;
  let editor: EditorView | undefined,
    saving: Promise<boolean> | undefined,
    conflicted = false,
    composing = false;
  let refreshEditorPhrases = false;
  function updateEditorPhrases() {
    refreshEditorPhrases = composing;
    if (!composing && isAlive())
      editor?.dispatch({
        effects: phrases.reconfigure(EditorState.phrases.of(catalog.phrases)),
      });
  }
  let latest: Preview | undefined, watch: AbortController | undefined;
  let diagnosticsTicket: Preview | undefined;
  let shownVersion = 0;
  let shownPreview: { jobId: string; format: PreviewFormat } | undefined;
  let displayRequest: AbortController | undefined;
  let lastSuccess: { ticket: Preview; pageCount: number } | undefined;
  let renderPending = false;
  let changing = false;
  let alive = true;
  const isAlive = () => alive;
  const pageController = new AbortController();
  const themeObserver = new MutationObserver(displayTheme);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme-preference"],
  });
  pageController.signal.addEventListener(
    "abort",
    () => themeObserver.disconnect(),
    { once: true },
  );

  function showJobStatus(target: HTMLElement, status: string) {
    if (jobLabels.has(status)) setText(target, status as CatalogMessage);
    else {
      translated.delete(target);
      delete target.dataset.state;
      target.textContent = status;
    }
  }

  function showBuildStatus(status: string, jobId: string) {
    showJobStatus(previewStatus, status);
    for (const link of [detail, errorDetail]) {
      link.href = `/app/jobs/${jobId}/`;
      link.hidden = false;
    }
    if (building.has(status)) return;
    errorTab.hidden = !buildFailures.has(status);
    if (errorTab.hidden && layout.dataset.panel === "errors")
      showPanel("source");
  }

  language.addEventListener("change", () => {
    const selectedLocale = matchDisplayLocale(language.value);
    if (!selectedLocale) return;
    language.disabled = true;
    void (async () => {
      const next = await loadEditorCatalog(selectedLocale);
      await write("/app/api/v1/me/locale", "PATCH", { locale: selectedLocale });
      if (!isAlive()) return;
      const secure = location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `latex_renderer_locale=${selectedLocale}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
      catalog = next;
      locale = selectedLocale;
      numbers = new Intl.NumberFormat(locale);
      displayLanguage();
      updateEditorPhrases();
      refreshFileList(current());
      files.value = selected;
    })()
      .catch((error: unknown) => showError(error, saveStatus))
      .finally(() => {
        language.value = locale;
        language.disabled = false;
      });
  });

  function historyReplaceEditorUrl() {
    const url = new URL(location.href);
    url.searchParams.delete("revision");
    window.history.replaceState(null, "", url);
  }

  function updateTemplate() {
    templateField.hidden =
      selected !== current().entrypoint || editor?.state.doc.length !== 0;
    element("editor-template-japanese", HTMLOptionElement).hidden = ![
      "platex",
      "uplatex",
    ].includes(current().engine);
  }

  function current(): Draft {
    if (!draft) throw new Error("Draft unavailable");
    return draft;
  }

  function changed(): boolean {
    return editor !== undefined && editor.state.doc !== savedDocument;
  }

  function rememberUnsaved() {
    if (!editor || !isAlive()) return;
    recoveryStorage.remember({
      path: selected,
      version: recoveredVersion ?? current().version,
      text: editor.state.sliceDoc(),
    });
  }

  function resetSaveRetries() {
    saveRetries = 0;
    retryDelay = undefined;
  }

  function showVersion() {
    const stale = changed() || shownVersion !== current().version;
    if (shownVersion !== 0)
      setText(previewVersion, stale ? "stalePdf" : "currentPdf", {
        version: shownVersion,
      });
  }

  function showError(error: unknown, target: HTMLElement) {
    if (
      (error as { code?: string } | null)?.code === "DRAFT_VERSION_CONFLICT"
    ) {
      setText(target, "conflict");
      reviewConflict.hidden = false;
    } else if (error instanceof Error) {
      translated.delete(target);
      delete target.dataset.state;
      target.textContent = error.message;
    } else setText(target, "connectionFailed");
  }

  async function save(): Promise<boolean> {
    if (composing || conflicted) return false;
    if (saving) {
      if (!(await saving)) return false;
      return save();
    }
    if (!editor || !changed()) return true;
    retrySave.disabled = true;
    const operation = saveCurrentFile(editor);
    saving = operation;
    try {
      return (await operation) && !changed();
    } finally {
      saving = undefined;
      retrySave.disabled = false;
    }
  }

  async function saveCurrentFile(editor: EditorView): Promise<boolean> {
    const document = editor.state.doc;
    const text = editor.state.sliceDoc();
    const version = current().version;
    setText(saveStatus, "saving");
    try {
      draft = await writeTextFile(selected, version, text);
      savedDocument = document;
      resetSaveRetries();
      retrySave.hidden = true;
      if (changed()) {
        rememberUnsaved();
        schedule();
        return true;
      }
      if (isAlive()) recoveryStorage.clear();
      setText(saveStatus, "saved");
      saveCopy.hidden = true;
      showVersion();
      return true;
    } catch (error) {
      const failure = error as { code?: string; status?: number } | null;
      conflicted = failure?.code === "DRAFT_VERSION_CONFLICT";
      const status = failure?.status;
      const retryable =
        !conflicted &&
        (status === undefined ||
          status === 408 ||
          status === 429 ||
          status >= 500);
      if (
        retryable &&
        failure?.code !== "USER_STORAGE_QUOTA" &&
        saveRetries < maximumSaveRetries
      ) {
        retryDelay = Math.min(1000 * 2 ** saveRetries++, 8000);
        schedule();
      }
      retrySave.hidden = !retryable || !changed();
      saveCopy.hidden = !changed();
      showError(error, saveStatus);
      return false;
    }
  }

  function writeTextFile(path: string, version: number, content: string) {
    return content.length <= 8192
      ? write<Draft>(`${base}/file`, "PUT", { version, path, text: content })
      : uploadContent(
          path,
          version,
          new Blob([content], { type: "text/plain; charset=utf-8" }),
        );
  }

  async function readDraftFile(
    path: string,
    version: number,
    signal = pageController.signal,
  ) {
    const query = new URLSearchParams({ path, version: String(version) });
    return (
      await request<{ text: string }>(`${base}/file?${query}`, { signal })
    ).text;
  }

  async function openFile(
    path: string,
    recovery?: UnsavedFile,
    prefetchedText?: string,
  ) {
    if (files.disabled && selected) return false;
    const previous = selected;
    const previousEditor = editor;
    const previousDom = previousEditor?.contentDOM;
    files.value = path;
    files.disabled = true;
    if (previousDom) previousDom.contentEditable = "false";
    try {
      if (!(await save())) return false;
      if (!editable.test(path)) {
        previousEditor?.destroy();
        editor = undefined;
        selected = path;
        setText(source, "attachment");
        return true;
      }
      const value =
        prefetchedText ?? (await readDraftFile(path, current().version));
      previousEditor?.destroy();
      selected = path;
      translated.delete(source);
      source.replaceChildren();
      editor = new EditorView({
        parent: source,
        state: EditorState.create({
          doc: recovery ? Text.of(value.split(/\r\n|\r|\n/)) : value,
          extensions: [
            EditorView.cspNonce.of(nonce),
            phrases.of(EditorState.phrases.of(catalog.phrases)),
            EditorView.contentAttributes.of({ "aria-label": path }),
            EditorState.lineSeparator.of(
              (recovery?.text ?? value).includes("\r\n") ? "\r\n" : "\n",
            ),
            lineNumbers(),
            highlightActiveLine(),
            history(),
            EditorView.lineWrapping,
            editorTools(path),
            keymap.of([...defaultKeymap, ...historyKeymap]),
            EditorView.domEventHandlers({
              compositionstart: () => {
                composing = true;
                clearTimeout(timer);
              },
              compositionend: () => {
                composing = false;
                if (refreshEditorPhrases) queueMicrotask(updateEditorPhrases);
                schedule();
              },
            }),
            EditorView.updateListener.of((update) => {
              if (!update.docChanged) return;
              rememberUnsaved();
              resetSaveRetries();
              setText(saveStatus, "unsaved");
              updateTemplate();
              showVersion();
              schedule();
            }),
          ],
        }),
      });
      savedDocument = editor.state.doc;
      setText(saveStatus, "saved");
      saveCopy.hidden = true;
      if (recovery) {
        if (recovery.text === value) {
          if (isAlive()) recoveryStorage.clear();
          return true;
        }
        if (recovery.version !== current().version) {
          recoveredVersion = recovery.version;
          conflicted = true;
        }
        editor.dispatch({
          changes: {
            from: 0,
            to: editor.state.doc.length,
            insert: recovery.text,
          },
        });
        if (conflicted) {
          setText(saveStatus, "conflict");
          reviewConflict.hidden = saveCopy.hidden = false;
        }
      }
      return true;
    } catch (error) {
      if (recovery) throw error;
      showError(error, saveStatus);
      return false;
    } finally {
      if (previousDom?.isConnected) previousDom.contentEditable = "true";
      files.value = selected || previous;
      files.disabled = false;
      actions.hidden = !editor;
      updateTemplate();
      renameFile.disabled = !selected;
      removeFile.disabled = !selected || selected === current().entrypoint;
      entrypoint.disabled =
        selected === current().entrypoint || !/\.tex$/i.test(selected);
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (!isAlive() || composing || conflicted || changing) return;
    const lastInput = performance.now();
    timer = window.setTimeout(() => {
      retryDelay = undefined;
      if (auto.checked && !renderPending) {
        measureEditor("input-idle", lastInput);
        void compile();
      } else void save();
    }, retryDelay ?? settleMs);
  }

  function observe(ticket: Preview) {
    watch?.abort();
    const controller = new AbortController();
    watch = controller;
    const signal = controller.signal;
    const aborted = () => signal.aborted;
    const waitForNextCheck = jobStatusWait(ticket.jobId);
    let wait = 800;
    const resume = () => {
      if (document.hidden || aborted()) return;
      document.removeEventListener("visibilitychange", resume);
      void poll();
    };
    const poll = async () => {
      if (aborted()) return;
      if (document.hidden) {
        document.addEventListener("visibilitychange", resume);
        return;
      }
      let observed: Job | undefined;
      try {
        const job = await request<Job>(`${scope}/${ticket.jobId}`, {
          signal,
        });
        if (aborted()) return;
        showBuildStatus(job.status, ticket.jobId);
        if (!building.has(job.status)) {
          cancel.disabled = true;
          if (job.status === "succeeded")
            setText(diagnosticsStatus, "noErrors");
          else showJobStatus(diagnosticsStatus, job.status);
          if (
            job.status === "succeeded" &&
            ticket.version >=
              Math.max(shownVersion, lastSuccess?.ticket.version ?? 0)
          ) {
            lastSuccess = { ticket, pageCount: job.pdfPageCount ?? 1 };
            await showResult(lastSuccess, signal);
          } else {
            if (job.status === "failed") void showDiagnostics(ticket);
            await reconcileSuccessfulPreview(signal);
          }
          return;
        }
        observed = job;
        wait = isHostResourceWait(job) ? 800 : Math.min(wait + 500, 3500);
      } catch (error) {
        if (aborted()) return;
        const status = (error as { status?: number } | null)?.status;
        if (status === 404 || status === 410) {
          cancel.disabled = true;
          setText(previewStatus, "expired");
          return;
        }
        if (status === 401 || status === 403) {
          cancel.disabled = true;
          showError(error, previewStatus);
          return;
        }
        setText(previewStatus, "reconnect");
        wait = Math.min(wait * 2, 10000);
      }
      await waitForNextCheck(observed, wait);
      void poll();
    };
    signal.addEventListener(
      "abort",
      () => {
        document.removeEventListener("visibilitychange", resume);
      },
      { once: true },
    );
    void poll();
  }

  function showPanel(panel: string) {
    layout.dataset.panel = panel;
    for (const button of panels.querySelectorAll<HTMLButtonElement>("button"))
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.panel === panel),
      );
    if (panel === "preview") showPendingPreview();
  }

  // lastSuccess is the newest successful compilation; shownPreview is what
  // finished displaying. A newer observation can interrupt that display.
  function successPending(): boolean {
    return (
      lastSuccess !== undefined &&
      (shownPreview?.jobId !== lastSuccess.ticket.jobId ||
        shownPreview.format !== previewMode.value)
    );
  }

  function showPendingPreview() {
    if (lastSuccess && successPending())
      void showResult(lastSuccess, AbortSignal.timeout(previewLoadTimeoutMs));
  }

  async function reconcileSuccessfulPreview(signal: AbortSignal) {
    try {
      const { successful } = await request<PreviewActivity>(`${base}/preview`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      });
      if (
        !signal.aborted &&
        successful &&
        successful.version > (lastSuccess?.ticket.version ?? 0)
      )
        lastSuccess = {
          ticket: successful,
          pageCount: successful.pageCount ?? 1,
        };
    } catch {
      // Keep the known successful result. A terminal Job needs no more polling.
    }
    try {
      if (!signal.aborted && lastSuccess && successPending())
        await showResult(lastSuccess, signal);
    } catch {
      // Leave the displayed PDF in place.
    }
  }

  async function showDiagnostics(ticket: Preview) {
    diagnosticsTicket = ticket;
    setText(diagnosticsStatus, "loadingErrors");
    errorList.replaceChildren();
    try {
      const { errors: messages } = await request<StructuredErrors>(
        `${scope}/${ticket.jobId}/artifacts/errors.json`,
        {
          signal: AbortSignal.any([
            pageController.signal,
            AbortSignal.timeout(10000),
          ]),
        },
      );
      if (diagnosticsTicket !== ticket) return;
      for (const { file, line, message } of messages.slice(0, 200)) {
        const path = file.replace(/^\.\//, "");
        const row = document.createElement("li");
        row.textContent = message;
        if (
          line !== null &&
          line > 0 &&
          editable.test(path) &&
          current().files.some((file) => file.path === path)
        ) {
          const jump = document.createElement("button");
          jump.type = "button";
          jump.className = "secondary";
          jump.textContent = `${path}:${line}`;
          jump.addEventListener(
            "click",
            () => void jumpToError(ticket, path, line),
          );
          row.prepend(jump, " ");
        }
        errorList.append(row);
      }
      if (messages.length)
        setText(diagnosticsStatus, "errorsForDraft", {
          version: ticket.version,
        });
      else setText(diagnosticsStatus, "checkLog");
    } catch {
      if (diagnosticsTicket === ticket) setText(diagnosticsStatus, "checkLog");
    }
  }

  async function jumpToError(ticket: Preview, path: string, line: number) {
    if (ticket.version !== current().version || changed()) {
      setText(diagnosticsStatus, "staleErrors");
      return;
    }
    if (selected !== path && !(await openFile(path))) return;
    const file = editor;
    if (!file || line > file.state.doc.lines) return;
    const position = file.state.doc.line(line).from;
    showPanel("source");
    file.dispatch({ selection: { anchor: position }, scrollIntoView: true });
    file.focus();
  }

  /** Keep the open source usable after the PDF assets of its release are gone. */
  function switchToPng() {
    previewMode.value = "png";
    setText(previewNotice, "previewReload");
    previewNotice.hidden = false;
  }

  async function showResult(
    result: NonNullable<typeof lastSuccess>,
    callerSignal: AbortSignal,
    page?: number,
  ) {
    if (callerSignal.aborted || !isAlive()) return;
    displayRequest?.abort();
    if (smallViewport.matches && layout.dataset.panel !== "preview") return;
    displayRequest = new AbortController();
    const signal = AbortSignal.any([
      callerSignal,
      pageController.signal,
      displayRequest.signal,
    ]);
    const isCurrent = () => !signal.aborted;
    const job = `${scope}/${result.ticket.jobId}`;
    const pdf = job + "/artifacts/result.pdf";
    const png = {
      pdf,
      pageCount: result.pageCount,
      path: (page: number) => `${job}/previews/page-${page}.png`,
    };
    let format: PreviewFormat = previewMode.value === "png" ? "png" : "pdf";
    const started = performance.now();
    let rendered =
      format === "png"
        ? await preview.showPng(png, signal, page)
        : await preview.show(pdf, signal);
    if (
      !rendered &&
      format === "pdf" &&
      isCurrent() &&
      (await preview.assetsMissing(
        AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      )) &&
      isCurrent()
    ) {
      format = "png";
      switchToPng();
      rendered = await preview.showPng(png, signal);
    }
    if (rendered && isCurrent()) {
      if (format === "pdf") previewNotice.hidden = true;
      measureEditor(`${format}-load-and-paint`, started);
      shownVersion = result.ticket.version;
      shownPreview = { jobId: result.ticket.jobId, format };
      showVersion();
    }
  }

  async function compile(force = false) {
    if (renderPending || composing || changing || !isAlive()) return;
    const started = performance.now();
    renderPending = true;
    let submittedVersion: number | undefined;
    try {
      if (!(await save())) return;
      if (
        !force &&
        selected === current().entrypoint &&
        editor?.state.doc.length === 0
      )
        return;
      if (!force && latest?.version === current().version) return;
      submittedVersion = current().version;
      const ticket = await write<Preview>(`${base}/preview`, "POST", {
        version: submittedVersion,
      });
      measureEditor("save-and-queue", started);
      latest = ticket;
      if (!isAlive()) return;
      diagnosticsTicket = undefined;
      setText(diagnosticsStatus, "waitForResult");
      errorList.replaceChildren();
      cancel.disabled = false;
      setText(previewStatus, "queued");
      observe(ticket);
    } catch (error) {
      showError(error, previewStatus);
    } finally {
      renderPending = false;
      if (
        submittedVersion !== undefined &&
        (changed() || submittedVersion !== current().version)
      )
        schedule();
    }
  }

  files.addEventListener("change", () => void openFile(files.value));
  for (const trigger of section.querySelectorAll<HTMLButtonElement>(
    "[data-editor-dialog]",
  )) {
    const id = trigger.dataset.editorDialog;
    if (!id) continue;
    const dialog = element(id, HTMLDialogElement);
    trigger.addEventListener("click", () => openDialog(dialog, { trigger }));
  }
  search.addEventListener("click", () => {
    if (!editor) return;
    fileDialog.close();
    openSearchPanel(editor);
  });
  splitter.addEventListener("input", () => {
    layout.style.setProperty("--editor-source-weight", `${splitter.value}fr`);
    layout.style.setProperty(
      "--editor-preview-weight",
      `${100 - splitter.valueAsNumber}fr`,
    );
  });
  panels.addEventListener("click", (event) => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const panel = event.target.dataset.panel;
    if (panel)
      showPanel(
        panel === "errors" && layout.dataset.panel === panel ? "source" : panel,
      );
  });
  actions.addEventListener("mousedown", (event) => {
    if (
      event.target instanceof HTMLButtonElement &&
      event.target.dataset.insert
    )
      event.preventDefault();
  });
  actions.addEventListener("click", (event) => {
    if (
      !(event.target instanceof HTMLButtonElement) ||
      !event.target.dataset.insert ||
      !editor ||
      composing ||
      changing ||
      files.disabled
    )
      return;
    fileDialog.close();
    editor.dispatch(editor.state.replaceSelection(event.target.dataset.insert));
    editor.focus();
  });
  template.addEventListener("change", () => {
    const file = editor;
    const choice = template.value;
    template.value = "";
    if (
      !file ||
      file.state.doc.length !== 0 ||
      selected !== current().entrypoint
    )
      return;
    let documentClass: string;
    let example: string;
    if (choice === "article" || choice === "report") {
      documentClass = `\\documentclass{${choice}}`;
      example = "Hello, LaTeX!";
    } else if (
      choice === "japanese" &&
      ["platex", "uplatex"].includes(current().engine)
    ) {
      const options =
        current().engine === "uplatex" ? "uplatex,dvipdfmx" : "dvipdfmx";
      documentClass = `\\documentclass[${options}]{jsarticle}`;
      example = "日本語の文書";
    } else return;
    file.dispatch({
      changes: {
        from: 0,
        insert: `${documentClass}\n\\begin{document}\n${example}\n\\end{document}\n`,
      },
    });
    file.focus();
  });
  const mutate = async (callback: () => Promise<void>) => {
    if (changing || files.disabled) return;
    changing = true;
    clearTimeout(timer);
    // Freeze the document while the selected file or its build settings change.
    const previous = editor;
    const dom = previous?.contentDOM;
    if (dom) dom.contentEditable = "false";
    try {
      if (await save()) await callback();
    } catch (error) {
      conflicted =
        (error as { code?: string }).code === "DRAFT_VERSION_CONFLICT";
      showError(error, saveStatus);
    } finally {
      if (dom?.isConnected) dom.contentEditable = "true";
      changing = false;
      showVersion();
      if (auto.checked || (changed() && retryDelay !== undefined)) schedule();
    }
  };
  const reloadChangedFile = async (path: string, prefetchedText?: string) => {
    // The server has committed a new version. An old buffer cannot be edited
    // against that version even when fetching its replacement fails.
    editor?.destroy();
    editor = undefined;
    savedDocument = undefined;
    selected = "";
    source.replaceChildren();
    refreshFileList(current());
    return openFile(path, undefined, prefetchedText);
  };
  installDraftRecovery({
    review: reviewConflict,
    saveCopy,
    dialog: element("editor-conflict-dialog", HTMLDialogElement),
    apply: element("editor-conflict-apply", HTMLButtonElement),
    reload: element("editor-conflict-reload", HTMLButtonElement),
    diff: element("editor-conflict-diff"),
    saveMissingCopy: element("editor-conflict-save-copy", HTMLButtonElement),
    openLatest: element("editor-conflict-open-latest", HTMLButtonElement),
    pathLabel: element("editor-conflict-path"),
    status: element("editor-conflict-status"),
    serverText: element("editor-conflict-server"),
    localText: element("editor-conflict-local"),
    buffer: () => ({
      path: selected,
      unsaved: changed() ? editor?.state.sliceDoc() : undefined,
    }),
    readDraft: (signal) => request<Draft | null>(base, { signal }),
    readText: readDraftFile,
    writeText: async (path, version, content) => {
      const latest = await writeTextFile(path, version, content);
      if (isAlive()) recoveryStorage.clear();
      return latest;
    },
    resolve: async (latest, path, prefetchedText) => {
      draft = latest;
      conflicted = false;
      recoveredVersion = undefined;
      refreshDraftSettings(latest);
      const opened = await reloadChangedFile(path, prefetchedText);
      if (opened && prefetchedText !== undefined && isAlive())
        recoveryStorage.clear();
      reviewConflict.hidden = saveCopy.hidden = retrySave.hidden = true;
      resetSaveRetries();
      showVersion();
      schedule();
    },
    describe: setText,
    showError,
  });
  const patchFiles = async (
    data: { files: unknown[]; entrypoint?: string; engine?: string },
    path: string,
  ) => {
    draft = await write<Draft>(base, "PATCH", {
      version: current().version,
      ...data,
    });
    await reloadChangedFile(path);
  };
  newFile.addEventListener("click", () => {
    const path = window.prompt(text("fileName"));
    if (!path || !editable.test(path)) return;
    fileDialog.close();
    if (current().files.some((file) => file.path === path)) {
      setText(saveStatus, "existingFile");
      return;
    }
    void mutate(async () => {
      draft = await write<Draft>(`${base}/file`, "PUT", {
        version: current().version,
        path,
        text: "",
      });
      await reloadChangedFile(path);
    });
  });
  upload.addEventListener("change", () => {
    const file = upload.files?.item(0);
    upload.value = "";
    if (!file) return;
    const path = window.prompt(text("attachmentPath"), file.name);
    if (!path) return;
    if (
      current().files.some((item) => item.path === path) &&
      !window.confirm(text("replaceFile", { path }))
    )
      return;
    fileDialog.close();
    void mutate(async () => {
      const content = file.slice(0, file.size, "application/octet-stream");
      draft = await uploadContent(path, current().version, content);
      await reloadChangedFile(path);
    });
  });
  renameFile.addEventListener("click", () => {
    const from = current().files.find(({ path }) => path === selected);
    if (!from) return;
    const path = window.prompt(text("newName"), selected);
    if (!path || path === selected) return;
    fileDialog.close();
    if (current().files.some((file) => file.path === path)) {
      setText(saveStatus, "existingFile");
      return;
    }
    void mutate(async () => {
      const latest = current().files.find(({ path }) => path === from.path);
      if (!latest) return;
      await patchFiles(
        {
          ...(latest.path === current().entrypoint ? { entrypoint: path } : {}),
          files: [
            { path: latest.path, remove: true },
            { path, sourceId: latest.sourceId, sourcePath: latest.sourcePath },
          ],
        },
        path,
      );
    });
  });
  removeFile.addEventListener("click", () => {
    const path = selected;
    if (
      path === current().entrypoint ||
      !window.confirm(text("confirmDelete", { path }))
    )
      return;
    fileDialog.close();
    void mutate(() =>
      patchFiles({ files: [{ path, remove: true }] }, current().entrypoint),
    );
  });
  entrypoint.addEventListener("click", () => {
    const path = selected;
    fileDialog.close();
    void mutate(() => patchFiles({ entrypoint: path, files: [] }, path));
  });
  revision.addEventListener("click", () => {
    const displayName = window.prompt(text("revisionName"));
    if (!displayName?.trim()) return;
    settingsDialog.close();
    void mutate(async () => {
      await write(`${base}/revisions`, "POST", {
        displayName: displayName.trim(),
        version: current().version,
        outputs: revisionOutputs.value === "svg" ? ["pdf", "svg"] : ["pdf"],
      });
      setText(saveStatus, "revisionSaved");
    });
  });
  engines.addEventListener("change", () => {
    const engine = engines.value;
    engines.disabled = true;
    void mutate(async () => {
      draft = await write<Draft>(base, "PATCH", {
        version: current().version,
        engine,
        files: [],
      });
      setText(saveStatus, "engineSaved");
    }).finally(() => {
      engines.value = current().engine;
      engines.disabled = false;
      updateTemplate();
    });
  });
  auto.addEventListener("change", schedule);
  previewMode.addEventListener("change", () => {
    try {
      localStorage.setItem(previewFormatPreference, previewMode.value);
    } catch {
      // Keep the selected format for this page when storage is restricted.
    }
    if (lastSuccess)
      void showResult(lastSuccess, AbortSignal.timeout(previewLoadTimeoutMs));
  });
  smallViewport.addEventListener(
    "change",
    () => {
      if (!smallViewport.matches) showPendingPreview();
    },
    { signal: pageController.signal },
  );
  zoom.addEventListener("change", () => {
    canvas.style.width = zoom.value;
    canvas.dataset.zoomed = String(zoom.value !== "");
  });
  build.addEventListener("click", () => void compile(true));
  const cancelPreview = async () => {
    if (!latest) return;
    cancel.disabled = true;
    try {
      const { jobId } = latest;
      await write(`${scope}/${jobId}/cancel`, "POST", {});
      checkJobStatusNow(jobId);
    } catch (error) {
      showError(error, previewStatus);
    }
  };
  cancel.addEventListener("click", () => void cancelPreview());
  retrySave.addEventListener("click", () => {
    if (!isAlive() || composing || changing || files.disabled || saving) return;
    clearTimeout(timer);
    resetSaveRetries();
    void save();
  });
  addEventListener(
    "online",
    () => {
      if (!changed()) return;
      resetSaveRetries();
      schedule();
    },
    { signal: pageController.signal },
  );
  addEventListener("beforeunload", (event) => {
    if (changed()) event.preventDefault();
  });
  addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    alive = false;
    pageController.abort();
    clearTimeout(timer);
    watch?.abort();
    editor?.destroy();
    void preview.destroy();
  });

  async function recoverOnLoad(recovery: UnsavedFile): Promise<boolean> {
    const dialog = element("editor-recovery-dialog", HTMLDialogElement);
    const restore = element("editor-recovery-restore", HTMLButtonElement);
    const discard = element("editor-recovery-discard", HTMLButtonElement);
    const status = element("editor-recovery-status");
    setText(element("editor-recovery-path"), "recoveryFile", {
      path: recovery.path,
    });
    restore.hidden =
      !editable.test(recovery.path) ||
      !current().files.some(({ path }) => path === recovery.path);
    if (restore.hidden) setText(status, "conflictFileMissing");
    dialog.addEventListener("cancel", (event) => event.preventDefault());
    element("editor-recovery-copy").addEventListener("click", () =>
      downloadDraftCopy(recovery.path, recovery.text),
    );

    async function restoreEdits(): Promise<boolean> {
      try {
        return await openFile(recovery.path, recovery);
      } catch (error) {
        if (
          (error as { code?: string } | null)?.code !== "DRAFT_VERSION_CONFLICT"
        )
          throw error;
      }

      // Keep the recovered edit's original version for conflict review.
      const latestDraft = await request<Draft | null>(base, {
        signal: pageController.signal,
      });
      if (latestDraft) {
        draft = latestDraft;
        refreshDraftSettings(latestDraft);
        refreshFileList(latestDraft);
      }
      if (latestDraft?.files.some(({ path }) => path === recovery.path))
        return openFile(recovery.path, recovery);

      restore.hidden = true;
      setText(status, "conflictFileMissing");
      return false;
    }

    const decision = new Promise<boolean>((resolve) => {
      restore.addEventListener("click", () => {
        restore.disabled = discard.disabled = true;
        setText(status, "loading");
        void restoreEdits()
          .catch(() => false)
          .then((opened) => {
            restore.disabled = discard.disabled = false;
            if (opened) {
              dialog.close();
              resolve(true);
            } else if (!restore.hidden) setText(status, "restoreUnsavedFailed");
          });
      });
      discard.addEventListener("click", () => {
        recoveryStorage.clear();
        dialog.close();
        resolve(false);
      });
    });
    openDialog(dialog, { locked: true });
    return decision;
  }

  const recovery = recoveryStorage.read();
  if (!recovery || !(await recoverOnLoad(recovery)))
    await openFile(current().entrypoint);
  try {
    const activity = await request<PreviewActivity>(base + "/preview", {
      signal: pageController.signal,
    });
    if (activity.successful) {
      lastSuccess = {
        ticket: activity.successful,
        pageCount: activity.successful.pageCount ?? 1,
      };
      void showResult(lastSuccess, pageController.signal);
    }
    if (activity.latest) {
      latest = activity.latest;
      showBuildStatus(activity.latest.status, latest.jobId);
      if (building.has(activity.latest.status)) {
        cancel.disabled = false;
        observe(latest);
      } else if (activity.latest.status === "failed")
        void showDiagnostics(latest);
      else if (buildFailures.has(activity.latest.status))
        showJobStatus(diagnosticsStatus, activity.latest.status);
    }
  } catch (error) {
    if (isAlive()) showError(error, previewStatus);
  }
  newFile.disabled = false;
  upload.disabled = false;
  revision.disabled = false;
  build.disabled = false;
  language.disabled = false;
  if (auto.checked) schedule();
}
