import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { RendererDatabase } from "@latex-renderer/database";
import { pinPublicHttps } from "@latex-renderer/shared/public-https";
import { expect, it, vi } from "vitest";
import { createAgentEnrollmentKeys } from "../apps/public-mcp-agent/src/enrollment.js";
import { createGateway } from "../apps/public-mcp-gateway/src/gateway.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import { verifyHttpsRenderer } from "../apps/public-mcp-gateway/src/https-dispatch.js";
import { RelayReferences } from "../apps/public-mcp-gateway/src/relay-references.js";
import { discoverRendererHttps } from "../apps/public-mcp-gateway/src/renderer-https-discovery.js";
import { RendererHttpsOAuth } from "../apps/public-mcp-gateway/src/renderer-https-oauth.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import { createRemoteMcpApp } from "../apps/remote-mcp/src/app.js";
import { createRemoteMcpHandler } from "../apps/remote-mcp/src/mcp.js";
import { rendererIdentityFromEnvironment } from "../apps/remote-mcp/src/relay-identity.js";
import {
  RemoteOAuthService,
  RemoteRenderService,
} from "../packages/remote-mcp-core/src/index.js";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";
import { publicGatewaySession } from "./helpers/public-mcp.js";

vi.mock("@latex-renderer/shared/public-https", () => ({
  pinPublicHttps: vi.fn(),
}));

const issuer = "https://renderer.example.com";
const resource = `${issuer}/mcp`;
const gatewayOrigin = "https://gateway.example.com";
const redirectUri = `${gatewayOrigin}/oauth/renderer/callback`;

