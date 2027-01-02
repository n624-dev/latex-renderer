import { webFontLinks } from "@latex-renderer/shared/web-fonts";
import {
  permissionChoice,
  permissionList,
} from "@latex-renderer/shared/ai-messages";
import { consentStyle } from "./consent-style.js";
import {
  consentIdBytes,
  cookieSecretBytes,
  relayConsentCookiePrefix,
} from "@latex-renderer/contracts/request-id";
import { productIcon } from "./consent-icon.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  hasMcpBase,
  mcpConsentOptions,
  optionalMcpScope,
  prepareFontsScope,
  type RendererMcpScope,
} from "@latex-renderer/contracts";
import { readBoundedBody } from "@latex-renderer/shared/bounded-body";
import {
  dateZone,
  displayTime,
  preferredDisplayLanguages,
  resolveDisplayLocale,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";
import { DEFAULT_NEGOTIATED_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import {
  authorizationLifetimeMs,
  consentProof,
  GatewayOAuthTokens,
  type ConsentSession,
  type OAuthAuthorizationRequest,
} from "./oauth-tokens.js";
import type { ApprovedPairing, GatewayAgentPairing } from "./agent-pairing.js";
import { browserMessages, type BrowserMessage } from "./browser-messages.js";
import {
  expiredConnectionRetentionMs,
  displayClientName,
  registeredCallbackHosts,
  registeredClientLabel,
  type DcrClientStore,
  type ConsentClient,
} from "./oauth-clients.js";
import { callbackHost, isLoopbackRedirect } from "./oauth-redirects.js";
import { peerKey } from "./rate-limit.js";
import {
  discoverRendererHttps,
  InvalidRendererAddress,
  rendererAddress,
} from "./renderer-https-discovery.js";
import {
  RendererHttpsOAuth,
  type RendererAuthorizationAttempt,
} from "./renderer-https-oauth.js";
import type {
  ConnectionAuthorization,
  ConnectionStore,
  HttpsRevocation,
} from "./connections.js";
import {
  HttpsCredentialKeys,
  type HttpsCredentials,
} from "./https-credential-keys.js";
import { DispatchFailure } from "./renderer-dispatch.js";
import {
  HttpsResponseError,
  HttpsUnavailableError,
  type HttpsJsonClient,
} from "./https-json.js";
import { recordHttpsContact, verifyHttpsRenderer } from "./https-dispatch.js";
import type { RelayReferences } from "./relay-references.js";

import {
  createTransportSwitch,
  type PendingSwitch,
} from "./transport-switch.js";

interface VerifyingHttps {
  kind: "verifying-https";
  callback?: { url: string; response: Promise<Response> };
}

export interface PendingFlow {
  session: ConsentSession;
  peer: string | undefined;
  expiresAt: number;
  /** The saved revocation of the current unconfirmed HTTPS approval. */
  stagedId?: string;
  view:
    | { kind: "choose" }
    | { kind: "pair"; code: string }
    | { kind: "https"; attempt: RendererAuthorizationAttempt; address: string }
    | VerifyingHttps
    | {
        kind: "review-https";
        attempt: RendererAuthorizationAttempt;
        credentials: HttpsCredentials;
        identity: Awaited<ReturnType<typeof verifyHttpsRenderer>>;
        displayName: string | undefined;
        contactedAt: number;
      };
}

type Pending = PendingFlow & {
  purpose: "connect";
  authorization: OAuthAuthorizationRequest;
  client: ConsentClient;
};
type PendingReauthentication = PendingFlow & {
  purpose: "reauthenticate";
  authorizationId: string;
};

export interface BrowserOptions {
  tokens: GatewayOAuthTokens;
  pairing: GatewayAgentPairing;
  store: ConnectionStore & Pick<DcrClientStore, "dcrClient">;
  keys: HttpsCredentialKeys;
  references: RelayReferences;
  capacity: number;
  /** Unfinished consent requests one caller address may hold at a time. */
  capacityPerPeer?: number;
  timeoutMs: number;
  maxMetadataBytes: number;
  request?: HttpsJsonClient;
  revokeHttps: (
    authorizationId: string,
    mcpUrl: string,
    detached?: HttpsRevocation | HttpsCredentials,
  ) => Promise<void>;
  verifyAgentGrant?: (
    grant: ApprovedPairing,
    signal: AbortSignal,
  ) => Promise<boolean>;
  agentNeedsUpdate?: (transportId: string) => boolean;
  agentOnline: (transportId: string) => boolean;
  deliverAgentRevocations: (transportId: string) => Promise<void>;
}

export function createBrowserConsent(options: BrowserOptions) {
  const { tokens } = options;
  const pending = new Map<
    string,
    Pending | PendingReauthentication | PendingSwitch
  >();
  const callback = `${tokens.issuer}/oauth/renderer/callback`;

  const switches = createTransportSwitch(options, {
    browserView,
    escape,
    cookie,
    redirect,
    pending,
    get,
    atCapacity,
    prune,
    startHttps,
  });

  function prune(): void {
    const now = tokens.clock();
    for (const [id, entry] of pending)
      if (entry.expiresAt <= now) pending.delete(id);
  }

  function stage(
    entry: Pending | PendingReauthentication,
    mcpUrl: string,
    credentials: HttpsCredentials,
  ): Promise<void> {
    // A retry within the same flow receives a separate Renderer grant.
    const id = randomBytes(consentIdBytes).toString("base64url");
    entry.stagedId = id;
    return switches.stage(
      entry,
      id,
      entry.purpose === "reauthenticate" ? entry.authorizationId : id,
      mcpUrl,
      credentials,
    );
  }

  /** Revokes an unconfirmed approval without delaying the browser. */
  function retire(entry: Pending | PendingReauthentication): void {
    if (entry.stagedId) void switches.cleanup(tokens.clock(), entry.stagedId);
  }

  /** Every kind of unfinished flow counts toward the caller's share. */
  function atCapacity(peer: string | undefined): boolean {
    return (
      pending.size >= options.capacity ||
      (options.capacityPerPeer !== undefined &&
        peer !== undefined &&
        [...pending.values()].filter((entry) => entry.peer === peer).length >=
          options.capacityPerPeer)
    );
  }

  function get(request: Request, id: string | null) {
    prune();
    if (!id || !/^[A-Za-z0-9_-]{32}$/.test(id)) return undefined;
    const entry = pending.get(id);
    return entry &&
      equal(
        readCookie(request, `${relayConsentCookiePrefix}${id}`),
        entry.session.browserSecret,
      )
      ? entry
      : undefined;
  }

  function show(
    request: Request,
    entry: Pending,
    address = "",
    error?: BrowserMessage,
  ): Response {
    const {
      text,
      page,
      button,
      row,
      review,
      codePanel,
      addressField,
      cancelChoice,
    } = browserView(request);
    const { redirectUri } = entry.authorization;
    const { clientIdHost, declaredName } = entry.client;
    const destination = callbackHost(redirectUri);
    // A dynamically registered client has a callback but no verified client host.
    const returnHost = `<strong>${escape(destination)}</strong>`;
    const identity =
      clientIdHost !== null && clientIdHost !== destination
        ? `<dl>${row("requestedBy", `<strong>${escape(clientIdHost)}</strong>`)}${row("returnsTo", returnHost)}</dl>`
        : `<p>${text(clientIdHost === null ? "callbackOnly" : "sameHost").replace("{host}", () => returnHost)}</p>`;
    const name =
      declaredName === null
        ? ""
        : `<p><small>${text("declaredName")} <bdi>${escape(declaredName)}</bdi></small></p>`;
    const localApp = isLoopbackRedirect(redirectUri)
      ? `<p><strong>${text("localAppWarning")}</strong></p>`
      : "";
    const form = (title: BrowserMessage, content: string, actions: string) =>
      page(
        title,
        `${identity}${name}${localApp}${content}<form method="post" action="/oauth/authorize"><input type="hidden" name="flow" value="${entry.session.id}">${actions}</form>`,
        error ? 400 : 200,
        redirectUri,
      );
    const cancel = button("deny", "cancel");
    const confirm =
      button("approve", "allowConnection") + button("deny", "denyConnection");
    if (entry.view.kind === "choose")
      return form(
        "connect",
        "",
        `<div class="connection-methods">
          <section><h2>${text("byAddress")}</h2>${addressField(address, error)}${button("https", "continue")}</section>
          <p class="or">${text("or")}</p>
          <section><h2>${text("byCode")}</h2><p class="small muted">${text("agentHint")}</p>${button("pair", "useCode")}</section>
        </div>${cancel}`,
      );
    if (entry.view.kind === "pair") {
      const reviewed = options.pairing.approved(
        entry.session,
        entry.authorization,
      );
      return reviewed
        ? form(
            "confirm",
            review(
              { instanceId: reviewed.instanceId },
              reviewed.localProfileId,
              reviewed.scopes,
            ),
            confirm,
          )
        : form(
            "code",
            codePanel(entry.view.code, entry.expiresAt, tokens.clock()),
            button("status", "checkApproval") + cancel,
          );
    }
    if (entry.view.kind === "review-https") {
      const { attempt, identity, credentials } = entry.view;
      const legacyCancel =
        !attempt.connection.permissionChoices &&
        credentials.scopes.includes("mcp:cancel");
      return form(
        "confirm",
        review(
          new URL(attempt.connection.issuer).host,
          identity.profile,
          legacyCancel
            ? credentials.scopes.filter((scope) => scope !== "mcp:cancel")
            : credentials.scopes,
          entry.view.displayName,
        ),
        (legacyCancel ? cancelChoice() : "") + confirm,
      );
    }
    return form("waiting", "", cancel);
  }

  function showConsent(
    request: Request,
    authorization: OAuthAuthorizationRequest,
    client: ConsentClient,
  ): Promise<Response> {
    const { page } = browserView(request);
    prune();
    const peer = peerKey(request);
    if (atCapacity(peer)) return Promise.resolve(page("busy", "", 503));
    const session = tokens.beginConsent(authorization, {
      lifetimeMs: options.pairing.lifetimeMs,
      capacity: options.capacity,
    });
    const entry: Pending = {
      purpose: "connect",
      session,
      authorization,
      client,
      peer,
      expiresAt: tokens.clock() + options.pairing.lifetimeMs,
      view: { kind: "choose" },
    };
    pending.set(session.id, entry);
    const response = show(request, entry);
    response.headers.append(
      "Set-Cookie",
      cookie(
        `${relayConsentCookiePrefix}${session.id}`,
        session.browserSecret,
        options.pairing.lifetimeMs,
      ),
    );
    return Promise.resolve(response);
  }

  async function submitConsent(
    request: Request,
    fields: URLSearchParams,
  ): Promise<Response> {
    const { page, paragraph, text } = browserView(request);
    const entry = get(request, fields.get("flow"));
    const action = fields.get("action");
    if (entry?.purpose !== "connect")
      return action === "status"
        ? page(
            "codeExpired",
            paragraph("newCode") + `<p><strong>${text("useCode")}</strong></p>`,
            400,
          )
        : page("requestExpired", "", 400);
    if (action === "deny") {
      pending.delete(entry.session.id);
      retire(entry);
      return redirect(tokens.denyConsent(entry.session, entry.authorization));
    }
    if (action === "status") return show(request, entry);
    if (action === "pair" && entry.view.kind === "choose") {
      entry.view = {
        kind: "pair",
        code: options.pairing.start(entry.session, entry.authorization),
      };
      return show(request, entry);
    }
    if (action === "https" && entry.view.kind === "choose") {
      const renderer = fields.get("renderer") ?? "";
      try {
        return await startHttps(
          request,
          entry,
          renderer,
          entry.authorization.scopes,
        );
      } catch (error) {
        const active = get(request, entry.session.id);
        if (active?.view.kind !== "choose" || active !== entry)
          return page("requestExpired", "", 400);
        return show(request, entry, renderer, addressError(error));
      }
    }
    if (action !== "approve") return page("invalidRequest", "", 400);
    if (entry.view.kind === "pair") {
      const approved = options.pairing.approvedGrant(
        consentProof(entry.session, entry.authorization),
      );
      if (!approved) return show(request, entry);
      // A lost approval acknowledgement can leave a pairing in the gateway
      // after the Renderer has revoked the grant. Verify it before issuing
      // optional permissions, just as we do for a method change.
      if (approved.scopes.some(optionalMcpScope)) {
        const verified = await options
          .verifyAgentGrant?.(approved, request.signal)
          .catch(() => false);
        if (!verified || request.signal.aborted)
          return page("connectionUnavailable", "", 503);
        if (get(request, entry.session.id) !== entry)
          return page("requestExpired", "", 400);
      }
      if (
        approved.scopes.includes("mcp:delete") &&
        !hasMcpBase(approved.scopes) &&
        !options.store.hasBaseAccess(
          approved.instanceId,
          approved.localProfileId,
          tokens.clock(),
        )
      )
        return page("deletionNeedsBase", "", 403);
      const { location, grant } = tokens.completePairedConsentWithGrant(
        entry.session,
        entry.authorization,
        approved.scopes,
      );
      pending.delete(entry.session.id);
      return managedRedirect(location, grant);
    }
    if (entry.view.kind !== "review-https")
      return page("requestExpired", "", 400);
    const { attempt, identity, credentials, contactedAt } = entry.view;
    // Older Renderers approve the whole request. Narrow that grant here.
    const cancel = fields.getAll("allow_cancel");
    const scopes = attempt.connection.permissionChoices
      ? credentials.scopes
      : credentials.scopes.filter(
          (scope) =>
            scope !== "mcp:cancel" ||
            (cancel.length === 1 && cancel[0] === "1"),
        );
    if (scopes.length === 0) return page("selectPermission", "", 400);
    if (
      scopes.includes("mcp:delete") &&
      (!attempt.connection.permissionChoices || !hasMcpBase(scopes)) &&
      !options.store.hasBaseAccess(
        identity.instance.id,
        identity.profile,
        tokens.clock(),
      )
    )
      return page("deletionNeedsBase", "", 403);
    options.store.putVerifiedInstance(identity.instance);
    const profile = options.store.profileFor(
      identity.instance.id,
      identity.profile,
      entry.view.displayName,
    );
    const transport = options.store.addTransport(identity.instance.id, {
      kind: "https",
      mcpUrl: attempt.connection.resource,
    });
    const now = tokens.clock();
    const authorization = options.store.createAuthorization(
      {
        profileId: profile.id,
        transportId: transport.id,
        localGrantId: identity.grant,
        scopes,
        expiresAt: now + authorizationLifetimeMs,
      },
      now,
      (id) => options.keys.seal(id, credentials),
      entry.stagedId,
    );
    let issued: { location: URL; grant: ConnectionAuthorization };
    try {
      issued = tokens.completeConsentWithGrant(
        entry.session,
        entry.authorization,
        authorization.id,
        scopes,
        attempt.connection.permissionChoices ? credentials.scopes : [],
      );
    } catch (error) {
      options.store.revokeAuthorization(authorization.id, now);
      // The same Renderer grant cannot be saved for a second authorization.
      pending.delete(entry.session.id);
      await stage(entry, attempt.connection.resource, credentials).then(
        () => retire(entry),
        () => {},
      );
      throw error;
    }
    recordHttpsContact(options.store, transport.id, contactedAt);
    pending.delete(entry.session.id);
    return managedRedirect(issued.location, issued.grant);
  }

  async function startHttps(
    request: Request,
    entry: Pending | PendingReauthentication | PendingSwitch,
    renderer: string,
    scopes: readonly RendererMcpScope[],
  ): Promise<Response> {
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(options.timeoutMs),
    ]);
    const limits = { signal, maxResponseBytes: options.maxMetadataBytes };
    const connection = await discoverRendererHttps(
      entry.purpose === "reauthenticate" ? renderer : rendererAddress(renderer),
      limits,
      options.request,
    );
    const client = new RendererHttpsOAuth(
      connection,
      options.maxMetadataBytes,
      options.request,
      tokens.clock,
    );
    const clientId = await client.registerClient(callback, signal);
    prune();
    if (pending.get(entry.session.id) !== entry || entry.view.kind !== "choose")
      return browserView(request).page("requestExpired", "", 400);
    // Only a Renderer with independent choices can offer additional scopes.
    const supported = connection.prepareFonts
      ? scopes
      : scopes.filter((scope) => scope !== prepareFontsScope);
    const offered =
      supported.length &&
      entry.purpose === "connect" &&
      connection.permissionChoices
        ? mcpConsentOptions(supported, true, connection.prepareFonts)
        : supported;
    if (!offered.length)
      return browserView(request).page("updateHint", "", 400);
    const attempt = client.authorize(clientId, callback, offered);
    entry.view = { kind: "https", attempt, address: renderer };
    return redirect(attempt.authorizationUrl);
  }

  function managedRedirect(
    location: URL,
    authorization: ConnectionAuthorization,
  ): Response {
    const proof = options.references.seal(
      authorization,
      "manage-connection",
      authorization.id,
    );
    const response = redirect(location);
    response.headers.append(
      "Set-Cookie",
      cookie(
        `relay_manage_${authorization.id}`,
        proof,
        Math.max(
          0,
          authorization.expiresAt +
            expiredConnectionRetentionMs -
            tokens.clock(),
        ),
      ),
    );
    return response;
  }

  function managedAuthorization(request: Request, id: string) {
    if (!/^authorization_[a-f0-9]{32}$/.test(id)) return undefined;
    const authorization = options.store.authorization(id);
    if (
      !authorization ||
      authorization.expiresAt + expiredConnectionRetentionMs <= tokens.clock()
    )
      return undefined;
    try {
      return options.references.open(
        authorization,
        "manage-connection",
        readCookie(request, `relay_manage_${id}`),
      ) === id
        ? authorization
        : undefined;
    } catch {
      return undefined;
    }
  }

  function reauthenticationAvailable(authorization: ConnectionAuthorization) {
    const transport = options.store.transport(authorization.transportId);
    return authorization.reauthRequired &&
      authorization.revokedAt === null &&
      authorization.expiresAt > tokens.clock() &&
      transport?.disabledAt === null &&
      transport.endpoint.kind === "https"
      ? transport.endpoint
      : undefined;
  }

  async function startReauthentication(
    request: Request,
    authorization: ConnectionAuthorization,
  ): Promise<Response> {
    const { page, connectionsLink } = browserView(request);
    const endpoint = reauthenticationAvailable(authorization);
    if (!endpoint) return page("cannotRenew", "", 409);
    prune();
    const peer = peerKey(request);
    if (atCapacity(peer)) return page("busy", "", 503);
    const session = {
      id: randomBytes(consentIdBytes).toString("base64url"),
      browserSecret: randomBytes(cookieSecretBytes).toString("base64url"),
    };
    const lifetimeMs = Math.min(
      options.pairing.lifetimeMs,
      authorization.expiresAt - tokens.clock(),
    );
    const entry: PendingReauthentication = {
      purpose: "reauthenticate",
      authorizationId: authorization.id,
      session,
      peer,
      expiresAt: tokens.clock() + lifetimeMs,
      view: { kind: "choose" },
    };
    pending.set(session.id, entry);
    try {
      const response = await startHttps(
        request,
        entry,
        endpoint.mcpUrl,
        authorization.scopes,
      );
      if (response.status === 303)
        response.headers.append(
          "Set-Cookie",
          cookie(
            `${relayConsentCookiePrefix}${session.id}`,
            session.browserSecret,
            Math.max(0, entry.expiresAt - tokens.clock()),
          ),
        );
      return response;
    } catch {
      pending.delete(session.id);
      return page("rendererUnreachable", connectionsLink, 502);
    }
  }

  function confirmReauthentication(
    request: Request,
    authorization: ConnectionAuthorization,
    flowId: string | null,
  ): Response {
    const { page, connectionsLink } = browserView(request);
    const entry = get(request, flowId);
    if (
      entry?.purpose !== "reauthenticate" ||
      entry.authorizationId !== authorization.id ||
      entry.view.kind !== "review-https"
    )
      return page("requestExpired", "", 400);
    const { attempt, identity, credentials, contactedAt } = entry.view;
    const renewed = options.store.reauthenticateHttps(
      {
        id: authorization.id,
        mcpUrl: attempt.connection.resource,
        instance: identity.instance,
        localProfileId: identity.profile,
        ...(entry.view.displayName
          ? { displayName: entry.view.displayName }
          : {}),
        localGrantId: identity.grant,
        scopes: credentials.scopes,
        envelope: options.keys.seal(authorization.id, credentials),
        ...(entry.stagedId ? { stagedId: entry.stagedId } : {}),
      },
      tokens.clock(),
    );
    if (renewed)
      recordHttpsContact(options.store, authorization.transportId, contactedAt);
    pending.delete(entry.session.id);
    if (!renewed) retire(entry);
    return renewed
      ? redirect(`${tokens.issuer}/oauth/connection`)
      : page("cannotRenew", connectionsLink, 409);
  }

  function currentReauthentication(
    request: Request,
    entry: PendingReauthentication,
  ) {
    const grant = managedAuthorization(request, entry.authorizationId);
    return grant && reauthenticationAvailable(grant) ? grant : undefined;
  }

  function canReadCallback(
    request: Request,
    entry: Pending | PendingReauthentication | PendingSwitch,
  ): boolean {
    if (get(request, entry.session.id) !== entry) return false;
    if (entry.purpose === "switch")
      return !!switches.current(
        entry,
        managedAuthorization(request, entry.original.id),
      );
    if (entry.purpose === "reauthenticate")
      return !!currentReauthentication(request, entry);
    return true;
  }

  async function rendererCallback(
    request: Request,
    url: URL,
  ): Promise<Response> {
    const { page, paragraph, review, button, connectionsLink } =
      browserView(request);
    prune();
    const state = url.searchParams.get("state");
    // A state identifies a new attempt. A duplicate must also match the
    // entire callback, including the code, issuer and original query encoding.
    const entry = [...pending.values()].find(
      ({ view }) =>
        (view.kind === "https" && view.attempt.state === state) ||
        (view.kind === "verifying-https" && view.callback?.url === request.url),
    );
    if (!entry || !canReadCallback(request, entry))
      return page("requestExpired", "", 400);
    if (entry.view.kind === "verifying-https" && entry.view.callback) {
      const response = await entry.view.callback.response;
      return response.ok && canReadCallback(request, entry)
        ? response.clone()
        : page("requestExpired", "", 400);
    }
    if (entry.view.kind !== "https") return page("requestExpired", "", 400);
    const { attempt, address } = entry.view;
    const verifying: VerifyingHttps = { kind: "verifying-https" };
    entry.view = verifying;
    const response = verifyCallback(entry);
    if (url.searchParams.get("code") && !url.searchParams.has("error"))
      verifying.callback = { url: request.url, response };
    try {
      return await response;
    } finally {
      // A switch keeps its target separately and can retain this view.
      delete verifying.callback;
    }

    async function verifyCallback(
      entry: Pending | PendingReauthentication | PendingSwitch,
    ): Promise<Response> {
      // The single-use code may already be spent when the browser disconnects.
      const signal = AbortSignal.timeout(options.timeoutMs);
      const client = new RendererHttpsOAuth(
        attempt.connection,
        options.maxMetadataBytes,
        options.request,
        tokens.clock,
      );
      try {
        const credentials = await client.exchange(
          attempt,
          url,
          signal,
          (received) =>
            entry.purpose === "switch"
              ? switches.stage(
                  entry,
                  entry.session.id,
                  entry.original.id,
                  attempt.connection.resource,
                  received,
                )
              : stage(entry, attempt.connection.resource, received),
        );
        const identity = await verifyHttpsRenderer(
          attempt.connection.issuer,
          credentials,
          { signal, maxResponseBytes: options.maxMetadataBytes },
          options.request,
        );
        const profile = await client.getProfile(
          credentials.accessToken,
          DEFAULT_NEGOTIATED_PROTOCOL_VERSION,
          signal,
        );
        if (profile.id !== identity.profile)
          throw new Error("Renderer account evidence did not match");
        if (entry.purpose === "switch")
          return await switches.reviewHttps(
            request,
            entry,
            identity,
            credentials,
            attempt.connection.resource,
            profile.displayName,
          );
        if (
          get(request, entry.session.id) !== entry ||
          entry.view !== verifying
        ) {
          retire(entry);
          return page("requestExpired", "", 400);
        }
        const existing =
          entry.purpose === "reauthenticate"
            ? currentReauthentication(request, entry)
            : undefined;
        if (entry.purpose === "reauthenticate" && !existing) {
          pending.delete(entry.session.id);
          retire(entry);
          return page("requestExpired", "", 400);
        }
        const savedProfile =
          existing && options.store.profile(existing.profileId);
        if (
          existing &&
          (existing.instanceId !== identity.instance.id ||
            savedProfile?.localProfileId !== identity.profile ||
            existing.scopes.length !== credentials.scopes.length ||
            !existing.scopes.every((scope) =>
              credentials.scopes.includes(scope),
            ))
        ) {
          pending.delete(entry.session.id);
          retire(entry);
          return page(
            "wrongAccount",
            paragraph("useOriginalAccount") + connectionsLink,
            409,
          );
        }
        entry.view = {
          kind: "review-https",
          attempt,
          credentials,
          identity,
          displayName: profile.displayName,
          contactedAt: tokens.clock(),
        };
        return entry.purpose === "connect"
          ? show(request, entry)
          : page(
              "confirmRendererSignIn",
              `${review(new URL(attempt.connection.issuer).host, identity.profile, credentials.scopes, profile.displayName ?? savedProfile?.displayName)}<form method="post" action="/oauth/connection"><input type="hidden" name="id" value="${entry.authorizationId}"><input type="hidden" name="flow" value="${entry.session.id}">${button("confirm-reauthentication", "confirmSignIn")}</form>${connectionsLink}`,
            );
      } catch (error) {
        if (entry.purpose === "switch") {
          const failure = await switches.failed(request, entry, error);
          if (failure) return failure;
        } else retire(entry);
        if (entry.purpose === "connect") {
          if (get(request, entry.session.id) !== entry)
            return page("requestExpired", "", 400);
          // Discard the failed attempt. A retry always gets fresh state and PKCE.
          entry.view = { kind: "choose" };
          return show(
            request,
            entry,
            address,
            addressError(error, "checkRenderer"),
          );
        }
        if (entry.purpose === "reauthenticate")
          pending.delete(entry.session.id);
        if (addressError(error) === "updateHint")
          return page("updateRequired", paragraph("checkRenderer"), 400);
        return page("rendererNotVerified", paragraph("checkRenderer"), 400);
      }
    }
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    if (url.origin !== tokens.issuer) return undefined;
    if (url.pathname === "/oauth/renderer/callback" && request.method === "GET")
      return rendererCallback(request, url);
    if (url.pathname !== "/oauth/connection") return undefined;
    const {
      text,
      page,
      paragraph,
      button,
      row,
      permissions,
      connectionsLink,
      formatDate,
      zoneLabel,
      accountLabel,
      privateServer,
    } = browserView(request);
    if (request.method === "GET") {
      const names = [
        ...(request.headers.get("Cookie") ?? "").matchAll(
          /(?:^|;\s*)relay_manage_(authorization_[a-f0-9]{32})=/g,
        ),
      ];
      let dated = false;
      const entries: string[] = [];
      for (const match of names.slice(0, options.capacity)) {
        const authorization = managedAuthorization(request, match[1] ?? "");
        const transport =
          authorization && options.store.transport(authorization.transportId);
        if (!authorization || !transport) continue;
        const client = options.store.authorizationClient(authorization.id);
        const clientHost = client && URL.parse(client.id)?.hostname;
        const registration =
          client && !clientHost
            ? options.store.dcrClient(client.id)
            : undefined;
        const identity =
          clientHost ||
          (client?.callbackHost && registeredClientLabel(client.callbackHost));
        const declared =
          registration && displayClientName(registration.clientName);
        const clientLabel = identity
          ? row(
              clientHost ? "requestedBy" : "returnsTo",
              `<strong>${escape(identity)}</strong>`,
            )
          : registration
            ? row(
                "registeredHosts",
                `<strong>${escape(registeredCallbackHosts(registration))}</strong>`,
              )
            : row("requestedBy", text("unknownClient"));
        const name = declared
          ? row("declaredName", `<small><bdi>${escape(declared)}</bdi></small>`)
          : "";
        const profile = options.store.profile(authorization.profileId);
        const server =
          transport.endpoint.kind === "https"
            ? escape(new URL(transport.endpoint.mcpUrl).host)
            : privateServer(authorization.instanceId);
        const expired = authorization.expiresAt <= tokens.clock();
        const disconnected =
          authorization.revokedAt !== null || transport.disabledAt !== null;
        const status: BrowserMessage = expired
          ? "expired"
          : disconnected
            ? "disconnected"
            : authorization.reauthRequired
              ? "signInAgain"
              : transport.endpoint.kind === "agent"
                ? !options.agentOnline(transport.id)
                  ? "offline"
                  : options.agentNeedsUpdate?.(transport.id)
                    ? "updateRequired"
                    : "connected"
                : "authorized";
        const maintenance =
          !expired && !disconnected && transport.httpsMaintenance;
        const statusText = maintenance
          ? status === "authorized"
            ? text("maintenance")
            : `<p>${text(status)}</p><p>${text("maintenance")}</p>`
          : text(status);
        const contact =
          transport.lastContactAt === null
            ? null
            : new Date(transport.lastContactAt).toISOString();
        if (contact) dated = true;
        const rows = [
          row("installation", server),
          row(
            "account",
            profile
              ? accountLabel(profile.localProfileId, profile.displayName)
              : text("unavailable"),
          ),
          clientLabel,
          name,
          row("status", statusText),
          row(
            "method",
            transport.endpoint.kind === "https" ? "HTTPS" : text("agent"),
          ),
          row(
            "lastContact",
            contact
              ? `<time datetime="${contact}">${formatDate(contact)}</time>`
              : text("unavailable"),
          ),
          row("permissions", permissions(authorization.scopes, "overview")),
        ];
        const actions = [
          !expired && !disconnected && !authorization.reauthRequired
            ? button("switch", "changeMethod")
            : "",
          reauthenticationAvailable(authorization)
            ? button("reauthenticate", "signInAgain")
            : "",
          authorization.revokedAt === null && !expired
            ? `<details><summary>${text("disconnect")}</summary><p>${text("disconnectImpact")}</p>${button("disconnect", "disconnect")}</details>`
            : button("forget", "forget"),
        ];
        entries.push(
          `<section class="connection"><dl>${rows.join("")}</dl><form method="post"><input name="id" type="hidden" value="${authorization.id}">${actions.join("")}</form></section>`,
        );
      }
      if (!entries.length)
        return page("connections", paragraph("noConnections"));
      return page(
        "connections",
        (dated ? `<p class="tz small muted">${zoneLabel}</p>` : "") +
          entries.join(""),
      );
    }
    if (
      request.method !== "POST" ||
      request.headers.get("Origin") !== tokens.issuer
    )
      return page("invalidRequest", "", 403);
    const body = await readBoundedBody(
      request,
      "application/x-www-form-urlencoded",
      1024,
    ).catch(() => undefined);
    if (body === undefined) return page("invalidRequest", "", 400);
    const fields = new URLSearchParams(body);
    const authorization = managedAuthorization(request, fields.get("id") ?? "");
    if (!authorization) return page("connectionUnavailable", "", 404);
    const action = fields.get("action");
    if (action === "switch" || action?.startsWith("switch-"))
      return switches.submit(request, authorization, action, fields);
    if (action === "reauthenticate")
      return startReauthentication(request, authorization);
    if (action === "confirm-reauthentication")
      return confirmReauthentication(
        request,
        authorization,
        fields.get("flow"),
      );
    if (action !== "disconnect" && action !== "forget")
      return page("invalidRequest", "", 400);
    const active =
      authorization.revokedAt === null &&
      authorization.expiresAt > tokens.clock();
    if (action === "forget" && active) return page("disconnectFirst", "", 409);
    const transport = options.store.transport(authorization.transportId);
    // Start downstream revocation first: it takes the credentials it needs
    // before local access ends, and its delivery continues afterwards.
    const notify =
      transport?.endpoint.kind === "https" && active
        ? options.revokeHttps(authorization.id, transport.endpoint.mcpUrl)
        : undefined;
    options.store.disconnect(
      authorization.id,
      tokens.clock(),
      action === "forget",
    );
    if (transport?.endpoint.kind === "agent")
      void options.deliverAgentRevocations(transport.id);
    const downstreamRevoked = await notify?.then(
      () => true,
      () => false,
    );
    const message =
      action === "forget"
        ? paragraph("forgotten")
        : transport?.endpoint.kind === "agent"
          ? paragraph("disconnectedAgent")
          : downstreamRevoked
            ? paragraph("disconnected")
            : paragraph("disconnectedGateway");
    const response = page("connection", message + connectionsLink);
    if (action === "forget")
      response.headers.append(
        "Set-Cookie",
        cookie(`relay_manage_${authorization.id}`, "", 0),
      );
    return response;
  }

  return {
    showConsent,
    submitConsent,
    handle,
    managedAuthorization,
    cleanup: switches.cleanup,
  };
}

