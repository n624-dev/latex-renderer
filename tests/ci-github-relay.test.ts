import { parse } from "yaml";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createServer, get, type RequestOptions } from "node:https";
import type { IncomingMessage } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { rootCertificates } from "node:tls";
import { createServer as createHttpServer, get as httpGet } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { allowedPath, relayHandler } from "../deploy/ci/github-relay.mjs";
import {
  mapHost,
  publicLookup,
  waitForRelay,
} from "../deploy/ci/install-github-relay.mjs";
import {
  deploymentFailure,
  githubFailure,
  matchingFailure,
  networkFailure,
} from "../deploy/ci/release-failure.mjs";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";

const repo = "/repos/n624-dev/latex-renderer/";
const host = "api.github.com";
const path = repo + "branches/renderer-security-advisories";

it("restricts the raw target to the repository reads used by the installed host", () => {
  for (const route of [
    "releases/latest",
    "releases/tags/v1.3.4-rc.5",
    "git/ref/tags/v1.7.4",
    "git/ref/tags/ghcr-period/weekly-2026-W50",
    "git/tags/" + "f".repeat(40),
    "attestations/sha256%3A" + "a".repeat(64),
  ])
    expect(allowedPath(repo + route)).toBe(true);
  expect(allowedPath("/rate_limit")).toBe(true);
  for (const url of [
    "/user",
    "//api.github.com/rate_limit",
    "/rate_limit?x",
    "https://" + host + path,
    path + "?token",
    path + "/../contents",
    path + "%2F..",
    repo + "issues",
    repo + "branches/main",
    path.replace("n624-dev", "other"),
    repo + "releases/tags/v1.2.3/extra",
  ])
    expect(allowedPath(url)).toBe(false);
});

it.each([
  "",
  "bad token",
  "bad\n",
  "bad\r\nheader",
  "bad\0token",
  "=",
  "bad=middle",
  "非ASCII",
])("rejects a malformed relay credential", (token) => {
  expect(() => relayHandler("192.0.2.1", token, vi.fn())).toThrow(
    "Invalid release API credential",
  );
});

it("forwards only GET to a pinned TLS peer and preserves GitHub's error and redirect", async () => {
  const tls = ingressTlsFixture({ subjectAltName: "DNS:" + host });
  const token = "fixture-._~+/0123456789==";
  const seen: IncomingMessage[] = [];
  const body = Buffer.from([0, 255, 42]);
  const upstream = createServer(
    { cert: tls.certificate, key: tls.key },
    (req, res) => {
      seen.push(req);
      res
        .writeHead(seen.length === 1 ? 429 : 302, {
          "x-ratelimit-remaining": "0",
          "retry-after": "120",
          location: "https://example.invalid/",
          "content-length": body.length,
          "set-cookie": "private",
        })
        .end(body);
    },
  );
  const options: RequestOptions[] = [];
  const forward = (
    input: RequestOptions,
    callback: (response: IncomingMessage) => void,
  ) => {
    options.push(input);
    return get(
      {
        ...input,
        hostname: "127.0.0.1",
        port: upstreamPort,
        ca: tls.certificate,
      },
      callback,
    );
  };
  const relay = createServer(
    { cert: tls.certificate, key: tls.key },
    relayHandler("192.0.2.1", token, forward as typeof get),
  );
  async function listen(server: typeof relay) {
    await once(server.listen(0, "127.0.0.1"), "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing port");
    return address.port;
  }
  const upstreamPort = await listen(upstream);
  const port = await listen(relay);
  function read(method = "GET", hostname = host, url = path) {
    return new Promise<IncomingMessage>((resolve, reject) => {
      get(
        {
          hostname: "127.0.0.1",
          port,
          servername: host,
          ca: tls.certificate,
          method,
          path: url,
          headers: {
            host: hostname,
            cookie: "private",
            accept: "application/json",
          },
        },
        resolve,
      ).once("error", reject);
    });
  }
  try {
    for (const reply of [
      await read("POST"),
      await read("GET", "example.invalid"),
      await read("GET", host, "/user"),
    ]) {
      expect(reply.statusCode).toBe(403);
      reply.resume();
    }
    expect(seen).toHaveLength(0);
    for (const status of [429, 302]) {
      const reply = await read();
      const chunks: Buffer[] = [];
      for await (const chunk of reply) chunks.push(chunk as Buffer);
      expect(Buffer.concat(chunks)).toEqual(body);
      expect(reply.statusCode).toBe(status);
      expect(reply.headers).toMatchObject({
        "retry-after": "120",
        "x-ratelimit-remaining": "0",
        location: "https://example.invalid/",
      });
      expect(JSON.stringify(reply.headers)).not.toContain(token);
      expect(reply.headers["set-cookie"]).toBeUndefined();
    }
    expect(seen).toHaveLength(2);
    expect(options[0]).toMatchObject({
      hostname: "192.0.2.1",
      servername: host,
      ca: rootCertificates,
    });
    expect(seen[0]?.headers).toMatchObject({
      authorization: "Bearer " + token,
      host,
      accept: "application/json",
    });
    expect(seen[0]?.headers.cookie).toBeUndefined();
    expect(seen[0]?.url).toBe(path);
    const history = await read("GET", host, "/ci-responses");
    let bodyText = "";
    for await (const chunk of history) bodyText += String(chunk);
    expect(bodyText).not.toContain(token);
    expect(bodyText).not.toContain("private");
    expect(JSON.parse(bodyText)).toMatchObject([
      { route: path.slice(repo.length), status: 429, reason: "allowance" },
      { route: path.slice(repo.length), status: 302, reason: null },
    ]);
    expect(seen).toHaveLength(2);
  } finally {
    relay.close();
    upstream.close();
    tls.cleanup();
  }
});

