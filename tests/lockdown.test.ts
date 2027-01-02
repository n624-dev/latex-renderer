import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import {
  documentProbeSchema,
  rendererRelayOperationPath,
  rendererRelayVersion,
} from "../packages/contracts/src/index.js";
import { openApiPathItems } from "./helpers/http-route-contract.js";
import { defined } from "./helpers/assert-defined.js";
import { normalDatabase } from "./helpers/normal-database.js";
import * as templates from "../apps/admin-web/src/templates-app.js";
import { appAvailable } from "../apps/admin-web/src/status-probe.js";
import { processPreview } from "../apps/renderer-worker/src/preview-processor.js";
import {
  processDocumentProbe,
  processPdfInspection,
  recoverPdfInspections,
} from "../apps/renderer-worker/src/pdf-inspection.js";
import * as stage from "../apps/renderer-worker/src/renderer-stage.js";
import { rmSync } from "node:fs";
import { expect, it, onTestFinished, vi } from "vitest";
import { ApiKeyService } from "../packages/auth/src/index.js";
import {
  ordinaryRequest,
  requestSignal,
  RendererDatabase,
} from "../packages/database/src/index.js";
import { proxyGatewayJson } from "../packages/gateway-core/src/index.js";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { createRemoteMcpApp } from "../apps/remote-mcp/src/app.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { createWebApp } from "../apps/admin-web/src/app.js";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import {
  claimNextJob,
  workerClaimsAllowed,
} from "../apps/renderer-worker/src/queue.js";
import { recoverStaleLeases } from "../apps/renderer-worker/src/recovery.js";
import * as docker from "../apps/renderer-worker/src/docker.js";
import { assertion, createAppApiFixture, mutation } from "./helpers/app-api.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

const reason = "private incident reference";
const actor = {
  type: "user",
  role: "admin",
  userId: "user_one",
  id: "user_one",
} as const;
function maintenance(database: RendererDatabase, enable = true) {
  return new AdminSystemService({ database } as never).maintenance(
    actor,
    enable ? "enable" : "disable",
    "lockdown",
    enable ? reason : undefined,
  );
}

function fixture() {
  const f = createAppApiFixture();
  onTestFinished(() => {
    f.database.close();
    rmSync(f.root, { recursive: true });
  });
  const renderer = createRendererApp({
    database: f.database,
    tickets: f.tickets,
    storageRoot: f.root,
    maxUploadBytes: 1024,
    minFreeStorageBytes: 0,
    artifactRetentionHours: 24,
  });
  return { ...f, renderer };
}

async function refused(response: Response) {
  expect(response.status).toBe(503);
  expect(response.headers.has("Retry-After")).toBe(false);
  const body = await response.text();
  expect(body).not.toContain(reason);
  expect(JSON.parse(body)).toMatchObject({ error: { code: "LOCKDOWN" } });
}

it("documents emergency stops on every ordinary operation", () => {
  for (const surface of ["app", "gateway", "renderer", "admin"]) {
    for (const [path, item] of openApiPathItems(
      "openapi/" + surface + ".openapi.yaml",
    )) {
      if (path.endsWith("/health")) continue;
      if (
        surface === "admin" &&
        !/^\/(jobs\/(render-|source-|\{id\}\/(access-ticket|download|archive|artifacts|previews|retry))|sources\/\{id\}\/(render|download|source-ref))/.test(
          path,
        )
      )
        continue;
      for (const [method, operation] of Object.entries(item)) {
        if (!["get", "post", "put", "patch", "delete"].includes(method))
          continue;
        expect(operation, surface + " " + method + " " + path).toHaveProperty([
          "responses",
          "503",
        ]);
      }
    }
  }
});

