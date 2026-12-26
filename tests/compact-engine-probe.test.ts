import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { probeCompactEngine } from "../deploy/ci/compact-application-idle.mjs";
import { idleContainerEngine } from "../deploy/scripts/idle-container-engine.mjs";
import { acquireEngineLock } from "../deploy/scripts/on-demand-engine.mjs";

const image = `sha256:${"a".repeat(64)}`;
const compact = {
  RENDERER_RUNTIME_MODE: "compact",
  WORKER_IDLE_ENABLED: "true",
  HTTP_IDLE_ENABLED: "true",
};

it("runs the CI sandbox probe only while a shared engine lease is held", async () => {
  const events: string[] = [];
  const prepare = vi.fn(() => {
    events.push("lease");
    return Promise.resolve({
      release: () => {
        events.push("release");
        return Promise.resolve();
      },
    });
  });
  const command = vi.fn((file: string, args: string[]) => {
    events.push("probe");
    expect([file, ...args]).toEqual([
      "/usr/bin/env",
      "COMPACT_PROBE_ENGINE=docker",
      "/bin/sh",
      "/opt/latex-renderer/current/experiments/compact-runtime/probe.sh",
      image,
    ]);
    return "container_memory_peak_bytes=1024\n";
  });
  await expect(
    probeCompactEngine(image, compact, { prepare, command }),
  ).resolves.toBe("container_memory_peak_bytes=1024\n");
  expect(events).toEqual(["lease", "probe", "release"]);

  events.length = 0;
  command.mockImplementationOnce(() => {
    events.push("probe");
    throw new Error("probe failed");
  });
  await expect(
    probeCompactEngine(image, compact, { prepare, command }),
  ).rejects.toThrow("probe failed");
  expect(events).toEqual(["lease", "probe", "release"]);
});

it("refuses to run the compact probe outside compact mode", async () => {
  const prepare = vi.fn();
  const command = vi.fn();
  await expect(
    probeCompactEngine(
      image,
      { RENDERER_RUNTIME_MODE: "classic" },
      { prepare, command },
    ),
  ).rejects.toThrow("Engine probe requires compact mode");
  expect(prepare).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
});

it.skipIf(process.platform !== "linux")(
  "keeps idle collection from stopping the engine while the probe runs",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "engine-lease-"));
    const path = join(directory, "engine.lock");
    writeFileSync(path, "", { mode: 0o640 });
    try {
      const engineCommand = vi.fn(() => "");
      const collect = () =>
        idleContainerEngine({
          environment: {
            ...compact,
            DATABASE_PATH: join(directory, "missing.sqlite3"),
          },
          acquireMutation: () =>
            Promise.resolve({ release: () => Promise.resolve() }),
          acquireEngine: () => acquireEngineLock({ path, exclusive: true }),
          command: engineCommand,
          service: () =>
            "LoadState=loaded\nActiveState=inactive\nResult=success\n",
        });
      let during: unknown;
      await probeCompactEngine(image, compact, {
        prepare: () => acquireEngineLock({ path }),
        command: async () => {
          // The real collector cannot take its exclusive lock mid-probe.
          during = await collect();
          return "container_memory_peak_bytes=1\n";
        },
      });
      expect(during).toEqual({ state: "busy" });
      expect(engineCommand).not.toHaveBeenCalled();
      // After the probe the lease is gone, so collection takes the engine lock
      // and goes on to read the queue (absent in this fixture).
      await expect(collect()).rejects.toThrow("unable to open database file");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it("queries leftover job containers in the lifecycle check under the engine lease", () => {
  const source = readFileSync("deploy/ci/compact-job-lifecycle.py", "utf8");
  expect(source).toContain("engine.withScopedContainerEngine(");
  expect(source).toContain(
    'engine_command(fixture.source, ["ps", "-aq", "--filter"',
  );
  // No Docker client call bypasses the lease.
  expect(source).not.toMatch(/"\/usr\/bin\/docker", "ps"/);
  expect(source).not.toContain("docker.sock");
  // The helper's own limit covers the longest lease wait and the command.
  expect(source).toContain(
    "ENGINE_COMMAND_TIMEOUT = 120 + 120 + 30 + 120 + 30",
  );
  expect(source).toContain("timeout=ENGINE_COMMAND_TIMEOUT)");
});
