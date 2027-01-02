import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  rendererRelayRequestSchema,
  type RendererRelayRequest,
} from "../packages/contracts/src/renderer-relay.js";
import {
  agentFontAvailability,
  fontRelayHeader,
  openFontRelay,
  readFontRelayRequest,
  type FontRelayBinding,
} from "../apps/public-mcp-gateway/src/font-relay-correlation.js";

const request: RendererRelayRequest = {
  version: 1,
  instanceId: `instance_${"a".repeat(32)}`,
  grant: "local-grant",
  scopes: ["mcp:read", "mcp:fonts:prepare"],
  operation: {
    method: "tools/call",
    name: "prepare_personal_fonts",
    arguments: {},
  },
};
const available = { available: true, fontRpc: 1 };
const headers = new Headers({ [fontRelayHeader]: "1" });
const generation = "a".repeat(32);

it("keeps the strict legacy request and limits the RPC ID and deadline to personal preparation", () => {
  const fontRpcId = randomUUID();
  const extended = { ...request, fontRpcId };
  expect(rendererRelayRequestSchema.safeParse(extended).success).toBe(false);
  expect(readFontRelayRequest(request)).toStrictEqual({
    request,
    fontRpcId: undefined,
  });
  expect(readFontRelayRequest(extended)).toStrictEqual({ request, fontRpcId });
  for (const value of [
    undefined,
    null,
    1,
    [],
    {},
    "",
    "not-an-id",
    fontRpcId + " ",
    "00000000-0000-0000-0000-000000000000",
  ])
    expect(() =>
      readFontRelayRequest({ ...request, fontRpcId: value }),
    ).toThrow();
  const fontDeadline = Date.now() + 30000;
  expect(readFontRelayRequest({ ...extended, fontDeadline })).toStrictEqual({
    request,
    fontRpcId,
    fontDeadline,
  });
  for (const bad of [
    { ...request, fontDeadline },
    ...[0, -1, 1.5, "1", null, Number.MAX_SAFE_INTEGER + 1].map(
      (fontDeadline) => ({ ...extended, fontDeadline }),
    ),
    { ...extended, extra: true },
    { ...extended, scopes: [] },
    { ...extended, operation: { ...request.operation, extra: true } },
    {
      ...extended,
      operation: { method: "resources/read", uri: "renderer://fonts" },
    },
    ...[
      "search_fonts",
      "check_renderer_availability",
      "prepare_shared_fonts",
    ].map((name) => ({
      ...extended,
      operation: { ...request.operation, name },
    })),
  ])
    expect(() => readFontRelayRequest(bad)).toThrow();
});

it("requires the dedicated header and explicit Renderer support at the updated Agent", () => {
  for (const value of ["", "true", "2", "1, 1"])
    expect(
      agentFontAvailability(
        available,
        new Headers({ [fontRelayHeader]: value }),
        generation,
      ),
    ).toBeUndefined();
  expect(agentFontAvailability(available, headers, "")).toBeUndefined();
  for (const body of [
    { available: true },
    { ...available, available: false },
    { ...available, agentFontRpc: generation },
  ])
    expect(agentFontAvailability(body, headers, generation)).toBeUndefined();
});

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing offline attempt");
  return value;
}

function reply(id: string) {
  return {
    jsonrpc: "2.0",
    id,
    result: { isError: false },
    fontRegistration: { state: "started" },
  };
}

