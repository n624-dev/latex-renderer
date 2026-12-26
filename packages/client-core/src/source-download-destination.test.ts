import { constants, linkSync } from "node:fs";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  open,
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
import { saveRevisionSource } from "./source-download.js";
import { withSourceDownloadDestination } from "./source-download-destination.js";
import { checkWindowsSourceDirectory } from "./windows-source-publication.js";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, linkSync: vi.fn(fs.linkSync) };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    link: vi.fn(fs.link),
    mkdir: vi.fn(fs.mkdir),
    open: vi.fn(fs.open),
    unlink: vi.fn(fs.unlink),
  };
});

vi.mock("./windows-source-publication.js", async (importOriginal) => {
  const windows =
    await importOriginal<typeof import("./windows-source-publication.js")>();
  return {
    checkWindowsSourceDirectory: vi.fn(windows.checkWindowsSourceDirectory),
  };
});

afterEach(() => {
  vi.mocked(link).mockReset();
  vi.mocked(linkSync).mockReset();
  vi.mocked(mkdir).mockReset();
  vi.mocked(open).mockReset();
  vi.mocked(unlink).mockReset();
  vi.mocked(checkWindowsSourceDirectory).mockReset();
  vi.restoreAllMocks();
});

const sourceId = `source_${"a".repeat(32)}`;
const hostPlatform = process.platform;

function simulatePlatform(platform: NodeJS.Platform) {
  const original = Object.getOwnPropertyDescriptor(process, "platform");
  if (!original) throw new Error("Missing platform property");
  Object.defineProperty(process, "platform", { value: platform });
  onTestFinished(() => {
    Object.defineProperty(process, "platform", original);
  });
}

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

