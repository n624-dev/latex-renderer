import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  createRemoteJWKSet,
  customFetch,
  jwtVerify,
  type JWTPayload,
} from "jose";
import { AppError } from "@latex-renderer/shared";
import { safeLoginReturnTo as safeReturnTo } from "@latex-renderer/shared/login-redirect";
import {
  discoverServerOidcProvider,
  serverOidcDiscoveryUrl,
  serverOidcRedirectRefused,
  type ServerOidcDiscoveryFailureKind,
  type ServerOidcMetadata,
} from "@latex-renderer/server-setup-core";
import type { ExternalIdentity } from "./access.js";

const MAXIMUM_TOKEN_BYTES = 64 * 1024;
const MAXIMUM_JWKS_BYTES = 256 * 1024;
const MAXIMUM_EXP_SECONDS = 253_402_300_799;
const FLOW_LIFETIME_MS = 5 * 60 * 1000;
const FLOW_START_WINDOW_MS = 15 * 60 * 1000;
const MAXIMUM_FLOW_STARTS_PER_CLIENT = 20;
const MAXIMUM_FLOW_START_RATE_KEYS = 10_000;

export interface OidcClientOptions {
  issuer: string;
  clientId: string;
  clientSecret: string;
  publicOrigin: string;
  algorithms?: readonly string[] | undefined;
  fetchImpl?: typeof fetch | undefined;
  now?: (() => Date) | undefined;
}

type OidcMetadata = ServerOidcMetadata;

interface OidcFlow {
  nonce: string;
  verifier: string;
  returnTo: string;
  expiresAt: number;
}

interface OidcFlowStartWindow {
  windowStartedAt: number;
  count: number;
}

export interface OidcAuthorizationStart {
  authorizationUrl: string;
  state: string;
  expiresAt: string;
}

export class OidcClient {
  readonly issuer: string;
  readonly callbackUri: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly algorithms: readonly string[];
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly flows = new Map<string, OidcFlow>();
  private readonly flowStartWindows = new Map<string, OidcFlowStartWindow>();
  private activityDeadline = 0;
  idleBlockedUntil(): number {
    return this.activityDeadline > this.now().getTime()
      ? this.activityDeadline
      : 0;
  }
  private metadataPromise: Promise<OidcMetadata> | undefined;
  private jwks?: ReturnType<typeof createRemoteJWKSet>;

  constructor(options: OidcClientOptions) {
    serverOidcDiscoveryUrl(options.issuer);
    // URL validation must not change the identifier used for discovery/iss.
    this.issuer = options.issuer;
    this.clientId = bounded(options.clientId, "OIDC client id", 1, 500);
    this.clientSecret = bounded(
      options.clientSecret,
      "OIDC client secret",
      16,
      4096,
    );
    const origin = strictHttpsOrigin(options.publicOrigin, "PUBLIC_ORIGIN");
    this.callbackUri = new URL("/auth/oidc/callback", origin).toString();
    this.algorithms = options.algorithms ?? ["RS256", "ES256"];
    if (
      this.algorithms.length === 0 ||
      new Set(this.algorithms).size !== this.algorithms.length ||
      this.algorithms.some(
        (algorithm) =>
          !["RS256", "RS384", "RS512", "ES256", "ES384", "ES512"].includes(
            algorithm,
          ),
      )
    )
      throw new Error("OIDC algorithms must be an asymmetric allowlist");
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.now = options.now ?? (() => new Date());
  }