it("blocks views, tickets, archives, previews and both MCP transports while admins can sign in, audit and lift", async () => {
  const { database, app, renderer } = fixture();
  database.raw.exec("UPDATE users SET role='admin' WHERE id='user_one'");
  const change = (action: string, user = "user") =>
    app.request("/admin/api/v1/system/maintenance/" + action, {
      method: "POST",
      headers: mutation(user),
      body: JSON.stringify(
        action === "enable" ? { mode: "lockdown", reason } : {},
      ),
    });
  expect((await change("enable")).status).toBe(200);
  const id = "job_" + "a".repeat(32);
  for (const path of [
    "me",
    "jobs",
    "jobs/" + id + "/manifest",
    "storage-usage",
    "projects/example/output-retention",
    "projects/example/revision-cleanup/status",
    "projects",
    "jobs/" + id + "/archive",
    "jobs/" + id + "/previews/page-1.png",
  ])
    await refused(
      await app.request("/app/api/v1/" + path, { headers: assertion("user") }),
    );
  for (const path of [
    "/api/v1/jobs/" + id,
    "/v1/jobs/" + id + "/artifacts/result.pdf",
    "/api/v1/jobs/" + id + "/previews/page-1.png",
  ])
    await refused(await renderer.request(path));
  for (const path of [
    "pdf-inspections/compare",
    "projects/example/draft/preview",
    "projects/example/revision-cleanup/apply",
  ]) {
    await refused(
      await app.request("/app/api/v1/" + path, {
        method: "POST",
        headers: mutation("user"),
        body: "{}",
      }),
    );
  }
  const remote = createRemoteMcpApp({
    publicOrigin: "https://renderer.test",
    database,
    oauth: { issuer: "https://renderer.test" },
    localRelay: vi.fn(),
  } as never);
  for (const path of [
    "/mcp",
    "/oauth/token",
    "/mcp/relay/operation",
    "/mcp/relay/download",
    "/mcp/relay/local-operation",
    "/mcp/relay/local-download",
  ])
    await refused(
      await remote.request("https://renderer.test" + path, { method: "POST" }),
    );
  for (const response of [
    await renderer.request("/health"),
    await renderer.request("/ready"),
    await remote.request("https://renderer.test/health", {
      headers: { Host: "renderer.test" },
    }),
    await app.request("/health"),
  ])
    expect(response.status).toBe(200);
  for (const prefix of ["/admin/api/v1", "/admin/v1"])
    for (const path of [
      "render-targets",
      "render-capabilities",
      id + "/archive",
    ])
      await refused(
        await app.request(prefix + "/jobs/" + path, {
          headers: assertion("user"),
        }),
      );
  for (const prefix of ["/admin/api/v1", "/admin/v1"])
    for (const collection of ["jobs", "sources"])
      await refused(
        await app.request(prefix + "/" + collection + "/" + id + "/download", {
          method: "POST",
          headers: assertion("user"),
        }),
      );
  const config = () => app.request("/auth/config");
  const web = createWebApp(
    {} as never,
    undefined,
    undefined,
    undefined,
    async () => (await config()).headers.get("X-Renderer-Access") === "open",
  );
  for (const path of ["/admin/render", "/admin/render/"])
    expect((await web.request(path)).status).toBe(503);
  const page = await web.request("/app/?locale=ja");
  expect(page.status).toBe(503);
  expect(await page.text()).toContain("一時停止");
  for (const path of [
    "/auth/session",
    "/admin/api/v1/audit-logs",
    "/admin/api/v1/notifications",
  ])
    expect(
      (await app.request(path, { headers: assertion("user") })).status,
    ).toBe(200);
  expect((await change("disable", "other")).status).toBe(403);
  expect((await change("disable")).status).toBe(200);
  expect((await web.request("/app")).status).toBe(308);
  expect(
    (await app.request("/app/api/v1/me", { headers: assertion("user") }))
      .status,
  ).toBe(200);
});

