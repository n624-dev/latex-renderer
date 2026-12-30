import { createHash, createPublicKey } from "node:crypto";
import { isIP } from "node:net";
import {
  createLocalJWKSet,
  decodeProtectedHeader,
  errors as joseErrors,
  jwtVerify,
  type JSONWebKeySet,
} from "jose";
import {
  ClientMetadataRejected,
  ClientMetadataUnavailable,
} from "./client-metadata.js";
import {
  hasResponseParameter,
  isLoopbackRedirect,
  maxRedirectUriLength,
  redirectUriRegistered,
  safeHttpsUrl,
  validHttpsRedirect,
} from "./oauth-redirects.js";

export const jwtClientAssertionType =
  "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

export class ClientAssertionCapacityReached extends Error {}

export const dcrClientRetentionMs = 7 * 86_400_000;
/** A registration that never reaches the consent page is reclaimed after this time. */
export const dcrUnusedClientRetentionMs = 86_400_000;
/**
 * `last_authorization_end` of a registration that has not reached the consent
 * page yet. Rows written by earlier releases hold 0 and keep the longer period.
 */
export const dcrClientAwaitingConsent = -1;
export const expiredConnectionRetentionMs = 7 * 86_400_000;

export interface DcrClientRegistration {
  clientName: string;
  redirectUris: string[];
}

export interface DcrClient extends DcrClientRegistration {
  id: string;
}

export interface DcrClientStore {
  registerDcrClient(
    registration: DcrClientRegistration,
    capacity: number,
    now: number,
  ): DcrClient | undefined;
  dcrClient(id: string): DcrClient | undefined;
}

/** What the consent page may say about the client that asks for access. */
export interface ConsentClient {
  /** Host of the client identifier URL. Only CIMD clients have one. */
  clientIdHost: string | null;
  /** The self-declared name, already limited for display. */
  declaredName: string | null;
}

export const dcrRegistrationLimits = {
  bodyBytes: 8192,
  redirectUris: 10,
  clientNameLength: 100,
} as const;

export function allowedDcrRedirect(
  uri: string,
  allowed: ReadonlySet<string>,
  gatewayOrigin: string,
  legacy = false,
): boolean {
  if (legacy) return allowed.has(uri) && safeHttpsUrl(uri, true);
  if (hasResponseParameter(uri)) return false;
  return isLoopbackRedirect(uri)
    ? redirectUriRegistered([...allowed], uri)
    : validHttpsRedirect(uri, gatewayOrigin) && allowed.has(uri);
}

/** Callbacks are supplied by the deployment configuration or review environment. */
export function parseDcrClientRegistration(
  body: unknown,
  allowedRedirectUris: ReadonlySet<string>,
  gatewayOrigin: string,
  legacy = false,
): DcrClientRegistration {
  if (
    !isObject(body) ||
    (body.token_endpoint_auth_method !== undefined &&
      body.token_endpoint_auth_method !== "none") ||
    (body.grant_types !== undefined && !validGrantTypes(body.grant_types)) ||
    (body.response_types !== undefined && !onlyCode(body.response_types))
  )
    throw new Error("Unsupported public OAuth client registration");
  const declared = redirectList(
    body.redirect_uris,
    dcrRegistrationLimits.redirectUris,
  );
  if (
    !declared.every((uri) =>
      allowedDcrRedirect(uri, allowedRedirectUris, gatewayOrigin, legacy),
    )
  )
    throw new Error("OAuth client redirect URI is not allowed");
  const clientName =
    body.client_name === undefined
      ? "OAuth client"
      : nonemptyString(body.client_name);
  if (Array.from(clientName).length > dcrRegistrationLimits.clientNameLength)
    throw new Error("Invalid OAuth client display name");
  // Registration metadata such as scope and client_uri does not grant access.
  return { clientName, redirectUris: [...new Set(declared)] };
}

/**
 * An operator's entry for one CIMD client. The document's callbacks must all
 * be listed. With `jwksUri` the client must declare that key set and sign its
 * token requests; without it the document decides how the client authenticates.
 */
export interface CimdClientTrust {
  redirectUris: ReadonlySet<string>;
  jwksUri?: string | undefined;
}

export type ClientAssertionAlgorithm = "RS256" | "ES256";
const assertionAlgorithms: readonly ClientAssertionAlgorithm[] = [
  "RS256",
  "ES256",
];

export interface CimdClient {
  kind: "cimd";
  id: string;
  clientName: string;
  redirectUris: readonly string[];
  /** Methods permitted by both the document and the operator. */
  authentication: "none" | "private_key_jwt" | "either";
  verificationKeys: string | JSONWebKeySet | null;
  signingAlgorithm: ClientAssertionAlgorithm | null;
}

