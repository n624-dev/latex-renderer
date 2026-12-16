import { describe, expect, it } from "vitest";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { OidcClient } from "@latex-renderer/auth";

const issuer = "https://id.example.test/tenant";
const origin = "https://latex.example.com";
const clientId = "fixture-client";
const minute = 60 * 1000;
const hour = 60 * minute;

type Endpoint = "discovery" | "token" | "jwks";
type Answer = () => Response | Promise<Response>;

async function signingKey(kid: string) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk: JWK = {
    ...(await exportJWK(publicKey)),
    kid,
    alg: "RS256",
    use: "sig",
  };
  return { kid, jwk, privateKey };
}

type SigningKey = Awaited<ReturnType<typeof signingKey>>;

/** A provider whose endpoints, keys and cache headers a test changes between
 * logins, and a client whose clock the test moves. */
async function fixture() {
  const first = await signingKey("key-1");
  let clock = Date.parse("2026-12-16T00:00:00Z");
  const provider = {
    host: "https://id.example.test",
    discoveryHeaders: {} as Record<string, string>,
    jwksHeaders: {} as Record<string, string>,
    published: [first] as SigningKey[],
    signer: first,
    nonce: "",
    faults: {} as Partial<Record<Endpoint, Answer | undefined>>,
    requests: [] as string[],
  };
  const metadata = () => ({
    issuer,
    authorization_endpoint: `${provider.host}/authorize`,
    token_endpoint: `${provider.host}/token`,
    jwks_uri: `${provider.host}/jwks`,
    response_types_supported: ["code"],
    code_challenge_methods_supported: ["S256"],
  });
  const fetchImpl: typeof fetch = async (input) => {
    const url = input instanceof Request ? input.url : input.toString();
    provider.requests.push(url);
    const endpoint: Endpoint = url.endsWith("/.well-known/openid-configuration")
      ? "discovery"
      : url.endsWith("/token")
        ? "token"
        : "jwks";
    const fault = provider.faults[endpoint];
    if (fault) return fault();
    if (endpoint === "discovery")
      return Response.json(metadata(), { headers: provider.discoveryHeaders });
    if (endpoint === "jwks")
      return Response.json(
        { keys: provider.published.map(({ jwk }) => jwk) },
        { headers: provider.jwksHeaders },
      );
    return Response.json({
      id_token: await new SignJWT({ nonce: provider.nonce })
        .setProtectedHeader({ alg: "RS256", kid: provider.signer.kid })
        .setIssuer(issuer)
        .setSubject("fixture-subject")
        .setAudience(clientId)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(provider.signer.privateKey),
    });
  };
  const client = new OidcClient({
    issuer,
    clientId,
    clientSecret: "fixture-client-secret-marker",
    publicOrigin: origin,
    fetchImpl,
    now: () => new Date(clock),
  });
  const login = async () => {
    const started = await client.begin("/app/", `client-${clock}`);
    const authorization = new URL(started.authorizationUrl);
    provider.nonce = authorization.searchParams.get("nonce") ?? "";
    return client.callback({
      code: "fixture-code",
      state: started.state,
      stateCookie: started.state,
    });
  };
  /** The login's outcome: the error code, or "ok". */
  const outcome = () =>
    login().then(
      () => "ok",
      (error: unknown) => (error as { code: string }).code,
    );
  const requested = (endpoint: Endpoint) =>
    provider.requests.filter((url) =>
      endpoint === "discovery"
        ? url.endsWith("/.well-known/openid-configuration")
        : url.endsWith(`/${endpoint}`),
    ).length;
  const advance = (milliseconds: number) => {
    clock += milliseconds;
  };
  return { client, provider, login, outcome, requested, advance };
}

const unavailable = () => Response.json({}, { status: 503 });

