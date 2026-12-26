import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { compareReleaseVersions } from "../scripts/release-version.mjs";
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
// Standalone smoke scripts are CI clients. Scope CA trust to their child Node
// processes while production services use their installed trust configuration.
export const standaloneSmokeArgs = [
  "NODE_USE_SYSTEM_CA=1",
  "/bin/sh",
  "/opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh",
];

export function standaloneEnvironment(template) {
  const environment = template.replaceAll("latex.example.com", ciHostname);
  // Use the production boundary, not a CI exception for placeholder values.
  validateProfileValues(parseEnvironmentFile(environment));
  return environment;
}

export function standaloneProxy(template) {
  return template
    .replace(
      /^(\s*listen\s+)(80|443)(?=[\s;])/gm,
      (_, prefix, port) => `${prefix}127.0.0.1:${port}`,
    )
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
const firstGatewayRoutesVersion = `${[1, 7, 3].join(".")}-rc.1`;
// Both the transition and subsequent releases carry this v1.7.3 route set.
// The retained proxy remains the original predecessor's on each hop.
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
      /^\s*location\s+(=|\^~)\s+(\/api\/[^\s{]+)\s*\{([^{}]*)\}/gm,
    ),
  )
    .filter(([, , , directives]) =>
      /(?:^|;)\s*proxy_pass\s+http:\/\/127\.0\.0\.1:3105\s*;/.test(directives),
    )
    .map(([, modifier, path]) => ({
      key: `${modifier} ${path}`,
      matches: (urlPath) =>
        modifier === "=" ? urlPath === path : urlPath.startsWith(path),
    }));
}

export async function verifyPredecessorProxyRoutes(
  predecessorProxy,
  releaseProxy,
  { predecessorVersion, releaseVersion },
  request = globalThis.fetch,
) {
  const before = gatewayLocations(predecessorProxy);
  const after = gatewayLocations(releaseProxy);
  const expectedRoutes = (version) =>
    compareReleaseVersions(version, firstGatewayRoutesVersion) >= 0
      ? gatewayRouteProbes
      : [];
  const expectedBefore = expectedRoutes(predecessorVersion);
  const expectedAfter = expectedRoutes(releaseVersion);
  const pathOnly = ([, route]) => route.split("?", 1)[0];
  const routed = (locations) =>
    gatewayRouteProbes.filter((operation) =>
      locations.some(({ matches }) => matches(pathOnly(operation))),
    );
  for (const [locations, expected, version] of [
    [before, expectedBefore, predecessorVersion],
    [after, expectedAfter, releaseVersion],
  ]) {
    assert.deepEqual(
      routed(locations),
      expected,
      `Nginx v${version} Gateway locations differ from the expected operations`,
    );
  }
  const probes = expectedAfter.filter(
    (operation) => !expectedBefore.includes(operation),
  );
  for (const location of after) {
    if (before.some(({ key }) => key === location.key)) continue;
    assert(
      probes.some((operation) => location.matches(pathOnly(operation))),
      `Missing predecessor HTTPS probe for ${location.key}`,
    );
  }
  for (const [method, path] of probes) {
    // A registered Gateway route rejects a missing key before validation or mutation.
    const response = await proxyRequest(request, path, { method });
    const text = await response.text();
    const context = `Predecessor proxy ${method} ${path}: HTTP ${response.status} forwarded=${response.headers.get("X-Latex-Renderer-Gateway-Forwarded") ?? "no"} ${text.slice(0, 200)}`;
    assert.equal(response.status, 401, context);
    assert.equal(JSON.parse(text)?.error?.code, "UNAUTHORIZED", context);
  }
}

function proxyRequest(request, path, init) {
  return request(`https://${ciHostname}${path}`, {
    ...init,
    redirect: "error",
    signal: globalThis.AbortSignal.timeout(15_000),
  });
}

