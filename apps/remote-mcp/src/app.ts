import { fontRelayContext } from "./font-relay.js";
import { webFontLinks } from "@latex-renderer/shared/web-fonts";
import {
  brandLinks,
  isolatedName,
  publicBrand,
  storedBrand,
  type Brand,
} from "@latex-renderer/shared";
import type { OfflineRemoteFonts } from "./font-relay.js";
import type { RemotePersonalFonts } from "./personal-fonts.js";
import { extendedFontRelay } from "@latex-renderer/contracts/font-preparation";
import { aiMessages, permissionList } from "@latex-renderer/shared/ai-messages";
import { permissionChoices, chosenScopes } from "./permission-choices.js";
import { maintenanceMode, ordinaryRequest } from "@latex-renderer/database";
import {
  consentIdBytes,
  oauthCsrfCookie as OAUTH_CSRF_COOKIE,
} from "@latex-renderer/contracts/request-id";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { accountIcon } from "./consent-icon.js";
import { isIP } from "node:net";
import { Hono } from "hono";
import {
  publicMcpDefaultScopes,
  mcpConsentOptions,
  optionalMcpScope,
  isRendererMcpScope,
  hasMcpBase,
  type RendererMcpScope,
  rendererRelayAcceptBeforeHeader,
  rendererRelayAcceptBudgetHeader,
  rendererRelayAgentDownloadPath,
  rendererRelayAgentOperationPath,
  rendererRelayAgentRevokePath,
  rendererRelayDownloadPath,
  rendererRelayDownloadRequestSchema,
  rendererRelayOperationPath,
  rendererRelayMaintenanceHeader,
  rendererRelayPublicIdentityPath,
  rendererRelayRequestSchema,
  rendererRelayRevokePath,
} from "@latex-renderer/contracts";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import {
  appendSetCookies,
  type BrowserAuthenticationService,
  type BrowserPrincipal,
} from "@latex-renderer/auth";
import type { RendererDatabase } from "@latex-renderer/database";
import {
  REMOTE_MCP_SCOPES,
  type RemoteRenderService,
  RemoteOAuthService,
  RemoteMcpLoginContinuations,
  oauthLoginCookie,
  oauthLoginCookieName,
  type AuthorizationRequest,
} from "@latex-renderer/remote-mcp-core";
import {
  AppError,
  exactHttpsOrigin,
  parseBearer,
  safeError,
} from "@latex-renderer/shared";
import {
  preferredDisplayLanguages,
  resolveDisplayLocale,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";
import {
  SUPPORTED_PROTOCOL_VERSIONS,
  type McpHttpHandler,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  diagnosticRequestId,
  withMcpDiagnostics,
  type McpStage,
} from "./diagnostics.js";
import { observeMcpResponse } from "./response-diagnostics.js";
import { consentCatalog } from "./consent-messages.js";
import type { rendererIdentityFromEnvironment } from "./relay-identity.js";
import { dispatchRelayOperation } from "./relay-operations.js";
import { localApprovalPath } from "./relay-agent.js";

export interface RemoteMcpAppDependencies {
  personalFonts?: RemotePersonalFonts;
  offlineFonts?: OfflineRemoteFonts;
  registrationLimiter?: AnonymousRegistrationLimiter;
  database: RendererDatabase;
  browserAuth: BrowserAuthenticationService;
  oauth: RemoteOAuthService;
  mcp: McpHttpHandler;
  publicOrigin: string;
  relayIdentity?: NonNullable<
    ReturnType<typeof rendererIdentityFromEnvironment>
  >;
  relayClockSkewMs?: number;
  localRelay?: (request: Request) => Promise<Response>;
  relayDownload?: RemoteRenderService["relayDownload"];
}

const registerSchema = z
  .object({
    client_name: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((value) => !hasControlCharacters(value))
      .optional(),
    redirect_uris: z.array(z.url().max(2048)).min(1).max(10),
    token_endpoint_auth_method: z.literal("none").optional(),
    grant_types: z
      .array(z.enum(["authorization_code", "refresh_token"]))
      .min(1)
      .max(2)
      .optional(),
    response_types: z.array(z.literal("code")).length(1).optional(),
  })
  .loose();

const OAUTH_CSRF_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;
export const defaultRelayClockSkewMs = 2_000;
export const maxRelayClockSkewMs = 10_000;

type RemoteMcpAppEnvironment = {
  Variables: {
    mcpAccess: ReturnType<RemoteOAuthService["verifyAccessToken"]>;
    mcpStage: McpStage | undefined;
  };
};

export function createRemoteMcpApp(
  dependencies: RemoteMcpAppDependencies,
): Hono<RemoteMcpAppEnvironment> {
  const deps = {
    ...dependencies,
    publicOrigin: exactHttpsOrigin(dependencies.publicOrigin),
  };
  if (deps.oauth.issuer !== deps.publicOrigin)
    throw new Error("Remote MCP issuer must match its canonical public origin");
  const app = new Hono<RemoteMcpAppEnvironment>(),
    registrationLimiter =
      deps.registrationLimiter ?? new AnonymousRegistrationLimiter(),
    loginContinuations = new RemoteMcpLoginContinuations(deps.database);
  // Remote MCP diagnostics only record UUIDs. Replace other IDs at ingress
  // so the response and the diagnostic record always agree.
  app.use(
    "*",
    requestId({
      headerName: "",
      generator: (c) => {
        const id = diagnosticRequestId(c.req.header("X-Request-Id"));
        return id === "unavailable" ? crypto.randomUUID() : id;
      },
    }),
  );
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Request-Id", c.get("requestId"));
  });
  app.use("*", (c, next) =>
    withMcpDiagnostics(c.get("requestId"), "mcp_request", next),
  );
  app.use("*", async (c, next) => {
    // Revocations only remove access and must not accumulate on agent reconnect.
    if (
      [
        "/health",
        rendererRelayRevokePath,
        rendererRelayAgentRevokePath,
      ].includes(c.req.path)
    )
      return next();
    await ordinaryRequest(deps.database, c, c.get("requestId"), next);
  });
  app.use("*", async (c, next) => {
    await next();
    const route = c.req.path;
    const stage =
      route === "/mcp"
        ? (c.get("mcpStage") ?? "token_verification")
        : route === "/oauth/register"
          ? "register"
          : route === "/oauth/authorize"
            ? c.req.method === "GET"
              ? "authorize_get"
              : "authorize_post"
            : route.startsWith("/oauth/continue/")
              ? "login_continue"
              : route === "/oauth/token"
                ? "token"
                : route.startsWith("/.well-known/oauth-")
                  ? "discovery"
                  : route.startsWith("/mcp/relay/")
                    ? "relay"
                    : null;
    if (stage)
      console.info(
        JSON.stringify({
          event: "remote_mcp.http_result",
          stage,
          status: c.res.status,
          json:
            c.res.headers
              .get("Content-Type")
              ?.toLowerCase()
              .startsWith("application/json") ?? false,
          requestId: diagnosticRequestId(c.get("requestId")),
          ...(route === "/mcp"
            ? {
                method: ["GET", "POST", "OPTIONS", "DELETE", "HEAD"].includes(
                  c.req.method,
                )
                  ? c.req.method
                  : "OTHER",
                requestJson:
                  c.req
                    .header("Content-Type")
                    ?.split(";")[0]
                    ?.trim()
                    .toLowerCase() === "application/json",
                acceptsJson:
                  /(?:^|,)\s*application\/json(?:\s*(?:;|,|$))/i.test(
                    c.req.header("Accept") ?? "",
                  ),
                acceptsEventStream:
                  /(?:^|,)\s*text\/event-stream(?:\s*(?:;|,|$))/i.test(
                    c.req.header("Accept") ?? "",
                  ),
              }
            : {}),
        }),
      );
  });
  // Run after secureHeaders on the response: no-referrer makes native form
  // POSTs send Origin: null. Only approval documents need same-origin;
  // external callbacks still receive no Referer, and Origin/CSRF stay strict.
  for (const path of ["/oauth/authorize", localApprovalPath])
    app.use(path, async (c, next) => {
      await next();
      if (
        c.res.status === 200 &&
        c.res.headers.get("Content-Type")?.startsWith("text/html")
      )
        c.header("Referrer-Policy", "same-origin");
    });
  app.use("*", secureHeaders());
  app.use("*", async (c, next) => {
    c.header(
      "Cache-Control",
      "private, no-store, no-cache, max-age=0, no-transform",
    );
    c.header("Cloudflare-CDN-Cache-Control", "no-store");
    c.header("CDN-Cache-Control", "no-store");
    await next();
  });
  app.use("*", async (c, next) => {
    const expected = new URL(deps.publicOrigin).host.toLowerCase(),
      host = c.req.header("Host")?.toLowerCase();
    if (
      host !== expected &&
      host !== "127.0.0.1:3104" &&
      host !== "localhost:3104" &&
      host !== "[::1]:3104"
    )
      throw new AppError("INVALID_HOST", "Host is not allowed", 400);
    await next();
  });
  app.use("/mcp", async (c, next) => {
    const authorization = c.req.header("Authorization");
    try {
      c.set(
        "mcpAccess",
        deps.oauth.verifyAccessToken(parseBearer(authorization)),
      );
    } catch (error) {
      if (!(error instanceof AppError) || error.status !== 401) throw error;
      console.error(
        JSON.stringify({
          event: "remote_mcp.authentication_rejected",
          code: error.code,
          credentialPresent: authorization !== undefined,
          requestId: diagnosticRequestId(c.get("requestId")),
        }),
      );
      const metadata = `${deps.publicOrigin}/.well-known/oauth-protected-resource/mcp`;
      const challenge = `Bearer resource_metadata="${metadata}"`;
      if (error.code === "INVALID_TOKEN") {
        c.header("WWW-Authenticate", `${challenge}, error="invalid_token"`);
        return c.json(
          {
            error: "invalid_token",
            error_description: "A valid Remote MCP access token is required",
          },
          401,
        );
      }
      c.header("WWW-Authenticate", challenge);
      return c.json({}, 401);
    }
    await next();
  });
  app.use("/mcp", async (c, next) => {
    c.set("mcpStage", "mcp_request");
    c.req.raw = await boundedRequest(c.req.raw, 8 * 1024 * 1024, (stage) =>
      c.set("mcpStage", stage),
    );
    await next();
  });

  // Register after the common Host/security/no-store middleware, just like
  // other public metadata. Never bypass those checks for readiness traffic.
  app.get("/auth/config", (c) =>
    c.json({
      ...deps.browserAuth.configuration(),
      publicOrigin: deps.publicOrigin,
    }),
  );
  const oauthMetadata = {
      issuer: deps.oauth.issuer,
      authorization_endpoint: `${deps.publicOrigin}/oauth/authorize`,
      token_endpoint: `${deps.publicOrigin}/oauth/token`,
      registration_endpoint: `${deps.publicOrigin}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      renderer_permission_choices: true,
      scopes_supported: REMOTE_MCP_SCOPES,
    },
    resourceMetadata = {
      resource: deps.oauth.resource,
      authorization_servers: [deps.oauth.issuer],
      bearer_methods_supported: ["header"],
      scopes_supported: REMOTE_MCP_SCOPES,
      resource_name: "LaTeX Renderer Remote MCP",
      resource_documentation: `${deps.publicOrigin}/docs/mcp/`,
    };
  app.get("/.well-known/oauth-authorization-server", (c) =>
    c.json(oauthMetadata),
  );
  app.get("/.well-known/oauth-protected-resource/mcp", (c) =>
    c.json(resourceMetadata),
  );
  app.get("/.well-known/oauth-protected-resource", (c) =>
    c.json(resourceMetadata),
  );

  app.post("/oauth/register", async (c) => {
    if (mediaType(c.req.raw) !== "application/json")
      throw new AppError(
        "INVALID_REQUEST",
        "Registration request must be JSON",
        400,
      );
    const parsed = registerSchema.safeParse(await readJson(c.req.raw, 16_384));
    if (!parsed.success)
      throw new AppError(
        "INVALID_CLIENT_METADATA",
        "OAuth client metadata is invalid",
        400,
      );
    const metadata = deps.oauth.registrationMetadata({
      clientName: parsed.data.client_name ?? "Unnamed MCP client",
      redirectUris: parsed.data.redirect_uris,
    });
    const address = trustedClientAddress(c.req.raw);
    if (address === undefined)
      throw new RegistrationError(
        "OAUTH_CLIENT_ADDRESS_UNAVAILABLE",
        "Registration requires a trusted proxy client address",
        503,
        60,
      );
    registrationLimiter.consume(address);
    const client = deps.oauth.registerClient(metadata);
    oauthStage("registered", c.get("requestId"));
    return c.json(
      {
        client_id: client.clientId,
        client_name: client.clientName,
        redirect_uris: client.redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
      201,
    );
  });

  app.get("/oauth/authorize", async (c) => {
    const request = deps.oauth.validateAuthorizationRequest(
        new URL(c.req.url).searchParams,
      ),
      session = await establishOrRedirect(
        deps,
        c.req.raw,
        loginContinuations,
        request.clientId,
      ),
      csrf = randomBytes(consentIdBytes).toString("base64url");
    if (session instanceof Response) {
      oauthStage("login_required", c.get("requestId"));
      return session;
    }
    const { offered, binding } = consentBinding(
      request,
      session.principal,
      deps.database,
    );
    loginContinuations.saveConsent(csrf, binding, request.clientId);
    oauthStage("consent_shown", c.get("requestId"));
    appendSetCookies(c.res.headers, session.cookies);
    c.header(
      "Set-Cookie",
      `${oauthCsrfCookieName(csrf)}=${csrf}; Path=/oauth/authorize; HttpOnly; Secure; SameSite=Lax; Max-Age=300`,
      { append: true },
    );
    // Keep the legacy cookie as a compatibility alias. POST validation uses
    // the state-specific cookie first, so multiple consent tabs are isolated.
    c.header(
      "Set-Cookie",
      `${OAUTH_CSRF_COOKIE}=${csrf}; Path=/oauth/authorize; HttpOnly; Secure; SameSite=Lax; Max-Age=300`,
      { append: true },
    );
    const accountLocale = deps.database.users.displayLocale(
      session.principal.user.id,
    );
    const language = resolveDisplayLocale({
      saved:
        accountLocale ??
        parseCookie(c.req.header("Cookie"), "latex_renderer_locale"),
      preferred: preferredDisplayLanguages(c.req.header("Accept-Language")),
    });
    c.header(
      "Content-Security-Policy",
      consentContentSecurityPolicy(request.redirectUri),
    );
    return c.html(
      consentPage(
        request,
        session.principal.user.display_name,
        csrf,
        language,
        offered,
        publicBrand(storedBrand(deps.database)),
        new URL(deps.publicOrigin).host,
      ),
    );
  });

  app.get("/oauth/continue/:handle", async (c) => {
    const handle = c.req.param("handle");
    const binding = oauthLoginCookie(c.req.header("Cookie") ?? null, handle);
    // A stolen handle alone cannot redirect another browser or consume a flow.
    // Authentication happens before consumption so a lost session cannot burn it.
    const session = await deps.browserAuth.establishSession(c.req.raw);
    const target = loginContinuations.consume(handle, binding);
    appendSetCookies(c.res.headers, session.cookies);
    c.header(
      "Set-Cookie",
      `${oauthLoginCookieName(handle)}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      { append: true },
    );
    return c.redirect(new URL(target, deps.publicOrigin), 303);
  });

  app.post("/oauth/authorize", async (c) => {
    const principal = deps.browserAuth.authenticateSession(c.req.raw);
    if (principal === undefined)
      throw new AppError("LOGIN_REQUIRED", "A browser login is required", 401);
    deps.browserAuth.requireExactOrigin(c.req.raw);
    const body = await readForm(c.req.raw, 16_384),
      csrf = stringField(body.get("csrf")),
      cookie =
        parseCookie(
          c.req.header("Cookie"),
          OAUTH_CSRF_TOKEN_PATTERN.test(csrf) ? oauthCsrfCookieName(csrf) : "",
        ) || parseCookie(c.req.header("Cookie"), OAUTH_CSRF_COOKIE);
    if (
      body.getAll("csrf").length !== 1 ||
      body.getAll("decision").length !== 1 ||
      !safeEqual(csrf, cookie)
    )
      throw new AppError(
        "OAUTH_CSRF",
        "Authorization confirmation expired",
        403,
      );
    const params = new URLSearchParams();
    for (const name of [
      "response_type",
      "client_id",
      "redirect_uri",
      "scope",
      "resource",
      "code_challenge",
      "code_challenge_method",
      "state",
    ]) {
      if (body.getAll(name).length > 1)
        throw new AppError(
          "INVALID_REQUEST",
          "Repeated authorization field",
          400,
        );
      const value = body.get(name);
      if (value !== null && value !== "") params.set(name, value);
    }
    const request = deps.oauth.validateAuthorizationRequest(params),
      userId = principal.user.id;
    const { offered, binding } = consentBinding(
      request,
      principal,
      deps.database,
    );
    const scopes =
      body.get("decision") === "approve"
        ? (chosenScopes(offered, body) ?? [])
        : undefined;
    if (scopes?.length === 0) {
      const locale = resolveDisplayLocale({
        saved: deps.database.users.displayLocale(userId) ?? undefined,
        preferred: preferredDisplayLanguages(c.req.header("Accept-Language")),
      });
      throw new AppError(
        "INVALID_SCOPE",
        aiMessages[locale].selectPermission,
        400,
      );
    }
    if (!loginContinuations.consumeConsent(csrf, binding))
      throw new AppError(
        "OAUTH_CSRF",
        "Authorization confirmation expired",
        403,
      );
    c.header(
      "Set-Cookie",
      `${oauthCsrfCookieName(csrf)}=; Path=/oauth/authorize; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    );
    c.header(
      "Set-Cookie",
      `${OAUTH_CSRF_COOKIE}=; Path=/oauth/authorize; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      { append: true },
    );
    if (!scopes) {
      oauthStage("consent_denied", c.get("requestId"));
      const redirect = new URL(request.redirectUri);
      redirect.searchParams.set("error", "access_denied");
      if (request.state !== undefined)
        redirect.searchParams.set("state", request.state);
      return c.redirect(redirect.toString(), 303);
    }
    const redirect = deps.database.transaction(() =>
      deps.oauth.authorize(userId, { ...request, scopes }),
    );
    oauthStage("consent_approved", c.get("requestId"));
    return c.redirect(redirect.toString(), 303);
  });

  app.post("/oauth/token", async (c) => {
    const type = mediaType(c.req.raw);
    if (type !== "application/x-www-form-urlencoded")
      throw new AppError(
        "INVALID_REQUEST",
        "Token request must be form encoded",
        400,
      );
    const form = await readForm(c.req.raw, 16_384),
      grant = stringField(form.get("grant_type")),
      clientId = stringField(form.get("client_id")),
      resource = stringField(form.get("resource")),
      tokens =
        grant === "authorization_code"
          ? deps.oauth.exchangeAuthorizationCode({
              code: stringField(form.get("code")),
              clientId,
              redirectUri: stringField(form.get("redirect_uri")),
              codeVerifier: stringField(form.get("code_verifier")),
              resource,
            })
          : grant === "refresh_token"
            ? deps.oauth.refresh({
                refreshToken: stringField(form.get("refresh_token")),
                clientId,
                resource,
              })
            : (() => {
                throw new AppError(
                  "UNSUPPORTED_GRANT_TYPE",
                  "OAuth grant type is not supported",
                  400,
                );
              })();
    oauthStage(
      grant === "refresh_token" ? "refresh_issued" : "token_issued",
      c.get("requestId"),
    );
    return c.json(tokens);
  });

  if (deps.relayIdentity) {
    const identity = deps.relayIdentity;
    app.post(rendererRelayPublicIdentityPath, async (c) => {
      const access = deps.oauth.verifyAccessToken(
        parseBearer(c.req.header("Authorization")),
      );
      const parsed = z
        .object({ nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
        .strict()
        .safeParse(await readJson(c.req.raw, 512));
      if (!parsed.success)
        throw new AppError(
          "INVALID_RELAY_REQUEST",
          "Invalid identity request",
          400,
        );
      return c.json(identity.proof(access, parsed.data.nonce));
    });
    app.post(rendererRelayRevokePath, (c) => {
      const token = parseBearer(c.req.header("Authorization"));
      const receipt = deps.offlineFonts?.beforeRevoke(() => {
        const access = deps.oauth.verifyAccessToken(token);
        if (access.scopes.includes("mcp")) return;
        return {
          kind: "https",
          instanceId: identity.instance.id,
          publicOrigin: deps.publicOrigin,
          userId: access.userId,
          grantId: access.grantId,
          clientId: access.clientId,
          accessToken: token,
        };
      });
      const grantId =
        deps.personalFonts && deps.oauth.verifyAccessToken(token).grantId;
      deps.oauth.revokeAccessGrant(token);
      if (grantId) deps.personalFonts?.disconnect(grantId);
      return c.json({ revoked: true, ...receipt?.() });
    });
  }

  if (deps.relayIdentity) {
    const identity = deps.relayIdentity;
    const skewMs = deps.relayClockSkewMs ?? defaultRelayClockSkewMs;
    app.post(rendererRelayOperationPath, async (c) => {
      const receivedAt = Date.now();
      const startedAt = performance.now();
      const access = deps.oauth.verifyAccessToken(
        parseBearer(c.req.header("Authorization")),
      );
      const parsed = (
        deps.personalFonts || deps.offlineFonts
          ? rendererRelayRequestSchema.or(extendedFontRelay)
          : rendererRelayRequestSchema
      ).safeParse(await readJson(c.req.raw, 8 * 1024 * 1024));
      if (!parsed.success)
        throw new AppError(
          "INVALID_RELAY_REQUEST",
          "Invalid Renderer relay request",
          400,
        );
      const input = parsed.data;
      if (
        input.instanceId !== identity.instance.id ||
        input.grant !== access.grantId ||
        access.scopes.includes("mcp")
      )
        throw new AppError(
          "INVALID_RELAY_GRANT",
          "Renderer relay grant is not authorized",
          403,
        );
      const acceptBefore = c.req.header(rendererRelayAcceptBeforeHeader);
      const acceptBudget = c.req.header(rendererRelayAcceptBudgetHeader);
      let budget: number | undefined;
      if (acceptBudget !== undefined) {
        budget = Number(acceptBudget);
        if (
          acceptBefore === undefined ||
          !/^\d+$/.test(acceptBudget) ||
          !Number.isSafeInteger(budget) ||
          budget <= 0
        )
          throw new AppError(
            "INVALID_RELAY_REQUEST",
            "Invalid Renderer relay acceptance budget",
            400,
          );
      }
      if (acceptBefore !== undefined) {
        const deadline = Number(acceptBefore);
        if (!/^\d+$/.test(acceptBefore) || !Number.isSafeInteger(deadline))
          throw new AppError(
            "INVALID_RELAY_REQUEST",
            "Invalid Renderer relay deadline",
            400,
          );
        const absoluteRemaining = deadline - receivedAt;
        const elapsed = performance.now() - startedAt;
        // The absolute deadline covers transit. The relative budget bounds time
        // spent receiving and validating the request even when our clock lags.
        if (
          elapsed >= absoluteRemaining + skewMs ||
          (budget !== undefined &&
            (elapsed >= budget || absoluteRemaining > budget + skewMs))
        )
          return c.json({ error: "RELAY_ACCEPTANCE_EXPIRED" }, 412, {
            [rendererRelayAcceptBeforeHeader]: acceptBefore,
          });
      }
      const response = await dispatchRelayOperation({
        handler: deps.mcp,
        ...fontRelayContext(deps, input, {
          kind: "https" as const,
          instanceId: input.instanceId,
          publicOrigin: deps.publicOrigin,
          userId: access.userId,
          grantId: access.grantId,
          clientId: access.clientId,
          accessToken: access.token,
        }),
        publicOrigin: deps.publicOrigin,
        operation: input.operation,
        userId: access.userId,
        clientId: access.clientId,
        scopes: input.scopes.filter((scope) => access.scopes.includes(scope)),
        signal: c.req.raw.signal,
      });
      response.headers.set(rendererRelayMaintenanceHeader, relayMaintenance());
      return response;
    });
  }

  if (deps.relayIdentity && deps.relayDownload) {
    const { instance } = deps.relayIdentity;
    const download = deps.relayDownload;
    app.post(rendererRelayDownloadPath, async (c) => {
      const access = deps.oauth.verifyAccessToken(
        parseBearer(c.req.header("Authorization")),
      );
      const parsed = rendererRelayDownloadRequestSchema.safeParse(
        await readJson(c.req.raw, 4096),
      );
      if (!parsed.success)
        throw new AppError(
          "INVALID_RELAY_REQUEST",
          "Invalid download request",
          400,
        );
      const { instanceId, grant, target, offset, limit, transfer } =
        parsed.data;
      if (
        instanceId !== instance.id ||
        grant !== access.grantId ||
        access.scopes.includes("mcp")
      )
        throw new AppError(
          "INVALID_RELAY_GRANT",
          "Renderer relay grant is not authorized",
          403,
        );
      const result = await download(access, target, offset, limit, transfer);
      return c.json(result, 200, {
        [rendererRelayMaintenanceHeader]: relayMaintenance(),
      });
    });
  }

  if (deps.localRelay) {
    const handle = deps.localRelay;
    for (const path of [
      localApprovalPath,
      rendererRelayAgentOperationPath,
      rendererRelayAgentRevokePath,
      rendererRelayAgentDownloadPath,
    ])
      app.all(path, (c) => handle(c.req.raw));
  }

  app.all("/mcp", async (c) => {
    const access = c.get("mcpAccess");
    return withMcpDiagnostics(
      c.get("requestId"),
      c.get("mcpStage") ?? "mcp_request",
      async () =>
        observeMcpResponse(
          await deps.mcp.fetch(c.req.raw, {
            authInfo: {
              token: access.token,
              clientId: access.clientId,
              scopes: access.scopes,
              expiresAt: Math.floor(Date.parse(access.expiresAt) / 1000),
              resource: new URL(access.resource),
              extra: {
                userId: access.userId,
                grantId: access.grantId,
                signal: c.req.raw.signal,
              },
            },
          }),
          {
            requestId: c.get("requestId"),
            stage: c.get("mcpStage") ?? "mcp_request",
            requestProtocol: c.req.header("MCP-Protocol-Version") ?? null,
            supportedProtocols: SUPPORTED_PROTOCOL_VERSIONS,
          },
        ),
    );
  });

  app.get("/health", (c) => c.json({ status: "ok" }));
  app.onError((error, c) => {
    const safe = safeError(error),
      oauth =
        c.req.path.startsWith("/oauth/") && c.req.path !== localApprovalPath;
    if (error instanceof RegistrationError)
      c.header("Retry-After", String(error.retryAfter));
    else if (safe.status === 503)
      c.header("Retry-After", safe.code === "OAUTH_REFRESH_RETRY" ? "1" : "60");
    console.error(
      JSON.stringify({
        event: "remote_mcp.error",
        code: safe.code,
        path: [
          "/mcp",
          "/oauth/register",
          "/oauth/authorize",
          "/oauth/token",
        ].includes(c.req.path)
          ? c.req.path
          : "other",
        status: safe.status,
        fault: error instanceof AppError ? "request" : "internal",
        subsystem: faultSubsystem(error),
        requestId: diagnosticRequestId(c.get("requestId")),
      }),
    );
    return c.json(
      oauth
        ? { error: oauthErrorCode(safe.code), error_description: safe.message }
        : {
            error: {
              code: safe.code,
              message: safe.message,
              requestId: c.get("requestId"),
            },
          },
      safe.status as 400,
    );
  });
  app.notFound((c) =>
    c.json(
      {
        error: {
          code: "NOT_FOUND",
          message: "Route not found",
          requestId: c.get("requestId"),
        },
      },
      404,
    ),
  );
  return app;

  function relayMaintenance(): "active" | "normal" {
    return maintenanceMode(deps.database) === "normal" ? "normal" : "active";
  }
}

class RegistrationError extends AppError {
  constructor(
    code: string,
    message: string,
    status: number,
    readonly retryAfter: number,
  ) {
    super(code, message, status);
  }
}

export class AnonymousRegistrationLimiter {
  private activityDeadline = 0;
  idleBlockedUntil(): number {
    return this.activityDeadline > Date.now() ? this.activityDeadline : 0;
  }
  private readonly secret = randomBytes(32);
  private readonly entries = new Map<
    string,
    { count: number; windowStartedAt: number }
  >();

  consume(address: string, timestamp = Date.now()): void {
    const windowMs = 15 * 60_000;
    for (const [key, entry] of this.entries)
      if (entry.windowStartedAt + windowMs <= timestamp)
        this.entries.delete(key);
    const key = createHmac("sha256", this.secret).update(address).digest("hex");
    const previous = this.entries.get(key);
    if (previous === undefined) {
      if (this.entries.size >= 10_000)
        throw new RegistrationError(
          "OAUTH_REGISTRATION_BUSY",
          "OAuth client registration is temporarily unavailable",
          503,
          60,
        );
      this.entries.set(key, { count: 1, windowStartedAt: timestamp });
      this.activityDeadline = Math.max(
        this.activityDeadline,
        timestamp + windowMs,
      );
      return;
    }
    if (previous.count >= 10)
      throw new RegistrationError(
        "OAUTH_REGISTRATION_RATE_LIMIT",
        "Too many OAuth client registrations",
        429,
        Math.max(
          1,
          Math.ceil((previous.windowStartedAt + windowMs - timestamp) / 1000),
        ),
      );
    previous.count += 1;
  }
}

function trustedClientAddress(request: Request): string | undefined {
  for (const name of ["CF-Connecting-IP", "X-Latex-Renderer-Client-IP"]) {
    const value = request.headers.get(name)?.trim();
    if (value !== undefined && isIP(value) !== 0) return value;
  }
  // Never trust arbitrary X-Forwarded-For or collapse every caller into one
  // anonymous bucket. The loopback-only backend requires the proxy to replace
  // these dedicated headers; a missing address is a configuration error.
  return undefined;
}

function mediaType(request: Request): string | undefined {
  return request.headers
    .get("Content-Type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
}
function oauthStage(stage: string, requestId: unknown): void {
  console.info(
    JSON.stringify({
      event: "remote_mcp.oauth_stage",
      stage,
      requestId: diagnosticRequestId(requestId),
    }),
  );
}
function faultSubsystem(error: Error): string {
  const code = "code" in error ? error.code : undefined;
  if (
    [
      "ERR_SQLITE_ERROR",
      "SQLITE_BUSY",
      "SQLITE_READONLY",
      "SQLITE_FULL",
      "SQLITE_CORRUPT",
    ].includes(String(code))
  )
    return "database";
  if (
    ["ENOSPC", "EDQUOT", "EACCES", "EPERM", "EIO", "ENOENT"].includes(
      String(code),
    )
  )
    return "filesystem";
  return error instanceof AppError ? "oauth_request" : "unexpected";
}

async function establishOrRedirect(
  deps: RemoteMcpAppDependencies,
  request: Request,
  continuations: RemoteMcpLoginContinuations,
  clientId: string,
) {
  try {
    return await deps.browserAuth.establishSession(request);
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 401) throw error;
    const pending = continuations.create(
      `${new URL(request.url).pathname}${new URL(request.url).search}`,
      clientId,
      request.headers.get("Cookie"),
    );
    const target = pending.returnTo;
    const login =
      deps.browserAuth.mode === "oidc"
        ? `/auth/oidc/start?return_to=${encodeURIComponent(target)}`
        : `/login/?return_to=${encodeURIComponent(target)}`;
    return new Response(null, {
      status: 302,
      headers: {
        Location: new URL(login, deps.publicOrigin).toString(),
        "Set-Cookie": pending.cookie,
      },
    });
  }
}

// The consent form posts to this origin and is then redirected to the
// client's callback. Browsers that apply form-action to redirects check every
// hop, and a callback may redirect onwards to another HTTPS origin (the public
// MCP gateway returns to its own client this way), so HTTPS targets are
// allowed by scheme. A loopback callback adds only its own origin.
function consentContentSecurityPolicy(redirectUri: string): string {
  const redirect = new URL(redirectUri);
  const formAction = ["'self'", "https:"];
  if (redirect.protocol === "http:")
    // A host source cannot name an IPv6 literal.
    formAction.push(redirect.hostname === "[::1]" ? "http:" : redirect.origin);
  return [
    "default-src 'none'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self'",
    "base-uri 'none'",
    `form-action ${formAction.join(" ")}`,
    "frame-ancestors 'none'",
  ].join("; ");
}

function consentBinding(
  request: AuthorizationRequest,
  principal: BrowserPrincipal,
  database: RendererDatabase,
) {
  // Never mint the legacy all-access alias from browser input. Existing
  // tokens keep its original meaning. Gateway callbacks (including older
  // clients and method changes) must stay within their downstream offer.
  const base = request.scopes.includes("mcp")
    ? [...publicMcpDefaultScopes]
    : request.scopes.filter(isRendererMcpScope);
  const gateway =
    new URL(request.redirectUri).pathname === "/oauth/renderer/callback";
  const canDelete =
    hasMcpBase(base) ||
    database.remoteMcp.hasBaseAccess(
      principal.user.id,
      principal.user.security_version,
      request.redirectUri,
      request.resource,
      new Date().toISOString(),
    );
  const offered = (
    gateway ? base : mcpConsentOptions(base, canDelete, true)
  ).filter((scope) => scope !== "mcp:delete" || canDelete);
  const binding = JSON.stringify([
    principal.session?.token_hash,
    principal.user.id,
    principal.user.security_version,
    request,
    offered,
  ]);
  return { offered, binding };
}

function consentPage(
  request: AuthorizationRequest & { clientName: string },
  accountName: string,
  csrf: string,
  locale: DisplayLocale,
  offered: readonly RendererMcpScope[],
  brand: Brand,
  host: string,
): string {
  const text = consentCatalog(locale);
  const fields: Record<string, string | undefined> = {
    response_type: "code",
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    scope: request.scopes.join(" "),
    resource: request.resource,
    code_challenge: request.codeChallenge,
    code_challenge_method: "S256",
    state: request.state,
    csrf,
  };
  const required = offered.filter((scope) => !optionalMcpScope(scope));
  const heading = escapeHtml(text.request).replace(
    /\{(clientName|serverName)\}/g,
    (_, key) =>
      `<bdi>${escapeHtml(key === "clientName" ? request.clientName : brand.name)}</bdi>`,
  );
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(text.title)} | ${escapeHtml(isolatedName(brand.name))}</title>${brandLinks(brand)}${webFontLinks(locale, escapeHtml)}<link rel="stylesheet" href="/assets/styles.css"></head><body><header class="top full"><a class="brand" href="/"><img src="${brand.icon ?? "/favicon.svg"}" width="22" height="22" alt="" referrerpolicy="no-referrer"><bdi>${escapeHtml(brand.name)}</bdi></a><div class="top-end consent-account">${accountIcon}<bdi>${escapeHtml(accountName)}</bdi></div></header><main class="auth"><div class="stack"><h1>${escapeHtml(text.authorize)}</h1><dl class="consent-server"><dt class="muted">${escapeHtml(aiMessages[locale].connectionServer)}</dt><dd><strong><bdi dir="ltr">${escapeHtml(host)}</bdi></strong></dd></dl><p>${heading}</p><h2>${escapeHtml(text.actions)}</h2>${permissionList(required, locale, escapeHtml, "approval")}<p class="muted">${escapeHtml(text.ownership)}</p><form class="actions" method="post" action="/oauth/authorize">${Object.entries(
    fields,
  )
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`,
    )
    .join(
      "",
    )}${permissionChoices(offered, locale, escapeHtml)}<div class="actions"><button class="primary" type="submit" name="decision" value="approve">${escapeHtml(text.approve)}</button><button type="submit" name="decision" value="deny">${escapeHtml(text.deny)}</button></div></form></div></main></body></html>`;
}

function stringField(value: unknown): string {
  if (typeof value !== "string" || value.length === 0)
    throw new AppError("INVALID_REQUEST", "OAuth form field is missing", 400);
  return value;
}

function parseCookie(header: string | undefined, name: string): string {
  if (header === undefined) return "";
  for (const item of header.split(";")) {
    const [key, ...rest] = item.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return "";
}

function oauthCsrfCookieName(token: string): string {
  return `${OAUTH_CSRF_COOKIE}_${token}`;
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left),
    b = Buffer.from(right);
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ] as string,
  );
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

