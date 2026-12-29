import { readServerSetupReview } from "../../packages/server-setup-core/src/runtime-review.mjs";
import { X509Certificate } from "node:crypto";
import { readTag, matchesReadTag } from "./conditional-read.mjs";
import { setupEnvironmentInventory } from "./server-settings-inventory.mjs";
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout, clearTimeout } from "node:timers";
import { URL } from "node:url";
import { networkInterfaces } from "node:os";
import { isIP } from "node:net";
import {
  createServerSetupSession,
  ServerSetupSessionError,
  serverIngressContainsAddress,
  validateServerIngressReview,
  lanHttpsInterfaceChoices,
  LAN_HTTPS_COMMON,
} from "../../packages/server-setup-core/src/index.mjs";
import {
  serverSetupHtml,
  setupScript,
  setupStyle,
} from "./server-setup-assets.mjs";
import { browserSetupLocale } from "./setup-messages.mjs";

import {
  canReuseWizardTls,
  wizardIngressPolicy,
  wizardConfirmation,
  wizardSettings,
} from "./server-setup-wizard.mjs";

const token = () => randomBytes(32).toString("base64url");
function equal(actual, expected) {
  return (
    typeof actual === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(actual) &&
    timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
  );
}
function record(value, keys) {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    throw new ServerSetupSessionError("INVALID_REQUEST");
  return value;
}
async function readBody(request, maximum = 128 * 1024) {
  if (
    request.headers["content-type"] !== "application/json" ||
    request.headers["content-encoding"] !== undefined
  )
    throw new ServerSetupSessionError("INVALID_REQUEST");
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maximum)
      throw new ServerSetupSessionError("REQUEST_TOO_LARGE");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ServerSetupSessionError("INVALID_REQUEST");
  }
}

/** Short-lived bootstrap, loopback by default, not a production route/service.
 * Private LAN requires explicit operator acknowledgement and an allowlist.
 * No wildcard listener, shell command, secret-file path or arbitrary host
 * action can be requested by the browser. Prefer SSH forwarding.
 */
