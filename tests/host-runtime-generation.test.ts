import {
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { holdGeneration } from "./fixtures/hold-generation.js";
import {
  cleanGenerations,
  waitForUpdateManagerSocket,
} from "../deploy/scripts/refresh-host-runtime.mjs";
import {
  isHostRuntimeGeneration,
  replaceHostRuntimeLink,
  stageHostRuntime,
} from "../deploy/scripts/host-runtime-generation.mjs";

it.skipIf(process.getuid === undefined)(
  "stages both verified executables before publishing a generation and switches both with one link",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "host-runtime-generation-"));
    try {
      const source = join(directory, "apt");
      const root = join(directory, "managed");
      const node = join(source, "bin", "node");
      const corepack = join(source, "corepack", "dist", "corepack.js");
      await mkdir(join(source, "bin"), { recursive: true, mode: 0o755 });
      await mkdir(join(source, "corepack", "dist"), {
        recursive: true,
        mode: 0o755,
      });
      await mkdir(root, { mode: 0o755 });
      await writeFile(node, "candidate Node.js", { mode: 0o755 });
      await writeFile(corepack, "candidate Corepack", { mode: 0o644 });
      const options = {
        root,
        library: source,
        nodeVersion: "26.13.1",
        corepackVersion: "0.34.6",
        owner: process.getuid?.() ?? -1,
      };
      await replaceHostRuntimeLink(join(root, "active"), ".");
      await expect(
        stageHostRuntime({
          ...options,
          verify() {
            throw new Error("failed probe");
          },
        }),
      ).rejects.toThrow("failed probe");
      expect(await readdir(root)).toEqual(["active"]);
      expect(await readlink(join(root, "active"))).toBe(".");

      let pending = false;
      await expect(
        stageHostRuntime({
          ...options,
          beforeChange() {
            if (pending) throw new Error("transaction pending");
            return Promise.resolve();
          },
          verify() {
            pending = true;
          },
        }),
      ).rejects.toThrow("transaction pending");
      expect(await readdir(root)).toEqual(["active"]);

      const generation = await stageHostRuntime({
        ...options,
        async verify(files) {
          expect(await readFile(files.node, "utf8")).toBe("candidate Node.js");
          expect(await readFile(files.corepack, "utf8")).toBe(
            "candidate Corepack",
          );
        },
      });
      expect(isHostRuntimeGeneration(generation)).toBe(true);
      expect(isHostRuntimeGeneration("../outside")).toBe(false);
      await replaceHostRuntimeLink(join(root, "active"), generation);
      expect(await readFile(join(root, "active", "bin", "node"), "utf8")).toBe(
        "candidate Node.js",
      );
      expect(
        await readFile(
          join(root, "active", "corepack", "dist", "corepack.js"),
          "utf8",
        ),
      ).toBe("candidate Corepack");
      await replaceHostRuntimeLink(join(root, "active"), ".");
      expect(await readlink(join(root, "active"))).toBe(".");

      await symlink(node, join(source, "bin", "untrusted-link"));
      await expect(
        stageHostRuntime({
          ...options,
          nodeVersion: "26.13.2",
          verify() {
            throw new Error("must not run");
          },
        }),
      ).rejects.toThrow("Untrusted file");
      expect((await readdir(root)).sort()).toEqual(["active", generation]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("checks the service before each socket poll and stops as soon as it is ready", async () => {
  const systemctl = vi.fn();
  const inspect = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ isSocket: () => false })
    .mockResolvedValueOnce({ isSocket: () => true });
  const sleep = vi.fn(async () => {});
  await waitForUpdateManagerSocket({ systemctl, inspect, sleep });
  expect(systemctl).toHaveBeenCalledTimes(3);
  expect(systemctl).toHaveBeenCalledWith("/usr/bin/systemctl", [
    "is-active",
    "--quiet",
    "latex-renderer-update-manager.service",
  ]);
  expect(inspect).toHaveBeenCalledWith(
    "/run/latex-renderer/update-manager.sock",
  );
  expect(sleep.mock.calls).toEqual([[1000], [1000]]);
  systemctl.mockImplementation(() => {
    throw new Error("inactive");
  });
  await expect(
    waitForUpdateManagerSocket({ systemctl, inspect, sleep }),
  ).rejects.toThrow("service stopped");
  expect(inspect).toHaveBeenCalledTimes(3);
});

it("limits Update Manager readiness to 30 attempts with no final sleep", async () => {
  const systemctl = vi.fn();
  const sleep = vi.fn(async () => {});
  await expect(
    waitForUpdateManagerSocket({
      systemctl,
      sleep,
      inspect: () => Promise.resolve(undefined),
    }),
  ).rejects.toThrow("after 30 attempts");
  expect(systemctl).toHaveBeenCalledTimes(30);
  expect(sleep).toHaveBeenCalledTimes(29);
});

it.skipIf(process.platform !== "linux")(
  "defers collection of a running tool generation",
  async () => {
    const app = await mkdtemp(join(tmpdir(), "runtime-retention-"));
    try {
      const root = join(app, "host-runtime");
      const id = "node-24.20.0-corepack-0.34.6";
      await mkdir(join(root, id), { recursive: true, mode: 0o755 });
      const lock = await holdGeneration(app, join(root, id));
      try {
        await cleanGenerations([], root, process.getuid?.());
        expect(await readdir(root)).toEqual([id]);
      } finally {
        await lock.close();
      }
      await cleanGenerations([], root, process.getuid?.());
      expect(await readdir(root)).toEqual([]);
    } finally {
      await rm(app, { recursive: true, force: true });
    }
  },
);
