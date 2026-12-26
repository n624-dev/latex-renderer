import { openDialog } from "../browser/dialogs.js";
import type { EditorMessage } from "./messages.js";

interface DraftSnapshot {
  version: number;
  entrypoint: string;
  files: readonly { path: string }[];
}

export function installDraftRecovery<Draft extends DraftSnapshot>(options: {
  review: HTMLButtonElement;
  saveCopy: HTMLButtonElement;
  dialog: HTMLDialogElement;
  apply: HTMLButtonElement;
  reload: HTMLButtonElement;
  diff: HTMLElement;
  saveMissingCopy: HTMLButtonElement;
  openLatest: HTMLButtonElement;
  pathLabel: HTMLElement;
  status: HTMLElement;
  serverText: HTMLElement;
  localText: HTMLElement;
  buffer: () => { path: string; unsaved: string | undefined };
  readDraft: (signal: AbortSignal) => Promise<Draft | null>;
  readText: (
    path: string,
    version: number,
    signal: AbortSignal,
  ) => Promise<string>;
  writeText: (path: string, version: number, content: string) => Promise<Draft>;
  resolve: (
    draft: Draft,
    path: string,
    prefetchedText?: string,
  ) => Promise<void>;
  describe: (element: HTMLElement, key: EditorMessage) => void;
  showError: (error: unknown, element: HTMLElement) => void;
}): void {
  const {
    review,
    saveCopy,
    dialog,
    apply,
    reload,
    diff,
    saveMissingCopy,
    openLatest,
    status,
  } = options;
  let reading: AbortController | undefined;
  let reviewed: { path: string; version: number; content: string } | undefined;
  let resolving = false;

  for (const button of [saveCopy, saveMissingCopy])
    button.addEventListener("click", () => {
      const { path, unsaved } = options.buffer();
      if (unsaved === undefined || resolving) return;
      downloadDraftCopy(path, unsaved);
      if (button === saveMissingCopy) openLatest.disabled = false;
    });

  const startReview = () => {
    const { path, unsaved } = options.buffer();
    // Hiding a focused button drops focus out of the modal; restore it.
    const fromReload = reload.ownerDocument.activeElement === reload;
    options.pathLabel.textContent = path;
    options.serverText.textContent = options.localText.textContent = "";
    diff.hidden =
      apply.hidden =
      saveMissingCopy.hidden =
      openLatest.hidden =
        true;
    reload.hidden = true;
    apply.disabled = true;
    openLatest.disabled = true;
    reviewed = undefined;
    reading?.abort();
    const controller = new AbortController();
    reading = controller;
    const { signal } = controller;
    options.describe(status, "loading");
    void (async () => {
      const latest = await options.readDraft(signal);
      signal.throwIfAborted();
      if (!latest?.files.some((file) => file.path === path)) {
        options.describe(status, "conflictFileMissing");
        if (latest) {
          saveMissingCopy.hidden = unsaved === undefined;
          openLatest.hidden = false;
          // Without local edits there is nothing to save first.
          openLatest.disabled = unsaved !== undefined;
        }
        return;
      }
      if (unsaved === undefined) {
        dialog.close();
        await options.resolve(latest, path);
        return;
      }
      const server = await options.readText(path, latest.version, signal);
      signal.throwIfAborted();
      const [before, after] = changedLines(server, unsaved);
      options.serverText.textContent = before;
      options.localText.textContent = after;
      options.describe(status, "conflictReviewHint");
      reviewed = { path, version: latest.version, content: unsaved };
      diff.hidden = apply.hidden = false;
      apply.disabled = false;
      if (fromReload) apply.focus();
    })().catch((error: unknown) => {
      if (!signal.aborted) {
        options.showError(error, status);
        // A failed read can be repeated without closing the dialog.
        reload.hidden = false;
        if (fromReload) reload.focus();
      }
    });
  };

  review.addEventListener("click", () => {
    startReview();
    openDialog(dialog, { trigger: review });
  });
  reload.addEventListener("click", () => {
    if (!resolving && dialog.open) startReview();
  });

  dialog.addEventListener("close", () => {
    reading?.abort();
    reviewed = undefined;
    options.serverText.textContent = options.localText.textContent = "";
  });
  for (const name of ["cancel", "submit"])
    dialog.addEventListener(name, (event) => {
      if (resolving) event.preventDefault();
    });
  apply.addEventListener("click", () => {
    if (!reviewed || resolving) return;
    const { path, version, content } = reviewed;
    resolving = true;
    apply.disabled = true;
    void options
      .writeText(path, version, content)
      .then(async (draft) => {
        dialog.close();
        await options.resolve(draft, path);
      })
      .catch((error: unknown) => {
        if (isDraftVersionConflict(error)) {
          // The reviewed server version is stale. Ask for a fresh comparison
          // instead of offering to overwrite a version the user has not seen.
          reviewed = undefined;
          apply.hidden = true;
          reload.hidden = false;
          reload.focus();
          options.describe(status, "conflictChangedAgain");
          return;
        }
        // Other failures leave the reviewed comparison valid, so Apply can be
        // retried in place.
        if (reviewed) apply.disabled = false;
        options.showError(error, status);
      })
      .finally(() => {
        resolving = false;
      });
  });
  openLatest.addEventListener("click", () => {
    const signal = reading?.signal;
    if (!signal || signal.aborted || resolving || openLatest.disabled) return;
    resolving = true;
    saveMissingCopy.disabled = openLatest.disabled = true;
    options.describe(status, "loading");
    void (async () => {
      const latest = await options.readDraft(signal);
      signal.throwIfAborted();
      if (!latest) {
        options.describe(status, "conflictFileMissing");
        return;
      }
      // Keep the pending buffer until the replacement text is available.
      const content = await options.readText(
        latest.entrypoint,
        latest.version,
        signal,
      );
      signal.throwIfAborted();
      await options.resolve(latest, latest.entrypoint, content);
      dialog.close();
    })()
      .catch((error: unknown) => {
        if (!signal.aborted) options.showError(error, status);
      })
      .finally(() => {
        resolving = false;
        saveMissingCopy.disabled = openLatest.disabled = false;
      });
  });
}

function isDraftVersionConflict(error: unknown): boolean {
  return (
    (error as { code?: unknown } | null)?.code === "DRAFT_VERSION_CONFLICT"
  );
}

export function downloadDraftCopy(path: string, text: string): void {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/plain; charset=utf-8" }),
  );
  const download = document.createElement("a");
  download.href = url;
  download.download = path.split("/").at(-1) || "main.tex";
  download.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function changedLines(server: string, local: string): [string, string] {
  const before = server.split("\n");
  const after = local.split("\n");
  let first = 0;
  while (
    first < before.length &&
    first < after.length &&
    before[first] === after[first]
  )
    first++;
  let serverEnd = before.length;
  let localEnd = after.length;
  while (
    serverEnd > first &&
    localEnd > first &&
    before[serverEnd - 1] === after[localEnd - 1]
  ) {
    serverEnd--;
    localEnd--;
  }
  return [
    before.slice(Math.max(first - 1, 0), serverEnd + 1).join("\n"),
    after.slice(Math.max(first - 1, 0), localEnd + 1).join("\n"),
  ];
}
