import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import {
  BrowserAuthenticationService,
  OIDC_STATE_COOKIE,
  OidcClient,
  oidcStateCookieName,
} from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import type { AdminDependencies } from "../apps/admin-api/src/types.js";
import { localizedDiagnostic } from "@latex-renderer/shared/diagnostic-locale";
import { displayLocales } from "@latex-renderer/shared/locale";

const origin = "https://latex.example.com";
const issuer = "https://id.example.test/tenant";
const unavailable = {
  code: "OIDC_PROVIDER_UNAVAILABLE",
  message: "OIDC login is temporarily unavailable; sign in again later",
};
const misconfigured = {
  code: "OIDC_PROVIDER_MISCONFIGURED",
  message: "OIDC login is unavailable; its configuration needs review",
};
const providerMarker = "fixture-provider-response-marker";
const metadata = {
  issuer,
  authorization_endpoint: `${issuer}/authorize`,
  token_endpoint: `${issuer}/token`,
  jwks_uri: `${issuer}/jwks`,
  response_types_supported: ["code"],
  code_challenge_methods_supported: ["S256"],
};
const databases: RendererDatabase[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const database of databases.splice(0)) database.close();
});

type Endpoint = "discovery" | "token" | "jwks";
type Fault = ((init?: RequestInit) => Promise<Response>) | undefined;

const unreachable = () => Promise.reject(new TypeError("fetch failed"));
const timedOut = () =>
  Promise.reject(new DOMException("The operation timed out", "TimeoutError"));
const status = (code: number) => () =>
  Promise.resolve(
    code === 204
      ? new Response(null, { status: code })
      : Response.json({ error: providerMarker }, { status: code }),
  );
const answers = (body: unknown) => () =>
  Promise.resolve(
    typeof body === "string" ? new Response(body) : Response.json(body),
  );
const interrupted = () =>
  Promise.resolve(
    new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error("connection closed"));
        },
      }),
    ),
  );

// An endpoint that answers every request with a permanent redirect. The fault
// hands the client's own redirect and abort options to the platform fetch, so
// the failure is the one that a redirecting provider endpoint produces.
let redirecting: Server;
beforeAll(async () => {
  redirecting = createServer((_request, response) => {
    response.writeHead(301, { Location: "/moved" }).end();
  });
  await new Promise<void>((resolve) => {
    redirecting.listen(0, "127.0.0.1", resolve);
  });
});
afterAll(async () => {
  redirecting.closeAllConnections();
  await new Promise((resolve) => redirecting.close(resolve));
});
const redirects = (init?: RequestInit) =>
  fetch(`http://127.0.0.1:${(redirecting.address() as AddressInfo).port}/`, {
    redirect: init?.redirect ?? "follow",
    signal: init?.signal ?? null,
  });

