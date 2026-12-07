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
import { request, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import type { RendererRelayDownloadTarget } from "@latex-renderer/contracts";
import { expect, it, vi } from "vitest";
import { createGateway } from "../apps/public-mcp-gateway/src/gateway.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import * as httpsJson from "../apps/public-mcp-gateway/src/https-json.js";
import { RelayReferences } from "../apps/public-mcp-gateway/src/relay-references.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import { publicGatewayBearer } from "./helpers/public-mcp.js";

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
  const key = Buffer.alloc(32, 10);
  const https = new HttpsCredentialKeys("current", new Map([["current", key]]));
  const store = new SqliteConnectionStore(":memory:");
  using log = vi.spyOn(console, "log").mockImplementation(() => {});
  using info = vi.spyOn(console, "info").mockImplementation(() => {});
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  using debug = vi.spyOn(console, "debug").mockImplementation(() => {});
  using upstream = vi.spyOn(httpsJson, "requestHttpsJson");
  const gateway = createGateway({
    origin,
    version: "test",
    store,
    secrets: { refresh: key, pairing: key, references: key, https },
    limits: {
      pending: 5,
      maxBodyBytes: 1024,
      maxSourceBytes: 1024,
      maxResponseBytes: 1024,
      maxDownloadBytes: 1024,
      maxSockets: 2,
      concurrency: 1,
      registrations: 5,
      attempts: { perTransport: 2, perInstance: 2, total: 5 },
      timeoutMs: 1000,
    },
    dcrRedirectUris: new Set([redirect]),
    cimdClients: new Map([
      [
        "https://client.example.com/metadata",
        {
          jwksUri: "https://client.example.com/jwks",
          redirectUris: new Set([redirect]),
        },
      ],
    ]),
    allowRegistration: () => true,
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
              "Content-Type": "application/json",
              ...headers,
            },
          },
          resolve,
        );
        outgoing.once("error", reject);
        outgoing.end(body);
      });
      return { status: response.statusCode, body: await text(response) };
    }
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
    const auth = store.createAuthorization(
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
    const rpcId = "private-mcp-request-id";
    const mcp = await send(
      "/mcp",
      JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: rpcId }),
      {
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${publicGatewayBearer(gateway.tokens, auth)}`,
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
    upstream
      .mockResolvedValueOnce(metadata)
      .mockResolvedValueOnce({ ...metadata, data: pdf.toString("base64") })
      .mockResolvedValueOnce(metadata)
      .mockResolvedValueOnce({ ...metadata, [upstreamBody]: pdf.toString() });
    expect(await download()).toEqual({ status: 200, body: pdf.toString() });
    await expect(download()).rejects.toThrow();
    expect(upstream).toHaveBeenCalledTimes(4);

    gateway.cleanup();
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('"event":"public_mcp_gateway.cleanup"'),
    );
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Renderer download failed" }),
    );
    const output = inspect(
      [log, info, warn, error, debug].map((sink) => sink.mock.calls),
      { depth: null },
    );
    for (const value of [
      requestBody,
      malformedBody,
      rpcId,
      pdf.toString(),
      upstreamBody,
    ])
      expect(output).not.toContain(value);
  } finally {
    gateway.closeConnections();
    await gateway.server[Symbol.asyncDispose]();
    store.close();
  }
});
