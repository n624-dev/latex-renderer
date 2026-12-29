import type { RequestOptions } from "node:https";
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  rendererRelayAcceptBeforeHeader,
  rendererRelayAcceptBudgetHeader,
  rendererRelayMaintenanceHeader,
  rendererRelayOperationPath,
} from "../packages/contracts/src/renderer-relay.js";
import {
  HttpsAcceptanceExpired,
  HttpsResponseError,
  requestHttpsJson,
} from "../apps/public-mcp-gateway/src/https-json.js";
import { withGatewayRequestId } from "../apps/public-mcp-gateway/src/request-context.js";

type Reply = {
  statusCode: number;
  headers: Record<string, string>;
  destroy: () => void;
};

const upstream = vi.hoisted(() => ({
  pin: vi.fn<() => Promise<RequestOptions>>(),
  request:
    vi.fn<
      (options: RequestOptions, reply: (value: Reply) => void) => EventEmitter
    >(),
}));
vi.mock("@latex-renderer/shared/public-https", () => ({
  pinPublicHttps: upstream.pin,
}));
vi.mock("node:https", () => ({ request: upstream.request }));

const origin = "https://renderer.example.com";
const deadline = 100_000;

beforeEach(() => {
  upstream.pin.mockReset();
  upstream.request.mockReset();
});

describe("HTTPS acceptance header exchange", () => {
  it.each([
    [200, "active", true],
    [200, "normal", false],
    [200, "unknown", undefined],
    [503, "active", undefined],
  ])(
    "observes only recognized maintenance signals on JSON replies (%s, %s)",
    async (status, marker, active) => {
      upstream.pin.mockResolvedValue({ hostname: "93.184.215.14" });
      upstream.request.mockImplementation((_, reply) => {
        const response = Object.assign(new EventEmitter(), {
          statusCode: status,
          headers: {
            "content-type": "application/json",
            [rendererRelayMaintenanceHeader.toLowerCase()]: marker,
          },
          destroy: vi.fn(),
        });
        reply(response);
        return Object.assign(new EventEmitter(), {
          end: () => {
            response.emit("data", Buffer.from("{}"));
            response.emit("end");
          },
        });
      });
      const onMaintenance = vi.fn();
      const result = requestHttpsJson({
        url: new URL(rendererRelayOperationPath, origin),
        trustedOrigin: origin,
        signal: new AbortController().signal,
        maxResponseBytes: 1024,
        onMaintenance,
      });
      if (status === 200) await expect(result).resolves.toEqual({});
      else await expect(result).rejects.toMatchObject({ status });
      if (active === undefined) expect(onMaintenance).not.toHaveBeenCalled();
      else expect(onMaintenance).toHaveBeenCalledExactlyOnceWith(active);
    },
  );

  it.each([true, false])(
    "classifies an upstream 412 as confirmed expiry only when it echoes the deadline (%s)",
    async (matches) => {
      let budget = 60_000;
      upstream.pin.mockImplementation(() => {
        budget -= 2_000;
        return Promise.resolve({ hostname: "93.184.215.14" });
      });
      upstream.request.mockImplementation((_, reply) => {
        reply({
          statusCode: 412,
          headers: {
            [rendererRelayAcceptBeforeHeader.toLowerCase()]: String(
              matches ? deadline : deadline - 1,
            ),
          },
          destroy: vi.fn(),
        });
        return Object.assign(new EventEmitter(), { end: vi.fn() });
      });
      const result = requestHttpsJson({
        url: new URL(rendererRelayOperationPath, origin),
        trustedOrigin: origin,
        signal: new AbortController().signal,
        maxResponseBytes: 1024,
        acceptance: { before: deadline, remainingMs: () => budget },
      });
      if (matches)
        await expect(result).rejects.toBeInstanceOf(HttpsAcceptanceExpired);
      else await expect(result).rejects.toMatchObject({ status: 412 });
      expect(upstream.request.mock.calls[0]?.[0].headers).toMatchObject({
        [rendererRelayAcceptBeforeHeader]: String(deadline),
        [rendererRelayAcceptBudgetHeader]: "58000",
      });
    },
  );

  it("does not open an HTTPS request if the budget runs out during DNS lookup", async () => {
    let budget = 100;
    upstream.pin.mockImplementation(() => {
      budget = 0;
      return Promise.resolve({ hostname: "93.184.215.14" });
    });
    await expect(
      requestHttpsJson({
        url: new URL(rendererRelayOperationPath, origin),
        trustedOrigin: origin,
        signal: new AbortController().signal,
        maxResponseBytes: 1024,
        acceptance: { before: deadline, remainingMs: () => budget },
      }),
    ).rejects.toBeInstanceOf(HttpsAcceptanceExpired);
    expect(upstream.request).not.toHaveBeenCalled();
  });
});

