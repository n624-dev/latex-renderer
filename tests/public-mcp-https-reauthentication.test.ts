import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { displayLocales } from "@latex-renderer/shared/locale";
import {
  rendererRelayIdentityMessage,
  rendererRelayPublicIdentityPath,
  rendererRelayVersion,
} from "../packages/contracts/src/index.js";
import { GatewayAgentPairing } from "../apps/public-mcp-gateway/src/agent-pairing.js";
import { createBrowserConsent } from "../apps/public-mcp-gateway/src/browser-consent.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import type { HttpsJsonClient } from "../apps/public-mcp-gateway/src/https-json.js";
import { GatewayOAuthTokens } from "../apps/public-mcp-gateway/src/oauth-tokens.js";
import { RelayReferences } from "../apps/public-mcp-gateway/src/relay-references.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import { publicGatewayBearer } from "./helpers/public-mcp.js";

const gateway = "https://gateway.example.com";
const renderer = "https://renderer.example.com";
const resource = `${renderer}/mcp`;
const callback = `${gateway}/oauth/renderer/callback`;
const manage = `${gateway}/oauth/connection`;
const key = Buffer.alloc(32, 3);
const scopes = ["mcp:read", "mcp:render"] as const;
const startTime = 1_000_000;

function fixture() {
  let now = startTime;
  const clock = () => now;
  const store = new SqliteConnectionStore(":memory:");
  const keys = new HttpsCredentialKeys("test", new Map([["test", key]]));
  const references = new RelayReferences(key);
  const tokens = new GatewayOAuthTokens(
    gateway,
    store.oauth,
    key,
    300_000,
    clock,
  );
  const initialKeys = generateKeyPairSync("ed25519");
  const localKeys = {
    key: initialKeys,
    account: "local-user",
    scope: scopes.join(" "),
    mcpAccount: null as string | null,
  };
  const instance = {
    id: `instance_${"a".repeat(32)}`,
    publicKey: initialKeys.publicKey.export({ format: "jwk" }).x ?? "",
  };
  store.putVerifiedInstance(instance);
  const transport = store.addTransport(instance.id, {
    kind: "https",
    mcpUrl: resource,
  });
  const profile = store.profileFor(instance.id, "local-user");
  const authorization = store.createAuthorization(
    {
      profileId: profile.id,
      transportId: transport.id,
      localGrantId: "original-grant",
      scopes,
      expiresAt: now + 600_000,
    },
    now,
    (id) =>
      keys.seal(id, {
        clientId: "original-client",
        accessToken: "original-access",
        refreshToken: "original-refresh",
        scopes: [...scopes],
        expiresAt: now,
      }),
  );
  const token = publicGatewayBearer(tokens, authorization);
  store.requireReauthentication(authorization.id, 1);
  const registration = "renderer-new-client";
  let codeChallenge: string | null = null;
  function rendererResponse({
    url, body, bearer,
  }: Parameters<HttpsJsonClient>[0]): unknown {
    expect(url.origin).toBe(renderer);
    switch (url.pathname) {
      case "/.well-known/oauth-protected-resource/mcp":
        return { resource, authorization_servers: [renderer] };
      case "/.well-known/oauth-authorization-server":
        return {
          issuer: renderer,
          authorization_endpoint: `${renderer}/oauth/authorize`,
          registration_endpoint: `${renderer}/oauth/register`,
          token_endpoint: `${renderer}/oauth/token`,
          code_challenge_methods_supported: ["S256"],
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          token_endpoint_auth_methods_supported: ["none"],
          authorization_response_iss_parameter_supported: true,
        };
      case "/oauth/register":
        expect(JSON.parse(body?.text ?? "{}")).toMatchObject({
          redirect_uris: [callback],
        });
        return {
          client_id: registration,
          token_endpoint_auth_method: "none",
          redirect_uris: [callback],
        };
      case "/oauth/token": {
        const form = new URLSearchParams(body?.text);
        expect(Object.fromEntries(form)).toMatchObject({
          grant_type: "authorization_code",
          client_id: registration,
          code: "renderer-code",
          resource,
          redirect_uri: callback,
        });
        expect(
          createHash("sha256")
            .update(form.get("code_verifier") ?? "")
            .digest("base64url"),
        ).toBe(codeChallenge);
        return {
          token_type: "bearer",
          access_token: "new-access",
          refresh_token: "new-refresh",
          scope: localKeys.scope,
          expires_in: 600,
        };
      }
      case rendererRelayPublicIdentityPath: {
        expect(bearer).toBe("new-access");
        const { nonce } = JSON.parse(body?.text ?? "{}") as { nonce: string };
        const identity = {
          instance: {
            ...instance,
            publicKey:
              localKeys.key.publicKey.export({ format: "jwk" }).x ?? "",
          },
          version: rendererRelayVersion,
          grant: "new-grant",
          profile: localKeys.account,
        } as const;
        const message = rendererRelayIdentityMessage(renderer, nonce, identity);
        return {
          ...identity,
          signature: sign(
            null,
            Buffer.from(message),
            localKeys.key.privateKey,
          ).toString("base64url"),
        };
      }
      case "/mcp": {
        expect(bearer).toBe("new-access");
        const rpc = JSON.parse(body?.text ?? "{}") as { id: string };
        expect(rpc).toMatchObject({
          jsonrpc: "2.0",
          method: "tools/call",
          params: { name: "get_profile", arguments: {} },
        });
        return {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            structuredContent: {
              id: localKeys.mcpAccount ?? localKeys.account,
            },
          },
        };
      }
      default:
        throw new Error("Unexpected upstream request");
    }
  }
  const request = vi.fn<HttpsJsonClient>((input) =>
    Promise.resolve(rendererResponse(input)),
  );
  const browser = createBrowserConsent({
    tokens,
    store,
    keys,
    references,
    request,
    capacity: 5,
    timeoutMs: 1000,
    maxMetadataBytes: 8192,
    pairing: new GatewayAgentPairing(
      store.agentPairing,
      key,
      {
        perTransport: 2,
        perInstance: 2,
        total: 5,
      },
      clock,
      120_000,
    ),
    revokeHttps: () => Promise.resolve(),
    agentOnline: () => false,
    deliverAgentRevocations: () => Promise.resolve(),
  });
  const manageCookie = `relay_manage_${authorization.id}=${references.seal(authorization, "manage-connection", authorization.id)}`;
  const post = (
    action: string,
    cookie = manageCookie,
    flow = "",
    origin = gateway,
  ) =>
    browser.handle(
      new Request(manage, {
        method: "POST",
        headers: { Cookie: cookie, Origin: origin },
        body: new URLSearchParams({ id: authorization.id, action, flow }),
      }),
    );
  async function start() {
    const response = await post("reauthenticate");
    expect(response?.status).toBe(303);
    expect(response?.headers.get("Set-Cookie")).toContain("Max-Age=120");
    const location = new URL(response?.headers.get("Location") ?? "");
    expect(location.origin + location.pathname).toBe(
      `${renderer}/oauth/authorize`,
    );
    expect(Object.fromEntries(location.searchParams)).toMatchObject({
      scope: scopes.join(" "),
      resource,
      code_challenge_method: "S256",
    });
    codeChallenge = location.searchParams.get("code_challenge");
    const url = new URL(callback);
    url.search = new URLSearchParams({
      code: "renderer-code",
      state: location.searchParams.get("state") ?? "",
      iss: renderer,
    }).toString();
    const flowCookie = response?.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const flow = /^relay_consent_(.+)=/.exec(flowCookie)?.[1] ?? "";
    const cookie = `${flowCookie}; ${manageCookie}`;
    return { url, cookie, flowCookie, flow };
  }
  return {
    authorization,
    browser,
    clock,
    keys,
    localKeys,
    manageCookie,
    post,
    profile,
    request,
    start,
    store,
    token,
    tokens,
    advance: (ms: number) => {
      now += ms;
    },
    readCallback: (url: URL, cookie: string) =>
      browser.handle(new Request(url, { headers: { Cookie: cookie } })),
    [Symbol.dispose]: () => store.close(),
  };
}

