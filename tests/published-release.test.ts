import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type ReleaseModule = typeof import("../deploy/ci/published-release.mjs");
let downloadPublishedRelease: ReleaseModule["downloadPublishedRelease"];
const originalFetch =
  vi.fn<
    (
      input: Parameters<typeof globalThis.fetch>[0],
      options?: RequestInit,
    ) => Response | Promise<Response>
  >();
const stages: string[] = [];

beforeEach(async () => {
  originalFetch.mockReset();
  vi.stubGlobal("fetch", originalFetch);
  vi.resetModules();
  ({ downloadPublishedRelease } =
    await import("../deploy/ci/published-release.mjs"));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(
    stages.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

it.each([undefined, "ambient_ci_credential"])(
  "sends no credentials to either metadata or asset downloads",
  async (ambient) => {
    vi.stubEnv("CI_RELEASE_GITHUB_TOKEN", ambient);
    const stage = await mkdtemp(join(tmpdir(), "published-release-test-"));
    stages.push(stage);
    vi.stubEnv("GH_TOKEN", "must_not_be_used");
    vi.stubEnv("GITHUB_TOKEN", "must_not_be_used_either");
    const bytes = Buffer.from("fixture");
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const assetUrl =
      "https://github.com/n624-dev/latex-renderer/releases/download/v1.3.4-rc.5/latex-renderer-server-1.3.4-rc.5.tar.gz";
    const calls: string[] = [];
    originalFetch.mockImplementation((url, options) => {
      if (typeof url !== "string")
        throw new Error("Expected a release URL string");
      calls.push(url);
      if (url === assetUrl) {
        expect(options?.headers).toBeUndefined();
        return new Response(bytes);
      }
      expect(new URL(url).origin).toBe("https://api.github.com");
      expect(options?.redirect).toBe("error");
      expect(new Headers(options?.headers).get("Authorization")).toBeNull();
      if (url.includes("/releases/tags/"))
        return Response.json({
          draft: false,
          id: 123,
          immutable: true,
          tag_name: "v1.3.4-rc.5",
          prerelease: true,
          assets: [
            {
              name: "latex-renderer-server-1.3.4-rc.5.tar.gz",
              browser_download_url: assetUrl,
              digest,
              size: bytes.length,
            },
          ],
        });
      if (url.includes("/git/ref/"))
        return Response.json({
          object: { type: "tag", sha: "a".repeat(40) },
        });
      if (url.includes("/git/tags/"))
        return Response.json({
          object: { type: "commit", sha: "b".repeat(40) },
        });
      // Stop before privileged verification; proof remains mandatory.
      return Response.json({ attestations: [] });
    });
    await expect(
      downloadPublishedRelease("v1.3.4-rc.5", stage),
    ).rejects.toThrow("Release attestation missing");
    expect(calls).toHaveLength(5);
    expect(calls[4]).toContain("/attestations/");
  },
);

it("reports only bounded numeric API failure diagnostics and stops immediately", async () => {
  originalFetch.mockImplementation(
    () =>
      new Response("secret response body", {
        status: 403,
        headers: {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1234567890",
          "retry-after": "secret response header",
        },
      }),
  );
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", "/unused"),
  ).rejects.toThrow(
    "Release request failed: HTTP 403 (x-ratelimit-remaining=0, x-ratelimit-reset=1234567890)",
  );
  expect(originalFetch).toHaveBeenCalledTimes(1);
});

const assetName = "latex-renderer-server-1.3.4-rc.5.tar.gz";
const assetUrl = `https://github.com/n624-dev/latex-renderer/releases/download/v1.3.4-rc.5/${assetName}`;

function stubRelease(
  assetResponses: Array<() => Response | Promise<Response>>,
  onMetadata?: () => void,
) {
  const bytes = Buffer.from("fixture");
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  let assetCalls = 0;
  originalFetch.mockImplementation((url) => {
    if (typeof url !== "string")
      throw new Error("Expected a release URL string");
    if (url === assetUrl) {
      const respond = assetResponses[assetCalls++];
      if (!respond) throw new Error("Unexpected asset request");
      return respond();
    }
    if (url.includes("/releases/tags/")) {
      onMetadata?.();
      return Response.json({
        draft: false,
        id: 123,
        immutable: true,
        tag_name: "v1.3.4-rc.5",
        prerelease: true,
        assets: [
          {
            name: assetName,
            browser_download_url: assetUrl,
            digest,
            size: bytes.length,
          },
        ],
      });
    }
    if (url.includes("/git/ref/")) {
      onMetadata?.();
      return Response.json({
        object: { type: "commit", sha: "b".repeat(40) },
      });
    }
    return Response.json({ attestations: [] });
  });
  return { calls: () => assetCalls };
}

const sleepMock = () =>
  vi.fn<
    (
      milliseconds: number,
      options: { signal: AbortSignal | undefined },
    ) => Promise<void>
  >(() => Promise.resolve());

const failure =
  (status: number, headers: Record<string, string> = {}) =>
  () =>
    new Response("secret response body", { status, headers });

async function newStage() {
  const stage = await mkdtemp(join(tmpdir(), "published-release-test-"));
  stages.push(stage);
  return stage;
}

it("reports the HTTP status and bounded numeric headers for asset download failures", async () => {
  const stage = await newStage();
  const state = stubRelease([
    failure(403, {
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": "1234567890",
      "retry-after": "secret response header",
    }),
  ]);
  const error = await downloadPublishedRelease("1.3.4-rc.5", stage).catch(
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe(
    "Release download failed: HTTP 403 (x-ratelimit-remaining=0, x-ratelimit-reset=1234567890)",
  );
  expect(state.calls()).toBe(1);
});

it("does not retry a 404 asset download", async () => {
  const stage = await newStage();
  const sleep = sleepMock();
  const state = stubRelease([failure(404)]);
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
  ).rejects.toThrow("Release download failed: HTTP 404");
  expect(state.calls()).toBe(1);
  expect(sleep).not.toHaveBeenCalled();
  expect(await readdir(stage)).toEqual([assetName]);
});

it("retries 429 and 5xx asset downloads, honouring retry-after, then verifies the final response from scratch", async () => {
  const stage = await newStage();
  const sleep = sleepMock();
  const state = stubRelease([
    failure(429, { "retry-after": "7" }),
    failure(503),
    () => new Response(Buffer.from("fixture")),
  ]);
  // Success reaches the mandatory attestation check, which the stub leaves empty.
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
  ).rejects.toThrow("Release attestation missing");
  expect(state.calls()).toBe(3);
  expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([7000, 2000]);
  expect(await readFile(join(stage, assetName), "utf8")).toBe("fixture");
  expect(await readdir(stage)).toEqual([assetName]);
});

it.each([
  ["IMF-fixdate", "Sat, 12 Dec 2026 00:00:05 GMT"],
  ["RFC 850", "Saturday, 12-Dec-26 00:00:05 GMT"],
  ["asctime", "Sat Dec 12 00:00:05 2026"],
])("honours a retry-after %s HTTP-date", async (_format, header) => {
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 12));
  try {
    const stage = await newStage();
    const sleep = sleepMock();
    stubRelease([
      failure(503, { "retry-after": header }),
      () => new Response(Buffer.from("fixture")),
    ]);
    await expect(
      downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
    ).rejects.toThrow("Release attestation missing");
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([5000]);
  } finally {
    now.mockRestore();
  }
});

