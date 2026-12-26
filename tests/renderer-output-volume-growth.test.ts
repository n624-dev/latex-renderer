import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import {
  prepareRendererOutput,
  rendererLoopMinimumBytes,
} from "../deploy/scripts/prepare-renderer-output.mjs";

const mocks = vi.hoisted(() => ({
  command: vi.fn<(path: string, args: string[]) => string>(),
  statfs: vi.fn<(path: string) => unknown>(),
}));
vi.mock("node:child_process", () => ({ execFileSync: mocks.command }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const managed = (path: unknown) =>
    String(path).startsWith("/var/lib/latex-renderer-output");
  const directory = {
    uid: 0,
    nlink: 1,
    mode: 0o700,
    size: 264 * 1024 ** 2,
    isDirectory: () => true,
    isFile: () => true,
  };
  return {
    ...fs,
    mkdirSync: (path: string, options: object) =>
      managed(path) ? undefined : fs.mkdirSync(path, options),
    chmodSync: (path: string, mode: number) => {
      if (!managed(path)) fs.chmodSync(path, mode);
    },
    lstatSync: (path: string, options: object) =>
      managed(path) ? directory : fs.lstatSync(path, options),
    realpathSync: (path: string) =>
      managed(path) ? path : fs.realpathSync(path),
    readdirSync: (path: string) => (managed(path) ? [] : fs.readdirSync(path)),
    statfsSync: mocks.statfs,
  };
});

const image = "/var/lib/latex-renderer-output-volume/output.ext4";
const small = { bsize: 4096, blocks: 63_000, files: 4416 };
const requested = 3 * 1024 ** 3;
const needed = rendererLoopMinimumBytes(
  { blocks: requested / 4096, inodes: 2202 },
  { ...small, size: 264 * 1024 ** 2 },
);

beforeEach(() => {
  mocks.command.mockReset().mockImplementation((path, args) => {
    if (path.endsWith("/findmnt")) return "/dev/loop7";
    if (args.includes("BACK-FILE")) return image;
    return "";
  });
});

function prepare(freeBytes: number) {
  mocks.statfs.mockImplementation((path) =>
    path === "/var/lib/latex-renderer-output-volume"
      ? { bavail: Math.floor(freeBytes / 4096), bsize: 4096 }
      : small,
  );
  const scratch = mkdtempSync(join(tmpdir(), "renderer-output-growth-"));
  try {
    return prepareRendererOutput(
      {
        RENDERER_OUTPUT_MODE: "ext4-volume",
        MAX_OUTPUT_BYTES: String(requested),
      },
      {
        statePath: join(scratch, "state.json"),
        logger: { log: vi.fn(), warn: vi.fn() } as unknown as Console,
      },
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
const called = (tool: string) =>
  mocks.command.mock.calls.filter(([path]) => path.endsWith(tool));

it("grows an existing volume that is too small", () => {
  prepare(10 * 1024 ** 3);
  expect(called("/fallocate").map(([, args]) => args)).toEqual([
    ["-l", String(needed), image],
  ]);
  expect(called("/resize2fs")).toHaveLength(1);
});

it("keeps the volume and names the missing space when the host cannot hold it", () => {
  const state = prepare(1024 ** 3);
  expect(state).toMatchObject({
    backend: "unavailable",
    fallbackReason: expect.stringMatching(
      /^The managed output volume needs \d+ MiB of free space in /,
    ) as string,
  });
  expect(called("/fallocate")).toHaveLength(0);
  expect(called("/resize2fs")).toHaveLength(0);
  expect(called("/mkfs.ext4")).toHaveLength(0);
});
