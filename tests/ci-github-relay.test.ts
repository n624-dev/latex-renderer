import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createServer, get, type RequestOptions } from "node:https";
import type { IncomingMessage } from "node:http";
import { rootCertificates } from "node:tls";
import { afterEach, expect, it, vi } from "vitest";
import { allowedPath, relayHandler } from "../deploy/ci/github-relay.mjs";
import { publicLookup } from "../deploy/ci/install-github-relay.mjs";
import { githubFailure, matchingFailure, networkFailure } from "../deploy/ci/release-failure.mjs";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";

const repo = "/repos/n624-dev/latex-renderer/";
const host = "api.github.com";
const path = repo + "branches/renderer-security-advisories";

it("restricts the raw target to the repository reads used by the installed host", () => {
  for (const route of ["releases/latest", "releases/tags/v1.3.4-rc.5", "git/ref/tags/v1.7.4",
    "git/ref/tags/ghcr-period/weekly-2026-W50", "git/tags/" + "f".repeat(40),
    "attestations/sha256%3A" + "a".repeat(64)])
    expect(allowedPath(repo + route)).toBe(true);
  expect(allowedPath("/rate_limit")).toBe(true);
  for (const url of ["/user", "//api.github.com/rate_limit", "/rate_limit?x", "https://" + host + path,
    path + "?token", path + "/../contents", path + "%2F..", repo + "issues", repo + "branches/main",
    path.replace("n624-dev", "other"), repo + "releases/tags/v1.2.3/extra"])
    expect(allowedPath(url)).toBe(false);
});

it.each(["", "bad token", "bad\n", "bad\r\nheader", "bad\0token", "=", "bad=middle", "非ASCII"])(
  "rejects a malformed relay credential", (token) => {
    expect(() => relayHandler("192.0.2.1", token, vi.fn())).toThrow("Invalid release API credential");
  },
);

