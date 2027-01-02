import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  createLocalJWKSet,
  jwtVerify,
  type JSONWebKeySet,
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
import { OIDC_RECOVERY_PREFIX } from "./oidc-recovery.js";

const MAXIMUM_TOKEN_BYTES = 64 * 1024;
const MAXIMUM_JWKS_BYTES = 256 * 1024;
const MAXIMUM_EXP_SECONDS = 253_402_300_799;
const FLOW_LIFETIME_MS = 5 * 60 * 1000;
const FLOW_START_WINDOW_MS = 15 * 60 * 1000;
const MAXIMUM_FLOW_STARTS_PER_CLIENT = 20;
const MAXIMUM_FLOW_START_RATE_KEYS = 10_000;
/** How long provider answers stay in use. The provider's cache headers are
 * honoured within these bounds; the fallback applies when it sends none. */
const DISCOVERY_LIFETIME: CacheLifetimeBounds = {
  minimum: 5 * 60 * 1000,
  fallback: 60 * 60 * 1000,
  maximum: 6 * 60 * 60 * 1000,
};
const JWKS_LIFETIME: CacheLifetimeBounds = {
  minimum: 60 * 1000,
  fallback: 10 * 60 * 1000,
  // A key that the provider removed stops verifying within this time.
  maximum: 15 * 60 * 1000,
};
/** The shortest time between two key set requests caused by an ID token whose
 * key is not in the cached set. */
const JWKS_UNKNOWN_KEY_REFRESH_INTERVAL_MS = 60 * 1000;

export interface OidcClientOptions {
  issuer: string;
  clientId: string;
  clientSecret: string;
  publicOrigin: string;
  algorithms?: readonly string[] | undefined;
  fetchImpl?: typeof fetch | undefined;
  now?: (() => Date) | undefined;
  stateNamespace?: "recovery";
}

type OidcMetadata = ServerOidcMetadata;

interface OidcFlow {
  nonce: string;
  verifier: string;
  returnTo: string;
  expiresAt: number;
}

interface CacheLifetimeBounds {
  minimum: number;
  fallback: number;
  maximum: number;
}

type OidcKeySet = ReturnType<typeof createLocalJWKSet>;

interface CachedMetadata {
  value: OidcMetadata;
  expiresAt: number;
}

interface CachedKeySet {
  uri: string;
  value: OidcKeySet;
  expiresAt: number;
}

interface OidcFlowStartWindow {
  windowStartedAt: number;
  count: number;
}

/** Use independent windows for login and recovery, even on password-only hosts. */
export class OidcStartLimit {
  private readonly windows = new Map<string, OidcFlowStartWindow>();

