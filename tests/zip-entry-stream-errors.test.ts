import { createWriteStream } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorLogFields } from "@latex-renderer/shared/request-diagnostics";
import yazl from "yazl";
import {
  extractValidatedSourceFiles,
  openValidatedSourceEntry,
  readValidatedSourceFile,
  validateAndExtract,
} from "@latex-renderer/zip-validation";

const limits = {
  maxExtractedBytes: 1024 * 1024,
  maxFileBytes: 1024 * 1024,
  maxEntries: 20,
  maxFiles: 10,
  maxDepth: 3,
  maxNameLength: 100,
};
const streamFailure = "entry stream failed";
const temporaryPaths: string[] = [];
const uncaught: unknown[] = [];
const recordUncaught = (error: unknown) => uncaught.push(error);

beforeEach(() => {
  uncaught.length = 0;
  process.on("uncaughtException", recordUncaught);
});
afterEach(async () => {
  process.off("uncaughtException", recordUncaught);
  vi.restoreAllMocks();
  for (const path of temporaryPaths.splice(0))
    await rm(path, { recursive: true, force: true });
});

describe("ZIP entry stream errors", () => {
  it.each(["O'Brien", 'A"B', "A\x60B", "“A”", "「A」", "A\nB"])(
    "keeps the entry name %j out of extraction diagnostics",
    async (part) => {
      const root = await temporaryRoot();
      const name = `${part} Notes.tex`;
      const archive = await validArchive(root, name);
      const output = join(root, "output");
      await mkdir(output);
      await writeFile(join(output, name), "");
      const error: unknown = await validateAndExtract(
        archive,
        output,
        limits,
      ).catch((cause: unknown) => cause);
      const fields = errorLogFields(error, "extract");
      if (name.includes("\n")) {
        expect(error).toMatchObject({ code: "ZIP_CONTROL_CHARACTER" });
        expect(fields).toEqual({ requestId: "extract" });
      } else {
        expect(error).toMatchObject({
          code: "EEXIST",
          path: join(output, name),
        });
        expect(fields).toEqual({
          requestId: "extract",
          errorName: "Error",
          systemCode: "EEXIST",
          syscall: "open",
          errno: -constants.errno.EEXIST,
          stack: [
            expect.stringMatching(
              /^async writeEntry \(packages\/zip-validation\/(src|dist)\/index\.[jt]s:\d+:\d+\)$/,
            ),
            expect.stringMatching(
              /^async validateAndExtract \(packages\/zip-validation\/(src|dist)\/index\.[jt]s:\d+:\d+\)$/,
            ),
          ],
        });
      }
    },
  );

  it("rejects a full extraction when an entry holds more bytes than it declares", async () => {
    const root = await temporaryRoot();
    const archive = await sizeMismatchArchive(root);
    const output = join(root, "output");
    await expect(validateAndExtract(archive, output, limits)).rejects.toThrow();
    await settle();
    expect(uncaught).toEqual([]);
    await expect(stat(output)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoOpenDescriptors(root);
    // The same process keeps extracting well-formed archives afterwards.
    await expect(
      validateAndExtract(await validArchive(root), output, limits),
    ).resolves.toMatchObject({ files: 1 });
  });

  it("rejects a selected-file extraction when an entry holds more bytes than it declares", async () => {
    const root = await temporaryRoot();
    const archive = await sizeMismatchArchive(root);
    const output = join(root, "selected");
    await mkdir(output);
    await expect(
      extractValidatedSourceFiles(
        archive,
        output,
        [{ path: "copy.tex", sourcePath: "main.tex" }],
        limits,
      ),
    ).rejects.toThrow();
    await settle();
    expect(uncaught).toEqual([]);
    await expectNoOpenDescriptors(root);
  });

  it("rejects every reader when the entry stream fails before it is consumed", async () => {
    const root = await temporaryRoot();
    const archive = await validArchive(root);
    failEntryStreamsWhenOpened();
    const output = join(root, "output");
    await expect(validateAndExtract(archive, output, limits)).rejects.toThrow(
      streamFailure,
    );
    await expect(stat(output)).rejects.toMatchObject({ code: "ENOENT" });
    const selected = join(root, "selected");
    await mkdir(selected);
    await expect(
      extractValidatedSourceFiles(
        archive,
        selected,
        [{ path: "copy.tex", sourcePath: "main.tex" }],
        limits,
      ),
    ).rejects.toThrow(streamFailure);
    await expect(
      readValidatedSourceFile(archive, "main.tex", limits),
    ).rejects.toThrow(streamFailure);
    const entry = await openValidatedSourceEntry(archive, "main.tex", limits);
    try {
      const stream = await entry.openStream();
      // A consumer that attaches after other asynchronous work still observes the failure.
      await settle();
      await expect(drain(stream)).rejects.toThrow(streamFailure);
      expect(stream.destroyed).toBe(true);
    } finally {
      entry.close();
    }
    await settle();
    expect(uncaught).toEqual([]);
    await expectNoOpenDescriptors(root);
  });
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "latex-zip-stream-"));
  temporaryPaths.push(root);
  return root;
}

async function validArchive(root: string, name = "main.tex"): Promise<string> {
  const path = join(root, "valid.zip");
  const zip = new yazl.ZipFile();
  const done = pipeline(zip.outputStream, createWriteStream(path));
  zip.addBuffer(Buffer.alloc(4096, "a"), name);
  zip.end();
  await done;
  return path;
}

/** A single compressed entry whose headers declare fewer bytes than it holds. */
async function sizeMismatchArchive(root: string): Promise<string> {
  const bytes = await readFile(await validArchive(root));
  const local = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  expect(local).toBe(0);
  expect(central).toBeGreaterThan(0);
  expect(bytes.readUInt16LE(local + 8)).toBe(8);
  expect(bytes.readUInt32LE(local + 22)).toBe(4096);
  expect(bytes.readUInt32LE(central + 24)).toBe(4096);
  bytes.writeUInt32LE(16, local + 22);
  bytes.writeUInt32LE(16, central + 24);
  const path = join(root, "size-mismatch.zip");
  await writeFile(path, bytes);
  return path;
}

/** Make each entry stream report a failure as soon as it has been handed out. */
function failEntryStreamsWhenOpened(): void {
  type Open = (
    this: unknown,
    entry: unknown,
    callback: (error: Error | null, stream: Readable) => void,
  ) => void;
  // The archive reader that the extraction code itself loads.
  const { ZipFile } = createRequire(import.meta.url)("yauzl") as {
    ZipFile: { prototype: { openReadStream: Open } };
  };
  const open = ZipFile.prototype.openReadStream;
  vi.spyOn(ZipFile.prototype, "openReadStream").mockImplementation(function (
    this: unknown,
    entry,
    callback,
  ) {
    open.call(this, entry, (error, stream) => {
      callback(error, stream);
      if (error === null) stream.emit("error", new Error(streamFailure));
    });
  });
}

async function drain(stream: Readable): Promise<number> {
  let bytes = 0;
  for await (const chunk of stream) bytes += (chunk as Buffer).length;
  return bytes;
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn++)
    await new Promise<void>((resolve) => setImmediate(resolve));
}

/** Every descriptor opened below the test directory is closed again. */
async function expectNoOpenDescriptors(root: string): Promise<void> {
  await vi.waitFor(async () => {
    const open: string[] = [];
    for (const descriptor of await readdir("/proc/self/fd")) {
      const target = await readlink(`/proc/self/fd/${descriptor}`).catch(
        () => "",
      );
      if (target.startsWith(root)) open.push(target);
    }
    expect(open).toEqual([]);
  });
}
