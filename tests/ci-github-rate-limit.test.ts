import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  githubRateLimitGate,
  legacyApplyGitHubCalls,
  legacyRateLimitThreshold,
  requireAppliedOperation,
} from "../deploy/ci/installed-update-apply.mjs";

const historical = {
  version: "1.3.4",
  tag: "v1.3.4",
  commit: "a".repeat(40),
};
const refused = "GitHub release lookup failed: HTTP 403";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

type Outcome = { status: "failed" | "succeeded"; error?: string };
type Core = { remaining: number; reset: number; limit?: number };

async function harness({
  outcomes,
  cores,
  start = 1_800_000_000_000,
  maxWaitMs,
}: {
  outcomes: Outcome[];
  cores: Core[];
  start?: number;
  maxWaitMs?: number;
}) {
  const root = await mkdtemp(join(tmpdir(), "ci-rate-limit-"));
  roots.push(root);
  let clock = start;
  const applies: string[] = [];
  const call = vi.fn(async (path: string, payload?: unknown) => {
    if (path === "/v1/apply") {
      expect(payload).toEqual({ version: historical.version });
      const outcome = outcomes[applies.length];
      if (!outcome) throw new Error("Unexpected extra apply");
      const id = `updop_${applies.length + 1}`;
      applies.push(id);
      await writeFile(
        join(root, `${id}.json`),
        JSON.stringify({
          id,
          type: "apply",
          requestedVersion: historical.version,
          status: outcome.status,
          error: outcome.status === "failed" ? outcome.error : null,
          finishedAt: new Date(clock).toISOString(),
        }),
      );
      return { id };
    }
    if (path === "/v1/state") {
      const last = applies.at(-1) ?? null;
      const failed = outcomes[applies.length - 1]?.status === "failed";
      return {
        activeOperationId: null,
        lastOperationId: last,
        lastError: failed ? outcomes[applies.length - 1]?.error : null,
      };
    }
    throw new Error(`Unexpected controller path ${path}`);
  });
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const fetch = vi.fn((input: string, init?: RequestInit) => {
    requests.push({
      url: input,
      headers: { ...(init?.headers as Record<string, string>) },
    });
    const core = cores[requests.length - 1];
    if (!core)
      return Promise.reject(new Error("Unexpected extra rate limit lookup"));
    return Promise.resolve(
      Response.json({ resources: { core: { limit: 60, ...core } } }),
    );
  });
  const sleep = vi.fn((ms: number) => {
    clock += ms;
    return Promise.resolve();
  });
  const log = vi.fn<(entry: Record<string, unknown>) => void>();
  const rateLimit = githubRateLimitGate({
    fetch: fetch as unknown as typeof globalThis.fetch,
    now: () => clock,
    sleep,
    log,
    ...(maxWaitMs === undefined ? {} : { maxWaitMs }),
  });
  const run = () =>
    requireAppliedOperation({
      call,
      release: historical,
      operationsRoot: root,
      wait: async () => {},
      timeoutMs: 60_000,
      rateLimit,
    });
  const seconds = (offsetMs: number) => Math.floor((start + offsetMs) / 1000);
  return { run, applies, requests, sleep, log, seconds, start };
}

it("counts the unauthenticated GitHub reads one legacy apply makes", async () => {
  expect(legacyApplyGitHubCalls).toBe(6);
  expect(legacyRateLimitThreshold).toBeGreaterThanOrEqual(
    legacyApplyGitHubCalls,
  );
  const driver = await readFile("deploy/ci/update-e2e.mjs", "utf8");
  expect(driver).toMatch(
    /release: historical,\s*timeoutMs: 35 \* 60_000,\s*rateLimit: githubRateLimitGate\(\),/,
  );
  expect(driver.match(/rateLimit:/g)).toHaveLength(1);
});

it("waits for the reset before an apply the remaining budget cannot cover", async () => {
  const start = 1_800_000_000_000;
  const reset = Math.floor((start + 600_000) / 1000);
  const t = await harness({
    start,
    outcomes: [{ status: "succeeded" }],
    cores: [{ remaining: legacyRateLimitThreshold - 1, reset }],
  });
  await expect(t.run()).resolves.toMatchObject({
    operation: { id: "updop_1", status: "succeeded" },
  });
  expect(t.applies).toEqual(["updop_1"]);
  expect(t.requests).toHaveLength(1);
  expect(t.requests[0]?.url).toBe("https://api.github.com/rate_limit");
  expect(Object.keys(t.requests[0]?.headers ?? {})).not.toContain(
    "Authorization",
  );
  const waitMs = reset * 1000 + 5_000 - start;
  expect(t.sleep).toHaveBeenCalledExactlyOnceWith(waitMs);
  expect(t.log).toHaveBeenCalledExactlyOnceWith({
    event: "ci.github_rate_limit.preflight_wait",
    tag: historical.tag,
    remaining: legacyRateLimitThreshold - 1,
    limit: 60,
    reset: new Date(reset * 1000).toISOString(),
    waitMs,
  });
});

it("applies at once while the budget covers one apply", async () => {
  const t = await harness({
    outcomes: [{ status: "succeeded" }],
    cores: [{ remaining: legacyRateLimitThreshold, reset: 1_800_000_100 }],
  });
  await expect(t.run()).resolves.toBeDefined();
  expect(t.sleep).not.toHaveBeenCalled();
  expect(t.log).not.toHaveBeenCalled();
});

