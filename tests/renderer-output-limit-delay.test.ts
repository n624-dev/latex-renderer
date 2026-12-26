import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkerConfig } from "../apps/renderer-worker/src/config.js";
import {
  createOutputWorkspace,
  outputVerifier,
} from "../apps/renderer-worker/src/docker.js";
import { workerOutputHealth } from "../apps/renderer-worker/src/output-health.js";
import { PROJECT_LIMITS_DELAYED } from "../deploy/scripts/scoped-renderer-storage.mjs";

const { read, totals } = vi.hoisted(() => ({ read: vi.fn(), totals: vi.fn() }));
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  statfsSync: totals,
}));
vi.mock("../deploy/scripts/renderer-output-settings.mjs", async (original) => ({
  ...(await original<
    typeof import("../deploy/scripts/renderer-output-settings.mjs")
  >()),
  verifyRendererOutputQuota: read,
}));

const effective = { byteLimitEffective: true, fileCountLimitEffective: true };
const delayed = () => {
  throw Object.assign(
    new Error("The renderer output project hard limits could not be read"),
    {
      code: PROJECT_LIMITS_DELAYED,
    },
  );
};
let pool: string;
let directory: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance"] });
  pool = mkdtempSync(join(tmpdir(), "latex-renderer-limit-delay-"));
  directory = join(pool, "stage");
  mkdirSync(directory);
  read.mockReset().mockReturnValue(effective);
  totals.mockReset().mockReturnValue({ blocks: 10n, files: 40n });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(pool, { recursive: true, force: true });
});

function verifier() {
  const disk = { pool } as NonNullable<WorkerConfig["outputDisk"]>;
  return outputVerifier({ outputDisk: disk } as WorkerConfig, disk, directory, {
    protection: effective,
    identity: lstatSync(directory, { bigint: true }),
    totals: { blocks: 10n, files: 40n },
  });
}

it("keeps rendering while a busy host delays the limits, for a bounded time", () => {
  const verify = verifier();
  read.mockImplementation(delayed);
  vi.advanceTimersByTime(29_000);
  expect(verify).not.toThrow();

  read.mockImplementation(() => effective);
  verify();
  read.mockImplementation(delayed);
  vi.advanceTimersByTime(29_000);
  expect(verify).not.toThrow();
  vi.advanceTimersByTime(1_000);
  expect(verify).toThrow("hard limits could not be read");
});

it("stops at once when the limits change or cannot be verified", () => {
  const verify = verifier();
  read.mockReturnValue({ ...effective, byteLimitEffective: false });
  expect(verify).toThrow("configured hard quotas");
  read.mockImplementation(() => {
    throw new Error(
      "The renderer output project hard limits could not be read",
    );
  });
  expect(verify).toThrow("hard limits could not be read");
});

it("stops at once when the output directory is replaced during a delay", () => {
  const verify = verifier();
  read.mockImplementation(delayed);
  renameSync(directory, join(pool, "moved"));
  mkdirSync(directory);
  expect(verify).toThrow("identity or enforcement changed");
});

it.each([
  { blocks: 1000n, files: 40n },
  { blocks: 10n, files: 1000n },
])("stops at once when a limit is lifted during a delay", (lifted) => {
  const verify = verifier();
  read.mockImplementation(delayed);
  expect(verify).not.toThrow();
  totals.mockReturnValue(lifted);
  expect(verify).toThrow("enforcement changed");
});

it("keeps the last output state during a delay, for a bounded time", () => {
  const diagnostic = vi.fn();
  const health = workerOutputHealth({
    image: "fixture-image",
    storageRoot: "/unallocated",
    outputDisk: { blocks: 1, inodes: 2 },
    outputState: { backend: "ext4-loop", configuredMode: "ext4-volume" },
    diagnostic,
  });
  health.recordProbe();
  read.mockImplementation(delayed);
  vi.advanceTimersByTime(29_000);
  expect(health.select()).toBe("ext4-loop");
  expect(health.read()).toMatchObject({
    byteLimitEffective: true,
    lastVerification: { result: "verified" },
  });
  expect(diagnostic).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1_000);
  expect(health.select()).toBe("unavailable");
  expect(diagnostic).toHaveBeenCalledOnce();
});

it("tries a delayed read again before a stage starts, and then gives up", () => {
  const config = { outputDisk: { pool } } as WorkerConfig;
  read.mockImplementationOnce(delayed).mockImplementationOnce(delayed);
  expect(
    createOutputWorkspace(config, join(pool, "next")).protection,
  ).toMatchObject(effective);
  read.mockReset().mockImplementation(delayed);
  expect(() => createOutputWorkspace(config, join(pool, "last"))).toThrow(
    "could not be read",
  );
  expect(read).toHaveBeenCalledTimes(3);
});

it("reads the output totals before a stage starts", () => {
  const config = { outputDisk: { pool } } as WorkerConfig;
  expect(createOutputWorkspace(config, join(pool, "next")).totals).toEqual({
    blocks: 10n,
    files: 40n,
  });
  totals.mockImplementation(() => {
    throw new Error("pool unavailable");
  });
  expect(() => createOutputWorkspace(config, join(pool, "last"))).toThrow(
    "pool unavailable",
  );
});
