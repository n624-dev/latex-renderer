import {
  SOURCE_FILE_EXTENSIONS,
  type ResourceLimits,
} from "./resource-limits.js";
import { sourcePathIssue } from "./source-path.js";
import { groupEnd, texTokens } from "./tex-tokens.js";
import {
  inspectSourceZip,
  readZipMember,
  type ZipMember,
} from "./zip-inspection.js";

export function isSupportedSourceFile(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return (
    dot > 0 && SOURCE_FILE_EXTENSIONS.includes(name.slice(dot).toLowerCase())
  );
}

export function additionPath(item: MissingFile, file: Pick<File, "name">) {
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

const images = [".pdf", ".png", ".jpg", ".jpeg"];
// Some engines also find these without an extension. Do not offer them.
const otherImages = [".eps", ".ps", ".mps", ".svg"];
// Names which TeX Live supplies besides classes, packages and styles.
const supplied =
  /^(?:example-(?:image|grid)[^/]*|(?:glyphtounicode(?:-cmr)?|pdfmsym|insbox|epsf|xy|xyall|pictex|random|lcircuit|tikz|pgf|pgfplots|null|testfont|story|sample2e|small2e|pstricks(?:-add)?|pst-[a-z0-9-]+|tikzlibrary[^/]*|pgflibrary[^/]*|pgfplotslibrary[^/]*)\.tex|(?:IEEE(?:abrv|full|example)|xampl|biblatex-examples)\.bib)$/i;
const searchPaths = ["\\graphicspath", "\\input@path"];
const commands = new Map([
  ["\\input", ".tex"],
  ["\\include", ".tex"],
  ["\\subfile", ".tex"],
  ["\\import", ".tex"],
  ["\\subimport", ".tex"],
  ["\\includegraphics", "image"],
  ["\\graphicspath", "paths"],
  ["\\bibliography", ".bib"],
  ["\\addbibresource", ".bib"],
  ["\\lstinputlisting", ""],
  ["\\verbatiminput", ""],
  ["\\includepdf", ".pdf"],
  ["\\usepackage", ".sty"],
  ["\\RequirePackage", ".sty"],
  ["\\documentclass", ".cls"],
  ["\\bibliographystyle", ".bst"],
]);

// Only inspect top-level uses. Groups can be macro definitions, examples,
// or the arguments of guards such as \IfFileExists.
function* references(source: string, generated: Set<string>) {
  const contents: { path: string; offset: number }[] = [];
  const tokens = texTokens(source, {
    maxTokens: 32_768,
    onFileContents(name, offset) {
      const path = resolvePath("", name.trim());
      if (path) contents.push({ path: texKey(path), offset });
    },
  });
  let conditional = 0;
  let i = 0;
  let written = 0;
  // Files declared in a conditional or a definition may not exist.
  const writeContents = (before: number, active = !conditional) => {
    let file = contents[written];
    while (file && file.offset < before) {
      if (active) generated.add(file.path);
      file = contents[++written];
    }
  };
  const peek = () => tokens[i]?.value;
  const group = (close: "}" | "]" = "}") => {
    const start = tokens[i];
    const end = groupEnd(tokens, i, close);
    const last = tokens[end];
    i = end + 1;
    return start && last ? source.slice(start.offset + 1, last.offset) : "";
  };
  while (i < tokens.length) {
    const token = tokens[i++];
    if (!token) break;
    writeContents(token.offset);
    const { value: command, line } = token;
    if (command === "{") {
      i--;
      // A guard or a definition can also change the graphics search path.
      const body = group();
      for (const path of searchPaths)
        if (body.includes(path))
          yield {
            command: path,
            kind: "unknownPaths",
            name: "",
            folder: "",
            line,
          };
      writeContents(tokens[i - 1]?.offset ?? source.length, false);
      continue;
    }
    if (
      command === "\\newif" ||
      command === "\\string" ||
      command === "\\noexpand"
    ) {
      i++;
      continue;
    }
    if (command.startsWith("\\if") && command !== "\\ifthenelse") {
      conditional++;
      if (command === "\\ifdefined") i++;
      if (command === "\\ifx") i += 2;
      continue;
    }
    if (command === "\\fi" && conditional) conditional--;
    if (conditional) {
      if (searchPaths.includes(command))
        yield { command, kind: "unknownPaths", name: "", folder: "", line };
      continue;
    }
    if (command === "\\input@path") {
      yield { command, kind: "unknownPaths", name: "", folder: "", line };
      continue;
    }
    if (command === "\\endinput") return;
    if (command === "\\end" && peek() === "{" && group() === "document") return;
    if (command === "\\includeonly") {
      const names =
        peek() === "{" ? group().replace(/%[^\n]*(?:\n|$)/g, "") : "\\";
      yield { command, kind: "includeonly", name: names, folder: "", line };
      continue;
    }
    const kind = commands.get(command);
    if (kind === undefined) continue;
    if (peek() === "*") i++;
    while (peek() === "[") group("]");
    const imported = command === "\\import" || command === "\\subimport";
    const folder = imported && peek() === "{" ? group() : "";
    let body = "";
    if (peek() === "{") body = group();
    else if (kind === "paths") {
      yield { command, kind: "unknownPaths", name: "", folder, line };
      continue;
    } else if (command === "\\input") {
      const first = tokens[i];
      if (!first) break;
      const filename = /[^\s%]+/y;
      filename.lastIndex = first.offset;
      body = filename.exec(source)?.[0] ?? "";
      while ((tokens[i]?.offset ?? source.length) < filename.lastIndex) i++;
    }
    if (imported && !literal(folder)) continue;
    if (kind === "paths") {
      yield { command, kind, name: body.trim(), folder, line };
      continue;
    }
    if (/[\\#%]/.test(body)) continue;
    const list = kind === ".sty" || command === "\\bibliography";
    for (const value of list ? body.split(",") : [body]) {
      const name = value.trim();
      if (literal(name) && !name.endsWith("/") && !name.endsWith("."))
        yield { command, kind, name, folder, line };
    }
  }
  writeContents(source.length);
}

function literal(name: string) {
  return (
    name.length <= 512 &&
    !name.startsWith("/") &&
    /^[\p{L}\p{M}\p{N} ._+()/-]+$/u.test(name)
  );
}

function resolvePath(base: string, name: string) {
  const parts: string[] = [];
  for (const part of (base ? base + "/" + name : name).split("/")) {
    if (part === "." || !part) continue;
    if (part === "..") {
      if (!parts.pop()) return;
    } else parts.push(part);
  }
  return parts.join("/");
}

function graphicsDirectories(body: string, base: string) {
  const paths: string[] = [];
  const fallback: string[] = [];
  const directory = /\s*\{([^{}]+)\}\s*/y;
  while (directory.lastIndex < body.length) {
    const value = directory.exec(body)?.[1];
    if (!value || !literal(value) || paths.length >= 16) return;
    const path = resolvePath(base, value);
    if (path === undefined) return;
    paths.push(path);
    const root = resolvePath("", value);
    if (base && root !== undefined) fallback.push(root);
  }
  return [...paths, ...fallback];
}

export interface MissingFile {
  path: string;
  source: string;
  line: number;
  extensions: readonly string[];
  archive: Uint8Array;
  /** Present where or under a spelling with which TeX does not find it. */
  existing?: string;
  /** False if the server rejects this name. */
  canAdd: boolean;
}

export interface DocumentSource {
  bytes: Uint8Array;
  entrypoint: string;
  label: string;
}

// Uploads compare whole paths this way. TeX is stricter: only ASCII case in
// the last component may differ (texmf_casefold_search).
const uploadKey = (path: string) => path.normalize("NFC").toLowerCase();
function texKey(path: string) {
  const start = path.lastIndexOf("/") + 1;
  return (
    path.slice(0, start) +
    path.slice(start).replace(/[A-Z]/g, (letter) => letter.toLowerCase())
  );
}

/** The server also checks these rules when it opens the ZIP. */
export function canAddSourcePath(path: string) {
  return (
    !path.includes("\\") &&
    !path.endsWith("/") &&
    sourcePathIssue(path) === undefined
  );
}

/** Upload keys of all files and folders, with their spelling in the ZIP. */
export function archiveSpellings({
  members,
  directories,
}: Pick<ReturnType<typeof inspectSourceZip>, "members" | "directories">) {
  const spellings = new Map<string, string>();
  for (const name of [
    ...directories,
    ...members.map((member) => member.name),
  ]) {
    for (
      let end = name.indexOf("/");
      end >= 0;
      end = name.indexOf("/", end + 1)
    )
      if (end + 1 < name.length)
        spellings.set(uploadKey(name.slice(0, end)), name.slice(0, end) + "/");
    spellings.set(uploadKey(name.replace(/\/$/, "")), name);
  }
  return spellings;
}

/** An archive path which prevents adding this one. */
export function pathConflict(
  spellings: ReadonlyMap<string, string>,
  path: string,
) {
  for (
    let end = path.indexOf("/");
    end >= 0;
    end = path.indexOf("/", end + 1)
  ) {
    const found = spellings.get(uploadKey(path.slice(0, end)));
    if (found !== undefined && found !== path.slice(0, end) + "/") return found;
  }
  return spellings.get(uploadKey(path));
}

function directory(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

async function yieldToPage(isCurrent: () => boolean) {
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (!isCurrent()) throw new Error();
}

async function scanDocument(
  main: DocumentSource,
  index: ReadonlyMap<string, ZipMember>,
  spellings: ReadonlyMap<string, string>,
  read: (member: ZipMember) => Promise<string>,
  missing: Map<string, MissingFile>,
  isCurrent: () => boolean,
) {
  const visited = new Set<string>();
  const generated = new Set<string>();
  let graphics: string[] | undefined = [];
  let includeOnly: ReadonlySet<string> | undefined;
  let uses = 0;
  let customInputPath = false;

  async function visit(path: string, base: string) {
    // Another folder or graphics path can resolve the same references differently.
    const context = JSON.stringify([path, base, graphics]);
    if (visited.has(context)) return;
    visited.add(context);
    const member = index.get(texKey(path));
    if (!member) throw new Error();
    const text = await read(member);
    for (const { command, kind, name, folder, line } of references(
      text,
      generated,
    )) {
      if (++uses > 1024) throw new RangeError();
      if (uses % 128 === 0) await yieldToPage(isCurrent);
      if (kind === "includeonly") {
        // An unreadable list matches nothing, so no include is reported.
        includeOnly = new Set(name.split(",").map((value) => value.trim()));
        continue;
      }
      if (command === "\\input@path") {
        customInputPath = true;
        continue;
      }
      if (command === "\\include" && includeOnly && !includeOnly.has(name))
        continue;
      if (kind === "paths" || kind === "unknownPaths") {
        graphics =
          kind === "paths" ? graphicsDirectories(name, base) : undefined;
        continue;
      }
      const image = kind === "image";
      if (image && !graphics) continue;
      const dir = folder
        ? resolvePath(command === "\\import" ? "" : base, folder)
        : base;
      if (dir === undefined) continue;
      const explicit = /\.[^./]+$/.test(name);
      const extensions = image && !explicit ? images : [];
      const requested = image || explicit ? name : name + kind;
      // Do not offer to add a file that the Source upload cannot accept.
      if (!extensions.length && !isSupportedSourceFile(requested)) continue;
      const dirs = image ? (graphics ?? []) : [];
      const target = resolvePath(dirs[0] ?? dir, requested);
      if (!target || target.length > 1024 || generated.has(texKey(target)))
        continue;

      // Search the TeX working directory and any active import.
      let found: ZipMember | undefined;
      const roots = new Set([dir, ...dirs, ""]);
      if (dir) {
        for (const relative of dirs) roots.add(dir + "/" + relative);
      }
      const search = (root: string) => {
        const candidate = resolvePath(root, requested);
        if (!candidate) return;
        let match = index.get(texKey(candidate));
        for (const extension of extensions.length
          ? [...extensions, ...otherImages]
          : [])
          match ??= index.get(texKey(candidate + extension));
        return match;
      };
      for (const root of roots) found ??= search(root);
      // The renderer searches all folders for bibliography databases and styles.
      if (!found && /\.(?:bib|bst)$/i.test(requested)) {
        const suffix = "/" + texKey(resolvePath("", requested) ?? target);
        for (const [path, member] of index)
          if (path.endsWith(suffix)) found = member;
      }
      if (found) {
        if (
          [".tex", ".sty", ".cls"].includes(kind) &&
          /\.(?:tex|sty|cls)$/i.test(found.name)
        ) {
          const previous: string[] | undefined = graphics;
          const subfile = command === "\\subfile";
          await visit(found.name, subfile ? directory(found.name) : dir);
          if (folder || subfile) graphics = previous;
        }
        continue;
      }
      // The document sets its own search path, which is not evaluated here. BibTeX
      // does not use it, and graphicspath replaces it for images.
      if (customInputPath && !dirs.length && !/\.(?:bib|bst)$/i.test(requested))
        continue;
      const system =
        kind === ".cls" ||
        kind === ".sty" ||
        kind === ".bst" ||
        /\.(?:cls|sty|bst)$/i.test(requested);
      if (
        (system || supplied.test(requested)) &&
        !name.includes("/") &&
        !folder
      )
        continue;
      if (!missing.has(texKey(target))) {
        const existing =
          ["", ...extensions, ...(image ? otherImages : [])]
            .map((extension) => pathConflict(spellings, target + extension))
            .find((value) => value !== undefined) ??
          // TeX does not look beside the referring source.
          search(directory(path))?.name;
        missing.set(texKey(target), {
          path: target,
          source: path === main.entrypoint ? main.label : path,
          line,
          extensions,
          archive: main.bytes,
          canAdd: canAddSourcePath(target + (extensions[0] ?? "")),
          ...(existing === undefined ? {} : { existing }),
        });
      }
    }
  }

  await visit(main.entrypoint, "");
}

// All selection modes already have an immutable Source ZIP. Check the actual
// upload, sharing one budget across selected documents, including separate jobs.
export async function missingFiles(
  documents: readonly DocumentSource[],
  limits: Readonly<ResourceLimits>,
  isCurrent: () => boolean,
): Promise<MissingFile[]> {
  let remaining = Math.min(limits.maxExtractedBytes, 1024 * 1024);
  let directoryBudget = 1024 * 1024;
  let files = Math.min(limits.maxFileCount, 48);
  const results: MissingFile[] = [];
  const archives = new Map<Uint8Array, DocumentSource[]>();
  for (const doc of documents) {
    const group = archives.get(doc.bytes) ?? [];
    group.push(doc);
    archives.set(doc.bytes, group);
  }
  for (const [archive, mains] of archives) {
    const missing = new Map<string, MissingFile>();
    try {
      const inspected = inspectSourceZip(archive, limits, directoryBudget);
      const { members, records, directory } = inspected;
      directoryBudget -= directory.length;
      if (members.some((member) => member.name.length > 1024)) continue;
      const index = new Map(
        members.map((member) => [texKey(member.name), member]),
      );
      if (
        new Set(members.map((member) => uploadKey(member.name))).size !==
        members.length
      )
        continue;
      const spellings = archiveSpellings(inspected);
      const read = async (member: ZipMember) => {
        remaining -= Math.max(member.size, member.compressed);
        if (--files < 0 || member.size > 256 * 1024 || remaining < 0)
          throw new RangeError();
        // Yield even for stored entries, whose reads complete synchronously.
        await yieldToPage(isCurrent);
        const data = await readZipMember(records, member, isCurrent);
        const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
        if (!isCurrent() || text.includes("\0") || text.includes("\uFFFD"))
          throw new Error();
        return text;
      };
      for (const main of mains) {
        try {
          await scanDocument(main, index, spellings, read, missing, isCurrent);
        } catch {
          // Stop at an unreadable member or an exhausted budget. References
          // before it are complete, later ones may depend on what it sets.
          if (!isCurrent()) return [];
        }
      }
    } catch {
      // The upload reports an unreadable archive.
    }
    if (!isCurrent()) return [];
    results.push(...missing.values());
  }
  return results;
}