export const maxCimdClientIdLength = 1024;
const maxCimdRedirectUris = 20;
const maxJwksKeys = 20;

/**
 * Client identifier URL rules of the CIMD draft: HTTPS, a path other than `/`,
 * no credentials, query, fragment or dot segments, compared without
 * normalisation. This gateway also requires port 443 and a DNS host name, and
 * never treats a URL on its own origin as a client.
 */
export function validCimdClientId(
  value: string,
  gatewayOrigin: string,
  legacy = false,
): boolean {
  if (legacy) return safeHttpsUrl(value, true);
  if (value.length > maxCimdClientIdLength || !safeHttpsUrl(value))
    return false;
  const url = new URL(value);
  return (
    url.pathname !== "/" &&
    !value.includes("?") &&
    url.origin !== gatewayOrigin &&
    url.hostname.length <= 253 &&
    url.hostname
      .split(".")
      .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    isIP(url.hostname.replace(/^\[|\]$/g, "")) === 0
  );
}

/**
 * Validates a fetched client metadata document. `trust` is the operator's
 * entry for this client, if any. Legacy pins retain exact HTTPS callback matching.
 */
export function parseCimdDocument(
  clientId: string,
  metadata: unknown,
  trust: CimdClientTrust | undefined,
  gatewayOrigin: string,
  blockedHosts?: ReadonlySet<string>,
  legacyPins = false,
): CimdClient {
  const keyPinned = trust?.jwksUri !== undefined;
  const legacy = legacyPins && keyPinned;
  if (
    !validCimdClientId(clientId, gatewayOrigin, legacy) ||
    !isObject(metadata) ||
    metadata.client_id !== clientId
  )
    throw new Error("Unexpected CIMD client metadata");
  const clientOrigin = new URL(clientId).origin;
  const methods = declaredAuthMethods(metadata);
  let verificationKeys: string | JSONWebKeySet | null = null;
  let signingAlgorithm: ClientAssertionAlgorithm | null = null;
  if (methods.includes("private_key_jwt")) {
    const declared = metadata.jwks_uri;
    const algorithm = metadata.token_endpoint_auth_signing_alg;
    if (algorithm !== undefined && !isAssertionAlgorithm(algorithm))
      throw new Error("Unexpected CIMD signature algorithm");
    if (metadata.jwks !== undefined) {
      if (declared !== undefined || keyPinned)
        throw new Error("Unexpected CIMD key source");
      verificationKeys = parseClientJwks(metadata.jwks, algorithm);
    } else {
      if (
        typeof declared !== "string" ||
        !safeHttpsUrl(declared, legacy) ||
        new URL(declared).origin !== clientOrigin ||
        (keyPinned && declared !== trust.jwksUri)
      )
        throw new Error("Unexpected CIMD key URL");
      verificationKeys = declared;
    }
    signingAlgorithm = isAssertionAlgorithm(algorithm) ? algorithm : null;
  } else if (keyPinned || !methods.includes("none")) {
    throw new Error("Unexpected CIMD client metadata");
  }
  // An entry with a pinned key set keeps requiring explicit grant metadata.
  if (
    (metadata.grant_types === undefined
      ? keyPinned
      : !Array.isArray(metadata.grant_types) ||
        !metadata.grant_types.every((grant) => typeof grant === "string") ||
        !metadata.grant_types.includes("authorization_code")) ||
    (metadata.response_types === undefined
      ? keyPinned
      : !onlyCode(metadata.response_types))
  )
    throw new Error("Unexpected CIMD client metadata");
  const declared = redirectList(
    metadata.redirect_uris,
    legacy ? Infinity : maxCimdRedirectUris,
    legacy,
  );
  const redirectUris = declared.filter(
    (uri) =>
      (legacy
        ? safeHttpsUrl(uri, true)
        : !hasResponseParameter(uri) &&
          (isLoopbackRedirect(uri) ||
            (validHttpsRedirect(uri, gatewayOrigin) &&
              new URL(uri).origin === clientOrigin))) &&
      !blockedHosts?.has(new URL(uri).hostname) &&
      (!trust || redirectUriRegistered([...trust.redirectUris], uri, legacy)),
  );
  if (
    !redirectUris.length ||
    (trust && redirectUris.length !== declared.length)
  )
    throw new Error("OAuth client redirect URI is not allowed");
  return {
    kind: "cimd",
    id: clientId,
    clientName: nonemptyString(metadata.client_name),
    redirectUris: [...new Set(redirectUris)],
    authentication:
      verificationKeys === null
        ? "none"
        : !keyPinned && methods.includes("none")
          ? "either"
          : "private_key_jwt",
    verificationKeys,
    signingAlgorithm,
  };
}

