import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import { ApiKeyService } from "@latex-renderer/auth";
import type { RenderApiScope } from "../../packages/contracts/src/index.js";
import { RendererDatabase } from "@latex-renderer/database";
import { TicketService } from "@latex-renderer/ticket";
import {
  DEFAULT_RESOURCE_LIMITS,
  AppError,
  type ResourceLimits,
} from "@latex-renderer/shared";
import { RendererClient } from "../../packages/api-client/src/index.js";
import { RemoteRenderService } from "../../packages/remote-mcp-core/src/index.js";
import {
  gatewayRoute,
  proxyGatewayJson,
} from "../../packages/gateway-core/src/index.js";
import { createInternalApp } from "../../apps/internal-api/src/app.js";
import { createRendererApp } from "../../apps/renderer-api/src/app.js";
import { processJob } from "../../apps/renderer-worker/src/job-processor.js";
import { processPreview } from "../../apps/renderer-worker/src/preview-processor.js";
import { recordFailure } from "../../apps/renderer-worker/src/failure.js";
import type { WorkerConfig } from "../../apps/renderer-worker/src/config.js";
import type { diagnosticWriter } from "../../deploy/scripts/service-diagnostics.mjs";
import * as docker from "../../apps/renderer-worker/src/docker.js";
import { applyMigrationsThrough } from "../fixtures/database-migrations.js";

export const realPipelineImage = process.env.SOURCE_PIPELINE_RENDERER_IMAGE;
if (
  realPipelineImage !== undefined &&
  !/^sha256:[a-f0-9]{64}$/.test(realPipelineImage)
)
  throw new Error("Source pipeline E2E requires an immutable local image ID");

export function pipelineDocument(pages = 1, text = "Pipeline") {
  return `% pipeline-pages: ${pages}\n\\documentclass{article}\n\\begin{document}\n${Array.from({ length: pages }, () => text).join("\\newpage\n")}\n\\end{document}\n`;
}