it("allows only authorized admin keys to lift the stop through the CLI endpoint", async () => {
  const { app, database } = fixture();
  database.raw.exec("UPDATE users SET role='admin' WHERE id='user_one'");
  const keys = new ApiKeyService(
    database,
    new Map([["v1", Buffer.alloc(32, 1)]]),
    "v1",
  );
  const timestamp = new Date().toISOString();
  database.serviceAccounts.insert({
    id: "sa_stop",
    ownerUserId: actor.id,
    name: "stop",
    clientType: "generic",
    timestamp,
  });
  maintenance(database);
  for (const scope of ["admin:system:read", "admin:system:write"]) {
    const key = keys.create("admin");
    database.apiKeys.insert({
      ...key,
      serviceAccountId: "sa_stop",
      name: scope,
      scopes: [scope],
      createdAt: timestamp,
      createdBy: actor.id,
    });
    const response = await app.request(
      "/admin/api/v1/system/maintenance/disable",
      {
        method: "POST",
        headers: { Authorization: "Bearer " + key.token },
      },
    );
    expect(response.status).toBe(scope === "admin:system:write" ? 200 : 403);
  }
  expect(database.settings.value("maintenance_mode", null)).toBe("normal");
});

it("fences a request even if the stop is lifted before its write", async () => {
  const { database, app } = fixture();
  const request = app.request("/app/api/v1/me/locale", {
    method: "PATCH",
    headers: mutation("user"),
    body: new ReadableStream({
      pull(controller) {
        maintenance(database);
        maintenance(database, false);
        controller.enqueue(new TextEncoder().encode('{"locale":"de"}'));
        controller.close();
      },
    }),
    duplex: "half",
  } as RequestInit);
  await refused(await request);
  expect(database.users.displayLocale("user_one")).toBeNull();
});

it("stops a pending API-key body at the Gateway without changing Internal API health", async () => {
  const { database } = fixture();
  const internal = createInternalApp({ database } as never);
  const cancel = vi.fn();
  const response = proxyGatewayJson({
    request: new Request("https://gateway.example/api/v1/projects", {
      method: "POST",
      headers: {
        Authorization: "Bearer lrk_" + "a".repeat(32) + "_" + "b".repeat(43),
        "Content-Type": "application/json",
        "Content-Length": "100",
      },
      body: new ReadableStream({ cancel }),
      duplex: "half",
    } as RequestInit),
    upstreamPath: "/internal/v1/projects",
    requestId: "test",
    fetchUpstream: async (url, init) => internal.request(url.href, init),
  });
  maintenance(database);
  await refused(await response);
  expect(cancel).toHaveBeenCalledOnce();
  for (const [method, path] of [
    ["GET", "jobs"],
    ["GET", "jobs/example/manifest"],
    ["POST", "pdf-inspections/compare"],
    ["PATCH", "projects/example/output-retention"],
    ["POST", "projects/example/draft/preview"],
    ["POST", "projects/example/revision-cleanup/apply"],
  ] as const)
    await refused(await internal.request("/internal/v1/" + path, { method }));
  expect((await internal.request("/health")).status).toBe(200);
}, 5000);

it.each(["before first probe", "during intake", "after final probe"])(
  "fences a complete stop and resume %s",
  async (when) => {
    const { database } = fixture();
    const internal = createInternalApp({ database } as never);
    const cycle = () => {
      maintenance(database);
      maintenance(database, false);
    };
    const pull = vi.fn(
      (controller: ReadableStreamDefaultController<Uint8Array>) => {
        if (when === "during intake") cycle();
        controller.enqueue(new TextEncoder().encode("{}"));
        controller.close();
      },
    );
    let probes = 0,
      forwarded = 0;
    const response = await proxyGatewayJson({
      request: new Request("https://gateway.example/api/v1/projects", {
        method: "POST",
        headers: {
          Authorization: "Bearer lrk_" + "a".repeat(32) + "_" + "b".repeat(43),
          "Content-Type": "application/json",
          "Content-Length": "2",
        },
        body: new ReadableStream({ pull }, { highWaterMark: 0 }),
        duplex: "half",
      } as RequestInit),
      upstreamPath: "/internal/v1/projects",
      requestId: "test",
      fetchUpstream: async (url, init) => {
        if (init.method === "HEAD") {
          if (++probes === 1 && when === "before first probe") cycle();
        } else {
          forwarded++;
          if (when === "after final probe") cycle();
        }
        return internal.request(url.href, init);
      },
    });
    await refused(response);
    expect(forwarded).toBe(when === "after final probe" ? 1 : 0);
    expect(pull).toHaveBeenCalledTimes(when === "before first probe" ? 0 : 1);
  },
);

