import {
  discoverRendererHttps,
  rendererAddress,
} from "../apps/public-mcp-gateway/src/renderer-https-discovery.js";
import { HttpsUnavailableError } from "../apps/public-mcp-gateway/src/https-json.js";
import { expect, it, vi } from "vitest";
import { pinPublicHttps } from "@latex-renderer/shared/public-https";
import {
  ClientMetadataCache,
  ClientMetadataFetchBudget,
  ClientMetadataRejected,
  ClientMetadataUnavailable,
  clientMetadataLimits,
  createClientMetadataFetcher,
} from "../apps/public-mcp-gateway/src/client-metadata.js";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup }));

const url = new URL("https://client.example.com/keys.json?version=2");

it.each([
  "0.1.2.3",
  "10.0.0.1",
  "100.64.0.1",
  "127.0.0.1",
  "169.254.1.1",
  "172.16.0.1",
  "192.0.0.9",
  "192.0.2.3",
  "192.31.196.1",
  "192.52.193.1",
  "192.88.99.2",
  "192.168.1.1",
  "192.175.48.1",
  "198.18.1.2",
  "198.51.100.1",
  "203.0.113.1",
  "224.0.0.1",
  "255.255.255.255",
  "::",
  "::1",
  "::ffff:10.0.0.1",
  "64:ff9b::1",
  "100::1",
  "2001::1",
  "2001:db8::1",
  "2002::1",
  "2620:4f:8000::1",
  "3fff::1",
  "fc00::1",
  "fe80::1",
  "ff00::1",
])("declines a metadata host resolving to %s", async (address) => {
  lookup.mockResolvedValueOnce([
    { address, family: address.includes(":") ? 6 : 4 },
  ]);
  expect(
    await pinPublicHttps(url, url.origin, new AbortController().signal),
  ).toBeNull();
});

it("keeps DNS pinning for a pasted Renderer page on a private network", async () => {
  lookup
    .mockClear()
    .mockResolvedValueOnce([{ address: "192.168.1.2", family: 4 }]);
  await expect(
    discoverRendererHttps(
      rendererAddress("https://latex.example.com/app/history/"),
      {
        signal: AbortSignal.timeout(1000),
        maxResponseBytes: 4096,
      },
    ),
  ).rejects.toBeInstanceOf(HttpsUnavailableError);
  expect(lookup).toHaveBeenCalledExactlyOnceWith("latex.example.com", {
    all: true,
  });
});

it("connects to the checked address and keeps the original TLS identity", async () => {
  lookup.mockClear().mockResolvedValueOnce([
    { address: "10.0.0.1", family: 4 },
    { address: "2001:4860:4860::8888", family: 6 },
  ]);
  const endpoint = await pinPublicHttps(
    url,
    url.origin,
    new AbortController().signal,
  );
  expect(lookup).toHaveBeenCalledExactlyOnceWith(url.hostname, { all: true });
  expect(endpoint).toMatchObject({
    hostname: "2001:4860:4860::8888",
    family: 6,
    port: 443,
    agent: false,
    servername: url.hostname,
    rejectUnauthorized: true,
    path: url.pathname + url.search,
  });
  expect(endpoint?.checkServerIdentity).toBeTypeOf("function");
});

it("keeps a timed-out lookup in the concurrency budget until the resolver finishes", async () => {
  let finish!: () => void;
  const pending = new Promise<never[]>((resolve) => {
    finish = () => resolve([]);
  });
  lookup.mockClear().mockReturnValueOnce(pending).mockResolvedValueOnce([]);
  const cache = new ClientMetadataCache({
    budget: new ClientMetadataFetchBudget(Date.now, {
      ...clientMetadataLimits,
      concurrentFetches: 1,
    }),
    clock: Date.now,
    maxBytes: 512,
    maxEntries: 1,
    timeoutMs: 50,
    fetch: createClientMetadataFetcher(),
  });
  const get = () => cache.get(url.href, (json) => json);
  await expect(get()).rejects.toBeInstanceOf(ClientMetadataUnavailable);
  await expect(get()).rejects.toBeInstanceOf(ClientMetadataUnavailable);
  expect(lookup).toHaveBeenCalledTimes(1);
  finish();
  await pending;
  await expect(get()).rejects.toBeInstanceOf(ClientMetadataRejected);
  expect(lookup).toHaveBeenCalledTimes(2);
});