function equal(left: string, right: string): boolean {
  return timingSafeEqual(
    createHash("sha256").update(left).digest(),
    createHash("sha256").update(right).digest(),
  );
}

function readCookie(request: Request, name: string): string {
  const item = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  return item?.slice(name.length + 1) ?? "";
}

function cookie(name: string, value: string, lifetimeMs: number): string {
  return `${name}=${value}; Path=/oauth; Max-Age=${Math.floor(lifetimeMs / 1000)}; Secure; HttpOnly; SameSite=Lax`;
}

function redirect(location: string | URL): Response {
  // CSP host sources cannot express IPv6 literals. End the form submission
  // before navigating to this callback, keeping form-action limited to HTTPS.
  if (
    location instanceof URL &&
    location.protocol === "http:" &&
    location.hostname === "[::1]"
  )
    return new Response(
      `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${escape(location.href)}">`,
      {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy":
            "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        },
      },
    );
  return new Response(null, {
    status: 303,
    headers: {
      Location: String(location),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

function escape(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ] ?? char,
  );
}

export interface SwitchRouting {
  browserView: typeof browserView;
  escape: typeof escape;
  cookie: typeof cookie;
  redirect: typeof redirect;
  pending: Map<string, Pending | PendingReauthentication | PendingSwitch>;
  get(
    request: Request,
    id: string | null,
  ): Pending | PendingReauthentication | PendingSwitch | undefined;
  atCapacity(peer: string | undefined): boolean;
  prune(): void;
  startHttps(
    request: Request,
    entry: PendingSwitch,
    renderer: string,
    scopes: readonly RendererMcpScope[],
  ): Promise<Response>;
}

function addressError(
  error: unknown,
  fallback: BrowserMessage = "relayHint",
): BrowserMessage {
  if (error instanceof InvalidRendererAddress) return "enterUrl";
  if (error instanceof HttpsUnavailableError) return "unreachableHint";
  if (
    (error instanceof DispatchFailure &&
      error.code === "renderer_upgrade_required") ||
    (error instanceof HttpsResponseError && error.status === 426)
  )
    return "updateHint";
  return error instanceof HttpsResponseError ? "relayHint" : fallback;
}

function browserView(request: Request) {
  const locale = resolveDisplayLocale({
    preferred: preferredDisplayLanguages(
      request.headers.get("Accept-Language") ?? undefined,
    ),
  });
  const messages = browserMessages[locale];
  const text = (key: BrowserMessage) => escape(messages[key]);
  const row = (key: BrowserMessage, value: string) =>
    `<dt>${text(key)}</dt><dd>${value}</dd>`;
  const permissions = (
    scopes: readonly RendererMcpScope[],
    view: "confirmation" | "overview",
  ) => permissionList(scopes, locale, escape, view);
  const formatDate = (iso: string) =>
    escape(displayTime(iso, locale, "UTC") ?? "—");
  const identifier = (
    label: "privateRenderer" | "signedInAccount",
    id: string,
  ) =>
    `<details><summary>${text(label)}</summary> <small><bdi>${escape(id)}</bdi></small></details>`;
  const privateServer = (id: string) => identifier("privateRenderer", id);
  const accountLabel = (id: string, name?: string | null) =>
    name && name !== id
      ? `<bdi>${escape(name)}</bdi>`
      : identifier("signedInAccount", id);
  return {
    row,
    accountLabel,
    privateServer,
    cancelChoice: () =>
      permissionChoice("allow_cancel", "mcp:cancel", locale, escape),
    permissions,
    formatDate,
    zoneLabel: escape(dateZone(locale, "UTC")),
    addressError,
    review: (
      server: string | { instanceId: string },
      account: string,
      scopes: readonly RendererMcpScope[],
      displayName?: string | null,
    ) =>
      `<dl>${row("installation", typeof server === "string" ? escape(server) : privateServer(server.instanceId))}${row("account", accountLabel(account, displayName))}${row("permissions", permissions(scopes, "confirmation"))}</dl>`,
    codePanel: (code: string, expiresAt: number, now: number) => {
      const iso = new Date(expiresAt).toISOString();
      const minutes = Math.ceil((expiresAt - now) / 60_000);
      const duration = new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "minute",
        unitDisplay: "long",
      }).format(minutes);
      const time = `<time datetime="${iso}">${escape(locale === "ja" ? duration.replace(/\s+/gu, "") : duration)}</time>`;
      return `<p class="code">${code.slice(0, 4)}<span>${code.slice(4)}</span></p><p>${text("enterCode").replace("/oauth/relay", '<span class="nowrap">/oauth/relay</span>')}</p><p class="small muted">${text("validUntil").replace("{time}", time)}</p>`;
    },
    addressField: (address = "", error?: BrowserMessage) =>
      `<div class="field"><label for="renderer">${text("httpsUrl")}</label><small id="address-hint">${text("addressHint")}</small><input id="renderer" type="text" inputmode="url" autocapitalize="none" spellcheck="false" autocomplete="off" name="renderer" value="${escape(address)}" aria-describedby="${error ? "address-hint address-error" : "address-hint"}"${error ? ' aria-invalid="true"' : ""}>${error ? `<p id="address-error" role="alert">${text(error)}</p>` : ""}</div>`,
    text,
    page: (
      key: BrowserMessage,
      content = "",
      status = 200,
      clientRedirectUri?: string,
    ) =>
      page(
        locale,
        messages[key],
        key === "requestExpired"
          ? `<p>${text("restartConnection")}</p>`
          : content,
        status,
        clientRedirectUri,
        key === "connect" ||
          key === "confirm" ||
          key === "confirmRendererSignIn",
      ),
    paragraph: (key: BrowserMessage) => `<p>${text(key)}</p>`,
    button: (action: string, key: BrowserMessage) =>
      `<button name="action" value="${action}"${(action === "deny" && key !== "denyConnection") || action === "switch-cancel" ? ' class="quiet"' : ""}${action === "deny" || action === "pair" ? " formnovalidate" : ""}>${text(key)}</button>`,
    connectionsLink: `<a href="/oauth/connection">${text("viewConnections")}</a>`,
  };
}

