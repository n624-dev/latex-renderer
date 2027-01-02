import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { maxTokenPairsPerFamily } from "../apps/public-mcp-gateway/src/sqlite-oauth-tokens.js";
import {
  accessTokenLifetimeMs,
  authorizationLifetimeMs,
  GatewayOAuthTokens,
  RefreshRateLimit,
  validateOAuthAuthorizationRequest,
} from "../apps/public-mcp-gateway/src/oauth-tokens.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";

const issuer = "https://gateway.example.com";
const resource = `${issuer}/mcp`;
const redirectUri = "https://client.example.com/oauth/callback";
const client = { id: "test-client", redirectUris: [redirectUri] };
const verifier = "a".repeat(43);
const request = new URLSearchParams({
  client_id: client.id,
  redirect_uri: redirectUri,
  resource,
  response_type: "code",
  code_challenge_method: "S256",
  code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  state: "example-state",
});
const key = Buffer.alloc(32, 7);
const start = 1_800_000_000_000;

function setup(store: SqliteConnectionStore, clock: () => number) {
  store.putVerifiedInstance({ id: "instance", publicKey: "instance-key" });
  const profile = store.profileFor("instance", "local-user");
  const transport = store.addTransport("instance", {
    kind: "agent",
    publicKey: "agent-key",
  });
  const auth = store.createAuthorization(
    {
      profileId: profile.id,
      transportId: transport.id,
      localGrantId: "local-grant",
      scopes: ["mcp:read", "mcp:render"],
      expiresAt: clock() + authorizationLifetimeMs,
    },
    clock(),
  );
  const tokens = new GatewayOAuthTokens(
    issuer,
    store.oauth,
    key,
    300_000,
    clock,
  );
  const authorization = validateOAuthAuthorizationRequest(
    request,
    client,
    resource,
  );
  const consent = tokens.beginConsent(authorization, {
    lifetimeMs: 300_000,
    capacity: 10,
  });
  const callback = tokens.completeConsent(
    consent,
    authorization,
    auth.id,
    auth.scopes,
  );
  const form = new URLSearchParams({
    code: callback.searchParams.get("code") ?? "",
    code_verifier: verifier,
    resource,
    redirect_uri: redirectUri,
  });
  return { auth, tokens, callback, form };
}

function refreshForm(token: string, scope?: string) {
  return new URLSearchParams({
    refresh_token: token,
    resource,
    ...(scope === undefined ? {} : { scope }),
  });
}

