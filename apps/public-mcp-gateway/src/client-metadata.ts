import { createSocket } from "node:dgram";
import type { LookupAddress } from "node:dns";
import { Resolver } from "node:dns/promises";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { pinPublicHttps } from "@latex-renderer/shared/public-https";

/** The document cannot be read right now. Earlier valid metadata stays usable. */
export class ClientMetadataUnavailable extends Error {
  constructor() {
    super("OAuth client metadata is temporarily unavailable");
  }
}

/** The document is missing, malformed, or not acceptable. It is never cached. */
export class ClientMetadataRejected extends Error {
  constructor() {
    super("OAuth client metadata was rejected");
  }
}

export interface FetchedClientMetadata {
  json: unknown;
  cacheControl: string | undefined;
}

export type ClientMetadataFetcher = (
  url: URL,
  limits: {
    maxBytes: number;
    signal: AbortSignal;
    timeoutMs?: number;
    onPendingLookup?: (pending: Promise<unknown>) => void;
  },
) => Promise<FetchedClientMetadata>;

/** Dedicated limits for client metadata documents and their key sets. */
export const clientMetadataLimits = {
  documentBytes: 5 * 1024,
  jwksBytes: 16 * 1024,
  timeoutMs: 3000,
  minCacheMs: 5 * 60_000,
  maxCacheMs: 24 * 3_600_000,
  documentEntries: 256,
  jwksEntries: 64,
  keyRefreshIntervalMs: 60_000,
  concurrentFetches: 8,
  concurrentFetchesPerHost: 4,
  documentsPerHost: 16,
  jwksPerHost: 8,
  fetchesPerClientMinute: 6,
  fetchesPerHostMinute: 12,
  fetchesPerMinute: 120,
} as const;

/**
 * Whether this host has an IPv4 route to the address. Connecting a UDP socket
 * only selects a route and sends nothing. Unlike listing the interfaces, it
 * needs no netlink socket, which the service unit does not allow.
 */
export function hasIpv4Route(address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    const finish = (routed: boolean) => {
      socket.removeAllListeners();
      socket.on("error", () => undefined);
      socket.close();
      resolve(routed);
    };
    socket.once("error", () => finish(false));
    socket.once("connect", () => finish(true));
    socket.connect(443, address);
  });
}

/**
 * Asks the configured DNS servers directly. Unlike the operating system's
 * resolver, these queries use no shared worker thread and stop with the signal.
 * They do not read /etc/hosts.
 */
