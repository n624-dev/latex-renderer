import { createHash, createPublicKey, type KeyObject } from "node:crypto";
import type { SqliteConnectionStore } from "../../apps/public-mcp-gateway/src/sqlite-connections.js";
import type { ConnectionAuthorization } from "../../apps/public-mcp-gateway/src/connections.js";
import {
  type GatewayOAuthTokens,
  validateOAuthAuthorizationRequest,
} from "../../apps/public-mcp-gateway/src/oauth-tokens.js";

export function connectionCode(html: string): string {
  const groups = /class="code">(\d{4})<span>(\d{4})<\/span><\/p>/.exec(html);
  if (!groups) throw new Error("Missing grouped connection code");
  return groups.slice(1).join("");
}

export function publicGatewayBearer(
  tokens: GatewayOAuthTokens,
  auth: ConnectionAuthorization,
) {
  return publicGatewayTokenPair(tokens, auth).access_token;
}

// Code issuance records the client after createAuthorization returns.
export function publicGatewaySession(
  tokens: GatewayOAuthTokens,
  pending: ConnectionAuthorization,
  client = "test-client",
  rendererChoices?: ConnectionAuthorization["scopes"],
) {
  const pair = publicGatewayTokenPair(tokens, pending, client, rendererChoices);
  const token = pair.access_token;
  const auth = tokens.authenticate(token);
  if (!auth) throw new Error("Missing gateway authorization");
  return { auth, token, pair };
}

export function publicGatewayTokenPair(
  tokens: GatewayOAuthTokens,
  auth: ConnectionAuthorization,
  client = "test-client",
  rendererChoices?: ConnectionAuthorization["scopes"],
) {
  const redirect = "https://client.example.com/callback",
    verifier = "a".repeat(43);
  const query = new URLSearchParams({
    client_id: client,
    redirect_uri: redirect,
    resource: tokens.resource,
    scope: auth.scopes.join(" "),
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  const request = validateOAuthAuthorizationRequest(
    query,
    { id: client, redirectUris: [redirect] },
    tokens.resource,
  );
  const consent = tokens.beginConsent(request, {
    lifetimeMs: 60_000,
    capacity: 5,
  });
  const callback = tokens.completeConsent(
    consent,
    request,
    auth.id,
    auth.scopes,
    rendererChoices,
  );
  return tokens.exchangeCode(
    client,
    new URLSearchParams({
      code: callback.searchParams.get("code") ?? "",
      code_verifier: verifier,
      redirect_uri: redirect,
      resource: tokens.resource,
    }),
  );
}

export function switchToHttps(
  store: SqliteConnectionStore,
  auth: ConnectionAuthorization,
  instanceKey: KeyObject,
  scopes = auth.scopes,
) {
  const now = Date.now();
  const localProfileId = store.profile(auth.profileId)?.localProfileId;
  const publicKey = createPublicKey(instanceKey).export({ format: "jwk" }).x;
  if (!localProfileId || !publicKey)
    throw new Error("Missing Renderer identity");
  const staged = {
    id: "switch",
    authorizationId: auth.id,
    mcpUrl: "https://renderer.example.com/mcp",
    generation: 1,
    envelope: "fixture-credentials",
  };
  store.stageHttpsRevocation(staged, now + 60_000, now);
  if (
    !store.switchTransport(
      auth,
      {
        kind: "https",
        id: staged.id,
        instance: { id: auth.instanceId, publicKey },
        localProfileId,
        localGrantId: "https-grant",
        scopes,
        contactedAt: now,
      },
      now,
    )
  )
    throw new Error("HTTPS switch failed");
}