describe.each(["agent", "https"] as const)("offline %s correlation", (kind) => {
  const source: FontRelayBinding = {
    kind,
    id: "consent",
    instanceId: request.instanceId,
    profileId: "profile",
    transportId: "route",
    localGrantId: request.grant,
    connectionId: generation,
    operationId: "registration",
  };
  function fixture() {
    const controller = new AbortController();
    const state: { active: FontRelayBinding | undefined; now: number } = {
      active: { ...source },
      now: 100,
    };
    const probe = vi.fn(() =>
      Promise.resolve({
        source,
        reply:
          kind === "https"
            ? available
            : agentFontAvailability(available, headers, generation),
      }),
    );
    const options = {
      request,
      current: () => state.active,
      clock: () => state.now,
      probe,
      signal: controller.signal,
      issuedAt: 100,
      expiresAt: 60_100,
    };
    return { controller, state, options };
  }

  it("does not infer support, accept ambiguous probes or apply the extension to ordinary calls", async () => {
    const { options } = fixture();
    for (const body of [
      null,
      {
        available: true,
        version: 1,
        scopes: request.scopes,
        prepareFonts: true,
      },
      { available: true, agentFontRpc: 1 },
      { ...available, fontRpc: true },
      { ...available, available: false },
      { ...available, relayStatus: 401 },
      { ...available, agentFontRpc: 1 },
      { ...available, agentFontRpc: "b".repeat(32) },
      kind === "agent" ? available : { ...available, agentFontRpc: generation },
    ]) {
      expect(
        await openFontRelay({
          ...options,
          probe: () => Promise.resolve({ source, reply: body }),
        }),
      ).toBeUndefined();
    }
    for (const operation of [
      {
        method: "tools/call",
        name: "search_fonts",
        arguments: { fontRpcId: randomUUID() },
      },
      { method: "resources/read", uri: "renderer://fonts" },
    ] as const) {
      const ordinary = { ...request, operation };
      expect(
        await openFontRelay({ ...options, request: ordinary }),
      ).toBeUndefined();
      expect(readFontRelayRequest(ordinary).request).toEqual(ordinary);
    }
    expect(options.probe).not.toHaveBeenCalled();
  });

  it("does not send a retry at an earlier existing deadline", async () => {
    const { options, state } = fixture();
    const relay = required(await openFontRelay({ ...options, expiresAt: 120 }));
    required(relay.send()).end();
    state.now = 120;
    expect(relay.send()).toBeUndefined();
  });

  it("binds the authenticated probe itself to the live connection", async () => {
    const { options, state } = fixture();
    const other = { ...source, connectionId: "replacement" };
    expect(
      await openFontRelay({
        ...options,
        probe: async () => ({ ...(await options.probe()), source: other }),
      }),
    ).toBeUndefined();
    const opening = openFontRelay(options);
    state.active = other;
    expect(await opening).toBeUndefined();
    state.active = { ...source, connectionId: "" };
    expect(await openFontRelay(options)).toBeUndefined();
  });

  it("accepts only the matching in-flight success once, preserving the full reply for separate checks", async () => {
    const relay = required(await openFontRelay(fixture().options));
    const attempt = required(relay.send());
    expect(relay.send()).toBeUndefined();
    const parsed = readFontRelayRequest(
      JSON.parse(JSON.stringify(attempt.request)),
    );
    expect(parsed.request).toEqual(request);
    const id = required(parsed.fontRpcId);
    const response = reply(id);
    for (const field of Object.keys(source))
      expect(
        attempt.accept({ ...source, [field]: "other" }, response),
      ).toBeUndefined();
    for (const bad of [
      reply(randomUUID()),
      reply(source.operationId),
      { ...response, jsonrpc: "1.0" },
      { ...response, result: { isError: true } },
      { ...response, error: {} },
      { id, revoked: true },
    ])
      expect(attempt.accept(source, bad)).toBeUndefined();
    expect(attempt.accept(source, response)).toStrictEqual({
      operationId: source.operationId,
      originalRpcId: id,
      rpcId: id,
      reply: response,
    });
    expect(attempt.accept(source, response)).toBeUndefined();
  });

  it("never adopts a retry as the lost original or lets a stale callback settle a later attempt", async () => {
    const relay = required(await openFontRelay(fixture().options));
    const original = required(relay.send());
    const originalRpcId = original.request.fontRpcId;
    original.end();
    const retry = required(relay.send());
    const rpcId = retry.request.fontRpcId;
    expect(rpcId).not.toBe(originalRpcId);
    expect(retry.request).toEqual({ ...original.request, fontRpcId: rpcId });
    original.end();
    expect(original.accept(source, reply(originalRpcId))).toBeUndefined();
    expect(original.accept(source, reply(rpcId))).toBeUndefined();
    expect(retry.accept(source, reply(originalRpcId))).toBeUndefined();
    expect(retry.accept(source, reply(rpcId))).toMatchObject({
      operationId: source.operationId,
      originalRpcId,
      rpcId,
    });
  });

  it.each(["disconnect", "cancel", "reconnect", "expiry", "rollback"])(
    "permanently closes on %s",
    async (reason) => {
      const { options, controller, state } = fixture();
      const relay = required(await openFontRelay(options));
      state.now = 30_099;
      const attempt = required(relay.send());
      if (reason === "disconnect") state.active = undefined;
      if (reason === "cancel") controller.abort();
      if (reason === "reconnect")
        state.active = { ...source, connectionId: "next" };
      if (reason === "expiry") state.now = 30_100;
      if (reason === "rollback") state.now--;
      const response = reply(attempt.request.fontRpcId);
      expect(attempt.accept(source, response)).toBeUndefined();
      state.active = source;
      state.now = 30_099;
      expect(attempt.accept(source, response)).toBeUndefined();
      attempt.end();
      expect(relay.send()).toBeUndefined();
    },
  );
});
