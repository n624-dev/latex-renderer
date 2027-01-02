import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
describe("architecture boundaries", () => {
  it("keeps composition roots small", () => {
    expect(read("apps/admin-api/src/app.ts").split("\n").length).toBeLessThan(
      80,
    );
    expect(
      read("apps/renderer-api/src/app.ts").split("\n").length,
    ).toBeLessThan(80);
    expect(
      read("apps/renderer-worker/src/index.ts").split("\n").length,
    ).toBeLessThan(80);
  });
  it("keeps large transfer routes out of both shared gateways", () => {
    const worker = read("apps/gateway-worker/src/index.ts"),
      core = read("packages/gateway-core/src/index.ts"),
      standalone = read("apps/standalone-gateway/src/server.ts");
    for (const gateway of [worker, core, standalone]) {
      expect(gateway).not.toContain("/:jobId/source");
      expect(gateway).not.toContain("artifacts/:name");
    }
    expect(core).toContain("/api/v1/job-tickets/");
    for (const adapter of [worker, standalone]) {
      expect(adapter).toContain("gatewayRoute");
      expect(adapter).toContain("proxyGatewayJson");
    }
  });
  it("keeps client distribution out of Renderer API", () => {
    expect(read("apps/renderer-api/src/app.ts")).not.toContain("/client");
  });
});

it("documents every workspace in the package responsibility table", () => {
  const manifests = globSync(
    ["package.json", "apps/*/package.json", "packages/*/package.json"],
    { cwd: new URL("../", import.meta.url) },
  );
  const workspaces = manifests.map(
    (path) => (JSON.parse(read(path)) as { name: string }).name,
  );
  const document = read("docs/architecture/package-dependencies.md");
  const documented = [...document.matchAll(/^\| `([^`]+)` \|/gm)].map(
    ([, name]) => name,
  );
  expect(documented.sort()).toEqual(workspaces.sort());
});

it("keeps protected ingress observation outside Admin and the ordinary dispatchers", () => {
  const consumer = read("apps/admin-api/src/services/https-management.ts");
  const contract = read("packages/server-setup-core/src/https-management.mjs");
  const producer = read("deploy/scripts/ingress-status.mjs");
  expect(consumer + contract).not.toMatch(
    /node:(?:fs|child_process|net|http)|\/etc\/|\/run\/|process\.env|fetch\(|reverseProxy|deploy\/scripts/,
  );
  expect(producer).toContain("classifyIngressManagement(");
  expect(producer).toContain("installationJournal.pendingTransaction(");
  expect(producer).not.toMatch(
    /node:child_process|process\.env|\.write\(|\.recover\(|\.apply\(/,
  );
  for (const path of [
    "apps/admin-api/src/app.ts",
    "deploy/scripts/privileged-runtime.py",
    "deploy/scripts/image-manager.mjs",
    "deploy/scripts/update-manager.mjs",
    "deploy/scripts/backup-control.mjs",
    "deploy/updater-files.json",
  ]) {
    expect(read(path), path).not.toMatch(
      /ingress-status\.mjs|httpsStatusSource/,
    );
  }
});

it("restricts HTTPS status to the authenticated update transport and the sealed helper", () => {
  const client = read("apps/admin-api/src/services/update-manager.ts");
  const server = read("apps/admin-api/src/server.ts");
  const manager = read("deploy/scripts/update-manager.mjs");
  const helper = read("deploy/scripts/privileged-runtime.py");
  const host = read("deploy/scripts/ingress-status-host.mjs");
  const relay = read("deploy/scripts/privileged-process-output.mjs");
  const generation = read(
    "packages/server-setup-core/src/ingress-generation.mjs",
  );
  expect(server).toContain("httpsStatusSource:");
  expect(server).toContain("updateManager.ingressStatus(");
  expect(client).toMatch(
    /this\.request\(\s*"GET",\s*"\/v1\/ingress-status\?nonce="/,
  );
  expect(client + generation + server + relay).not.toMatch(
    /ingress-management\.json|installation-transaction|ingress-status.*\.mjs|ingress-nginx\.conf/,
  );
  expect(generation + relay + client).not.toMatch(
    /node:(?:child_process|fs)|\/etc\/|\/usr\/bin\/sudo|busctl/,
  );
  expect(manager.match(/spawn\("\/usr\/bin\/sudo"/g)).toHaveLength(1);
  expect(manager).toContain("installed.equals(slot)");
  expect(manager).toContain(
    'readHostToolBundle(new globalThis.URL("./host-tools.mjs", import.meta.url).pathname)',
  );
  expect(manager.indexOf("!safeToken(authorization.slice(7))")).toBeGreaterThan(
    0,
  );
  expect(manager.indexOf("!safeToken(authorization.slice(7))")).toBeLessThan(
    manager.indexOf("await observeIngress(request)"),
  );
  expect(manager.indexOf("await observeIngress(request)")).toBeLessThan(
    manager.indexOf("await confirmStartupActivation();"),
  );
  expect(manager.match(/url\.pathname/g)).toHaveLength(9);
  expect(
    [
      ...manager.matchAll(
        /(?:request\.method === "(GET|POST)" && )?url\.pathname === "(.*?)"/g,
      ),
    ].map(([, method, path]) => [method, path]),
  ).toEqual([
    [undefined, "/v1/ingress-status"],
    ["GET", "/v1/activation-state"],
    ["GET", "/v1/state"],
    ["POST", "/v1/check"],
    ["POST", "/v1/policy"],
    ["POST", "/v1/refresh"],
    ["POST", "/v1/apply"],
    ["POST", "/v1/rollback"],
  ]);
  expect(manager).toContain('request.method === "GET" && operationMatch');
  expect(manager).toContain(
    String.raw`/^\/v1\/operations\/(updop_[A-Za-z0-9_-]+)$/`,
  );
  expect(relay).toContain('method !== "GET"');
  expect(helper.indexOf("if _status_request(data):")).toBeGreaterThan(0);
  expect(helper.indexOf("if _status_request(data):")).toBeLessThan(
    helper.indexOf("locks = admission_locks(stack, args)"),
  );
  const observation = helper.slice(
    helper.indexOf("def _status_stamp("),
    helper.indexOf("def _update_helper("),
  );
  expect(observation).toContain(
    'SERVER + "/deploy/scripts/ingress-status-entry.mjs"',
  );
  expect(observation).not.toMatch(
    /lock_helper\(|generation_lock\(|os\.(?:f?chmod|mkdir|rename|unlink)|launch_updater\(|_run_nested_ingress\(|time\.sleep\(/,
  );
  expect(host).toContain(
    'file !== "/usr/bin/getent" && file !== "/usr/bin/busctl"',
  );
  expect(host).not.toMatch(
    /systemctl|nginx|reload|\.write\(|process\.env|fetch\(/,
  );
  for (const path of [
    "deploy/scripts/update-manager-helper.mjs",
    "deploy/scripts/updater-slot-entry.mjs",
    "deploy/scripts/update-manager-helper-launcher.sh",
    "deploy/updater-files.json",
    "deploy/scripts/image-manager.mjs",
    "deploy/scripts/backup-control.mjs",
  ])
    expect(read(path), path).not.toMatch(
      /ingress-status|httpsStatusSource|observeIngress|ingressStatusRelay/,
    );
});
