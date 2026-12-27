import { once } from "node:events";
import { readFile } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ClientMetadataCache,
  ClientMetadataFetchBudget,
  ClientMetadataRejected,
  ClientMetadataUnavailable,
  clientMetadataLimits,
  createClientMetadataFetcher,
  hasIpv4Route,
  lookupPublicDns,
  type ClientMetadataFetcher,
  type FetchedClientMetadata,
} from "../apps/public-mcp-gateway/src/client-metadata.js";

const document = "https://client.example.com/oauth/client.json";
const limits = (maxBytes = 512, timeoutMs = 2000) => ({
  maxBytes,
  signal: AbortSignal.timeout(timeoutMs),
});

describe("client metadata reads", () => {
  let server: Server;
  let port: number;
  const seen: { url: string; headers: IncomingHttpHeaders }[] = [];
  const body = JSON.stringify({ client_id: document });

  beforeAll(async () => {
    server = createServer((request, response) => {
      seen.push({ url: request.url ?? "", headers: request.headers });
      const json = { "Content-Type": "application/json; charset=utf-8" };
      switch (request.url) {
        case "/upgrade":
          response.writeHead(101, {
            Connection: "Upgrade",
            Upgrade: "example",
          });
          response.end();
          return;
        case "/close":
          request.socket.end();
          return;
        case "/partial":
          response.writeHead(200, {
            ...json,
            "Content-Length": body.length + 1,
            Connection: "close",
          });
          response.end(body);
          return;
        case "/reset":
          request.socket.destroy();
          return;
        case "/information":
          response.writeProcessing();
          request.socket.end();
          return;
        case "/then-ok":
          response.writeProcessing();
          response.writeHead(200, json);
          response.end(body);
          return;
        case "/ok":
          response.writeHead(200, {
            ...json,
            "Cache-Control": "public, max-age=300",
          });
          response.end(body);
          return;
        case "/declared-large":
          response.writeHead(200, { ...json, "Content-Length": 4096 });
          response.end(JSON.stringify({ padding: "x".repeat(4080) }));
          return;
        case "/streamed-large":
          response.writeHead(200, json);
          response.write('{"padding":"');
          response.write("x".repeat(300));
          response.end(`${"x".repeat(300)}"}`);
          return;
        case "/slow":
          response.writeHead(200, json);
          response.write('{"client_id":');
          return;
        case "/silent":
          return;
        case "/redirect":
          response.writeHead(302, { Location: "/ok" });
          response.end();
          return;
        case "/html":
          response.writeHead(200, { "Content-Type": "text/html" });
          response.end(body);
          return;
        case "/compressed":
          response.writeHead(200, { ...json, "Content-Encoding": "gzip" });
          response.end(body);
          return;
        case "/malformed":
          response.writeHead(200, json);
          response.end("{");
          return;
        case "/created":
          response.writeHead(201, json);
          response.end(body);
          return;
        default:
          response.writeHead(Number(request.url?.slice(1)), json);
          response.end(body);
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  // Stands in for the DNS step only: the test listener is plain HTTP on loopback.
  const local = () =>
    createClientMetadataFetcher({
      pin: (url) =>
        Promise.resolve({
          hostname: "127.0.0.1",
          port,
          path: url.pathname + url.search,
          agent: false,
        }),
      request: httpRequest,
    });
  const read = (path: string, maxBytes?: number, timeoutMs?: number) =>
    local()(
      new URL(`https://client.example.com${path}`),
      limits(maxBytes, timeoutMs),
    );

  it("returns the JSON document and its cache header without sending credentials", async () => {
    seen.length = 0;
    await expect(read("/ok")).resolves.toEqual({
      json: { client_id: document },
      cacheControl: "public, max-age=300",
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers).toMatchObject({
      host: "client.example.com",
      accept: "application/json",
      "accept-encoding": "identity",
      "user-agent": "latex-renderer-mcp-gateway",
    });
    expect(seen[0]?.headers).not.toHaveProperty("cookie");
    expect(seen[0]?.headers).not.toHaveProperty("authorization");
  });

  it.each(["/declared-large", "/streamed-large"])(
    "rejects a document over the size limit (%s)",
    async (path) => {
      await expect(read(path)).rejects.toBeInstanceOf(ClientMetadataRejected);
    },
  );

  it("accepts a document exactly at the size limit", async () => {
    await expect(
      read("/ok", Buffer.byteLength(JSON.stringify({ client_id: document }))),
    ).resolves.toMatchObject({ json: { client_id: document } });
    await expect(
      read(
        "/ok",
        Buffer.byteLength(JSON.stringify({ client_id: document })) - 1,
      ),
    ).rejects.toBeInstanceOf(ClientMetadataRejected);
  });

  it.each(["/slow", "/silent"])(
    "stops at the time limit and reports a temporary failure (%s)",
    async (path) => {
      const started = Date.now();
      await expect(read(path, 512, 150)).rejects.toBeInstanceOf(
        ClientMetadataUnavailable,
      );
      expect(Date.now() - started).toBeLessThan(1500);
    },
  );

  it.each([
    "/upgrade",
    "/close",
    "/partial",
    "/reset",
    "/information",
    "/silent",
    "/slow",
  ])("settles shared reads and frees the only slot after %s", async (path) => {
    const fetch = local();
    const budget = new ClientMetadataFetchBudget(Date.now, {
      ...clientMetadataLimits,
      concurrentFetches: 1,
    });
    let attempts = 0;
    const cache = new ClientMetadataCache({
      clock: Date.now,
      maxBytes: 512,
      maxEntries: 1,
      timeoutMs: 300,
      budget,
      fetch: (url, options) =>
        fetch(new URL(++attempts === 1 ? path : "/then-ok", url), options),
    });
    const get = () => cache.get(document, (json) => json);
    const failure =
      path === "/upgrade" ? ClientMetadataRejected : ClientMetadataUnavailable;
    await Promise.all([
      expect(get()).rejects.toBeInstanceOf(failure),
      expect(get()).rejects.toBeInstanceOf(failure),
    ]);
    expect(attempts).toBe(1);
    await expect(get()).resolves.toEqual({ client_id: document });
    expect(attempts).toBe(2);
  });

  it("does not follow redirects", async () => {
    seen.length = 0;
    await expect(read("/redirect")).rejects.toBeInstanceOf(
      ClientMetadataRejected,
    );
    expect(seen.map((entry) => entry.url)).toEqual(["/redirect"]);
  });

  it.each([
    "/html",
    "/compressed",
    "/malformed",
    "/created",
    "/404",
    "/403",
    "/410",
  ])("rejects an unacceptable response (%s)", async (path) => {
    await expect(read(path)).rejects.toBeInstanceOf(ClientMetadataRejected);
  });

  it.each(["/500", "/502", "/503", "/429", "/408"])(
    "treats a server-side failure as temporary (%s)",
    async (path) => {
      await expect(read(path)).rejects.toBeInstanceOf(
        ClientMetadataUnavailable,
      );
    },
  );

  it("treats a failed lookup or connection as temporary", async () => {
    const lookupFailed = createClientMetadataFetcher({
      pin: () => Promise.reject(new Error("lookup failed")),
      request: httpRequest,
    });
    await expect(
      lookupFailed(new URL(document), limits()),
    ).rejects.toBeInstanceOf(ClientMetadataUnavailable);
    const closed = createClientMetadataFetcher({
      pin: () => Promise.resolve({ hostname: "127.0.0.1", port: 1, path: "/" }),
      request: httpRequest,
    });
    await expect(closed(new URL(document), limits())).rejects.toBeInstanceOf(
      ClientMetadataUnavailable,
    );
  });

  it("refuses targets that are not public HTTPS on port 443 before connecting", async () => {
    const request =
      vi.fn<
        NonNullable<
          NonNullable<
            Parameters<typeof createClientMetadataFetcher>[0]
          >["request"]
        >
      >(httpRequest);
    const pin = vi.fn(() => Promise.resolve(null));
    const guarded = createClientMetadataFetcher({ pin, request });
    for (const url of [
      "http://client.example.com/client.json",
      "https://client.example.com:8443/client.json",
    ])
      await expect(guarded(new URL(url), limits())).rejects.toBeInstanceOf(
        ClientMetadataRejected,
      );
    expect(pin).not.toHaveBeenCalled();
    // The address check declined the destination.
    await expect(guarded(new URL(document), limits())).rejects.toBeInstanceOf(
      ClientMetadataRejected,
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("uses the shared public-address check by default", async () => {
    const request =
      vi.fn<
        NonNullable<
          NonNullable<
            Parameters<typeof createClientMetadataFetcher>[0]
          >["request"]
        >
      >(httpRequest);
    const guarded = createClientMetadataFetcher({ request });
    for (const url of [
      // A name that resolves to this computer, and address literals.
      "https://localhost/client.json",
      "https://127.0.0.1/client.json",
      "https://10.0.0.1/client.json",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/client.json",
      "https://[fd00::1]/client.json",
      "https://user:secret@client.example.com/client.json",
    ])
      await expect(guarded(new URL(url), limits())).rejects.toBeInstanceOf(
        ClientMetadataRejected,
      );
    expect(request).not.toHaveBeenCalled();
  });
});

describe("client metadata name lookups", () => {
  it("ends a lookup that never answers and frees its slot", async () => {
    const waiting: ((error: Error) => void)[] = [];
    const silent = () =>
      new Promise<string[]>((_resolve, reject) => waiting.push(reject));
    const cancel = vi.fn(() => {
      for (const reject of waiting.splice(0)) reject(new Error("cancelled"));
    });
    const resolver = { resolve4: silent, resolve6: silent, cancel };
    const cache = new ClientMetadataCache({
      clock: Date.now,
      maxBytes: 512,
      maxEntries: 1,
      timeoutMs: 50,
      budget: new ClientMetadataFetchBudget(Date.now, {
        ...clientMetadataLimits,
        concurrentFetches: 1,
      }),
      fetch: createClientMetadataFetcher({
        lookup: (name, signal) =>
          lookupPublicDns(name, signal, resolver as never),
      }),
    });
    for (let attempt = 1; attempt <= 2; attempt++) {
      await expect(cache.get(document, (json) => json)).rejects.toBeInstanceOf(
        ClientMetadataUnavailable,
      );
      expect(cancel).toHaveBeenCalledTimes(attempt);
      await new Promise((resolve) => setImmediate(resolve));
    }
  });

  it("applies the public-address check to its answers", async () => {
    const request = vi.fn();
    const read = createClientMetadataFetcher({
      request: request as never,
      lookup: (name, signal) =>
        lookupPublicDns(name, signal, {
          resolve4: () => Promise.resolve(["10.0.0.1", "127.0.0.1"]),
          resolve6: () => Promise.resolve(["fd00::1", "::ffff:10.0.0.1"]),
          cancel: () => undefined,
        } as never),
    });
    await expect(read(new URL(document), limits())).rejects.toBeInstanceOf(
      ClientMetadataRejected,
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("uses the family that has an answer", async () => {
    const resolver = {
      resolve4: () => Promise.reject(new Error("ENODATA")),
      resolve6: () => Promise.resolve(["2606:4700::1"]),
      cancel: () => undefined,
    };
    await expect(
      lookupPublicDns(
        "client.example.com",
        new AbortController().signal,
        resolver as never,
      ),
    ).resolves.toEqual([{ address: "2606:4700::1", family: 6 }]);
  });

  it.each([
    [true, [4, 6]],
    [false, [6, 4]],
  ])("orders both families by the IPv4 route (%s)", async (routed, order) => {
    const reachable = vi.fn(() => Promise.resolve(routed));
    const answers = await lookupPublicDns(
      "client.example.com",
      new AbortController().signal,
      {
        resolve4: () => Promise.resolve(["104.18.32.47"]),
        resolve6: () => Promise.resolve(["2606:4700::1"]),
        cancel: () => undefined,
      } as never,
      reachable,
    );
    expect(answers.map(({ family }) => family)).toEqual(order);
    expect(reachable).toHaveBeenCalledWith("104.18.32.47");
  });

  it("finds a route without listing the network interfaces", async () => {
    // The service unit allows only IPv4 and IPv6 sockets, so listing the
    // interfaces fails there and would refuse every unlisted client.
    const unit = await readFile(
      "deploy/systemd/latex-renderer-public-mcp-gateway.service",
      "utf8",
    );
    expect(unit).toContain("RestrictAddressFamilies=AF_INET AF_INET6\n");
    const source = await readFile(
      "apps/public-mcp-gateway/src/client-metadata.ts",
      "utf8",
    );
    expect(source).not.toContain("networkInterfaces(");
    await expect(hasIpv4Route("127.0.0.1")).resolves.toBe(true);
  });
});

describe("client metadata cache", () => {
  function fixture(
    options: {
      maxEntries?: number;
      maxEntriesPerHost?: number;
      budget?: ConstructorParameters<typeof ClientMetadataFetchBudget>[1];
    } = {},
  ) {
    let time = 1_800_000_000_000;
    const clock = () => time;
    let next: () => Promise<FetchedClientMetadata> = () =>
      Promise.resolve({ json: { version: 1 }, cacheControl: undefined });
    const fetch = vi.fn<ClientMetadataFetcher>(() => next());
    const cache = new ClientMetadataCache<{ version: number }>({
      fetch,
      budget: new ClientMetadataFetchBudget(clock, options.budget),
      clock,
      maxBytes: 5120,
      maxEntries: options.maxEntries ?? 8,
      maxEntriesPerHost: options.maxEntriesPerHost,
    });
    const parse = (json: unknown) => {
      const version = (json as { version?: unknown }).version;
      if (typeof version !== "number") throw new Error("invalid");
      return { version };
    };
    return {
      fetch,
      cache,
      get: (url = document, request: { refreshOlderThanMs?: number } = {}) =>
        cache.get(url, parse, { allowStale: true, ...request }),
      advance: (ms: number) => {
        time += ms;
      },
      respond: (json: unknown, cacheControl?: string) => {
        next = () => Promise.resolve({ json, cacheControl });
      },
      fail: (error: Error) => {
        next = () => Promise.reject(error);
      },
    };
  }
  const { minCacheMs, maxCacheMs } = clientMetadataLimits;

  it("passes the dedicated size limit and a time limit to the read", async () => {
    const { fetch, get } = fixture();
    await get();
    const [url, readLimits] = fetch.mock.calls[0] ?? [];
    expect(url?.href).toBe(document);
    expect(readLimits?.maxBytes).toBe(5120);
    expect(readLimits?.signal).toBeInstanceOf(AbortSignal);
    expect(clientMetadataLimits.documentBytes).toBe(5120);
    expect(clientMetadataLimits.timeoutMs).toBeLessThanOrEqual(5000);
  });

  it.each([
    ["public, max-age=600", 600_000],
    ["max-age=1", minCacheMs],
    ["max-age=0", minCacheMs],
    ["no-store", minCacheMs],
    ["no-cache, max-age=86400", minCacheMs],
    [undefined, minCacheMs],
    ["max-age=999999999", maxCacheMs],
    ["max-age=99999999999999999999", minCacheMs],
  ])(
    "keeps a valid document for a bounded time (%s)",
    async (header, lifetime) => {
      const { fetch, get, advance, respond } = fixture();
      respond({ version: 1 }, header);
      await expect(get()).resolves.toEqual({ version: 1 });
      respond({ version: 2 }, header);
      advance(lifetime - 1);
      await expect(get()).resolves.toEqual({ version: 1 });
      expect(fetch).toHaveBeenCalledTimes(1);
      advance(1);
      await expect(get()).resolves.toEqual({ version: 2 });
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );

  it("never stores a failed read or an invalid document", async () => {
    const { fetch, get, respond, fail } = fixture();
    fail(new ClientMetadataUnavailable());
    await expect(get()).rejects.toBeInstanceOf(ClientMetadataUnavailable);
    fail(new ClientMetadataRejected());
    await expect(get()).rejects.toBeInstanceOf(ClientMetadataRejected);
    respond({ version: "not a number" }, "max-age=86400");
    await expect(get()).rejects.toBeInstanceOf(ClientMetadataRejected);
    fail(new Error("unexpected"));
    await expect(get()).rejects.toBeInstanceOf(ClientMetadataUnavailable);
    expect(fetch).toHaveBeenCalledTimes(4);
    respond({ version: 3 });
    await expect(get()).resolves.toEqual({ version: 3 });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it("keeps using earlier valid metadata through a temporary failure, up to the maximum age", async () => {
    const { fetch, get, advance, fail } = fixture();
    await get();
    advance(minCacheMs);
    fail(new ClientMetadataUnavailable());
    await expect(get()).resolves.toEqual({ version: 1 });
    await expect(get()).resolves.toEqual({ version: 1 });
    // Each attempt is a new read: the failure itself was not stored.
    expect(fetch).toHaveBeenCalledTimes(3);
    advance(maxCacheMs - minCacheMs - 1);
    await expect(get()).resolves.toEqual({ version: 1 });
    advance(1);
    await expect(get()).rejects.toBeInstanceOf(ClientMetadataUnavailable);
  });

  it("drops the earlier copy when the document is rejected", async () => {
    const { get, advance, respond, fail } = fixture();
    await get();
    advance(minCacheMs);
    respond({ version: "changed shape" });
    await expect(get()).rejects.toBeInstanceOf(ClientMetadataRejected);
    fail(new ClientMetadataUnavailable());
    await expect(get()).rejects.toBeInstanceOf(ClientMetadataUnavailable);
  });

  it("refreshes on request only when the copy is old enough and without falling back", async () => {
    const { fetch, get, advance, respond, fail } = fixture();
    await get();
    respond({ version: 2 });
    advance(59_999);
    await expect(
      get(document, { refreshOlderThanMs: 60_000 }),
    ).resolves.toEqual({ version: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
    advance(1);
    await expect(
      get(document, { refreshOlderThanMs: 60_000 }),
    ).resolves.toEqual({ version: 2 });
    advance(60_000);
    fail(new ClientMetadataUnavailable());
    await expect(
      get(document, { refreshOlderThanMs: 60_000 }),
    ).rejects.toBeInstanceOf(ClientMetadataUnavailable);
    await expect(get()).resolves.toEqual({ version: 2 });
  });

  it("shares one read between simultaneous requests", async () => {
    const { fetch, get } = fixture();
    await expect(Promise.all([get(), get(), get()])).resolves.toEqual([
      { version: 1 },
      { version: 1 },
      { version: 1 },
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("holds a bounded number of documents", async () => {
    const { fetch, get } = fixture({ maxEntries: 2 });
    const url = (name: string) => `https://${name}.example.com/client.json`;
    await get(url("a"));
    await get(url("b"));
    await get(url("a"));
    await get(url("c"));
    expect(fetch).toHaveBeenCalledTimes(3);
    await get(url("a"));
    await get(url("c"));
    expect(fetch).toHaveBeenCalledTimes(3);
    await get(url("b"));
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("replaces a host's own documents once that host reaches its limit", async () => {
    const { fetch, get } = fixture({ maxEntries: 3, maxEntriesPerHost: 2 });
    const other = "https://other.example.com/client.json";
    await get(other);
    for (const name of ["a", "b", "c", "d"])
      await get(`https://client.example.com/${name}`);
    expect(fetch).toHaveBeenCalledTimes(5);
    await get(other);
    await get("https://client.example.com/d");
    expect(fetch).toHaveBeenCalledTimes(5);
    await get("https://client.example.com/b");
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it("limits simultaneous reads per host", () => {
    const budget = new ClientMetadataFetchBudget(() => 1_800_000_000_000, {
      ...clientMetadataLimits,
      concurrentFetchesPerHost: 1,
    });
    const release = budget.acquire("a.example.com", "1");
    expect(budget.acquire("a.example.com", "2")).toBeUndefined();
    expect(budget.acquire("b.example.com", "3")).toBeDefined();
    release?.();
    expect(budget.acquire("a.example.com", "2")).toBeDefined();
  });

  it("limits reads per target host and in total", async () => {
    const { fetch, get, advance } = fixture({
      budget: {
        concurrentFetches: 8,
        fetchesPerHostMinute: 2,
        fetchesPerMinute: 3,
        fetchesPerClientMinute: 2,
      },
    });
    const url = (host: string, name: string) =>
      `https://${host}.example.com/${name}`;
    await get(url("a", "1"));
    await get(url("a", "2"));
    await expect(get(url("a", "3"))).rejects.toBeInstanceOf(
      ClientMetadataUnavailable,
    );
    await get(url("b", "1"));
    await expect(get(url("c", "1"))).rejects.toBeInstanceOf(
      ClientMetadataUnavailable,
    );
    expect(fetch).toHaveBeenCalledTimes(3);
    advance(60_000);
    await expect(get(url("a", "3"))).resolves.toEqual({ version: 1 });
  });

  it("limits simultaneous reads and combines metadata and key reads per client", () => {
    const clock = () => 1_800_000_000_000;
    const concurrent = new ClientMetadataFetchBudget(clock, {
      concurrentFetches: 1,
      fetchesPerHostMinute: 10,
      fetchesPerMinute: 10,
      fetchesPerClientMinute: 10,
    });
    const release = concurrent.acquire("a.example.com", document);
    expect(release).toBeDefined();
    expect(concurrent.acquire("b.example.com", document)).toBeUndefined();
    release?.();
    release?.();
    expect(concurrent.acquire("b.example.com", document)).toBeDefined();
    expect(concurrent.acquire("c.example.com", document)).toBeUndefined();

    const hosts = new ClientMetadataFetchBudget(clock, {
      concurrentFetches: 10,
      fetchesPerHostMinute: 10,
      fetchesPerMinute: 10,
      fetchesPerClientMinute: 2,
    });
    expect(hosts.acquire("a.example.com", document)).toBeDefined();
    expect(hosts.acquire("a.example.com", document)).toBeDefined();
    expect(hosts.acquire("b.example.com", document)).toBeUndefined();
    expect(hosts.acquire("a.example.com", document + "2")).toBeDefined();
  });
});
