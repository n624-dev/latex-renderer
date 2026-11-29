import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { validateAndExtract } from "@latex-renderer/zip-validation";
import { expect, it } from "vitest";
import { zipStoredFiles } from "../apps/admin-web/src/assets/render-script.js";
import { createProjectArchive } from "../packages/client-core/src/index.js";
import {
  readDirectoryFiles,
  zipFiles,
  writeZipFiles,
} from "../packages/renderer-core/src/source-archive.js";
import {
  readSourceZipEntries,
  sourceArchiveEntrypoint,
  sourceArchiveFiles,
} from "./fixtures/source-archive.mjs";

const limits = {
  maxArchiveBytes: 1024 * 1024,
  maxExtractedBytes: 1024 * 1024,
  maxFileBytes: 1024 * 1024,
  maxFiles: 10,
  maxEntries: 10,
  maxDepth: 10,
  maxNameLength: 200,
};

it("preserves the same document files through Web, CLI and MCP ZIP producers", async () => {
  const root = await mkdtemp(join(tmpdir(), "source-archive-producers-"));
  try {
    const project = join(root, "project");
    await writeSourceFiles(project);
    const files = sourceArchiveFiles;
    const web = join(root, "web.zip"),
      cli = join(root, "cli.zip"),
      mcp = join(root, "mcp.zip");
    await writeFile(
      web,
      zipStoredFiles(files.map(({ path: name, bytes }) => ({ name, bytes }))),
    );
    await createProjectArchive(project, cli, sourceArchiveEntrypoint);
    await writeZipFiles(files, mcp, limits);
    expect(await readFile(mcp)).toEqual(
      await zipFiles([...files].reverse(), limits),
    );
    for (const [producer, archive] of [
      ["web", web],
      ["cli", cli],
      ["mcp", mcp],
    ] as const) {
      const extracted = join(root, producer);
      const result = await validateAndExtract(
        archive,
        extracted,
        limits,
        sourceArchiveEntrypoint,
      );
      expect(result.paths.toSorted()).toEqual(
        files.map(({ path }) => path).sort(),
      );
      for (const { path, bytes } of files)
        expect(await readFile(join(extracted, path))).toEqual(bytes);
    }
    await expect(writeZipFiles(files, web, limits)).rejects.toMatchObject({
      code: "EEXIST",
    });
    await expect(readFile(web)).resolves.toEqual(
      Buffer.from(
        zipStoredFiles(files.map(({ path: name, bytes }) => ({ name, bytes }))),
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("writes deterministic Draft ZIP headers and contents for buffered and streamed files", async () => {
  const files = sourceArchiveFiles;
  const buffered = await zipFiles(files, limits);
  expect(await zipFiles(files.toReversed(), limits)).toEqual(buffered);
  await expectDraftZipEntries(buffered, false);

  const root = await mkdtemp(join(tmpdir(), "draft-zip-"));
  try {
    const project = join(root, "project");
    await writeSourceFiles(project);
    const diskFiles = await readDirectoryFiles(project, "", {
      files: 0,
      bytes: 0,
      maxFiles: limits.maxFiles,
      maxBytes: limits.maxExtractedBytes,
      maxFileBytes: limits.maxFileBytes,
    });
    const first = join(root, "first.zip"),
      second = join(root, "second.zip");
    await writeZipFiles(diskFiles, first, limits);
    for (const { absolutePath } of diskFiles) {
      await chmod(absolutePath, 0o755);
      await utimes(absolutePath, 1_700_000_000, 1_700_000_000);
    }
    await writeZipFiles(diskFiles.toReversed(), second, limits);
    const streamed = await readFile(first);
    expect(await readFile(second)).toEqual(streamed);
    await expectDraftZipEntries(streamed, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function writeSourceFiles(project: string) {
  for (const { path, bytes } of sourceArchiveFiles) {
    const file = join(project, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
}

async function expectDraftZipEntries(bytes: Buffer, dataDescriptor: boolean) {
  const entries = await readSourceZipEntries(bytes);
  expect(entries.map(({ path }) => path)).toEqual([
    "report/Zebra.tex",
    sourceArchiveEntrypoint,
    "report/notes.tex",
    "素材/Ｑ.tex",
    "素材/𠮷.png",
  ]);
  const localOffsets = entries.map(({ localOffset }) => localOffset);
  expect(localOffsets).toEqual(localOffsets.toSorted((a, b) => a - b));
  const files = new Map(
    sourceArchiveFiles.map(({ path, bytes }) => [path, bytes]),
  );
  for (const entry of entries) {
    const header = {
      name: Buffer.from(entry.path),
      utf8: true,
      dataDescriptor,
      compression: 8,
      dosDate: 0x0021, // 1980-01-01
      dosTime: 0,
    };
    expect(entry.central).toEqual(header);
    expect(entry.local).toEqual(header);
    expect(entry.mtime).toBe(0);
    expect(entry.unixMode).toBe(0o600);
    const contents = files.get(entry.path);
    if (contents === undefined)
      throw new Error(`Unexpected path: ${entry.path}`);
    expect(entry.compressed).toEqual(deflateRawSync(contents, { level: 6 }));
  }
}