async function fixture() {
  const database = new RendererDatabase(":memory:");
  database.migrate();
  databases.push(database);
  database.users.insertInvitation({
    id: "user_owner",
    email: "owner@example.test",
    displayName: "Fixture Owner",
    role: "owner",
    createdBy: "fixture",
    timestamp: new Date().toISOString(),
  });
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const other = await generateKeyPair("RS256");
  const jwk = {
    ...(await exportJWK(publicKey)),
    kid: "fixture-key",
    alg: "RS256",
    use: "sig",
  };
  const provider: {
    faults: Partial<Record<Endpoint, Fault>>;
    nonce: string;
    signWithUnknownKey: boolean;
    requests: Endpoint[];
  } = { faults: {}, nonce: "", signWithUnknownKey: false, requests: [] };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const endpoint: Endpoint = url.endsWith("/.well-known/openid-configuration")
      ? "discovery"
      : url === `${issuer}/token`
        ? "token"
        : "jwks";
    provider.requests.push(endpoint);
    const fault = provider.faults[endpoint];
    if (fault) return fault(init);
    if (endpoint === "discovery") return Response.json(metadata);
    if (endpoint === "jwks") return Response.json({ keys: [jwk] });
    return Response.json({
      id_token: await new SignJWT({ nonce: provider.nonce })
        .setProtectedHeader({ alg: "RS256", kid: "fixture-key" })
        .setIssuer(issuer)
        .setSubject("owner-subject")
        .setAudience("fixture-client")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(provider.signWithUnknownKey ? other.privateKey : privateKey),
    });
  };
  const browserAuth = new BrowserAuthenticationService({
    database,
    mode: "oidc",
    publicOrigin: origin,
    oidc: new OidcClient({
      issuer,
      clientId: "fixture-client",
      clientSecret: "fixture-client-secret-marker",
      publicOrigin: origin,
      fetchImpl,
    }),
  });
  browserAuth.createExternalIdentity({
    userId: "user_owner",
    subject: "owner-subject",
  });
  const app = createAdminApp({
    database,
    browserAuth,
    deploymentMode: "standalone",
    publicOrigin: origin,
    allowedOrigins: new Set([origin]),
    writeEnabled: true,
  } as unknown as AdminDependencies);
  const start = () => app.request("/auth/oidc/start");
  /** Starts a login and returns the callback request for it. */
  const login = async () => {
    const started = await start();
    expect(started.status).toBe(302);
    const authorization = new URL(started.headers.get("Location") ?? "");
    const state = authorization.searchParams.get("state") ?? "";
    provider.nonce = authorization.searchParams.get("nonce") ?? "";
    return (code = "fixture-code", cookieState = state) =>
      app.request(`/auth/oidc/callback?state=${state}&code=${code}`, {
        headers: { Cookie: `${oidcStateCookieName(state)}=${cookieState}` },
      });
  };
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  /** The provider failure categories the server logged, and the whole log. */
  const logged = () => {
    const lines = errors.mock.calls.map(([line]) => String(line));
    return {
      text: lines.join("\n"),
      failures: lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((entry) => entry.event === "admin_api.oidc_provider_failure")
        .map(({ stage, kind }) => ({ stage, kind })),
    };
  };
  return { app, provider, start, login, logged };
}

/** The server log names the category and nothing about the exchange. */
function expectCategoryOnly(
  log: { text: string; failures: unknown[] },
  stage: Endpoint,
  kind: string,
) {
  expect(log.failures).toEqual([{ stage, kind }]);
  for (const detail of [
    "id.example.test",
    "fixture-client",
    "fixture-code",
    providerMarker,
  ])
    expect(log.text).not.toContain(detail);
}

async function errorOf(response: Response) {
  return ((await response.json()) as { error: Record<string, unknown> }).error;
}