  consume(clientAddress: string, now: number): number {
    for (const [key, window] of this.windows) {
      if (window.windowStartedAt + FLOW_START_WINDOW_MS <= now)
        this.windows.delete(key);
    }
    const key = hash(clientAddress.trim() || "unavailable");
    let window = this.windows.get(key);
    if (window === undefined) {
      if (this.windows.size >= MAXIMUM_FLOW_START_RATE_KEYS) {
        const oldest = this.windows.keys().next().value;
        if (typeof oldest === "string") this.windows.delete(oldest);
      }
      window = { windowStartedAt: now, count: 0 };
      this.windows.set(key, window);
    }
    if (window.count >= MAXIMUM_FLOW_STARTS_PER_CLIENT)
      throw new AppError(
        "OIDC_LOGIN_RATE_LIMITED",
        "Too many OIDC login attempts; try again later",
        429,
      );
    window.count += 1;
    return window.windowStartedAt + FLOW_START_WINDOW_MS;
  }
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
  private readonly statePrefix: string;
  private readonly flows = new Map<string, OidcFlow>();
  private readonly starts = new OidcStartLimit();
  private activityDeadline = 0;
  idleBlockedUntil(): number {
    return this.activityDeadline > this.now().getTime()
      ? this.activityDeadline
      : 0;
  }
  // Only successful answers are cached, each until its bounded lifetime ends.
  private cachedMetadata: CachedMetadata | undefined;
  private metadataLoad: Promise<OidcMetadata> | undefined;
  private cachedKeySet: CachedKeySet | undefined;
  private keySetLoad: { uri: string; promise: Promise<OidcKeySet> } | undefined;
  private lastKeySetRequestAt = Number.NEGATIVE_INFINITY;
  // Only the latest key set request may replace the cached set, so a late
  // answer for an earlier `jwks_uri` cannot replace a newer one.
  private keySetGeneration = 0;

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
    this.statePrefix =
      options.stateNamespace === "recovery" ? OIDC_RECOVERY_PREFIX : "";
  }

  async begin(
    returnTo = "/app/",
    clientAddress = "unavailable",
  ): Promise<OidcAuthorizationStart> {
    this.pruneFlows();
    this.activityDeadline = Math.max(
      this.activityDeadline,
      this.starts.consume(clientAddress, this.now().getTime()),
    );
    const metadata = await this.metadata();
    this.pruneFlows();
    const state = this.statePrefix + randomBytes(32).toString("base64url");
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
    strictTokenResponse?: boolean;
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
    // A recovery check cannot treat a partial response or an OAuth error
    // accompanied by an ID token as acceptance of a client credential.
    if (
      input.strictTokenResponse &&
      (tokenResponse.status !== 200 || Object.hasOwn(tokens, "error"))
    )
      throw new AppError(
        "OIDC_TOKEN_EXCHANGE_FAILED",
        "OIDC login could not be completed",
        401,
      );
    if (typeof tokens.id_token !== "string")
      throw new AppError(
        "OIDC_ID_TOKEN_MISSING",
        "OIDC login did not return an ID token",
        401,
      );
    const idToken = tokens.id_token;
    const verify = async (keys: OidcKeySet) =>
      (
        await jwtVerify(idToken, keys, {
          issuer: this.issuer,
          audience: this.clientId,
          algorithms: [...this.algorithms],
          clockTolerance: 5,
          maxTokenAge: "10m",
        })
      ).payload;
    const invalidToken = () =>
      new AppError("OIDC_ID_TOKEN_INVALID", "OIDC ID token is invalid", 401);
    // A key set request reports a provider failure itself, outside these
    // verification attempts.
    let payload: JWTPayload;
    try {
      payload = await verify(await this.signingKeys(metadata.jwks_uri));
    } catch (error) {
      if (error instanceof OidcProviderError) throw error;
      // A provider that rotated its keys signs with a key that the cached set
      // does not have yet. The set is requested again at most once per
      // interval; otherwise the token is judged with the keys already known.
      const refreshed = noMatchingKey(error)
        ? this.refreshedSigningKeys(metadata.jwks_uri)
        : undefined;
      if (refreshed === undefined) throw invalidToken();
      const keys = await refreshed;
      try {
        payload = await verify(keys);
      } catch {
        throw invalidToken();
      }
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

  private metadata(): Promise<OidcMetadata> {
    const cached = this.cachedMetadata;
    if (cached !== undefined && cached.expiresAt > this.now().getTime())
      return Promise.resolve(cached.value);
    // Concurrent logins share one request. A failure is not cached, so the
    // next login asks again; an expired document is not used after a failure.
    if (this.metadataLoad === undefined) {
      const pending = this.loadMetadata().finally(() => {
        if (this.metadataLoad === pending) this.metadataLoad = undefined;
      });
      this.metadataLoad = pending;
    }
    return this.metadataLoad;
  }

  private async loadMetadata(): Promise<OidcMetadata> {
    let headers: Headers | undefined;
    // Preserve the existing fetch injection/global transport used by token
    // and JWKS requests; setup does not replace an installation's transport.
    const fetchImpl: typeof fetch = async (input, init) => {
      const response = await this.fetchImpl(input, init);
      headers = response.headers;
      return response;
    };
    let metadata: OidcMetadata;
    try {
      metadata = await discoverServerOidcProvider(this.issuer, { fetchImpl });
    } catch (error) {
      throw new OidcProviderError("discovery", discoveryFailureKind(error));
    }
    const now = this.now().getTime();
    this.cachedMetadata = {
      value: metadata,
      expiresAt: now + cacheLifetime(headers, now, DISCOVERY_LIFETIME),
    };
    return metadata;
  }

  /** The cached key set for the current `jwks_uri`, requested again once it
   * expires or when discovery names another `jwks_uri`. */
  private signingKeys(uri: string): Promise<OidcKeySet> {
    const cached = this.cachedKeySet;
    if (
      cached !== undefined &&
      cached.uri === uri &&
      cached.expiresAt > this.now().getTime()
    )
      return Promise.resolve(cached.value);
    return this.loadSigningKeys(uri);
  }

  /** A fresh key set after an ID token named a key that the cached set does
   * not hold, or undefined while the refresh interval has not passed. */
  private refreshedSigningKeys(uri: string): Promise<OidcKeySet> | undefined {
    if (this.keySetLoad?.uri === uri) return this.keySetLoad.promise;
    if (
      this.now().getTime() - this.lastKeySetRequestAt <
      JWKS_UNKNOWN_KEY_REFRESH_INTERVAL_MS
    )
      return undefined;
    return this.loadSigningKeys(uri);
  }

  private loadSigningKeys(uri: string): Promise<OidcKeySet> {
    if (this.keySetLoad?.uri === uri) return this.keySetLoad.promise;
    this.lastKeySetRequestAt = this.now().getTime();
    this.keySetGeneration += 1;
    const promise = this.fetchSigningKeys(uri, this.keySetGeneration).finally(
      () => {
        if (this.keySetLoad?.promise === promise) this.keySetLoad = undefined;
      },
    );
    this.keySetLoad = { uri, promise };
    return promise;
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

  private async fetchSigningKeys(
    uri: string,
    generation: number,
  ): Promise<OidcKeySet> {
    // Without the provider's keys the ID token cannot be judged, so none of
    // these failures is reported as an invalid token.
    let response: Response;
    try {
      response = await this.fetchImpl(uri, {
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new OidcProviderError("jwks", requestFailureKind(error));
    }
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      throw new OidcProviderError(
        "jwks",
        temporaryStatusKind(response.status) ??
          // Another success status carries no complete key set.
          (response.ok ? "body" : "status_other"),
      );
    }
    let keySet: Record<string, unknown>;
    try {
      keySet = parseJsonObject(
        await readLimitedResponse(response, MAXIMUM_JWKS_BYTES),
        "OIDC key set",
      );
    } catch (error) {
      throw new OidcProviderError("jwks", bodyFailureKind(error));
    }
    // A JSON object that is not a key set is a complete answer, so only a
    // configuration change corrects it, like discovery metadata.
    let keys: OidcKeySet;
    try {
      if (!isKeyList(keySet.keys)) throw new Error("OIDC key set is invalid");
      keys = createLocalJWKSet({ keys: keySet.keys } as JSONWebKeySet);
    } catch {
      throw new OidcProviderError("jwks", "misconfigured");
    }
    if (generation === this.keySetGeneration) {
      const now = this.now().getTime();
      this.cachedKeySet = {
        uri,
        value: keys,
        expiresAt: now + cacheLifetime(response.headers, now, JWKS_LIFETIME),
      };
    }
    return keys;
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

function noMatchingKey(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "ERR_JWKS_NO_MATCHING_KEY"
  );
}

/** How long an answer stays in use, in milliseconds: `Cache-Control` max-age
 * (less `Age`), otherwise `Expires` (against `Date`, or the local clock without
 * it), otherwise the fallback, always within the bounds. `no-store`,
 * `no-cache`, a repeated or invalid max-age and an invalid `Expires` use the
 * minimum. `s-maxage` applies to shared caches only and is ignored. */
function cacheLifetime(
  headers: Headers | undefined,
  now: number,
  bounds: CacheLifetimeBounds,
): number {
  const directives = new Map<string, string[]>();
  for (const directive of (headers?.get("cache-control") ?? "").split(",")) {
    const match = /^\s*([a-z-]+)\s*(?:=\s*(.*?))?\s*$/iu.exec(directive);
    if (match === null) continue;
    const name = (match[1] ?? "").toLowerCase();
    const value = (match[2] ?? "").replace(/^"(.*)"$/u, "$1");
    directives.set(name, [...(directives.get(name) ?? []), value]);
  }
  let seconds: number | undefined;
  const maxAge = directives.get("max-age");
  if (directives.has("no-store") || directives.has("no-cache")) seconds = 0;
  else if (maxAge !== undefined)
    seconds =
      maxAge.length === 1 && /^\d+$/u.test(maxAge[0] ?? "")
        ? Number(maxAge[0])
        : 0;
  else {
    const expires = headers?.get("expires");
    if (expires !== null && expires !== undefined) {
      const expiresAt = Date.parse(expires);
      const date = Date.parse(headers?.get("date") ?? "");
      seconds = Number.isFinite(expiresAt)
        ? (expiresAt - (Number.isFinite(date) ? date : now)) / 1000
        : 0;
    }
  }
  const age = headers?.get("age")?.trim();
  if (seconds !== undefined && seconds > 0 && age !== undefined)
    if (/^\d+$/u.test(age)) seconds -= Number(age);
  if (seconds === undefined) return bounds.fallback;
  return Math.min(bounds.maximum, Math.max(bounds.minimum, seconds * 1000));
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
