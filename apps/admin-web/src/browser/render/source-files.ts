import {
  commonSourceFolder,
  type SelectedSourceFile,
} from "@latex-renderer/shared/source-preflight";
export {
  addSourceFile,
  commonSourceFolder,
  packSourceFiles,
  type SelectedSourceFile,
} from "@latex-renderer/shared/source-preflight";

/** Lists what stays on the user's device, relative to the sent files. */
export function omittedFileList(
  heading: string,
  files: readonly SelectedSourceFile[],
  omitted: ReadonlySet<string>,
): HTMLDetailsElement {
  const prefix = `${commonSourceFolder(files) ?? ""}/`;
  return sourceFileList(
    heading,
    [...omitted]
      .map((path) =>
        path.startsWith(prefix) ? path.slice(prefix.length) : path,
      )
      .sort(),
  );
}

export function sourceFileList(
  heading: string,
  names: readonly string[],
): HTMLDetailsElement {
  const details = document.createElement("details"),
    summary = document.createElement("summary"),
    list = document.createElement("ul");
  summary.textContent = heading;
  list.className = "source-tree";
  for (const name of names) {
    const item = document.createElement("li"),
      code = document.createElement("code");
    code.textContent = name;
    item.append(code);
    list.append(item);
  }
  details.append(summary, list);
  return details;
}