describe("public OAuth grants and token rotation", () => {
  it("requires a separate verified font choice even when explicitly requested", () => {
    using store = disposableStore();
    const { tokens, auth, form } = setup(store.value, () => start);
    const params = new URLSearchParams(request);
    params.set("scope", "mcp:fonts:prepare");
    const requested = validateOAuthAuthorizationRequest(
      params,
      client,
      resource,
    );
    const session = tokens.beginConsent(requested, {
      lifetimeMs: 500,
      capacity: 5,
    });
    expect(() =>
      tokens.completeConsent(session, requested, auth.id, requested.scopes),
    ).toThrow("exceeds");
    const first = tokens.exchangeCode(client.id, form);
    expect(() =>
      tokens.refresh(
        client.id,
        refreshForm(first.refresh_token, "mcp:fonts:prepare"),
      ),
    ).toThrow();
    const rotated = tokens.refresh(client.id, refreshForm(first.refresh_token));
    expect(tokens.authenticate(rotated.access_token)?.scopes).toEqual([
      "mcp:read",
      "mcp:render",
    ]);
  });

  it("binds the request and final consent to the starting browser", () => {
    using store = disposableStore();
    let now = start;
    const tokens = new GatewayOAuthTokens(
      issuer,
      store.value.oauth,
      key,
      300_000,
      () => now,
    );
    const authorization = validateOAuthAuthorizationRequest(
      request,
      client,
      resource,
    );
    const limits = { lifetimeMs: 500, capacity: 1 };
    const consent = tokens.beginConsent(authorization, limits);
    expect(() => tokens.beginConsent(authorization, limits)).toThrow();
    expect(() =>
      tokens.denyConsent(
        { ...consent, browserSecret: "different" },
        authorization,
      ),
    ).toThrow();
    expect(() =>
      tokens.denyConsent(consent, { ...authorization, state: "changed" }),
    ).toThrow();
    const denial = tokens.denyConsent(consent, authorization);
    expect(denial.searchParams.get("error")).toBe("access_denied");
    expect(denial.searchParams.get("iss")).toBe(issuer);
    expect(denial.searchParams.get("state")).toBe(authorization.state);
    expect(() => tokens.denyConsent(consent, authorization)).toThrow();
    const expiring = tokens.beginConsent(authorization, limits);
    now += limits.lifetimeMs;
    expect(() => tokens.denyConsent(expiring, authorization)).toThrow();
    expect(() => tokens.beginConsent(authorization, limits)).not.toThrow();
  });

  it("cannot widen single-method consent to both methods", () => {
    using store = disposableStore();
    const tokens = new GatewayOAuthTokens(
      issuer,
      store.value.oauth,
      key,
      300_000,
      () => start,
    );
    const authorization = validateOAuthAuthorizationRequest(
      request,
      client,
      resource,
    );
    for (const cimdAuth of ["none", "private_key_jwt"] as const) {
      const original = { ...authorization, cimdAuth };
      const session = tokens.beginConsent(original, {
        lifetimeMs: 500,
        capacity: 1,
      });
      expect(() =>
        tokens.denyConsent(session, { ...original, cimdAuth: "either" }),
      ).toThrow();
      expect(
        tokens.denyConsent(session, original).searchParams.get("error"),
      ).toBe("access_denied");
    }
  });

  it("preserves state and the issuer, and binds one authorization code to client, callback, PKCE and resource", () => {
    using store = disposableStore();
    const { tokens, callback, form } = setup(store.value, () => start);
    expect(callback.origin + callback.pathname).toBe(redirectUri);
    expect(callback.searchParams.get("state")).toBe("example-state");
    expect(callback.searchParams.get("iss")).toBe(issuer);
    expect(() => tokens.exchangeCode("other-client", form)).toThrow();
    for (const [field, wrong] of [
      ["redirect_uri", `${redirectUri}/`],
      ["resource", `${resource}/`],
      ["code_verifier", "b".repeat(43)],
    ] as const) {
      const invalid = new URLSearchParams(form);
      invalid.set(field, wrong);
      expect(() => tokens.exchangeCode(client.id, invalid)).toThrow();
    }
    const response = tokens.exchangeCode(client.id, form);
    expect(response).toMatchObject({
      scope: "mcp:read mcp:render",
      expires_in: 600,
    });
    expect(() => tokens.exchangeCode(client.id, form)).toThrow();
  });

  it("keeps the original callback query when returning a denial", () => {
    using store = disposableStore();
    const tokens = new GatewayOAuthTokens(
      issuer,
      store.value.oauth,
      key,
      300_000,
      () => start,
    );
    const authorization = validateOAuthAuthorizationRequest(
      request,
      client,
      resource,
    );
    authorization.redirectUri += "?a=%20~&a=%2f";
    const consent = tokens.beginConsent(authorization, {
      lifetimeMs: 500,
      capacity: 1,
    });
    expect(tokens.denyConsent(consent, authorization).href).toContain(
      "?a=%20~&a=%2f&error=access_denied&",
    );
  });

  it("replaces existing response fields on a legacy denial", () => {
    using store = disposableStore();
    const { tokens } = setup(store.value, () => start);
    const authorization = validateOAuthAuthorizationRequest(
      request,
      client,
      resource,
    );
    authorization.redirectUri += "?error=old&%73tate=old&state=again&iss=old";
    const consent = tokens.beginConsent(authorization, {
      lifetimeMs: 500,
      capacity: 1,
    });
    const { searchParams } = tokens.denyConsent(consent, authorization);
    expect(searchParams.getAll("error")).toEqual(["access_denied"]);
    expect(searchParams.getAll("state")).toEqual([authorization.state]);
    expect(searchParams.getAll("iss")).toEqual([issuer]);
  });

  it("bounds a long rotation history and still detects reuse of retained tokens", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gateway-history-"));
    const path = join(dir, "gateway.sqlite");
    try {
      let now = start;
      using store = disposableStore(path);
      const { tokens, form, auth } = setup(store.value, () => now);
      const first = tokens.exchangeCode(client.id, form);
      const db = new DatabaseSync(path);
      try {
        // Populate the intervening sequences as an earlier release would.
        db.prepare(
          "UPDATE oauth_tokens SET sequence = ? WHERE authorization_id = ?",
        ).run(maxTokenPairsPerFamily, auth.id);
        db.prepare(
          "UPDATE oauth_families SET current_sequence = ? WHERE authorization_id = ?",
        ).run(maxTokenPairsPerFamily, auth.id);
        db.prepare(
          `
          WITH RECURSIVE history(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM history WHERE n+1 < ?)
          INSERT INTO oauth_tokens (refresh_hash, access_hash, authorization_id, sequence, scopes, access_expires_at, consumed_at)
          SELECT 'old-'||n, 'access-'||n, ?, n, '["mcp:read"]', ?, ? FROM history
        `,
        ).run(maxTokenPairsPerFamily, auth.id, start, start);
        const rotate = () =>
          tokens.refresh(client.id, refreshForm(first.refresh_token));
        now += 86_400_000 - 1;
        expect(rotate).toThrow(RefreshRateLimit);
        now++;
        // Even an earlier release's longer access deadline is respected.
        db.prepare(
          "UPDATE oauth_tokens SET access_expires_at = ? WHERE sequence = 0",
        ).run(now + 1000);
        expect(rotate).toThrow(RefreshRateLimit);
        now += 1000;
        const next = rotate();
        expect(
          tokens.refresh(client.id, refreshForm(first.refresh_token)),
        ).toEqual(next);
        const current = tokens.refresh(
          client.id,
          refreshForm(next.refresh_token),
        );
        expect(
          db
            .prepare(
              "SELECT count(*) AS total, min(sequence) AS oldest FROM oauth_tokens",
            )
            .get(),
        ).toMatchObject({
          total: maxTokenPairsPerFamily,
          oldest: 3,
        });
        now += 31_000;
        expect(() =>
          tokens.refresh(client.id, refreshForm(first.refresh_token)),
        ).toThrow();
        expect(tokens.authenticate(current.access_token)).toBeUndefined();
      } finally {
        db.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps both refresh replies and scopes consistent across a restart, then revokes on old token reuse", async () => {
    const dir = await mkdtemp(join(tmpdir(), "public-mcp-oauth-"));
    const path = join(dir, "gateway.sqlite");
    try {
      let now = start;
      const timer = () => now;
      let previous: ReturnType<GatewayOAuthTokens["exchangeCode"]>;
      let first: ReturnType<GatewayOAuthTokens["refresh"]>;
      let authId: string;
      {
        using store = disposableStore(path);
        const { tokens, form, auth } = setup(store.value, timer);
        authId = auth.id;
        previous = tokens.exchangeCode(client.id, form);
        now += accessTokenLifetimeMs;
        expect(tokens.authenticate(previous.access_token)).toBeUndefined();
        expect(() =>
          tokens.refresh(
            client.id,
            refreshForm(previous.refresh_token, "mcp:delete"),
          ),
        ).toThrow();
        first = tokens.refresh(
          client.id,
          refreshForm(previous.refresh_token, "mcp:read"),
        );
        expect(tokens.authenticate(first.access_token)?.scopes).toEqual([
          "mcp:read",
        ]);
        expect(() =>
          tokens.refresh(client.id, refreshForm(previous.refresh_token)),
        ).toThrow();
      }
      using store = disposableStore(path);
      const restarted = new GatewayOAuthTokens(
        issuer,
        store.value.oauth,
        key,
        300_000,
        timer,
      );
      expect(
        restarted.refresh(
          client.id,
          refreshForm(previous.refresh_token, "mcp:read"),
        ),
      ).toEqual(first);
      expect(() =>
        restarted.refresh(
          client.id,
          refreshForm(first.refresh_token, "mcp:render"),
        ),
      ).toThrow();
      const next = restarted.refresh(
        client.id,
        refreshForm(first.refresh_token),
      );
      now += 30_000;
      expect(() =>
        restarted.refresh(
          client.id,
          refreshForm(previous.refresh_token, "mcp:read"),
        ),
      ).toThrow();
      expect(store.value.authorization(authId)?.revokedAt).toBe(now);
      expect(restarted.authenticate(next.access_token)).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps the 30-day family deadline after rotation and rejects tokens after a restore", () => {
    using store = disposableStore();
    let now = start;
    const { tokens, form, auth } = setup(store.value, () => now);
    const issued = tokens.exchangeCode(client.id, form);
    now = auth.expiresAt - 2000;
    const last = tokens.refresh(client.id, refreshForm(issued.refresh_token));
    expect(last.expires_in).toBe(2);
    expect(tokens.authenticate(last.access_token)?.id).toBe(auth.id);
    store.value.invalidateRestoredAuthorizations(now);
    expect(tokens.authenticate(last.access_token)).toBeUndefined();
    expect(() =>
      tokens.refresh(client.id, refreshForm(last.refresh_token)),
    ).toThrow();
  });

  it.each([
    { scope: "mcp" },
    { scope: "" },
    { code_challenge_method: "plain" },
    { redirect_uri: `${redirectUri}/` },
  ])("rejects invalid incoming authorization requests", (change) => {
    const invalid = new URLSearchParams(request);
    for (const [key, value] of Object.entries(change)) invalid.set(key, value);
    expect(() =>
      validateOAuthAuthorizationRequest(invalid, client, resource),
    ).toThrow();
  });
});

function disposableStore(path = ":memory:") {
  const value = new SqliteConnectionStore(path);
  return { value, [Symbol.dispose]: () => value.close() };
}
