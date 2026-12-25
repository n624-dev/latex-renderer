import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { crc32, inflateRawSync } from "node:zlib";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import { validateAndExtract } from "@latex-renderer/zip-validation";
import { expect, it } from "vitest";
import {
  zipSourceFiles,
} from "../apps/admin-web/src/browser/render/zip-writer.js";
import { createProjectArchive } from "../packages/client-core/src/index.js";
import { directSourceLimits } from "../packages/renderer-core/src/environment.js";
import {
  readDirectoryFiles,
  zipFiles,
  writeZipFiles,
} from "../packages/renderer-core/src/source-archive.js";
import {
  readSourceZipEntries,
  sourceArchiveBenchmarkFiles,
  sourceArchiveBenchmarkSha256,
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

it("writes byte-identical Web, CLI/Local MCP and Remote MCP Source ZIPs", async () => {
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
      zipSourceFiles(files.map(({ path: name, bytes }) => ({ name, bytes }))),
    );
    const cliIdentity = await createProjectArchive(
      project,
      cli,
      sourceArchiveEntrypoint,
    );
    await writeZipFiles(files, mcp, limits);
    const canonical = await readFile(web);
    expect(await readFile(cli)).toEqual(canonical);
    expect(await readFile(mcp)).toEqual(canonical);
    expect(await zipFiles(files.toReversed(), limits)).toEqual(canonical);
    expect(cliIdentity).toEqual({
      size: canonical.length,
      sha256: createHash("sha256").update(canonical).digest("hex"),
      files: files.length,
    });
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
        zipSourceFiles(files.map(({ path: name, bytes }) => ({ name, bytes }))),
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("writes identical Web, buffered Draft, and streamed Draft Source ZIPs", async () => {
  const files = sourceArchiveFiles;
  const buffered = await zipFiles(files, limits);
  expect(await zipFiles(files.toReversed(), limits)).toEqual(buffered);
  expect(
    Buffer.from(
      zipSourceFiles(
        files.toReversed().map(({ path: name, bytes }) => ({ name, bytes })),
      ),
    ),
  ).toEqual(buffered);
  await expectSourceZipEntries(buffered);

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
    expect(streamed).toEqual(buffered);
    expect(await readFile(second)).toEqual(buffered);
    const rejected = join(root, "rejected.zip");
    await expect(
      writeZipFiles(diskFiles, rejected, {
        ...limits,
        maxArchiveBytes: streamed.length - 1,
      }),
    ).rejects.toMatchObject({ code: "SOURCE_ARCHIVE_SIZE" });
    await expect(readFile(rejected)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("gives an uploaded Draft file the same bytes with different input chunk boundaries", async () => {
  const content = sourceArchiveFiles.find(
    ({ path }) => path === sourceArchiveEntrypoint,
  );
  if (content === undefined) throw new Error("Missing fixture entrypoint");
  const { path, bytes } = content;
  function* fragments() {
    for (let offset = 0; offset < bytes.length; offset += 7001)
      yield bytes.subarray(offset, offset + 7001);
  }
  expect(
    await zipFiles([{ path, size: bytes.length, stream: fragments() }], limits),
  ).toEqual(await zipFiles([content], limits));
});

it("preserves the shared ZIP hash when two streamed archives overlap", async () => {
  const firstChunkSize = 64 * 1024;
  function streamedFiles(chunkSize: number) {
    return sourceArchiveBenchmarkFiles.map(({ path, bytes }) => ({
      path,
      size: bytes.length,
      stream: (function* () {
        const buffer = new Uint8Array(firstChunkSize);
        for (let offset = 0; offset < bytes.length;) {
          const size = offset === 0 ? firstChunkSize : chunkSize;
          const input = bytes.subarray(offset, offset + size);
          buffer.set(input);
          offset += input.length;
          yield buffer.subarray(0, input.length);
        }
      })(),
    }));
  }

  const archives = await Promise.all([
    zipFiles(streamedFiles(7001), limits),
    zipFiles(streamedFiles(64 * 1024).reverse(), limits),
  ]);
  for (const archive of archives)
    expect(createHash("sha256").update(archive).digest("hex")).toBe(
      sourceArchiveBenchmarkSha256,
    );
});

it("keeps timers responsive while compressing a buffered ZIP near the direct Source limit", async () => {
  const direct = directSourceLimits(DEFAULT_RESOURCE_LIMITS);
  const total = direct.contentBytes - 1;
  const files = Array.from(
    { length: Math.ceil(total / direct.fileBytes) },
    (_, index) => ({
      path: index === 0 ? "main.tex" : `payload-${index}.dat`,
      bytes: createHash("shake256", {
        outputLength: Math.min(
          direct.fileBytes,
          total - index * direct.fileBytes,
        ),
      })
        .update(`buffered-source-responsiveness-${index}`)
        .digest(),
    }),
  );
  let ticks = 0;
  let maxDelay = 0;
  let lastTick = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    maxDelay = Math.max(maxDelay, now - lastTick);
    lastTick = now;
    ticks++;
  }, 0);
  let archive: Buffer;
  try {
    archive = await zipFiles(files, {
      ...limits,
      maxArchiveBytes: DEFAULT_RESOURCE_LIMITS.maxUploadBytes,
      maxExtractedBytes: direct.contentBytes,
      maxFileBytes: direct.fileBytes,
    });
    maxDelay = Math.max(maxDelay, performance.now() - lastTick);
  } finally {
    clearInterval(timer);
  }
  expect(
    ticks,
    `maximum timer gap was ${maxDelay.toFixed(1)} ms`,
  ).toBeGreaterThan(1);
  expect(maxDelay).toBeLessThan(150);
  const web = zipSourceFiles(
    files.map(({ path: name, bytes }) => ({ name, bytes })),
  );
  expect(archive.equals(web)).toBe(true);
});

async function writeSourceFiles(project: string) {
  for (const { path, bytes } of sourceArchiveFiles) {
    const file = join(project, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
}

async function expectSourceZipEntries(bytes: Buffer) {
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
    const contents = files.get(entry.path);
    if (contents === undefined)
      throw new Error(`Unexpected path: ${entry.path}`);
    const header = {
      name: Buffer.from(entry.path),
      utf8: true,
      dataDescriptor: false,
      compression: 8,
      dosDate: 0x0021, // 1980-01-01
      dosTime: 0,
      crc32: crc32(contents),
      compressedSize: entry.compressed.length,
      uncompressedSize: contents.length,
    };
    expect(entry.central).toEqual(header);
    expect(entry.local).toEqual(header);
    expect(entry.mtime).toBe(0);
    expect(entry.unixMode).toBe(0o600);
    expect(inflateRawSync(entry.compressed)).toEqual(contents);
  }
}
