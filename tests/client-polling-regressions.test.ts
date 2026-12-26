import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it, vi } from "vitest";
import { AppError, withRetryAfter } from "@latex-renderer/shared";
import type { JobResponse } from "@latex-renderer/contracts";
import { RendererClient } from "../packages/api-client/src/index.js";
import {
  acceptedJobRecovery,
  createSourceRenderJob,
  readAcceptedJob,
  retrySvgJob,
  type ClientTransport,
} from "../packages/client-core/src/index.js";
import {
  maxStatusRetryAfterMs,
  pollUntilTerminal,
  retryAfterMs,
} from "../packages/client-core/src/polling.js";
import { errorResponse } from "../packages/gateway-core/src/index.js";

const ticket = () => ({
  jobId: "job_test",
  jobTicket: "old",
  expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
});
const completed = { id: "job_test", status: "succeeded" } as JobResponse;
function transport(
  job: ClientTransport["job"],
  renewJobTicket: ClientTransport["renewJobTicket"] = () =>
    Promise.resolve({
      jobTicket: "new",
      expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
    }),
) {
  return { job, renewJobTicket };
}

describe("polling deadlines and ticket renewal", () => {
  it("retains the accepted Job ID after the initial status request fails", async () => {
    const jobId = "job_" + "b".repeat(32);
    const failure = new AppError(
      "UPSTREAM_UNAVAILABLE",
      "/private/file?token=test-ticket",
      503,
    );
    await assert.rejects(
      readAcceptedJob(
        {
          job: () => Promise.reject(failure),
        },
        { ...ticket(), jobId },
      ),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, failure.code);
        assert.deepEqual(acceptedJobRecovery(error), {
          jobId,
          lastStatus: null,
        });
        assert.ok(!error.message.includes("test-ticket"));
        return true;
      },
    );
  });
  it.each([502, 503, 504])(
    "retries transient HTTP %s on status reads without renewing a ticket",
    async (status) => {
      let requests = 0,
        renewals = 0;
      const delays: number[] = [];
      const result = await pollUntilTerminal(
        transport(
          () => {
            if (++requests <= 2)
              return Promise.reject(
                new AppError("INVALID_RESPONSE", "invalid JSON", status),
              );
            return Promise.resolve(completed);
          },
          () => {
            renewals++;
            throw new Error("Renewal must not run");
          },
        ),
        ticket(),
        {
          sleep: (milliseconds) => {
            delays.push(milliseconds);
            return Promise.resolve();
          },
        },
      );
      assert.equal(result.job.status, "succeeded");
      assert.equal(requests, 3);
      assert.equal(renewals, 0);
      assert.deepEqual(delays, [1000, 2000]);
    },
  );

  it("stops after five retries even without an overall timeout", async () => {
    let requests = 0;
    const delays: number[] = [],
      failure = new AppError("HTTP_ERROR", "Unavailable", 503);
    await assert.rejects(
      pollUntilTerminal(
        transport(() => {
          requests++;
          return Promise.reject(failure);
        }),
        ticket(),
        {
          sleep: (milliseconds) => {
            delays.push(milliseconds);
            return Promise.resolve();
          },
        },
      ),
      (error) => error === failure,
    );
    assert.equal(requests, 6);
    assert.deepEqual(delays, [1000, 2000, 4000, 8000, 8000]);
  });

  it.each([
    ["INVALID_RESPONSE", 200],
    ["INVALID_RESPONSE", 400],
    ["HTTP_ERROR", 401],
    ["HTTP_ERROR", 403],
    ["HTTP_ERROR", 404],
    ["DRAFT_REPLY_STORAGE_QUOTA", 429],
    ["ARTIFACT_INTEGRITY_MISMATCH", 502],
    ["TICKET_REVOKED", 401],
    ["STORAGE_PRESSURE", 503],
    ["QUEUE_FULL", 503],
    ["HTTP_ERROR", 500],
    ["HTTP_ERROR", 525],
    ["UPSTREAM_RESPONSE_INVALID", 522],
  ] as const)("does not retry %s / %s", async (code, status) => {
    let requests = 0;
    const failure = new AppError(code, "permanent failure", status);
    await assert.rejects(
      pollUntilTerminal(
        transport(() => {
          requests++;
          return Promise.reject(failure);
        }),
        ticket(),
        {
          sleep: () => {
            throw new Error("No backoff expected");
          },
        },
      ),
      (error) => error === failure,
    );
    assert.equal(requests, 1);
  });

  it.each([
    ["GATEWAY_ERROR", 502],
    ["GATEWAY_TIMEOUT", 504],
  ] as const)(
    "retries structured %s / %s on status reads without renewing a ticket",
    async (code, status) => {
      let requests = 0,
        renewals = 0;
      const delays: number[] = [];
      const result = await pollUntilTerminal(
        transport(
          () => {
            if (++requests <= 2)
              return Promise.reject(
                new AppError(code, "Gateway request failed", status),
              );
            return Promise.resolve(completed);
          },
          () => {
            renewals++;
            throw new Error("Renewal must not run");
          },
        ),
        ticket(),
        {
          sleep: (milliseconds) => {
            delays.push(milliseconds);
            return Promise.resolve();
          },
        },
      );
      assert.equal(result.job.status, "succeeded");
      assert.equal(requests, 3);
      assert.equal(renewals, 0);
      assert.deepEqual(delays, [1000, 2000]);
    },
  );

  it.each([
    ["ECONNRESET"],
    ["ECONNREFUSED"],
    ["ETIMEDOUT"],
    ["EAI_AGAIN"],
    ["UND_ERR_SOCKET"],
    ["UND_ERR_CONNECT_TIMEOUT"],
    ["UND_ERR_HEADERS_TIMEOUT"],
  ])("retries a failed fetch caused by %s", async (code) => {
    let requests = 0;
    const delays: number[] = [];
    const result = await pollUntilTerminal(
      transport(() => {
        if (++requests <= 2) return Promise.reject(networkFailure(code));
        return Promise.resolve(completed);
      }),
      ticket(),
      {
        sleep: (milliseconds) => {
          delays.push(milliseconds);
          return Promise.resolve();
        },
      },
    );
    assert.equal(result.job.status, "succeeded");
    assert.equal(requests, 3);
    assert.deepEqual(delays, [1000, 2000]);
  });

  it.each([
    [
      "a gateway timeout",
      () => new AppError("GATEWAY_TIMEOUT", "Gateway request timed out", 504),
    ],
    ["a failed fetch", () => networkFailure("ECONNRESET")],
  ] as const)(
    "keeps the retry budget for %s and then reports the original failure",
    async (_name, create) => {
      let requests = 0;
      const delays: number[] = [],
        failure = create();
      await assert.rejects(
        pollUntilTerminal(
          transport(() => {
            requests++;
            return Promise.reject(failure);
          }),
          ticket(),
          {
            sleep: (milliseconds) => {
              delays.push(milliseconds);
              return Promise.resolve();
            },
          },
        ),
        (error) => error === failure,
      );
      assert.equal(requests, 6);
      assert.deepEqual(delays, [1000, 2000, 4000, 8000, 8000]);
    },
  );

  it.each([
    ["a failed fetch without a cause", () => new TypeError("fetch failed")],
    ["an unrecognized cause", () => networkFailure("CERT_HAS_EXPIRED")],
    ["an unresolvable host", () => networkFailure("ENOTFOUND")],
    [
      "a non-fetch exception with a network code",
      () =>
        Object.assign(new Error("custom transport bug"), {
          cause: { code: "ECONNRESET" },
        }),
    ],
    [
      "a gateway code on a client error status",
      () => new AppError("GATEWAY_ERROR", "Gateway request failed", 400),
    ],
    [
      "another structured upstream failure",
      () =>
        new AppError(
          "UPSTREAM_RESPONSE_INVALID",
          "Private upstream returned an invalid response",
          502,
        ),
    ],
  ] as const)("does not retry %s", async (_name, create) => {
    let requests = 0;
    const failure = create();
    await assert.rejects(
      pollUntilTerminal(
        transport(() => {
          requests++;
          return Promise.reject(failure);
        }),
        ticket(),
        {
          sleep: () => {
            throw new Error("No backoff expected");
          },
        },
      ),
      (error) => error === failure,
    );
    assert.equal(requests, 1);
  });

  it("stops retrying a gateway failure when the caller cancels during backoff", async () => {
    let requests = 0;
    const caller = new AbortController(),
      reason = new Error("caller canceled");
    await assert.rejects(
      pollUntilTerminal(
        transport(() => {
          requests++;
          return Promise.reject(
            new AppError("GATEWAY_ERROR", "Gateway request failed", 502),
          );
        }),
        ticket(),
        {
          signal: caller.signal,
          sleep: () => {
            caller.abort(reason);
            return Promise.resolve();
          },
        },
      ),
      (error) => error === reason,
    );
    assert.equal(requests, 1);
  });

  it("does not hide unexpected transport exceptions", async () => {
    const failure = new TypeError("custom transport bug");
    let requests = 0;
    await assert.rejects(
      pollUntilTerminal(
        transport(() => {
          requests++;
          throw failure;
        }),
        ticket(),
        {},
      ),
      (error) => error === failure,
    );
    assert.equal(requests, 1);
  });

  it("bounds retry sleep by the polling deadline", async () => {
    await assert.rejects(
      pollUntilTerminal(
        transport(() =>
          Promise.reject(new AppError("INVALID_RESPONSE", "invalid JSON", 502)),
        ),
        ticket(),
        {
          pollTimeoutMs: 20,
        },
      ),
      { code: "RENDER_POLL_TIMEOUT" },
    );
  });

  it("rechecks an injected deadline before another retry request", async () => {
    let time = Date.now(),
      requests = 0;
    await assert.rejects(
      pollUntilTerminal(
        transport(() => {
          requests++;
          return Promise.reject(new AppError("HTTP_ERROR", "Unavailable", 503));
        }),
        ticket(),
        {
          now: () => time,
          pollTimeoutMs: 500,
          sleep: (delay) => {
            time += delay;
            return Promise.resolve();
          },
        },
      ),
      { code: "RENDER_POLL_TIMEOUT" },
    );
    assert.equal(requests, 1);
  });

  it("retries a status read after renewal but never retries failed renewal itself", async () => {
    let requests = 0,
      renewals = 0;
    const result = await pollUntilTerminal(
      transport(
        (_id, token) => {
          requests++;
          if (requests === 1)
            return Promise.reject(
              new AppError("INVALID_TICKET", "expired", 401),
            );
          assert.equal(token, "new");
          if (requests === 2)
            return Promise.reject(
              new AppError("HTTP_ERROR", "Unavailable", 504),
            );
          return Promise.resolve(completed);
        },
        () => {
          renewals++;
          return Promise.resolve({
            jobTicket: "new",
            expiresAt: ticket().expiresAt,
          });
        },
      ),
      ticket(),
      { sleep: () => Promise.resolve() },
    );
    assert.equal(result.jobTicket, "new");
    assert.equal(requests, 3);
    assert.equal(renewals, 1);
    renewals = 0;
    await assert.rejects(
      pollUntilTerminal(
        transport(
          () => Promise.reject(new AppError("INVALID_TICKET", "expired", 401)),
          () => {
            renewals++;
            return Promise.reject(
              new AppError("HTTP_ERROR", "Unavailable", 502),
            );
          },
        ),
        ticket(),
        {},
      ),
      { code: "HTTP_ERROR", status: 502 },
    );
    assert.equal(renewals, 1);
  });

  it("resets the retry budget after a valid status response", async () => {
    let requests = 0;
    const result = await pollUntilTerminal(
      transport(() => {
        requests++;
        if (requests % 6 !== 0)
          return Promise.reject(new AppError("HTTP_ERROR", "Unavailable", 503));
        return Promise.resolve(
          requests === 6 ? { ...completed, status: "running" } : completed,
        );
      }),
      ticket(),
      { sleep: () => Promise.resolve() },
    );
    assert.equal(result.job.status, "succeeded");
    assert.equal(requests, 12);
  });

  it("renews before expiry and returns the ticket used for final status", async () => {
    let time = Date.now();
    const initial = ticket(),
      seen: string[] = [];
    const result = await pollUntilTerminal(
      transport(
        (_id, token) => {
          seen.push(token);
          return Promise.resolve(
            seen.length === 1 ? { ...completed, status: "queued" } : completed,
          );
        },
        () =>
          Promise.resolve({
            jobTicket: "new",
            expiresAt: new Date(time + 1_800_000).toISOString(),
          }),
      ),
      initial,
      {
        now: () => time,
        sleep: () => {
          time += 1_770_000;
          return Promise.resolve();
        },
      },
    );
    assert.deepEqual(seen, ["old", "new"]);
    assert.equal(result.jobTicket, "new");
  });

  it("refreshes one expired-ticket response", async () => {
    let requests = 0;
    const result = await pollUntilTerminal(
      transport((_id, token) => {
        if (++requests === 1)
          return Promise.reject(new AppError("INVALID_TICKET", "expired", 401));
        assert.equal(token, "new");
        return Promise.resolve(completed);
      }),
      ticket(),
      {},
    );
    assert.equal(requests, 2);
    assert.equal(result.jobTicket, "new");
  });

  it("does not refresh revoked authorization", async () => {
    let renewals = 0;
    await assert.rejects(
      pollUntilTerminal(
        transport(
          () => {
            return Promise.reject(
              new AppError("TICKET_REVOKED", "revoked", 401),
            );
          },
          () => {
            renewals++;
            return Promise.resolve({
              jobTicket: "new",
              expiresAt: ticket().expiresAt,
            });
          },
        ),
        ticket(),
        {},
      ),
      { code: "TICKET_REVOKED" },
    );
    assert.equal(renewals, 0);
  });

  it("does not loop when the refreshed ticket is also rejected", async () => {
    let requests = 0,
      renewals = 0;
    await assert.rejects(
      pollUntilTerminal(
        transport(
          () => {
            requests++;
            return Promise.reject(
              new AppError("INVALID_TICKET", "expired", 401),
            );
          },
          () => {
            renewals++;
            return Promise.resolve({
              jobTicket: "new",
              expiresAt: ticket().expiresAt,
            });
          },
        ),
        ticket(),
        {},
      ),
      { code: "INVALID_TICKET" },
    );
    assert.equal(requests, 2);
    assert.equal(renewals, 1);
  });

  it("aborts a stalled status request even if the transport ignores cancellation", async () => {
    let signal: AbortSignal | undefined;
    await assert.rejects(
      pollUntilTerminal(
        transport((_id, _token, options) => {
          signal = options?.signal;
          return new Promise<JobResponse>(() => undefined);
        }),
        ticket(),
        { pollTimeoutMs: 20 },
      ),
      { code: "RENDER_POLL_TIMEOUT", status: 504 },
    );
    assert.equal(signal?.aborted, true);
  });

  it("also bounds a stalled renewal", async () => {
    let signal: AbortSignal | undefined;
    await assert.rejects(
      pollUntilTerminal(
        transport(
          () => Promise.resolve(completed),
          (_id, options) => {
            signal = options?.signal;
            return new Promise(() => undefined);
          },
        ),
        { ...ticket(), expiresAt: new Date(Date.now() - 1000).toISOString() },
        { pollTimeoutMs: 20 },
      ),
      { code: "RENDER_POLL_TIMEOUT" },
    );
    assert.equal(signal?.aborted, true);
  });

  it("interrupts the default polling sleep", async () => {
    await assert.rejects(
      pollUntilTerminal(
        transport(() => Promise.resolve({ ...completed, status: "queued" })),
        ticket(),
        {
          pollTimeoutMs: 20,
          pollIntervalMs: 10_000,
        },
      ),
      { code: "RENDER_POLL_TIMEOUT" },
    );
  });

  it("interrupts a stalled custom sleep", async () => {
    await assert.rejects(
      pollUntilTerminal(
        transport(() => Promise.resolve({ ...completed, status: "queued" })),
        ticket(),
        {
          pollTimeoutMs: 20,
          sleep: () => new Promise<void>(() => undefined),
        },
      ),
      { code: "RENDER_POLL_TIMEOUT" },
    );
  });

  it("keeps a far-future deadline from overflowing Node timers", async () => {
    const result = await pollUntilTerminal(
      transport(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return completed;
      }),
      ticket(),
      { pollTimeoutMs: 2_147_483_648 },
    );
    assert.equal(result.job.status, "succeeded");
  });
});

