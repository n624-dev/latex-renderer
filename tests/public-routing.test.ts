import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { movedGatewayRoutes } from "@latex-renderer/shared";
import { gatewayLocations } from "../deploy/ci/standalone-fixture.mjs";
import {
  gatewayIngressPaths,
  publicHealthPaths,
} from "../packages/server-setup-core/src/public-routing.mjs";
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
  return matchesPattern(pattern, hostname + path);
}

function matchesPattern(pattern: string, path: string): boolean {
  return pattern.endsWith("*")
    ? path.startsWith(pattern.slice(0, -1))
    : path === pattern;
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
        /\{(project|revision|job|source|font)Id\}/g,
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
it("an Nginx configuration installed by v1.7.2 already sends Job archives to the Gateway", () => {
  const config = readFileSync(
    new URL("fixtures/nginx-v1.7.2.conf", import.meta.url),
    "utf8",
  );
  const path = `/api/v1/job-tickets/job_${"0".repeat(32)}/archive`;
  const [longest] = [
    ...config.matchAll(/^\s*location \^~ (\S+) \{.*proxy_pass (\S+);/gm),
  ]
    .filter(([, prefix = ""]) => path.startsWith(prefix))
    .sort((left, right) => (right[1]?.length ?? 0) - (left[1]?.length ?? 0));
  expect(longest?.[2]).toBe("http://127.0.0.1:3105");
});

function caddyMatchers(template: string) {
  return new Map(
    [...template.matchAll(/^\s+@(\w+) path (.+)$/gm)].map(
      ([, name, patterns]) => [name, patterns?.split(/\s+/) ?? []],
    ),
  );
}

it("forwards every Gateway location added to any Standalone template since v1.7.2", () => {
  const read = (name: string) =>
    readFileSync(new URL(name, import.meta.url), "utf8");
  const nginx = (template: string) => {
    const routes = gatewayLocations(template).map(({ route }) => route);
    // The only named Gateway upstream is the passive health fallback.
    expect(template).toContain("location @latex_renderer_legacy_api_health");
    expect(
      template.match(/proxy_pass\s+http:\/\/127\.0\.0\.1:3105\b/g),
    ).toHaveLength(routes.length + 1);
    return [publicHealthPaths.api, ...routes];
  };
  const baseline = nginx(read("fixtures/nginx-v1.7.2.conf"));
  const expected = [...baseline, ...movedGatewayRoutes].sort();
  expect([...gatewayIngressPaths].sort()).toEqual(expected);
  expect(
    nginx(read("../deploy/reverse-proxy/nginx.conf.example")).sort(),
  ).toEqual(expected);

  const caddy = read("../deploy/reverse-proxy/Caddyfile.example");
  expect(caddy.match(/127\.0\.0\.1:3105\b/g)).toHaveLength(1);
  expect(caddy).toMatch(/reverse_proxy\s+@gateway\s+127\.0\.0\.1:3105\b/);
  expect(caddyMatchers(caddy).get("gateway")?.sort()).toEqual(expected);

  const apache = read("../deploy/reverse-proxy/apache.conf.example");
  const routes = apache
    .split("\n")
    .filter((line) => line.includes("127.0.0.1:3105"))
    .flatMap((line) => {
      const prefix = /^\s*ProxyPass\s+(\S+)/.exec(line)?.[1];
      if (prefix)
        return prefix.endsWith("/") ? [prefix + "*"] : [prefix, prefix + "/*"];
      // Expand the anchored alternatives used by the shipped ProxyPassMatch rules.
      const alternatives =
        /^\s*ProxyPassMatch\s+"\^\(\/api\/v1\/\((.+)\)\)\$"/.exec(line)?.[1];
      if (!alternatives) throw new Error(`Unrecognized Gateway rule: ${line}`);
      return alternatives.split("|").flatMap((part) => {
        const path = "/api/v1/" + part.replace("(?:/.*)?", "");
        return part.endsWith("(?:/.*)?") ? [path, path + "/*"] : [path];
      });
    });
  expect(routes.sort()).toEqual(expected);
});

describe("shipped Caddy and Apache Source routing", () => {
  const source = `source_${"0".repeat(32)}`;
  const prefix = `/api/v1/sources/downloads/${source}`;
  const paths = [
    ["/api/v1/fonts?pageSize=2", "3105"],
    ["/api/v1/fonts/import", "3105"],
    [prefix + "/archive", "3105"],
    [prefix + "/file?path=%E7%AB%A0%2Fpart%20%2B%23.tex", "3105"],
    [`/api/v1/sources/${source}/content`, "3100"],
    [
      `/api/v1/job-tickets/job_${"0".repeat(32)}/archive?includeSource=true`,
      "3105",
    ],
  ] as const;

  it.each(paths)("Caddy sends %s to %s with the original URI", (path, port) => {
    const template = readFileSync(
      new URL("../deploy/reverse-proxy/Caddyfile.example", import.meta.url),
      "utf8",
    );
    const url = new URL(path, "https://latex.example.com");
    const matchers = caddyMatchers(template);
    const rule = [
      ...template.matchAll(/^\s+reverse_proxy (?:@(\w+) )?(\S+) \{/gm),
    ].find(
      ([, name]) =>
        name === undefined ||
        matchers
          .get(name)
          ?.some((pattern) => matchesPattern(pattern, url.pathname)),
    );
    expect(template).not.toMatch(/^\s*(?:rewrite|uri|handle_path)\b/m);
    // A matcher only selects the upstream. reverse_proxy passes the URI through.
    expect(`http://${rule?.[2] ?? ""}${url.pathname}${url.search}`).toBe(
      `http://127.0.0.1:${port}${path}`,
    );
  });

  it.each(paths)(
    "Apache sends %s to %s with the original URI",
    (path, port) => {
      const template = readFileSync(
        new URL("../deploy/reverse-proxy/apache.conf.example", import.meta.url),
        "utf8",
      );
      const url = new URL(path, "https://latex.example.com");
      let selected: string | undefined;
      for (const [
        ,
        kind,
        quoted,
        unquoted,
        target,
        options,
      ] of template.matchAll(
        /^\s+(ProxyPassMatch|ProxyPass) (?:"([^"]+)"|(\S+)) "?([^"\s]+)"?([^\r\n]*)/gm,
      )) {
        const match = quoted ?? unquoted ?? "";
        if (target === undefined) continue;
        if (kind === "ProxyPassMatch") {
          const pattern = new RegExp(match);
          if (!pattern.test(url.pathname)) continue;
          selected = url.pathname.replace(pattern, target);
        } else {
          if (!url.pathname.startsWith(match)) continue;
          selected = target + url.pathname.slice(match.length);
        }
        expect(options?.trim()).toBe("nocanon");
        break;
      }
      expect(`${selected ?? ""}${url.search}`).toBe(
        `http://127.0.0.1:${port}${path}`,
      );
    },
  );
});
