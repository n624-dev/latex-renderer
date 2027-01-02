import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import {
  rendererRelayOperationPath,
  rendererRelayDownloadPath,
  type RendererRelayDownloadTarget,
} from "../packages/contracts/src/renderer-relay.js";
import { expect, it, vi } from "vitest";
import {
  dispatchLimits,
  DispatchCapacity,
} from "../apps/public-mcp-gateway/src/dispatch-capacity.js";
import { createGateway } from "../apps/public-mcp-gateway/src/gateway.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import * as httpsJson from "../apps/public-mcp-gateway/src/https-json.js";
import {
  mcpFailureFields,
  observeMcpResponse,
  recordMcpCheck,
  type McpRequestLog,
} from "../apps/public-mcp-gateway/src/mcp-request-log.js";
import { RelayReferences } from "../apps/public-mcp-gateway/src/relay-references.js";
import {
  bodyWithGatewayRequestId,
  currentGatewayRequestId,
  gatewayRouteLabel,
  withGatewayRequestId,
} from "../apps/public-mcp-gateway/src/request-context.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import { publicGatewaySession } from "./helpers/public-mcp.js";

const deploy = new URL("../deploy/", import.meta.url);
const journalName = "journald@latex-renderer-mcp-gateway.conf";

it("routes gateway service logs to a dedicated seven-day journal", async () => {
  const systemd = new URL("systemd/", deploy);
  const [unit, journal] = await Promise.all([
    readFile(
      new URL("latex-renderer-public-mcp-gateway.service", systemd),
      "utf8",
    ),
    readFile(new URL(journalName, systemd), "utf8"),
  ]);
  expect(unit).toMatch(/^LogNamespace=latex-renderer-mcp-gateway$/m);
  expect(unit).toMatch(/^StandardOutput=journal$/m);
  expect(unit).toMatch(/^StandardError=journal$/m);
  expect(journal).toMatch(/^\[Journal\]$/m);
  expect(journal).toMatch(/^Storage=persistent$/m);
  expect(journal).toMatch(/^ForwardToSyslog=no$/m);
  expect(journal).toMatch(/^MaxFileSec=1day$/m);
  expect(journal).toMatch(/^MaxRetentionSec=7day$/m);
});