describe("status polling while a Job waits for host resources", () => {
  afterEach(() => vi.useRealTimers());
  const waiting = {
    ...completed,
    status: "queued",
    errorCode: "HOST_RESOURCE_WAIT",
  } as JobResponse;
  const running = { ...completed, status: "running" } as JobResponse;

  /** A simulated Job whose status depends on the simulated time. */
  function simulation(statusAt: (time: number) => JobResponse) {
    const clock = { time: 0, reads: [] as number[], delays: [] as number[] };
    return {
      clock,
      client: transport(() => {
        clock.reads.push(clock.time);
        return Promise.resolve(statusAt(clock.time));
      }),
      options: {
        now: () => clock.time,
        random: () => 0.5,
        sleep: (delay: number) => {
          clock.delays.push(delay);
          clock.time += delay;
          return Promise.resolve();
        },
      },
    };
  }
  const longLived = () => ({
    ...ticket(),
    expiresAt: new Date(86_400_000).toISOString(),
  });

  it("extends the interval in steps, returns to normal and stops at the end", async () => {
    const { client, clock, options } = simulation((time) =>
      time < 2_000
        ? running
        : time < 150_000
          ? waiting
          : time < 160_000
            ? running
            : completed,
    );
    const result = await pollUntilTerminal(client, longLived(), options);
    assert.equal(result.job.status, "succeeded");
    assert.deepEqual(clock.delays, [
      1000,
      1000,
      ...Array<number>(30).fill(4000),
      12_500,
      12_500,
      12_500,
      1000,
    ]);
    assert.equal(clock.reads.length, clock.delays.length + 1);
  });

  it("asks far less often during a 30-minute wait than with the former fixed interval", async () => {
    const statusAt = (time: number) => (time < 1_800_000 ? waiting : completed);
    const adaptive = simulation(statusAt),
      fixed = simulation(statusAt);
    await pollUntilTerminal(adaptive.client, longLived(), adaptive.options);
    await pollUntilTerminal(fixed.client, longLived(), {
      ...fixed.options,
      pollIntervalMs: 1000,
    });
    assert.equal(fixed.clock.reads.length, 1801);
    assert.equal(adaptive.clock.reads.length, 166);
  });

  it("keeps an explicit interval", async () => {
    const { client, clock, options } = simulation((time) =>
      time < 300_000 ? waiting : completed,
    );
    await pollUntilTerminal(client, longLived(), {
      ...options,
      pollIntervalMs: 2000,
    });
    assert.deepEqual(new Set(clock.delays), new Set([2000]));
  });

  it("keeps the bounded retry of failed reads separate from the resource interval", async () => {
    let reads = 0;
    const delays: number[] = [];
    await assert.rejects(
      pollUntilTerminal(
        transport(() => {
          reads++;
          return reads === 1
            ? Promise.resolve(waiting)
            : Promise.reject(new AppError("MAINTENANCE", "maintenance", 503));
        }),
        ticket(),
        {
          random: () => 0,
          sleep: (delay) => {
            delays.push(delay);
            return Promise.resolve();
          },
        },
      ),
      { code: "MAINTENANCE" },
    );
    assert.deepEqual(delays, [3000, 1000, 2000, 4000, 8000, 8000]);
  });

  it("renews a ticket which expires between two distant reads", async () => {
    let renewals = 0;
    const { client, options } = simulation((time) =>
      time < 400_000 ? waiting : completed,
    );
    const result = await pollUntilTerminal(
      {
        ...client,
        renewJobTicket: () => {
          renewals++;
          return Promise.resolve({
            jobTicket: "new",
            expiresAt: new Date(86_400_000).toISOString(),
          });
        },
      },
      { ...ticket(), expiresAt: new Date(300_000).toISOString() },
      options,
    );
    assert.equal(renewals, 1);
    assert.equal(result.jobTicket, "new");
  });

  it.each(["pollTimeoutMs", "remainingMs"] as const)(
    "still reads the status shortly before a deadline given by %s",
    async (kind) => {
      const deadline = 200_000;
      const { client, clock, options } = simulation((time) =>
        time < deadline - 2000 ? waiting : completed,
      );
      const result = await pollUntilTerminal(client, longLived(), {
        ...options,
        ...(kind === "pollTimeoutMs"
          ? { pollTimeoutMs: deadline }
          : { remainingMs: () => deadline - clock.time }),
      });
      assert.equal(result.job.status, "succeeded");
      assert.equal(clock.time, deadline - 1000);
    },
  );

  it("does not exceed a deadline and keeps the last status", async () => {
    const { client, clock, options } = simulation(() => waiting);
    await assert.rejects(
      pollUntilTerminal(client, longLived(), {
        ...options,
        pollTimeoutMs: 200_000,
      }),
      {
        code: "RENDER_POLL_TIMEOUT",
        details: { jobId: "job_test", lastStatus: "queued" },
      },
    );
    assert.equal(clock.time, 200_000);
  });

  it("ends a long resource wait at once when it is interrupted", async () => {
    vi.useFakeTimers();
    const controller = new AbortController(),
      reason = new AppError("CLIENT_OPERATION_INTERRUPTED", "interrupted", 499);
    const result = assert.rejects(
      pollUntilTerminal(
        transport(() => Promise.resolve(waiting)),
        ticket(),
        {
          signal: controller.signal,
          random: () => 0,
        },
      ),
      reason,
    );
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort(reason);
    await result;
    assert.equal(vi.getTimerCount(), 0);
  });
});