it.each(["missing", "invalid", "unavailable", "timeout", "final"])(
  "fails closed on a %s Gateway generation check",
  async (failure) => {
    let probes = 0,
      forwarded = false;
    const request = new Request("https://gateway.example/api/v1/projects", {
      method: "POST",
      body: "{}",
      headers: {
        Authorization: "Bearer lrk_" + "a".repeat(32) + "_" + "b".repeat(43),
        "Content-Type": "application/json",
        "Content-Length": "2",
      },
    });
    const response = await proxyGatewayJson({
      request,
      upstreamPath: "/internal/v1/projects",
      requestId: "test",
      fetchUpstream: (_url, init) => {
        if (init.method !== "HEAD") {
          forwarded = true;
          return Promise.resolve(Response.json({}));
        }
        probes++;
        if (failure === "timeout") return Promise.reject(new Error("timeout"));
        const headers = new Headers({ "X-Renderer-Access": "open" });
        if (failure !== "missing")
          headers.set(
            "X-Renderer-Generation",
            failure === "invalid" ? "?" : "initial",
          );
        return Promise.resolve(
          new Response(null, {
            status: failure === "unavailable" || probes === 2 ? 503 : 200,
            headers,
          }),
        );
      },
    });
    expect(response.status).toBe(502);
    expect(forwarded).toBe(false);
    expect(probes).toBe(failure === "final" ? 2 : 1);
  },
);

it("forwards an upstream failure while the consumer leaves a chunk unread", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const upstream = new TransformStream<Uint8Array, Uint8Array>();
  const context = {
    req: { raw: new Request("https://renderer.test/download") },
    res: new Response(upstream.readable),
  };
  await ordinaryRequest(normalDatabase(), context, "test", () =>
    Promise.resolve(),
  );
  const reader = defined(context.res.body).getReader();
  const writer = upstream.writable.getWriter();
  // The write completes when the monitor has pulled the chunk.
  await writer.write(Uint8Array.of(42));
  expect(vi.getTimerCount()).toBe(1);
  const reason = new Error("Download lease lost");
  const closed = expect(reader.closed).rejects.toBe(reason);
  await writer.abort(reason);
  await closed;
  expect(vi.getTimerCount()).toBe(0);
  await expect(reader.read()).rejects.toBe(reason);
});

it.each(["client", "route"] as const)(
  "keeps client cancellation opt-in across request replacement (%s abort)",
  async (source) => {
    const client = new AbortController();
    const route = new AbortController();
    const context = {
      req: {
        raw: new Request("https://renderer.test/", { signal: client.signal }),
      },
      res: new Response(null),
    };
    await ordinaryRequest(normalDatabase(), context, "test", () => {
      context.req.raw = new Request(context.req.raw, { signal: route.signal });
      const ordinary = requestSignal(context.req.raw.signal);
      const linked = requestSignal(context.req.raw.signal, {
        includeClient: true,
      });
      const reason = new Error(source);
      (source === "client" ? client : route).abort(reason);
      expect(linked.reason).toBe(reason);
      expect(ordinary.aborted).toBe(source === "route");
      return Promise.resolve();
    });
  },
);