export async function lookupPublicDns(
  hostname: string,
  signal: AbortSignal,
  resolver: Pick<Resolver, "resolve4" | "resolve6" | "cancel"> = new Resolver(),
  reachable: (address: string) => Promise<boolean> = hasIpv4Route,
): Promise<LookupAddress[]> {
  signal.throwIfAborted();
  const cancel = () => resolver.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const [v4, v6] = await Promise.allSettled([
      resolver.resolve4(hostname),
      resolver.resolve6(hostname),
    ]);
    signal.throwIfAborted();
    if (v4.status === "rejected" && v6.status === "rejected")
      throw new Error("DNS lookup failed", { cause: v4.reason });
    const list = (result: typeof v4, family: 4 | 6) =>
      result.status === "fulfilled"
        ? result.value.map((address) => ({ address, family }))
        : [];
    const ipv4 =
      v4.status === "fulfilled" &&
      (v6.status === "rejected" || (await reachable(v4.value[0] ?? "0.0.0.0")));
    signal.throwIfAborted();
    return ipv4
      ? [...list(v4, 4), ...list(v6, 6)]
      : [...list(v6, 6), ...list(v4, 4)];
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

/**
 * Reads one JSON document from a public HTTPS server on port 443. The name
 * is resolved once and connections are pinned to publicly routable addresses.
 * Redirects are not followed and no cookies or credentials are sent.
 */
export function createClientMetadataFetcher(
  dependencies: {
    pin?: typeof pinPublicHttps;
    lookup?: typeof lookupPublicDns;
    request?: (
      options: RequestOptions,
      callback: (response: IncomingMessage) => void,
    ) => ClientRequest;
  } = {},
): ClientMetadataFetcher {
  const pin = dependencies.pin ?? pinPublicHttps;
  const send = dependencies.request ?? httpsRequest;
  return async (url, { maxBytes, signal, timeoutMs, onPendingLookup }) => {
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1 ||
      url.protocol !== "https:" ||
      url.port !== ""
    )
      throw new ClientMetadataRejected();
    let endpoint: Awaited<ReturnType<typeof pinPublicHttps>>;
    try {
      endpoint = await pin(
        url,
        url.origin,
        signal,
        onPendingLookup,
        dependencies.lookup,
        timeoutMs ?? clientMetadataLimits.timeoutMs,
      );
      signal.throwIfAborted();
    } catch {
      throw new ClientMetadataUnavailable();
    }
    if (endpoint === null) throw new ClientMetadataRejected();
    return new Promise<FetchedClientMetadata>((resolve, reject) => {
      const unavailable = () => reject(new ClientMetadataUnavailable());
      const outgoing = send(
        {
          ...endpoint,
          signal,
          method: "GET",
          headers: {
            Host: url.host,
            Accept: "application/json",
            "Accept-Encoding": "identity",
            "User-Agent": "latex-renderer-mcp-gateway",
          },
        },
        (response) => {
          response.once("error", unavailable);
          response.once("aborted", unavailable);
          response.once("close", () => {
            if (!response.complete) unavailable();
          });
          const status = response.statusCode ?? 502;
          const fail = (error: Error) => {
            reject(error);
            response.destroy();
          };
          if (status !== 200) {
            fail(
              status >= 500 || status === 429 || status === 408
                ? new ClientMetadataUnavailable()
                : new ClientMetadataRejected(),
            );
            return;
          }
          const type = response.headers["content-type"]
            ?.split(";")[0]
            ?.trim()
            .toLowerCase();
          if (
            type !== "application/json" ||
            (response.headers["content-encoding"] ?? "identity") !==
              "identity" ||
            Number(response.headers["content-length"] ?? 0) > maxBytes
          ) {
            fail(new ClientMetadataRejected());
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) fail(new ClientMetadataRejected());
            else chunks.push(chunk);
          });
          response.once("end", () => {
            if (size > maxBytes) return;
            try {
              resolve({
                json: JSON.parse(
                  new TextDecoder("utf-8", { fatal: true }).decode(
                    Buffer.concat(chunks, size),
                  ),
                ) as unknown,
                cacheControl: response.headers["cache-control"],
              });
            } catch {
              reject(new ClientMetadataRejected());
            }
          });
        },
      );
      // Node errors can describe the remote endpoint. Expose a fixed error.
      outgoing.once("error", unavailable);
      outgoing.once("abort", unavailable);
      outgoing.once("upgrade", (_response, socket) => {
        socket.destroy();
        reject(new ClientMetadataRejected());
      });
      // Informational responses may precede a final response. A close without
      // a completed response ends the read even if Node reported no error.
      outgoing.once("close", unavailable);
      outgoing.end();
    });
  };
}

/** Bounds outbound metadata reads that callers can trigger with a client_id. */
export class ClientMetadataFetchBudget {
  readonly #clock: () => number;
  readonly #clients = new Map<string, number>();
  readonly #hosts = new Map<string, number>();
  readonly #activeHosts = new Map<string, number>();
  #window = 0;
  #total = 0;
  #active = 0;

  constructor(
    clock: () => number,
    private readonly limits: {
      concurrentFetches: number;
      concurrentFetchesPerHost?: number;
      fetchesPerHostMinute: number;
      fetchesPerMinute: number;
      fetchesPerClientMinute: number;
    } = clientMetadataLimits,
  ) {
    this.#clock = clock;
  }

  // Both maps have at most fetchesPerMinute entries, including listed clients.
  acquire(host: string, clientId: string): (() => void) | undefined {
    const minute = Math.floor(this.#clock() / 60_000);
    if (this.#window !== minute) {
      this.#hosts.clear();
      this.#clients.clear();
      this.#total = 0;
      this.#window = minute;
    }
    const used = this.#hosts.get(host) ?? 0;
    const reads = this.#clients.get(clientId) ?? 0;
    const activeForHost = this.#activeHosts.get(host) ?? 0;
    if (
      this.#active >= this.limits.concurrentFetches ||
      activeForHost >= (this.limits.concurrentFetchesPerHost ?? Infinity) ||
      this.#total >= this.limits.fetchesPerMinute ||
      used >= this.limits.fetchesPerHostMinute ||
      reads >= this.limits.fetchesPerClientMinute
    )
      return undefined;
    this.#hosts.set(host, used + 1);
    this.#clients.set(clientId, reads + 1);
    this.#total += 1;
    this.#active += 1;
    this.#activeHosts.set(host, activeForHost + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#active -= 1;
      const remaining = (this.#activeHosts.get(host) ?? 1) - 1;
      if (remaining) this.#activeHosts.set(host, remaining);
      else this.#activeHosts.delete(host);
    };
  }
}

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
  freshUntil: number;
  usableUntil: number;
}

/**
 * Keeps validated metadata for a bounded time. Only documents that passed
 * validation are stored. A failed read is never stored, and a rejected
 * document removes the earlier copy.
 */
