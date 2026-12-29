import { createHash, randomInt } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer as secureServer } from "node:https";
import type { Server } from "node:net";
import {
  getCACertificates,
  setDefaultCACertificates,
  TLSSocket,
} from "node:tls";
import { afterEach, expect, it, vi } from "vitest";
import { startNginx } from "./helpers/fixture-server.js";
import { planIngressCandidate } from "../packages/server-setup-core/src/ingress-nginx.mjs";
import { gatewayRoute } from "../packages/gateway-core/src/index.js";
import { probeIngressCandidate } from "../deploy/scripts/ingress-candidate-probe.mjs";
import { signedIngressTlsFixture } from "./fixtures/server-ingress.js";

const automatic = {
  format: 1,
  mode: "standalone",
  publicOrigin: "https://10-0-0-2.lan.example:8443",
  accessScope: "lan",
  tlsProvider: "automatic",
  listenAddress: "10.0.0.2",
  allowedNetworks: ["10.0.0.0/24"],
  lanHttps: {
    format: 1,
    issuerId: "local",
    termsAccepted: true,
    provider: {
      format: 1,
      provider: "akebi-local-acme",
      serverOrigin: "https://ca.example",
      lanDomain: "lan.example",
      address: "10.0.0.2",
      port: 8443,
      keylessFallback: false,
    },
  },
};
const local = {
  format: 1,
  mode: "standalone",
  publicOrigin: "https://localhost:8443",
  accessScope: "local",
  tlsProvider: "custom",
  listenAddress: "127.0.0.1",
};
const host = "127.0.0.1";
const servers: Server[] = [];
async function listen(server: Server) {
  servers.push(server);
  for (let attempt = 0; attempt < 10; attempt++) {
    const port = randomInt(49152, 65536);
    try {
      server.listen(port, host);
      await once(server, "listening");
      return {
        host,
        port,
        signal: AbortSignal.timeout(10000),
        assertOwned: () => {
          if (!server.listening) throw new Error("Fixture stopped");
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    }
  }
  throw new Error("No candidate fixture port");
}
afterEach(async () => {
  vi.useRealTimers();
  for (const server of servers.splice(0)) {
    if (server.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const markerHeader = "X-Latex-Renderer-Standalone-Gateway";
const peer = "x-latex-renderer-lan-peer";
function fixture(authority: string, fault = "") {
  const seen: IncomingMessage[] = [];
  let diagnostic = 0;
  let ordinary = 0;
  const respond = (req: IncomingMessage, res: ServerResponse) => {
    seen.push(req);
    const path = req.url ?? "";
    function deny(code: number) {
      res.setHeader("Strict-Transport-Security", "max-age=63072000");
      res.writeHead(code).end(`<html><title>${code} Error</title></html>`);
    }
    if (
      !(req.socket instanceof TLSSocket) &&
      req.headers[peer] !== automatic.listenAddress &&
      fault !== "spoof"
    )
      return deny(403);
    if (req.headers.host !== authority && fault !== "host") return deny(421);
    if (path.startsWith("/mcp/relay/local-")) {
      if (fault === "relay")
        return res.writeHead(404).end('{"error":"upstream"}');
      return deny(404);
    }
    res.setHeader("Content-Type", "application/json");
    if (path === "/api/v1/health") {
      if (fault === "hang") return;
      if (fault === "redirect")
        return res.writeHead(302, { Location: "/redirected" }).end();
      if (fault === "oversize")
        return res.end(" ".repeat(16385) + '{"status":"ok"}');
      if (fault === "truncated") res.setHeader("Content-Length", "100");
      return res.end(
        fault === "health" ? '{"status":"down"}' : '{"status":"ok"}',
      );
    }
    const route = gatewayRoute(path, req.method ?? "");
    if (typeof route !== "object") return deny(404);
    const reserved = req.headers.authorization === "LatexRendererRouteProbe";
    if (reserved) diagnostic++;
    else if (req.headers.authorization === undefined) ordinary++;
    else return deny(404);
    if ((fault === "refill" || fault === "ignored refill") && diagnostic === 11)
      vi.advanceTimersByTime(1000);
    if (fault === "full refill" && diagnostic === 11)
      vi.advanceTimersByTime(10000);
    if (fault === "slow" && ordinary === 1) vi.advanceTimersByTime(500);
    const capacity = fault === "early" ? 20 : fault === "refill" ? 23 : 21;
    if (
      fault !== "nginx" &&
      fault !== "unlimited" &&
      fault !== "full refill" &&
      ((reserved && diagnostic > capacity) ||
        (fault === "shared" && ordinary === 2))
    ) {
      if (fault === "upstream")
        return res.writeHead(429).end('{"error":"RATE_LIMITED"}');
      res.setHeader("Server", "nginx");
      res.setHeader("Content-Type", "text/html");
      res.setHeader("Strict-Transport-Security", "max-age=63072000");
      if (fault === "marked") res.setHeader(markerHeader, "upstream");
      return res
        .writeHead(429)
        .end(
          "<title>429 Too Many Requests</title><h1>429 Too Many Requests</h1>",
        );
    }
    const requestId = req.headers["x-request-id"];
    if (typeof requestId !== "string") return deny(400);
    const marker = createHash("sha256")
      .update(`${req.method ?? ""} ${path}`)
      .digest("hex");
    if (fault === "forwarded" || fault === "mixed")
      res.setHeader("X-Latex-Renderer-Gateway-Forwarded", "1");
    if (fault !== "absent" && fault !== "forwarded")
      res.setHeader(
        markerHeader,
        fault === "duplicate"
          ? [marker, marker]
          : fault === "marker"
            ? "wrong"
            : marker,
      );
    res.setHeader("X-Request-Id", fault === "stale" ? "stale" : requestId);
    res.writeHead(fault === "status" ? 403 : 401);
    res.end(
      JSON.stringify({
        error: {
          code: fault === "code" ? "OTHER" : "UNAUTHORIZED",
          message: "Bearer API key is required",
          requestId: fault === "body" ? "wrong" : requestId,
        },
      }),
    );
  };
  return { respond, seen };
}

it("uses fresh private HTTP connections and proves the automatic LAN handoff", async () => {
  const { respond, seen } = fixture("10-0-0-2.lan.example:8443");
  await probeIngressCandidate(automatic, await listen(createServer(respond)));
  expect(seen.slice(0, 4).map((r) => r.headers[peer])).toEqual([
    undefined,
    undefined,
    "192.0.2.1",
    "10.0.0.2",
  ]);
  expect(seen[1]?.headers["x-forwarded-for"]).toBe("10.0.0.2");
  expect(seen[3]?.headers["x-forwarded-for"]).toBe("192.0.2.1");
  expect(
    seen
      .filter((r) => r.headers.host !== "10-0-0-2.lan.example:8443")
      .map((r) => r.headers.host),
  ).toEqual(["wrong.invalid"]);
  expect(new Set(seen.map((r) => r.socket)).size).toBe(seen.length);
  expect(seen.map((r) => r.url)).toEqual(
    expect.arrayContaining([
      "/mcp/relay/local-revoke",
      "/mcp/relay/local-operation",
      "/mcp/relay/local-download",
      "/api/v1/environment",
      "/api/v1/environment/profiles",
      "/api/v1/fonts",
      "/api/v1/projects",
    ]),
  );
  const gateway = seen.filter((r) => r.headers.authorization);
  expect(gateway).toHaveLength(22);
  expect(new Set(gateway.map((r) => r.headers["x-request-id"])).size).toBe(22);
  const extra = seen.slice(8 + 11);
  expect(extra).toHaveLength(13);
  for (const req of extra) {
    expect(req.method).toBe("GET");
    expect(req.url).toBe("/api/v1/environment");
    expect(req.headers[peer]).toBe(automatic.listenAddress);
  }
  expect(extra.slice(-2).map((r) => r.headers.authorization)).toEqual([
    undefined,
    undefined,
  ]);
  expect(
    seen.every((r) => r.headers.connection === "close" && !r.headers.cookie),
  ).toBe(true);
});

it.each([
  "spoof",
  "host",
  "relay",
  "health",
  "redirect",
  "oversize",
  "truncated",
  "forwarded",
  "mixed",
  "duplicate",
  "absent",
  "marker",
  "stale",
  "body",
  "status",
  "code",
])("rejects %s evidence", async (fault) => {
  const { respond, seen } = fixture("10-0-0-2.lan.example:8443", fault);
  await expect(
    probeIngressCandidate(automatic, await listen(createServer(respond))),
  ).rejects.toThrow(
    fault === "oversize"
      ? "Candidate request failed"
      : /Candidate|candidate|Nginx/,
  );
  expect(seen.map((r) => r.url)).not.toContain("/redirected");
});

it("aborts an in-flight request and sends no subsequent probes", async () => {
  const controller = new AbortController();
  const { respond, seen } = fixture("10-0-0-2.lan.example:8443", "hang");
  const target = await listen(
    createServer((req, res) => {
      respond(req, res);
      if (req.headers[peer] === "10.0.0.2") controller.abort();
    }),
  );
  await expect(
    probeIngressCandidate(automatic, { ...target, signal: controller.signal }),
  ).rejects.toThrow();
  expect(seen).toHaveLength(4);
});

it("requires trusted TLS and verifies the reviewed name even on wrong Host", async () => {
  const tls = signedIngressTlsFixture();
  const trust = getCACertificates("default");
  try {
    const { respond, seen } = fixture("localhost:8443");
    const target = await listen(
      secureServer({ key: tls.key, cert: tls.certificate }, respond),
    );
    await expect(probeIngressCandidate(local, target)).rejects.toThrow();
    setDefaultCACertificates([...trust, tls.ca.toString()]);
    for (const name of ["wrong.invalid", "127.0.0.2"]) {
      await expect(
        probeIngressCandidate(
          { ...local, publicOrigin: `https://${name}:8443` },
          target,
        ),
      ).rejects.toThrow();
    }
    expect(seen).toHaveLength(0);
    await probeIngressCandidate(local, target);
    expect(seen.map((r) => r.headers.host)).toContain("wrong.invalid");
    expect(
      seen.every(
        (r) =>
          r.socket instanceof TLSSocket && r.socket.servername === "localhost",
      ),
    ).toBe(true);
    expect(new Set(seen.map((r) => r.socket)).size).toBe(seen.length);
  } finally {
    setDefaultCACertificates(trust);
    tls.cleanup();
  }
});

it("refuses endpoints outside the generated candidate plan", async () => {
  for (const [address, port] of [
    ["localhost", 50000],
    ["::1", 50000],
    ["127.0.0.1", 3180],
    ["127.0.0.1", 65536],
  ] as const)
    await expect(
      probeIngressCandidate(automatic, {
        host: address,
        port,
        signal: AbortSignal.timeout(500),
        assertOwned: vi.fn(),
      }),
    ).rejects.toThrow(/loopback mismatch|high port/);
});

it("terminates a stalled HTTP response within the per-request deadline", async () => {
  const { respond, seen } = fixture("10-0-0-2.lan.example:8443", "hang");
  const target = await listen(createServer(respond));
  await expect(probeIngressCandidate(automatic, target)).rejects.toThrow(
    "Candidate request failed",
  );
  expect(target.signal.aborted).toBe(false);
  expect(seen).toHaveLength(4);
});

it("counts two refills during the original route checks", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  const { respond, seen } = fixture("10-0-0-2.lan.example:8443", "refill");
  await probeIngressCandidate(automatic, await listen(createServer(respond)));
  expect(seen.filter((r) => r.headers.authorization)).toHaveLength(24);
});

it.each([
  ["early", "Premature candidate rate limit", 21],
  ["ignored refill", "Premature candidate rate limit", 22],
  ["unlimited", "Missing candidate diagnostic limit", 22],
  ["full refill", "Missing candidate diagnostic limit", 39],
  ["shared", "Unexpected candidate routing evidence", 24],
  ["upstream", "Expected a local Nginx denial", 22],
  ["marked", "Unexpected candidate routing evidence", 22],
  ["slow", "Ambiguous candidate quota separation", 23],
] as const)("stops on %s quota evidence", async (fault, error, count) => {
  vi.useFakeTimers({ toFake: ["performance"] });
  const { respond, seen } = fixture("10-0-0-2.lan.example:8443", fault);
  await expect(
    probeIngressCandidate(automatic, await listen(createServer(respond))),
  ).rejects.toThrow(error);
  expect(seen).toHaveLength(8 + count);
});

it.each(["cancel", "replacement"])(
  "stops the burst immediately on %s",
  async (fault) => {
    const { respond, seen } = fixture("10-0-0-2.lan.example:8443");
    const target = await listen(createServer(respond));
    const controller = new AbortController();
    let checks = 0;
    await expect(
      probeIngressCandidate(automatic, {
        ...target,
        signal: controller.signal,
        assertOwned() {
          if (++checks !== 3) return;
          if (fault === "replacement") throw new Error("Listener changed");
          controller.abort();
        },
      }),
    ).rejects.toThrow();
    expect(seen).toHaveLength(8 + 11 + 2);
  },
);

it.runIf(process.env.CI === "true")(
  "checks the generated diagnostic and ordinary zones against private Nginx",
  async () => {
    // The fixture upstream never generates a 429. Only Nginx can reject a request.
    const { respond, seen } = fixture("10-0-0-2.lan.example:8443", "nginx");
    const upstream = await listen(createServer(respond));
    const root = mkdtempSync(join(tmpdir(), "candidate-rate-"));
    try {
      // The fixture helper retries collisions in 16000..29999. Shift those
      // ports into the private candidate range on every retry.
      const { child, port } = await startNginx(root, (base) => {
        const plan = planIngressCandidate(automatic, base + 34000);
        const config = plan.nginx
          .replaceAll(plan.directory, root)
          .replace(root + "/nginx.pid", root + "/pid")
          .replaceAll(
            /http:\/\/127\.0\.0\.1:310[0-5]|http:\/\/unix:\/run\/latex-renderer-status\/status\.sock/g,
            `http://127.0.0.1:${upstream.port}`,
          );
        for (const match of config.matchAll(/proxy_pass ([^;]+);/g))
          expect(match[1]).toBe(`http://127.0.0.1:${upstream.port}`);
        writeFileSync(
          join(root, "nginx.conf"),
          "daemon off; master_process off;\n" + config,
        );
      });
      try {
        await probeIngressCandidate(automatic, {
          host,
          port: port + 34000,
          signal: AbortSignal.timeout(15000),
          assertOwned() {
            if (child.exitCode !== null || child.signalCode !== null)
              throw new Error("Nginx exited");
          },
        });
        expect(
          seen.filter((r) => r.headers.authorization).length,
        ).toBeGreaterThanOrEqual(21);
        expect(
          seen.slice(-2).map((r) => [r.method, r.url, r.headers.authorization]),
        ).toEqual([
          ["GET", "/api/v1/environment", undefined],
          ["GET", "/api/v1/environment", undefined],
        ]);
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = once(child, "exit");
          child.kill("SIGTERM");
          const force = setTimeout(() => child.kill("SIGKILL"), 1000);
          try {
            await exited;
          } finally {
            clearTimeout(force);
          }
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
