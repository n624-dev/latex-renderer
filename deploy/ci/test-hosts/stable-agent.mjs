import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import {
  chown,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import {
  ciCertificate,
  ciHostname,
  ciPrivateKey,
} from "../standalone-fixture.mjs";

export const gatewayOrigin = "https://" + ciHostname + ":14443";
export const callback = "http://127.0.0.1:49152/callback";
const remote = "latex-renderer-remote-mcp.service";
const socket = "latex-renderer-remote-mcp.socket";
const units = "/run/systemd/system/";
const overrides = units + remote + ".d";
const override = overrides + "/99-ci-font-agent.conf";
const template = (path) =>
  readFile(new URL("../../" + path, import.meta.url), "utf8");
const privateFile = (path, body) =>
  writeFile(path, body, { flag: "wx", mode: 0o600 });
const absent = (path) => assert.rejects(lstat(path), { code: "ENOENT" });

// Record only fixed enrollment labels and numeric statuses in the private guest directory.
export const enrollmentLog = `map $uri $enrollment {
  default 0;
  /agent/enrollments challenge;
  /agent/enrollments/complete proof;
}
log_format enrollment_status '$enrollment $status';`;

export function enrollmentFailure(log, status) {
  const result = { operation: "setup-connect" };
  if (Number.isInteger(status) && status >= 0 && status <= 255)
    result.exit = status;
  const match = /^(challenge|proof) ([1-5]\d\d)$/.exec(
    log.trim().split("\n").at(-1),
  );
  if (match) {
    result.operation = match[1];
    result.status = Number(match[2]);
  }
  return result;
}

export async function gatewayProxy() {
  const proxy = (
    await template("reverse-proxy/public-mcp-gateway.nginx.conf.example")
  )
    .replace("listen 443 ssl;", "listen 127.0.0.1:14443 ssl;")
    .replace("gateway.example.com", ciHostname)
    .replace("/etc/ssl/gateway/fullchain.pem", ciCertificate)
    .replace("/etc/ssl/gateway/privkey.pem", ciPrivateKey)
    .replace("Host $host;", "Host $http_host;")
    .replace(
      "location / {",
      "location / {\n    access_log enrollment.status enrollment_status if=$enrollment;",
    );
  assert.deepEqual(proxy.match(/\blisten\s+[^;]+;/g), [
    "listen 127.0.0.1:14443 ssl;",
  ]);
  assert.deepEqual(proxy.match(/\bproxy_pass\s+[^;]+;/g), [
    "proxy_pass http://127.0.0.1:3120;",
  ]);
  assert(
    proxy.includes("Host $http_host;") &&
      proxy.includes("access_log off;") &&
      proxy.includes(
        "access_log enrollment.status enrollment_status if=$enrollment;",
      ),
  );
  return proxy;
}

async function service(kind, root) {
  const name = "ci-font-" + kind;
  const product = "latex-renderer-mcp-" + kind;
  const original = await template(
    "systemd/latex-renderer-public-mcp-" + kind + ".service",
  );
  assert(original.includes("User=" + product + "\nGroup=" + product + "\n"));
  // Keep the release's ExecStart and sandbox. Neither service owns persistent state.
  const unit = original
    .replaceAll(product, name)
    .replace(
      "[Service]",
      "[Service]\nDynamicUser=yes\nStandardOutput=null\nStandardError=null",
    )
    .replace(
      /^(?:LogNamespace|StandardOutput=journal|StandardError=journal).*?\n/gm,
      "",
    );
  if (kind === "agent")
    return unit.replaceAll("/etc/latex-renderer/chatgpt", root + "/agent");
  const settings = await template("public-mcp/gateway.env.example");
  const limits = settings
    .split("\n")
    .filter((line) => /^GATEWAY_[A-Z_]+=\d+$/.test(line));
  assert(limits.includes("GATEWAY_PORT=3120"));
  await privateFile(
    root + "/gateway.env",
    [
      ...limits,
      "GATEWAY_NATIVE_UPLOADS=off",
      "GATEWAY_FILE_ORIGINS=",
      "GATEWAY_PUBLIC_ORIGIN=" + gatewayOrigin,
      "GATEWAY_DATABASE=/run/" + name + "/connections.sqlite",
      "",
    ].join("\n"),
  );
  const credentials = [];
  for (const key of [
    "CLIENTS",
    "REFRESH_KEY",
    "PAIRING_KEY",
    "REFERENCE_KEY",
    "HTTPS_KEY",
  ]) {
    await privateFile(
      root + "/" + key,
      key === "CLIENTS"
        ? JSON.stringify({ mode: "restricted", dcr: [callback] })
        : randomBytes(32).toString("base64url"),
    );
    credentials.push(
      "LoadCredential=" + key + ":" + root + "/" + key,
      "Environment=GATEWAY_" + key + "_FILE=%d/" + key,
    );
  }
  return unit
    .replaceAll("StateDirectory", "RuntimeDirectory")
    .replace(
      "EnvironmentFile=/etc/" + name + "/gateway.env",
      ["EnvironmentFile=" + root + "/gateway.env", ...credentials].join("\n"),
    );
}

async function setup(progress, root, ...args) {
  const { status, error } = spawnSync(
    "/usr/local/bin/node",
    ["apps/public-mcp-agent/dist/setup.js", ...args],
    {
      cwd: "/opt/latex-renderer/current",
      env: { PATH: "/usr/local/bin:/usr/bin:/bin", NODE_USE_SYSTEM_CA: "1" },
      timeout: 65000,
      stdio: "ignore",
    },
  );
  if (status === 0 && !error) return;
  if (args[0] === "--connect") {
    const log = await readFile(root + "/enrollment.status", "utf8").catch(
      () => "",
    );
    progress.request = enrollmentFailure(log, status);
  } else if (!progress.request) {
    progress.request = { operation: "setup-retire", exit: status };
  }
  throw new Error("Agent setup failed");
}

async function ready(url, check, headers) {
  const deadline = Date.now() + 30000;
  do {
    const response = await globalThis
      .fetch(url, {
        headers,
        redirect: "error",
        signal: globalThis.AbortSignal.timeout(2000),
      })
      .catch(() => null);
    if (response?.ok && check(await response.json())) return;
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error("Temporary relay did not become ready");
}

export async function withAgent({ ctl, show, progress }, run) {
  const step = (value) => {
    progress.step = "mcp-agent-" + value;
    delete progress.request;
  };
  step("preflight");
  const hosts = await lookup(ciHostname, { all: true });
  assert(hosts.length && hosts.every((a) => a.address === "127.0.0.1"));
  const tls = "ci-font-tls.service",
    gateway = "ci-font-gateway.service",
    agent = "ci-font-agent.service";
  const temporary = [gateway, tls, agent];
  const installed = ctl(
    "list-unit-files",
    "--no-legend",
    "--no-pager",
    "--full",
  )
    .split("\n")
    .map((row) => row.split(/\s+/)[0]);
  const running = () =>
    ctl(
      "list-units",
      "--no-legend",
      "--plain",
      "--state=active,activating,deactivating,reloading,failed",
      "--full",
      "--no-pager",
      ...temporary,
      "latex-renderer-public-mcp-agent.service",
      "latex-renderer-public-mcp-gateway.service",
    );
  assert(!running() && temporary.every((unit) => !installed.includes(unit)));
  for (const path of [
    "/etc/latex-renderer/chatgpt/agent.env",
    "/etc/latex-renderer-mcp-gateway/gateway.env",
    "/run/ci-font-gateway",
    "/run/ci-font-tls",
    override,
  ])
    await absent(path);
  for (const port of [3111, 3120, 14443]) {
    await new Promise((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    });
  }
  const before = [socket, remote].map((unit) => [
    unit,
    show(unit, "ActiveState"),
    show(unit, "DropInPaths"),
  ]);
  for (const [, state] of before)
    assert(["active", "inactive"].includes(state));
  const root = await mkdtemp("/run/ci-font-relay-");
  const config = root + "/agent";
  const files = [];
  const publish = async (file, body) => {
    const handle = await open(file, "wx", 0o644);
    files.push(file);
    try {
      await handle.writeFile(body);
    } finally {
      await handle.close();
    }
  };
  let grants,
    created,
    changed = false,
    online = false,
    result;
  const started = [];
  const failures = [];
  try {
    step("gateway");
    // nginx otherwise changes ownership of the host proxy's shared temp paths.
    const scratch = "/run/ci-font-tls";
    await privateFile(root + "/enrollment.status", "");
    await privateFile(
      root + "/nginx.conf",
      [
        "daemon off;",
        "user www-data;",
        "pid " + scratch + "/nginx.pid;",
        "error_log /dev/null;",
        "events {}",
        "http {",
        "access_log off;",
        ...["client_body", "proxy", "fastcgi", "uwsgi", "scgi"].map(
          (kind) => kind + "_temp_path " + scratch + "/" + kind + ";",
        ),
        enrollmentLog,
        await gatewayProxy(),
        "}",
        "",
      ].join("\n"),
    );
    await publish(
      units + tls,
      [
        "[Service]",
        "RuntimeDirectory=ci-font-tls",
        "RuntimeDirectoryMode=0711",
        "ProtectSystem=strict",
        "ReadWritePaths=" + root + "/enrollment.status",
        "NoNewPrivileges=true",
        "PrivateTmp=true",
        "ProtectHome=true",
        "ExecStart=/usr/sbin/nginx -e /dev/null -p " +
          root +
          "/ -c " +
          root +
          "/nginx.conf",
        "StandardOutput=null",
        "StandardError=null",
        "LimitCORE=0",
        "",
      ].join("\n"),
    );
    await publish(units + gateway, await service("gateway", root));
    ctl("daemon-reload");
    started.push(tls, gateway);
    ctl("start", gateway, tls);
    await ready(
      gatewayOrigin + "/.well-known/oauth-authorization-server",
      (body) => body.issuer === gatewayOrigin,
    );
    step("enrollment");
    await setup(progress, root, "--connect", gatewayOrigin, config);
    const limits = await template("public-mcp/agent-limits.env.example");
    assert.match(limits, /^RENDERER_RELAY_AGENT_PORT=3111$/m);
    await privateFile(config + "/agent-limits.env", limits);
    await publish(units + agent, await service("agent", root));
    grants = await mkdtemp("/var/lib/latex-renderer/ci-font-grants-");
    const id = (flag) =>
      Number(
        execFileSync("/usr/bin/id", [flag, "latex-renderer"], {
          stdio: "pipe",
          timeout: 3000,
        }),
      );
    await chown(grants, id("-u"), id("-g"));
    created = await mkdir(overrides, { recursive: true });
    const dropin = (await template("public-mcp/remote-mcp-agent.conf.example"))
      .replaceAll("/etc/latex-renderer/chatgpt", config)
      .replace(
        "/var/lib/latex-renderer/mcp-relay-grants.sqlite",
        grants + "/grants.sqlite",
      );
    assert(dropin.includes("GRANTS_DB=" + grants + "/grants.sqlite"));
    await publish(
      override,
      dropin + "\nEnvironment=RENDERER_RELAY_HTTPS_ENABLED=0\n",
    );
    step("online");
    changed = true;
    ctl("stop", remote);
    ctl("daemon-reload");
    // Keep the installed listener mode. Classic binds directly, compact inherits its socket.
    started.unshift(agent);
    ctl("start", remote, agent);
    const secret = (await readFile(config + "/local-secret", "utf8")).trim();
    await ready(
      "http://127.0.0.1:3111/health",
      (body) => body.online === true,
      { Authorization: "Bearer " + secret },
    );
    online = true;
    const pids = temporary.map((unit) => show(unit, "MainPID"));
    assert(pids.every((pid) => /^[1-9]\d*$/.test(pid)));
    for (const unit of [gateway, agent, remote]) {
      assert.equal(show(unit, "ProtectSystem"), "strict");
      assert.equal(show(unit, "NoNewPrivileges"), "yes");
    }
    step("pairing");
    result = await run();
    assert.deepEqual(
      temporary.map((unit) => show(unit, "MainPID")),
      pids,
    );
  } catch (error) {
    failures.push(error);
  } finally {
    // Attempt every reversal even on failed enrollment, a rejected call or a failed retirement.
    const cleanup = async (action) => {
      try {
        await action();
      } catch (error) {
        if (!failures.length) progress.step = "mcp-agent-cleanup";
        failures.push(error);
      }
    };
    if (online)
      await cleanup(() => setup(progress, root, "--retire-key", config));
    for (const unit of started) await cleanup(() => ctl("stop", unit));
    if (changed) await cleanup(() => ctl("stop", socket, remote));
    for (const file of files) await cleanup(() => rm(file));
    if (created) await cleanup(() => rmdir(overrides));
    await cleanup(() => ctl("daemon-reload"));
    if (changed)
      for (const [unit, state] of before)
        if (state === "active") await cleanup(() => ctl("start", unit));
    if (grants)
      await cleanup(() => rm(grants, { recursive: true, force: true }));
    await cleanup(() => rm(root, { recursive: true, force: true }));
    await cleanup(async () => {
      for (const [unit, state, paths] of before) {
        assert.equal(show(unit, "DropInPaths"), paths);
        assert.equal(show(unit, "ActiveState"), state);
      }
      assert(!running());
      await absent(override);
      await absent("/run/ci-font-gateway");
      await absent("/run/ci-font-tls");
    });
  }
  if (failures.length > 1)
    throw new AggregateError(failures, "Relay restoration failed");
  if (failures.length) throw failures[0];
  return result;
}