afterEach(() => vi.unstubAllGlobals());

it("requires the expected immutable release from the public product lookup", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ tag_name: "v1.3.4", immutable: true }),
    )
    .mockResolvedValueOnce(
      Response.json({ tag_name: "v1.3.4", immutable: false }),
    );
  vi.stubGlobal("fetch", fetch);
  await expect(publicLookup()).resolves.toBeUndefined();
  await expect(publicLookup()).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([
  [403, "0", true],
  [429, "0", true],
  [403, "1", false],
  [429, "", false],
  [404, "0", false],
] as const)(
  "public product lookup handles HTTP %s with remaining '%s'",
  async (status, remaining, tolerated) => {
    const fetch = vi.fn((_url: string, options: RequestInit) => {
      expect(new Headers(options.headers).has("authorization")).toBe(false);
      return Promise.resolve(
        new Response(null, {
          status,
          headers: { "x-ratelimit-remaining": remaining },
        }),
      );
    });
    vi.stubGlobal("fetch", fetch);
    if (tolerated) await expect(publicLookup()).resolves.toBeUndefined();
    else await expect(publicLookup()).rejects.toThrow(`HTTP ${status}`);
    expect(fetch).toHaveBeenCalledOnce();
    expect(globalThis.fetch).toBe(fetch);
  },
);

it("requires matching current evidence and defaults unknown failures to product/test", () => {
  const message = "Advisory catalog unavailable (HTTP 403)";
  const evidence = [
    {
      status: 403,
      started: 80,
      time: 100,
      reason: githubFailure(403, "0"),
      route: path.slice(repo.length),
      client: "other",
    },
  ];
  expect(matchingFailure(message, evidence, 1000)).toBe("allowance");
  expect(matchingFailure(message, evidence, 70_000)).toBeNull();
  expect(matchingFailure("HTTP 403", evidence, 1000)).toBeNull();
  expect(matchingFailure("Assertion failed", evidence, 1000)).toBeNull();
  expect(
    matchingFailure(message, [{ ...evidence[0], status: 200 }], 1000),
  ).toBeNull();
  expect(githubFailure(403, null)).toBeNull();
  expect(githubFailure(429, "1")).toBeNull();
  expect(githubFailure(503, "0")).toBe("github");
  expect(networkFailure({ cause: { code: "EAI_AGAIN" } })).toBe("network");
  expect(
    networkFailure({ cause: { code: "ERR_STREAM_PREMATURE_CLOSE" } }),
  ).toBe("network");
  expect(networkFailure({ code: "CERT_HAS_EXPIRED" })).toBeNull();
  expect(networkFailure(new DOMException("timed out", "TimeoutError"))).toBe(
    "network",
  );
  expect(
    networkFailure(new DOMException("cancelled", "AbortError")),
  ).toBeNull();
});

