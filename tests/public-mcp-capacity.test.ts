import { createHash } from "node:crypto";
import { createNativeUploads } from "../apps/public-mcp-gateway/src/native-uploads.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RelayRpc } from "@latex-renderer/shared/relay-rpc";
import {
  rendererMcpToolPolicies,
  authoringTopics,
  taggedJapaneseProfile,
} from "../packages/contracts/src/index.js";
import { rendererMcpToolDefinitions } from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  modelReadableContent,
  modelReadableFailure,
} from "../apps/remote-mcp/src/mcp-tool-output.js";
import {
  dispatchLimits,
  gatewayCapacity,
  ordinaryTool,
  RequestBodies,
} from "../apps/public-mcp-gateway/src/dispatch-capacity.js";
import {
  RendererDispatch,
  type DispatchTransport,
} from "../apps/public-mcp-gateway/src/renderer-dispatch.js";
import {
  withGatewayRequestId,
  currentGatewayRequestId,
  type CapacityLog,
} from "../apps/public-mcp-gateway/src/request-context.js";
import type {
  ConnectionAuthorization,
  ConnectionTransport,
} from "../apps/public-mcp-gateway/src/connections.js";

const MiB = 1024 ** 2;
const limits = (env: NodeJS.ProcessEnv = {}) =>
  dispatchLimits(env, 24 * MiB, 60_000, 8 * MiB);
