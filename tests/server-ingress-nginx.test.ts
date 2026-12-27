import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer as httpServer } from "node:http";
import { startFixtureServer, startNginx } from "./helpers/fixture-server.js";
import { gunzipSync } from "node:zlib";
import { request } from "node:https";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  movedGatewayOperations,
  standaloneGatewayHeader,
  standaloneGatewayMarker,
  standaloneProbeAuthorization,
} from "@latex-renderer/shared";
import { renderServerIngressNginx } from "../packages/server-setup-core/src/index.mjs";
import { publicRoutingCases } from "./fixtures/public-routing.js";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";

const local = {
  format: 1,
  mode: "standalone",
  publicOrigin: "https://localhost:8443",
  accessScope: "local",
  tlsProvider: "custom",
  listenAddress: "127.0.0.1",
};
const nginx = spawnSync("nginx", ["-v"], { timeout: 10_000 });
if (process.env.CI === "true" && nginx.status !== 0)
  throw new Error("CI requires nginx for actual scoped ingress tests");
const hasNginx = nginx.status === 0;
const currentTemplate = new URL(
  "../deploy/reverse-proxy/nginx.conf.example",
  import.meta.url,
);

function nginxHttpConfig(root: string, config: string, singleProcess = false) {
  return `daemon off;
${singleProcess ? "master_process off;" : ""}
pid ${root}/pid;
error_log stderr error;
events {}
http {
  types { text/html html; text/css css; text/javascript js; application/json json; }
  access_log off;
  client_body_temp_path ${root}/body;
  proxy_temp_path ${root}/proxy;
  fastcgi_temp_path ${root}/fastcgi;
  uwsgi_temp_path ${root}/uwsgi;
  scgi_temp_path ${root}/scgi;
  ${config}
}`;
}