it("reads an RFC 850 year by the full timestamp 50 years ahead", async () => {
  // 2076-12-12T00:00:05Z is 50 years and 5 seconds ahead, so it means 1976
  // and is already past, so the retry waits 0 ms.
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 12));
  try {
    const stage = await newStage();
    const sleep = sleepMock();
    stubRelease([
      failure(503, { "retry-after": "Saturday, 12-Dec-76 00:00:05 GMT" }),
      () => new Response(Buffer.from("fixture")),
    ]);
    await expect(
      downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
    ).rejects.toThrow("Release attestation missing");
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([0]);
  } finally {
    now.mockRestore();
  }
});

it.each([
  "UND_ERR_SOCKET",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_RES_CONTENT_LENGTH_MISMATCH",
])("retries a fetch rejection and a %s body failure", async (code) => {
  const stage = await newStage();
  const sleep = sleepMock();
  const reset = new TypeError("fetch failed", {
    cause: Object.assign(new Error("connection reset"), { code: "ECONNRESET" }),
  });
  const interrupted = new TypeError("terminated", {
    cause: Object.assign(new Error("body transfer interrupted"), { code }),
  });
  const brokenStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Buffer.from("part"));
    },
    pull(controller) {
      controller.error(interrupted);
    },
  });
  const state = stubRelease([
    () => Promise.reject(reset),
    () => new Response(brokenStream),
    () => new Response("fixture"),
  ]);
  sleep.mockImplementation(async () => {
    expect(await readFile(join(stage, assetName))).toHaveLength(0);
    expect(await readdir(stage)).toEqual([assetName]);
  });
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
  ).rejects.toThrow("Release attestation missing");
  expect(state.calls()).toBe(3);
  expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 2000]);
  expect(await readFile(join(stage, assetName), "utf8")).toBe("fixture");
  expect(await readdir(stage)).toEqual([assetName]);
});

