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
  diff: HTMLElement;
  saveMissingCopy: HTMLButtonElement;
  openLatest: HTMLButtonElement;
  pathLabel: HTMLElement;
  status: HTMLElement;
  serverText: HTMLElement;
  localText: HTMLElement;
  buffer: () => { path: string; unsaved: string | undefined };
  readDraft: (signal: AbortSignal) => Promise<Draft | null>;
  readText: (path: string, version: number, signal: AbortSignal) => Promise<string>;
  writeText: (path: string, version: number, content: string) => Promise<Draft>;
  resolve: (draft: Draft, path: string, prefetchedText?: string) => Promise<void>;
  describe: (element: HTMLElement, key: EditorMessage) => void;
  showError: (error: unknown, element: HTMLElement) => void;
}): void {
  const {
    review,
    saveCopy,
    dialog,
    apply,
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

  review.addEventListener("click", () => {
    const { path, unsaved } = options.buffer();
    options.pathLabel.textContent = path;
    options.serverText.textContent = options.localText.textContent = "";
    diff.hidden = apply.hidden = saveMissingCopy.hidden = openLatest.hidden = true;
    apply.disabled = true;
    openLatest.disabled = true;
    const controller = new AbortController();
    reading = controller;
    const { signal } = controller;
    options.describe(status, "loading");
    dialog.showModal();
    void (async () => {
      const latest = await options.readDraft(signal);
      signal.throwIfAborted();
      if (!latest?.files.some((file) => file.path === path)) {
        options.describe(status, "conflictFileMissing");
        if (latest && unsaved !== undefined)
          saveMissingCopy.hidden = openLatest.hidden = false;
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
    })().catch((error: unknown) => {
      if (!signal.aborted) options.showError(error, status);
    });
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
    void options.writeText(path, version, content).then(async (draft) => {
      dialog.close();
      await options.resolve(draft, path);
    }).catch((error: unknown) => {
      reviewed = undefined;
      options.showError(error, status);
    }).finally(() => {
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
    })().catch((error: unknown) => {
      if (!signal.aborted) options.showError(error, status);
    }).finally(() => {
      resolving = false;
      saveMissingCopy.disabled = openLatest.disabled = false;
    });
  });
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
  while (first < before.length && first < after.length && before[first] === after[first])
    first++;
  let serverEnd = before.length;
  let localEnd = after.length;
  while (serverEnd > first && localEnd > first && before[serverEnd - 1] === after[localEnd - 1]) {
    serverEnd--;
    localEnd--;
  }
  return [
    before.slice(Math.max(first - 1, 0), serverEnd + 1).join("\n"),
    after.slice(Math.max(first - 1, 0), localEnd + 1).join("\n"),
  ];
}