it("recovers a stale HTTPS bearer and handles overlapping sign-in callbacks after real grant revocation", async () => {
  const tls = ingressTlsFixture({
    subjectAltName: `DNS:${new URL(issuer).hostname}`,
  });
  const database = new RendererDatabase(":memory:");
  const store = new SqliteConnectionStore(":memory:");
  const server = createServer({ cert: tls.certificate, key: tls.key });
  using info = vi.spyOn(console, "info").mockImplementation(() => {});
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const userId = "user_https_recovery";
    const scopes = ["mcp:read"] as const;
    database.migrate();
    database.users.insertInvitation({
      id: userId,
      email: "https-recovery@example.test",
      displayName: "HTTPS recovery fixture",
      role: "admin",
      createdBy: "test",
      timestamp: new Date().toISOString(),
    });
    const instance = createAgentEnrollmentKeys();
    const keyPath = join(tls.root, "instance.pem");
    await writeFile(
      keyPath,
      instance.instancePrivateKey.export({ format: "pem", type: "pkcs8" }),
      { mode: 0o600 },
    );
    const identity = rendererIdentityFromEnvironment(issuer, {
      RENDERER_RELAY_INSTANCE_ID: instance.instanceId,
      RENDERER_RELAY_INSTANCE_KEY_FILE: keyPath,
    });
    if (!identity) throw new Error("Missing HTTPS fixture identity");
    let rendererNow = Date.now();
    const oauth = new RemoteOAuthService(
      database,
      issuer,
      resource,
      () => rendererNow,
    );
    const renders = new RemoteRenderService(
      database,
      tls.root,
      "renderer:test",
      issuer,
      100,
      1024 ** 3,
    );
    const app = createRemoteMcpApp({
      database,
      oauth,
      publicOrigin: issuer,
      relayIdentity: identity,
      mcp: createRemoteMcpHandler(renders, "test"),
      browserAuth: legacyTestBrowserAuth(database, {
        verify: () => Promise.reject(new Error("Unexpected browser request")),
      }),
    });
    let rejectRefresh = false;
    let holdTokenReply = false;
    server.on("request", (incoming, outgoing) => {
      void (async () => {
        const url = new URL(incoming.url ?? "/", issuer);
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers))
          if (value !== undefined)
            headers.set(name, Array.isArray(value) ? value.join(",") : value);
        if (url.pathname === "/oauth/register")
          headers.set("X-Latex-Renderer-Client-IP", "192.0.2.10");
        const body = await text(incoming);
        const response =
          rejectRefresh && url.pathname === "/oauth/token"
            ? new Response("upstream authentication unavailable", {
                status: 401,
              })
            : await app.fetch(
                new Request(url, {
                  method: incoming.method ?? "POST",
                  headers,
                  ...(body.length ? { body } : {}),
                }),
              );
        if (holdTokenReply && url.pathname === "/oauth/token") {
          holdTokenReply = false;
          server.emit("codeConsumed");
          await once(server, "sendToken");
        }
        outgoing.writeHead(
          response.status,
          Object.fromEntries(response.headers),
        );
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      })().catch(() => outgoing.destroy());
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("No HTTPS fixture address");
    vi.mocked(pinPublicHttps).mockImplementation((url, trustedOrigin) => {
      expect(url.origin).toBe(issuer);
      expect(trustedOrigin).toBe(issuer);
      const destination = {
        hostname: "127.0.0.1",
        port: address.port,
        path: `${url.pathname}${url.search}`,
        servername: url.hostname,
        agent: false as const,
        ca: tls.certificate,
      };
      return Promise.resolve(destination);
    });
    const signal = AbortSignal.timeout(5000);
    const maxResponseBytes = 64 * 1024;
    const httpsOAuth = new RendererHttpsOAuth(
      await discoverRendererHttps(resource, { signal, maxResponseBytes }),
      maxResponseBytes,
    );
    const client = oauth.registerClient({
      clientName: "Gateway fixture",
      redirectUris: [redirectUri],
    });
    const attempt = httpsOAuth.authorize(client.clientId, redirectUri, scopes);
    const approved = oauth.validateAuthorizationRequest(
      new URL(attempt.authorizationUrl).searchParams,
    );
    const credentials = await httpsOAuth.exchange(
      attempt,
      oauth.authorize(userId, approved),
      signal,
    );
    const proof = await verifyHttpsRenderer(issuer, credentials, {
      maxResponseBytes: 8192,
      signal,
    });
    expect(proof).toMatchObject({
      instance: { id: instance.instanceId },
      profile: userId,
    });
    const key = Buffer.alloc(32, 7);
    const keys = new HttpsCredentialKeys("test", new Map([["test", key]]));
    store.putVerifiedInstance(proof.instance);
    const profile = store.profileFor(proof.instance.id, proof.profile);
    const transport = store.addTransport(proof.instance.id, {
      kind: "https",
      mcpUrl: resource,
    });
    const authorization = store.createAuthorization(
      {
        profileId: profile.id,
        transportId: transport.id,
        localGrantId: proof.grant,
        expiresAt: Date.now() + 60_000,
        scopes,
      },
      Date.now(),
      (id) => keys.seal(id, credentials),
    );
    const gateway = createGateway({
      store,
      origin: gatewayOrigin,
      version: "test",
      secrets: { https: keys, refresh: key, pairing: key, references: key },
      limits: {
        pending: 5,
        maxBodyBytes: 8192,
        maxSourceBytes: 8192,
        maxResponseBytes: 64 * 1024,
        maxDownloadBytes: 8192,
        maxSockets: 2,
        concurrency: 2,
        registrations: 5,
        attempts: { perTransport: 2, perInstance: 2, total: 5 },
        timeoutMs: 5000,
      },
      dcrRedirectUris: new Set(["https://client.example.com/callback"]),
      cimdClients: new Map([
        [
          "https://client.example.com/metadata",
          {
            jwksUri: "https://client.example.com/jwks.json",
            redirectUris: new Set(["https://client.example.com/callback"]),
          },
        ],
      ]),
      allowRegistration: () => false,
    });
    try {
      const { token, auth } = publicGatewaySession(
        gateway.tokens,
        authorization,
      );
      async function call() {
        const response = await gateway.fetch(
          new Request(`${gatewayOrigin}/mcp`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: {
                name: "get_authoring_guide",
                arguments: { topic: "remote" },
              },
            }),
          }),
        );
        expect(response.status).toBe(200);
        const raw = await response.text();
        const event = raw
          .split(/\r?\n/)
          .find((line) => line.startsWith("data: "));
        return JSON.parse(event?.slice(6) ?? raw) as unknown;
      }
      rendererNow = credentials.expiresAt + 1000;
      rejectRefresh = true;
      expect(await call()).toMatchObject({
        result: {
          structuredContent: { error: { code: "connection_offline" } },
        },
      });
      expect(
        store.httpsCredentials(authorization.id, Date.now())?.generation,
      ).toBe(1);
      rejectRefresh = false;
      expect(await call()).toMatchObject({
        result: { structuredContent: { result: { topic: "remote" } } },
      });
      const committed = store.httpsCredentials(authorization.id, Date.now());
      expect(committed?.generation).toBe(2);
      if (!committed) throw new Error("No renewed credentials");
      const renewed = keys.open(authorization.id, committed.envelope);
      expect(renewed.refreshToken).not.toBe(credentials.refreshToken);

      oauth.revokeAccessGrant(renewed.accessToken);
      const revoked = await call();
      expect(revoked).toHaveProperty(
        "result.structuredContent.error.code",
        "reauthentication_required",
      );
      expect(revoked).toHaveProperty(
        "result.content.0.text",
        expect.stringContaining(`${gatewayOrigin}/oauth/connection`),
      );
      expect(store.authorization(authorization.id)?.reauthRequired).toBe(true);

      const references = new RelayReferences(key);
      const manage = `relay_manage_${auth.id}=${references.seal(auth, "manage-connection", auth.id)}`;
      const start = await gateway.fetch(
        new Request(`${gatewayOrigin}/oauth/connection`, {
          method: "POST",
          headers: { Cookie: manage, Origin: gatewayOrigin },
          body: new URLSearchParams({ id: auth.id, action: "reauthenticate" }),
        }),
      );
      expect(start.status).toBe(303);
      const consent = start.headers.get("Set-Cookie")?.split(";")[0] ?? "";
      const location = new URL(start.headers.get("Location") ?? "");
      const callback = oauth.authorize(
        userId,
        oauth.validateAuthorizationRequest(location.searchParams),
      );
      const read = () =>
        gateway.fetch(
          new Request(callback, {
            headers: { Cookie: `${manage}; ${consent}` },
          }),
        );
      using exchange = vi.spyOn(oauth, "exchangeAuthorizationCode");
      // Hold the actual HTTPS response after the Renderer has spent the code.
      holdTokenReply = true;
      const consumed = once(server, "codeConsumed");
      const first = read();
      await consumed;
      const second = read();
      server.emit("sendToken");
      const [left, right] = await Promise.all([first, second]);
      expect(left.status).toBe(200);
      expect(right.status).toBe(200);
      const html = await left.text();
      expect(await right.text()).toBe(html);
      expect(html).toContain('value="confirm-reauthentication"');
      expect(store.authorization(auth.id)?.reauthRequired).toBe(true);
      expect((await read()).status).toBe(400);
      expect(exchange).toHaveBeenCalledOnce();
      const logs = JSON.stringify([...info.mock.calls, ...error.mock.calls]);
      for (const secret of [
        token,
        credentials.accessToken,
        credentials.refreshToken,
        renewed.accessToken,
        renewed.refreshToken,
        callback.searchParams.get("code"),
        callback.searchParams.get("state"),
      ])
        if (secret !== null) expect(logs).not.toContain(secret);
    } finally {
      gateway.closeConnections();
    }
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    store.close();
    database.close();
    tls.cleanup();
  }
});