export async function startServerSetupWeb(host, options = {}) {
  const listenAddress = options.listenAddress ?? "127.0.0.1";
  const networks = options.allowedNetworks ?? [];
  const lan = listenAddress !== "127.0.0.1";
  if (lan) {
    const assigned = Object.values(options.interfaces ?? networkInterfaces())
      .flat()
      .some((entry) => entry?.address === listenAddress);
    const privateAddress = [
      "10.0.0.0/8",
      "172.16.0.0/12",
      "192.168.0.0/16",
    ].some((network) => serverIngressContainsAddress(network, listenAddress));
    if (
      options.acknowledgePlaintextLan !== true ||
      isIP(listenAddress) !== 4 ||
      !assigned ||
      !privateAddress ||
      !Array.isArray(networks) ||
      !networks.length ||
      networks.length > 32 ||
      networks.some((network) => !/^(?:10\.|172\.|192\.168\.)/.test(network)) ||
      !networks.some((network) =>
        serverIngressContainsAddress(network, listenAddress),
      )
    )
      throw new ServerSetupSessionError("EXPLICIT_TRUSTED_LAN_REQUIRED");
    validateServerIngressReview({
      format: 1,
      mode: "standalone",
      publicOrigin: "https://bootstrap.example.test",
      accessScope: "lan",
      tlsProvider: "custom",
      listenAddress,
      allowedNetworks: networks,
    });
  } else if (networks.length)
    throw new ServerSetupSessionError("EXPLICIT_TRUSTED_LAN_REQUIRED");
  const lifetimeMs = options.lifetimeMs ?? 30 * 60_000;
  const idleMs = options.idleMs ?? 10 * 60_000;
  if (!Number.isSafeInteger(idleMs) || idleMs < 1000 || idleMs > lifetimeMs)
    throw new ServerSetupSessionError("INVALID_LIFETIME");
  const absoluteUntil = performance.now() + lifetimeMs;
  const { dashboard, openHost } = options;
  const initial = host.scope === "initial-prepared-host";
  const ingressPolicy = !lan && !initial && options.ingressPolicy;
  let policy, policyReview;
  let section,
    failure,
    reviews = 0,
    changing = false;
  // Keep raw host exceptions private. Only these established outcomes carry
  // additional field or rollback information through the setup session.
  function makeSession(adapter) {
    const wrap =
      (method) =>
      async (...args) => {
        failure = undefined;
        try {
          return await adapter[method](...args);
        } catch (error) {
          let e = error;
          for (
            let depth = 0;
            e instanceof Error && depth < 8;
            depth++, e = e.cause
          ) {
            if (
              e.message ===
              "INGRESS_APPLY_FAILED_PREVIOUS_CONFIGURATION_RESTORED"
            )
              failure = "RESTORED";
            if (e.message === "Requested HTTPS listener is already occupied")
              failure = "PORT_BUSY";
            if (
              e.message ===
              "Selected ingress interface address is not assigned on this host"
            )
              failure = "ADDRESS_UNAVAILABLE";
          }
          throw error;
        }
      };
    return createServerSetupSession(
      {
        ...adapter,
        // Bind the restricted recovery for every host, including section
        // replacements. No request field can select terminal recovery.
        // Legacy adapters without hostname support retain their own recovery.
        recover:
          adapter.recoverWeb ??
          (dashboard?.setupHostname || dashboard?.requireWebRecovery
            ? undefined
            : adapter.recover),
        preview: wrap("preview"),
        apply: wrap("apply"),
      },
      { lifetimeMs },
    );
  }
  let session = makeSession(host);
  let completed = false,
    previewToken,
    previewOrigin;
  function checkCertificate(pem, origin) {
    if (typeof pem !== "string" || typeof origin !== "string") return;
    try {
      const cert = new X509Certificate(pem);
      const hostname = new URL(origin).hostname.replace(/^\[|\]$/g, "");
      if (
        isIP(hostname)
          ? cert.checkIP(hostname)
          : cert.checkHost(hostname, {
              subject: "never",
              partialWildcards: false,
              multiLabelWildcards: false,
            })
      )
        return;
    } catch {
      return;
    }
    throw new ServerSetupSessionError("CERTIFICATE_MISMATCH");
  }
  const backupRetention =
    host.scope === "initial-prepared-host"
      ? options.backupRetention
      : undefined;
  const bootstrap = token(),
    sessionToken = token(),
    csrf = token();
  const bootstrapUntil = performance.now() + Math.min(5 * 60_000, lifetimeMs);
  let ticketApproval, relayApproval;
  let exchanged = false,
    failures = 0,
    origin,
    applying = false,
    retentionReady = false,
    closed = false,
    idle,
    idleUntil,
    deadline;
  const sockets = new Set();
  const server = createServer((request, response) => {
    void handle(request, response);
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 1000;
  server.maxHeadersCount = 40;
  server.maxConnections = 8;
  server.maxRequestsPerSocket = 50;
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("clientError", (_error, socket) => {
    socket.destroy();
  });
  function shutdown() {
    if (closed) return;
    closed = true;
    clearTimeout(idle);
    clearTimeout(deadline);
    server.close();
    for (const socket of sockets) socket.destroy();
    // A running host transaction owns its durable recovery. Do not cancel it
    // merely because the ephemeral frontend expires or the browser disconnects.
    try {
      session.close();
    } catch {
      /* busy: finish the host operation */
    }
  }
  function touch() {
    clearTimeout(idle);
    if (applying || closed) return;
    idleUntil = performance.now() + idleMs;
    idle = setTimeout(shutdown, idleMs);
    idle.unref();
  }
  function timing(response) {
    const now = performance.now();
    response.setHeader(
      "X-Setup-Lifetime-Ms",
      Math.max(0, Math.floor(absoluteUntil - now)),
    );
    if (!applying || response.req?.url !== "/api/continue")
      response.setHeader(
        "X-Setup-Idle-Ms",
        applying ? idleMs : Math.max(0, Math.floor(idleUntil - now)),
      );
  }
  function send(response, status, body, type = "application/json") {
    if (exchanged && type === "application/json" && status !== 403)
      timing(response);
    response.writeHead(status, {
      "Content-Type": `${type}; charset=utf-8`,
      "Cache-Control":
        type === "application/json" ? "private, no-store" : "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    response.end(type === "application/json" ? JSON.stringify(body) : body);
  }
  async function handle(request, response) {
    try {
      if (
        closed ||
        !(lan
          ? networks.some((network) =>
              serverIngressContainsAddress(
                network,
                request.socket.remoteAddress,
              ),
            )
          : request.socket.remoteAddress === "127.0.0.1") ||
        request.headers.host !== new URL(origin).host
      )
        throw new ServerSetupSessionError("FORBIDDEN");
      if (!request.url?.startsWith("/") || request.url.startsWith("//"))
        throw new ServerSetupSessionError("FORBIDDEN");
      const url = new URL(request.url, origin);
      if (url.origin !== origin || url.search || url.hash)
        throw new ServerSetupSessionError("FORBIDDEN");
      const statusRead =
        request.method === "GET" &&
        ["/api/status", "/api/overview", "/api/backup-status"].includes(
          url.pathname,
        );
      if (request.method === "GET" && !statusRead) {
        if (url.pathname === "/") {
          const locale = browserSetupLocale(request.headers["accept-language"]);
          send(
            response,
            200,
            serverSetupHtml(
              locale,
              !lan && Boolean(dashboard?.setupNotifications),
            ),
            "text/html",
          );
          return;
        }
        const assets = {
          "/style.css": [setupStyle, "text/css"],
          "/script.js": [setupScript, "text/javascript"],
        };
        if (!Object.hasOwn(assets, url.pathname))
          throw new ServerSetupSessionError("NOT_FOUND");
        send(response, 200, ...assets[url.pathname]);
        return;
      }
      if (
        statusRead
          ? request.headers.origin !== origin &&
            !(
              request.headers.origin === undefined &&
              request.headers["sec-fetch-site"] === "same-origin"
            )
          : request.method !== "POST" || request.headers.origin !== origin
      )
        throw new ServerSetupSessionError("FORBIDDEN");
      if (
        ![
          "/api/session",
          "/api/status",
          "/api/continue",
          "/api/overview",
          "/api/section",
          "/api/owners",
          "/api/terms",
          "/api/points",
          "/api/action",
          "/api/ticket-keys",
          "/api/relay-https",
          "/api/ingress-policy",
          "/api/notifications",
          "/api/backup-status",
          "/api/network",
          "/api/preview",
          "/api/apply",
          "/api/close",
          "/api/recover",
          "/api/backup-retention",
        ].includes(url.pathname)
      )
        throw new ServerSetupSessionError("NOT_FOUND");
      if (
        url.pathname !== "/api/session" &&
        (!exchanged ||
          !equal(
            /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
              request.headers.authorization ?? "",
            )?.[1],
            sessionToken,
          ) ||
          !equal(request.headers["x-csrf-token"], csrf))
      )
        throw new ServerSetupSessionError("FORBIDDEN");
      const body = statusRead
        ? {}
        : await readBody(
            request,
            (host.scope === "initial-prepared-host" &&
              url.pathname === "/api/apply") ||
              (host.scope === "ingress-prepared-host" &&
                url.pathname === "/api/preview")
              ? 768 * 1024
              : 128 * 1024,
          );
      if (url.pathname === "/api/session") {
        record(body, ["bootstrap"]);
        if (
          exchanged ||
          performance.now() >= bootstrapUntil ||
          !equal(body.bootstrap, bootstrap)
        ) {
          if (++failures >= 8) response.once("finish", shutdown);
          if (equal(body.bootstrap, bootstrap)) {
            send(response, 403, {
              code: exchanged ? "URL_USED" : "SESSION_CLOSED",
            });
            return;
          }
          throw new ServerSetupSessionError("FORBIDDEN");
        }
        exchanged = true;
        touch();
        send(response, 200, { token: sessionToken, csrf });
        return;
      }
      const background = request.headers["x-background-refresh"] === "1";
      if (url.pathname === "/api/continue") {
        record(body, []);
        if (!background) touch();
        send(response, 200, { ok: true });
        return;
      }
      if (closed || performance.now() >= absoluteUntil)
        throw new ServerSetupSessionError("SESSION_CLOSED");
      const path = url.pathname;
      if (
        !background &&
        !statusRead &&
        ![
          "/api/terms",
          "/api/overview",
          "/api/owners",
          "/api/points",
          "/api/backup-status",
        ].includes(path)
      )
        touch();
      if (applying || changing)
        throw new ServerSetupSessionError("SESSION_BUSY");
      if (background && !statusRead && path !== "/api/status")
        throw new ServerSetupSessionError("FORBIDDEN");
      const installed = !initial || completed;
      if (
        path !== "/api/ingress-policy" &&
        !statusRead &&
        path !== "/api/status"
      )
        policy = policyReview = undefined;
      if (path === "/api/overview" || path === "/api/backup-status") {
        record(body, []);
        let snapshot;
        if (path === "/api/backup-status") {
          if (!retentionReady || !backupRetention)
            throw new ServerSetupSessionError("FORBIDDEN");
          snapshot = await backupRetention({});
        } else {
          if (!installed) throw new ServerSetupSessionError("FORBIDDEN");
          const review = readServerSetupReview(await host.current());
          snapshot = {
            review,
            ...(dashboard ? await dashboard.setupOverview(review) : {}),
          };
          if (!lan && !initial && dashboard?.setupHostname)
            snapshot.hostname = await dashboard.setupHostname(
              review,
              snapshot.recovery,
            );
        }
        const tag = readTag([sessionToken, path], JSON.stringify(snapshot));
        response.setHeader("ETag", tag);
        if (
          statusRead &&
          matchesReadTag(request.headers["if-none-match"], tag)
        ) {
          response.writeHead(304, { "Cache-Control": "private, no-store" });
          response.end();
        } else send(response, 200, snapshot);
        return;
      }
      if (path === "/api/terms") {
        record(body, ["provider", "issuerId"]);
        const terms = options.terms ?? dashboard?.setupTerms;
        if (!terms) throw new ServerSetupSessionError("NOT_FOUND");
        const href = await terms(body.provider, body.issuerId);
        send(response, 200, { href });
        return;
      }
      if (path === "/api/section") {
        record(body, ["section"]);
        if (
          !installed ||
          !["network", "authentication", "idle", "runtime", "home"].includes(
            body.section,
          )
        )
          throw new ServerSetupSessionError("INVALID_REQUEST");
        changing = true;
        try {
          const next = openHost ? await openHost(body.section) : host;
          const replacement = makeSession(next);
          session.close();
          session = replacement;
          previewToken = previewOrigin = failure = undefined;
          host = next;
          section = body.section;
        } finally {
          changing = false;
        }
      } else if (path === "/api/owners" || path === "/api/points") {
        record(body, []);
        if (
          !installed ||
          !dashboard ||
          (path === "/api/owners" && section !== "authentication")
        )
          throw new ServerSetupSessionError("FORBIDDEN");
        send(
          response,
          200,
          path === "/api/owners"
            ? await dashboard.setupOwners()
            : await dashboard.setupPoints(),
        );
        return;
      } else if (path === "/api/ingress-policy") {
        if (!ingressPolicy || (section && section !== "home"))
          throw new ServerSetupSessionError("FORBIDDEN");
        const reviewed = policyReview;
        policyReview = undefined;
        changing = true;
        try {
          if (body?.operation === "status") {
            record(body, ["operation"]);
            policy = undefined;
            const state = await session.status();
            if (
              state.phase !== "editing" ||
              state.scope !== "existing-prepared-host" ||
              state.review.deployment.authentication.deployment.mode !==
                "standalone"
            )
              throw new ServerSetupSessionError("FORBIDDEN");
            policy = await wizardIngressPolicy(ingressPolicy);
            send(response, 200, policy.view);
          } else if (body?.operation === "preview" && policy) {
            record(body, ["operation", "action"]);
            if (++reviews > 128)
              throw new ServerSetupSessionError("REVIEW_LIMIT");
            const apply = await policy.preview(body.action);
            const confirmation = token();
            policyReview = { action: body.action, confirmation, apply };
            send(response, 200, { ...policy.view, confirmation });
          } else if (body?.operation === "apply" && reviewed) {
            record(body, ["operation", "action", "confirmation"]);
            if (
              body.action !== reviewed.action ||
              !equal(body.confirmation, reviewed.confirmation)
            )
              throw new ServerSetupSessionError("INVALID_REQUEST");
            policy = undefined;
            send(response, 200, await reviewed.apply());
          } else if (body?.operation === "cancel") {
            record(body, ["operation"]);
            send(response, 200, {});
          } else throw new ServerSetupSessionError("INVALID_REQUEST");
        } finally {
          changing = false;
        }
        return;
      } else if (path === "/api/relay-https") {
        record(body, ["action", "approval"]);
        if (
          !installed ||
          !dashboard?.setupRelay ||
          !["status", "enable", "disable"].includes(body.action) ||
          (body.action === "status" && body.approval !== "") ||
          typeof body.approval !== "string" ||
          (body.approval &&
            (body.approval !== relayApproval?.id ||
              body.action !== relayApproval.action))
        )
          throw new ServerSetupSessionError("INVALID_REQUEST");
        changing = true;
        relayApproval = undefined;
        try {
          const result = await dashboard.setupRelay(body);
          if (result.approval)
            relayApproval = { id: result.approval, action: body.action };
          send(response, 200, result);
        } finally {
          changing = false;
        }
        return;
      } else if (path === "/api/notifications") {
        if (
          lan ||
          !installed ||
          !dashboard?.setupNotifications ||
          !["status", "set", "disable", "test"].includes(body?.action)
        )
          throw new ServerSetupSessionError("FORBIDDEN");
        const reference = (id) =>
          typeof id === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}$/.test(id)
            ? id
            : null;
        const version = (value) =>
          typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
            ? value
            : null;
        const reviewedEmpty = body.action === "set" && body.expectedId === null;
        if (
          body.action !== "status" &&
          (!["webhook", "smtp"].includes(body.channel) ||
            (!reviewedEmpty && !reference(body.expectedId)) ||
            !version(body.expectedVersion))
        )
          throw new ServerSetupSessionError("INVALID_REQUEST");
        changing = true;
        try {
          const { webhook, smtp, kinds, fields, saved, versions } =
            await dashboard.setupNotifications(body);
          send(response, 200, {
            webhook,
            smtp,
            kinds,
            fields,
            versions: {
              webhook: version(versions?.webhook),
              smtp: version(versions?.smtp),
            },
            saved: {
              webhook: reference(saved?.webhook),
              smtp: reference(saved?.smtp),
            },
          });
        } finally {
          changing = false;
        }
        return;
      } else if (path === "/api/ticket-keys") {
        record(body, ["action", "kid", "reason", "approval"]);
        if (
          !installed ||
          !dashboard?.setupTickets ||
          Object.values(body).some((value) => typeof value !== "string") ||
          !["status", "rotate", "remove"].includes(body.action) ||
          (body.approval && body.approval !== ticketApproval)
        )
          throw new ServerSetupSessionError("INVALID_REQUEST");
        changing = true;
        ticketApproval = undefined;
        try {
          const result = await dashboard.setupTickets(body);
          ticketApproval = result.approval;
          send(response, 200, result);
        } finally {
          changing = false;
        }
        return;
      } else if (path === "/api/action") {
        record(body, ["action", "value"]);
        if (
          !installed ||
          !dashboard ||
          typeof body.value !== "string" ||
          ![
            "register",
            "rotate",
            "start",
            "stop",
            "retire",
            "acknowledge",
          ].includes(body.action)
        )
          throw new ServerSetupSessionError("INVALID_REQUEST");
        changing = true;
        try {
          await dashboard.setupAction(body.action, body.value);
          send(response, 200, { ok: true });
        } finally {
          changing = false;
        }
        return;
      }
      if (path === "/api/status" || path === "/api/section") {
        if (path === "/api/status") record(body, []);
        const state = await session.status();
        const { phase, scope, review } = state;
        const snapshot = {
          phase,
          scope,
          ...(initial ? { prerequisites: options.prerequisites } : {}),
          ...(dashboard ? { dashboard: true } : {}),
          ...(ingressPolicy &&
          scope === "existing-prepared-host" &&
          review.deployment.authentication.deployment.mode === "standalone"
            ? { canInspectIngressPolicy: true }
            : {}),
          review,
          reuseTls: canReuseWizardTls(state),
          fields: wizardSettings(state),
          inventory: setupEnvironmentInventory(review, state.settings, {
            initial: scope === "initial-prepared-host" && !completed,
          }),
          ...(backupRetention ? { backupRetention: true } : {}),
        };
        if (statusRead) {
          const tag = readTag([sessionToken, scope], JSON.stringify(snapshot));
          response.setHeader("ETag", tag);
          if (matchesReadTag(request.headers["if-none-match"], tag)) {
            timing(response);
            response.writeHead(304, { "Cache-Control": "private, no-store" });
            response.end();
            return;
          }
        }
        send(response, 200, snapshot);
      } else if (url.pathname === "/api/backup-retention") {
        if (!backupRetention || !retentionReady)
          throw new ServerSetupSessionError("FORBIDDEN");
        if (applying) throw new ServerSetupSessionError("SESSION_BUSY");
        applying = true;
        clearTimeout(idle);
        try {
          send(response, 200, await backupRetention(body));
        } catch (error) {
          if (
            [
              "INVALID_INPUT",
              "RETENTION_CONFIRMATION_REQUIRED",
              "RETENTION_ALREADY_CONFIGURED",
            ].includes(error.code)
          )
            throw new ServerSetupSessionError(error.code);
          throw error;
        } finally {
          applying = false;
          touch();
        }
      } else if (url.pathname === "/api/network") {
        record(body, []);
        send(response, 200, {
          interfaces: lanHttpsInterfaceChoices(
            options.interfaces ?? networkInterfaces(),
          ),
          common: LAN_HTTPS_COMMON,
        });
      } else if (url.pathname === "/api/preview") {
        if (++reviews > 128) throw new ServerSetupSessionError("REVIEW_LIMIT");
        const ingress = host.scope === "ingress-prepared-host";
        const credentials = ingress && Object.hasOwn(body ?? {}, "credentials");
        if (credentials && body.credentials?.tls?.certificate)
          checkCertificate(
            body.credentials.tls.certificate,
            body.patch?.publicOrigin ??
              body.review?.deployment?.ingress?.publicOrigin ??
              (await session.status()).review.deployment.authentication
                .deployment.publicOrigin,
          );
        if (Object.hasOwn(body ?? {}, "patch")) {
          const prepare = Object.hasOwn(body, "preparation");
          record(body, [
            "patch",
            ...(prepare ? ["preparation"] : []),
            ...(credentials ? ["credentials"] : []),
          ]);
          const state = await session.status();
          if (section && section !== "home") {
            const permitted = new Set(
              wizardSettings(state)
                .filter((field) => field.category === section && field.editable)
                .map((field) => field.name),
            );
            if (
              Object.keys(body.patch).some((name) => !permitted.has(name)) ||
              (prepare && section !== "authentication")
            )
              throw new ServerSetupSessionError("INVALID_REQUEST");
          }
          const checked = await session.preview(body.patch, {
            patch: true,
            preparation: body.preparation,
            ingressCredentials: body.credentials,
          });
          previewToken = checked.confirmation;
          previewOrigin =
            checked.review.deployment.authentication.deployment.publicOrigin;
          send(response, 200, wizardConfirmation(state, checked));
        } else {
          record(body, credentials ? ["review", "credentials"] : ["review"]);
          const { review, readiness, confirmation } = await session.preview(
            body.review,
            { ingressCredentials: body.credentials },
          );
          previewToken = confirmation;
          previewOrigin =
            review.deployment.authentication.deployment.publicOrigin;
          send(response, 200, { review, readiness, confirmation });
        }
      } else if (url.pathname === "/api/apply") {
        record(
          body,
          host.scope === "initial-prepared-host"
            ? ["confirmation", "credentials"]
            : ["confirmation"],
        );
        if (applying) throw new ServerSetupSessionError("SESSION_BUSY");
        if (
          initial &&
          body.credentials?.tls?.certificate &&
          typeof previewToken === "string" &&
          equal(body.confirmation, previewToken)
        )
          checkCertificate(body.credentials.tls.certificate, previewOrigin);
        applying = true;
        clearTimeout(idle);
        try {
          const result = await session.apply(
            body.confirmation,
            body.credentials,
          );
          completed = true;
          if (backupRetention) retentionReady = true;
          else if (initial) response.once("finish", shutdown);
          send(response, 200, result);
        } finally {
          applying = false;
          touch();
        }
      } else if (url.pathname === "/api/recover") {
        record(body, ["confirmation"]);
        if (body.confirmation !== "RECOVER")
          throw new ServerSetupSessionError("INVALID_REQUEST");
        if (applying) throw new ServerSetupSessionError("SESSION_BUSY");
        applying = true;
        clearTimeout(idle);
        try {
          if (!initial) await dashboard?.requireWebRecovery?.();
          const result = await session.recover();
          if (result.phase === "complete") {
            completed = true;
            if (backupRetention) retentionReady = true;
            else if (initial) response.once("finish", shutdown);
          }
          send(response, 200, result);
        } finally {
          applying = false;
          touch();
        }
      } else {
        record(body, []);
        if (applying) throw new ServerSetupSessionError("SESSION_BUSY");
        session.close();
        response.once("finish", shutdown);
        send(response, 200, { closed: true });
      }
    } catch (error) {
      let code =
        error instanceof ServerSetupSessionError
          ? error.code
          : "REQUEST_FAILED";
      if (
        failure &&
        [
          "HOST_REVIEW_FAILED",
          "APPLY_FAILED_RECOVERY_MAY_BE_REQUIRED",
        ].includes(code)
      )
        code = failure;
      const field = {
        PORT_BUSY: "ingress.lanHttps.provider.port",
        ADDRESS_UNAVAILABLE: "ingress.listenAddress",
        CERTIFICATE_MISMATCH: "tls-certificate",
      }[code];
      const status =
        code === "FORBIDDEN"
          ? 403
          : code === "NOT_FOUND"
            ? 404
            : code === "SESSION_BUSY"
              ? 409
              : code === "REQUEST_TOO_LARGE"
                ? 413
                : 400;
      if (!response.headersSent && !response.destroyed)
        send(response, status, {
          code,
          ...(error instanceof ServerSetupSessionError &&
          error.audit === "failed"
            ? { audit: "failed" }
            : {}),
          ...(field ? { field } : {}),
          ...(error instanceof ServerSetupSessionError && error.detail
            ? { detail: error.detail }
            : {}),
        });
    }
  }
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, listenAddress, resolve);
  });
  const address = server.address();
  origin = `http://${listenAddress}:${address.port}`;
  touch();
  deadline = setTimeout(shutdown, lifetimeMs);
  deadline.unref();
  return Object.freeze({
    origin,
    bootstrapUrl: `${origin}/#${bootstrap}`,
    close: shutdown,
    closed: new Promise((resolve) => server.once("close", resolve)),
  });
}