describe("HTTPS request ID forwarding", () => {
  function reply() {
    upstream.pin.mockResolvedValue({ hostname: "93.184.215.14" });
    upstream.request.mockImplementation((_, respond) => {
      const response = Object.assign(new EventEmitter(), {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        destroy: vi.fn(),
      });
      respond(response);
      return Object.assign(new EventEmitter(), {
        end: () => {
          response.emit("data", Buffer.from("{}"));
          response.emit("end");
        },
      });
    });
  }
  const call = (bearer?: string) =>
    requestHttpsJson({
      url: new URL(rendererRelayOperationPath, origin),
      trustedOrigin: origin,
      signal: new AbortController().signal,
      maxResponseBytes: 1024,
      ...(bearer === undefined ? {} : { bearer }),
    });

  it("sends the gateway request ID only on authenticated Renderer calls", async () => {
    reply();
    const id = "6f1c2b9a-8e4d-4f30-92ab-45cd00112233";
    await withGatewayRequestId(id, async () => {
      await call("renderer-access");
      await call();
    });
    await call("renderer-access");
    const sent = upstream.request.mock.calls.map(
      ([options]) => options.headers,
    );
    expect(sent[0]).toMatchObject({ "X-Request-Id": id });
    expect(sent[1]).not.toHaveProperty("X-Request-Id");
    expect(sent[2]).not.toHaveProperty("X-Request-Id");
  });
});

describe("HTTPS token errors", () => {
  it.each([
    { status: 400, code: "invalid_grant", expected: "invalid_grant" },
    { status: 401, code: "invalid_client", expected: "invalid_client" },
    { status: 400, code: "invalid_request" },
    { status: 401, code: "invalid_grant", disabled: true },
    { status: 403, code: "invalid_grant" },
    { status: 401, code: "invalid_grant", contentType: "text/html" },
    { status: 401, code: "invalid_grant", contentEncoding: "gzip" },
    { status: 400, code: "invalid_grant", oversized: true },
    { status: 400, code: "invalid_grant", malformed: true },
  ])(
    "extracts only a recognized, bounded token error from HTTP $status ($code)",
    async ({
      status,
      code,
      expected,
      disabled,
      contentType,
      contentEncoding,
      oversized,
      malformed,
    }) => {
      const secret = "private-upstream-detail";
      upstream.pin.mockResolvedValue({ hostname: "93.184.215.14" });
      upstream.request.mockImplementation((_, reply) => {
        const response = Object.assign(new EventEmitter(), {
          statusCode: status,
          headers: {
            "content-type": contentType ?? "application/json",
            ...(contentEncoding === undefined
              ? {}
              : { "content-encoding": contentEncoding }),
          },
          destroy: vi.fn(),
        });
        reply(response);
        return Object.assign(new EventEmitter(), {
          end: () => {
            response.emit(
              "data",
              Buffer.from(
                malformed
                  ? secret
                  : JSON.stringify({
                      error: code,
                      error_description: oversized
                        ? secret.repeat(100)
                        : secret,
                    }),
              ),
            );
            response.emit("end");
          },
        });
      });
      const error = await requestHttpsJson({
        url: new URL("/oauth/token", origin),
        trustedOrigin: origin,
        signal: new AbortController().signal,
        maxResponseBytes: 128,
        readOAuthError: !disabled,
      }).catch((error: unknown) => error);
      expect(error).toBeInstanceOf(HttpsResponseError);
      expect(error).toMatchObject({ status, oauthError: expected });
      expect(String(error)).not.toContain(secret);
      expect(JSON.stringify(error)).not.toContain(secret);
    },
  );
});

it.each(["boundary", "declared", "chunked"])(
  "checks ordinary HTTPS bytes before buffering (%s)",
  async (scenario) => {
    upstream.pin.mockResolvedValue({ hostname: "93.184.215.14" });
    const destroy = vi.fn();
    const cap = 163840;
    upstream.request.mockImplementation((_, reply) => {
      const response = Object.assign(new EventEmitter(), {
        statusCode: 200,
        headers: {
          "content-type": "application/json",
          ...(scenario === "declared" && { "content-length": String(cap + 1) }),
        },
        destroy,
      });
      reply(response);
      if (scenario === "declared") expect(destroy).toHaveBeenCalledOnce();
      return Object.assign(new EventEmitter(), {
        end: () => {
          if (scenario === "declared") return;
          response.emit("data", Buffer.from('"é"'.padEnd(cap - 1)));
          expect(destroy).not.toHaveBeenCalled();
          if (scenario === "chunked") response.emit("data", Buffer.from(" "));
          else response.emit("end");
        },
      });
    });
    const reply = requestHttpsJson({
      url: new URL(rendererRelayOperationPath, origin),
      trustedOrigin: origin,
      signal: new AbortController().signal,
      maxResponseBytes: cap,
    });
    if (scenario === "boundary") await expect(reply).resolves.toBe("é");
    else {
      await expect(reply).rejects.toThrow();
      expect(destroy).toHaveBeenCalledOnce();
    }
  },
);