it.each([
  new DOMException("transfer cancelled", "AbortError"),
  new TypeError("fetch failed", {
    cause: Object.assign(new Error("invalid certificate"), {
      code: "CERT_HAS_EXPIRED",
    }),
  }),
])("does not retry a non-transient fetch rejection (%s)", async (error) => {
  const stage = await newStage();
  const sleep = sleepMock();
  const state = stubRelease([() => Promise.reject(error)]);
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
  ).rejects.toBe(error);
  expect(state.calls()).toBe(1);
  expect(sleep).not.toHaveBeenCalled();
});

it("gives up after three attempts with the last HTTP diagnostic", async () => {
  const stage = await newStage();
  const sleep = sleepMock();
  const state = stubRelease([
    failure(429, { "retry-after": "5" }),
    failure(500),
    failure(502, { "retry-after": "3" }),
  ]);
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
  ).rejects.toThrow("Release download failed: HTTP 502 (retry-after=3)");
  expect(state.calls()).toBe(3);
  expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([5000, 2000]);
});

it.each([
  ["a delta above the cap", "31"],
  ["a delta above the whole budget", "100000"],
  ["a large delta in seconds", "1234567890"],
  ["an HTTP-date above the cap", "DATE+60"],
])(
  "stops at once when retry-after asks for more than allowed (%s)",
  async (_name, value) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      const stage = await newStage();
      const sleep = sleepMock();
      const header = value.startsWith("DATE+")
        ? new Date(Date.now() + Number(value.slice(5)) * 1000).toUTCString()
        : value;
      const state = stubRelease([failure(429, { "retry-after": header })]);
      const error = await downloadPublishedRelease("1.3.4-rc.5", stage, {
        sleep,
      }).catch((reason: unknown) => reason);
      expect((error as Error).message).toMatch(
        /^Release download failed: HTTP 429( \(retry-after=\d+\))?$/,
      );
      expect((error as Error).message).not.toContain("GMT");
      expect(state.calls()).toBe(1);
      expect(sleep).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("honours an HTTP-date retry-after within the cap without logging it", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  try {
    const stage = await newStage();
    const sleep = sleepMock();
    const state = stubRelease([
      failure(503, {
        "retry-after": new Date(Date.now() + 9000).toUTCString(),
      }),
      () => new Response(Buffer.from("fixture")),
    ]);
    await expect(
      downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
    ).rejects.toThrow("Release attestation missing");
    expect(state.calls()).toBe(2);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([9000]);
  } finally {
    vi.useRealTimers();
  }
});

it("starts the retry budget after slow release and tag metadata requests", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  try {
    const stage = await newStage();
    const sleep = sleepMock();
    const state = stubRelease(
      [failure(503), () => new Response("fixture")],
      () => vi.advanceTimersByTime(65_000),
    );
    await expect(
      downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
    ).rejects.toThrow("Release attestation missing");
    expect(state.calls()).toBe(2);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000]);
  } finally {
    vi.useRealTimers();
  }
});