it("forwards only GET to a pinned TLS peer and preserves GitHub's error and redirect", async () => {
  const tls = ingressTlsFixture({ subjectAltName: "DNS:" + host });
  const token = "fixture-._~+/0123456789==";
  const seen: IncomingMessage[] = [];
  const body = Buffer.from([0, 255, 42]);
  const upstream = createServer({ cert: tls.certificate, key: tls.key }, (req, res) => {
    seen.push(req);
    res.writeHead(seen.length === 1 ? 429 : 302, {
      "x-ratelimit-remaining": "0", "retry-after": "120", location: "https://example.invalid/",
      "content-length": body.length, "set-cookie": "private",
    }).end(body);
  });
  const record = vi.fn();
  const options: RequestOptions[] = [];
  const forward = (input: RequestOptions, callback: (response: IncomingMessage) => void) => {
    options.push(input);
    return get({ ...input, hostname: "127.0.0.1", port: upstreamPort, ca: tls.certificate }, callback);
  };
  const relay = createServer({ cert: tls.certificate, key: tls.key }, relayHandler("192.0.2.1", token, record, forward as typeof get));
  async function listen(server: typeof relay) {
    await once(server.listen(0, "127.0.0.1"), "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    return address.port;
  }
  const upstreamPort = await listen(upstream);
  const port = await listen(relay);
  function read(method = "GET", hostname = host, url = path) {
    return new Promise<IncomingMessage>((resolve, reject) => {
      get({ hostname: "127.0.0.1", port, servername: host, ca: tls.certificate,
        method, path: url, headers: { host: hostname, cookie: "private", accept: "application/json" },
      }, resolve).once("error", reject);
    });
  }
  try {
    for (const reply of [await read("POST"), await read("GET", "example.invalid"), await read("GET", host, "/user")]) {
      expect(reply.statusCode).toBe(403);
      reply.resume();
    }
    expect(seen).toHaveLength(0);
    record.mockClear();
    for (const status of [429, 302]) {
      const reply = await read();
      const chunks: Buffer[] = [];
      for await (const chunk of reply) chunks.push(chunk as Buffer);
      expect(Buffer.concat(chunks)).toEqual(body);
      expect(reply.statusCode).toBe(status);
      expect(reply.headers).toMatchObject({ "retry-after": "120", "x-ratelimit-remaining": "0",
        location: "https://example.invalid/" });
      expect(JSON.stringify(reply.headers)).not.toContain(token);
      expect(reply.headers["set-cookie"]).toBeUndefined();
    }
    expect(seen).toHaveLength(2);
    expect(options[0]).toMatchObject({ hostname: "192.0.2.1", servername: host, ca: rootCertificates });
    expect(seen[0]?.headers).toMatchObject({ authorization: "Bearer " + token, host, accept: "application/json" });
    expect(seen[0]?.headers.cookie).toBeUndefined();
    expect(seen[0]?.url).toBe(path);
    expect(record.mock.calls).toEqual([[429, "allowance"], [302, null]]);
  } finally {
    relay.close();
    upstream.close();
    tls.cleanup();
  }
});

afterEach(() => vi.unstubAllGlobals());

it("requires the expected immutable release from the public product lookup", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ tag_name: "v1.3.4", immutable: true }))
    .mockResolvedValueOnce(Response.json({ tag_name: "v1.3.4", immutable: false }));
  vi.stubGlobal("fetch", fetch);
  await expect(publicLookup()).resolves.toBeUndefined();
  await expect(publicLookup()).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([[403, "0", true], [429, "0", true], [403, "1", false], [429, "", false], [404, "0", false]] as const)(
  "public product lookup handles HTTP %s with remaining '%s'", async (status, remaining, tolerated) => {
    const fetch = vi.fn((_url: string, options: RequestInit) => {
      expect(new Headers(options.headers).has("authorization")).toBe(false);
      return Promise.resolve(new Response(null, { status, headers: { "x-ratelimit-remaining": remaining } }));
    });
    vi.stubGlobal("fetch", fetch);
    if (tolerated) await expect(publicLookup()).resolves.toBeUndefined();
    else await expect(publicLookup()).rejects.toThrow(`HTTP ${status}`);
    expect(fetch).toHaveBeenCalledOnce();
    expect(globalThis.fetch).toBe(fetch);
  },
);

it("requires matching current evidence and defaults unknown failures to product/test", () => {
  const message = "Advisory catalog unavailable (HTTP 403)";
  const evidence = { status: 403, time: 100, reason: githubFailure(403, "0") };
  expect(matchingFailure(message, evidence, 1000)).toBe("allowance");
  expect(matchingFailure(message, evidence, 70_000)).toBeNull();
  expect(matchingFailure("HTTP 403", evidence, 1000)).toBeNull();
  expect(matchingFailure("Assertion failed", evidence, 1000)).toBeNull();
  expect(matchingFailure(message, { ...evidence, status: 200 }, 1000)).toBeNull();
  expect(githubFailure(403, null)).toBeNull();
  expect(githubFailure(429, "1")).toBeNull();
  expect(githubFailure(503, "0")).toBe("github");
  expect(networkFailure({ cause: { code: "EAI_AGAIN" } })).toBe("network");
  expect(networkFailure({ code: "CERT_HAS_EXPIRED" })).toBeNull();
});

it("prints a single matching summary line without exposing unknown diagnostics", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-summary-"));
  const marker = join(dir, "reason");
  const summary = join(dir, "summary");
  try {
    for (const [reason, expected] of [
      ["allowance", "environment failure (GitHub API allowance exhausted)"],
      ["github", "environment failure (GitHub 5xx)"],
      ["network", "environment failure (runner network)"],
      ["unexpected private text", "product/test failure"],
    ] as const) {
      writeFileSync(marker, reason);
      writeFileSync(summary, "");
      const line = execFileSync("bash", ["deploy/ci/report-release-failure.sh", marker],
        { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary } });
      expect(line).toBe(`Hosted release cell failed — ${expected}\n`);
      expect(readFileSync(summary, "utf8")).toBe(line);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