it("cancels a response produced after the client disconnects", async () => {
  const client = new AbortController();
  const cancel = vi.fn();
  const context = {
    req: {
      raw: new Request("https://renderer.test/download", {
        signal: client.signal,
      }),
    },
    res: new Response(null),
  };
  const reason = new Error("Client disconnected");
  await ordinaryRequest(normalDatabase(), context, "test", () => {
    client.abort(reason);
    context.res = new Response(new ReadableStream<Uint8Array>({ cancel }));
    return Promise.resolve();
  });
  expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
  await expect(context.res.arrayBuffer()).rejects.toBe(reason);
});

it("closes a stalled archive response and releases its upstream stream", async () => {
  const { database } = fixture();
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Uint8Array.of(42));
    },
    cancel,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>().mockResolvedValue(new Response(body)),
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const renderer = createRendererApp({ database } as never, true);
  const response = await renderer.request(
    "/api/v1/sources/downloads/source_" + "a".repeat(32) + "/archive",
  );
  if (!response.body) throw new Error("Missing archive");
  const reader = response.body.getReader();
  expect((await reader.read()).value).toEqual(Uint8Array.of(42));
  maintenance(database);
  await expect(reader.read()).rejects.toMatchObject({ code: "LOCKDOWN" });
  expect(cancel).toHaveBeenCalledOnce();
}, 5000);

it("cancels a stalled font upload even if the stop is lifted before the next poll", async () => {
  const { app, database } = fixture();
  const cancel = vi.fn();
  const request = new Request("http://localhost/app/api/v1/fonts", {
    method: "POST",
    headers: {
      ...mutation("user"),
      "Content-Type": "application/octet-stream",
    },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.of(123));
      },
      cancel,
    }),
    duplex: "half",
  } as RequestInit);
  const response = app.fetch(request);
  await expect.poll(() => request.bodyUsed).toBe(true);
  maintenance(database);
  maintenance(database, false);
  await refused(await response);
  expect(cancel).toHaveBeenCalledOnce();
  expect(database.fonts.pendingBytes()).toBe(0);
  expect(database.fonts.list("user_one")).toEqual([]);
}, 5000);

it("cancels a stalled ticket upload and releases its reservation for reuse", async () => {
  const { app, database, renderer } = fixture();
  const reservation = await app.request("/app/api/v1/source-tickets", {
    method: "POST",
    headers: { ...mutation("user"), "Idempotency-Key": "interrupted-upload" },
    body: JSON.stringify({ size: 100, sha256: "a".repeat(64) }),
  });
  const { sourceId, uploadTicket } = (await reservation.json()) as {
    sourceId: string;
    uploadTicket: string;
  };
  const cancel = vi.fn();
  const response = renderer.request(
    "/api/v1/sources/" + sourceId + "/content",
    {
      method: "PUT",
      headers: {
        Authorization: "Bearer " + uploadTicket,
        "Content-Type": "application/zip",
        "Content-Length": "100",
      },
      body: new ReadableStream({
        start(c) {
          c.enqueue(Uint8Array.of(1));
        },
        cancel,
      }),
      duplex: "half",
    } as RequestInit,
  );
  await expect
    .poll(() => database.sources.get(sourceId)?.status)
    .toBe("uploading");
  maintenance(database);
  await refused(await response);
  expect(cancel).toHaveBeenCalledOnce();
  expect(database.sources.get(sourceId)?.status).toBe("reserved");
}, 5000);

it("preserves reads in both lesser modes and fails closed on missing, malformed or unknown settings", async () => {
  const { app, database } = fixture();
  const read = () =>
    app.request("/app/api/v1/me", { headers: assertion("user") });
  for (const mode of ["reject-new-jobs", "read-only", "unknown"]) {
    database.settings.upsert(
      "maintenance_mode",
      mode,
      "test",
      new Date().toISOString(),
    );
    expect(workerClaimsAllowed(database)).toBe(mode !== "unknown");
    if (mode === "unknown") await refused(await read());
    else expect((await read()).status).toBe(200);
  }
  database.raw.exec(
    "UPDATE system_settings SET value_json='{' WHERE key='maintenance_mode'",
  );
  await refused(await read());
  database.settings.delete("maintenance_mode");
  await refused(await read());
});

