import { webFontAsset } from "@latex-renderer/shared/web-fonts";
import { createAdaptorServer } from "@hono/node-server";
import { Server, ServerResponse } from "node:http";
import { createAgentEnrollmentHandler } from "./agent-enrollment-http.js";
import { GatewayAgentEnrollment } from "./agent-enrollment.js";
import { GatewayAgentPairing } from "./agent-pairing.js";
import { createGatewayAgentSockets } from "./agent-sockets.js";
import { createBrowserConsent } from "./browser-consent.js";
import { faviconSvg } from "./consent-icon.js";
import { faviconIco, faviconPng } from "./icon-images.js";
import { createDownloads } from "./downloads.js";
import { HttpsCredentialKeys } from "./https-credential-keys.js";
import { createHttpsDispatch } from "./https-dispatch.js";
import { createNativeUploads } from "./native-uploads.js";
import { type CimdClientTrust } from "./oauth-clients.js";
import {
  createGatewayOAuthHandler,
  type OAuthClientMode,
  type OAuthRequestLog,
} from "./oauth-http.js";
import type { ClientMetadataFetcher } from "./client-metadata.js";
import { GatewayOAuthTokens } from "./oauth-tokens.js";
import { mcpFailureFields, type McpRequestLog } from "./mcp-request-log.js";
import { createPersonalFontRelay } from "./personal-font-relay.js";
import { createPublicMcp } from "./public-mcp.js";
import { RelayReferences } from "./relay-references.js";
import {
  DispatchCapacity,
  defaultThreshold,
  dispatchLimits,
  type DispatchLimits,
} from "./dispatch-capacity.js";
import { RendererDispatch } from "./renderer-dispatch.js";
import {
  type CapacityLog,
  bodyWithGatewayRequestId,
  gatewayRouteLabel,
  newGatewayRequestId,
  withGatewayRequestId,
} from "./request-context.js";
import type { SqliteConnectionStore } from "./sqlite-connections.js";

export interface GatewayLimits {
  pending: number;
  maxBodyBytes: number;
  maxSourceBytes: number;
  maxResponseBytes: number;
  maxDownloadBytes: number;
  maxSockets: number;
  concurrency: number;
  capacity?: DispatchLimits;
  registrations: number;
  /** Unfinished consent requests one caller address may hold at a time. */
  pendingPerPeer?: number;
  attempts: { perTransport: number; perInstance: number; total: number };
  pairingLifetimeMs?: number;
  downloadLinkLifetimeMs?: number;
  timeoutMs: number;
}

type CleanupStatus = { startedAt: string } & (
  | ({ status: "ok"; dcrRegistrationCapacityRemaining: number } & ReturnType<
      SqliteConnectionStore["pruneExpiredCredentials"]
    >)
  | { status: "failed" }
);

const icons = new Map([
  ["/favicon.ico", { type: "image/vnd.microsoft.icon", body: faviconIco }],
  ["/favicon.svg", { type: "image/svg+xml", body: Buffer.from(faviconSvg) }],
  ["/favicon.png", { type: "image/png", body: faviconPng }],
  ["/apple-touch-icon.png", { type: "image/png", body: faviconPng }],
]);

