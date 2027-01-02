import { randomBytes } from "node:crypto";
import {
  consentIdBytes,
  cookieSecretBytes,
  relayConsentCookiePrefix,
} from "@latex-renderer/contracts/request-id";
import type {
  BrowserOptions,
  PendingFlow,
  SwitchRouting,
} from "./browser-consent.js";
import type { BrowserMessage } from "./browser-messages.js";
import {
  isActiveAuthorization,
  canSwitchScopes,
  type ConnectionAuthorization,
  type SwitchTarget,
} from "./connections.js";
import type { HttpsCredentials } from "./https-credential-keys.js";
import type { verifyHttpsRenderer } from "./https-dispatch.js";
import {
  registeredCallbackHosts,
  registeredClientLabel,
} from "./oauth-clients.js";
import { consentProof, type SwitchPairingRequest } from "./oauth-tokens.js";
import { peerKey } from "./rate-limit.js";
import { DispatchFailure } from "./renderer-dispatch.js";
import { RendererScopeMismatch } from "./renderer-https-oauth.js";

export interface PendingSwitch extends PendingFlow {
  purpose: "switch";
  original: ConnectionAuthorization;
  pairing?: SwitchPairingRequest;
  target?: SwitchTarget;
  verifying?: boolean;
  summary?: string;
}