const signal = new AbortController().signal;
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}
function fixture(
  env: NodeJS.ProcessEnv = {},
  send: DispatchTransport = () => Promise.resolve(true),
) {
  const token = (id: string): ConnectionAuthorization => ({
    id,
    profileId: id,
    clientId: null,
    instanceId: "instance",
    transportId: "route",
    localGrantId: "grant",
    scopes: ["mcp:read", "mcp:render", "mcp:cancel", "mcp:delete"],
    expiresAt: Date.now() + 7_200_000,
    revokedAt: null,
    reauthRequired: false,
  });
  const a = token("private-a"),
    b = token("private-b");
  const grants = new Map([
    [a.id, { ...a }],
    [b.id, { ...b }],
  ]);
  const route: ConnectionTransport = {
    id: "route",
    instanceId: a.instanceId,
    endpoint: { kind: "agent", publicKey: "public" },
    lastContactAt: null,
    disabledAt: null,
    httpsMaintenance: false,
  };
  const https = vi.fn(send),
    agent = vi.fn(send);
  const dispatch = new RendererDispatch(
    {
      authorization: (id) => grants.get(id),
      transport: (id) => ({ ...route, id }),
    },
    { https, agent },
    limits(env),
  );
  const call = (auth = a, name = "check_fonts", caller = signal) =>
    dispatch.call(auth, { method: "tools/call", name, arguments: {} }, caller);
  return { dispatch, call, a, b, grants, route, https, agent };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("uses safe defaults, keeps explicit legacy totals and clips defaults on smaller installations", () => {
  expect(limits()).toEqual({
    total: 256,
    perProfile: 32,
    queued: 16,
    queuedPerProfile: 4,
    large: 2,
    largePerProfile: 1,
    ordinaryBytes: 163840,
    transfers: 2,
    cancellations: 1,
    smallBodyBytes: 8192,
    bodyBudget: 16 * MiB,
    cacheBytes: 48 * MiB,
    waitMs: 10000,
    timeoutMs: 59000,
  });
  for (const total of [1, 2])
    expect(limits({ GATEWAY_MAX_OPERATIONS: String(total) })).toMatchObject({
      total,
      perProfile: 1,
    });
  expect(dispatchLimits({}, 4096, 800, 1024)).toMatchObject({
    ordinaryBytes: 4096,
    waitMs: 400,
  });
  expect(dispatchLimits({}, 60 * MiB, 60000, 1024).large).toBe(1);
});

it("leaves room for another profile with the previous total of two", async () => {
  const g = gate();
  const f = fixture({ GATEWAY_MAX_OPERATIONS: "2" }, () => g.wait);
  const running = [f.call(), f.call(), f.call(f.b)];
  expect(f.agent.mock.calls.map(([input]) => input.authorization.id)).toEqual([
    f.a.id,
    f.b.id,
  ]);
  g.open();
  await Promise.all(running);
  expect(f.agent).toHaveBeenCalledTimes(3);
});

it("requires the existing wire limits and accepts a legacy environment", () => {
  const env = {
    GATEWAY_MAX_RESPONSE_BYTES: String(24 * MiB),
    GATEWAY_MAX_BODY_BYTES: String(8 * MiB),
    GATEWAY_MAX_OPERATIONS: "2",
  };
  expect(gatewayCapacity(env).capacity).toEqual(limits(env));
  for (const key of ["GATEWAY_MAX_RESPONSE_BYTES", "GATEWAY_MAX_BODY_BYTES"])
    for (const value of [undefined, "0", "bad"])
      expect(() => gatewayCapacity({ ...env, [key]: value })).toThrow(key);
  expect(() => gatewayCapacity({ ...env, GATEWAY_TIMEOUT_MS: "0" })).toThrow(
    "GATEWAY_TIMEOUT_MS",
  );
});

it.each([
  ["MAX_OPERATIONS", "-1"],
  ["MAX_OPERATIONS", " "],
  ["MAX_OPERATIONS_PER_PROFILE", "257"],
  ["MAX_QUEUED", "0"],
  ["MAX_QUEUED_PER_PROFILE", "17"],
  ["MAX_QUEUED_PER_PROFILE", "0"],
  ["QUEUE_WAIT_MS", "-1"],
  ["QUEUE_WAIT_MS", "29501"],
  ["QUEUE_WAIT_MS", "1.5"],
  ["LARGE_BUDGET_BYTES", "0"],
  ["LARGE_BUDGET_BYTES", String(24 * MiB - 1)],
  ["MAX_LARGE_PER_PROFILE", "3"],
  ["MAX_LARGE_PER_PROFILE", "0"],
  ["ORDINARY_RESPONSE_BYTES", "163839"],
  ["ORDINARY_RESPONSE_BYTES", String(24 * MiB + 1)],
  ["SMALL_BODY_BYTES", "0"],
  ["MAX_CANCELLATIONS", "0"],
  ["MAX_TRANSFERS", ""],
  ["BODY_BUDGET_BYTES", "123"],
  ["UPLOAD_CACHE_BYTES", "NaN"],
  ["MAX_QUEUED", "9007199254740992"],
])("rejects GATEWAY_%s=%s with the effective range", (key, value) => {
  const name = "GATEWAY_" + key;
  expect(() => limits({ [name]: value })).toThrow(
    new RegExp(name + " .*\\d+\\.\\.\\d+"),
  );
});

it("uses only bounded producers for ordinary replies and includes both JSON envelopes", () => {
  const jobId = "job_" + "a".repeat(32);
  const results = {
    check_fonts: {
      fonts: Array.from({ length: 50 }, () => ({
        name: "\0".repeat(200),
        available: false,
      })),
    },
    read_render_log: {
      log: {
        jobId,
        stage: "pdf",
        sha256: "a".repeat(64),
        startByte: 0,
        endByte: 8192,
        totalBytes: 99999,
        startLine: 1,
        nextByte: 8192,
        nextCursor: "\0".repeat(192),
        text: "\0".repeat(8192),
      },
    },
    get_authoring_guide: {
      topic: "overview",
      topics: authoringTopics,
      version: "a".repeat(64),
      body: "\0".repeat(8192),
    },
    list_authoring_profiles: {
      profiles: [
        {
          ...taggedJapaneseProfile,
          runtimeDigest: "sha256:" + "b".repeat(64),
          fixtureSha256: "c".repeat(64),
          state: "verified_tagged_fixture",
          guideTopic: "accessibility",
          templateTopic: "japanese-tagged",
          readingOrder: "not_checked",
          pdfUa: "not_checked",
        },
      ],
    },
    delete_render: { jobId, accepted: true },
  };
  expect(
    Object.keys(rendererMcpToolPolicies).filter(ordinaryTool).sort(),
  ).toEqual(Object.keys(results).sort());
  expect(ordinaryTool("future_tool")).toBe(false);
  expect(ordinaryTool("check_renderer_availability")).toBe(true);
  const definitions = rendererMcpToolDefinitions(1024);
  for (const operation of Object.keys(results) as (keyof typeof results)[]) {
    const result = results[operation];
    const error = {
      code: "REMOTE_MCP_RATE_LIMIT",
      message: "Remote MCP tool rate limit exceeded",
      status: 429,
      retryAfterSeconds: 60,
    };
    for (const reply of [
      {
        structuredContent: { success: true, operation, result },
        content: modelReadableContent("en", operation, result),
      },
      {
        structuredContent: { success: false, operation, error },
        isError: true,
        content: modelReadableFailure("en", operation, error),
      },
    ]) {
      definitions[operation].outputSchema.parse(reply.structuredContent);
      const id = "a".repeat(36);
      const wire = JSON.stringify({
        id,
        result: { id, jsonrpc: "2.0", result: reply },
      });
      expect(Buffer.byteLength(wire)).toBeLessThan(limits().ordinaryBytes);
    }
  }
});

it.each([
  { GATEWAY_MAX_OPERATIONS: "0", GATEWAY_MAX_OPERATIONS_PER_PROFILE: "3" },
  { GATEWAY_MAX_OPERATIONS: "3", GATEWAY_MAX_OPERATIONS_PER_PROFILE: "0" },
])(
  "runs three parallel ordinary calls on one agent with independent switches %o",
  async (env) => {
    const g = gate();
    const f = fixture({ ...env, GATEWAY_QUEUE_WAIT_MS: "0" }, () => g.wait);
    const running = [f.call(), f.call(), f.call()];
    expect(f.agent).toHaveBeenCalledTimes(3);
    await expect(f.call()).rejects.toMatchObject({ code: "gateway_busy" });
    if (env.GATEWAY_MAX_OPERATIONS === "0") running.push(f.call(f.b));
    else
      await expect(f.call(f.b)).rejects.toMatchObject({ code: "gateway_busy" });
    g.open();
    await Promise.all(running);
  },
);

it("rotates profiles, preserves request context, limits both queues and charges elapsed time", async () => {
  const g = gate();
  const starts: (string | undefined)[] = [];
  const f = fixture(
    {
      GATEWAY_MAX_OPERATIONS: "1",
      GATEWAY_MAX_QUEUED: "3",
      GATEWAY_MAX_QUEUED_PER_PROFILE: "2",
    },
    () => {
      starts.push(currentGatewayRequestId());
      return g.wait;
    },
  );
  const log: CapacityLog = {};
  const first = f.call();
  const a1 = withGatewayRequestId("a1", () => f.call(), log);
  const a2 = withGatewayRequestId("a2", () => f.call());
  const refused: CapacityLog = {};
  await expect(
    withGatewayRequestId("a3", () => f.call(), refused),
  ).rejects.toMatchObject({ code: "gateway_busy" });
  expect(refused).toEqual({ capacityRefusal: "profile" });
  const b = withGatewayRequestId("b", () => f.call(f.b));
  await expect(
    withGatewayRequestId("b2", () => f.call(f.b), refused),
  ).rejects.toMatchObject({ code: "gateway_busy" });
  expect(refused).toEqual({ capacityRefusal: "queue" });
  await vi.advanceTimersByTimeAsync(123);
  g.open();
  await Promise.all([first, a1, a2, b]);
  expect(starts).toEqual([undefined, "b", "a1", "a2"]);
  expect(f.agent.mock.calls[1]?.[0].remainingMs).toBe(59000 - 123);
  expect(log).toEqual({ capacityWait: "queued" });
  expect(vi.getTimerCount()).toBe(0);
});

it("skips a blocked profile and a blocked download within the same profile", async () => {
  const g = gate();
  const f = fixture({ GATEWAY_MAX_OPERATIONS_PER_PROFILE: "2" }, () => g.wait);
  const first = f.call(f.a, "get_render_preview");
  const pull = vi.fn(() => Promise.resolve(true));
  const waiting = f.dispatch.download(f.a, signal, pull);
  const small = f.call();
  const blocked = f.call();
  const other = f.call(f.b, "get_render_status");
  expect(f.agent).toHaveBeenCalledTimes(3);
  expect(pull).not.toHaveBeenCalled();
  g.open();
  await Promise.all([first, waiting, small, blocked, other]);
  expect(pull).toHaveBeenCalledOnce();
});

it("floors the byte budget, enforces shares even with both counts off, and reserves cancellation", async () => {
  const g = gate();
  const f = fixture(
    {
      GATEWAY_MAX_OPERATIONS: "0",
      GATEWAY_MAX_OPERATIONS_PER_PROFILE: "0",
      GATEWAY_LARGE_BUDGET_BYTES: String(96 * MiB - 1),
      GATEWAY_MAX_LARGE_PER_PROFILE: "2",
      GATEWAY_MAX_CANCELLATIONS: "2",
      GATEWAY_QUEUE_WAIT_MS: "0",
    },
    () => g.wait,
  );
  const active = [
    f.call(f.a, "upload_source_chunk"),
    f.call(f.a, "import_source_attachment"),
  ];
  await expect(f.call(f.a, "get_render_preview_sheet")).rejects.toMatchObject({
    code: "gateway_busy",
  });
  active.push(
    f.dispatch.call(f.b, { method: "resources/read", uri: "resource" }, signal),
  );
  await expect(f.call(f.b, "get_render_preview_crop")).rejects.toMatchObject({
    code: "gateway_busy",
  });
  active.push(
    f.call(f.a, "cancel_render"),
    f.call(f.b, "cancel_render"),
    f.call(),
  );
  await expect(f.call(f.a, "cancel_render")).rejects.toMatchObject({
    code: "gateway_busy",
  });
  expect(f.agent).toHaveBeenCalledTimes(6);
  g.open();
  await Promise.all(active);
});

it.each([
  "abort",
  "shutdown",
  "timeout",
  "revoked",
  "scope",
  "disabled",
  "switch",
])("cleans up a waiter on %s and rechecks the grant", async (reason) => {
  const g = gate();
  const f = fixture(
    { GATEWAY_MAX_OPERATIONS: "1", GATEWAY_QUEUE_WAIT_MS: "25" },
    () => g.wait,
  );
  const first = f.call();
  const stop = new AbortController();
  const log: CapacityLog = {};
  const waiting = withGatewayRequestId(
    "request",
    () => f.call(f.b, "delete_render", stop.signal),
    log,
  );
  const current = { ...f.b };
  if (reason === "revoked") current.revokedAt = Date.now();
  if (reason === "scope") current.scopes = ["mcp:read"];
  if (reason === "disabled") f.route.disabledAt = Date.now();
  if (reason === "switch") {
    f.route.endpoint = {
      kind: "https",
      mcpUrl: "https://renderer.example/mcp",
    };
    current.transportId = "new";
    current.localGrantId = "renewed";
    current.scopes = ["mcp:delete"];
  }
  f.grants.set(f.b.id, current);
  const settled = Promise.allSettled([first, waiting]);
  if (reason === "abort") stop.abort();
  if (reason === "shutdown") f.dispatch.close();
  if (reason === "timeout") {
    await vi.advanceTimersByTimeAsync(24);
    expect(log).toEqual({ capacityWait: "queued" });
    await vi.advanceTimersByTimeAsync(1);
    expect(log).toEqual({ capacityWait: "queued", capacityRefusal: "timeout" });
  }
  g.open();
  const [, result] = await settled;
  expect(f.agent).toHaveBeenCalledOnce();
  if (reason === "switch") {
    expect(result.status).toBe("fulfilled");
    expect(f.https.mock.calls[0]?.[0]).toMatchObject({
      transport: { id: "new" },
      authorization: { localGrantId: "renewed", scopes: ["mcp:delete"] },
    });
  } else {
    expect(result).toMatchObject({
      status: "rejected",
      reason: {
        code:
          reason === "scope"
            ? "insufficient_scope"
            : reason === "timeout"
              ? "gateway_busy"
              : reason === "revoked" || reason === "disabled"
                ? "connection_revoked"
                : "operation_expired",
      },
    });
    expect(f.https).not.toHaveBeenCalled();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it("frees the large reservation on transport failure, client abort, handler error, cancellation and body end", async () => {
  const f = fixture({
    GATEWAY_MAX_OPERATIONS: "1",
    GATEWAY_QUEUE_WAIT_MS: "0",
  });
  const large = (caller = signal) => f.call(f.a, "create_render", caller);
  f.agent.mockRejectedValueOnce(new Error("interrupted"));
  await expect(large()).rejects.toMatchObject({ code: "outcome_unknown" });
  await expect(
    f.dispatch.serve(f.a, signal, async () => {
      await large();
      throw new Error("format");
    }),
  ).rejects.toThrow("format");
  for (const end of ["abort", "cancel", "read"]) {
    const stop = new AbortController();
    const response = await f.dispatch.serve(f.a, stop.signal, async () =>
      Response.json(await large(stop.signal)),
    );
    await expect(large()).rejects.toMatchObject({ code: "gateway_busy" });
    await f.call(f.a, "cancel_render");
    if (end === "abort") stop.abort();
    else if (end === "cancel") await response.body?.cancel();
    else expect(await response.json()).toBe(true);
    await large();
  }
  const stop = new AbortController();
  f.agent.mockImplementationOnce(() => gate().wait);
  const running = large(stop.signal);
  stop.abort();
  await expect(running).rejects.toMatchObject({ code: "outcome_unknown" });
  await large();
});

it("counts complete agent frames including UTF-8 and envelopes, promotes immediately or reports post-forward uncertainty", async () => {
  const cap = 200000;
  let size = cap;
  const rpc: RelayRpc = new RelayRpc(
    (wire) => {
      const { id } = JSON.parse(wire) as { id: string };
      const frame = JSON.stringify({ id, result: "é" });
      void rpc.receive(frame.padEnd(size - 1));
    },
    MiB,
    10,
    () => Promise.resolve(null),
  );
  const f = fixture(
    { GATEWAY_ORDINARY_RESPONSE_BYTES: String(cap) },
    ({ operation, signal, acceptReply }) =>
      rpc.call("renderer.call", operation, signal, false, acceptReply),
  );
  const serve = (auth: ConnectionAuthorization) =>
    f.dispatch.serve(auth, signal, async () =>
      Response.json(await f.call(auth)),
    );
  const normal = await serve(f.a);
  size++;
  const promoted = await serve(f.a);
  await expect(f.call()).rejects.toMatchObject({
    code: "renderer_unavailable",
  });
  await expect(f.call(f.a, "delete_render")).rejects.toMatchObject({
    code: "outcome_unknown",
  });
  const second = await serve(f.b);
  const c = { ...f.b, profileId: "third", id: "third" };
  f.grants.set(c.id, c);
  await expect(f.call(c)).rejects.toMatchObject({
    code: "renderer_unavailable",
  });
  expect(f.agent).toHaveBeenCalledTimes(6);
  await promoted.body?.cancel();
  expect(await f.call(c)).toBe("é");
  expect(await second.json()).toBe("é");
  expect(await normal.json()).toBe("é");
});

it("drops a queued call if the client cancels an early stream response", async () => {
  const g = gate();
  const f = fixture({ GATEWAY_MAX_OPERATIONS: "1" }, () => g.wait);
  const first = f.call();
  let queued!: Promise<unknown>;
  const response = await f.dispatch.serve(f.b, signal, () => {
    queued = f.call(f.b, "delete_render");
    return Promise.resolve(new Response("stream"));
  });
  const rejected = expect(queued).rejects.toMatchObject({
    code: "operation_expired",
  });
  await response.body?.cancel();
  await rejected;
  g.open();
  await first;
  expect(f.agent).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("returns a bulky running Job immediately and holds its slot until delivery", async () => {
  const f = fixture({ GATEWAY_QUEUE_WAIT_MS: "0" }, () =>
    Promise.resolve({
      result: {
        structuredContent: {
          success: true,
          result: { job: { status: "running", detail: "a".repeat(163840) } },
        },
      },
    }),
  );
  const response = await f.dispatch.serve(f.a, signal, async () =>
    Response.json(
      await f.dispatch.call(
        f.a,
        {
          method: "tools/call",
          name: "get_render_status",
          arguments: { waitSeconds: 10 },
        },
        signal,
      ),
    ),
  );
  expect(f.agent).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  await expect(f.call(f.a, "get_render_preview")).rejects.toMatchObject({
    code: "gateway_busy",
  });
  await response.text();
  await f.call(f.a, "get_render_preview");
});

it("charges large request bodies while queued, admits small calls, and refunds bytes on error", async () => {
  const bodies = new RequestBodies(
    limits({
      GATEWAY_SMALL_BODY_BYTES: "1024",
      GATEWAY_BODY_BUDGET_BYTES: String(8 * MiB),
    }),
  );
  const g = gate(),
    ready = gate();
  const run = (size: number, handle: () => Promise<void>) =>
    bodies.run(
      new Request("https://gateway.example/mcp", {
        method: "POST",
        body: new Uint8Array(size),
      }),
      async (input) => {
        await input.arrayBuffer();
        await handle();
        return new Response();
      },
    );
  const held = run(8 * MiB, async () => {
    ready.open();
    await g.wait;
    throw new Error("ended");
  });
  await ready.wait;
  const log: CapacityLog = {};
  expect(
    (
      await withGatewayRequestId(
        "r",
        () => run(1025, () => Promise.resolve()),
        log,
      )
    ).status,
  ).toBe(503);
  expect(log).toEqual({ capacityRefusal: "body" });
  expect((await run(1024, () => Promise.resolve())).status).toBe(200);
  g.open();
  await expect(held).rejects.toThrow("ended");
  expect((await run(MiB, () => Promise.resolve())).status).toBe(200);
});

it("bounds native reservations and cached completions before forwarding, retaining successful retries", async () => {
  const capacity = dispatchLimits(
    { GATEWAY_MAX_TRANSFERS: "1", GATEWAY_UPLOAD_CACHE_BYTES: "8192" },
    8192,
    60000,
    1024,
  );
  const f = fixture({}, ({ operation }) => {
    if (operation.method !== "tools/call")
      throw new Error("unexpected operation");
    const upload = {
      uploadId: "source_" + "a".repeat(32),
      expectedBytes: 1,
      receivedBytes: operation.name === "upload_source_chunk" ? 1 : 0,
      maxChunkBytes: 1,
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    };
    return Promise.resolve({
      result: { structuredContent: { success: true, result: { upload } } },
    });
  });
  const uploads = createNativeUploads({
    origin: "https://gateway.example",
    store: {
      authorization: (id) => f.grants.get(id),
      transport: () => f.route,
    },
    dispatch: f.dispatch,
    maxBytes: 1024,
    maxFrameBytes: 8192,
    pending: 4,
    concurrency: capacity.transfers,
    cacheBytes: capacity.cacheBytes,
  });
  const call = (state?: string) =>
    uploads.call(
      "import_attached_tex_zip",
      f.a,
      {
        file: {
          id: "file",
          mimeType: "application/zip",
          size: 1,
          digest: {
            algorithm: "sha-256",
            value: createHash("sha256").update("x").digest("base64url"),
          },
        },
      },
      state,
      {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {
          extensions: { "io.modelcontextprotocol/files": { upload: {} } },
        },
      },
      signal,
      () => ({ content: [] }),
    );
  async function reserve() {
    const reply = await call();
    const { requestState, uploads } = reply;
    if (typeof requestState !== "string" || !Array.isArray(uploads))
      throw new Error("Missing reservation");
    const target: unknown = uploads[0];
    if (
      !target ||
      typeof target !== "object" ||
      !("url" in target) ||
      typeof target.url !== "string"
    )
      throw new Error("Missing upload URL");
    const response = await put(target.url);
    expect(response?.status).toBe(204);
    return requestState;
  }
  const put = (url: string) =>
    uploads.handle(
      new Request(url, {
        method: "PUT",
        headers: {
          "Content-Length": "1",
          "Content-Type": "application/octet-stream",
        },
        body: "x",
      }),
    );
  const first = await reserve();
  await expect(call()).rejects.toMatchObject({ code: "gateway_busy" });
  expect(await call(first)).toEqual({ content: [] });
  const next = await reserve();
  const calls = f.agent.mock.calls.length;
  await expect(call(next)).rejects.toMatchObject({ code: "gateway_busy" });
  expect(await call(first)).toEqual({ content: [] });
  expect(f.agent).toHaveBeenCalledTimes(calls);
});

it("rechecks the public access token after waiting", async () => {
  const g = gate();
  const f = fixture({ GATEWAY_MAX_OPERATIONS: "1" }, () => g.wait);
  const first = f.call();
  const queued = f.dispatch.serve(
    f.b,
    signal,
    async () => Response.json(await f.call(f.b)),
    () => undefined,
  );
  g.open();
  await first;
  await expect(queued).rejects.toMatchObject({ code: "connection_revoked" });
  expect(f.agent).toHaveBeenCalledOnce();
});