it("stops when retry-after exceeds the remaining asset budget", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  try {
    const stage = await newStage();
    const sleep = sleepMock();
    const state = stubRelease([
      () => {
        vi.advanceTimersByTime(115_000);
        return failure(503, { "retry-after": "6" })();
      },
    ]);
    await expect(
      downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
    ).rejects.toThrow("Release download failed: HTTP 503 (retry-after=6)");
    expect(state.calls()).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("reports the last HTTP diagnostic when the shared deadline ends the backoff", async () => {
  const stage = await newStage();
  const sleep = sleepMock().mockRejectedValue(
    new DOMException("deadline", "TimeoutError"),
  );
  const state = stubRelease([failure(503, { "retry-after": "2" })]);
  const error = await downloadPublishedRelease("1.3.4-rc.5", stage, {
    sleep,
  }).catch((reason: unknown) => reason);
  expect((error as Error).message).toBe(
    "Release download failed: HTTP 503 (retry-after=2)",
  );
  expect(state.calls()).toBe(1);
  const signal = sleep.mock.calls[0]?.[1].signal;
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(signal).toBe(originalFetch.mock.lastCall?.[1]?.signal);
});

it("cancels the default backoff when the asset budget signal aborts", async () => {
  const stage = await newStage();
  const controller = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(controller.signal);
  try {
    const state = stubRelease([
      () => {
        setTimeout(() => controller.abort(), 20);
        return failure(503, { "retry-after": "2" })();
      },
    ]);
    const started = performance.now();
    await expect(downloadPublishedRelease("1.3.4-rc.5", stage)).rejects.toThrow(
      "Release download failed: HTTP 503 (retry-after=2)",
    );
    expect(performance.now() - started).toBeLessThan(1000);
    expect(timeout).toHaveBeenLastCalledWith(120_000);
    expect(originalFetch.mock.lastCall?.[1]?.signal).toBe(controller.signal);
    expect(state.calls()).toBe(1);
  } finally {
    timeout.mockRestore();
  }
});

it("cancels a stalled asset body and removes its private partial spool on abort", async () => {
  const stage = await newStage();
  const controller = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(controller.signal);
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(Buffer.from("part"));
    },
    cancel,
  });
  const state = stubRelease([() => new Response(body)]);
  const sleep = sleepMock();
  const aborted = expect(
    downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
  ).rejects.toMatchObject({ name: "AbortError" });
  try {
    await vi.waitFor(async () => {
      const directory = (await readdir(stage)).find(
        (name) => name !== assetName,
      );
      expect(directory).toBeDefined();
      const spool = join(stage, directory ?? "");
      expect((await stat(spool)).mode & 0o777).toBe(0o700);
      const [file] = await readdir(spool);
      expect(file).toBeDefined();
      const path = join(spool, file ?? "");
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect(await readFile(path, "utf8")).toBe("part");
      expect(await readFile(join(stage, assetName))).toHaveLength(0);
    });
  } finally {
    controller.abort();
    try {
      await aborted;
    } finally {
      timeout.mockRestore();
    }
  }
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(state.calls()).toBe(1);
  expect(sleep).not.toHaveBeenCalled();
  expect(await readdir(stage)).toEqual([assetName]);
});

it("isolates retry state for overlapping downloads", async () => {
  const stageA = await newStage();
  const stageB = await newStage();
  const state = stubRelease([
    failure(503),
    failure(503),
    () => new Response(Buffer.from("fixture")),
    () => new Response(Buffer.from("fixture")),
  ]);
  const gates: Array<(() => void) | undefined> = [];
  const sleepA = sleepMock().mockImplementation(
    () =>
      new Promise<void>((release) => {
        gates[0] = release;
      }),
  );
  const sleepB = sleepMock().mockImplementation(
    () =>
      new Promise<void>((release) => {
        gates[1] = release;
      }),
  );
  const a = downloadPublishedRelease("1.3.4-rc.5", stageA, {
    sleep: sleepA,
  }).catch((reason: unknown) => reason);
  const dispatcher = globalThis.fetch;
  const b = downloadPublishedRelease("1.3.4-rc.5", stageB, {
    sleep: sleepB,
  }).catch((reason: unknown) => reason);
  try {
    await vi.waitFor(() => {
      expect(sleepA).toHaveBeenCalledTimes(1);
      expect(sleepB).toHaveBeenCalledTimes(1);
    });
    expect(sleepA.mock.calls[0]?.[1].signal).not.toBe(
      sleepB.mock.calls[0]?.[1].signal,
    );
    expect(globalThis.fetch).toBe(dispatcher);
    gates[0]?.();
    expect(await a).toMatchObject({ message: "Release attestation missing" });
    expect(state.calls()).toBe(3);
    gates[1]?.();
    expect(await b).toMatchObject({ message: "Release attestation missing" });
    expect(state.calls()).toBe(4);
    expect(globalThis.fetch).toBe(dispatcher);
  } finally {
    for (const release of gates) release?.();
  }
});

