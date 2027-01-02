import { publicWebFontFiles } from "@latex-renderer/shared/web-fonts";
import { consentStyle } from "../apps/public-mcp-gateway/src/consent-style.js";
import { connectionCode } from "./helpers/public-mcp.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  ClientMetadataRejected,
  ClientMetadataUnavailable,
  clientMetadataLimits,
  type ClientMetadataFetcher,
  type FetchedClientMetadata,
} from "../apps/public-mcp-gateway/src/client-metadata.js";
import { parseGatewayClientConfig } from "../apps/public-mcp-gateway/src/client-config.js";
import { createGateway } from "../apps/public-mcp-gateway/src/gateway.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import {
  dcrRegistrationLimits,
  jwtClientAssertionType,
  type CimdClientTrust,
  type ConsentClient,
} from "../apps/public-mcp-gateway/src/oauth-clients.js";
import {
  createGatewayOAuthHandler,
  type OAuthClientMode,
} from "../apps/public-mcp-gateway/src/oauth-http.js";
import {
  authorizationLifetimeMs,
  GatewayOAuthTokens,
} from "../apps/public-mcp-gateway/src/oauth-tokens.js";
import {
  maxClientAssertionsPerHost,
  SqliteConnectionStore,
} from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import { maxTokenPairsPerFamily } from "../apps/public-mcp-gateway/src/sqlite-oauth-tokens.js";

const issuer = "https://gateway.example.com";
const resource = `${issuer}/mcp`;
const verifier = "x".repeat(43);
const startTime = 1_800_000_000_000;

// Client metadata recorded on 2026-12-22. Tests generate their own signing keys.
const claudeClient = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const claudeRedirect = "https://claude.ai/api/mcp/auth_callback";
const claudeDocument = {
  client_id: claudeClient,
  client_name: "Claude",
  client_uri: "https://claude.ai",
  redirect_uris: [claudeRedirect],
  grant_types: [
    "authorization_code",
    "refresh_token",
    "urn:ietf:params:oauth:grant-type:jwt-bearer",
  ],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};
const claudeCodeClient = "https://claude.ai/oauth/claude-code-client-metadata";
const claudeCodeDocument = {
  client_id: claudeCodeClient,
  client_name: "Claude Code",
  application_type: "native",
  client_uri: "https://claude.ai",
  redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};
const chatGptClient = "https://chatgpt.com/oauth/client.json";
const chatGptJwks = "https://chatgpt.com/oauth/jwks.json";
const chatGptRedirect = "https://chatgpt.com/connector_platform_oauth_redirect";
const chatGptDocument = {
  client_id: chatGptClient,
  client_uri: "https://chatgpt.com/",
  client_ip_ranges_uri: "https://openai.com/chatgpt-connectors-oauth.json",
  redirect_uris: [chatGptRedirect],
  client_name: "ChatGPT",
  logo_uri: "https://persistent.oaistatic.com/sonic/misc/openai-logo.png",
  token_endpoint_auth_method: "private_key_jwt",
  token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  grant_types: [
    "authorization_code",
    "refresh_token",
    "urn:ietf:params:oauth:grant-type:jwt-bearer",
  ],
  response_types: ["code"],
  token_endpoint_auth_signing_alg: "RS256",
  jwks_uri: chatGptJwks,
};
const chatGptTrust: [string, CimdClientTrust] = [
  chatGptClient,
  { jwksUri: chatGptJwks, redirectUris: new Set([chatGptRedirect]) },
];
const claudeConfidentialClient = `${claudeClient}/confidential_client`;
const claudeJwks = "https://claude.ai/v1/mcp/jwks";
const claudeConfidentialDocument = {
  ...claudeDocument,
  client_id: claudeConfidentialClient,
  token_endpoint_auth_method: "private_key_jwt",
  token_endpoint_auth_signing_alg: "ES256",
  jwks_uri: claudeJwks,
};

type Keys = Awaited<ReturnType<typeof generateKeyPair>>;
const signing = {} as Record<"RS256" | "ES256" | "other", Keys>;
const jwks = {} as Record<"RS256" | "ES256", { keys: object[] }>;

beforeAll(async () => {
  signing.RS256 = await generateKeyPair("RS256");
  signing.ES256 = await generateKeyPair("ES256");
  signing.other = await generateKeyPair("RS256");
  for (const algorithm of ["RS256", "ES256"] as const)
    jwks[algorithm] = {
      keys: [
        {
          ...(await exportJWK(signing[algorithm].publicKey)),
          kid: "current",
          alg: algorithm,
          use: "sig",
        },
      ],
    };
});

function mixedKeys(algorithm: "RS256" | "ES256") {
  return {
    keys: [
      { kty: "OKP", crv: "Ed25519", x: "A".repeat(43), kid: "current" },
      { ...jwks.RS256.keys[0], use: "enc" },
      { ...jwks.ES256.keys[0], key_ops: ["deriveKey"] },
      ...jwks[algorithm].keys,
    ],
  };
}

let assertionCount = 0;
async function assertion(
  clientId: string,
  key: "RS256" | "ES256" | "other" = "RS256",
  now = startTime,
) {
  return new SignJWT({})
    .setIssuer(clientId)
    .setSubject(clientId)
    .setAudience(`${issuer}/oauth/token`)
    .setIssuedAt(Math.floor(now / 1000))
    .setExpirationTime(Math.floor(now / 1000) + 60)
    .setJti(`assertion-${++assertionCount}`)
    .setProtectedHeader({
      alg: key === "ES256" ? "ES256" : "RS256",
      kid: "current",
    })
    .sign(signing[key].privateKey);
}

type Responder = () => FetchedClientMetadata;
const serve =
  (json: unknown, cacheControl = "public, max-age=300"): Responder =>
  () => ({ json, cacheControl });

function metadataServer(initial: Record<string, Responder>) {
  const documents = new Map(Object.entries(initial));
  const fetch = vi.fn<ClientMetadataFetcher>((url) => {
    const responder = documents.get(url.href);
    if (!responder) return Promise.reject(new ClientMetadataRejected());
    try {
      return Promise.resolve(responder());
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error("Unexpected failure"),
      );
    }
  });
  return {
    documents,
    fetch,
    reads: (url: string) =>
      fetch.mock.calls.filter(([target]) => target.href === url).length,
  };
}

function authorizationQuery(clientId: string, redirectUri: string) {
  return new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    resource,
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    state: "client-state",
  });
}

function post(path: string, type: string, body: string, headers = {}): Request {
  return new Request(`${issuer}${path}`, {
    method: "POST",
    headers: { "Content-Type": type, ...headers },
    body,
  });
}