it.skipIf(process.platform === "win32").each([
  {
    script: "prepare-host.sh",
    from: "# Install the gateway journal policy",
    // Stop after unit publication, before the unrelated boot dependency writes to systemd.
    to: "# Static boot dependency only.",
  },
  {
    script: "deploy-production-release.sh",
    from: "# Older host tools install the gateway unit",
    to: 'if [ -f "$source_root/deploy/scripts/security-advisories.mjs" ]; then',
  },
])(
  "$script installs the gateway journal policy",
  async ({ script, from, to }) => {
    const source = await readFile(new URL(`scripts/${script}`, deploy), "utf8");
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);

    const root = await mkdtemp(join(tmpdir(), "gateway-journal-install-"));
    try {
      const installed = join(root, journalName);
      await mkdir(join(root, "system"));
      if (script === "deploy-production-release.sh")
        await writeFile(installed, "[Journal]\nMaxRetentionSec=1day\n");
      execFileSync(
        "/bin/sh",
        [
          "-eu",
          "-c",
          `
          install() {
            test "$1 $2 $3 $4 $5 $6" = '-o root -g root -m 0644'
            shift 6
            if [ "$2" = "$fixture/" ]; then
              command install -m 0644 "$1" "$fixture/"
            else
              cmp -s "$fixture/$journal_name" "$source_root/deploy/systemd/$journal_name"
              while [ "$#" -gt 1 ]; do
                command install -m 0644 "$1" "$fixture/system/"
                shift
              done
              test "$1" = "$fixture/system/"
            fi
          }
          ${source.slice(start, end).replaceAll("/etc/systemd/", '"$fixture"/')}
        `,
        ],
        {
          env: {
            ...process.env,
            source_root: fileURLToPath(new URL("../", deploy)),
            tools_root: join(root, "older-tools"),
            fixture: root,
            journal_name: journalName,
            // prepare-host.sh sets this before the sliced block; model a normal update.
            application_rollback: "0",
          },
          timeout: 10_000,
        },
      );
      expect(await readFile(installed, "utf8")).toBe(
        await readFile(new URL(`systemd/${journalName}`, deploy), "utf8"),
      );
      expect((await stat(installed)).mode & 0o777).toBe(0o644);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("keeps payloads out of gateway logs during requests and failed download streams", async () => {
  const origin = "https://gateway.example.com";
  const host = new URL(origin).host;
  const redirect = "https://client.example.com/callback";
  const clientId = "https://client.example.com/metadata";
  const jwksUri = "https://client.example.com/jwks";
  const key = Buffer.alloc(32, 10);
  const https = new HttpsCredentialKeys("current", new Map([["current", key]]));
  const store = new SqliteConnectionStore(":memory:");
  using log = vi.spyOn(console, "log").mockImplementation(() => {});
  using info = vi.spyOn(console, "info").mockImplementation(() => {});
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  using debug = vi.spyOn(console, "debug").mockImplementation(() => {});
  // Discovery and active downloads also probe the Renderer's availability.
  // A periodic probe must never consume a queued download chunk.
  const upstream = vi.fn<httpsJson.HttpsJsonClient>();
  const probes: { id: string | undefined; operation: unknown }[] = [];
  using httpsRequest = vi
    .spyOn(httpsJson, "requestHttpsJson")
    .mockImplementation((input) => {
      if (input.url.pathname === rendererRelayOperationPath) {
        const { operation } = JSON.parse(input.body?.text ?? "{}") as {
          operation: unknown;
        };
        probes.push({ id: currentGatewayRequestId(), operation });
        return Promise.resolve({ available: true });
      }
      return upstream(input);
    });
  const allowRegistration = vi.fn(() => true);
  const gateway = createGateway({
    origin,
    version: "test",
    store,
    secrets: { refresh: key, pairing: key, references: key, https },
    limits: {
      pending: 5,
      maxBodyBytes: 1024,
      maxSourceBytes: 1024,
      maxResponseBytes: 1024 * 1024,
      maxDownloadBytes: 512 * 1024,
      maxSockets: 2,
      concurrency: 1,
      capacity: dispatchLimits(
        { GATEWAY_MAX_OPERATIONS: "1", GATEWAY_MAX_QUEUED: "1" },
        1024 ** 2,
        1000,
        1024,
      ),
      registrations: 5,
      attempts: { perTransport: 2, perInstance: 2, total: 5 },
      timeoutMs: 1000,
    },
    dcrRedirectUris: new Set([redirect]),
    cimdClients: new Map([
      [clientId, { jwksUri, redirectUris: new Set([redirect]) }],
    ]),
    fetchClientMetadata: () =>
      Promise.resolve({
        json: {
          client_id: clientId,
          client_name: "private-client-name",
          redirect_uris: [redirect],
          grant_types: ["authorization_code"],
          response_types: ["code"],
          token_endpoint_auth_method: "private_key_jwt",
          token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
          jwks_uri: jwksUri,
        },
        cacheControl: "max-age=300",
      }),
    allowRegistration,
  });
  try {
    gateway.server.listen(0, "127.0.0.1");
    await once(gateway.server, "listening");
    const address = gateway.server.address();
    if (!address || typeof address === "string")
      throw new Error("No gateway test listener");
    const local = `http://127.0.0.1:${address.port}`;
    const requestBody = "private-client-name";
    const malformedBody = "private-malformed-json";
    async function send(
      path: string,
      body?: string,
      headers?: Record<string, string>,
    ) {
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        const outgoing = request(
          new URL(path, local),
          {
            method: body === undefined ? "GET" : "POST",
            headers: {
              Host: host,
              "X-Request-Id": "external-untrusted",
              "Content-Type": "application/json",
              ...headers,
            },
          },
          resolve,
        );
        outgoing.once("error", reject);
        outgoing.end(body);
      });
      const requestId = response.headers["x-request-id"];
      expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
      if (typeof requestId === "string") requestIds.push(requestId);
      return { status: response.statusCode, body: await text(response) };
    }
    const requestIds: string[] = [];
    const registered = await send(
      "/oauth/register",
      JSON.stringify({ client_name: requestBody, redirect_uris: [redirect] }),
    );
    expect(registered.status).toBe(201);
    expect(JSON.parse(registered.body)).toMatchObject({
      client_name: requestBody,
    });
    const invalid = await send(
      "/oauth/register",
      `{"client_name":"${malformedBody}"`,
    );
    expect(invalid).toEqual({
      status: 400,
      body: '{"error":"invalid_client_metadata"}',
    });

    const instanceId = `instance_${"a".repeat(32)}`;
    store.putVerifiedInstance({ id: instanceId, publicKey: "fixture-key" });
    const transport = store.addTransport(instanceId, {
      kind: "https",
      mcpUrl: "https://renderer.example.com/mcp",
    });
    const profile = store.profileFor(instanceId, "local-user");
    const now = Date.now();
    const expiresAt = now + 60_000;
    const pending = store.createAuthorization(
      {
        profileId: profile.id,
        transportId: transport.id,
        localGrantId: "local-grant",
        scopes: ["mcp:read"],
        expiresAt,
      },
      now,
      (id) =>
        https.seal(id, {
          clientId: "fixture-client",
          accessToken: "fixture-access",
          refreshToken: null,
          expiresAt,
          scopes: ["mcp:read"],
        }),
    );
    const { auth, token } = publicGatewaySession(gateway.tokens, pending);
    const rpcId = "private-mcp-request-id";
    const mcp = await send(
      "/mcp",
      JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: rpcId }),
      {
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      },
    );
    expect(mcp.status).toBe(200);
    expect(mcp.body).toContain(`"id":"${rpcId}"`);
    expect(mcp.body).toContain('"tools":');

    const pdf = Buffer.from("%PDF-private-response-body");
    const upstreamBody = "private-upstream-response-body";
    const target = {
      kind: "artifact",
      jobId: `job_${"b".repeat(32)}`,
      path: "result.pdf",
      sha256: createHash("sha256").update(pdf).digest("hex"),
    } satisfies RendererRelayDownloadTarget;
    const ticket = new RelayReferences(key).seal(
      auth,
      `download:${auth.id}`,
      JSON.stringify({ target, expires: expiresAt }),
    );
    const download = () => send(`/downloads/${auth.id}/${ticket}`);
    const metadata = {
      sha256: target.sha256,
      mimeType: "application/pdf",
      size: pdf.length,
      offset: 0,
      data: "",
    };
    const upstreamRequestIds: (string | undefined)[] = [];
    const answer = (value: unknown) => () => {
      upstreamRequestIds.push(currentGatewayRequestId());
      return Promise.resolve(value);
    };
    upstream
      .mockImplementationOnce(answer(metadata))
      .mockImplementationOnce(
        answer({ ...metadata, data: pdf.toString("base64") }),
      )
      .mockImplementationOnce(answer(metadata))
      .mockImplementationOnce(
        answer({ ...metadata, [upstreamBody]: pdf.toString() }),
      );
    expect(await download()).toEqual({ status: 200, body: pdf.toString() });
    // Every Renderer call made for one download, including streamed chunks,
    // carries that download's request ID.
    const downloadId = requestIds.at(-1);
    expect(upstreamRequestIds.slice(0, 2)).toEqual([downloadId, downloadId]);
    await expect(download()).rejects.toThrow();
    expect(upstream).toHaveBeenCalledTimes(4);
    expect(httpsRequest.mock.calls).toHaveLength(4 + probes.length);
    for (const [input] of upstream.mock.calls)
      expect(input.url.pathname).toBe(rendererRelayDownloadPath);
    for (const { operation } of probes)
      expect(operation).toEqual({
        method: "tools/call",
        name: "check_renderer_availability",
        arguments: {},
      });
    expect(probes.map(({ id }) => id)).toEqual(
      expect.arrayContaining([
        requestIds[2],
        downloadId,
        upstreamRequestIds[2],
      ]),
    );

    expect(upstreamRequestIds.slice(2)).toEqual([
      expect.any(String),
      expect.any(String),
    ]);
    expect(upstreamRequestIds[3]).toBe(upstreamRequestIds[2]);
    expect(upstreamRequestIds[2]).not.toBe(downloadId);
    expect(new Set(requestIds).size).toBe(requestIds.length);
    const requestLogs = info.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .filter((line) => line.event === "public_mcp_gateway.request");
    expect(requestLogs.map(({ route, status }) => [route, status])).toEqual([
      ["/oauth/register", 201],
      ["/oauth/register", 400],
      ["/mcp", 200],
      ["/downloads/*", 200],
      ["/downloads/*", 200],
    ]);
    expect(requestLogs.slice(0, 4).map(({ requestId }) => requestId)).toEqual(
      requestIds.slice(0, 4),
    );
    expect(requestLogs[0]).not.toHaveProperty("oauthReason");
    expect(requestLogs[1]).not.toHaveProperty("mcpReason");
    expect(requestLogs[2]).not.toHaveProperty("mcpReason");
    for (const [extra, oauthReason] of [
      ["", "assertion_required"],
      ["&client_assertion=private-assertion", "invalid_assertion"],
      ["&client_secret=private-secret", "unsupported_credentials"],
    ] as const) {
      const response = await send(
        "/oauth/token",
        new URLSearchParams({
          grant_type: "authorization_code",
          client_id: clientId,
          code: "private-code",
          code_verifier: "private-verifier",
        }).toString() + extra,
        { "Content-Type": "application/x-www-form-urlencoded" },
      );
      expect(response).toEqual({
        status: 400,
        body: '{"error":"invalid_client"}',
      });
      expect(JSON.parse(String(info.mock.lastCall?.[0]))).toEqual({
        event: "public_mcp_gateway.request",
        requestId: requestIds.at(-1),
        route: "/oauth/token",
        method: "POST",
        status: 400,
        durationMs: expect.any(Number) as unknown,
        oauthReason,
      });
    }

    allowRegistration.mockImplementationOnce(() => {
      throw new Error("registration failed");
    });
    const failed = await send("/oauth/register", "{}");
    expect(failed.status).toBe(503);
    expect(JSON.parse(failed.body)).toEqual({
      error: "gateway_unavailable",
    });
    expect(JSON.parse(String(info.mock.lastCall?.[0]))).toMatchObject({
      status: 503,
      requestId: requestIds.at(-1),
    });

    gateway.cleanup();
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('"event":"public_mcp_gateway.cleanup"'),
    );
    expect(error.mock.calls).toEqual([
      [
        JSON.stringify({
          event: "public_mcp_gateway.stream_failed",
          requestId: upstreamRequestIds[2],
        }),
      ],
    ]);

    // Keep the final write buffered after the download reader has closed.
    error.mockClear();
    const final = Buffer.alloc(512 * 1024);
    const large = { ...metadata, size: final.length };
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    upstream.mockResolvedValueOnce(large).mockImplementationOnce(async () => {
      await ready;
      return { ...large, data: final.toString("base64") };
    });
    const received = once(gateway.server, "request");
    const client = request(new URL(`/downloads/${auth.id}/${ticket}`, local), {
      headers: { Host: host },
    });
    const headers = once(client, "response");
    client.end();
    try {
      const [, outgoing] = (await received) as [
        IncomingMessage,
        ServerResponse,
      ];
      const [response] = (await headers) as [IncomingMessage];
      const id = response.headers["x-request-id"];
      expect(id).toMatch(/^[a-f0-9-]{36}$/);
      outgoing.socket?.cork();
      release();
      await vi.waitFor(() => expect(outgoing.writableNeedDrain).toBe(true));
      expect(outgoing.writableFinished).toBe(false);
      const closed = once(outgoing, "close");
      client.destroy();
      await closed;
      expect(error.mock.calls).toEqual([
        [
          JSON.stringify({
            event: "public_mcp_gateway.stream_failed",
            requestId: id,
          }),
        ],
      ]);
    } finally {
      release();
      client.destroy();
    }
    // Hold the first response unread. The second waits and the third
    // receives a pre-dispatch refusal, each under its own request ID.
    const call = () =>
      gateway.fetch(
        new Request(origin + "/mcp", {
          method: "POST",
          headers: {
            Accept: "application/json, text/event-stream",
            "Content-Type": "application/json",
            Authorization: "Bearer " + token,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: rpcId,
            method: "tools/call",
            params: {
              name: "check_fonts",
              arguments: { names: [requestBody] },
            },
          }),
        }),
      );
    // The threshold starts accounting. The configured response cap still
    // applies to the entire message, including for check_fonts.
    const charges: boolean[] = [];
    httpsRequest.mockImplementationOnce(async ({ reply, signal }) => {
      if (!reply) throw new Error("Missing response accounting");
      await reply.read(163840, 163841, signal);
      charges.push(reply.charged);
      await reply.read(163841, 163841, signal);
      charges.push(reply.charged);
      reply.complete(163841);
      return {
        result: {
          structuredContent: {
            success: true,
            operation: "check_fonts",
            result: { fonts: [{ name: requestBody, available: true }] },
          },
        },
      };
    });
    const held = await call();
    const sent = httpsRequest.mock.lastCall?.[0];
    expect(sent?.body?.text).toContain('"check_fonts"');
    expect(sent?.maxResponseBytes).toBe(1024 ** 2);
    expect(charges).toEqual([false, true]);
    expect(sent?.reply?.charged).toBe(true);
    const acquire = Reflect.get(DispatchCapacity.prototype, "acquire");
    let notify!: () => void;
    const queued = new Promise<void>((resolve) => {
      notify = resolve;
    });
    using admission = vi
      .spyOn(DispatchCapacity.prototype, "acquire")
      .mockImplementationOnce(function (this: DispatchCapacity, ...args) {
        const lease = acquire.call(this, ...args);
        notify();
        return lease;
      });
    const waiting = call();
    await queued;
    expect(admission).toHaveBeenCalledOnce();
    const refused = await call();
    expect(await refused.text()).toContain("gateway_busy");
    expect(held.headers.get("Content-Type")).toMatch(/^text\/event-stream\b/i);
    expect(httpsJson.parseMcpEventStream(await held.text())).toMatchObject({
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        structuredContent: { success: true, operation: "check_fonts" },
      },
    });
    expect(sent?.reply?.charged).toBe(false);
    const served = await waiting;
    await served.text();
    const entries = info.mock.calls.map(
      ([line]) => JSON.parse(String(line)) as Record<string, unknown>,
    );
    expect(
      entries.find(
        (entry) => entry.requestId === refused.headers.get("X-Request-Id"),
      ),
    ).toMatchObject({ capacityRefusal: "queue" });
    expect(
      entries.find(
        (entry) => entry.requestId === served.headers.get("X-Request-Id"),
      ),
    ).toMatchObject({ capacityWait: "queued" });
    const output = inspect(
      [log, info, warn, error, debug].map((sink) => sink.mock.calls),
      { depth: null },
    );
    for (const value of [
      "external-untrusted",
      requestBody,
      malformedBody,
      clientId,
      "private-assertion",
      "private-secret",
      "private-code",
      "private-verifier",
      rpcId,
      pdf.toString(),
      upstreamBody,
      ticket,
      auth.id,
      "test-client",
    ])
      expect(output).not.toContain(value);
  } finally {
    gateway.closeConnections();
    await gateway.server[Symbol.asyncDispose]();
    store.close();
  }
});

