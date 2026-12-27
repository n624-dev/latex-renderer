import type { LookupAddress } from "node:dns";
import { once } from "node:events";
import { createServer } from "node:https";
import { Socket } from "node:net";
import { text } from "node:stream/consumers";
import type { ConnectionOptions } from "node:tls";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { openAttachment } from "@latex-renderer/shared/attachment-download";
import { pinPublicHttps } from "@latex-renderer/shared/public-https";
import {
  ClientMetadataCache,
  ClientMetadataFetchBudget,
  ClientMetadataRejected,
  ClientMetadataUnavailable,
  clientMetadataLimits,
  createClientMetadataFetcher,
} from "../apps/public-mcp-gateway/src/client-metadata.js";
import {
  HttpsUnavailableError,
  requestHttpsJson,
} from "../apps/public-mcp-gateway/src/https-json.js";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";

const lookup = vi.hoisted(() => vi.fn<() => Promise<LookupAddress[]>>());
const dial = vi.hoisted(() =>
  vi.fn<(options: ConnectionOptions & { family: number }) => Socket>(),
);
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("node:tls", async (original) => ({
  ...(await original<typeof import("node:tls")>()),
  connect: dial,
}));

const url = new URL("https://client.example.com/metadata");
const v4 = { address: "104.18.32.47", family: 4 };
const v6 = { address: "2606:4700::1", family: 6 };
const read = createClientMetadataFetcher({ lookup });
const requests: string[] = [];
const tls = ingressTlsFixture({ subjectAltName: `DNS:${url.hostname}` });
const server = createServer(
  { cert: tls.certificate, key: tls.key },
  (req, res) => {
    requests.push(
      `${req.method ?? ""} ${req.headers.host ?? ""}${req.url ?? ""}`,
    );
    req.resume();
    if (req.url === "/reset") return req.socket.destroy();
    if (req.url === "/wait") return;
    res.writeHead(req.url === "/redirect" ? 302 : 200, {
      "Content-Type": "application/json",
      Location: "/metadata",
    });
    res.end('{"ok":true}');
  },
);

beforeAll(async () => {
  const { connect } =
    await vi.importActual<typeof import("node:tls")>("node:tls");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No fixture port");
  // Only substitute the transport address and trust root. Exercise real TLS,
  // hostname validation, HTTPS request buffering and response handling.
  dial.mockImplementation((options) => {
    const local = {
      ...options,
      host: "127.0.0.1",
      family: 4,
      port: address.port,
      ca: tls.certificate,
    };
    return connect(local);
  });
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  tls.cleanup();
});
beforeEach(() => {
  requests.length = 0;
  lookup.mockReset().mockResolvedValue([v4, v6]);
  dial.mockClear();
});

function fail(code: string, beforeError?: () => void) {
  dial.mockImplementationOnce(() => {
    const socket = new Socket();
    queueMicrotask(() => {
      beforeError?.();
      socket.destroy(Object.assign(new Error(code), { code }));
    });
    return socket;
  });
}

const limits = () => ({ maxBytes: 512, signal: AbortSignal.timeout(3000) });

it.each([
  [v4, v6],
  [v6, v4],
])(
  "uses one lookup and one fetch slot when %o is unreachable",
  async (first, other) => {
    lookup.mockResolvedValue([first, first, other, other]);
    fail("ENETUNREACH");
    const budget = new ClientMetadataFetchBudget(Date.now, {
      ...clientMetadataLimits,
      concurrentFetches: 1,
      fetchesPerMinute: 1,
    });
    const acquire = vi.spyOn(budget, "acquire");
    const cache = new ClientMetadataCache({
      budget,
      clock: Date.now,
      fetch: read,
      maxBytes: 512,
      maxEntries: 1,
    });
    await expect(cache.get(url.href, (json) => json)).resolves.toEqual({
      ok: true,
    });
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(dial.mock.calls.map(([options]) => options)).toMatchObject(
      [first, other].map(({ address, family }) => ({
        host: address,
        family,
        port: 443,
        servername: url.hostname,
        rejectUnauthorized: true,
      })),
    );
    expect(requests).toEqual(["GET client.example.com/metadata"]);
  },
);

