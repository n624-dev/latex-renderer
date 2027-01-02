import {
  consentIdBytes,
  cookieSecretBytes,
} from "@latex-renderer/contracts/request-id";
import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  parsePublicMcpRequestedScopes,
  optionalMcpScope,
  prepareFontsScope,
  type RendererMcpScope,
} from "@latex-renderer/contracts";
import type { ConnectionAuthorization } from "./connections.js";
import type { CimdClient } from "./oauth-clients.js";
import {
  hasResponseParameter,
  redirectUriRegistered,
} from "./oauth-redirects.js";

export const accessTokenLifetimeMs = 10 * 60_000;
export const authorizationLifetimeMs = 30 * 86_400_000;
const tokenRefreshRetryWindowMs = 30_000;

export class RefreshRateLimit extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("OAuth refresh is temporarily unavailable");
  }
}

export interface OAuthAuthorizationRequest {
  cimdAuth?: CimdClient["authentication"];
  clientId: string;
  redirectUri: string;
  resource: string;
  codeChallenge: string;
  state: string | null;
  scopes: readonly RendererMcpScope[];
}

export interface SwitchPairingRequest {
  authorizationId: string;
  transportId: string;
  clientId: string;
  callbackHost?: string;
  resource: string;
  scopes: readonly RendererMcpScope[];
}

export interface TokenExchangeStore {
  beginConsent(
    proof: ConsentProof,
    expiresAt: number,
    now: number,
    capacity: number,
  ): boolean;
  consumeConsent(proof: ConsentProof, now: number): boolean;
  recordCode(input: {
    consent: ConsentProof;
    hash: string;
    authorizationId: string | null;
    request: OAuthAuthorizationRequest;
    approvedScopes: readonly RendererMcpScope[];
    expiresAt: number;
    now: number;
  }): ConnectionAuthorization | undefined;
  exchangeCode(input: {
    codeHash: string;
    dualCodeHash: string;
    clientId: string;
    redirectUri: string;
    resource: string;
    codeChallenge: string;
    accessHash: string;
    refreshHash: string;
    now: number;
  }): IssuedGrant | undefined;
  refresh(input: {
    oldHash: string;
    clientId: string;
    resource: string;
    accessHash: string;
    refreshHash: string;
    now: number;
    retryWindowMs: number;
    requestedScopes: readonly RendererMcpScope[] | null;
  }): IssuedGrant | undefined;
  accessAuthorization(
    hash: string,
    resource: string,
    now: number,
    limitToAccessToken?: boolean,
  ): ConnectionAuthorization | undefined;
}

export interface IssuedGrant {
  scopes: readonly RendererMcpScope[];
  accessExpiresAt: number;
}

export interface ConsentSession {
  id: string;
  browserSecret: string;
}

export interface ConsentProof {
  id: string;
  browserHash: string;
  requestHash: string;
  clientId: string;
}

export function validateOAuthAuthorizationRequest(
  parameters: URLSearchParams,
  client: { id: string; redirectUris: readonly string[] },
  resource: string,
  exact = false,
): OAuthAuthorizationRequest {
  const clientId = parameter(parameters, "client_id");
  const redirectUri = parameter(parameters, "redirect_uri");
  const codeChallenge = parameter(parameters, "code_challenge");
  const state = parameter(parameters, "state");
  const scopes = parsePublicMcpRequestedScopes(parameter(parameters, "scope"));
  if (
    clientId !== client.id ||
    !redirectUri ||
    !redirectUriRegistered(client.redirectUris, redirectUri, exact) ||
    parameter(parameters, "resource") !== resource ||
    parameter(parameters, "response_type") !== "code" ||
    parameter(parameters, "code_challenge_method") !== "S256" ||
    !codeChallenge ||
    !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) ||
    !scopes
  )
    throw new Error("Invalid OAuth authorization request");
  return { clientId, redirectUri, codeChallenge, state, resource, scopes };
}

export class GatewayOAuthTokens {
  readonly #refreshKey: Buffer;
  readonly #resource: string;

  constructor(
    readonly issuer: string,
    readonly storage: TokenExchangeStore,
    refreshKey: Uint8Array,
    readonly authorizationCodeLifetimeMs: number,
    readonly clock: () => number = Date.now,
  ) {
    const url = URL.parse(issuer);
    if (
      url === null ||
      url.protocol !== "https:" ||
      url.origin !== issuer ||
      refreshKey.byteLength !== 32 ||
      !Number.isSafeInteger(authorizationCodeLifetimeMs) ||
      authorizationCodeLifetimeMs < 1
    )
      throw new Error("Invalid public OAuth issuer or token settings");
    this.#refreshKey = Buffer.from(refreshKey);
    this.#resource = `${issuer}/mcp`;
  }

  get resource(): string {
    return this.#resource;
  }