it("classifies only a broken metadata body as a network failure", async () => {
  const reset = Object.assign(new TypeError("terminated"), {
    cause: Object.assign(new Error("closed"), { code: "UND_ERR_SOCKET" }),
  });
  originalFetch.mockResolvedValueOnce(
    new Response(
      new ReadableStream({ start: (controller) => controller.error(reset) }),
    ),
  );
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", "/unused"),
  ).rejects.toMatchObject({ releaseFailure: "network" });
  const refused = Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
  });
  originalFetch.mockRejectedValueOnce(refused);
  const error = await downloadPublishedRelease("1.3.4-rc.5", "/unused").catch(
    (value: unknown) => value,
  );
  expect(error).toBe(refused);
  expect(error).not.toHaveProperty("releaseFailure");
});

it("passes asset-prefix fetches through untouched outside a download", async () => {
  originalFetch.mockImplementation(failure(403));
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", "/unused"),
  ).rejects.toThrow("Release request failed: HTTP 403");
  originalFetch.mockClear();
  const raw = failure(503, { "retry-after": "1" })();
  const result = Promise.resolve(raw);
  originalFetch.mockReturnValue(result);
  const response = globalThis.fetch(assetUrl);
  expect(response).toBe(result);
  expect(await response).toBe(raw);
  expect(raw.bodyUsed).toBe(false);
  expect(originalFetch.mock.calls).toEqual([[assetUrl]]);
});

it("passes non-asset URLs through untouched during a download", async () => {
  const stage = await newStage();
  const state = stubRelease([failure(503), failure(404)]);
  const request = new Request("https://example.invalid/other");
  const options = { redirect: "manual" } as const;
  const raw = failure(503, { "retry-after": "1" })();
  let response: Response | undefined;
  const sleep = sleepMock().mockImplementation(async () => {
    originalFetch.mockResolvedValueOnce(raw);
    response = await globalThis.fetch(request, options);
  });
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
  ).rejects.toThrow("Release download failed: HTTP 404");
  expect(sleep).toHaveBeenCalledTimes(1);
  expect(state.calls()).toBe(2);
  const calls = originalFetch.mock.calls.filter(([input]) => input === request);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.[1]).toBe(options);
  expect(response).toBe(raw);
  expect(raw.bodyUsed).toBe(false);
});

it("installs lazily around the current fetch and reuses the dispatcher after reimport", async () => {
  expect(globalThis.fetch).toBe(originalFetch);
  const configuredFetch = vi.fn(originalFetch);
  vi.stubGlobal("fetch", configuredFetch);
  originalFetch.mockImplementation(failure(403));
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", "/unused"),
  ).rejects.toThrow("Release request failed: HTTP 403");
  expect(configuredFetch).toHaveBeenCalledTimes(1);
  const dispatcher = globalThis.fetch;
  expect(dispatcher).not.toBe(configuredFetch);
  vi.resetModules();
  const reloaded = await import("../deploy/ci/published-release.mjs");
  expect(reloaded.downloadPublishedRelease).not.toBe(downloadPublishedRelease);
  expect(globalThis.fetch).toBe(dispatcher);

  const stage = await newStage();
  const sleep = sleepMock();
  const state = stubRelease([failure(503), failure(404)]);
  await expect(
    reloaded.downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
  ).rejects.toThrow("Release download failed: HTTP 404");
  expect(state.calls()).toBe(2);
  expect(sleep).toHaveBeenCalledTimes(1);
  expect(globalThis.fetch).toBe(dispatcher);
});

it("cancels an oversized stream without writing it or trying again", async () => {
  const stage = await newStage();
  const sleep = sleepMock();
  const cancel = vi.fn();
  const oversized = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Buffer.from("fixture"));
      controller.enqueue(Buffer.from("!"));
    },
    cancel,
  });
  const state = stubRelease([() => new Response(oversized)]);
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
  ).rejects.toThrow("Release exceeds expected size");
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(await readFile(join(stage, assetName))).toHaveLength(0);
  expect(await readdir(stage)).toEqual([assetName]);
  expect(state.calls()).toBe(1);
  expect(sleep).not.toHaveBeenCalled();
});

