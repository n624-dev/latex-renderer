import {
  lstat,
  rename,
  utimes,
  mkdtemp,
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  preflightArtifactSet,
  publishArtifactSet,
} from "../packages/client-core/src/artifact-transaction.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    utimes: vi.fn(actual.utimes),
    lstat: vi.fn(actual.lstat),
    open: vi.fn(actual.open),
  };
});
const actual =
  await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "artifact-platform-test-"));
  roots.push(root);
  const output = join(root, "out");
  await mkdir(output, { mode: 0o700 });
  await writeFile(join(output, "notes"), "keep");
  return { root, output };
}

it.each(process.platform === "win32" ? ["win32"] : [process.platform, "win32"])(
  "preflights existing and missing destinations without writes on %s",
  async (platform) => {
    const { root, output: existing } = await fixture();
    vi.stubGlobal("process", { ...process, platform });
    const missing = join(root, "new", "out");
    await preflightArtifactSet(existing);
    await preflightArtifactSet(missing);
    expect(await readdir(root)).toEqual(["out"]);
    expect(await readFile(join(existing, "notes"), "utf8")).toBe("keep");
    for (const output of [existing, missing]) {
      await publishArtifactSet(output, (stage) =>
        writeFile(join(stage, "job.json"), "{}"),
      );
      expect(await readFile(join(output, "job.json"), "utf8")).toBe("{}");
    }
  },
);

it("retries when the journal appears without an output switch", async () => {
  const { output } = await fixture();
  await publishArtifactSet(output, async (stage) => {
    const journal = join(stage, "..", "journal.json");
    await rename(journal, journal + ".part");
    let checks = 0;
    vi.mocked(lstat).mockImplementation(async (path, options) => {
      if (path === journal && ++checks === 1) {
        await rename(journal + ".part", journal);
        throw Object.assign(new Error("journal pending"), { code: "ENOENT" });
      }
      return actual.lstat(path, options);
    });
    await preflightArtifactSet(output);
    expect(checks).toBeGreaterThan(1);
  });
});

it.each(["ENOTSUP", "EIO"])(
  "handles %s during metadata restoration",
  async (code) => {
    const { output } = await fixture();
    const error = Object.assign(new Error(code), { code });
    vi.mocked(utimes).mockRejectedValueOnce(error);
    const result = publishArtifactSet(output, (stage) =>
      writeFile(join(stage, "job.json"), "{}"),
    );
    if (code === "EIO") await expect(result).rejects.toBe(error);
    else {
      await result;
      expect(await readFile(join(output, "job.json"), "utf8")).toBe("{}");
    }
  },
);

it.each(["switch", "cancel", "missing"])(
  "handles a %s during traversal",
  async (action) => {
    const { root, output } = await fixture();
    const controller = new AbortController();
    let visits = 0;
    vi.mocked(lstat).mockImplementation(async (path, options) => {
      const info = await actual.lstat(path, options);
      if (basename(String(path)) === "notes") {
        if (action === "cancel") controller.abort();
        else {
          visits++;
          if (action === "switch") {
            await rename(output, join(root, "old"));
            await mkdir(output, { mode: 0o700 });
          }
          throw Object.assign(new Error("directory switched"), {
            code: "ENOENT",
          });
        }
      }
      return info;
    });
    const result = preflightArtifactSet(output, controller.signal);
    if (action === "cancel")
      await expect(result).rejects.toMatchObject({ name: "AbortError" });
    else await result;
    if (action === "missing") expect(visits).toBe(3);
  },
);

describe("Windows artifact durability contract on every host", () => {
  it.each([false, true])(
    "requires writable file handles and preserves flush failures (failure: %s)",
    async (failFlush) => {
      const root = await mkdtemp(join(tmpdir(), "artifact-platform-test-"));
      roots.push(root);
      const output = join(root, ".render");
      await mkdir(output, { mode: 0o700 });
      await writeFile(join(output, "result.pdf"), "old-pdf");
      await writeFile(join(output, "notes.txt"), "user-notes");
      const actual =
        await vi.importActual<typeof import("node:fs/promises")>(
          "node:fs/promises",
        );
      vi.stubGlobal("process", { ...process, platform: "win32" });
      const handles: {
        name: string;
        flags: string | number | undefined;
        sync: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      }[] = [];
      vi.mocked(open).mockImplementation(async (path, flags, mode) => {
        const handle = await actual.open(path, flags, mode);
        if ((await handle.stat()).isDirectory()) {
          await handle.close();
          throw new Error("Windows directory fsync is unsupported");
        }
        const name = basename(String(path));
        const sync = handle.sync.bind(handle);
        const syncSpy = vi
          .spyOn(handle, "sync")
          .mockImplementation(async () => {
            // Linux permits fsync on read-only descriptors. Enforce the Windows
            // FlushFileBuffers GENERIC_WRITE requirement on every CI platform.
            if (flags === "r")
              throw Object.assign(new Error("read-only flush denied"), {
                code: "EPERM",
              });
            if (failFlush && name === "result.pdf")
              throw Object.assign(new Error("file flush failed"), {
                code: "EIO",
              });
            await sync();
          });
        handles.push({
          name,
          flags,
          sync: syncSpy,
          close: vi.spyOn(handle, "close"),
        });
        return handle;
      });

      const result = publishArtifactSet(output, async (stage) => {
        await writeFile(join(stage, "result.pdf"), "new-pdf");
      });
      if (failFlush) await expect(result).rejects.toThrow("file flush failed");
      else await result;
      expect(await readFile(join(output, "result.pdf"), "utf8")).toBe(
        failFlush ? "old-pdf" : "new-pdf",
      );
      expect(await readFile(join(output, "notes.txt"), "utf8")).toBe(
        "user-notes",
      );
      expect(await readdir(`${output}.latex-renderer-state`)).toEqual([]);
      expect(
        handles
          .filter(({ flags }) => flags === "r+")
          .map(({ name }) => name)
          .sort(),
      ).toEqual(["notes.txt", "result.pdf"]);
      for (const handle of handles) {
        expect(handle.sync).toHaveBeenCalledOnce();
        expect(handle.close).toHaveBeenCalledOnce();
      }
    },
  );
});