it.each([refused, "GitHub release lookup failed: HTTP 429"])(
  "retries once after the reset when %s comes with a spent budget",
  async (error) => {
    const t = await harness({
      outcomes: [{ status: "failed", error }, { status: "succeeded" }],
      cores: [
        { remaining: 60, reset: 1_800_000_100 },
        { remaining: 0, reset: 1_800_000_900 },
      ],
    });
    await expect(t.run()).resolves.toMatchObject({
      operation: { id: "updop_2", status: "succeeded" },
    });
    expect(t.applies).toEqual(["updop_1", "updop_2"]);
    const waitMs = 1_800_000_900_000 + 5_000 - t.start;
    expect(t.sleep).toHaveBeenCalledExactlyOnceWith(waitMs);
    expect(t.log.mock.calls.map(([entry]) => entry)).toEqual([
      {
        event: "ci.github_rate_limit.retry_wait",
        tag: historical.tag,
        operationId: "updop_1",
        remaining: 0,
        limit: 60,
        reset: new Date(1_800_000_900_000).toISOString(),
        waitMs,
      },
      {
        event: "ci.github_rate_limit.retry",
        tag: historical.tag,
        failedOperationId: "updop_1",
        operationId: "updop_2",
      },
    ]);
  },
);

it("fails a refused lookup at once while the budget is not spent", async () => {
  const t = await harness({
    outcomes: [{ status: "failed", error: refused }],
    cores: [
      { remaining: 60, reset: 1_800_000_100 },
      { remaining: 40, reset: 1_800_000_900 },
    ],
  });
  await expect(t.run()).rejects.toThrow(
    `Installed Updater apply updop_1 failed for v1.3.4: ${refused}.`,
  );
  expect(t.applies).toEqual(["updop_1"]);
  expect(t.requests).toHaveLength(2);
  expect(t.sleep).not.toHaveBeenCalled();
});

it("fails a refused lookup when the budget cannot be confirmed", async () => {
  const t = await harness({
    outcomes: [{ status: "failed", error: refused }],
    cores: [{ remaining: 60, reset: 1_800_000_100 }],
  });
  await expect(t.run()).rejects.toThrow(refused);
  expect(t.applies).toEqual(["updop_1"]);
  expect(t.log).toHaveBeenCalledWith(
    expect.objectContaining({ event: "ci.github_rate_limit.unavailable" }),
  );
});

it.each([
  "GitHub release tag lookup failed: HTTP 403",
  "GitHub attestation lookup failed: HTTP 403",
  "GitHub release lookup failed: HTTP 404",
  `${refused} after staging`,
  "Release bundle SHA-256 does not match the immutable GitHub asset digest",
  "Privileged Update Manager helper exited with code 1: GitHub request failed: HTTP 403",
])("does not retry %s even with a spent budget", async (error) => {
  const t = await harness({
    outcomes: [{ status: "failed", error }],
    cores: [
      { remaining: 60, reset: 1_800_000_100 },
      { remaining: 0, reset: 1_800_000_900 },
    ],
  });
  await expect(t.run()).rejects.toThrow(error);
  expect(t.applies).toEqual(["updop_1"]);
  expect(t.requests).toHaveLength(1);
  expect(t.sleep).not.toHaveBeenCalled();
});

it("fails clearly when the reset is beyond the wait bound", async () => {
  const start = 1_800_000_000_000;
  const t = await harness({
    start,
    maxWaitMs: 65 * 60_000,
    outcomes: [{ status: "succeeded" }],
    cores: [{ remaining: 0, reset: Math.floor((start + 66 * 60_000) / 1000) }],
  });
  await expect(t.run()).rejects.toThrow(
    /resets at .* beyond the 3900000 ms bound for v1\.3\.4 \(remaining 0, need 8\)/,
  );
  expect(t.applies).toEqual([]);
  expect(t.sleep).not.toHaveBeenCalled();
});

it("counts the preflight wait against the bound of the retry wait", async () => {
  const start = 1_800_000_000_000;
  const t = await harness({
    start,
    maxWaitMs: 65 * 60_000,
    outcomes: [{ status: "failed", error: refused }],
    cores: [
      { remaining: 0, reset: Math.floor((start + 40 * 60_000) / 1000) },
      { remaining: 0, reset: Math.floor((start + 70 * 60_000) / 1000) },
    ],
  });
  await expect(t.run()).rejects.toThrow(/already waited, beyond the/);
  expect(t.applies).toEqual(["updop_1"]);
  expect(t.sleep).toHaveBeenCalledOnce();
});

it("issues only one retry when the new apply is refused again", async () => {
  const t = await harness({
    outcomes: [
      { status: "failed", error: refused },
      { status: "failed", error: refused },
    ],
    cores: [
      { remaining: 60, reset: 1_800_000_100 },
      { remaining: 0, reset: 1_800_000_900 },
    ],
  });
  await expect(t.run()).rejects.toThrow(
    `Installed Updater apply updop_2 failed for v1.3.4: ${refused}.`,
  );
  expect(t.applies).toEqual(["updop_1", "updop_2"]);
  expect(t.requests).toHaveLength(2);
  expect(t.sleep).toHaveBeenCalledOnce();
});
