import type { ResourceLimits } from "@latex-renderer/shared/resource-limits";
import {
  missingFiles,
  type DocumentSource,
  type MissingFile,
} from "../render/missing-files.js";
import type { SelectedSourceFile } from "../render/source-files.js";
import { isSupportedSourceFile } from "../render/source-selection.js";
import { UploadDiagnostic, type UploadMessages } from "../upload-messages.js";
import { appMessage } from "./messages.js";

const visible = 5;

function additionPath(item: MissingFile, file: File) {
  const extension = file.name.slice(file.name.lastIndexOf("."));
  const path = item.extensions.length ? item.path + extension : item.path;
  if (!isSupportedSourceFile(path) || !isSupportedSourceFile(file.name)) return;
  if (
    item.extensions.length
      ? !item.extensions.includes(extension.toLowerCase())
      : !path.toLowerCase().endsWith(extension.toLowerCase())
  )
    return;
  return path;
}

export function missingFileNotice(
  limits: Readonly<ResourceLimits>,
  upload: UploadMessages,
  add: (
    original: Uint8Array,
    selected: SelectedSourceFile,
    isCurrent: () => boolean,
  ) => Promise<void>,
) {
  const output = document.querySelector<HTMLElement>("#app-missing-files");
  let generation = 0;
  const clear = () => {
    generation++;
    output?.replaceChildren();
  };
  const check = async (
    documents: readonly (DocumentSource & { original: string })[],
  ) => {
    clear();
    if (!output || !documents.length) return;
    const current = generation;
    const isCurrent = () => current === generation;
    const results = await missingFiles(documents, limits, isCurrent);
    if (!isCurrent() || !results.length) return;

    const notice = document.createElement("div");
    notice.className = "missing";
    const heading = document.createElement("h2"),
      list = document.createElement("ul"),
      rest = document.createElement("ul");
    heading.dataset.icon = "warning";
    const single = results.length === 1;
    heading.textContent = appMessage("missingCount", { count: results.length });
    notice.append(heading, list);
    const error = document.createElement("span");
    const buttons: HTMLButtonElement[] = [];
    const more = document.createElement("details"),
      summary = document.createElement("summary");
    summary.textContent = appMessage("moreMissingFiles", {
      count: results.length - visible,
    });
    more.append(summary, rest);
    for (const [index, item] of results.entries()) {
      const row = document.createElement("li"),
        name = document.createElement("code"),
        button = document.createElement("button");

      name.textContent = item.path;
      const location = appMessage(single ? "usedAt" : "missingFileLocation", {
        file: item.source,
        line: item.line,
      });
      const where = document.createElement("span");
      where.textContent = location;
      if (single)
        heading.textContent = appMessage("missingPath", { file: item.path });
      else row.append(name);
      row.append(where);
      if (item.existing) {
        const hint = document.createElement("small");
        hint.textContent = appMessage("otherPath", { file: item.existing });
        row.append(hint);
      }
      (index < visible ? list : rest).append(row);
      // The reference or the name must change first.
      if (item.existing || !item.canAdd) continue;
      button.type = "button";
      button.className = "btn";
      button.textContent = appMessage("addFile");
      button.setAttribute(
        "aria-label",
        `${button.textContent} ${item.path} (${location})`,
      );
      buttons.push(button);
      button.onclick = () => {
        const picker = document.createElement("input");
        picker.type = "file";
        picker.accept = item.extensions.length
          ? item.extensions.join(",")
          : item.path.slice(item.path.lastIndexOf("."));
        picker.onchange = async () => {
          const file = picker.files?.[0];
          if (!file || !isCurrent() || button.disabled) return;
          const path = additionPath(item, file);
          if (!path) {
            error.textContent = appMessage("fileTypeNotSupported", {
              name: file.name,
            });
            button.focus();
            return;
          }
          buttons.forEach((b) => (b.disabled = true));
          try {
            await add(item.archive, { path, file }, isCurrent);
          } catch (reason) {
            if (!isCurrent()) return;
            error.textContent =
              reason instanceof UploadDiagnostic
                ? upload.error(reason)
                : upload.text("zipPackFile");
            buttons.forEach((b) => (b.disabled = false));
            button.focus();
          }
        };
        picker.click();
      };
      if (results.length === 1) notice.append(button);
      else row.append(button);
    }
    if (results.length > visible) notice.append(more);
    const note = document.createElement("p");
    note.textContent = appMessage("continueAnyway");
    const action = results.length === 1 ? buttons[0] : undefined;
    if (action) action.before(note);
    else notice.append(note);
    if (documents.some((d) => d.original.toLowerCase().endsWith(".zip"))) {
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "btn quiet";
      reset.textContent = appMessage("chooseZip");
      reset.onclick = () => {
        const picker = document.querySelector<HTMLInputElement>("#app-files");
        if (picker) {
          picker.value = "";
          picker.click();
        }
      };
      notice.append(reset);
    }
    notice.append(error);
    output.append(notice);
  };
  return { clear, check };
}
