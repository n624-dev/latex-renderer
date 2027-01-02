import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { Agent, get } from "node:https";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  SERVER_INGRESS_TLS_PATHS,
  wrapManagedIngressNginx,
} from "../../packages/server-setup-core/src/ingress-nginx.mjs";
import { serverIngressReviewEnvironment } from "../../packages/server-setup-core/src/ingress-review.mjs";
import {
  ciCertificate,
  ciHostname,
  ciPrivateKey,
} from "./standalone-fixture.mjs";

export const managedIngressPath = "/etc/latex-renderer/ingress-nginx.conf";

function fixtureReview() {
  return {
    format: 1,
    mode: "standalone",
    publicOrigin: `https://${ciHostname}`,
    accessScope: "local",
    tlsProvider: "custom",
    listenAddress: "127.0.0.1",
  };
}

export function managedIngressFixtureEnvironment(
  contents,
  port = "",
  input = fixtureReview(),
) {
  const review = { ...input, publicOrigin: input.publicOrigin + port };
  const values = serverIngressReviewEnvironment(review);
  for (const name of ["PUBLIC_ORIGIN", "RENDERER_PUBLIC_URL", "ADMIN_API_URL"])
    values.set(name, review.publicOrigin);
  const lines = contents
    .trimEnd()
    .split("\n")
    .filter((line) => !values.has(line.split("=", 1)[0]));
  for (const [key, value] of values) lines.push(`${key}=${value}`);
  return lines.join("\n") + "\n";
}

export async function installPredecessorManagedIngress(
  source,
  run,
  { environmentPath },
) {
  const { renderServerIngressNginx } = await import(
    pathToFileURL(
      join(source, "packages/server-setup-core/src/ingress-nginx.mjs"),
    )
  );
  const review = fixtureReview();
  await writeFile(
    environmentPath,
    managedIngressFixtureEnvironment(await readFile(environmentPath, "utf8")),
  );
  const config = wrapManagedIngressNginx(renderServerIngressNginx(review));
  for (const [from, to] of [
    [ciCertificate, SERVER_INGRESS_TLS_PATHS.certificate],
    [ciPrivateKey, SERVER_INGRESS_TLS_PATHS.privateKey],
  ])
    run("/usr/bin/install", [
      "-o",
      "root",
      "-g",
      "latex-renderer",
      "-m",
      "0440",
      from,
      to,
    ]);
  run("/usr/bin/install", [
    "-d",
    "-o",
    "latex-renderer",
    "-g",
    "latex-renderer",
    "-m",
    "0750",
    "/var/lib/latex-renderer/ingress",
  ]);
  await writeFile(managedIngressPath, config, { mode: 0o640, flag: "wx" });
  run("/usr/bin/chown", ["root:latex-renderer", managedIngressPath]);
  run("/usr/bin/systemctl", ["stop", "nginx.service"]);
  run("/usr/local/bin/node", [
    "/opt/latex-renderer/current/deploy/scripts/http-services.mjs",
    "restart",
    "latex-renderer-api.service",
    "latex-renderer-internal-api.service",
    "latex-renderer-admin-api.service",
    "latex-renderer-web.service",
    "latex-renderer-remote-mcp.service",
  ]);
  run("/usr/bin/systemctl", ["start", "latex-renderer-ingress.service"]);
  return config;
}

export async function assertRetainedManagedIngress(config) {
  assert.equal(
    await readFile(managedIngressPath, "utf8"),
    config,
    "Application update changed the v1.7.2 setup-managed ingress",
  );
}

function probe(agent, path) {
  return new Promise((resolve, reject) => {
    const request = get(
      `https://${ciHostname}${path}`,
      { agent, signal: globalThis.AbortSignal.timeout(5000) },
      async (response) => {
        try {
          const chunks = [];
          for await (const chunk of response) chunks.push(chunk);
          resolve({
            status: response.statusCode,
            forwarded: response.headers["x-latex-renderer-gateway-forwarded"],
            retryAfter: response.headers["retry-after"],
            code: JSON.parse(Buffer.concat(chunks).toString("utf8")).error
              ?.code,
          });
        } catch (error) {
          reject(error);
        }
      },
    );
    request.once("error", reject);
  });
}

export async function verifyRetainedProxyRateLimit({ sharedBudget }) {
  // Reuse TLS connections. The predecessor proxies overwrite the client-IP
  // header with these distinct peers, while their Renderer socket peer is shared.
  const client = new Agent({ keepAlive: true, localAddress: "127.0.0.2" });
  const other = new Agent({ keepAlive: true, localAddress: "127.0.0.3" });
  const path = "/api/v1/environment";
  const allowed = {
    status: 401,
    forwarded: "1",
    retryAfter: undefined,
    code: "UNAUTHORIZED",
  };
  const limited = {
    status: 429,
    forwarded: "1",
    retryAfter: "1",
    code: "RATE_LIMITED",
  };
  try {
    for (const agent of [client, other])
      assert.equal((await probe(agent, "/api/v1/health")).status, 200);
    const start = performance.now();
    assert.deepEqual(await probe(client, path), allowed);
    const firstResponse = performance.now();
    for (let count = 1; count < 21; count++)
      assert.deepEqual(
        await probe(client, path),
        allowed,
        `Burst request ${count + 1}`,
      );
    assert.deepEqual(await probe(client, path), limited, "Burst request 22");

    assert.deepEqual(
      await probe(other, path),
      sharedBudget ? limited : allowed,
      sharedBudget
        ? "Other client shares the socket budget"
        : "Separate client budget",
    );
    assert.deepEqual(
      await probe(client, path),
      limited,
      "Original client still limited",
    );
    assert(
      performance.now() < start + 500,
      "Burst must finish before the first refill",
    );

    await setTimeout(Math.ceil(firstResponse + 500 - performance.now()));
    assert.deepEqual(
      await probe(sharedBudget ? other : client, path),
      allowed,
      "One request refilled",
    );
    assert.deepEqual(
      await probe(client, path),
      limited,
      "Refill permits exactly one request",
    );
    assert(
      performance.now() < start + 1000,
      "Refill check must finish before the second refill",
    );
  } finally {
    client.destroy();
    other.destroy();
  }
}