function applicableKey(
  key: unknown,
  required: ClientAssertionAlgorithm | undefined,
): key is JSONWebKeySet["keys"][number] {
  if (
    !isObject(key) ||
    typeof key.kty !== "string" ||
    key.kty === "oct" ||
    ["d", "p", "q", "dp", "dq", "qi", "oth", "k", "priv"].some(
      (part) => part in key,
    )
  )
    throw new Error("Invalid public key set");
  const algorithm =
    key.kty === "RSA"
      ? "RS256"
      : key.kty === "EC" && key.crv === "P-256"
        ? "ES256"
        : undefined;
  if (
    !algorithm ||
    (required !== undefined && algorithm !== required) ||
    typeof key.kid !== "string" ||
    !key.kid ||
    (key.ext !== undefined && typeof key.ext !== "boolean") ||
    (key.alg !== undefined && key.alg !== algorithm) ||
    (key.use !== undefined && key.use !== "sig") ||
    (key.key_ops !== undefined &&
      (!Array.isArray(key.key_ops) ||
        key.key_ops.length !== 1 ||
        key.key_ops[0] !== "verify"))
  )
    return false;

  const encoded = (value: unknown) =>
    typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value);
  if (
    algorithm === "RS256"
      ? !encoded(key.n) || !encoded(key.e)
      : !encoded(key.x) || !encoded(key.y)
  )
    throw new Error("Invalid public key set");
  const imported = createPublicKey({ key, format: "jwk" });
  if (
    algorithm === "RS256" &&
    (imported.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  )
    throw new Error("Invalid public key set");
  return true;
}

class AmbiguousKeySet extends ClientMetadataRejected {}

export function parseClientJwks(
  value: unknown,
  algorithm?: ClientAssertionAlgorithm,
): JSONWebKeySet {
  if (
    !isObject(value) ||
    !Array.isArray(value.keys) ||
    value.keys.length > maxJwksKeys
  )
    throw new Error("Invalid public key set");
  const candidates: unknown[] = value.keys;
  // Of the supported keys, only RSA can verify RS256 and only P-256 can
  // verify ES256, including when the key omits its optional alg field.
  const applicable = candidates.filter((key) => applicableKey(key, algorithm));
  if (!applicable.length) throw new Error("Invalid public key set");
  const keys = applicable.filter(
    (key, index) =>
      !applicable.some(
        (other, i) =>
          i !== index && other.kty === key.kty && other.kid === key.kid,
      ),
  );
  if (!keys.length) throw new AmbiguousKeySet();
  return { keys };
}

/**
 * `loadJwks(true)` asks for a newer key set when the assertion names a key
 * that the stored copy does not contain.
 */
