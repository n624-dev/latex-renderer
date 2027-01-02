import { connectionCode } from "./helpers/public-mcp.js";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { createGateway } from "../apps/public-mcp-gateway/src/gateway.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import { createGatewayOAuthHandler } from "../apps/public-mcp-gateway/src/oauth-http.js";
import {
  authorizationLifetimeMs,
  GatewayOAuthTokens,
  validateOAuthAuthorizationRequest,
} from "../apps/public-mcp-gateway/src/oauth-tokens.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import {
  dcrClientRetentionMs,
  dcrUnusedClientRetentionMs,
} from "../apps/public-mcp-gateway/src/oauth-clients.js";

const issuer = "https://gateway.example.com";
const resource = `${issuer}/mcp`;
const redirect = "https://client.example.com/oauth/callback";
const clientDocument = "https://client.example.com/oauth/client.json";
const verifier = "x".repeat(43);
const claudeRedirect = "https://claude.ai/api/mcp/auth_callback";
const chatGptRedirect = "https://chatgpt.com/connector_platform_oauth_redirect";

describe("central OAuth HTTP protocol", () => {
  it.each([
    {
      clientName: "Claude",
      callback: claudeRedirect,
      metadata: {
        client_uri: "https://claude.ai",
        scope: "mcp:read mcp:render",
      },
    },
    { clientName: "ChatGPT", callback: chatGptRedirect, metadata: {} },
  ])(
    "completes the first $clientName consent from the MCP challenge",
    async ({ clientName, callback, metadata }) => {
      const store = new SqliteConnectionStore(":memory:");
      const key = Buffer.alloc(32, 9);
      const gateway = createGateway({
        origin: issuer,
        version: "test",
        store,
        secrets: {
          refresh: key,
          pairing: key,
          references: key,
          https: new HttpsCredentialKeys("test", new Map([["test", key]])),
        },
        limits: {
          pending: 5,
          maxBodyBytes: 4096,
          maxSourceBytes: 4096,
          maxResponseBytes: 4096,
          maxDownloadBytes: 4096,
          maxSockets: 2,
          concurrency: 1,
          registrations: 5,
          attempts: { perTransport: 2, perInstance: 2, total: 5 },
          timeoutMs: 1000,
        },
        dcrRedirectUris: new Set([claudeRedirect, chatGptRedirect]),
        cimdClients: new Map([
          [
            "https://chatgpt.com/oauth/client.json",
            {
              jwksUri: "https://chatgpt.com/oauth/jwks.json",
              redirectUris: new Set([chatGptRedirect]),
            },
          ],
        ]),
        allowRegistration: () => true,
      });
      try {
        const challenge = await gateway.fetch(
          post(
            "/mcp",
            "application/json",
            '{"jsonrpc":"2.0","id":1,"method":"initialize"}',
          ),
        );
        expect(challenge.status).toBe(401);
        const authenticate = challenge.headers.get("WWW-Authenticate") ?? "";
        const metadataUrl = /resource_metadata="([^"]+)"/.exec(
          authenticate,
        )?.[1];
        const scope = /scope="([^"]+)"/.exec(authenticate)?.[1];
        expect(scope).toBe("mcp:read mcp:render");
        if (!metadataUrl || !scope)
          throw new Error("Missing MCP challenge fields");
        const protectedResource = await gateway.fetch(new Request(metadataUrl));
        const discovery = (await protectedResource.json()) as {
          scopes_supported: string[];
        };
        expect(discovery).toMatchObject({
          resource,
          authorization_servers: [issuer],
        });
        expect(discovery.scopes_supported).toContain("mcp:cancel");
        expect(discovery.scopes_supported).toContain("mcp:delete");
        expect(discovery.scopes_supported).toContain("mcp:fonts:prepare");

        const registration = await gateway.fetch(
          post(
            "/oauth/register",
            "application/json",
            JSON.stringify({
              ...metadata,
              client_name: clientName,
              redirect_uris: [callback],
              token_endpoint_auth_method: "none",
              grant_types: ["authorization_code", "refresh_token"],
              response_types: ["code"],
            }),
          ),
        );
        expect(registration.status).toBe(201);
        const registered = (await registration.json()) as {
          client_id: string;
          client_id_issued_at: number;
        };
        expect(registered.client_id).toMatch(/^gateway_client_/);
        expect(Number.isInteger(registered.client_id_issued_at)).toBe(true);
        expect(registered).toMatchObject({
          client_name: clientName,
          redirect_uris: [callback],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        });
        expect(registered).not.toHaveProperty("client_secret");

        const query = authorizationQuery(registered.client_id, callback);
        query.set("scope", scope);
        query.set("state", "connector-state");
        const authorize = () =>
          gateway.fetch(new Request(`${issuer}/oauth/authorize?${query}`));
        const otherCallback =
          callback === claudeRedirect ? chatGptRedirect : claudeRedirect;
        query.set("redirect_uri", otherCallback);
        expect((await authorize()).status).toBe(400);
        query.set("redirect_uri", callback);
        const consent = await authorize();
        expect(consent.status).toBe(200);
        const html = await consent.text();
        expect(html).toContain(
          `<strong>${new URL(callback).hostname}</strong>`,
        );
        const flow = /name="flow" value="([^"]+)"/.exec(html)?.[1];
        const cookie = consent.headers.getSetCookie()[0]?.split(";")[0];
        if (!flow || !cookie)
          throw new Error("Missing browser consent session");
        const submit = (action: string) =>
          gateway.fetch(
            new Request(`${issuer}/oauth/authorize`, {
              method: "POST",
              headers: { Origin: issuer, Cookie: cookie },
              body: new URLSearchParams({ flow, action }),
            }),
          );
        const pairing = await submit("pair");
        expect(pairing.status).toBe(200);
        const code = connectionCode(await pairing.text());
        const instanceId = "instance";
        const publicKey = "agent-key";
        store.putVerifiedInstance({
          id: instanceId,
          publicKey: "instance-key",
        });
        const transport = store.addTransport(instanceId, {
          kind: "agent",
          publicKey,
        });
        const agent = { instanceId, transportId: transport.id, publicKey };
        const claim = gateway.pairing.claim(agent, "local-user", code);
        if (!claim) throw new Error("Missing local pairing claim");
        expect(claim.scopes).toEqual(["mcp:read", "mcp:render"]);
        expect(
          gateway.pairing.approve(agent, {
            id: claim.id,
            nonce: claim.nonce,
            localProfileId: "local-user",
            localGrantId: "local-grant",
            scopes: claim.scopes,
          }),
        ).toBe(true);
        const approved = await submit("approve");
        expect(approved.status).toBe(303);
        const location = new URL(approved.headers.get("Location") ?? "");
        expect(`${location.origin}${location.pathname}`).toBe(callback);
        expect(location.searchParams.get("state")).toBe("connector-state");
        expect(location.searchParams.get("iss")).toBe(issuer);

        const form = new URLSearchParams({
          grant_type: "authorization_code",
          client_id: registered.client_id,
          redirect_uri: otherCallback,
          resource,
          code: location.searchParams.get("code") ?? "",
          code_verifier: verifier,
        });
        const exchange = () =>
          gateway.fetch(
            post(
              "/oauth/token",
              "application/x-www-form-urlencoded",
              form.toString(),
            ),
          );
        expect(await (await exchange()).json()).toEqual({
          error: "invalid_grant",
        });
        form.set("redirect_uri", callback);
        const token = await exchange();
        expect(token.status).toBe(200);
        const grant = (await token.json()) as { refresh_token: string };
        expect(grant).toMatchObject({ scope });
        expect(typeof grant.refresh_token).toBe("string");
      } finally {
        gateway.closeConnections();
        store.close();
      }
    },
  );

  it("discovers both client methods, registers a client and issues resource-bound tokens", async () => {
    using fixture = createFixture();
    const metadata = await fixture.handle(
      new Request(`${issuer}/.well-known/oauth-authorization-server`),
    );
    expect(await metadata?.json()).toMatchObject({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      client_id_metadata_document_supported: true,
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    });
    expect(metadata?.headers.get("Cache-Control")).toBe("no-store");
    const raw = await fixture.handle(
      post(
        "/oauth/register",
        "application/json",
        JSON.stringify({
          client_name: "Review Client",
          redirect_uris: [redirect],
        }),
      ),
    );
    expect(raw?.status).toBe(201);
    expect(await raw?.clone().json()).toMatchObject({
      client_id_issued_at: fixture.now / 1000,
    });
    const { client_id } = (await raw?.json()) as { client_id: string };
    const inquiry = new URLSearchParams({
      client_id,
      redirect_uri: redirect,
      resource,
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      state: "original",
    });
    const consent = await fixture.handle(
      new Request(`${issuer}/oauth/authorize?${inquiry}`),
    );
    expect(consent?.status).toBe(200);
    expect(fixture.consentUrl()?.searchParams.get("state")).toBe("original");
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      client_id,
      redirect_uri: redirect,
      resource,
      code: fixture.consentUrl()?.searchParams.get("code") ?? "",
      code_verifier: verifier,
    });
    const response = await fixture.handle(
      post(
        "/oauth/token",
        "application/x-www-form-urlencoded",
        form.toString(),
      ),
    );
    expect(response?.status).toBe(200);
    expect(await response?.json()).toMatchObject({
      expires_in: 600,
      scope: "mcp:read mcp:render",
    });
    fixture.store.pruneExpiredCredentials(fixture.now + dcrClientRetentionMs);
    expect(fixture.store.dcrClient(client_id)).toBeDefined();
    const reused = await fixture.handle(
      post(
        "/oauth/token",
        "application/x-www-form-urlencoded",
        form.toString(),
      ),
    );
    expect(await reused?.json()).toEqual({ error: "invalid_grant" });
  });

  it("reclaims a registration that never reached consent after one day", () => {
    using fixture = createFixture();
    expect(dcrUnusedClientRetentionMs).toBe(86_400_000);
    const registration = {
      clientName: "Review Client",
      redirectUris: [redirect],
    };
    const issued = fixture.store.registerDcrClient(
      registration,
      1,
      fixture.now,
    );
    expect(issued).toBeDefined();
    expect(
      fixture.store.registerDcrClient(
        registration,
        1,
        fixture.now + dcrUnusedClientRetentionMs - 1,
      ),
    ).toBeUndefined();
    expect(
      fixture.store.pruneExpiredCredentials(
        fixture.now + dcrUnusedClientRetentionMs - 1,
      ),
    ).toMatchObject({ dcrRegistrationsReclaimed: 0, dcrRegistrationsUsed: 1 });
    const replacement = fixture.store.registerDcrClient(
      registration,
      1,
      fixture.now + dcrUnusedClientRetentionMs,
    );
    expect(replacement?.id).toBeDefined();
    expect(replacement?.id).not.toBe(issued?.id);
    expect(fixture.store.dcrClient(issued?.id ?? "")).toBeUndefined();
  });

  it("keeps a registration that reached consent for the seven-day period", () => {
    using fixture = createFixture();
    expect(dcrClientRetentionMs).toBe(7 * 86_400_000);
    const registration = {
      clientName: "Review Client",
      redirectUris: [redirect],
    };
    const { store, tokens } = fixture;
    const client = store.registerDcrClient(registration, 1, fixture.now);
    if (!client) throw new Error("Missing test registration");
    const lifetimeMs = 1000;
    tokens.beginConsent(
      validateOAuthAuthorizationRequest(
        authorizationQuery(client.id),
        client,
        resource,
      ),
      { lifetimeMs, capacity: 1 },
    );
    store.pruneExpiredCredentials(fixture.now + dcrClientRetentionMs - 1);
    expect(store.dcrClient(client.id)).toEqual(client);
    expect(
      store.registerDcrClient(
        registration,
        1,
        fixture.now + dcrClientRetentionMs - 1,
      ),
    ).toBeUndefined();
    expect(
      store.registerDcrClient(
        registration,
        1,
        fixture.now + dcrClientRetentionMs,
      )?.id,
    ).not.toBe(client.id);
    expect(store.dcrClient(client.id)).toBeUndefined();
  });

  it("keeps registrations stored by an earlier release on the seven-day period", async () => {
    const dir = await mkdtemp(join(tmpdir(), "public-mcp-dcr-earlier-"));
    const path = join(dir, "gateway.sqlite");
    const store = new SqliteConnectionStore(path);
    const writer = new DatabaseSync(path);
    try {
      const now = 1_800_000_000_000;
      const registration = {
        clientName: "Review Client",
        redirectUris: [redirect],
      };
      const earlier = store.registerDcrClient(registration, 2, now);
      if (!earlier) throw new Error("Missing test registration");
      // Earlier releases stored 0 for a registration without an ended grant.
      writer
        .prepare(
          "UPDATE oauth_dcr_clients SET last_authorization_end = 0 WHERE id = ?",
        )
        .run(earlier.id);
      store.pruneExpiredCredentials(now + dcrClientRetentionMs - 1);
      expect(store.dcrClient(earlier.id)).toEqual(earlier);
      store.pruneExpiredCredentials(now + dcrClientRetentionMs);
      expect(store.dcrClient(earlier.id)).toBeUndefined();
    } finally {
      writer.close();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(["expiry", "revocation"] as const)(
    "retains a used registration while referenced and for seven days after %s",
    async (ending) => {
      using fixture = createFixture();
      const { store, clock } = fixture;
      const registration = {
        clientName: "Review Client",
        redirectUris: [redirect],
      };
      const client = store.registerDcrClient(registration, 1, clock());
      if (!client) throw new Error("Missing test registration");
      const request = authorizationQuery(client.id);
      const authorize = async () => {
        const response = await fixture.handle(
          new Request(`${issuer}/oauth/authorize?${request}`),
        );
        expect(response?.status).toBe(200);
        return fixture.approval();
      };
      const earlier = await authorize();
      const lastApprovalTime = fixture.now + 1000;
      fixture.setTime(lastApprovalTime);
      const { code, authorizationId } = await authorize();
      const exchange = await fixture.handle(
        post(
          "/oauth/token",
          "application/x-www-form-urlencoded",
          new URLSearchParams({
            grant_type: "authorization_code",
            client_id: client.id,
            redirect_uri: redirect,
            resource,
            code,
            code_verifier: verifier,
          }).toString(),
        ),
      );
      expect(exchange?.status).toBe(200);
      const { refresh_token } = (await exchange?.json()) as {
        refresh_token: string;
      };

      fixture.setTime(fixture.now + dcrClientRetentionMs);
      expect(store.revokeAuthorization(earlier.authorizationId, clock())).toBe(
        true,
      );
      store.pruneExpiredCredentials(clock());
      expect(store.registerDcrClient(registration, 1, clock())).toBeUndefined();
      expect(store.dcrClient(client.id)).toEqual(client);
      const refresh = (token: string) =>
        fixture.handle(
          post(
            "/oauth/token",
            "application/x-www-form-urlencoded",
            new URLSearchParams({
              grant_type: "refresh_token",
              client_id: client.id,
              resource,
              refresh_token: token,
            }).toString(),
          ),
        );
      const refreshed = await refresh(refresh_token);
      expect(refreshed?.status).toBe(200);
      const rotated = (await refreshed?.json()) as { refresh_token: string };
      expect(rotated.refresh_token).not.toBe(refresh_token);

      const end =
        ending === "expiry"
          ? lastApprovalTime + authorizationLifetimeMs
          : clock() + 1000;
      fixture.setTime(end);
      if (ending === "revocation")
        expect(store.revokeAuthorization(authorizationId, end)).toBe(true);
      expect(await (await refresh(rotated.refresh_token))?.json()).toEqual({
        error: "invalid_grant",
      });

      store.pruneExpiredCredentials(end + dcrClientRetentionMs - 1);
      expect(store.dcrClient(client.id)).toEqual(client);
      expect(
        store.registerDcrClient(
          registration,
          1,
          end + dcrClientRetentionMs - 1,
        ),
      ).toBeUndefined();
      store.pruneExpiredCredentials(end + dcrClientRetentionMs);
      expect(store.dcrClient(client.id)).toBeUndefined();
      const replacement = store.registerDcrClient(
        registration,
        1,
        end + dcrClientRetentionMs,
      );
      expect(replacement?.id).toMatch(/^gateway_client_/);
      expect(replacement?.id).not.toBe(client.id);
    },
  );

  it("protects an old registration until its pending consent expires", () => {
    using fixture = createFixture();
    const { store, tokens } = fixture;
    const registration = {
      clientName: "Review Client",
      redirectUris: [redirect],
    };
    const client = store.registerDcrClient(registration, 1, fixture.now);
    if (!client) throw new Error("Missing test registration");
    fixture.setTime(fixture.now + dcrClientRetentionMs - 1);
    const authorization = validateOAuthAuthorizationRequest(
      authorizationQuery(client.id),
      client,
      resource,
    );
    const lifetimeMs = 1000;
    tokens.beginConsent(authorization, { lifetimeMs, capacity: 1 });
    const expiresAt = fixture.clock() + lifetimeMs;
    store.pruneExpiredCredentials(expiresAt - 1);
    expect(store.dcrClient(client.id)).toEqual(client);
    expect(
      store.registerDcrClient(registration, 1, expiresAt - 1),
    ).toBeUndefined();
    expect(store.pruneExpiredCredentials(expiresAt)).toEqual({
      expiredRecordsRemoved: 1,
      expiredConnectionsRemoved: 0,
      dcrRegistrationsReclaimed: 1,
      dcrRegistrationsUsed: 0,
    });
    expect(store.dcrClient(client.id)).toBeUndefined();
    expect(store.registerDcrClient(registration, 1, expiresAt)).toBeDefined();
  });

  it("completes simultaneous registration and cleanup from independent SQLite connections under contention", async () => {
    const dir = await mkdtemp(join(tmpdir(), "public-mcp-dcr-race-"));
    const path = join(dir, "gateway.sqlite");
    const store = new SqliteConnectionStore(path);
    const writer = new DatabaseSync(path);
    const workers: Worker[] = [];
    const gate = new Int32Array(
      new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT),
    );
    try {
      const now = 1_800_000_000_000;
      const registration = {
        clientName: "Review Client",
        redirectUris: [redirect],
      };
      const old = store.registerDcrClient(registration, 1, now);
      if (!old) throw new Error("Missing test registration");
      const module = new URL(
        "../apps/public-mcp-gateway/src/sqlite-connections.ts",
        import.meta.url,
      );
      const source = `
        import { parentPort, workerData } from "node:worker_threads";
        import { SqliteConnectionStore } from ${JSON.stringify(module.href)};
        const { path, operation, time, registration, gate } = workerData;
        const store = new SqliteConnectionStore(path);
        parentPort.postMessage("ready");
        Atomics.wait(gate, 0, 0);
        try {
          if (operation === "cleanup") {
            store.pruneExpiredCredentials(time);
            parentPort.postMessage("cleaned");
          } else {
            parentPort.postMessage(store.registerDcrClient(registration, 1, time)?.id);
          }
        } catch (error) {
          parentPort.postMessage(error?.errcode === 5 ? "SQLITE_BUSY" : String(error));
        } finally {
          store.close();
        }
      `;
      for (const operation of ["register", "cleanup"]) {
        const worker = new Worker(
          new URL(`data:text/javascript,${encodeURIComponent(source)}`),
          {
            execArgv: ["--import", "tsx"],
            workerData: {
              path,
              operation,
              time: now + dcrClientRetentionMs,
              registration,
              gate,
            },
          },
        );
        workers.push(worker);
        expect(await once(worker, "message")).toEqual(["ready"]);
      }
      const results = workers.map((worker) => once(worker, "message"));
      writer.exec("BEGIN IMMEDIATE");
      try {
        Atomics.store(gate, 0, 1);
        Atomics.notify(gate, 0);
        // Force a short overlap with an existing writer, then let both operations finish.
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
      } finally {
        writer.exec("ROLLBACK");
      }
      const [[registered], [cleaned]] = (await Promise.all(results)) as [
        [unknown],
        [unknown],
      ];
      expect(registered).toMatch(/^gateway_client_/);
      expect(cleaned).toBe("cleaned");
      expect(store.dcrClient(old.id)).toBeUndefined();
      expect(
        store.registerDcrClient(registration, 1, now + dcrClientRetentionMs),
      ).toBeUndefined();
    } finally {
      await Promise.all(workers.map((worker) => worker.terminate()));
      writer.close();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects unauthorised callbacks, duplicate grants and cross-origin consent", async () => {
    using fixture = createFixture();
    const invalid = await fixture.handle(
      post(
        "/oauth/register",
        "application/json",
        JSON.stringify({ redirect_uris: ["https://wrong.example.com/"] }),
      ),
    );
    expect(await invalid?.json()).toEqual({ error: "invalid_client_metadata" });
    const duplicate = await fixture.handle(
      post(
        "/oauth/token",
        "application/x-www-form-urlencoded",
        "grant_type=authorization_code&grant_type=refresh_token",
      ),
    );
    expect(await duplicate?.json()).toEqual({ error: "invalid_request" });
    const noOrigin = await fixture.handle(
      post(
        "/oauth/authorize",
        "application/x-www-form-urlencoded",
        "decision=approve",
      ),
    );
    expect(noOrigin?.status).toBe(403);
  });

  it("limits registrations while keeping an existing client available", async () => {
    using fixture = createFixture();
    const register = () =>
      fixture.handle(
        post(
          "/oauth/register",
          "application/json",
          JSON.stringify({ redirect_uris: [redirect] }),
        ),
      );
    const first = await register();
    const { client_id } = (await first?.json()) as { client_id: string };
    expect((await register())?.status).toBe(503);
    expect(fixture.store.dcrClient(client_id)?.redirectUris).toEqual([
      redirect,
    ]);
  });
});

function post(path: string, type: string, body: string): Request {
  return new Request(`${issuer}${path}`, {
    method: "POST",
    headers: { "Content-Type": type },
    body,
  });
}

function authorizationQuery(clientId: string, redirectUri = redirect) {
  return new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    resource,
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
}

function createFixture() {
  const store = new SqliteConnectionStore(":memory:");
  const now = 1_800_000_000_000;
  let time = now;
  const clock = () => time;
  const tokens = new GatewayOAuthTokens(
    issuer,
    store.oauth,
    Buffer.alloc(32, 9),
    300_000,
    clock,
  );
  store.putVerifiedInstance({ id: "instance", publicKey: "instance-key" });
  const profile = store.profileFor("instance", "local-user");
  const transport = store.addTransport("instance", {
    kind: "agent",
    publicKey: "agent-key",
  });
  let callback: URL | undefined;
  let approvedId: string | undefined;
  let approvalCount = 0;
  const handle = createGatewayOAuthHandler({
    tokens,
    clients: store,
    dcrRedirectUris: new Set([redirect]),
    dcrCapacity: 1,
    cimdClients: new Map([
      [
        clientDocument,
        {
          redirectUris: new Set([redirect]),
          jwksUri: "https://client.example.com/oauth/jwks.json",
        },
      ],
    ]),
    clientMode: "restricted",
    maxBodyBytes: 4096,
    assertionLifetimeSeconds: 120,
    allowRegistration: () => true,
    claimAssertion: (hash, expiresAt, time) =>
      store.claimClientAssertion(hash, expiresAt, time),
    // The transport's local approval is represented by a test-only callback.
    showConsent: (_request, authorization) => {
      const consent = tokens.beginConsent(authorization, {
        lifetimeMs: 1000,
        capacity: 1,
      });
      const approved = store.createAuthorization(
        {
          profileId: profile.id,
          transportId: transport.id,
          localGrantId: `confirmed-local-grant-${++approvalCount}`,
          scopes: authorization.scopes,
          expiresAt: clock() + authorizationLifetimeMs,
        },
        clock(),
      );
      approvedId = approved.id;
      callback = tokens.completeConsent(
        consent,
        authorization,
        approved.id,
        approved.scopes,
      );
      return Promise.resolve(new Response("confirmed"));
    },
    submitConsent: () => Promise.resolve(new Response(null, { status: 200 })),
  });
  return {
    store,
    now,
    clock,
    tokens,
    setTime: (next: number) => {
      time = next;
    },
    handle,
    consentUrl: () => callback,
    approval: () => {
      const code = callback?.searchParams.get("code");
      if (!code || !approvedId) throw new Error("Missing OAuth approval");
      return { code, authorizationId: approvedId };
    },
    [Symbol.dispose]: () => store.close(),
  };
}
