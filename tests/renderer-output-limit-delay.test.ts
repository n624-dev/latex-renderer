import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkerConfig } from "../apps/renderer-worker/src/config.js";
import { outputVerifier } from "../apps/renderer-worker/src/docker.js";
import { PROJECT_LIMITS_DELAYED } from "../deploy/scripts/scoped-renderer-storage.mjs";

const read = vi.hoisted(() => vi.fn());
vi.mock("../apps/renderer-worker/src/renderer-output.js", async (original) => ({
  ...await original<typeof import("../apps/renderer-worker/src/renderer-output.js")>(),
  assertRendererOutputDisk: read,
}));

const effective = { byteLimitEffective: true, fileCountLimitEffective: true };
const delayed = () => {
  throw Object.assign(new Error("The renderer output project hard limits could not be read"), {
    code: PROJECT_LIMITS_DELAYED,
  });
};
let pool: string;
let directory: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance"] });
  pool = mkdtempSync(join(tmpdir(), "latex-renderer-limit-delay-"));
  directory = join(pool, "stage");
  mkdirSync(directory);
  read.mockReset().mockReturnValue(effective);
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
  });
}

it.each([
  ["a managed volume", delayed],
  ["operator storage", () => ({ byteLimitEffective: false, fileCountLimitEffective: false, limitsDelayed: true })],
])("keeps rendering on %s while a busy host delays the limits, for a bounded time", (_name, slow) => {
  const verify = verifier();
  read.mockImplementation(slow);
  vi.advanceTimersByTime(29_000);
  expect(verify).not.toThrow();

  read.mockReturnValue(effective).mockImplementation(() => effective);
  verify();
  read.mockImplementation(slow);
  vi.advanceTimersByTime(29_000);
  expect(verify).not.toThrow();
  vi.advanceTimersByTime(1_000);
  expect(verify).toThrow("hard limits could not be read");
});

it("stops at once when the limits change or cannot be verified", () => {
  const verify = verifier();
  read.mockReturnValue({ ...effective, byteLimitEffective: false });
  expect(verify).toThrow("enforcement changed");
  read.mockImplementation(() => { throw new Error("The renderer output project hard limits could not be read"); });
  expect(verify).toThrow("hard limits could not be read");
});

it("stops at once when the output directory is replaced during a delay", () => {
  const verify = verifier();
  read.mockImplementation(delayed);
  renameSync(directory, join(pool, "moved"));
  mkdirSync(directory);
  expect(verify).toThrow("identity or enforcement changed");
});
