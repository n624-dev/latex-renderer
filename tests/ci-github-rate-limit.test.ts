import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  githubRateLimitGate,
  installedController,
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
const epoch = 1_800_000_000_000;
const at = (offsetMs: number) => Math.floor((epoch + offsetMs) / 1000);
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

type Outcome =
  | { status: "failed"; error: string }
  | { status: "succeeded" }
  | { status: "busy" };
type Core = { remaining: number; reset: number; limit?: number };
type Rate =
  | { core: Core; dateOffsetMs?: number }
  | { status: number }
  | { body: unknown };
type State = { activeOperationId?: string | null; lastOperationId?: string };

function lockBusy() {
  return Object.assign(
    new Error(
      "Controller /v1/apply returned HTTP 409: Another application or TeX environment mutation is already running",
    ),
    { status: 409, code: "MUTATION_LOCK_BUSY" },
  );
}

async function harness({
  outcomes,
  rates,
  states = [],
  maxWaitMs,
  lockBusyRetryMs,
}: {
  outcomes: Outcome[];
  rates: Rate[];
  states?: State[];
  maxWaitMs?: number;
  lockBusyRetryMs?: number;
}) {
  const root = await mkdtemp(join(tmpdir(), "ci-rate-limit-"));
  roots.push(root);
  let clock = epoch;
  let posts = 0;
  let stateReads = 0;
  const applies: string[] = [];
  const call = vi.fn(async (path: string, payload?: unknown) => {
    if (path === "/v1/apply") {
      expect(payload).toEqual({ version: historical.version });
      const outcome = outcomes[posts++];
      if (!outcome) throw new Error("Unexpected extra apply");
      if (outcome.status === "busy") throw lockBusy();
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
      const scripted = states[stateReads++] ?? {};
      return {
        activeOperationId: null,
        lastOperationId: applies.at(-1) ?? null,
        lastError: null,
        ...scripted,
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
    const rate = rates[requests.length - 1];
    if (!rate)
      return Promise.reject(new Error("Unexpected extra rate limit lookup"));
    if ("status" in rate)
      return Promise.resolve(Response.json({}, { status: rate.status }));
    if ("body" in rate) return Promise.resolve(Response.json(rate.body));
    const headers: Record<string, string> =
      rate.dateOffsetMs === undefined
        ? {}
        : { date: new Date(clock + rate.dateOffsetMs).toUTCString() };
    return Promise.resolve(
      Response.json(
        { resources: { core: { limit: 60, ...rate.core } } },
        { headers },
      ),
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
      sleep,
      ...(lockBusyRetryMs === undefined ? {} : { lockBusyRetryMs }),
    });
  const events = () => log.mock.calls.map(([entry]) => entry.event);
  return { run, applies, requests, sleep, log, events, call };
}

const spent = (offsetMs = 900_000): Rate => ({
  core: { remaining: 0, reset: at(offsetMs) },
});
const full = (offsetMs = 3_600_000): Rate => ({
  core: { remaining: 60, reset: at(offsetMs) },
});

it("counts the unauthenticated GitHub reads one legacy apply makes", async () => {
  expect(legacyApplyGitHubCalls).toBe(6);
  expect(legacyRateLimitThreshold).toBe(legacyApplyGitHubCalls + 2);
  const source = await readFile("deploy/ci/installed-update-apply.mjs", "utf8");
  expect(source).toContain("gh attestation verify --bundle");
  const driver = await readFile("deploy/ci/update-e2e.mjs", "utf8");
  expect(driver).toMatch(
    /release: historical,\s*timeoutMs: 35 \* 60_000,\s*rateLimit: githubRateLimitGate\(\),[^}]*lockBusyRetryMs: 60_000,/,
  );
  expect(driver.match(/rateLimit:/g)).toHaveLength(1);
});

it("waits for the reset before an apply the remaining budget cannot cover", async () => {
  const reset = at(600_000);
  const t = await harness({
    outcomes: [{ status: "succeeded" }],
    rates: [{ core: { remaining: legacyRateLimitThreshold - 1, reset } }],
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
  const waitMs = reset * 1000 + 5_000 - epoch;
  expect(t.sleep).toHaveBeenCalledExactlyOnceWith(waitMs);
  expect(t.log).toHaveBeenCalledExactlyOnceWith({
    event: "ci.github_rate_limit.preflight_wait",
    tag: historical.tag,
    remaining: legacyRateLimitThreshold - 1,
    limit: 60,
    reset: new Date(reset * 1000).toISOString(),
    skewMs: 0,
    waitMs,
  });
});

it("applies at once while the budget covers one apply", async () => {
  const t = await harness({
    outcomes: [{ status: "succeeded" }],
    rates: [{ core: { remaining: legacyRateLimitThreshold, reset: at(1000) } }],
  });
  await expect(t.run()).resolves.toBeDefined();
  expect(t.sleep).not.toHaveBeenCalled();
  expect(t.log).not.toHaveBeenCalled();
});

it.each([
  [30_000, "ahead of"],
  [-30_000, "behind"],
])(
  "uses GitHub's Date header when its clock is %i ms %s the runner",
  async (dateOffsetMs) => {
    const reset = at(600_000);
    const t = await harness({
      outcomes: [{ status: "succeeded" }],
      rates: [{ core: { remaining: 0, reset }, dateOffsetMs }],
    });
    await expect(t.run()).resolves.toBeDefined();
    const waitMs = reset * 1000 + 5_000 - (epoch + dateOffsetMs);
    expect(t.sleep).toHaveBeenCalledExactlyOnceWith(waitMs);
    expect(t.log).toHaveBeenCalledWith(
      expect.objectContaining({ skewMs: dateOffsetMs, waitMs }),
    );
  },
);

it("does not wait when the reset is already past", async () => {
  const t = await harness({
    outcomes: [{ status: "succeeded" }],
    rates: [{ core: { remaining: 0, reset: at(-60_000) } }],
  });
  await expect(t.run()).resolves.toBeDefined();
  expect(t.sleep).toHaveBeenCalledExactlyOnceWith(0);
  expect(t.log).toHaveBeenCalledWith(expect.objectContaining({ waitMs: 0 }));
});

it.each([
  ["a non-OK response", { status: 500 }],
  ["a refused read", { status: 403 }],
  ["a body without core", { body: { resources: {} } }],
  [
    "a negative remaining",
    { body: { resources: { core: { remaining: -1, reset: at(1000) } } } },
  ],
  [
    "a fractional remaining",
    { body: { resources: { core: { remaining: 1.5, reset: at(1000) } } } },
  ],
  [
    "a fractional reset",
    { body: { resources: { core: { remaining: 0, reset: 1.5 } } } },
  ],
  [
    "a zero reset",
    { body: { resources: { core: { remaining: 0, reset: 0 } } } },
  ],
] as [string, Rate][])(
  "proceeds without waiting after %s from /rate_limit",
  async (_name, rate) => {
    const t = await harness({
      outcomes: [{ status: "succeeded" }],
      rates: [rate],
    });
    await expect(t.run()).resolves.toBeDefined();
    expect(t.applies).toEqual(["updop_1"]);
    expect(t.sleep).not.toHaveBeenCalled();
    expect(t.events()).toEqual(["ci.github_rate_limit.unavailable"]);
  },
);

it.each([refused, "GitHub release lookup failed: HTTP 429"])(
  "retries once after the reset when %s comes with a spent budget",
  async (error) => {
    const t = await harness({
      outcomes: [{ status: "failed", error }, { status: "succeeded" }],
      rates: [full(), spent(), full()],
    });
    await expect(t.run()).resolves.toMatchObject({
      operation: { id: "updop_2", status: "succeeded" },
    });
    expect(t.applies).toEqual(["updop_1", "updop_2"]);
    const waitMs = at(900_000) * 1000 + 5_000 - epoch;
    expect(t.sleep).toHaveBeenCalledExactlyOnceWith(waitMs);
    expect(t.log.mock.calls.map(([entry]) => entry)).toEqual([
      {
        event: "ci.github_rate_limit.retry_wait",
        tag: historical.tag,
        operationId: "updop_1",
        remaining: 0,
        limit: 60,
        reset: new Date(at(900_000) * 1000).toISOString(),
        skewMs: 0,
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

it("waits again when the renewed window is already spent", async () => {
  const t = await harness({
    outcomes: [{ status: "failed", error: refused }, { status: "succeeded" }],
    rates: [full(), spent(600_000), spent(1_200_000)],
  });
  await expect(t.run()).resolves.toBeDefined();
  expect(t.applies).toEqual(["updop_1", "updop_2"]);
  expect(t.sleep).toHaveBeenCalledTimes(2);
  expect(t.events()).toEqual([
    "ci.github_rate_limit.retry_wait",
    "ci.github_rate_limit.recheck_wait",
    "ci.github_rate_limit.retry",
  ]);
});

it("fails a refused lookup at once while the budget is not spent", async () => {
  const t = await harness({
    outcomes: [{ status: "failed", error: refused }],
    rates: [full(), { core: { remaining: 40, reset: at(900_000) } }],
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
    rates: [full(), { status: 403 }],
  });
  await expect(t.run()).rejects.toThrow(refused);
  expect(t.applies).toEqual(["updop_1"]);
  expect(t.events()).toEqual(["ci.github_rate_limit.unavailable"]);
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
    rates: [full(), spent()],
  });
  await expect(t.run()).rejects.toThrow(error);
  expect(t.applies).toEqual(["updop_1"]);
  expect(t.requests).toHaveLength(1);
  expect(t.sleep).not.toHaveBeenCalled();
});

it("fails clearly when the reset is beyond the wait bound", async () => {
  const t = await harness({
    maxWaitMs: 65 * 60_000,
    outcomes: [{ status: "succeeded" }],
    rates: [spent(66 * 60_000)],
  });
  await expect(t.run()).rejects.toThrow(
    /resets at .* beyond the 3900000 ms bound for v1\.3\.4 \(remaining 0, need 8\)/,
  );
  expect(t.applies).toEqual([]);
  expect(t.sleep).not.toHaveBeenCalled();
});

it("names the failed apply when the retry wait exceeds the bound", async () => {
  const t = await harness({
    maxWaitMs: 65 * 60_000,
    outcomes: [{ status: "failed", error: refused }],
    rates: [spent(40 * 60_000), spent(70 * 60_000)],
  });
  await expect(t.run()).rejects.toThrow(
    /already waited, beyond the 3900000 ms bound for v1\.3\.4 after rate-limited apply updop_1/,
  );
  expect(t.applies).toEqual(["updop_1"]);
  expect(t.sleep).toHaveBeenCalledOnce();
});

it("issues only one retry when the new apply is refused again", async () => {
  const t = await harness({
    outcomes: [
      { status: "failed", error: refused },
      { status: "failed", error: refused },
    ],
    rates: [full(), spent(), full()],
  });
  await expect(t.run()).rejects.toThrow(
    `Installed Updater apply updop_2 failed for v1.3.4: ${refused}.`,
  );
  expect(t.applies).toEqual(["updop_1", "updop_2"]);
  expect(t.requests).toHaveLength(3);
  expect(t.sleep).toHaveBeenCalledOnce();
});

it("waits for the controller to report the failed apply idle", async () => {
  const t = await harness({
    outcomes: [{ status: "failed", error: refused }, { status: "succeeded" }],
    rates: [full(), spent(), full()],
    states: [
      { activeOperationId: "updop_1", lastOperationId: "updop_1" },
      { activeOperationId: "updop_1", lastOperationId: "updop_1" },
    ],
  });
  await expect(t.run()).resolves.toBeDefined();
  expect(t.applies).toEqual(["updop_1", "updop_2"]);
  expect(
    t.call.mock.calls.filter(([path]) => path === "/v1/state").length,
  ).toBeGreaterThanOrEqual(3);
});

it("refuses to retry when another operation started after the failed apply", async () => {
  const t = await harness({
    outcomes: [{ status: "failed", error: refused }],
    rates: [full(), spent(), full()],
    states: [{ activeOperationId: "updop_other", lastOperationId: "updop_other" }],
  });
  await expect(t.run()).rejects.toThrow(
    "Another operation started after the rate-limited apply",
  );
  expect(t.applies).toEqual(["updop_1"]);
});

it("stops waiting for an apply the controller keeps reporting active", async () => {
  const t = await harness({
    outcomes: [{ status: "failed", error: refused }],
    rates: [full(), spent(), full()],
    states: Array.from({ length: 30 }, () => ({
      activeOperationId: "updop_1",
      lastOperationId: "updop_1",
    })),
  });
  await expect(t.run()).rejects.toThrow(
    "Controller still reports rate-limited apply updop_1 as active",
  );
  expect(t.applies).toEqual(["updop_1"]);
});

it("repeats only the retry request while the mutation lock is still held", async () => {
  const t = await harness({
    outcomes: [
      { status: "failed", error: refused },
      { status: "busy" },
      { status: "busy" },
      { status: "succeeded" },
    ],
    rates: [full(), spent(), full()],
  });
  await expect(t.run()).resolves.toMatchObject({
    operation: { id: "updop_2" },
  });
  expect(t.applies).toEqual(["updop_1", "updop_2"]);
  expect(t.sleep.mock.calls.slice(1)).toEqual([[1000], [2000]]);
  expect(t.events()).toEqual([
    "ci.github_rate_limit.retry_wait",
    "ci.update_apply.lock_busy_wait",
    "ci.update_apply.lock_busy_wait",
    "ci.github_rate_limit.retry",
  ]);
});

it("fails the retry when the mutation lock stays held past its bound", async () => {
  const t = await harness({
    outcomes: [
      { status: "failed", error: refused },
      ...Array.from({ length: 20 }, () => ({ status: "busy" as const })),
    ],
    rates: [full(), spent(), full()],
  });
  await expect(t.run()).rejects.toThrow("HTTP 409");
  expect(t.applies).toEqual(["updop_1"]);
  const lockWaits = t.sleep.mock.calls.slice(1).map(([ms]) => ms);
  expect(lockWaits.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(
    60_000,
  );
  expect(t.events().at(-1)).toBe("ci.github_rate_limit.retry_failed");
  expect(t.log).toHaveBeenLastCalledWith(
    expect.objectContaining({
      failedOperationId: "updop_1",
      error: expect.stringContaining("HTTP 409") as unknown,
    }),
  );
});

it("repeats the first legacy apply request only when its lock retry is enabled", async () => {
  const enabled = await harness({
    outcomes: [{ status: "busy" }, { status: "succeeded" }],
    rates: [full()],
    lockBusyRetryMs: 60_000,
  });
  await expect(enabled.run()).resolves.toBeDefined();
  expect(enabled.sleep).toHaveBeenCalledExactlyOnceWith(1000);

  const disabled = await harness({
    outcomes: [{ status: "busy" }, { status: "succeeded" }],
    rates: [full()],
  });
  await expect(disabled.run()).rejects.toThrow("HTTP 409");
  expect(disabled.applies).toEqual([]);
});

it("keeps the controller's error code and HTTP status on a refused request", async () => {
  const root = await mkdtemp(join(tmpdir(), "ci-rate-limit-"));
  roots.push(root);
  const socketPath = relative(process.cwd(), join(root, "controller.sock"));
  const tokenPath = join(root, "token");
  await writeFile(tokenPath, "secret".repeat(8));
  const controller = createServer((_req, res) => {
    res.writeHead(409).end(
      JSON.stringify({
        error: { code: "MUTATION_LOCK_BUSY", message: "busy" },
      }),
    );
  });
  await once(controller.listen(socketPath), "listening");
  try {
    const call = await installedController({ socketPath, tokenPath });
    await expect(
      call("/v1/apply", { version: historical.version }, 202),
    ).rejects.toMatchObject({
      message: "Controller /v1/apply returned HTTP 409: busy",
      status: 409,
      code: "MUTATION_LOCK_BUSY",
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      controller.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