const identity = {
  userId: "pipeline_user",
  scopes: ["mcp:render", "mcp:read"] as const,
};
it.each([false, true])(
  "interrupts the renderer and completes the same Job once after lifting (SVG %s)",
  async (svg) => {
    const f = await sourcePipelineFixture();
    const stop = vi.spyOn(docker, "dockerStop").mockResolvedValue();
    try {
      const job = await f.renders.createRender(identity, {
        inlineSource: pipelineDocument(),
        outputs: svg ? ["pdf", "svg"] : ["pdf"],
      });
      const started = svg ? f.holdSvgRenderer() : f.holdNextRenderer();
      const running = f.runNext();
      await started;
      const firstStart = defined(f.database.jobs.get(job.id)).started_at;
      expect(firstStart).toBeTruthy();
      const checkpoint = f.database.outputStages.checkpoint(job.id);
      maintenance(f.database);
      await running;
      expect(claimNextJob(f.database, "other")).toBeUndefined();
      expect(f.database.jobs.get(job.id)).toMatchObject({
        status: "queued",
        lease_owner: null,
        lease_expires_at: null,
        heartbeat_at: null,
        started_at: svg ? firstStart : null,
        error_code: null,
        completed_at: null,
      });
      if (svg)
        expect(f.database.outputStages.checkpoint(job.id)).toMatchObject({
          pdf_status: "succeeded",
          pdf_generation: checkpoint?.pdf_generation,
          svg_status: "queued",
          svg_attempt: checkpoint?.svg_attempt,
        });
      await expect(
        f.client.createSource(7, "a".repeat(64), crypto.randomUUID()),
      ).rejects.toMatchObject({ code: "LOCKDOWN", status: 503 });
      maintenance(f.database, false);
      await f.runNext();
      expect(f.database.jobs.get(job.id)).toMatchObject({
        status: "succeeded",
        lease_generation: 2,
        ...(svg && { started_at: firstStart }),
      });
      expect(claimNextJob(f.database, "other")).toBeUndefined();
      expect(f.sourceInputs).toHaveLength(svg ? 3 : 2);
    } finally {
      stop.mockRestore();
      await f.close();
    }
  },
  10000,
);

it("retains interruption intent across restart, failed daemon verification and a quick lift", async () => {
  const f = await sourcePipelineFixture();
  const inspect = vi
    .spyOn(docker, "runDocker")
    .mockResolvedValue("a".repeat(12));
  const verify = vi.mocked(docker.dockerStopVerified);
  try {
    const job = await f.renders.createRender(identity, {
      inlineSource: pipelineDocument(),
    });
    expect(claimNextJob(f.database, "previous")?.id).toBe(job.id);
    maintenance(f.database);
    f.database.raw.exec("UPDATE jobs SET lease_expires_at='2000-01-01'");
    const restarted = new RendererDatabase(f.config.databasePath);
    try {
      expect(claimNextJob(restarted, "new")).toBeUndefined();
      verify
        .mockRejectedValueOnce(new Error("unavailable"))
        .mockResolvedValueOnce();
      await recoverStaleLeases(restarted, f.config);
      expect(restarted.jobs.get(job.id)?.lease_owner).toContain(":recovery:");
      maintenance(restarted, false);
      restarted.raw.exec("UPDATE jobs SET lease_expires_at='2000-01-01'");
      await recoverStaleLeases(restarted, f.config);
      expect(restarted.jobs.get(job.id)).toMatchObject({
        status: "queued",
        lease_owner: null,
        error_code: null,
      });
    } finally {
      restarted.close();
    }
  } finally {
    inspect.mockRestore();
    await f.close();
  }
});

