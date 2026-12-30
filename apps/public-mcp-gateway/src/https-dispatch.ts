import type {
  OfflineFontRoute,
  OfflineFontRevoke,
} from "./font-relay-transport.js";
import { currentGatewayRequestId } from "./request-context.js";
import { randomBytes } from "node:crypto";
import {
  rendererMcpToolPolicies,
  prepareFontsScope,
  rendererRelayIdentityMessage,
  rendererRelayIdentityProofSchema,
  rendererRelayOperationPath,
  rendererRelayPublicIdentityPath,
  rendererRelayRevokePath,
  rendererRelayVersion,
  rendererRelayDownloadPath,
  type RendererRelayDownloadRequest,
} from "@latex-renderer/contracts";
import { verifySignature } from "./agent-enrollment-proof.js";
import type {
  ConnectionStore,
  ConnectionTransport,
  HttpsRevocation,
} from "./connections.js";
import {
  HttpsCredentialKeys,
  type HttpsCredentials,
} from "./https-credential-keys.js";
import {
  HttpsAcceptanceExpired,
  HttpsResponseError,
  requestHttpsJson,
  type HttpsJsonClient,
} from "./https-json.js";
import {
  asRendererTool,
  DispatchFailure,
  type DispatchTransport,
} from "./renderer-dispatch.js";
import type { RendererHttpsConnection } from "./renderer-https-discovery.js";
import { RendererHttpsOAuth } from "./renderer-https-oauth.js";

export async function verifyHttpsRenderer(
  issuer: string,
  credentials: HttpsCredentials,
  limits: {
    maxResponseBytes: number;
    signal: AbortSignal;
  },
  request: HttpsJsonClient = requestHttpsJson,
) {
  const nonce = randomBytes(32).toString("base64url");
  const out = await request({
    url: new URL(rendererRelayPublicIdentityPath, issuer),
    trustedOrigin: issuer,
    bearer: credentials.accessToken,
    body: { contentType: "application/json", text: JSON.stringify({ nonce }) },
    ...limits,
  });
  const proof = rendererRelayIdentityProofSchema.safeParse(out);
  if (!proof.success) throw new DispatchFailure("renderer_upgrade_required");
  if (
    !verifySignature(
      proof.data.instance.publicKey,
      proof.data.signature,
      rendererRelayIdentityMessage(issuer, nonce, proof.data),
    )
  )
    throw new DispatchFailure("renderer_unavailable");
  return proof.data;
}

