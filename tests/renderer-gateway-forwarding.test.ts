import assert from "node:assert/strict";
import { once } from "node:events";
import { type ClientRequest, type IncomingMessage, request } from "node:http";
import { text } from "node:stream/consumers";
import { gatewayForwardingHeader } from "@latex-renderer/shared";
import { expect, it, onTestFinished, vi } from "vitest";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { createRendererHttpServer } from "../apps/renderer-api/src/http-server.js";

const checkPath = "/api/v1/environment/packages/check";

async function listen(fetch: Parameters<typeof createRendererHttpServer>[0]) {
  const server = createRendererHttpServer(fetch);
  onTestFinished(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}${checkPath}`;
}

function gatewayFetch() {
  const forward = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal("fetch", forward);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return forward;
}

function readResponse(client: ClientRequest): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    client.once("response", resolve);
    client.once("error", reject);
  });
}

it("configures Renderer HTTP deadlines while allowing time for ZIP uploads", () => {
  const server = createRendererHttpServer(() => new Response());
  expect(server).toMatchObject({
    headersTimeout: 10_000,
    requestTimeout: 120_000,
  });
});

it("returns 408 and closes the connection while a forwarded body is still trickling in", async () => {
  const forward = gatewayFetch();
  const app = createRendererApp({} as never, true);
  const url = await listen(app.fetch);
  const guard = AbortSignal.timeout(10_000);
  const client = request(url, {
    method: "POST",
    headers: { "Content-Length": "1024", Connection: "keep-alive" },
    signal: guard,
  });
  const responsePending = readResponse(client);
  const closed = new Promise<void>((resolve) => {
    client.once("socket", (socket) => socket.once("close", () => resolve()));
  });
  client.write("{");
  const trickle = setInterval(() => {
    client.write(" ");
  }, 200);
  try {
    const response = await responsePending;
    expect(response.statusCode).toBe(408);
    expect(response.headers.connection).toBe("close");
    expect(response.headers[gatewayForwardingHeader.toLowerCase()]).toBe("1");
    expect(JSON.parse(await text(response))).toMatchObject({
      error: { code: "REQUEST_TIMEOUT" },
    });
    await closed;
    expect(guard.aborted).toBe(false);
    expect(forward).not.toHaveBeenCalled();
  } finally {
    clearInterval(trickle);
    client.destroy();
  }
});

it("quietly cancels a forwarded body read when the client disconnects", async () => {
  const forward = gatewayFetch();
  const logError = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => {
    logError.mockRestore();
  });
  const app = createRendererApp({} as never, true);
  const handle = vi.fn(app.fetch);
  const url = await listen(handle);
  const client = request(url, {
    method: "POST",
    headers: { "Content-Length": "1024" },
  });
  client.on("error", () => {});
  client.write("{");
  await expect.poll(() => handle.mock.calls.length).toBe(1);
  client.destroy();
  const result = handle.mock.results[0];
  assert(result?.type === "return");
  expect((await result.value).status).toBe(499);
  expect(forward).not.toHaveBeenCalled();
  expect(logError).not.toHaveBeenCalled();
});

it("forwards a complete small body with its original bytes", async () => {
  const forward = gatewayFetch();
  const app = createRendererApp({} as never, true);
  const url = await listen(app.fetch);
  const body = JSON.stringify({ packages: ["amsmath"] });
  const client = request(url, {
    method: "POST",
    headers: {
      "Content-Length": String(Buffer.byteLength(body)),
      "Content-Type": "application/json",
    },
  });
  const responsePending = readResponse(client);
  client.end(body);
  const response = await responsePending;
  expect(response.statusCode).toBe(200);
  expect(await text(response)).toBe('{"ok":true}');
  expect(forward).toHaveBeenCalledOnce();
  const upstream = forward.mock.lastCall?.[0];
  assert(upstream instanceof Request);
  expect(upstream.headers.get("Content-Length")).toBe(
    String(Buffer.byteLength(body)),
  );
  expect(await upstream.text()).toBe(body);
});
