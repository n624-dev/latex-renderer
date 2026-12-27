import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  DEFAULT_RESOURCE_LIMITS,
  type ResourceLimits,
} from "@latex-renderer/shared";
import {
  SourcePathIndex,
  sourcePathIssue,
} from "@latex-renderer/shared/source-path";
import {
  validateAndExtract,
  validateSourceFilePath,
} from "@latex-renderer/zip-validation";
import {
  addSourceFile,
  packSourceFiles,
} from "../apps/admin-web/src/browser/render/source-files.js";
import { inspectSourceZip } from "../apps/admin-web/src/browser/render/zip-inspection.js";
import {
  zipSourceFiles,
  zipStoredFiles,
} from "../apps/admin-web/src/browser/render/zip-writer.js";
import { reviewArchive } from "../packages/client-core/src/preflight.js";
import {
  type ClientTransport,
  compileProjectPdf,
  createProjectArchive,
  renderProject,
  uploadProjectSource,
} from "../packages/client-core/src/index.js";
import { writeZipFiles } from "../packages/renderer-core/src/source-archive.js";
import {
  sourceArchiveEntrypoint,
  sourceArchiveFiles,
} from "./fixtures/source-archive.mjs";

const zipLimits = {
  maxArchiveBytes: 1024 * 1024,
  maxExtractedBytes: 1024 * 1024,
  maxFileBytes: 1024 * 1024,
  maxFiles: 10,
  maxEntries: 10,
  maxDepth: 10,
  maxNameLength: 200,
};
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "source-path-contract-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

type SourceFile = { path: string; bytes: Uint8Array };
const named = (paths: readonly string[]): SourceFile[] =>
  paths.map((path) => ({ path, bytes: Buffer.from(`% ${path}\n`) }));

/** Packs like a folder selection in the web app. */
function packWeb(files: readonly SourceFile[], limits: ResourceLimits) {
  return packSourceFiles(
    files.map(({ path, bytes }) => ({
      path: `project/${path}`,
      file: new File([new Uint8Array(bytes)], path.split("/").at(-1) ?? ""),
    })),
    limits,
    (name) => new Error(`invalid path: ${name}`),
    () => true,
  );
}

async function writeProject(files: readonly SourceFile[]) {
  const project = join(root, "project");
  for (const { path, bytes } of files) {
    const file = join(project, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes, { flag: "wx" });
  }
  return project;
}

it("packs a folder in the web app like the CLI and the server", async () => {
  const web = await packWeb(sourceArchiveFiles, DEFAULT_RESOURCE_LIMITS);
  const cli = join(root, "cli.zip"),
    server = join(root, "server.zip");
  await createProjectArchive(
    await writeProject(sourceArchiveFiles),
    cli,
    sourceArchiveEntrypoint,
  );
  await writeZipFiles(sourceArchiveFiles, server, zipLimits);
  if (web === undefined) throw new Error("Missing web archive");
  expect(await readFile(cli)).toEqual(Buffer.from(web.archive));
  expect(await readFile(server)).toEqual(Buffer.from(web.archive));
});

it("merges repeated web additions in UTF-8 order without changing the selected root", async () => {
  const files = named(["docs/main.tex", "docs/𐀀.tex", "docs/z.tex"]);
  const initial = await packWeb(files, DEFAULT_RESOURCE_LIMITS);
  if (!initial) throw new Error("Missing web archive");
  let archive = initial.archive;
  for (const addition of [
    { path: "docs/a.tex", bytes: Buffer.alloc(0) },
    { path: "docs/章/図.png", bytes: Buffer.alloc(300_000, 42) },
    // Fullwidth Q sorts before U+10000 in UTF-8 and after it in UTF-16.
    ...named(["docs/parts/é.tex", "docs/Ｑ.tex"]),
  ]) {
    const before = archive.slice();
    const updated = await addSourceFile(
      archive,
      {
        path: addition.path,
        file: new File([new Uint8Array(addition.bytes)], "local"),
      },
      DEFAULT_RESOURCE_LIMITS,
      () => true,
      "generated",
    );
    if (!updated) throw new Error("Missing updated archive");
    expect(archive).toEqual(before);
    files.push(addition);
    archive = updated.archive;
    expect(archive).toEqual(
      (await packWeb(files, DEFAULT_RESOURCE_LIMITS))?.archive,
    );
  }
});

it("counts the existing tail against the upload limit when inserting a.tex before main.tex", async () => {
  const main = { name: "main.tex", bytes: Buffer.from("main") };
  const original = zipSourceFiles([main]);
  const expected = zipSourceFiles([
    main,
    { name: "a.tex", bytes: Buffer.from("a") },
  ]);
  const add = (maxUploadBytes: number) =>
    addSourceFile(
      original,
      { path: "a.tex", file: new File(["a"], "a.tex") },
      { ...DEFAULT_RESOURCE_LIMITS, maxUploadBytes },
      () => true,
      "generated",
    );
  await expect(add(expected.length - 1)).rejects.toMatchObject({
    code: "zipSize",
  });
  expect((await add(expected.length))?.archive).toEqual(expected);
  expect(original).toEqual(zipSourceFiles([main]));
});

