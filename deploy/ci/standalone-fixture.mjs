import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  parseEnvironmentFile,
  validateProfileValues,
} from "../scripts/validate-production-profile.mjs";

// Resolved only by the disposable runner's /etc/hosts; not a public DNS name.
export const ciHostname = "latex-renderer-ci.test";
export const ciCertificate =
  "/usr/local/share/ca-certificates/latex-renderer-ci.crt";
export const ciPrivateKey = "/etc/latex-renderer/ci/tls.key";
export const ciProxyPath = "/etc/nginx/conf.d/latex-renderer-ci.conf";

export function standaloneEnvironment(template) {
  const environment =
    template.replaceAll("latex.example.com", ciHostname) +
    `\nNODE_EXTRA_CA_CERTS=${ciCertificate}\n`;
  // Use the production boundary, not a CI exception for placeholder values.
  validateProfileValues(parseEnvironmentFile(environment));
  return environment;
}

export function standaloneProxy(template) {
  return template
    .replace(
      "/etc/letsencrypt/live/latex.example.com/fullchain.pem",
      ciCertificate,
    )
    .replace(
      "/etc/letsencrypt/live/latex.example.com/privkey.pem",
      ciPrivateKey,
    )
    .replaceAll("latex.example.com", ciHostname);
}

export async function readStandaloneProxy(source) {
  return standaloneProxy(
    await readFile(
      join(source, "deploy/reverse-proxy/nginx.conf.example"),
      "utf8",
    ),
  );
}

export async function applyWithPredecessorProxy(
  proxy,
  apply,
  proxyPath = ciProxyPath,
) {
  // Exercise the operator who retains the installed configuration across both hops.
  assert.equal(
    await readFile(proxyPath, "utf8"),
    proxy,
    "External proxy must use the predecessor configuration before apply",
  );
  await apply();
  assert.equal(
    await readFile(proxyPath, "utf8"),
    proxy,
    "Apply changed the predecessor external proxy configuration",
  );
}

const sourceId = `source_${"0".repeat(32)}`;
const gatewayRouteProbes = [
  ["GET", "/api/v1/environment"],
  ["GET", "/api/v1/environment/profiles"],
  ["POST", "/api/v1/environment/fonts/check"],
  ["GET", "/api/v1/environment/fonts/search"],
  ["POST", "/api/v1/environment/packages/check"],
  ["GET", "/api/v1/environment/packages/search"],
  ["POST", "/api/v1/environment/requirements/check"],
  ["POST", "/api/v1/environment/requirements/probe"],
  ["POST", "/api/v1/pdf-inspections/compare"],
  ["GET", `/api/v1/sources/downloads/${sourceId}/archive`],
  ["GET", `/api/v1/sources/downloads/${sourceId}/file?path=main.tex`],
];

function gatewayLocations(proxy) {
  return Array.from(
    proxy.matchAll(
      /^\s*location (=|\^~) (\/api\/[^\s]+) \{[^{}]*proxy_pass http:\/\/127\.0\.0\.1:3105;/gm,
    ),
    ([, modifier, path]) => ({
      key: `${modifier} ${path}`,
      matches: (urlPath) =>
        modifier === "=" ? urlPath === path : urlPath.startsWith(path),
    }),
  );
}

export async function verifyPredecessorProxyRoutes(
  predecessorProxy,
  releaseProxy,
  request = globalThis.fetch,
) {
  const before = gatewayLocations(predecessorProxy);
  const after = gatewayLocations(releaseProxy);
  for (const location of after) {
    if (before.some(({ key }) => key === location.key)) continue;
    const probes = gatewayRouteProbes.filter(([, route]) => {
      const path = route.split("?", 1)[0];
      return (
        location.matches(path) && !before.some(({ matches }) => matches(path))
      );
    });
    assert(probes.length, `Missing predecessor HTTPS probe for ${location.key}`);
    for (const [method, path] of probes) {
      // A registered Gateway route rejects a missing key before validation or mutation.
      const response = await request(`https://${ciHostname}${path}`, {
        method,
        redirect: "error",
        signal: globalThis.AbortSignal.timeout(15_000),
      });
      assert.equal(response.status, 401, `Predecessor proxy ${method} ${path}`);
      assert.equal(
        (await response.json())?.error?.code,
        "UNAUTHORIZED",
        `Predecessor proxy ${method} ${path}`,
      );
    }
  }
}

// The production dedicated ingress runs as the prepared API identity. The
// disposable historical-baseline proxy must use that same read boundary; a
// stock www-data worker cannot traverse sealed application release trees.
export function standaloneNginxIdentity(template) {
  if (!/^user\s+www-data\s*;$/m.test(template))
    throw new Error("Unexpected disposable Nginx worker identity");
  return template.replace(/^user\s+www-data\s*;$/m, "user latex-renderer;");
}