export function createHttpsDispatch(options: {
  store: ConnectionStore;
  keys: HttpsCredentialKeys;
  maxResponseBytes: number;
  ordinaryBytes?: number;
  timeoutMs: number;
  request?: HttpsJsonClient;
  clock?: () => number;
  monotonicClock?: () => number;
}) {
  const request = options.request ?? requestHttpsJson;
  const clock = options.clock ?? Date.now;
  const monotonicClock = options.monotonicClock ?? (() => performance.now());
  type CredentialSnapshot = {
    credentials: HttpsCredentials;
    generation: number;
    envelope: string;
  };
  // A refresh completed after the route closed may only serve revocation.
  type RefreshOutcome = CredentialSnapshot & { stored: boolean };
  const refreshes = new Map<string, Promise<RefreshOutcome>>();

  async function credentialsFor(
    id: string,
    connection: RendererHttpsConnection,
    localGrantId?: string,
    rejectedAccessToken?: string,
    revoking = false,
    detached?: HttpsRevocation,
    requiredValidityMs = 0,
  ): Promise<CredentialSnapshot> {
    const stored =
      detached ?? options.store.httpsCredentials(id, clock(), localGrantId);
    if (!stored) throw new DispatchFailure("reauthentication_required");
    const credentials = options.keys.open(id, stored.envelope);
    // A later HTTPS route for the same authorization starts at generation one.
    const refreshKey = stored.envelope;
    let refreshed = refreshes.get(refreshKey);
    // A revocation follows a refresh already in flight, so that it is sent
    // with the tokens the Renderer currently accepts.
    const usable = () =>
      credentials.expiresAt > clock() &&
      credentials.accessToken !== rejectedAccessToken;
    if (
      usable() &&
      (credentials.expiresAt > clock() + requiredValidityMs ||
        credentials.refreshToken === null) &&
      !(revoking && refreshed)
    )
      return { credentials, ...stored };
    if (!refreshed) {
      refreshed = (async () => {
        try {
          if (credentials.refreshToken === null)
            throw new DispatchFailure("reauthentication_required");
          const client = new RendererHttpsOAuth(
            connection,
            options.ordinaryBytes ?? options.maxResponseBytes,
            request,
            clock,
          );
          const renewed = await client.refresh(
            credentials,
            AbortSignal.timeout(options.timeoutMs),
          );
          const envelope = options.keys.seal(id, renewed);
          return {
            credentials: renewed,
            envelope,
            generation: stored.generation + 1,
            stored:
              !detached &&
              options.store.replaceHttpsCredentials(
                id,
                envelope,
                stored.generation,
                clock(),
                stored.envelope,
              ),
          };
        } catch (error) {
          if (
            (error instanceof HttpsResponseError &&
              error.oauthError !== undefined) ||
            (error instanceof DispatchFailure &&
              error.code === "reauthentication_required")
          ) {
            if (!detached)
              options.store.requireReauthentication(
                id,
                stored.generation,
                stored.envelope,
              );
            throw new DispatchFailure("reauthentication_required");
          }
          throw error;
        }
      })().finally(() => refreshes.delete(refreshKey));
      refreshes.set(refreshKey, refreshed);
    }
    const outcome = await refreshed.catch((error: unknown) => {
      // An early renewal that could not finish leaves the current token valid.
      if (
        requiredValidityMs > 0 &&
        !(error instanceof DispatchFailure) &&
        usable()
      )
        return { credentials, ...stored, stored: true };
      throw error;
    });
    if (detached)
      options.store.refreshHttpsRevocation(detached, outcome.envelope);
    if (!outcome.stored && !revoking)
      throw new DispatchFailure("connection_revoked");
    return outcome;
  }

  async function retryReadAfterUnauthorized(
    id: string,
    connection: RendererHttpsConnection,
    localGrantId: string,
    rejectedAccessToken: string,
    call: (credentials: HttpsCredentials) => Promise<unknown>,
    readOnly: boolean,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const renewed = await credentialsFor(
      id,
      connection,
      localGrantId,
      rejectedAccessToken,
    ).catch((error: unknown) => {
      if (error instanceof DispatchFailure) throw error;
      throw new DispatchFailure(
        readOnly ? "connection_offline" : "outcome_unknown",
      );
    });
    if (!readOnly) throw new DispatchFailure("outcome_unknown");
    signal.throwIfAborted();
    try {
      return await call(renewed.credentials);
    } catch (error) {
      if (!(error instanceof HttpsResponseError) || error.status !== 401)
        throw error;
      options.store.requireReauthentication(
        id,
        renewed.generation,
        renewed.envelope,
      );
      throw new DispatchFailure("reauthentication_required");
    }
  }

  return {
    offlineFontRoute(
      authorizationId: string,
      grant: string,
      mcpUrl: string,
    ): OfflineFontRoute | undefined {
      if (request === requestHttpsJson) return;
      const stored = options.store.httpsCredentials(
        authorizationId,
        clock(),
        grant,
      );
      if (
        !stored ||
        !Number.isSafeInteger(stored.generation) ||
        stored.generation < 1
      )
        return;
      const { expiresAt } = options.keys.open(authorizationId, stored.envelope);
      return {
        connectionId: String(stored.generation),
        source: { kind: "https", authorizationId, mcpUrl, ...stored },
        current() {
          const live = options.store.httpsCredentials(
            authorizationId,
            clock(),
            grant,
          );
          return (
            expiresAt > clock() &&
            live?.generation === stored.generation &&
            live.envelope === stored.envelope &&
            !refreshes.has(stored.envelope)
          );
        },
      };
    },
    async dispatch({
      offlineFont,
      authorization,
      transport,
      operation,
      signal,
      reply,
      remainingMs = options.timeoutMs,
    }: Parameters<DispatchTransport>[0]) {
      if (transport.endpoint.kind !== "https")
        throw new DispatchFailure("invalid_operation");
      const connection = connectionFor(transport.endpoint.mcpUrl);
      remainingMs = Math.min(remainingMs, options.timeoutMs);
      const expiresAt = monotonicClock() + remainingMs;
      const acceptance = {
        before: clock() + remainingMs,
        remainingMs: () => Math.ceil(expiresAt - monotonicClock()),
      };
      const timeout = AbortSignal.timeout(remainingMs);
      const requestSignal = AbortSignal.any([signal, timeout]);
      const tool =
        operation.method === "tools/call"
          ? asRendererTool(operation.name)
          : undefined;
      const policy = tool ? rendererMcpToolPolicies[tool] : undefined;
      const probe =
        operation.method === "tools/call" &&
        operation.name === "check_renderer_availability";
      const scope = probe ? null : policy ? policy.scope : "mcp:read";
      const readOnly =
        probe ||
        operation.method === "resources/read" ||
        policy?.replay === "read";
      let credentials: HttpsCredentials;
      try {
        requestSignal.throwIfAborted();
        if (offlineFont) {
          const stored = options.store.httpsCredentials(
            authorization.id,
            clock(),
            authorization.localGrantId,
          );
          if (request === requestHttpsJson || !stored)
            throw new DispatchFailure("connection_revoked");
          credentials = options.keys.open(authorization.id, stored.envelope);
          if (
            credentials.expiresAt <= clock() ||
            refreshes.has(stored.envelope)
          )
            throw new DispatchFailure("connection_revoked");
          offlineFont.check(
            {
              kind: "https",
              mcpUrl: transport.endpoint.mcpUrl,
              authorizationId: authorization.id,
              ...stored,
            },
            credentials.scopes,
          );
        } else
          ({ credentials } = await credentialsFor(
            authorization.id,
            connection,
            authorization.localGrantId,
            undefined,
            false,
            undefined,
            // A write is not repeated after a 401, so its token must stay valid
            // for as long as the Renderer may accept the request.
            readOnly ? 0 : remainingMs,
          ));
        requestSignal.throwIfAborted();
      } catch (error) {
        if (error instanceof DispatchFailure) throw error;
        if (timeout.aborted) throw new DispatchFailure("operation_expired");
        throw new DispatchFailure("connection_offline");
      }
      const call = async (current: HttpsCredentials) => {
        if (acceptance.remainingMs() <= 0)
          throw new DispatchFailure("operation_expired");
        const scopes = authorization.scopes.filter((value) =>
          current.scopes.includes(value),
        );
        if (scopes.length === 0 || (scope && !scopes.includes(scope)))
          throw new DispatchFailure("insufficient_scope");
        let maintenance: boolean | undefined;
        const result = await request({
          url: new URL(rendererRelayOperationPath, connection.issuer),
          trustedOrigin: connection.issuer,
          bearer: current.accessToken,
          maxResponseBytes: options.maxResponseBytes,
          reply,
          acceptance,
          signal: requestSignal,
          onMaintenance: (active) => {
            maintenance = active;
          },
          body: {
            contentType: "application/json",
            text: JSON.stringify({
              version: rendererRelayVersion,
              instanceId: authorization.instanceId,
              grant: authorization.localGrantId,
              scopes,
              operation,
              ...(offlineFont?.fontRpcId && {
                fontRpcId: offlineFont.fontRpcId,
              }),
            }),
          },
        }).catch((error: unknown) => {
          if (error instanceof HttpsAcceptanceExpired)
            throw new DispatchFailure("operation_expired");
          // Older relays reject this validated lookup as an unknown operation.
          if (
            error instanceof HttpsResponseError &&
            (error.status === 404 ||
              (error.status === 400 && tool === "get_source_attachment_status"))
          )
            throw new DispatchFailure("renderer_upgrade_required");
          if (error instanceof HttpsResponseError && error.status === 403)
            throw new DispatchFailure("insufficient_scope");
          throw error;
        });
        if (offlineFont) requestSignal.throwIfAborted();
        recordHttpsContact(options.store, transport.id, clock(), maintenance);
        if (offlineFont) return result;
        // A refresh may have narrowed the downstream token even on a peer
        // that predates scope reporting in availability replies.
        if (
          probe &&
          result &&
          typeof result === "object" &&
          "available" in result &&
          result.available === true
        ) {
          const reported =
            "scopes" in result
              ? result.scopes
              : scopes.filter((scope) => scope !== prepareFontsScope);
          return {
            ...result,
            scopes: scopes.filter(
              (scope) => Array.isArray(reported) && reported.includes(scope),
            ),
          };
        }
        return result;
      };
      try {
        return await call(credentials);
      } catch (error) {
        if (
          !offlineFont &&
          error instanceof HttpsResponseError &&
          error.status === 401
        ) {
          return retryReadAfterUnauthorized(
            authorization.id,
            connection,
            authorization.localGrantId,
            credentials.accessToken,
            call,
            readOnly,
            requestSignal,
          );
        }
        throw error;
      }
    },
    async download(
      authorizationId: string,
      transport: ConnectionTransport,
      input: RendererRelayDownloadRequest,
      signal: AbortSignal,
      reply?: Parameters<DispatchTransport>[0]["reply"],
    ) {
      if (transport.endpoint.kind !== "https")
        throw new DispatchFailure("invalid_operation");
      const connection = connectionFor(transport.endpoint.mcpUrl);
      const requestSignal = AbortSignal.any([
        signal,
        AbortSignal.timeout(options.timeoutMs),
      ]);
      requestSignal.throwIfAborted();
      const { credentials } = await credentialsFor(
        authorizationId,
        connection,
        input.grant,
      ).catch((error: unknown) => {
        if (error instanceof DispatchFailure) throw error;
        throw new DispatchFailure("connection_offline");
      });
      requestSignal.throwIfAborted();
      const call = async (current: HttpsCredentials) => {
        if (!current.scopes.includes("mcp:read"))
          throw new DispatchFailure("insufficient_scope");
        let maintenance: boolean | undefined;
        const result = await request({
          url: new URL(rendererRelayDownloadPath, connection.issuer),
          trustedOrigin: connection.issuer,
          bearer: current.accessToken,
          maxResponseBytes: options.maxResponseBytes,
          reply,
          signal: requestSignal,
          onMaintenance: (active) => {
            maintenance = active;
          },
          body: {
            contentType: "application/json",
            text: JSON.stringify(input),
          },
        });
        if (input.limit === 0)
          recordHttpsContact(options.store, transport.id, clock(), maintenance);
        return result;
      };
      try {
        return await call(credentials);
      } catch (error) {
        if (!(error instanceof HttpsResponseError) || error.status !== 401)
          throw error;
        return retryReadAfterUnauthorized(
          authorizationId,
          connection,
          input.grant,
          credentials.accessToken,
          call,
          true,
          requestSignal,
        );
      }
    },
    // Reads the stored credentials before its first await. A caller that ends
    // local access right after starting this call does not interrupt delivery.
    revoke: async (
      authorizationId: string,
      mcpUrl: string,
      detached?: HttpsRevocation | HttpsCredentials,
      observe?: OfflineFontRevoke,
    ) => {
      const connection = connectionFor(mcpUrl);
      const snapshot =
        detached && "accessToken" in detached
          ? detached
          : await credentialsFor(
              authorizationId,
              connection,
              undefined,
              undefined,
              true,
              detached,
            );
      const credentials =
        "credentials" in snapshot ? snapshot.credentials : snapshot;
      const signal = AbortSignal.timeout(options.timeoutMs);
      const result = await request({
        url: new URL(rendererRelayRevokePath, connection.issuer),
        trustedOrigin: connection.issuer,
        maxResponseBytes: options.maxResponseBytes,
        signal,
        bearer: credentials.accessToken,
        body: { contentType: "application/json", text: "{}" },
      });
      if (
        request !== requestHttpsJson &&
        observe &&
        !signal.aborted &&
        "credentials" in snapshot
      )
        observe(
          {
            kind: "https",
            authorizationId,
            mcpUrl,
            generation: snapshot.generation,
            envelope: snapshot.envelope,
          },
          result,
        );
    },
  };
}

export function recordHttpsContact(
  store: ConnectionStore,
  transportId: string,
  now: number,
  maintenance?: boolean,
): void {
  try {
    store.recordHttpsContact(transportId, now, maintenance);
  } catch {
    // A status write must not change the result of an accepted operation.
    console.error(
      JSON.stringify({
        event: "public_mcp_gateway.https_contact_write_failed",
        requestId: currentGatewayRequestId(),
      }),
    );
  }
}

function connectionFor(resource: string): RendererHttpsConnection {
  const { origin } = new URL(resource);
  return {
    resource,
    issuer: origin,
    authorizationEndpoint: `${origin}/oauth/authorize`,
    registrationEndpoint: `${origin}/oauth/register`,
    tokenEndpoint: `${origin}/oauth/token`,
    responseIncludesIssuer: false,
  };
}