export function createGateway(options: {
  store: SqliteConnectionStore;
  origin: string;
  version: string;
  limits: GatewayLimits;
  nativeUploadsAllowed?: (profileId: string) => boolean;
  fileOrigins?: string | undefined;
  secrets: {
    refresh: Uint8Array;
    pairing: Uint8Array;
    references: Uint8Array;
    https: HttpsCredentialKeys;
  };
  /** Defaults to `restricted`: only the listed CIMD clients are accepted. */
  clientMode?: OAuthClientMode;
  legacyPins?: boolean;
  blockedHosts?: ReadonlySet<string>;
  auditClient?: (host: string) => void;
  dcrRedirectUris: ReadonlySet<string>;
  cimdClients: ReadonlyMap<string, CimdClientTrust>;
  allowRegistration: (request: Request) => boolean;
  allowAuthorization?: (request: Request) => boolean;
  fetchClientMetadata?: ClientMetadataFetcher;
}) {
  const { origin, store, secrets, limits } = options;
  const tokens = new GatewayOAuthTokens(
    origin,
    store.oauth,
    secrets.refresh,
    300_000,
  );
  const pairing = new GatewayAgentPairing(
    store.agentPairing,
    secrets.pairing,
    limits.attempts,
    Date.now,
    limits.pairingLifetimeMs,
  );
  const capacity =
    limits.capacity ??
    dispatchLimits(
      { GATEWAY_MAX_OPERATIONS: String(limits.concurrency) },
      limits.maxResponseBytes,
      limits.timeoutMs,
      limits.maxBodyBytes,
    );
  const slots = new DispatchCapacity(capacity);
  const agent = createGatewayAgentSockets({
    replies: slots.replies,
    origin,
    store,
    pairing,
    maxFrameBytes: limits.maxResponseBytes,
    maxSourceBytes: limits.maxSourceBytes,
    fileOrigins: options.fileOrigins,
    capacity: capacity.total || Number.MAX_SAFE_INTEGER,
    attachmentCapacity: Math.min(
      capacity.attachmentTransfers,
      capacity.total || Infinity,
    ),
    attachmentTimeoutMs: capacity.attachmentTimeoutMs,
    cancellations: capacity.cancellations,
    timeoutMs: limits.timeoutMs,
    heartbeatMs: 30_000,
    maxSockets: limits.maxSockets,
  });
  const https = createHttpsDispatch({
    store,
    keys: secrets.https,
    ordinaryBytes: Math.min(defaultThreshold, limits.maxResponseBytes),
    maxResponseBytes: limits.maxResponseBytes,
    timeoutMs: limits.timeoutMs,
  });
  const dispatch = new RendererDispatch(
    store,
    { https: (input) => https.dispatch(input), agent: agent.dispatch },
    slots,
  );
  const references = new RelayReferences(secrets.references);
  const browser = createBrowserConsent({
    tokens,
    pairing,
    store,
    keys: secrets.https,
    references,
    capacity: limits.pending,
    ...(limits.pendingPerPeer === undefined
      ? {}
      : { capacityPerPeer: limits.pendingPerPeer }),
    timeoutMs: limits.timeoutMs,
    maxMetadataBytes: limits.maxBodyBytes,
    revokeHttps: https.revoke,
    verifyAgentGrant: (grant, signal) => agent.verifyGrant(grant, signal),
    agentOnline: (id) => agent.online(id),
    agentNeedsUpdate: (id) => !agent.supportsProductionDownloads(id),
    deliverAgentRevocations: agent.deliverRevocations,
  });
  const oauth = createGatewayOAuthHandler({
    tokens,
    clients: store,
    clientMode: options.clientMode ?? "restricted",
    legacyPins: options.legacyPins ?? false,
    ...(options.blockedHosts ? { blockedHosts: options.blockedHosts } : {}),
    ...(options.auditClient ? { auditClient: options.auditClient } : {}),
    dcrRedirectUris: options.dcrRedirectUris,
    cimdClients: options.cimdClients,
    dcrCapacity: limits.registrations,
    maxBodyBytes: limits.maxBodyBytes,
    assertionLifetimeSeconds: 300,
    allowRegistration: options.allowRegistration,
    ...(options.allowAuthorization
      ? { allowAuthorization: options.allowAuthorization }
      : {}),
    ...(options.fetchClientMetadata
      ? { fetchMetadata: options.fetchClientMetadata }
      : {}),
    claimAssertion: (hash, expiry, now, host) =>
      store.claimClientAssertion(hash, expiry, now, host),
    showConsent: browser.showConsent,
    submitConsent: browser.submitConsent,
  });
  const enrollment = createAgentEnrollmentHandler({
    enrollment: new GatewayAgentEnrollment(origin, store, {
      lifetimeMs: 300_000,
      pending: limits.pending,
      registrations: limits.registrations,
    }),
    maximumProofBytes: limits.maxBodyBytes,
    allowEnrollment: options.allowRegistration,
  });
  const downloads = createDownloads({
    dispatch,
    origin,
    references,
    store,
    maxBytes: limits.maxDownloadBytes,
    capacity: capacity.transfers,
    approveBrowser: browser.managedAuthorization,
    ...(limits.downloadLinkLifetimeMs === undefined
      ? {}
      : { lifetimeMs: limits.downloadLinkLifetimeMs }),
    pull: (authorization, transport, input, signal, reply) =>
      transport.endpoint.kind === "https"
        ? https.download(authorization.id, transport, input, signal, reply)
        : agent.download(transport.id, input, signal, reply),
  });
  const uploads = createNativeUploads({
    origin,
    store,
    dispatch,
    maxBytes: limits.maxSourceBytes,
    maxFrameBytes: limits.maxResponseBytes,
    pending: limits.pending,
    concurrency: capacity.transfers,
    cacheBytes: capacity.cacheBytes,
  });
  const mcp = createPublicMcp({
    personalFonts: createPersonalFontRelay(
      store,
      dispatch,
      references,
      tokens,
      (auth) => {
        const endpoint = store.transport(auth.transportId)?.endpoint;
        return endpoint?.kind === "https"
          ? https.fontRoute(auth.id, auth.localGrantId, endpoint.mcpUrl)
          : agent.fontRoute(auth.transportId, auth.localGrantId);
      },
    ),
    version: options.version,
    tokens,
    dispatch,
    references,
    maxRequestBytes: limits.maxBodyBytes,
    capacity,
    maxResponseBytes: limits.maxResponseBytes,
    maxSourceBytes: limits.maxSourceBytes,
    maxDownloadBytes: limits.maxDownloadBytes,
    transport: (id) => store.transport(id),
    agentSupportsAttachments: agent.supportsAttachments,
    agentSupportsProductionDownloads: agent.supportsProductionDownloads,
    agentSupportsSourceDownloads: agent.supportsSourceDownloads,
    agentSupportsJobArchives: agent.supportsJobArchives,
    download: downloads.link,
    browserDownload: downloads.browserLink,
    uploads,
    ...(options.nativeUploadsAllowed && {
      nativeUploadsAllowed: options.nativeUploadsAllowed,
    }),
  });

  let lastCleanup: CleanupStatus | undefined;
  function cleanup(now = Date.now()): void {
    uploads.cleanup();
    const event = "public_mcp_gateway.cleanup";
    const startedAt = new Date(now).toISOString();
    try {
      const counts = store.pruneExpiredCredentials(now);
      void browser.cleanup(now);
      lastCleanup = {
        status: "ok",
        startedAt,
        ...counts,
        dcrRegistrationCapacityRemaining: Math.max(
          0,
          limits.registrations - counts.dcrRegistrationsUsed,
        ),
      };
      console.info(JSON.stringify({ event, ...lastCleanup }));
    } catch {
      lastCleanup = { status: "failed", startedAt };
      console.error(JSON.stringify({ event, ...lastCleanup }));
    }
  }

  async function fetch(
    incoming: Request,
    outgoing?: ServerResponse,
  ): Promise<Response> {
    const requestId = newGatewayRequestId();
    const startedAt = performance.now();
    const oauthLog: OAuthRequestLog = {};
    const capacityLog: CapacityLog = {};
    const mcpLog: McpRequestLog = {};
    const response = await withGatewayRequestId(
      requestId,
      () => handle(incoming, oauthLog),
      capacityLog,
      outgoing,
      mcpLog,
    );
    const headers = new Headers(response.headers);
    headers.set("X-Request-Id", requestId);
    const routeLabel = gatewayRouteLabel(new URL(incoming.url).pathname);
    // Only fixed reason labels. Never include a query, header, body or exception.
    let logged = false;
    const log = () => {
      if (logged) return;
      logged = true;
      outgoing?.off("close", log);
      if (routeLabel !== "/health" || !response.ok)
        console.info(
          JSON.stringify({
            event: "public_mcp_gateway.request",
            requestId,
            method: ["GET", "HEAD", "POST", "DELETE", "OPTIONS"].includes(
              incoming.method,
            )
              ? incoming.method
              : "other",
            route: routeLabel,
            status: response.status,
            oauthReason: oauthLog.oauthReason,
            ...(routeLabel === "/mcp" &&
              response.status >= 400 &&
              mcpFailureFields(incoming, response.status, mcpLog)),
            ...capacityLog,
            durationMs: Math.round(performance.now() - startedAt),
          }),
        );
    };
    const streamed =
      response.body &&
      (routeLabel.endsWith("downloads/*") ||
        headers.get("Content-Type")?.startsWith("text/event-stream"));
    if (!streamed || outgoing?.destroyed) log();
    else outgoing?.once("close", log);
    return new Response(
      response.body === null
        ? null
        : bodyWithGatewayRequestId(
            requestId,
            response.body,
            outgoing,
            capacityLog,
            streamed ? log : undefined,
          ),
      { status: response.status, statusText: response.statusText, headers },
    );
  }

  async function handle(
    incoming: Request,
    oauthLog: OAuthRequestLog,
  ): Promise<Response> {
    const url = new URL(incoming.url);
    if (
      url.host !== new URL(origin).host ||
      (incoming.headers.get("Host") ?? url.host) !== url.host
    )
      return new Response(null, { status: 400 });
    const icon = icons.get(url.pathname);
    if (icon) {
      if (incoming.method !== "GET" && incoming.method !== "HEAD")
        return new Response(null, {
          status: 405,
          headers: { Allow: "GET, HEAD" },
        });
      return new Response(incoming.method === "HEAD" ? null : icon.body, {
        headers: {
          "Content-Type": icon.type,
          "Content-Length": String(icon.body.length),
          "Cache-Control": "public, max-age=86400",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    try {
      const fontPrefix = "/assets/fonts/";
      if (url.pathname.startsWith(fontPrefix)) {
        if (incoming.method !== "GET" && incoming.method !== "HEAD")
          return new Response(null, {
            status: 405,
            headers: { Allow: "GET, HEAD" },
          });
        const asset = await webFontAsset(
          url.pathname.slice(fontPrefix.length),
          incoming.method === "HEAD",
        );
        if (!asset) return new Response(null, { status: 404 });
        asset.headers.set("X-Content-Type-Options", "nosniff");
        asset.headers.set("Cache-Control", "public, max-age=86400");
        return asset;
      }
      const canonical = new Request(
        new URL(origin + url.pathname + url.search),
        incoming,
      );
      // In Node.js, a copied signal can stop following the caller after garbage
      // collection. Handlers use the original signal.
      Object.defineProperty(canonical, "signal", { value: incoming.signal });
      const response =
        (await browser.handle(canonical)) ??
        (await enrollment(canonical)) ??
        (await oauth(canonical, oauthLog)) ??
        (await downloads.handle(canonical)) ??
        (await uploads.handle(canonical)) ??
        (await mcp(canonical));
      if (response) {
        const headers = new Headers(response.headers);
        headers.set("Cache-Control", "private, no-store");
        headers.set("X-Content-Type-Options", "nosniff");
        return new Response(response.body, {
          status: response.status,
          headers,
        });
      }
      return url.pathname === "/health"
        ? Response.json(
            { ready: true },
            { headers: { "Cache-Control": "no-store" } },
          )
        : new Response(null, { status: 404 });
    } catch {
      return Response.json(
        { error: "gateway_unavailable" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  const server = createAdaptorServer({
    fetch: (incoming, { outgoing }) =>
      fetch(
        incoming,
        outgoing instanceof ServerResponse ? outgoing : undefined,
      ),
    hostname: "127.0.0.1",
  });
  if (!(server instanceof Server))
    throw new Error("The gateway requires a local HTTP/1 listener");
  agent.listen(server);
  return {
    fetch,
    server,
    tokens,
    pairing,
    cleanup,
    closeConnections: () => {
      dispatch.close();
      agent.close();
    },
  };
}