it("correlates only fixed MCP rejection details with each wire response", async () => {
  const origin = "https://gateway.example.com";
  const key = Buffer.alloc(32, 7);
  const store = new SqliteConnectionStore(":memory:");
  const uploads = vi.fn(() => true);
  using info = vi.spyOn(console, "info").mockImplementation(() => {});
  const gateway = createGateway({
    origin,
    version: "test",
    store,
    nativeUploadsAllowed: uploads,
    secrets: {
      refresh: key,
      pairing: key,
      references: key,
      https: new HttpsCredentialKeys("test", new Map([["test", key]])),
    },
    limits: {
      pending: 5,
      maxBodyBytes: 1024,
      maxSourceBytes: 4096,
      maxResponseBytes: 1024 ** 2,
      maxDownloadBytes: 4096,
      maxSockets: 2,
      concurrency: 2,
      registrations: 5,
      timeoutMs: 1000,
      capacity: dispatchLimits(
        { GATEWAY_BODY_BUDGET_BYTES: "2048" },
        1024 ** 2,
        1000,
        1024,
      ),
      attempts: { perTransport: 2, perInstance: 2, total: 5 },
    },
    dcrRedirectUris: new Set(["https://client.example.com/callback"]),
    cimdClients: new Map(),
    allowRegistration: () => false,
  });
  try {
    const instance = "instance_" + "a".repeat(32);
    store.putVerifiedInstance({ id: instance, publicKey: "fixture-key" });
    const transport = store.addTransport(instance, {
      kind: "agent",
      publicKey: "agent-key",
    });
    const now = Date.now();
    const { token } = publicGatewaySession(
      gateway.tokens,
      store.createAuthorization(
        {
          profileId: store.profileFor(instance, "local-user").id,
          transportId: transport.id,
          localGrantId: "local-grant",
          scopes: ["mcp:read", "mcp:render"],
          expiresAt: now + 60_000,
        },
        now,
      ),
    );
    const revision = "2026-07-28";
    const versionKey = "io.modelcontextprotocol/protocolVersion";
    const infoKey = "io.modelcontextprotocol/clientInfo";
    const capsKey = "io.modelcontextprotocol/clientCapabilities";
    const meta = {
      [versionKey]: revision,
      [infoKey]: { name: "private-client", version: "1" },
      [capsKey]: {},
    };
    const modern = {
      "Mcp-Method": "tools/list",
      "MCP-Protocol-Version": revision,
    };
    const labels = { mcpMethod: "tools/list", mcpProtocolVersion: revision };
    const rpc = { jsonrpc: "2.0", id: "private-id", method: "tools/list" };
    const list = { ...rpc, params: { _meta: meta } };
    async function check(
      body: unknown,
      headers: Record<string, string>,
      status: number,
      fields: Record<string, unknown>,
      method = "POST",
    ) {
      const response = await gateway.fetch(
        new Request(origin + "/mcp?private=query", {
          method,
          headers: {
            Authorization: "Bearer " + token,
            Accept: "application/json, text/event-stream",
            "Content-Type": "application/json",
            ...headers,
          },
          ...(method === "POST" && {
            body: typeof body === "string" ? body : JSON.stringify(body),
          }),
        }),
      );
      expect(response.status).toBe(status);
      const requestId = response.headers.get("X-Request-Id");
      const entries = info.mock.calls
        .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
        .filter((entry) => entry.requestId === requestId);
      expect(entries).toEqual([
        {
          event: "public_mcp_gateway.request",
          requestId,
          route: "/mcp",
          method,
          status,
          durationMs: expect.any(Number) as unknown,
          ...fields,
        },
      ]);
      const text = await response.text();
      if (fields.mcpErrorCode !== undefined)
        expect(JSON.parse(text)).toMatchObject({
          jsonrpc: "2.0",
          error: { code: fields.mcpErrorCode },
        });
      return text;
    }
    const mismatch = { mcpReason: "header_mismatch", mcpErrorCode: -32020 };
    const name = "import_attached_tex_zip";
    const call = {
      ...rpc,
      method: "tools/call",
      params: {
        name,
        _meta: meta,
        arguments: {
          file: {
            id: "private-file-id",
            name: "private-file.zip",
            size: 1,
            mimeType: "application/zip",
            digest: { algorithm: "sha-256", value: "a".repeat(43) },
          },
        },
      },
    };
    const callHeaders = {
      ...modern,
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    };
    const replies = await Promise.all([
      check(list, { ...modern, "Mcp-Method": "private-method" }, 400, {
        ...mismatch,
        mcpHeader: "Mcp-Method",
        mcpProtocolVersion: revision,
      }),
      check(list, { ...modern, "MCP-Protocol-Version": "2025-11-25" }, 400, {
        ...mismatch,
        mcpHeader: "MCP-Protocol-Version",
        ...labels,
        mcpProtocolVersion: "2025-11-25",
      }),
      check(call, { ...callHeaders, "Mcp-Name": "private-name" }, 400, {
        ...mismatch,
        mcpHeader: "Mcp-Name",
        ...labels,
        mcpMethod: "tools/call",
      }),
      check(list, {}, 400, { ...mismatch, mcpHeader: "MCP-Protocol-Version" }),
    ]);
    expect(replies[0]).toContain("private-method");
    expect(replies[2]).toContain("private-name");
    const capability = await check(call, callHeaders, 400, {
      ...labels,
      mcpMethod: "tools/call",
      mcpReason: "missing_client_capability",
      mcpErrorCode: -32021,
    });
    expect(JSON.parse(capability)).toMatchObject({
      id: rpc.id,
      error: {
        data: {
          requiredCapabilities: {
            extensions: { "io.modelcontextprotocol/files": { upload: {} } },
          },
        },
      },
    });
    for (const [params, mcpEnvelopeKey] of [
      [{}, "_meta"],
      [{ _meta: { [infoKey]: meta[infoKey], [capsKey]: {} } }, versionKey],
      [
        { _meta: { [versionKey]: revision, [infoKey]: meta[infoKey] } },
        capsKey,
      ],
    ] as const)
      await check({ ...rpc, params }, modern, 400, {
        ...labels,
        mcpReason: "missing_envelope_key",
        mcpErrorCode: -32602,
        mcpEnvelopeKey,
      });
    await check(
      { ...rpc, params: { _meta: { ...meta, [capsKey]: "private-value" } } },
      modern,
      400,
      { ...labels, mcpReason: "invalid_params", mcpErrorCode: -32602 },
    );
    const future = "2099-01-01";
    await check(
      { ...rpc, params: { _meta: { ...meta, [versionKey]: future } } },
      { ...modern, "MCP-Protocol-Version": future },
      400,
      {
        mcpMethod: "tools/list",
        mcpReason: "unsupported_protocol_version",
        mcpErrorCode: -32022,
      },
    );
    await check(rpc, { "MCP-Protocol-Version": "0000-private" }, 400, {
      mcpReason: "unsupported_protocol_version",
      mcpErrorCode: -32000,
    });
    await check("private-json", {}, 400, {
      mcpReason: "invalid_json",
      mcpErrorCode: -32700,
    });
    await check(
      {
        jsonrpc: "2.0",
        method: 42,
        params: { code: 918273, message: "private-error" },
      },
      {},
      400,
      { mcpReason: "invalid_message", mcpErrorCode: -32600 },
    );
    await check("x".repeat(1025), {}, 413, {
      mcpReason: "body_too_large",
      mcpErrorCode: -32000,
    });
    // The budget can replace an SDK unreadable-body response with an empty 503.
    expect(
      await check("x".repeat(2049), {}, 503, {
        capacityRefusal: "body",
        mcpReason: "server_error",
      }),
    ).toBe("");
    await check(rpc, { "Content-Type": "text/plain" }, 415, {
      mcpReason: "unsupported_media_type",
      mcpErrorCode: -32000,
    });
    await check(rpc, { Accept: "application/json" }, 406, {
      mcpReason: "not_acceptable",
      mcpErrorCode: -32000,
    });
    await check(rpc, { Authorization: "Bearer private-token" }, 401, {
      mcpReason: "unauthorized",
    });
    expect(
      await check(rpc, { Host: "private.example.com" }, 400, {
        mcpReason: "request_rejected",
      }),
    ).toBe("");
    {
      using missing = vi
        .spyOn(store, "transport")
        .mockReturnValueOnce(undefined);
      expect(await check(rpc, {}, 403, { mcpReason: "forbidden" })).toBe("");
      expect(missing).toHaveBeenCalled();
    }
    await check(
      undefined,
      {},
      405,
      { mcpReason: "method_not_allowed", mcpErrorCode: -32000 },
      "GET",
    );
    await check(
      { ...rpc, method: "resources/list", params: { _meta: meta } },
      { ...modern, "Mcp-Method": "resources/list" },
      200,
      {},
    );
    uploads.mockImplementationOnce(() => {
      throw new Error("private-sdk-error");
    });
    await check(list, modern, 500, {
      ...labels,
      mcpReason: "server_error",
      mcpErrorCode: -32603,
    });
    using authenticate = vi
      .spyOn(gateway.tokens, "authenticate")
      .mockImplementationOnce(() => {
        throw new Error("private-gateway-error");
      });
    expect(
      JSON.parse(
        await check(list, modern, 503, {
          ...labels,
          mcpReason: "server_error",
        }),
      ),
    ).toEqual({ error: "gateway_unavailable" });
    expect(authenticate).toHaveBeenCalledOnce();
    expect(JSON.stringify(info.mock.calls)).not.toMatch(
      /private|918273|2099-01-01|example\.com|import_attached_tex_zip/,
    );
  } finally {
    gateway.closeConnections();
    store.close();
  }
});

