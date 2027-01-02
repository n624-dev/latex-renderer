import { connectionMessage } from "../browser/request-error.js";
import { fontChoice } from "../browser/font-choice.js";
import { loginLink } from "../browser/login-link.js";
import type { SessionRecovery } from "../browser/session-recovery.js";
import {
  installDialogTriggers,
  openDialog,
  requestDialogClose,
} from "../browser/dialogs.js";
import { Compartment, EditorState, type Text } from "@codemirror/state";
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
import { SOURCE_FILE_EXTENSIONS } from "@latex-renderer/shared/resource-limits";
import {
  createStatusInterval,
  isHostResourceWait,
} from "@latex-renderer/client-core/status-interval";
import {
  startRefresh,
  patchReadout,
  type RefreshEvent,
} from "@latex-renderer/client-core/browser-refresh";
import { dateZone, formatEngine, formatDate } from "../browser/format.js";
import { publicRenderMessage } from "@latex-renderer/contracts/render-messages";
import { texErrorHtml, texErrorKey } from "../browser/errors.js";
import { statusIcon } from "../browser/status.js";
import { errorLines } from "./error-lines.js";
import { fileText, keepLineEndings, replaceFileText } from "./line-endings.js";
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
  updatedAt?: string;
  version: number;
  entrypoint: string;
  engine: RenderEngine;
  outputs?: RenderOutput[];
  files: { path: string; sourceId: string; sourcePath: string }[];
};
/** A draft change whose reply was lost, so the server may have kept it. */
type UnconfirmedChange = {
  saved?: { document?: Text; content: () => string };
  applied?: (latest: Draft) => boolean | Promise<boolean>;
  open?: string;
};
type Job = {
  id: string;
  status: string;
  errorCode: string | null;
  pdfPageCount?: number | null;
};
type Preview = { jobId: string; version: number };
type SuccessfulPreview = { ticket: Preview; pageCount: number };
type PreviewFormat = "pdf" | "png";
type PreviewActivity = {
  latest: (Preview & { status: string }) | null;
  successful: (Preview & { pageCount: number | null }) | null;
};
const explanations = new Map<string, readonly [CatalogMessage, CatalogMessage]>(
  [
    ["Undefined control sequence.", ["undefinedCommand", "checkCommand"]],
    ["Missing $ inserted.", ["missingMath", "checkMath"]],
    ["Missing } inserted.", ["missingBrace", "checkBraces"]],
    ["Extra }, or forgotten $.", ["extraBrace", "checkBraces"]],
    ["LaTeX Error: Missing \\begin{document}.", ["missingStart", "checkStart"]],
  ],
);
const settleMs = 1500;
const maximumSaveRetries = 5;
const previewLoadTimeoutMs = 12_000;
const previewFormatPreference = "latex-renderer-editor-preview-format";
const editable = /\.(?:tex|sty|cls|bib|bst|csv|dat|txt)$/i;
const editableExtensions = SOURCE_FILE_EXTENSIONS.filter((extension) =>
  editable.test(extension),
);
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

function isVersionConflict(error: unknown) {
  return (error as { code?: string } | null)?.code === "DRAFT_VERSION_CONFLICT";
}

function draftFile(draft: Draft, path: string) {
  return draft.files.find((file) => file.path === path);
}

function hasFile(draft: Draft, path: string) {
  return draftFile(draft, path) !== undefined;
}

function sameSource(
  file: Draft["files"][number] | undefined,
  original: Draft["files"][number] | undefined,
) {
  return (
    !!file &&
    !!original &&
    file.sourceId === original.sourceId &&
    file.sourcePath === original.sourcePath
  );
}

/** The request may have been handled even though no usable reply arrived. */
function replyLost(error: unknown) {
  const status = (error as { status?: number } | null)?.status;
  return status === undefined || status === 408 || status >= 500;
}

