import assert from "node:assert/strict";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL, URL } from "node:url";
import {
  SERVER_INGRESS_TLS_PATHS,
  wrapManagedIngressNginx,
} from "../../packages/server-setup-core/src/ingress-nginx.mjs";
import { serverIngressReviewEnvironment } from "../../packages/server-setup-core/src/ingress-review.mjs";
import {
  gatewayIngressPaths,
  publicHealthPaths,
} from "../../packages/server-setup-core/src/public-routing.mjs";
import {
  managedIngressBackup,
  managedIngressPath,
} from "../scripts/managed-ingress-update.mjs";
import {
  ciCertificate,
  ciHostname,
  ciPrivateKey,
  verifyPredecessorProxyRoutes,
} from "./standalone-fixture.mjs";

const proxyOrigin = `https://${ciHostname}`;
export const managedOrigin = `${proxyOrigin}:8443`;

export async function supportsManagedIngressMigration(source) {
  return lstat(join(source, "deploy/scripts/migrate-managed-ingress.mjs")).then(
    (info) => info.isFile(),
    (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
}

function fixtureReview(edited) {
  return {
    format: 1,
    mode: "standalone",
    publicOrigin: edited ? proxyOrigin : managedOrigin,
    accessScope: "local",
    tlsProvider: "custom",
    listenAddress: "127.0.0.1",
  };
}

export function managedIngressFixtureEnvironment(contents, edited = false) {
  const review = fixtureReview(edited);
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
  { edited, environmentPath },
) {
  const { renderServerIngressNginx } = await import(
    pathToFileURL(
      join(source, "packages/server-setup-core/src/ingress-nginx.mjs"),
    )
  );
  const review = fixtureReview(edited);
  await writeFile(
    environmentPath,
    managedIngressFixtureEnvironment(
      await readFile(environmentPath, "utf8"),
      edited,
    ),
  );
  // Model an operator moving only the managed listener off the proxy's port.
  // Every other byte still matches the historical generator.
  const generated = wrapManagedIngressNginx(renderServerIngressNginx(review));
  const config = edited
    ? generated.replace("listen 127.0.0.1:443 ssl", "listen 127.0.0.1:8443 ssl")
    : generated;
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
  if (!edited) {
    run("/usr/bin/systemctl", ["stop", "nginx.service"]);
    // Restart the existing API and Web processes with the actual HTTPS origin.
    run("/usr/local/bin/node", [
      "/opt/latex-renderer/current/deploy/scripts/http-services.mjs",
      "restart",
      "latex-renderer-api.service",
      "latex-renderer-internal-api.service",
      "latex-renderer-admin-api.service",
      "latex-renderer-web.service",
      "latex-renderer-remote-mcp.service",
    ]);
  }
  run("/usr/bin/systemctl", ["start", "latex-renderer-ingress.service"]);
  return config;
}

export async function verifyManagedIngressUpgrade(
  previous,
  operation,
  versions,
  { run, alreadyMigrated },
) {
  const config = await readFile(managedIngressPath, "utf8");
  assert.notEqual(config, previous);
  assert.equal(
    await readFile(managedIngressBackup(managedIngressPath), "utf8"),
    previous,
  );
  if (alreadyMigrated === null) {
    assert.match(
      operation.log,
      /^Managed Nginx ingress update: migrated \(custom-tls\)$/m,
    );
  } else {
    assert.equal(
      config,
      alreadyMigrated,
      "A later hop rewrote the migrated bytes",
    );
    assert.match(
      operation.log,
      /^Managed Nginx ingress update: already current$/m,
    );
    assert.doesNotMatch(
      operation.log,
      /^Managed Nginx ingress update: migrated/m,
    );
  }
  assert.match(
    config,
    /limit_req_zone \$realip_remote_addr zone=latex_renderer_api:10m rate=120r\/m;/,
  );
  assert.match(
    config,
    /limit_req_zone \$realip_remote_addr zone=latex_renderer_login:10m rate=5r\/m;/,
  );
  assert.match(
    config,
    /location = \/auth\/password\/login \{ limit_req zone=latex_renderer_login burst=5 nodelay;/,
  );
  assert.match(
    config,
    /location = \/api\/v1\/health \{\n {4}proxy_pass http:\/\/unix:/,
  );
  for (const path of gatewayIngressPaths) {
    if (path === publicHealthPaths.api) continue;
    const location = path.endsWith("*")
      ? `^~ ${path.slice(0, -1)}`
      : `= ${path}`;
    assert(
      config.includes(
        `location ${location} { limit_req zone=latex_renderer_api burst=20 nodelay; proxy_pass http://127.0.0.1:3105; }`,
      ),
      `Missing rate-limited Gateway location ${location}`,
    );
  }
  const http = (verb) =>
    run("/usr/local/bin/node", [
      "/opt/latex-renderer/current/deploy/scripts/http-services.mjs",
      verb,
      "latex-renderer-api.service",
    ]);
  // This disposable host has no concurrent render requests. Disable both the
  // Renderer listener and its socket activation while probing direct routes.
  http("stop");
  try {
    await assert.rejects(
      globalThis.fetch("http://127.0.0.1:3100/health", {
        signal: globalThis.AbortSignal.timeout(5000),
      }),
      TypeError,
    );
    await verifyPredecessorProxyRoutes(
      previous,
      config,
      versions,
      requestManaged,
    );
  } finally {
    http("start");
    http("ready");
  }

  if (alreadyMigrated !== null) return config;

  // A separate loopback peer keeps these bursts out of the smoke test's buckets.
  const burst = (path, count) => {
    const args = [
      "--silent",
      "--show-error",
      "--max-time",
      "5",
      "--interface",
      "127.0.0.2",
      "--noproxy",
      "*",
      "--resolve",
      `${ciHostname}:${new URL(managedOrigin).port}:127.0.0.1`,
      "--write-out",
      "%{http_code}\n",
    ];
    for (let n = 0; n < count; n++)
      args.push("--output", "/dev/null", managedOrigin + path);
    return run("/usr/bin/curl", args, {
      encoding: "utf8",
      stdio: "pipe",
      timeout: 15_000,
    })
      .trim()
      .split("\n")
      .map(Number);
  };
  for (const [path, count, initialStatus] of [
    ["/auth/password/login", 8, 404],
    ["/api/v1/environment", 25, 401],
  ]) {
    const statuses = burst(path, count);
    assert.equal(statuses[0], initialStatus, path);
    assert.equal(statuses.length, count, path);
    assert(statuses.includes(429), `Managed ingress did not limit ${path}`);
  }
  return config;
}

function requestManaged(url, init) {
  const request = new URL(url);
  request.port = new URL(managedOrigin).port;
  return globalThis.fetch(request, init);
}

export async function verifyEditedManagedIngress(previous, operation) {
  assert.equal(await readFile(managedIngressPath, "utf8"), previous);
  await assert.rejects(lstat(managedIngressBackup(managedIngressPath)), {
    code: "ENOENT",
  });
  assert.match(
    operation.log,
    /^Managed Nginx ingress update: manual merge required /m,
  );
  const response = await requestManaged(proxyOrigin + "/api/v1/environment", {
    redirect: "error",
    signal: globalThis.AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json())?.error?.code, "UNAUTHORIZED");
}