it("preserves SDK bytes and drops unknown codes, checks and envelope names", async () => {
  const request = new Request("https://gateway.example.com/mcp");
  for (const [error, expected] of [
    [{ code: 918273 }, { mcpReason: "request_rejected" }],
    [
      { code: -32020, data: { mismatch: { header: "private-header" } } },
      { mcpReason: "header_mismatch", mcpErrorCode: -32020 },
    ],
    [
      { code: -32602, data: { envelope: { missing: ["private-key"] } } },
      { mcpReason: "missing_envelope_key", mcpErrorCode: -32602 },
    ],
    [
      { code: -32021, data: "x".repeat(20000) },
      { mcpReason: "request_rejected" },
    ],
  ] as const) {
    const log: McpRequestLog = {};
    const body = {
      jsonrpc: "2.0",
      error: { ...error, message: "private-message" },
      id: "private-id",
    };
    const response = await withGatewayRequestId(
      "id",
      () => {
        recordMcpCheck(
          new Error(
            "Rejected inbound request (private-check): method-header-mismatch",
          ),
        );
        return observeMcpResponse(Response.json(body, { status: 400 }));
      },
      {},
      undefined,
      log,
    );
    expect(await response.text()).toBe(JSON.stringify(body));
    expect(
      JSON.parse(JSON.stringify(mcpFailureFields(request, 400, log))),
    ).toEqual(expected);
  }
});