  async begin(
    returnTo = "/app/",
    clientAddress = "unavailable",
  ): Promise<OidcAuthorizationStart> {
    this.pruneFlows();
    this.consumeFlowStart(clientAddress);
    const metadata = await this.metadata();
    this.pruneFlows();
    const state = randomBytes(32).toString("base64url");
    const nonce = randomBytes(32).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const expiresAt = this.now().getTime() + FLOW_LIFETIME_MS;
    this.activityDeadline = Math.max(this.activityDeadline, expiresAt);
    this.flows.set(hash(state), {
      nonce,
      verifier,
      returnTo: safeReturnTo(returnTo),
      expiresAt,
    });
    const authorization = new URL(metadata.authorization_endpoint);
    authorization.search = new URLSearchParams({
      response_type: "code",
      client_id: this.clientId,
      redirect_uri: this.callbackUri,
      scope: "openid profile email",
      state,
      nonce,
      code_challenge: hashBase64Url(verifier),
      code_challenge_method: "S256",
    }).toString();
    return {
      authorizationUrl: authorization.toString(),
      state,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  async callback(input: {
    code: string;
    state: string;
    stateCookie: string;
  }): Promise<{ identity: ExternalIdentity; returnTo: string }> {
    if (!safeEqual(input.state, input.stateCookie))
      throw new AppError(
        "OIDC_STATE_INVALID",
        "OIDC login state is invalid or expired",
        401,
      );
    const flowKey = hash(input.state);
    const flow = this.flows.get(flowKey);
    this.flows.delete(flowKey);
    if (flow === undefined || flow.expiresAt <= this.now().getTime())
      throw new AppError(
        "OIDC_STATE_INVALID",
        "OIDC login state is invalid or expired",
        401,
      );
    const metadata = await this.metadata();
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: bounded(input.code, "OIDC authorization code", 1, 4096),
      redirect_uri: this.callbackUri,
      client_id: this.clientId,
      code_verifier: flow.verifier,
    });
    // A provider that cannot be reached, times out or answers with a
    // temporary error has not judged the login. Only its explicit refusal of
    // the exchange is reported as a rejected login.
    let tokenResponse: Response;
    try {
      tokenResponse = await this.fetchImpl(metadata.token_endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        headers: {
          Accept: "application/json",
          Authorization: `Basic ${Buffer.from(
            `${formComponent(this.clientId)}:${formComponent(this.clientSecret)}`,
          ).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      });
    } catch (error) {
      throw new OidcProviderError("token", requestFailureKind(error));
    }
    if (!tokenResponse.ok) {
      const temporary = temporaryStatusKind(tokenResponse.status);
      throw temporary
        ? new OidcProviderError("token", temporary)
        : new AppError(
            "OIDC_TOKEN_EXCHANGE_FAILED",
            "OIDC login could not be completed",
            401,
          );
    }
    let tokens: Record<string, unknown>;
    try {
      tokens = parseJsonObject(
        await readLimitedResponse(tokenResponse, MAXIMUM_TOKEN_BYTES),
        "OIDC token response",
      );
    } catch (error) {
      throw new OidcProviderError("token", bodyFailureKind(error));
    }
    if (typeof tokens.id_token !== "string")
      throw new AppError(
        "OIDC_ID_TOKEN_MISSING",
        "OIDC login did not return an ID token",
        401,
      );
    this.jwks ??= createRemoteJWKSet(new URL(metadata.jwks_uri), {
      [customFetch]: this.boundedJwksFetch(),
      timeoutDuration: 10_000,
    });
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(tokens.id_token, this.jwks, {
        issuer: this.issuer,
        audience: this.clientId,
        algorithms: [...this.algorithms],
        clockTolerance: 5,
        maxTokenAge: "10m",
      }));
    } catch (error) {
      // The key set request reports a provider failure itself.
      if (error instanceof OidcProviderError) throw error;
      throw new AppError(
        "OIDC_ID_TOKEN_INVALID",
        "OIDC ID token is invalid",
        401,
      );
    }
    if (
      typeof payload.sub !== "string" ||
      payload.sub.length === 0 ||
      payload.sub.length > 500 ||
      hasControlCharacters(payload.sub) ||
      typeof payload.nonce !== "string" ||
      !safeEqual(payload.nonce, flow.nonce) ||
      typeof payload.exp !== "number" ||
      !Number.isSafeInteger(payload.exp) ||
      payload.exp <= 0 ||
      payload.exp > MAXIMUM_EXP_SECONDS ||
      (Array.isArray(payload.aud) &&
        payload.aud.length > 1 &&
        payload.azp !== this.clientId)
    )
      throw new AppError(
        "OIDC_ID_TOKEN_INVALID",
        "OIDC ID token is invalid",
        401,
      );
    const name = optionalClaim(payload.name, 500);
    const preferredUsername = optionalClaim(payload.preferred_username, 500);
    const email =
      payload.email_verified === true
        ? optionalClaim(payload.email, 320)
        : undefined;
    return {
      identity: {
        provider: "oidc",
        issuer: this.issuer,
        subject: payload.sub,
        ...(name ? { name } : {}),
        ...(preferredUsername ? { preferredUsername } : {}),
        ...(email ? { email } : {}),
        expiresAt: new Date(payload.exp * 1000).toISOString(),
        payload,
      },
      returnTo: flow.returnTo,
    };
  }

  private async metadata(): Promise<OidcMetadata> {
    if (this.metadataPromise === undefined) {
      const pending = this.loadMetadata();
      this.metadataPromise = pending;
      try {
        return await pending;
      } catch (error) {
        // Discovery failures are commonly transient. Do not permanently
        // poison this process with a rejected promise.
        if (this.metadataPromise === pending) this.metadataPromise = undefined;
        throw error;
      }
    }
    return this.metadataPromise;
  }

  private async loadMetadata(): Promise<OidcMetadata> {
    try {
      return await discoverServerOidcProvider(
        this.issuer,
        // Preserve the existing fetch injection/global transport used by token
        // and JWKS requests; setup does not replace an installation's transport.
        { fetchImpl: this.fetchImpl },
      );
    } catch (error) {
      throw new OidcProviderError("discovery", discoveryFailureKind(error));
    }
  }

  private pruneFlows(): void {
    const now = this.now().getTime();
    for (const [key, flow] of this.flows)
      if (flow.expiresAt <= now) this.flows.delete(key);
    if (this.flows.size >= 1_000)
      throw new AppError(
        "OIDC_LOGIN_BUSY",
        "Too many OIDC login attempts are pending",
        503,
      );
  }

  private consumeFlowStart(clientAddress: string): void {
    const now = this.now().getTime();
    for (const [key, window] of this.flowStartWindows) {
      if (window.windowStartedAt + FLOW_START_WINDOW_MS <= now)
        this.flowStartWindows.delete(key);
    }
    const key = hash(clientAddress.trim() || "unavailable");
    let window = this.flowStartWindows.get(key);
    if (window === undefined) {
      if (this.flowStartWindows.size >= MAXIMUM_FLOW_START_RATE_KEYS) {
        const oldest = this.flowStartWindows.keys().next().value;
        if (typeof oldest === "string") this.flowStartWindows.delete(oldest);
      }
      window = { windowStartedAt: now, count: 0 };
      this.flowStartWindows.set(key, window);
      this.activityDeadline = Math.max(
        this.activityDeadline,
        now + FLOW_START_WINDOW_MS,
      );
    }
    if (window.count >= MAXIMUM_FLOW_STARTS_PER_CLIENT)
      throw new AppError(
        "OIDC_LOGIN_RATE_LIMITED",
        "Too many OIDC login attempts; try again later",
        429,
      );
    window.count += 1;
  }

  private boundedJwksFetch(): typeof fetch {
    return async (input, init) => {
      const timeout = AbortSignal.timeout(10_000);
      const signal = init?.signal
        ? AbortSignal.any([init.signal, timeout])
        : timeout;
      // Without the provider's keys the ID token cannot be judged, so none of
      // these failures is reported as an invalid token.
      let response: Response;
      try {
        response = await this.fetchImpl(input, {
          ...init,
          redirect: "error",
          signal,
        });
      } catch (error) {
        throw new OidcProviderError("jwks", requestFailureKind(error));
      }
      if (response.status !== 200)
        throw new OidcProviderError(
          "jwks",
          temporaryStatusKind(response.status) ??
            // Another success status carries no complete key set.
            (response.ok ? "body" : "status_other"),
        );
      let body: string;
      let keys: unknown;
      try {
        body = await readLimitedResponse(response, MAXIMUM_JWKS_BYTES);
        keys = parseJsonObject(body, "OIDC key set").keys;
      } catch (error) {
        throw new OidcProviderError("jwks", bodyFailureKind(error));
      }
      // A JSON object that is not a key set is a complete answer, so only a
      // configuration change corrects it, like discovery metadata.
      if (!isKeyList(keys))
        throw new OidcProviderError("jwks", "misconfigured");
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }
}

export { safeReturnTo };

export type OidcProviderFailureStage = "discovery" | "token" | "jwks";
export type OidcProviderFailureKind = ServerOidcDiscoveryFailureKind;

const PROVIDER_FAILURE_KINDS: readonly string[] = [
  "transport",
  "timeout",
  "status_5xx",
  "status_408",
  "status_429",
  "status_other",
  "body",
  "misconfigured",
] satisfies OidcProviderFailureKind[];

/** A login that the provider prevented before it judged the user. A provider
 * that could not answer is reported as temporarily unavailable; an answer
 * that only a configuration change can correct is reported separately. The
 * stage and kind are fixed categories for the server log. They hold no URL,
 * response content or credential and are not part of the HTTP response. */
export class OidcProviderError extends AppError {
  constructor(
    readonly stage: OidcProviderFailureStage,
    readonly kind: OidcProviderFailureKind,
  ) {
    const permanent = kind === "misconfigured" || kind === "status_other";
    // A failed attempt has used up its login state, so the user signs in again.
    super(
      permanent ? "OIDC_PROVIDER_MISCONFIGURED" : "OIDC_PROVIDER_UNAVAILABLE",
      permanent
        ? "OIDC login is unavailable; its configuration needs review"
        : "OIDC login is temporarily unavailable; sign in again later",
      permanent ? 500 : 503,
    );
  }
}

function temporaryStatusKind(
  status: number,
): OidcProviderFailureKind | undefined {
  if (status >= 500) return "status_5xx";
  if (status === 408) return "status_408";
  if (status === 429) return "status_429";
  return undefined;
}

function timedOut(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

function requestFailureKind(error: unknown): OidcProviderFailureKind {
  if (timedOut(error)) return "timeout";
  // A redirecting endpoint needs a configuration change, like another status.
  return serverOidcRedirectRefused(error) ? "status_other" : "transport";
}

function bodyFailureKind(error: unknown): OidcProviderFailureKind {
  return timedOut(error) ? "timeout" : "body";
}

function discoveryFailureKind(error: unknown): OidcProviderFailureKind {
  const kind: unknown =
    error instanceof Error && "kind" in error ? error.kind : undefined;
  return typeof kind === "string" && PROVIDER_FAILURE_KINDS.includes(kind)
    ? (kind as OidcProviderFailureKind)
    : "misconfigured";
}

function isKeyList(keys: unknown): boolean {
  return (
    Array.isArray(keys) &&
    keys.every(
      (key) => key !== null && typeof key === "object" && !Array.isArray(key),
    )
  );
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function strictHttpsOrigin(value: string, label: string): string {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  )
    throw new Error(`${label} must be an exact HTTPS origin`);
  return url.origin;
}

function bounded(
  value: string,
  label: string,
  minimum: number,
  maximum: number,
) {
  if (value.length < minimum || value.length > maximum)
    throw new Error(`${label} length is invalid`);
  return value;
}

function optionalClaim(value: unknown, maximum: number): string | undefined {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximum &&
    !hasControlCharacters(value)
    ? value
    : undefined;
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function hashBase64Url(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

function formComponent(value: string): string {
  return new URLSearchParams({ value }).toString().slice("value=".length);
}

async function readLimitedResponse(
  response: Response,
  maximum: number,
): Promise<string> {
  const declared = response.headers.get("Content-Length");
  if (declared !== null && Number(declared) > maximum)
    throw new Error("OIDC response is too large");
  if (response.body === null) throw new Error("OIDC response body is missing");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maximum) {
      await reader.cancel();
      throw new Error("OIDC response is too large");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(body);
}

function parseJsonObject(text: string, label: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} is not a JSON object`);
  return value as Record<string, unknown>;
}
