import type { LookupAddress } from "node:dns";
import { once } from "node:events";
import type { IncomingHttpHeaders } from "node:http";
import { createServer } from "node:https";
import { Socket } from "node:net";
import { text } from "node:stream/consumers";
import type { ConnectionOptions } from "node:tls";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { openAttachment } from "@latex-renderer/shared/attachment-download";
import { pinPublicHttps } from "@latex-renderer/shared/public-https";
import {
  deliveryMessage,
  postWebhook,
  signedHeaders,
} from "../apps/admin-api/src/services/notification-transport.js";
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
const posts: { headers: IncomingHttpHeaders; body: string }[] = [];
let webhookPeer: string | undefined;
const tls = ingressTlsFixture({ subjectAltName: `DNS:${url.hostname}` });
const server = createServer(
  { cert: tls.certificate, key: tls.key },
  (req, res) => {
    requests.push(
      `${req.method ?? ""} ${req.headers.host ?? ""}${req.url ?? ""}`,
    );
    if (req.url === "/notify?channel=alerts") {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => {
        body += chunk;
      });
      req.on("end", () => {
        posts.push({ headers: req.headers, body });
        res.writeHead(204).end();
      });
      return;
    }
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
    const socket = connect(local);
    // Webhooks also check the actual peer IP after TLS.
    if (webhookPeer)
      Object.defineProperty(socket, "remoteAddress", { value: webhookPeer });
    return socket;
  });
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  tls.cleanup();
});
beforeEach(() => {
  requests.length = 0;
  posts.length = 0;
  webhookPeer = undefined;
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

it.each(["direct", "relay"] as const)(
  "pins wildcard %s fallback and verifies both TLS identities",
  async (delivery) => {
    const readAttachment = (source: URL) =>
      openAttachment(
        source.href,
        new Set(["*"]),
        512,
        "loose",
        limits().signal,
        delivery,
      );
    lookup.mockResolvedValue([
      v6,
      { address: "169.254.169.254", family: 4 },
      v4,
    ]);
    fail("ENETUNREACH");
    expect(await text(await readAttachment(url))).toBe('{"ok":true}');
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(dial.mock.calls.map(([options]) => options)).toMatchObject(
      [v6, v4].map(({ address, family }) => ({
        host: address,
        family,
        port: 443,
        servername: url.hostname,
        rejectUnauthorized: true,
      })),
    );
    expect(requests).toEqual(["GET client.example.com/metadata"]);
    fail("ENETUNREACH");
    await expect(
      readAttachment(new URL("https://wrong.example.test/metadata")),
    ).rejects.toThrow();
    expect(dial).toHaveBeenCalledTimes(4);
    expect(requests).toHaveLength(1);
  },
);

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

const hook = {
  url: new URL("/notify?channel=alerts", url).href,
  privateHost: "",
  key: "k".repeat(32),
};
const message = deliveryMessage(
  {
    id: "test",
    kind: "test",
    severity: "info",
    time: "2026-12-27T01:02:03.000Z",
    state: "test",
  },
  "https://renderer.example.test",
  "ja",
);

it.each([
  [v4, v6, false],
  [v6, v4, false],
  [v4, v6, true],
  [v6, v4, true],
] as const)(
  "sends one signed webhook with %o then %o available (fallback %s)",
  async (first, other, fallback) => {
    lookup.mockResolvedValue([first, other]);
    if (fallback) fail("ENETUNREACH");
    webhookPeer = (fallback ? other : first).address;
    await postWebhook(hook, message);
    expect(lookup).toHaveBeenCalledExactlyOnceWith(url.hostname, { all: true });
    expect(dial.mock.calls.map(([options]) => options)).toMatchObject(
      (fallback ? [first, other] : [first]).map(({ address, family }) => ({
        host: address,
        family,
        servername: url.hostname,
        rejectUnauthorized: true,
      })),
    );
    expect(requests).toEqual(["POST client.example.com/notify?channel=alerts"]);
    expect(posts).toHaveLength(1);
    const [post] = posts;
    if (!post) throw new Error("Missing webhook");
    expect(post.body).toBe(JSON.stringify(message));
    const stamp = Number(post.headers["x-notification-timestamp"]);
    expect(Number.isSafeInteger(stamp)).toBe(true);
    expect(post.headers["x-notification-signature"]).toBe(
      signedHeaders(post.body, hook.key, stamp)["X-Notification-Signature"],
    );
  },
);

it.each([
  [false, v6.address],
  [true, v4.address],
  [false, "1.1.1.1"],
  [true, "2606:4700::2"],
] as const)(
  "rejects a webhook peer outside the selected pin (fallback %s, peer %s)",
  async (fallback, peer) => {
    if (fallback) fail("EHOSTUNREACH");
    webhookPeer = peer;
    await expect(postWebhook(hook, message)).rejects.toThrow();
    expect(dial).toHaveBeenCalledTimes(fallback ? 2 : 1);
    expect(requests).toEqual([]);
  },
);

it.each([false, true])(
  "stops on a wrong webhook certificate (fallback %s)",
  async (fallback) => {
    if (fallback) fail("ENETUNREACH");
    webhookPeer = fallback ? v6.address : v4.address;
    await expect(
      postWebhook(
        { ...hook, url: "https://other.example.com/notify" },
        message,
      ),
    ).rejects.toThrow();
    expect(dial).toHaveBeenCalledTimes(fallback ? 2 : 1);
    expect(requests).toEqual([]);
  },
);

it.each(["/reset", "/redirect"])(
  "does not replay a webhook after submission to %s",
  async (path) => {
    webhookPeer = v4.address;
    await expect(
      postWebhook({ ...hook, url: new URL(path, url).href }, message),
    ).rejects.toThrow();
    expect(dial).toHaveBeenCalledTimes(1);
    expect(requests).toEqual([`POST client.example.com${path}`]);
  },
);

it("cancels a stalled webhook fallback with the original deadline", async () => {
  const controller = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(controller.signal);
  try {
    fail("ENETUNREACH");
    const silent = new Socket();
    const write = vi.spyOn(silent, "write");
    dial.mockImplementationOnce(() => {
      setImmediate(() => controller.abort());
      return silent;
    });
    await expect(postWebhook(hook, message)).rejects.toThrow();
    expect(controller.signal.aborted).toBe(true);
    expect(timeout).toHaveBeenCalledExactlyOnceWith(15000);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(dial).toHaveBeenCalledTimes(2);
    expect(silent.destroyed).toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
  } finally {
    timeout.mockRestore();
  }
});
