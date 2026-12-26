import { defined } from "./helpers/assert-defined.js";
import { describe, expect, it } from "vitest";
import { proxyGatewayJson } from "../packages/gateway-core/src/index.js";

const token = `lrk_${"a".repeat(32)}_${"A".repeat(43)}`;
describe("public Gateway Bearer scheme", () => {
  it.each(["Bearer ", "bearer ", "BEARER ", "bEaReR    "])(
    "preserves a valid token with scheme %j",
    async (scheme) => {
      const forwarded: string[] = [];
      const response = await proxyGatewayJson({
        request: new Request("https://gateway.example/api/v1/projects", {
          headers: { Authorization: scheme + token },
        }),
        upstreamPath: "/internal/v1/projects",
        requestId: "fixture",
        bodyRequired: false,
        fetchUpstream: (_url, init) => {
          forwarded.push(
            defined(new Headers(init.headers).get("Authorization")),
          );
          return Promise.resolve(Response.json({ items: [] }));
        },
      });
      expect(response.status).toBe(200);
      expect(forwarded).toEqual([scheme + token]);
    },
  );
  it.each([
    `Bearer\t${token}`,
    `Basic ${token}`,
    `Bearer ${token},other`,
    `Bearer ${token.toUpperCase()}`,
    `Bearer ${token.slice(0, -1)}`,
  ])(
    "rejects malformed authorization %j before upstream",
    async (authorization) => {
      let called = false;
      const response = await proxyGatewayJson({
        request: new Request("https://gateway.example/api/v1/projects", {
          headers: { Authorization: authorization },
        }),
        upstreamPath: "/internal/v1/projects",
        requestId: "fixture",
        bodyRequired: false,
        fetchUpstream: () => {
          called = true;
          return Promise.resolve(Response.json({}));
        },
      });
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        error: { requestId: "fixture" },
      });
      expect(called).toBe(false);
    },
  );
});

it.each([
  '{ "error": { "code": "X", "message": "Failed", "requestId": "original" } }',
  '{ "error": "invalid_request" }',
  "unavailable",
])("preserves other upstream error bodies byte for byte (%s)", async (body) => {
  const response = await proxyGatewayJson({
    request: new Request("https://gateway.example/api/v1/projects", {
      headers: { Authorization: `Bearer ${token}` },
    }),
    upstreamPath: "/internal/v1/projects",
    requestId: "fixture",
    bodyRequired: false,
    fetchUpstream: () =>
      Promise.resolve(
        new Response(body, {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
      ),
  });
  expect(await response.text()).toBe(body);
});