it("keeps the app shell on missing or failed probes and shows the stop page only on confirmation", async () => {
  const shell = vi
    .spyOn(templates, "appRenderPage")
    .mockReturnValue("<main></main>");
  const probe = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response())
    .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"))
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(
      new Response(null, { headers: { "X-Renderer-Access": "stopped" } }),
    );
  onTestFinished(() => {
    probe.mockRestore();
    shell.mockRestore();
  });
  const web = createWebApp({} as never, undefined, undefined, undefined, () =>
    appAvailable({
      renderingHealthUrl: "http://localhost/health",
      statusProbeTimeoutMs: 50,
    }),
  );
  for (const status of [200, 200, 200, 503]) {
    const page = await web.request("/app/");
    expect(page.status).toBe(status);
    if (status === 503) {
      const html = await page.text();
      const href = html.match(
        /<link rel="stylesheet" href="(\/assets\/[a-f0-9]{24}\/styles\.css)"/,
      )?.[1];
      if (!href) throw new Error("Missing stop page stylesheet");
      const stylesheet = await web.request(href);
      expect(stylesheet.status).toBe(200);
      expect(await stylesheet.text()).toContain("--action:");
    }
    expect(page.headers.get("X-Renderer-Error")).toBe(
      status === 503 ? "LOCKDOWN" : null,
    );
  }
});

it.each([false, true])(
  "continues slow JSON intake through unknown probes unless a stop intervenes (%s)",
  async (interrupt) => {
    const { database } = fixture();
    const internal = createInternalApp({ database } as never);
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    let probes = 0;
    const body = new TransformStream<Uint8Array, Uint8Array>();
    const writer = body.writable.getWriter();
    const response = proxyGatewayJson({
      request: new Request("https://gateway.example/api/v1/projects", {
        method: "POST",
        body: body.readable,
        duplex: "half",
        headers: {
          Authorization: "Bearer lrk_" + "a".repeat(32) + "_" + "b".repeat(43),
          "Content-Type": "application/json",
          "Content-Length": "2",
        },
      } as RequestInit),
      upstreamPath: "/internal/v1/projects",
      requestId: "test",
      fetchUpstream: async (url, init) => {
        if (init.method !== "HEAD") return Response.json({ accepted: true });
        probes++;
        if (probes === 2) return new Response();
        if (probes === 3) throw new DOMException("Timed out", "TimeoutError");
        return internal.request(url.href, init);
      },
    });
    await vi.advanceTimersByTimeAsync(3001);
    expect(probes).toBe(3);
    if (interrupt) {
      maintenance(database);
      maintenance(database, false);
    }
    await writer.write(new TextEncoder().encode("{}"));
    await writer.close();
    if (interrupt) await refused(await response);
    else expect(await (await response).json()).toEqual({ accepted: true });
  },
);