function networkFailure(code: string) {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error("connection failed"), { code }),
  });
}

describe("status polling through the real client", () => {
  const jobId = `job_${"b".repeat(32)}`;
  const job = {
    id: jobId,
    status: "succeeded",
    sourceSize: 1,
    sourceSha256: "a".repeat(64),
    createdAt: "2026-09-07T00:00:00.000Z",
    updatedAt: "2026-09-07T00:00:00.000Z",
    errorCode: null,
    errorMessage: null,
  };
  const accepted = () => ({ ...ticket(), jobId });
  const noBackoff = { sleep: () => Promise.resolve() };
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["GATEWAY_ERROR", "Gateway request failed", 502],
    ["GATEWAY_TIMEOUT", "Gateway request timed out", 504],
  ] as const)(
    "retries a status read answered with the gateway's %s response",
    async (code, message, status) => {
      let requests = 0;
      vi.stubGlobal("fetch", () =>
        Promise.resolve(
          ++requests <= 2
            ? errorResponse(code, message, status)
            : Response.json(job),
        ),
      );
      const client = new RendererClient(
        "https://renderer.example.test",
        "fixture",
      );
      const result = await pollUntilTerminal(client, accepted(), noBackoff);
      assert.equal(result.job.status, "succeeded");
      assert.equal(requests, 3);
    },
  );

  it("reports the gateway's response once the retry budget is spent", async () => {
    let requests = 0;
    vi.stubGlobal("fetch", () => {
      requests++;
      return Promise.resolve(
        errorResponse("GATEWAY_TIMEOUT", "Gateway request timed out", 504),
      );
    });
    const client = new RendererClient(
      "https://renderer.example.test",
      "fixture",
    );
    await assert.rejects(pollUntilTerminal(client, accepted(), noBackoff), {
      code: "GATEWAY_TIMEOUT",
      message: "Gateway request timed out",
      status: 504,
    });
    assert.equal(requests, 6);
  });

  it("retries status reads whose connection is reset while the body is read", async () => {
    let requests = 0,
      brokenBodies = 0;
    const reset = () =>
      new TypeError("terminated", {
        cause: Object.assign(new Error("other side closed"), {
          code: "UND_ERR_SOCKET",
        }),
      });
    vi.stubGlobal("fetch", () => {
      if (++requests > 2) return Promise.resolve(Response.json(job));
      // The headers arrive, then the connection fails partway through the body.
      const partial = new TextEncoder().encode(
        JSON.stringify(job).slice(0, 10),
      );
      let sent = false;
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              if (!sent) {
                sent = true;
                controller.enqueue(partial);
                return;
              }
              brokenBodies++;
              controller.error(reset());
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    });
    const client = new RendererClient(
      "https://renderer.example.test",
      "fixture",
    );
    const result = await pollUntilTerminal(client, accepted(), noBackoff);
    assert.equal(result.job.status, "succeeded");
    assert.equal(requests, 3);
    assert.equal(brokenBodies, 2);
  });

  it("still reports a body that is not JSON as an invalid response", async () => {
    let requests = 0;
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        ++requests <= 2
          ? new Response("<html>Bad Gateway</html>", { status: 502 })
          : Response.json(job),
      ),
    );
    const client = new RendererClient(
      "https://renderer.example.test",
      "fixture",
    );
    await assert.rejects(client.job(jobId, "ticket"), {
      code: "INVALID_RESPONSE",
      status: 502,
    });
    const result = await pollUntilTerminal(client, accepted(), noBackoff);
    assert.equal(result.job.status, "succeeded");
    assert.equal(requests, 3);
  });

  it("retries status reads whose connection is closed before a response", async () => {
    let connections = 0;
    const server = createServer((request, response) => {
      // Close the first connection, reset the second, then answer.
      connections++;
      if (connections === 1) request.socket.destroy();
      else if (connections === 2) request.socket.resetAndDestroy();
      else
        response
          .setHeader("Content-Type", "application/json")
          .end(JSON.stringify(job));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const { port } = server.address() as AddressInfo;
      const client = new RendererClient(`http://127.0.0.1:${port}`, "fixture");
      const result = await pollUntilTerminal(client, accepted(), noBackoff);
      assert.equal(result.job.status, "succeeded");
      assert.equal(connections, 3);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("connection failures and extended status retries", () => {
  const jobId = `job_${"c".repeat(32)}`;
  const job = {
    id: jobId,
    status: "succeeded",
    sourceSize: 1,
    sourceSha256: "a".repeat(64),
    createdAt: "2026-09-07T00:00:00.000Z",
    updatedAt: "2026-09-07T00:00:00.000Z",
    errorCode: null,
    errorMessage: null,
  };
  const accepted = () => ({ ...ticket(), jobId });
  const client = () =>
    new RendererClient("https://renderer.example.test", "fixture");
  afterEach(() => vi.unstubAllGlobals());

  it.each(["ECONNREFUSED", "ECONNRESET", "UND_ERR_SOCKET"])(
    "reports a failed fetch caused by %s with a stable code and keeps the original",
    async (code) => {
      const original = networkFailure(code);
      vi.stubGlobal("fetch", () => Promise.reject(original));
      await assert.rejects(client().job(jobId, "ticket"), (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, "RENDERER_CONNECTION_FAILED");
        assert.equal(error.status, 503);
        assert.deepEqual(error.details, { cause: code });
        assert.ok(!error.message.includes(code));
        assert.equal(error.cause, original);
        return true;
      });
    },
  );

  it("reports a refused loopback connection with the stable code", async () => {
    const server = createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    const local = new RendererClient(`http://127.0.0.1:${port}`, "fixture");
    await assert.rejects(local.job(jobId, "ticket"), {
      code: "RENDERER_CONNECTION_FAILED",
      status: 503,
    });
  });

  it("reports a body read that ends with a reset connection with the stable code", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.error(networkFailure("UND_ERR_SOCKET"));
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    await assert.rejects(client().job(jobId, "ticket"), {
      code: "RENDERER_CONNECTION_FAILED",
    });
  });

  it.each([
    [
      "an abort",
      () => new DOMException("This operation was aborted", "AbortError"),
    ],
    [
      "a caller timeout",
      () =>
        new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        ),
    ],
    ["a failed fetch without a cause", () => new TypeError("fetch failed")],
    ["an unrecognized cause", () => networkFailure("CERT_HAS_EXPIRED")],
    ["an unexpected exception", () => new RangeError("custom transport bug")],
  ] as const)("leaves %s unchanged", async (_name, create) => {
    const original = create();
    vi.stubGlobal("fetch", () => Promise.reject(original));
    await assert.rejects(
      client().job(jobId, "ticket"),
      (error) => error === original,
    );
  });

  it("retries a status read through the real client after a connection failure", async () => {
    let requests = 0;
    vi.stubGlobal("fetch", () =>
      ++requests <= 2
        ? Promise.reject(networkFailure("ECONNREFUSED"))
        : Promise.resolve(Response.json(job)),
    );
    const delays: number[] = [];
    const result = await pollUntilTerminal(client(), accepted(), {
      sleep: (delay) => {
        delays.push(delay);
        return Promise.resolve();
      },
    });
    assert.equal(result.job.status, "succeeded");
    assert.equal(requests, 3);
    assert.deepEqual(delays, [1000, 2000]);
  });

  it.each([520, 521, 522, 523, 524])(
    "retries a status read answered by a CDN origin error page %s",
    async (status) => {
      let requests = 0;
      vi.stubGlobal("fetch", () =>
        Promise.resolve(
          ++requests <= 2
            ? new Response(
                `<!DOCTYPE html><html><head><title>Error ${status}</title></head><body>origin error</body></html>`,
                { status, headers: { "Content-Type": "text/html" } },
              )
            : Response.json(job),
        ),
      );
      const delays: number[] = [];
      const result = await pollUntilTerminal(client(), accepted(), {
        sleep: (delay) => {
          delays.push(delay);
          return Promise.resolve();
        },
      });
      assert.equal(result.job.status, "succeeded");
      assert.equal(requests, 3);
      assert.deepEqual(delays, [1000, 2000]);
    },
  );

  it("retries a status read answered with the renderer's maintenance response", async () => {
    let requests = 0;
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        ++requests <= 1
          ? Response.json(
              {
                error: {
                  code: "MAINTENANCE",
                  message: "New jobs are temporarily unavailable",
                },
              },
              { status: 503 },
            )
          : Response.json(job),
      ),
    );
    const result = await pollUntilTerminal(client(), accepted(), {
      sleep: () => Promise.resolve(),
    });
    assert.equal(result.job.status, "succeeded");
    assert.equal(requests, 2);
  });

  it("honours Retry-After seconds from the renderer's rate-limit response", async () => {
    let requests = 0;
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        ++requests <= 1
          ? Response.json(
              { error: { code: "RATE_LIMITED", message: "Too many requests" } },
              { status: 429, headers: { "Retry-After": "3" } },
            )
          : Response.json(job),
      ),
    );
    const delays: number[] = [];
    const result = await pollUntilTerminal(client(), accepted(), {
      sleep: (delay) => {
        delays.push(delay);
        return Promise.resolve();
      },
    });
    assert.equal(result.job.status, "succeeded");
    assert.deepEqual(delays, [3000]);
  });

  it("retries a reverse proxy's 429 page with the normal backoff when Retry-After is absent", async () => {
    let requests = 0;
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        ++requests <= 2
          ? new Response(
              "<html><head><title>429 Too Many Requests</title></head><body><center><h1>429 Too Many Requests</h1></center><hr><center>nginx</center></body></html>",
              { status: 429, headers: { "Content-Type": "text/html" } },
            )
          : Response.json(job),
      ),
    );
    const delays: number[] = [];
    const result = await pollUntilTerminal(client(), accepted(), {
      sleep: (delay) => {
        delays.push(delay);
        return Promise.resolve();
      },
    });
    assert.equal(result.job.status, "succeeded");
    assert.deepEqual(delays, [1000, 2000]);
  });

  it("caps a long Retry-After by the retry maximum and then by the polling deadline", async () => {
    let delays: number[] = [],
      requests = 0;
    const counted = () => {
      requests++;
      return Promise.resolve(
        Response.json(
          { error: { code: "RATE_LIMITED", message: "Too many requests" } },
          { status: 429, headers: { "Retry-After": "3600" } },
        ),
      );
    };
    vi.stubGlobal("fetch", counted);
    await assert.rejects(
      pollUntilTerminal(client(), accepted(), {
        sleep: (delay) => {
          delays.push(delay);
          return Promise.resolve();
        },
      }),
      { code: "RATE_LIMITED", status: 429 },
    );
    assert.equal(requests, 6);
    assert.deepEqual(delays, Array(5).fill(maxStatusRetryAfterMs));
    delays = [];
    let time = 1_000_000;
    await assert.rejects(
      pollUntilTerminal(client(), accepted(), {
        now: () => time,
        pollTimeoutMs: 10_000,
        sleep: (delay) => {
          delays.push(delay);
          time += delay;
          return Promise.resolve();
        },
      }),
      { code: "RENDER_POLL_TIMEOUT" },
    );
    assert.deepEqual(delays, [10_000]);
  });

  it("parses Retry-After as seconds or an HTTP-date", () => {
    const wall = () => Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");
    assert.equal(retryAfterMs("5", wall), 5000);
    assert.equal(retryAfterMs(" 0 ", wall), 0);
    assert.equal(retryAfterMs("Wed, 21 Oct 2015 07:28:30 GMT", wall), 30_000);
    assert.equal(
      retryAfterMs("Wednesday, 21-Oct-15 07:28:10 GMT", wall),
      10_000,
    );
    assert.equal(retryAfterMs("Wed Oct 21 07:28:02 2015", wall), 2000);
    assert.equal(retryAfterMs("Wed, 21 Oct 2015 07:00:00 GMT", wall), 0);
    for (const invalid of [
      undefined,
      "",
      "-1",
      "1.5",
      "soon",
      "2015-10-21T07:28:30Z",
      "Wed, 21 Oct 2015 07:28:30 PST",
    ])
      assert.equal(retryAfterMs(invalid, wall), undefined);
  });

  it("retries the first status read of an accepted Job", async () => {
    let requests = 0;
    const delays: number[] = [];
    const result = await readAcceptedJob(
      {
        job: () =>
          ++requests <= 2
            ? Promise.reject(
                new AppError("GATEWAY_ERROR", "Gateway request failed", 502),
              )
            : Promise.resolve(completed),
      },
      ticket(),
      undefined,
      undefined,
      {
        sleep: (delay) => {
          delays.push(delay);
          return Promise.resolve();
        },
      },
    );
    assert.equal(result.status, "succeeded");
    assert.equal(requests, 3);
    assert.deepEqual(delays, [1000, 2000]);
  });

  it("keeps the accepted-Job diagnostic and replay details after the retries are spent", async () => {
    let requests = 0;
    vi.stubGlobal("fetch", () => {
      requests++;
      return Promise.reject(networkFailure("ECONNRESET"));
    });
    const replay = {
      idempotencyKey: "fixture-replay-key",
      projectId: "project_fixture",
      revisionId: "revision_fixture",
    };
    await assert.rejects(
      readAcceptedJob(client(), accepted(), undefined, replay, {
        sleep: () => Promise.resolve(),
      }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, "RENDER_STATUS_UNAVAILABLE");
        assert.equal(error.status, 503);
        assert.equal(
          error.message,
          `Job ${jobId} was accepted. Check its status before submitting again.`,
        );
        assert.deepEqual(error.details, { ...replay, jobId, lastStatus: null });
        return true;
      },
    );
    assert.equal(requests, 6);
  });

  it("stops retrying the accepted Job's status when the caller cancels", async () => {
    let requests = 0;
    const caller = new AbortController(),
      reason = new AppError(
        "CLIENT_OPERATION_INTERRUPTED",
        "caller canceled",
        499,
      );
    await assert.rejects(
      readAcceptedJob(
        {
          job: () => {
            requests++;
            return Promise.reject(
              new AppError("GATEWAY_TIMEOUT", "Gateway request timed out", 504),
            );
          },
        },
        ticket(),
        caller.signal,
        undefined,
        {
          sleep: () => {
            caller.abort(reason);
            return Promise.resolve();
          },
        },
      ),
      { code: "CLIENT_OPERATION_INTERRUPTED" },
    );
    assert.equal(requests, 1);
  });

  it("does not repeat Job creation after a connection failure", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", (input: URL, init?: RequestInit) => {
      requests.push(`${init?.method ?? "GET"} ${input.pathname}`);
      return Promise.reject(networkFailure("ECONNRESET"));
    });
    await assert.rejects(
      createSourceRenderJob(client(), `source_${"d".repeat(32)}`, "main.tex", {
        idempotencyKey: "fixture-admission-key",
      }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, "RENDER_ADMISSION_UNCERTAIN");
        assert.equal(error.details?.admissionUncertain, true);
        assert.equal(error.details.idempotencyKey, "fixture-admission-key");
        assert.equal(error.details.cause, "ECONNRESET");
        return true;
      },
    );
    assert.deepEqual(requests, ["POST /api/v1/render-tickets"]);
  });

  it("does not repeat ticket renewal after a rate limit or connection failure", async () => {
    for (const failure of [
      new AppError("RATE_LIMITED", "Too many requests", 429),
      new AppError("RENDERER_CONNECTION_FAILED", "Connection failed", 503),
    ]) {
      let renewals = 0;
      await assert.rejects(
        pollUntilTerminal(
          transport(
            () =>
              Promise.reject(new AppError("INVALID_TICKET", "expired", 401)),
            () => {
              renewals++;
              return Promise.reject(failure);
            },
          ),
          ticket(),
          { sleep: () => Promise.resolve() },
        ),
        (error) => error === failure,
      );
      assert.equal(renewals, 1);
    }
  });

  it.each(["ENOTFOUND", "EAI_FAIL"])(
    "reports %s with the stable code without retrying it",
    async (code) => {
      let requests = 0;
      vi.stubGlobal("fetch", () => {
        requests++;
        return Promise.reject(networkFailure(code));
      });
      await assert.rejects(
        pollUntilTerminal(client(), accepted(), {
          sleep: () => {
            throw new Error("No backoff expected");
          },
        }),
        (error: unknown) => {
          assert.ok(error instanceof AppError);
          assert.equal(error.code, "RENDERER_CONNECTION_FAILED");
          assert.deepEqual(error.details, { cause: code });
          return true;
        },
      );
      assert.equal(requests, 1);
    },
  );

  it("returns the accepted-Job diagnostic within its budget despite repeated Retry-After 30", async () => {
    let time = 5_000_000,
      requests = 0;
    const delays: number[] = [];
    const replay = {
      idempotencyKey: "fixture-replay-key",
      projectId: "project_fixture",
      revisionId: "revision_fixture",
    };
    await assert.rejects(
      readAcceptedJob(
        {
          job: () => {
            requests++;
            return Promise.reject(
              withRetryAfter(
                new AppError("RATE_LIMITED", "Too many requests", 429),
                "30",
              ),
            );
          },
        },
        accepted(),
        undefined,
        replay,
        {
          now: () => time,
          sleep: (delay) => {
            delays.push(delay);
            time += delay;
            return Promise.resolve();
          },
        },
      ),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, "RENDER_STATUS_UNAVAILABLE");
        assert.equal(error.status, 503);
        assert.equal(
          error.message,
          `Job ${jobId} was accepted. Check its status before submitting again.`,
        );
        assert.deepEqual(error.details, {
          lastErrorCode: "RATE_LIMITED",
          lastErrorStatus: 429,
          ...replay,
          jobId,
          lastStatus: null,
        });
        return true;
      },
    );
    assert.ok(delays.reduce((total, delay) => total + delay, 0) <= 20_000);
    assert.deepEqual(delays, [20_000]);
    assert.equal(requests, 2);
  });

  it("ends a status read that does not answer within the accepted-Job budget", async () => {
    await assert.rejects(
      readAcceptedJob(
        {
          job: () => new Promise<never>(() => {}),
        },
        accepted(),
        undefined,
        undefined,
        { budgetMs: 20 },
      ),
      {
        code: "RENDER_STATUS_UNAVAILABLE",
        details: { jobId, lastStatus: null },
      },
    );
  });

  describe("body reads", () => {
    const payload = Buffer.from("artifact bytes for a verified download");
    const sha256 = createHash("sha256").update(payload).digest("hex");
    let root: string;
    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });
    const brokenBody = (signal?: AbortSignal) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(payload.subarray(0, 8));
        },
        pull(controller) {
          if (signal) return new Promise<void>(() => {});
          controller.error(networkFailure("UND_ERR_SOCKET"));
        },
      });

    it("reports a connection lost during an artifact download with the stable code", async () => {
      root = await mkdtemp(join(tmpdir(), "connection-download-"));
      vi.stubGlobal("fetch", () =>
        Promise.resolve(new Response(brokenBody(), { status: 200 })),
      );
      await assert.rejects(
        client().download(
          "https://renderer.example.test/api/v1/jobs/job/artifacts/result.pdf",
          "ticket",
          join(root, "result.pdf"),
          { size: payload.length, sha256 },
        ),
        {
          code: "RENDERER_CONNECTION_FAILED",
          details: { cause: "UND_ERR_SOCKET" },
        },
      );
    });

    it("keeps an abort during an artifact download unchanged", async () => {
      root = await mkdtemp(join(tmpdir(), "connection-download-"));
      const caller = new AbortController();
      vi.stubGlobal("fetch", () => {
        setTimeout(() => caller.abort(new Error("caller canceled")), 20);
        return Promise.resolve(
          new Response(brokenBody(caller.signal), { status: 200 }),
        );
      });
      await assert.rejects(
        client().download(
          "https://renderer.example.test/api/v1/jobs/job/artifacts/result.pdf",
          "ticket",
          join(root, "result.pdf"),
          { size: payload.length, sha256 },
          { signal: caller.signal },
        ),
        (error: unknown) => {
          assert.ok(!(error instanceof AppError));
          assert.equal((error as Error).name, "AbortError");
          return true;
        },
      );
    });

    it("reports a connection lost during a Source download with the stable code", async () => {
      root = await mkdtemp(join(tmpdir(), "connection-download-"));
      vi.stubGlobal("fetch", () =>
        Promise.resolve(
          new Response(brokenBody(), {
            status: 200,
            headers: {
              "Content-Type": "application/zip",
              "X-Source-Download-Size": String(payload.length),
              "Content-Digest": `sha-256=:${Buffer.from(sha256, "hex").toString("base64")}:`,
            },
          }),
        ),
      );
      const sink = () =>
        new Writable({
          write(_chunk, _encoding, callback) {
            callback();
          },
        });
      await assert.rejects(
        client().downloadSource(
          { sourceId: `source_${"e".repeat(32)}` },
          (write) => write(sink()),
        ),
        {
          code: "RENDERER_CONNECTION_FAILED",
        },
      );
    });

    it("reports a connection lost while reading an error reply with the stable code", async () => {
      root = await mkdtemp(join(tmpdir(), "connection-download-"));
      const target =
        "https://renderer.example.test/api/v1/jobs/job/artifacts/result.pdf";
      vi.stubGlobal("fetch", () =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              pull(controller) {
                controller.error(networkFailure("ECONNRESET"));
              },
            }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          ),
        ),
      );
      await assert.rejects(
        client().download(target, "ticket", join(root, "result.pdf"), {
          size: payload.length,
          sha256,
        }),
        {
          code: "RENDERER_CONNECTION_FAILED",
          details: { cause: "ECONNRESET" },
        },
      );
      vi.stubGlobal("fetch", () =>
        Promise.resolve(
          new Response("<html>Internal error</html>", { status: 500 }),
        ),
      );
      await assert.rejects(
        client().download(target, "ticket", join(root, "result.pdf"), {
          size: payload.length,
          sha256,
        }),
        {
          code: "HTTP_ERROR",
          status: 500,
        },
      );
    });

    it("reports a preview reply that is not JSON as a structured error", async () => {
      vi.stubGlobal("fetch", () =>
        Promise.resolve(
          new Response("<html>Service Unavailable</html>", {
            status: 503,
            headers: { "Content-Type": "text/html" },
          }),
        ),
      );
      await assert.rejects(client().preparePreview(jobId, 1, "ticket"), {
        code: "INVALID_RESPONSE",
        status: 503,
      });
    });

    it("reports a connection lost while reading a preview reply with the stable code", async () => {
      vi.stubGlobal("fetch", () =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              pull(controller) {
                controller.error(networkFailure("ECONNRESET"));
              },
            }),
            { status: 503, headers: { "Content-Type": "application/json" } },
          ),
        ),
      );
      await assert.rejects(client().preparePreview(jobId, 1, "ticket"), {
        code: "RENDERER_CONNECTION_FAILED",
      });
    });
  });

  it("reports an SVG retry whose reply is lost as an uncertain admission with the key to reuse", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", (input: URL, init?: RequestInit) => {
      requests.push(`${init?.method ?? "GET"} ${input.pathname}`);
      return Promise.reject(networkFailure("ECONNRESET"));
    });
    const root = await mkdtemp(join(tmpdir(), "connection-svg-"));
    try {
      await assert.rejects(
        retrySvgJob(client(), jobId, root, {
          idempotencyKey: "fixture-svg-retry-key",
        }),
        (error: unknown) => {
          assert.ok(error instanceof AppError);
          assert.equal(error.code, "RENDER_ADMISSION_UNCERTAIN");
          assert.deepEqual(error.details, {
            cause: "ECONNRESET",
            admissionUncertain: true,
            idempotencyKey: "fixture-svg-retry-key",
            retryOfJobId: jobId,
          });
          return true;
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    assert.equal(requests.length, 1);
    assert.match(requests[0] ?? "", /^POST /);
  });
});
