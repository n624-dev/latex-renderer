import { Hono, type Context } from "hono";
import {
  appendSetCookies,
  classifyOidcCallback,
  OIDC_STATE_COOKIE,
  oidcStateCookieName,
  recoveryCallbackFields,
  recoveryCookieName,
} from "@latex-renderer/auth";
import {
  storedBrand,
  publicBrand,
  iconUrl,
  AppError,
} from "@latex-renderer/shared";
import { safeLoginReturnTo } from "@latex-renderer/shared/login-redirect";
import { z } from "zod";
import { readBoundedChunks } from "../middleware/body-limit.js";
import { observeHostnamePrincipal } from "../services/hostname-evidence.js";
import {
  createOidcRecoveryClient,
  pairingValue,
  validateRecoveryRedirect,
} from "../services/oidc-recovery.js";
import type { AdminDependencies } from "../types.js";
import { parse } from "./helpers.js";
import {
  recoveryConfirmation,
  wantsRecoveryPage,
} from "./recovery-confirmation.js";
import { signInFailure } from "./sign-in-failure.js";

const OIDC_STATE = /^[A-Za-z0-9_-]{43}$/;

const passwordLoginSchema = z
  .object({
    loginName: z.string().min(1).max(128),
    password: z.string().min(1).max(1024),
  })
  .strict();

