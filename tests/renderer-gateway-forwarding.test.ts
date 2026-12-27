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
import { gatewayForwardingHeader } from "@latex-renderer/shared";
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
