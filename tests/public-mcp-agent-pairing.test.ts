import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  GatewayAgentPairing,
  pairingLifetimeMs,
} from "../apps/public-mcp-gateway/src/agent-pairing.js";
import {
  GatewayOAuthTokens,
  type OAuthAuthorizationRequest,
} from "../apps/public-mcp-gateway/src/oauth-tokens.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";

const issuer = "https://gateway.example.com";
const verifier = "x".repeat(43);
const request = {
  clientId: "chat-client",
  redirectUri: "https://client.example.com/callback",
  resource: `${issuer}/mcp`,
  codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
  state: "client-state",
  scopes: ["mcp:read", "mcp:render"] as const,
};

function fixture(
  lifetimeMs?: number,
  authorization: OAuthAuthorizationRequest = request,
) {
  const store = new SqliteConnectionStore(":memory:");
  let now = 1000;
  const clock = () => now;
  const pairing = new GatewayAgentPairing(
    store.agentPairing,
    Buffer.alloc(32, 6),
    { perTransport: 2, perInstance: 3, total: 10 },
    clock,
    lifetimeMs,
  );
  const tokens = new GatewayOAuthTokens(
    issuer,
    store.oauth,
    Buffer.alloc(32, 7),
    60_000,
    clock,
  );
  store.putVerifiedInstance({ id: "one", publicKey: "instance-one" });
  store.putVerifiedInstance({ id: "two", publicKey: "instance-two" });
  function register(instanceId: string, publicKey: string) {
    const transport = store.addTransport(instanceId, {
      kind: "agent",
      publicKey,
    });
    return { instanceId, publicKey, transportId: transport.id };
  }
  const first = register("one", "agent-one");
  const second = register("two", "agent-two");
  const session = tokens.beginConsent(authorization, {
    lifetimeMs: 600_000,
    capacity: 5,
  });
  const code = pairing.start(session, authorization);
  return {
    store,
    pairing,
    tokens,
    first,
    second,
    session,
    code,
    register,
    advance: (delta: number) => {
      now += delta;
    },
    [Symbol.dispose]: () => store.close(),
  };
}