  beginConsent(
    request: OAuthAuthorizationRequest | SwitchPairingRequest,
    limits: { lifetimeMs: number; capacity: number },
  ): ConsentSession {
    const now = this.clock();
    if (
      request.resource !== this.resource ||
      !Number.isSafeInteger(limits.lifetimeMs) ||
      limits.lifetimeMs <= 0 ||
      !Number.isSafeInteger(limits.capacity) ||
      limits.capacity <= 0
    )
      throw new Error("Invalid OAuth consent request or settings");
    const session = {
      id: randomBytes(consentIdBytes).toString("base64url"),
      browserSecret: randomBytes(cookieSecretBytes).toString("base64url"),
    };
    if (
      !this.storage.beginConsent(
        consentProof(session, request),
        now + limits.lifetimeMs,
        now,
        limits.capacity,
      )
    )
      throw new Error("OAuth consent is temporarily unavailable");
    return session;
  }

  /** Called only after the browser has confirmed its pairing or HTTPS approval. */
  completeConsent(
    session: ConsentSession,
    request: OAuthAuthorizationRequest,
    authorizationId: string,
    approvedScopes: readonly RendererMcpScope[],
    rendererChoices: readonly RendererMcpScope[] = [],
  ): URL {
    return this.completeConsentWithGrant(
      session,
      request,
      authorizationId,
      approvedScopes,
      rendererChoices,
    ).location;
  }

  completePairedConsent(
    session: ConsentSession,
    request: OAuthAuthorizationRequest,
    approvedScopes: readonly RendererMcpScope[],
  ): URL {
    return this.completePairedConsentWithGrant(session, request, approvedScopes)
      .location;
  }

  completePairedConsentWithGrant(
    session: ConsentSession,
    request: OAuthAuthorizationRequest,
    approvedScopes: readonly RendererMcpScope[],
  ): { location: URL; grant: ConnectionAuthorization } {
    return this.completeConsentWithGrant(
      session,
      request,
      null,
      approvedScopes,
    );
  }

  completeConsentWithGrant(
    session: ConsentSession,
    request: OAuthAuthorizationRequest,
    authorizationId: string | null,
    approvedScopes: readonly RendererMcpScope[],
    rendererChoices: readonly RendererMcpScope[] = [],
  ): { location: URL; grant: ConnectionAuthorization } {
    const now = this.clock();
    if (
      request.resource !== this.resource ||
      approvedScopes.length === 0 ||
      // An explicit client request is never proof of personal font consent.
      (authorizationId !== null &&
        approvedScopes.includes(prepareFontsScope) &&
        !rendererChoices.includes(prepareFontsScope)) ||
      // Only explicit Renderer choices may exceed the original
      // request. HTTPS supplies the verified token scopes. For pairing,
      // recordCode requires an exact match with the bound agent approval.
      approvedScopes.some(
        (scope) =>
          !request.scopes.includes(scope) &&
          !(
            optionalMcpScope(scope) &&
            (authorizationId === null || rendererChoices.includes(scope))
          ),
      )
    )
      throw new Error("OAuth approval exceeds the allowed scopes");
    const code = randomToken("code");
    const issued = this.storage.recordCode({
      consent: consentProof(session, request),
      hash:
        request.cimdAuth === "either"
          ? dualCodeHash(code)
          : grantHash(code, request.cimdAuth === "none"),
      authorizationId,
      request,
      approvedScopes,
      expiresAt: now + this.authorizationCodeLifetimeMs,
      now,
    });
    if (!issued) throw new Error("OAuth approval is unavailable");
    return {
      location: this.#responseLocation(request, { code }),
      grant: issued,
    };
  }

  denyConsent(
    session: ConsentSession,
    request: OAuthAuthorizationRequest,
  ): URL {
    if (
      request.resource !== this.resource ||
      !this.storage.consumeConsent(consentProof(session, request), this.clock())
    )
      throw new Error("OAuth consent is unavailable");
    return this.#responseLocation(request, { error: "access_denied" });
  }

