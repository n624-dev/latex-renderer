import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RendererClient } from "../packages/api-client/src/index.js";
import {
  acceptedJobRecovery,
  createSourceRenderJob,
  downloadJobArtifacts,
  renderFailureRecovery,
  renderProject,
  renderSource,
  withClientOperationDeadline,
  type ClientCoreEvent,
} from "../packages/client-core/src/index.js";
import type { JobResponse } from "../packages/contracts/src/index.js";
import { AppError } from "@latex-renderer/shared";

const wireSourceId = `source_${"c".repeat(32)}`;
const wireJobId = `job_${"b".repeat(32)}`;
const wireAdmission = "POST /api/v1/render-tickets";
const wireTicket = "initial-job-ticket-fixture";
const wireJob = `GET /api/v1/jobs/${wireJobId}`;
const wireRenew = `POST /api/v1/job-tickets/${wireJobId}`;
const wirePdf = `${wireJob}/artifacts/result.pdf`;
const wireLog = `${wireJob}/artifacts/compile.log`;
const wirePreview = `${wireJob}/previews/page-1.png`;
const wireSvg = "svg/objects/math-000001.svg";
const wireArtifactFiles = new Map([
  [wirePdf, "result.pdf"],
  [wireLog, "compile.log"],
  [wirePreview, "page-1.png"],
  [`${wireJob}/artifacts/${wireSvg}`, wireSvg],
]);