export function createAuthenticationRouter(deps: AdminDependencies): Hono {
  const router = new Hono();

  router.get("/branding", (c) =>
    c.json(publicBrand(storedBrand(deps.database))),
  );
  router.get("/branding/:file", (c) => {
    const images = storedBrand(deps.database).images;
    const image =
      images &&
      [images.icon, images.touch].find(
        (value) => iconUrl(value) === c.req.path,
      );
    if (!image) return c.body(null, 404);
    c.header("Content-Type", "image/png");
    c.header("Cache-Control", "public, max-age=31536000, immutable");
    c.header("Pragma", undefined);
    c.header("Expires", undefined);
    return c.body(new Uint8Array(Buffer.from(image, "base64")));
  });
  router.get("/config", (c) =>
    c.json({
      ...deps.browserAuth.configuration(),
      publicOrigin: deps.publicOrigin,
    }),
  );

  router.get("/request", async (c) =>
    c.json(await deps.browserAuth.accessRequest(c.req.raw, deps.writeEnabled)),
  );
  router.post("/request", async (c) => {
    deps.browserAuth.requireExactOrigin(c.req.raw);
    if (contentType(c.req.header("Content-Type")) !== "application/json")
      throw new AppError(
        "INVALID_REQUEST",
        "Request body is invalid JSON",
        400,
      );
    parse(z.object({}).strict(), await readJson(c.req.raw, 256));
    return c.json(
      await deps.browserAuth.accessRequest(c.req.raw, deps.writeEnabled),
    );
  });

  router.get("/session", async (c) => {
    const session = await deps.browserAuth.establishSession(c.req.raw);
    appendSetCookies(c.res.headers, session.cookies);
    return c.json(sessionResponse(session.principal, session.csrfToken));
  });

  router.post("/password/login", async (c) => {
    if (contentType(c.req.header("Content-Type")) !== "application/json")
      throw new AppError("INVALID_REQUEST", "Login request must be JSON", 400);
    const input = parse(
      passwordLoginSchema,
      await readJson(c.req.raw, 8 * 1024),
    );
    const session = await deps.browserAuth.loginPassword({
      ...input,
      ipAddress: clientAddress(deps, c.req.raw),
      request: c.req.raw,
    });
    observeHostnamePrincipal(c, session.principal);
    appendSetCookies(c.res.headers, session.cookies);
    return c.json(sessionResponse(session.principal, session.csrfToken));
  });

  router.get("/oidc/start", async (c) => {
    const returnTo = c.req.query("return_to");
    let started;
    try {
      started = await deps.browserAuth.beginOidc(
        returnTo,
        clientAddress(deps, c.req.raw),
      );
    } catch (error) {
      const response = signInFailure(
        c,
        error,
        returnTo === undefined ? undefined : safeLoginReturnTo(returnTo),
      );
      if (!response) throw error;
      return response;
    }
    const stateCookie = oidcStateCookieName(started.state);
    c.header(
      "Set-Cookie",
      `${stateCookie}=${started.state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300`,
    );
    // Keep the legacy name for clients that started a flow before the
    // per-flow cookie was introduced. Callback validation prefers the
    // state-specific cookie, so concurrent tabs do not overwrite one another.
    c.header(
      "Set-Cookie",
      `${OIDC_STATE_COOKIE}=${started.state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300`,
      { append: true },
    );
    if (c.req.query("prompt") === "select_account") {
      const authorization = new URL(started.authorizationUrl);
      authorization.searchParams.set("prompt", "select_account");
      return c.redirect(authorization.href, 302);
    }
    return c.redirect(started.authorizationUrl, 302);
  });

  router.post("/oidc/start", async (c) => {
    c.header("Cache-Control", "private, no-store");
    c.header("Referrer-Policy", "no-referrer");
    const request = c.req.raw;
    try {
      deps.browserAuth.requireExactOrigin(request);
      request.signal.throwIfAborted();
      if (/[?#]/u.test(request.url)) return c.redirect("/", 303);
      deps.browserAuth.consumeRecoveryStart(clientAddress(deps, request));
      const pairing = await readPairingForm(request);
      if (!pairing) return c.redirect("/", 303);
      request.signal.throwIfAborted();
      const client = deps.oidcRecovery ?? createOidcRecoveryClient();
      const reply = await client.pair(pairing.form, request.signal);
      request.signal.throwIfAborted();
      const start = reply && validateRecoveryRedirect(reply);
      if (start) {
        // The locked operation creates the URL before it generates the
        // pairing value. Check for that ASCII proof without imposing UTF-8
        // decoding on unrelated opaque provider parameters.
        if (
          start.authorizationUrl
            .replace(/%[0-7][\da-f]/gi, decodeURIComponent)
            .includes(pairing.value) ||
          start.setCookie.includes(pairing.value)
        )
          return c.redirect("/", 303);
        // End the form navigation here. A separate click can leave this
        // origin without allowing external form submissions.
        const page = wantsRecoveryPage(request.headers)
          ? await recoveryConfirmation(
              c,
              start.authorizationUrl,
              publicBrand(storedBrand(deps.database)),
            )
          : undefined;
        request.signal.throwIfAborted();
        c.header("Set-Cookie", start.setCookie);
        return page === undefined
          ? c.redirect(start.authorizationUrl, 303)
          : c.html(page);
      }
    } catch {
      // Stream and transport exceptions may include the proof. Keep them
      // out of the application error handler and reveal no review status.
    }
    return c.redirect("/", 303);
  });

  router.get("/oidc/callback", async (c) => {
    // Classify every state before even the provider-error lookup. A reserved
    // state stays outside login whether or not a review is still listening.
    const url = c.req.raw.url;
    const start = url.indexOf("?");
    const search = start < 0 ? "" : url.slice(start);
    const kind = classifyOidcCallback(search);
    if (kind !== "login") {
      c.header("Cache-Control", "private, no-store");
      c.header("Referrer-Policy", "no-referrer");
      // Hono also matches HEAD to GET. Only GET may spend a browser proof.
      if (kind === "recovery" && c.req.method === "GET") {
        const fields = recoveryCallbackFields(search, c.req.header("Cookie"));
        const name = fields && recoveryCookieName(fields.state);
        if (fields && name) {
          c.header("Set-Cookie", clearOidcCookie(name));
          try {
            const client = deps.oidcRecovery ?? createOidcRecoveryClient();
            await client.callback(
              search,
              name + "=" + fields.cookie,
              c.req.raw.signal,
            );
          } catch {
            // Transport errors can contain private inputs. Never log them or
            // distinguish unavailable, rejected and delivered callbacks here.
          }
        }
      }
      return c.redirect("/", 303);
    }

    try {
      return await completeOidcLogin(c);
    } catch (error) {
      const response = signInFailure(c, error);
      if (!response) throw error;
      // Only the browser that started this sign-in may end it.
      const state = c.req.query("state");
      if (state !== undefined && OIDC_STATE.test(state))
        appendSetCookies(
          response.headers,
          [oidcStateCookieName(state), OIDC_STATE_COOKIE]
            .filter(
              (name) => singleCookie(c.req.header("Cookie"), name) === state,
            )
            .map(clearOidcCookie),
        );
      return response;
    }
  });

  async function completeOidcLogin(c: Context) {
    const providerError = c.req.query("error");
    if (providerError !== undefined)
      throw new AppError(
        "OIDC_LOGIN_REJECTED",
        "OIDC login was not completed",
        401,
      );
    const state = requiredState(c.req.query("state"));
    const code = requiredQuery(c.req.query("code"), "OIDC authorization code");
    const stateCookieName = oidcStateCookieName(state);
    const stateCookie =
      singleCookie(c.req.header("Cookie"), stateCookieName) ??
      singleCookie(c.req.header("Cookie"), OIDC_STATE_COOKIE);
    if (stateCookie === undefined)
      throw new AppError(
        "OIDC_STATE_INVALID",
        "OIDC login state is invalid or expired",
        401,
      );
    const clearState = [stateCookieName, OIDC_STATE_COOKIE].map(
      clearOidcCookie,
    );
    let offer: string | undefined;
    let completed;
    try {
      completed = await deps.browserAuth.finishOidc({
        ...(deps.writeEnabled
          ? {
              offerRequest: (cookie: string) => {
                offer = cookie;
              },
            }
          : {}),
        code,
        state,
        stateCookie,
        request: c.req.raw,
      });
    } catch (error) {
      if (
        !offer ||
        !(error instanceof AppError) ||
        error.code !== "IDENTITY_NOT_PROVISIONED"
      )
        throw error;
      appendSetCookies(c.res.headers, [
        ...deps.browserAuth.logout(c.req.raw),
        offer,
        ...clearState,
      ]);
      return c.redirect("/login/?request=1", 303);
    }
    deps.browserAuth.logout(c.req.raw);
    appendSetCookies(c.res.headers, [...clearState, ...completed.cookies]);
    observeHostnamePrincipal(c, completed.principal);
    return c.redirect(completed.returnTo, 303);
  }

  router.post("/logout", (c) => {
    const principal = deps.browserAuth.authenticateSession(c.req.raw);
    if (principal === undefined) deps.browserAuth.requireExactOrigin(c.req.raw);
    else deps.browserAuth.requireMutationCsrf(c.req.raw, principal);
    appendSetCookies(c.res.headers, deps.browserAuth.logout(c.req.raw));
    return c.body(null, 204);
  });

  return router;
}

function sessionResponse(
  principal: Awaited<
    ReturnType<AdminDependencies["browserAuth"]["authenticate"]>
  >,
  csrfToken: string,
) {
  return {
    authenticated: true,
    authMode: principal.authMode,
    csrfToken,
    user: {
      id: principal.user.id,
      email: principal.user.email,
      displayName: principal.user.display_name,
      role: principal.user.role,
      status: principal.user.status,
    },
  };
}

function clientAddress(deps: AdminDependencies, request: Request): string {
  const value =
    deps.deploymentMode === "cloudflare"
      ? request.headers.get("CF-Connecting-IP")
      : request.headers.get("X-Latex-Renderer-Client-IP");
  return value?.trim().slice(0, 200) || "unavailable";
}

function contentType(value: string | undefined): string {
  return value?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

async function readPairingForm(request: Request) {
  const { headers } = request;
  const maximum = 256;
  const declared = headers.get("Content-Length");
  const transfer = headers.get("Transfer-Encoding");
  if (
    !/^application\/x-www-form-urlencoded(?:[ \t]*;[ \t]*charset=utf-8)?$/iu.test(
      headers.get("Content-Type") ?? "",
    ) ||
    headers.has("Content-Encoding") ||
    (declared !== null && Number(declared) > maximum) ||
    (transfer !== null &&
      (declared !== null || transfer.toLowerCase() !== "chunked"))
  )
    return undefined;
  const chunks = await readBoundedChunks(request, maximum);
  // Form syntax is ASCII. Preserve every byte for validation, including a BOM.
  const form = Buffer.concat(chunks).toString("latin1");
  const value = pairingValue(form);
  return value ? { form, value } : undefined;
}

function requiredQuery(value: string | undefined, label: string): string {
  if (value === undefined || value.length < 1 || value.length > 4096)
    throw new AppError("OIDC_CALLBACK_INVALID", `${label} is invalid`, 400);
  return value;
}

function requiredState(value: string | undefined): string {
  const state = requiredQuery(value, "OIDC state");
  if (!OIDC_STATE.test(state))
    throw new AppError("OIDC_CALLBACK_INVALID", "OIDC state is invalid", 400);
  return state;
}

function clearOidcCookie(name: string): string {
  return name + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
}

function singleCookie(
  header: string | undefined,
  name: string,
): string | undefined {
  if (header === undefined) return undefined;
  const values: string[] = [];
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) values.push(rest.join("="));
  }
  return values.length === 1 && values[0] !== "" ? values[0] : undefined;
}

async function readJson(request: Request, maximum: number): Promise<unknown> {
  const declared = request.headers.get("Content-Length");
  if (declared !== null && Number(declared) > maximum)
    throw new AppError("REQUEST_TOO_LARGE", "Request body is too large", 413);
  if (request.body === null)
    throw new AppError("INVALID_REQUEST", "Request body is required", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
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
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(body),
    ) as unknown;
  } catch {
    throw new AppError("INVALID_REQUEST", "Request body is invalid", 400);
  }
}
