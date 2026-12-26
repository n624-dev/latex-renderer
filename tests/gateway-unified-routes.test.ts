import { describe, expect, it } from "vitest";
import app from "../apps/gateway-worker/src/index.js";
const env = {
  INTERNAL_API: {
    fetch: () => Promise.resolve(new Response(null, { status: 500 })),
  },
};
describe("unified gateway routes", () => {
  it("rejects invalid ids on canonical renewal route", async () => {
    const response = await app.request(
      "/api/v1/job-tickets/nope",
      {
        method: "POST",
        headers: {
          Authorization:
            "Bearer lrk_11111111111111111111111111111111_1111111111111111111111111111111111111111111",
          "Content-Type": "application/json",
          "Content-Length": "2",
        },
        body: "{}",
      },
      env,
    );
    expect(response.status).toBe(400);
  });
  it("rejects unsupported methods before reaching the private API", async () => {
    expect(
      (await app.request("/api/v1/render-tickets", { method: "GET" }, env))
        .status,
    ).toBe(405);
  });
  it("does not expose upload routes", async () => {
    expect(
      (
        await app.request(
          "/api/v1/jobs/job_00000000000000000000000000000000/source",
          { method: "PUT" },
          env,
        )
      ).status,
    ).toBe(404);
  });
});

it("propagates cancellation and the line range to the private log route", async () => {
  const jobId = `job_${"0".repeat(32)}`;
  const controller = new AbortController();
  const reason = new Error("Log read canceled");
  let upstreamSignal: AbortSignal | null | undefined;
  let upstreamId: string | null = null;
  let upstreamUrl: string | undefined;
  const response = await app.request(
    `/api/v1/job-tickets/${jobId}/log?startLine=2&endLine=3`,
    {
      headers: {
        "X-Request-Id": "x".repeat(129),
        Authorization: `Bearer lrk_${"1".repeat(32)}_${"a".repeat(43)}`,
      },
      signal: controller.signal,
    },
    {
      INTERNAL_API: {
        fetch: (input, init) => {
          upstreamUrl = input instanceof URL ? input.href : undefined;
          upstreamId = new Headers(init?.headers).get("X-Request-Id");
          upstreamSignal = init?.signal;
          controller.abort(reason);
          return Promise.resolve(Response.json({ log: {} }));
        },
      },
    },
  );
  expect(response.status).toBe(200);
  expect(upstreamId).toMatch(/^[a-f0-9-]{36}$/);
  expect(response.headers.get("X-Request-Id")).toBe(upstreamId);
  expect(upstreamUrl).toBe(
    `http://internal-api.local/internal/v1/jobs/${jobId}/log?startLine=2&endLine=3`,
  );
  expect(upstreamSignal?.reason).toBe(reason);
});

it("correlates an older internal API error with the replacement request ID", async () => {
  const key = `lrk_${"1".repeat(32)}_${"a".repeat(43)}`;
  let forwarded: string | null = null;
  const error = { code: "UNAUTHORIZED", message: "Authentication required" };
  const response = await app.request(
    "/api/v1/projects",
    { headers: { Authorization: `Bearer ${key}`, "X-Request-Id": key } },
    {
      INTERNAL_API: {
        fetch: (_input, init) => {
          forwarded = new Headers(init?.headers).get("X-Request-Id");
          return Promise.resolve(Response.json({ error }, { status: 401 }));
        },
      },
    },
  );
  expect(response.status).toBe(401);
  expect(forwarded).toMatch(/^[a-f0-9-]{36}$/);
  expect(response.headers.get("X-Request-Id")).toBe(forwarded);
  expect(await response.json()).toEqual({
    error: { ...error, requestId: forwarded },
  });
});
