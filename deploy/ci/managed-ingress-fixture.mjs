import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL, URL } from "node:url";
import {
  SERVER_INGRESS_TLS_PATHS,
  wrapManagedIngressNginx,
} from "../../packages/server-setup-core/src/ingress-nginx.mjs";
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

// Use a second listener so the same upgrade still exercises an untouched,
// independently installed operator proxy on the default HTTPS port.
const origin = `https://${ciHostname}:8443`;

export async function installPredecessorManagedIngress(source, run) {
  const { renderServerIngressNginx } = await import(
    pathToFileURL(
      join(source, "packages/server-setup-core/src/ingress-nginx.mjs"),
    )
  );
  const config = wrapManagedIngressNginx(
    renderServerIngressNginx({
      format: 1,
      mode: "standalone",
      publicOrigin: origin,
      accessScope: "local",
      tlsProvider: "custom",
      listenAddress: "127.0.0.1",
    }),
  );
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
  run("/usr/bin/systemctl", ["start", "latex-renderer-ingress.service"]);
  return config;
}

export async function verifyManagedIngressUpgrade(
  previous,
  operation,
  versions,
) {
  const config = await readFile(managedIngressPath, "utf8");
  assert.notEqual(config, previous);
  assert.equal(
    await readFile(managedIngressBackup(managedIngressPath), "utf8"),
    previous,
  );
  assert.match(
    operation.log,
    /^Managed Nginx ingress update: migrated \(custom-tls\)$/m,
  );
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
  await verifyPredecessorProxyRoutes(
    previous,
    config,
    versions,
    (url, init) => {
      const probe = new URL(url);
      probe.port = new URL(origin).port;
      return globalThis.fetch(probe, init);
    },
  );
}