describe("OIDC provider caching", () => {
  it.each([
    ["no cache headers", {}, hour],
    [
      "max-age within the bounds",
      { "Cache-Control": "max-age=1800" },
      30 * minute,
    ],
    [
      "max-age less Age",
      { "Cache-Control": "max-age=1800", Age: "600" },
      20 * minute,
    ],
    ["a short max-age", { "Cache-Control": "public, max-age=10" }, 5 * minute],
    ["a long max-age", { "Cache-Control": "max-age=604800" }, 6 * hour],
    ["no-store", { "Cache-Control": "no-store" }, 5 * minute],
    ["no-cache", { "Cache-Control": "no-cache, max-age=3600" }, 5 * minute],
    [
      "Expires",
      {
        Date: "Wed, 16 Dec 2026 00:00:00 GMT",
        Expires: "Wed, 16 Dec 2026 02:00:00 GMT",
      },
      2 * hour,
    ],
    ["an invalid Expires", { Expires: "0" }, 5 * minute],
  ] as const)(
    "keeps the discovery document for its lifetime with %s",
    async (_name, headers, lifetime) => {
      const { provider, client, requested, advance } = await fixture();
      provider.discoveryHeaders = { ...headers };
      await client.begin("/app/", "a");
      advance(lifetime - 1);
      await client.begin("/app/", "b");
      expect(requested("discovery")).toBe(1);
      advance(1);
      await client.begin("/app/", "c");
      expect(requested("discovery")).toBe(2);
    },
  );

  it("follows endpoints that the provider moved once the discovery document expires", async () => {
    const { provider, outcome, advance } = await fixture();
    expect(await outcome()).toBe("ok");
    provider.host = "https://login.example.test";
    advance(59 * minute);
    expect(await outcome()).toBe("ok");
    expect(provider.requests.some((url) => url.startsWith(provider.host))).toBe(
      false,
    );
    advance(minute);
    const before = provider.requests.length;
    expect(await outcome()).toBe("ok");
    expect(provider.requests.slice(before)).toEqual([
      `${issuer}/.well-known/openid-configuration`,
      "https://login.example.test/token",
      "https://login.example.test/jwks",
    ]);
  });

  it.each([
    ["no cache headers", {}, 10 * minute],
    [
      "max-age within the bounds",
      { "Cache-Control": "max-age=300" },
      5 * minute,
    ],
    ["a short max-age", { "Cache-Control": "max-age=5" }, minute],
    ["a long max-age", { "Cache-Control": "max-age=86400" }, hour],
  ] as const)(
    "keeps the signing keys for their lifetime with %s",
    async (_name, headers, lifetime) => {
      const { provider, outcome, requested, advance } = await fixture();
      provider.jwksHeaders = { ...headers };
      expect(await outcome()).toBe("ok");
      advance(lifetime - 1);
      expect(await outcome()).toBe("ok");
      expect(requested("jwks")).toBe(1);
      advance(1);
      expect(await outcome()).toBe("ok");
      expect(requested("jwks")).toBe(2);
    },
  );

  it("drops a removed key when the signing keys expire", async () => {
    const { provider, outcome, requested, advance } = await fixture();
    const second = await signingKey("key-2");
    provider.published = [provider.signer, second];
    expect(await outcome()).toBe("ok");
    provider.published = [second];
    advance(10 * minute);
    expect(await outcome()).toBe("OIDC_ID_TOKEN_INVALID");
    expect(requested("jwks")).toBe(2);
    provider.signer = second;
    expect(await outcome()).toBe("ok");
  });

  it("requests the signing keys again once for a rotated key", async () => {
    const { provider, outcome, requested, advance } = await fixture();
    expect(await outcome()).toBe("ok");
    const rotated = await signingKey("key-2");
    provider.published = [rotated];
    provider.signer = rotated;
    advance(2 * minute);
    expect(await outcome()).toBe("ok");
    expect(requested("jwks")).toBe(2);
    // The new set is cached like any other.
    expect(await outcome()).toBe("ok");
    expect(requested("jwks")).toBe(2);
  });

  it("limits key set requests caused by keys that the provider does not publish", async () => {
    const { provider, outcome, requested, advance } = await fixture();
    expect(await outcome()).toBe("ok");
    provider.signer = await signingKey("unpublished");
    // Within the interval after the last request the cached keys decide.
    for (let attempt = 0; attempt < 5; attempt += 1)
      expect(await outcome()).toBe("OIDC_ID_TOKEN_INVALID");
    expect(requested("jwks")).toBe(1);
    advance(minute);
    for (let attempt = 0; attempt < 5; attempt += 1)
      expect(await outcome()).toBe("OIDC_ID_TOKEN_INVALID");
    expect(requested("jwks")).toBe(2);
    advance(minute - 1);
    expect(await outcome()).toBe("OIDC_ID_TOKEN_INVALID");
    expect(requested("jwks")).toBe(2);
    advance(1);
    expect(await outcome()).toBe("OIDC_ID_TOKEN_INVALID");
    expect(requested("jwks")).toBe(3);
  });

  it("does not request the keys again for a token whose signature does not match a known key", async () => {
    const { provider, outcome, requested, advance } = await fixture();
    expect(await outcome()).toBe("ok");
    advance(5 * minute);
    provider.signer = await signingKey("key-1");
    expect(await outcome()).toBe("OIDC_ID_TOKEN_INVALID");
    expect(requested("jwks")).toBe(1);
  });

  it("does not cache a failed discovery and does not keep using an expired document", async () => {
    const { provider, outcome, requested, advance } = await fixture();
    provider.faults.discovery = unavailable;
    expect(await outcome()).toBe("OIDC_PROVIDER_UNAVAILABLE");
    provider.faults.discovery = undefined;
    expect(await outcome()).toBe("ok");
    expect(requested("discovery")).toBe(2);

    advance(hour);
    provider.faults.discovery = () =>
      Response.json({ issuer: "https://other.example.test" });
    expect(await outcome()).toBe("OIDC_PROVIDER_MISCONFIGURED");
    provider.faults.discovery = unavailable;
    expect(await outcome()).toBe("OIDC_PROVIDER_UNAVAILABLE");
    provider.faults.discovery = undefined;
    expect(await outcome()).toBe("ok");
    expect(requested("discovery")).toBe(5);
  });

  it("does not cache a failed key set request", async () => {
    const { provider, outcome, requested, advance } = await fixture();
    provider.faults.jwks = unavailable;
    expect(await outcome()).toBe("OIDC_PROVIDER_UNAVAILABLE");
    provider.faults.jwks = () => Response.json({ error: "fixture" });
    expect(await outcome()).toBe("OIDC_PROVIDER_MISCONFIGURED");
    provider.faults.jwks = undefined;
    expect(await outcome()).toBe("ok");
    expect(requested("jwks")).toBe(3);

    advance(10 * minute);
    provider.faults.jwks = unavailable;
    expect(await outcome()).toBe("OIDC_PROVIDER_UNAVAILABLE");
    provider.faults.jwks = undefined;
    expect(await outcome()).toBe("ok");
    expect(requested("jwks")).toBe(5);
  });

  it("keeps the cached keys when a request for a rotated key fails", async () => {
    const { provider, outcome, requested, advance } = await fixture();
    expect(await outcome()).toBe("ok");
    advance(2 * minute);
    const original = provider.signer;
    provider.signer = await signingKey("key-2");
    provider.faults.jwks = unavailable;
    expect(await outcome()).toBe("OIDC_PROVIDER_UNAVAILABLE");
    expect(requested("jwks")).toBe(2);
    // The failed request counts toward the interval.
    expect(await outcome()).toBe("OIDC_ID_TOKEN_INVALID");
    expect(requested("jwks")).toBe(2);
    provider.signer = original;
    expect(await outcome()).toBe("ok");
    expect(requested("jwks")).toBe(2);
  });

  it("shares one discovery request between concurrent logins", async () => {
    const { client, requested } = await fixture();
    await Promise.all(
      Array.from({ length: 5 }, (_unused, index) =>
        client.begin("/app/", `client-${index}`),
      ),
    );
    expect(requested("discovery")).toBe(1);
  });
});
