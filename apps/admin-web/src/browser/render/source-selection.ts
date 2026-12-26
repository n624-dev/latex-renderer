import {
  SOURCE_FILE_EXTENSIONS,
  type ResourceLimits,
} from "@latex-renderer/shared/resource-limits";
import type { SelectedSourceFile } from "./source-files.js";
import { UploadDiagnostic } from "../upload-messages.js";

export interface SourceSelection {
  files: SelectedSourceFile[];
  /** Files and folders which stay on the user's device. */
  omitted: ReadonlySet<string>;
}

export function isSupportedSourceFile(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return (
    dot > 0 && SOURCE_FILE_EXTENSIONS.includes(name.slice(dot).toLowerCase())
  );
}

const isHidden = (name: string) =>
  name.startsWith(".") || name === "node_modules";

/** A folder may contain other files. Leave them out and report them. */
class FolderSelection implements SourceSelection {
  readonly files: SelectedSourceFile[] = [];
  readonly omitted = new Set<string>();

  add(selected: SelectedSourceFile): void {
    const segments = selected.path.split("/");
    if (segments.length === 1) {
      this.files.push(selected);
      return;
    }
    const hidden = segments.findIndex(
      (segment, index) => index > 0 && isHidden(segment),
    );
    if (hidden > 0)
      this.omitted.add(
        segments.slice(0, hidden + 1).join("/") +
          (hidden < segments.length - 1 ? "/" : ""),
      );
    else if (isSupportedSourceFile(segments.at(-1) ?? ""))
      this.files.push(selected);
    else this.omitted.add(selected.path);
  }
}

export function pickedSourceFiles(
  files: Iterable<File> | null | undefined,
): SourceSelection {
  const selection = new FolderSelection();
  for (const file of files ?? [])
    selection.add({ path: file.webkitRelativePath || file.name, file });
  return selection;
}

// Unsupported files also take time to read. This leaves room for the build
// output next to a document, but not for a whole home folder.
const maxScannedEntries = 10_000;

/** Reads dropped files and folders. Stops when the selection has changed. */
export async function droppedSourceFiles(
  entries: readonly FileSystemEntry[],
  limits: Readonly<ResourceLimits>,
  isCurrent: () => boolean,
): Promise<SourceSelection | undefined> {
  const selection = new FolderSelection();
  const pending = entries.map((entry) => ({ entry, path: entry.name }));
  const scanLimit = Math.max(maxScannedEntries, limits.maxFileCount);
  let scanned = 0;
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { entry, path } = next;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => {
        (entry as FileSystemFileEntry).file(resolve, reject);
      });
      if (!isCurrent()) return;
      selection.add({ path, file });
      if (selection.files.length > limits.maxFileCount)
        throw UploadDiagnostic.create("fileCount", {
          limit: limits.maxFileCount,
        });
      continue;
    }
    if (path.includes("/") && isHidden(entry.name)) {
      selection.omitted.add(path + "/");
      continue;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // A reader returns the entries of a folder in several parts.
    for (;;) {
      const children = await new Promise<FileSystemEntry[]>(
        (resolve, reject) => {
          reader.readEntries(resolve, reject);
        },
      );
      if (!isCurrent()) return;
      if (children.length === 0) break;
      scanned += children.length;
      if (scanned > scanLimit)
        throw UploadDiagnostic.create("fileCount", { limit: scanLimit });
      for (const child of children)
        pending.push({ entry: child, path: `${path}/${child.name}` });
    }
  }
  return selection;
}
