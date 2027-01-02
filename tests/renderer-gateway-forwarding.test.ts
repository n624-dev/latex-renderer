import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { rmSync } from "node:fs";
import {
  Agent,
  type ClientRequest,
  type IncomingMessage,
  request,
} from "node:http";
import { buffer, text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import {
  gatewayForwardingHeader,
  standaloneGatewayHeader,
} from "@latex-renderer/shared";
import { maxFontUploadBytes } from "../packages/contracts/src/font-upload.js";
import { expect, it, onTestFinished, vi } from "vitest";
import yazl from "yazl";
import { normalDatabase } from "./helpers/normal-database.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { createRendererHttpServer } from "../apps/renderer-api/src/http-server.js";
import { createAppApiFixture, mutation } from "./helpers/app-api.js";

const checkPath = "/api/v1/environment/packages/check";

async function listen(server: ReturnType<typeof createRendererHttpServer>) {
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
  return `http://127.0.0.1:${address.port}`;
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

it("accepts a paced ZIP upload past the previous request deadline", async () => {
  const { app, database, tickets, root } = createAppApiFixture();
  onTestFinished(() => {
    database.close();
    rmSync(root, { recursive: true });
  });
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from("Paced upload\n"), "main.tex");
  zip.end();
  const archive = await buffer(zip.outputStream);
  const sha256 = createHash("sha256").update(archive).digest("hex");
  const reservation = await app.request("/app/api/v1/source-tickets", {
    method: "POST",
    headers: { ...mutation("user"), "Idempotency-Key": "paced-zip-upload" },
    body: JSON.stringify({ size: archive.byteLength, sha256 }),
  });
  expect(reservation.status).toBe(201);
  const { sourceId, uploadTicket } = (await reservation.json()) as {
    sourceId: string;
    uploadTicket: string;
  };
  const renderer = createRendererApp(
    {
      database,
      tickets,
      storageRoot: root,
      minFreeStorageBytes: 1,
      maxUploadBytes: 1024 * 1024,
      maxExtractedBytes: 1024 * 1024,
      artifactRetentionHours: 24,
    },
    true,
  );
  const server = createRendererHttpServer(renderer.fetch);
  // Scale the configured budget from 300 s to 4 s (previously 1.6 s).
  // Leave time for Node's one-second timeout check before the final chunk.
  server.headersTimeout = 200;
  server.requestTimeout /= 75;
  const origin = await listen(server);
  const client = request(`${origin}/api/v1/sources/${sourceId}/content`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${uploadTicket}`,
      "Content-Type": "application/zip",
      "Content-Length": String(archive.byteLength),
    },
    signal: AbortSignal.timeout(10_000),
  });
  const responsePending = readResponse(client);
  const chunkSize = Math.ceil(archive.byteLength / 4);
  let offset = chunkSize;
  client.write(archive.subarray(0, offset));
  const pace = setInterval(() => {
    const chunk = archive.subarray(offset, offset + chunkSize);
    offset += chunk.byteLength;
    if (offset < archive.byteLength) client.write(chunk);
    else {
      clearInterval(pace);
      client.end(chunk);
    }
  }, 900);
  try {
    const response = await responsePending;
    expect(response.statusCode).toBe(204);
    await text(response);
    expect(database.sources.get(sourceId)).toMatchObject({
      status: "ready",
      sha256,
    });
  } finally {
    clearInterval(pace);
    client.destroy();
  }
});

it("returns 408 and closes the connection while a forwarded body is still trickling in", async () => {
  const forward = gatewayFetch();
  const app = createRendererApp({ database: normalDatabase() } as never, true);
  const origin = await listen(createRendererHttpServer(app.fetch));
  const guard = AbortSignal.timeout(10_000);
  const client = request(origin + checkPath, {
    method: "POST",
    headers: {
      "Accept-Language": "ja",
      "Content-Length": "1024",
      Connection: "keep-alive",
    },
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
      error: {
        code: "REQUEST_TIMEOUT",
        requestId: response.headers["x-request-id"],
        message: "リクエスト本文の読み取りがタイムアウトしました",
      },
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
  const app = createRendererApp({ database: normalDatabase() } as never, true);
  const handle = vi.fn(app.fetch);
  const origin = await listen(createRendererHttpServer(handle));
  const client = request(origin + checkPath, {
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
  const app = createRendererApp({ database: normalDatabase() } as never, true);
  const origin = await listen(createRendererHttpServer(app.fetch));
  const body = JSON.stringify({ packages: ["amsmath"] });
  const client = request(origin + checkPath, {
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
  expect(upstream.headers.get("X-Request-Id")).toBe(
    response.headers["x-request-id"],
  );
  expect(upstream.headers.get("Content-Length")).toBe(
    String(Buffer.byteLength(body)),
  );
  expect(await upstream.text()).toBe(body);
});

it.each(["/api/v1/fonts", "/api/v1/fonts/import"])(
  "streams %s through both HTTP connections and preserves the Gateway rejection",
  async (path) => {
    const size = path.endsWith("/import") ? maxFontUploadBytes : 128 * 1024;
    const hash = createHash("sha256");
    let received = 0;
    const upstream = await listen(
      createRendererHttpServer(async (req) => {
        assert(req.body);
        const reader = req.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          hash.update(value);
          received += value.length;
        }
        return Response.json(
          { error: { code: "UNAUTHORIZED" } },
          {
            status: 401,
            headers: { [standaloneGatewayHeader]: "direct" },
          },
        );
      }),
    );
    const nativeFetch = globalThis.fetch;
    const forward = gatewayFetch().mockImplementation((input, init) => {
      assert(input instanceof Request);
      return nativeFetch(new Request(upstream + path, input), init);
    });
    const app = createRendererApp(
      { database: normalDatabase() } as never,
      true,
    );
    const origin = await listen(createRendererHttpServer(app.fetch));
    const client = request(origin + path, {
      method: "POST",
      headers: {
        "Content-Length": String(size),
        "Content-Type": "application/octet-stream",
        Authorization: "Bearer fixture",
        Cookie: "private=session",
        "X-Latex-Renderer-Client-IP": "192.0.2.8",
      },
      signal: AbortSignal.timeout(15_000),
    });
    onTestFinished(() => {
      client.destroy();
    });
    const pending = readResponse(client);
    const first = Buffer.from([0, 255, 10]);
    client.write(first);
    // Receiving the first bytes before client.end rules out full buffering.
    await expect.poll(() => received, { timeout: 5000 }).toBe(first.length);
    const rest = Buffer.alloc(size - first.length, 128);
    client.end(rest);
    const response = await pending;
    expect(response.statusCode).toBe(401);
    expect(JSON.parse(await text(response))).toEqual({
      error: { code: "UNAUTHORIZED" },
    });
    expect(response.headers[gatewayForwardingHeader.toLowerCase()]).toBe("1");
    expect(
      response.headers[standaloneGatewayHeader.toLowerCase()],
    ).toBeUndefined();
    expect(received).toBe(size);
    expect(hash.digest("hex")).toBe(
      createHash("sha256").update(first).update(rest).digest("hex"),
    );
    expect(forward).toHaveBeenCalledOnce();
    const sent = forward.mock.lastCall?.[0];
    assert(sent instanceof Request);
    expect(sent.headers.get("Content-Length")).toBe(String(size));
    expect(sent.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(sent.headers.get("Authorization")).toBe("Bearer fixture");
    expect(sent.headers.get(gatewayForwardingHeader)).toBe("1");
    expect(sent.headers.has("Cookie")).toBe(false);
    expect(sent.headers.has("X-Latex-Renderer-Client-IP")).toBe(false);
  },
);

it.each(["/api/v1/fonts", "/api/v1/fonts/import"])(
  "checks declared lengths on bodyless %s probes before forwarding",
  async (path) => {
    const forward = gatewayFetch();
    const app = createRendererApp(
      { database: normalDatabase() } as never,
      true,
    );
    const probe = (length: string) =>
      app.request(path, {
        method: "POST",
        headers: { "Content-Length": length },
      });
    for (const length of ["0", "00"]) {
      forward.mockResolvedValueOnce(
        Response.json({ error: { code: "UNAUTHORIZED" } }, { status: 401 }),
      );
      const response = await probe(length);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: { code: "UNAUTHORIZED" },
      });
      const sent = forward.mock.lastCall?.[0];
      assert(sent instanceof Request);
      expect(new URL(sent.url).pathname).toBe(path);
      expect(sent.body).toBeNull();
    }
    expect(forward).toHaveBeenCalledTimes(2);
    forward.mockClear();
    for (const [length, status, code] of [
      ["0.0", 413, "REQUEST_TOO_LARGE"],
      ["00000000000", 413, "REQUEST_TOO_LARGE"],
      ["1", 400, "CONTENT_LENGTH_MISMATCH"],
      ["01", 400, "CONTENT_LENGTH_MISMATCH"],
    ] as const) {
      const response = await probe(length);
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ error: { code } });
    }
    expect(forward).not.toHaveBeenCalled();
  },
);

it("requires bounded font uploads and keeps the small JSON limit on other font operations", async () => {
  const forward = gatewayFetch();
  const app = createRendererApp({ database: normalDatabase() } as never, true);
  for (const [path, length, status, code] of [
    ["/api/v1/fonts", undefined, 411, "LENGTH_REQUIRED"],
    ["/api/v1/fonts/import", maxFontUploadBytes + 1, 413, "REQUEST_TOO_LARGE"],
    ["/api/v1/fonts/check", 65537, 413, "REQUEST_TOO_LARGE"],
    ["/api/v1/fonts/preparation", 65537, 413, "REQUEST_TOO_LARGE"],
  ] as const) {
    const response = await app.request(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        ...(length && { "Content-Length": String(length) }),
      },
      body: new Uint8Array(2),
    });
    expect(response.status).toBe(status);
    expect(response.headers.get(gatewayForwardingHeader)).toBe("1");
    expect(await response.json()).toMatchObject({
      error: { code, requestId: response.headers.get("X-Request-Id") },
    });
  }
  expect(forward).not.toHaveBeenCalled();
});

it("streams a font pack export and passes through Gateway backoff", async () => {
  const forward = gatewayFetch();
  const app = createRendererApp({ database: normalDatabase() } as never, true);
  const { readable, writable } = new TransformStream<Uint8Array>();
  const writer = writable.getWriter();
  forward.mockResolvedValueOnce(
    new Response(readable, {
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Accel-Buffering": "no",
      },
    }),
  );
  const post = () =>
    app.request("/api/v1/fonts/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  const response = await post();
  expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
  expect(response.headers.get("X-Accel-Buffering")).toBe("no");
  const bytes = Uint8Array.of(0, 255, 10);
  const result = response.arrayBuffer();
  await writer.write(bytes);
  await writer.close();
  expect(new Uint8Array(await result)).toEqual(bytes);
  forward.mockResolvedValueOnce(
    Response.json(
      { error: { code: "RATE_LIMITED" } },
      { status: 429, headers: { "Retry-After": "60" } },
    ),
  );
  const limited = await post();
  expect(limited.status).toBe(429);
  expect(limited.headers.get("Retry-After")).toBe("60");
  expect(await limited.json()).toEqual({ error: { code: "RATE_LIMITED" } });
});

it("streams a forwarded response past the request deadline and reuses the connection", async () => {
  const { readable, writable } = new TransformStream<Uint8Array>();
  const writer = writable.getWriter();
  const forward = gatewayFetch();
  forward.mockResolvedValueOnce(new Response(readable));
  const app = createRendererApp({ database: normalDatabase() } as never, true);
  const server = createRendererHttpServer(app.fetch);
  server.headersTimeout = 200;
  server.requestTimeout = 300;
  const origin = await listen(server);
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  onTestFinished(() => agent.destroy());
  const signal = AbortSignal.timeout(10_000);
  const client = request(
    `${origin}/api/v1/sources/downloads/source_${"a".repeat(32)}/archive`,
    { agent, signal },
  );
  const responsePending = readResponse(client);
  client.end();
  const [response] = await Promise.all([
    responsePending,
    writer.write(Buffer.from("first chunk")),
  ]);
  expect(response.statusCode).toBe(200);
  expect(response.headers[gatewayForwardingHeader.toLowerCase()]).toBe("1");
  const socket = response.socket;
  const chunks = response[Symbol.asyncIterator]();
  expect(await chunks.next()).toMatchObject({
    value: Buffer.from("first chunk"),
    done: false,
  });
  // Keep the download open through a Node connection check past the deadline.
  await delay(1_400);
  await writer.write(Buffer.from("last chunk"));
  await writer.close();
  expect(await chunks.next()).toMatchObject({
    value: Buffer.from("last chunk"),
    done: false,
  });
  expect((await chunks.next()).done).toBe(true);

  const next = request(`${origin}/health`, { agent, signal });
  const healthPending = readResponse(next);
  next.end();
  const health = await healthPending;
  expect(next.reusedSocket).toBe(true);
  expect(health.socket).toBe(socket);
  expect(health.statusCode).toBe(200);
  expect(JSON.parse(await text(health))).toEqual({ status: "ok" });
  expect(forward).toHaveBeenCalledOnce();
});