it("retries a cleanly terminated short 200 response and verifies the full response", async () => {
  const stage = await newStage();
  const sleep = sleepMock().mockImplementation(async () => {
    expect(await readFile(join(stage, assetName))).toHaveLength(0);
    expect(await readdir(stage)).toEqual([assetName]);
  });
  const state = stubRelease([
    () => new Response("short"),
    () => new Response("fixture"),
  ]);
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
  ).rejects.toThrow("Release attestation missing");
  expect(state.calls()).toBe(2);
  expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000]);
  expect(await readFile(join(stage, assetName), "utf8")).toBe("fixture");
  expect(await readdir(stage)).toEqual([assetName]);
});

it("does not retry a checksum mismatch in an exact-size response", async () => {
  const stage = await newStage();
  const sleep = sleepMock();
  const state = stubRelease([() => new Response("changed")]);
  await expect(
    downloadPublishedRelease("1.3.4-rc.5", stage, { sleep }),
  ).rejects.toThrow("Release checksum mismatch");
  expect(state.calls()).toBe(1);
  expect(sleep).not.toHaveBeenCalled();
  expect(await readdir(stage)).toEqual([assetName]);
});

it("does not retain the downloaded chunks while spooling an asset", async () => {
  const stage = await newStage();
  const moduleUrl = new URL(
    "../deploy/ci/published-release.mjs",
    import.meta.url,
  );
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--expose-gc",
    "--input-type=module",
    "-e",
    `import assert from "node:assert/strict";
     import { setImmediate } from "node:timers/promises";
     const [moduleUrl, stage, name, assetUrl] = process.argv.slice(1);
     const { downloadPublishedRelease } = await import(moduleUrl);
     const chunkSize = 1024 ** 2;
     const chunkCount = 32;
     const chunks = [];
     let retainedChunks;
     const body = new ReadableStream({
       async pull(controller) {
         if (chunks.length < chunkCount) {
           const chunk = Buffer.alloc(chunkSize, 0x61);
           chunks.push(new WeakRef(chunk));
           controller.enqueue(chunk);
           return;
         }
         // Yield a turn so weakly referenced chunks can be collected.
         await setImmediate();
         globalThis.gc();
         retainedChunks = chunks.filter((chunk) => chunk.deref() !== undefined).length;
         controller.close();
       },
     }, { highWaterMark: 0 });
     globalThis.fetch = async (url) => {
       if (url === assetUrl) return new Response(body);
       if (url.includes("/git/ref/")) {
         return Response.json({ object: { type: "commit", sha: "b".repeat(40) } });
       }
       return Response.json({
         draft: false,
         id: 123,
         immutable: true,
         tag_name: "v1.3.4-rc.5",
         prerelease: true,
         assets: [{
           name,
           browser_download_url: assetUrl,
           digest: "sha256:" + "0".repeat(64),
           size: chunkCount * chunkSize,
         }],
       });
     };
     await assert.rejects(downloadPublishedRelease("1.3.4-rc.5", stage), /checksum mismatch/);
     console.log(retainedChunks);`,
    moduleUrl.href,
    stage,
    assetName,
    assetUrl,
  ]);
  expect(Number.parseInt(stdout, 10)).toBeLessThan(8);
  expect((await stat(join(stage, assetName))).size).toBe(32 * 1024 ** 2);
  expect(await readdir(stage)).toEqual([assetName]);
});

