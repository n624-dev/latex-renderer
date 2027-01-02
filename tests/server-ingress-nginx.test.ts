import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  watch,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir, uptime } from "node:os";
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
import { ingressTemplateChallenge } from "../packages/server-setup-core/src/ingress-nginx.mjs";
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
error_log stderr warn;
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
    expect(compressed).toHaveLength(3);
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
        .filter((line) => line.trimStart().startsWith("location "));
    expect(existing).not.toContain("/auth/oidc/");
    const expected = existing
      .replace(
        /\blimit_req zone=latex_renderer_(?:api_client|api_probe|login)(?= )/g,
        "$&_v1_13_0",
      )
      .replace(
        "  location ~ ^/auth(",
        "  location = /auth/oidc/start {\n  location = /auth/oidc/callback {\n$&",
      );
    expect(routes(config)).toEqual(routes(expected));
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
      const redirect = "https://id.example.test/?state=fixture-private-".padEnd(
        16 * 1024,
        "a",
      );
      const cookies = [
        "first=fixture-private-one; Secure; HttpOnly",
        "second=two; Secure; HttpOnly",
      ];
      const starts: {
        path: string | undefined;
        origin: string | undefined;
        form: string;
      }[] = [];
      const upstreams = new Map(
        services.map(([port, service]) => [
          port.toString(),
          httpServer((req, res) => {
            res.setHeader("X-Fixture-Upstream", service);
            if (service === "admin" && req.headers["x-fixture-redirect"]) {
              let form = "";
              req.setEncoding("utf8");
              req.on("data", (chunk: string) => {
                form += chunk;
              });
              req.on("end", () => {
                starts.push({
                  path: req.url,
                  origin: req.headers.origin,
                  form,
                });
                // Exercise a response larger than the proxy buffers as well.
                res
                  .writeHead(req.method === "GET" ? 302 : 303, {
                    Location: redirect,
                    "Set-Cookie": cookies,
                    "Cache-Control": "private, no-store",
                    "Referrer-Policy": "no-referrer",
                  })
                  .end("x".repeat(512 * 1024));
              });
              return;
            }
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
            // Record only peer keys and response decisions, never request headers or URLs.
            .replace(
              "limit_req_status 429;",
              `limit_req_status 429;
  add_header X-Fixture-Rate "peer=$realip_remote_addr client=$latex_renderer_api_client_key probe=$latex_renderer_api_probe_key req=$limit_req_status conn=$limit_conn_status upstream=$upstream_status" always;`,
            )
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
        const probePeer = "127.0.0.2";
        const peerHistory: { decision: string; count: number }[] = [];
        const get = (
          headers: Record<string, string> = {},
          route = "/api/v1/ingress-fixture",
          method = "GET",
          localAddress = "127.0.0.1",
          body?: string,
        ) =>
          new Promise<{
            status: number;
            body: string;
            bytes: Buffer;
            headers: import("node:http").IncomingHttpHeaders;
            distinct: import("node:http").IncomingMessage["headersDistinct"];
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
                ...(headers["X-Fixture-Redirect"]
                  ? { maxHeaderSize: 32 * 1024 }
                  : {}),
                headers: { Host: `localhost:${port}`, ...headers },
                agent: false,
                timeout: 10_000,
              },
              (response) => {
                const chunks: Buffer[] = [];
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () => {
                  const body = Buffer.concat(chunks);
                  if (localAddress === probePeer) {
                    const rateHeader =
                      response.headers["x-fixture-rate"] ?? "no rate header";
                    const rate = Array.isArray(rateHeader)
                      ? rateHeader.join(", ")
                      : rateHeader;
                    const gateway =
                      response.headers[
                        standaloneGatewayHeader.toLowerCase()
                      ] !== undefined;
                    const decision = `${response.statusCode} ${rate} gatewayMarker=${gateway}`;
                    const previous = peerHistory.at(-1);
                    if (previous?.decision === decision) previous.count++;
                    else peerHistory.push({ decision, count: 1 });
                  }
                  resolve({
                    status: response.statusCode ?? 0,
                    body: body.toString(),
                    bytes: body,
                    headers: response.headers,
                    distinct: response.headersDistinct,
                  });
                });
              },
            );
            call.on("error", reject);
            call.on("timeout", () =>
              call.destroy(new Error("fixture request timeout")),
            );
            call.end(body);
          });
        expect((await get()).status).toBe(200);
        if (process.env.CI === "true") {
          const start = "/auth/oidc/start";
          const login = start + "?return_to=%2Fapp%2F&prompt=select_account";
          const callback =
            "/auth/oidc/callback?code=fixture-private-%2B&state=one&state=two";
          const headers = {
            Origin: `https://localhost:${port}`,
            Cookie: "session=fixture-private-cookie",
            "Content-Type": "application/x-www-form-urlencoded",
            "X-Latex-Renderer-Client-IP": "203.0.113.1",
            "X-Latex-Renderer-Template": "fixture-private-proof",
          };
          // Watch creation too: Nginx may unlink a temporary file immediately.
          const writes: string[] = [];
          const watchers = ["body", "proxy"].map((dir) =>
            watch(join(root, dir), () => {
              writes.push(dir);
            }),
          );
          try {
            const form = "pairing=fixture-private-form".padEnd(256, "x");
            for (const body of [undefined, form]) {
              const result = await get(
                { ...headers, "X-Fixture-Redirect": "1" },
                body ? start : login,
                body ? "POST" : "GET",
                "127.0.0.1",
                body,
              );
              expect(result.status).toBe(body ? 303 : 302);
              expect(result.bytes.length).toBe(512 * 1024);
              expect(result.headers.location).toBe(redirect);
              expect(result.headers["set-cookie"]).toEqual(cookies);
              expect(result.headers["cache-control"]).toBe("private, no-store");
              expect(result.headers["referrer-policy"]).toBe("no-referrer");
              expect(result.headers["strict-transport-security"]).toBe(
                "max-age=63072000",
              );
            }
            expect(starts).toEqual([
              { path: login, origin: headers.Origin, form: "" },
              { path: start, origin: headers.Origin, form },
            ]);
            for (const path of [start, callback]) {
              for (const framing of [
                { "Content-Length": "257" },
                { "Transfer-Encoding": "chunked" },
              ]) {
                const rejected = await get(
                  { ...headers, ...framing },
                  path,
                  "POST",
                  "127.0.0.1",
                  form + "x",
                );
                expect(rejected.status).toBe(413);
                expect(rejected.headers["x-fixture-upstream"]).toBeUndefined();
              }
            }
            const forwarded = await get(headers, callback);
            expect(forwarded.headers["x-fixture-upstream"]).toBe("admin");
            const echoed = JSON.parse(forwarded.body) as {
              headers: Record<string, string>;
            };
            expect(echoed).toMatchObject({
              path: callback,
              method: "GET",
              headers: {
                origin: headers.Origin,
                cookie: headers.Cookie,
                "x-latex-renderer-client-ip": "127.0.0.1",
              },
            });
            expect(echoed.headers["x-latex-renderer-template"]).toBeUndefined();
            expect(writes).toEqual([]);
          } finally {
            for (const watcher of watchers) watcher.close();
          }
        }
        if (process.env.CI === "true") {
          const review = {
            ...local,
            publicOrigin: `https://localhost:${port}`,
          };
          const challenge = ingressTemplateChallenge(review);
          const name = "X-Latex-Renderer-Template";
          const key = name.toLowerCase();
          const input = challenge.headers[name];
          const nonce = input.slice(65);
          const wrong = { Host: "wrong.test" };
          const response = await get({ ...wrong, ...challenge.headers });
          expect(response.status).toBe(421);
          expect(response.headers[key]).toBe(nonce);
          expect(
            JSON.stringify(response.headers) + response.body,
          ).not.toContain(input.slice(0, 64));
          expect(response.headers["strict-transport-security"]).toBe(
            "max-age=63072000",
          );
          const replay = await get({ ...wrong, ...challenge.headers });
          const fresh = ingressTemplateChallenge(review);
          expect(replay.status).toBe(421);
          expect(replay.headers[key]).toBe(nonce);
          expect(
            fresh.matches({
              status: replay.status,
              headers: { [key]: [replay.headers[key]] },
            }),
          ).toBe(false);
          const other = ingressTemplateChallenge({
            ...review,
            listenAddress: "127.0.0.2",
          });
          for (const invalid of [
            "",
            nonce,
            input.slice(0, 64),
            other.headers[name],
            input.toUpperCase(),
            input + "0",
            input.slice(0, -1),
            input.slice(0, 65) + "arbitrary text",
          ]) {
            const denied = await get({ ...wrong, [name]: invalid });
            expect(denied.status).toBe(421);
            expect(denied.headers[key]).toBeUndefined();
          }
          const remote = await get(
            { ...wrong, ...challenge.headers },
            "/api/v1/health",
            "GET",
            probePeer,
          );
          expect(remote.status).toBe(421);
          expect(remote.headers[key]).toBeUndefined();
          const ordinary = await get(challenge.headers);
          expect(ordinary.status).toBe(200);
          expect(ordinary.headers[key]).toBeUndefined();
          expect(ordinary.body).not.toContain(input);
          expect(ordinary.body).not.toContain(key);
        }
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
        const expectStaticSecurity = ({
          distinct,
        }: Awaited<ReturnType<typeof get>>) => {
          expect(distinct["strict-transport-security"]).toEqual([
            "max-age=63072000",
          ]);
          expect(distinct["content-security-policy"]).toEqual([
            expect.stringContaining("frame-ancestors 'none'"),
          ]);
          expect(distinct["x-content-type-options"]).toEqual(["nosniff"]);
          expect(distinct["x-frame-options"]).toEqual(["DENY"]);
          expect(distinct["referrer-policy"]).toEqual(["no-referrer"]);
        };
        for (const path of ["/assets/site.js", "/docs/routing-fixture.html"]) {
          const invalid = await get({ Range: "bytes=999999-" }, path);
          expect(invalid.status).toBe(416);
          expectStaticSecurity(invalid);
          expect(invalid.headers["cache-control"] ?? "").not.toContain(
            "immutable",
          );
        }
        const digest = createHash("sha256")
          .update(assetBody)
          .digest("hex")
          .slice(0, 24);
        const directory = join(root, "assets", digest);
        mkdirSync(directory);
        for (const name of [...files, "login.js", "favicon.svg"]) {
          const path = "/assets/" + digest + "/" + name;
          writeFileSync(join(directory, name), assetBody);
          const found = await get({}, path);
          expect(found.status).toBe(200);
          expectStaticSecurity(found);
          expect(found.headers["cache-control"]).toBe(
            "public, max-age=31536000, immutable",
          );
          expect(found.body).toBe(assetBody);
          const absent = await get({}, path.replace(digest, "0".repeat(24)));
          expect(absent.status).toBe(404);
          expectStaticSecurity(absent);
          expect(absent.headers["cache-control"]).toBeUndefined();
        }
        const fonts = join(root, "assets/fonts");
        mkdirSync(fonts);
        for (const ext of ["woff2", "css"]) {
          const nameFor = (content: string) =>
            "inter." +
            createHash("sha256").update(content).digest("hex").slice(0, 16) +
            "." +
            ext;
          const oldName = nameFor("old");
          const newName = nameFor("new");
          const url = (name: string) => "/assets/fonts/" + name;
          writeFileSync(join(fonts, oldName), "old");
          expect((await get({}, url(oldName))).body).toBe("old");
          writeFileSync(join(fonts, newName), "new");
          for (const name of [oldName, newName]) {
            for (const method of ["GET", "HEAD"]) {
              const response = await get({}, url(name), method);
              expect(response.status).toBe(200);
              expectStaticSecurity(response);
              expect(response.body).toBe(
                method === "HEAD" ? "" : name === oldName ? "old" : "new",
              );
              expect(response.headers["cache-control"]).toBe(
                "public, max-age=31536000, immutable",
              );
              expect(response.headers["strict-transport-security"]).toBe(
                "max-age=63072000",
              );
              expect(response.headers["content-security-policy"]).toContain(
                "frame-ancestors 'none'",
              );
              expect(response.headers["x-content-type-options"]).toBe(
                "nosniff",
              );
              expect(response.headers["x-frame-options"]).toBe("DENY");
              expect(response.headers["referrer-policy"]).toBe("no-referrer");
            }
          }
          const partial = await get({ Range: "bytes=0-1" }, url(oldName));
          expect(partial.status).toBe(206);
          expectStaticSecurity(partial);
          expect(partial.body).toBe("ol");
          expect(partial.headers["cache-control"]).toBeUndefined();
          const error = await get({ Range: "bytes=1000-" }, url(oldName));
          expect(error.status).toBe(416);
          expectStaticSecurity(error);
          expect(error.headers["content-range"]).toBe("bytes */3");
          expect(error.headers["cache-control"]).toBeUndefined();
          expect(error.headers["strict-transport-security"]).toBe(
            "max-age=63072000",
          );
          expect(error.headers["content-security-policy"]).toContain(
            "frame-ancestors 'none'",
          );
          const precondition = await get(
            { "If-Match": '"unknown"' },
            url(oldName),
          );
          expect(precondition.status).toBe(412);
          expectStaticSecurity(precondition);
          expect(precondition.headers["cache-control"]).toBeUndefined();
          expect((await get({}, url(oldName))).headers["cache-control"]).toBe(
            "public, max-age=31536000, immutable",
          );
          rmSync(join(fonts, oldName));
          for (const method of ["GET", "HEAD"]) {
            const missing = await get({}, url(oldName), method);
            expect(missing.status).toBe(404);
            expectStaticSecurity(missing);
            expect(missing.headers["cache-control"]).toBeUndefined();
            expect(missing.headers["strict-transport-security"]).toBe(
              "max-age=63072000",
            );
          }
          expect((await get({}, url(newName))).body).toBe("new");
          for (const name of [
            "inter." + ext,
            "inter.0123456789abcde." + ext,
            "inter.0123456789abcdef0." + ext,
          ]) {
            writeFileSync(join(fonts, name), "legacy");
            const response = await get({}, url(name));
            expect(response.headers["x-fixture-upstream"]).toBe("web");
            expect(response.headers["cache-control"] ?? "").not.toContain(
              "immutable",
            );
          }
        }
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
        const gatewayPath = "/api/v1/environment";
        const rateLabel = (bucket: string, index: number) =>
          `${bucket} request #${index} from ${probePeer}, host uptime ${uptime()}s, responses through this request: ${JSON.stringify(peerHistory)}`;
        for (let count = 0; count < 21; count++) {
          const [method, target] = movedGatewayOperations[count] ?? [
            "GET",
            gatewayPath,
          ];
          const response = await get(probeHeaders, target, method, probePeer);
          expect(response.status, rateLabel("diagnostic", count + 1)).toBe(401);
          expect(response.headers[standaloneGatewayHeader.toLowerCase()]).toBe(
            await standaloneGatewayMarker(method, target),
          );
        }
        expect(
          (await get(probeHeaders, gatewayPath, "GET", probePeer)).status,
          rateLabel("diagnostic", 22),
        ).toBe(429);
        for (const [method, target] of movedGatewayOperations.slice(21)) {
          const response = await get(probeHeaders, target, method, "127.0.0.3");
          expect(response.status).toBe(401);
          expect(response.headers[standaloneGatewayHeader.toLowerCase()]).toBe(
            await standaloneGatewayMarker(method, target),
          );
        }
        for (let index = 1; index <= 22; index++) {
          const response = await get({}, gatewayPath, "GET", probePeer);
          expect(response.status, rateLabel("ordinary", index)).toBe(
            index <= 21 ? 401 : 429,
          );
        }

        const loginStatuses: number[] = [];
        for (let attempt = 0; attempt < 8; attempt++) {
          loginStatuses.push(
            (await get({}, "/auth/password/login", "POST")).status,
          );
        }
        expect(loginStatuses).toContain(429);
        expect((await get({}, "/admin/api/v1/me")).status).toBe(200);
        const wrongHost = await get({ Host: "wrong.test" });
        expect(wrongHost.status).toBe(421);
        expect(wrongHost.headers["x-latex-renderer-template"]).toBeUndefined();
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
        if (process.env.CI === "true") {
          for (const path of [
            "/auth/oidc/start?return_to=fixture-private-return",
            "/auth/oidc/callback?code=fixture-private-code",
          ])
            expect(
              (await get({ Cookie: "session=fixture-private-cookie" }, path))
                .status,
            ).toBe(502);
          const control = "/auth/oidc/start/other?control=visible";
          expect((await get({}, control)).status).toBe(502);
          await vi.waitUntil(() => proxy.output().includes(control));
          expect(proxy.output()).not.toMatch(
            /fixture-private|\/auth\/oidc\/(?:start|callback)[? ]/,
          );
        }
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