export class ClientMetadataCache<T> {
  readonly #entries = new Map<string, CacheEntry<T>>();
  readonly #loading = new Map<string, Promise<T>>();

  constructor(
    private readonly options: {
      fetch: ClientMetadataFetcher;
      budget: ClientMetadataFetchBudget;
      clock: () => number;
      maxBytes: number;
      maxEntries: number;
      maxEntriesPerHost?: number | undefined;
      timeoutMs?: number;
      minCacheMs?: number;
      maxCacheMs?: number;
    },
  ) {}

  /**
   * `refreshOlderThanMs` asks for a new read when the stored copy is at least
   * that old; such a request does not fall back to the stored copy.
   */
  async get(
    url: string,
    parse: (json: unknown) => T,
    request: {
      clientId?: string;
      allowStale?: boolean;
      refreshOlderThanMs?: number;
    } = {},
  ): Promise<T> {
    const now = this.options.clock();
    const entry = this.#entries.get(url);
    const refresh =
      request.refreshOlderThanMs !== undefined &&
      (entry === undefined ||
        now - entry.fetchedAt >= request.refreshOlderThanMs);
    if (entry && now < entry.freshUntil && !refresh) {
      this.#entries.delete(url);
      this.#entries.set(url, entry);
      return entry.value;
    }
    let loading = this.#loading.get(url);
    if (!loading) {
      loading = this.#load(url, parse, request.clientId ?? url).finally(() =>
        this.#loading.delete(url),
      );
      this.#loading.set(url, loading);
    }
    try {
      return await loading;
    } catch (error) {
      if (error instanceof ClientMetadataRejected) throw error;
      const earlier = this.#entries.get(url);
      if (
        request.allowStale &&
        request.refreshOlderThanMs === undefined &&
        earlier &&
        this.options.clock() < earlier.usableUntil
      )
        return earlier.value;
      throw new ClientMetadataUnavailable();
    }
  }

  async #load(
    url: string,
    parse: (json: unknown) => T,
    clientId: string,
  ): Promise<T> {
    const {
      clock,
      timeoutMs = clientMetadataLimits.timeoutMs,
      minCacheMs = clientMetadataLimits.minCacheMs,
      maxCacheMs = clientMetadataLimits.maxCacheMs,
    } = this.options;
    const target = new URL(url);
    const release = this.options.budget.acquire(target.hostname, clientId);
    if (!release) throw new ClientMetadataUnavailable();
    let fetched: FetchedClientMetadata;
    let pendingLookup: Promise<unknown> | undefined;
    try {
      fetched = await this.options.fetch(target, {
        maxBytes: this.options.maxBytes,
        signal: AbortSignal.timeout(timeoutMs),
        timeoutMs,
        onPendingLookup: (pending) => {
          pendingLookup = pending;
        },
      });
    } catch (error) {
      if (!(error instanceof ClientMetadataRejected))
        throw new ClientMetadataUnavailable();
      this.#entries.delete(url);
      throw error;
    } finally {
      if (pendingLookup) void pendingLookup.then(release, release);
      else release();
    }
    let value: T;
    try {
      value = parse(fetched.json);
    } catch (error) {
      this.#entries.delete(url);
      if (error instanceof ClientMetadataRejected) throw error;
      throw new ClientMetadataRejected();
    }
    const fetchedAt = clock();
    const lifetime = Math.min(
      maxCacheMs,
      Math.max(minCacheMs, declaredMaxAgeMs(fetched.cacheControl) ?? 0),
    );
    this.#entries.delete(url);
    this.#entries.set(url, {
      value,
      fetchedAt,
      freshUntil: fetchedAt + lifetime,
      usableUntil: fetchedAt + maxCacheMs,
    });
    const { maxEntriesPerHost } = this.options;
    if (maxEntriesPerHost !== undefined) {
      const sameHost = [...this.#entries.keys()].filter(
        (key) => new URL(key).hostname === target.hostname,
      );
      for (const oldest of sameHost.slice(0, -maxEntriesPerHost))
        this.#entries.delete(oldest);
    }
    for (const oldest of this.#entries.keys()) {
      if (this.#entries.size <= this.options.maxEntries) break;
      this.#entries.delete(oldest);
    }
    return value;
  }
}

function declaredMaxAgeMs(
  cacheControl: string | undefined,
): number | undefined {
  if (cacheControl === undefined) return undefined;
  const directives = cacheControl
    .toLowerCase()
    .split(",")
    .map((directive) => directive.trim());
  if (directives.includes("no-store") || directives.includes("no-cache"))
    return 0;
  for (const directive of directives) {
    const seconds = /^max-age=(\d{1,9})$/.exec(directive)?.[1];
    if (seconds !== undefined) return Number(seconds) * 1000;
  }
  return undefined;
}
