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
import { createGateway } from "../apps/public-mcp-gateway/src/gateway.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import * as httpsJson from "../apps/public-mcp-gateway/src/https-json.js";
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
    to: "if ! command -v sudo",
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
            if [ "$2" = /etc/systemd/ ]; then
              command install -m 0644 "$1" "$fixture/"
            else
              cmp -s "$fixture/$journal_name" "$source_root/deploy/systemd/$journal_name"
              while [ "$#" -gt 1 ]; do
                command install -m 0644 "$1" "$fixture/system/"
                shift
              done
              test "$1" = /etc/systemd/system/
            fi
          }
          ${source.slice(start, end)}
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
