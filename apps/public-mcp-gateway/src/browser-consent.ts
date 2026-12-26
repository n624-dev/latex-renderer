import { consentStyle } from "./consent-style.js";
import {
  consentIdBytes,
  cookieSecretBytes,
  relayConsentCookiePrefix,
} from "@latex-renderer/contracts/request-id";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { RendererMcpScope } from "@latex-renderer/contracts";
import { readBoundedBody } from "@latex-renderer/shared/bounded-body";
import {
  preferredDisplayLanguages,
  resolveDisplayLocale,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";
import { DEFAULT_NEGOTIATED_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import {
  authorizationLifetimeMs,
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
import { discoverRendererHttps } from "./renderer-https-discovery.js";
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
import { HttpsResponseError, type HttpsJsonClient } from "./https-json.js";
import { recordHttpsContact, verifyHttpsRenderer } from "./https-dispatch.js";
import type { RelayReferences } from "./relay-references.js";

import {
  createTransportSwitch,
  type PendingSwitch,
} from "./transport-switch.js";

export interface PendingFlow {
  session: ConsentSession;
  peer: string | undefined;
  expiresAt: number;
  view:
    | { kind: "choose" }
    | { kind: "pair"; code: string }
    | { kind: "https"; attempt: RendererAuthorizationAttempt }
    | { kind: "verifying-https" }
    | {
        kind: "review-https";
        attempt: RendererAuthorizationAttempt;
        credentials: HttpsCredentials;
        identity: Awaited<ReturnType<typeof verifyHttpsRenderer>>;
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

  function show(request: Request, entry: Pending): Response {
    const view = browserView(request);
    const { text, paragraph, button, permissions } = view;
    const id = entry.session.id;
    const { redirectUri } = entry.authorization;
    // Every page of this flow can end with a redirect to the client callback.
    const page = (key: BrowserMessage, content: string) =>
      view.page(key, content, 200, redirectUri);
    // The hosts come from verified URLs. The name is only what the client says.
    const identity = [
      ...(entry.client.clientIdHost === null
        ? []
        : [
            `<dt>${text("requestedBy")}</dt><dd><strong>${escape(entry.client.clientIdHost)}</strong></dd>`,
          ]),
      `<dt>${text("returnsTo")}</dt><dd><strong>${escape(callbackHost(redirectUri))}</strong></dd>`,
      ...(entry.client.declaredName === null
        ? []
        : [
            `<dt>${text("declaredName")}</dt><dd>${escape(entry.client.declaredName)}</dd>`,
          ]),
    ].join("");
    const localApp = isLoopbackRedirect(redirectUri)
      ? `<p><strong>${text("localAppWarning")}</strong></p>`
      : "";
    const form = (content: string) =>
      `<dl>${identity}</dl>${localApp}<form method="post" action="/oauth/authorize"><input type="hidden" name="flow" value="${id}">${content}</form>`;
    if (entry.view.kind === "choose")
      return page(
        "connect",
        form(
          `<label>${text("httpsUrl")} <input type="url" name="renderer" placeholder="https://renderer.example.com/mcp"></label> ${button("https", "connectHttps")} ${button("pair", "useCode")} ${button("deny", "cancel")}`,
        ),
      );
    if (entry.view.kind === "pair") {
      const reviewed = options.pairing.approved(
        entry.session,
        entry.authorization,
      );
      return page(
        reviewed ? "confirm" : "waiting",
        reviewed
          ? `<p>${text("installation")} · ${escape(reviewed.instanceId)}<br>${text("account")} · ${escape(reviewed.localProfileId)}<br>${text("permissions")} · ${permissions(reviewed.scopes)}</p>${form(`${button("approve", "confirm")} ${button("deny", "cancel")}`)}`
          : `${paragraph("enterCode")}<p class="code">${entry.view.code}</p>${form(`${button("status", "checkApproval")} ${button("deny", "cancel")}`)}`,
      );
    }
    if (entry.view.kind === "review-https") {
      const { attempt, identity, credentials } = entry.view;
      const required = credentials.scopes.filter(
        (scope) => scope !== "mcp:cancel",
      );
      const cancellation = credentials.scopes.includes("mcp:cancel")
        ? `<label><input name="allow_cancel" type="checkbox" value="1"> ${text("allowCancel")}</label>`
        : "";
      return page(
        "confirm",
        `<p>${text("installation")} · ${escape(attempt.connection.issuer)}<br>${text("account")} · ${escape(identity.profile)}<br>${text("permissions")} · ${permissions(required)}</p>${form(`${cancellation}${button("approve", "confirm")} ${button("deny", "cancel")}`)}`,
      );
    }
    return page("waiting", form(button("deny", "cancel")));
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
    const { page, paragraph } = browserView(request);
    const entry = get(request, fields.get("flow"));
    if (entry?.purpose !== "connect") return page("requestExpired", "", 400);
    const action = fields.get("action");
    if (action === "deny") {
      pending.delete(entry.session.id);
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
      const renderer = fields.get("renderer");
      if (!renderer) return page("enterUrl", "", 400);
      try {
        return await startHttps(
          request,
          entry,
          renderer,
          entry.authorization.scopes,
        );
      } catch {
        return page("rendererNotVerified", paragraph("checkRenderer"), 400);
      }
    }
    if (action !== "approve") return page("invalidRequest", "", 400);
    if (entry.view.kind === "pair") {
      const approved = options.pairing.approved(
        entry.session,
        entry.authorization,
      );
      if (!approved) return show(request, entry);
      if (
        approved.scopes.includes("mcp:delete") &&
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
    const scopes = credentials.scopes.filter(
      (scope) => scope !== "mcp:cancel" || fields.get("allow_cancel") === "1",
    );
    if (scopes.length === 0) return page("selectPermission", "", 400);
    if (
      scopes.includes("mcp:delete") &&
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
    );
    let location: URL;
    try {
      location = tokens.completeConsent(
        entry.session,
        entry.authorization,
        authorization.id,
        scopes,
      );
    } catch (error) {
      options.store.revokeAuthorization(authorization.id, now);
      throw error;
    }
    recordHttpsContact(options.store, transport.id, contactedAt);
    pending.delete(entry.session.id);
    return managedRedirect(location, authorization);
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
      renderer,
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
    const attempt = client.authorize(clientId, callback, scopes);
    entry.view = { kind: "https", attempt };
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
        localGrantId: identity.grant,
        scopes: credentials.scopes,
        envelope: options.keys.seal(authorization.id, credentials),
      },
      tokens.clock(),
    );
    if (renewed)
      recordHttpsContact(options.store, authorization.transportId, contactedAt);
    pending.delete(entry.session.id);
    return renewed
      ? redirect(`${tokens.issuer}/oauth/connection`)
      : page("cannotRenew", connectionsLink, 409);
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    if (url.origin !== tokens.issuer) return undefined;
    if (
      url.pathname !== "/oauth/renderer/callback" &&
      url.pathname !== "/oauth/connection"
    )
      return undefined;
    const {
      text,
      page,
      paragraph,
      button,
      permissions,
      connectionsLink,
      formatDate,
    } = browserView(request);
    if (
      url.pathname === "/oauth/renderer/callback" &&
      request.method === "GET"
    ) {
      prune();
      const state = url.searchParams.get("state");
      const entry = [...pending.values()].find(
        (candidate) =>
          candidate.view.kind === "https" &&
          candidate.view.attempt.state === state,
      );
      if (entry?.view.kind !== "https" || !get(request, entry.session.id))
        return page("requestExpired", "", 400);
      const existing =
        entry.purpose === "reauthenticate"
          ? managedAuthorization(request, entry.authorizationId)
          : undefined;
      if (
        entry.purpose === "switch" &&
        !switches.current(
          entry,
          managedAuthorization(request, entry.original.id),
        )
      )
        return page("requestExpired", "", 400);
      if (
        entry.purpose === "reauthenticate" &&
        (!existing || !reauthenticationAvailable(existing))
      )
        return page("requestExpired", "", 400);
      const { attempt } = entry.view;
      entry.view = { kind: "verifying-https" };
      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(options.timeoutMs),
      ]);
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
          entry.purpose === "switch"
            ? (received) =>
                switches.stage(entry, attempt.connection.resource, received)
            : undefined,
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
          );
        if (get(request, entry.session.id)?.view.kind !== "verifying-https")
          return page("requestExpired", "", 400);
        if (
          existing &&
          (existing.instanceId !== identity.instance.id ||
            options.store.profile(existing.profileId)?.localProfileId !==
              identity.profile ||
            existing.scopes.length !== credentials.scopes.length ||
            !existing.scopes.every((scope) =>
              credentials.scopes.includes(scope),
            ))
        ) {
          pending.delete(entry.session.id);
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
          contactedAt: tokens.clock(),
        };
        return entry.purpose === "connect"
          ? show(request, entry)
          : page(
              "confirmRendererSignIn",
              `<p>${text("installation")} · ${escape(attempt.connection.issuer)}<br>${text("account")} · ${escape(identity.profile)}<br>${text("permissions")} · ${permissions(credentials.scopes)}</p><form method="post" action="/oauth/connection"><input type="hidden" name="id" value="${entry.authorizationId}"><input type="hidden" name="flow" value="${entry.session.id}">${button("confirm-reauthentication", "confirmSignIn")}</form>${connectionsLink}`,
            );
      } catch (error) {
        if (entry.purpose === "switch") {
          const failure = await switches.failed(request, entry, error);
          if (failure) return failure;
        }
        if (entry.purpose === "reauthenticate")
          pending.delete(entry.session.id);
        if (
          (error instanceof DispatchFailure &&
            error.code === "renderer_upgrade_required") ||
          (error instanceof HttpsResponseError && error.status === 426)
        )
          return page("updateRequired", paragraph("checkRenderer"), 400);
        return page("rendererNotVerified", paragraph("checkRenderer"), 400);
      }
    }
    if (url.pathname !== "/oauth/connection") return undefined;
    if (request.method === "GET") {
      const names = [
        ...(request.headers.get("Cookie") ?? "").matchAll(
          /(?:^|;\s*)relay_manage_(authorization_[a-f0-9]{32})=/g,
        ),
      ];
      const entries = names.slice(0, options.capacity).flatMap((match) => {
        const authorization = managedAuthorization(request, match[1] ?? "");
        const transport =
          authorization && options.store.transport(authorization.transportId);
        if (!authorization || !transport) return [];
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
        let clientLabel = `<br>${text("unknownClient")}`;
        if (identity) {
          clientLabel = `<br>${text(clientHost ? "requestedBy" : "returnsTo")} · <strong>${escape(identity)}</strong>`;
        } else if (registration) {
          clientLabel = `<br>${text("registeredHosts")} · <strong>${escape(registeredCallbackHosts(registration))}</strong>`;
        }
        if (declared)
          clientLabel += `<br><small>${text("declaredName")} · ${escape(declared)}</small>`;
        const profile = options.store.profile(authorization.profileId);
        const label =
          profile?.displayName ||
          (transport.endpoint.kind === "https"
            ? new URL(transport.endpoint.mcpUrl).hostname
            : "");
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
            : `${text(status)} · ${text("maintenance")}`
          : text(status);
        const contact =
          transport.lastContactAt === null
            ? null
            : new Date(transport.lastContactAt).toISOString();
        const lastContact =
          transport.endpoint.kind === "https"
            ? `<br>${text("lastContact")} ${
                contact
                  ? `<time datetime="${contact}">${formatDate(contact)}</time>`
                  : text("unavailable")
              }`
            : "";
        return [
          `<form method="post"><p><strong>${label ? escape(label) : text("privateRenderer")}</strong>${clientLabel}<br>${statusText} · ${transport.endpoint.kind === "https" ? "HTTPS" : text("agent")}<br>${permissions(authorization.scopes)}${lastContact}</p><input name="id" type="hidden" value="${authorization.id}">${!expired && !disconnected && !authorization.reauthRequired ? button("switch", "changeMethod") : ""}${reauthenticationAvailable(authorization) ? button("reauthenticate", "signInAgain") : ""}${authorization.revokedAt === null && !expired ? `<details><summary>${text("disconnect")}…</summary><p>${text("disconnectImpact")}</p>${button("disconnect", "disconnect")}</details>` : button("forget", "forget")}</form>`,
        ];
      });
      return page(
        "connections",
        entries.join("") || paragraph("noConnections"),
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

function browserView(request: Request) {
  const locale = resolveDisplayLocale({
    preferred: preferredDisplayLanguages(
      request.headers.get("Accept-Language") ?? undefined,
    ),
  });
  const messages = browserMessages[locale];
  const text = (key: BrowserMessage) => escape(messages[key]);
  const scopeLabels = {
    "mcp:read": "readScope",
    "mcp:render": "renderScope",
    "mcp:cancel": "cancelScope",
    "mcp:delete": "deleteScope",
  } as const satisfies Record<RendererMcpScope, BrowserMessage>;

  return {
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
      ),
    paragraph: (key: BrowserMessage) => `<p>${text(key)}</p>`,
    button: (action: string, key: BrowserMessage) =>
      `<button name="action" value="${action}"${action === "deny" || action === "pair" ? " formnovalidate" : ""}>${text(key)}</button>`,
    permissions: (scopes: readonly RendererMcpScope[]) =>
      escape(
        new Intl.ListFormat(locale).format(
          scopes.map((scope) => messages[scopeLabels[scope]]),
        ),
      ),
    connectionsLink: `<a href="/oauth/connection">${text("viewConnections")}</a>`,
    formatDate: (iso: string) =>
      escape(
        new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeStyle: "long",
          timeZone: "UTC",
        }).format(new Date(iso)),
      ),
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
): Response {
  return new Response(
    `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title><style>${consentStyle}</style><header>LaTeX Renderer</header><main><h1>${escape(title)}</h1>${content}</main></html>`,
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
        "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action ${formActionSources(clientRedirectUri)}; frame-ancestors 'none'`,
      },
    },
  );
}