export async function verifyCimdClientAssertion(
  client: CimdClient,
  form: URLSearchParams,
  options: {
    audience: string;
    now: number;
    maxLifetimeSeconds: number;
    claimAssertion: (hash: string, expiresAt: number, now: number) => boolean;
  },
  loadJwks: (refresh: boolean, url: string) => Promise<JSONWebKeySet>,
): Promise<void> {
  const assertions = form.getAll("client_assertion");
  const types = form.getAll("client_assertion_type");
  const identifiers = form.getAll("client_id");
  const assertion = assertions[0];
  if (
    client.verificationKeys === null ||
    assertions.length !== 1 ||
    !assertion ||
    types.length !== 1 ||
    types[0] !== jwtClientAssertionType ||
    identifiers.length > 1 ||
    (identifiers.length === 1 && identifiers[0] !== client.id)
  )
    throw new Error("OAuth client assertion is required");
  try {
    const header = decodeProtectedHeader(assertion);
    const algorithms =
      client.signingAlgorithm === null
        ? assertionAlgorithms
        : [client.signingAlgorithm];
    if (
      !algorithms.some((algorithm) => algorithm === header.alg) ||
      typeof header.kid !== "string" ||
      !header.kid
    )
      throw new Error("Invalid signature header");
    const keys = client.verificationKeys;
    const verify = async (refresh: boolean) =>
      jwtVerify(
        assertion,
        createLocalJWKSet(
          typeof keys === "string" ? await loadJwks(refresh, keys) : keys,
        ),
        {
          algorithms: [...algorithms],
          issuer: client.id,
          subject: client.id,
          audience: options.audience,
          currentDate: new Date(options.now),
          requiredClaims: ["exp"],
        },
      );
    const { payload } = await verify(false).catch((error: unknown) => {
      if (
        typeof keys === "string" &&
        (error instanceof joseErrors.JWKSNoMatchingKey ||
          error instanceof joseErrors.JWKSMultipleMatchingKeys ||
          error instanceof AmbiguousKeySet)
      )
        return verify(true);
      throw error;
    });
    const nowSeconds = Math.floor(options.now / 1000);
    if (
      !Number.isSafeInteger(options.maxLifetimeSeconds) ||
      options.maxLifetimeSeconds < 1 ||
      !Number.isSafeInteger(payload.exp) ||
      payload.exp === undefined ||
      payload.exp > nowSeconds + options.maxLifetimeSeconds ||
      (payload.iat !== undefined &&
        (!Number.isSafeInteger(payload.iat) ||
          payload.iat > nowSeconds ||
          payload.exp - payload.iat > options.maxLifetimeSeconds))
    )
      throw new Error("Invalid assertion lifetime");
    if (
      payload.jti !== undefined &&
      (typeof payload.jti !== "string" || !payload.jti)
    )
      throw new Error("Invalid assertion identifier");
    const identity =
      payload.jti === undefined ? ["jwt", assertion] : ["jti", payload.jti];
    const hash = createHash("sha256")
      .update(JSON.stringify([client.id, ...identity]))
      .digest("hex");
    if (!options.claimAssertion(hash, payload.exp * 1000, options.now))
      throw new Error("Client assertion has already been used");
  } catch (error) {
    if (
      error instanceof ClientMetadataUnavailable ||
      error instanceof ClientAssertionCapacityReached
    )
      throw error;
    throw new Error("OAuth client assertion could not be verified", {
      cause: error,
    });
  }
}

const displayNameLength = 60;

/**
 * A self-declared client name made safe to show as a secondary label: control,
 * formatting (including bidirectional and zero-width), private-use and
 * unassigned characters are removed and the result is shortened.
 */
export function displayClientName(name: string): string | null {
  const cleaned = name
    .replace(
      /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Zl}\p{Zp}]/gu,
      "",
    )
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .trim();
  if (!cleaned) return null;
  const characters = Array.from(cleaned);
  return characters.length > displayNameLength
    ? `${characters.slice(0, displayNameLength).join("").trimEnd()}…`
    : cleaned;
}

/**
 * The CIMD draft's method selection: the supported list if present, else the
 * single method, else `none`. A single method must appear in the list.
 */
function declaredAuthMethods(metadata: Record<string, unknown>): string[] {
  const supported = metadata.token_endpoint_auth_methods_supported;
  const single = metadata.token_endpoint_auth_method;
  if (
    (single !== undefined && typeof single !== "string") ||
    (supported !== undefined &&
      (!Array.isArray(supported) ||
        !supported.length ||
        !supported.every((method) => typeof method === "string") ||
        (single !== undefined && !supported.includes(single))))
  )
    throw new Error("Unexpected CIMD client metadata");
  if (supported !== undefined) return supported;
  return [single ?? "none"];
}

function isAssertionAlgorithm(
  value: unknown,
): value is ClientAssertionAlgorithm {
  return assertionAlgorithms.some((algorithm) => algorithm === value);
}

function validGrantTypes(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.includes("authorization_code") &&
    value.every(
      (method) => method === "authorization_code" || method === "refresh_token",
    )
  );
}

function onlyCode(value: unknown): boolean {
  return Array.isArray(value) && value.length === 1 && value[0] === "code";
}

function redirectList(value: unknown, limit: number, legacy = false): string[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > limit ||
    !value.every(
      (uri): uri is string =>
        typeof uri === "string" &&
        (legacy || uri.length <= maxRedirectUriLength),
    )
  )
    throw new Error("OAuth client redirect URI is not allowed");
  return value;
}

function nonemptyString(value: unknown): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error("Invalid OAuth client display name");
  for (const char of value) {
    if (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
      throw new Error("Invalid OAuth client display name");
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function registeredCallbackHosts(client: DcrClient): string {
  return [
    ...new Set(client.redirectUris.map((uri) => new URL(uri).hostname)),
  ].join(", ");
}

export function registeredClientLabel(host: string): string {
  if (host === "chatgpt.com") return "ChatGPT (chatgpt.com)";
  if (host === "claude.ai") return "Claude (claude.ai)";
  return host;
}
