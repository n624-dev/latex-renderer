import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { type Unstable_Config, unstable_readConfig } from "wrangler";
import gateway from "../apps/gateway-worker/src/index.js";
import { desiredLatexRoutes } from "../deploy/scripts/sync-cloudflare-tunnel-config.mjs";
import { desiredPublicWorkerPatterns } from "../deploy/scripts/sync-public-worker-routes.mjs";
import { gatewayRoutes } from "../packages/gateway-core/src/index.js";
import { publicRoutingCases } from "./fixtures/public-routing.js";

const hostname = "latex.example.com";
const config = unstable_readConfig({
  config: fileURLToPath(
    new URL("../apps/gateway-worker/wrangler.example.jsonc", import.meta.url),
  ),
}) as Unstable_Config;
const gatewayPatterns = (config.routes ?? []).map((route) =>
  typeof route === "string" ? route : route.pattern,
);
const staticPatterns = desiredPublicWorkerPatterns(hostname);
const tunnel = desiredLatexRoutes(hostname, { passiveHealth: true });

function workerMatches(pattern: string, path: string): boolean {
  const url = hostname + path;
  return pattern.endsWith("*")
    ? url.startsWith(pattern.slice(0, -1))
    : url === pattern;
}

const originServices = new Map([
  ["unix:/run/latex-renderer-status/status.sock", "status"],
  ["http_status:404", "deny"],
  ["http://127.0.0.1:3100", "renderer"],
  ["http://127.0.0.1:3101", "web"],
  ["http://127.0.0.1:3102", "admin"],
  ["http://127.0.0.1:3104", "mcp"],
]);

describe("Cloudflare edge and Gateway routing", () => {
  it.each(publicRoutingCases)(
    "$method $path selects $cloudflare",
    async (fixture) => {
      const { path, method, cloudflare } = fixture;
      const matchingWorkers = [
        ...gatewayPatterns
          .filter((pattern) => workerMatches(pattern, path))
          .map(() => "gateway"),
        ...staticPatterns
          .filter((pattern) => workerMatches(pattern, path))
          .map(() => "static"),
      ];
      expect(matchingWorkers.length).toBeLessThanOrEqual(1);
      const { pathname } = new URL(path, `https://${hostname}`);
      const origin = tunnel.find(
        ({ path: pattern }) =>
          pattern === undefined || new RegExp(pattern).test(pathname),
      );
      expect(
        matchingWorkers[0] ?? originServices.get(origin?.service ?? ""),
      ).toBe(cloudflare);
      if (cloudflare === "gateway" && "gatewayStatus" in fixture) {
        const privateFetch = vi.fn<typeof fetch>();
        const response = await gateway.request(
          path,
          { method },
          { INTERNAL_API: { fetch: privateFetch } },
        );
        expect(response.status).toBe(fixture.gatewayStatus);
        expect(response.headers.get("Cache-Control")).toContain("no-store");
        expect(privateFetch).not.toHaveBeenCalled();
      }
    },
  );

  it("covers every canonical Gateway Core path with exactly one Worker pattern and no unused patterns", () => {
    const used = new Set<string>();
    for (const { path } of gatewayRoutes) {
      const concrete = path.replace(
        /\{(project|revision|job)Id\}/g,
        (_, kind: string) => `${kind}_${"a".repeat(32)}`,
      );
      const matches = gatewayPatterns.filter((pattern) =>
        workerMatches(pattern, concrete),
      );
      expect(matches, concrete).toHaveLength(1);
      matches.forEach((pattern) => used.add(pattern));
      expect(
        staticPatterns.some((pattern) => workerMatches(pattern, concrete)),
        concrete,
      ).toBe(false);
    }
    expect([...used].sort()).toEqual([...gatewayPatterns].sort());
    expect(config.workers_dev).toBe(false);
    expect(config.routes).toEqual(
      gatewayPatterns.map((pattern) => ({ pattern, zone_name: "example.com" })),
    );
    expect(config.vpc_services).toEqual([
      expect.objectContaining({ binding: "INTERNAL_API" }),
    ]);
  });
});