// HTTP tests use three independent loopback listeners by default. Limit tests
// can dispatch to the same handlers in process, and DB/Worker-only tests can
// disable HTTP entirely. Ordinary (no-image) tests mock the Docker child.
export async function sourcePipelineFixture(
  overrides: Partial<ResourceLimits> = {},
  options: {
    lazyPreviews?: boolean;
    renderScopes?: readonly RenderApiScope[];
    authoringScopes?: readonly RenderApiScope[];
    maxUserStorageBytes?: number;
    maxOutputBytes?: number;
    inProcess?: boolean;
    authoringRuntime?: string;
    listenForHttp?: boolean;
    sameOriginUploads?: boolean;
    sourceLimitDiscoveryStatus?: 404 | 405 | 503;
    dropGatewayReply?: (request: Request, status: number) => boolean;
    compileLog?: string;
    schemaVersion?: number;
  } = {},
) {
  // All consumers must see the same instance limits, not only the MCP producer.
  const limits = { ...DEFAULT_RESOURCE_LIMITS, ...overrides };
  const maxUserStorageBytes = options.maxUserStorageBytes ?? 20 * 1024 * 1024;
  const maxOutputBytes = options.maxOutputBytes ?? 1024 * 1024;
  const root = await mkdtemp(join(tmpdir(), "source-pipeline-"));
  const gatePath = join(root, "renderer-gate");
  const database = await createFixtureDatabase(root);
  const servers: Server[] = [],
    children: ChildProcess[] = [];
  const sourceInputs: string[] = [];
  const containers = new Map<ChildProcess, string>();
  let run: Promise<void> | undefined;
  let restoreSpawn = () => {};
  let restoreFetch = () => {};
  let flushDiagnostics = async () => {};
  const close = async () => {
    for (const child of children) {
      child.stdin?.end();
      if (child.exitCode === null && child.signalCode === null) {
        const name = containers.get(child);
        if (name !== undefined) await docker.dockerStop(name);
        child.kill();
      }
    }
    await run?.catch(() => undefined);
    await flushDiagnostics();
    restoreSpawn();
    restoreFetch();
    const stopped = await Promise.allSettled(
      servers.map(
        (server) =>
          new Promise<void>((done, reject) => {
            if (!server.listening) {
              done();
              return;
            }
            server.close((error) => (error ? reject(error) : done()));
            server.closeAllConnections();
          }),
      ),
    );
    database.close();
    await rm(root, { recursive: true, force: true });
    const failures = stopped.filter((result) => result.status === "rejected");
    if (failures.length)
      throw new AggregateError(
        failures.map((result) => result.reason as unknown),
        "Fixture HTTP cleanup failed",
      );
  };
  try {
    const compileLogPath = join(root, "fixture-compile.log");
    if (options.compileLog !== undefined) {
      assert.equal(realPipelineImage, undefined);
      await writeFile(compileLogPath, options.compileLog);
    }
    if (options.schemaVersion === undefined) database.migrate();
    else applyMigrationsThrough(database, options.schemaVersion);
    const storage = join(root, "storage");
    await mkdir(storage);
    const timestamp = new Date().toISOString();
    for (const user of ["pipeline_user", "pipeline_other"])
      database.users.insertInvitation({
        id: user,
        displayName: user,
        role: "user",
        createdBy: "fixture",
        timestamp,
      });
    const apiKeys = new ApiKeyService(
      database,
      new Map([["v1", Buffer.alloc(32, 7)]]),
      "v1",
    );
    const tokens = ["pipeline_user", "pipeline_user", "pipeline_other"].map(
      (user, index) => {
        const account = `pipeline_account_${index}`,
          key = apiKeys.create("render");
        database.serviceAccounts.insert({
          id: account,
          ownerUserId: user,
          name: account,
          clientType: "generic",
          timestamp,
        });
        database.apiKeys.insert({
          id: key.id,
          serviceAccountId: account,
          name: account,
          prefix: key.prefix,
          kind: key.kind,
          secretHash: key.secretHash,
          pepperId: key.pepperId,
          scopes: [
            ...(options.renderScopes ?? ["render:create", "render:read:own"]),
            ...(options.authoringScopes ?? []),
          ],
          createdAt: timestamp,
          createdBy: "fixture",
        });
        return key.token;
      },
    );
    const tickets = new TicketService(
      database,
      "latex-renderer",
      "latex-render",
      { kid: "v1", secret: Buffer.alloc(32, 9) },
      [],
    );
    const requests: Array<{ method: string; path: string }> = [];
    const handlers = new Map<
      string,
      (request: Request) => Promise<Response> | Response
    >();
    if (options.inProcess) {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (input, init) => {
          const request = new Request(input, init);
          // Native fetch adds this header for string bodies on the wire.
          if (
            typeof init?.body === "string" &&
            !request.headers.has("Content-Length")
          )
            request.headers.set(
              "Content-Length",
              String(Buffer.byteLength(init.body)),
            );
          const handler = handlers.get(new URL(request.url).origin);
          assert.ok(
            handler,
            "Source pipeline fetch must stay within the fixture",
          );
          return handler(request);
        });
      restoreFetch = () => fetchSpy.mockRestore();
    }
    const http = async (
      fetcher: (request: Request) => Promise<Response> | Response,
    ) => {
      if (options.inProcess) {
        const origin = `http://127.0.0.1:${30_000 + handlers.size}`;
        handlers.set(origin, fetcher);
        return origin;
      }
      if (options.listenForHttp === false)
        return "https://source-pipeline.invalid";
      const server = createServer((incoming, outgoing) => {
        void (async () => {
          const address = server.address();
          assert.ok(address && typeof address !== "string");
          const headers = new Headers();
          for (const [name, value] of Object.entries(incoming.headers))
            if (value !== undefined)
              headers.set(
                name,
                Array.isArray(value) ? value.join(", ") : value,
              );
          const method = incoming.method ?? "GET";
          const init: RequestInit & { duplex: "half" } = {
            method,
            headers,
            duplex: "half",
          };
          if (method !== "GET" && method !== "HEAD")
            init.body = Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
          const request = new Request(
            `http://127.0.0.1:${address.port}${incoming.url}`,
            init,
          );
          const response = await fetcher(request);
          outgoing.writeHead(
            response.status,
            Object.fromEntries(response.headers),
          );
          if (response.body)
            await pipeline(
              Readable.fromWeb(
                response.body as Parameters<typeof Readable.fromWeb>[0],
              ),
              outgoing,
            );
          else outgoing.end();
        })().catch((error: unknown) =>
          outgoing.destroy(
            error instanceof Error ? error : new Error("Fixture HTTP error"),
          ),
        );
      });
      servers.push(server);
      await new Promise<void>((done, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", done);
      });
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      return `http://127.0.0.1:${address.port}`;
    };
    const renderer = createRendererApp({
      database,
      tickets,
      storageRoot: storage,
      ...limits,
      minFreeStorageBytes: 0,
      artifactRetentionHours: 24,
    });
    const rendererOrigin = await http((request) => {
      requests.push({
        method: request.method,
        path: new URL(request.url).pathname,
      });
      return renderer.fetch(request);
    });
    const origin = await http(async (request) => {
      const url = new URL(request.url),
        path = url.pathname;
      requests.push({ method: request.method, path });
      if (
        options.sourceLimitDiscoveryStatus !== undefined &&
        request.method === "GET" &&
        path === "/api/v1/source-tickets"
      )
        return Response.json(
          {
            error: {
              code: "LIMITS_UNAVAILABLE",
              message: "Limits unavailable",
            },
          },
          { status: options.sourceLimitDiscoveryStatus },
        );
      const route = gatewayRoute(path, request.method);
      // The real public ingress sends large transfers/status straight to the
      // Renderer API; only small JSON requests use the shared gateway core.
      if (route === undefined) {
        const response = await fetch(
          new Request(new URL(path + url.search, rendererOrigin), request),
          {
            redirect: "error",
          },
        );
        if (options.dropGatewayReply?.(request, response.status)) {
          await response.body?.cancel();
          throw new Error("Fixture dropped the gateway reply");
        }
        return response;
      }
      if (typeof route === "string")
        return Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
      const response = await proxyGatewayJson({
        request,
        requestId: "pipeline-test",
        upstreamPath: route.upstreamPath,
        idempotencyRequired: route.idempotencyRequired,
        bodyRequired: route.bodyRequired,
        fetchUpstream: (url, init) =>
          fetch(new URL(url.pathname + url.search, internalOrigin), init),
      });
      if (options.dropGatewayReply?.(request, response.status))
        throw new Error("Fixture dropped the gateway reply");
      // The gateway application adds this header around the shared core.
      response.headers.set("X-Request-Id", "pipeline-test");
      return response;
    });
    const internal = createInternalApp({
      database,
      apiKeys,
      tickets,
      rendererPublicUrl: options.sameOriginUploads ? origin : rendererOrigin,
      rendererVersion: options.authoringRuntime ?? "pipeline-test",
      maxUploadBytes: limits.maxUploadBytes,
      sourceLimits: limits,
      ...(options.authoringScopes && {
        storageRoot: storage,
        environmentRoot: join(root, "environment"),
      }),
      maxOutputBytes,
      maxQueueLength: 20,
      maxUserStorageBytes,
    });
    const internalOrigin = await http((request) => internal.fetch(request));
    const clients = tokens.map(
      (token) =>
        new RendererClient(origin, token, {
          trustedRendererOrigins: [rendererOrigin],
        }),
    );
    const [client, sibling, outsider] = clients;
    assert.ok(client && sibling && outsider);
    const config: WorkerConfig = {
      ...limits,
      databasePath: join(root, "test.sqlite3"),
      storageRoot: storage,
      image: realPipelineImage ?? `sha256:${"0".repeat(64)}`,
      workerId: "pipeline_worker",
      seccompProfile: resolve("deploy/security/seccomp.json"),
      apparmorProfile: undefined,
      maxOutputBytes,
      maxOutputFileCount: 100,
      maxOutputDirectoryCount: 20,
      maxLogBytes: 256 * 1024,
      maxSvgObjects: 20,
      maxSvgBytes: 256 * 1024,
      maxSvgTotalBytes: 1024 * 1024,
      svgConversionTimeoutSeconds: 60,
      containerUid: process.getuid?.() || 10_000,
      containerGid: process.getgid?.() || 10_000,
      jobTimeoutMs: 90_000,
      minFreeStorageBytes: 0,
    };
    // runWorker installs the real asynchronous writer on this config. Its
    // public callback type omits flush; drain it before deleting fixture data.
    flushDiagnostics = async () => {
      const writer = config.diagnostic as
        ReturnType<typeof diagnosticWriter> | undefined;
      await writer?.flush();
    };
    let holdNext = false,
      holdSvg = false,
      nextSvgExit = 0,
      nextPdfExit = 0;
    let resolveSpawn: (() => void) | undefined;
    const originalSpawn = docker.spawnRenderer;
    const spawnSpy = vi
      .spyOn(docker, "spawnRenderer")
      .mockImplementation(
        (
          cfg,
          id,
          generation,
          input,
          staging,
          entrypoint,
          outputs,
          stage,
          engine,
        ) => {
          const held = holdNext && (!holdSvg || stage?.mode === "svg");
          if (stage?.mode !== "preview") sourceInputs.push(input);
          const result =
            realPipelineImage !== undefined
              ? originalSpawn(
                  cfg,
                  id,
                  generation,
                  input,
                  staging,
                  entrypoint,
                  outputs,
                  stage,
                  engine,
                )
              : {
                  containerName: "pipeline-fixture",
                  process: spawn(
                    process.execPath,
                    [
                      fileURLToPath(
                        new URL(
                          "../fixtures/source-pipeline-renderer.mjs",
                          import.meta.url,
                        ),
                      ),
                      input,
                      staging,
                      entrypoint ?? "main.tex",
                      held ? gatePath : "",
                      stage?.mode ?? "all",
                      stage?.pdfDirectory ?? "",
                      String(stage?.mode === "svg" ? nextSvgExit : nextPdfExit),
                      String(stage?.page ?? 0),
                      options.lazyPreviews ? "1" : "0",
                      options.compileLog === undefined ? "" : compileLogPath,
                      stage?.deferFirstPreview ? "1" : "0",
                    ],
                    { stdio: ["ignore", "pipe", "pipe"] },
                  ),
                };
          if (held) holdNext = false;
          if (stage?.mode === "svg") nextSvgExit = 0;
          else if (stage?.mode !== "preview") nextPdfExit = 0;
          children.push(result.process);
          if (realPipelineImage !== undefined)
            containers.set(result.process, result.containerName);
          if (held) {
            resolveSpawn?.();
            resolveSpawn = undefined;
          }
          return result;
        },
      );
    const stopSpy =
      realPipelineImage === undefined
        ? vi.spyOn(docker, "dockerStopVerified").mockImplementation((name) => {
            assert.equal(
              name,
              "pipeline-fixture",
              "Only the deterministic child boundary may be stopped",
            );
            for (const child of children)
              if (child.exitCode === null && child.signalCode === null)
                child.kill("SIGKILL");
            return Promise.resolve();
          })
        : undefined;
    restoreSpawn = () => {
      spawnSpy.mockRestore();
      stopSpy?.mockRestore();
    };
    const runNext = async () => {
      assert.equal(run, undefined, "Do not overlap fixture Worker claims");
      const job = database.worker.claimNext(
        config.workerId,
        new Date().toISOString(),
        new Date(Date.now() + 30_000).toISOString(),
      );
      assert.ok(job, "Client must queue a real DB Job before Worker runs");
      run = processJob(database, config, job);
      try {
        await run;
      } catch (error) {
        if (error instanceof docker.RendererCleanupDeferred) throw error;
        const rejected = error instanceof AppError && error.status === 422;
        await recordFailure(
          database,
          config,
          job,
          error instanceof Error
            ? error.message.slice(0, 1000)
            : "Unknown renderer error",
          error instanceof AppError &&
            (rejected || database.outputStages.checkpoint(job.id) !== undefined)
            ? error.code
            : "RENDERER_FAILED",
          rejected ? "rejected" : "failed",
        );
      } finally {
        run = undefined;
      }
    };
    const renders = new RemoteRenderService(
      database,
      storage,
      realPipelineImage ?? "pipeline-test",
      origin,
      20,
      maxUserStorageBytes,
      join(root, "environment"),
      limits,
      maxOutputBytes,
    );
    return {
      root,
      config,
      database,
      apiKeys,
      storage,
      origin,
      rendererOrigin,
      http,
      internalFetch: (request: Request) => internal.fetch(request),
      token: tokens[0],
      client,
      sibling,
      outsider,
      renders,
      tickets,
      requests,
      sourceInputs,
      runNext,
      async withPreviewWorker<T>(work: () => Promise<T>): Promise<T> {
        let pending: Promise<void> | undefined, failure: unknown;
        const timer = setInterval(() => {
          if (pending || failure) return;
          const request = database.transaction(() =>
            database.previews.claim(config.workerId, new Date().toISOString()),
          );
          if (request)
            pending = processPreview(database, config, request)
              .catch((error: unknown) => {
                failure = error;
              })
              .finally(() => {
                pending = undefined;
              });
        }, 20);
        try {
          const result = await work();
          if (failure)
            throw failure instanceof Error
              ? failure
              : new Error("Fixture preview processing failed", {
                  cause: failure,
                });
          return result;
        } finally {
          clearInterval(timer);
          await pending;
        }
      },
      close,
      failNextPdf(exitCode: number) {
        assert.equal(realPipelineImage, undefined);
        assert.equal(exitCode, 1);
        nextPdfExit = exitCode;
      },
      failNextSvg(exitCode: number) {
        assert.equal(realPipelineImage, undefined);
        assert([79, 83, 84].includes(exitCode));
        nextSvgExit = exitCode;
      },
      holdSvgRenderer() {
        assert.equal(realPipelineImage, undefined);
        holdNext = true;
        holdSvg = true;
        return new Promise<void>((done) => {
          resolveSpawn = done;
        });
      },
      holdNextRenderer() {
        assert.equal(
          realPipelineImage,
          undefined,
          "Gated child applies only to deterministic fixtures",
        );
        holdNext = true;
        holdSvg = false;
        return new Promise<void>((done) => {
          resolveSpawn = done;
        });
      },
      async releaseRenderer() {
        await writeFile(gatePath, "continue", { mode: 0o600 });
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function createFixtureDatabase(root: string) {
  try {
    return new RendererDatabase(join(root, "test.sqlite3"));
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