it("fences previews before spawn and PDF inspections before publication across a quick lift", async () => {
  const f = await sourcePipelineFixture(
    {},
    { lazyPreviews: true, listenForHttp: false },
  );
  const { database, config } = f;
  const now = () => new Date().toISOString();
  const cycle = () => {
    maintenance(database);
    maintenance(database, false);
  };
  const run = vi.spyOn(stage, "runRendererStage");
  try {
    const job = await f.renders.createRender(identity, {
      inlineSource: pipelineDocument(3),
    });
    await f.runNext();
    const pdf = defined(
      database.artifacts.getDownloadable(job.id, "result.pdf"),
    );
    database.previews.request(job.id, 2, now());
    const preview = defined(database.previews.claim(config.workerId, now()));
    vi.mocked(docker.spawnRenderer).mockClear();
    cycle();
    await processPreview(database, config, preview);
    expect(docker.spawnRenderer).not.toHaveBeenCalled();
    expect(database.previews.get(job.id, 2)).toMatchObject({
      status: "queued",
      attempt: 0,
      reserved_bytes: 0,
    });
    await processPreview(
      database,
      config,
      defined(database.previews.claim(config.workerId, now())),
    );
    expect(database.previews.get(job.id, 2)?.status).toBe("succeeded");

    f.renders.pdfInspection(identity, job.id, pdf.sha256, true);
    const inspection = defined(
      database.pdfInspections.claim(config.workerId, now()),
    );
    let interrupt = true;
    run.mockImplementation(async (_db, _config, _job, _input, output) => {
      await writeFile(join(output, "page-info"), "Pages: 3\n");
      if (interrupt) cycle();
      return { exitCode: 0, timedOut: false, stderr: "" };
    });
    await processPdfInspection(database, config, inspection);
    expect(database.pdfInspections.get(inspection.id)).toMatchObject({
      status: "queued",
      retry_count: 0,
      error_code: null,
      result_json: null,
    });
    interrupt = false;
    const retry = defined(
      database.pdfInspections.claim(config.workerId, now()),
    );
    await processPdfInspection(database, config, retry);
    expect(database.pdfInspections.get(inspection.id)?.status).toBe("ready");
  } finally {
    run.mockRestore();
    await f.close();
  }
});

it("stops a running document probe after an immediate lift and waits for verified recovery", async () => {
  const f = await sourcePipelineFixture({}, { listenForHttp: false });
  const { database, config } = f;
  const now = () => new Date().toISOString();
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const probe = database.documentProbes.request(
      identity.userId,
      config.image,
      documentProbeSchema.parse({ engine: "lualatex" }),
      now(),
    );
    const claim = defined(
      database.documentProbes.claim(config.workerId, now()),
    );
    vi.mocked(docker.spawnRenderer).mockImplementationOnce(() => {
      maintenance(database);
      maintenance(database, false);
      return { containerName: "pipeline-fixture", process: child };
    });
    const verify = vi.mocked(docker.dockerStopVerified);
    verify.mockRejectedValueOnce(new Error("daemon unavailable"));
    await expect(
      processDocumentProbe(database, config, claim),
    ).rejects.toBeInstanceOf(docker.RendererCleanupDeferred);
    expect(database.documentProbes.running()?.id).toBe(probe.id);
    database.raw.exec("UPDATE document_probes SET lease_until='2000-01-01'");
    verify.mockResolvedValueOnce();
    await recoverPdfInspections(database, config);
    expect(database.documentProbes.claim(config.workerId, now())?.id).toBe(
      probe.id,
    );
  } finally {
    child.kill();
    await f.close();
  }
}, 8000);

it("returns the request generation on a relay probe and changes it only after a stop", async () => {
  const { database } = fixture();
  const instanceId = "instance_" + "a".repeat(32);
  const remote = createRemoteMcpApp({
    publicOrigin: "https://renderer.test",
    database,
    relayIdentity: { instance: { id: instanceId } },
    oauth: {
      issuer: "https://renderer.test",
      verifyAccessToken: () => ({ grantId: "grant", scopes: ["mcp:read"] }),
    },
  } as never);
  const check = () =>
    remote.request("https://renderer.test" + rendererRelayOperationPath, {
      method: "POST",
      headers: {
        Host: "renderer.test",
        Authorization: "Bearer fixture",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        version: rendererRelayVersion,
        instanceId,
        grant: "grant",
        scopes: ["mcp:read"],
        operation: {
          method: "tools/call",
          name: "check_renderer_availability",
          arguments: {},
        },
      }),
    });
  expect(await (await check()).json()).toEqual({
    available: true,
    scopes: ["mcp:read"],
    generation: "",
  });
  maintenance(database);
  await refused(await check());
  maintenance(database, false);
  expect(await (await check()).json()).toEqual({
    available: true,
    scopes: ["mcp:read"],
    generation: database.settings.value("lockdown_generation", null),
  });
});
