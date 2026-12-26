import { readFileSync } from "node:fs";
import { createServer, get } from "node:https";
import { rootCertificates } from "node:tls";
import { githubFailure, networkFailure } from "./release-failure.mjs";

const hostname = "api.github.com";
const repository = "/repos/n624-dev/latex-renderer/";

export function allowedPath(path) {
  if (path === "/rate_limit") return true;
  if (!path.startsWith(repository)) return false;
  const route = path.slice(repository.length);
  return (
    route === "releases/latest" ||
    route === "branches/renderer-security-advisories" ||
    /^(?:releases|git\/ref)\/tags\/v\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(route) ||
    /^git\/ref\/tags\/ghcr-period\/(?:weekly-\d{4}-W\d{2}|monthly-\d{4}-\d{2})$/.test(
      route,
    ) ||
    /^git\/tags\/[a-f0-9]{40}$/.test(route) ||
    /^attestations\/sha256%3A[a-f0-9]{64}$/.test(route)
  );
}

// Never follow redirects, inherit client credentials or resolve through the
// fixture's hosts entry. Authenticate the upstream with Node's bundled roots.
export function relayHandler(address, token, request = get) {
  if (!/^[-A-Za-z0-9._~+/]+=*$/.test(token) || /\s/.test(token))
    throw new Error("Invalid release API credential");
  // Keep bounded request evidence in the runner, including successes and
  // in-flight requests. Never retain arbitrary headers or rejected targets.
  const recent = [];
  return (req, res) => {
    if (
      req.method === "GET" &&
      req.headers.host === hostname &&
      !req.headers.authorization &&
      req.url === "/ci-responses"
    ) {
      res
        .writeHead(200, { "cache-control": "no-store" })
        .end(JSON.stringify(recent));
      return;
    }
    if (
      req.method !== "GET" ||
      req.headers.host !== hostname ||
      req.headers.authorization ||
      !allowedPath(req.url)
    ) {
      res.writeHead(403, { "x-ci-relay": "denied" }).end();
      return;
    }
    const agent = req.headers["user-agent"];
    const entry = {
      route: req.url.slice(repository.length),
      client: [
        "latex-renderer-update-manager",
        "latex-renderer-update-helper",
        "latex-renderer-bootstrap",
      ].includes(agent)
        ? agent
        : "other",
      started: Date.now(),
    };
    recent.push(entry);
    if (recent.length > 64) recent.shift();
    const record = (status, reason) =>
      Object.assign(entry, { status, reason, time: Date.now() });
    const headers = { Host: hostname, Authorization: `Bearer ${token}` };
    for (const key of [
      "accept",
      "user-agent",
      "x-github-api-version",
      "cache-control",
      "if-none-match",
    ])
      if (req.headers[key]) headers[key] = req.headers[key];
    const upstream = request(
      {
        hostname: address,
        servername: hostname,
        ca: rootCertificates,
        path: req.url,
        headers,
        signal: globalThis.AbortSignal.timeout(30_000),
      },
      (reply) => {
        const { statusCode, headers } = reply;
        record(
          statusCode,
          githubFailure(statusCode, headers["x-ratelimit-remaining"]),
        );
        const response = {};
        for (const [key, value] of Object.entries(headers))
          if (
            key.startsWith("x-ratelimit-") ||
            [
              "content-type",
              "content-length",
              "content-encoding",
              "date",
              "retry-after",
              "etag",
              "last-modified",
              "cache-control",
              "link",
              "location",
              "x-github-request-id",
            ].includes(key)
          )
            response[key] = value;
        res.writeHead(statusCode, response);
        reply.on("error", (error) => {
          // The client sees a transport failure instead of this status.
          record(
            0,
            error.name === "AbortError" ? "network" : networkFailure(error),
          );
          res.destroy();
        });
        reply.pipe(res);
      },
    );
    upstream.on("error", (error) => {
      // Never print a ClientRequest, which contains its Authorization header.
      if (res.headersSent) return res.destroy();
      // Only the 30-second limit above aborts a request with an error.
      record(
        502,
        error.name === "AbortError" ? "network" : networkFailure(error),
      );
      res.writeHead(502).end();
    });
    res.on("close", () => upstream.destroy());
  };
}

if (import.meta.main) {
  if (process.getuid() !== 0) throw new Error("CI relay requires root");
  const server = createServer(
    {
      key: readFileSync("key"),
      cert: readFileSync("cert"),
    },
    relayHandler(process.argv[2], readFileSync("stdin", "utf8")),
  );
  server.listen(443, process.argv[3]);
}