it("stops after one unreachable address per family", async () => {
  lookup.mockResolvedValue([v4, v6, v4, v6]);
  fail("EHOSTUNREACH");
  fail("ETIMEDOUT");
  await expect(read(url, limits())).rejects.toBeInstanceOf(
    ClientMetadataUnavailable,
  );
  expect(dial).toHaveBeenCalledTimes(2);
  expect(lookup).toHaveBeenCalledTimes(1);
});

it("stops on a connection refusal", async () => {
  fail("ECONNREFUSED");
  await expect(read(url, limits())).rejects.toBeInstanceOf(
    ClientMetadataUnavailable,
  );
  expect(dial).toHaveBeenCalledTimes(1);
});

it("stops on a certificate for the wrong host", async () => {
  await expect(
    read(new URL("https://other.example.com/metadata"), limits()),
  ).rejects.toBeInstanceOf(ClientMetadataUnavailable);
  expect(dial).toHaveBeenCalledTimes(1);
  expect(requests).toEqual([]);
});

it("never offers a private second family as a fallback", async () => {
  lookup.mockResolvedValue([v4, { address: "fd00::1", family: 6 }]);
  const endpoint = await pinPublicHttps(url, url.origin, limits().signal);
  expect(endpoint).toMatchObject({ hostname: v4.address, agent: false });
  expect(endpoint?.createConnection).toBeUndefined();
});

it("checks the second address again immediately before connecting", async () => {
  const other = { ...v6 };
  lookup.mockResolvedValue([v4, other]);
  fail("ETIMEDOUT", () => {
    other.address = "fd00::1";
  });
  await expect(read(url, limits())).rejects.toBeInstanceOf(
    ClientMetadataUnavailable,
  );
  expect(dial).toHaveBeenCalledTimes(1);
});

it("does not try another family on a redirect", async () => {
  await expect(
    read(new URL("/redirect", url), limits()),
  ).rejects.toBeInstanceOf(ClientMetadataRejected);
  expect(dial).toHaveBeenCalledTimes(1);
  expect(requests).toEqual(["GET client.example.com/redirect"]);
});

it("downloads an attachment once after a reset before TLS", async () => {
  fail("ECONNRESET");
  const chunks = await openAttachment(
    url.href,
    new Set([url.origin]),
    512,
    "loose",
    limits().signal,
    "direct",
  );
  await expect(text(chunks)).resolves.toBe('{"ok":true}');
  expect(dial).toHaveBeenCalledTimes(2);
  expect(requests).toEqual(["GET client.example.com/metadata"]);
});

it("never repeats a relay POST when the server disconnects after receiving it", async () => {
  await expect(
    requestHttpsJson({
      url: new URL("/reset", url),
      trustedOrigin: url.origin,
      signal: limits().signal,
      maxResponseBytes: 512,
      body: { contentType: "application/json", text: "{}" },
    }),
  ).rejects.toBeInstanceOf(HttpsUnavailableError);
  expect(dial).toHaveBeenCalledTimes(1);
  expect(requests).toEqual(["POST client.example.com/reset"]);
});

it("reserves time after DNS for a second family without extending the deadline", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 3000);
    lookup.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve([v4, v6]), 1000)),
    );
    const silent = new Socket();
    dial.mockReturnValueOnce(silent);
    const received = once(server, "request");
    const result = read(new URL("/wait", url), {
      maxBytes: 512,
      signal: controller.signal,
      timeoutMs: 3000,
    });
    const failure = expect(result).rejects.toBeInstanceOf(
      ClientMetadataUnavailable,
    );
    await vi.advanceTimersByTimeAsync(1999);
    expect(dial).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await received;
    expect(silent.destroyed).toBe(true);
    expect(dial).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    await failure;
    expect(lookup).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("cancels a pending handshake without trying another address", async () => {
  const controller = new AbortController();
  const silent = new Socket();
  dial.mockImplementationOnce(() => {
    queueMicrotask(() => controller.abort());
    return silent;
  });
  await expect(
    read(url, { maxBytes: 512, signal: controller.signal }),
  ).rejects.toBeInstanceOf(ClientMetadataUnavailable);
  expect(silent.destroyed).toBe(true);
  expect(dial).toHaveBeenCalledTimes(1);
});