const temporaryRoots: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("completed Job artifact download", () => {
  it.each(["advertised expiry", "server rejects expired ticket"] as const)(
    "renews across preview preparation and sequential downloads on %s",
    async (expiry) => {
      const output = join(await temporaryRoot(), "output");
      const startedAt = Date.now();
      let now = startedAt;
      let expiresAt = 0;
      let issued = 0;
      let prepared = false;
      const reads: string[] = [];
      const rejected: string[] = [];
      const client = renderWire((route, init) => {
        const authorization = new Headers(init?.headers).get("Authorization");
        if (route === wireRenew) {
          expect(authorization).toBe("Bearer fixture-key");
          expiresAt = now + 120_000;
          return renewal(`ticket-${++issued}`, expiresAt);
        }
        const file = wireArtifactFiles.get(route);
        if (file === undefined && route !== wireJob) return;
        if (authorization !== `Bearer ticket-${issued}` || now >= expiresAt) {
          rejected.push(route);
          return wireError("INVALID_TICKET", 401);
        }
        if (file === undefined) {
          reads.push(prepared ? "metadata" : "status");
          if (!prepared) return jobBeforePreview();
        } else if (route === wirePreview && !prepared) {
          prepared = true;
          reads.push("prepare preview");
          now += 120_001;
        } else {
          reads.push(file);
          now += 120_001;
        }
      });

      const result = await withClientOperationDeadline((signal) =>
        downloadJobArtifacts(client, wireJobId, output, {
          signal,
          previewPages: [1],
          now: () => (expiry === "advertised expiry" ? now : startedAt),
        }),
      );

      expect(issued).toBe(5);
      expect(rejected).toEqual(
        expiry === "advertised expiry"
          ? []
          : [wireJob, wireLog, wirePreview, `${wireJob}/artifacts/${wireSvg}`],
      );
      expect(reads).toEqual([
        "status",
        "prepare preview",
        "metadata",
        "result.pdf",
        "compile.log",
        "page-1.png",
        wireSvg,
      ]);
      expect(result.job.id).toBe(wireJobId);
      for (const file of [
        "result.pdf",
        "compile.log",
        "previews/page-1.png",
        wireSvg,
      ])
        expect(await readFile(join(output, file), "utf8")).toBe(
          file.replace(/^previews\//, ""),
        );
    },
  );

  it.each([
    ["HTTP_ERROR", 503],
    ["INSUFFICIENT_SCOPE", 403],
    ["API_KEY_INACTIVE", 401],
  ] as const)(
    "keeps the previous generation when renewal returns %s",
    async (code, status) => {
      const output = join(await temporaryRoot(), "output");
      await mkdir(output, { mode: 0o700 });
      await writeFile(join(output, "result.pdf"), "previous PDF");
      const requests: string[] = [];
      let renewals = 0;
      const client = renderWire((route) => {
        requests.push(route);
        if (route === wireRenew)
          return ++renewals === 1
            ? renewal()
            : code === "HTTP_ERROR"
              ? Response.json({}, { status })
              : wireError(code, status);
        if (route === wireLog) return wireError("INVALID_TICKET", 401);
      });

      await expect(
        withClientOperationDeadline((signal) =>
          downloadJobArtifacts(client, wireJobId, output, { signal }),
        ),
      ).rejects.toMatchObject({ code, status });
      expect(requests).toEqual([
        wireRenew,
        wireJob,
        wirePdf,
        wireLog,
        wireRenew,
      ]);
      expect(await readdir(output)).toEqual(["result.pdf"]);
      expect(await readFile(join(output, "result.pdf"), "utf8")).toBe(
        "previous PDF",
      );
    },
  );

  it.each(["deadline during renewal", "cancel during log"] as const)(
    "keeps the previous generation on %s",
    async (scenario) => {
      const output = join(await temporaryRoot(), "output");
      await mkdir(output, { mode: 0o700 });
      await writeFile(join(output, "result.pdf"), "previous PDF");
      const reached = deferred<AbortSignal | null | undefined>();
      const canceledBody = deferred<undefined>();
      const controller = new AbortController();
      const requests: string[] = [];
      let renewals = 0;
      let operationSignal: AbortSignal | undefined;
      const deadline = scenario === "deadline during renewal";
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const client = renderWire((route, init) => {
        requests.push(route);
        if (route === wireRenew) {
          if (++renewals === 1) return renewal();
          if (!deadline) return renewal("refreshed-ticket");
          reached.resolve(init?.signal);
          return new Promise<Response>(() => {});
        }
        if (route === wirePdf)
          return vi
            .advanceTimersByTimeAsync(75)
            .then(() => new Response("result.pdf"));
        if (route !== wireLog) return;
        if (renewals === 1) return wireError("INVALID_TICKET", 401);
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          "Bearer refreshed-ticket",
        );
        return new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              stream.enqueue(new TextEncoder().encode("compile."));
            },
            pull() {
              reached.resolve(init?.signal);
            },
            cancel() {
              canceledBody.resolve(undefined);
            },
          }),
        );
      });
      const result = withClientOperationDeadline(
        (signal) => {
          operationSignal = signal;
          return downloadJobArtifacts(client, wireJobId, output, { signal });
        },
        { signal: controller.signal, timeoutMs: 100 },
      ).catch((error: unknown) => error);

      const requestSignal = await Promise.race([reached.promise, result]);
      expect(requestSignal).toBeInstanceOf(AbortSignal);
      expect(requestSignal).toBe(operationSignal);
      if (deadline) await vi.advanceTimersByTimeAsync(25);
      else
        controller.abort(
          new AppError("CLIENT_CANCELED", "Canceled locally", 499),
        );
      expect(await result).toMatchObject({
        code: deadline ? "CLIENT_OPERATION_TIMEOUT" : "CLIENT_CANCELED",
      });
      if (!deadline) await canceledBody.promise;
      expect(requests).toEqual([
        wireRenew,
        wireJob,
        wirePdf,
        wireLog,
        wireRenew,
        ...(deadline ? [] : [wireLog]),
      ]);
      expect(await readdir(output)).toEqual(["result.pdf"]);
      expect(await readFile(join(output, "result.pdf"), "utf8")).toBe(
        "previous PDF",
      );
    },
  );

  it.each([
    "initial ticket",
    "preview preparation",
    "preview metadata",
  ] as const)(
    "bounds unresponsive %s with the operation signal",
    async (phase) => {
      const output = join(await temporaryRoot(), "output");
      const reached = deferred<AbortSignal | null | undefined>();
      const stalled = new Promise<Response>(() => {});
      let statusReads = 0;
      const client = renderWire((route, init) => {
        if (route === wireRenew && phase !== "initial ticket") return renewal();
        if (route === wireJob && statusReads++ === 0) return jobBeforePreview();
        if (
          (route === wireRenew && phase === "initial ticket") ||
          (route === wirePreview && phase === "preview preparation") ||
          (route === wireJob && phase === "preview metadata")
        ) {
          reached.resolve(init?.signal);
          return stalled;
        }
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const result = withClientOperationDeadline(
        (signal) =>
          downloadJobArtifacts(client, wireJobId, output, {
            signal,
            previewPages: [1],
          }),
        { timeoutMs: 100 },
      ).catch((error: unknown) => error);
      const signal = await Promise.race([reached.promise, result]);
      expect(signal).toBeInstanceOf(AbortSignal);
      await vi.advanceTimersByTimeAsync(100);
      expect(signal).toHaveProperty("aborted", true);
      expect(
        await Promise.race([result, Promise.resolve("still pending")]),
      ).toMatchObject({ code: "CLIENT_OPERATION_TIMEOUT" });
      await expect(lstat(output)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );
});

describe("client core", () => {
  it("renews on expiry between PDF, log, PNG and SVG using the HTTP client", async () => {
    const output = join(await temporaryRoot(), "output");
    let now = Date.now();
    const expiresAt = () => new Date(now + 120_000).toISOString();
    const reads: [string, string | null][] = [];
    let renewals = 0;
    const client = renderWire((route, init) => {
      if (route === "POST /api/v1/render-tickets")
        return Response.json({
          jobId: wireJobId,
          jobTicket: wireTicket,
          expiresAt: expiresAt(),
        });
      if (route === wireRenew)
        return Response.json({
          jobTicket: `renewed-ticket-${++renewals}`,
          expiresAt: expiresAt(),
        });
      const file = wireArtifactFiles.get(route);
      if (file === undefined) return;
      reads.push([file, new Headers(init?.headers).get("Authorization")]);
      now += 120_001;
      return new Response(file);
    });
    const result = await renderSource(client, wireSourceId, {
      now: () => now,
      outputDirectory: output,
    });

    expect(reads).toEqual([
      ["result.pdf", `Bearer ${wireTicket}`],
      ["compile.log", "Bearer renewed-ticket-1"],
      ["page-1.png", "Bearer renewed-ticket-2"],
      [wireSvg, "Bearer renewed-ticket-3"],
    ]);
    expect(renewals).toBe(3);
    for (const file of [
      "result.pdf",
      "compile.log",
      "previews/page-1.png",
      wireSvg,
    ])
      expect(await readFile(join(output, file), "utf8")).toBe(
        file.replace(/^previews\//, ""),
      );
    expect(result.job.id).toBe(wireJobId);
  });

  it.each([
    ["renewal failure", "HTTP_ERROR", 1, 1],
    ["revocation", "TICKET_REVOKED", 1, 0],
    ["still expired after renewal", "INVALID_TICKET", 2, 1],
  ] as const)(
    "stops artifact retrieval on %s and keeps the previous generation",
    async (scenario, code, logReads, renewalCount) => {
      const output = join(await temporaryRoot(), "output");
      await mkdir(output, { mode: 0o700 });
      await writeFile(join(output, "result.pdf"), "previous PDF");
      const previous = JSON.stringify({ id: "job_previous" });
      await writeFile(join(output, "job.json"), previous);
      const requests: string[] = [];
      const fetcher = renderWire((route) => {
        requests.push(route);
        if (route === wireRenew)
          return scenario === "renewal failure"
            ? Response.json({}, { status: 503 })
            : Response.json({
                jobTicket: "renewed-ticket-fixture",
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
              });
        if (route !== wireLog) return;
        return Response.json(
          {
            error: {
              code:
                scenario === "revocation" ? "TICKET_REVOKED" : "INVALID_TICKET",
              message: "Artifact ticket rejected",
            },
          },
          { status: 401 },
        );
      });
      const events: ClientCoreEvent[] = [];
      await expect(
        renderSource(fetcher, wireSourceId, {
          outputDirectory: output,
          onEvent: (event) => events.push(event),
        }),
      ).rejects.toMatchObject({
        code,
        details: { jobId: wireJobId, lastStatus: "succeeded" },
      });
      expect(requests.filter((route) => route === wireRenew)).toHaveLength(
        renewalCount,
      );
      expect(requests.filter((route) => route === wireLog)).toHaveLength(
        logReads,
      );
      expect(requests.filter((route) => wireArtifactFiles.has(route))).toEqual([
        `${wireJob}/artifacts/result.pdf`,
        ...Array<string>(logReads).fill(wireLog),
      ]);
      expect(events.some(({ type }) => type === "artifact.downloaded")).toBe(
        false,
      );
      expect(await readdir(output)).toEqual(["job.json", "result.pdf"]);
      expect(await readFile(join(output, "result.pdf"), "utf8")).toBe(
        "previous PDF",
      );
      expect(await readFile(join(output, "job.json"), "utf8")).toBe(
        previous,
      );
    },
  );

  describe.each(["timeout", "cancel"] as const)(
    "operation %s",
    (interruption) => {
      it.each([
        ["GET /api/v1/source-tickets", undefined],
        ["POST /api/v1/source-tickets", undefined],
        ["PUT /upload", undefined],
        [wireAdmission, undefined],
        [wireJob, null],
        [`GET /api/v1/jobs/${wireJobId}/artifacts/result.pdf`, "succeeded"],
      ] as const)("interrupts a stalled %s", async (phase, lastStatus) => {
        const root = await temporaryRoot();
        await writeFile(join(root, "main.tex"), "fixture");
        const output = join(root, "output");
        if (lastStatus === "succeeded") {
          await mkdir(output, { mode: 0o700 });
          await writeFile(join(output, "result.pdf"), "prior PDF");
        }
        const reached = deferred<AbortSignal | undefined>();
        const controller = new AbortController();
        const cancel = new AppError("CLIENT_CANCELED", "Canceled locally", 499);
        const admissionKeys: (string | null)[] = [];
        const uploadDelay =
          interruption === "timeout" &&
          (phase === wireAdmission || phase === wireJob)
            ? 75
            : 0;
        const client = renderWire((route, init) => {
          if (route === wireAdmission)
            admissionKeys.push(
              new Headers(init?.headers).get("Idempotency-Key"),
            );
          if (route === "PUT /upload" && uploadDelay > 0)
            return new Response(init?.body).arrayBuffer().then(async () => {
              await vi.advanceTimersByTimeAsync(uploadDelay);
              return new Response(null, { status: 204 });
            });
          if (route !== phase) return;
          const signal = init?.signal ?? undefined;
          if (lastStatus === "succeeded")
            return new Response(
              new ReadableStream<Uint8Array>({
                start(stream) {
                  stream.enqueue(new TextEncoder().encode("result."));
                },
                pull() {
                  reached.resolve(signal);
                },
              }),
            );
          reached.resolve(signal);
          return new Promise<Response>((_resolve, reject) =>
            signal?.addEventListener(
              "abort",
              () => reject(signal.reason as Error),
              { once: true },
            ),
          );
        });
        const events: ClientCoreEvent[] = [];
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const result = withClientOperationDeadline(
          (signal) =>
            renderProject(client, root, {
              signal,
              outputDirectory: output,
              onEvent: (event) => events.push(event),
            }),
          { signal: controller.signal, timeoutMs: 100 },
        ).catch((error: unknown) => error);
        const signal = await Promise.race([reached.promise, result]);
        expect(signal).toBeInstanceOf(AbortSignal);
        if (interruption === "cancel") controller.abort(cancel);
        else await vi.advanceTimersByTimeAsync(100 - uploadDelay);

        const error = await result;
        expect(error).toMatchObject({
          code:
            interruption === "cancel"
              ? "CLIENT_CANCELED"
              : "CLIENT_OPERATION_TIMEOUT",
          message:
            interruption === "cancel"
              ? cancel.message
              : "The local operation timed out. Check the status of any accepted Job before submitting again.",
          status: interruption === "cancel" ? cancel.status : 504,
        });
        expect(acceptedJobRecovery(error)).toEqual(
          lastStatus === undefined
            ? undefined
            : { jobId: wireJobId, lastStatus },
        );
        if (phase === wireAdmission) {
          expect(admissionKeys).toHaveLength(1);
          expect(renderFailureRecovery(error)).toEqual({
            admissionUncertain: true,
            idempotencyKey: admissionKeys[0],
            sourceId: wireSourceId,
          });
        }
        expect(events.filter(({ type }) => type === "job.queued")).toEqual(
          lastStatus === undefined
            ? []
            : [{ type: "job.queued", jobId: wireJobId }],
        );
        expect(events.some(({ type }) => type === "artifact.downloaded")).toBe(
          false,
        );
        if (lastStatus === "succeeded") {
          expect(await readdir(output)).toEqual(["result.pdf"]);
          expect(await readFile(join(output, "result.pdf"), "utf8")).toBe(
            "prior PDF",
          );
        } else {
          await expect(lstat(output)).rejects.toMatchObject({ code: "ENOENT" });
        }
      });
    },
  );

  it.each([wireAdmission, wireJob])(
    "bounds the %s call even when the underlying request ignores abort",
    async (phase) => {
      const reached = deferred<AbortSignal | undefined>();
      const client = renderWire((route, init) => {
        if (route !== phase) return;
        reached.resolve(init?.signal ?? undefined);
        return new Promise<Response>(() => {});
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const response = withClientOperationDeadline((signal) =>
        createSourceRenderJob(client, wireSourceId, "main.tex", { signal }),
      ).catch((error: unknown) => error);
      const signal = await Promise.race([reached.promise, response]);
      expect(signal).toBeInstanceOf(AbortSignal);
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      expect(signal).toHaveProperty("aborted", true);
      // The accepted Job's first status read has its own shorter budget.
      expect(await response).toMatchObject(
        phase === wireAdmission
          ? {
              code: "CLIENT_OPERATION_TIMEOUT",
              message:
                "The local operation timed out. Check the status of any accepted Job before submitting again.",
              details: { admissionUncertain: true },
            }
          : {
              code: "RENDER_STATUS_UNAVAILABLE",
              message: `Job ${wireJobId} was accepted. Check its status before submitting again.`,
              details: { jobId: wireJobId, lastStatus: null },
            },
      );
    },
  );

  it("keeps the Job ID from a partial admission reply", async () => {
    const client = renderWire((route) => {
      if (route === wireAdmission) return Response.json({ jobId: wireJobId });
    });
    const outputDirectory = join(await temporaryRoot(), "output");
    await expect(
      renderSource(client, wireSourceId, { outputDirectory }),
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      details: { admissionUncertain: true, jobId: wireJobId, lastStatus: null },
    });
  });

  it("preserves an explicit server rejection", async () => {
    const client = renderWire((route) => {
      if (route === wireAdmission)
        return Response.json(
          {
            error: { code: "SOURCE_NOT_READY", message: "Source is not ready" },
          },
          { status: 409 },
        );
    });
    const outputDirectory = join(await temporaryRoot(), "output");
    await expect(
      renderSource(client, wireSourceId, { outputDirectory }),
    ).rejects.toMatchObject({
      code: "SOURCE_NOT_READY",
      status: 409,
      details: undefined,
    });
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function renewal(jobTicket = wireTicket, expiresAt = Date.now() + 3_600_000) {
  return Response.json({
    jobTicket,
    expiresAt: new Date(expiresAt).toISOString(),
  });
}

function wireError(code: string, status: number) {
  return Response.json({ error: { code, message: code } }, { status });
}

function jobBeforePreview() {
  return Response.json({
    ...job("succeeded"),
    id: wireJobId,
    previewPageCount: 1,
    previews: [],
  });
}

function renderWire(
  override: (
    route: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
): RendererClient {
  const origin = "https://renderer.example.test";
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  vi.stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    const route = `${init?.method ?? "GET"} ${url.pathname}`;
    const response = override(route, init);
    if (response !== undefined) return response;
    switch (route) {
      case "GET /api/v1/source-tickets":
        return Response.json({
          maxUploadBytes: 4096,
          maxExtractedBytes: 4096,
          maxFileCount: 4,
          maxZipEntries: 4,
        });
      case "POST /api/v1/source-tickets":
        return Response.json({
          sourceId: wireSourceId,
          uploadRequired: true,
          uploadUrl: `${origin}/upload`,
          uploadTicket: "source-upload-ticket",
          expiresAt,
        });
      case "PUT /upload":
        if (!(init?.body instanceof ReadableStream))
          throw new Error("Expected ZIP stream");
        await new Response(init.body).arrayBuffer();
        return new Response(null, { status: 204 });
      case "POST /api/v1/render-tickets":
        return Response.json({
          jobId: wireJobId,
          jobTicket: wireTicket,
          expiresAt,
        });
      case wireJob:
        return Response.json({
          ...job("succeeded"),
          id: wireJobId,
          artifacts: [
            artifact("pdf", "result.pdf"),
            artifact("log", "compile.log"),
            artifact("svg", wireSvg),
          ],
        });
      default: {
        const file = wireArtifactFiles.get(route);
        if (file !== undefined) return new Response(file);
        throw new Error(`Unexpected fixture request ${route}`);
      }
    }
  });
  return new RendererClient(origin, "fixture-key");
}

function job(status: JobResponse["status"]): JobResponse {
  const artifacts = [
    artifact("log", "compile.log"),
    artifact("errors", "errors.json"),
    ...(status === "succeeded" ? [artifact("pdf", "result.pdf")] : []),
  ];
  return {
    id: "job_test",
    status,
    sourceSize: 100,
    sourceSha256: "a".repeat(64),
    createdAt: "2026-08-11T00:00:00.000Z",
    updatedAt: "2026-08-11T00:00:00.000Z",
    errorCode: status === "failed" ? "LATEX_ERROR" : null,
    errorMessage: status === "failed" ? "Compilation failed" : null,
    retentionExpiresAt: "2026-08-12T00:00:00.000Z",
    artifacts: status === "canceled" ? [] : artifacts,
    previews:
      status === "succeeded"
        ? [artifact("preview", "previews/page-1.png")]
        : [],
  };
}

function artifact(
  type: string,
  relativePath: string,
): JobResponse["artifacts"][number] {
  return {
    type,
    relativePath,
    size: Buffer.byteLength(relativePath.replace(/^previews\//, "")),
    sha256: createHash("sha256")
      .update(relativePath.replace(/^previews\//, ""))
      .digest("hex"),
    createdAt: "2026-08-11T00:00:00.000Z",
    downloadUrl: `/api/v1/jobs/job_test/artifacts/${relativePath}`,
  };
}

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "client-core-test-"));
  temporaryRoots.push(root);
  return root;
}
