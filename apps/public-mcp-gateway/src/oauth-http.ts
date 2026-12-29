import { readBoundedBody } from "@latex-renderer/shared/bounded-body";
import { decodeJwt, type JSONWebKeySet } from "jose";
import { rendererMcpScopes } from "@latex-renderer/contracts";
import {
  ClientMetadataCache,
  ClientMetadataFetchBudget,
  ClientMetadataUnavailable,
  clientMetadataLimits,
  createClientMetadataFetcher,
  lookupPublicDns,
  type ClientMetadataFetcher,
} from "./client-metadata.js";
import {
  allowedDcrRedirect,
  ClientAssertionCapacityReached,
  dcrRegistrationLimits,
  displayClientName,
  parseCimdDocument,
  parseClientJwks,
  parseDcrClientRegistration,
  validCimdClientId,
  verifyCimdClientAssertion,
  type CimdClient,
  type CimdClientTrust,
  type ConsentClient,
  type DcrClient,
  type DcrClientRegistration,
  type DcrClientStore,
} from "./oauth-clients.js";
import { redirectUriRegistered } from "./oauth-redirects.js";
import {
  RefreshRateLimit,
  validateOAuthAuthorizationRequest,
  type GatewayOAuthTokens,
  type OAuthAuthorizationRequest,
} from "./oauth-tokens.js";

/**
 * `open` accepts any client that publishes a valid client metadata document.
 * `restricted` accepts only the CIMD clients the operator listed. Dynamic
 * registration uses the operator's callback list in both modes.
 */
export type OAuthClientMode = "open" | "restricted";

interface OAuthHttpOptions {
  tokens: GatewayOAuthTokens;
  clients: DcrClientStore;
  clientMode: OAuthClientMode;
  legacyPins?: boolean;
  blockedHosts?: ReadonlySet<string>;
  auditClient?: (host: string) => void;
  dcrRedirectUris: ReadonlySet<string>;
  cimdClients: ReadonlyMap<string, CimdClientTrust>;
  dcrCapacity: number;
  maxBodyBytes: number;
  assertionLifetimeSeconds: number;
  allowRegistration: (request: Request) => boolean;
  allowAuthorization?: (request: Request) => boolean;
  /** `host` identifies a client that the operator did not list. */
  claimAssertion: (
    hash: string,
    expiresAt: number,
    now: number,
    host?: string,
  ) => boolean;
  showConsent: (
    request: Request,
    authorization: OAuthAuthorizationRequest,
    client: ConsentClient,
  ) => Promise<Response>;
  submitConsent: (
    request: Request,
    fields: URLSearchParams,
  ) => Promise<Response>;
  fetchMetadata?: ClientMetadataFetcher;
}

type OAuthClient = CimdClient | (DcrClient & { kind: "dcr" });

type OAuthError =
  | "invalid_request"
  | "invalid_client"
  | "invalid_client_metadata"
  | "invalid_grant"
  | "unsupported_grant_type"
  | "temporarily_unavailable";

type OAuthRefusal =
  | OAuthError
  | "unsupported_credentials"
  | "assertion_required"
  | "invalid_assertion"
  | "redirect_mismatch"
  | "code_rejected"
  | "refresh_rejected";

export interface OAuthRequestLog {
  oauthReason?: OAuthRefusal;
}

const bearerMetadataPath = "/.well-known/oauth-protected-resource/mcp";