it("passes split error bodies through without guessing the code", async () => {
  const log: McpRequestLog = {};
  const chunks = ['{"jsonrpc":"2.0",', '"error":{"code":-32021}}'];
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of chunks)
          controller.enqueue(new TextEncoder().encode(part));
        controller.close();
      },
    }),
    { status: 400, headers: { "Content-Type": "application/json" } },
  );
  const observed = await withGatewayRequestId(
    "id",
    () => observeMcpResponse(response),
    {},
    undefined,
    log,
  );
  expect(await observed.text()).toBe(chunks.join(""));
  expect(log.sdk).toBeUndefined();
});

it("keeps the gateway request ID while a streamed body is read later", async () => {
  const seen: (string | undefined)[] = [];
  let count = 0;
  const id = "6f1c2b9a-8e4d-4f30-92ab-45cd00112233";
  const source = withGatewayRequestId(
    id,
    () =>
      new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            await new Promise((resolve) => setTimeout(resolve, 1));
            seen.push(currentGatewayRequestId());
            if (++count > 3) controller.close();
            else controller.enqueue(new Uint8Array([count]));
          },
        },
        { highWaterMark: 0 },
      ),
  );
  // The HTTP server reads the body later, outside the request's context.
  const reader = bodyWithGatewayRequestId(id, source).getReader();
  const chunks: number[] = [];
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(...value);
  }
  expect(chunks).toEqual([1, 2, 3]);
  expect(seen).toEqual([id, id, id, id]);
});

it("labels gateway routes without identifiers or tickets", () => {
  expect(gatewayRouteLabel("/mcp")).toBe("/mcp");
  expect(gatewayRouteLabel("/downloads/conn_1/ticket")).toBe("/downloads/*");
  expect(gatewayRouteLabel("/oauth/downloads/conn_1/ticket")).toBe(
    "/oauth/downloads/*",
  );
  expect(gatewayRouteLabel("/uploads/abc")).toBe("/uploads/*");
  expect(gatewayRouteLabel("/private-path-value")).toBe("other");
});

it("logs one correlated failure on cancellation during a pending read", async () => {
  using log = vi.spyOn(console, "error").mockImplementation(() => {});
  const source = new ReadableStream<Uint8Array>();
  const reader = bodyWithGatewayRequestId("download", source).getReader();
  const pending = reader.read();
  await Promise.resolve();
  await reader.cancel("cancelled");
  await pending;
  expect(log.mock.calls).toEqual([
    [
      JSON.stringify({
        event: "public_mcp_gateway.stream_failed",
        requestId: "download",
      }),
    ],
  ]);
});
