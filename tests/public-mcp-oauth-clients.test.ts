import { exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet } from "jose";
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { ClientMetadataUnavailable } from "../apps/public-mcp-gateway/src/client-metadata.js";
import {
  dcrRegistrationLimits,
  displayClientName,
  jwtClientAssertionType,
  parseCimdDocument,
  parseClientJwks,
  parseDcrClientRegistration,
  validCimdClientId,
  verifyCimdClientAssertion,
  type CimdClient,
} from "../apps/public-mcp-gateway/src/oauth-clients.js";
import {
  isLoopbackRedirect,
  redirectUriRegistered,
  validHttpsRedirect,
} from "../apps/public-mcp-gateway/src/oauth-redirects.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";

const gateway = "https://gateway.example.com";
const clientId = "https://client.example.com/oauth/client.json";
const jwksUri = "https://client.example.com/oauth/jwks.json";
const redirect = "https://client.example.com/oauth/callback";
const allow = new Set([redirect]);
const trust = { redirectUris: allow, jwksUri };
const client: CimdClient = {
  kind: "cimd",
  id: clientId,
  authentication: "private_key_jwt",
  verificationKeys: jwksUri,
  signingAlgorithm: "RS256",
  redirectUris: [redirect],
  clientName: "Chat Client",
};
// The shape of ChatGPT's published client document.
const metadata = {
  client_id: clientId,
  client_name: client.clientName,
  redirect_uris: [redirect],
  token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  token_endpoint_auth_method: "private_key_jwt",
  token_endpoint_auth_signing_alg: "RS256",
  grant_types: [
    "authorization_code",
    "refresh_token",
    "urn:ietf:params:oauth:grant-type:jwt-bearer",
  ],
  response_types: ["code"],
  jwks_uri: jwksUri,
};
// The shape of Claude's published public client document.
const publicMetadata = {
  client_id: clientId,
  client_name: "Public Client",
  client_uri: "https://client.example.com",
  redirect_uris: [redirect],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

describe("public OAuth client validation", () => {
  it("accepts dynamic registration for an explicitly approved callback", () => {
    expect(
      parseDcrClientRegistration(
        {
          client_name: "Chat Client",
          redirect_uris: [redirect],
          grant_types: ["authorization_code", "refresh_token"],
          token_endpoint_auth_method: "none",
        },
        allow,
        gateway,
      ),
    ).toEqual({ clientName: "Chat Client", redirectUris: [redirect] });
  });

  it.each([
    { redirect_uris: [`${redirect}/`] },
    { redirect_uris: [redirect, "https://other.example.com/oauth/callback"] },
    { grant_types: ["client_credentials"] },
    { token_endpoint_auth_method: "none-else" },
    {
      redirect_uris: new Array<string>(
        dcrRegistrationLimits.redirectUris + 1,
      ).fill(redirect),
    },
    { client_name: "n".repeat(dcrRegistrationLimits.clientNameLength + 1) },
  ])("rejects unsupported DCR registrations", (change) => {
    expect(() =>
      parseDcrClientRegistration(
        { redirect_uris: [redirect], ...change },
        allow,
        gateway,
      ),
    ).toThrow();
  });

  it("bounds the length of each registered callback", () => {
    const allowed = redirect.padEnd(2048, "a");
    const long = allowed + "b";
    const register = (uri: string) =>
      parseDcrClientRegistration(
        { redirect_uris: [uri] },
        new Set([allowed, long]),
        gateway,
      );
    expect(register(allowed).redirectUris).toEqual([allowed]);
    expect(() => register(long)).toThrow();
    expect(() =>
      parseCimdDocument(
        clientId,
        { ...publicMetadata, redirect_uris: [long] },
        undefined,
        gateway,
      ),
    ).toThrow();
  });

  it("accepts a DCR name and callback count at the limits", () => {
    const clientName = "n".repeat(dcrRegistrationLimits.clientNameLength);
    expect(
      parseDcrClientRegistration(
        {
          client_name: clientName,
          redirect_uris: new Array<string>(
            dcrRegistrationLimits.redirectUris,
          ).fill(redirect),
        },
        allow,
        gateway,
      ),
    ).toEqual({ clientName, redirectUris: [redirect] });
  });

  it.each([
    "http://other.example.com:3118/callback",
    "https://claude.ai:8443/api/mcp/auth_callback",
    "https://claude.ai/api/mcp/auth_callback#",
    "https://claude.ai/api/mcp/auth_callback#fragment",
    `${gateway}/oauth/renderer/callback`,
    `${gateway}/oauth/renderer/callback?state=example&code=example`,
  ])("checks callback rules even on the allowlist (%s)", (uri) => {
    expect(() =>
      parseDcrClientRegistration(
        { redirect_uris: [uri] },
        new Set([uri]),
        gateway,
      ),
    ).toThrow("OAuth client redirect URI is not allowed");
  });

  it("reads a listed signed CIMD document and requires the configured callback and key URI", () => {
    expect(parseCimdDocument(clientId, metadata, trust, gateway)).toEqual(
      client,
    );
  });

  it.each([
    { client_id: "https://another.example.com/oauth/client.json" },
    { redirect_uris: [`${redirect}/`] },
    { redirect_uris: [redirect, "https://client.example.com/other"] },
    { jwks_uri: "https://another.example.com/oauth/jwks.json" },
    { jwks_uri: "https://client.example.com/oauth/other-jwks.json" },
    { token_endpoint_auth_methods_supported: ["none"] },
    {
      token_endpoint_auth_methods_supported: undefined,
      token_endpoint_auth_method: "none",
    },
    { token_endpoint_auth_signing_alg: "HS256" },
    { jwks: { keys: [] } },
    { grant_types: undefined },
    { grant_types: ["refresh_token"] },
    { response_types: undefined },
    { response_types: ["code", "token"] },
    { client_name: "" },
    { client_name: undefined },
  ])("rejects incompatible listed CIMD documents (%j)", (change) => {
    expect(() =>
      parseCimdDocument(clientId, { ...metadata, ...change }, trust, gateway),
    ).toThrow();
  });

  it.each([
    [clientId, true],
    ["https://client.example.com/a", true],
    ["https://gateway.example.com./client.json", false],
    ["https://client.example.com/", false],
    ["https://client.example.com", false],
    ["http://client.example.com/client.json", false],
    ["https://client.example.com:8443/client.json", false],
    ["https://user@client.example.com/client.json", false],
    ["https://client.example.com/client.json?v=1", false],
    ["https://client.example.com/client.json?", false],
    ["https://client.example.com/client.json#a", false],
    ["https://client.example.com/a/../client.json", false],
    ["https://client.example.com/a/./client.json", false],
    ["https://client.example.com/a/%2e%2e/client.json", false],
    ["https://CLIENT.example.com/client.json", false],
    ["https://192.0.2.10/client.json", false],
    ["https://[2001:db8::1]/client.json", false],
    [`${gateway}/oauth/client.json`, false],
    [`https://client.example.com/${"a".repeat(1024)}`, false],
    ["gateway_client_00000000000000000000000000000000", false],
  ])("applies the client identifier URL rules to %s", (value, expected) => {
    expect(validCimdClientId(value, gateway)).toBe(expected);
  });
});

describe("CIMD authentication method selection", () => {
  const parse = (change: Record<string, unknown>, listed = false) =>
    parseCimdDocument(
      clientId,
      { ...publicMetadata, ...change },
      listed ? { redirectUris: allow } : undefined,
      gateway,
    );

  it("treats a document without a signing method as a public client", () => {
    expect(parse({})).toEqual({
      kind: "cimd",
      id: clientId,
      clientName: "Public Client",
      redirectUris: [redirect],
      authentication: "none",
      verificationKeys: null,
      signingAlgorithm: null,
    });
    expect(parse({ token_endpoint_auth_method: undefined })).toMatchObject({
      authentication: "none",
      verificationKeys: null,
    });
    // A key URL alone does not declare a signing method.
    expect(parse({ jwks_uri: jwksUri }).verificationKeys).toBeNull();
    // Grant metadata falls back to the registration defaults.
    expect(
      parse({ grant_types: undefined, response_types: undefined })
        .verificationKeys,
    ).toBeNull();
  });

  it.each([
    {
      token_endpoint_auth_method: "private_key_jwt",
      jwks_uri: jwksUri,
    },
    {
      token_endpoint_auth_method: undefined,
      token_endpoint_auth_methods_supported: ["private_key_jwt"],
      jwks_uri: jwksUri,
    },
    {
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      jwks_uri: jwksUri,
    },
    {
      token_endpoint_auth_method: undefined,
      token_endpoint_auth_methods_supported: ["private_key_jwt", "none"],
      jwks_uri: jwksUri,
      token_endpoint_auth_signing_alg: "ES256",
    },
  ])(
    "keeps signing keys and allows unsigned requests only with explicit none (%j)",
    (change) => {
      for (const listed of [false, true]) {
        const parsed = parse(change, listed);
        expect(parsed.authentication).toBe(
          change.token_endpoint_auth_methods_supported?.includes("none")
            ? "either"
            : "private_key_jwt",
        );
        expect(parsed.verificationKeys).toBe(jwksUri);
        expect(parsed.signingAlgorithm).toBe(
          change.token_endpoint_auth_signing_alg ?? null,
        );
      }
    },
  );

  it.each([
    // private_key_jwt without a usable same-origin key URL
    { token_endpoint_auth_method: "private_key_jwt" },
    {
      token_endpoint_auth_method: "private_key_jwt",
      jwks: { keys: [] },
    },
    {
      token_endpoint_auth_method: "private_key_jwt",
      jwks_uri: "https://keys.example.net/jwks.json",
    },
    {
      token_endpoint_auth_method: "private_key_jwt",
      jwks_uri: "http://client.example.com/oauth/jwks.json",
    },
    {
      token_endpoint_auth_method: "private_key_jwt",
      jwks_uri: jwksUri,
      token_endpoint_auth_signing_alg: "none",
    },
    // methods the gateway does not offer
    { token_endpoint_auth_method: "client_secret_basic" },
    {
      token_endpoint_auth_method: undefined,
      token_endpoint_auth_methods_supported: ["client_secret_post"],
    },
    // inconsistent or malformed declarations
    { token_endpoint_auth_methods_supported: ["private_key_jwt"] },
    { token_endpoint_auth_methods_supported: [] },
    { token_endpoint_auth_methods_supported: "none" },
    { token_endpoint_auth_method: 1 },
  ])("rejects an unusable method declaration (%j)", (change) => {
    expect(() => parse(change)).toThrow();
  });
});

describe("CIMD callbacks without an operator entry", () => {
  const parse = (redirectUris: unknown) =>
    parseCimdDocument(
      clientId,
      { ...publicMetadata, redirect_uris: redirectUris },
      undefined,
      gateway,
    ).redirectUris;

  it("keeps loopback callbacks and HTTPS callbacks on the client's origin", () => {
    expect(
      parse([
        redirect,
        "http://127.0.0.1/callback",
        "http://localhost/callback",
        "http://[::1]:7000/callback",
        "http://127.0.0.1:33418/",
        // Not usable: another origin, a custom scheme, plain HTTP elsewhere,
        // a non-default port, a fragment, and the gateway itself.
        "https://other.example.com/oauth/callback",
        "https://sub.client.example.com/oauth/callback",
        "app.example:/callback",
        "http://client.example.com/oauth/callback",
        "http://192.168.1.10/callback",
        "https://client.example.com:8443/oauth/callback",
        `${redirect}#fragment`,
        `${gateway}/oauth/renderer/callback`,
        `${gateway}/oauth/renderer/callback?state=example&code=example`,
      ]),
    ).toEqual([
      redirect,
      "http://127.0.0.1/callback",
      "http://localhost/callback",
      "http://[::1]:7000/callback",
      "http://127.0.0.1:33418/",
    ]);
  });

  it.each([
    [["https://other.example.com/oauth/callback"]],
    [["app.example:/callback"]],
    [[]],
    [undefined],
    [[1]],
    [new Array<string>(21).fill(redirect)],
  ])("rejects a document with no usable callback (%j)", (redirectUris) => {
    expect(() => parse(redirectUris)).toThrow();
  });

  it("lets an operator entry list a public client and loopback callbacks", () => {
    const loopback = "http://127.0.0.1/callback";
    const listed = { redirectUris: new Set([redirect, loopback]) };
    expect(
      parseCimdDocument(
        clientId,
        { ...publicMetadata, redirect_uris: [redirect, loopback] },
        listed,
        gateway,
      ),
    ).toMatchObject({
      redirectUris: [redirect, loopback],
      verificationKeys: null,
    });
    // Every callback in the document must be listed.
    expect(() =>
      parseCimdDocument(
        clientId,
        {
          ...publicMetadata,
          redirect_uris: [redirect, "http://localhost/callback"],
        },
        listed,
        gateway,
      ),
    ).toThrow("OAuth client redirect URI is not allowed");
  });
});

describe("redirect URI matching", () => {
  it("matches HTTPS callbacks exactly", () => {
    expect(redirectUriRegistered([redirect], redirect)).toBe(true);
    for (const other of [
      `${redirect}/`,
      `${redirect}?a=1`,
      "https://client.example.com:443/oauth/callback",
      "https://client.example.com:8443/oauth/callback",
      "http://client.example.com/oauth/callback",
    ])
      expect(redirectUriRegistered([redirect], other)).toBe(false);
  });

  it("ignores only the port of a loopback callback", () => {
    const registered = ["http://127.0.0.1/callback", "http://localhost/cb?x=1"];
    for (const accepted of [
      "http://127.0.0.1/callback",
      "http://127.0.0.1:49152/callback",
      "http://127.0.0.1:80/callback",
      "http://localhost:8080/cb?x=1",
    ])
      expect(redirectUriRegistered(registered, accepted)).toBe(true);
    for (const refused of [
      "http://localhost:49152/callback",
      "http://[::1]:49152/callback",
      "http://127.0.0.1:49152/callback/",
      "http://127.0.0.1:49152/other",
      "http://127.0.0.1:49152/callback?x=1",
      "http://127.0.0.1:49152/callback?",
      "http://localhost:8080/cb",
      "http://127.0.0.1:49152/callback#f",
      "http://user@127.0.0.1:49152/callback",
      "http://127.0.0.2:49152/callback",
      "http://127.1:49152/callback",
      "http://localhost.example.com:49152/callback",
      "https://127.0.0.1:49152/callback",
    ])
      expect(redirectUriRegistered(registered, refused)).toBe(false);
    expect(
      redirectUriRegistered(
        ["http://[::1]/callback"],
        "http://[::1]:5000/callback",
      ),
    ).toBe(true);
  });

  it("classifies loopback and HTTPS callbacks", () => {
    expect(isLoopbackRedirect("http://127.0.0.1:1234/cb")).toBe(true);
    expect(isLoopbackRedirect("http://LOCALHOST/cb")).toBe(false);
    expect(isLoopbackRedirect("http://0.0.0.0/cb")).toBe(false);
    expect(isLoopbackRedirect("https://localhost/cb")).toBe(true);
    expect(validHttpsRedirect(redirect, gateway)).toBe(true);
    expect(validHttpsRedirect(`${gateway}/cb`, gateway)).toBe(false);
    expect(validHttpsRedirect("app.example:/cb", gateway)).toBe(false);
  });
});

describe("self-declared client names", () => {
  it("removes control and formatting characters and limits the length", () => {
    expect(displayClientName("  Example\u00a0 App  ")).toBe("Example App");
    expect(displayClientName("Exa\u202emple\u200b \u0085App\u2066")).toBe(
      "Example App",
    );
    expect(displayClientName("\u200b\u202e")).toBeNull();
    const long = displayClientName("x".repeat(500));
    expect(long).toBe(`${"x".repeat(60)}…`);
  });
});

describe("CIMD token endpoint assertions", () => {
  const audience = "https://gateway.example.com/oauth/token";
  const now = 1_800_000_000_000;
  type Keys = Awaited<ReturnType<typeof generateKeyPair>>;
  const keys = {} as Record<"RS256" | "ES256", Keys>;
  const published = {} as Record<"RS256" | "ES256", JSONWebKeySet>;
  let store: SqliteConnectionStore | undefined;

  beforeAll(async () => {
    for (const algorithm of ["RS256", "ES256"] as const) {
      keys[algorithm] = await generateKeyPair(algorithm);
      published[algorithm] = {
        keys: [
          {
            ...(await exportJWK(keys[algorithm].publicKey)),
            kid: "test-key",
            alg: algorithm,
            use: "sig",
          },
        ],
      };
    }
  });
  afterEach(() => {
    store?.close();
    store = undefined;
  });

  async function verify(
    options: {
      checkAudience?: string;
      issuer?: string;
      subject?: string;
      lifetimeSeconds?: number;
      kid?: string;
      jti?: string;
      algorithm?: "RS256" | "ES256";
      declared?: "RS256" | "ES256" | null;
      loadJwks?: Mock<(refresh: boolean) => Promise<JSONWebKeySet>>;
    } = {},
  ) {
    const {
      checkAudience = audience,
      issuer = clientId,
      subject = clientId,
      lifetimeSeconds = 60,
      kid = "test-key",
      jti = "request-identifier",
      algorithm = "RS256",
      declared = "RS256",
      loadJwks = vi.fn<(refresh: boolean) => Promise<JSONWebKeySet>>(() =>
        Promise.resolve(published[algorithm]),
      ),
    } = options;
    const sqlite = (store ??= new SqliteConnectionStore(":memory:"));
    const assertion = await new SignJWT({})
      .setIssuer(issuer)
      .setSubject(subject)
      .setAudience(checkAudience)
      .setIssuedAt(now / 1000)
      .setExpirationTime(now / 1000 + lifetimeSeconds)
      .setJti(jti)
      .setProtectedHeader({ alg: algorithm, kid })
      .sign(keys[algorithm].privateKey);
    await verifyCimdClientAssertion(
      { ...client, signingAlgorithm: declared },
      new URLSearchParams({
        client_assertion: assertion,
        client_assertion_type: jwtClientAssertionType,
        client_id: clientId,
      }),
      {
        now,
        audience,
        maxLifetimeSeconds: 120,
        claimAssertion: (hash, expiresAt, time) =>
          sqlite.claimClientAssertion(hash, expiresAt, time),
      },
      loadJwks,
    );
    return loadJwks;
  }

  it("checks the signature and accepts an assertion only once", async () => {
    await expect(verify()).resolves.toBeDefined();
    await expect(verify()).rejects.toThrow("could not be verified");
    await expect(verify({ jti: "a-new-assertion" })).resolves.toBeDefined();
  });

  it.each([
    { checkAudience: "https://another-gateway.example.com/oauth/token" },
    { issuer: "https://another.example.com/oauth/client.json" },
    { subject: "https://another.example.com/oauth/client.json" },
    { lifetimeSeconds: -1 },
    { lifetimeSeconds: 121 },
    { kid: "wrong-key" },
  ])("rejects a mismatched or expired assertion", async (change) => {
    await expect(verify(change)).rejects.toThrow("could not be verified");
    await expect(verify()).resolves.toBeDefined();
  });

  it("accepts ES256 and holds the client to the algorithm its document declares", async () => {
    await expect(
      verify({ algorithm: "ES256", declared: "ES256" }),
    ).resolves.toBeDefined();
    await expect(
      verify({ algorithm: "ES256", declared: null, jti: "undeclared" }),
    ).resolves.toBeDefined();
    await expect(
      verify({ algorithm: "ES256", declared: "RS256", jti: "mismatch" }),
    ).rejects.toThrow("could not be verified");
  });

  it("asks for a newer key set once when the signing key is unknown", async () => {
    const loadJwks = vi.fn((refresh: boolean) =>
      Promise.resolve(refresh ? published.RS256 : { keys: [] }),
    );
    await expect(verify({ loadJwks })).resolves.toBe(loadJwks);
    expect(loadJwks.mock.calls).toEqual([
      [false, jwksUri],
      [true, jwksUri],
    ]);
    // A wrong signature under a known key does not trigger another read.
    const other = await exportJWK((await generateKeyPair("RS256")).publicKey);
    const unrelated: JSONWebKeySet = {
      keys: [{ ...published.RS256.keys[0], ...other }],
    };
    const wrong = vi.fn<(refresh: boolean) => Promise<JSONWebKeySet>>(() =>
      Promise.resolve(unrelated),
    );
    await expect(verify({ loadJwks: wrong, jti: "wrong" })).rejects.toThrow(
      "could not be verified",
    );
    expect(wrong.mock.calls).toEqual([[false, jwksUri]]);
  });

  it("reports an unreadable key set as temporary and refuses a public client", async () => {
    await expect(
      verify({
        loadJwks: vi.fn(() => Promise.reject(new ClientMetadataUnavailable())),
      }),
    ).rejects.toBeInstanceOf(ClientMetadataUnavailable);
    await expect(
      verifyCimdClientAssertion(
        { ...client, verificationKeys: null, signingAlgorithm: null },
        new URLSearchParams({
          client_assertion: "a.b.c",
          client_assertion_type: jwtClientAssertionType,
        }),
        { now, audience, maxLifetimeSeconds: 120, claimAssertion: () => true },
        () => Promise.resolve(published.RS256),
      ),
    ).rejects.toThrow("OAuth client assertion is required");
  });

  it("tries a newer set only once if the resolver finds multiple matches", async () => {
    const keys = [...published.RS256.keys, ...published.RS256.keys];
    const loadJwks = vi.fn<(refresh: boolean) => Promise<JSONWebKeySet>>(() =>
      Promise.resolve({ keys }),
    );
    await expect(verify({ loadJwks })).rejects.toThrow("could not be verified");
    expect(loadJwks.mock.calls).toEqual([
      [false, jwksUri],
      [true, jwksUri],
    ]);
  });

  it("validates the shape of a published key set", () => {
    expect(parseClientJwks(published.ES256)).toEqual(published.ES256);
    expect(() => parseClientJwks(published.ES256, "RS256")).toThrow();
    const key = published.RS256.keys[0];
    const unrelated = [
      { ...key, kid: undefined },
      { ...key, kid: "" },
      { ...key, kid: "duplicate" },
      { ...key, kid: "duplicate", alg: undefined },
      { ...key, ext: "true" },
      { ...key, key_ops: ["verify", "verify"] },
      { ...key, key_ops: ["sign", "verify"] },
      { ...key, alg: "PS256" },
      { ...key, use: "enc" },
      { ...key, key_ops: ["encrypt"] },
      { kty: "EC", crv: "P-384" },
    ];
    expect(parseClientJwks({ keys: [...unrelated, key] })).toEqual({
      keys: [key],
    });
    for (const invalid of [
      null,
      [],
      {},
      { keys: "x" },
      { keys: [1] },
      { keys: unrelated },
      { keys: [key, { kty: "OKP", d: "abc" }] },
      { keys: [key, { kty: "oct", k: "abc", use: "enc" }] },
      { keys: [key, { ...key, n: "abc" }] },
      { keys: [] },
      { keys: [{}] },
      { keys: [{ kty: "oct", k: "abc" }] },
      { keys: [{ ...published.ES256.keys[0], d: "abc" }] },
      { keys: [{ ...published.ES256.keys[0], y: "abc" }] },
      { keys: new Array<object>(21).fill({}) },
    ])
      expect(() => parseClientJwks(invalid)).toThrow();
  });
});
