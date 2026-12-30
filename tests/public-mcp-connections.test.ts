import { createDecipheriv } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserConsent } from "../apps/public-mcp-gateway/src/browser-consent.js";
import {
  canSwitchScopes,
  type NewAuthorization,
} from "../apps/public-mcp-gateway/src/connections.js";
import { GatewayAgentPairing } from "../apps/public-mcp-gateway/src/agent-pairing.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import { createHttpsDispatch } from "../apps/public-mcp-gateway/src/https-dispatch.js";
import type { HttpsJsonClient } from "../apps/public-mcp-gateway/src/https-json.js";
import {
  dcrClientRetentionMs,
  expiredConnectionRetentionMs,
} from "../apps/public-mcp-gateway/src/oauth-clients.js";
import { GatewayOAuthTokens } from "../apps/public-mcp-gateway/src/oauth-tokens.js";
import { RelayReferences } from "../apps/public-mcp-gateway/src/relay-references.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import {
  agentRevocationSchema,
  connectionApplicationId,
  connectionRetentionSchema,
  connectionSchema,
  connectionSchemaVersion,
  httpsContactSchema,
  httpsMaintenanceSchema,
} from "../apps/public-mcp-gateway/src/sqlite-schema.js";
import { publicGatewaySession } from "./helpers/public-mcp.js";

