import { createPublicKey, randomBytes, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import {
  mkdir,
  writeFile,
  mkdtemp,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { createServer, type RequestOptions } from "node:https";
import { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { RendererDatabase } from "@latex-renderer/database";
import { RelayRpc } from "@latex-renderer/shared/relay-rpc";
import { safeError, sha256Hex } from "@latex-renderer/shared";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { createAgent } from "../apps/public-mcp-agent/src/agent.js";
import { createAgentEnrollmentKeys } from "../apps/public-mcp-agent/src/enrollment.js";
import { dispatchLimits } from "../apps/public-mcp-gateway/src/dispatch-capacity.js";
import { createGateway } from "../apps/public-mcp-gateway/src/gateway.js";
import { AttachmentRelay } from "../apps/public-mcp-gateway/src/attachment-relay.js";
import { browserMessages } from "../apps/public-mcp-gateway/src/browser-messages.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import { parseMcpEventStream } from "../apps/public-mcp-gateway/src/https-json.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import { createRemoteMcpHandler } from "../apps/remote-mcp/src/mcp.js";
import { dispatchRelayOperation } from "../apps/remote-mcp/src/relay-operations.js";
import {
  McpServer,
  createMcpHandler,
} from "../apps/remote-mcp/testing/catalog.js";
import { createLocalRelay } from "../apps/remote-mcp/src/relay-agent.js";
import { LocalRelayGrants } from "../apps/remote-mcp/src/relay-grants.js";
import {
  attachmentChunkBytes,
  attachmentFrameBytes,
  rendererRelayAgentDownloadPath,
  rendererRelayAgentPaths,
  type RendererRelayDownloadRequest,
} from "../packages/contracts/src/renderer-relay.js";
import { rendererMcpToolDefinitions } from "../packages/contracts/src/renderer-mcp-definitions.js";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";
import { zipStoredFiles } from "../apps/admin-web/src/browser/render/zip-writer.js";
import { readZipBytes } from "./fixtures/zip-text-files.mjs";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";
import { RelayReferences } from "../apps/public-mcp-gateway/src/relay-references.js";
import {
  connectionCode,
  publicGatewayBearer,
  publicGatewaySession,
  switchToHttps,
} from "./helpers/public-mcp.js";
import { hasPreviousRelay, previousRelay } from "./helpers/previous-relay.js";
import { sourceLimitZip } from "./helpers/source-limit-files.js";

const host = "files.oaiusercontent.com";
const zip = sourceLimitZip(2);
const dns = vi.hoisted(() => vi.fn());
const destination = vi.hoisted(() => ({
  port: 0,
  requests: [] as RequestOptions[],
  incoming: undefined as WeakRef<IncomingMessage> | undefined,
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
        (response) => {
          // Observing backpressure must not keep cancellation targets alive.
          destination.incoming = new WeakRef(response);
          receive(response);
        },
      );
    },
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  destination.requests.length = 0;
  destination.incoming = undefined;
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
    nativeUploads?: boolean;
    concurrency?: number;
    agentCapacity?: number;
    attachmentTimeoutMs?: number;
    attachmentTransfers?: number;
    agent?: typeof createAgent;
    gateway?: typeof createGateway;
    renderer?: typeof createLocalRelay;
    mcp?: typeof createRemoteMcpHandler;
    maxDownloadBytes?: number;
  } = {},
) {
  vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", "");
  dns.mockReset().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  const root = await mkdtemp(join(tmpdir(), "attachment-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const tls = ingressTlsFixture({
    subjectAltName: `IP:127.0.0.1,DNS:${host},DNS:rotating.example.test`,
  });
  onTestFinished(tls.cleanup);
  const trust = getCACertificates("default");
  setDefaultCACertificates([...trust, tls.certificate.toString()]);
  onTestFinished(() => setDefaultCACertificates(trust));
  const server = createServer({ cert: tls.certificate, key: tls.key }, serve);
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP");
  destination.port = address.port;
  const origin = `https://127.0.0.1:${address.port}`;
  const gatewayRoot = await mkdtemp(join(root, "gateway-"));
  const store = new SqliteConnectionStore(join(gatewayRoot, "gateway.db"));
  onTestFinished(() => store.close());
  const key = Buffer.alloc(32, 7);
  const gateway = (options.gateway ?? createGateway)({
    origin,
    store,
    version: "test",
    fileOrigins: options.origins,
    ...(options.nativeUploads && { nativeUploadsAllowed: () => true }),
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
      maxDownloadBytes: options.maxDownloadBytes ?? 1024 ** 2,
      pending: 16,
      registrations: 16,
      maxSockets: 12,
      concurrency: options.concurrency ?? 2,
      // Exercise the peer and file-channel limits with the original immediate
      // refusal behavior, including two simultaneous transfers on one route.
      capacity: dispatchLimits(
        {
          GATEWAY_MAX_OPERATIONS: String(options.concurrency ?? 2),
          GATEWAY_MAX_OPERATIONS_PER_PROFILE: String(options.concurrency ?? 2),
          GATEWAY_MAX_TRANSFERS: String(options.concurrency ?? 2),
          ...(options.attachmentTransfers !== undefined && {
            GATEWAY_MAX_ATTACHMENT_TRANSFERS: String(
              options.attachmentTransfers,
            ),
          }),
          GATEWAY_ATTACHMENT_TIMEOUT_MS: String(
            options.attachmentTimeoutMs ?? 30000,
          ),
          GATEWAY_QUEUE_WAIT_MS: "0",
        },
        options.gatewayFrame ?? 1024 ** 2,
        options.timeoutMs ?? 10_000,
        1024 ** 2,
      ),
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
  onTestFinished(() => gateway.closeConnections());
  const database = new RendererDatabase(":memory:");
  onTestFinished(() => database.close());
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
  const mcp = (options.mcp ?? createRemoteMcpHandler)(renders, "test");
  const grants = new LocalRelayGrants(":memory:");
  onTestFinished(() => grants.close());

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
    const pending = store.createAuthorization(
      {
        profileId: profile.id,
        transportId: transport.id,
        localGrantId: grant,
        scopes,
        expiresAt: Date.now() + 86400_000,
      },
      Date.now(),
    );
    const { auth, token: bearer } = publicGatewaySession(
      gateway.tokens,
      pending,
    );
    const secret = "a".repeat(43);
    const localFetch = vi.fn<typeof fetch>((url, init) => {
      const request = new Request(url, init);
      request.headers.set("Host", "127.0.0.1:3104");
      // The Remote MCP app answers errors with their status.
      return local
        .handle(request)
        .catch((error: unknown) =>
          Response.json({}, { status: safeError(error).status }),
        );
    });
    const settings = {
      origin,
      instanceId,
      transportId: transport.id,
      key: keys.agentPrivateKey,
      maximumBytes: options.agentFrame ?? 1024 ** 2,
      capacity: options.agentCapacity ?? 2,
      timeoutMs: 15_000,
      secret,
      adminSecret: "b".repeat(43),
      localPort: 0,
      localFetch,
    };
    const agent = (options.agent ?? createAgent)(settings);
    onTestFinished(async () => {
      if ("closeAllConnections" in agent.server)
        agent.server.closeAllConnections();
      await new Promise<void>((resolve) => agent.server.close(() => resolve()));
    });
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
        relayDownload: renders.relayDownload.bind(renders),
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
    // The control socket comes online first. Wait for the gateway's reply
    // to the file socket proof before sending even the first status request.
    const events = new EventEmitter();
    const ready = once(events, "ready");
    const send = prototype.send;
    const handshake = vi.spyOn(prototype, "send").mockImplementation(function (
      this: EventEmitter & { url?: string },
      message,
      callback,
    ) {
      if (
        this.url?.endsWith(rendererRelayAgentPaths.files) &&
        message.includes('"signature":')
      )
        this.once("message", () => events.emit("ready"));
      send.call(this, message, callback);
    });
    const running = agent.connection.run(stop.signal);
    onTestFinished(async () => {
      stop.abort();
      await running;
    });
    try {
      await Promise.race([ready, running]);
      expect(agent.connection.online).toBe(true);
    } finally {
      handshake.mockRestore();
    }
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
    const reply = await invoke("get_source_attachment_status", {
      idempotencyKey: randomUUID(),
    });
    expect(reply.result?.status).toBe("unknown");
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
    root,
    mcp,
    renders,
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
  await checkCapabilities(f, true);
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
  const code = connectionCode(await start.text());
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

it("validates attachment settings during service construction", () => {
  const database = new RendererDatabase(":memory:");
  const store = new SqliteConnectionStore(":memory:");
  try {
    database.migrate();
    const renderer = () =>
      new RemoteRenderService(
        database,
        "unused",
        "test",
        "https://renderer.example.test",
      );
    const relay = (setting?: string) =>
      new AttachmentRelay(
        store,
        1,
        128,
        setting,
        "https://gateway.example.test",
      );
    vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", undefined);
    expect(renderer().hasAttachmentImport()).toBe(false);
    expect(relay().enabled).toBe(true);
    for (const key of [
      "REMOTE_MCP_MAX_ATTACHMENT_IMPORTS",
      "REMOTE_MCP_ATTACHMENT_TIMEOUT_MS",
    ]) {
      vi.stubEnv(key, "0");
      expect(renderer).toThrow(key);
      vi.stubEnv(key, undefined);
    }
    for (const value of ["", " , ", "*", "https://cdn.example.test"]) {
      vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", value);
      const enabled = value === "*" || value.startsWith("https:");
      expect(renderer().hasAttachmentImport()).toBe(enabled);
      expect(relay(value).enabled).toBe(enabled);
    }
    for (const value of [
      "*, https://cdn.example.test",
      "https://cdn.example.test,*",
      "*,*",
      "https://cdn.example.test:8443",
    ]) {
      vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", value);
      expect(renderer).toThrow(
        /REMOTE_MCP_FILE_ORIGINS.*\* alone.*exact HTTPS/,
      );
      expect(() => relay(value)).toThrow(
        /GATEWAY_FILE_ORIGINS.*\* alone.*exact HTTPS/,
      );
    }
  } finally {
    store.close();
    database.close();
  }
});

it.each(["https", "agent"])(
  "checks actual wildcard attachment bytes and safe failures over %s",
  async (mode) => {
    vi.stubEnv("REMOTE_MCP_ATTACHMENT_TIMEOUT_MS", "23456");
    const pdf = Buffer.from("%PDF-test");
    let received = 0;
    const f = await fixture(
      (req, res) => {
        received++;
        if (req.url?.startsWith("/bad.pdf"))
          return res.end(Buffer.from([0xa5, 0x50, 0x44, 0x46, 0x2d]));
        if (req.url?.startsWith("/bad.zip")) return res.end("not an archive");
        if (req.url?.startsWith("/doc.pdf")) return res.end(pdf);
        if (req.url?.startsWith("/main.tex")) return res.end("Hello");
        if (req.url?.startsWith("/extra.sty")) return res.end("style");
        res.end(zip);
      },
      { origins: mode === "agent" ? "*" : "" },
    );
    if (mode === "https") vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", "*");
    else
      f.store.addTransport(f.auth.instanceId, {
        kind: "https",
        mcpUrl: "https://renderer.example.test/mcp",
      });
    const source = (path: string, name = "rotating.example.test") => ({
      ...file(path),
      download_url: `https://${name}/${path}?sig=private`,
    });
    const call = async (name: string, input: Record<string, unknown>) => {
      const args = { idempotencyKey: randomUUID(), ...input };
      if (mode === "agent") return f.invoke(name, args);
      const reply = await dispatchRelayOperation({
        handler: f.mcp,
        publicOrigin: "https://renderer.example.test",
        userId: "user",
        clientId: "test",
        scopes: ["mcp:render"],
        operation: { method: "tools/call", name, arguments: args },
        signal: new AbortController().signal,
      });
      const body = (await reply.json()) as {
        result: {
          structuredContent: {
            error?: { code: string };
            result?: Record<string, unknown>;
          };
        };
      };
      return body.result.structuredContent;
    };
    const inspect = (path: string, name?: string) =>
      call("request_attached_pdf_inspection", { file: source(path, name) });
    using timer = vi.spyOn(AbortSignal, "timeout");
    const own = await inspect("doc.pdf", "RENDERER%2eexample.test.:443");
    expect(own.error?.code).toBe("ATTACHMENT_ORIGIN_INVALID");
    expect(dns).not.toHaveBeenCalled();
    dns.mockRejectedValueOnce(
      new Error("rotating.example.test?sig=private ECONNRESET"),
    );
    const unavailable = await inspect("doc.pdf");
    expect(timer).toHaveBeenCalledWith(23456);
    if (mode === "agent") expect(timer).toHaveBeenCalledWith(30000);
    expect(unavailable.error?.code).toBe("ATTACHMENT_UNAVAILABLE");
    expect(destination.requests).toHaveLength(0);
    const wrongCertificate = await inspect("doc.pdf", "untrusted.example.test");
    expect(wrongCertificate.error?.code).toBe("ATTACHMENT_UNAVAILABLE");
    // The mock records https.get options before the TLS handshake. The
    // certificate mismatch must stop that attempt before HTTP delivery.
    expect(destination.requests).toHaveLength(1);
    expect(received).toBe(0);
    expect(JSON.stringify([own, unavailable, wrongCertificate])).not.toMatch(
      /example.test|sig=|ECONNRESET|CERT/,
    );
    expect((await inspect("doc.pdf")).result).toMatchObject({
      pdfSha256: sha256Hex(pdf),
    });
    expect(received).toBe(1);
    expect((await inspect("bad.pdf")).error?.code).toBe("PDF_UPLOAD_INVALID");
    const upload = (input: Record<string, unknown>) =>
      call("import_source_attachment", input);
    expect((await upload({ file: source("bad.zip") })).error?.code).toBe(
      "INVALID_ZIP",
    );
    expect(
      (await upload({ files: [source("hidden.tex"), source("extra.sty")] }))
        .error?.code,
    ).toBe("SOURCE_ATTACHMENT_ZIP");
    expect(
      (await upload({ files: [source("main.tex"), source("extra.sty")] }))
        .result,
    ).toMatchObject({ entrypoint: "main.tex" });
    expect((await upload({ file: source("good.zip") })).result).toMatchObject({
      archiveReceipt: { sha256: sha256Hex(zip) },
    });
    for (const [index, request] of destination.requests.entries()) {
      const expectedHost =
        index === 0 ? "untrusted.example.test" : "rotating.example.test";
      expect(request.servername).toBe(expectedHost);
      expect(request.rejectUnauthorized).toBe(true);
      expect(request.headers).toEqual({
        Host: expectedHost,
        "Accept-Encoding": "identity",
      });
      expect(request.auth).toBeUndefined();
    }
    if (mode === "agent")
      expect(JSON.stringify(f.localFetch.mock.calls)).not.toContain(
        "sig=private",
      );
  },
);

it("keeps both direct import slots during cancelled lookups and accepts a fresh PDF afterwards", async () => {
  vi.stubEnv("REMOTE_MCP_MAX_ATTACHMENT_IMPORTS", "2");
  vi.stubEnv("PDF_MAX_UPLOADS_PER_USER", "1");
  const pdf = Buffer.from("%PDF-test");
  const f = await fixture((_req, res) => res.end(pdf), { origins: "" });
  vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", "*");
  const events = new EventEmitter();
  const pending = once(events, "finish").then(() => []);
  const start = (signal?: AbortSignal) =>
    f.renders.requestAttachedPdfInspection(
      { userId: "user", scopes: ["mcp:render"] },
      file("check.pdf"),
      randomUUID(),
      false,
      undefined,
      signal,
    );
  for (let i = 0; i < 2; ++i) {
    const controller = new AbortController();
    const started = once(events, "started");
    dns.mockImplementationOnce(() => {
      events.emit("started");
      return pending;
    });
    const result = start(controller.signal);
    await started;
    controller.abort();
    await expect(result).rejects.toMatchObject({
      code: "ATTACHMENT_UNAVAILABLE",
    });
  }
  await expect(start()).rejects.toMatchObject({
    code: "ATTACHMENT_IMPORT_BUSY",
  });
  expect(destination.requests).toHaveLength(0);
  events.emit("finish");
  await pending;
  await expect(start()).resolves.toMatchObject({ pdfSha256: sha256Hex(pdf) });
});

it("checks the gateway name and retains agent capacity until a cancelled lookup finishes", async () => {
  const f = await fixture((_req, res) => res.end(zip));
  const relay = new AttachmentRelay(
    f.store,
    1,
    128,
    "*",
    "https://gateway.example.test",
  );
  const rpc = new RelayRpc(
    () => {},
    1024,
    1,
    () => Promise.resolve(),
  );
  const begin = (download_url: string) => {
    const controller = new AbortController();
    const transfer = relay.begin(
      f.auth,
      rpc,
      {
        method: "tools/call",
        name: "import_source_attachment",
        arguments: { file: { ...file("test.zip"), download_url } },
      },
      controller.signal,
    );
    const handle = (
      transfer.operation.arguments as { file: { download_url: string } }
    ).file.download_url;
    const read = () =>
      relay.read(
        f.auth.transportId,
        rpc,
        { handle, offset: 0, maxBytes: 128 },
        controller.signal,
        () => Promise.resolve(),
      );
    return { controller, transfer, read };
  };
  const own = begin("https://GATEWAY.example.test.:443/private");
  await expect(own.read()).resolves.toEqual({
    error: "ATTACHMENT_ORIGIN_INVALID",
  });
  own.transfer.close();
  expect(dns).not.toHaveBeenCalled();

  const events = new EventEmitter();
  const started = once(events, "started");
  const pending = once(events, "finish").then(() => []);
  dns.mockImplementationOnce(() => {
    events.emit("started");
    return pending;
  });
  const source = "https://rotating.example.test/slow";
  const active = begin(source);
  const read = active.read();
  await started;
  active.controller.abort();
  active.transfer.close();
  await expect(read).resolves.toEqual({ error: "ATTACHMENT_UNAVAILABLE" });
  expect(() => begin(source)).toThrow("gateway_busy");
  expect(destination.requests).toHaveLength(0);
  events.emit("finish");
  await pending;
  begin(source).transfer.close();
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
          res.write(zip, () => res.destroy());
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

it("starts twenty capability calls on one profile before any agent reply", async () => {
  const f = await fixture((_req, res) => res.end(), {
    concurrency: 20,
    agentCapacity: 20,
  });
  const events = new EventEmitter();
  const started = once(events, "started");
  const release = once(events, "release");
  let active = 0;
  f.localFetch.mockClear().mockImplementation(async () => {
    if (++active === 20) events.emit("started");
    await release;
    return Response.json({
      result: { structuredContent: { success: true, result: { ready: true } } },
    });
  });
  const calls = Array.from({ length: 20 }, () =>
    f.invoke("get_renderer_capabilities", {}),
  );
  try {
    await Promise.race([started, ...calls]);
    expect(active).toBe(20);
  } finally {
    events.emit("release");
  }
  const results = await Promise.all(calls);
  expect(f.localFetch).toHaveBeenCalledTimes(20);
  for (const result of results) {
    expect(result.error).toBeUndefined();
    expect(result.result?.ready).toBe(true);
  }
});

it("pauses actual file reads at the byte limit until HTTP delivery releases space", async () => {
  const f = await fixture((_req, res) => res.end(), {
    concurrency: 4,
    agentCapacity: 4,
    gateway: (options) =>
      createGateway({
        ...options,
        limits: {
          ...options.limits,
          capacity: dispatchLimits(
            {
              GATEWAY_LARGE_BUDGET_BYTES: String(1024 ** 2),
              GATEWAY_MAX_OPERATIONS: "4",
              GATEWAY_MAX_OPERATIONS_PER_PROFILE: "4",
            },
            1024 ** 2,
          ),
        },
      }),
  });
  const pause = vi.spyOn(prototype, "pause");
  const resume = vi.spyOn(prototype, "resume");
  const events = new EventEmitter();
  const started = once(events, "started");
  let count = 0;
  const value = "x".repeat(600 * 1024);
  f.localFetch.mockClear().mockImplementation(async () => {
    const release = once(events, `release${count++}`);
    if (count === 4) events.emit("started");
    await release;
    return Response.json({
      result: { structuredContent: { success: true, result: { value } } },
    });
  });
  const fetch = f.gateway.fetch;
  const outgoing = Array.from(
    { length: 4 },
    () => new ServerResponse(new IncomingMessage(new Socket())),
  );
  const spy = vi.spyOn(f.gateway, "fetch");
  for (const response of outgoing)
    spy.mockImplementationOnce((request) => fetch(request, response));
  const calls = outgoing.map((response) =>
    f
      .invoke("check_fonts", { names: ["Test"] })
      .then((reply) => ({ response, reply })),
  );
  try {
    await Promise.race([started, ...calls]);
    expect(count).toBe(4);
    // Gate writes separately so the agent's send limit cannot win the race.
    events.emit("release0");
    const remaining = new Set(calls);
    for (let i = 0; i < 4; i++) {
      const { call, answer } = await Promise.race(
        [...remaining].map(async (call) => ({ call, answer: await call })),
      );
      remaining.delete(call);
      expect(answer.reply.result?.value).toBe(value);
      if (i === 0) {
        // Keep the first response charged while another frame arrives.
        events.emit("release1");
        const second = await Promise.race(remaining);
        expect(second.reply.result?.value).toBe(value);
        expect(pause).toHaveBeenCalledOnce();
        expect(resume).not.toHaveBeenCalled();
      }
      answer.response.emit("finish");
      if (i === 0) expect(resume).toHaveBeenCalledOnce();
      if (i === 1 || i === 2) events.emit(`release${i + 1}`);
    }
    expect(f.localFetch).toHaveBeenCalledTimes(4);
  } finally {
    for (let i = 0; i < 4; i++) events.emit(`release${i}`);
    for (const response of outgoing) response.emit("close");
    await Promise.allSettled(calls);
  }
});

it("delivers small and above-threshold replies on the same busy file socket", async () => {
  const f = await fixture((_req, res) => res.end(), {
    concurrency: 4,
    agentCapacity: 4,
  });
  const events = new EventEmitter();
  const started = once(events, "started");
  f.localFetch.mockClear().mockImplementationOnce(async () => {
    events.emit("started");
    await once(events, "release");
    return Response.json({
      result: { structuredContent: { success: true, result: {} } },
    });
  });
  const held = f.invoke("get_renderer_capabilities", {});
  await started;
  try {
    const read = () => f.invoke("check_fonts", { names: ["Test"] });
    const answer = (length: number) =>
      Response.json({
        result: {
          structuredContent: {
            success: true,
            result: { value: "x".repeat(length) },
          },
        },
      });
    f.localFetch
      .mockResolvedValueOnce(answer(10))
      .mockResolvedValueOnce(answer(200000));
    expect((await read()).result?.value).toBe("x".repeat(10));
    expect((await read()).result?.value).toBe("x".repeat(200000));
    expect(f.localFetch).toHaveBeenCalledTimes(3);
  } finally {
    events.emit("release");
    await held;
  }
});

it("reports the agent's own busy refusal while the gateway still has capacity", async () => {
  const f = await fixture((_req, res) => res.end(), {
    concurrency: 2,
    agentCapacity: 1,
  });
  const events = new EventEmitter();
  const started = once(events, "started");
  const localFetch = f.localFetch.getMockImplementation();
  if (!localFetch) throw new Error("Missing Renderer fixture");
  f.localFetch.mockClear().mockImplementationOnce(async (...args) => {
    events.emit("started");
    await once(events, "release");
    return localFetch(...args);
  });
  const running = f.invoke("get_renderer_capabilities", {});
  try {
    await started;
    expect((await f.invoke("get_renderer_capabilities", {})).error).toEqual({
      code: "gateway_busy",
      retryAfterSeconds: 2,
    });
    expect(f.localFetch).toHaveBeenCalledTimes(1);
  } finally {
    events.emit("release");
    await running;
  }
});

it("limits simultaneous calls per connection and overall and ends upstream reads on cancellation and disconnect", async () => {
  const events = new EventEmitter();
  const closed: string[] = [];
  const f = await fixture(
    (req, res) => {
      const path = req.url ?? "";
      res.on("close", () => {
        closed.push(path);
        events.emit("closed" + path);
      });
      res.write("pending", () => events.emit(path));
    },
    { concurrency: 3, attachmentTransfers: 2 },
  );
  const second = await f.connect();
  const third = await f.connect();
  const controller = new AbortController();
  const firstOpen = once(events, "/first");
  const bothClosed = Promise.all([
    once(events, "closed/first"),
    once(events, "closed/second"),
  ]);
  const first = f.call("first", controller.signal).catch(() => undefined);
  await firstOpen;
  expect(destination.requests).toHaveLength(1);
  expect((await f.call("busy")).error).toEqual({
    code: "gateway_busy",
    retryAfterSeconds: 2,
  });
  const secondOpen = once(events, "/second");
  const other = second.call("second");
  await secondOpen;
  expect(destination.requests).toHaveLength(2);
  expect((await third.call("busy")).error).toEqual({
    code: "gateway_busy",
    retryAfterSeconds: 2,
  });
  // Cancellation must not depend on objects that only a signal refers to.
  const collect =
    globalThis.gc ??
    (() => {
      setFlagsFromString("--expose-gc");
      try {
        return runInNewContext("gc") as () => void;
      } finally {
        setFlagsFromString("--no-expose-gc");
      }
    })();
  for (let round = 0; round < 3; round++) {
    collect();
    await setImmediate();
  }
  second.stop.abort();
  controller.abort();
  await bothClosed;
  expect(closed.toSorted()).toEqual(["/first", "/second"]);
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
  const paused = once(events, "pause");
  const call = f.call("large.zip");
  await Promise.race([
    paused,
    call.then((reply) => {
      throw new Error(JSON.stringify(reply));
    }),
  ]);
  try {
    // Wait for backpressure at the receiving end of the actual TLS stream.
    const incoming = destination.incoming?.deref();
    if (!incoming) throw new Error("Missing upstream attachment response");
    await vi.waitFor(() =>
      expect(incoming.readableLength).toBeGreaterThanOrEqual(
        incoming.readableHighWaterMark,
      ),
    );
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
  expect((await f.call("test.zip")).error).toMatchObject({
    code: "attachment_unsupported",
    message:
      "This server does not accept attachments. Ask the administrator to enable them.",
  });
  expect(destination.requests).toHaveLength(0);
  const response = await direct(f.mcp, "test.zip");
  expect(await response.json()).toMatchObject({
    result: { structuredContent: { success: true } },
  });
  expect(destination.requests).toHaveLength(1);
});

it("ends a stalled relay at the attachment deadline and releases the slot", async () => {
  const f = await fixture(
    (req, res) => {
      if (req.url === "/slow.zip") res.write("waiting");
      else res.end(zip);
    },
    { attachmentTimeoutMs: 800, concurrency: 1 },
  );
  expect((await f.call("slow.zip")).error?.code).toBe("ATTACHMENT_UNAVAILABLE");
  expect((await f.call("retry.zip")).result).toMatchObject({
    archiveReceipt: { sha256: sha256Hex(zip) },
  });
});

it("stops a stalled source at the gateway operation deadline", async () => {
  const events = new EventEmitter();
  const closed = once(events, "closed");
  const f = await fixture(
    (_req, res) => {
      res.on("close", () => events.emit("closed"));
      res.write("waiting");
    },
    { timeoutMs: 800 },
  );
  expect((await f.call("slow")).error?.code).toBe("operation_expired");
  await closed;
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
    for (let i = 0; i < 3; ++i) {
      const timer = new AbortController();
      try {
        expect(
          await Promise.race([
            call("switch.zip"),
            delay(1000, "pending", { signal: timer.signal }),
          ]),
        ).toBe("ATTACHMENT_UNAVAILABLE");
      } finally {
        timer.abort();
      }
    }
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
  native = false,
) {
  const reply = await f.invoke("get_renderer_capabilities", {});
  const capabilities = reply.result?.capabilities as {
    attachmentImport: boolean;
    connection: { operations: string[] };
  };
  expect(capabilities.attachmentImport).toBe(enabled);
  for (const name of [
    "import_attached_source_files",
    "import_attached_tex_zip",
    "inspect_attached_pdf",
  ])
    expect(capabilities.connection.operations.includes(name)).toBe(native);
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

// Occupy both agent slots until release, and count the refusals meanwhile.
async function busyAgent(f: Awaited<ReturnType<typeof fixture>>) {
  const events = new EventEmitter();
  const serve = f.localFetch.getMockImplementation();
  if (!serve) throw new Error("Missing Renderer fixture");
  const released = once(events, "release");
  let held = 0;
  f.localFetch.mockImplementation(async (url, init) => {
    if (
      typeof init?.body === "string" &&
      init.body.includes('"get_renderer_capabilities"')
    ) {
      held++;
      await released;
    }
    return serve(url, init);
  });
  const calls: Promise<unknown>[] = [];
  // A request that is just finishing can still refuse the first attempts.
  while (held < 2) {
    const before = held;
    const call = f.invoke("get_renderer_capabilities", {});
    calls.push(call);
    await Promise.race([
      call,
      vi.waitFor(() => expect(held).toBeGreaterThan(before), 5000),
    ]);
  }
  const received = vi.spyOn(RelayRpc.prototype, "receive");
  onTestFinished(async () => {
    events.emit("release");
    await Promise.all(calls);
  });
  return {
    refused: () =>
      vi.waitFor(
        () =>
          expect(
            received.mock.calls.filter(([wire]) =>
              wire.includes('"error":"busy"'),
            ).length,
          ).toBeGreaterThan(1),
        5000,
      ),
    release: () => events.emit("release"),
  };
}

async function busyDownload(
  options: Parameters<typeof fixture>[1] = {},
  lifetimeMs = 60_000,
) {
  const f = await fixture((_req, res) => res.end(), {
    concurrency: 6,
    agentCapacity: 2,
    maxDownloadBytes: 2 * 1024 ** 2,
    ...options,
  });
  const bytes = randomBytes(1024 ** 2 + 1);
  const sha256 = sha256Hex(bytes);
  const reads: number[] = [];
  const serve = f.localFetch.getMockImplementation();
  if (!serve) throw new Error("Missing Renderer fixture");
  f.localFetch.mockImplementation((url, init) => {
    if (!(
      typeof url === "string" && url.endsWith(rendererRelayAgentDownloadPath)
    ))
      return serve(url, init);
    if (typeof init?.body !== "string")
      throw new Error("Expected a JSON download request");
    const { offset, limit } = JSON.parse(
      init.body,
    ) as RendererRelayDownloadRequest;
    if (limit) reads.push(offset);
    return Promise.resolve(
      Response.json({
        sha256,
        offset,
        size: bytes.length,
        mimeType: "application/pdf",
        data: bytes.subarray(offset, offset + limit).toString("base64"),
      }),
    );
  });
  const ticket = new RelayReferences(Buffer.alloc(32, 7)).seal(
    f.auth,
    `download:${f.auth.id}`,
    JSON.stringify({
      target: {
        kind: "artifact",
        jobId: `job_${"a".repeat(32)}`,
        path: "result.pdf",
        sha256,
      },
      expires: Date.now() + lifetimeMs,
    }),
  );
  const caller = new AbortController();
  const incoming = new Request(`${f.origin}/downloads/${f.auth.id}/${ticket}`);
  Object.defineProperty(incoming, "signal", { value: caller.signal });
  const response = await f.gateway.fetch(incoming);
  expect(response.status).toBe(200);
  return { ...f, bytes, reads, caller, response, agent: await busyAgent(f) };
}

it.each(hasPreviousRelay ? ["current", "v1.7.8"] : ["current"])(
  "finishes a started download after other operations leave a busy %s agent",
  async (version) => {
    const f = await busyDownload(
      version === "current"
        ? {}
        : {
            agent: (
              await previousRelay<{ createAgent: typeof createAgent }>(
                "public-mcp-agent",
                "agent",
              )
            ).createAgent,
          },
    );
    const body = f.response.arrayBuffer();
    await f.agent.refused();
    f.agent.release();
    expect(f.bytes.equals(Buffer.from(await body))).toBe(true);
    // A refused chunk never reaches the Renderer, so each is read once.
    expect(f.reads).toEqual([0, 512 * 1024, 1024 ** 2]);
  },
);

it.each(["cancellation", "disconnection", "revocation", "expiry"])(
  "stops a download that waits for a busy agent on %s",
  async (end) => {
    const f = await busyDownload({}, end === "expiry" ? 4000 : 60_000);
    const body = f.response.arrayBuffer();
    const failed = expect(body).rejects.toThrow();
    await f.agent.refused();
    if (end === "cancellation") f.caller.abort();
    if (end === "disconnection") f.stop.abort();
    if (end === "revocation")
      f.store.revokeAuthorization(f.auth.id, Date.now());
    await failed;
    f.agent.release();
    await delay(1200);
    expect(f.reads).toEqual([0]);
  },
);

it("finishes a native upload after other operations leave a busy agent", async () => {
  const f = await fixture((_req, res) => res.end(), {
    concurrency: 6,
    agentCapacity: 2,
    nativeUploads: true,
  });
  await checkCapabilities(f, true, true);
  const { reserve, put } = nativeUploads(f, new Uint8Array(900 * 1024));
  const url = await reserve();
  const agent = await busyAgent(f);
  const pending = put(url);
  await agent.refused();
  agent.release();
  expect((await pending).status).toBe(204);
});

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
  prototype: {
    send: Write;
    readonly bufferedAmount: number;
    pause(): void;
    resume(): void;
  };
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

// Hold the first upload frame on its socket. Availability probes also inspect
// bufferedAmount, so counting getter calls cannot identify competing uploads.
function holdUploadFrame(onRead?: () => void) {
  const events = new EventEmitter();
  const queued = once(events, "queued");
  const send = prototype.send;
  const held = new WeakMap<object, number>();
  let release: (() => void) | undefined;
  vi.spyOn(prototype, "bufferedAmount", "get").mockImplementation(function (
    this: object,
  ) {
    return held.get(this) ?? 0;
  });
  vi.spyOn(prototype, "send").mockImplementation(function (
    this: EventEmitter,
    message,
    callback,
  ) {
    if (release || !message.includes('"name":"upload_source_chunk"'))
      return send.call(this, message, callback);
    held.set(this, Buffer.byteLength(message));
    if (onRead) observeAttachmentRead(this, onRead);
    release = () => {
      if (held.delete(this)) send.call(this, message, callback);
    };
    events.emit("queued");
  });
  return { queued, release: () => release?.() };
}

function observeAttachmentRead(socket: EventEmitter, notify: () => void) {
  // The gateway's message handler enters drain before this listener.
  const received = (wire: Buffer) => {
    if (!wire.includes('"method":"attachment.read.v1"')) return;
    socket.off("message", received);
    notify();
  };
  socket.on("message", received);
}

it("keeps the first native upload running when the second exceeds the file channel buffer", async () => {
  const frame = 256 * 1024;
  const f = await fixture((_req, res) => res.end(zip), {
    gatewayFrame: frame,
    agentFrame: frame,
    nativeUploads: true,
  });
  await checkCapabilities(f, true, true);
  const data = new Uint8Array(188 * 1024);
  const { reserve, put } = nativeUploads(f, data);
  const first = await reserve();
  const second = await reserve();
  const frameGate = holdUploadFrame();
  const pending = put(first);
  try {
    await frameGate.queued;
    expect((await put(second)).status).toBe(503);
  } finally {
    frameGate.release();
  }
  expect((await pending).status).toBe(204);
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
    const events = new EventEmitter();
    const requested = once(events, "requested");
    const blocked = once(events, "blocked");
    const f = await fixture(
      (_req, res) => {
        events.emit("requested");
        void frameGate.queued.then(() => res.end(large));
      },
      {
        gatewayFrame: frame,
        agentFrame: frame,
        nativeUploads: true,
        relayFetch: async (url, init) => {
          if (
            order === "before" &&
            typeof init?.body === "string" &&
            init.body.includes('"offset":')
          ) {
            events.emit("requested");
            await frameGate.queued;
          }
          return fetch(url, init);
        },
      },
    );
    const data = new Uint8Array(188 * 1024);
    const { reserve, put } = nativeUploads(f, data);
    const url = await reserve();
    const frameGate = holdUploadFrame(
      order === "before" ? () => events.emit("blocked") : undefined,
    );
    if (order === "during") {
      const read = Reflect.get(AttachmentRelay.prototype, "read");
      vi.spyOn(AttachmentRelay.prototype, "read").mockImplementation(function (
        this: AttachmentRelay,
        transport,
        rpc,
        payload,
        signal,
        drain,
      ) {
        return read.call(this, transport, rpc, payload, signal, () => {
          const pending = drain();
          events.emit("blocked");
          return pending;
        });
      });
    }
    const attachment = f.call("figures.zip");
    await requested;
    const upload = put(url);
    await frameGate.queued;
    try {
      await blocked;
    } finally {
      frameGate.release();
    }
    expect((await upload).status).toBe(204);
    expect((await attachment).error).toBeUndefined();
  },
);

it("bounds replies when the agent requests offsets without reading and stops on write failure", async () => {
  let handle = "";
  const events = new EventEmitter();
  const firstFrame = once(events, "frame");
  const nextRead = once(events, "read");
  const closed = vi.fn();
  const upstreamClosed = once(events, "closed");
  const f = await fixture(
    (_req, res) => {
      res.on("close", () => {
        closed();
        events.emit("closed");
      });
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
    this: EventEmitter,
    message,
    callback,
  ) {
    if (message.includes('"data":')) {
      pending.push(callback);
      if (events.listenerCount("read"))
        observeAttachmentRead(this, () => events.emit("read"));
      events.emit("frame");
    } else send.call(this, message, callback);
  });
  const response = f.call("large.zip");
  await firstFrame;
  expect(pending).toHaveLength(1);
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
  await nextRead;
  expect(pending).toHaveLength(1);
  expect(closed).not.toHaveBeenCalled();
  const secondFrame = once(events, "frame");
  pending.shift()?.();
  await secondFrame;
  expect(pending).toHaveLength(1);
  pending.shift()?.(new Error("Write failed"));
  await upstreamClosed;
  expect(closed).toHaveBeenCalledOnce();
  expect((await response).error?.code).toBe("connection_offline");
  await next;
  expect(f.database.sources.list()).toHaveLength(0);
});

const sourcePath = "a/\u6587\u66f8 1.dat";
async function oneOffSource(options: Parameters<typeof fixture>[1] = {}) {
  const f = await fixture((_req, res) => res.end(), {
    concurrency: 6,
    maxDownloadBytes: 8 * 1024 ** 2,
    ...options,
  });
  const bytes = randomBytes(900_000);
  const owner = { userId: "user", scopes: ["mcp:render"] as const };
  const { id, sha256 } = await f.renders.createSource(owner, [
    { path: "main.tex", text: "One-off Source" },
    { path: sourcePath, base64: bytes.toString("base64") },
    // Keeps a started ZIP transfer from ending in the response buffers.
    ...["b", "c", "d"].map((name) => ({
      path: `${name}.dat`,
      base64: randomBytes(900_000).toString("base64"),
    })),
  ]);
  const references = new RelayReferences(Buffer.alloc(32, 7));
  const leases = () =>
    f.database.raw
      .prepare("SELECT COUNT(*) AS count FROM source_download_leases")
      .get()?.count;
  return {
    ...f,
    id,
    sha256,
    bytes,
    owner,
    leases,
    seal: (value: string, kind = "object") =>
      references.seal(f.auth, kind, value),
    get: (url: string, init?: RequestInit) =>
      f.gateway.fetch(new Request(url, init)),
    link: async (path?: string) => {
      const reply = await f.invoke("get_render_artifacts", {
        sourceId: references.seal(f.auth, "object", id),
        ...(path === undefined ? {} : { path }),
      });
      const download = reply.result?.sourceDownload as
        Record<string, unknown> | undefined;
      if (typeof download?.downloadUrl !== "string")
        throw new Error(`Missing Source link: ${JSON.stringify(reply)}`);
      return { download, url: download.downloadUrl };
    },
  };
}

it.each([false, true])(
  "streams the same Job ZIP over the agent file channel and rejects stale links (saved %s)",
  checkJobArchive,
);

async function checkJobArchive(saved: boolean) {
  const f = await oneOffSource();
  const render = async () => {
    if (!saved) return f.renders.createRender(f.owner, { sourceId: f.id });
    const { id: projectId } = f.renders.createProject(f.owner, "Paper");
    const revision = f.renders.attachProjectRevision(f.owner, {
      projectId,
      sourceId: f.id,
      entrypoint: "main.tex",
      displayName: "Saved",
      originalFilename: "paper.zip",
      outputs: ["pdf"],
    });
    f.database.raw
      .prepare("UPDATE sources SET one_off_download=0 WHERE id=?")
      .run(f.id);
    return f.renders.renderProjectRevision(f.owner, projectId, revision.id);
  };
  const { id: jobId } = await render();
  const now = new Date().toISOString();
  f.database.raw
    .prepare("UPDATE jobs SET status='failed',completed_at=? WHERE id=?")
    .run(now, jobId);
  const output = join(f.root, "jobs", jobId, "output");
  await mkdir(output, { recursive: true });
  const log = Buffer.from("failed");
  await writeFile(join(output, "compile.log"), log);
  f.database.artifacts.insert({
    id: "artifact_" + "b".repeat(32),
    job_id: jobId,
    type: "log",
    relative_path: "compile.log",
    size: log.length,
    sha256: sha256Hex(log),
    created_at: now,
  });
  const reply = await f.invoke("get_render_artifacts", {
    jobId: f.seal(jobId),
    bundle: true,
  });
  expect(JSON.stringify(reply)).not.toContain(jobId);
  const bundle = reply.result?.bundle as {
    downloadUrl: string;
    sha256: string;
  };
  expect(bundle).toMatchObject({
    deliveryModes: expect.arrayContaining([
      "gateway_download",
      "protected_web_download",
    ]) as unknown,
    protectedFallback: { access: "gateway_approved_browser" },
  });
  const response = await f.get(bundle.downloadUrl);
  expect(response.status).toBe(200);
  const bytes = Buffer.from(await response.arrayBuffer());
  expect(sha256Hex(bytes)).toBe(bundle.sha256);
  const entries = await readZipBytes(bytes);
  expect(sha256Hex(entries.get("source.zip") ?? "")).toBe(f.sha256);
  expect(entries.get("compile.log")).toEqual(log);
  expect(entries.has("manifest.json")).toBe(true);
  const range = await f.get(bundle.downloadUrl, {
    headers: { Range: "bytes=601000-601399" },
  });
  expect(Buffer.from(await range.arrayBuffer())).toEqual(
    bytes.subarray(601000, 601400),
  );
  await vi.waitFor(() => expect(f.leases()).toBe(0));
  f.database.raw
    .prepare("UPDATE jobs SET error_code='OUTPUT_LIMIT' WHERE id=?")
    .run(jobId);
  expect((await f.get(bundle.downloadUrl)).status).toBe(409);
  await vi.waitFor(() => expect(f.leases()).toBe(0));
}

it("delivers an owned one-off Source ZIP and file through the agent", async () => {
  const f = await oneOffSource();
  const past = await f.invoke("list_projects", {
    sources: true,
    createdFrom: "2000-01-01T00:00:00Z",
    createdBefore: "2000-01-02T00:00:00Z",
  });
  expect(past.result?.sources).toMatchObject({ items: [] });
  const list = await f.invoke("list_projects", { sources: true });
  const page = list.result?.sources as { items: { id: string }[] };
  const id = page.items[0]?.id;
  expect(id).toMatch(/^lrref_/);
  expect(JSON.stringify(list)).not.toContain(f.id);
  const job = await f.renders.createRender(f.owner, { sourceId: f.id });
  f.database.raw
    .prepare("UPDATE jobs SET status='failed' WHERE id=?")
    .run(job.id);
  for (const args of [{ sourceId: id }, { jobId: f.seal(job.id) }]) {
    const detail = await f.invoke("list_projects", args);
    expect(detail.result?.source).toMatchObject({
      sha256: f.sha256,
      paths: expect.arrayContaining([sourcePath]) as unknown,
    });
    expect(JSON.stringify(detail)).not.toContain(f.id);
  }
  const file = await f.link(sourcePath);
  expect(file.download).toMatchObject({
    path: sourcePath,
    size: f.bytes.length,
    sha256: sha256Hex(f.bytes),
    mimeType: "application/octet-stream",
    deliveryModes: ["gateway_download", "protected_web_download"],
    protectedFallback: {
      access: "gateway_approved_browser",
      renewWith: "get_render_artifacts",
    },
    untrustedNamesAndPaths: true,
  });
  const wire = JSON.stringify(file.download);
  expect(wire).not.toContain("renderer.example.test");
  expect(wire).not.toContain(f.id);

  const response = await f.get(file.url);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Disposition")).toBe(
    `attachment; filename="___1.dat"; filename*=UTF-8''%E6%96%87%E6%9B%B8%201.dat`,
  );
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(f.bytes);
  expect(f.leases()).toBe(0);

  const zipFile = await f.link();
  const archive = Buffer.from(await (await f.get(zipFile.url)).arrayBuffer());
  expect(sha256Hex(archive)).toBe(f.sha256);
  const range = await f.get(zipFile.url, {
    headers: { Range: "bytes=600000-600099" },
  });
  expect(range.status).toBe(206);
  expect(Buffer.from(await range.arrayBuffer())).toEqual(
    archive.subarray(600_000, 600_100),
  );
  const head = await f.get(zipFile.url, { method: "HEAD" });
  expect(head.headers.get("Content-Length")).toBe(String(archive.length));
  await vi.waitFor(() => expect(f.leases()).toBe(0));

  const small = await f.invoke("get_render_artifacts", {
    sourceId: f.seal(f.id),
    path: "main.tex",
  });
  const { resourceUri } = small.result?.sourceDownload as {
    resourceUri: string;
  };
  expect(resourceUri).toMatch(/^latex-renderer:\/\/relay\//);
  const read = await f.gateway.fetch(
    new Request(f.origin + "/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: "Bearer " + f.bearer,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "resources/read",
        params: { uri: resourceUri },
      }),
    }),
  );
  expect(await read.text()).toContain(
    Buffer.from("One-off Source").toString("base64"),
  );
});

it("limits one-off Source delivery to the connected user and current access", async () => {
  const f = await oneOffSource();
  f.database.users.insertInvitation({
    id: "other",
    displayName: "Other",
    role: "admin",
    createdBy: "test",
    timestamp: new Date().toISOString(),
  });
  const foreign = await f.renders.createSource(
    { userId: "other", scopes: ["mcp:render"] },
    [{ path: "main.tex", text: "Other" }],
  );
  const call = async (sourceId: string) =>
    (await f.invoke("get_render_artifacts", { sourceId })).error?.code;
  expect(await call(f.seal(foreign.id))).toBe("SOURCE_NOT_FOUND");
  expect(await call(f.id)).toBe("invalid_reference");
  expect((await f.connect()).auth.id).not.toBe(f.auth.id);
  const other = await f.connect();
  expect(
    (await other.invoke("get_render_artifacts", { sourceId: f.seal(f.id) }))
      .error?.code,
  ).toBe("invalid_reference");

  const { url } = await f.link();
  const renderOnly = f.store.createAuthorization(
    {
      ...f.auth,
      localGrantId: `relay_grant_${"0".repeat(32)}`,
      scopes: ["mcp:render"],
      expiresAt: Date.now() + 60_000,
    },
    Date.now(),
  );
  expect(
    (
      await f.invoke(
        "get_render_artifacts",
        { sourceId: f.seal(f.id) },
        undefined,
        publicGatewayBearer(f.gateway.tokens, renderOnly),
      )
    ).error?.code,
  ).toBe("insufficient_scope");

  const status = f.database.raw.prepare(
    "UPDATE sources SET status=? WHERE id=?",
  );
  for (const ended of ["expired", "deleting"]) {
    status.run(ended, f.id);
    expect((await f.get(url)).status).toBe(410);
    expect(await call(f.seal(f.id))).toBe(
      ended === "expired" ? "SOURCE_EXPIRED" : "SOURCE_DELETED",
    );
  }
  status.run("ready", f.id);
  const started = await f.get(url);
  f.grants.revoke(f.grant);
  await expect(started.arrayBuffer()).rejects.toThrow();
  expect((await f.get(url)).status).toBe(404);
  expect(f.store.authorization(f.auth.id)?.reauthRequired).toBe(true);
  expect((await f.get(url)).status).toBe(404);
});

it("applies the Source limits to gateway transfers and releases cancelled ones", async () => {
  const f = await oneOffSource();
  const { url } = await f.link();
  const [first, second] = [await f.get(url), await f.get(url)];
  expect([first.status, second.status]).toEqual([200, 200]);
  expect(f.leases()).toBe(2);
  expect((await f.get(url)).status).toBe(429);
  await first.body?.cancel();
  await vi.waitFor(() => expect(f.leases()).toBe(1));
  expect(sha256Hex(Buffer.from(await (await f.get(url)).arrayBuffer()))).toBe(
    f.sha256,
  );
  const stop = new AbortController();
  const incoming = new Request(url);
  Object.defineProperty(incoming, "signal", { value: stop.signal });
  const aborted = await f.gateway.fetch(incoming);
  stop.abort();
  await expect(aborted.arrayBuffer()).rejects.toThrow();
  await vi.waitFor(() => expect(f.leases()).toBe(1));
  expect(sha256Hex(Buffer.from(await second.arrayBuffer()))).toBe(f.sha256);
  expect(f.leases()).toBe(0);
});

it.skipIf(!hasPreviousRelay)(
  "asks for an update when the agent or Renderer predates one-off Source downloads",
  async () => {
    const agent = await previousRelay<{ createAgent: typeof createAgent }>(
      "public-mcp-agent",
      "agent",
    );
    const f = await oneOffSource({ agent: agent.createAgent });
    f.localFetch.mockClear();
    const args = { sourceId: f.seal(f.id) };
    expect((await f.invoke("get_render_artifacts", args)).error?.code).toBe(
      "renderer_upgrade_required",
    );
    expect(f.localFetch).toHaveBeenCalledTimes(1);
    const body = f.localFetch.mock.calls[0]?.[1]?.body;
    if (typeof body !== "string")
      throw new Error("Expected a JSON relay probe");
    const probe = JSON.parse(body) as { operation: unknown };
    expect(probe.operation).toEqual({
      method: "tools/call",
      name: "check_renderer_availability",
      arguments: {},
    });
    expect(
      (
        await f.invoke("get_render_artifacts", {
          jobId: f.seal(`job_${"a".repeat(32)}`),
        })
      ).error?.code,
    ).toBe("JOB_NOT_FOUND");

    // An earlier Renderer accepts only a Job ID for this tool.
    const definition = rendererMcpToolDefinitions(1024).get_render_artifacts;
    const older = await oneOffSource({
      mcp: (renders, version) => {
        const current = createRemoteMcpHandler(renders, version);
        const earlier = createMcpHandler(
          () => {
            const server = new McpServer({ name: "renderer", version });
            server.registerTool("get_render_artifacts", definition, () => {
              throw new Error("Unexpected artifact request");
            });
            return server;
          },
          { responseMode: "json", legacy: "stateless" },
        );
        return {
          ...current,
          fetch: async (request, options) =>
            (await request.clone().text()).includes("get_render_artifacts")
              ? earlier.fetch(request, options)
              : current.fetch(request, options),
        };
      },
    });
    expect(
      (
        await older.invoke("get_render_artifacts", {
          sourceId: older.seal(older.id),
        })
      ).error?.code,
    ).toBe("renderer_upgrade_required");
  },
);

it.skipIf(!hasPreviousRelay)(
  "keeps artifact replies unchanged for a v1.7.8 gateway",
  async () => {
    const previous = await previousRelay<{
      createGateway: typeof createGateway;
    }>("public-mcp-gateway", "gateway");
    const legacy = await previousRelay<{
      RelayReferences: typeof RelayReferences;
    }>("public-mcp-gateway", "relay-references");
    const f = await oneOffSource({ gateway: previous.createGateway });
    const key = Buffer.alloc(32, 7);
    const references = new legacy.RelayReferences(key);
    const job = await f.renders.createRender(f.owner, { sourceId: f.id });
    f.database.raw
      .prepare("UPDATE jobs SET status='failed' WHERE id=?")
      .run(job.id);
    const current = await f.invoke("get_render_artifacts", {
      jobId: f.seal(job.id),
    });
    expect(current.error?.code).toBe("invalid_reference");

    // Use references issued by the same release as the gateway under test.
    const jobId = references.seal(f.auth, "object", job.id);
    const sourceId = references.seal(f.auth, "object", f.id);
    expect(new RelayReferences(key).open(f.auth, "object", jobId)).toBe(job.id);
    const reply = await f.invoke("get_render_artifacts", { jobId });
    expect(Object.keys(reply.result ?? {})).toEqual(["job"]);
    expect(
      (await f.invoke("get_render_artifacts", { sourceId })).error?.code,
    ).toBe("invalid_operation");
  },
);
