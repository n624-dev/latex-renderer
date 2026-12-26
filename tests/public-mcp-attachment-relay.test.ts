import { createPublicKey, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer, type RequestOptions } from "node:https";
import { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { setTimeout as delay } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { RendererDatabase } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { createAgent } from "../apps/public-mcp-agent/src/agent.js";
import { createAgentEnrollmentKeys } from "../apps/public-mcp-agent/src/enrollment.js";
import { createGateway } from "../apps/public-mcp-gateway/src/gateway.js";
import { browserMessages } from "../apps/public-mcp-gateway/src/browser-messages.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import { parseMcpEventStream } from "../apps/public-mcp-gateway/src/https-json.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import { createRemoteMcpHandler } from "../apps/remote-mcp/src/mcp.js";
import { dispatchRelayOperation } from "../apps/remote-mcp/src/relay-operations.js";
import { createLocalRelay } from "../apps/remote-mcp/src/relay-agent.js";
import { LocalRelayGrants } from "../apps/remote-mcp/src/relay-grants.js";
import {
  attachmentChunkBytes,
  attachmentFrameBytes,
} from "../packages/contracts/src/renderer-relay.js";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";
import { zipStoredFiles } from "../apps/admin-web/src/assets/render-script.js";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";
import { RelayReferences } from "../apps/public-mcp-gateway/src/relay-references.js";
import { publicGatewayBearer, switchToHttps } from "./helpers/public-mcp.js";
import { hasPreviousRelay, previousRelay } from "./helpers/previous-relay.js";
import { sourceLimitZip } from "./helpers/source-limit-files.js";

const host = "files.oaiusercontent.com";
const zip = sourceLimitZip(2);
const dns = vi.hoisted(() => vi.fn());
const destination = vi.hoisted(() => ({
  port: 0,
  requests: [] as RequestOptions[],
}));
vi.mock("node:dns/promises", () => ({ lookup: dns }));
vi.mock("node:https", async (original) => {
  const https = await original<typeof import("node:https")>();
  return {
    ...https,
    get(options: RequestOptions, receive: (response: IncomingMessage) => void) {
      destination.requests.push(options);
      return https.get(
        { ...options, hostname: "127.0.0.1", port: destination.port },
        receive,
      );
    },
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  destination.requests.length = 0;
});

async function fixture(
  serve: (request: IncomingMessage, response: ServerResponse) => void,
  options: {
    limit?: number;
    relayFetch?: typeof fetch;
    timeoutMs?: number;
    origins?: string;
    agentFrame?: number;
    gatewayFrame?: number;
    concurrency?: number;
    agent?: typeof createAgent;
    gateway?: typeof createGateway;
    renderer?: typeof createLocalRelay;
  } = {},
) {
  vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", "");
  dns.mockReset().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  const root = await mkdtemp(join(tmpdir(), "attachment-test-"));
  const tls = ingressTlsFixture({ subjectAltName: `IP:127.0.0.1,DNS:${host}` });
  const trust = getCACertificates("default");
  setDefaultCACertificates([...trust, tls.certificate.toString()]);
  const server = createServer({ cert: tls.certificate, key: tls.key }, serve);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP");
  destination.port = address.port;
  const origin = `https://127.0.0.1:${address.port}`;
  const gatewayRoot = await mkdtemp(join(root, "gateway-"));
  const store = new SqliteConnectionStore(join(gatewayRoot, "gateway.db"));
  const key = Buffer.alloc(32, 7);
  const gateway = (options.gateway ?? createGateway)({
    origin,
    store,
    version: "test",
    fileOrigins: options.origins,
    secrets: {
      refresh: key,
      pairing: key,
      references: key,
      https: new HttpsCredentialKeys("test", new Map([["test", key]])),
    },
    limits: {
      maxSourceBytes: options.limit ?? 20 * 1024 ** 2,
      maxResponseBytes: options.gatewayFrame ?? 1024 ** 2,
      maxBodyBytes: 1024 ** 2,
      maxDownloadBytes: 1024 ** 2,
      pending: 16,
      registrations: 16,
      maxSockets: 12,
      concurrency: options.concurrency ?? 2,
      timeoutMs: options.timeoutMs ?? 10_000,
      attempts: { perInstance: 2, perTransport: 2, total: 4 },
    },
    dcrRedirectUris: new Set(["https://client.example.com/callback"]),
    cimdClients: new Map([
      [
        "https://client.example.com/client.json",
        { redirectUris: new Set(["https://client.example.com/callback"]) },
      ],
    ]),
    allowRegistration: () => true,
  });
  server.on("upgrade", (...args) => gateway.server.emit("upgrade", ...args));
  const database = new RendererDatabase(":memory:");
  database.migrate();
  database.users.insertInvitation({
    id: "user",
    displayName: "Test",
    role: "admin",
    createdBy: "test",
    timestamp: new Date().toISOString(),
  });
  const publicOrigin = "https://renderer.example.test";
  const renders = new RemoteRenderService(
    database,
    root,
    "renderer:test",
    publicOrigin,
    100,
    1024 ** 3,
    join(root, "environment"),
  );
  const mcp = createRemoteMcpHandler(renders, "test");
  const grants = new LocalRelayGrants(":memory:");
  const cleanup: (() => Promise<void>)[] = [];
  onTestFinished(async () => {
    await Promise.all(cleanup.map((stop) => stop()));
    gateway.closeConnections();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    grants.close();
    database.close();
    store.close();
    setDefaultCACertificates(trust);
    tls.cleanup();
    await rm(root, { recursive: true, force: true });
  });

  async function connect() {
    const keys = createAgentEnrollmentKeys();
    const { instanceId } = keys;
    store.putVerifiedInstance({
      id: instanceId,
      publicKey:
        createPublicKey(keys.instancePrivateKey).export({ format: "jwk" }).x ??
        "",
    });
    const transport = store.addTransport(instanceId, {
      kind: "agent",
      publicKey:
        createPublicKey(keys.agentPrivateKey).export({ format: "jwk" }).x ?? "",
    });
    const profile = store.profileFor(instanceId, "user");
    const scopes = ["mcp:read", "mcp:render"] as const;
    const grant = grants.create("user", 1, scopes, Date.now());
    const auth = store.createAuthorization(
      {
        profileId: profile.id,
        transportId: transport.id,
        localGrantId: grant,
        scopes,
        expiresAt: Date.now() + 86400_000,
      },
      Date.now(),
    );
    const bearer = publicGatewayBearer(gateway.tokens, auth);
    const secret = "a".repeat(43);
    const localFetch = vi.fn<typeof fetch>((url, init) => {
      const request = new Request(url, init);
      request.headers.set("Host", "127.0.0.1:3104");
      return local.handle(request);
    });
    const settings = {
      origin,
      instanceId,
      transportId: transport.id,
      key: keys.agentPrivateKey,
      maximumBytes: options.agentFrame ?? 1024 ** 2,
      capacity: 2,
      timeoutMs: 15_000,
      secret,
      adminSecret: "b".repeat(43),
      localPort: 0,
      localFetch,
    };
    const agent = (options.agent ?? createAgent)(settings);
    agent.server.listen(0, "127.0.0.1");
    await once(agent.server, "listening");
    const localAddress = agent.server.address();
    if (!localAddress || typeof localAddress === "string")
      throw new Error("Expected local TCP");
    settings.localPort = localAddress.port;
    const agentOrigin = `http://127.0.0.1:${localAddress.port}`;
    const browserAuth = legacyTestBrowserAuth(database, {
      verify: () => Promise.reject(new Error("Unexpected sign-in")),
    });
    const local = (options.renderer ?? createLocalRelay)(
      {
        database,
        publicOrigin,
        mcp,
        browserAuth,
      },
      {
        instanceId,
        grants,
        secret,
        agentOrigin,
        relayFetch: options.relayFetch ?? fetch,
      },
    );
    const stop = new AbortController();
    const running = agent.connection.run(stop.signal);
    cleanup.push(async () => {
      stop.abort();
      await running;
      if ("closeAllConnections" in agent.server)
        agent.server.closeAllConnections();
      await new Promise<void>((resolve) => agent.server.close(() => resolve()));
    });
    await vi.waitFor(() => expect(agent.connection.online).toBe(true));
    const invoke = async (
      name: string,
      args: unknown,
      signal?: AbortSignal,
      token = bearer,
    ) => {
      const incoming = new Request(origin + "/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: "Bearer " + token,
        },
        ...(signal && { signal }),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      // Like the HTTP server, keep the caller's own signal.
      if (signal) Object.defineProperty(incoming, "signal", { value: signal });
      const response = await gateway.fetch(incoming);
      const text = await response.text();
      const reply = (
        text.startsWith("event:") || text.startsWith("data:")
          ? parseMcpEventStream(text)
          : JSON.parse(text)
      ) as {
        result?: {
          structuredContent: {
            error?: { code: string };
            result?: Record<string, unknown>;
          };
        };
      };
      return { status: response.status, ...reply.result?.structuredContent };
    };
    await vi.waitFor(async () => {
      const reply = await invoke("get_source_attachment_status", {
        idempotencyKey: randomUUID(),
      });
      expect(reply.result?.status).toBe("unknown");
    });
    return {
      invoke,
      local,
      browserAuth,
      switchRoute: () => switchToHttps(store, auth, keys.instancePrivateKey),
      origin,
      bearer,
      grant,
      auth,
      stop,
      agentOrigin,
      localFetch,
      agent,
      call: (path: string, signal?: AbortSignal, token?: string) =>
        invoke(
          "import_source_attachment",
          { idempotencyKey: randomUUID(), file: file(path) },
          signal,
          token,
        ),
    };
  }
  return {
    ...(await connect()),
    mcp,
    connect,
    database,
    grants,
    store,
    gatewayRoot,
    gateway,
  };
}

function file(path: string) {
  return {
    download_url: `https://${host}/${path}`,
    file_id: randomUUID(),
    file_name: path.split("?")[0] ?? path,
  };
}

it("imports ZIP, loose files and PDF through the authenticated file socket without direct Renderer origins", async () => {
  const logs = vi.spyOn(console, "info").mockImplementation(() => {});
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  const marker = "attachment-test-contents";
  const pdf = Buffer.concat([
    Buffer.from("%PDF-" + marker),
    Buffer.alloc(512 * 1024, 65),
  ]);
  const f = await fixture((req, res) => {
    if (req.url?.startsWith("/unavailable.zip")) res.writeHead(410).end(marker);
    else if (req.url === "/doc.pdf") res.end(pdf);
    else if (req.url === "/main.tex" || req.url === "/extra.sty")
      res.end(marker);
    else res.end(zip);
  });
  const reply = await f.call("sample-archive.zip?temporary=example");
  expect(reply.result).toMatchObject({
    archiveReceipt: {
      originalName: "sample-archive.zip",
      sha256: sha256Hex(zip),
    },
  });
  expect(destination.requests).toMatchObject([
    {
      hostname: "93.184.216.34",
      servername: host,
      agent: false,
      rejectUnauthorized: true,
      path: "/sample-archive.zip?temporary=example",
    },
  ]);
  expect(JSON.stringify(f.localFetch.mock.calls)).not.toContain(
    "temporary=example",
  );
  expect(
    (
      await f.invoke("import_source_attachment", {
        idempotencyKey: randomUUID(),
        files: [file("main.tex"), file("extra.sty")],
      })
    ).result,
  ).toMatchObject({ entrypoint: "main.tex" });
  expect(
    (
      await f.invoke("request_attached_pdf_inspection", {
        idempotencyKey: randomUUID(),
        file: file("doc.pdf"),
      })
    ).result,
  ).toMatchObject({ pdfSha256: sha256Hex(pdf) });
  const outgoing = new ServerResponse(new IncomingMessage(new Socket()));
  const gatewayFetch = f.gateway.fetch;
  vi.spyOn(f.gateway, "fetch").mockImplementationOnce((request) =>
    gatewayFetch(request, outgoing),
  );
  expect((await f.call("unavailable.zip?temporary=expired")).error?.code).toBe(
    "ATTACHMENT_EXPIRED",
  );
  outgoing.emit("close");
  expect(errors).toHaveBeenCalledWith(
    expect.stringContaining("public_mcp_gateway.stream_failed"),
  );
  const privateValues =
    /attachment-test-contents|temporary=|sample-archive\.zip|unavailable\.zip|extra\.sty|doc\.pdf/;
  for (const entry of await readdir(f.gatewayRoot)) {
    expect(entry).toMatch(/^gateway\.db(-wal|-shm)?$/);
    const bytes = await readFile(join(f.gatewayRoot, entry));
    expect(bytes.toString("latin1")).not.toMatch(privateValues);
  }
  expect(logs).toHaveBeenCalled();
  for (const output of [logs, errors, warnings])
    expect(JSON.stringify(output.mock.calls)).not.toMatch(privateValues);
});

it.each([
  "lost",
  "pending",
  "received",
  "unsupported",
  "busy",
  "relay busy",
  "interrupted",
  "duplicate",
  "cancelled",
])("checks the local grant during pairing (%s)", async (ack) => {
  const events = new EventEmitter();
  const f = await fixture((_req, res) => res.end(zip), {
    concurrency: 1,
    relayFetch: async (url, init) => {
      const reply = await fetch(url, init);
      if (
        url instanceof URL &&
        url.pathname === "/pair/approve" &&
        (ack === "lost" || ack === "pending")
      ) {
        expect(await reply.json()).toBe(true);
        events.emit("recorded");
        if (ack === "pending") await once(events, "release");
        throw new Error("Approval reply interrupted");
      }
      return reply;
    },
  });
  function pauseNextCall() {
    const localFetch = f.localFetch.getMockImplementation();
    if (!localFetch) throw new Error("Missing Renderer fixture");
    f.localFetch.mockImplementationOnce(async (...args) => {
      events.emit("started");
      await once(events, "release");
      return localFetch(...args);
    });
  }
  let inFlight;
  if (ack === "relay busy") {
    pauseNextCall();
    inFlight = f.invoke("get_renderer_capabilities", {});
    await once(events, "started");
  }
  f.switchRoute();
  const user = f.database.users.get("user");
  if (!user) throw new Error("Missing test account");
  vi.spyOn(f.browserAuth, "authenticateSession").mockReturnValue({
    user,
    authMode: "cloudflare-access",
  });
  const references = new RelayReferences(Buffer.alloc(32, 7));
  const id = f.auth.id;
  let cookie = `relay_manage_${id}=${references.seal(f.auth, "manage-connection", id)}`;
  const manage = (action: string, flow = "", signal?: AbortSignal) => {
    const request = new Request(f.origin + "/oauth/connection", {
      method: "POST",
      headers: { Origin: f.origin, Cookie: cookie, "Accept-Language": "ja" },
      body: new URLSearchParams({ id, action, flow }),
    });
    if (signal) Object.defineProperty(request, "signal", { value: signal });
    return f.gateway.fetch(request);
  };
  const start = await manage("switch");
  const session = start.headers.get("Set-Cookie")?.split(";")[0] ?? "";
  const flow = /^relay_consent_(.+)=/.exec(session)?.[1] ?? "";
  cookie += "; " + session;
  const code = /class="code">([0-9]{8})/.exec(await start.text())?.[1] ?? "";
  const csrf = "a".repeat(43);
  const post = (fields: Record<string, string>) =>
    f.local.handle(
      new Request("https://renderer.example.test/oauth/relay", {
        method: "POST",
        headers: { Cookie: "relay_csrf=" + csrf },
        body: new URLSearchParams({ csrf, ...fields }),
      }),
    );
  expect((await post({ action: "claim", code })).status).toBe(200);
  const approval = post({ action: "approve", claim: flow });
  try {
    if (ack === "pending") await once(events, "recorded");
    else expect((await approval).status).toBe(ack === "lost" ? 503 : 200);
    expect(await (await manage("switch-status", flow)).text()).toContain(
      "switch-confirm",
    );
    const confirm = () => manage("switch-confirm", flow);
    if (ack === "unsupported")
      f.localFetch.mockResolvedValueOnce(new Response(null, { status: 400 }));
    if (ack === "busy" || ack === "relay busy" || ack === "interrupted") {
      if (ack === "interrupted")
        f.localFetch.mockRejectedValueOnce(new Error("Renderer unavailable"));
      if (ack === "busy")
        f.localFetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
      const busy = await confirm();
      events.emit("release");
      if (inFlight) await inFlight;
      expect(busy.status).toBe(503);
      const text = await busy.text();
      expect(text).toContain("switch-confirm");
      expect(text).toContain("HTTPS → ");
    }
    if (ack === "cancelled") {
      const controller = new AbortController();
      pauseNextCall();
      const cancelled = manage("switch-confirm", flow, controller.signal);
      await once(events, "started");
      controller.abort();
      expect((await cancelled).status).toBe(503);
      events.emit("release");
      expect(f.gateway.tokens.authenticate(f.bearer)?.localGrantId).toBe(
        "https-grant",
      );
    }
    if (ack === "duplicate") pauseNextCall();
    const confirmation = confirm();
    if (ack === "duplicate") {
      await once(events, "started");
      const duplicate = await confirm();
      events.emit("release");
      expect.soft(duplicate.status).toBe(503);
    }
    const result = await confirmation;
    if (
      ack === "received" ||
      ack === "busy" ||
      ack === "relay busy" ||
      ack === "interrupted" ||
      ack === "duplicate" ||
      ack === "cancelled"
    ) {
      expect(f.gateway.tokens.authenticate(f.bearer)?.transportId).toBe(
        f.auth.transportId,
      );
    } else {
      expect(result.status).toBe(409);
      expect(await result.text()).toContain(
        ack === "unsupported"
          ? browserMessages.ja.updateRequired
          : browserMessages.ja.connectionUnavailable,
      );
      expect(f.gateway.tokens.authenticate(f.bearer)?.localGrantId).toBe(
        "https-grant",
      );
      expect(f.store.httpsCredentials(id, Date.now())?.envelope).toBe(
        "fixture-credentials",
      );
    }
  } finally {
    events.emit("release");
    await approval;
  }
});

it.each(["get_renderer_capabilities", "import_source_attachment"])(
  "keeps HTTPS active on a delayed 401 from the previous agent for %s",
  async (name) => {
    const f = await fixture((_req, res) => res.end(zip));
    f.localFetch.mockImplementationOnce(() => {
      f.switchRoute();
      return Promise.resolve(new Response(null, { status: 401 }));
    });
    const reply =
      name === "import_source_attachment"
        ? await f.call("test.zip")
        : await f.invoke(name, {});
    expect(reply.error?.code).toBe("reauthentication_required");
    expect(f.gateway.tokens.authenticate(f.bearer)?.localGrantId).toBe(
      "https-grant",
    );
  },
);

it("stops a pending attachment read when its route changes", async () => {
  const replies: unknown[] = [];
  const f = await fixture(
    (_req, res) => {
      f.switchRoute();
      res.end(zip);
    },
    {
      relayFetch: async (url, init) => {
        const reply = await fetch(url, init);
        replies.push(await reply.clone().json());
        return reply;
      },
    },
  );
  expect((await f.call("test.zip")).error?.code).toBe("ATTACHMENT_UNAVAILABLE");
  expect(replies[0]).not.toHaveProperty("data");
  expect(f.database.sources.list()).toHaveLength(0);
});

it("requires tool authorization, a current local grant and a matching live file handle", async () => {
  const f = await fixture((_req, res) => res.end(zip));
  expect((await f.call("test", undefined, "invalid")).status).toBe(401);
  const read = f.store.createAuthorization(
    {
      ...f.auth,
      localGrantId: "read-only",
      scopes: ["mcp:read"],
    },
    Date.now(),
  );
  expect(
    (
      await f.call(
        "test",
        undefined,
        publicGatewayBearer(f.gateway.tokens, read),
      )
    ).error?.code,
  ).toBe("insufficient_scope");
  expect(
    (await fetch(f.agentOrigin + "/attachment/read", { method: "POST" }))
      .status,
  ).toBe(404);
  await expect(
    f.agent.connection.readAttachment(
      {
        handle: randomUUID(),
        offset: 0,
        maxBytes: 1000,
      },
      AbortSignal.timeout(1000),
    ),
  ).rejects.toThrow();
  f.grants.revoke(f.grant);
  expect((await f.call("test")).error?.code).toBe("reauthentication_required");
  expect(dns).not.toHaveBeenCalled();
});

it("checks the exact origin and public address before fetching", async () => {
  const f = await fixture((_req, res) => res.end(zip));

  const wrong = await f.invoke("import_source_attachment", {
    idempotencyKey: randomUUID(),
    file: { ...file("wrong"), download_url: "https://other.example.test/file" },
  });
  expect(wrong.error?.code).toBe("ATTACHMENT_ORIGIN_INVALID");
  expect(dns).not.toHaveBeenCalled();
  dns.mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
  expect((await f.call("private")).error?.code).toBe(
    "ATTACHMENT_ORIGIN_INVALID",
  );
  expect(destination.requests).toHaveLength(0);
});

it("refuses redirects, partial and oversized bodies", async () => {
  const f = await fixture(
    (req, res) => {
      switch (req.url) {
        case "/redirect":
          return res.writeHead(302, { location: "/other" }).end();
        case "/range":
          return res.writeHead(206).end(zip);
        case "/short":
          res.writeHead(200, { "content-length": zip.length + 1 });
          res.write(zip);
          setTimeout(() => res.destroy(), 10);
          return;
        case "/encoded":
          return res.writeHead(200, { "content-encoding": "gzip" }).end(zip);
        case "/type":
          return res.writeHead(200, { "content-type": "text/html" }).end(zip);
        case "/large":
          return res.end(Buffer.alloc(4097));
        case "/chunked":
          res.write(Buffer.alloc(4096));
          return res.end("x");
        default:
          return res.end(zip);
      }
    },
    { limit: 4096 },
  );
  for (const path of ["redirect", "range", "short", "encoded", "type"])
    expect((await f.call(path)).error?.code, path).toBe(
      "ATTACHMENT_UNAVAILABLE",
    );
  for (const path of ["large", "chunked"])
    expect((await f.call(path)).error?.code).toBe("SOURCE_ARCHIVE_SIZE");
  expect(destination.requests).toHaveLength(7);
  expect(f.database.sources.list()).toHaveLength(0);
});

it("requires a matching final length and digest before publication", async () => {
  let change = "size";
  const f = await fixture((_req, res) => res.end(zip), {
    relayFetch: async (url, init) => {
      const reply = (await (await fetch(url, init)).json()) as Record<
        string,
        unknown
      >;
      if ("sha256" in reply)
        reply[change] = change === "size" ? 1 : "0".repeat(64);
      return Response.json(reply);
    },
  });
  for (change of ["size", "sha256"]) {
    expect((await f.call("test.zip")).error?.code).toBe(
      "ATTACHMENT_UNAVAILABLE",
    );
    expect(f.database.sources.list()).toHaveLength(0);
  }
});

it("limits simultaneous calls per connection and overall and ends upstream reads on cancellation and disconnect", async () => {
  const closed: string[] = [];
  const f = await fixture((req, res) => {
    res.on("close", () => closed.push(req.url ?? ""));
    res.write("pending");
  });
  const second = await f.connect();
  const third = await f.connect();
  const controller = new AbortController();
  const first = f.call("first", controller.signal).catch(() => undefined);
  await vi.waitFor(() => expect(destination.requests).toHaveLength(1));
  expect((await f.call("busy")).error?.code).toBe("gateway_busy");
  const other = second.call("second");
  await vi.waitFor(() => expect(destination.requests).toHaveLength(2));
  expect((await third.call("busy")).error?.code).toBe("gateway_busy");
  // Cancellation must not depend on objects that only a signal refers to.
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  for (let round = 0; round < 3; round++) {
    collect();
    await delay(10);
  }
  second.stop.abort();
  controller.abort();
  await vi.waitFor(() =>
    expect(closed.toSorted()).toEqual(["/first", "/second"]),
  );
  await first;
  expect((await other).error?.code).toBe("connection_offline");
  expect(f.database.sources.list()).toHaveLength(0);
});

it("bounds buffering while the Renderer pauses and limits handles to their file channel and call", async () => {
  const block = Buffer.alloc(64 * 1024, 65);
  const events = new EventEmitter();
  let sent = 0;
  let handle = "";
  const f = await fixture(
    (_req, res) => {
      function write() {
        while (sent < 32 * 1024 ** 2) {
          sent += block.length;
          if (!res.write(block)) {
            res.once("drain", write);
            return;
          }
        }
        res.end();
      }
      write();
    },
    {
      limit: 32 * 1024 ** 2,
      relayFetch: async (url, init) => {
        if (typeof init?.body !== "string")
          throw new Error("Expected a pull request");
        const body = JSON.parse(init.body) as {
          handle: string;
          offset: number;
        };
        const reply = await fetch(url, init);
        if (body.offset === 0) {
          handle = body.handle;
          events.emit("pause");
          await once(events, "resume");
        }
        return reply;
      },
    },
  );
  const other = await f.connect();
  const before = process.memoryUsage().arrayBuffers;
  const call = f.call("large.zip");
  await Promise.race([
    once(events, "pause"),
    call.then((reply) => {
      throw new Error(JSON.stringify(reply));
    }),
  ]);
  try {
    await delay(150);
    expect(sent).toBeLessThan(16 * 1024 ** 2);
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(
      8 * 1024 ** 2,
    );
    for (const peer of [f, other])
      await expect(
        peer.agent.connection.readAttachment(
          {
            handle,
            offset: 0,
            maxBytes: 1024,
          },
          AbortSignal.timeout(1000),
        ),
      ).rejects.toThrow();
    expect(destination.requests).toHaveLength(1);
    f.store.revokeAuthorization(f.auth.id, Date.now());
  } finally {
    events.emit("resume");
  }
  expect((await call).error?.code).toBe("ATTACHMENT_UNAVAILABLE");
  await expect(
    f.agent.connection.readAttachment(
      {
        handle,
        offset: 0,
        maxBytes: 1024,
      },
      AbortSignal.timeout(1000),
    ),
  ).rejects.toThrow();
  expect(f.database.sources.list()).toHaveLength(0);
});

it("keeps the Renderer HTTPS path direct when agent imports are disabled", async () => {
  const f = await fixture((_req, res) => res.end(zip), { origins: "" });
  expect((await f.call("test.zip")).error?.code).toBe("attachment_unsupported");
  expect(destination.requests).toHaveLength(0);
  const response = await direct(f.mcp, "test.zip");
  expect(await response.json()).toMatchObject({
    result: { structuredContent: { success: true } },
  });
  expect(destination.requests).toHaveLength(1);
});

it("stops a stalled source at the gateway operation deadline", async () => {
  const closed = vi.fn();
  const f = await fixture(
    (_req, res) => {
      res.on("close", closed);
      res.write("waiting");
    },
    { timeoutMs: 800 },
  );
  expect((await f.call("slow")).error?.code).toBe("operation_expired");
  await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  expect(f.database.sources.list()).toHaveLength(0);
});

function direct(mcp: ReturnType<typeof createRemoteMcpHandler>, path: string) {
  vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", `https://${host}`);
  return dispatchRelayOperation({
    handler: mcp,
    publicOrigin: "https://renderer.example.test",
    userId: "user",
    clientId: "test",
    scopes: ["mcp:render"],
    operation: {
      method: "tools/call",
      name: path.endsWith(".pdf")
        ? "request_attached_pdf_inspection"
        : "import_source_attachment",
      arguments: { file: file(path), idempotencyKey: randomUUID() },
    },
    signal: AbortSignal.timeout(2000),
  });
}

it("withholds the digest and completion after a response parser error", async () => {
  const replies: unknown[] = [];
  const f = await fixture(
    (req) => {
      req.socket.end(
        "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\n%PDF-extra",
      );
    },
    {
      relayFetch: async (url, init) => {
        const reply: unknown = await (await fetch(url, init)).json();
        replies.push(reply);
        return Response.json(reply);
      },
    },
  );
  const reply = await f.invoke("request_attached_pdf_inspection", {
    file: file("doc.pdf"),
    idempotencyKey: randomUUID(),
  });
  expect(replies).toEqual([{ error: "ATTACHMENT_UNAVAILABLE" }]);
  expect(reply.error?.code).toBe("ATTACHMENT_UNAVAILABLE");
  expect(await (await direct(f.mcp, "doc.pdf")).json()).toMatchObject({
    result: { isError: true },
  });
});

it.each(["direct", "relay"])(
  "releases %s slots after protocol switches",
  async (mode) => {
    const f = await fixture((req, res) => {
      if (req.url === "/ok.zip") return res.end(zip);
      req.socket.end(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: example\r\n\r\n",
      );
    });
    const call = async (path: string) => {
      if (mode === "relay") return (await f.call(path)).error?.code;
      const reply = (await (await direct(f.mcp, path)).json()) as {
        result: { structuredContent: { error?: { code: string } } };
      };
      return reply.result.structuredContent.error?.code;
    };
    for (let i = 0; i < 3; ++i)
      expect(
        await Promise.race([call("switch.zip"), delay(1000, "pending")]),
      ).toBe("ATTACHMENT_UNAVAILABLE");
    expect(await call("ok.zip")).toBeUndefined();
    expect(destination.requests).toHaveLength(4);
  },
);

it.each([
  ["archive.zip", "binary/octet-stream"],
  ["document.pdf", "application/x-pdf"],
  ["closed.zip", ""],
  ["standard.zip", "application/zip; charset=binary"],
  ["standard.pdf", "application/pdf"],
  ["generic.zip", "application/octet-stream"],
  ["without.zip", undefined],
] as const)(
  "preserves direct HTTPS delivery of %s and checks relay headers",
  async (path, type) => {
    const pdf = path.endsWith(".pdf");
    const body = pdf ? Buffer.from("%PDF-test") : zip;
    const f = await fixture((req, res) => {
      if (type === "") {
        req.socket.end(
          Buffer.concat([
            Buffer.from("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n"),
            body,
          ]),
        );
        return;
      }
      if (type) res.setHeader("Content-Type", type);
      res.end(body);
    });
    expect(await (await direct(f.mcp, path)).json()).toMatchObject({
      result: { structuredContent: { success: true } },
    });
    const reply = await f.invoke(
      pdf ? "request_attached_pdf_inspection" : "import_source_attachment",
      {
        file: file(path),
        idempotencyKey: randomUUID(),
      },
    );
    if (
      type === "" ||
      type === "binary/octet-stream" ||
      type === "application/x-pdf"
    )
      expect(reply.error?.code).toBe("ATTACHMENT_UNAVAILABLE");
    else expect(reply.result).toBeDefined();
  },
);

async function checkCapabilities(
  f: Awaited<ReturnType<typeof fixture>>,
  enabled: boolean,
) {
  const reply = await f.invoke("get_renderer_capabilities", {});
  const capabilities = reply.result?.capabilities as {
    attachmentImport: boolean;
    connection: { operations: string[] };
  };
  expect(capabilities.attachmentImport).toBe(enabled);
  for (const tool of [
    "import_source_attachment",
    "request_attached_pdf_inspection",
  ])
    expect(capabilities.connection.operations.includes(tool)).toBe(enabled);
}

it.each(["agent", "gateway"])(
  "declines relay on a 128 KiB %s channel and keeps other calls available",
  async (side) => {
    const f = await fixture(
      (_req, res) => res.end(Buffer.alloc(attachmentChunkBytes)),
      {
        [side + "Frame"]: 128 * 1024,
      },
    );
    await checkCapabilities(f, false);
    expect((await f.call("large.zip")).error?.code).toBe(
      "agent_upgrade_required",
    );
    await checkCapabilities(f, false);
    expect(destination.requests).toHaveLength(0);
  },
);

it.skipIf(!hasPreviousRelay)(
  "negotiates the v1.7.8 agent proof without attachment delivery",
  async () => {
    const previous = await previousRelay<{ createAgent: typeof createAgent }>(
      "public-mcp-agent",
      "agent",
    );
    const f = await fixture((_req, res) => res.end(zip), {
      agent: previous.createAgent,
    });
    await checkCapabilities(f, false);
    expect((await f.call("test.zip")).error?.code).toBe(
      "agent_upgrade_required",
    );
    expect(destination.requests).toHaveLength(0);
  },
);

it.skipIf(!hasPreviousRelay)(
  "accepts the v1.7.8 gateway challenge and keeps serving other calls",
  async () => {
    const previous = await previousRelay<{
      createGateway: typeof createGateway;
    }>("public-mcp-gateway", "gateway");
    const f = await fixture((_req, res) => res.end(zip), {
      gateway: previous.createGateway,
    });
    vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", `https://${host}`);
    await checkCapabilities(f, false);
    expect((await f.call("test.zip")).error?.code).toBe(
      "GATEWAY_UPDATE_REQUIRED",
    );
    expect(
      (
        await f.invoke("get_source_attachment_status", {
          idempotencyKey: randomUUID(),
        })
      ).result?.status,
    ).toBe("unknown");
    expect(destination.requests).toHaveLength(0);
  },
);

it.skipIf(!hasPreviousRelay)(
  "requires Renderer support even with a current agent and gateway",
  async () => {
    const previous = await previousRelay<{
      createLocalRelay: typeof createLocalRelay;
    }>("remote-mcp", "relay-agent");
    const f = await fixture((_req, res) => res.end(zip), {
      renderer: previous.createLocalRelay,
    });
    vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", `https://${host}`);
    expect((await f.call("test.zip")).error?.code).toBe(
      "renderer_upgrade_required",
    );
    await checkCapabilities(f, false);
    expect(destination.requests).toHaveLength(0);
  },
);

it("overrides direct import even without a valid operations list", async () => {
  const f = await fixture((_req, res) => res.end(zip));
  for (const connection of [undefined, { operations: null }]) {
    f.localFetch.mockResolvedValueOnce(
      Response.json({
        result: {
          structuredContent: {
            success: true,
            result: { capabilities: { attachmentImport: true, connection } },
          },
        },
      }),
    );
    const reply = await f.invoke("get_renderer_capabilities", {});
    expect(reply.result?.capabilities).toMatchObject({
      attachmentImport: false,
    });
  }
});

it("advertises both tools and delivers full chunks at the minimum frame size", async () => {
  const pdf = Buffer.concat([
    Buffer.from("%PDF-"),
    Buffer.alloc(attachmentChunkBytes),
  ]);
  const f = await fixture((_req, res) => res.end(pdf), {
    agentFrame: attachmentFrameBytes,
    gatewayFrame: attachmentFrameBytes,
  });
  await checkCapabilities(f, true);
  expect(
    (
      await f.invoke("request_attached_pdf_inspection", {
        file: file("document.pdf"),
        idempotencyKey: randomUUID(),
      })
    ).result,
  ).toMatchObject({ pdfSha256: sha256Hex(pdf) });
});

type Write = (message: string, callback?: (error?: Error) => void) => void;
const { prototype } = createRequire(
  new URL("../apps/public-mcp-gateway/package.json", import.meta.url),
)("ws") as {
  prototype: { send: Write; readonly bufferedAmount: number };
};

function nativeUploads(
  f: Awaited<ReturnType<typeof fixture>>,
  data: Uint8Array<ArrayBuffer>,
) {
  const digest = Buffer.from(sha256Hex(data), "hex").toString("base64url");
  async function reserve() {
    const name = "import_attached_tex_zip";
    const revision = "2026-07-28";
    const response = await f.gateway.fetch(
      new Request(f.origin + "/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: "Bearer " + f.bearer,
          "Mcp-Protocol-Version": revision,
          "Mcp-Method": "tools/call",
          "Mcp-Name": name,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name,
            arguments: {
              file: {
                id: randomUUID(),
                size: data.length,
                mimeType: "application/zip",
                digest: { algorithm: "sha-256", value: digest },
              },
            },
            _meta: {
              "io.modelcontextprotocol/protocolVersion": revision,
              "io.modelcontextprotocol/clientInfo": {
                name: "test",
                version: "1",
              },
              "io.modelcontextprotocol/clientCapabilities": {
                extensions: { "io.modelcontextprotocol/files": { upload: {} } },
              },
            },
          },
        }),
      }),
    );
    const reply = (await response.json()) as {
      result: { uploads: [{ url: string }] };
    };
    return reply.result.uploads[0].url;
  }
  const put = (url: string) =>
    f.gateway.fetch(
      new Request(url, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(data.length),
        },
        body: data,
      }),
    );
  return { reserve, put };
}