// Browsers that apply form-action to the redirect after a submission need the
// client's callback to be an allowed target. HTTPS callbacks are allowed by
// scheme. A loopback callback adds only its own origin.
function formActionSources(clientRedirectUri: string | undefined): string {
  if (clientRedirectUri === undefined || !isLoopbackRedirect(clientRedirectUri))
    return "https:";
  const redirect = new URL(clientRedirectUri);
  // A host source cannot name an IPv6 literal.
  if (redirect.hostname === "[::1]" || redirect.protocol === "https:")
    return "https:";
  return `https: ${redirect.origin}`;
}

function page(
  locale: DisplayLocale,
  title: string,
  content: string,
  status: number,
  clientRedirectUri?: string,
  showProductIcon = false,
): Response {
  return new Response(
    `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>${webFontLinks(locale, escape)}<style>${consentStyle}</style><header>${showProductIcon ? `<span class="gateway-brand">${productIcon}LaTeX Renderer</span>` : "LaTeX Renderer"}</header><main><h1>${escape(title)}</h1>${content}</main></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Language": locale,
        Vary: "Accept-Language",
        "Cache-Control": "no-store",
        // Keep Origin on same-origin form POSTs without sending query parameters.
        // The callback response itself sets no-referrer.
        "Referrer-Policy": "strict-origin",
        "Content-Security-Policy": `default-src 'none'; font-src 'self'; style-src 'self' 'sha256-${createHash("sha256").update(consentStyle).digest("base64")}'; base-uri 'none'; form-action ${formActionSources(clientRedirectUri)}; frame-ancestors 'none'`,
      },
    },
  );
}