  #responseLocation(
    request: OAuthAuthorizationRequest,
    result: { code: string } | { error: string },
  ): URL {
    const { redirectUri, state } = request;
    const params = new URLSearchParams({ ...result, iss: this.issuer });
    if (state !== null) params.set("state", state);
    // Only legacy pins can already contain response parameters.
    if (hasResponseParameter(redirectUri)) {
      const redirect = new URL(redirectUri);
      for (const [name, value] of params)
        redirect.searchParams.set(name, value);
      return redirect;
    }
    const separator = redirectUri.includes("?") ? "&" : "?";
    return new URL(redirectUri + separator + params.toString());
  }

  /** Client authentication (including CIMD signature verification) precedes exchange. */
  exchangeCode(clientId: string, form: URLSearchParams, publicCimd = false) {
    const code = parameter(form, "code"),
      codeVerifier = parameter(form, "code_verifier");
    const redirectUri = parameter(form, "redirect_uri");
    if (
      !code ||
      !validToken(code, "code") ||
      !redirectUri ||
      parameter(form, "resource") !== this.resource ||
      !codeVerifier ||
      !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)
    )
      throw invalidGrant();
    const now = this.clock(),
      access = randomToken("access"),
      refresh = randomToken("refresh");
    const granted = this.storage.exchangeCode({
      codeHash: grantHash(code, publicCimd),
      dualCodeHash: dualCodeHash(code),
      clientId,
      redirectUri,
      resource: this.resource,
      codeChallenge: createHash("sha256")
        .update(codeVerifier)
        .digest("base64url"),
      accessHash: hash(access),
      refreshHash: grantHash(refresh, publicCimd),
      now,
    });
    if (!granted) throw invalidGrant();
    return tokenResponse(access, refresh, granted, now);
  }

  refresh(clientId: string, form: URLSearchParams, publicCimd = false) {
    const oldRefresh = parameter(form, "refresh_token");
    const scope = parameter(form, "scope");
    const requestedScopes =
      scope === null ? null : parsePublicMcpRequestedScopes(scope);
    if (
      !oldRefresh ||
      !validToken(oldRefresh, "refresh") ||
      parameter(form, "resource") !== this.resource ||
      (scope !== null && requestedScopes === null)
    )
      throw invalidGrant();
    // Recompute the same reply after a lost response without persisting the
    // previous or replacement token in plaintext, even across a restart.
    const next = (kind: "access" | "refresh") =>
      `gateway_${kind}_${createHmac("sha256", this.#refreshKey)
        .update(
          JSON.stringify([
            "public-mcp-refresh-v1",
            kind,
            this.resource,
            clientId,
            oldRefresh,
          ]),
        )
        .digest("base64url")}`;
    const now = this.clock(),
      access = next("access"),
      refresh = next("refresh");
    const granted = this.storage.refresh({
      oldHash: grantHash(oldRefresh, publicCimd),
      clientId,
      resource: this.resource,
      accessHash: hash(access),
      refreshHash: grantHash(refresh, publicCimd),
      now,
      retryWindowMs: tokenRefreshRetryWindowMs,
      requestedScopes,
    });
    if (!granted) throw invalidGrant();
    return tokenResponse(access, refresh, granted, now);
  }

  authenticate(
    token: string,
    limitToAccessToken = false,
  ): ConnectionAuthorization | undefined {
    return validToken(token, "access")
      ? this.storage.accessAuthorization(
          hash(token),
          this.resource,
          this.clock(),
          limitToAccessToken,
        )
      : undefined;
  }
}

export function consentProof(
  session: ConsentSession,
  request: OAuthAuthorizationRequest | SwitchPairingRequest,
): ConsentProof {
  return {
    id: session.id,
    clientId: request.clientId,
    browserHash: hash(session.browserSecret),
    requestHash: createHmac("sha256", session.browserSecret)
      .update("latex-renderer-consent-v1\0")
      .update(
        JSON.stringify(
          "authorizationId" in request
            ? [
                "switch",
                request.authorizationId,
                request.transportId,
                request.clientId,
                request.callbackHost,
                request.resource,
                request.scopes,
              ]
            : [
                request.clientId,
                request.redirectUri,
                request.resource,
                request.codeChallenge,
                request.state,
                request.scopes,
                ...(request.cimdAuth === "either"
                  ? ["dual-cimd"]
                  : request.cimdAuth === "none"
                    ? ["public-cimd"]
                    : []),
              ],
        ),
      )
      .digest("hex"),
  };
}

function parameter(parameters: URLSearchParams, key: string): string | null {
  const values = parameters.getAll(key);
  if (values.length > 1) throw new Error("Duplicate OAuth parameter");
  return values[0] ?? null;
}

// Only a code issued for both methods can be redeemed either way. On exchange
// the selected method fixes the refresh hash for the lifetime of the family.
function dualCodeHash(code: string): string {
  return hash("dual-cimd\0" + code);
}

// Keep the existing public CIMD and signed/DCR lookup hashes, including for
// codes issued before the gateway supported both methods on one consent.
function grantHash(token: string, publicCimd = false): string {
  return hash(publicCimd ? "public-cimd\0" + token : token);
}

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

type TokenKind = "access" | "refresh" | "code";

function randomToken(kind: TokenKind): string {
  return `gateway_${kind}_${randomBytes(32).toString("base64url")}`;
}

function validToken(token: string, kind: TokenKind): boolean {
  const prefix = `gateway_${kind}_`;
  return (
    token.startsWith(prefix) &&
    /^[A-Za-z0-9_-]{43}$/.test(token.slice(prefix.length))
  );
}

function invalidGrant(): Error {
  return new Error("OAuth grant is invalid or expired");
}

function tokenResponse(
  access: string,
  refresh: string,
  grant: IssuedGrant,
  now: number,
) {
  return {
    access_token: access,
    refresh_token: refresh,
    token_type: "Bearer" as const,
    expires_in: Math.ceil((grant.accessExpiresAt - now) / 1000),
    scope: grant.scopes.join(" "),
  };
}