it.each(["render", "compile", "zip"])(
  "uploads the reviewed CLI archive with the correct order and hash for %s",
  async (mode) => {
    const main = { name: "main.tex", bytes: Buffer.from("\\input{a}") };
    const part = { name: "a.tex", bytes: Buffer.from("\\input{parts/b}") };
    const nested = { name: "parts/b.tex", bytes: Buffer.alloc(0) };
    const project = await writeProject([
      { path: main.name, bytes: main.bytes },
    ]);
    const original = zipSourceFiles([main]);
    const zip = join(root, "input.zip");
    await writeFile(zip, original);
    const additions = [part, nested];
    for (const [index, file] of additions.entries())
      await writeFile(join(root, `${index}.tex`), file.bytes);
    const reviewFiles = (items: { path: string }[]) => {
      const index = additions.findIndex(({ name }) =>
        items.some(({ path }) => path === name),
      );
      const item = additions[index];
      return item && { path: item.name, local: join(root, `${index}.tex`) };
    };
    const stop = new Error("Captured upload");
    const unused = () => {
      throw new Error("Unexpected request");
    };
    const uploads: Buffer[] = [];
    const createSource = vi
      .fn<ClientTransport["createSource"]>()
      .mockResolvedValue({
        sourceId: "source_test",
        uploadRequired: true,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    const client: ClientTransport = {
      createSource,
      async uploadSource(_ticket, path) {
        uploads.push(await readFile(path));
        throw stop;
      },
      createSourceJob: unused,
      job: unused,
      renewJobTicket: unused,
      action: unused,
      artifactUrl: unused,
      previewUrl: unused,
      download: unused,
    };
    const run =
      mode === "compile"
        ? compileProjectPdf(client, main.name, {
            projectRoot: project,
            reviewFiles,
          })
        : renderProject(client, mode === "zip" ? zip : project, {
            reviewFiles,
          });
    await expect(run).rejects.toBe(stop);
    const [uploaded] = uploads;
    if (!uploaded) throw new Error("Missing upload");
    expect(createSource).toHaveBeenCalledWith(
      uploaded.length,
      createHash("sha256").update(uploaded).digest("hex"),
      expect.any(String),
      expect.anything(),
    );
    if (mode === "zip") {
      const before = inspectSourceZip(original, DEFAULT_RESOURCE_LIMITS);
      const after = inspectSourceZip(uploaded, DEFAULT_RESOURCE_LIMITS);
      expect(after.records.subarray(0, before.records.length)).toEqual(
        Buffer.from(before.records),
      );
      expect(after.directory.subarray(0, before.directory.length)).toEqual(
        Buffer.from(before.directory),
      );
      expect(after.texFiles).toEqual([main.name, part.name, nested.name]);
      expect(await readFile(zip)).toEqual(Buffer.from(original));
    } else {
      expect(uploaded).toEqual(
        Buffer.from(zipSourceFiles([main, part, nested])),
      );
    }
  },
);

it("appends the same missing file in Web and CLI without repacking the existing ZIP", async () => {
  const main = { name: "main.tex", bytes: Buffer.from("\\input{body}") };
  const original = zipStoredFiles([main]);
  const before = inspectSourceZip(original, DEFAULT_RESOURCE_LIMITS);
  const path = "body.tex";
  const bytes = Buffer.from("% 章");
  const local = join(root, "chapter.tex");
  const cli = join(root, "staging.zip");
  await writeFile(local, bytes);
  await writeFile(cli, original);
  const web = await addSourceFile(
    original,
    { path, file: new File([new Uint8Array(bytes)], "chapter.tex") },
    DEFAULT_RESOURCE_LIMITS,
    () => true,
  );
  if (!web) throw new Error("Missing updated archive");
  await reviewArchive(cli, main.name, DEFAULT_RESOURCE_LIMITS, (missing) =>
    missing.some((item) => item.path === path) ? { path, local } : undefined,
  );
  const updated = await readFile(cli);
  expect(updated).toEqual(Buffer.from(web.archive));
  const after = inspectSourceZip(updated, DEFAULT_RESOURCE_LIMITS);
  expect(after.records.subarray(0, before.records.length)).toEqual(
    Buffer.from(before.records),
  );
  expect(after.directory.subarray(0, before.directory.length)).toEqual(
    Buffer.from(before.directory),
  );
  expect(web.names).toEqual([main.name, path]);
  expect(updated).not.toEqual(
    Buffer.from(zipSourceFiles([main, { name: path, bytes }])),
  );
  const extracted = join(root, "extracted");
  await validateAndExtract(cli, extracted, zipLimits, main.name);
  expect(await readFile(join(extracted, main.name))).toEqual(main.bytes);
  expect(await readFile(join(extracted, path))).toEqual(bytes);
});

it.each([
  ["letter case", ["main.tex", "Main.tex"]],
  ["Unicode form", ["caf\u00e9.tex", "cafe\u0301.tex"]],
  ["folder letter case", ["main.tex", "Figures/a.tex", "figures/b.tex"]],
])(
  "refuses paths which differ only in %s before a transfer",
  async (_name, paths) => {
    const files = named(paths);
    const last = paths.at(-1) ?? "";

    // The server applies the same rule to an uploaded ZIP.
    const uploaded = join(root, "uploaded.zip");
    await writeFile(
      uploaded,
      zipSourceFiles(files.map(({ path: name, bytes }) => ({ name, bytes }))),
    );
    await expect(
      validateAndExtract(uploaded, join(root, "extracted"), zipLimits, ""),
    ).rejects.toMatchObject({ code: "ZIP_DUPLICATE_PATH", status: 422 });

    await expect(packWeb(files, DEFAULT_RESOURCE_LIMITS)).rejects.toThrow(
      `invalid path: ${last}`,
    );

    const archive = join(root, "server.zip");
    await expect(
      writeZipFiles(files, archive, zipLimits),
    ).rejects.toMatchObject({ code: "ZIP_DUPLICATE_PATH", status: 422 });
    await expect(stat(archive)).rejects.toMatchObject({ code: "ENOENT" });

    const createSource = vi.fn<() => never>();
    const uploadSource = vi.fn<() => never>();
    const upload = uploadProjectSource(
      { createSource, uploadSource },
      await writeProject(files),
    );
    await expect(upload).rejects.toMatchObject({
      code: "ZIP_DUPLICATE_PATH",
      status: 422,
    });
    await expect(upload).rejects.toThrow("Source paths conflict");
    expect(createSource).not.toHaveBeenCalled();
    expect(uploadSource).not.toHaveBeenCalled();
  },
);

it.each([
  ["a\nb.tex", "ZIP_CONTROL_CHARACTER"],
  ["c:b.tex", "ZIP_ABSOLUTE_PATH"],
  ["1/2/3/4/5/6/7/8/9/10/a.tex", "ZIP_DEPTH"],
  ["a/../b.tex", "ZIP_DOT_PATH"],
  ["con.tex", "ZIP_UNSAFE_NAME"],
  ["folder /b.tex", "ZIP_UNSAFE_NAME"],
  [`${"a".repeat(197)}.tex`, "ZIP_UNSAFE_NAME"],
  // UTF-8 encoding would silently store this file under another name.
  ["a\ud800.tex", "ZIP_UNSAFE_NAME"],
])(
  "uses one path rule for %j in the browser and on the server",
  async (path, code) => {
    expect(sourcePathIssue(path)).toBe(code);
    expect(() => validateSourceFilePath(path)).toThrow(
      expect.objectContaining({ code, status: 422 }),
    );
    await expect(
      packWeb(named(["main.tex", path]), DEFAULT_RESOURCE_LIMITS),
    ).rejects.toThrow(`invalid path: ${path}`);
  },
);

it("refuses an unsupported file type in the browser before a transfer", async () => {
  await expect(
    packWeb(named(["main.tex", "notes/README.md"]), DEFAULT_RESOURCE_LIMITS),
  ).rejects.toThrow("invalid path: notes/README.md");
});

it.each(["aux.tex", "line\nbreak.tex", "1/2/3/4/5/6/7/8/9/10/a.tex"])(
  "names the refused file %j of a project folder",
  async (path) => {
    const project = await writeProject(named(["main.tex", path]));
    const archive = join(root, "source.zip");
    await expect(createProjectArchive(project, archive)).rejects.toMatchObject({
      code: sourcePathIssue(path),
      status: 422,
      message: expect.stringContaining(`: ${JSON.stringify(path)}`) as unknown,
    });
    await expect(stat(archive)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it.each(["a\\b.tex", "/ab.tex", "c:b.tex", "../b.tex"])(
  "refuses the entry %j of an uploaded ZIP while reading its directory",
  async (name) => {
    // Replace the name in both headers. The browser writer refuses some names.
    const placeholder = "x".repeat(name.length);
    const zip = Buffer.from(
      zipSourceFiles([{ name: placeholder, bytes: Buffer.from("text") }]),
    );
    for (let at; (at = zip.indexOf(placeholder)) >= 0;) zip.write(name, at);
    const uploaded = join(root, "uploaded.zip");
    await writeFile(uploaded, zip);
    await expect(
      validateAndExtract(uploaded, join(root, "extracted"), zipLimits, ""),
    ).rejects.toMatchObject({ code: "INVALID_ZIP", status: 422 });
  },
);

it("compares files, folders and folder entries of an uploaded ZIP", () => {
  const conflicts = (...paths: string[]) => {
    const index = new SourcePathIndex();
    return paths.map((path) => index.add(path));
  };
  expect(conflicts("a/", "a/b.tex", "a/c/d.tex", "a/c/")).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  expect(conflicts("a/", "a/")).toEqual([undefined, "a"]);
  expect(conflicts("a.tex", "a.tex")).toEqual([undefined, "a.tex"]);
  expect(conflicts("a.tex", "a.tex/b.tex")).toEqual([undefined, "a.tex"]);
  expect(conflicts("a.tex/b.tex", "a.tex")).toEqual([undefined, "a.tex"]);
  expect(conflicts("A/x.tex", "a/")).toEqual([undefined, "A"]);
});