const stores = new Set<SqliteConnectionStore>();
const directories: string[] = [];
afterEach(async () => {
  for (const store of stores) store.close();
  stores.clear();
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function open(path = ":memory:"): SqliteConnectionStore {
  const store = new SqliteConnectionStore(path);
  stores.add(store);
  return store;
}

function fixture(store = open()) {
  store.putVerifiedInstance({ id: "instance-a", publicKey: "instance-a-key" });
  const https = store.addTransport("instance-a", {
    kind: "https",
    mcpUrl: "https://a.example.com/mcp",
  });
  const agent = store.addTransport("instance-a", {
    kind: "agent",
    publicKey: "agent-a-key",
  });
  const profile = store.profileFor("instance-a", "local-user");
  const input: NewAuthorization = {
    profileId: profile.id,
    transportId: https.id,
    localGrantId: "grant-https",
    expiresAt: 100,
    scopes: ["mcp:read"],
  };
  return { store, https, agent, profile, input };
}

it("keeps one reference per item for a client on the same Renderer profile", () => {
  const key = Buffer.alloc(32, 7);
  const references = new RelayReferences(key);
  const connection = {
    id: "authorization-a",
    clientId: "client-a",
    instanceId: "instance-a",
    profileId: "profile-a",
  } as Parameters<RelayReferences["seal"]>[0];
  const others = [
    { ...connection, profileId: "profile-b" },
    { ...connection, instanceId: "instance-b" },
  ];
  const id = "job_" + "a".repeat(32);
  const reference = references.seal(connection, "object", id);
  expect(references.seal(connection, "object", id)).toBe(reference);
  expect(references.open(connection, "object", reference)).toBe(id);
  expect(reference).not.toContain("a".repeat(32));
  const different = [
    references.seal(connection, "cursor", id),
    references.seal(connection, "object", "job_" + "b".repeat(32)),
    new RelayReferences(Buffer.alloc(32, 8)).seal(connection, "object", id),
    ...others.map((other) => references.seal(other, "object", id)),
  ];
  // The first 16 characters after the prefix hold the nonce.
  const nonce = (value: string) => value.replace("lrref_", "").slice(0, 16);
  expect(new Set([reference, ...different].map(nonce)).size).toBe(6);
  for (const other of others)
    expect(() => references.open(other, "object", reference)).toThrow();
  expect(() => references.open(connection, "cursor", reference)).toThrow();

  const otherClient = { ...connection, clientId: "client-b" };
  expect(nonce(references.seal(otherClient, "object", id))).not.toBe(
    nonce(reference),
  );
  expect(() => references.open(otherClient, "object", reference)).toThrow(
    "invalid_reference",
  );

  // Fixed v1 output for this key, instance, profile, kind and job.
  const legacy =
    "lrref_Si0PLdosuTPUW3pLlmmaTkFsdqtFS_QaoFmgJjMliUFBMgS4EzM6yhXG7Yen1i4oN6a3s5gbHiGugi9CgOHW1A";
  expect(references.open(connection, "object", legacy)).toBe(id);
  expect(references.open(otherClient, "object", legacy)).toBe(id);
  for (const other of others)
    expect(() => references.open(other, "object", legacy)).toThrow(
      "invalid_reference",
    );
  expect(() => references.open(connection, "cursor", legacy)).toThrow(
    "invalid_reference",
  );

  // Check the old reader independently of the gateway's dual reader.
  function openLegacy(value: string) {
    const bytes = Buffer.from(value.slice("lrref_".length), "base64url");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      bytes.subarray(0, 12),
    );
    decipher.setAAD(
      Buffer.from(
        JSON.stringify([
          "latex-renderer-reference-v1",
          "instance-a",
          "profile-a",
          "object",
        ]),
      ),
    );
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([
      decipher.update(bytes.subarray(28)),
      decipher.final(),
    ]).toString();
  }
  expect(openLegacy(legacy)).toBe(id);
  expect(() => openLegacy(reference)).toThrow();
});

it("isolates authorizations without a recorded client even from a matching client ID", () => {
  const { store, input } = fixture();
  const first = store.createAuthorization(input, 0, () => "first");
  const second = store.createAuthorization(
    { ...input, localGrantId: "second" },
    0,
    () => "second",
  );
  const stored = store.authorization(first.id);
  if (!stored) throw new Error("Missing authorization");
  expect(stored.clientId).toBeNull();
  const references = new RelayReferences(Buffer.alloc(32, 7));
  const value = references.seal(first, "cursor", "next");
  expect(references.open(stored, "cursor", value)).toBe("next");
  for (const other of [second, { ...first, clientId: first.id }]) {
    expect(references.seal(other, "cursor", "next")).not.toBe(value);
    expect(() => references.open(other, "cursor", value)).toThrow(
      "invalid_reference",
    );
  }
});

describe("public MCP connection storage", () => {
  it("prevents a method switch adding scopes or dropping the base for deletion", () => {
    expect(canSwitchScopes(["mcp:read"], ["mcp:read", "mcp:cancel"])).toBe(
      false,
    );
    expect(canSwitchScopes(["mcp:read", "mcp:delete"], ["mcp:delete"])).toBe(
      false,
    );
    expect(canSwitchScopes(["mcp:read", "mcp:delete"], ["mcp:read"])).toBe(
      true,
    );
    expect(canSwitchScopes(["mcp:delete"], ["mcp:delete"])).toBe(true);
    expect(
      canSwitchScopes(["mcp:read"], ["mcp:read", "mcp:fonts:prepare"]),
    ).toBe(false);
    expect(
      canSwitchScopes(["mcp:read", "mcp:fonts:prepare"], ["mcp:read"]),
    ).toBe(true);
  });
  it("removes an expired approval after seven days and keeps the profile ID", () => {
    const { store, https, profile, input } = fixture();
    expect(expiredConnectionRetentionMs).toBe(7 * 86_400_000);
    store.profileFor("instance-a", "local-user", "Example device");
    let now = 0;
    const tokens = new GatewayOAuthTokens(
      "https://gateway.example.com",
      store.oauth,
      Buffer.alloc(32, 6),
      300_000,
      () => now,
    );
    const { auth: approved } = publicGatewaySession(
      tokens,
      store.createAuthorization(input, now, () => "fixture"),
    );
    const references = new RelayReferences(Buffer.alloc(32, 7));
    const id = "job_" + "a".repeat(32);
    const original = references.seal(approved, "object", id);
    store.pruneExpiredCredentials(
      input.expiresAt + expiredConnectionRetentionMs - 1,
    );
    expect(store.authorization(approved.id)).toBeDefined();
    store.pruneExpiredCredentials(
      input.expiresAt + expiredConnectionRetentionMs,
    );
    expect(store.authorization(approved.id)).toBeUndefined();
    expect(store.transport(https.id)).toBeUndefined();
    expect(store.profileFor("instance-a", "local-user")).toEqual(profile);
    now = input.expiresAt + expiredConnectionRetentionMs;
    const transport = store.addTransport("instance-a", https.endpoint);
    const enrolled = store.profileFor(
      "instance-a",
      "local-user",
      "Reconnected device",
    );
    const reconnected = store.createAuthorization(
      {
        ...input,
        profileId: enrolled.id,
        transportId: transport.id,
        localGrantId: "grant-reconnected",
        expiresAt: now + 60_000,
      },
      now,
      () => "new-credentials",
    );
    const { auth } = publicGatewaySession(tokens, reconnected);
    expect(auth).toMatchObject({
      id: reconnected.id,
      clientId: "test-client",
      profileId: profile.id,
      transportId: transport.id,
    });
    expect(reconnected.id).not.toBe(approved.id);
    expect(references.open(auth, "object", original)).toBe(id);
    expect(references.seal(auth, "object", id)).toBe(original);
  });

  it("revokes downstream access when a disconnect overlaps a token refresh", async () => {
    const { store, input } = fixture();
    const key = Buffer.alloc(32, 6);
    const keys = new HttpsCredentialKeys("test", new Map([["test", key]]));
    const now = 50;
    const authorization = store.createAuthorization(input, 0, (id) =>
      keys.seal(id, {
        clientId: "mcp_client_local",
        accessToken: "expired-access",
        refreshToken: "fixture-refresh",
        scopes: ["mcp:read"],
        expiresAt: now,
      }),
    );
    let finishRefresh: (reply: object) => void = () => {};
    const request = vi
      .fn<HttpsJsonClient>()
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishRefresh = resolve;
        }),
      )
      .mockResolvedValueOnce({ revoked: true });
    const https = createHttpsDispatch({
      store,
      keys,
      request,
      maxResponseBytes: 8192,
      timeoutMs: 1000,
      clock: () => now,
    });
    const origin = "https://gateway.example.com";
    const references = new RelayReferences(key);
    const { handle } = createBrowserConsent({
      tokens: new GatewayOAuthTokens(
        origin,
        store.oauth,
        key,
        300_000,
        () => now,
      ),
      store,
      references,
      revokeHttps: (id, mcpUrl) => https.revoke(id, mcpUrl),
      pairing: new GatewayAgentPairing(store.agentPairing, key, {
        perTransport: 2,
        perInstance: 2,
        total: 5,
      }),
      keys,
      capacity: 5,
      timeoutMs: 1000,
      maxMetadataBytes: 8192,
      agentOnline: () => false,
      deliverAgentRevocations: () => Promise.resolve(),
    });
    const response = handle(
      new Request(`${origin}/oauth/connection`, {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: `relay_manage_${authorization.id}=${references.seal(authorization, "manage-connection", authorization.id)}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          id: authorization.id,
          action: "disconnect",
        }),
      }),
    );
    // Local access ends at once, while the refresh is still in flight.
    await vi.waitFor(() =>
      expect(store.authorization(authorization.id)?.revokedAt).toBe(now),
    );
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[0].url.href).toBe(
      "https://a.example.com/oauth/token",
    );
    finishRefresh({
      token_type: "Bearer",
      access_token: "renewed-access",
      refresh_token: "renewed-refresh",
      scope: "mcp:read",
      expires_in: 600,
    });
    const page = await (await response)?.text();
    expect(page).toContain("Disconnected");
    expect(page).not.toContain("Disconnected at the gateway");
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[0].url.href).toBe(
      "https://a.example.com/mcp/relay/revoke",
    );
    expect(request.mock.calls[1]?.[0].bearer).toBe("renewed-access");
    expect(store.httpsCredentials(authorization.id, now)).toBeUndefined();
  });

  it("manages expired connections only with their own proof during the retention window", async () => {
    const { store, input, https } = fixture();
    const seal = () => "fixture";
    const expired = store.createAuthorization(input, 0, seal);
    const boundary = store.createAuthorization(
      { ...input, localGrantId: "boundary" },
      0,
      seal,
    );
    const foreign = store.profileFor(
      "instance-a",
      "other-user",
      "Other account",
    );
    const live = store.createAuthorization(
      {
        ...input,
        profileId: foreign.id,
        localGrantId: "live",
        expiresAt: input.expiresAt + expiredConnectionRetentionMs + 60_000,
      },
      0,
      seal,
    );
    let now = input.expiresAt;
    const key = Buffer.alloc(32, 6);
    const origin = "https://gateway.example.com";
    const tokens = new GatewayOAuthTokens(
      origin,
      store.oauth,
      key,
      300_000,
      () => now,
    );
    const references = new RelayReferences(key);
    const revokeHttps = vi.fn<() => Promise<void>>();
    const { handle } = createBrowserConsent({
      tokens,
      store,
      references,
      revokeHttps,
      pairing: new GatewayAgentPairing(store.agentPairing, key, {
        perTransport: 2,
        perInstance: 2,
        total: 5,
      }),
      keys: new HttpsCredentialKeys("test", new Map([["test", key]])),
      capacity: 5,
      timeoutMs: 1000,
      maxMetadataBytes: 8192,
      agentOnline: () => false,
      deliverAgentRevocations: () => Promise.resolve(),
    });
    const cookie = (id: string, proof: string) => `relay_manage_${id}=${proof}`;
    const proof = (authorization: typeof live) =>
      references.seal(authorization, "manage-connection", authorization.id);
    const manage = (cookies: string, id?: string) =>
      handle(
        new Request(
          `${origin}/oauth/connection`,
          id
            ? {
                method: "POST",
                headers: {
                  Origin: origin,
                  Cookie: cookies,
                  "Content-Type": "application/x-www-form-urlencoded",
                },
                body: new URLSearchParams({ id, action: "forget" }),
              }
            : { headers: { Cookie: cookies } },
        ),
      );
    const expiredCookie = cookie(expired.id, proof(expired));
    const boundaryCookie = cookie(boundary.id, proof(boundary));
    const liveCookie = cookie(live.id, proof(live));
    const foreignCookie = cookie(expired.id, proof(live));

    for (const cookies of ["", liveCookie, foreignCookie]) {
      expect(await (await manage(cookies))?.text()).not.toContain(expired.id);
      expect((await manage(cookies, expired.id))?.status).toBe(404);
    }
    expect(store.authorization(expired.id)).toEqual(expired);
    expect((await manage(liveCookie, live.id))?.status).toBe(409);

    now += expiredConnectionRetentionMs - 1;
    const list = await (
      await manage([expiredCookie, boundaryCookie, liveCookie].join("; "))
    )?.text();
    expect(list).toContain("Expired");
    expect(list).toContain("Forget connection");
    expect(list).toContain("Other account");
    expect(list).toContain("Authorized");
    expect(list).toContain(expired.id);
    expect(list).toContain(boundary.id);
    const forgotten = await manage(expiredCookie, expired.id);
    expect(forgotten?.status).toBe(200);
    expect(await forgotten?.text()).toContain("Connection forgotten.");
    expect(forgotten?.headers.get("Set-Cookie")).toMatch(/Max-Age=0/);
    expect(store.authorization(expired.id)).toBeUndefined();

    now++;
    expect(await (await manage(boundaryCookie))?.text()).not.toContain(
      boundary.id,
    );
    expect((await manage(boundaryCookie, boundary.id))?.status).toBe(404);
    store.pruneExpiredCredentials(now);
    expect(store.authorization(boundary.id)).toBeUndefined();
    expect(store.authorization(live.id)).toEqual(live);
    expect(store.httpsCredentials(live.id, now)?.envelope).toBe("fixture");
    expect(store.transport(https.id)).toEqual(https);
    expect(revokeHttps).not.toHaveBeenCalled();
  });

  it.each([2, 3, 4, 5])(
    "migrates a populated version %i database and preserves DCR authorization references",
    async (version) => {
      const dir = await mkdtemp(join(tmpdir(), "public-mcp-legacy-database-"));
      directories.push(dir);
      const path = join(dir, "legacy.sqlite");
      const now = Date.now();
      const liveUntil = now + 2 * dcrClientRetentionMs;
      const issuer = "https://gateway.example.com";
      const clientId = "legacy-client";
      const legacy = new DatabaseSync(path);
      try {
        legacy.exec(`
        ${connectionSchema}
        ${agentRevocationSchema}
        PRAGMA application_id=${connectionApplicationId};
        PRAGMA user_version=${version};
        INSERT INTO instances VALUES ('instance-a', 'instance-key');
        INSERT INTO profiles VALUES ('stable-profile', 'instance-a', 'user', 'Legacy name');
        INSERT INTO transports VALUES ('agent', 'instance-a', 'agent', NULL, 'agent-key', NULL);
        INSERT INTO transports VALUES ('https', 'instance-a', 'https', 'https://renderer.example.com/mcp', NULL, NULL);
        INSERT INTO oauth_dcr_clients VALUES ('legacy-client', 'Legacy client', '["https://client.example.com/callback"]');
      `);
        legacy
          .prepare(
            `INSERT INTO authorizations (id, instance_id, profile_id, transport_id, local_grant_id, scopes, expires_at)
        VALUES ('legacy-approval', 'instance-a', 'stable-profile', 'agent', 'local-grant', '["mcp:read"]', ?)`,
          )
          .run(liveUntil);
        legacy
          .prepare(
            "INSERT INTO oauth_families VALUES ('legacy-approval', ?, ?, 0)",
          )
          .run(clientId, `${issuer}/mcp`);
        legacy
          .prepare(
            `INSERT INTO oauth_tokens VALUES ('refresh-hash', 'access-hash', 'legacy-approval', 0, '["mcp:read"]', ?, NULL)`,
          )
          .run(liveUntil);
        if (version >= 3) legacy.exec(connectionRetentionSchema);
        if (version >= 4) {
          legacy.exec(httpsContactSchema);
          if (version === 5) legacy.exec(httpsMaintenanceSchema);
          legacy
            .prepare(
              "UPDATE transports SET last_contact_at = ? WHERE id = 'https'",
            )
            .run(now - 2);
        }
      } finally {
        legacy.close();
      }
      const store = open(path);
      expect(store.authorizationClient("legacy-approval")).toEqual({
        id: clientId,
      });
      expect(store.transport("https")).toMatchObject({
        lastContactAt: version >= 4 ? now - 2 : null,
        httpsMaintenance: false,
      });
      store.recordHttpsContact("https", now, true);
      store.recordHttpsContact("https", now - 1, false);
      store.recordHttpsContact("agent", now, true);
      const reopened = open(path);
      expect(reopened.transport("https")).toMatchObject({
        lastContactAt: now,
        httpsMaintenance: true,
      });
      expect(reopened.transport("agent")).toMatchObject({
        lastContactAt: null,
        httpsMaintenance: false,
      });
      reopened.recordHttpsContact("https", now + 2);
      expect(reopened.transport("https")?.httpsMaintenance).toBe(true);
      reopened.recordHttpsContact("https", now + 1, false);
      expect(reopened.transport("https")).toMatchObject({
        lastContactAt: now + 2,
        httpsMaintenance: false,
      });
      const aged = now + dcrClientRetentionMs + 60_000;
      store.pruneExpiredCredentials(aged);
      expect(store.dcrClient(clientId)?.clientName).toBe("Legacy client");
      expect(
        store.registerDcrClient(
          {
            clientName: "New client",
            redirectUris: ["https://client.example.com/callback"],
          },
          1,
          aged,
        ),
      ).toBeUndefined();
      expect(
        store.oauth.accessAuthorization("access-hash", `${issuer}/mcp`, aged),
      ).toMatchObject({
        id: "legacy-approval",
        clientId,
        profileId: "stable-profile",
        scopes: ["mcp:read"],
      });
      expect(
        store.oauth.refresh({
          oldHash: "refresh-hash",
          clientId,
          resource: `${issuer}/mcp`,
          accessHash: "new-access-hash",
          refreshHash: "new-refresh-hash",
          now: aged,
          retryWindowMs: 1000,
          requestedScopes: null,
        }),
      ).toMatchObject({ scopes: ["mcp:read"] });
      const migrated = new DatabaseSync(path, { readOnly: true });
      try {
        expect(
          migrated.prepare("PRAGMA user_version").get()?.user_version,
        ).toBe(connectionSchemaVersion);
        expect(migrated.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        if (version === 5) {
          expect(connectionSchemaVersion).toBe(5);
          for (const table of ["switch_pairings", "switch_https_revocations"])
            expect(migrated.prepare(`SELECT * FROM ${table}`).all()).toEqual(
              [],
            );
        }
      } finally {
        migrated.close();
      }
      if (version === 5) {
        const grant = store.authorization("legacy-approval");
        if (!grant) throw new Error("Missing migrated connection");
        const staged = {
          id: "pending",
          authorizationId: grant.id,
          mcpUrl: "https://renderer.example.com/mcp",
          generation: 1,
          envelope: "sealed-fixture",
        };
        store.stageHttpsRevocation(staged, aged + 100, aged);
        expect(reopened.dueHttpsRevocations(aged)).toEqual([]);
        expect(
          store.switchTransport(
            grant,
            {
              kind: "https",
              id: staged.id,
              instance: { id: grant.instanceId, publicKey: "instance-key" },
              localProfileId: "user",
              localGrantId: "new-grant",
              scopes: grant.scopes,
              contactedAt: aged,
            },
            aged,
          ),
        ).toBe(true);
        const after = open(path);
        expect(
          after.oauth.accessAuthorization(
            "new-access-hash",
            `${issuer}/mcp`,
            aged,
          ),
        ).toMatchObject({
          id: grant.id,
          localGrantId: "new-grant",
          profileId: grant.profileId,
          scopes: grant.scopes,
        });
        expect(after.pendingAgentRevocations("agent", aged)).toEqual([
          "local-grant",
        ]);
        expect(after.dueHttpsRevocations(aged + 100)).toEqual([]);
      }
    },
  );
  it.each([null, "client-a"])(
    "binds cleanup user IDs in previews and results to the profile and client (%s)",
    (clientId) => {
      const { store, agent, input } = fixture();
      const pending = store.createAuthorization(
        { ...input, transportId: agent.id },
        0,
      );
      const auth = { ...pending, clientId };
      const references = new RelayReferences(Buffer.alloc(32, 6));
      const userId = "user_" + "a".repeat(32);
      const cleanup = { affectedUsers: [userId], entries: [{ userId }] };
      for (const result of [{ cleanup }, { plan: { cleanup } }]) {
        const sealed = references.result(auth, { result });
        expect(JSON.stringify(sealed)).not.toContain(userId);
        expect(references.arguments(auth, sealed)).toEqual({ result });
        expect(() =>
          references.arguments({ ...auth, clientId: "client-b" }, sealed),
        ).toThrow("invalid_reference");
        const reconnect = { ...auth, id: auth.id + "2" };
        if (clientId)
          expect(references.arguments(reconnect, sealed)).toEqual({ result });
        else
          expect(() => references.arguments(reconnect, sealed)).toThrow(
            "invalid_reference",
          );
        expect(() =>
          references.arguments(
            { ...auth, profileId: auth.profileId + "2" },
            sealed,
          ),
        ).toThrow();
      }
    },
  );
  it("distinguishes an older connected agent from an offline agent", async () => {
    const { store, agent, input } = fixture();
    const auth = store.createAuthorization(
      { ...input, transportId: agent.id },
      0,
    );
    const key = Buffer.alloc(32, 6);
    const origin = "https://gateway.example.com";
    const references = new RelayReferences(key);
    const proof = references.seal(auth, "manage-connection", auth.id);
    let online = false;
    let needsUpdate = true;
    const { handle } = createBrowserConsent({
      tokens: new GatewayOAuthTokens(
        origin,
        store.oauth,
        key,
        300_000,
        () => 1,
      ),
      store,
      references,
      pairing: new GatewayAgentPairing(store.agentPairing, key, {
        perTransport: 2,
        perInstance: 2,
        total: 5,
      }),
      keys: new HttpsCredentialKeys("test", new Map([["test", key]])),
      capacity: 5,
      timeoutMs: 1000,
      maxMetadataBytes: 8192,
      agentOnline: () => online,
      agentNeedsUpdate: () => needsUpdate,
      revokeHttps: () => Promise.resolve(),
      deliverAgentRevocations: () => Promise.resolve(),
    });
    const list = async () =>
      (
        await handle(
          new Request(origin + "/oauth/connection", {
            headers: { Cookie: `relay_manage_${auth.id}=${proof}` },
          }),
        )
      )?.text();
    expect(await list()).toContain(
      "Offline</dd><dt>Connection method</dt><dd>Agent",
    );
    online = true;
    expect(await list()).toContain(
      "Update required</dd><dt>Connection method</dt><dd>Agent",
    );
    needsUpdate = false;
    expect(await list()).toContain(
      "Connected</dd><dt>Connection method</dt><dd>Agent",
    );
  });

  it("forgets one approval and retains only its pending revocation while an agent is offline", () => {
    const { store, agent, profile, input } = fixture();
    const first = store.createAuthorization(
      { ...input, transportId: agent.id },
      0,
    );
    const second = store.createAuthorization(
      {
        ...input,
        localGrantId: "second-grant",
        transportId: agent.id,
      },
      0,
    );
    expect(store.disconnect(first.id, 1, false)).toBe(true);
    expect(store.authorization(first.id)?.revokedAt).toBe(1);
    expect(store.disconnect(first.id, 2, true)).toBe(true);
    expect(store.authorization(first.id)).toBeUndefined();
    expect(store.pendingAgentRevocations(agent.id, 2)).toEqual([
      first.localGrantId,
    ]);
    expect(store.authorization(second.id)?.profileId).toBe(profile.id);
    expect(store.profile(profile.id)).toEqual(profile);
    store.acknowledgeAgentRevocation(agent.id, first.localGrantId);
    expect(store.pendingAgentRevocations(agent.id, 2)).toEqual([]);
  });

  it("keeps profile identity stable and isolates clones with identical local user IDs", () => {
    const { store, profile, agent, input } = fixture();
    const approval = store.createAuthorization(
      { ...input, transportId: agent.id },
      0,
    );
    store.putVerifiedInstance({
      id: "instance-b",
      publicKey: "instance-b-key",
    });
    const otherProfile = store.profileFor("instance-b", "local-user");
    expect(otherProfile.id).not.toEqual(profile.id);
    expect(store.profileFor("instance-a", "local-user", "New name")).toEqual({
      ...profile,
      displayName: "New name",
    });
    expect(() =>
      store.createAuthorization(
        { ...input, profileId: otherProfile.id, transportId: agent.id },
        0,
      ),
    ).toThrow();
    expect(() =>
      store.createAuthorization({ ...input, transportId: agent.id }, 0),
    ).toThrow();
    expect(store.authorization(approval.id)?.scopes).toEqual(["mcp:read"]);
  });

  it("separates instance and agent keys and refuses replacement of a registered identity", () => {
    const { store } = fixture();
    expect(() =>
      store.putVerifiedInstance({
        id: "instance-a",
        publicKey: "different-key",
      }),
    ).toThrow();
    expect(() =>
      store.putVerifiedInstance({
        id: "instance-b",
        publicKey: "instance-a-key",
      }),
    ).toThrow();
    expect(() =>
      store.putVerifiedInstance({ id: "instance-b", publicKey: "agent-a-key" }),
    ).toThrow();
    expect(() =>
      store.addTransport("instance-a", {
        kind: "agent",
        publicKey: "instance-a-key",
      }),
    ).toThrow();
    expect(() =>
      store.putVerifiedInstance({
        id: "instance-a",
        publicKey: "instance-a-key",
      }),
    ).not.toThrow();
  });

  it("stores no credential for agent approvals and commits HTTPS credentials with their approval", () => {
    const { store, agent, input } = fixture();
    expect(() => store.createAuthorization(input, 0)).toThrow();
    expect(() =>
      store.createAuthorization(
        { ...input, transportId: agent.id },
        0,
        () => "envelope",
      ),
    ).toThrow();
    expect(() =>
      store.createAuthorization(input, 0, () => {
        throw new Error("seal failed");
      }),
    ).toThrow("seal failed");
    const approved = store.createAuthorization(
      input,
      0,
      (id) => `envelope-for-${id}`,
    );
    const agentApproval = store.createAuthorization(
      { ...input, localGrantId: "grant-agent", transportId: agent.id },
      0,
    );
    expect(store.httpsCredentials(approved.id, 0)).toEqual({
      envelope: `envelope-for-${approved.id}`,
      generation: 1,
    });
    expect(store.httpsCredentials(agentApproval.id, 0)).toBeUndefined();
  });

  it("rejects stale refreshes and persists revocation without altering another approval", async () => {
    const dir = await mkdtemp(join(tmpdir(), "public-mcp-connections-"));
    directories.push(dir);
    const path = join(dir, "gateway.sqlite");
    const { store, input } = fixture(open(path));
    const keys = new HttpsCredentialKeys(
      "key-one",
      new Map([["key-one", Buffer.alloc(32, 5)]]),
    );
    const credentials = {
      clientId: "local-client",
      accessToken: "private-access-token-for-test",
      refreshToken: "private-refresh-token-for-test",
      expiresAt: 90,
      scopes: [...input.scopes],
    };
    const first = store.createAuthorization(input, 0, (id) =>
      keys.seal(id, credentials),
    );
    const second = store.createAuthorization(
      { ...input, localGrantId: "grant-second" },
      0,
      (id) => keys.seal(id, credentials),
    );
    expect(
      store.replaceHttpsCredentials(
        first.id,
        keys.seal(first.id, credentials),
        1,
        1,
      ),
    ).toBe(true);
    expect(
      store.replaceHttpsCredentials(
        first.id,
        keys.seal(first.id, credentials),
        1,
        2,
      ),
    ).toBe(false);
    for (const file of await readdir(dir)) {
      const bytes = await readFile(join(dir, file));
      expect(bytes.includes(credentials.accessToken)).toBe(false);
      expect(bytes.includes(credentials.refreshToken)).toBe(false);
    }
    expect(store.revokeAuthorization(first.id, 3)).toBe(true);
    expect(store.revokeAuthorization(first.id, 4)).toBe(false);
    store.close();
    stores.delete(store);
    const reopened = open(path);
    expect(reopened.authorization(first.id)?.revokedAt).toBe(3);
    expect(reopened.httpsCredentials(first.id, 5)).toBeUndefined();
    expect(reopened.replaceHttpsCredentials(first.id, "envelope", 2, 5)).toBe(
      false,
    );
    expect(reopened.profile(first.profileId)?.id).toBe(first.profileId);
    expect(
      keys.open(
        second.id,
        reopened.httpsCredentials(second.id, 5)?.envelope ?? "",
      ),
    ).toEqual(credentials);
  });

  it("invalidates restored authorizations and keeps profiles for a new approval", () => {
    const { store, agent, profile, input } = fixture();
    const first = store.createAuthorization(input, 0, () => "envelope");
    const second = store.createAuthorization(
      { ...input, localGrantId: "grant-agent", transportId: agent.id },
      0,
    );
    expect(store.invalidateRestoredAuthorizations(20)).toBe(2);
    expect(store.invalidateRestoredAuthorizations(21)).toBe(0);
    expect(store.authorization(first.id)?.revokedAt).toBe(20);
    expect(store.authorization(second.id)?.revokedAt).toBe(20);
    expect(store.httpsCredentials(first.id, 21)).toBeUndefined();
    expect(
      store.profileFor(profile.instanceId, profile.localProfileId).id,
    ).toBe(profile.id);
    const reapproved = store.createAuthorization(
      { ...input, localGrantId: "new-grant" },
      22,
      () => "new-envelope",
    );
    expect(reapproved.id).not.toBe(first.id);
    expect(store.httpsCredentials(reapproved.id, 22)?.envelope).toBe(
      "new-envelope",
    );
  });

  it("rejects credentials for disabled, expired, or reauthentication-required connections", () => {
    const { store, https, input } = fixture();
    const first = store.createAuthorization(input, 0, () => "envelope");
    const second = store.createAuthorization(
      { ...input, localGrantId: "grant-second" },
      0,
      () => "envelope",
    );
    expect(store.httpsCredentials(first.id, 100)).toBeUndefined();
    expect(store.requireReauthentication(first.id)).toBe(true);
    expect(store.httpsCredentials(first.id, 1)).toBeUndefined();
    expect(store.disableTransport(https.id, 2)).toBe(true);
    expect(store.httpsCredentials(second.id, 2)).toBeUndefined();
    expect(store.authorization(second.id)?.revokedAt).toBeNull();
    expect(() =>
      store.createAuthorization(
        { ...input, localGrantId: "new-grant" },
        2,
        () => "envelope",
      ),
    ).toThrow();
  });

  it("rejects a database belonging to another application", async () => {
    const dir = await mkdtemp(join(tmpdir(), "public-mcp-other-database-"));
    directories.push(dir);
    const path = join(dir, "other.sqlite");
    const other = new DatabaseSync(path);
    other.exec("CREATE TABLE other_app (id TEXT)");
    other.close();
    expect(() => open(path)).toThrow("Unsupported public MCP gateway database");
  });
});

describe("HTTPS credential encryption", () => {
  const credentials = {
    clientId: "local-client",
    accessToken: "local-access",
    refreshToken: "local-refresh",
    expiresAt: 20,
    scopes: ["mcp:read" as const],
  };
  const original = new HttpsCredentialKeys(
    "original",
    new Map([["original", Buffer.alloc(32, 1)]]),
  );
  const rotated = new HttpsCredentialKeys(
    "current",
    new Map([
      ["original", Buffer.alloc(32, 1)],
      ["current", Buffer.alloc(32, 2)],
    ]),
  );

  it("authenticates the authorization binding and permits explicit key rotation", () => {
    const sealed = original.seal("approval-a", credentials);
    expect(original.seal("approval-a", credentials)).not.toEqual(sealed);
    expect(rotated.open("approval-a", sealed)).toEqual(credentials);
    expect(rotated.seal("approval-a", credentials)).toMatch(/^v1\.current\./);
    expect(() => rotated.open("approval-b", sealed)).toThrow();
    const tampered = sealed.slice(0, -1) + (sealed.endsWith("A") ? "B" : "A");
    expect(() => rotated.open("approval-a", tampered)).toThrow();
  });
});
