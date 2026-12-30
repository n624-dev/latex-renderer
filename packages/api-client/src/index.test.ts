import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { retryAfterOf } from "@latex-renderer/shared";
import { RendererClient } from "./index.js";

afterEach(() => vi.unstubAllGlobals());

describe("RendererClient Job admission", () => {
  it("still rejects invalid admissions with a valid receipt", async () => {
    const client = new RendererClient(
      "https://renderer.example.test",
      "fixture",
    );
    const jobId = "job_" + "a".repeat(32);
    const options = { requestFontReceipt: true };
    const send = vi.fn(() =>
      Promise.resolve(
        Response.json({
          jobId,
          job: { id: jobId, retryOf: jobId, status: "queued" },
          fontReceipt: { status: "recorded", items: [] },
        }),
      ),
    );
    vi.stubGlobal("fetch", send);
    await expect(
      client.retryJob(jobId, "receipt-retry-key", options),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    await expect(
      client.renderProjectRevision(
        "project_" + "b".repeat(32),
        "revision_" + "c".repeat(32),
        "receipt-render-key",
        undefined,
        options,
      ),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE", details: { jobId } });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("ignores malformed receipts independently of both admissions without resubmitting", async () => {
    const projectId = "project_" + "a".repeat(32);
    const revisionId = "revision_" + "b".repeat(32);
    const jobId = "job_" + "c".repeat(32);
    const original = "job_" + "d".repeat(32);
    const pin = { id: "font_" + "e".repeat(32), version: "old" };
    const key = "receipt-compatibility";
    const client = new RendererClient(
      "https://renderer.example.test",
      "fixture",
    );
    const options = { requestFontReceipt: true };
    const send = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", send);
    for (const fontReceipt of [
      undefined,
      null,
      { status: "partial", items: [pin] },
      { status: "unavailable", items: [pin] },
      { status: "recorded", items: [pin, pin] },
      { status: "recorded", items: [pin, { id: "", version: "x" }] },
      { status: "recorded", items: [{ ...pin, version: "bad\nversion" }] },
      { status: "recorded", items: [{ ...pin, name: "untrusted" }] },
    ]) {
      const admission = {
        projectId,
        revisionId,
        jobId,
        jobTicket: "ticket".repeat(4),
        expiresAt: "2027-01-01T00:00:00Z",
      };
      send
        .mockClear()
        .mockResolvedValueOnce(Response.json({ ...admission, fontReceipt }))
        .mockResolvedValueOnce(
          Response.json({
            job: { id: jobId, retryOf: original, status: "queued" },
            fontReceipt,
          }),
        );
      expect(
        await client.renderProjectRevision(
          projectId,
          revisionId,
          key,
          undefined,
          options,
        ),
      ).toEqual(admission);
      expect(await client.retryJob(original, key, options)).toEqual({
        jobId,
        retryOfJobId: original,
        status: "queued",
      });
      expect(send).toHaveBeenCalledTimes(2);
      for (const [, init] of send.mock.calls)
        expect(new Headers(init?.headers).get("Prefer")).toBe(
          "render-font-receipt-v1",
        );
    }
  });

  it.each(["source", "revision"])(
    "rejects a malformed Job ID in a %s reply",
    async (kind) => {
      const projectId = `project_${"a".repeat(32)}`;
      const revisionId = `revision_${"b".repeat(32)}`;
      const key = "malformed-admission-job-id";
      const client = new RendererClient(
        "https://renderer.example.test",
        "fixture",
      );
      vi.stubGlobal("fetch", () =>
        Promise.resolve(
          Response.json({
            projectId,
            revisionId,
            jobId: "unusable",
            jobTicket: "private-job-ticket",
            expiresAt: "2026-08-12T00:00:00.000Z",
          }),
        ),
      );
      const submit =
        kind === "source"
          ? client.createSourceJob(`source_${"c".repeat(32)}`, "main.tex", key)
          : client.renderProjectRevision(projectId, revisionId, key);
      await expect(submit).rejects.toMatchObject({
        code: "INVALID_RESPONSE",
        status: 502,
        details: undefined,
      });
    },
  );
});

describe("RendererClient preview requests", () => {
  it("backs off after quick busy replies and accepts a late chosen-size PNG", async () => {
    vi.useFakeTimers();
    try {
      const start = Date.now();
      const calls: number[] = [];
      vi.stubGlobal("fetch", () => {
        calls.push(Date.now() - start);
        if (calls.length === 13) return Promise.resolve(new Response("png"));
        return Promise.resolve(
          Response.json(
            { error: { code: "PREVIEW_BUSY" } },
            {
              status: 503,
              headers: { "Retry-After": calls.length === 1 ? "9" : "2" },
            },
          ),
        );
      });
      const request = new RendererClient(
        "https://renderer.example.test",
        "fixture",
      ).preparePreview("job_fixture", 1, "ticket", {
        resolution: { mode: "dpi", value: 300 },
      });
      const result = expect(request).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(100_000);
      await result;
      expect(calls).toEqual([
        0, 9000, 13000, 21000, 29000, 37000, 45000, 53000, 61000, 69000, 77000,
        85000, 93000,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not reuse a busy reason after a later pending reply omits it", async () => {
    vi.useFakeTimers();
    try {
      let first = true;
      vi.stubGlobal("fetch", () => {
        const message = first
          ? "The rendering service is busy. New work is waiting."
          : undefined;
        first = false;
        return Promise.resolve(
          Response.json(
            { error: { code: "PREVIEW_PENDING", message } },
            { status: 503, headers: { "Retry-After": "2" } },
          ),
        );
      });
      const request = new RendererClient(
        "https://renderer.example.test",
        "fixture",
      ).preparePreview("job_fixture", 1, "ticket");
      const result = expect(request).rejects.toMatchObject({
        code: "PREVIEW_PENDING",
        message: "Preview is not ready; retry shortly",
      });
      await vi.advanceTimersByTimeAsync(60_000);
      await result;
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds an HTTP-date Retry-After by the chosen-size deadline", async () => {
    vi.useFakeTimers();
    try {
      const after = new Date(Date.now() + 180_000).toUTCString();
      const fetcher = vi.fn(() =>
        Promise.resolve(
          Response.json(
            { error: { code: "PREVIEW_QUEUE_FULL" } },
            { status: 503, headers: { "Retry-After": after } },
          ),
        ),
      );
      vi.stubGlobal("fetch", fetcher);
      const request = new RendererClient(
        "https://renderer.example.test",
        "fixture",
      ).preparePreview("job_fixture", 1, "ticket", {
        resolution: { mode: "dpi", value: 300 },
      });
      const result = expect(request).rejects.toMatchObject({
        code: "PREVIEW_QUEUE_FULL",
      });
      await vi.advanceTimersByTimeAsync(100_000);
      await result;
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a chosen-size retry during backoff", async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn(() =>
        Promise.resolve(
          Response.json({ error: { code: "PREVIEW_BUSY" } }, { status: 503 }),
        ),
      );
      vi.stubGlobal("fetch", fetcher);
      const controller = new AbortController();
      const request = new RendererClient(
        "https://renderer.example.test",
        "fixture",
      ).preparePreview("job_fixture", 1, "ticket", {
        resolution: { mode: "dpi", value: 300 },
        signal: controller.signal,
      });
      await vi.advanceTimersByTimeAsync(1000);
      controller.abort();
      await expect(request).rejects.toMatchObject({ name: "AbortError" });
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["PREVIEW_PENDING", "PREVIEW_BUSY", "PREVIEW_QUEUE_FULL"])(
    "keeps %s distinct when its time limit ends",
    async (code) => {
      let now = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        vi.stubGlobal("fetch", () => {
          now += 60_000;
          return Promise.resolve(
            Response.json(
              { error: { code, message: `State ${code}` } },
              { status: 503, headers: { "Retry-After": "2" } },
            ),
          );
        });
        const error: unknown = await new RendererClient(
          "https://renderer.example.test",
          "fixture",
        )
          .preparePreview("job_fixture", 1, "ticket-fixture")
          .catch((cause: unknown) => cause);
        expect(error).toMatchObject({
          code,
          message: `State ${code}`,
          status: 503,
        });
        expect(retryAfterOf(error)).toBe("2");
      } finally {
        clock.mockRestore();
      }
    },
  );

  it("waits longer than a minute for a PNG in a chosen size", async () => {
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const fetcher = vi.fn(() => {
        now += 61_000;
        return Promise.resolve(
          fetcher.mock.calls.length > 1
            ? new Response("png")
            : Response.json(
                { error: { code: "PREVIEW_PENDING", message: "Pending" } },
                { status: 503 },
              ),
        );
      });
      vi.stubGlobal("fetch", fetcher);
      const client = new RendererClient(
        "https://renderer.example.test",
        "fixture",
      );
      const prepare = (options = {}) =>
        client.preparePreview("job_fixture", 1, "ticket-fixture", options);
      await prepare({ resolution: { mode: "dpi", value: 300 } });
      expect(fetcher).toHaveBeenCalledTimes(2);
      fetcher.mockClear();
      await expect(prepare()).rejects.toMatchObject({
        code: "PREVIEW_PENDING",
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("RendererClient Source cancellation", () => {
  it.each(["headers", "body"])(
    "interrupts a stalled reservation response waiting for %s",
    async (phase) => {
      const stalled = new ReadableStream<Uint8Array>();
      const fetcher = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(
        () =>
          phase === "headers"
            ? new Promise<Response>(() => {})
            : Promise.resolve(new Response(stalled)),
      );
      vi.stubGlobal("fetch", fetcher);
      const controller = new AbortController();
      const reason = new Error("Source reservation canceled");
      const pending = new RendererClient(
        "https://renderer.example.test",
        "fixture",
      ).createSource(42, "a".repeat(64), "source-key", {
        signal: controller.signal,
      });
      const rejected = expect(pending).rejects.toBe(reason);
      expect(fetcher.mock.calls[0]?.[1].signal).toBe(controller.signal);
      if (phase === "body")
        await vi.waitFor(() => expect(stalled.locked).toBe(true));
      controller.abort(reason);
      await rejected;
    },
  );

  it("interrupts an unresponsive upload and closes its ZIP stream", async () => {
    const root = await mkdtemp(join(tmpdir(), "api-client-source-"));
    try {
      const path = join(root, "source.zip");
      const size = 1024 ** 2;
      await writeFile(path, Buffer.alloc(size));
      const fetcher = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(
        () => new Promise<Response>(() => {}),
      );
      vi.stubGlobal("fetch", fetcher);
      const controller = new AbortController();
      const reason = new Error("Source upload canceled");
      const pending = new RendererClient(
        "https://renderer.example.test",
        "fixture",
      ).uploadSource(
        {
          sourceId: `source_${"a".repeat(32)}`,
          expiresAt: new Date().toISOString(),
          uploadRequired: true,
          uploadTicket: "source-upload-ticket",
          uploadUrl: "https://renderer.example.test/upload",
        },
        path,
        size,
        { signal: controller.signal },
      );
      const rejected = expect(pending).rejects.toBe(reason);
      const init = fetcher.mock.calls[0]?.[1];
      expect(init?.signal).toBe(controller.signal);
      if (!(init?.body instanceof ReadableStream))
        throw new Error("Expected ZIP stream");
      const reader = (init.body as ReadableStream<Uint8Array>).getReader();
      expect((await reader.read()).done).toBe(false);
      controller.abort(reason);
      await rejected;
      await expect(reader.closed).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("RendererClient cache safety", () => {
  it.each([404, 405])(
    "falls back only when Source limit discovery is unavailable (%i)",
    async (status) => {
      const fetcher = vi.fn((url: URL, init?: RequestInit) => {
        expect(url.pathname).toBe("/api/v1/source-tickets");
        expect(init?.redirect).toBe("error");
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          "Bearer fixture",
        );
        return Promise.resolve(Response.json({}, { status }));
      });
      vi.stubGlobal("fetch", fetcher);
      await expect(
        new RendererClient(
          "https://renderer.example.test",
          "fixture",
        ).sourceLimits(),
      ).resolves.toBeUndefined();
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );

  it("reads limits from the selected origin again after reconfiguration", async () => {
    const first = "https://first.example.test";
    const second = "https://second.example.test";
    const reduced = {
      maxUploadBytes: 4096,
      maxExtractedBytes: 8192,
      maxFileCount: 100,
      maxZipEntries: 105,
    };
    const raised = {
      maxUploadBytes: 32 * 1024 ** 2,
      maxExtractedBytes: 128 * 1024 ** 2,
      maxFileCount: 600,
      maxZipEntries: 1200,
    };
    const byOrigin = new Map([
      [first, reduced],
      [second, raised],
    ]);
    const requests: string[] = [];
    vi.stubGlobal("fetch", (url: URL, init?: RequestInit) => {
      requests.push(url.origin);
      expect(url.pathname).toBe("/api/v1/source-tickets");
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe(`Bearer ${url.hostname}`);
      expect(headers.get("Cache-Control")).toBe("no-store");
      return Promise.resolve(Response.json(byOrigin.get(url.origin)));
    });
    const a = new RendererClient(first, "first.example.test");
    const b = new RendererClient(second, "second.example.test");
    await expect(a.sourceLimits()).resolves.toEqual(reduced);
    await expect(b.sourceLimits()).resolves.toEqual(raised);
    byOrigin.set(first, { ...reduced, maxFileCount: 60 });
    await expect(a.sourceLimits()).resolves.toEqual({
      ...reduced,
      maxFileCount: 60,
    });
    expect(requests).toEqual([first, second, first]);
  });

  it.each([
    [401, "UNAUTHORIZED"],
    [403, "FORBIDDEN"],
    [429, "RATE_LIMITED"],
    [503, "SERVICE_UNAVAILABLE"],
  ])(
    "propagates discovery failure %i without a legacy fallback",
    async (status, code) => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue(
            Response.json(
              { error: { code, message: "Discovery failed" } },
              { status },
            ),
          ),
      );
      await expect(
        new RendererClient(
          "https://renderer.example.test",
          "fixture",
        ).sourceLimits(),
      ).rejects.toMatchObject({ code, status });
    },
  );

  it("rejects a malformed limits document and propagates network failure", async () => {
    const disconnected = new TypeError("fetch failed");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ maxUploadBytes: 0, maxFileCount: 500 }),
        )
        .mockRejectedValueOnce(disconnected),
    );
    const client = new RendererClient(
      "https://renderer.example.test",
      "fixture",
    );
    await expect(client.sourceLimits()).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      status: 502,
    });
    await expect(client.sourceLimits()).rejects.toBe(disconnected);
  });

  it("uses owner-scoped saved Project endpoints without changing temporary render requests", async () => {
    const projectId = `project_${"a".repeat(32)}`,
      revisionId = `revision_${"b".repeat(32)}`,
      sourceId = `source_${"c".repeat(32)}`,
      calls: Array<{ path: string; method: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: URL, init?: RequestInit) => {
        calls.push({
          path: input.pathname + input.search,
          method: init?.method ?? "GET",
          body:
            typeof init?.body === "string"
              ? (JSON.parse(init.body) as unknown)
              : null,
        });
        const headers = new Headers(init?.headers);
        expect(headers.get("Authorization")).toBe("Bearer lrk_test");
        if (input.pathname.endsWith("/render"))
          return Promise.resolve(
            Response.json({
              projectId,
              revisionId,
              jobId: `job_${"d".repeat(32)}`,
              jobTicket: "short-lived-job-ticket",
              expiresAt: "2026-08-12T00:00:00.000Z",
            }),
          );
        if (input.pathname.endsWith("/revisions"))
          return Promise.resolve(
            Response.json({
              id: revisionId,
              projectId,
              sourceId,
              revisionNumber: 1,
              entrypoint: "main.tex",
              outputs: ["pdf"],
            }),
          );
        if (input.pathname.endsWith("/jobs"))
          return Promise.resolve(
            Response.json({ items: [], hasMore: false, nextCursor: null }),
          );
        if (input.pathname.endsWith(`/${projectId}`))
          return Promise.resolve(
            Response.json({
              id: projectId,
              displayName: "Draft",
              createdAt: "2026-08-11T00:00:00.000Z",
              updatedAt: "2026-08-11T00:00:00.000Z",
              revisionCount: 0,
              latestRevision: null,
              revisions: [],
              revisionsHasMore: false,
              revisionsNextCursor: null,
            }),
          );
        return Promise.resolve(
          Response.json({ items: [], hasMore: false, nextCursor: null }),
        );
      }),
    );
    const client = new RendererClient("https://gateway.example", "lrk_test");
    expect((await client.listProjects({ pageSize: 10 })).items).toEqual([]);
    expect((await client.getProject(projectId)).id).toBe(projectId);
    expect(
      (await client.listProjectRevisionJobs(projectId, revisionId)).items,
    ).toEqual([]);
    expect(
      (
        await client.attachProjectRevision({
          projectId,
          sourceId,
          entrypoint: "main.tex",
          displayName: "First",
          originalFilename: "main.tex",
        })
      ).id,
    ).toBe(revisionId);
    expect(
      (
        await client.renderProjectRevision(
          projectId,
          revisionId,
          "project-render-123456789",
        )
      ).revisionId,
    ).toBe(revisionId);
    expect(calls.map((call) => call.path)).toEqual([
      "/api/v1/projects?pageSize=10",
      `/api/v1/projects/${projectId}`,
      `/api/v1/projects/${projectId}/revisions/${revisionId}/jobs`,
      `/api/v1/projects/${projectId}/revisions`,
      `/api/v1/projects/${projectId}/revisions/${revisionId}/render`,
    ]);
    expect(calls[3]?.body).toMatchObject({ sourceId, outputs: ["pdf"] });
    expect(calls[4]?.body).toEqual({});
  });
  it.each(["same-size", "short", "long"])(
    "rejects %s artifact corruption without replacing the destination",
    async (kind) => {
      const expected = Buffer.from("correct"),
        actual = Buffer.from(
          kind === "same-size"
            ? "CORRUPT"
            : kind === "short"
              ? "short"
              : "much too long",
        );
      vi.stubGlobal(
        "fetch",
        vi.fn(() => Promise.resolve(new Response(actual))),
      );
      const root = await mkdtemp(join(tmpdir(), "artifact-integrity-")),
        destination = join(root, "result.pdf");
      try {
        await writeFile(destination, "previous");
        const client = new RendererClient(
          "https://gateway.example",
          "lrk_test",
        );
        await expect(
          client.download(
            client.artifactUrl("job_test", "result.pdf"),
            "ticket",
            destination,
            {
              size: expected.length,
              sha256: createHash("sha256").update(expected).digest("hex"),
            },
          ),
        ).rejects.toMatchObject({ code: "ARTIFACT_INTEGRITY_MISMATCH" });
        expect(await readFile(destination, "utf8")).toBe("previous");
        expect(await readdir(root)).toEqual(["result.pdf"]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
  it("cache-busts job status requests and asks every cache layer not to store them", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        Response.json({
          id: "job_0123456789abcdef0123456789abcdef",
          status: "running",
          sourceSize: 10,
          sourceSha256: "a".repeat(64),
          createdAt: "2026-08-08T00:00:00.000Z",
          updatedAt: "2026-08-08T00:00:01.000Z",
          errorCode: null,
          errorMessage: null,
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = new RendererClient("https://gateway.example", "lrk_test", {
      trustedRendererOrigins: ["https://renderer.example"],
    });
    const job = await client.job(
      "https://renderer.example",
      "job_0123456789abcdef0123456789abcdef",
      "ticket",
    );

    expect(job).toMatchObject({
      retentionExpiresAt: null,
      artifacts: [],
      previews: [],
    });

    const [input, init] = fetchMock.mock.calls[0] as unknown as [
      URL,
      RequestInit,
    ];
    expect(input.searchParams.get("fresh")).toMatch(/^\d+-[0-9a-f-]{36}$/);
    expect(init.cache).toBe("no-store");
    expect(new Headers(init.headers).get("Cache-Control")).toBe("no-store");
    expect(new Headers(init.headers).get("Pragma")).toBe("no-cache");
  });

  it("cache-busts artifact downloads", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(new Uint8Array([1, 2, 3]))),
    );
    vi.stubGlobal("fetch", fetchMock);
    const root = await mkdtemp(join(tmpdir(), "latex-renderer-api-client-"));
    const destination = join(root, "result.pdf");
    try {
      const client = new RendererClient("https://gateway.example", "lrk_test", {
        trustedRendererOrigins: ["https://renderer.example"],
      });
      await client.download(
        "https://renderer.example/v1/jobs/job_test/artifacts/result.pdf",
        "ticket",
        destination,
        {
          size: 3,
          sha256: createHash("sha256")
            .update(Buffer.from([1, 2, 3]))
            .digest("hex"),
        },
      );
      const [input, init] = fetchMock.mock.calls[0] as unknown as [
        URL,
        RequestInit,
      ];
      expect(input.searchParams.has("fresh")).toBe(true);
      expect(init.cache).toBe("no-store");
      expect(await readFile(destination)).toEqual(Buffer.from([1, 2, 3]));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("uses Source plus entrypoint without re-uploading a deduplication hit", async () => {
    const sourceId = "source_0123456789abcdef0123456789abcdef",
      fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            sourceId,
            uploadRequired: false,
            expiresAt: "2026-08-12T00:00:00.000Z",
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            jobId: "job_0123456789abcdef0123456789abcdef",
            jobTicket: "job-ticket-value",
            expiresAt: "2026-08-12T00:00:00.000Z",
          }),
        );
    vi.stubGlobal("fetch", fetchMock);
    const client = new RendererClient("https://gateway.example", "lrk_test"),
      source = await client.createSource(
        42,
        "a".repeat(64),
        "source-key-123456",
      ),
      job = await client.createSourceJob(
        source.sourceId,
        "chapters/report.tex",
        "render-key-123456",
      );
    await client.uploadSource(source, "/not/read.zip", 42);

    expect(job.jobId).toBe("job_0123456789abcdef0123456789abcdef");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [sourceUrl, sourceInit] = fetchMock.mock.calls[0] as unknown as [
        URL,
        RequestInit,
      ],
      [renderUrl, renderInit] = fetchMock.mock.calls[1] as unknown as [
        URL,
        RequestInit,
      ];
    expect(sourceUrl.pathname).toBe("/api/v1/source-tickets");
    expect(renderUrl.pathname).toBe("/api/v1/render-tickets");
    expect(typeof sourceInit.body).toBe("string");
    expect(JSON.parse(sourceInit.body as string)).toEqual({
      size: 42,
      sha256: "a".repeat(64),
    });
    expect(typeof renderInit.body).toBe("string");
    expect(JSON.parse(renderInit.body as string)).toEqual({
      sourceId,
      entrypoint: "chapters/report.tex",
      outputs: ["pdf"],
    });
    expect(JSON.stringify(source)).not.toContain("ticket-value");
  });

  it("rejects insecure API origins except loopback development URLs", () => {
    expect(
      () => new RendererClient("http://gateway.example", "lrk_test"),
    ).toThrow(/HTTPS/);
    expect(
      () => new RendererClient("http://127.0.0.1:3100", "lrk_test"),
    ).not.toThrow();
    expect(
      () => new RendererClient("http://[::1]:3100", "lrk_test"),
    ).not.toThrow();
  });

  it("does not send bearer tickets to an untrusted artifact origin", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const root = await mkdtemp(join(tmpdir(), "latex-renderer-api-client-"));
    try {
      const client = new RendererClient("https://gateway.example", "lrk_test");
      await expect(
        client.download(
          "https://untrusted.example/result.pdf",
          "job-ticket",
          join(root, "result.pdf"),
          { size: 1, sha256: "a".repeat(64) },
        ),
      ).rejects.toMatchObject({ code: "UNTRUSTED_CREDENTIAL_ORIGIN" });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not send upload tickets to an origin injected into a response", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = new RendererClient("https://gateway.example", "lrk_test");
    await expect(
      client.upload(
        {
          jobId: "job_0123456789abcdef0123456789abcdef",
          uploadTicket: "upload-ticket-value",
          jobTicket: "job-ticket-value",
          uploadUrl: "https://untrusted.example/upload",
          expiresAt: "2026-08-12T00:00:00.000Z",
        },
        "/not/read.zip",
        1,
      ),
    ).rejects.toMatchObject({ code: "UNTRUSTED_CREDENTIAL_ORIGIN" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
