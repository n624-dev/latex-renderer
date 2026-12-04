import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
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

export function managedIngressFixtureEnvironment(contents) {
  const review = fixtureReview();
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

export function verifyRetainedIngressRateLimit(run) {
  // Use separate loopback peers to exercise the forwarded client boundary
  // without consuming the authenticated smoke test's budget.
  const burst = (peer, count) => {
    const args = [
      "--silent",
      "--show-error",
      "--max-time",
      "5",
      "--interface",
      peer,
      "--noproxy",
      "*",
      "--resolve",
      `${ciHostname}:443:127.0.0.1`,
      "--write-out",
      "\n%{http_code}\n",
    ];
    for (let n = 0; n < count; n++)
      args.push(`https://${ciHostname}/api/v1/environment`);
    const lines = run("/usr/bin/curl", args, {
      encoding: "utf8",
      stdio: "pipe",
      timeout: 15_000,
    })
      .trim()
      .split("\n");
    assert.equal(lines.length, 2 * count);
    return Array.from({ length: count }, (_, index) => ({
      code: JSON.parse(lines[index * 2]).error?.code,
      status: Number(lines[index * 2 + 1]),
    }));
  };
  const responses = burst("127.0.0.2", 32);
  assert.deepEqual(responses[0], { code: "UNAUTHORIZED", status: 401 });
  assert(
    responses.some(
      ({ status, code }) => status === 429 && code === "RATE_LIMITED",
    ),
    "Retained setup-managed ingress did not receive a Renderer 429",
  );
  assert.deepEqual(burst("127.0.0.3", 1), [
    { code: "UNAUTHORIZED", status: 401 },
  ]);
}