export async function verifyPredecessorProxyContent(
  { token, archive, filePath, file },
  request = globalThis.fetch,
) {
  const auth = { Authorization: `Bearer ${token}` };
  async function json(path, status, init = {}) {
    const response = await proxyRequest(request, path, {
      ...init,
      headers: { ...auth, ...init.headers },
    });
    assert.equal(response.status, status, `Predecessor proxy JSON ${path}`);
    assert.match(
      response.headers.get("Content-Type") ?? "",
      /^application\/json(?:;|$)/i,
    );
    return response.json();
  }

  const environment = await json("/api/v1/environment", 200);
  assert(
    environment?.capabilities?.contractVersion === 2 &&
      typeof environment.capabilities.serverVersion === "string" &&
      environment.capabilities.serverVersion.length > 0,
    "Invalid Gateway capabilities response",
  );
  const check = await json("/api/v1/environment/packages/check", 200, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ names: ["amsmath"] }),
  });
  assert(
    Array.isArray(check?.packages) &&
      check.packages.length === 1 &&
      check.packages[0]?.name === "amsmath" &&
      typeof check.packages[0]?.available === "boolean",
    "Invalid Gateway package check response",
  );

  const ticket = await json("/api/v1/source-tickets", 201, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify({
      size: archive.length,
      sha256: createHash("sha256").update(archive).digest("hex"),
    }),
  });
  assert(/^source_[a-f0-9]{32}$/.test(ticket?.sourceId), "Missing Source ID");
  assert.equal(ticket.uploadRequired, true);
  assert(
    typeof ticket.uploadTicket === "string" && ticket.uploadTicket.length,
    "Missing Source upload ticket",
  );
  const uploadPath = `/api/v1/sources/${ticket.sourceId}/content`;
  assert(
    ticket.uploadUrl === `https://${ciHostname}${uploadPath}`,
    "Unexpected Source upload URL",
  );
  const upload = await proxyRequest(request, uploadPath, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ticket.uploadTicket}`,
      "Content-Type": "application/zip",
      "Content-Length": String(archive.length),
    },
    body: archive,
  });
  assert.equal(upload.status, 204, "Predecessor proxy Source upload");

  const base = `/api/v1/sources/downloads/${ticket.sourceId}`;
  for (const [path, bytes, type, filename] of [
    [`${base}/archive`, archive, "application/zip", `${ticket.sourceId}.zip`],
    [
      `${base}/file?path=${encodeURIComponent(filePath)}`,
      file,
      "application/octet-stream",
      filePath.split("/").at(-1),
    ],
  ]) {
    const response = await proxyRequest(request, path, { headers: auth });
    const digest = createHash("sha256").update(bytes).digest();
    const label = `Predecessor proxy Source download ${path}`;
    assert.equal(response.status, 200, label);
    for (const [header, value] of Object.entries({
      "Content-Type": type,
      "Content-Length": String(bytes.length),
      "X-Source-Download-Size": String(bytes.length),
      "Content-Digest": `sha-256=:${digest.toString("base64")}:`,
      "Content-Disposition": `attachment; filename="${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      ETag: `"${digest.toString("hex")}"`,
    })) {
      assert.equal(response.headers.get(header), value, `${label} ${header}`);
    }
    assert.match(
      response.headers.get("Cache-Control") ?? "",
      /\bno-store\b/,
      label,
    );
    assert(
      Buffer.from(await response.arrayBuffer()).equals(bytes),
      `${label} bytes differ`,
    );
  }
}

// The production dedicated ingress runs as the prepared API identity. The
// disposable historical-baseline proxy must use that same read boundary; a
// stock www-data worker cannot traverse sealed application release trees.
export function standaloneNginxIdentity(template) {
  if (!/^user\s+www-data\s*;$/m.test(template))
    throw new Error("Unexpected disposable Nginx worker identity");
  // The distribution's default site would still open wildcard HTTP listeners.
  return template
    .replace(/^user\s+www-data\s*;$/m, "user latex-renderer;")
    .replace(/^\s*include\s+\/etc\/nginx\/sites-enabled\/\*;$/m, "");
}