async function readJson(request: Request, maximum: number): Promise<unknown> {
  const text = await readLimitedBody(request, maximum);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError(
      "INVALID_REQUEST",
      "Request body is not valid JSON",
      400,
    );
  }
}

async function readForm(
  request: Request,
  maximum: number,
): Promise<URLSearchParams> {
  if (mediaType(request) !== "application/x-www-form-urlencoded")
    throw new AppError("INVALID_REQUEST", "Request must be form encoded", 400);
  return new URLSearchParams(await readLimitedBody(request, maximum));
}

async function readLimitedBody(
  request: Request,
  maximum: number,
): Promise<string> {
  const declared = request.headers.get("Content-Length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isSafeInteger(length) || length < 0 || length > maximum)
      throw new AppError("REQUEST_TOO_LARGE", "Request body is too large", 413);
  }
  if (request.body === null)
    throw new AppError("INVALID_REQUEST", "Request body is required", 400);
  const reader = request.body.getReader(),
    chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maximum) {
      await reader.cancel();
      throw new AppError("REQUEST_TOO_LARGE", "Request body is too large", 413);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    throw new AppError(
      "INVALID_REQUEST",
      "Request body is not valid UTF-8",
      400,
    );
  }
}

async function boundedRequest(
  request: Request,
  maximum: number,
  stage: (stage: McpStage) => void,
): Promise<Request> {
  if (request.body === null) return request;
  const declared = request.headers.get("Content-Length");
  if (declared !== null && !/^(?:0|[1-9][0-9]{0,9})$/.test(declared))
    throw new AppError(
      "INVALID_CONTENT_LENGTH",
      "Content-Length is invalid",
      400,
    );
  const reader = request.body.getReader(),
    chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maximum) {
      await reader.cancel();
      throw new AppError(
        "REQUEST_TOO_LARGE",
        "MCP request body is too large",
        413,
      );
    }
    chunks.push(value);
  }
  if (declared !== null && Number(declared) !== length)
    throw new AppError(
      "CONTENT_LENGTH_MISMATCH",
      "Content-Length does not match the request body",
      400,
    );
  // Inspect only small handshake envelopes, never copy large Source/tool
  // payloads for logging. The SDK still receives the exact original bytes.
  if (length <= 16_384)
    try {
      const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (
        value &&
        typeof value === "object" &&
        "method" in value &&
        (value.method === "initialize" ||
          value.method === "tools/list" ||
          value.method === "notifications/initialized")
      )
        stage(value.method);
    } catch {
      /* Invalid JSON is classified by the SDK, not changed here. */
    }
  return new Request(request, {
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}

function oauthErrorCode(code: string): string {
  const known: Record<string, string> = {
    INVALID_CLIENT: "invalid_client",
    INVALID_GRANT: "invalid_grant",
    INVALID_SCOPE: "invalid_scope",
    INVALID_TARGET: "invalid_target",
    INVALID_REQUEST: "invalid_request",
    INVALID_CLIENT_METADATA: "invalid_client_metadata",
    INVALID_REDIRECT_URI: "invalid_redirect_uri",
    UNSUPPORTED_GRANT_TYPE: "unsupported_grant_type",
    UNSUPPORTED_RESPONSE_TYPE: "unsupported_response_type",
    OAUTH_REGISTRATION_RATE_LIMIT: "temporarily_unavailable",
    OAUTH_REGISTRATION_BUSY: "temporarily_unavailable",
    OAUTH_CLIENT_ADDRESS_UNAVAILABLE: "temporarily_unavailable",
    OAUTH_REGISTRATION_CAPACITY: "temporarily_unavailable",
    OAUTH_LOGIN_CAPACITY: "temporarily_unavailable",
    OAUTH_REFRESH_RETRY: "temporarily_unavailable",
    INVALID_OAUTH_LOGIN_CONTINUATION: "invalid_request",
  };
  return known[code] ?? "server_error";
}