it.each([false, true])(
  "cancels before publishing a revision ZIP with a competing file = %s",
  async (competing) => {
    const { output } = await fixture();
    const controller = new AbortController();
    const path = join(output, "revision.zip");
    const client = {
      async downloadProjectRevisionSource(
        _project: string,
        _revision: string,
        staged: string,
      ) {
        await writeFile(staged, "ZIP");
        if (competing) await writeFile(path, "mine");
        controller.abort();
        return { size: 3, sha256: "a".repeat(64) };
      },
    };
    await expect(
      saveRevisionSource(
        client,
        "project",
        "revision",
        output,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await readdir(output)).toEqual(competing ? ["revision.zip"] : []);
    if (competing) expect(await readFile(path, "utf8")).toBe("mine");
  },
);

it("saves a revision ZIP where hard links are unavailable", async () => {
  const { output } = await fixture();
  const path = join(output, "revision.zip");
  const save = (bytes: string) =>
    saveRevisionSource(
      {
        async downloadProjectRevisionSource(_project, _revision, staged) {
          await writeFile(staged, bytes);
          return { size: bytes.length, sha256: "a".repeat(64) };
        },
      },
      "project",
      "revision",
      output,
      new AbortController().signal,
    );
  vi.mocked(linkSync).mockImplementation(() => {
    throw Object.assign(new Error("unsupported"), { code: "EPERM" });
  });
  await save("ZIP");
  expect(await readFile(path, "utf8")).toBe("ZIP");
  await expect(save("NEW")).rejects.toThrow();
  expect(await readFile(path, "utf8")).toBe("ZIP");
  expect(await readdir(output)).toEqual(["revision.zip"]);
});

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

it.runIf(hostPlatform === "linux")(
  "rolls back a destination if publication links a substituted staging entry",
  async () => {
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
    await expect(
      readFile(join(output, `${sourceId}.zip`)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it.runIf(hostPlatform !== "win32")(
  "succeeds once the destination is published even when staging cleanup fails",
  async () => {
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
    await expect(
      readFile(join(output, `${sourceId}.zip`), "utf8"),
    ).resolves.toBe("verified bytes");
  },
);

it("stages Windows downloads without directory handles and preserves a competing file", async () => {
  const { root, output } = await fixture();
  const fs =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  const windows = await vi.importActual<
    typeof import("./windows-source-publication.js")
  >("./windows-source-publication.js");
  const destination = join(output, `${sourceId}.zip`);
  simulatePlatform("win32");
  vi.mocked(open).mockImplementation((file, flags, mode) => {
    expect(Number(flags) & (constants.O_DIRECTORY | constants.O_NOFOLLOW)).toBe(
      0,
    );
    return fs.open(file, flags, mode);
  });
  let competing = false;
  vi.mocked(checkWindowsSourceDirectory).mockImplementation(
    async (directory, errors, move) => {
      if (move && competing)
        await fs.writeFile(move.destination, "competing bytes", { flag: "wx" });
      if (hostPlatform === "win32") {
        await windows.checkWindowsSourceDirectory(directory, errors, move);
      } else if (move) {
        // Emulate the native non-replacing move on the Linux CI runner.
        await fs
          .link(move.temporary, move.destination)
          .catch((error: unknown) => {
            if ((error as NodeJS.ErrnoException).code === "EEXIST")
              throw errors.outputConflict();
            throw error;
          });
        await fs.unlink(move.temporary);
      }
    },
  );
  const save = () =>
    withSourceDownloadDestination(
      { sourceId },
      root,
      output,
      new AbortController().signal,
      ({ save }) => save(writeVerifiedBytes),
    );
  await save();
  await expect(readFile(destination, "utf8")).resolves.toBe("verified bytes");
  await fs.unlink(destination);
  competing = true;
  await expect(save()).rejects.toMatchObject({ code: "OUTPUT_CONFLICT" });
  await expect(readFile(destination, "utf8")).resolves.toBe("competing bytes");
  await expect(readdir(output)).resolves.toEqual([basename(destination)]);
});

it.runIf(hostPlatform === "linux" && process.getuid?.() !== 0)(
  "saves below a directory which can be traversed but not listed",
  async () => {
    const { root, output, outside } = await fixture();
    const save = (directory: string) =>
      withSourceDownloadDestination(
        { sourceId },
        directory,
        directory,
        new AbortController().signal,
        ({ save }) => save(writeVerifiedBytes),
      );
    await chmod(root, 0o311);
    try {
      await save(output);
      await expect(
        readFile(join(output, `${sourceId}.zip`), "utf8"),
      ).resolves.toBe("verified bytes");
      await symlink(outside, join(root, "linked"), "dir");
      await expect(save(join(root, "linked"))).rejects.toMatchObject({
        code: "UNSAFE_OUTPUT_DIRECTORY",
      });
      await expect(readdir(outside)).resolves.toEqual([]);
    } finally {
      await chmod(root, 0o700);
    }
  },
);

it.runIf(hostPlatform !== "win32")(
  "rolls back an exclusive publication if the output directory changes during creation",
  async () => {
    const { root, output, outside } = await fixture();
    const fs =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    simulatePlatform("darwin");
    vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    const destination = join(output, `${sourceId}.zip`);
    const save = () =>
      withSourceDownloadDestination(
        { sourceId },
        root,
        output,
        new AbortController().signal,
        ({ save }) => save(writeVerifiedBytes),
      );
    await save();
    await expect(readFile(destination, "utf8")).resolves.toBe("verified bytes");
    await fs.unlink(destination);
    vi.mocked(open).mockImplementation(async (file, flags, mode) => {
      if (file === destination) {
        const exclusive =
          constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
        expect(Number(flags) & exclusive).toBe(exclusive);
        await rename(output, join(root, "original"));
        await symlink(outside, output, "dir");
      }
      return fs.open(file, flags, mode);
    });
    await expect(save()).rejects.toMatchObject({
      code: "UNSAFE_OUTPUT_DIRECTORY",
    });
    await expect(readdir(outside)).resolves.toEqual([]);
  },
);

async function writeVerifiedBytes(
  stream: import("node:stream").Writable,
): Promise<void> {
  stream.end("verified bytes");
  await finished(stream, { cleanup: true });
}