it("keeps verifier output out of setup JSON and propagates download failures", async () => {
  const stage = await mkdtemp(join(tmpdir(), "setup release test-"));
  stages.push(stage);
  const launcher = await readFile(
    "deploy/scripts/n624-latex-server.mjs",
    "utf8",
  );
  const download = launcher.slice(
    launcher.indexOf("async function downloadSetupRelease("),
    launcher.indexOf("async function initialise("),
  );
  const entry = join(stage, "setup.mjs");
  await writeFile(
    entry,
    `import { spawn } from "node:child_process";
     import { once } from "node:events";
     import { text } from "node:stream/consumers";
     const environment = {};
     ${download}
     const [version, stage, quiet] = process.argv.slice(2);
     const release = await downloadSetupRelease(version, stage, quiet === "quiet");
     console.log(JSON.stringify(release));`,
  );
  await writeFile(
    join(stage, "managed-release.mjs"),
    `import { execFileSync } from "node:child_process";
     import { join } from "node:path";
     export async function downloadPublishedRelease(version, stage) {
       execFileSync(process.execPath, ["-e", "console.log('verifier stdout'); console.error('verifier stderr')"], { stdio: "inherit" });
       if (version === "2.0.0") throw new Error("Verification failed");
       return { version, source: join(stage, "release"), commit: "a".repeat(40) };
     }`,
  );

  const run = (version: string, output: string) =>
    promisify(execFile)(process.execPath, [entry, version, stage, output]);
  const release =
    JSON.stringify({
      version: "1.0.0",
      source: join(stage, "release"),
      commit: "a".repeat(40),
    }) + "\n";
  await expect(run("1.0.0", "quiet")).resolves.toEqual({
    stdout: release,
    stderr: "",
  });
  await expect(run("1.0.0", "interactive")).resolves.toEqual({
    stdout: "verifier stdout\n" + release,
    stderr: "verifier stderr\n",
  });
  const failed = run("2.0.0", "quiet");
  await expect(failed).rejects.toMatchObject({
    code: 1,
    stdout: "",
  });
  await expect(failed).rejects.toThrow("Published release download failed");
});

it("rejects API redirects without requesting the external destination", async () => {
  originalFetch.mockImplementation((_url, options) => {
    expect(options?.redirect).toBe("error");
    return new Response(null, {
      status: 302,
      headers: { location: "https://untrusted.invalid/" },
    });
  });
  await expect(downloadPublishedRelease("1.3.4", "/unused")).rejects.toThrow(
    "HTTP 302",
  );
  expect(originalFetch).toHaveBeenCalledTimes(1);
});

it("keeps the relay credential out of every driver and reports failures last", async () => {
  for (const name of [
    "server-release",
    "server-update-validation",
    "installed-transition",
  ]) {
    const workflow = await readFile(`.github/workflows/${name}.yml`, "utf8");
    expect(workflow).toContain("CI_RELEASE_GITHUB_TOKEN: ${{ github.token }}");
    expect(workflow).not.toContain("--preserve-env=CI_RELEASE_GITHUB_TOKEN");
    expect(workflow).toContain(
      "Classify failed hosted cell\n        if: failure()",
    );
    expect(workflow).toContain("report-release-failure.sh");
    if (name === "installed-transition") {
      const step = workflow
        .split("      - name: ")
        .find((value) => value.includes("CI_RELEASE_GITHUB_TOKEN:"));
      expect(step).toContain(
        'install-github-relay.mjs transition "$RUNNER_TEMP/transition-assets/ci-github.crt"',
      );
      expect(step).not.toContain("container-restart.sh");
    } else {
      expect(workflow).toContain('provision-update-host.mjs "$BASELINE"');
      expect(workflow).toContain("install-github-relay.mjs");
      expect(workflow.indexOf("install-github-relay.mjs")).toBeLessThan(
        workflow.indexOf("update-e2e.mjs"),
      );
    }
  }
  const guest = await readFile(
    "deploy/ci/test-hosts/transition-container.sh",
    "utf8",
  );
  const docker = await readFile(
    "deploy/ci/test-hosts/container-restart.sh",
    "utf8",
  );
  expect(docker).toContain("--add-host api.github.com:host-gateway");
  expect(guest + docker).not.toMatch(
    /CI_RELEASE_GITHUB_TOKEN|install-github-relay/,
  );
  expect(guest).toContain("provision-update-host.mjs transition");
  const installer = await readFile(
    "deploy/ci/install-github-relay.mjs",
    "utf8",
  );
  expect(installer).toMatch(/"network",\s*"inspect",\s*"bridge"/);
  expect(installer).toContain('"/usr/bin/mkfifo"');
  expect(installer).toContain("await unlink(pipe)");
  expect(installer).not.toContain('"/token"');
  for (const entry of ["update-e2e", "published-release", "update-baseline"])
    expect(await readFile(`deploy/ci/${entry}.mjs`, "utf8")).not.toMatch(
      /CI_RELEASE_GITHUB_TOKEN|apiToken/,
    );
});
