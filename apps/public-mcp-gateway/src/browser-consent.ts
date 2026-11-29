import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { RendererMcpScope } from "@latex-renderer/contracts";
import { readBoundedBody } from "@latex-renderer/shared/bounded-body";
import { DEFAULT_NEGOTIATED_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import {
  authorizationLifetimeMs,
  GatewayOAuthTokens,
  type ConsentSession,
  type OAuthAuthorizationRequest,
} from "./oauth-tokens.js";
import type { GatewayAgentPairing } from "./agent-pairing.js";
import { expiredConnectionRetentionMs } from "./oauth-clients.js";
import { discoverRendererHttps } from "./renderer-https-discovery.js";
import {
  RendererHttpsOAuth,
  type RendererAuthorizationAttempt,
} from "./renderer-https-oauth.js";
import type { ConnectionAuthorization, ConnectionStore } from "./connections.js";
import {
  HttpsCredentialKeys,
  type HttpsCredentials,
} from "./https-credential-keys.js";
import type { HttpsJsonClient } from "./https-json.js";
import { recordHttpsContact, verifyHttpsRenderer } from "./https-dispatch.js";
import type { RelayReferences } from "./relay-references.js";

interface PendingFlow {
  session: ConsentSession;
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
};
type PendingReauthentication = PendingFlow & {
  purpose: "reauthenticate";
  authorizationId: string;
};

export function createBrowserConsent(options: {
  tokens: GatewayOAuthTokens;
  pairing: GatewayAgentPairing;
  store: ConnectionStore;
  keys: HttpsCredentialKeys;
  references: RelayReferences;
  capacity: number;
  timeoutMs: number;
  maxMetadataBytes: number;
  request?: HttpsJsonClient;
  revokeHttps: (authorizationId: string, mcpUrl: string) => Promise<void>;
  agentOnline: (transportId: string) => boolean;
  deliverAgentRevocations: (transportId: string) => Promise<void>;
}) {
  const { tokens } = options;
  const pending = new Map<string, Pending | PendingReauthentication>();
  const callback = `${tokens.issuer}/oauth/renderer/callback`;

  function prune(): void {
    const now = tokens.clock();
    for (const [id, entry] of pending)
      if (entry.expiresAt <= now) pending.delete(id);
  }

  function get(request: Request, id: string | null) {
    prune();
    if (!id || !/^[A-Za-z0-9_-]{32}$/.test(id)) return undefined;
    const entry = pending.get(id);
    return entry &&
      equal(
        readCookie(request, `relay_consent_${id}`),
        entry.session.browserSecret,
      )
      ? entry
      : undefined;
  }

  function show(entry: Pending): Response {
    const id = entry.session.id;
    const clientHost = escape(
      new URL(entry.authorization.redirectUri).hostname,
    );
    const form = (content: string) =>
      `<p><strong>${clientHost}</strong></p><form method="post" action="/oauth/authorize"><input type="hidden" name="flow" value="${id}">${content}</form>`;
    const button = (value: string, label: string) =>
      `<button name="action" value="${value}">${label}</button>`;
    if (entry.view.kind === "choose")
      return page(
        "Connect LaTeX Renderer",
        form(
          `<label>Renderer HTTPS URL <input type="url" name="renderer" placeholder="https://renderer.example.com/mcp"></label> ${button("https", "Connect with HTTPS")} ${button("pair", "Use a connection code")} ${button("deny", "Cancel")}`,
        ),
      );
    if (entry.view.kind === "pair") {
      const reviewed = options.pairing.approved(
        entry.session,
        entry.authorization,
      );
      return page(
        "Connect a private Renderer",
        reviewed
          ? `<p>Installation: ${escape(reviewed.instanceId)}<br>Account: ${escape(reviewed.localProfileId)}<br>Permissions: ${escape(reviewed.scopes.join(", "))}</p>${form(`${button("approve", "Confirm connection")} ${button("deny", "Cancel")}`)}`
          : `<p>Enter this code in your Renderer’s ChatGPT connection settings.</p><p class="code">${entry.view.code}</p>${form(`${button("status", "Check approval")} ${button("deny", "Cancel")}`)}`,
      );
    }
    if (entry.view.kind === "review-https") {
      const { attempt, identity, credentials } = entry.view;
      const required = credentials.scopes.filter(
        (scope) => scope !== "mcp:cancel",
      );
      const cancellation = credentials.scopes.includes("mcp:cancel")
        ? '<label><input name="allow_cancel" type="checkbox" value="1"> Allow cancelling render jobs</label>'
        : "";
      return page(
        "Confirm connection",
        `<p>Renderer: ${escape(attempt.connection.issuer)}<br>Account: ${escape(identity.profile)}<br>Permissions: ${escape(required.join(", "))}</p>${form(`${cancellation}${button("approve", "Confirm connection")} ${button("deny", "Cancel")}`)}`,
      );
    }
    return page(
      "Waiting for Renderer authorization",
      form(button("deny", "Cancel")),
    );
  }

  function showConsent(
    _request: Request,
    authorization: OAuthAuthorizationRequest,
  ): Promise<Response> {
    prune();
    if (pending.size >= options.capacity)
      return Promise.resolve(page("Try again later", "", 503));
    const session = tokens.beginConsent(authorization, {
      lifetimeMs: options.pairing.lifetimeMs,
      capacity: options.capacity,
    });
    const entry: Pending = {
      purpose: "connect",
      session,
      authorization,
      expiresAt: tokens.clock() + options.pairing.lifetimeMs,
      view: { kind: "choose" },
    };
    pending.set(session.id, entry);
    const response = show(entry);
    response.headers.append(
      "Set-Cookie",
      cookie(
        `relay_consent_${session.id}`,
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
    const entry = get(request, fields.get("flow"));
    if (entry?.purpose !== "connect")
      return page("Connection request expired", "", 400);
    const action = fields.get("action");
    if (action === "deny") {
      pending.delete(entry.session.id);
      return redirect(tokens.denyConsent(entry.session, entry.authorization));
    }
    if (action === "status") return show(entry);
    if (action === "pair" && entry.view.kind === "choose") {
      entry.view = {
        kind: "pair",
        code: options.pairing.start(entry.session, entry.authorization),
      };
      return show(entry);
    }
    if (action === "https" && entry.view.kind === "choose") {
      const renderer = fields.get("renderer");
      if (!renderer) return page("Enter a Renderer HTTPS URL", "", 400);
      return startHttps(request, entry, renderer, entry.authorization.scopes);
    }
    if (action !== "approve")
      return page("Invalid connection request", "", 400);
    if (entry.view.kind === "pair") {
      const approved = options.pairing.approved(
        entry.session,
        entry.authorization,
      );
      if (!approved) return show(entry);
      if (
        approved.scopes.includes("mcp:delete") &&
        !options.store.hasBaseAccess(
          approved.instanceId,
          approved.localProfileId,
          tokens.clock(),
        )
      )
        return page(
          "Connect with read or render access before approving deletion",
          "",
          403,
        );
      const { location, grant } = tokens.completePairedConsentWithGrant(
        entry.session,
        entry.authorization,
        approved.scopes,
      );
      pending.delete(entry.session.id);
      return managedRedirect(location, grant);
    }
    if (entry.view.kind !== "review-https")
      return page("Connection request expired", "", 400);
    const { attempt, identity, credentials, contactedAt } = entry.view;
    const scopes = credentials.scopes.filter(
      (scope) => scope !== "mcp:cancel" || fields.get("allow_cancel") === "1",
    );
    if (scopes.length === 0)
      return page("Select a permission to continue", "", 400);
    if (
      scopes.includes("mcp:delete") &&
      !options.store.hasBaseAccess(
        identity.instance.id,
        identity.profile,
        tokens.clock(),
      )
    )
      return page(
        "Connect with read or render access before approving deletion",
        "",
        403,
      );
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
    entry: Pending | PendingReauthentication,
    renderer: string,
    scopes: readonly RendererMcpScope[],
  ): Promise<Response> {
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(options.timeoutMs),
    ]);
    const limits = { signal, maxResponseBytes: options.maxMetadataBytes };
    const connection = await discoverRendererHttps(
      renderer, limits, options.request,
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
      return page("Connection request expired", "", 400);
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
        Math.max(0, authorization.expiresAt + expiredConnectionRetentionMs - tokens.clock()),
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
    const endpoint = reauthenticationAvailable(authorization);
    if (!endpoint) return page("This connection cannot be renewed.", "", 409);
    prune();
    if (pending.size >= options.capacity) return page("Try again later", "", 503);
    const session = {
      id: randomBytes(24).toString("base64url"),
      browserSecret: randomBytes(32).toString("base64url"),
    };
    const lifetimeMs = Math.min(
      options.pairing.lifetimeMs,
      authorization.expiresAt - tokens.clock(),
    );
    const entry: PendingReauthentication = {
      purpose: "reauthenticate",
      authorizationId: authorization.id,
      session,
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
            `relay_consent_${session.id}`,
            session.browserSecret,
            Math.max(0, entry.expiresAt - tokens.clock()),
          ),
        );
      return response;
    } catch {
      pending.delete(session.id);
      return page("Could not reach Renderer", '<a href="/oauth/connection">View connections</a>', 502);
    }
  }

  function confirmReauthentication(
    request: Request,
    authorization: ConnectionAuthorization,
    flowId: string | null,
  ): Response {
    const entry = get(request, flowId);
    if (
      entry?.purpose !== "reauthenticate" ||
      entry.authorizationId !== authorization.id ||
      entry.view.kind !== "review-https"
    )
      return page("Connection request expired", "", 400);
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
      : page("This connection cannot be renewed.", '<a href="/oauth/connection">View connections</a>', 409);
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    if (url.origin !== tokens.issuer) return undefined;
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
        return page("Connection request expired", "", 400);
      const existing =
        entry.purpose === "reauthenticate"
          ? managedAuthorization(request, entry.authorizationId)
          : undefined;
      if (
        entry.purpose === "reauthenticate" &&
        (!existing || !reauthenticationAvailable(existing))
      )
        return page("Connection request expired", "", 400);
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
        const credentials = await client.exchange(attempt, url, signal);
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
        if (get(request, entry.session.id)?.view.kind !== "verifying-https")
          return page("Connection request expired", "", 400);
        if (
          existing &&
          (
            existing.instanceId !== identity.instance.id ||
            options.store.profile(existing.profileId)?.localProfileId !== identity.profile ||
            existing.scopes.length !== credentials.scopes.length ||
            !existing.scopes.every((scope) => credentials.scopes.includes(scope))
          )
        ) {
          pending.delete(entry.session.id);
          return page(
            "Renderer sign-in did not match this connection",
            '<p>Use the original Renderer account and approve its existing permissions. For a different account, start a new connection in your MCP client.</p><a href="/oauth/connection">View connections</a>',
            409,
          );
        }
        entry.view = { kind: "review-https", attempt, credentials, identity, contactedAt: tokens.clock() };
        return entry.purpose === "connect"
          ? show(entry)
          : page(
              "Confirm Renderer sign-in",
              `<p>Renderer: ${escape(attempt.connection.issuer)}<br>Account: ${escape(identity.profile)}<br>Permissions: ${escape(credentials.scopes.join(", "))}</p><form method="post" action="/oauth/connection"><input type="hidden" name="id" value="${entry.authorizationId}"><input type="hidden" name="flow" value="${entry.session.id}"><button name="action" value="confirm-reauthentication">Confirm sign-in</button></form><a href="/oauth/connection">View connections</a>`,
            );
      } catch {
        if (entry.purpose === "reauthenticate") pending.delete(entry.session.id);
        return page(
          "Renderer connection could not be verified",
          "<p>Check the Renderer version and try connecting again.</p>",
          400,
        );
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
        const profile = options.store.profile(authorization.profileId);
        const label =
          profile?.displayName ||
          (transport.endpoint.kind === "https"
            ? new URL(transport.endpoint.mcpUrl).hostname
            : "Private Renderer");
        const expired = authorization.expiresAt <= tokens.clock();
        const status =
          expired
            ? "Expired"
            : authorization.revokedAt !== null || transport.disabledAt !== null
            ? "Disconnected"
            : authorization.reauthRequired
              ? "Sign in again"
              : transport.endpoint.kind === "agent"
                ? options.agentOnline(transport.id)
                  ? "Connected"
                  : "Offline"
                : "Authorized";
        const contact = transport.lastContactAt === null
          ? null
          : new Date(transport.lastContactAt).toISOString();
        const lastContact = transport.endpoint.kind === "https"
          ? `<br>Last successful contact ${contact
            ? `<time datetime="${contact}">${contact.slice(0, 19).replace("T", " ")} UTC</time>`
            : "unavailable"}`
          : "";
        return [
          `<form method="post"><p><strong>${escape(label)}</strong><br>${escape(status)} · ${transport.endpoint.kind === "https" ? "HTTPS" : "Agent"}<br>${escape(authorization.scopes.join(", "))}${lastContact}</p><input name="id" type="hidden" value="${authorization.id}">${reauthenticationAvailable(authorization) ? '<button name="action" value="reauthenticate">Sign in again</button>' : ""}${authorization.revokedAt === null && !expired ? '<button name="action" value="disconnect">Disconnect</button>' : '<button name="action" value="forget">Forget connection</button>'}</form>`,
        ];
      });
      return page(
        "ChatGPT connections",
        entries.join("") || "<p>No connections managed by this browser.</p>",
      );
    }
    if (
      request.method !== "POST" ||
      request.headers.get("Origin") !== tokens.issuer
    )
      return page("Invalid connection request", "", 403);
    const fields = new URLSearchParams(
      await readBoundedBody(request, "application/x-www-form-urlencoded", 1024),
    );
    const authorization = managedAuthorization(request, fields.get("id") ?? "");
    if (!authorization) return page("This connection is unavailable.", "", 404);
    const action = fields.get("action");
    if (action === "reauthenticate")
      return startReauthentication(request, authorization);
    if (action === "confirm-reauthentication")
      return confirmReauthentication(request, authorization, fields.get("flow"));
    if (action !== "disconnect" && action !== "forget")
      return page("Invalid connection request", "", 400);
    const active = authorization.revokedAt === null && authorization.expiresAt > tokens.clock();
    if (action === "forget" && active)
      return page("Disconnect the connection first.", "", 409);
    const transport = options.store.transport(authorization.transportId);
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
    const response = page(
      "ChatGPT connection",
      action === "forget"
        ? '<p>Connection forgotten.</p><a href="/oauth/connection">View connections</a>'
        : transport?.endpoint.kind === "agent"
          ? '<p>Disconnected. Renderer will receive the revocation when the agent is online.</p><a href="/oauth/connection">View connections</a>'
          : downstreamRevoked
            ? '<p>Disconnected.</p><a href="/oauth/connection">View connections</a>'
            : '<p>Disconnected at the gateway. Revoke access in Renderer to close the downstream authorization.</p><a href="/oauth/connection">View connections</a>',
    );
    if (action === "forget")
      response.headers.append(
        "Set-Cookie",
        cookie(`relay_manage_${authorization.id}`, "", 0),
      );
    return response;
  }

  return { showConsent, submitConsent, handle };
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

function page(title: string, content: string, status = 200): Response {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title><style>body{font:1rem system-ui;max-width:32rem;margin:3rem auto;padding:0 1rem;color-scheme:light dark}form,label{display:grid;gap:.75rem}input,button{font:inherit;padding:.55rem}.code{font:bold 2rem monospace;letter-spacing:.15em}</style><main><h1>${escape(title)}</h1>${content}</main></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action https:; frame-ancestors 'none'",
      },
    },
  );
}