export function createTransportSwitch(
  options: BrowserOptions,
  routing: SwitchRouting,
) {
  const { store, tokens } = options;
  const { pending, browserView, escape, redirect } = routing;
  const delivering = new Set<string>();

  async function cleanup(now: number, id?: string): Promise<boolean> {
    try {
      routing.prune();
      for (const item of store.dueHttpsRevocations(now, id)) {
        if (delivering.has(item.id)) continue;
        delivering.add(item.id);
        try {
          await options.revokeHttps(item.authorizationId, item.mcpUrl, item);
          store.acknowledgeHttpsRevocation(item.id);
        } catch {
          // Leave the sealed credentials available to the next cleanup run.
          console.error(
            JSON.stringify({
              event: "public_mcp_gateway.https_revocation_pending",
            }),
          );
          if (id) return false;
        } finally {
          delivering.delete(item.id);
        }
      }
      return true;
    } catch {
      console.error(
        JSON.stringify({
          event: "public_mcp_gateway.https_revocation_pending",
        }),
      );
      return false;
    }
  }

  function current(
    entry: PendingSwitch,
    grant: ConnectionAuthorization | undefined,
  ) {
    return (
      grant &&
      grant.id === entry.original.id &&
      grant.transportId === entry.original.transportId &&
      grant.localGrantId === entry.original.localGrantId &&
      isActiveAuthorization(grant, tokens.clock()) &&
      store.transport(grant.transportId)?.disabledAt === null
    );
  }

  function form(request: Request, entry: PendingSwitch, content: string) {
    const { button } = browserView(request);
    return `<form method="post" action="/oauth/connection"><input type="hidden" name="id" value="${entry.original.id}"><input type="hidden" name="flow" value="${entry.session.id}">${content}${button("switch-cancel", "cancel")}</form>`;
  }

  async function abandon(entry: PendingSwitch) {
    pending.delete(entry.session.id);
    if (entry.pairing)
      tokens.storage.consumeConsent(
        consentProof(entry.session, entry.pairing),
        tokens.clock(),
      );
    else await cleanup(tokens.clock(), entry.session.id);
  }

  async function refuse(
    request: Request,
    entry: PendingSwitch,
    reason: BrowserMessage,
  ) {
    await abandon(entry);
    const { page, connectionsLink } = browserView(request);
    return page(reason, connectionsLink, 409);
  }

  function start(request: Request, original: ConnectionAuthorization) {
    const { page, button, codePanel, addressField } = browserView(request);
    routing.prune();
    const transport = store.transport(original.transportId);
    const client = store.authorizationClient(original.id);
    const now = tokens.clock();
    if (
      !isActiveAuthorization(original, now) ||
      transport?.disabledAt !== null ||
      !client
    )
      return page("connectionUnavailable", "", 409);
    const peer = peerKey(request);
    if (routing.atCapacity(peer)) return page("busy", "", 503);
    const lifetimeMs = Math.min(
      options.pairing.lifetimeMs,
      original.expiresAt - now,
    );
    const pairing =
      transport.endpoint.kind === "https"
        ? {
            authorizationId: original.id,
            transportId: original.transportId,
            clientId: client.id,
            resource: tokens.resource,
            scopes: original.scopes,
            ...(client.callbackHost
              ? { callbackHost: client.callbackHost }
              : {}),
          }
        : undefined;
    const session = pairing
      ? tokens.beginConsent(pairing, { lifetimeMs, capacity: options.capacity })
      : {
          id: randomBytes(consentIdBytes).toString("base64url"),
          browserSecret: randomBytes(cookieSecretBytes).toString("base64url"),
        };
    const entry: PendingSwitch = {
      purpose: "switch",
      session,
      peer,
      original,
      expiresAt: now + lifetimeMs,
      view: { kind: "choose" },
    };
    let response: Response;
    if (pairing) {
      entry.pairing = pairing;
      const code = options.pairing.start(session, pairing);
      entry.view = { kind: "pair", code };
      response = page(
        "connectPrivate",
        `${codePanel(code, entry.expiresAt, tokens.clock())}${form(request, entry, button("switch-status", "checkApproval"))}`,
      );
    } else {
      response = page(
        "changeMethod",
        form(
          request,
          entry,
          addressField() + button("switch-https", "continue"),
        ),
      );
    }
    pending.set(session.id, entry);
    response.headers.append(
      "Set-Cookie",
      routing.cookie(
        `${relayConsentCookiePrefix}${session.id}`,
        session.browserSecret,
        lifetimeMs,
      ),
    );
    return response;
  }

  function review(
    request: Request,
    entry: PendingSwitch,
    target: SwitchTarget,
    instanceId: string,
    localProfileId: string,
    mcpUrl?: string,
  ) {
    const { original } = entry;
    const profile = store.profile(original.profileId);
    const old = store.transport(original.transportId);
    if (
      routing.get(request, entry.session.id) !== entry ||
      !old ||
      !current(entry, store.authorization(original.id))
    )
      return refuse(request, entry, "requestExpired");
    if (
      instanceId !== original.instanceId ||
      profile?.localProfileId !== localProfileId ||
      (target.kind === "https" && !store.matchesInstance(target.instance))
    )
      return refuse(request, entry, "switchMismatch");
    if (!canSwitchScopes(original.scopes, target.scopes))
      return refuse(request, entry, "switchPermissions");

    const {
      text,
      page,
      review: reviewRows,
      row,
      button,
    } = browserView(request);
    const label =
      old.endpoint.kind === "https"
        ? escape(new URL(old.endpoint.mcpUrl).hostname)
        : text("privateRenderer");
    const client = store.authorizationClient(original.id);
    const clientHost = client && URL.parse(client.id)?.hostname;
    const host =
      clientHost ||
      (client?.callbackHost && registeredClientLabel(client.callbackHost));
    const registration =
      client && !host ? store.dcrClient(client.id) : undefined;
    const identity = host
      ? row(clientHost ? "requestedBy" : "returnsTo", escape(host))
      : registration
        ? row("registeredHosts", escape(registeredCallbackHosts(registration)))
        : row("requestedBy", text("unknownClient"));
    const route =
      target.kind === "agent"
        ? `HTTPS → ${text("agent")}`
        : `${text("agent")} → HTTPS`;
    const displayName =
      target.kind === "https"
        ? (target.displayName ?? profile.displayName)
        : profile.displayName;
    entry.target = target;
    entry.summary = `<p><strong>${label}</strong></p><dl>${identity}${row("method", route)}</dl>${reviewRows(mcpUrl ? new URL(mcpUrl).hostname : instanceId, localProfileId, target.scopes, displayName)}`;
    return page(
      "changeMethod",
      entry.summary +
        form(request, entry, button("switch-confirm", "changeMethod")),
    );
  }

  /** Saves new credentials for revocation until their flow is confirmed. */
  async function stage(
    entry: PendingFlow,
    id: string,
    authorizationId: string,
    mcpUrl: string,
    credentials: HttpsCredentials,
  ) {
    entry.expiresAt = Math.min(entry.expiresAt, credentials.expiresAt);
    try {
      store.stageHttpsRevocation(
        {
          id,
          authorizationId,
          mcpUrl,
          generation: 1,
          envelope: options.keys.seal(authorizationId, credentials),
        },
        entry.expiresAt,
        tokens.clock(),
      );
      // An abandoned flow has no further request. The hourly cleanup retries.
      setTimeout(() => {
        pending.delete(entry.session.id);
        void cleanup(entry.expiresAt, id);
      }, entry.expiresAt - tokens.clock()).unref();
    } catch (error) {
      try {
        await options.revokeHttps(authorizationId, mcpUrl, credentials);
      } catch {
        console.error(
          JSON.stringify({
            event: "public_mcp_gateway.https_revocation_failed",
          }),
        );
      }
      throw error;
    }
  }

  function reviewHttps(
    request: Request,
    entry: PendingSwitch,
    identity: Awaited<ReturnType<typeof verifyHttpsRenderer>>,
    credentials: HttpsCredentials,
    mcpUrl: string,
    displayName?: string,
  ) {
    return review(
      request,
      entry,
      {
        kind: "https",
        id: entry.session.id,
        instance: identity.instance,
        localProfileId: identity.profile,
        ...(displayName ? { displayName } : {}),
        localGrantId: identity.grant,
        scopes: credentials.scopes,
        contactedAt: tokens.clock(),
      },
      identity.instance.id,
      identity.profile,
      mcpUrl,
    );
  }

  async function failed(
    request: Request,
    entry: PendingSwitch,
    error: unknown,
  ) {
    if (error instanceof RendererScopeMismatch)
      return refuse(request, entry, "switchPermissions");
    await abandon(entry);
    return undefined;
  }

  async function submit(
    request: Request,
    grant: ConnectionAuthorization,
    action: string,
    fields: URLSearchParams,
  ) {
    const {
      page,
      paragraph,
      button,
      connectionsLink,
      codePanel,
      addressField,
      addressError,
    } = browserView(request);
    if (action === "switch") return start(request, grant);
    const entry = routing.get(request, fields.get("flow"));
    if (entry?.purpose !== "switch" || entry.original.id !== grant.id)
      return action === "switch-status" &&
        store.transport(grant.transportId)?.endpoint.kind === "https"
        ? page(
            "codeExpired",
            `<form method="post" action="/oauth/connection"><input type="hidden" name="id" value="${grant.id}">${button("switch", "useCode")}</form>${connectionsLink}`,
            400,
          )
        : page("requestExpired", "", 400);
    if (action === "switch-cancel") {
      await abandon(entry);
      return redirect(`${tokens.issuer}/oauth/connection`);
    }
    if (!current(entry, grant))
      return refuse(request, entry, "connectionUnavailable");
    if (action === "switch-https" && entry.view.kind === "choose") {
      const renderer = fields.get("renderer") ?? "";
      try {
        return await routing.startHttps(request, entry, renderer, grant.scopes);
      } catch (error) {
        const active = routing.get(request, entry.session.id);
        if (active?.view.kind !== "choose" || active !== entry)
          return page("requestExpired", "", 400);
        return page(
          "changeMethod",
          form(
            request,
            entry,
            addressField(renderer, addressError(error)) +
              button("switch-https", "continue"),
          ),
          400,
        );
      }
    }
    if (
      action === "switch-status" &&
      entry.pairing &&
      entry.view.kind === "pair"
    ) {
      if (store.pairingRefused(entry.session.id))
        return refuse(request, entry, "switchPermissions");
      const proof = consentProof(entry.session, entry.pairing);
      const approved = options.pairing.approvedGrant(proof);
      if (!approved)
        return page(
          "waiting",
          codePanel(entry.view.code, entry.expiresAt, tokens.clock()) +
            form(request, entry, button("switch-status", "checkApproval")),
        );
      return review(
        request,
        entry,
        { kind: "agent", proof, ...approved },
        approved.instanceId,
        approved.localProfileId,
      );
    }
    if (action !== "switch-confirm" || !entry.target)
      return page("invalidRequest", "", 400);
    const target = entry.target;
    if (target.kind === "agent") {
      const busy = () =>
        page(
          "busy",
          (entry.summary ?? "") +
            form(request, entry, button("switch-confirm", "changeMethod")),
          503,
        );
      if (entry.verifying) return busy();
      entry.verifying = true;
      let verified;
      try {
        verified = await options.verifyAgentGrant?.(target, request.signal);
      } catch (error) {
        if (
          error instanceof DispatchFailure &&
          error.code === "renderer_upgrade_required"
        )
          return await refuse(request, entry, "updateRequired");
        // Without an answer the approval still stands, so it can be confirmed again.
        return busy();
      } finally {
        entry.verifying = false;
      }
      // A cancelled request changes nothing, so another confirmation can follow.
      if (request.signal.aborted) return busy();
      if (!verified || routing.get(request, entry.session.id) !== entry)
        return refuse(request, entry, "connectionUnavailable");
    }
    if (!store.switchTransport(entry.original, target, tokens.clock()))
      return refuse(request, entry, "connectionUnavailable");
    pending.delete(entry.session.id);
    if (target.kind === "https")
      void options.deliverAgentRevocations(grant.transportId);
    else if (!(await cleanup(tokens.clock(), entry.session.id)))
      return page(
        "changeMethod",
        paragraph("switchRevocationPending") + connectionsLink,
      );
    return redirect(`${tokens.issuer}/oauth/connection`);
  }

  return { current, stage, reviewHttps, failed, submit, cleanup };
}