describe("OIDC provider availability", () => {
  it("only forwards the explicit account chooser prompt", async () => {
    const { app } = await fixture();
    for (const prompt of ["", "select_account", "none", "login"]) {
      const response = await app.request(
        "/auth/oidc/start" + (prompt ? "?prompt=" + prompt : ""),
      );
      expect(response.status).toBe(302);
      const authorization = new URL(response.headers.get("Location") ?? "");
      expect(authorization.searchParams.get("prompt")).toBe(
        prompt === "select_account" ? prompt : null,
      );
      expect(authorization.searchParams.get("state")).toBeTruthy();
    }
  });

  it.each([
    ["an unreachable provider", unreachable, "transport"],
    ["a timeout", timedOut, "timeout"],
    ["a 500 response", status(500), "status_5xx"],
    ["a 503 response", status(503), "status_5xx"],
    ["a 408 response", status(408), "status_408"],
    ["a 429 response", status(429), "status_429"],
    ["an interrupted response", interrupted, "body"],
    [
      "a response that is not JSON",
      answers("<html>maintenance</html>"),
      "body",
    ],
    ["an empty 204 response", status(204), "body"],
  ] as const)(
    "answers 503 when discovery fails with %s and recovers afterwards",
    async (_name, fault, kind) => {
      const { provider, start, login, logged } = await fixture();
      provider.faults.discovery = fault;
      const failed = await start();
      expect(failed.status).toBe(503);
      expect(await errorOf(failed)).toMatchObject(unavailable);
      expect(failed.headers.get("Set-Cookie")).toBeNull();
      expectCategoryOnly(logged(), "discovery", kind);

      provider.faults.discovery = undefined;
      const completed = await (await login())();
      expect(completed.status).toBe(303);
      expect(completed.headers.get("Location")).toBe("/app/");
    },
  );

  it.each([
    ["a 404 response", status(404), "status_other"],
    ["a 401 response", status(401), "status_other"],
    [
      "another issuer",
      answers({ ...metadata, issuer: "https://other.example.test" }),
      "misconfigured",
    ],
    [
      "no client_secret_basic support",
      answers({
        ...metadata,
        token_endpoint_auth_methods_supported: ["client_secret_post"],
      }),
      "misconfigured",
    ],
    [
      "no PKCE S256 support",
      answers({ ...metadata, code_challenge_methods_supported: ["plain"] }),
      "misconfigured",
    ],
    [
      "no code response type",
      answers({ ...metadata, response_types_supported: ["id_token"] }),
      "misconfigured",
    ],
    [
      "a token endpoint without HTTPS",
      answers({ ...metadata, token_endpoint: "http://id.example.test/token" }),
      "misconfigured",
    ],
  ] as const)(
    "answers 500, not a temporary outage, when discovery returns %s",
    async (_name, fault, kind) => {
      const { provider, start, logged } = await fixture();
      provider.faults.discovery = fault;
      const failed = await start();
      expect(failed.status).toBe(500);
      expect(await errorOf(failed)).toMatchObject(misconfigured);
      expect(failed.headers.get("Set-Cookie")).toBeNull();
      expectCategoryOnly(logged(), "discovery", kind);
    },
  );

  it.each([
    ["an unreachable provider", unreachable, "transport"],
    ["a timeout", timedOut, "timeout"],
    ["a 500 response", status(500), "status_5xx"],
    ["a 503 response", status(503), "status_5xx"],
    ["a 408 response", status(408), "status_408"],
    ["a 429 response", status(429), "status_429"],
    ["an interrupted response", interrupted, "body"],
    [
      "a 200 response that is not JSON",
      answers("<html>maintenance</html>"),
      "body",
    ],
    [
      "a 200 response that is not a JSON object",
      answers([providerMarker]),
      "body",
    ],
    [
      "a 200 response over the size limit",
      answers({ id_token: providerMarker.repeat(4096) }),
      "body",
    ],
  ] as const)(
    "answers 503 when the token exchange fails with %s and recovers afterwards",
    async (_name, fault, kind) => {
      const { provider, login, logged } = await fixture();
      provider.faults.token = fault;
      const failed = await (await login())();
      expect(failed.status).toBe(503);
      expect(await errorOf(failed)).toMatchObject(unavailable);
      expect(failed.headers.get("Set-Cookie")).toBeNull();
      expectCategoryOnly(logged(), "token", kind);

      provider.faults.token = undefined;
      const completed = await (await login())();
      expect(completed.status).toBe(303);
      expect(completed.headers.get("Set-Cookie")).toContain("HttpOnly");
    },
  );

  it.each([
    ["an unreachable provider", unreachable, "transport"],
    ["a timeout", timedOut, "timeout"],
    ["a 500 response", status(500), "status_5xx"],
    ["a 408 response", status(408), "status_408"],
    ["a 429 response", status(429), "status_429"],
    ["an interrupted response", interrupted, "body"],
    ["an empty 204 response", status(204), "body"],
    ["a partial 206 response", status(206), "body"],
    [
      "a 200 response that is not JSON",
      answers("<html>maintenance</html>"),
      "body",
    ],
    [
      "a 200 response that is not a JSON object",
      answers([providerMarker]),
      "body",
    ],
    [
      "a 200 response over the size limit",
      answers({ keys: [{ kty: providerMarker.repeat(16384) }] }),
      "body",
    ],
  ] as const)(
    "answers 503, not an invalid token, when the signing keys cannot be fetched because of %s and recovers afterwards",
    async (_name, fault, kind) => {
      const { provider, login, logged } = await fixture();
      provider.faults.jwks = fault;
      const failed = await (await login())();
      expect(failed.status).toBe(503);
      expect(await errorOf(failed)).toMatchObject(unavailable);
      expectCategoryOnly(logged(), "jwks", kind);

      provider.faults.jwks = undefined;
      expect((await (await login())()).status).toBe(303);
    },
  );

  it.each([
    ["a 404 response", status(404), "status_other"],
    ["a 403 response", status(403), "status_other"],
    [
      "a JSON object without a key list",
      answers({ error: providerMarker }),
      "misconfigured",
    ],
    [
      "a key list whose entries are not objects",
      answers({ keys: [providerMarker] }),
      "misconfigured",
    ],
  ] as const)(
    "answers 500, not a temporary outage, when the signing key request gets %s",
    async (_name, fault, kind) => {
      const { provider, login, logged } = await fixture();
      provider.faults.jwks = fault;
      const failed = await (await login())();
      expect(failed.status).toBe(500);
      expect(await errorOf(failed)).toMatchObject(misconfigured);
      expectCategoryOnly(logged(), "jwks", kind);
    },
  );

  it.each(["discovery", "token", "jwks"] as const)(
    "answers 500, not a temporary outage, when the %s endpoint redirects",
    async (endpoint) => {
      const { provider, start, login, logged } = await fixture();
      provider.faults[endpoint] = redirects;
      const failed =
        endpoint === "discovery" ? await start() : await (await login())();
      expect(failed.status).toBe(500);
      expect(await errorOf(failed)).toMatchObject(misconfigured);
      expectCategoryOnly(logged(), endpoint, "status_other");
    },
  );

  it("keeps a refused token exchange, an invalid ID token and invalid login state as login rejections", async () => {
    const { provider, login, logged } = await fixture();

    provider.faults.token = status(400);
    const refused = await (await login())();
    expect(refused.status).toBe(401);
    expect(await errorOf(refused)).toMatchObject({
      code: "OIDC_TOKEN_EXCHANGE_FAILED",
    });
    provider.faults.token = undefined;

    provider.signWithUnknownKey = true;
    const forged = await (await login())();
    expect(forged.status).toBe(401);
    expect(await errorOf(forged)).toMatchObject({
      code: "OIDC_ID_TOKEN_INVALID",
    });
    provider.signWithUnknownKey = false;

    const callback = await login();
    const mismatched = await callback("fixture-code", "c".repeat(43));
    expect(mismatched.status).toBe(401);
    expect(await errorOf(mismatched)).toMatchObject({
      code: "OIDC_STATE_INVALID",
    });
    expect((await callback()).status).toBe(303);
    // A completed login consumed its state, so the provider is not asked.
    const requests = provider.requests.length;
    const replayed = await callback();
    expect(replayed.status).toBe(401);
    expect(await errorOf(replayed)).toMatchObject({
      code: "OIDC_STATE_INVALID",
    });
    expect(provider.requests).toHaveLength(requests);
    // None of these is a provider failure.
    expect(logged().failures).toEqual([]);
  });

  it.each([
    ["a provider outage", unreachable, 503, unavailable],
    ["a provider configuration problem", status(404), 500, misconfigured],
  ] as const)(
    "explains %s in every display language",
    async (_name, fault, code, expected) => {
      const { provider, app } = await fixture();
      provider.faults.discovery = fault;
      const translations = new Set<string>();
      for (const locale of displayLocales) {
        const response = await app.request("/auth/oidc/start", {
          headers: { "Accept-Language": locale },
        });
        expect(response.status).toBe(code);
        const { message } = await errorOf(response);
        expect(message).toBe(localizedDiagnostic(expected.message, locale));
        if (locale !== "en") expect(message).not.toBe(expected.message);
        translations.add(String(message));
      }
      expect(translations.size).toBe(displayLocales.length);
      expect(displayLocales).toHaveLength(18);
    },
  );

  describe("in a browser window", () => {
    const navigation = {
      Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "document",
    };
    const open = async (f: Awaited<ReturnType<typeof fixture>>) => {
      const started = await f.app.request("/auth/oidc/start", {
        headers: navigation,
      });
      const authorization = new URL(started.headers.get("Location") ?? "");
      const state = authorization.searchParams.get("state") ?? "";
      f.provider.nonce = authorization.searchParams.get("nonce") ?? "";
      const own = `${oidcStateCookieName(state)}=${state}; ${OIDC_STATE_COOKIE}=${state}`;
      return {
        state,
        back: (query: string, cookie = own) =>
          f.app.request(`/auth/oidc/callback?state=${state}&${query}`, {
            headers: { ...navigation, Cookie: cookie },
          }),
      };
    };
    const cleared = (response: Response) =>
      response.headers.getSetCookie().map((cookie) => {
        expect(cookie).toContain("Max-Age=0");
        return cookie.split("=")[0];
      });

    it.each(["access_denied", "login_required", "<b>fixture</b>"])(
      "returns to the login page when the provider answers %s",
      async (error) => {
        const f = await fixture();
        const { state, back } = await open(f);
        const response = await back(
          `error=${encodeURIComponent(error)}&error_description=${providerMarker}`,
        );
        expect(response.status).toBe(303);
        expect(response.headers.get("Location")).toBe(
          "/login/?reason=incomplete",
        );
        expect(response.headers.get("Cache-Control")).toContain("no-store");
        expect(cleared(response)).toEqual([
          oidcStateCookieName(state),
          OIDC_STATE_COOKIE,
        ]);
        expect(await response.text()).toBe("");
        expect(f.logged().text).toContain("OIDC_LOGIN_REJECTED");
        expect(f.logged().text).not.toContain(providerMarker);
      },
    );

    it("keeps the cookies of another sign-in", async () => {
      const f = await fixture();
      const { back } = await open(f);
      const other = "d".repeat(43);
      const response = await back(
        "error=access_denied",
        `${oidcStateCookieName(other)}=${other}; ${OIDC_STATE_COOKIE}=${other}`,
      );
      expect(response.headers.get("Location")).toBe(
        "/login/?reason=incomplete",
      );
      expect(cleared(response)).toEqual([]);
    });

    it("explains an expired sign-in and still requires its own state", async () => {
      const f = await fixture();
      const { state, back } = await open(f);
      for (const cookie of [
        "",
        `${oidcStateCookieName(state)}=${"c".repeat(43)}`,
      ]) {
        const response = await back("code=fixture-code", cookie);
        expect(response.status).toBe(303);
        expect(response.headers.get("Location")).toBe("/login/?reason=timeout");
        expect(cleared(response)).toEqual([]);
      }
      expect(f.provider.requests).not.toContain("token");
      expect((await back("code=fixture-code")).headers.get("Location")).toBe(
        "/app/",
      );
      // The completed sign-in consumed its state.
      expect((await back("code=fixture-code")).headers.get("Location")).toBe(
        "/login/?reason=timeout",
      );
    });

    it.each([
      [unreachable, "unavailable"],
      [status(400), "incomplete"],
      [status(404), "incomplete"],
      [redirects, "contact"],
    ] as const)(
      "explains a failed token exchange (%#)",
      async (fault, reason) => {
        const f = await fixture();
        const { back } = await open(f);
        f.provider.faults.token = fault;
        const response = await back("code=fixture-code");
        expect(response.status).toBe(303);
        expect(response.headers.get("Location")).toBe(
          "/login/?reason=" + reason,
        );
        expect(cleared(response)).toHaveLength(2);
      },
    );

    it("keeps a safe return page when sign-in cannot start", async () => {
      const { app, provider } = await fixture();
      provider.faults.discovery = unreachable;
      for (const [target, kept] of [
        ["/app/history/", "%2Fapp%2Fhistory%2F"],
        ["https://other.example.test/", "%2Fapp%2F"],
      ] as const) {
        const response = await app.request(
          "/auth/oidc/start?return_to=" + encodeURIComponent(target),
          { headers: navigation },
        );
        expect(response.status).toBe(303);
        expect(response.headers.get("Location")).toBe(
          "/login/?reason=unavailable&return_to=" + kept,
        );
      }
    });

    it("keeps the JSON error for a request made by a script", async () => {
      const { app } = await fixture();
      const response = await app.request(
        "/auth/oidc/callback?error=access_denied",
        { headers: { ...navigation, "Sec-Fetch-Mode": "cors" } },
      );
      expect(response.status).toBe(401);
      expect(await errorOf(response)).toMatchObject({
        code: "OIDC_LOGIN_REJECTED",
      });
    });
  });
});