const manager = "latex-renderer-update-manager";
const helper = "latex-renderer-update-helper";
const tag = "v1.3.4";
const release = "releases/tags/" + tag;
const failure = { status: 503, reason: "github", started: 100, time: 200 };
const helperError =
  "Privileged Update Manager helper exited with code 1: GitHub request failed: HTTP 503";

it.each([
  ["GitHub release lookup failed: HTTP 503", manager, release],
  [
    "GitHub release tag lookup failed: HTTP 503",
    manager,
    "git/ref/tags/" + tag,
  ],
  [
    "GitHub annotated tag lookup failed: HTTP 503",
    manager,
    "git/tags/" + "a".repeat(40),
  ],
  [
    "GitHub attestation lookup failed: HTTP 503",
    manager,
    "attestations/sha256%3A" + "b".repeat(64),
  ],
  ["GitHub request failed: HTTP 503", helper, release],
  [helperError, helper, "git/ref/tags/" + tag],
  [
    "Deployment failed and the previous release was restored: Privileged Update Manager helper exited with code 1: " +
      "file:///opt/update-manager-helper.mjs:285\n    throw new Error(...)\n          ^\n\n" +
      "Error: GitHub request failed: HTTP 503\n    at githubJson (file:///opt/update-manager-helper.mjs:285:11)\n\nNode.js v24.15.0",
    helper,
    release,
  ],
  ["GitHub metadata request failed: HTTP 503 (attempt 3/3)", manager, release],
  [
    "Privileged Update Manager helper exited with code 75: Error: Application update preparation failed: " +
      "GitHub metadata request failed: HTTP 503 (attempt 1/3)",
    helper,
    release,
  ],
  ["GitHub metadata request deferred: HTTP 503; retry later", manager, release],
  ["Release request failed: HTTP 503", "latex-renderer-bootstrap", release],
  [
    "Period pin lookup failed: HTTP 503",
    "other",
    "git/ref/tags/ghcr-period/weekly-2026-W50",
  ],
  [
    "Period pin object lookup failed: HTTP 503",
    "other",
    "git/tags/" + "c".repeat(40),
  ],
] as const)(
  "correlates %s with the issuing client and API route",
  (message, client, route) => {
    const record = { ...failure, client, route };
    const unrelated = {
      ...failure,
      client: "other",
      route: path.slice(repo.length),
      time: 220,
    };
    expect(matchingFailure(message, [record, unrelated], 300)).toBe("github");
    expect(matchingFailure(message, [unrelated], 300)).toBeNull();
    expect(
      matchingFailure(message, [{ ...record, client: "unrelated" }], 300),
    ).toBeNull();
  },
);

it("rejects ambiguous, stale, superseded and mismatched evidence", () => {
  const message = "GitHub release lookup failed: HTTP 503";
  const record = { ...failure, client: manager, route: release };
  const next = { ...record, started: 210, time: 240 };
  for (const records of [
    [record, next],
    [record, { ...next, status: 200, reason: null }],
    [{ ...record, status: 200, time: 230 }, next],
    [record, { ...next, time: null }],
    [{ ...record, time: 310 }],
    [{ ...record, route: "git/ref/tags/" + tag }],
  ]) {
    expect(matchingFailure(message, records, 300)).toBeNull();
  }
  // Repeated statuses can only be the attempts that the message reports.
  const attempts = [record, next, { ...record, started: 250, time: 260 }];
  const retried = "GitHub metadata request failed: HTTP 503 (attempt 3/3)";
  expect(matchingFailure(retried, attempts, 300)).toBe("github");
  expect(
    matchingFailure(
      retried,
      [...attempts, { ...record, started: 270, time: 280 }],
      300,
    ),
  ).toBeNull();
  expect(matchingFailure(message, [record], 300, { since: 150 })).toBeNull();
  expect(matchingFailure(message, [record], 300, { until: 190 })).toBeNull();
  expect(
    matchingFailure(message, [record], 300, { path: "releases/latest" }),
  ).toBeNull();
  expect(matchingFailure(message, [record], 300, { tag: "v1.3.3" })).toBeNull();
  const response = [{ ...failure, client: helper, route: release }];
  expect(
    matchingFailure(helperError + "\nlocal error", response, 300),
  ).toBeNull();
  expect(
    matchingFailure(
      "Deployment failed and automatic rollback also failed: local; original failure: " +
        helperError,
      response,
      300,
    ),
  ).toBeNull();
});

