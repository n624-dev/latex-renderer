import { createHash } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import {
  hostnameEvidenceEndpoint,
  type BrowserAuthenticationService,
  type BrowserPrincipal,
} from "@latex-renderer/auth";
import { addressSessionDigest } from "../../../../deploy/scripts/public-address-session.mjs";
import type { DestinationEvidence } from "../../../../deploy/scripts/public-address-return-store.mjs";
import { protectedRequest } from "./oidc-recovery.js";

type Observation = { principal?: BrowserPrincipal };
// Body limits can replace the raw request. The Hono context stays the same.
const observations = new WeakMap<Context, Observation>();

// Only the normal login routes and requireActor supply this value. In
// particular, session establishment and cookie repair cannot create an event.
export function observeHostnamePrincipal(
  context: Context,
  principal: BrowserPrincipal,
) {
  const observation = observations.get(context);
  if (observation) observation.principal = principal;
}

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const callback = "/auth/oidc/callback";
const me = "/admin/api/v1/me";
const login = "/auth/password/login";
const start = "/auth/oidc/start";
const config = "/auth/config";

function atTarget(request: Request, origin: string, path: string) {
  const { headers, method } = request;
  const host = new URL(origin).host;
  const url = new URL(request.url);
  // The standalone proxy terminates HTTPS and replaces all three headers.
  return (
    method === (path === login ? "POST" : "GET") &&
    url.host === host &&
    url.pathname === path &&
    (path === start || path === callback || !url.search) &&
    headers.get("host") === host &&
    headers.get("x-forwarded-host") === host &&
    headers.get("x-forwarded-proto") === "https" &&
    (!headers.has("origin") || headers.get("origin") === origin) &&
    !headers.has("authorization") &&
    !headers.has("x-background-refresh")
  );
}

function collection(
  auth: BrowserAuthenticationService,
  adminApiUrl: string | null,
  challengeSha256: string,
  issuedAt: number,
  expiresAt: number,
) {
  const origin = auth.publicOrigin;
  const flows = new Map<string, string>();
  let password: DestinationEvidence["password"] = null;
  let oidc: DestinationEvidence["oidc"] = null;
  let report: string | undefined;
  const live = () => issuedAt <= Date.now() && Date.now() < expiresAt;
  function record(
    request: Request,
    path: string,
    response: Response,
    principal?: BrowserPrincipal,
  ) {
    if (!live() || report || request.signal.aborted) return;
    if (path === start && response.status === 302 && flows.size < 32) {
      const authorization = new URL(response.headers.get("location") ?? "");
      const fields = authorization.searchParams;
      const state = fields.get("state");
      const client = fields.get("client_id");
      if (
        state &&
        client &&
        fields.get("redirect_uri") === origin + callback &&
        auth.externalIssuer
      )
        flows.set(
          hash(state),
          hash(JSON.stringify([auth.externalIssuer, client])),
        );
      return;
    }
    const row = principal?.session;
    if (
      !principal ||
      !row ||
      principal.user.role !== "owner" ||
      principal.user.status !== "active" ||
      row.user_id !== principal.user.id ||
      row.auth_mode !== principal.authMode ||
      row.user_security_version !== principal.user.security_version
    )
      return;
    const at = Date.parse(row.created_at);
    if (!(issuedAt <= at && at <= Date.now())) return;
    const event = {
      challengeSha256,
      ownerIdSha256: hash(row.user_id),
      sessionSha256: addressSessionDigest(
        challengeSha256,
        row,
        principal.identity,
      ),
      at,
    };
    if (
      path === login &&
      response.status === 200 &&
      row.auth_mode === "password"
    ) {
      password = { ...event, event: "password-login" };
    } else if (
      path === callback &&
      response.status === 303 &&
      row.auth_mode === "oidc"
    ) {
      const states = new URL(request.url).searchParams.getAll("state");
      const state = states.length === 1 && states[0] ? hash(states[0]) : "";
      const clientSha256 = flows.get(state);
      flows.delete(state);
      if (clientSha256)
        oidc = {
          ...event,
          event: "oidc-callback",
          clientSha256,
          callback: origin + callback,
        };
    } else if (
      path === me &&
      response.status === 200 &&
      auth.isMethodEnabled("password") === Boolean(password) &&
      auth.isMethodEnabled("oidc") === Boolean(oidc) &&
      [password, oidc].every(
        (entry) => !entry || entry.ownerIdSha256 === event.ownerIdSha256,
      ) &&
      [password, oidc].some(
        (entry) => entry?.sessionSha256 === event.sessionSha256,
      )
    ) {
      const admin: DestinationEvidence["admin"] = {
        ...event,
        at: Date.now(),
        method: "GET",
        url: origin + me,
        status: 200,
        role: "owner",
      };
      report = JSON.stringify({
        origin,
        challengeSha256,
        adminApiUrl,
        password,
        oidc,
        admin,
      });
      flows.clear();
      return report;
    }
  }
  return { record, live, expiresAt, challengeSha256, read: () => report };
}