it("keeps the first native upload running when the second exceeds the file channel buffer", async () => {
  const frame = 256 * 1024;
  const f = await fixture((_req, res) => res.end(zip), {
    gatewayFrame: frame,
    agentFrame: frame,
  });
  await checkCapabilities(f, true);
  const data = new Uint8Array(188 * 1024);
  const { reserve, put } = nativeUploads(f, data);
  const first = await reserve();
  const second = await reserve();
  // Keep the first chunk buffered for the second dispatch regardless of OS send buffer sizes.
  vi.spyOn(prototype, "bufferedAmount", "get")
    .mockReturnValueOnce(0)
    .mockReturnValueOnce(Math.ceil(data.length / 3) * 4);
  const replies = await Promise.all([put(first), put(second)]);
  expect(replies.map((reply) => reply.status)).toEqual([204, 503]);
  expect((await put(second)).status).toBe(204);
});

it.each(["before", "during"])(
  "completes an attachment and a native upload queued %s its read",
  async (order) => {
    const frame = 256 * 1024;
    const large = Buffer.from(
      zipStoredFiles(
        [
          {
            name: "main.tex",
            bytes: Buffer.from(
              "\\documentclass{article}\\begin{document}x\\end{document}",
            ),
          },
          { name: "data.txt", bytes: Buffer.alloc(attachmentChunkBytes, "x") },
        ],
        2,
      ),
    );
    const requested = vi.fn();
    const isRequested = () =>
      vi.waitFor(() => expect(requested).toHaveBeenCalled());
    let queue = () => {};
    const queued = new Promise<void>((resolve) => {
      queue = resolve;
    });
    const f = await fixture(
      (_req, res) => {
        requested();
        void queued.then(() => res.end(large));
      },
      {
        gatewayFrame: frame,
        agentFrame: frame,
        relayFetch: async (url, init) => {
          if (
            order === "before" &&
            typeof init?.body === "string" &&
            init.body.includes('"offset":')
          ) {
            requested();
            await queued;
          }
          return fetch(url, init);
        },
      },
    );
    const data = new Uint8Array(188 * 1024);
    const { reserve, put } = nativeUploads(f, data);
    const url = await reserve();
    const send = prototype.send;
    const held = new WeakMap<object, number>();
    let release = () => {};
    vi.spyOn(prototype, "bufferedAmount", "get").mockImplementation(function (
      this: object,
    ) {
      return held.get(this) ?? 0;
    });
    vi.spyOn(prototype, "send").mockImplementation(function (
      this: object,
      message,
      callback,
    ) {
      if (message.length < data.length)
        return send.call(this, message, callback);
      held.set(this, message.length);
      release = () => {
        held.delete(this);
        send.call(this, message, callback);
      };
      queue();
    });
    const attachment = f.call("figures.zip");
    await isRequested();
    const upload = put(url);
    await queued;
    await delay(150);
    release();
    expect((await upload).status).toBe(204);
    expect((await attachment).error).toBeUndefined();
  },
);