/** The OAuth endpoints with the local approval replaced by an immediate grant. */
function createFixture(options: {
  mode?: OAuthClientMode;
  legacyPins?: boolean;
  cimd?: [string, CimdClientTrust][];
  dcr?: string[];
  documents?: Record<string, Responder>;
  allowAuthorization?: (request: Request) => boolean;
  blockedHosts?: string[];
  database?: string;
}) {
  const store = new SqliteConnectionStore(options.database ?? ":memory:");
  let time = startTime;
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
  let transportId: string | undefined;
  const metadata = metadataServer(options.documents ?? {});
  const shown: ConsentClient[] = [];
  const audited: string[] = [];
  const dcrRedirectUris = new Set(options.dcr ?? []);
  let callback: URL | undefined;
  let approvals = 0;
  const handle = createGatewayOAuthHandler({
    tokens,
    clients: store,
    clientMode: options.mode ?? "open",
    legacyPins: options.legacyPins ?? false,
    dcrRedirectUris,
    cimdClients: new Map(options.cimd ?? []),
    blockedHosts: new Set(options.blockedHosts),
    auditClient: (host) => audited.push(host),
    dcrCapacity: 5,
    maxBodyBytes: 1_000_000,
    assertionLifetimeSeconds: 120,
    allowRegistration: () => true,
    ...(options.allowAuthorization
      ? { allowAuthorization: options.allowAuthorization }
      : {}),
    claimAssertion: (hash, expiresAt, now, host) =>
      store.claimClientAssertion(hash, expiresAt, now, host),
    fetchMetadata: metadata.fetch,
    showConsent: (_request, authorization, client) => {
      shown.push(client);
      const consent = tokens.beginConsent(authorization, {
        lifetimeMs: 1000,
        capacity: 5,
      });
      transportId ??= store.addTransport("instance", {
        kind: "agent",
        publicKey: "new-agent-key",
      }).id;
      const approved = store.createAuthorization(
        {
          profileId: profile.id,
          transportId,
          localGrantId: `local-grant-${++approvals}`,
          scopes: authorization.scopes,
          expiresAt: clock() + authorizationLifetimeMs,
        },
        clock(),
      );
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
  const authorize = async (clientId: string, redirectUri: string) => {
    callback = undefined;
    const response = await handle(
      new Request(
        `${issuer}/oauth/authorize?${authorizationQuery(clientId, redirectUri)}`,
      ),
    );
    if (!response) throw new Error("Missing authorization response");
    return response;
  };
  const token = async (fields: Record<string, string>, headers = {}) => {
    const response = await handle(
      post(
        "/oauth/token",
        "application/x-www-form-urlencoded",
        new URLSearchParams({ resource, ...fields }).toString(),
        headers,
      ),
    );
    if (!response) throw new Error("Missing token response");
    return {
      status: response.status,
      body: (await response.json()) as {
        error?: string;
        refresh_token?: string;
        access_token?: string;
      },
    };
  };
  return {
    store,
    tokens,
    handle,
    metadata,
    shown,
    audited,
    callback: () => callback,
    authorize,
    token,
    clock,
    advance: (ms: number) => {
      time += ms;
    },
    /** Authorizes and returns the fields of a code exchange for the grant. */
    grant: async (clientId: string, redirectUri: string) => {
      const response = await authorize(clientId, redirectUri);
      expect(response.status).toBe(200);
      const code = callback?.searchParams.get("code");
      if (!callback || !code) throw new Error("Missing authorization code");
      expect(`${callback.origin}${callback.pathname}`).toBe(
        redirectUri.split("?")[0],
      );
      expect(callback.searchParams.get("iss")).toBe(issuer);
      expect(callback.searchParams.get("state")).toBe("client-state");
      return {
        grant_type: "authorization_code",
        client_id: clientId,
        redirect_uri: redirectUri,
        code,
        code_verifier: verifier,
      };
    },
    [Symbol.dispose]: () => store.close(),
  };
}

const signed = async (
  clientId: string,
  key?: "RS256" | "ES256" | "other",
  now?: number,
) => ({
  client_assertion_type: jwtClientAssertionType,
  client_assertion: await assertion(clientId, key, now),
});

describe("open mode: public CIMD clients", () => {
  it("connects a Claude-style unsigned client without registration or an operator entry", async () => {
    using fixture = createFixture({
      documents: { [claudeClient]: serve(claudeDocument) },
    });
    const discovery = (await (
      await fixture.handle(
        new Request(`${issuer}/.well-known/oauth-authorization-server`),
      )
    )?.json()) as Record<string, unknown>;
    expect(discovery).toMatchObject({
      client_id_metadata_document_supported: true,
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      token_endpoint_auth_signing_alg_values_supported: ["RS256", "ES256"],
      authorization_response_iss_parameter_supported: true,
    });
    // No DCR callback is configured, so registration is not offered.
    expect(discovery).not.toHaveProperty("registration_endpoint");
    expect(
      await fixture.handle(post("/oauth/register", "application/json", "{}")),
    ).toBeUndefined();

    const fields = await fixture.grant(claudeClient, claudeRedirect);
    expect(fixture.shown).toEqual([
      { clientIdHost: "claude.ai", declaredName: "Claude" },
    ]);
    expect(fixture.audited).toEqual(["claude.ai"]);
    const exchanged = await fixture.token(fields);
    expect(exchanged.status).toBe(200);
    const refreshed = await fixture.token({
      grant_type: "refresh_token",
      client_id: claudeClient,
      refresh_token: exchanged.body.refresh_token ?? "",
    });
    expect(refreshed.status).toBe(200);
    // Public clients receive a rotated refresh token.
    expect(refreshed.body.refresh_token).not.toBe(exchanged.body.refresh_token);
    // One document read served the authorization, the exchange and the refresh.
    expect(fixture.metadata.reads(claudeClient)).toBe(1);
    expect(fixture.metadata.fetch).toHaveBeenCalledTimes(1);
    const retry = {
      grant_type: "refresh_token",
      client_id: claudeClient,
      refresh_token: exchanged.body.refresh_token ?? "",
    };
    expect((await fixture.token(retry)).body.refresh_token).toBe(
      refreshed.body.refresh_token,
    );
    fixture.advance(30_000);
    expect((await fixture.token(retry)).body).toEqual({
      error: "invalid_grant",
    });
    expect(
      (
        await fixture.token({
          ...retry,
          refresh_token: refreshed.body.refresh_token ?? "",
        })
      ).body,
    ).toEqual({ error: "invalid_grant" });
  });

  it("preserves access, retries and consumed tokens at the family rotation limit", async () => {
    using fixture = createFixture({
      documents: { [claudeClient]: serve(claudeDocument) },
    });
    const fields = await fixture.grant(claudeClient, claudeRedirect);
    const { tokens } = fixture;
    const first = tokens.exchangeCode(
      claudeClient,
      new URLSearchParams({ resource, ...fields }),
      true,
    );
    const form = (refresh_token: string) =>
      new URLSearchParams({
        grant_type: "refresh_token",
        client_id: claudeClient,
        resource,
        refresh_token,
      });
    const rotate = (token: string) =>
      tokens.refresh(claudeClient, form(token), true);
    let current = first;
    let previous = first;
    for (let i = 1; i < maxTokenPairsPerFamily; i++) {
      previous = current;
      current = rotate(previous.refresh_token);
    }
    const response = await fixture.handle(
      post(
        "/oauth/token",
        "application/x-www-form-urlencoded",
        form(current.refresh_token).toString(),
      ),
    );
    expect(response?.status).toBe(429);
    expect(response?.headers.get("Retry-After")).toBe("86400");
    expect(await response?.json()).toEqual({
      error: "temporarily_unavailable",
    });
    expect(tokens.authenticate(first.access_token)).toBeDefined();
    expect(rotate(previous.refresh_token)).toEqual(current);
    fixture.advance(31_000);
    expect(() => rotate(first.refresh_token)).toThrow("invalid or expired");
    expect(tokens.authenticate(current.access_token)).toBeUndefined();
  });

  it("refuses a client assertion from a client whose document declares no signing method", async () => {
    using fixture = createFixture({
      documents: { [claudeClient]: serve(claudeDocument) },
    });
    const fields = await fixture.grant(claudeClient, claudeRedirect);
    expect(
      await fixture.token({ ...fields, ...(await signed(claudeClient)) }),
    ).toEqual({ status: 400, body: { error: "invalid_client" } });
    expect(await fixture.token({ ...fields, client_secret: "secret" })).toEqual(
      { status: 400, body: { error: "invalid_client" } },
    );
    expect((await fixture.token(fields)).status).toBe(200);
  });

  it("binds a grant to the client identifier that obtained it", async () => {
    const other = "https://other.example.com/client.json";
    using fixture = createFixture({
      documents: {
        [claudeClient]: serve(claudeDocument),
        [other]: serve({
          client_id: other,
          client_name: "Other",
          redirect_uris: ["https://other.example.com/callback"],
        }),
      },
    });
    const fields = await fixture.grant(claudeClient, claudeRedirect);
    expect(await fixture.token({ ...fields, client_id: other })).toEqual({
      status: 400,
      body: { error: "invalid_grant" },
    });
    const { body } = await fixture.token(
      await fixture.grant(claudeClient, claudeRedirect),
    );
    expect(
      await fixture.token({
        grant_type: "refresh_token",
        client_id: other,
        refresh_token: body.refresh_token ?? "",
      }),
    ).toEqual({ status: 400, body: { error: "invalid_grant" } });
  });
});

describe("CIMD clients offering both methods", () => {
  const id = chatGptClient;
  const redirect = chatGptRedirect;
  const documents = () => ({
    [id]: serve(chatGptDocument),
    [chatGptJwks]: serve(jwks.RS256),
  });
  const invalid = { status: 400, body: { error: "invalid_client" } };
  const rejected = { status: 400, body: { error: "invalid_grant" } };

  it("never falls back to public exchange or refresh when credentials are supplied", async () => {
    using fixture = createFixture({
      mode: "restricted",
      cimd: [[id, { redirectUris: new Set([redirect]) }]],
      documents: documents(),
    });
    const fields = await fixture.grant(id, redirect);
    const proof = await signed(id);
    const refuseCredentials = async (grant: Record<string, string>) => {
      for (const credentials of [
        { client_secret: "" },
        { client_assertion: "" },
        { client_assertion_type: "" },
        { client_assertion: proof.client_assertion },
        { client_assertion_type: jwtClientAssertionType },
        { ...proof, client_assertion_type: "" },
        { ...proof, client_assertion: "" },
        { ...proof, client_assertion: "malformed" },
        await signed(id, "other"),
      ])
        expect(await fixture.token({ ...grant, ...credentials })).toEqual(
          invalid,
        );
      expect(
        await fixture.token(grant, { Authorization: "Basic invalid" }),
      ).toEqual(invalid);
    };
    await refuseCredentials(fields);
    const exchange = await fixture.token(fields);
    expect(exchange.status).toBe(200);
    expect(await fixture.token({ ...fields, ...proof })).toEqual(rejected);
    const refresh = {
      grant_type: "refresh_token",
      client_id: id,
      refresh_token: exchange.body.refresh_token ?? "",
    };
    await refuseCredentials(refresh);
    expect(await fixture.token({ ...refresh, ...(await signed(id)) })).toEqual(
      rejected,
    );
    expect((await fixture.token(refresh)).status).toBe(200);
  });

  it("binds signed exchange and every rotation to signed authentication", async () => {
    using fixture = createFixture({ documents: documents() });
    const fields = await fixture.grant(id, redirect);
    const exchange = await fixture.token({ ...fields, ...(await signed(id)) });
    expect(exchange.status).toBe(200);
    expect(await fixture.token(fields)).toEqual(rejected);
    const refresh = {
      grant_type: "refresh_token",
      client_id: id,
      refresh_token: exchange.body.refresh_token ?? "",
    };
    expect(await fixture.token(refresh)).toEqual(rejected);
    const proof = await signed(id);
    const rotated = await fixture.token({ ...refresh, ...proof });
    expect(rotated.status).toBe(200);
    expect(await fixture.token({ ...refresh, ...proof })).toEqual(invalid);
    expect(await fixture.token(refresh)).toEqual(rejected);
    expect(await fixture.token({ ...refresh, ...(await signed(id)) })).toEqual(
      rotated,
    );
    expect(
      await fixture.token({
        ...refresh,
        refresh_token: rotated.body.refresh_token ?? "",
      }),
    ).toEqual(rejected);
  });

  it("checks the exact callback, resource, verifier, grant type and code deadline", async () => {
    const other = redirect + "/other";
    using fixture = createFixture({
      documents: {
        [id]: serve({ ...chatGptDocument, redirect_uris: [redirect, other] }),
      },
    });
    const fields = await fixture.grant(id, redirect);
    for (const change of [
      { resource: resource + "/" },
      { redirect_uri: other },
      { redirect_uri: redirect + "/unregistered" },
      { code_verifier: "y".repeat(43) },
      { grant_type: "refresh_token", refresh_token: fields.code },
    ])
      expect(await fixture.token({ ...fields, ...change })).toEqual(rejected);
    const exchanged = await fixture.token(fields);
    expect(exchanged.status).toBe(200);
    expect(await fixture.token(fields)).toEqual(rejected);
    const token = exchanged.body.refresh_token ?? "";
    expect(await fixture.token({ ...fields, code: token })).toEqual(rejected);
    expect(
      await fixture.token({
        grant_type: "refresh_token",
        client_id: id,
        refresh_token: token,
        resource: resource + "/",
      }),
    ).toEqual(rejected);
    const expiring = await fixture.grant(id, redirect);
    fixture.advance(fixture.tokens.authorizationCodeLifetimeMs);
    expect(await fixture.token(expiring)).toEqual(rejected);
  });
});

describe("signed CIMD clients", () => {
  it.each([
    {
      name: "an unlisted client offering only private_key_jwt",
      mode: "open" as const,
      cimd: [],
    },
    {
      name: "the listed ChatGPT client in open mode",
      mode: "open" as const,
      cimd: [chatGptTrust],
    },
    {
      name: "the listed ChatGPT client in restricted mode",
      mode: "restricted" as const,
      cimd: [chatGptTrust],
    },
  ])(
    "requires the declared signature at every token request for $name",
    async ({ mode, cimd }) => {
      using fixture = createFixture({
        mode,
        cimd,
        documents: {
          [chatGptClient]: serve(
            cimd.length
              ? chatGptDocument
              : {
                  ...chatGptDocument,
                  token_endpoint_auth_methods_supported: ["private_key_jwt"],
                },
          ),
          [chatGptJwks]: serve(jwks.RS256),
        },
      });
      const fields = await fixture.grant(chatGptClient, chatGptRedirect);
      expect(fixture.shown).toEqual([
        { clientIdHost: "chatgpt.com", declaredName: "ChatGPT" },
      ]);
      const invalid = { status: 400, body: { error: "invalid_client" } };
      expect(await fixture.token(fields)).toEqual(invalid);
      expect(
        await fixture.token({
          ...fields,
          ...(await signed(chatGptClient, "other")),
        }),
      ).toEqual(invalid);
      expect(
        await fixture.token({
          ...fields,
          ...(await signed(chatGptClient, "ES256")),
        }),
      ).toEqual(invalid);
      const exchanged = await fixture.token({
        ...fields,
        ...(await signed(chatGptClient)),
      });
      expect(exchanged.status).toBe(200);
      const refresh = {
        grant_type: "refresh_token",
        client_id: chatGptClient,
        refresh_token: exchanged.body.refresh_token ?? "",
      };
      expect(await fixture.token(refresh)).toEqual(invalid);
      // ChatGPT identifies itself through the assertion alone.
      const refreshed = await fixture.token({
        grant_type: refresh.grant_type,
        refresh_token: refresh.refresh_token,
        ...(await signed(chatGptClient)),
      });
      expect(refreshed.status).toBe(200);
      expect(fixture.metadata.reads(chatGptClient)).toBe(1);
      expect(fixture.metadata.reads(chatGptJwks)).toBe(1);
    },
  );

  it.each(["ES256", "RS256"] as const)(
    "accepts signed %s with inline keys even when none is preferred",
    async (algorithm) => {
      const document = {
        ...chatGptDocument,
        token_endpoint_auth_method: "none",
        token_endpoint_auth_signing_alg: algorithm,
        jwks_uri: undefined,
        jwks: mixedKeys(algorithm),
      };
      using fixture = createFixture({
        documents: { [chatGptClient]: serve(document) },
      });
      const unsigned = await fixture.grant(chatGptClient, chatGptRedirect);
      expect((await fixture.token(unsigned)).status).toBe(200);
      const fields = await fixture.grant(chatGptClient, chatGptRedirect);
      const reply = await fixture.token({
        ...fields,
        ...(await signed(chatGptClient, algorithm)),
      });
      expect(reply.status).toBe(200);
      const refresh = {
        grant_type: "refresh_token",
        client_id: chatGptClient,
        refresh_token: reply.body.refresh_token ?? "",
      };
      expect((await fixture.token(refresh)).body.error).toBe("invalid_grant");
      expect(
        (
          await fixture.token({
            ...refresh,
            ...(await signed(chatGptClient, algorithm)),
          })
        ).status,
      ).toBe(200);
      expect(fixture.metadata.fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["inline", "fetched"])(
    "selects %s keys by ID and algorithm and skips unusable IDs",
    async (source) => {
      const other = await exportJWK(signing.other.publicKey);
      const keys = [
        other,
        { ...other, kid: "" },
        { ...other, kid: "previous" },
        { ...other, kid: "retired" },
        { ...other, kid: "retired", alg: "RS256" },
        ...jwks.RS256.keys,
        ...jwks.ES256.keys,
      ];
      const document = {
        ...chatGptDocument,
        token_endpoint_auth_signing_alg: undefined,
        ...(source === "inline" ? { jwks_uri: undefined, jwks: { keys } } : {}),
      };
      using fixture = createFixture({
        documents: {
          [chatGptClient]: serve(document),
          [chatGptJwks]: serve({ keys }),
        },
      });
      for (const alg of ["RS256", "ES256"] as const) {
        const fields = await fixture.grant(chatGptClient, chatGptRedirect);
        const reply = await fixture.token({
          ...fields,
          ...(await signed(chatGptClient, alg)),
        });
        expect(reply.status).toBe(200);
      }
      expect(fixture.metadata.reads(chatGptJwks)).toBe(
        source === "inline" ? 0 : 1,
      );
    },
  );

  it.each(["inline", "fetched"])(
    "rejects %s sets with only missing, empty or duplicate key IDs",
    async (source) => {
      const key = await exportJWK(signing.RS256.publicKey);
      const duplicate = { ...key, kid: "current" };
      for (const { keys, reads } of [
        { keys: [key], reads: 1 },
        { keys: [{ ...key, kid: "" }], reads: 1 },
        { keys: [duplicate, { ...duplicate, alg: "RS256" }], reads: 2 },
      ]) {
        const inline = source === "inline";
        using fixture = createFixture({
          documents: {
            [chatGptClient]: serve({
              ...chatGptDocument,
              ...(inline ? { jwks_uri: undefined, jwks: { keys } } : {}),
            }),
            [chatGptJwks]: serve({ keys }),
          },
        });
        if (inline) {
          expect(
            (await fixture.authorize(chatGptClient, chatGptRedirect)).status,
          ).toBe(400);
          expect(fixture.shown).toHaveLength(0);
          expect(fixture.metadata.reads(chatGptJwks)).toBe(0);
        } else {
          const fields = await fixture.grant(chatGptClient, chatGptRedirect);
          const proof = { ...fields, ...(await signed(chatGptClient)) };
          expect(await fixture.token(proof)).toEqual({
            status: 400,
            body: { error: "invalid_client" },
          });
          expect(fixture.metadata.reads(chatGptJwks)).toBe(reads);
          fixture.metadata.documents.set(chatGptJwks, serve(jwks.RS256));
          expect((await fixture.token(proof)).status).toBe(200);
        }
      }
    },
  );

  it("rereads a key set once when only the requested ID is ambiguous", async () => {
    const key = jwks.RS256.keys[0];
    using fixture = createFixture({
      documents: {
        [chatGptClient]: serve(chatGptDocument),
        [chatGptJwks]: serve({ keys: [key, key, { ...key, kid: "previous" }] }),
      },
    });
    const fields = await fixture.grant(chatGptClient, chatGptRedirect);
    const attempt = async () =>
      fixture.token({
        ...fields,
        ...(await signed(chatGptClient, "RS256", fixture.clock())),
      });
    expect((await attempt()).body.error).toBe("invalid_client");
    expect(fixture.metadata.reads(chatGptJwks)).toBe(1);
    fixture.advance(clientMetadataLimits.keyRefreshIntervalMs);
    fixture.metadata.documents.set(chatGptJwks, serve(jwks.RS256));
    expect((await attempt()).status).toBe(200);
    expect(fixture.metadata.reads(chatGptJwks)).toBe(2);
  });

  it("keeps the signing requirement on a grant across document changes", async () => {
    using fixture = createFixture({
      documents: {
        [chatGptClient]: serve(chatGptDocument),
        [chatGptJwks]: serve(jwks.RS256),
      },
    });
    const fields = await fixture.grant(chatGptClient, chatGptRedirect);
    const reply = await fixture.token({
      ...fields,
      ...(await signed(chatGptClient)),
    });
    const refresh = {
      grant_type: "refresh_token",
      client_id: chatGptClient,
      refresh_token: reply.body.refresh_token ?? "",
    };
    fixture.advance(clientMetadataLimits.minCacheMs);
    fixture.metadata.documents.set(
      chatGptClient,
      serve({
        client_id: chatGptClient,
        client_name: "Public",
        redirect_uris: [chatGptRedirect],
      }),
    );
    expect((await fixture.token(refresh)).body.error).toBe("invalid_grant");
    fixture.advance(clientMetadataLimits.minCacheMs);
    fixture.metadata.documents.set(chatGptClient, serve(chatGptDocument));
    expect(
      (
        await fixture.token({
          ...refresh,
          ...(await signed(chatGptClient, "RS256", fixture.clock())),
        })
      ).status,
    ).toBe(200);
  });

  it("keeps unexpired assertion records and resumes once capacity is available", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gateway-assertions-"));
    const database = join(dir, "gateway.sqlite");
    try {
      using fixture = createFixture({
        database,
        cimd: [chatGptTrust],
        documents: {
          [chatGptClient]: serve(chatGptDocument),
          [chatGptJwks]: serve(jwks.RS256),
        },
      });
      const db = new DatabaseSync(database);
      try {
        db.prepare(
          `WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM ids WHERE n < 4096)
          INSERT INTO client_assertions SELECT printf('%064x', n), ? FROM ids`,
        ).run(fixture.clock() + 1000);
      } finally {
        db.close();
      }
      const fields = {
        ...(await fixture.grant(chatGptClient, chatGptRedirect)),
        ...(await signed(chatGptClient)),
      };
      expect(await fixture.token(fields)).toEqual({
        status: 503,
        body: { error: "temporarily_unavailable" },
      });
      fixture.advance(1000);
      expect((await fixture.token(fields)).status).toBe(200);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("counts assertions of listed clients, each other host and all other clients separately", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gateway-assertions-"));
    const database = join(dir, "gateway.sqlite");
    const other = "https://client.example.com/oauth/client.json";
    try {
      const expiresAt = startTime + 1000;
      const hash = (n: number) => n.toString(16).padStart(64, "0");
      const store = new SqliteConnectionStore(database);
      for (let n = 0; n < maxClientAssertionsPerHost; n++)
        store.claimClientAssertion(
          hash(n),
          expiresAt,
          startTime,
          "client.example.com",
        );
      store.close();
      // The counts survive a restart.
      using fixture = createFixture({
        database,
        cimd: [chatGptTrust],
        documents: {
          [chatGptClient]: serve(chatGptDocument),
          [chatGptJwks]: serve(jwks.RS256),
          [claudeConfidentialClient]: serve(claudeConfidentialDocument),
          [claudeJwks]: serve(jwks.ES256),
          [other]: serve({
            client_id: other,
            client_name: "Example",
            redirect_uris: ["https://client.example.com/callback"],
            token_endpoint_auth_method: "private_key_jwt",
            jwks: jwks.ES256,
          }),
        },
      });
      const status = async (
        id: string,
        redirect: string,
        key: "RS256" | "ES256",
      ) =>
        (
          await fixture.token({
            ...(await fixture.grant(id, redirect)),
            ...(await signed(id, key)),
          })
        ).status;
      expect(
        await status(other, "https://client.example.com/callback", "ES256"),
      ).toBe(503);
      expect(
        await status(claudeConfidentialClient, claudeRedirect, "ES256"),
      ).toBe(200);
      const db = new DatabaseSync(database);
      try {
        db.exec(`WITH RECURSIVE ids(n) AS (SELECT 1000 UNION ALL SELECT n + 1 FROM ids WHERE n < 5095)
          INSERT INTO client_assertions SELECT printf('%064x', n), ${expiresAt} FROM ids;
          INSERT OR IGNORE INTO client_assertion_hosts SELECT hash, hash FROM client_assertions`);
      } finally {
        db.close();
      }
      expect(
        await status(claudeConfidentialClient, claudeRedirect, "ES256"),
      ).toBe(503);
      expect(await status(chatGptClient, chatGptRedirect, "RS256")).toBe(200);
      // A recorded assertion stays recorded at the limit.
      expect(
        fixture.store.claimClientAssertion(hash(0), expiresAt, startTime),
      ).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps document reads for listed clients when other clients reach their limit", async () => {
    using fixture = createFixture({
      cimd: [chatGptTrust],
      documents: {
        [chatGptClient]: serve(chatGptDocument),
        [claudeClient]: serve(claudeDocument),
      },
    });
    for (let n = 0; n < clientMetadataLimits.fetchesPerMinute; n++)
      await fixture.token({
        grant_type: "refresh_token",
        refresh_token: "unknown",
        client_id: `https://client-${n}.example.com/client.json`,
      });
    expect((await fixture.authorize(claudeClient, claudeRedirect)).status).toBe(
      503,
    );
    expect(
      (await fixture.authorize(chatGptClient, chatGptRedirect)).status,
    ).toBe(200);
  });

  it("accepts an assertion only once", async () => {
    using fixture = createFixture({
      cimd: [chatGptTrust],
      documents: {
        [chatGptClient]: serve(chatGptDocument),
        [chatGptJwks]: serve(jwks.RS256),
      },
    });
    const fields = await fixture.grant(chatGptClient, chatGptRedirect);
    const proof = await signed(chatGptClient);
    expect(
      (
        await fixture.token({
          ...fields,
          code: "gateway_code_unknown",
          ...proof,
        })
      ).body,
    ).toEqual({ error: "invalid_grant" });
    expect((await fixture.token({ ...fields, ...proof })).body).toEqual({
      error: "invalid_client",
    });
  });

  it("verifies an ES256 client such as Claude's confidential document", async () => {
    using fixture = createFixture({
      documents: {
        [claudeConfidentialClient]: serve(claudeConfidentialDocument),
        [claudeJwks]: serve(jwks.ES256),
      },
    });
    const fields = await fixture.grant(
      claudeConfidentialClient,
      claudeRedirect,
    );
    expect((await fixture.token(fields)).body).toEqual({
      error: "invalid_client",
    });
    expect(
      (
        await fixture.token({
          ...fields,
          ...(await signed(claudeConfidentialClient, "RS256")),
        })
      ).body,
    ).toEqual({ error: "invalid_client" });
    expect(
      (
        await fixture.token({
          ...fields,
          ...(await signed(claudeConfidentialClient, "ES256")),
        })
      ).status,
    ).toBe(200);
  });

  it("keeps the operator's pinned key URL and callbacks for a listed client", async () => {
    for (const change of [
      { jwks_uri: "https://chatgpt.com/oauth/other-jwks.json" },
      {
        token_endpoint_auth_method: "none",
        token_endpoint_auth_methods_supported: ["none"],
      },
      { redirect_uris: [chatGptRedirect, "https://chatgpt.com/another"] },
    ]) {
      using fixture = createFixture({
        mode: "open",
        cimd: [chatGptTrust],
        documents: {
          [chatGptClient]: serve({ ...chatGptDocument, ...change }),
        },
      });
      const response = await fixture.authorize(chatGptClient, chatGptRedirect);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_client" });
    }
  });

  it("retries missing or invalid keys without consuming the authorization code", async () => {
    using fixture = createFixture({
      documents: {
        [chatGptClient]: serve(chatGptDocument),
        [chatGptJwks]: serve({ keys: [{}] }),
      },
    });
    const fields = await fixture.grant(chatGptClient, chatGptRedirect);
    const proof = { ...fields, ...(await signed(chatGptClient)) };
    expect((await fixture.token(proof)).body.error).toBe("invalid_client");
    fixture.metadata.documents.set(chatGptJwks, () => {
      throw new ClientMetadataUnavailable();
    });
    expect(await fixture.token(proof)).toEqual({
      status: 503,
      body: { error: "temporarily_unavailable" },
    });
    fixture.metadata.documents.set(chatGptJwks, serve(jwks.RS256));
    expect((await fixture.token(proof)).status).toBe(200);
    expect(fixture.metadata.reads(chatGptJwks)).toBe(3);
  });

  it("reads a rotated key set once and reports an unreadable key set as temporary", async () => {
    using fixture = createFixture({
      cimd: [chatGptTrust],
      documents: {
        [chatGptClient]: serve(chatGptDocument, "max-age=86400"),
        [chatGptJwks]: serve(
          { keys: [{ ...jwks.RS256.keys[0], kid: "previous" }] },
          "max-age=86400",
        ),
      },
    });
    const fields = await fixture.grant(chatGptClient, chatGptRedirect);
    const attempt = async () =>
      fixture.token({
        ...fields,
        ...(await signed(chatGptClient, "RS256", fixture.clock())),
      });
    // The stored key set is recent, so an unknown key does not cause another read.
    expect((await attempt()).body).toEqual({ error: "invalid_client" });
    expect(fixture.metadata.reads(chatGptJwks)).toBe(1);
    fixture.advance(clientMetadataLimits.keyRefreshIntervalMs);
    fixture.metadata.documents.set(chatGptJwks, () => {
      throw new ClientMetadataUnavailable();
    });
    expect(await attempt()).toEqual({
      status: 503,
      body: { error: "temporarily_unavailable" },
    });
    fixture.metadata.documents.set(chatGptJwks, serve(jwks.RS256));
    expect((await attempt()).status).toBe(200);
    expect(fixture.metadata.reads(chatGptJwks)).toBe(3);
  });
});

describe("restricted and open modes", () => {
  it("refreshes grants written by v1.7.8 and honors its exact signed pins", async () => {
    const id = "https://client.example.com/id?v=1";
    const jwksUri = "https://client.example.com/keys";
    const callback = "https://return.example.org/cb?a=%20~";
    const pin = { id, jwksUri, redirectUris: [callback] };
    const file = {
      dcr: [issuer + "/return", "http://example.org/cb"],
      cimd: [pin, pin],
    };
    const config = parseGatewayClientConfig(file, issuer);
    expect(config.mode).toBe("restricted");
    const warnings = config.warnings.join("\n");
    expect(warnings).toMatch(/cimd\[0\].*no query/);
    expect(warnings).toMatch(/cimd\[1\].*origin/);
    expect(warnings).toContain("last entry");
    expect(warnings).toContain("dcr[0]");
    expect(warnings).toContain("dcr[1]");
    expect(warnings).not.toContain(id);
    for (const mode of ["open", "restricted"]) {
      for (const invalid of [
        pin,
        { ...pin, id: "https://client.example.com/id" },
        { ...pin, redirectUris: ["https://client.example.com/cb"] },
      ])
        expect(() =>
          parseGatewayClientConfig({ mode, cimd: [invalid] }, issuer),
        ).toThrow();
    }

    const dir = await mkdtemp(join(tmpdir(), "gateway-upgrade-"));
    const database = join(dir, "gateway.sqlite");
    try {
      const db = new DatabaseSync(database);
      try {
        db.exec(
          await readFile(
            new URL("./fixtures/public-mcp-oauth-v1.7.8.sql", import.meta.url),
            "utf8",
          ),
        );
      } finally {
        db.close();
      }
      using fixture = createFixture({
        database,
        mode: config.mode,
        legacyPins: config.legacyPins,
        cimd: [...config.cimdClients],
        dcr: [...config.dcrRedirectUris],
        documents: {
          [id]: serve({
            ...chatGptDocument,
            client_id: id,
            client_name: "Example",
            jwks_uri: jwksUri,
            redirect_uris: [callback],
          }),
          [jwksUri]: serve(mixedKeys("RS256")),
        },
      });
      const refresh = {
        grant_type: "refresh_token",
        client_id: id,
        refresh_token:
          "gateway_refresh_5rvA6kQ2jCOwxoVaO6xmDPg22JN6nuZ3DvE6XDtS404",
      };
      expect((await fixture.token(refresh)).body.error).toBe("invalid_client");
      expect(
        (await fixture.token({ ...refresh, ...(await signed(id)) })).status,
      ).toBe(200);
      expect(
        (
          await fixture.token({
            grant_type: "refresh_token",
            client_id: "gateway_client_12103fa565934e4e9917af68efcfb2ec",
            refresh_token:
              "gateway_refresh_KLeie2mrYEviJyNWW5eVAHUr-0wSPKOu2R-gwVupSAY",
          })
        ).status,
      ).toBe(200);
      const fields = await fixture.grant(id, callback);
      expect(fixture.callback()?.href).toContain(callback + "&code=");
      expect(
        (await fixture.token({ ...fields, ...(await signed(id)) })).status,
      ).toBe(200);
      expect((await fixture.authorize(id, callback + "x")).status).toBe(400);
      expect(
        (await fixture.authorize(id.replace("1", "2"), callback)).status,
      ).toBe(400);
      expect(fixture.metadata.reads(id.replace("1", "2"))).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("retains v1.12.0 signed, public and DCR hashes across restarts and policy changes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gateway-oauth-"));
    const database = join(dir, "connections.sqlite");
    const signedId = chatGptClient;
    const publicId = signedId + "/public";
    const callback = chatGptRedirect;
    const documents = {
      [chatGptClient]: serve(chatGptDocument),
      [chatGptJwks]: serve(jwks.RS256),
      [publicId]: serve({ ...chatGptDocument, client_id: publicId }),
    };
    try {
      let registration: string;
      const grants = new Map<string, string>();
      const pending = new Map<string, Record<string, string>>();
      {
        using initial = createFixture({
          database,
          cimd: [chatGptTrust],
          documents: {
            ...documents,
            [publicId]: serve({
              client_id: publicId,
              client_name: "Public",
              redirect_uris: [callback],
              token_endpoint_auth_method: "none",
            }),
          },
          dcr: [claudeRedirect],
        });
        const client = initial.store.registerDcrClient(
          {
            clientName: "Public",
            redirectUris: [claudeRedirect],
          },
          1,
          initial.clock(),
        );
        if (!client) throw new Error("Missing DCR client");
        registration = client.id;
        const exchanges = vi.spyOn(initial.tokens, "exchangeCode");
        for (const id of [registration, signedId, publicId]) {
          const redirect = id === registration ? claudeRedirect : callback;
          exchanges.mockClear();
          const exchange = await initial.token({
            ...(await initial.grant(id, redirect)),
            ...(id === signedId ? await signed(id) : {}),
          });
          expect(exchange.status).toBe(200);
          // Check the HTTP response against the grant issued by the token service.
          expect(exchanges).toHaveBeenCalledOnce();
          const issued = exchanges.mock.results[0];
          if (issued?.type !== "return") throw new Error("Missing token pair");
          expect(exchange.body).toEqual(issued.value);
          grants.set(id, issued.value.refresh_token);
          pending.set(id, await initial.grant(id, redirect));
        }
      }
      // Check the old lookup format independently of the current reader.
      const before = new DatabaseSync(database, { readOnly: true });
      try {
        for (const [id, token] of grants) {
          const legacyHash = (value: string) =>
            createHash("sha256")
              .update(id === publicId ? "public-cimd\0" + value : value)
              .digest("hex");
          expect(
            before
              .prepare(
                "SELECT 1 FROM oauth_tokens JOIN oauth_families USING (authorization_id) WHERE client_id = ? AND refresh_hash = ?",
              )
              .get(id, legacyHash(token)),
          ).toBeDefined();
          expect(
            before
              .prepare(
                "SELECT 1 FROM oauth_codes WHERE client_id = ? AND hash = ?",
              )
              .get(id, legacyHash(pending.get(id)?.code ?? "")),
          ).toBeDefined();
        }
      } finally {
        before.close();
      }
      const fields = (id: string) => ({
        grant_type: "refresh_token",
        client_id: id,
        refresh_token: grants.get(id) ?? "",
      });
      {
        using restricted = createFixture({
          database,
          mode: "restricted",
          dcr: [chatGptRedirect],
        });
        for (const id of grants.keys())
          expect((await restricted.token(fields(id))).body.error).toBe(
            "invalid_client",
          );
        expect(restricted.metadata.fetch).not.toHaveBeenCalled();
      }
      {
        using restored = createFixture({
          database,
          documents,
          mode: "restricted",
          cimd: [
            [signedId, { redirectUris: new Set([callback]) }],
            [publicId, { redirectUris: new Set([callback]) }],
          ],
          dcr: [claudeRedirect],
        });
        for (const [id, code] of pending) {
          if (id !== registration) {
            for (const form of [code, fields(id)]) {
              const wrong = id === publicId ? await signed(id) : {};
              expect(
                (await restored.token({ ...form, ...wrong })).body.error,
              ).toBe("invalid_grant");
            }
          }
          expect(
            (
              await restored.token({
                ...code,
                ...(id === signedId ? await signed(id) : {}),
              })
            ).status,
          ).toBe(200);
          const reply = await restored.token({
            ...fields(id),
            ...(id === signedId ? await signed(id) : {}),
          });
          expect(reply.status).toBe(200);
          expect(reply.body.refresh_token).toBeTruthy();
          expect(reply.body.refresh_token).not.toBe(grants.get(id));
        }
      }
      const db = new DatabaseSync(database, { readOnly: true });
      try {
        expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(5);
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        // The refreshes above matched each token to its client.
        expect(
          db
            .prepare(
              "SELECT DISTINCT client_id FROM oauth_families JOIN oauth_tokens USING (authorization_id)",
            )
            .all()
            .map((row) => row.client_id)
            .sort(),
        ).toEqual([...grants.keys()].sort());
      } finally {
        db.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("accepts only listed CIMD clients in restricted mode without reading other documents", async () => {
    using fixture = createFixture({
      mode: "restricted",
      cimd: [chatGptTrust],
      documents: {
        [claudeClient]: serve(claudeDocument),
        [chatGptClient]: serve(chatGptDocument),
      },
    });
    const refused = await fixture.authorize(claudeClient, claudeRedirect);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "invalid_client" });
    expect(
      await fixture.token({
        grant_type: "refresh_token",
        client_id: claudeClient,
        refresh_token: `gateway_refresh_${"a".repeat(43)}`,
      }),
    ).toEqual({ status: 400, body: { error: "invalid_client" } });
    expect(fixture.metadata.fetch).not.toHaveBeenCalled();
    expect(
      (await fixture.authorize(chatGptClient, chatGptRedirect)).status,
    ).toBe(200);
  });

  it("lets restricted mode list an unsigned client such as Claude", async () => {
    using fixture = createFixture({
      mode: "restricted",
      cimd: [[claudeClient, { redirectUris: new Set([claudeRedirect]) }]],
      documents: {
        [claudeClient]: serve(claudeDocument),
        [claudeCodeClient]: serve(claudeCodeDocument),
      },
    });
    const fields = await fixture.grant(claudeClient, claudeRedirect);
    expect((await fixture.token(fields)).status).toBe(200);
    expect(
      (
        await fixture.authorize(
          claudeCodeClient,
          "http://127.0.0.1:5000/callback",
        )
      ).status,
    ).toBe(400);
    expect(fixture.metadata.reads(claudeCodeClient)).toBe(0);
  });

  it("advertises only registration in a DCR-only configuration", async () => {
    using fixture = createFixture({
      mode: "restricted",
      dcr: [claudeRedirect],
    });
    const discovery = await fixture.handle(
      new Request(issuer + "/.well-known/oauth-authorization-server"),
    );
    const metadata: unknown = await discovery?.json();
    expect(metadata).toMatchObject({
      registration_endpoint: issuer + "/oauth/register",
      client_id_metadata_document_supported: false,
      token_endpoint_auth_methods_supported: ["none"],
    });
    expect(metadata).not.toHaveProperty(
      "token_endpoint_auth_signing_alg_values_supported",
    );
  });

  it("requires at least one client entry in restricted mode only", () => {
    expect(() => createFixture({ mode: "restricted" })).toThrow("restricted");
    using fixture = createFixture({ mode: "open" });
    expect(fixture.shown).toEqual([]);
  });

  it("checks client and redirect hosts against the operator block list", async () => {
    using fixture = createFixture({
      blockedHosts: ["chatgpt.com", "localhost"],
      dcr: [chatGptRedirect, claudeRedirect],
      cimd: [chatGptTrust],
      documents: { [claudeCodeClient]: serve(claudeCodeDocument) },
    });
    expect(
      (await fixture.authorize(chatGptClient, chatGptRedirect)).status,
    ).toBe(400);
    expect(fixture.metadata.fetch).not.toHaveBeenCalled();
    expect(
      (
        await fixture.authorize(
          claudeCodeClient,
          "http://localhost:5100/callback",
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await fixture.authorize(
          claudeCodeClient,
          "http://127.0.0.1:5100/callback",
        )
      ).status,
    ).toBe(200);
    const response = await fixture.handle(
      post(
        "/oauth/register",
        "application/json",
        JSON.stringify({ redirect_uris: [chatGptRedirect] }),
      ),
    );
    expect(response?.status).toBe(400);
  });

  it("rechecks a code callback after restart while refresh follows the client", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gateway-policy-"));
    const database = join(dir, "gateway.sqlite");
    const callback = "http://localhost:5210/callback?x=a%20b~&x=%2f";
    const documents = {
      [claudeCodeClient]: serve({
        ...claudeCodeDocument,
        redirect_uris: [callback, "http://127.0.0.1/callback"],
      }),
    };
    try {
      let fields;
      let refresh;
      {
        using initial = createFixture({ database, documents });
        fields = await initial.grant(claudeCodeClient, callback);
        expect(initial.callback()?.href.startsWith(callback + "&code=")).toBe(
          true,
        );
        const issued = await initial.token(
          await initial.grant(claudeCodeClient, callback),
        );
        expect(issued.status).toBe(200);
        refresh = {
          client_id: claudeCodeClient,
          grant_type: "refresh_token",
          refresh_token: issued.body.refresh_token ?? "",
        };
      }
      {
        using changed = createFixture({
          database,
          documents,
          blockedHosts: ["localhost"],
        });
        expect((await changed.token(fields)).body.error).toBe("invalid_grant");
        const reply = await changed.token(refresh);
        expect(reply.status).toBe(200);
        refresh.refresh_token = reply.body.refresh_token ?? "";
      }
      using removed = createFixture({
        database,
        documents,
        blockedHosts: ["claude.ai"],
      });
      expect((await removed.token(refresh)).body.error).toBe("invalid_client");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(["code", "state", "iss", "error", "error_description", "error_uri"])(
    "refuses %s in a callback query before consent",
    async (name) => {
      const encoded = "%" + name.charCodeAt(0).toString(16) + name.slice(1);
      const callbacks = [
        claudeRedirect + "?x=1&" + name,
        "http://localhost/cb?" + encoded + "=old",
      ];
      using fixture = createFixture({
        dcr: callbacks,
        documents: {
          [claudeClient]: serve({
            ...claudeDocument,
            redirect_uris: [...callbacks, claudeRedirect],
          }),
        },
      });
      for (const callback of callbacks) {
        const registration = await fixture.handle(
          post(
            "/oauth/register",
            "application/json",
            JSON.stringify({ redirect_uris: [callback] }),
          ),
        );
        expect(registration?.status).toBe(400);
        expect((await fixture.authorize(claudeClient, callback)).status).toBe(
          400,
        );
      }
      expect(fixture.shown).toHaveLength(0);
    },
  );

  it("replaces existing response fields for a legacy pinned callback", async () => {
    const callback =
      chatGptRedirect + "?%63ode=old&code=again&state=old&iss=old";
    using fixture = createFixture({
      mode: "restricted",
      legacyPins: true,
      cimd: [
        [
          chatGptClient,
          { jwksUri: chatGptJwks, redirectUris: new Set([callback]) },
        ],
      ],
      documents: {
        [chatGptClient]: serve({
          ...chatGptDocument,
          redirect_uris: [callback],
        }),
      },
    });
    const fields = await fixture.grant(chatGptClient, callback);
    const params = fixture.callback()?.searchParams;
    expect(fields.code).toMatch(/^gateway_code_/);
    expect(params?.getAll("code")).toEqual([fields.code]);
    expect(params?.getAll("state")).toEqual(["client-state"]);
    expect(params?.getAll("iss")).toEqual([issuer]);
  });

  it("checks stored registrations against the current callback list at both endpoints", async () => {
    using fixture = createFixture({
      mode: "restricted",
      dcr: [claudeRedirect],
    });
    const previous = fixture.store.registerDcrClient(
      {
        clientName: "Previous",
        redirectUris: [chatGptRedirect],
      },
      5,
      fixture.clock(),
    );
    if (!previous) throw new Error("Missing test registration");
    expect((await fixture.authorize(previous.id, chatGptRedirect)).status).toBe(
      400,
    );
    expect(
      (
        await fixture.token({
          grant_type: "refresh_token",
          client_id: previous.id,
        })
      ).body.error,
    ).toBe("invalid_client");
    expect(fixture.store.dcrClient(previous.id)).toEqual(previous);
  });

  it("permits a registered loopback callback only when explicitly listed", async () => {
    using fixture = createFixture({ dcr: ["http://localhost/callback"] });
    const response = await fixture.handle(
      post(
        "/oauth/register",
        "application/json",
        JSON.stringify({ redirect_uris: ["http://localhost:5000/callback"] }),
      ),
    );
    expect(response?.status).toBe(201);
    const { client_id } = (await response?.json()) as { client_id: string };
    expect(
      (await fixture.authorize(client_id, "http://localhost:4000/other"))
        .status,
    ).toBe(400);
    const fields = await fixture.grant(
      client_id,
      "http://localhost:4000/callback",
    );
    expect((await fixture.token(fields)).status).toBe(200);
  });

  it("keeps dynamic registration on the operator's callback list in open mode", async () => {
    using fixture = createFixture({
      mode: "open",
      dcr: [chatGptRedirect],
      documents: {},
    });
    const register = async (body: unknown) => {
      const response = await fixture.handle(
        post("/oauth/register", "application/json", JSON.stringify(body)),
      );
      return {
        status: response?.status,
        body: (await response?.json()) as {
          client_id?: string;
          error?: string;
        },
      };
    };
    for (const redirect_uris of [
      ["https://unlisted.example.com/callback"],
      ["http://127.0.0.1:4000/callback"],
      [chatGptRedirect, "https://unlisted.example.com/callback"],
    ])
      expect(await register({ redirect_uris })).toEqual({
        status: 400,
        body: { error: "invalid_client_metadata" },
      });
    // Oversized registration bodies and names are refused.
    expect(
      await register({
        redirect_uris: [chatGptRedirect],
        client_uri: `https://chatgpt.com/${"a".repeat(dcrRegistrationLimits.bodyBytes)}`,
      }),
    ).toEqual({ status: 400, body: { error: "invalid_client_metadata" } });
    expect(
      await register({
        redirect_uris: [chatGptRedirect],
        client_name: "n".repeat(dcrRegistrationLimits.clientNameLength + 1),
      }),
    ).toEqual({ status: 400, body: { error: "invalid_client_metadata" } });
    const registered = await register({
      client_name: "ChatGPT",
      redirect_uris: [chatGptRedirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
    expect(registered.status).toBe(201);
    const clientId = registered.body.client_id ?? "";
    expect(clientId).toMatch(/^gateway_client_[a-f0-9]{32}$/);
    const fields = await fixture.grant(clientId, chatGptRedirect);
    expect(fixture.shown).toEqual([
      { clientIdHost: null, declaredName: "ChatGPT" },
    ]);
    expect((await fixture.token(fields)).status).toBe(200);
    expect(fixture.metadata.fetch).not.toHaveBeenCalled();
  });
});

describe("client identifiers and callbacks in open mode", () => {
  it.each([
    `${issuer}/oauth/client.json`,
    `${issuer}/.well-known/oauth-authorization-server`,
    "https://client.example.com/",
    "https://client.example.com/client.json?tenant=1",
    "https://client.example.com:8443/client.json",
    "https://user@client.example.com/client.json",
    "https://client.example.com/a/../client.json",
    "https://192.0.2.1/client.json",
    "http://client.example.com/client.json",
    "client.example.com/client.json",
    "gateway_client_unknown",
  ])(
    "refuses the client identifier %s without reading it",
    async (clientId) => {
      using fixture = createFixture({ documents: {} });
      const response = await fixture.authorize(
        clientId,
        "https://client.example.com/callback",
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_client" });
      expect(
        await fixture.token({
          grant_type: "authorization_code",
          client_id: clientId,
        }),
      ).toEqual({ status: 400, body: { error: "invalid_client" } });
      expect(fixture.metadata.fetch).not.toHaveBeenCalled();
    },
  );

  it("requires the document to name the requested client identifier", async () => {
    using fixture = createFixture({
      documents: {
        "https://client.example.com/client.json": serve({
          ...claudeDocument,
          redirect_uris: ["https://client.example.com/callback"],
        }),
      },
    });
    const response = await fixture.authorize(
      "https://client.example.com/client.json",
      "https://client.example.com/callback",
    );
    expect(await response.json()).toEqual({ error: "invalid_client" });
  });

  it("accepts HTTPS callbacks only on the client identifier's origin", async () => {
    const clientId = "https://client.example.com/client.json";
    const sameOrigin = "https://client.example.com/callback";
    const elsewhere = "https://collector.example.net/callback";
    using fixture = createFixture({
      documents: {
        [clientId]: serve({
          client_id: clientId,
          client_name: "Example",
          redirect_uris: [sameOrigin, elsewhere, "app.example:/callback"],
        }),
        "https://solo.example.com/client.json": serve({
          client_id: "https://solo.example.com/client.json",
          client_name: "Example",
          redirect_uris: [elsewhere],
        }),
      },
    });
    for (const redirectUri of [elsewhere, "app.example:/callback"]) {
      const response = await fixture.authorize(clientId, redirectUri);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_request" });
      // A refused request is answered directly and never redirected.
      expect(response.headers.get("Location")).toBeNull();
    }
    expect((await fixture.authorize(clientId, sameOrigin)).status).toBe(200);
    const solo = await fixture.authorize(
      "https://solo.example.com/client.json",
      elsewhere,
    );
    expect(await solo.json()).toEqual({ error: "invalid_client" });
    expect(fixture.shown).toHaveLength(1);
  });

  it("matches loopback callbacks on any port and binds the code to the port used", async () => {
    using fixture = createFixture({
      documents: { [claudeCodeClient]: serve(claudeCodeDocument) },
    });
    for (const refused of [
      "http://[::1]:53124/callback",
      "http://127.0.0.1:53124/other",
      "http://127.0.0.1:53124/callback?extra=1",
      "http://127.0.0.2:53124/callback",
      "https://127.0.0.1:53124/callback",
      "http://localhost.example.com/callback",
    ])
      expect((await fixture.authorize(claudeCodeClient, refused)).status).toBe(
        400,
      );
    expect(
      (
        await fixture.token(
          await fixture.grant(
            claudeCodeClient,
            "http://localhost:41000/callback",
          ),
        )
      ).status,
    ).toBe(200);
    const fields = await fixture.grant(
      claudeCodeClient,
      "http://127.0.0.1:53124/callback",
    );
    expect(
      (
        await fixture.token({
          ...fields,
          redirect_uri: "http://127.0.0.1:53125/callback",
        })
      ).body,
    ).toEqual({ error: "invalid_grant" });
    expect((await fixture.token(fields)).status).toBe(200);
  });
});

describe("metadata availability", () => {
  it("answers 503 for a temporary failure and never stores it", async () => {
    let available = false;
    using fixture = createFixture({
      documents: {
        [claudeClient]: () => {
          if (!available) throw new ClientMetadataUnavailable();
          return { json: claudeDocument, cacheControl: "max-age=300" };
        },
      },
    });
    const first = await fixture.authorize(claudeClient, claudeRedirect);
    expect(first.status).toBe(503);
    expect(await first.json()).toEqual({ error: "temporarily_unavailable" });
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    expect(first.headers.get("Location")).toBeNull();
    expect(
      await fixture.token({
        grant_type: "refresh_token",
        client_id: claudeClient,
        refresh_token: `gateway_refresh_${"a".repeat(43)}`,
      }),
    ).toEqual({ status: 503, body: { error: "temporarily_unavailable" } });
    expect(fixture.metadata.reads(claudeClient)).toBe(2);
    available = true;
    expect((await fixture.authorize(claudeClient, claudeRedirect)).status).toBe(
      200,
    );
    expect(fixture.metadata.reads(claudeClient)).toBe(3);
  });

  it("keeps existing grants usable while the client's server is down", async () => {
    let available = true;
    using fixture = createFixture({
      documents: {
        [claudeClient]: () => {
          if (!available) throw new ClientMetadataUnavailable();
          return { json: claudeDocument, cacheControl: "max-age=300" };
        },
      },
    });
    const { body } = await fixture.token(
      await fixture.grant(claudeClient, claudeRedirect),
    );
    available = false;
    fixture.advance(clientMetadataLimits.minCacheMs);
    const refreshed = await fixture.token({
      grant_type: "refresh_token",
      client_id: claudeClient,
      refresh_token: body.refresh_token ?? "",
    });
    expect(refreshed.status).toBe(200);
    expect(fixture.metadata.reads(claudeClient)).toBe(2);
    expect((await fixture.authorize(claudeClient, claudeRedirect)).status).toBe(
      503,
    );
    // Past the maximum age the earlier document is no longer used.
    fixture.advance(clientMetadataLimits.maxCacheMs);
    expect(
      await fixture.token({
        grant_type: "refresh_token",
        client_id: claudeClient,
        refresh_token: refreshed.body.refresh_token ?? "",
      }),
    ).toEqual({ status: 503, body: { error: "temporarily_unavailable" } });
    available = true;
    expect(
      (
        await fixture.token({
          grant_type: "refresh_token",
          client_id: claudeClient,
          refresh_token: refreshed.body.refresh_token ?? "",
        })
      ).status,
    ).toBe(200);
  });

  it("limits repeated fetches even for a configured client", async () => {
    using fixture = createFixture({ cimd: [chatGptTrust] });
    for (let i = 0; i < clientMetadataLimits.fetchesPerClientMinute; i++)
      expect(
        (await fixture.authorize(chatGptClient, chatGptRedirect)).status,
      ).toBe(400);
    expect(
      (await fixture.authorize(chatGptClient, chatGptRedirect)).status,
    ).toBe(503);
    expect(fixture.metadata.reads(chatGptClient)).toBe(
      clientMetadataLimits.fetchesPerClientMinute,
    );
  });

  it("reuses a document inside its lifetime and rereads it afterwards", async () => {
    using fixture = createFixture({
      documents: { [claudeClient]: serve(claudeDocument, "max-age=600") },
    });
    await fixture.grant(claudeClient, claudeRedirect);
    fixture.advance(599_999);
    await fixture.grant(claudeClient, claudeRedirect);
    expect(fixture.metadata.reads(claudeClient)).toBe(1);
    fixture.advance(1);
    await fixture.grant(claudeClient, claudeRedirect);
    expect(fixture.metadata.reads(claudeClient)).toBe(2);
  });

  it("answers invalid_client when the document is gone or invalid, and does not store that", async () => {
    using fixture = createFixture({ documents: {} });
    const missing = await fixture.authorize(claudeClient, claudeRedirect);
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "invalid_client" });
    fixture.metadata.documents.set(
      claudeClient,
      serve({ client_id: claudeClient }),
    );
    expect(
      await (await fixture.authorize(claudeClient, claudeRedirect)).json(),
    ).toEqual({ error: "invalid_client" });
    fixture.metadata.documents.set(claudeClient, serve(claudeDocument));
    expect((await fixture.authorize(claudeClient, claudeRedirect)).status).toBe(
      200,
    );
    expect(fixture.metadata.reads(claudeClient)).toBe(3);
  });

  it("limits how often unlisted hosts are read and answers 503 beyond that", async () => {
    using fixture = createFixture({ documents: {} });
    const statuses: number[] = [];
    for (
      let index = 0;
      index <= clientMetadataLimits.fetchesPerHostMinute;
      index += 1
    )
      statuses.push(
        (
          await fixture.authorize(
            `https://client.example.com/client-${index}.json`,
            "https://client.example.com/callback",
          )
        ).status,
      );
    expect(statuses.slice(0, -1).every((status) => status === 400)).toBe(true);
    expect(statuses.at(-1)).toBe(503);
    expect(fixture.metadata.fetch).toHaveBeenCalledTimes(
      clientMetadataLimits.fetchesPerHostMinute,
    );
  });

  it("applies the caller's authorization rate limit before any lookup", async () => {
    let allowed = true;
    using fixture = createFixture({
      documents: { [claudeClient]: serve(claudeDocument) },
      allowAuthorization: () => allowed,
    });
    expect((await fixture.authorize(claudeClient, claudeRedirect)).status).toBe(
      200,
    );
    allowed = false;
    const limited = await fixture.authorize(
      "https://another.example.com/client.json",
      "https://another.example.com/callback",
    );
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "temporarily_unavailable" });
    expect(fixture.metadata.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("consent page", () => {
  function createTestGateway(options: {
    documents: Record<string, Responder>;
    cimd?: [string, CimdClientTrust][];
    mode?: OAuthClientMode;
    pendingPerPeer?: number;
    dcr?: string[];
  }) {
    const store = new SqliteConnectionStore(":memory:");
    const key = Buffer.alloc(32, 9);
    const metadata = metadataServer(options.documents);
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
        pending: 16,
        ...(options.pendingPerPeer === undefined
          ? {}
          : { pendingPerPeer: options.pendingPerPeer }),
        maxBodyBytes: 4096,
        maxSourceBytes: 4096,
        maxResponseBytes: 4096,
        maxDownloadBytes: 4096,
        maxSockets: 2,
        concurrency: 1,
        registrations: 5,
        attempts: { perTransport: 5, perInstance: 5, total: 10 },
        timeoutMs: 1000,
      },
      clientMode: options.mode ?? "open",
      dcrRedirectUris: new Set(options.dcr ?? []),
      cimdClients: new Map(options.cimd),
      allowRegistration: () => true,
      fetchClientMetadata: metadata.fetch,
    });
    store.putVerifiedInstance({ id: "instance", publicKey: "instance-key" });
    const transport = store.addTransport("instance", {
      kind: "agent",
      publicKey: "agent-key",
    });
    const agent = {
      instanceId: "instance",
      transportId: transport.id,
      publicKey: "agent-key",
    };
    let grants = 0;
    const open = (clientId: string, redirectUri: string, headers = {}) =>
      gateway.fetch(
        new Request(
          `${issuer}/oauth/authorize?${authorizationQuery(clientId, redirectUri)}`,
          { headers },
        ),
      );
    return {
      gateway,
      store,
      metadata,
      open,
      /** Opens the consent page and returns its HTML and a way to submit it. */
      consent: async (clientId: string, redirectUri: string) => {
        const response = await open(clientId, redirectUri);
        expect(response.status).toBe(200);
        const html = await response.text();
        const flow = /name="flow" value="([^"]+)"/.exec(html)?.[1];
        const cookie = response.headers.getSetCookie()[0]?.split(";")[0];
        if (!flow || !cookie) throw new Error("Missing consent session");
        const submit = (action: string) =>
          gateway.fetch(
            new Request(`${issuer}/oauth/authorize`, {
              method: "POST",
              headers: { Origin: issuer, Cookie: cookie },
              body: new URLSearchParams({ flow, action }),
            }),
          );
        return {
          html,
          csp: response.headers.get("Content-Security-Policy") ?? "",
          submit,
          /** Completes the local pairing approval and confirms in the browser. */
          approve: async () => {
            const pairing = await submit("pair");
            const pairingCsp = pairing.headers.get("Content-Security-Policy");
            const page = await pairing.text();
            const code = connectionCode(page);
            const claim = gateway.pairing.claim(agent, "local-user", code);
            if (!claim) throw new Error("Missing pairing claim");
            gateway.pairing.approve(agent, {
              id: claim.id,
              nonce: claim.nonce,
              localProfileId: "local-user",
              localGrantId: `local-grant-${++grants}`,
              scopes: claim.scopes,
            });
            const review = await submit("status");
            return {
              callbackHost: claim.callbackHost,
              pairingCsp,
              reviewCsp: review.headers.get("Content-Security-Policy"),
              reviewHtml: await review.text(),
              approved: await submit("approve"),
            };
          },
        };
      },
      token: (fields: Record<string, string>) =>
        gateway.fetch(
          post(
            "/oauth/token",
            "application/x-www-form-urlencoded",
            new URLSearchParams({ resource, ...fields }).toString(),
          ),
        ),
      [Symbol.dispose]: () => {
        gateway.closeConnections();
        store.close();
      },
    };
  }

  it("serves only bundled web fonts and styles without a consent session", async () => {
    using fixture = createTestGateway({ documents: {} });
    for (const extension of [".css", ".woff2"]) {
      const file = publicWebFontFiles.find(({ path }) =>
        path.endsWith(extension),
      );
      if (!file) throw new Error("Missing font asset");
      const url = new URL(file.path, issuer);
      const body = await readFile(file.source);
      for (const method of ["GET", "HEAD"]) {
        const response = await fixture.gateway.fetch(
          new Request(url, { method }),
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toBe(
          extension === ".css" ? "text/css; charset=utf-8" : "font/woff2",
        );
        expect(response.headers.get("Content-Length")).toBe(
          String(body.length),
        );
        expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
        expect(response.headers.has("Set-Cookie")).toBe(false);
        if (method === "HEAD") expect(response.body).toBeNull();
        else
          expect(Buffer.from(await response.arrayBuffer()).equals(body)).toBe(
            true,
          );
      }
      expect(
        (await fixture.gateway.fetch(new Request(url, { method: "POST" })))
          .status,
      ).toBe(405);
    }
    expect(
      (
        await fixture.gateway.fetch(
          new Request(issuer + "/assets/fonts/manifest.json"),
        )
      ).status,
    ).toBe(404);
  });

  it("serves the bundled gateway icons without a consent session", async () => {
    using fixture = createTestGateway({ documents: {} });
    const png = await readFile(
      new URL(
        "../integrations/latex-renderer/assets/icon.png",
        import.meta.url,
      ),
    );
    const svg = await readFile(
      new URL("../apps/admin-web/public/favicon.svg", import.meta.url),
    );
    for (const [path, type] of [
      ["/favicon.ico", "image/vnd.microsoft.icon"],
      ["/favicon.svg", "image/svg+xml"],
      ["/favicon.png", "image/png"],
      ["/apple-touch-icon.png", "image/png"],
    ] as const) {
      const url = issuer + path;
      const get = await fixture.gateway.fetch(new Request(url));
      expect(get.status).toBe(200);
      const body = Buffer.from(await get.arrayBuffer());
      if (path === "/favicon.ico") {
        // A single 256x256, 32-bit PNG starts immediately after the directory.
        expect(body.subarray(0, 14).toString("hex")).toBe(
          "0000010001000000000001002000",
        );
        expect(body.readUInt32LE(14)).toBe(body.length - 22);
        expect(body.readUInt32LE(18)).toBe(22);
        const image = body.subarray(22);
        expect(image.subarray(0, 16)).toEqual(png.subarray(0, 16));
        expect(image.readUInt32BE(16)).toBe(256);
        expect(image.readUInt32BE(20)).toBe(256);
        expect(image.subarray(-12)).toEqual(png.subarray(-12));
      } else {
        expect(body.equals(path === "/favicon.svg" ? svg : png)).toBe(true);
      }
      const head = await fixture.gateway.fetch(
        new Request(url, { method: "HEAD" }),
      );
      expect(head.status).toBe(200);
      expect(head.body).toBeNull();
      for (const response of [get, head]) {
        expect(response.headers.get("Content-Type")).toBe(type);
        expect(response.headers.get("Content-Length")).toBe(
          String(body.length),
        );
        expect(response.headers.get("Cache-Control")).toBe(
          "public, max-age=86400",
        );
        expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
        expect(response.headers.has("Set-Cookie")).toBe(false);
        expect(response.headers.has("X-Request-Id")).toBe(true);
      }
      for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
        const denied = await fixture.gateway.fetch(
          new Request(url, { method }),
        );
        expect(denied.status).toBe(405);
        expect(denied.headers.get("Allow")).toBe("GET, HEAD");
        expect(denied.body).toBeNull();
      }
      const wrongHost = await fixture.gateway.fetch(
        new Request(url, { headers: { Host: "other.example.com" } }),
      );
      expect(wrongHost.status).toBe(400);
    }
    for (const path of [
      "/favicon.ico/",
      "/Favicon.svg",
      "/favicon%2Epng",
      "/apple-touch-icon-precomposed.png",
      "/assets/favicon.png",
      "/favicon.ico.bak",
    ]) {
      for (const method of ["GET", "HEAD"]) {
        const response = await fixture.gateway.fetch(
          new Request(issuer + path, { method }),
        );
        expect(response.status).toBe(404);
        expect(response.body).toBeNull();
      }
    }
    expect(fixture.metadata.fetch).not.toHaveBeenCalled();
  });

  it("completes portal consent, unsigned S256 exchange and refresh without reading signing keys", async () => {
    const document = {
      ...chatGptDocument,
      client_id: "https://chatgpt.com/oauth/example/client.json",
    };
    const id = document.client_id;
    const redirect = chatGptRedirect;
    const host = new URL(id).hostname;
    using fixture = createTestGateway({
      // The example configuration pins a different client on the same host.
      cimd: [chatGptTrust],
      documents: { [id]: serve(document) },
    });
    const consent = await fixture.consent(id, redirect);
    const { approved, reviewHtml, callbackHost } = await consent.approve();
    for (const page of [consent.html, reviewHtml]) {
      expect(page).toContain(`<strong>${host}</strong> is requesting access`);
      expect(page).toContain(
        `Name given by the app (not verified) <bdi>${document.client_name}</bdi>`,
      );
    }
    expect(callbackHost).toBe(host);
    expect(approved.status).toBe(303);
    const location = new URL(approved.headers.get("Location") ?? "");
    expect(location.origin + location.pathname).toBe(redirect);
    expect(location.searchParams.get("state")).toBe("client-state");
    expect(location.searchParams.get("iss")).toBe(issuer);
    const fields = {
      grant_type: "authorization_code",
      client_id: id,
      redirect_uri: redirect,
      code: location.searchParams.get("code") ?? "",
      code_verifier: verifier,
    };
    const exchange = await fixture.token(fields);
    expect(exchange.status).toBe(200);
    const first = (await exchange.json()) as { refresh_token: string };
    expect(first).toMatchObject({
      token_type: "Bearer",
      refresh_token: expect.any(String) as unknown,
    });
    const refresh = await fixture.token({
      grant_type: "refresh_token",
      client_id: id,
      refresh_token: first.refresh_token,
    });
    expect(refresh.status).toBe(200);
    const rotated = (await refresh.json()) as { refresh_token: string };
    expect(rotated.refresh_token).toMatch(/^gateway_refresh_/);
    expect(rotated.refresh_token).not.toBe(first.refresh_token);
    expect(fixture.metadata.fetch).toHaveBeenCalledTimes(1);
  });

  it("shows the client identifier host and the callback host, with the declared name as a secondary label", async () => {
    using fixture = createTestGateway({
      documents: { [claudeClient]: serve(claudeDocument) },
    });
    const consent = await fixture.consent(claudeClient, claudeRedirect);
    expect(consent.html.match(/claude\.ai/g)).toHaveLength(1);
    expect(consent.html).toContain(
      "<strong>claude.ai</strong> is requesting access, and your browser will return there after approval.",
    );
    expect(consent.html).toContain(
      "<small>Name given by the app (not verified) <bdi>Claude</bdi></small>",
    );
    expect(consent.html).not.toContain("an app on this computer");
    expect(consent.csp).toBe(
      `default-src 'none'; font-src 'self'; style-src 'self' 'sha256-${createHash("sha256").update(consentStyle).digest("base64")}'; base-uri 'none'; form-action https:; frame-ancestors 'none'`,
    );
    const { approved, reviewHtml } = await consent.approve();
    // The final confirmation repeats who receives the connection.
    expect(reviewHtml).toContain(
      "<strong>claude.ai</strong> is requesting access",
    );
    expect(approved.status).toBe(303);
    const connections = await fixture.gateway.fetch(
      new Request(issuer + "/oauth/connection", {
        headers: {
          Cookie: approved.headers.getSetCookie()[0]?.split(";")[0] ?? "",
        },
      }),
    );
    expect(await connections.text()).toContain(
      "Requested by</dt><dd><strong>claude.ai</strong>",
    );
    const location = new URL(approved.headers.get("Location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(claudeRedirect);
    expect(location.searchParams.get("iss")).toBe(issuer);
    expect(location.searchParams.get("state")).toBe("client-state");
    const token = await fixture.token({
      grant_type: "authorization_code",
      client_id: claudeClient,
      redirect_uri: claudeRedirect,
      code: location.searchParams.get("code") ?? "",
      code_verifier: verifier,
    });
    expect(token.status).toBe(200);
    expect(await token.json()).toMatchObject({
      token_type: "Bearer",
      scope: "mcp:read mcp:render",
    });
  });

  it("limits and escapes the self-declared name and never renders document URLs", async () => {
    const clientId = "https://xn--exmple-cua.example/client.json";
    const redirectUri = "https://xn--exmple-cua.example/callback";
    using fixture = createTestGateway({
      documents: {
        [clientId]: serve({
          client_id: clientId,
          client_name: `Trusted\u202e <b>App</b>\u200b ${"long ".repeat(40)}`,
          logo_uri: "https://images.example.net/logo.png",
          client_uri: "https://homepage.example.net/",
          tos_uri: "https://homepage.example.net/terms",
          redirect_uris: [redirectUri],
        }),
      },
    });
    const { html } = await fixture.consent(clientId, redirectUri);
    // The host is shown in its ASCII form.
    expect(html).toContain(
      "<strong>xn--exmple-cua.example</strong> is requesting access",
    );
    const label = /\(not verified\) <bdi>([^<]*)<\/bdi>/.exec(html)?.[1] ?? "";
    expect(label).toContain("Trusted &lt;b&gt;App&lt;/b&gt; long long");
    expect(label.endsWith("…")).toBe(true);
    expect(label).not.toMatch(/[\u202e\u200b]/);
    expect(html).not.toContain("<b>");
    expect(html).not.toMatch(
      /images\.example\.net|homepage\.example\.net|<img|<a /,
    );
  });

  it.each([4000, 80])(
    "identifies loopback port %i among several registered hosts",
    async (port) => {
      using fixture = createTestGateway({
        mode: "restricted",
        dcr: [chatGptRedirect, "http://localhost/callback"],
        documents: {},
      });
      const registration = await fixture.gateway.fetch(
        post(
          "/oauth/register",
          "application/json",
          JSON.stringify({
            client_name: "Example",
            redirect_uris: [chatGptRedirect, "http://localhost:5000/callback"],
          }),
        ),
      );
      expect(registration.status).toBe(201);
      const { client_id } = (await registration.json()) as {
        client_id: string;
      };
      const consent = await fixture.consent(
        client_id,
        `http://localhost:${port}/callback`,
      );
      expect(consent.html).toContain(`<strong>localhost:${port}</strong>`);
      const { callbackHost, approved } = await consent.approve();
      expect(callbackHost).toBe(`localhost:${port}`);
      const list = async () =>
        (
          await fixture.gateway.fetch(
            new Request(issuer + "/oauth/connection", {
              headers: {
                Cookie: approved.headers.getSetCookie()[0]?.split(";")[0] ?? "",
              },
            }),
          )
        ).text();
      const page = await list();
      expect(page).toContain(
        `<strong>localhost:${port}</strong></dd><dt>Name given by the app (not verified)</dt><dd><small><bdi>Example</bdi></small>`,
      );
      expect(page).not.toMatch(/localhost:5000|chatgpt\.com/);
      vi.spyOn(fixture.store, "authorizationClient").mockReturnValueOnce({
        id: client_id,
      });
      const earlier = await list();
      expect(earlier).toContain(
        "Registered callback hosts</dt><dd><strong>chatgpt.com, localhost</strong>",
      );
      expect(earlier).not.toContain("localhost:5000");
    },
  );

  it("shows the callback host and the declared name for a registered client", async () => {
    using fixture = createTestGateway({
      mode: "restricted",
      dcr: [chatGptRedirect],
      documents: {},
    });
    const registration = await fixture.gateway.fetch(
      post(
        "/oauth/register",
        "application/json",
        JSON.stringify({
          client_name: "ChatGPT",
          redirect_uris: [chatGptRedirect],
        }),
      ),
    );
    const { client_id: clientId } = (await registration.json()) as {
      client_id: string;
    };
    const { html, approve } = await fixture.consent(clientId, chatGptRedirect);
    expect(html).toContain(
      "<p>An app is requesting access, and your browser will return to <strong>chatgpt.com</strong> after approval.</p><p><small>Name given by the app (not verified) <bdi>ChatGPT</bdi></small></p>",
    );
    expect(html).not.toContain("Requested by");
    const { approved } = await approve();
    const list = await fixture.gateway.fetch(
      new Request(issuer + "/oauth/connection", {
        headers: {
          Cookie: approved.headers.getSetCookie()[0]?.split(";")[0] ?? "",
        },
      }),
    );
    const page = await list.text();
    expect(page).toContain("<h1>AI connections</h1>");
    expect(page).toContain(
      "After approval, returns to</dt><dd><strong>ChatGPT (chatgpt.com)</strong>",
    );
    expect(page).toContain(
      "<dt>Name given by the app (not verified)</dt><dd><small><bdi>ChatGPT</bdi></small>",
    );
    expect(page).not.toContain(clientId);
  });

  it.each([
    [
      "http://127.0.0.1:53124/callback",
      "http://127.0.0.1:53124",
      "127.0.0.1:53124",
    ],
    [
      "http://localhost:41000/callback",
      "http://localhost:41000",
      "localhost:41000",
    ],
  ])(
    "warns about a local app and lets the browser follow the loopback redirect (%s)",
    async (redirectUri, source, host) => {
      using fixture = createTestGateway({
        documents: { [claudeCodeClient]: serve(claudeCodeDocument) },
      });
      const consent = await fixture.consent(claudeCodeClient, redirectUri);
      expect(consent.html).toContain(
        `After approval, returns to</dt><dd><strong>${host}</strong>`,
      );
      expect(consent.html).toContain(
        "<p><strong>This connection goes to an app on this computer. Continue only if you started it yourself.</strong></p>",
      );
      const policy = `default-src 'none'; font-src 'self'; style-src 'self' 'sha256-${createHash("sha256").update(consentStyle).digest("base64")}'; base-uri 'none'; form-action https: ${source}; frame-ancestors 'none'`;
      expect(consent.csp).toBe(policy);
      const { approved, pairingCsp, reviewCsp, reviewHtml } =
        await consent.approve();
      // Every page that can submit the final decision allows the redirect target.
      expect(pairingCsp).toBe(policy);
      expect(reviewCsp).toBe(policy);
      expect(reviewHtml).toContain("an app on this computer");
      expect(approved.status).toBe(303);
      const location = new URL(approved.headers.get("Location") ?? "");
      expect(location.origin).toBe(source);
      expect(location.pathname).toBe("/callback");
      expect(location.searchParams.get("code")).toMatch(/^gateway_code_/);
      expect(location.searchParams.get("iss")).toBe(issuer);
      expect(
        (
          await fixture.token({
            grant_type: "authorization_code",
            client_id: claudeCodeClient,
            redirect_uri: redirectUri,
            code: location.searchParams.get("code") ?? "",
            code_verifier: verifier,
          })
        ).status,
      ).toBe(200);
    },
  );

  it("returns a refusal to the loopback callback and covers IPv6 loopback in the policy", async () => {
    const clientId = "https://client.example.com/client.json";
    using fixture = createTestGateway({
      documents: {
        [clientId]: serve({
          client_id: clientId,
          client_name: "Native",
          redirect_uris: ["http://[::1]/callback"],
        }),
      },
    });
    const consent = await fixture.consent(
      clientId,
      "http://[::1]:6000/callback",
    );
    expect(consent.csp).toContain("form-action https:;");
    expect(consent.html).toContain("<strong>[::1]:6000</strong>");
    const denied = await consent.submit("deny");
    expect(denied.status).toBe(200);
    expect(denied.headers.get("Content-Security-Policy")).toContain(
      "form-action 'none'",
    );
    const target = /content="0;url=([^"]+)"/.exec(await denied.text())?.[1];
    const location = new URL(target?.replaceAll("&amp;", "&") ?? "");
    expect(location.origin).toBe("http://[::1]:6000");
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("iss")).toBe(issuer);
  });

  it("uses the browser's language for the new consent text", async () => {
    using fixture = createTestGateway({
      documents: { [claudeCodeClient]: serve(claudeCodeDocument) },
    });
    const response = await fixture.open(
      claudeCodeClient,
      "http://127.0.0.1:5000/callback",
      { "Accept-Language": "ja" },
    );
    const html = await response.text();
    expect(html).toContain(
      "接続を要求しているアプリ</dt><dd><strong>claude.ai</strong>",
    );
    expect(html).toContain(
      "承認後の戻り先</dt><dd><strong>127.0.0.1:5000</strong>",
    );
    expect(html).toContain("アプリが申告した名前（未検証） <bdi>Claude Code");
    expect(html).toContain("このコンピューター上のアプリ");
  });

  it("limits the unfinished consent requests of one caller address", async () => {
    using fixture = createTestGateway({
      documents: { [claudeClient]: serve(claudeDocument) },
      pendingPerPeer: 2,
    });
    const from = (address: string) =>
      fixture
        .open(claudeClient, claudeRedirect, { "X-Real-IP": address })
        .then((response) => response.status);
    expect(await from("198.51.100.7")).toBe(200);
    expect(await from("198.51.100.7")).toBe(200);
    expect(await from("198.51.100.7")).toBe(503);
    expect(await from("198.51.100.8")).toBe(200);
    // Addresses in one IPv6 /64 count as one caller.
    expect(await from("2001:db8:1:2::1")).toBe(200);
    expect(await from("2001:db8:1:2:ffff::2")).toBe(200);
    expect(await from("2001:db8:1:2::3")).toBe(503);
  });
});