// The request header only correlates the pinned HTTPS probe. Only a reply
// from the root-owned socket can arm the collector. No HTTP response changes.
export function hostnameEvidence(
  auth: BrowserAuthenticationService,
  adminApiUrl: string | null,
  fixture?: ReturnType<typeof hostnameEvidenceEndpoint>,
) {
  const connections = { active: 0 };
  let active:
    | {
        events: ReturnType<typeof collection>;
        send(report: string): Promise<void>;
      }
    | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function probe(nonce: string, signal: AbortSignal) {
    const endpoint =
      fixture ?? hostnameEvidenceEndpoint(process.getegid?.() ?? -1);
    const exchange = protectedRequest(endpoint, connections);
    const reply = await exchange(
      "probe\n" + nonce + "\n" + auth.publicOrigin + "\n",
      (fields) => fields,
      signal,
    );
    if (!reply || reply.length !== 3 || signal.aborted) return;
    const [operation, challenge, window] = reply;
    if (!challenge || !/^[a-f0-9]{64}$/.test(challenge) || !window) return;
    async function send(report: string) {
      await exchange(
        "events\n" + nonce + "\n" + report + "\n",
        () => undefined,
      );
    }
    if (operation === "recheck") {
      const events = active?.events;
      await send(
        events?.live() && events.challengeSha256 === challenge
          ? (events.read() ?? "-")
          : "-",
      );
      return;
    }
    const [issuedAt, expiresAt] = window.split(":").map(Number);
    const now = Date.now();
    if (
      operation !== "collect" ||
      !issuedAt ||
      !expiresAt ||
      !Number.isSafeInteger(issuedAt) ||
      !Number.isSafeInteger(expiresAt) ||
      issuedAt > now ||
      expiresAt <= now ||
      expiresAt - issuedAt > 300000
    )
      return;
    clearTimeout(timer);
    active = {
      events: collection(auth, adminApiUrl, challenge, issuedAt, expiresAt),
      send,
    };
    timer = setTimeout(() => {
      active = undefined;
    }, expiresAt - now);
    timer.unref();
  }

  const middleware: MiddlewareHandler = async (c, next) => {
    const current = active;
    const path = c.req.path;
    const nonce =
      path === config && c.req.header("X-Latex-Renderer-Hostname-Probe");
    if (!nonce && (!current || ![login, start, callback, me].includes(path)))
      return next();
    const request = c.req.raw;
    const observation: Observation = {};
    if (current && !nonce) observations.set(c, observation);
    try {
      await next();
    } finally {
      observations.delete(c);
    }
    try {
      if (
        auth.selection.backend !== "native" ||
        !atTarget(request, auth.publicOrigin, path)
      )
        return;
      if (
        nonce &&
        /^[a-f0-9]{64}$/.test(nonce) &&
        c.res.status === 200 &&
        c.res.headers.get("x-renderer-access") === "open"
      ) {
        await probe(nonce, request.signal);
      } else if (current && current === active) {
        const report = current.events.record(
          request,
          path,
          c.res,
          observation.principal,
        );
        if (report) await current.send(report);
      }
    } catch {
      // An unavailable or expired review cannot change login or leak events.
    }
  };
  return { middleware, busyUntil: () => active?.events.expiresAt ?? 0 };
}