describe("agent pairing", () => {
  it("leaves a deletion-only code available when an older agent cannot offer any permission", () => {
    using f = fixture(undefined, { ...request, scopes: ["mcp:delete"] });
    expect(f.pairing.claim(f.first, "legacy", f.code)).toBeUndefined();
    const profile = f.store.profileFor(f.second.instanceId, "reader");
    f.store.createAuthorization(
      {
        profileId: profile.id,
        transportId: f.second.transportId,
        localGrantId: "existing",
        scopes: ["mcp:read"],
        expiresAt: 100_000,
      },
      1000,
    );
    const claim = f.pairing.claim(f.second, "reader", f.code, true);
    if (!claim) throw new Error("Missing retry claim");
    expect(claim.scopes).toContain("mcp:delete");
    expect(f.pairing.claim(f.first, "legacy", f.code, true)).toBeUndefined();
    expect(
      f.pairing.approve(f.second, {
        id: claim.id,
        nonce: claim.nonce,
        localProfileId: "reader",
        localGrantId: "approved",
        scopes: ["mcp:delete"],
      }),
    ).toBe(true);
  });

  it("allows a cancellation-only request through the 1.10.1 agent", () => {
    using f = fixture(undefined, { ...request, scopes: ["mcp:cancel"] });
    expect(f.pairing.claim(f.first, "local-user", f.code)?.scopes).toEqual([
      "mcp:cancel",
    ]);
    expect(f.pairing.claim(f.second, "other", f.code)).toBeUndefined();
  });

  it.each([false, true])(
    "keeps the 1.10.1 Renderer cancellation choice through token exchange (checked %s)",
    (checked) => {
      const requested = {
        ...request,
        scopes: ["mcp:read", "mcp:cancel", "mcp:delete"] as const,
      };
      using f = fixture(undefined, requested);
      const claim = f.pairing.claim(f.first, "local-user", f.code);
      if (!claim) throw new Error("Missing legacy claim");
      expect(claim.scopes).toEqual(["mcp:read", "mcp:cancel"]);
      const approval = {
        id: claim.id,
        nonce: claim.nonce,
        localProfileId: "local-user",
        localGrantId: "grant",
      };
      expect(
        f.pairing.approve(f.first, { ...approval, scopes: requested.scopes }),
      ).toBe(false);
      // The 1.10.1 Renderer sends cancellation only for a checked allow_cancel.
      const scopes = claim.scopes.filter(
        (scope) => scope !== "mcp:cancel" || checked,
      );
      expect(f.pairing.approve(f.first, { ...approval, scopes })).toBe(true);
      const url = f.tokens.completePairedConsent(f.session, requested, scopes);
      const issued = f.tokens.exchangeCode(
        request.clientId,
        new URLSearchParams({
          code: url.searchParams.get("code") ?? "",
          code_verifier: verifier,
          resource: request.resource,
          redirect_uri: request.redirectUri,
        }),
      );
      expect(issued.scope).toBe(checked ? "mcp:read mcp:cancel" : "mcp:read");
    },
  );

  it("checks earlier base access for the account claiming an optional-only request", () => {
    using f = fixture();
    const profile = f.store.profileFor(f.first.instanceId, "reader");
    f.store.createAuthorization(
      {
        profileId: profile.id,
        transportId: f.first.transportId,
        localGrantId: "existing",
        scopes: ["mcp:read"],
        expiresAt: 100_000,
      },
      1000,
    );
    const optional = { ...request, scopes: ["mcp:cancel"] as const };
    for (const user of ["reader", "other"]) {
      const session = f.tokens.beginConsent(optional, {
        lifetimeMs: 600_000,
        capacity: 5,
      });
      const code = f.pairing.start(session, optional);
      expect(f.pairing.claim(f.first, user, code, true)?.scopes).toEqual(
        user === "reader" ? ["mcp:cancel", "mcp:delete"] : ["mcp:cancel"],
      );
    }
  });
  it.each([false, true])(
    "requires a separately negotiated personal font choice (supported %s)",
    (supported) => {
      const requested = {
        ...request,
        scopes: [...request.scopes, "mcp:fonts:prepare"] as const,
      };
      using f = fixture(undefined, requested);
      const claim = f.pairing.claim(f.first, "user", f.code, true, supported);
      if (!claim) throw new Error("Missing claim");
      expect(claim.scopes.includes("mcp:fonts:prepare")).toBe(supported);
      const approval = {
        id: claim.id,
        nonce: claim.nonce,
        localProfileId: "user",
        localGrantId: "grant",
        scopes: requested.scopes,
      };
      expect(
        f.pairing.approve(f.first, { ...approval, localProfileId: "other" }),
      ).toBe(false);
      expect(f.pairing.approve(f.first, approval)).toBe(supported);
      if (!supported) return;
      expect(() =>
        f.tokens.completePairedConsent(f.session, requested, request.scopes),
      ).toThrow();
      const url = f.tokens.completePairedConsent(
        f.session,
        requested,
        approval.scopes,
      );
      const pair = f.tokens.exchangeCode(
        request.clientId,
        new URLSearchParams({
          code: url.searchParams.get("code") ?? "",
          code_verifier: verifier,
          resource: request.resource,
          redirect_uri: request.redirectUri,
        }),
      );
      expect(f.tokens.authenticate(pair.access_token)?.scopes).toEqual(
        requested.scopes,
      );
      const refresh = (token: string, scope: string) =>
        f.tokens.refresh(
          request.clientId,
          new URLSearchParams({
            refresh_token: token,
            resource: request.resource,
            scope,
          }),
        );
      const reduced = refresh(pair.refresh_token, "mcp:read");
      expect(() =>
        refresh(reduced.refresh_token, "mcp:fonts:prepare"),
      ).toThrow();
    },
  );

  it("binds both extra choices to a negotiated claim and keeps a reduced refresh narrow", () => {
    using f = fixture();
    const claim = f.pairing.claim(f.first, "local-user", f.code, true);
    if (!claim) throw new Error("Missing claim");
    const scopes = [...request.scopes, "mcp:cancel", "mcp:delete"] as const;
    expect(claim.scopes).toEqual(scopes);
    const approval = {
      id: claim.id,
      nonce: claim.nonce,
      localProfileId: "local-user",
      localGrantId: "grant",
      scopes,
    };
    expect(f.pairing.approve(f.first, approval)).toBe(true);
    const url = f.tokens.completePairedConsent(f.session, request, scopes);
    const issued = f.tokens.exchangeCode(
      request.clientId,
      new URLSearchParams({
        code: url.searchParams.get("code") ?? "",
        code_verifier: verifier,
        resource: request.resource,
        redirect_uri: request.redirectUri,
      }),
    );
    expect(issued.scope).toBe(scopes.join(" "));
    const refresh = (token: string, scope: string) =>
      f.tokens.refresh(
        request.clientId,
        new URLSearchParams({
          refresh_token: token,
          resource: request.resource,
          scope,
        }),
      );
    const reduced = refresh(issued.refresh_token, "mcp:read");
    expect(reduced.scope).toBe("mcp:read");
    expect(() => refresh(reduced.refresh_token, scopes.join(" "))).toThrow();
  });
  it("requires one authenticated local approval and confirmation in the original OAuth browser", () => {
    using f = fixture();
    expect(f.code).toMatch(/^\d{8}$/);
    expect(
      f.pairing.claim(
        { ...f.first, publicKey: "invalid" },
        "local-user",
        f.code,
      ),
    ).toBeUndefined();
    const claim = f.pairing.claim(f.first, "local-user", f.code);
    if (!claim) throw new Error("Pairing claim was not available");
    expect(claim).toMatchObject({
      clientId: request.clientId,
      expiresAt: 1000 + pairingLifetimeMs,
      scopes: request.scopes,
    });
    expect(f.pairing.claim(f.second, "local-user", f.code)).toBeUndefined();
    expect(() =>
      f.tokens.completePairedConsent(f.session, request, ["mcp:read"]),
    ).toThrow();
    const approval = {
      id: claim.id,
      nonce: claim.nonce,
      localProfileId: "local-user",
      localGrantId: "local-grant",
      scopes: ["mcp:read"] as const,
    };
    expect(f.pairing.approve(f.second, approval)).toBe(false);
    expect(
      f.pairing.approve(f.first, { ...approval, localProfileId: "other-user" }),
    ).toBe(false);
    expect(
      f.pairing.approve(f.first, { ...approval, scopes: ["mcp:delete"] }),
    ).toBe(false);
    expect(
      f.pairing.approve(f.first, { ...approval, scopes: ["mcp:cancel"] }),
    ).toBe(false);
    expect(
      f.pairing.approve(f.first, { ...approval, nonce: "wrong-nonce" }),
    ).toBe(false);
    expect(f.pairing.approve(f.first, approval)).toBe(true);
    expect(f.pairing.approve(f.first, approval)).toBe(false);
    const otherBrowser = { ...f.session, browserSecret: "wrong-browser" };
    expect(f.pairing.approved(otherBrowser, request)).toBeUndefined();
    expect(f.pairing.approved(f.session, request)).toEqual({
      instanceId: "one",
      localProfileId: "local-user",
      scopes: ["mcp:read"],
    });
    expect(() =>
      f.tokens.completePairedConsent(otherBrowser, request, approval.scopes),
    ).toThrow();
    expect(() =>
      f.tokens.completePairedConsent(
        f.session,
        { ...request, state: "changed" },
        approval.scopes,
      ),
    ).toThrow();
    expect(() =>
      f.tokens.completePairedConsent(f.session, request, request.scopes),
    ).toThrow();
    const redirected = f.tokens.completePairedConsent(
      f.session,
      request,
      approval.scopes,
    );
    expect(() =>
      f.tokens.completePairedConsent(f.session, request, approval.scopes),
    ).toThrow();
    const issued = f.tokens.exchangeCode(
      request.clientId,
      new URLSearchParams({
        code: redirected.searchParams.get("code") ?? "",
        code_verifier: verifier,
        resource: request.resource,
        redirect_uri: request.redirectUri,
      }),
    );
    expect(f.tokens.authenticate(issued.access_token)).toMatchObject({
      transportId: f.first.transportId,
      instanceId: "one",
      localGrantId: approval.localGrantId,
      scopes: ["mcp:read"],
    });
  });

  it("limits code lookups by transport and installation", () => {
    using f = fixture();
    const wrongCode = f.code === "00000000" ? "00000001" : "00000000";
    expect(f.pairing.claim(f.first, "local-user", wrongCode)).toBeUndefined();
    expect(f.pairing.claim(f.first, "local-user", wrongCode)).toBeUndefined();
    expect(f.pairing.claim(f.first, "local-user", f.code)).toBeUndefined();
    const alternate = f.register("one", "agent-alt");
    expect(f.pairing.claim(alternate, "local-user", wrongCode)).toBeUndefined();
    expect(f.pairing.claim(alternate, "local-user", f.code)).toBeUndefined();
    expect(f.pairing.claim(f.second, "local-user", f.code)).toBeDefined();
  });

  it("expires an unused code at the configured deadline", () => {
    using f = fixture(15_000);
    f.advance(15_000);
    expect(f.pairing.claim(f.first, "local-user", f.code)).toBeUndefined();
  });

  it("expires codes and refuses final consent on a disabled transport", () => {
    using f = fixture();
    const claim = f.pairing.claim(f.first, "local-user", f.code);
    if (!claim) throw new Error("Pairing claim was not available");
    expect(
      f.pairing.approve(f.first, {
        id: claim.id,
        nonce: claim.nonce,
        localProfileId: "local-user",
        localGrantId: "local-grant",
        scopes: ["mcp:read"],
      }),
    ).toBe(true);
    f.store.disableTransport(f.first.transportId, 1200);
    expect(() =>
      f.tokens.completePairedConsent(f.session, request, ["mcp:read"]),
    ).toThrow();
    const other = f.tokens.beginConsent(request, {
      lifetimeMs: 600_000,
      capacity: 5,
    });
    const code = f.pairing.start(other, request);
    f.advance(pairingLifetimeMs);
    expect(f.pairing.claim(f.second, "local-user", code)).toBeUndefined();
  });
});