it("bounds replies when the agent requests offsets without reading and stops on write failure", async () => {
  let handle = "";
  const closed = vi.fn();
  const f = await fixture(
    (_req, res) => {
      res.on("close", closed);
      res.write(Buffer.alloc(attachmentChunkBytes * 4));
    },
    {
      relayFetch: (url, init) => {
        if (typeof init?.body !== "string")
          throw new Error("Expected a pull request");
        handle = (JSON.parse(init.body) as { handle: string }).handle;
        return fetch(url, init);
      },
    },
  );
  // Hold data frames at the socket so the result is independent of OS send buffer sizes.
  const send = prototype.send;
  const pending: Parameters<Write>[1][] = [];
  vi.spyOn(prototype, "send").mockImplementation(function (
    this: unknown,
    message,
    callback,
  ) {
    if (message.includes('"data":')) pending.push(callback);
    else send.call(this, message, callback);
  });
  const response = f.call("large.zip");
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  const next = f.agent.connection
    .readAttachment(
      {
        handle,
        offset: attachmentChunkBytes,
        maxBytes: 1024 ** 2,
      },
      AbortSignal.timeout(1500),
    )
    .catch(() => undefined);
  await delay(150);
  expect(pending).toHaveLength(1);
  expect(closed).not.toHaveBeenCalled();
  pending.shift()?.();
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  pending.shift()?.(new Error("Write failed"));
  await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  expect((await response).error?.code).toBe("connection_offline");
  await next;
  expect(f.database.sources.list()).toHaveLength(0);
});