it("only uses the terminal error from the failed deployment checkpoint", () => {
  const message = "Advisory catalog unavailable (HTTP 503)";
  const step = "quiesce-and-prepare-host";
  const check = `Deployment check: ${step}\nError: ${message}\n`;
  const trailer = `Deployment failed: step=${step} exit=1\n`;
  const evidence = [
    { ...failure, client: "other", route: path.slice(repo.length) },
  ];
  expect(
    matchingFailure(deploymentFailure(check + trailer, 1), evidence, 300),
  ).toBe("github");
  for (const output of [
    check +
      "Deployment check: local-health\nDeployment failed: step=local-health exit=1",
    check + "Deployment failed: step=local-health exit=1",
    check + "Error: local failure\n" + trailer,
    check + trailer + "error during cleanup",
    check + trailer.replace("exit=1", "exit=2"),
    check,
  ])
    expect(
      matchingFailure(deploymentFailure(output, 1), evidence, 300),
    ).toBeNull();
});

it("prints a single matching summary line without exposing unknown diagnostics", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-summary-"));
  const marker = join(dir, "reason");
  const summary = join(dir, "summary");
  try {
    for (const [reason, expected] of [
      ["allowance", "environment failure (GitHub API allowance exhausted)"],
      ["github", "environment failure (GitHub 5xx)"],
      ["network", "environment failure (runner network)"],
      ["unexpected private text", "product/test failure"],
    ] as const) {
      writeFileSync(marker, reason);
      writeFileSync(summary, "");
      const line = execFileSync(
        "bash",
        ["deploy/ci/report-release-failure.sh", marker],
        {
          encoding: "utf8",
          env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
        },
      );
      expect(line).toBe(`Hosted release cell failed — ${expected}\n`);
      expect(readFileSync(summary, "utf8")).toBe(line);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("selects the runner marker only when relay startup fails", () => {
  type Step = { id?: string; run?: string; env?: Record<string, string> };
  const workflow = parse(
    readFileSync(".github/workflows/installed-transition.yml", "utf8"),
  ) as {
    jobs: { transition: { steps: Step[] } };
  };
  const steps = workflow.jobs.transition.steps;
  expect(steps.find((step) => step.id === "relay")?.run).toContain(
    "install-github-relay.mjs",
  );
  const report = steps.find((step) =>
    step.run?.includes("report-release-failure.sh"),
  );
  if (!report?.run) throw new Error("Missing failure report");
  expect(report.env?.RELAY_OUTCOME).toBe("${{ steps.relay.outcome }}");
  for (const outcome of ["failure", "success", "skipped"]) {
    const marker = execFileSync(
      "bash",
      ["-eu", "-c", 'bash() { echo "$2"; }\n' + report.run],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          RUNNER_TEMP: "/fixture",
          RELAY_OUTCOME: outcome,
        },
      },
    );
    expect(marker.trim()).toBe(
      (outcome === "failure" ? "/run" : "/fixture") + "/ci-release-failure",
    );
  }
});

it("waits until the relay accepts connections and gives up after its attempts", async () => {
  const probe = createTcpServer();
  await once(probe.listen(0, "127.0.0.1"), "listening");
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  probe.close();
  await once(probe, "close");
  await expect(
    waitForRelay("127.0.0.1", address.port, 2),
  ).rejects.toMatchObject({ code: "ECONNREFUSED" });
  const relay = createTcpServer((socket) => socket.destroy());
  const ready = waitForRelay("127.0.0.1", address.port);
  setTimeout(() => relay.listen(address.port, "127.0.0.1"), 150);
  try {
    await expect(ready).resolves.toBeUndefined();
  } finally {
    relay.close();
  }
});

it("records a stalled upstream request as a network failure", async () => {
  const stalled = createTcpServer();
  await once(stalled.listen(0, "127.0.0.1"), "listening");
  const address = stalled.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  const handler = relayHandler("192.0.2.1", "fixture", ((
    input: RequestOptions,
    callback: (response: IncomingMessage) => void,
  ) =>
    get(
      {
        ...input,
        hostname: "127.0.0.1",
        port: address.port,
        signal: AbortSignal.timeout(50),
      },
      callback,
    )) as typeof get);
  const respond = (url: string) =>
    new Promise<[number, string]>((resolve) => {
      let status = 0;
      const response = {
        headersSent: false,
        on: vi.fn(),
        writeHead: (code: number) => {
          status = code;
          return response;
        },
        end: (body = "") => resolve([status, body]),
      };
      handler({ method: "GET", url, headers: { host } }, response);
    });
  try {
    expect((await respond(path))[0]).toBe(502);
    expect(JSON.parse((await respond("/ci-responses"))[1])).toMatchObject([
      { status: 502, reason: "network" },
    ]);
  } finally {
    stalled.close();
  }
});

it("replaces earlier host mappings of GitHub only", () => {
  expect(
    mapHost(
      "127.0.0.1 localhost\n127.0.0.2 api.github.com # proxy\n::1 ip6-localhost api.github.com\n# api.github.com\n127.0.0.3 xapi.github.com\n",
      "127.0.0.4",
      host,
    ),
  ).toBe(
    "127.0.0.1 localhost\n::1 ip6-localhost\n# api.github.com\n127.0.0.3 xapi.github.com\n127.0.0.4 api.github.com\n",
  );
});

it("records a response that breaks off and matches the client's transport failure", async () => {
  const cut = createTcpServer((socket) =>
    socket.once("data", () =>
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n{"),
    ),
  );
  await once(cut.listen(0, "127.0.0.1"), "listening");
  const address = cut.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  const handler = relayHandler("192.0.2.1", "fixture", ((
    input: RequestOptions,
    callback: (response: IncomingMessage) => void,
  ) =>
    httpGet(
      { host: "127.0.0.1", port: address.port, path: input.path },
      callback,
    )) as typeof get);
  const relay = createHttpServer(handler);
  await once(relay.listen(0, "127.0.0.1"), "listening");
  const local = relay.address();
  if (!local || typeof local === "string") throw new Error("Missing port");
  const read = (url: string) =>
    new Promise<string>((resolve, reject) => {
      httpGet(
        {
          host: "127.0.0.1",
          port: local.port,
          path: url,
          headers: { host, "user-agent": manager },
        },
        (response) => {
          let body = "";
          response
            .setEncoding("utf8")
            .on("data", (chunk: string) => {
              body += chunk;
            })
            .on("error", reject)
            .on("end", () => resolve(body));
        },
      ).on("error", reject);
    });
  try {
    await expect(read(repo + release)).rejects.toMatchObject({
      code: "ECONNRESET",
    });
    const evidence = JSON.parse(await read("/ci-responses")) as unknown;
    expect(evidence).toMatchObject([{ status: 0, reason: "network" }]);
    expect(
      matchingFailure(
        "GitHub metadata request failed: transient transport failure (attempt 3/3)",
        evidence,
      ),
    ).toBe("network");
    expect(
      matchingFailure(
        "GitHub metadata request failed: HTTP 503 (attempt 3/3)",
        evidence,
      ),
    ).toBeNull();
  } finally {
    relay.close();
    cut.close();
  }
});