function aborted(signal: AbortSignal) {
  return new Promise<false>((resolve) => {
    if (signal.aborted) resolve(false);
    signal.addEventListener("abort", () => resolve(false), { once: true });
  });
}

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
  resumeSession?: SessionRecovery,
  genericFailure?: string,
): Promise<void> {
  const section = element("app-editor");
  installDialogTriggers();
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
    | { key: EditorMessage; args?: MessageArgs | undefined }
    | { extensions: readonly string[] }
  >();
  function showExtensions(node: HTMLElement, extensions: readonly string[]) {
    const [before, after] = text("fileExtension").split("{extensions}");
    const list = new Intl.ListFormat(locale, { type: "disjunction" });
    const message = document.createElement("span");
    message.append(before ?? "");
    for (const part of list.formatToParts(extensions)) {
      if (part.type === "literal") {
        // Keep punctuation on the preceding line and the conjunction intact.
        const conjunction = locale === "ja" && /\p{L}+$/u.exec(part.value);
        if (conjunction) {
          const word = document.createElement("span");
          word.className = "extension-conjunction";
          word.textContent = conjunction[0];
          message.append(
            part.value.slice(0, conjunction.index),
            document.createElement("wbr"),
            word,
            " ",
          );
          continue;
        }
        message.append(part.value);
        // Some languages separate extensions with punctuation alone.
        if (!/\s$/.test(part.value))
          message.append(document.createElement("wbr"));
      } else {
        const item = document.createElement("span");
        item.className = "nowrap";
        item.textContent = part.value;
        message.append(item);
      }
    }
    if (locale === "ja" && after?.endsWith("ください。")) {
      const ending = document.createElement("span");
      ending.className = "extension-ending";
      ending.textContent = "ください。";
      message.append(after.slice(0, -ending.textContent.length), ending);
    } else message.append(after ?? "");
    translated.set(node, { extensions });
    node.dataset.state = "fileExtension";
    node.replaceChildren(message);
  }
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
  const heading = element("editor-title");
  const serverName =
    document.querySelector<HTMLMetaElement>('meta[name="server-name"]')
      ?.content ??
    document.title.split(" | ").at(-1) ??
    "";
  const suffix =
    serverName ===
    document.querySelector<HTMLMetaElement>('meta[name="standard-name"]')
      ?.content
      ? serverName
      : "\u2068" + serverName + "\u2069";
  const regionalWebFonts = JSON.parse(
    document.querySelector<HTMLMetaElement>('meta[name="regional-web-fonts"]')
      ?.content ?? "{}",
  ) as Partial<Record<string, string>>;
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
    document.title = `${heading.textContent} | ${suffix}`;
    for (const node of document.querySelectorAll<HTMLElement>(
      "[data-editor-message]",
    )) {
      const key = node.dataset.editorMessage as EditorMessage;
      if (!translated.has(node)) setText(node, key);
    }
    for (const [node, value] of translated) {
      if ("extensions" in value) showExtensions(node, value.extensions);
      else node.textContent = text(value.key, value.args);
    }
    for (const node of document.querySelectorAll<HTMLElement>(
      "[data-editor-aria]",
    ))
      node.setAttribute(
        "aria-label",
        text(node.dataset.editorAria as EditorMessage),
      );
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
  const projectUrl = `/app/api/v1/projects/${encodeURIComponent(projectId ?? "")}`;
  const base = projectUrl + "/draft";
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
  const fileMenu = element("editor-file-menu", HTMLDetailsElement);
  const notice = element("editor-message");
  const banner = element("editor-banner");
  const tree = element("editor-tree");
  const markers = new Compartment();
  const fontButton = element("editor-fonts", HTMLButtonElement);
  const keep = element("editor-keep-dialog", HTMLDialogElement);
  const revisionName = element("editor-revision-name", HTMLInputElement);
  const revisionOutputs = element("editor-revision-outputs", HTMLSelectElement);
  const saveStatus = element("editor-save-status");
  const retrySave = element("editor-retry-save", HTMLButtonElement);
  const reviewConflict = element("editor-review-conflict", HTMLButtonElement);
  const saveCopy = element("editor-save-copy", HTMLButtonElement);
  const previewStatus = element("editor-preview-status");
  const previewVersion = element("editor-preview-version");
  const previewMode = element("editor-preview-mode", HTMLSelectElement);
  const previewNotice = element("editor-preview-notice");
  const previewError = element("editor-pdf-error");
  const retryPreview = element("editor-retry-preview", HTMLButtonElement);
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
      page: element("editor-page"),
      previous: element("editor-prev", HTMLButtonElement),
      next: element("editor-next", HTMLButtonElement),
      download: element("editor-pdf", HTMLAnchorElement),
      error: previewError,
    },
    text,
    (page) => {
      if (shownPreview) void showResult(shownPreview.result, undefined, page);
    },
  );
  const pageController = new AbortController();
  let blocked = false;
  let cached = false;
  const accessBlocked = () => blocked || pageController.signal.aborted;
  const cannotReplay = () => cached || accessBlocked();
  let renewal: Promise<boolean> | undefined;
  function refreshToken(recover: SessionRecovery) {
    const { signal } = pageController;
    return new Promise<boolean>((resolve) => {
      const done = (verified: boolean) => {
        signal.removeEventListener("abort", cancel);
        check.stop();
        resolve(verified);
      };
      const cancel = () => done(false);
      const check = recover(() => done(true), cancel, true);
      signal.addEventListener("abort", cancel, { once: true });
      check.refresh();
    }).finally(() => {
      renewal = undefined;
    });
  }
  async function request<T>(url: string, init?: RequestInit): Promise<T> {
    try {
      return (await api(url, init)) as T;
    } catch (error) {
      const failure = error as { code?: string; status?: number } | null;
      // A sign-in in another tab can rotate the token. Replay only a
      // rejected write, once, after verifying the original account.
      if (
        !init?.method ||
        failure?.status !== 403 ||
        failure.code !== "CSRF_TOKEN_REQUIRED" ||
        !resumeSession ||
        cannotReplay()
      )
        throw error;
      renewal ??= refreshToken(resumeSession);
      if (!(await renewal) || cannotReplay()) throw error;
      return api(url, init) as Promise<T>;
    }
  }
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

  function ask(
    title: string,
    action: EditorMessage,
    label?: EditorMessage,
    value = "",
    extensions?: readonly string[],
  ) {
    const dialog = element("editor-question", HTMLDialogElement);
    const form = element("editor-question-form", HTMLFormElement);
    const field = element("editor-input", HTMLInputElement);
    const error = element("editor-question-error");
    const clearError = () => {
      clear(error);
      error.hidden = true;
      field.removeAttribute("aria-invalid");
    };
    clearError();
    field.oninput = clearError;
    form.onsubmit = (event) => {
      if (!extensions) return;
      const name = field.value.split("/").at(-1)?.toLowerCase() ?? "";
      const duplicate =
        (label === "fileName" ||
          (label === "newName" && field.value !== value)) &&
        hasFile(current(), field.value);
      if (
        !duplicate &&
        extensions.some(
          (extension) =>
            name.length > extension.length && name.endsWith(extension),
        )
      )
        return;
      event.preventDefault();
      if (duplicate) setText(error, "existingFile");
      else showExtensions(error, extensions);
      error.dataset.icon = "failure";
      error.hidden = false;
      field.setAttribute("aria-invalid", "true");
      field.focus();
    };
    element("editor-question-title").textContent = title;
    if (label) setText(element("editor-question-label"), label);
    field.disabled = !label;
    element("editor-question-field").hidden = !label;
    field.value = value;
    const accept = element("editor-accept");
    accept.className =
      action === "deleteFile" || action === "replace"
        ? "danger solid"
        : "primary";
    setText(accept, action);
    dialog.returnValue = "";
    element("editor-dismiss").onclick = () => requestDialogClose(dialog);
    return new Promise<string | undefined>((resolve) => {
      dialog.addEventListener(
        "close",
        () =>
          resolve(
            dialog.returnValue === "ok"
              ? label
                ? field.value
                : "ok"
              : undefined,
          ),
        { once: true },
      );
      openDialog(dialog, {
        initial: label ? "#editor-input" : "#editor-dismiss",
      });
    });
  }
  const query = new URLSearchParams(location.search);
  const revisionId = query.get("revision");
  const targetPath = query.get("file")?.replace(/^\.\//, "");
  const rawLine = query.get("line") ?? "";
  const targetLine = /^[1-9]\d*$/.test(rawLine) ? Number(rawLine) : 0;
  const project = request<{
    displayName: string;
    revisions?: { id: string; createdAt: string }[];
  }>(projectUrl).catch(() => undefined);
  let draft = await request<Draft | null>(base);
  let keptDraft = false;
  if (!draft)
    draft = await write<Draft>(base, "POST", revisionId ? { revisionId } : {});
  else if (revisionId) {
    if (await ask(text("confirmReplace"), "replace"))
      draft = await write<Draft>(base + "/replace", "POST", {
        revisionId,
        version: draft.version,
      });
    else keptDraft = true;
  }
  if (revisionId || targetPath) historyReplaceEditorUrl();
  void project.then((info) => {
    if (!info?.displayName) return;
    heading.title = heading.textContent = info.displayName;
    document.title = info.displayName + " | " + suffix;
    if (!revisionName.value && !keep.open)
      revisionName.value = info.displayName;
  });
  const supported = await request<{ engines: RenderEngine[] }>(
    "/app/api/v1/environment",
  );
  for (const engine of new Set([draft.engine, ...supported.engines]))
    engines.add(new Option(formatEngine(engine), engine));
  const refreshDraftSettings = (value: Draft) => {
    if (
      !Array.from(engines.options).some(
        (option) => option.value === value.engine,
      )
    )
      engines.add(new Option(formatEngine(value.engine), value.engine));
    engines.value = value.engine;
    revisionOutputs.value = value.outputs?.includes("svg") ? "svg" : "pdf";
  };
  refreshDraftSettings(draft);
  engines.disabled = false;
  function selectFile(path: string) {
    files.value = path;
    element("editor-filename").textContent = path;
    for (const button of tree.querySelectorAll("button")) {
      if (button.value === path) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
  }
  function refreshFileList(value: Draft) {
    tree.replaceChildren();
    files.replaceChildren();
    let directory = "";
    for (const { path } of value.files) {
      const main = path === value.entrypoint;
      files.add(new Option(main ? text("mainFile", { path }) : path, path));
      const dir = path.slice(0, path.lastIndexOf("/") + 1);
      if (dir && directory !== dir) {
        const folder = document.createElement("div");
        folder.textContent = dir.slice(0, -1);
        tree.append(folder);
      }
      directory = dir;
      const button = document.createElement("button");
      button.className = dir ? "item nested" : "item";
      button.value = button.title = path;
      const name = document.createElement("span");
      name.textContent = path.slice(dir.length);
      button.append(name);
      if (main) {
        const tag = document.createElement("small");
        tag.textContent = text("main");
        button.append(tag);
      }
      button.onclick = () => {
        if (!changing && !files.disabled && selected !== path)
          void openFile(path);
      };
      tree.append(button);
    }
  }
  refreshFileList(draft);

  let selected = "",
    timer: number | undefined;
  let savedDocument: Text | undefined;
  let recoveredVersion: number | undefined;
  let unconfirmed: UnconfirmedChange[] = [];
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
  // Saving a revision can change the base fonts without changing the draft version.
  let fontGeneration = 0,
    submittedFonts = 0;
  let latest: Preview | undefined, watch: AbortController | undefined;
  let diagnosticsTicket: Preview | undefined;
  let shownVersion = 0;
  let shownPreview:
    { result: SuccessfulPreview; format: PreviewFormat } | undefined;
  let displayRequest: AbortController | undefined;
  let lastSuccess: SuccessfulPreview | undefined;
  let pdfTimedOut = false;
  let renderPending = false;
  let changing = false;
  let alive = true;
  const isAlive = () => alive;
  let refresh: ReturnType<typeof startRefresh> | undefined;
  let busy = false;
  const cannotEdit = () => composing || changing || blocked || conflicted;
  const activeJob = (id: string) => latest?.jobId === id && busy && !blocked;
  let cancelTimer: number | undefined;
  let diagnostics: StructuredErrors["errors"] = [];
  let diagnosticLog = "";
  let errorCount: number | undefined = 0;
  // While the reader is copying text, keep only the latest pane update.
  let pendingDiagnostics: (() => void) | undefined;
  function updateDiagnostics(update: () => void) {
    pendingDiagnostics = readingErrors() ? update : undefined;
    if (!pendingDiagnostics) update();
  }
  function resumeDiagnostics() {
    if (!pendingDiagnostics || readingErrors() || !isAlive()) return;
    const apply = pendingDiagnostics;
    pendingDiagnostics = undefined;
    apply();
  }
  document.addEventListener("selectionchange", resumeDiagnostics, {
    signal: pageController.signal,
  });
  element("editor-errors").addEventListener(
    "focusout",
    () => queueMicrotask(resumeDiagnostics),
    { signal: pageController.signal },
  );

  function updateCount(count: number | undefined) {
    errorCount = count;
    const label = element("editor-count");
    if (busy) {
      setText(errorTab, "checking");
      setText(label, "checkingErrors");
      errorTab.dataset.icon = "processing";
    } else {
      errorTab.textContent =
        text("errors") +
        (count === undefined ? "" : " " + numbers.format(count));
      if (!readingErrors())
        label.textContent =
          count === undefined ? text("errors") : text("errorCount", { count });
      if (count) errorTab.dataset.icon = "failure";
      else delete errorTab.dataset.icon;
    }
    translated.delete(errorTab);
    translated.delete(label);
  }
  function setBusy(value: boolean) {
    if (value === busy) return;
    busy = value;
    cancel.hidden = !value;
    cancel.disabled = true;
    clearTimeout(cancelTimer);
    if (value) {
      previewStatus.dataset.busy = "";
      build.setAttribute("aria-disabled", "true");
      setText(build, "running");
      cancelTimer = window.setTimeout(() => {
        cancel.disabled = blocked || renderPending;
      }, 1000);
    } else {
      delete previewStatus.dataset.busy;
      build.removeAttribute("aria-disabled");
      setText(build, "compile");
    }
    updateCount(errorCount);
    showVersion();
  }
  function resetDiagnostics() {
    pendingDiagnostics = undefined;
    diagnosticsTicket = undefined;
    diagnostics = [];
    diagnosticLog = "";
    errorList.replaceChildren();
    errorDetail.hidden = true;
    updateCount(undefined);
    markErrors();
  }
  function clear(node: HTMLElement) {
    translated.delete(node);
    node.textContent = "";
    delete node.dataset.state;
    delete node.dataset.icon;
  }
  // Other actions also write to this line. Remember what a file action wrote,
  // so that the next one removes only that.
  let fileNotice: unknown;
  const noticeContent = () => translated.get(notice) ?? notice.textContent;
  function showNotice(key: "revisionSaved" | "engineSaved" | "shifted") {
    delete notice.dataset.icon;
    setText(notice, key);
  }
  function clearFileNotice() {
    if (noticeContent() === fileNotice) clear(notice);
  }
  function reportFileError(error: unknown, readPath?: string) {
    const previous = noticeContent();
    showError(error, notice, readPath);
    // A draft conflict is shown in the banner instead.
    if (noticeContent() !== previous) fileNotice = noticeContent();
  }
  function saved() {
    setText(saveStatus, "saved");
    saveStatus.dataset.icon = "success";
    banner.hidden =
      retrySave.hidden =
      reviewConflict.hidden =
      saveCopy.hidden =
        true;
  }
  function saveFailure(error?: unknown) {
    banner.hidden = false;
    banner.className = conflicted ? "notice warn" : "notice bad";
    banner.dataset.icon = saveStatus.dataset.icon = conflicted
      ? "warning"
      : "failure";
    setText(saveStatus, conflicted ? "conflict" : "notSaved");
    setText(
      element("editor-failure"),
      conflicted ? "conflictReason" : "saveFailed",
    );
    const reason = element("editor-reason");
    if (conflicted) clear(reason);
    else showError(error, reason);
    if (conflicted) retrySave.hidden = true;
    reviewConflict.hidden = !conflicted;
    element("editor-retained").hidden = saveCopy.hidden = !changed();
  }
  function showJobStatus(target: HTMLElement, status: string) {
    if (jobLabels.has(status)) setText(target, status as CatalogMessage);
    else {
      translated.delete(target);
      delete target.dataset.state;
      target.textContent = status;
    }
  }

  function showBuildStatus(status: string, jobId: string) {
    const running = building.has(status);
    setBusy(running);
    showJobStatus(previewStatus, running ? "running" : status);
    previewStatus.dataset.icon = statusIcon(status);
    detail.href = errorDetail.href = `/app/jobs/${encodeURIComponent(jobId)}/`;
    detail.hidden = false;
    updateDiagnostics(() => {
      errorDetail.hidden = !buildFailures.has(status);
      if (running) setText(diagnosticsStatus, "waitForResult");
      else if (status === "succeeded") {
        clear(diagnosticsStatus);
        updateCount(0);
      } else {
        showJobStatus(diagnosticsStatus, status);
        updateCount(undefined);
      }
    });
    showVersion();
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
      const lastRead = connectionText.querySelector("time")?.dateTime;
      displayLanguage();
      if (lastRead) appendLastRead(lastRead);
      preview.updateLabel();
      updateEditorPhrases();
      refreshFileList(current());
      selectFile(selected);
      updateCount(errorCount);
      renderDiagnostics();
    })()
      .catch((error: unknown) => showError(error, notice))
      .finally(() => {
        language.value = locale;
        language.disabled = accessBlocked();
      });
  });

  function historyReplaceEditorUrl() {
    const url = new URL(location.href);
    for (const key of ["revision", "file", "line"])
      url.searchParams.delete(key);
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
      text: fileText(editor.state),
    });
  }

  function resetSaveRetries() {
    saveRetries = 0;
    retryDelay = undefined;
  }

  function showVersion() {
    const stale =
      fontGeneration !== submittedFonts ||
      changed() ||
      shownVersion !== current().version;
    if (shownVersion !== 0)
      setText(
        previewVersion,
        busy
          ? "waitingPdf"
          : previewStatus.dataset.state === "failed"
            ? "previousPdf"
            : stale
              ? "stalePdf"
              : "currentPdf",
        {
          version: shownVersion,
        },
      );
  }

  function showError(error: unknown, target: HTMLElement, readPath?: string) {
    const failure = error as { code?: string; status?: number } | null;
    const status = failure?.status;
    const renewed = failure?.code === "CSRF_TOKEN_REQUIRED";
    if (status === 401 || status === 403)
      connectionEvent({
        state: status === 401 || renewed ? "signed-out" : "forbidden",
        status,
        lastSuccess: refresh?.lastSuccess,
      });
    if (
      (error as { code?: string } | null)?.code === "DRAFT_VERSION_CONFLICT"
    ) {
      conflicted = true;
      saveFailure();
      return;
    }
    if (target === notice) notice.dataset.icon = "failure";
    if (failure?.code === "FONT_ENGINE") setText(target, "fontRequirement");
    else if (failure?.code === "FONT_LIMIT") setText(target, "fontLimit");
    else if (failure?.code === "FONT_CONFLICT") setText(target, "fontConflict");
    else if (
      failure?.code === "FONT_DISABLED" ||
      failure?.code === "FONT_NOT_FOUND"
    )
      setText(target, "fontUnavailable");
    else if (readPath && status !== 401 && status !== 403) {
      // Keep specific server and connection errors, but avoid a second generic retry prompt.
      const reason =
        error instanceof Error && !(error instanceof TypeError)
          ? error.message
          : connectionMessage();
      setText(target, "fileReadFailed", {
        path: readPath,
        reason: reason && reason !== genericFailure ? " " + reason : "",
      });
    } else if (error instanceof Error && !(error instanceof TypeError)) {
      translated.delete(target);
      delete target.dataset.state;
      target.textContent = error.message;
    } else {
      translated.delete(target);
      delete target.dataset.state;
      target.textContent = connectionMessage();
    }
  }

  async function save(): Promise<boolean> {
    if (cached || blocked || composing || conflicted) return false;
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
      retrySave.disabled = accessBlocked();
    }
  }

  async function trackChange(
    change: UnconfirmedChange,
    send: () => Promise<Draft>,
  ) {
    try {
      const next = await send();
      unconfirmed = [];
      return next;
    } catch (error) {
      if (
        replyLost(error) &&
        !unconfirmed.some(
          ({ saved }) =>
            saved?.document && saved.document === change.saved?.document,
        )
      )
        unconfirmed.push(change);
      throw error;
    }
  }

  async function findOwnChange(path: string) {
    const latest = await request<Draft | null>(base);
    if (!latest || latest.version <= current().version) return { latest };
    const file = draftFile(latest, path);
    if (file && unconfirmed.some(({ saved }) => saved)) {
      const content = await readDraftFile(path, latest.version);
      const change = unconfirmed.find(
        ({ saved }) => saved?.content() === content,
      );
      if (change) return { latest, change };
    }
    const known = draftFile(current(), path);
    // Unsaved edits need a review if the open file changed as well.
    for (const change of unconfirmed) {
      if (
        (await change.applied?.(latest)) &&
        (!changed() || sameSource(file, known))
      )
        return { latest, change };
    }
    return { latest };
  }

  /** Adopt the newer draft if it holds a change whose reply was lost. */
  async function acceptOwnChange() {
    const { latest, change } = await findOwnChange(selected);
    if (latest?.version === current().version) return "unchanged";
    unconfirmed = [];
    if (!latest || !change) return "other";
    draft = latest;
    if (change.saved?.document) savedDocument = change.saved.document;
    refreshDraftSettings(latest);
    refreshFileList(latest);
    selectFile(selected);
    updateFileActions();
    return change;
  }

  async function saveCurrentFile(editor: EditorView): Promise<boolean> {
    const { state } = editor;
    const content = () => fileText(state);
    const version = current().version;
    saveStatus.dataset.icon = "processing";
    setText(saveStatus, "saving");
    try {
      const started = performance.now();
      draft = await trackChange(
        { saved: { document: state.doc, content } },
        () => writeTextFile(selected, version, content()),
      );
      measureEditor("save", started);
      savedDocument = state.doc;
      finishSave();
      return true;
    } catch (caught) {
      let error: unknown = caught;
      if (isVersionConflict(error) && unconfirmed.length) {
        try {
          if (typeof (await acceptOwnChange()) === "object") {
            if (changed()) return await saveCurrentFile(editor);
            finishSave();
            return true;
          }
        } catch (failure) {
          error = failure;
        }
      }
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
      saveFailure(error);
      return false;
    }
  }

  function finishSave() {
    resetSaveRetries();
    retrySave.hidden = true;
    if (changed()) {
      banner.hidden = saveCopy.hidden = true;
      saveStatus.dataset.icon = "waiting";
      setText(saveStatus, "unsaved");
      rememberUnsaved();
      schedule();
      return;
    }
    if (isAlive()) recoveryStorage.clear();
    saved();
    showVersion();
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
    if (composing || blocked || (files.disabled && selected)) {
      files.value = selected;
      return false;
    }
    const previous = selected;
    const previousEditor = editor;
    const previousDom = previousEditor?.contentDOM;
    files.value = path;
    files.disabled = true;
    clearFileNotice();
    if (previousDom) previousDom.contentEditable = "false";
    try {
      if (!(await save()) || changed()) return false;
      if (unconfirmed.length && (await acceptOwnChange()) === "other")
        throw draftConflict();
      if (!editable.test(path)) {
        previousEditor?.destroy();
        editor = undefined;
        selected = path;
        saved();
        setText(source, "attachment");
        return true;
      }
      let value = prefetchedText;
      if (value === undefined) {
        try {
          value = await readDraftFile(path, current().version);
        } catch (error) {
          if (recovery) throw error;
          reportFileError(error, path);
          return false;
        }
      }
      if (changed() || !isAlive() || accessBlocked()) return false;
      previousEditor?.destroy();
      selected = path;
      translated.delete(source);
      source.replaceChildren();
      editor = new EditorView({
        parent: source,
        state: EditorState.create({
          doc: value,
          extensions: [
            EditorView.cspNonce.of(nonce),
            phrases.of(EditorState.phrases.of(catalog.phrases)),
            EditorView.contentAttributes.of({ "aria-label": path }),
            keepLineEndings(value),
            lineNumbers(),
            markers.of([]),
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
                queueMicrotask(markErrors);
                schedule();
              },
            }),
            EditorView.updateListener.of((update) => {
              if (!update.docChanged) return;
              rememberUnsaved();
              resetSaveRetries();
              if (!busy) clear(previewStatus);
              if (!banner.hidden) {
                saveCopy.hidden = element("editor-retained").hidden = false;
              } else {
                saveStatus.dataset.icon = "waiting";
                setText(saveStatus, "unsaved");
              }
              if (diagnostics.length) setText(diagnosticsStatus, "staleErrors");
              if (diagnostics.length) queueMicrotask(markErrors);
              updateTemplate();
              showVersion();
              schedule();
            }),
          ],
        }),
      });
      savedDocument = editor.state.doc;
      saved();
      if (recovery) {
        if (recovery.text === value) {
          if (isAlive()) recoveryStorage.clear();
          return true;
        }
        if (recovery.version !== current().version) {
          recoveredVersion = recovery.version;
          conflicted = true;
        }
        editor.dispatch(replaceFileText(editor.state, recovery.text));
        if (conflicted) {
          saveFailure();
        }
      }
      return true;
    } catch (error) {
      if (recovery) throw error;
      reportFileError(error);
      return false;
    } finally {
      if (previousDom?.isConnected) previousDom.contentEditable = "true";
      selectFile(selected || previous);
      markErrors();
      search.disabled = !editor;
      files.disabled = false;
      actions.hidden = !editor;
      updateTemplate();
      updateFileActions();
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (cached || !isAlive() || cannotEdit()) return;
    const lastInput = performance.now();
    timer = window.setTimeout(() => {
      retryDelay = undefined;
      if (auto.checked && !renderPending && !busy) {
        measureEditor("input-idle", lastInput);
        void compile();
      } else void save();
    }, retryDelay ?? settleMs);
  }

  function appendLastRead(iso: string) {
    const time = document.createElement("time");
    time.className = "muted small";
    time.dateTime = iso;
    time.textContent = formatDate(time.dateTime, locale);
    const legend = document.createElement("span");
    legend.className = "tz small muted";
    legend.textContent = dateZone(locale);
    const updated = document.createElement("span");
    updated.className = "muted small";
    const [before, after] = text("lastRead").split("{date}");
    updated.append(before ?? "", time, after ?? "");
    connectionText.append(updated, legend);
  }
  const connectionText = element("editor-connection-label");
  const login = element("editor-login", HTMLAnchorElement);
  let connectionTimer: number | undefined;
  function updateFileActions() {
    renameFile.disabled = !selected;
    removeFile.disabled = !selected || selected === current().entrypoint;
    entrypoint.disabled =
      selected === current().entrypoint || !/\.tex$/i.test(selected);
  }
  function setAccess(enabled: boolean) {
    for (const button of [
      build,
      revision,
      fontButton,
      engines,
      language,
      newFile,
      renameFile,
      removeFile,
      entrypoint,
      upload,
      element("editor-attach", HTMLButtonElement),
      retrySave,
      reviewConflict,
    ])
      button.disabled = !enabled;
    cancel.disabled = !enabled || !busy;
    if (enabled) updateFileActions();
  }
  let sessionCheck: ReturnType<SessionRecovery> | undefined;
  function resume() {
    if (login.hidden || !isAlive()) return;
    blocked = false;
    login.hidden = true;
    setAccess(true);
    clear(connectionText);
    if (latest && busy) observe(latest);
    else watchDraft();
    if (changed()) schedule();
  }
  function connectionEvent(event: RefreshEvent) {
    if (event.state === "stale") return;
    clearTimeout(connectionTimer);
    if (event.state === "signed-out" || event.state === "forbidden") {
      clearTimeout(timer);
      refresh?.stop();
      blocked = true;
      setAccess(false);
      sessionCheck?.stop();
      login.hidden = event.state !== "signed-out";
      if (!login.hidden) {
        login.href = loginLink(event.status, "/app/");
        sessionCheck = resumeSession?.(resume);
      }
      setText(connectionText, login.hidden ? "forbidden" : "signedOut");
      return;
    }
    if (event.state === "conflict") {
      setText(connectionText, "conflictReason");
      return;
    }
    if (event.state === "offline") {
      setText(connectionText, "reconnect");
      if (event.lastSuccess) {
        appendLastRead(new Date(event.lastSuccess).toISOString());
      }
    } else if (event.state === "recovered") {
      setText(connectionText, "recovered");
      connectionTimer = window.setTimeout(() => clear(connectionText), 3000);
    } else clear(connectionText);
  }
  function watchDraft() {
    refresh?.stop();
    refresh = startRefresh({
      mode: "return",
      event: connectionEvent,
      sources: [
        {
          url: base,
          change(value) {
            const remote = value as Draft | null;
            if (!remote || remote.version <= current().version || conflicted)
              return;
            if (saving || changing || files.disabled) return false;
            if (unconfirmed.length) {
              void (changed() ? save() : mutate(async () => {}));
              return false;
            }
            conflicted = true;
            saveFailure();
          },
        },
      ],
    });
  }
  function readingErrors() {
    const pane = element("editor-errors");
    const selection = document.getSelection();
    return (
      pane.contains(document.activeElement) ||
      (selection &&
        !selection.isCollapsed &&
        selection.containsNode(pane, true))
    );
  }
  function observe(ticket: Preview) {
    refresh?.stop();
    watch?.abort();
    watch = new AbortController();
    const signal = watch.signal;
    const interval = createStatusInterval();
    let observed: Job | undefined;
    function finish(job: Job) {
      refresh?.stop();
      if (connectionText.dataset.state === "reconnect")
        connectionEvent({
          state: "recovered",
          status: 200,
          lastSuccess: Date.now(),
        });
      else clear(connectionText);
      showBuildStatus(job.status, ticket.jobId);
      if (
        job.status === "succeeded" &&
        ticket.version >=
          Math.max(shownVersion, lastSuccess?.ticket.version ?? 0)
      ) {
        lastSuccess = { ticket, pageCount: job.pdfPageCount ?? 1 };
        void showResult(lastSuccess, signal);
      } else {
        if (job.status === "failed") void showDiagnostics(ticket);
        void reconcileSuccessfulPreview(signal);
      }
      watchDraft();
      if (
        auto.checked &&
        (fontGeneration !== submittedFonts ||
          changed() ||
          ticket.version !== current().version)
      )
        schedule();
    }
    refresh = startRefresh({
      mode: "progress",
      minimumDelay: () => interval(observed, 0),
      event(event) {
        if (event.status === 404 || event.status === 410)
          finish({ id: ticket.jobId, status: "expired", errorCode: null });
        else connectionEvent(event);
      },
      sources: [
        {
          url: scope + "/" + encodeURIComponent(ticket.jobId),
          change(value) {
            const job = value as Job;
            if (typeof job.status !== "string")
              throw new Error("Missing job status");
            if (!building.has(job.status)) {
              finish(job);
              return;
            }
            observed = job;
            const key = isHostResourceWait(job)
              ? "resources"
              : job.status === "running"
                ? "waitForResult"
                : (job.status as CatalogMessage);
            if (!patchReadout(diagnosticsStatus, text(key))) return false;
            setText(diagnosticsStatus, key);
          },
        },
      ],
    });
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
      (shownPreview?.result.ticket.jobId !== lastSuccess.ticket.jobId ||
        shownPreview.format !== previewMode.value)
    );
  }

  function showPendingPreview() {
    if (pdfTimedOut) previewMode.value = "pdf";
    if (lastSuccess && successPending()) void showResult(lastSuccess);
  }

  async function reconcileSuccessfulPreview(signal: AbortSignal) {
    try {
      const { successful } = await request<PreviewActivity>(`${base}/preview`, {
        headers: {
          "X-Background-Refresh": "1",
          "X-Requested-With": "XMLHttpRequest",
        },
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
      // A background refresh must not interrupt editing.
    }
  }

  function markErrors() {
    if (!editor || composing) return;
    const valid =
      diagnosticsTicket?.version === current().version && !changed();
    editor.dispatch({
      effects: markers.reconfigure(
        valid ? errorLines(editor.state.doc, selected, diagnostics) : [],
      ),
    });
  }
  function renderDiagnostics() {
    if (!diagnosticsTicket) return;
    const ticket = diagnosticsTicket;
    const rows = diagnostics.map(({ file, line, message, logLine }) => {
      const path = file.replace(/^\.\//, "");
      const row = document.createElement("li");
      row.className = "issue err";
      const title = document.createElement("h3");
      title.dataset.icon = "failure";
      const known = explanations.get(texErrorKey(message));
      title.textContent = known ? text(known[0]) : message;
      const body = document.createElement("div");
      row.append(title, body);
      if (line && line > 0 && Number.isSafeInteger(line)) {
        const where = document.createElement("p");
        where.className = "where";
        const location = text("location", { path, line });
        if (
          editable.test(path) &&
          current().files.some((file) => file.path === path)
        ) {
          const jump = document.createElement("button");
          jump.className = "jump";
          jump.textContent = location;
          jump.onclick = () => void jumpToError(ticket, path, line);
          where.append(jump);
        } else where.textContent = location;
        body.append(where);
      }
      const context =
        logLine && diagnosticLog ? texErrorHtml(diagnosticLog, logLine) : "";
      if (context) {
        body.insertAdjacentHTML("beforeend", context);
        const hint = document.createElement("p");
        hint.className = "small muted";
        hint.textContent = text("stopped");
        body.append(hint);
      }
      if (known) {
        const help = document.createElement("p");
        help.className = "help";
        help.textContent = text(known[1]);
        const original = document.createElement("p");
        original.className = "orig";
        const code = document.createElement("code");
        code.textContent = message;
        original.append(text("original") + " ", code);
        body.append(help, original);
      }
      return row;
    });
    errorList.replaceChildren(...rows);
  }
  async function showDiagnostics(ticket: Preview, initial = false) {
    diagnosticsTicket = ticket;
    if (!readingErrors()) setText(diagnosticsStatus, "loadingErrors");
    const signal = AbortSignal.any([
      pageController.signal,
      AbortSignal.timeout(10000),
    ]);
    const root = scope + "/" + encodeURIComponent(ticket.jobId) + "/artifacts/";
    const headers = {
      "X-Background-Refresh": "1",
      "X-Requested-With": "XMLHttpRequest",
    };
    try {
      const { errors } = await request<StructuredErrors>(root + "errors.json", {
        signal,
        headers,
      });
      const log = errors.some((e) => e.logLine)
        ? await fetch(root + "compile.log", {
            signal,
            headers,
            redirect: "error",
            cache: "no-store",
          })
            .then((r) => (r.ok ? r.text() : ""))
            .catch(() => "")
        : "";
      if (diagnosticsTicket !== ticket || !isAlive()) return;
      diagnostics = errors.slice(0, 200).map((item) => ({
        ...item,
        message: publicRenderMessage(item.message, null) ?? "",
      }));
      diagnosticLog = log;
      markErrors();
      updateDiagnostics(() => {
        errorDetail.hidden = false;
        renderDiagnostics();
        updateCount(errors.length || undefined);
        if (!errors.length) setText(diagnosticsStatus, "checkLog");
        else if (ticket.version !== current().version || changed())
          setText(diagnosticsStatus, "staleErrors");
        else clear(diagnosticsStatus);
      });
      const first = errors[0];
      if (
        initial &&
        untouched &&
        first?.line &&
        !document.querySelector("dialog[open],details[open]") &&
        document.getSelection()?.isCollapsed
      ) {
        await jumpToError(
          ticket,
          first.file.replace(/^\.\//, ""),
          first.line,
          false,
        );
      }
    } catch {
      if (diagnosticsTicket === ticket && isAlive())
        updateDiagnostics(() => {
          errorDetail.hidden = false;
          updateCount(undefined);
          setText(diagnosticsStatus, "checkLog");
        });
    }
  }
  async function jumpToError(
    ticket: { version: number },
    path: string,
    line: number,
    focus = true,
  ) {
    if (
      composing ||
      changing ||
      files.disabled ||
      !Number.isSafeInteger(line) ||
      line < 1 ||
      !editable.test(path) ||
      !current().files.some((file) => file.path === path)
    )
      return;
    if (ticket.version !== current().version || changed()) {
      setText(diagnosticsStatus, "staleErrors");
      return;
    }
    if (selected !== path && !(await openFile(path))) return;
    const file = editor;
    if (
      !file ||
      line > file.state.doc.lines ||
      changed() ||
      cannotEdit() ||
      selected !== path
    )
      return;
    const position = file.state.doc.line(line).from;
    showPanel("source");
    file.dispatch({
      selection: { anchor: position },
      effects: EditorView.scrollIntoView(position, { y: "center" }),
    });
    if (focus) file.focus();
  }

  // Without a caller's signal, a PDF that takes too long gives way to PNG.
  async function showResult(
    result: SuccessfulPreview,
    callerSignal?: AbortSignal,
    page?: number,
  ) {
    if (callerSignal?.aborted || !isAlive()) return;
    displayRequest?.abort();
    if (smallViewport.matches && layout.dataset.panel !== "preview") return;
    displayRequest = new AbortController();
    const signal = AbortSignal.any([
      ...(callerSignal ? [callerSignal] : []),
      pageController.signal,
      displayRequest.signal,
    ]);
    pdfTimedOut = false;
    const isCurrent = () => !signal.aborted;
    const job = `${scope}/${result.ticket.jobId}`;
    const pdf = job + "/artifacts/result.pdf";
    const png = {
      pdf,
      pageCount: result.pageCount,
      path: (page: number) => `${job}/previews/page-${page}.png`,
      failed(requestedPage: number) {
        shownPreview = undefined;
        shownVersion = 0;
        previewVersion.hidden = previewNotice.hidden = true;
        setText(previewError, "pngUnavailable");
        previewError.hidden = retryPreview.hidden = false;
        retryPreview.onclick = () => {
          previewError.hidden = retryPreview.hidden = true;
          canvas.parentElement?.focus();
          if (lastSuccess && lastSuccess.ticket.jobId !== result.ticket.jobId) {
            void showResult(lastSuccess);
            return;
          }
          void showResult(
            result,
            undefined,
            previewMode.value === "png" ? requestedPage : page,
          );
        };
      },
    };
    let format: PreviewFormat = previewMode.value === "png" ? "png" : "pdf";
    let started = performance.now();
    const deadline = callerSignal
      ? undefined
      : AbortSignal.timeout(previewLoadTimeoutMs);
    const loading = deadline ? AbortSignal.any([signal, deadline]) : signal;
    // A page number is supplied when navigation in the displayed PDF failed.
    // A stalled script import ignores the signal, so stop waiting for it here.
    const fallback =
      format === "pdf" &&
      (page !== undefined ||
        !(await Promise.race([preview.show(pdf, loading), aborted(loading)])));
    if (!isCurrent()) return;
    const timedOut = page === undefined && deadline?.aborted === true;
    let retired = false;
    if (fallback && !timedOut) {
      retired = await preview.assetsMissing(
        AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      );
      if (!isCurrent()) return;
    }
    if (fallback) {
      format = "png";
      started = performance.now();
    }
    if (format === "png" && !(await preview.showPng(png, signal, page))) return;
    if (isCurrent()) {
      if (fallback) {
        // Keep the user's saved format for the next visit.
        previewMode.value = "png";
        // Opening the preview panel again gives the PDF another chance.
        pdfTimedOut = timedOut;
        setText(previewNotice, retired ? "previewReload" : "previewFallback");
        previewNotice.hidden = false;
      } else if (format === "pdf") previewNotice.hidden = true;
      measureEditor(`${format}-load-and-paint`, started);
      shownVersion = result.ticket.version;
      shownPreview = { result, format };
      previewVersion.hidden = false;
      retryPreview.hidden = true;
      retryPreview.onclick = null;
      showVersion();
    }
  }

  async function compile(force = false) {
    if (busy || blocked || renderPending || composing || changing || !isAlive())
      return;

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
      if (
        !force &&
        fontGeneration === submittedFonts &&
        latest?.version === current().version
      )
        return;
      if (!force && readingErrors()) {
        schedule();
        return;
      }
      if (cannotEdit() || changed()) return;
      submittedVersion = current().version;
      setBusy(true);
      resetDiagnostics();
      showJobStatus(previewStatus, "running");
      previewStatus.dataset.icon = "processing";
      setText(diagnosticsStatus, "waitForResult");
      const started = performance.now();
      const generation = fontGeneration;
      const ticket = await write<Preview>(`${base}/preview`, "POST", {
        version: submittedVersion,
      });
      measureEditor("queue", started);
      submittedFonts = generation;
      latest = ticket;
      if (!isAlive()) return;
      showBuildStatus("queued", ticket.jobId);
      if (performance.now() - started >= 1000) cancel.disabled = blocked;
      observe(ticket);
    } catch (error) {
      setBusy(false);
      if (isVersionConflict(error) && unconfirmed.length) {
        clear(previewStatus);
        clear(diagnosticsStatus);
        void mutate(async () => {}).then(() => {
          if (!unconfirmed.length && !conflicted) void compile(force);
        });
        return;
      }
      setText(diagnosticsStatus, "checkLog");
      showError(error, previewStatus);
      previewStatus.dataset.icon = "failure";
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
  const picker = element("editor-revision-fonts", HTMLDetailsElement);
  let fonts: ReturnType<typeof fontChoice> | undefined;
  keep.addEventListener("close", () => {
    if (keep.open) return;
    picker.open = false;
    fonts?.dispose();
    fonts = undefined;
  });
  function chooseFonts(expanded: boolean) {
    fonts?.dispose();
    picker.open = false;
    element("editor-fonts-summary").textContent = text("extraFonts");
    fonts = fontChoice(picker, engines, api, text, async () => {
      const value = await request<{
        fontIds: string[];
        fontEngines?: Record<string, string[]>;
      }>(base + "?includeFonts=true");
      if (!Array.isArray(value.fontIds)) throw new Error(text("fontLoadError"));
      return value;
    });
    picker.open = expanded;
  }
  fontButton.onclick = () => {
    chooseFonts(true);
    openDialog(keep, {
      trigger: fontButton,
      initial: "#editor-revision-fonts summary",
    });
  };
  for (const trigger of section.querySelectorAll<HTMLButtonElement>(
    "[data-editor-dialog]",
  )) {
    const id = trigger.dataset.editorDialog;
    if (!id) continue;
    const dialog = element(id, HTMLDialogElement);
    trigger.addEventListener("click", () => {
      if (dialog === keep) chooseFonts(false);
      openDialog(dialog, {
        trigger,
        immediate: dialog.id === "editor-settings-dialog",
      });
    });
  }
  search.addEventListener("click", () => {
    if (!editor) return;
    fileMenu.open = false;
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
    if (panel) showPanel(panel);
  });
  section.addEventListener("mousedown", (event) => {
    if (
      event.target instanceof Element &&
      event.target.closest("[data-insert]")
    )
      event.preventDefault();
  });
  section.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.forward) element(button.dataset.forward).click();
    if (button.classList.contains("item")) {
      const menu = button.closest("details");
      if (menu) menu.open = false;
    }
    const value = button.dataset.insert;
    if (!value || !editor || composing || changing || files.disabled) return;
    const { from, to } = editor.state.selection.main;
    if (value.length === 2) {
      editor.dispatch({
        changes: [
          { from, insert: value.charAt(0) },
          { from: to, insert: value.charAt(1) },
        ],
        selection: { anchor: from + 1, head: to + 1 },
      });
    } else editor.dispatch(editor.state.replaceSelection(value));
    editor.focus();
  });
  element("editor-attach").onclick = () => upload.click();
  template.addEventListener("change", () => {
    const file = editor;
    const choice = template.value;
    template.value = "";
    if (
      !file ||
      composing ||
      changing ||
      files.disabled ||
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
  function draftConflict() {
    return Object.assign(new Error(text("conflictReason")), {
      code: "DRAFT_VERSION_CONFLICT",
    });
  }
  async function settleOwnChange(): Promise<boolean> {
    if (!unconfirmed.length) return false;
    const change = await acceptOwnChange();
    if (change === "unchanged") return false;
    if (change === "other") throw draftConflict();
    const path = change.open ?? selected;
    await reloadChangedFile(
      hasFile(current(), path) ? path : current().entrypoint,
    );
    return true;
  }
  async function runChange(callback: (before: Draft) => Promise<void>) {
    const before = current();
    await settleOwnChange();
    try {
      await callback(before);
    } catch (error) {
      if (
        !unconfirmed.length ||
        !(replyLost(error) || isVersionConflict(error))
      )
        throw error;
      const settled = await settleOwnChange().catch((failure: unknown) => {
        throw isVersionConflict(failure) ? failure : error;
      });
      // Settlement already opened the committed file. Replaying the callback
      // could replace a file using a version the user never reviewed.
      if (!settled) throw error;
    }
  }
  const mutate = async (
    callback: (before: Draft) => Promise<void>,
    report = (error: unknown) => showError(error, notice),
  ) => {
    if (cannotEdit() || files.disabled) return;
    changing = true;
    clearTimeout(timer);
    // Freeze the document while the selected file or its build settings change.
    const previous = editor;
    const dom = previous?.contentDOM;
    if (dom) dom.contentEditable = "false";
    try {
      if (await save()) await runChange(callback);
    } catch (error) {
      conflicted =
        (error as { code?: string }).code === "DRAFT_VERSION_CONFLICT";
      report(error);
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
  function describeRecovery(status: HTMLElement, key: EditorMessage) {
    const failed =
      key === "restoreUnsavedFailed" ||
      key === "conflictFileMissing" ||
      key === "conflictChangedAgain";
    status.classList.toggle("notice", failed);
    if (failed) status.dataset.icon = "failure";
    else delete status.dataset.icon;
    setText(status, key);
  }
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
      unsaved: editor && changed() ? fileText(editor.state) : undefined,
    }),
    readDraft: (signal) => request<Draft | null>(base, { signal }),
    readText: readDraftFile,
    writeText: async (path, version, content) => {
      const latest = await trackChange(
        { saved: { content: () => content } },
        () => writeTextFile(path, version, content),
      ).catch(async (error: unknown) => {
        if (!isVersionConflict(error) || !unconfirmed.length) throw error;
        const own = await findOwnChange(path);
        if (!own.latest || own.change?.saved?.content() !== content)
          throw error;
        return own.latest;
      });
      if (isAlive()) recoveryStorage.clear();
      return latest;
    },
    resolve: async (latest, path, prefetchedText) => {
      draft = latest;
      conflicted = false;
      recoveredVersion = undefined;
      unconfirmed = [];
      refreshDraftSettings(latest);
      const opened = await reloadChangedFile(path, prefetchedText);
      if (opened && prefetchedText !== undefined && isAlive())
        recoveryStorage.clear();
      reviewConflict.hidden = saveCopy.hidden = retrySave.hidden = true;
      resetSaveRetries();
      showVersion();
      refresh?.refresh();
      schedule();
    },
    describe: describeRecovery,
    showError(error, status) {
      showError(error, status);
      if (!isVersionConflict(error)) {
        status.classList.add("notice");
        status.dataset.icon = "failure";
      }
    },
  });
  // Draft files can be read as UTF-8 only. Compare without replacing invalid
  // bytes, stripping a BOM or normalizing line endings.
  async function matchesFile(
    latest: Draft,
    path: string,
    content: Blob | string,
  ) {
    if (!hasFile(latest, path)) return false;
    try {
      const expected =
        typeof content === "string"
          ? content
          : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
              await content.arrayBuffer(),
            );
      return (await readDraftFile(path, latest.version)) === expected;
    } catch {
      return false;
    }
  }
  const patchFiles = async (
    data: { files: unknown[]; entrypoint?: string; engine?: string },
    path: string,
    applied: (latest: Draft) => boolean,
  ) => {
    if (applied(current())) return;
    draft = await trackChange({ applied, open: path }, () =>
      write<Draft>(base, "PATCH", { version: current().version, ...data }),
    );
    await reloadChangedFile(path);
  };
  newFile.addEventListener("click", () => void newFileAction());
  async function newFileAction() {
    clearFileNotice();
    const path = await ask(
      text("addFile"),
      "add",
      "fileName",
      "",
      editableExtensions,
    );
    if (!path) return;
    fileMenu.open = false;
    void mutate(async () => {
      if (hasFile(current(), path)) {
        if (await matchesFile(current(), path, "")) return;
        throw draftConflict();
      }
      draft = await trackChange(
        { applied: (latest) => matchesFile(latest, path, ""), open: path },
        () =>
          write<Draft>(`${base}/file`, "PUT", {
            version: current().version,
            path,
            text: "",
          }),
      );
      await reloadChangedFile(path);
    }, reportFileError);
  }
  upload.addEventListener("change", () => void uploadAction());
  async function uploadAction() {
    const file = upload.files?.item(0);
    upload.value = "";
    if (!file) return;
    clearFileNotice();
    const path = await ask(
      text("attachFile"),
      "add",
      "attachmentPath",
      file.name,
      SOURCE_FILE_EXTENSIONS,
    );
    if (!path) return;
    const previous = draftFile(current(), path);
    const replacingOpenFile = path === selected;
    if (previous && !(await ask(text("replaceFile", { path }), "replace")))
      return;
    fileMenu.open = false;
    void mutate(async (before) => {
      const content = file.slice(0, file.size, "application/octet-stream");
      // A save can advance the selected file before this action. Another
      // target must still match the replacement the user approved.
      const approved = replacingOpenFile ? draftFile(before, path) : previous;
      const target = draftFile(current(), path);
      const replaced = target !== approved && !sameSource(target, approved);
      if (before !== current() || replaced) {
        if (await matchesFile(current(), path, content)) return;
        if (replaced) throw draftConflict();
      }
      draft = await trackChange(
        { applied: (latest) => matchesFile(latest, path, content), open: path },
        () => uploadContent(path, current().version, content),
      );
      await reloadChangedFile(path);
    }, reportFileError);
  }
  renameFile.addEventListener("click", () => void renameFileAction());
  async function renameFileAction() {
    const from = draftFile(current(), selected);
    if (!from) return;
    clearFileNotice();
    const path = await ask(
      text("renameFile"),
      "renameFile",
      "newName",
      selected,
      from.path === current().entrypoint ? [".tex"] : SOURCE_FILE_EXTENSIONS,
    );
    if (!path || path === selected) return;
    fileMenu.open = false;
    void mutate(async (before) => {
      const latest = draftFile(current(), from.path);
      if (!latest) return;
      if (
        hasFile(current(), path) ||
        !sameSource(latest, draftFile(before, from.path))
      )
        throw draftConflict();
      const main = latest.path === current().entrypoint;
      await patchFiles(
        {
          ...(main ? { entrypoint: path } : {}),
          files: [
            { path: latest.path, remove: true },
            { path, sourceId: latest.sourceId, sourcePath: latest.sourcePath },
          ],
        },
        path,
        (draft) =>
          !hasFile(draft, from.path) &&
          (!main || draft.entrypoint === path) &&
          sameSource(draftFile(draft, path), latest),
      );
    }, reportFileError);
  }
  removeFile.addEventListener("click", () => void removeFileAction());
  async function removeFileAction() {
    const path = selected;
    clearFileNotice();
    if (
      path === current().entrypoint ||
      !(await ask(text("confirmDelete", { path }), "deleteFile"))
    )
      return;
    fileMenu.open = false;
    void mutate((before) => {
      const target = draftFile(current(), path);
      if (target && !sameSource(target, draftFile(before, path)))
        throw draftConflict();
      return patchFiles(
        { files: [{ path, remove: true }] },
        current().entrypoint,
        (latest) => !hasFile(latest, path),
      );
    }, reportFileError);
  }
  entrypoint.addEventListener("click", () => {
    const path = selected;
    fileMenu.open = false;
    clearFileNotice();
    void mutate(
      () =>
        patchFiles(
          { entrypoint: path, files: [] },
          path,
          (latest) => latest.entrypoint === path && hasFile(latest, path),
        ),
      reportFileError,
    );
  });
  element("editor-keep-cancel").onclick = () => requestDialogClose(keep);
  element("editor-keep-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void saveRevision();
  });
  let revisionRequest: { body: string; key: string } | undefined;
  async function saveRevision() {
    const displayName = revisionName.value;
    if (!displayName.trim()) return;
    const choice = fonts;
    if (choice && !(await choice.prepareSelection())) return;
    if (!keep.open || choice !== fonts) return;
    const selection = choice?.selection();
    if (selection === null) return;
    keep.close();
    void mutate(async () => {
      const body = JSON.stringify({
        ...selection,
        displayName: displayName.trim(),
        version: current().version,
        outputs: revisionOutputs.value === "svg" ? ["pdf", "svg"] : ["pdf"],
      });
      // Repeat an unanswered save as the same request to keep one revision.
      if (revisionRequest?.body !== body)
        revisionRequest = { body, key: crypto.randomUUID() };
      await request(`${base}/revisions`, {
        method: "POST",
        headers: { "Idempotency-Key": revisionRequest.key },
        body,
      });
      revisionRequest = undefined;
      if (selection && "fontIds" in selection) fontGeneration++;
      showNotice("revisionSaved");
    });
  }
  engines.addEventListener("change", () => {
    const engine = engines.value;
    engines.disabled = true;
    void mutate(async () => {
      if (current().engine !== engine)
        draft = await trackChange(
          { applied: (latest) => latest.engine === engine },
          () =>
            write<Draft>(base, "PATCH", {
              version: current().version,
              engine,
              files: [],
            }),
        );
    }).finally(() => {
      if (current().engine === engine && !conflicted) showNotice("engineSaved");
      engines.value = current().engine;
      engines.disabled = accessBlocked();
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
    pdfTimedOut = false;
    if (lastSuccess) void showResult(lastSuccess);
  });
  smallViewport.addEventListener(
    "change",
    () => {
      if (!smallViewport.matches) showPendingPreview();
    },
    { signal: pageController.signal },
  );
  zoom.addEventListener("change", () => {
    const scale = element("editor-scale");
    if (zoom.value) {
      translated.delete(scale);
      scale.textContent = zoom.value;
    } else setText(scale, "fitWidth");
    canvas.style.width = zoom.value;
    canvas.dataset.zoomed = String(zoom.value !== "");
  });
  build.addEventListener("click", () => void compile(true));
  const cancelPreview = async () => {
    if (!latest || !busy || blocked || cancel.disabled) return;
    cancel.disabled = true;
    const { jobId } = latest;
    try {
      await write(`${scope}/${jobId}/cancel`, "POST", {});
      if (activeJob(jobId)) refresh?.refresh();
    } catch (error) {
      if (!activeJob(jobId)) return;
      cancel.disabled = false;
      showError(error, notice);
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
    // A failed history check sends us to sign-in. Only skip the prompt if
    // the existing account-scoped recovery record holds this exact edit.
    if (cached && !composing && changed()) {
      const copy = recoveryStorage.read();
      if (
        editor &&
        copy?.path === selected &&
        copy.text === fileText(editor.state)
      )
        return;
    }
    if (changed() || composing) event.preventDefault();
  });
  addEventListener("renderer:session-restored", () => {
    cached = false;
    if (changed()) schedule();
  });
  addEventListener("pagehide", (event) => {
    if (event.persisted) {
      cached = true;
      clearTimeout(timer);
      if (changed()) rememberUnsaved();
      return;
    }
    alive = false;
    pageController.abort();
    sessionCheck?.stop();
    clearTimeout(timer);
    refresh?.stop();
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
    if (restore.hidden) describeRecovery(status, "conflictFileMissing");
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
      describeRecovery(status, "conflictFileMissing");
      return false;
    }

    const decision = new Promise<boolean>((resolve) => {
      restore.addEventListener("click", () => {
        restore.disabled = discard.disabled = true;
        describeRecovery(status, "loading");
        void restoreEdits()
          .catch(() => false)
          .then((opened) => {
            restore.disabled = discard.disabled = false;
            if (opened) {
              dialog.close();
              resolve(true);
            } else if (!restore.hidden)
              describeRecovery(status, "restoreUnsavedFailed");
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
  updateCount(0);
  let untouched = !recovery && !targetPath;
  const interacted = () => {
    untouched = false;
  };
  for (const type of [
    "pointerdown",
    "keydown",
    "input",
    "wheel",
    "touchstart",
    "focusin",
  ]) {
    section.addEventListener(type, interacted, {
      once: true,
      capture: true,
      passive: true,
    });
  }
  if (!recovery || !(await recoverOnLoad(recovery))) {
    const target =
      targetPath &&
      editable.test(targetPath) &&
      current().files.some((file) => file.path === targetPath)
        ? targetPath
        : undefined;
    await openFile(target ?? current().entrypoint);
    if (target && Number.isSafeInteger(targetLine) && targetLine > 0) {
      await jumpToError(current(), target, targetLine);
      if (keptDraft) {
        const revision = (await project)?.revisions?.find(
          (item) => item.id === revisionId,
        );
        const updated = current().updatedAt;
        if (
          !updated ||
          !revision ||
          Date.parse(updated) > Date.parse(revision.createdAt)
        )
          showNotice("shifted");
      }
    }
  }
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
        observe(latest);
      } else if (activity.latest.status === "failed")
        void showDiagnostics(latest, true);
      else if (buildFailures.has(activity.latest.status))
        showJobStatus(diagnosticsStatus, activity.latest.status);
    }
  } catch (error) {
    if (isAlive()) showError(error, previewStatus);
  }
  if (accessBlocked()) return;
  if (!refresh) watchDraft();
  element("editor-attach", HTMLButtonElement).disabled = false;
  newFile.disabled = false;
  upload.disabled = false;
  fontButton.disabled = revision.disabled = false;
  build.disabled = false;
  language.disabled = false;
  if (auto.checked) schedule();
}