/** OAuth HTTP entry points. The consent UI supplies its own CSRF and verified-local-approval checks. */
export function createGatewayOAuthHandler(options: OAuthHttpOptions) {
  const { tokens } = options;
  const legacy =
    options.clientMode === "restricted" && options.legacyPins === true;
  if (
    options.clientMode !== "open" &&
    !options.dcrRedirectUris.size &&
    !options.cimdClients.size
  )
    throw new Error(
      "Configure approved DCR or CIMD clients before serving restricted public OAuth",
    );
  // Clients the operator listed have their own read limits and cached copies.
  const metadataFor = (listed: boolean) => {
    const shared = {
      fetch:
        options.fetchMetadata ??
        createClientMetadataFetcher(listed ? {} : { lookup: lookupPublicDns }),
      budget: new ClientMetadataFetchBudget(tokens.clock, {
        ...clientMetadataLimits,
        concurrentFetchesPerHost: listed
          ? clientMetadataLimits.concurrentFetches
          : clientMetadataLimits.concurrentFetchesPerHost,
      }),
      clock: tokens.clock,
    };
    return {
      documents: new ClientMetadataCache<CimdClient>({
        ...shared,
        maxBytes: clientMetadataLimits.documentBytes,
        maxEntries: clientMetadataLimits.documentEntries,
        maxEntriesPerHost: listed
          ? undefined
          : clientMetadataLimits.documentsPerHost,
      }),
      keySets: new ClientMetadataCache<JSONWebKeySet>({
        ...shared,
        maxBytes: clientMetadataLimits.jwksBytes,
        maxEntries: clientMetadataLimits.jwksEntries,
        maxEntriesPerHost: listed
          ? undefined
          : clientMetadataLimits.jwksPerHost,
      }),
    };
  };
  const listedMetadata = metadataFor(true);
  const otherMetadata = metadataFor(false);
  const metadataOf = (clientId: string) =>
    options.cimdClients.has(clientId) ? listedMetadata : otherMetadata;
  const dcrRedirectUris = new Set(
    [...options.dcrRedirectUris].filter(
      (uri) => !options.blockedHosts?.has(new URL(uri).hostname),
    ),
  );
  const registrationOffered = dcrRedirectUris.size > 0;
  const cimdOffered =
    options.clientMode === "open" || options.cimdClients.size > 0;
  const authorization = {
    issuer: tokens.issuer,
    authorization_endpoint: `${tokens.issuer}/oauth/authorize`,
    token_endpoint: `${tokens.issuer}/oauth/token`,
    ...(registrationOffered
      ? { registration_endpoint: `${tokens.issuer}/oauth/register` }
      : {}),
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: cimdOffered
      ? ["none", "private_key_jwt"]
      : ["none"],
    ...(cimdOffered
      ? { token_endpoint_auth_signing_alg_values_supported: ["RS256", "ES256"] }
      : {}),
    code_challenge_methods_supported: ["S256"],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: cimdOffered,
    scopes_supported: rendererMcpScopes,
  };
  const resource = {
    resource: tokens.resource,
    authorization_servers: [tokens.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: rendererMcpScopes,
  };

  return async function handle(
    request: Request,
    log: OAuthRequestLog = {},
  ): Promise<Response | undefined> {
    function oauthError(
      error: OAuthError,
      status: number,
      reason: OAuthRefusal = error,
    ): Response {
      log.oauthReason = reason;
      return json({ error }, status);
    }

    function clientError(
      error: unknown,
      reason: OAuthRefusal = "invalid_client",
    ): Response {
      return error instanceof ClientMetadataUnavailable ||
        error instanceof ClientAssertionCapacityReached
        ? oauthError("temporarily_unavailable", 503)
        : oauthError("invalid_client", 400, reason);
    }

    const url = new URL(request.url);
    if (url.origin !== tokens.issuer) return oauthError("invalid_request", 400);
    const { pathname } = url;
    if (request.method === "GET") {
      if (pathname === "/.well-known/oauth-authorization-server")
        return json(authorization);
      if (
        pathname === bearerMetadataPath ||
        pathname === "/.well-known/oauth-protected-resource"
      )
        return json(resource);
      if (pathname === "/oauth/authorize") {
        if (options.allowAuthorization?.(request) === false)
          return oauthError("temporarily_unavailable", 429);
        let clientId: string | null;
        try {
          clientId = one(url.searchParams, "client_id");
        } catch {
          return oauthError("invalid_request", 400);
        }
        // A client that cannot be established never receives a redirect.
        let client: OAuthClient | undefined;
        try {
          client = await lookupClient(clientId);
        } catch (error) {
          return clientError(error);
        }
        if (!client) return oauthError("invalid_client", 400);
        try {
          const authorization = validateOAuthAuthorizationRequest(
            url.searchParams,
            client,
            tokens.resource,
            legacy,
          );
          const clientIdHost =
            client.kind === "cimd" ? new URL(client.id).hostname : null;
          if (clientIdHost) options.auditClient?.(clientIdHost);
          if (client.kind === "cimd")
            authorization.cimdAuth = client.authentication;
          return noStore(
            await options.showConsent(request, authorization, {
              clientIdHost,
              declaredName: displayClientName(client.clientName),
            }),
          );
        } catch {
          return oauthError("invalid_request", 400);
        }
      }
    }
    if (request.method !== "POST") return undefined;
    if (pathname === "/oauth/register") {
      if (!registrationOffered) return undefined;
      if (!options.allowRegistration(request))
        return oauthError("temporarily_unavailable", 429);
      let registration: DcrClientRegistration;
      try {
        const raw = await readBoundedBody(
          request,
          "application/json",
          Math.min(options.maxBodyBytes, dcrRegistrationLimits.bodyBytes),
        );
        registration = parseDcrClientRegistration(
          JSON.parse(raw) as unknown,
          dcrRedirectUris,
          tokens.issuer,
          legacy,
        );
      } catch {
        return oauthError("invalid_client_metadata", 400);
      }
      try {
        const now = tokens.clock();
        const client = options.clients.registerDcrClient(
          registration,
          options.dcrCapacity,
          now,
        );
        if (!client) return oauthError("temporarily_unavailable", 503);
        return json(
          {
            client_id: client.id,
            client_id_issued_at: Math.floor(now / 1000),
            client_name: client.clientName,
            redirect_uris: client.redirectUris,
            token_endpoint_auth_method: "none",
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
          },
          201,
        );
      } catch {
        return oauthError("temporarily_unavailable", 503);
      }
    }
    if (pathname === "/oauth/authorize") {
      if (request.headers.get("origin") !== tokens.issuer)
        return oauthError("invalid_request", 403);
      try {
        return noStore(
          await options.submitConsent(request, await form(request)),
        );
      } catch {
        return oauthError("invalid_request", 400);
      }
    }
    if (pathname === "/oauth/token") {
      let fields: URLSearchParams;
      let grantType: string | null;
      try {
        fields = await form(request);
        grantType = one(fields, "grant_type");
      } catch {
        return oauthError("invalid_request", 400);
      }
      if (grantType !== "authorization_code" && grantType !== "refresh_token")
        return oauthError("unsupported_grant_type", 400);
      if (request.headers.has("Authorization") || fields.has("client_secret"))
        return oauthError("invalid_client", 400, "unsupported_credentials");
      const allowStale = grantType === "refresh_token";
      // Even an empty or partial assertion selects signed authentication.
      const signed =
        fields.has("client_assertion") || fields.has("client_assertion_type");
      let client: OAuthClient | undefined;
      try {
        const assertion = one(fields, "client_assertion");
        let clientId = one(fields, "client_id");
        if (clientId === null && assertion !== null) {
          const subject = decodeJwt(assertion).sub;
          clientId = typeof subject === "string" ? subject : null;
        }
        client = await lookupClient(clientId, allowStale);
      } catch (error) {
        return clientError(error);
      }
      if (!client) return oauthError("invalid_client", 400);
      if (signed) {
        if (client.kind !== "cimd" || client.authentication === "none")
          return oauthError("invalid_client", 400, "unsupported_credentials");
        try {
          await verifyAssertion(client, fields, allowStale);
        } catch (error) {
          return clientError(error, "invalid_assertion");
        }
      } else if (
        client.kind === "cimd" &&
        client.authentication === "private_key_jwt"
      ) {
        return oauthError("invalid_client", 400, "assertion_required");
      }
      const publicCimd = client.kind === "cimd" && !signed;
      try {
        if (grantType === "refresh_token")
          return json(tokens.refresh(client.id, fields, publicCimd));
        // The store also requires this exact URI (including port) on the code.
        const callback = one(fields, "redirect_uri");
        if (
          !callback ||
          !redirectUriRegistered(client.redirectUris, callback, legacy)
        )
          return oauthError("invalid_grant", 400, "redirect_mismatch");
        return json(tokens.exchangeCode(client.id, fields, publicCimd));
      } catch (error) {
        if (error instanceof RefreshRateLimit) {
          const response = oauthError("temporarily_unavailable", 429);
          response.headers.set("Retry-After", String(error.retryAfterSeconds));
          return response;
        }
        return oauthError(
          "invalid_grant",
          400,
          grantType === "refresh_token" ? "refresh_rejected" : "code_rejected",
        );
      }
    }
    return undefined;
  };

  async function form(request: Request): Promise<URLSearchParams> {
    return new URLSearchParams(
      await readBoundedBody(
        request,
        "application/x-www-form-urlencoded",
        Math.min(options.maxBodyBytes, 32 * 1024),
      ),
    );
  }

  async function lookupClient(
    clientId: string | null,
    allowStale = false,
  ): Promise<OAuthClient | undefined> {
    if (!clientId) return undefined;
    if (/^gateway_client_[a-f0-9]{32}$/.test(clientId)) {
      const registered = options.clients.dcrClient(clientId);
      if (!registered) return undefined;
      const redirectUris = registered.redirectUris.filter((uri) =>
        allowedDcrRedirect(uri, dcrRedirectUris, tokens.issuer, legacy),
      );
      if (!redirectUris.length) return undefined;
      return { kind: "dcr", ...registered, redirectUris };
    }
    const trust = options.cimdClients.get(clientId);
    if (
      (trust === undefined && options.clientMode !== "open") ||
      !validCimdClientId(
        clientId,
        tokens.issuer,
        legacy && trust?.jwksUri !== undefined,
      ) ||
      options.blockedHosts?.has(new URL(clientId).hostname)
    )
      return undefined;
    return metadataOf(clientId).documents.get(
      clientId,
      (document) =>
        parseCimdDocument(
          clientId,
          document,
          trust,
          tokens.issuer,
          options.blockedHosts,
          legacy,
        ),
      { allowStale },
    );
  }

  async function verifyAssertion(
    client: CimdClient,
    fields: URLSearchParams,
    allowStale: boolean,
  ): Promise<void> {
    await verifyCimdClientAssertion(
      client,
      fields,
      {
        audience: authorization.token_endpoint,
        now: tokens.clock(),
        maxLifetimeSeconds: options.assertionLifetimeSeconds,
        claimAssertion: (hash, expiresAt, now) =>
          options.claimAssertion(
            hash,
            expiresAt,
            now,
            options.cimdClients.has(client.id)
              ? undefined
              : new URL(client.id).hostname,
          ),
      },
      (refresh, url) =>
        metadataOf(client.id).keySets.get(url, parseClientJwks, {
          clientId: client.id,
          allowStale,
          ...(refresh
            ? {
                refreshOlderThanMs: clientMetadataLimits.keyRefreshIntervalMs,
              }
            : {}),
        }),
    );
  }
}

function one(parameters: URLSearchParams, name: string): string | null {
  const values = parameters.getAll(name);
  if (values.length > 1) throw new Error("Duplicate OAuth parameter");
  return values[0] ?? null;
}

function noStore(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  if (!headers.has("Referrer-Policy"))
    headers.set("Referrer-Policy", "no-referrer");
  return new Response(response.body, { status: response.status, headers });
}

function json(value: unknown, status = 200): Response {
  return noStore(Response.json(value, { status }));
}