describe("renewing an HTTPS connection", () => {
  it.each(displayLocales)("renders consent and managed status in %s", async (locale) => {
    using f = fixture();
    f.store.recordHttpsContact(f.authorization.transportId, f.clock(), true);
    const headers = {
      Cookie: f.manageCookie,
      "Accept-Language": `xx-YY, ${locale};q=0.8, *;q=0.1`,
    };
    const consent = await f.browser.showConsent(new Request(`${gateway}/oauth/authorize`, { headers }), {
      clientId: "fixture",
      redirectUri: "https://client.example.com/callback",
      resource: `${gateway}/mcp`,
      codeChallenge: "a".repeat(43),
      state: null,
      scopes,
    });
    const index = await f.browser.handle(new Request(manage, { headers }));
    for (const page of [consent, index]) {
      expect(page?.status).toBe(200);
      expect(page?.headers.get("Content-Language")).toBe(locale);
      expect(page?.headers.get("Vary")).toContain("Accept-Language");
      const html = await page?.text();
      expect(html).toContain(`<html lang="${locale}">`);
      if (locale !== "en") {
        expect(html).not.toMatch(/Connect with HTTPS|View connections|Under maintenance|Sign in again/);
      }
    }
  });

  it("shows localized maintenance and recovery alongside the independent sign-in state", async () => {
    using f = fixture();
    const index = () => f.browser.handle(new Request(manage, {
      headers: { Cookie: f.manageCookie, "Accept-Language": "ja-JP" },
    }));
    f.store.recordHttpsContact(f.authorization.transportId, f.clock(), true);
    expect(await (await index())?.text()).toContain("再ログイン · メンテナンス中 · HTTPS");
    f.advance(1000);
    f.store.recordHttpsContact(f.authorization.transportId, f.clock(), false);
    const normal = await (await index())?.text();
    expect(normal).toContain("再ログイン · HTTPS");
    expect(normal).not.toContain("メンテナンス中");
    const invalidCallback = await f.browser.handle(new Request(callback, {
      headers: { "Accept-Language": "fr-CA" },
    }));
    expect(invalidCallback?.status).toBe(400);
    expect(await invalidCallback?.text()).toContain("La demande de connexion a expiré");
  });

  it("requires both browser proofs and preserves the original grant, profile and expiry", async () => {
    using f = fixture();
    const index = await f.browser.handle(
      new Request(manage, { headers: { Cookie: f.manageCookie } }),
    );
    const html = await index?.text();
    expect(html).toContain('value="reauthenticate"');
    expect(html).toContain("Last successful contact unavailable");
    const unverified = await f.browser.handle(new Request(manage));
    expect(await unverified?.text()).not.toContain("Last successful contact");
    expect(f.tokens.authenticate(f.token)).toBeUndefined();
    expect((await f.post("reauthenticate", ""))?.status).toBe(404);
    expect(
      (
        await f.post(
          "reauthenticate",
          f.manageCookie,
          "",
          "https://other.example.com",
        )
      )?.status,
    ).toBe(403);
    expect(f.request).not.toHaveBeenCalled();

    const { url, cookie, flow, flowCookie } = await f.start();
    expect((await f.readCallback(url, f.manageCookie))?.status).toBe(400);
    expect((await f.readCallback(url, flowCookie))?.status).toBe(400);
    expect(f.request).toHaveBeenCalledTimes(3);
    const review = await f.readCallback(url, cookie);
    expect(await review?.text()).toContain("Confirm Renderer sign-in");
    expect((await f.readCallback(url, cookie))?.status).toBe(400);
    expect(
      (await f.post("confirm-reauthentication", f.manageCookie, flow))?.status,
    ).toBe(400);
    expect(f.tokens.authenticate(f.token)).toBeUndefined();
    const contact = new Date(f.clock()).toISOString();
    f.advance(3_000);
    const complete = await f.post("confirm-reauthentication", cookie, flow);
    expect(complete?.headers.get("Location")).toBe(manage);
    const updated = await f.browser.handle(
      new Request(manage, { headers: { Cookie: f.manageCookie } }),
    );
    expect(await updated?.text()).toContain(`Last successful contact <time datetime="${contact}"`);
    expect(
      (await f.post("confirm-reauthentication", cookie, flow))?.status,
    ).toBe(400);
    expect(f.tokens.authenticate(f.token)).toEqual({
      ...f.authorization,
      localGrantId: "new-grant",
    });
    const stored = f.store.httpsCredentials(f.authorization.id, f.clock());
    expect(stored?.generation).toBe(2);
    expect(stored?.envelope).not.toContain("new-refresh");
    expect(
      f.keys.open(f.authorization.id, stored?.envelope ?? ""),
    ).toMatchObject({
      accessToken: "new-access",
      refreshToken: "new-refresh",
      scopes,
    });
    expect(f.store.requireReauthentication(f.authorization.id, 1)).toBe(false);
  });

  it.each([
    "account",
    "key",
    "profile",
    "scope",
    "revoked",
    "expired",
  ] as const)(
    "leaves the original binding intact after %s changes",
    async (changed) => {
      using f = fixture();
      const { url, cookie, flow } = await f.start();
      if (changed === "account") f.localKeys.account = "another-user";
      if (changed === "key") f.localKeys.key = generateKeyPairSync("ed25519");
      if (changed === "profile") f.localKeys.mcpAccount = "another-user";
      if (changed === "scope") f.localKeys.scope = "mcp:read";
      const review = await f.readCallback(url, cookie);
      if (changed === "profile") {
        expect(review?.status).toBe(400);
      } else if (changed === "account" || changed === "scope") {
        expect(review?.status).toBe(409);
      } else {
        expect(review?.status).toBe(200);
        if (changed === "revoked")
          f.store.revokeAuthorization(f.authorization.id, f.clock());
        if (changed === "expired")
          f.advance(f.authorization.expiresAt - f.clock());
        expect(
          (await f.post("confirm-reauthentication", cookie, flow))?.status,
        ).toBe(changed === "expired" ? 400 : 409);
      }
      expect(f.store.authorization(f.authorization.id)).toMatchObject({
        reauthRequired: true,
        localGrantId: "original-grant",
      });
      expect(f.tokens.authenticate(f.token)).toBeUndefined();
      expect(f.store.transport(f.authorization.transportId)?.lastContactAt).toBeNull();
    },
  );
});
