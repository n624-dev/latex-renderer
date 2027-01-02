import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { agentFlow } from "../apps/public-mcp-gateway/src/agent-sockets.js";
import { createHash } from "node:crypto";
import { createNativeUploads } from "../apps/public-mcp-gateway/src/native-uploads.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RelayRpc } from "@latex-renderer/shared/relay-rpc";
import {
  authoringTopics,
  taggedJapaneseProfile,
} from "../packages/contracts/src/index.js";
import { rendererMcpToolDefinitions } from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  modelReadableContent,
  modelReadableFailure,
} from "../apps/remote-mcp/src/mcp-tool-output.js";
import {
  DispatchCapacity,
  DispatchFailure,
  dispatchLimits,
  gatewayCapacity,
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
  const slots = new DispatchCapacity(limits(env));
  const dispatch = new RendererDispatch(
    {
      authorization: (id) => grants.get(id),
      transport: (id) => ({ ...route, id }),
    },
    { https, agent },
    slots,
  );
  const call = (auth = a, name = "check_fonts", caller = signal) =>
    dispatch.call(auth, { method: "tools/call", name, arguments: {} }, caller);
  return { slots, dispatch, call, a, b, grants, route, https, agent };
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
    budget: 48 * MiB,
    profileBudget: 24 * MiB,
    deliveryMs: 60000,
    ordinaryBytes: 163840,
    transfers: 2,
    attachmentTransfers: 8,
    attachmentTimeoutMs: 45000,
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
  expect(dispatchLimits({}, 60 * MiB, 60000, 1024)).toMatchObject({
    budget: 60 * MiB,
    profileBudget: 60 * MiB,
  });
  expect(
    limits({
      GATEWAY_LARGE_BUDGET_BYTES: String(80 * MiB + 1),
      GATEWAY_TIMEOUT_MS: "100",
    }).profileBudget,
  ).toBe(40 * MiB);
  expect(
    dispatchLimits(
      { GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE: String(48 * MiB) },
      24 * MiB,
      100,
    ),
  ).toMatchObject({ profileBudget: 48 * MiB, deliveryMs: 60000 });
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
  ["LARGE_BUDGET_BYTES_PER_PROFILE", String(24 * MiB - 1)],
  ["LARGE_BUDGET_BYTES_PER_PROFILE", String(48 * MiB + 1)],
  ["REPLY_DELIVERY_MS", "0"],
  ["REPLY_DELIVERY_MS", "2147483648"],
  ["LARGE_BUDGET_BYTES", "0"],
  ["LARGE_BUDGET_BYTES", String(24 * MiB - 1)],
  ["ORDINARY_RESPONSE_BYTES", "0"],
  ["ORDINARY_RESPONSE_BYTES", String(24 * MiB + 1)],
  ["SMALL_BODY_BYTES", "0"],
  ["MAX_CANCELLATIONS", "0"],
  ["MAX_TRANSFERS", ""],
  ["MAX_ATTACHMENT_TRANSFERS", "0"],
  ["MAX_ATTACHMENT_TRANSFERS", "1.2"],
  ["ATTACHMENT_TIMEOUT_MS", "0"],
  ["ATTACHMENT_TIMEOUT_MS", "600001"],
  ["BODY_BUDGET_BYTES", "123"],
  ["UPLOAD_CACHE_BYTES", "NaN"],
  ["MAX_QUEUED", "9007199254740992"],
])("rejects GATEWAY_%s=%s with the effective range", (key, value) => {
  const name = "GATEWAY_" + key;
  expect(() => limits({ [name]: value })).toThrow(
    new RegExp(name + " .*\\d+\\.\\.\\d+"),
  );
});

it("inherits explicit transfer limits until a dedicated attachment limit is set", () => {
  const env = { GATEWAY_MAX_TRANSFERS: "1" };
  expect(limits(env)).toMatchObject({ attachmentTransfers: 1, transfers: 1 });
  expect(
    limits({
      ...env,
      GATEWAY_MAX_ATTACHMENT_TRANSFERS: "5",
      GATEWAY_ATTACHMENT_TIMEOUT_MS: "600000",
    }),
  ).toMatchObject({
    attachmentTransfers: 5,
    transfers: 1,
    attachmentTimeoutMs: 600000,
  });
});

