import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { finished } from "node:stream/promises";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { withSourceDownloadDestination } from "./source-download-destination.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    link: vi.fn(fs.link),
    mkdir: vi.fn(fs.mkdir),
    unlink: vi.fn(fs.unlink),
  };
});

afterEach(() => {
  vi.mocked(link).mockReset();
  vi.mocked(mkdir).mockReset();
  vi.mocked(unlink).mockReset();
  vi.restoreAllMocks();
});

const sourceId = `source_${"a".repeat(32)}`;

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), "source-output-"));
  onTestFinished(() => rm(base, { recursive: true, force: true }));
  const root = join(await realpath(base), "allowed");
  const output = join(root, "output");
  const outside = join(base, "outside-allowed-root");
  await mkdir(root, { mode: 0o700 });
  await mkdir(output, { mode: 0o700 });
  await mkdir(outside, { mode: 0o700 });
  return { root, output, outside };
}

it.runIf(process.platform === "linux")(
  "keeps mkdir anchored when an output ancestor is replaced at the syscall",
  async () => {
    const { root, output, outside } = await fixture();
    const fs =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    vi.mocked(mkdir).mockImplementationOnce(async (path, options) => {
      expect(basename(String(path))).toBe("chapter");
      await rename(output, join(root, "original"));
      await symlink(outside, output, "dir");
      return fs.mkdir(path, options);
    });
    const save = vi.fn(() => Promise.resolve());
    await expect(
      withSourceDownloadDestination(
        { sourceId, path: "chapter/file.tex" },
        root,
        output,
        new AbortController().signal,
        save,
      ),
    ).rejects.toMatchObject({ code: "UNSAFE_OUTPUT_DIRECTORY" });
    expect(save).not.toHaveBeenCalled();
    await expect(readdir(outside)).resolves.toEqual([]);
  },
);

it("rolls back a destination if publication links a substituted staging entry", async () => {
  const { root, output } = await fixture();
  const fs =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
  vi.mocked(link).mockImplementationOnce(async (existing, replacement) => {
    await rename(existing, `${String(existing)}.verified`);
    await writeFile(existing, "unverified bytes", { flag: "wx" });
    await fs.link(existing, replacement);
  });
  await expect(
    withSourceDownloadDestination(
      { sourceId },
      root,
      output,
      new AbortController().signal,
      ({ save }) => save(writeVerifiedBytes),
    ),
  ).rejects.toMatchObject({ code: "UNSAFE_OUTPUT_DIRECTORY" });
  await expect(readFile(join(output, `${sourceId}.zip`))).rejects.toMatchObject(
    { code: "ENOENT" },
  );
});

it("succeeds once the destination is published even when staging cleanup fails", async () => {
  const { root, output } = await fixture();
  const emitWarning = vi
    .spyOn(process, "emitWarning")
    .mockImplementation(() => undefined);
  vi.mocked(unlink).mockRejectedValueOnce(
    Object.assign(new Error("cleanup denied"), { code: "EACCES" }),
  );
  await expect(
    withSourceDownloadDestination(
      { sourceId },
      root,
      output,
      new AbortController().signal,
      async ({ path, save }) => {
        await save(writeVerifiedBytes);
        return path;
      },
    ),
  ).resolves.toBe(join(output, `${sourceId}.zip`));
  expect(unlink).toHaveBeenCalledOnce();
  expect(emitWarning).toHaveBeenCalledOnce();
  await expect(readFile(join(output, `${sourceId}.zip`), "utf8")).resolves.toBe(
    "verified bytes",
  );
});

async function writeVerifiedBytes(
  stream: import("node:stream").Writable,
): Promise<void> {
  stream.end("verified bytes");
  await finished(stream, { cleanup: true });
}
