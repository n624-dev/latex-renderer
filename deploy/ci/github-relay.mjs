import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, get } from "node:https";
import { rootCertificates } from "node:tls";
import { githubFailure, networkFailure } from "./release-failure.mjs";

const hostname = "api.github.com";
const loopback = "127.0.0.4";
const repository = "/repos/n624-dev/latex-renderer/";

export function allowedPath(path) {
  if (path === "/rate_limit") return true;
  if (!path.startsWith(repository)) return false;
  const route = path.slice(repository.length);
  return route === "releases/latest" ||
    route === "branches/renderer-security-advisories" ||
    /^(?:releases|git\/ref)\/tags\/v\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(route) ||
    /^git\/ref\/tags\/ghcr-period\/(?:weekly-\d{4}-W\d{2}|monthly-\d{4}-\d{2})$/.test(route) ||
    /^git\/tags\/[a-f0-9]{40}$/.test(route) ||
    /^attestations\/sha256%3A[a-f0-9]{64}$/.test(route);
}

// Never follow redirects, inherit client credentials or resolve through the
// fixture's hosts entry. Authenticate the upstream with Node's bundled roots.
export function relayHandler(address, token, record, request = get) {
  if (!/^[-A-Za-z0-9._~+/]+=*$/.test(token) || /\s/.test(token))
    throw new Error("Invalid release API credential");
  return (req, res) => {
    if (req.method !== "GET" || req.headers.host !== hostname ||
        req.headers.authorization || !allowedPath(req.url)) {
      record(403, null);
      res.writeHead(403, { "x-ci-relay": "denied" }).end();
      return;
    }
    const headers = { Host: hostname, Authorization: `Bearer ${token}` };
    for (const key of ["accept", "user-agent", "x-github-api-version", "cache-control", "if-none-match"])
      if (req.headers[key]) headers[key] = req.headers[key];
    const upstream = request({
      hostname: address, servername: hostname, ca: rootCertificates,
      path: req.url, headers, signal: globalThis.AbortSignal.timeout(30_000),
    }, (reply) => {
      const { statusCode, headers } = reply;
      record(statusCode, githubFailure(statusCode, headers["x-ratelimit-remaining"]));
      const response = {};
      for (const [key, value] of Object.entries(headers))
        if (key.startsWith("x-ratelimit-") || [
          "content-type", "content-length", "content-encoding", "date", "retry-after",
          "etag", "last-modified", "cache-control", "link", "location", "x-github-request-id",
        ].includes(key)) response[key] = value;
      res.writeHead(statusCode, response);
      reply.on("error", () => res.destroy());
      reply.pipe(res);
    });
    upstream.on("error", (error) => {
      // Never print a ClientRequest, which contains its Authorization header.
      record(502, networkFailure(error));
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    });
    res.on("close", () => upstream.destroy());
  };
}

if (import.meta.main) {
  if (process.getuid() !== 0) throw new Error("CI relay requires root");
  const server = createServer({
    key: readFileSync("key"), cert: readFileSync("cert"),
  }, relayHandler(process.argv[2], readFileSync("token", "utf8"), (status, reason) => {
    writeFileSync("/run/ci-github-response", JSON.stringify({ status, reason, time: Date.now() }), { mode: 0o600 });
  }));
  server.listen(443, loopback, () => {
    // Docker can regenerate /etc/hosts on every boot.
    const entry = `${loopback} ${hostname}`;
    if (!readFileSync("/etc/hosts", "utf8").split("\n").includes(entry))
      appendFileSync("/etc/hosts", `\n${entry}\n`);
    execFileSync("/usr/bin/systemd-notify", ["--ready"]);
  });
}