it("keeps common small replies below the default threshold including both envelopes", () => {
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

it("shares count capacity with downloads and skips a blocked profile", async () => {
  const g = gate();
  const f = fixture({ GATEWAY_MAX_OPERATIONS_PER_PROFILE: "2" }, () => g.wait);
  const first = f.call(f.a, "get_render_preview");
  const pull = vi.fn(() => Promise.resolve(true));
  const waiting = f.dispatch.download(f.a, signal, pull);
  const small = f.call();
  const blocked = f.call();
  const other = f.call(f.b, "get_render_status");
  expect(f.agent).toHaveBeenCalledTimes(2);
  expect(pull).toHaveBeenCalledOnce();
  g.open();
  await Promise.all([first, waiting, small, blocked, other]);
  expect(pull).toHaveBeenCalledOnce();
});

it("admits all tools with both counts off and reserves cancellation", async () => {
  const g = gate();
  const f = fixture(
    {
      GATEWAY_MAX_OPERATIONS: "0",
      GATEWAY_MAX_OPERATIONS_PER_PROFILE: "0",
      GATEWAY_LARGE_BUDGET_BYTES: String(96 * MiB - 1),
      GATEWAY_MAX_CANCELLATIONS: "2",
      GATEWAY_QUEUE_WAIT_MS: "0",
    },
    () => g.wait,
  );
  const active = [
    f.call(f.a, "upload_source_chunk"),
    f.call(f.a, "import_source_attachment"),
  ];
  active.push(
    f.call(f.a, "get_render_preview_sheet"),
    f.dispatch.call(f.b, { method: "resources/read", uri: "resource" }, signal),
    f.call(f.b, "get_render_preview_crop"),
    f.call(f.a, "cancel_render"),
    f.call(f.b, "cancel_render"),
    f.call(),
  );
  await expect(f.call(f.a, "cancel_render")).rejects.toMatchObject({
    code: "gateway_busy",
  });
  expect(f.agent).toHaveBeenCalledTimes(8);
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

it("frees charged bytes on transport failure, client abort, handler error, cancellation and body end", async () => {
  const f = fixture(
    {
      GATEWAY_MAX_OPERATIONS: "1",
      GATEWAY_QUEUE_WAIT_MS: "0",
    },
    ({ reply }) => {
      reply?.complete(200000);
      return Promise.resolve(true);
    },
  );
  const large = (caller = signal) => f.call(f.a, "create_render", caller);
  f.agent.mockImplementationOnce(({ reply }) => {
    reply?.complete(200000);
    return Promise.reject(new Error("interrupted"));
  });
  await expect(large()).rejects.toMatchObject({ code: "outcome_unknown" });
  await expect(
    f.dispatch.serve(f.a, signal, async () => {
      await large();
      throw new Error("format");
    }),
  ).rejects.toThrow("format");
  expect(f.dispatch.responseBytes).toBe(0);
  for (const end of ["abort", "cancel", "read"]) {
    const stop = new AbortController();
    const response = await f.dispatch.serve(f.a, stop.signal, async () =>
      Response.json(await large(stop.signal)),
    );
    expect(f.dispatch.responseBytes).toBe(200000);
    await expect(large()).rejects.toMatchObject({ code: "gateway_busy" });
    await f.call(f.a, "cancel_render");
    if (end === "abort") {
      stop.abort();
      await expect(response.text()).rejects.toThrow(
        "Response delivery interrupted",
      );
    } else if (end === "cancel") await response.body?.cancel();
    else expect(await response.json()).toBe(true);
    expect(f.dispatch.responseBytes).toBe(0);
    await large();
  }
  const stop = new AbortController();
  f.agent.mockImplementationOnce(() => gate().wait);
  const running = large(stop.signal);
  stop.abort();
  await expect(running).rejects.toMatchObject({ code: "outcome_unknown" });
  await large();
});

it("rejects a pending read after an interrupted partial delivery", async () => {
  const f = fixture({}, ({ reply }) => {
    reply?.complete(200000);
    return Promise.resolve(true);
  });
  const stop = new AbortController();
  const cancel = vi.fn();
  const response = await f.dispatch.serve(f.a, stop.signal, async () => {
    await f.call();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Uint8Array.of(1));
        },
        cancel,
      }),
    );
  });
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing response body");
  expect(await reader.read()).toEqual({ done: false, value: Uint8Array.of(1) });
  expect(f.dispatch.responseBytes).toBe(200000);
  const pending = reader.read();
  stop.abort();
  await expect(pending).rejects.toThrow("Response delivery interrupted");
  expect(cancel).toHaveBeenCalledOnce();
  expect(f.dispatch.responseBytes).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

function socketGate() {
  let paused = false;
  return {
    pause: vi.fn(() => {
      paused = true;
    }),
    resume: vi.fn(() => {
      paused = false;
    }),
    ping: vi.fn(),
    get paused() {
      return paused;
    },
  };
}

it("bounds simultaneous full frames, keeps pinging and drops expired replies without replay", async () => {
  const R = 1024;
  const slots = new DispatchCapacity(
    dispatchLimits(
      {
        GATEWAY_LARGE_BUDGET_BYTES: String(2 * R),
        GATEWAY_ORDINARY_RESPONSE_BYTES: "128",
      },
      R,
    ),
  );
  const budget = slots.replies;
  const sockets = ["a", "b"].map((profile) => {
    const ws = socketGate();
    const flow = agentFlow(ws, budget);
    const ids: string[] = [];
    const rpc = new RelayRpc(
      (wire) => ids.push((JSON.parse(wire) as { id: string }).id),
      R,
      20,
      () => Promise.resolve(null),
    );
    const calls = Array.from({ length: 10 }, (_, index) => {
      const reply = budget.open(profile);
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), 100);
      const untrack = flow.track(reply);
      const result = rpc
        .call("renderer.call", index, stop.signal, false, reply.complete)
        .finally(() => {
          clearTimeout(timer);
          untrack?.();
        })
        .catch((error: unknown) => {
          reply.release();
          if (error instanceof Error) return error.message;
          throw error;
        });
      return { reply, result };
    });
    const receive = (index: number) =>
      rpc.receive(JSON.stringify({ id: ids[index], result: index }).padEnd(R));
    return { ws, flow, ids, calls, receive };
  });
  for (const socket of sockets) {
    expect(socket.ids).toHaveLength(10);
    expect(socket.ws.paused).toBe(false);
  }
  // The peer has all ten frames ready. Only advance a socket while readable.
  for (let i = 0; i < 5; i++) {
    for (const socket of sockets) {
      expect(socket.ws.paused).toBe(false);
      const reading = socket.receive(i);
      expect(socket.ws.paused).toBe(true);
      await reading;
      expect(await socket.calls[i]?.result).toBe(i);
    }
    expect(budget.used).toBe(2 * R);
    for (const socket of sockets) {
      for (let tick = 0; tick < 4; tick++)
        expect(socket.flow.heartbeat()).toBe(true);
      expect(socket.ws.ping).toHaveBeenCalledTimes(4 * (i + 1));
    }
    if (i === 4) {
      await vi.advanceTimersByTimeAsync(99);
      expect(vi.getTimerCount()).toBe(10);
      await vi.advanceTimersByTimeAsync(1);
    }
    for (const socket of sockets) socket.calls[i]?.reply.release();
    expect(budget.used).toBe(0);
  }
  for (const socket of sockets) {
    expect(socket.ws.paused).toBe(false);
    for (let i = 5; i < 10; i++) {
      expect(await socket.calls[i]?.result).toBe("request_ended");
      await socket.receive(i);
      expect(budget.used).toBe(0);
    }
    expect(socket.ids).toHaveLength(10);
    expect(socket.flow.heartbeat()).toBe(true);
    expect(socket.flow.heartbeat()).toBe(false);
    socket.flow.close();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it("frees a shared socket when the last blocked call ends and detaches replaced channels", () => {
  const budget = new DispatchCapacity(limits()).replies;
  const shared = socketGate(),
    other = socketGate();
  const files = agentFlow(shared, budget),
    independent = agentFlow(other, budget);
  const a = budget.open("a"),
    b = budget.open("b");
  const done = files.track(a);
  files.track(b);
  independent.track(b);
  const buffer = a.streamBuffer();
  buffer.resize(24 * MiB);
  expect(shared.paused).toBe(true);
  expect(other.paused).toBe(false);
  done?.();
  expect(shared.paused).toBe(false);
  const continuation = files.track(budget.open("a", buffer));
  expect(shared.paused).toBe(false);
  continuation?.();
  buffer.release();
  a.complete(24 * MiB);
  b.complete(24 * MiB);
  expect(shared.paused && other.paused).toBe(true);
  files.close();
  const replacement = socketGate();
  const connected = agentFlow(replacement, budget);
  expect(replacement.paused).toBe(true);
  b.release();
  expect(other.paused || replacement.paused).toBe(false);
  expect(shared.resume).toHaveBeenCalledOnce();
  a.release();
  independent.close();
  connected.close();
});

it("lets another profile read HTTPS and enter dispatch while one share is full", async () => {
  const slots = new DispatchCapacity(limits());
  const a = slots.replies.open("a");
  a.complete(24 * MiB);
  const waiting = slots.acquire("a", "work", signal, performance.now() + 59000);
  expect(waiting).toBeInstanceOf(Promise);
  const other = slots.acquire("b", "work", signal, performance.now() + 59000);
  expect(other).not.toBeInstanceOf(Promise);
  const first = slots.replies.open("a"),
    second = slots.replies.open("b");
  const read = first.read(200000, 24 * MiB, signal);
  expect(read).toBeInstanceOf(Promise);
  const blocked = second.read(200000, 24 * MiB, signal);
  expect(second.charged).toBe(false);
  expect(slots.replies.used).toBe(24 * MiB + 400000);
  // Both parked prefixes now count. Another profile can use the exact balance.
  const fitting = slots.replies.open("c");
  await fitting.read(200000, 24 * MiB - 400000, signal);
  expect(fitting.charged).toBe(true);
  expect(slots.replies.used).toBe(48 * MiB);
  expect(first.charged).toBe(false);
  expect(second.charged).toBe(false);
  fitting.release();
  a.release();
  await Promise.all([read, blocked]);
  expect(second.charged).toBe(true);
  expect(slots.replies.used).toBe(48 * MiB);
  second.complete(300000);
  first.complete(300000);
  (await waiting).release();
  (await other).release();
  first.release();
  second.release();
  expect(slots.replies.used).toBe(0);
});

it.each([
  ["global", "b", 25],
  ["profile", "a", 1],
] as const)(
  "counts stream-only pressure against the %s limit for HTTPS and cached reads",
  async (_, owner, size) => {
    const budget = new DispatchCapacity(limits()).replies;
    const stream = budget.stream(owner);
    stream.resize(size * MiB);
    const cached = budget.open("a");
    const waiting = cached.read("cached", 24 * MiB, signal);
    const live = budget.open("a");
    const read = live.read(200000, 24 * MiB, signal);
    expect(cached.charged || live.charged).toBe(false);
    expect(budget.used).toBe(size * MiB + 200000);
    // Only the live reader can replace its own prefix at the exact limit.
    stream.resize((size - 1) * MiB);
    await read;
    expect(live.charged).toBe(true);
    expect(cached.charged).toBe(false);
    live.release();
    await waiting;
    expect(cached.charged).toBe(true);
    cached.release();
    stream.release();
    expect(budget.used).toBe(0);
  },
);

it("wakes a cached reader when another profile aborts its parked read", async () => {
  const budget = new DispatchCapacity(limits()).replies;
  const stream = budget.stream("a");
  stream.resize(24 * MiB);
  const stop = new AbortController();
  const live = budget.open("a");
  const rejected = expect(
    live.read(200000, 24 * MiB, stop.signal),
  ).rejects.toMatchObject({ code: "operation_expired" });
  const cached = budget.open("b");
  const waiting = cached.read("cached", 24 * MiB, signal);
  expect(cached.charged).toBe(false);
  stop.abort();
  await rejected;
  await waiting;
  expect(budget.used).toBe(48 * MiB);
  live.release();
  cached.release();
  stream.release();
  expect(budget.used).toBe(0);
});

it("prefers fitting reads then drains mutually blocked prefixes one at a time at budget R", async () => {
  const R = 24 * MiB;
  const budget = new DispatchCapacity(
    limits({ GATEWAY_LARGE_BUDGET_BYTES: String(R) }),
  ).replies;
  const owner = budget.open("owner");
  owner.complete(R);
  const cached = budget.open("a");
  const receipt = cached.read("cached", R, signal);
  const readers = Array.from({ length: 32 }, (_, i) => {
    const reply = budget.open(i < 16 ? "a" : "b");
    const read = reply.read(200000, R, signal);
    if (!(read instanceof Promise)) throw new Error("Expected a parked reader");
    return { reply, read };
  });
  const small = budget.open("a");
  const fitting = small.read(200000, MiB, signal);
  owner.release();
  await fitting;
  expect(budget.used).toBe(MiB + 32 * 200000);
  small.release();
  for (let remaining = readers.length; remaining; remaining--) {
    const ready = readers.filter(({ reply }) => reply.charged);
    expect(ready.map(({ reply }) => reply.profile)).toEqual([
      remaining % 2 ? "a" : "b",
    ]);
    expect(cached.charged).toBe(false);
    expect(budget.used).toBe(R + (remaining - 1) * 200000);
    ready[0]?.reply.release();
  }
  await Promise.all(readers.map(({ read }) => read));
  await receipt;
  expect(cached.charged).toBe(true);
  cached.release();
  expect(budget.used).toBe(0);
});

it("wakes a transfer check when its own input arrives during a parked HTTPS read", async () => {
  const R = 24 * MiB;
  const arrived = gate();
  const f = fixture(
    { GATEWAY_LARGE_BUDGET_BYTES: String(R) },
    async ({ reply, signal }) => {
      const read = reply?.read(200000, R, signal);
      arrived.open();
      await read;
      return { available: true };
    },
  );
  f.route.endpoint = { kind: "https", mcpUrl: "https://renderer.example/mcp" };
  const other = f.dispatch.streamBuffer(f.a.profileId);
  other.resize(MiB);
  const input = f.dispatch.streamBuffer(f.a.profileId);
  const watch = f.dispatch.watch(f.a, signal, vi.fn(), input);
  const pending = watch.check();
  await arrived.wait;
  expect(f.dispatch.responseBytes).toBe(MiB + 200000);
  input.resize(MiB);
  expect(f.dispatch.responseBytes).toBe(R + 2 * MiB);
  await pending;
  watch.close();
  input.release();
  other.release();
  expect(f.dispatch.responseBytes).toBe(0);
});

it("lets only an active transfer break a cycle with parked HTTPS and a paused file socket", async () => {
  const R = 24 * MiB;
  const slots = new DispatchCapacity(
    limits({ GATEWAY_LARGE_BUDGET_BYTES: String(R) }),
  );
  const budget = slots.replies;
  const stream = budget.stream("a");
  stream.resize(R - 200000);
  const ws = socketGate();
  const flow = agentFlow(ws, budget);
  const live = budget.open("b");
  const read = live.read(200000, R, signal);
  expect(ws.paused).toBe(true);
  const idle = budget.stream("a");
  const unrelated = budget.open("a", idle);
  flow.track(unrelated);
  const attachment = budget.open("a");
  flow.track(attachment, true);
  expect(ws.paused).toBe(true);
  const buffer = attachment.streamBuffer();
  buffer.resize(1);
  expect(ws.paused).toBe(false);
  buffer.release();
  expect(ws.paused).toBe(true);
  const lease = slots.acquire("a", stream, signal, performance.now() + 59000);
  expect(lease).not.toBeInstanceOf(Promise);
  const next = budget.open("a", stream);
  const untrack = flow.track(next);
  expect(ws.paused).toBe(false);
  untrack?.();
  expect(ws.paused).toBe(true);
  await next.read(200000, R, signal);
  expect(next.charged).toBe(true);
  expect(live.charged).toBe(false);
  next.release();
  (await lease).release();
  expect(live.charged).toBe(false);
  stream.release();
  await read;
  expect(live.charged).toBe(true);
  live.release();
  expect(ws.paused).toBe(false);
  unrelated.release();
  idle.release();
  attachment.release();
  flow.close();
  expect(budget.used).toBe(0);
});

it("applies a custom 32 MiB profile share to calls, HTTPS reads and file sockets", async () => {
  const slots = new DispatchCapacity(
    limits({ GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE: String(32 * MiB) }),
  );
  const ws = socketGate();
  const flow = agentFlow(ws, slots.replies);
  const first = slots.replies.open("a");
  const second = slots.replies.open("a");
  const pending = slots.replies.open("a");
  const untrack = flow.track(pending);
  const enter = (profile: string) =>
    slots.acquire(profile, "work", signal, performance.now() + 59000);
  first.complete(24 * MiB);
  expect(ws.paused).toBe(false);
  const admitted = enter("a");
  expect(admitted).not.toBeInstanceOf(Promise);
  expect(second.read(200000, 8 * MiB, signal)).toBeUndefined();
  expect(ws.paused).toBe(true);
  const blocked = enter("a");
  expect(blocked).toBeInstanceOf(Promise);
  const other = enter("b");
  expect(other).not.toBeInstanceOf(Promise);
  second.release();
  expect(ws.paused).toBe(false);
  (await blocked).release();
  (await admitted).release();
  (await other).release();
  untrack?.();
  flow.close();
  pending.release();
  first.release();
  expect(slots.replies.used).toBe(0);
});

it("holds twenty 300 KiB replies together until delivery", async () => {
  const f = fixture({}, ({ reply }) => {
    reply?.complete(300 * 1024);
    return Promise.resolve(true);
  });
  const replies = await Promise.all(
    Array.from({ length: 20 }, () =>
      f.dispatch.serve(f.a, signal, async () => Response.json(await f.call())),
    ),
  );
  expect(f.dispatch.responseBytes).toBe(20 * 300 * 1024);
  await Promise.all(replies.map((response) => response.text()));
  expect(f.dispatch.responseBytes).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["ordinary", "cached"])(
  "bounds stalled %s HTTP replies without charging response bytes",
  async (kind) => {
    const outgoing = new ServerResponse(new IncomingMessage(new Socket()));
    const f = fixture({
      GATEWAY_MAX_OPERATIONS: "1",
      GATEWAY_REPLY_DELIVERY_MS: "25",
    });
    const response = await withGatewayRequestId(
      "small",
      () =>
        f.dispatch.serve(f.a, signal, async () =>
          Response.json(
            kind === "cached"
              ? await f.dispatch.cached(f.a, signal, () => true, 4)
              : await f.call(),
          ),
        ),
      {},
      outgoing,
    );
    await response.text();
    expect(vi.getTimerCount()).toBe(1);
    const waiting = f.call(f.b);
    await vi.advanceTimersByTimeAsync(24);
    expect(outgoing.destroyed).toBe(false);
    // The cached path only calls the agent for the availability probe.
    expect(f.agent).toHaveBeenCalledOnce();
    expect(f.dispatch.responseBytes).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(outgoing.destroyed).toBe(true);
    await expect(waiting).resolves.toBe(true);
    expect(f.agent).toHaveBeenCalledTimes(2);
    expect(f.dispatch.responseBytes).toBe(0);
    expect(outgoing.listenerCount("close")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("clears the ordinary reply deadline on HTTP finish", async () => {
  const outgoing = new ServerResponse(new IncomingMessage(new Socket()));
  const f = fixture({ GATEWAY_REPLY_DELIVERY_MS: "25" });
  const response = await withGatewayRequestId(
    "small",
    () =>
      f.dispatch.serve(f.a, signal, async () => Response.json(await f.call())),
    {},
    outgoing,
  );
  await response.text();
  expect(vi.getTimerCount()).toBe(1);
  outgoing.emit("finish");
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(25);
  expect(outgoing.destroyed).toBe(false);
});

it("times a retained status wait only after polling returns its last running observation", async () => {
  const f = fixture(
    { GATEWAY_MAX_OPERATIONS: "1", GATEWAY_REPLY_DELIVERY_MS: "25" },
    () =>
      Promise.resolve({
        result: {
          structuredContent: {
            success: true,
            result: { job: { status: "running" } },
          },
        },
      }),
  );
  const poll = () =>
    f.dispatch.call(
      f.a,
      {
        method: "tools/call",
        name: "get_render_status",
        arguments: { waitSeconds: 1 },
      },
      signal,
    );
  const serving = f.dispatch.serve(f.a, signal, async () =>
    Response.json(await poll()),
  );
  await vi.advanceTimersByTimeAsync(1000);
  const response = await serving;
  expect(f.agent).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(24);
  await expect(poll()).rejects.toMatchObject({ code: "gateway_busy" });
  await f.call();
  expect(f.dispatch.responseBytes).toBe(0);
  await vi.advanceTimersByTimeAsync(1);
  await expect(response.text()).rejects.toThrow("delivery timed out");
  const next = poll();
  await vi.advanceTimersByTimeAsync(1000);
  await expect(next).resolves.toBeDefined();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([false, true])(
  "bounds a retained request body without a dispatch lease (SSE %s)",
  async (sse) => {
    const f = fixture({ GATEWAY_REPLY_DELIVERY_MS: "25" });
    const outgoing = new ServerResponse(new IncomingMessage(new Socket()));
    const bodies = new RequestBodies(
      limits({
        GATEWAY_SMALL_BODY_BYTES: "1024",
        GATEWAY_BODY_BUDGET_BYTES: String(8 * MiB),
      }),
    );
    const run = () =>
      f.dispatch.serve(f.a, signal, (hold) =>
        bodies.run(
          new Request("https://gateway.example/mcp", {
            method: "POST",
            body: new Uint8Array(5 * MiB),
          }),
          async (input) => {
            await input.arrayBuffer();
            return sse
              ? new Response(
                  new ReadableStream({
                    start(controller) {
                      end = () => controller.close();
                    },
                  }),
                  { headers: { "Content-Type": "text/event-stream" } },
                )
              : Response.json(true);
          },
          hold,
        ),
      );
    let end!: () => void;
    const response = await withGatewayRequestId("local", run, {}, outgoing);
    if (sse) {
      await vi.advanceTimersByTimeAsync(100);
      expect(outgoing.destroyed).toBe(false);
      end();
    }
    await response.text();
    await vi.advanceTimersByTimeAsync(24);
    expect((await run()).status).toBe(503);
    await vi.advanceTimersByTimeAsync(1);
    expect(outgoing.destroyed).toBe(true);
    const next = await run();
    expect(next.status).toBe(200);
    await next.body?.cancel();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("releases a held body when the SSE stream fails before the first pull", async () => {
  const f = fixture({});
  const released = vi.fn();
  let fail!: () => void;
  const response = await f.dispatch.serve(f.a, signal, (hold) => {
    hold(released);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        fail = () => controller.error(new Error("stream failed"));
      },
    });
    return Promise.resolve(
      new Response(stream, {
        headers: { "Content-Type": "text/event-stream" },
      }),
    );
  });
  expect(released).not.toHaveBeenCalled();
  fail();
  await vi.advanceTimersByTimeAsync(0);
  expect(released).toHaveBeenCalledOnce();
  await expect(response.text()).rejects.toThrow("stream failed");
  expect(released).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["finish", "close", "error", "timeout", "shutdown"])(
  "ends charged HTTP delivery on %s",
  async (end) => {
    const outgoing = new ServerResponse(new IncomingMessage(new Socket()));
    const f = fixture(
      {
        GATEWAY_REPLY_DELIVERY_MS: "25",
        GATEWAY_LARGE_BUDGET_BYTES: String(24 * MiB),
      },
      ({ reply }) => {
        reply?.complete(24 * MiB);
        return Promise.resolve(true);
      },
    );
    const ws = socketGate();
    const flow = agentFlow(ws, f.slots.replies);
    const response = await withGatewayRequestId(
      "slow",
      () =>
        f.dispatch.serve(f.a, signal, async () => {
          const result = await f.call();
          if (end === "error")
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(new Error("stream failed"));
                },
              }),
            );
          return Response.json(result);
        }),
      {},
      outgoing,
    );
    expect(ws.paused).toBe(true);
    if (end !== "error") await response.text();
    await vi.advanceTimersByTimeAsync(24);
    expect(f.dispatch.responseBytes).toBe(24 * MiB);
    if (end === "error")
      await expect(response.text()).rejects.toThrow("stream failed");
    else if (end === "timeout") await vi.advanceTimersByTimeAsync(1);
    else if (end === "shutdown") f.dispatch.close();
    else outgoing.emit(end);
    expect(outgoing.destroyed).toBe(end === "timeout");
    expect(ws.resume).toHaveBeenCalledOnce();
    flow.close();
    expect(f.dispatch.responseBytes).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(outgoing.listenerCount("close")).toBe(0);
  },
);

it("ends a stalled handler and cancels a response produced after delivery expiry", async () => {
  const ready = gate(),
    finish = gate();
  const cancel = vi.fn();
  const f = fixture({ GATEWAY_REPLY_DELIVERY_MS: "20" }, ({ reply }) => {
    reply?.complete(200000);
    return Promise.resolve(true);
  });
  const serving = f.dispatch.serve(f.a, signal, async () => {
    await f.call();
    ready.open();
    await finish.wait;
    return new Response(new ReadableStream({ cancel }));
  });
  const rejected = expect(serving).rejects.toThrow("delivery timed out");
  await ready.wait;
  await vi.advanceTimersByTimeAsync(20);
  await rejected;
  expect(f.dispatch.responseBytes).toBe(0);
  finish.open();
  await vi.advanceTimersByTimeAsync(0);
  expect(cancel).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  { early: false, bytes: 200000 },
  { early: true, bytes: 200000 },
  { early: true, bytes: 0 },
])(
  "cancels stalled in-process delivery from reply readiness (early SSE $early, charge $bytes)",
  async ({ early, bytes }) => {
    const g = gate();
    const f = fixture(
      { GATEWAY_REPLY_DELIVERY_MS: "20", GATEWAY_MAX_OPERATIONS: "1" },
      async ({ reply }) => {
        await g.wait;
        reply?.complete(bytes || 4);
        return true;
      },
    );
    const cancel = vi.fn();
    let pending!: Promise<unknown>;
    const serving = f.dispatch.serve(f.a, signal, async () => {
      pending = f.call();
      if (!early) await pending;
      return new Response(new ReadableStream({ cancel }), {
        headers: {
          "Content-Type": early ? "text/event-stream" : "application/json",
        },
      });
    });
    if (early) await serving;
    await vi.advanceTimersByTimeAsync(100);
    expect(cancel).not.toHaveBeenCalled();
    g.open();
    await pending;
    const response = await serving;
    const waiting = f.call(f.b);
    expect(f.agent).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(19);
    expect(f.dispatch.responseBytes).toBe(bytes);
    await vi.advanceTimersByTimeAsync(1);
    await expect(response.text()).rejects.toThrow("delivery timed out");
    await waiting;
    expect(cancel).toHaveBeenCalledOnce();
    expect(f.dispatch.responseBytes).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("charges a frame already in flight at saturation and keeps cancellation available", async () => {
  const cap = 200000;
  const ids: string[] = [];
  const rpc = new RelayRpc(
    (wire) => ids.push((JSON.parse(wire) as { id: string }).id),
    24 * MiB,
    10,
    () => Promise.resolve(null),
  );
  const f = fixture(
    {
      GATEWAY_ORDINARY_RESPONSE_BYTES: String(cap),
      GATEWAY_LARGE_BUDGET_BYTES: String(24 * MiB),
      GATEWAY_MAX_OPERATIONS: "0",
      GATEWAY_MAX_OPERATIONS_PER_PROFILE: "0",
    },
    ({ operation, signal, reply }) =>
      rpc.call("renderer.call", operation, signal, false, reply?.complete),
  );
  const files = socketGate(),
    control = socketGate();
  const fileFlow = agentFlow(files, f.slots.replies);
  const controlFlow = agentFlow(control);
  const serve = (name: string) =>
    f.dispatch.serve(f.a, signal, async () =>
      Response.json(await f.call(f.a, name)),
    );
  function finish(index: number, size: number) {
    const frame = JSON.stringify({ id: ids[index], result: "é" });
    return rpc.receive(frame.padEnd(size - 1));
  }
  const pending = [
    serve("check_fonts"),
    serve("create_render"),
    serve("delete_render"),
  ];
  expect(ids).toHaveLength(3);
  await finish(0, cap);
  expect(f.dispatch.responseBytes).toBe(0);
  await finish(1, 24 * MiB);
  expect(files.paused).toBe(true);
  expect(control.paused).toBe(false);
  expect(controlFlow.heartbeat()).toBe(true);
  const log: CapacityLog = {};
  const queued = withGatewayRequestId("wait", () => f.call(f.b), log);
  expect(log).toEqual({ capacityWait: "queued" });
  const cancel = f.call(f.a, "cancel_render");
  expect(ids).toHaveLength(4);
  await finish(3, cap);
  await cancel;
  await finish(2, cap + 1);
  const [normal, full, extra] = await Promise.all(pending);
  expect(f.dispatch.responseBytes).toBe(24 * MiB + cap + 1);
  expect(await extra?.json()).toBe("é");
  expect(ids).toHaveLength(4);
  expect(await full?.json()).toBe("é");
  expect(files.paused).toBe(false);
  fileFlow.close();
  controlFlow.close();
  expect(ids).toHaveLength(5);
  await finish(4, cap);
  await expect(queued).resolves.toBe("é");
  expect(await normal?.json()).toBe("é");
  expect(f.dispatch.responseBytes).toBe(0);
});

it("delivers and charges an HTTPS cancellation while the response budget is full", async () => {
  const size = 24 * MiB;
  const f = fixture(
    { GATEWAY_LARGE_BUDGET_BYTES: String(size) },
    async ({ reply, signal, operation }) => {
      const cancel =
        operation.method === "tools/call" && operation.name === "cancel_render";
      const waiting = reply?.read(200000, size, signal);
      if (cancel) expect(waiting).toBeUndefined();
      await waiting;
      reply?.complete(cancel ? 200000 : size);
      return true;
    },
  );
  f.route.endpoint = { kind: "https", mcpUrl: "https://renderer.example/mcp" };
  const serve = (name: string) =>
    f.dispatch.serve(f.a, signal, async () =>
      Response.json(await f.call(f.a, name)),
    );
  const held = await serve("get_render_preview");
  expect(f.dispatch.responseBytes).toBe(size);
  const cancelled = await serve("cancel_render");
  expect(f.dispatch.responseBytes).toBe(size + 200000);
  expect(await cancelled.json()).toBe(true);
  expect(f.dispatch.responseBytes).toBe(size);
  await held.body?.cancel();
  expect(f.dispatch.responseBytes).toBe(0);
});

it.each(["disconnect", "shutdown", "deliver"])(
  "cleans up an already sent write waiting on bytes at %s",
  async (end) => {
    const arrived = gate(),
      sent = gate(),
      full = gate();
    const f = fixture(
      {
        GATEWAY_LARGE_BUDGET_BYTES: String(24 * MiB),
        GATEWAY_QUEUE_WAIT_MS: "0",
      },
      async ({ reply, signal, operation }) => {
        if (
          operation.method === "tools/call" &&
          operation.name === "create_render"
        ) {
          sent.open();
          await full.wait;
          const waiting = reply?.read(200000, 24 * MiB, signal);
          arrived.open();
          await waiting;
          reply?.complete(300000);
        } else {
          await sent.wait;
          reply?.complete(24 * MiB);
          full.open();
        }
        return true;
      },
    );
    f.route.endpoint = {
      kind: "https",
      mcpUrl: "https://renderer.example/mcp",
    };
    const stop = new AbortController();
    const owner = f.dispatch.serve(f.a, signal, async () =>
      Response.json(await f.call()),
    );
    const write = f.dispatch.serve(f.b, stop.signal, async () =>
      Response.json(await f.call(f.b, "create_render", stop.signal)),
    );
    const held = await owner;
    await arrived.wait;
    expect(f.dispatch.responseBytes).toBe(24 * MiB + 200000);
    if (end === "deliver") {
      await held.text();
      const response = await write;
      expect(f.dispatch.responseBytes).toBe(300000);
      expect(await response.json()).toBe(true);
    } else {
      const rejected = expect(write).rejects.toBeInstanceOf(Error);
      if (end === "disconnect") stop.abort();
      else f.dispatch.close();
      await rejected;
      if (end === "shutdown")
        await expect(held.text()).rejects.toThrow(
          "Response delivery interrupted",
        );
      else await held.body?.cancel();
    }
    expect(f.https).toHaveBeenCalledTimes(2);
    expect(f.dispatch.responseBytes).toBe(0);
  },
);

it("waits for the full profile share before decoding another cached receipt", async () => {
  const f = fixture();
  const decode = vi.fn(() => true);
  const serve = (auth: ConnectionAuthorization, size: number) =>
    f.dispatch.serve(auth, signal, async () =>
      Response.json(await f.dispatch.cached(auth, signal, decode, size)),
    );
  const first = await serve(f.a, 16 * MiB);
  const waiting = serve(f.a, 16 * MiB);
  const other = await serve(f.b, 24 * MiB);
  expect(decode).toHaveBeenCalledTimes(2);
  expect(f.dispatch.responseBytes).toBe(40 * MiB);
  await first.text();
  const resumed = await waiting;
  expect(decode).toHaveBeenCalledTimes(3);
  expect(f.dispatch.responseBytes).toBe(40 * MiB);
  await other.text();
  await resumed.text();
  expect(f.dispatch.responseBytes).toBe(0);
});

it("rechecks access after a cached receipt waits for bytes", async () => {
  const f = fixture();
  const held = f.slots.replies.open(f.a.profileId);
  held.complete(16 * MiB);
  const decode = vi.fn(() => true);
  const log: CapacityLog = {};
  let authorized = true;
  const waiting = withGatewayRequestId(
    "cached",
    () =>
      f.dispatch.serve(
        f.a,
        signal,
        async () =>
          Response.json(await f.dispatch.cached(f.a, signal, decode, 16 * MiB)),
        () => (authorized ? f.a : undefined),
      ),
    log,
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(log.capacityWait).toBe("queued");
  authorized = false;
  held.release();
  await expect(waiting).rejects.toMatchObject({ code: "connection_revoked" });
  expect(decode).not.toHaveBeenCalled();
  expect(f.dispatch.responseBytes).toBe(0);
});

it("refunds a cached completion and a held reply on shutdown", async () => {
  const f = fixture({}, ({ reply, operation, signal }) => {
    if (
      operation.method === "tools/call" &&
      operation.name === "check_renderer_availability"
    )
      return Promise.resolve({ available: true });
    return Promise.resolve(reply?.read(200000, 24 * MiB, signal));
  });
  const cached = await f.dispatch.serve(f.a, signal, async () =>
    Response.json(await f.dispatch.cached(f.a, signal, () => true, 24 * MiB)),
  );
  expect(f.dispatch.responseBytes).toBe(24 * MiB);
  // The cached reply fills A's default share. B can still use the other half.
  const first = await f.dispatch.serve(f.b, signal, async () => {
    await f.call(f.b);
    return new Response("held");
  });
  expect(f.dispatch.responseBytes).toBe(48 * MiB);
  f.dispatch.close();
  expect(f.dispatch.responseBytes).toBe(0);
  for (const response of [cached, first])
    await expect(response.text()).rejects.toThrow(
      "Response delivery interrupted",
    );
  expect(f.dispatch.responseBytes).toBe(0);
});

it("drops a queued call if the client cancels an early stream response", async () => {
  const g = gate();
  const f = fixture(
    { GATEWAY_MAX_OPERATIONS: "1", GATEWAY_REPLY_DELIVERY_MS: "25" },
    () => g.wait,
  );
  const first = f.call();
  let queued!: Promise<unknown>;
  const released = vi.fn();
  const response = await f.dispatch.serve(f.b, signal, (hold) => {
    hold(released);
    queued = f.call(f.b, "delete_render");
    return Promise.resolve(
      new Response("stream", {
        headers: { "Content-Type": "text/event-stream" },
      }),
    );
  });
  const rejected = expect(queued).rejects.toMatchObject({
    code: "operation_expired",
  });
  await vi.advanceTimersByTimeAsync(100);
  expect(released).not.toHaveBeenCalled();
  await response.body?.cancel();
  await rejected;
  expect(released).toHaveBeenCalledOnce();
  g.open();
  await first;
  expect(f.agent).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps the capabilities slot and reply charge through one scope probe and delivery", async () => {
  const capabilities = { result: { structuredContent: { success: true } } };
  let bytesDuringProbe = 0;
  const f = fixture(
    { GATEWAY_MAX_OPERATIONS: "1", GATEWAY_QUEUE_WAIT_MS: "0" },
    ({ operation, reply }) => {
      if (
        operation.method === "tools/call" &&
        operation.name === "check_renderer_availability"
      ) {
        reply?.complete(200_000);
        bytesDuringProbe = f.dispatch.responseBytes;
        return Promise.resolve({ available: true, scopes: ["mcp:read"] });
      }
      reply?.complete(300_000);
      return Promise.resolve(capabilities);
    },
  );
  const response = await f.dispatch.serve(f.a, signal, async () => {
    const reply = await f.call(f.a, "get_renderer_capabilities");
    expect(reply).toBe(capabilities);
    const scopes = (body: object) => f.dispatch.toolScopes(f.a, signal, body);
    await scopes({});
    await f.dispatch.toolScopes(f.b, signal, capabilities);
    expect(f.agent).toHaveBeenCalledOnce();
    expect(await scopes(capabilities)).toEqual(["mcp:read"]);
    expect(bytesDuringProbe).toBe(500_000);
    await scopes(capabilities);
    expect(f.agent).toHaveBeenCalledTimes(2);
    expect(f.dispatch.responseBytes).toBe(300_000);
    return Response.json(reply);
  });
  await expect(f.call()).rejects.toMatchObject({ code: "gateway_busy" });
  expect(f.dispatch.responseBytes).toBe(300_000);
  await response.text();
  expect(f.dispatch.responseBytes).toBe(0);
  await f.call();
  expect(f.agent).toHaveBeenCalledTimes(3);
});

it("returns a bulky running Job immediately and holds its slot until delivery", async () => {
  const f = fixture(
    { GATEWAY_QUEUE_WAIT_MS: "0", GATEWAY_MAX_OPERATIONS_PER_PROFILE: "1" },
    ({ reply }) => {
      reply?.complete(200000);
      return Promise.resolve({
        result: {
          structuredContent: {
            success: true,
            result: { job: { status: "running", detail: "a".repeat(163840) } },
          },
        },
      });
    },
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
  expect(vi.getTimerCount()).toBe(1);
  await expect(f.call(f.a, "get_render_preview")).rejects.toMatchObject({
    code: "gateway_busy",
  });
  expect(f.dispatch.responseBytes).toBe(200000);
  await response.text();
  expect(vi.getTimerCount()).toBe(0);
  expect(f.dispatch.responseBytes).toBe(0);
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

it("bounds unfinished uploads and caches multiple small receipts by actual size", async () => {
  const capacity = dispatchLimits(
    { GATEWAY_MAX_TRANSFERS: "1", GATEWAY_UPLOAD_CACHE_BYTES: "8192" },
    8192,
    60000,
    1024,
  );
  const f = fixture(
    { GATEWAY_ORDINARY_RESPONSE_BYTES: "8" },
    ({ operation }) => {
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
    },
  );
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
  const call = (state?: string, text?: string) =>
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
      () => ({
        content: text === undefined ? [] : [{ type: "text" as const, text }],
      }),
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
  expect(await call(next)).toEqual({ content: [] });
  const calls = f.agent.mock.calls.length;
  expect(await call(next)).toEqual({ content: [] });
  expect(await call(first)).toEqual({ content: [] });
  expect(f.agent).toHaveBeenCalledTimes(calls);
  const retry = await f.dispatch.serve(f.a, signal, async () =>
    Response.json(await call(first)),
  );
  expect(f.dispatch.responseBytes).toBe(
    Buffer.byteLength(JSON.stringify({ content: [] })),
  );
  expect(await retry.json()).toEqual({ content: [] });
  expect(f.dispatch.responseBytes).toBe(0);
  const third = await reserve();
  const overhead = Buffer.byteLength(
    JSON.stringify({ content: [{ type: "text", text: "" }] }),
  );
  const fill = "x".repeat(
    capacity.cacheBytes -
      2 * Buffer.byteLength(JSON.stringify({ content: [] })) -
      overhead,
  );
  expect(await call(third, fill)).toEqual({
    content: [{ type: "text", text: fill }],
  });
  const fourth = await reserve();
  const before = f.agent.mock.calls.length;
  await expect(call(fourth)).rejects.toMatchObject({ code: "gateway_busy" });
  expect(await call(first)).toEqual({ content: [] });
  expect(f.agent).toHaveBeenCalledTimes(before);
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

it.each([
  ["0", 1],
  ["250", 3],
])(
  "waits %s ms for a busy Renderer before refusing a new transfer",
  async (waitMs, attempts) => {
    const { dispatch } = fixture({ GATEWAY_QUEUE_WAIT_MS: waitMs });
    const attempt = vi
      .fn()
      .mockRejectedValue(new DispatchFailure("gateway_busy"));
    const refused = expect(
      dispatch.whenAvailable(signal, attempt),
    ).rejects.toMatchObject({ code: "gateway_busy" });
    await vi.advanceTimersByTimeAsync(Number(waitMs));
    await refused;
    expect(attempt).toHaveBeenCalledTimes(attempts);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("sends an operation again only when it was refused before it started", async () => {
  const { dispatch } = fixture();
  const attempt = vi
    .fn()
    .mockRejectedValueOnce(new DispatchFailure("gateway_busy"))
    .mockRejectedValueOnce(new DispatchFailure("outcome_unknown"));
  const failed = expect(
    dispatch.whenAvailable(signal, attempt, Infinity),
  ).rejects.toMatchObject({ code: "outcome_unknown" });
  await vi.advanceTimersByTimeAsync(100);
  await failed;
  expect(attempt).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});