describe("standalone Nginx configuration and actual HTTPS proxy", () => {
  it("binds only the selected HTTPS address, keeps all loopback routes/limits and the non-default origin port", () => {
    const config = renderServerIngressNginx(local);
    expect(config).toContain("listen 127.0.0.1:8443 ssl http2;");
    expect(config).not.toMatch(
      /listen 80|listen 443|proxy_pass https|noTLSVerify/,
    );
    expect(config).toContain("proxy_set_header Host localhost:8443;");
    expect(config).toContain(
      "proxy_set_header X-Forwarded-Host localhost:8443;",
    );
    expect(config).toContain("geo $realip_remote_addr");
    expect(config).toContain(
      "proxy_set_header X-Latex-Renderer-Client-IP $realip_remote_addr;",
    );
    expect(config).toContain("ssl_protocols TLSv1.2 TLSv1.3;");
    expect(config).toContain("gzip off;");
    const compressed = config
      .split("  location ")
      .filter((block) => block.includes("gzip on;"));
    expect(compressed).toHaveLength(2);
    for (const block of compressed) {
      expect(block.split("{")[0]).toContain("assets");
      expect(block).toContain(
        "gzip_types text/css text/javascript application/javascript application/json;",
      );
    }
    const existing = readFileSync(currentTemplate, "utf8");
    const routes = (value: string) =>
      value
        .split("\n")
        .filter((line) => line.trim().startsWith("location "))
        .map((line) => line.trim());
    expect(routes(config)).toEqual(routes(existing));
    expect(
      renderServerIngressNginx({
        ...local,
        listenAddress: "::1",
        publicOrigin: "https://[::1]:8443",
      }),
    ).toContain("listen [::1]:8443 ssl http2;");
    expect(() =>
      renderServerIngressNginx({
        ...local,
        publicOrigin: "https://unsafe;host.test",
      }),
    ).toThrow(/DNS|safely/);
  });
  it.skipIf(!hasNginx)(
    "reloads the v1.7.2 operator template into the current config on the same master",
    async () => {
      const fixture = ingressTlsFixture();
      const root = fixture.root;
      const configPath = join(root, "nginx.conf");
      const renderer = httpServer((_req, res) =>
        res.writeHead(204, { "X-Fixture-Upstream": "renderer" }).end(),
      );
      const gateway = httpServer((_req, res) =>
        res.writeHead(204, { "X-Fixture-Upstream": "gateway" }).end(),
      );
      let master: ReturnType<typeof spawn> | undefined;
      try {
        for (const upstream of [renderer, gateway]) {
          upstream.listen(0, "127.0.0.1");
          await once(upstream, "listening");
        }
        const rendererPort = (renderer.address() as { port: number }).port;
        const gatewayPort = (gateway.address() as { port: number }).port;
        const writeTemplate = (template: URL, httpsPort: number) => {
          const config = readFileSync(template, "utf8")
            .replace("listen 443 ssl", `listen 127.0.0.1:${httpsPort} ssl`)
            .replace("listen 80;", `listen 127.0.0.1:${httpsPort + 1};`)
            .replaceAll("latex.example.com", "localhost")
            .replace(
              "/etc/letsencrypt/live/localhost/fullchain.pem",
              fixture.certificatePath,
            )
            .replace(
              "/etc/letsencrypt/live/localhost/privkey.pem",
              fixture.keyPath,
            )
            .replaceAll(
              "/run/latex-renderer-status/status.sock",
              "fixture-status.sock",
            )
            .replaceAll(
              "/opt/latex-renderer/current/apps/public-web/dist",
              root,
            )
            .replace(
              /http:\/\/127\.0\.0\.1:310[0-5]/g,
              (url) =>
                `http://127.0.0.1:${url.endsWith("3105") ? gatewayPort : rendererPort}`,
            );
          writeFileSync(configPath, nginxHttpConfig(root, config));
        };
        const nginxArgs = ["-e", "stderr", "-p", root, "-c", configPath];
        const runNginx = (...args: string[]) => {
          const result = spawnSync("nginx", [...nginxArgs, ...args], {
            cwd: root,
            encoding: "utf8",
            timeout: 10_000,
          });
          expect(result.error).toBeUndefined();
          expect(result.status, result.stderr).toBe(0);
        };
        const original = new URL(
          "./fixtures/nginx-v1.7.2.conf",
          import.meta.url,
        );
        const started = await startNginx(root, (port) =>
          writeTemplate(original, port),
        );
        master = started.child;
        const httpsPort = started.port;
        const routeUpstream = (path = "/api/v1/environment") =>
          new Promise<string | string[] | undefined>((resolve, reject) => {
            const call = request(
              {
                hostname: "127.0.0.1",
                servername: "localhost",
                port: httpsPort,
                ca: fixture.certificate,
                path,
                headers: { Host: "localhost" },
                agent: false,
                timeout: 10_000,
              },
              (response) => {
                response.resume();
                resolve(response.headers["x-fixture-upstream"]);
              },
            );
            call.on("error", reject);
            call.on("timeout", () =>
              call.destroy(new Error("fixture request timeout")),
            );
            call.end();
          });

        expect(await routeUpstream()).toBe("renderer");
        expect(await routeUpstream("/api/v1/fonts")).toBe("renderer");
        expect(await routeUpstream("/api/v1/fonts/import")).toBe("renderer");
        const readPid = () => Number(readFileSync(join(root, "pid"), "utf8"));
        expect(readPid()).toBe(master.pid);

        writeTemplate(currentTemplate, httpsPort);
        runNginx("-t");
        runNginx("-s", "reload");
        // A successful signal only confirms delivery. The new route proves a
        // worker from the reloaded configuration is serving requests.
        // The old worker may still accept a connection after the first reply of
        // the new one, so every route is awaited.
        for (const path of [
          "/api/v1/environment",
          "/api/v1/fonts",
          "/api/v1/fonts/import",
        ])
          await vi.waitUntil(
            async () => {
              expect(started.output()).not.toMatch(/\[emerg\]/);
              const route = await routeUpstream(path);
              if (route === "renderer") return false;
              expect(route).toBe("gateway");
              return true;
            },
            {
              timeout: 10_000,
              message: `Reload still routes ${path} to renderer`,
            },
          );
        expect(readPid()).toBe(master.pid);
      } finally {
        if (master && master.exitCode === null && master.signalCode === null) {
          master.kill("SIGTERM");
          await once(master, "exit");
        }
        for (const upstream of [renderer, gateway]) {
          upstream.closeAllConnections();
          await new Promise<void>((resolve) => upstream.close(() => resolve()));
        }
        fixture.cleanup();
      }
    },
  );
  it.skipIf(!hasNginx)(
    "validates and serves the generated config, rejecting spoofed headers, wrong hosts and unavailable upstreams",
    async () => {
      const fixture = ingressTlsFixture();
      const root = mkdtempSync(join(tmpdir(), "lr-nginx-"));
      const statusSocket = join(root, "status.sock");
      const status = httpServer((_request, response) => {
        response.setHeader("X-Fixture-Upstream", "status");
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ status: "ok" }));
      });
      status.listen(statusSocket);
      await once(status, "listening");
      const services = [
        [3100, "renderer"],
        [3101, "web"],
        [3102, "admin"],
        [3104, "mcp"],
      ] as const;
      const upstreams = new Map(
        services.map(([port, service]) => [
          port.toString(),
          httpServer((req, res) => {
            res.setHeader("X-Fixture-Upstream", service);
            res.setHeader("Content-Type", "application/json");
            res.end(
              JSON.stringify({
                status: "ok",
                path: req.url,
                method: req.method,
                headers: req.headers,
              }),
            );
          }),
        ]),
      );
      const closeUpstreams = () =>
        Promise.all(
          [...upstreams.values()].map(
            (upstream) =>
              new Promise<void>((resolve) => {
                upstream.closeAllConnections();
                upstream.close(() => resolve());
              }),
          ),
        );
      let child: ReturnType<typeof spawn> | undefined;
      let gateway: ReturnType<typeof spawn> | undefined;
      try {
        for (const upstream of upstreams.values()) {
          upstream.listen(0, "127.0.0.1");
          await once(upstream, "listening");
        }
        const started = await startFixtureServer(
          (port) =>
            spawn(
              process.execPath,
              [
                fileURLToPath(
                  new URL(
                    "../apps/standalone-gateway/dist/server.js",
                    import.meta.url,
                  ),
                ),
              ],
              { env: { DEPLOYMENT_MODE: "standalone", PORT: String(port) } },
            ),
          '"event":"http_service.listening"',
        );
        gateway = started.child;
        const gatewayPort = started.port;
        const directHealth = await fetch(
          `http://127.0.0.1:${gatewayPort}/api/v1/health`,
          {
            signal: AbortSignal.timeout(10_000),
          },
        );
        await directHealth.body?.cancel();
        expect(directHealth.status).toBe(200);
        const assetBody = "static content ".repeat(200);
        const files = ["styles.css", "site.js", "docs-search.json"];
        mkdirSync(join(root, "assets"));
        for (const file of files)
          writeFileSync(join(root, "assets", file), assetBody);
        mkdirSync(join(root, "docs"));
        writeFileSync(join(root, "docs", "routing-fixture.html"), assetBody);
        const config = (port: number) =>
          renderServerIngressNginx({
            ...local,
            publicOrigin: `https://localhost:${port}`,
          })
            // Keep the burst unchanged and make refill irrelevant to the assertions.
            .replaceAll("rate=120r/m;", "rate=1r/m;")
            .replaceAll(
              "http://unix:/run/latex-renderer-status/status.sock",
              `http://unix:${statusSocket}`,
            )
            .replaceAll(
              "/etc/latex-renderer/secrets/https-cert.pem",
              fixture.certificatePath,
            )
            .replaceAll(
              "/etc/latex-renderer/secrets/https-key.pem",
              fixture.keyPath,
            )
            .replaceAll(
              "/opt/latex-renderer/current/apps/public-web/dist",
              root,
            )
            .replace(
              /http:\/\/127\.0\.0\.1:(310[0-5])/g,
              (_, originalPort: string) => {
                if (originalPort === "3105")
                  return `http://127.0.0.1:${gatewayPort}`;
                const address = upstreams.get(originalPort)?.address();
                if (!address || typeof address === "string")
                  throw new Error(`Missing fixture upstream ${originalPort}`);
                return `http://127.0.0.1:${address.port}`;
              },
            );
        const path = join(root, "nginx.conf");
        const writeConfig = (server: string) =>
          writeFileSync(
            path,
            nginxHttpConfig(
              root,
              `set_real_ip_from 127.0.0.1;
  real_ip_header X-Forwarded-For;
  ${server}`,
              true,
            ),
          );
        const nginxArgs = ["-e", "stderr", "-p", root, "-c", path];
        const proxy = await startNginx(root, (port) =>
          writeConfig(config(port)),
        );
        child = proxy.child;
        let port = proxy.port;
        const get = (
          headers: Record<string, string> = {},
          route = "/api/v1/ingress-fixture",
          method = "GET",
          localAddress = "127.0.0.1",
        ) =>
          new Promise<{
            status: number;
            body: string;
            bytes: Buffer;
            headers: import("node:http").IncomingHttpHeaders;
          }>((resolve, reject) => {
            const call = request(
              {
                hostname: "127.0.0.1",
                servername: "localhost",
                port,
                ca: fixture.certificate,
                path: route,
                method,
                localAddress,
                headers: { Host: `localhost:${port}`, ...headers },
                agent: false,
                timeout: 10_000,
              },
              (response) => {
                const chunks: Buffer[] = [];
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () => {
                  const body = Buffer.concat(chunks);
                  resolve({
                    status: response.statusCode ?? 0,
                    body: body.toString(),
                    bytes: body,
                    headers: response.headers,
                  });
                });
              },
            );
            call.on("error", reject);
            call.on("timeout", () =>
              call.destroy(new Error("fixture request timeout")),
            );
            call.end();
          });
        expect((await get()).status).toBe(200);
        const result = await get({
          "X-Forwarded-For": "203.0.113.5",
          "X-Latex-Renderer-Client-IP": "10.2.3.4",
          Forwarded: "for=10.2.3.4",
          "CF-Access-Jwt-Assertion": "fixture-fake-jwt",
          "CF-Connecting-IP": "10.2.3.4",
        });
        expect(result.status).toBe(200);
        const { headers } = JSON.parse(result.body) as {
          headers: Record<string, string | undefined>;
        };
        expect(headers.host).toBe(`localhost:${port}`);
        expect(headers["x-forwarded-host"]).toBe(`localhost:${port}`);
        expect(headers["x-forwarded-proto"]).toBe("https");
        expect(headers["x-forwarded-for"]).toBe("127.0.0.1");
        expect(headers["x-latex-renderer-client-ip"]).toBe("127.0.0.1");
        expect(headers.forwarded).toBeUndefined();
        expect(headers["cf-access-jwt-assertion"]).toBeUndefined();
        expect(headers["cf-connecting-ip"]).toBeUndefined();
        // Passive health is a separate local fixture, never an installed host's
        // socket and never an upstream echo endpoint for header assertions.
        const health = await get({}, "/api/v1/health");
        expect(health.status).toBe(200);
        expect(JSON.parse(health.body)).toEqual({ status: "ok" });
        const gzip = { "Accept-Encoding": "gzip" };
        for (const file of files) {
          const response = await get(gzip, "/assets/" + file + "?v=previous");
          expect(response.status).toBe(200);
          expect(response.headers["content-encoding"]).toBe("gzip");
          expect(response.headers.vary).toContain("Accept-Encoding");
          expect(response.headers["cache-control"]).toBe(
            "public, max-age=0, must-revalidate",
          );
          expect(gunzipSync(response.bytes).toString()).toBe(assetBody);
        }
        for (const routing of publicRoutingCases) {
          const { method, path, standalone } = routing;
          const response = await get(
            standalone === "static" ? gzip : {},
            path,
            method,
          );
          const label = `${method} ${path}`;
          const target = response.headers["x-fixture-upstream"];
          if (standalone === "redirect") {
            expect(response.status, label).toBe(301);
            expect(response.headers.location, label).toBe(
              `https://localhost:${port}${path}/`,
            );
          } else if (standalone === "deny") {
            expect(response.status, label).toBe(404);
            expect(target, label).toBeUndefined();
          } else if (standalone === "gateway") {
            expect(response.status, label).toBe(routing.gatewayStatus);
            expect(response.headers["cache-control"], label).toContain(
              "no-store",
            );
            if (routing.gatewayStatus === 401)
              expect(
                response.headers[standaloneGatewayHeader.toLowerCase()],
                label,
              ).toBe(await standaloneGatewayMarker(method, path));
          } else if (standalone === "static") {
            expect(response.status, label).toBe(200);
            expect(response.body, label).toBe(assetBody);
            expect(response.headers["content-encoding"], label).toBeUndefined();
            expect(response.headers["cache-control"], label).toContain(
              "no-store, no-transform",
            );
            expect(target, label).toBeUndefined();
          } else {
            expect(response.status, label).toBe(200);
            expect(target, label).toBe(standalone);
            if (standalone !== "status")
              expect(JSON.parse(response.body), label).toMatchObject({
                method,
                path,
              });
          }
        }
        const probeHeaders = { Authorization: standaloneProbeAuthorization };
        const probePeer = "127.0.0.2";
        const gatewayPath = "/api/v1/environment";
        for (let count = 0; count < 21; count++) {
          const [method, target] = movedGatewayOperations[count] ?? [
            "GET",
            gatewayPath,
          ];
          const response = await get(probeHeaders, target, method, probePeer);
          expect(response.status).toBe(401);
          expect(response.headers[standaloneGatewayHeader.toLowerCase()]).toBe(
            await standaloneGatewayMarker(method, target),
          );
        }
        expect(
          (await get(probeHeaders, gatewayPath, "GET", probePeer)).status,
        ).toBe(429);
        for (const [method, target] of movedGatewayOperations.slice(21)) {
          const response = await get(probeHeaders, target, method, "127.0.0.3");
          expect(response.status).toBe(401);
          expect(response.headers[standaloneGatewayHeader.toLowerCase()]).toBe(
            await standaloneGatewayMarker(method, target),
          );
        }
        for (let count = 0; count < 21; count++)
          expect((await get({}, gatewayPath, "GET", probePeer)).status).toBe(
            401,
          );
        expect((await get({}, gatewayPath, "GET", probePeer)).status).toBe(429);

        const loginStatuses: number[] = [];
        for (let attempt = 0; attempt < 8; attempt++) {
          loginStatuses.push(
            (await get({}, "/auth/password/login", "POST")).status,
          );
        }
        expect(loginStatuses).toContain(429);
        expect((await get({}, "/admin/api/v1/me")).status).toBe(200);
        expect((await get({ Host: "wrong.test" })).status).toBe(421);
        // Give OpenSSL a fixture trust store with no Node-specific extra CA.
        const code = `import {checkIngressHttpsHealth} from ${JSON.stringify(new URL("../deploy/scripts/server-ingress.mjs", import.meta.url).href)};await checkIngressHttpsHealth(process.argv[1]);`;
        const trustedEnv: NodeJS.ProcessEnv = {
          ...process.env,
          SSL_CERT_FILE: fixture.certificatePath,
          NODE_USE_SYSTEM_CA: "1",
        };
        delete trustedEnv.NODE_EXTRA_CA_CERTS;
        const healthy = spawn(
          process.execPath,
          ["--input-type=module", "-e", code, `https://localhost:${port}`],
          { env: trustedEnv, stdio: "ignore" },
        );
        expect((await once(healthy, "exit"))[0]).toBe(0);
        const check = spawn(
          process.execPath,
          ["--input-type=module", "-e", code, `https://127.0.0.1:${port}`],
          { env: trustedEnv, stdio: "ignore" },
        );
        // This IP-origin intentionally fails the generated DNS Host check.
        expect((await once(check, "exit"))[0]).not.toBe(0);
        // Even a caller's unsafe global Node setting must not bypass health TLS.
        const untrustedEnv: NodeJS.ProcessEnv = {
          ...trustedEnv,
          NODE_USE_SYSTEM_CA: "0",
          NODE_TLS_REJECT_UNAUTHORIZED: "0",
        };
        const untrusted = spawn(
          process.execPath,
          ["--input-type=module", "-e", code, `https://localhost:${port}`],
          { env: untrustedEnv, stdio: "ignore" },
        );
        expect((await once(untrusted, "exit"))[0]).not.toBe(0);
        const conflict = spawnSync("nginx", nginxArgs, {
          encoding: "utf8",
          timeout: 10_000,
        });
        expect(conflict.error).toBeUndefined();
        expect(conflict.status).not.toBe(0);
        expect(conflict.stderr).toMatch(/bind.*failed/);
        await new Promise<void>((resolve) => status.close(() => resolve()));
        const gatewayHealth = await get({}, "/api/v1/health");
        expect(gatewayHealth.status).toBe(200);
        expect(gatewayHealth.headers["cache-control"]).toContain("no-store");
        expect((await get({}, "/health")).headers["x-fixture-upstream"]).toBe(
          "web",
        );
        expect((await get({}, "/health/rendering")).status).toBe(502);
        await closeUpstreams();
        expect((await get()).status).toBe(502);
        // Prove LAN denial is not bypassed by an inherited realip configuration.
        child.kill("SIGTERM");
        await once(child, "exit");
        const lan = (port: number) =>
          renderServerIngressNginx({
            ...local,
            publicOrigin: `https://localhost:${port}`,
            accessScope: "lan",
            listenAddress: "10.1.2.3",
            allowedNetworks: ["10.0.0.0/8"],
          })
            .replaceAll(
              "http://unix:/run/latex-renderer-status/status.sock",
              `http://unix:${statusSocket}`,
            )
            .replace(`listen 10.1.2.3:${port}`, `listen 127.0.0.1:${port}`)
            .replaceAll(
              "/etc/latex-renderer/secrets/https-cert.pem",
              fixture.certificatePath,
            )
            .replaceAll(
              "/etc/latex-renderer/secrets/https-key.pem",
              fixture.keyPath,
            );
        const restricted = await startNginx(root, (port) =>
          writeConfig(lan(port)),
        );
        child = restricted.child;
        port = restricted.port;
        expect((await get({ "X-Forwarded-For": "10.1.2.3" })).status).toBe(403);
      } finally {
        if (child && child.exitCode === null && child.signalCode === null) {
          child.kill("SIGTERM");
          await once(child, "exit");
        }
        if (
          gateway &&
          gateway.exitCode === null &&
          gateway.signalCode === null
        ) {
          gateway.kill("SIGTERM");
          await once(gateway, "exit");
        }
        await closeUpstreams();
        status.closeAllConnections();
        await new Promise<void>((resolve) => status.close(() => resolve()));
        fixture.cleanup();
        rmSync(root, { recursive: true, force: true });
      }
    },
    20000,
  );
});
