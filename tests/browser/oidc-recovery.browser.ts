import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import {
  ApiKeyService,
  BrowserAuthenticationService,
  createOidcRecoveryInteraction,
  CSRF_COOKIE,
  OIDC_STATE_COOKIE,
  OidcClient,
  oidcStateCookieName,
  recoveryCookieName,
  SESSION_COOKIE,
  type OidcRecoveryBrowser,
} from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import type { Browser, Page } from "playwright";
import {
  afterAll,
  beforeAll,
  expect,
  it,
  onTestFailed,
  onTestFinished,
} from "vitest";
import {
  createAdminApp,
  type AdminDependencies,
} from "../../apps/admin-api/src/app.js";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import { ingressTlsFixture } from "../fixtures/server-ingress.js";
import { defined } from "../helpers/assert-defined.js";
import {
  browserSettings,
  launchTestBrowser,
} from "../helpers/browser-engine.js";

// Use Admin's HTTP adapter so the browser receives separate Set-Cookie headers
// and follows real HTTPS redirects, including in WebKit.
const requireAdmin = createRequire(
  new URL("../../apps/admin-api/package.json", import.meta.url),
);
const { getRequestListener } = requireAdmin("@hono/node-server") as {
  getRequestListener: (
    fetch: (request: Request) => Promise<Response>,
    options: { overrideGlobalObjects: false; errorHandler: () => Response },
  ) => (request: IncomingMessage, response: ServerResponse) => Promise<void>;
};
const web = createWebApp({ archive: new Uint8Array() } as ClientDistribution);
const recovery = "/login/recovery/";
const start = "/auth/oidc/start";
const callback = "/auth/oidc/callback";
const value = (n: number) => Buffer.alloc(32, n).toString("base64url");
const state = "recovery." + value(1);
const proofName = defined(recoveryCookieName(state));
const loginState = value(4);
const loginApproval = "/approve-login";
const loginAnswer = "?state=" + loginState + "&code=ordinary";
const loginNames = [OIDC_STATE_COOKIE, oidcStateCookieName(loginState)];
let browser: Browser;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser.close();
});

function review(provider: string, denied: boolean) {
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const authorization =
    provider + "/authorize?state=" + state + "&scope=openid%20email";
  const answer =
    "?state=" +
    state +
    (denied
      ? "&error=access_denied"
      : "&code=one%2Btwo&iss=" + encodeURIComponent(provider));
  let pairing = "";
  let backend!: OidcRecoveryBrowser;
  let draw = 1;
  const interact = createOidcRecoveryInteraction(
    (code, methods) => {
      pairing = code;
      backend = methods;
    },
    (size) => Buffer.alloc(size, ++draw),
  );
  // Keep diagnostics limited to decisions. Never record raw requests or replies.
  const pairs: string[] = [];
  const deliveries: string[] = [];
  const client: NonNullable<AdminDependencies["oidcRecovery"]> = {
    pair(form) {
      const reply = backend.pair(form);
      pairs.push(
        form !== "pairing=" + pairing
          ? "unexpected"
          : reply
            ? "paired"
            : "rejected",
      );
      return Promise.resolve(reply);
    },
    callback(search, header) {
      const accepted = backend.callback(search, header);
      deliveries.push(
        search !== answer || header !== proofName + "=" + value(3)
          ? "unexpected"
          : accepted
            ? "accepted"
            : "rejected",
      );
      return Promise.resolve(accepted);
    },
  };
  function begin() {
    const result = interact(authorization, controller.signal, {
      state,
      issuer: provider,
      remainingMs: () => 299_500,
    }).then(
      (reply) =>
        reply.state === state &&
        reply.stateCookie === state &&
        reply.code === "one+two"
          ? "accepted"
          : "unexpected",
      () => (controller.signal.aborted ? "cancelled" : "rejected"),
    );
    return {
      pairing,
      authorization,
      pairs,
      deliveries,
      result,
      cancel: () => controller.abort(),
    };
  }
  return { authorization, answer, client, begin };
}

async function listen() {
  const tls = ingressTlsFixture();
  onTestFinished(() => tls.cleanup());
  const server = createServer({ key: tls.key, cert: tls.certificate });
  onTestFinished(async () => {
    if (!server.listening) return;
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing loopback listener");
  const { port } = address;
  // Ports alone would share the renderer's host cookies with the provider.
  const origin = `https://127.0.0.1:${port}`;
  const provider = `https://localhost:${port}`;
  return { server, origin, provider, storageRoot: tls.root };
}

function adminFixture(
  { origin, provider, storageRoot }: Awaited<ReturnType<typeof listen>>,
  mode: "password" | "oidc",
  oidcRecovery: NonNullable<AdminDependencies["oidcRecovery"]>,
) {
  const database = new RendererDatabase(":memory:");
  onTestFinished(() => database.close());
  database.migrate();
  const loginAuthorization = provider + "/authorize?state=" + loginState;
  // Substitute only the ordinary provider exchange. Admin still creates and
  // retires its own state cookies and signs in through the in-memory database.
  const oidc = new OidcClient({
    issuer: provider,
    publicOrigin: origin,
    clientId: "fixture",
    clientSecret: value(5),
    fetchImpl: () => Promise.reject(new Error("Unexpected provider fetch")),
  });
  const login: string[] = [];
  oidc.begin = () => {
    login.push("start");
    return Promise.resolve({
      authorizationUrl: loginAuthorization,
      state: loginState,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
  };
  oidc.callback = ({ state, stateCookie, code }) => {
    login.push("callback");
    if (
      state !== loginState ||
      stateCookie !== loginState ||
      code !== "ordinary"
    )
      throw new Error("Unexpected sign-in proof");
    return Promise.resolve({
      identity: {
        provider: "oidc" as const,
        issuer: provider,
        subject: "fixture",
        payload: {},
      },
      returnTo: "/app/",
    });
  };
  const browserAuth = new BrowserAuthenticationService({
    mode,
    publicOrigin: origin,
    database,
    ...(mode === "oidc"
      ? { oidc }
      : { passwordPepper: Buffer.alloc(32), scryptLogN: 12 }),
  });
  if (mode === "oidc") {
    database.users.insertInvitation({
      id: "user_fixture",
      role: "user",
      displayName: "Fixture",
      createdBy: "fixture",
      timestamp: new Date().toISOString(),
    });
    browserAuth.createExternalIdentity({
      userId: "user_fixture",
      subject: "fixture",
    });
  }
  const admin = createAdminApp({
    database,
    browserAuth,
    oidcRecovery,
    publicOrigin: origin,
    allowedOrigins: new Set([origin]),
    deploymentMode: "standalone",
    apiKeys: new ApiKeyService(
      database,
      new Map([["test", Buffer.alloc(32)]]),
      "test",
    ),
    writeEnabled: true,
    storageRoot,
    rendererVersion: "test",
    maxOutputBytes: 1,
    maxQueueLength: 1,
    maxUserStorageBytes: 1,
    minFreeStorageBytes: 0,
    activeTicketKid: "test",
    verificationTicketKids: [],
  });
  return {
    admin,
    login,
    loginAuthorization,
    sessions: () =>
      database.browserAuth.activeSessionCount(new Date().toISOString()),
  };
}

async function fixture(
  scenario:
    "pairing replay" | "pending login" | "immediate" | "terminal" | "provider",
) {
  const host = await listen();
  const { server, origin, provider } = host;
  const local = new Set([origin, provider]);
  function allowed(url: URL | null): url is URL {
    return (
      url !== null &&
      local.has(url.origin) &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password
    );
  }
  const consent = scenario === "pairing replay" || scenario === "pending login";
  const flow = review(provider, scenario === "provider");
  const { admin, login, loginAuthorization, sessions } = adminFixture(
    host,
    scenario === "pairing replay" ? "password" : "oidc",
    flow.client,
  );
  const posts: boolean[] = [];
  const visits: boolean[] = [];
  const redirects: string[] = [];
  const ready = origin + "/fixture/ready";
  const fixtureHeaders = {
    "Content-Type": "text/html",
    "Cache-Control": "no-store",
  };
  function rendererDocument(title: "Ready" | "Landing") {
    // Match Web's browsing context policy without loading home or app scripts.
    return new Response(
      `<!doctype html><title>${title}</title><main><h1>${title}</h1></main>`,
      {
        headers: {
          ...fixtureHeaders,
          "Cross-Origin-Opener-Policy": "same-origin",
          "Origin-Agent-Cluster": "?1",
        },
      },
    );
  }
  // As in app-source-download.browser.ts, WebKit can collide with a second
  // provisional target when a cross-site return changes the opener policy.
  // Only the synthetic provider exits use a fresh tab. Same-tab returns
  // after consent remain untested on WebKit. Immediate redirects stay in-tab.
  const newProviderTab = browserSettings().engine === "webkit";
  function providerDocument(title: string, href: string, action: string) {
    const target = newProviderTab ? ' target="_blank" rel="noopener"' : "";
    return new Response(
      `<!doctype html><title>${title}</title><main><h1>${title}</h1><a href="${href}"${target}>${action}</a></main>`,
      { headers: { ...fixtureHeaders, "Referrer-Policy": "no-referrer" } },
    );
  }
  // Count arrivals before dispatch. Never attach request data to failures.
  const counts = {
    recoveryProvider: 0,
    approval: 0,
    ordinaryProvider: 0,
    ordinaryApproval: 0,
    replayProvider: 0,
    recoveryCallback: 0,
    ordinaryCallback: 0,
    homeLanding: 0,
    appLanding: 0,
    routeDenied: 0,
    unexpected: 0,
  };
  const navigations = {
    recovery: [] as string[],
    other: [] as string[],
    recoveryReturn: [] as string[],
    ordinaryReturn: [] as string[],
  };
  onTestFailed(() => {
    console.error("Recovery HTTPS request counts", JSON.stringify(counts));
    console.error(
      "Recovery main-frame navigations",
      JSON.stringify(navigations),
    );
  });
  function reject() {
    counts.unexpected++;
    return new Response(null, { status: 400 });
  }
  async function serve(request: Request, url: URL) {
    const { pathname } = url;
    const { headers, method } = request;
    if (pathname === "/favicon.ico" && method === "GET" && !url.search)
      return new Response(null, { status: 204 });
    if (url.origin === provider) {
      if (url.href === loginAuthorization) counts.ordinaryProvider++;
      else if (url.href === provider + loginApproval) counts.ordinaryApproval++;
      else if (url.href === flow.authorization) counts.recoveryProvider++;
      else if (url.href === provider + "/approve") counts.approval++;
      else if (url.href === provider + "/replay") counts.replayProvider++;
      else return reject();
      if (method !== "GET" || headers.has("cookie") || headers.has("referer"))
        return reject();
      if (url.href === loginAuthorization)
        return providerDocument("Sign in", loginApproval, "Sign in");
      const activated =
        !headers.has("sec-fetch-user") ||
        headers.get("sec-fetch-user") === "?1";
      if (
        pathname === loginApproval &&
        (scenario !== "pending login" ||
          counts.ordinaryProvider !== 1 ||
          counts.ordinaryApproval !== 1 ||
          !activated)
      )
        return reject();
      if (url.href === flow.authorization) {
        visits.push(activated);
        // Single-tab success and cancellation return immediately.
        if (consent)
          return providerDocument("Verify identity", "/approve", "Continue");
      }
      if (
        pathname === "/approve" &&
        (!consent || visits.length !== 1 || !activated || counts.approval !== 1)
      )
        return reject();
      // Both provider links approve locally before redirecting across sites.
      const answer = pathname === loginApproval ? loginAnswer : flow.answer;
      return new Response(null, {
        status: 302,
        headers: {
          Location: origin + callback + answer,
          "Cache-Control": "no-store",
        },
      });
    }
    if (
      method === "GET" &&
      (pathname === recovery ||
        /^\/assets\/[a-f0-9]{24}\/(?:styles\.css|favicon\.svg)$/.test(
          pathname,
        ) ||
        pathname.startsWith("/assets/fonts/"))
    )
      return web.fetch(request);
    if (url.href === ready && method === "GET")
      return rendererDocument("Ready");
    if (url.href === origin + "/" || url.href === origin + "/app/") {
      if (pathname === "/") counts.homeLanding++;
      else counts.appLanding++;
      if (method !== "GET") return reject();
      return rendererDocument("Landing");
    }
    if (pathname !== start && pathname !== callback) return reject();
    if (pathname === callback) {
      if (url.search === flow.answer) counts.recoveryCallback++;
      else if (url.search === loginAnswer && counts.ordinaryApproval === 1)
        counts.ordinaryCallback++;
      else return reject();
    }
    if (method === "POST")
      posts.push(
        url.href === origin + start &&
          headers.get("origin") === origin &&
          headers.get("referer") === origin + "/" &&
          headers.get("content-type")?.split(";")[0] ===
            "application/x-www-form-urlencoded" &&
          headers.get("accept")?.includes("text/html") === true,
      );
    const response = await admin.fetch(request);
    if (pathname === callback && url.search === flow.answer) {
      const clean =
        response.status === 303 &&
        response.headers.get("location") === "/" &&
        response.headers.get("referrer-policy") === "no-referrer" &&
        response.headers.get("cache-control")?.includes("no-store") === true &&
        (await response.clone().text()).length === 0;
      const cookies = response.headers.getSetCookie();
      const clearsProof =
        cookies.length === 1 &&
        cookies[0] ===
          proofName + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
      redirects.push(
        !clean
          ? "unexpected"
          : clearsProof
            ? "cleared"
            : cookies.length
              ? "unexpected cookie"
              : "unchanged",
      );
    }
    return response;
  }
  const handle = getRequestListener(
    async (request) => {
      const url = URL.parse(request.url);
      if (!allowed(url) || request.headers.get("host") !== url.host)
        return reject();
      const response = await serve(request, url);
      const location = response.headers.get("location");
      if (location !== null && !allowed(URL.parse(location, url)))
        return reject();
      return response;
    },
    {
      overrideGlobalObjects: false,
      errorHandler: reject,
    },
  );
  server.on("request", (request, response) => {
    void handle(request, response).catch(() => {
      counts.unexpected++;
      response.destroy();
    });
  });
  const context = await browser.newContext({
    hasTouch: browserSettings().hasTouch,
    locale: "en",
    ignoreHTTPSErrors: true,
    javaScriptEnabled: false,
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(5000);
  context.setDefaultNavigationTimeout(15_000);
  onTestFinished(async () => {
    await context.close();
    expect(counts.unexpected).toBe(0);
  });
  // Routes only see the first request in a redirect chain. The listener
  // checks every Location before sending it to the browser.
  await context.route(
    (url) => !allowed(url),
    (route) => {
      counts.routeDenied++;
      counts.unexpected++;
      return route.abort();
    },
  );
  context.on("request", (request) => {
    if (!allowed(URL.parse(request.url()))) counts.unexpected++;
  });
  const stages = new Map([
    [ready, "ready"],
    [origin + recovery, "form"],
    [origin + start, "confirmation"],
    [flow.authorization, "consent"],
    [loginAuthorization, "sign-in"],
    [origin + "/", "home"],
    [origin + "/app/", "app"],
  ]);
  function watchTab(tab: Page, name: keyof typeof navigations) {
    // A noopener page can already have its first document when reported.
    if (tab.url() && tab.url() !== "about:blank")
      navigations[name].push(stages.get(tab.url()) ?? "other");
    tab.on("framenavigated", (frame) => {
      if (frame === tab.mainFrame())
        navigations[name].push(stages.get(frame.url()) ?? "other");
    });
    return tab;
  }
  // Create both tabs before either leaves about:blank. Finish the initial
  // document load in each before starting either authentication flow.
  const page = watchTab(await context.newPage(), "recovery");
  const second = consent
    ? watchTab(await context.newPage(), "other")
    : undefined;
  if (second) {
    for (const tab of [page, second]) {
      await foreground(tab, "tab setup");
      await openDocument(tab, ready, "tab setup");
      await waitForDocument(tab, ready, "tab setup", "Ready");
    }
  }
  return {
    page,
    second,
    consent,
    newProviderTab,
    watchTab,
    counts,
    navigations,
    loginAuthorization,
    context,
    origin,
    provider,
    flow: flow.begin(),
    posts,
    visits,
    redirects,
    login,
    sessions,
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

// Playwright action errors can contain field values, hrefs and redirect URLs.
function privateAction<T>(step: string, action: Promise<T>): Promise<T> {
  return action.catch(() => {
    throw new Error("Browser recovery failed during " + step);
  });
}

// Activate the intended tab before routing input to its current document.
async function foreground(page: Page, tab: string) {
  await privateAction("activating " + tab, page.bringToFront());
  await privateAction("loading " + tab, page.waitForLoadState("load"));
}

async function openDocument(page: Page, url: string, stage: string) {
  const response = defined(
    await privateAction(stage, page.goto(url, { waitUntil: "load" })),
  );
  expect(
    (await privateAction(stage + " response", response.finished())) === null,
  ).toBe(true);
  return response;
}

async function submit(f: Fixture, page: Page) {
  await foreground(page, page === f.page ? "recovery form" : "pairing replay");
  const response = await openDocument(
    page,
    f.origin + recovery,
    "opening the form",
  );
  expect(response.status()).toBe(200);
  expect(await response.headerValue("cache-control")).toContain("no-store");
  expect(await response.headerValue("referrer-policy")).toBe("strict-origin");
  const policy = defined(await response.headerValue("content-security-policy"));
  expect(policy.split(/;\s*/u)).toEqual(
    expect.arrayContaining([
      "script-src 'none'",
      "connect-src 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ]),
  );
  expect(await page.locator("script").count()).toBe(0);
  expect(await page.locator("form").count()).toBe(1);
  const input = page.getByLabel("One-time pairing code");
  expect(await input.getAttribute("type")).toBe("password");
  expect(await input.getAttribute("autocomplete")).toBe("off");
  expect(await input.getAttribute("required")).not.toBeNull();
  expect(
    await input.evaluate((el: HTMLInputElement) => el.validity.valueMissing),
  ).toBe(true);
  expect((await input.inputValue()) === "").toBe(true);
  await privateAction("code entry", input.fill(f.flow.pairing));
  const [post] = await Promise.all([
    privateAction(
      "pairing response",
      page.waitForResponse(
        (r) => r.url() === f.origin + start && r.request().method() === "POST",
      ),
    ),
    privateAction(
      "form submission",
      page.getByRole("button", { name: "Continue to provider" }).click(),
    ),
  ]);
  expect(post.request().isNavigationRequest()).toBe(true);
  expect(f.posts.at(-1)).toBe(true);
  expect(await post.headerValue("referrer-policy")).toBe("no-referrer");
  expect(await post.headerValue("cache-control")).toContain("no-store");
  return post;
}

async function pair(f: Fixture) {
  const { page, context, origin, provider, flow } = f;
  const post = await submit(f, page);
  expect(post.status()).toBe(200);
  expect((await post.headerValue("location")) === null).toBe(true);
  expect(await post.headerValue("content-security-policy")).toMatch(
    /^default-src 'none'; style-src 'sha256-[A-Za-z0-9+/]{43}='; base-uri 'none'; form-action 'none'; frame-ancestors 'none'$/u,
  );
  await privateAction(
    "confirmation",
    page.waitForURL(origin + start, { waitUntil: "load" }),
  );
  expect(
    (await privateAction("confirmation response", post.finished())) === null,
  ).toBe(true);
  expect(
    await page.locator("script, form, input, iframe, meta[http-equiv]").count(),
  ).toBe(0);
  expect(
    await page.locator("main").evaluate((el) => getComputedStyle(el).display),
  ).toBe("grid");
  expect(await page.locator("#provider").isVisible()).toBe(true);
  expect((await page.locator("#provider").innerText()) === provider).toBe(true);
  expect(await page.locator("a").count()).toBe(1);
  expect(
    (await page.locator("a").getAttribute("href")) === flow.authorization,
  ).toBe(true);
  expect((await page.content()).includes(flow.pairing)).toBe(false);
  expect(await page.evaluate(() => document.cookie === "")).toBe(true);
  expect(f.posts).toEqual([true]);
  expect(flow.pairs).toEqual(["paired"]);
  expect(f.visits).toEqual([]);
  expect(flow.deliveries).toEqual([]);
  expect(f.sessions()).toBe(0);
  const proof = defined(
    (await context.cookies(origin)).find((c) => c.name === proofName),
  );
  expect(proof.value === value(3)).toBe(true);
  expect(proof.domain).toBe(new URL(origin).hostname);
  expect(proof.path).toBe("/");
  expect(proof.httpOnly && proof.secure).toBe(true);
  expect(proof.sameSite).toBe("Lax");
  expect(proof.expires).toBeGreaterThan(0);
  expect((await context.cookies(provider)).length).toBe(0);
}

// A server request alone cannot show which document the tab committed.
async function waitForDocument(
  page: Page,
  destination: string,
  stage: string,
  title = "Landing",
) {
  await privateAction(
    stage + " navigation",
    page.waitForURL((url) => url.href === destination, { waitUntil: "load" }),
  );
  const landed = await privateAction(
    stage + " document",
    page.evaluate(
      (expected) =>
        document.readyState === "complete" && document.title === expected,
      title,
    ),
  );
  expect(landed, stage + " landing document").toBe(true);
  const visible = await privateAction(
    stage + " heading",
    page.getByRole("heading", { name: title, exact: true }).isVisible(),
  );
  expect(visible, stage + " visible heading").toBe(true);
}

async function followLink(
  f: Fixture,
  page: Page,
  stage: string,
  name: string,
  destination: string,
  {
    title = "Landing",
    providerExit,
  }: {
    title?: string;
    providerExit?: "recoveryReturn" | "ordinaryReturn";
  },
) {
  await foreground(page, stage);
  const link = page.getByRole("link", { name, exact: true });
  await privateAction(
    stage + " link visibility",
    link.waitFor({ state: "visible" }),
  );
  await privateAction(stage + " link focus", link.focus());
  const focused = await privateAction(
    stage + " focus check",
    link.evaluate((node) => document.activeElement === node),
  );
  expect(focused, stage + " link focus").toBe(true);
  if (providerExit && f.newProviderTab) {
    const originals = f.context.pages();
    const source = page.url();
    // Listen on the context before clicking. A noopener tab need not report
    // an opener, and its first navigation can finish before click resolves.
    const opened = f.context
      .waitForEvent("page")
      .then((tab) => f.watchTab(tab, providerExit));
    const [landing] = await Promise.all([
      privateAction(stage + " new tab", opened),
      privateAction(stage + " click", link.click()),
    ]);
    expect(originals.includes(landing)).toBe(false);
    expect(landing.context() === f.context).toBe(true);
    await foreground(landing, stage + " landing");
    await waitForDocument(landing, destination, stage, title);
    expect(
      await privateAction(
        stage + " opener",
        landing.evaluate(() => window.opener === null),
      ),
    ).toBe(true);
    expect(originals.every((tab) => !tab.isClosed())).toBe(true);
    expect(page.url() === source).toBe(true);
    return landing;
  }
  await Promise.all([
    waitForDocument(page, destination, stage, title),
    privateAction(stage + " click", link.click()),
  ]);
  return page;
}

async function follow(f: Fixture) {
  const { page, origin, flow } = f;
  let landing = await followLink(
    f,
    page,
    "recovery confirmation",
    "Verify identity with provider",
    f.consent ? flow.authorization : origin + "/",
    { title: f.consent ? "Verify identity" : "Landing" },
  );
  if (f.consent) {
    expect(f.visits).toEqual([true]);
    expect(flow.deliveries).toEqual([]);
    expect(f.redirects).toEqual([]);
    expect(f.sessions()).toBe(0);
    landing = await followLink(
      f,
      page,
      "provider consent",
      "Continue",
      origin + "/",
      {
        providerExit: "recoveryReturn",
      },
    );
  }
  expect(f.visits).toEqual([true]);
  expect(f.counts.approval).toBe(f.consent ? 1 : 0);
  expect(f.redirects).toEqual(["cleared"]);
  expect(flow.deliveries.length).toBe(1);
  expect(
    (await landing.context().cookies()).some((c) => c.name === proofName),
  ).toBe(false);
  expect(f.sessions()).toBe(0);
  return landing;
}

it("pairs without scripts or enabled OIDC and spends the code before leaving the confirmation", async () => {
  const f = await fixture("pairing replay");
  const retry = defined(f.second);
  await pair(f);
  const replay = await submit(f, retry);
  expect(replay.status()).toBe(303);
  await waitForDocument(retry, f.origin + "/", "rejected pairing");
  expect(f.flow.pairs).toEqual(["paired", "rejected"]);
  expect(f.visits).toEqual([]);
  await follow(f);
  await privateAction("closing pairing replay", retry.close());
  expect(f.flow.deliveries).toEqual(["accepted"]);
  expect(await f.flow.result).toBe("accepted");
  expect(f.login).toEqual([]);
  expect((await f.context.cookies()).length).toBe(0);
});

it("accepts an immediate provider return in the original tab without signing in", async () => {
  const f = await fixture("immediate");
  await pair(f);
  const landing = await follow(f);
  expect(landing === f.page).toBe(true);
  expect(f.context.pages().length).toBe(1);
  expect(f.flow.deliveries).toEqual(["accepted"]);
  expect(await f.flow.result).toBe("accepted");
  expect(f.redirects).toEqual(["cleared"]);
  expect((await f.context.cookies()).length).toBe(0);
  expect(f.login).toEqual([]);
  expect(f.sessions()).toBe(0);
});

it.each(["terminal", "provider"] as const)(
  "clears the proof without signing in on %s cancellation",
  async (source) => {
    const f = await fixture(source);
    await pair(f);
    if (source === "terminal") f.flow.cancel();
    await follow(f);
    expect(f.flow.deliveries).toEqual(["rejected"]);
    expect(await f.flow.result).toBe(
      source === "terminal" ? "cancelled" : "rejected",
    );
    expect(f.login).toEqual([]);
    expect((await f.context.cookies()).length).toBe(0);
  },
);

it("isolates a pending ordinary sign-in and rejects callback replay even with a live session", async () => {
  const f = await fixture("pending login");
  const { context, origin, provider, flow } = f;
  const ordinary = defined(f.second);
  await foreground(ordinary, "ordinary sign-in");
  await openDocument(ordinary, origin + start, "sign-in start");
  await waitForDocument(
    ordinary,
    f.loginAuthorization,
    "ordinary provider",
    "Sign in",
  );
  const signIn = ordinary.getByRole("link", { name: "Sign in", exact: true });
  await privateAction(
    "ordinary provider ready",
    signIn.waitFor({ state: "visible" }),
  );
  expect(
    (await privateAction(
      "ordinary approval link",
      signIn.getAttribute("href"),
    )) === loginApproval,
  ).toBe(true);
  expect(f.login).toEqual(["start"]);
  expect(flow.pairs).toEqual([]);
  const unrelated = defined(recoveryCookieName("recovery." + value(6)));
  await context.addCookies([
    {
      name: unrelated,
      value: value(7),
      url: origin,
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await pair(f);
  const recoveryLanding = await follow(f);
  expect(flow.deliveries).toEqual(["accepted"]);
  expect(await flow.result).toBe("accepted");
  expect(f.login).toEqual(["start"]);
  const pending = await recoveryLanding.context().cookies(origin);
  expect(pending.length).toBe(3);
  for (const name of loginNames)
    expect(pending.some((c) => c.name === name && c.value === loginState)).toBe(
      true,
    );
  expect(
    pending.some((c) => c.name === unrelated && c.value === value(7)),
  ).toBe(true);

  expect(f.counts.ordinaryApproval).toBe(0);
  expect(f.counts.ordinaryCallback).toBe(0);
  const appLanding = await followLink(
    f,
    ordinary,
    "ordinary callback",
    "Sign in",
    origin + "/app/",
    {
      providerExit: "ordinaryReturn",
    },
  );
  expect(f.counts.ordinaryApproval).toBe(1);
  expect(f.counts.ordinaryCallback).toBe(1);
  expect(f.login).toEqual(["start", "callback"]);
  expect(f.sessions()).toBe(1);
  const signedIn = await appLanding.context().cookies(origin);
  expect(signedIn.length).toBe(3);
  for (const name of [unrelated, SESSION_COOKIE, CSRF_COOKIE])
    expect(signedIn.some((c) => c.name === name)).toBe(true);
  await foreground(recoveryLanding, "callback replay");
  // Replay returns to the same URL. Require a new main-frame navigation.
  const landingStages =
    recoveryLanding === f.page
      ? f.navigations.recovery
      : f.navigations.recoveryReturn;
  const homeNavigations = () =>
    landingStages.filter((stage) => stage === "home").length;
  const beforeReplay = homeNavigations();
  await openDocument(recoveryLanding, provider + "/replay", "callback replay");
  await waitForDocument(recoveryLanding, origin + "/", "callback replay");
  expect(homeNavigations()).toBe(beforeReplay + 1);
  expect(f.counts.replayProvider).toBe(1);
  expect(recoveryLanding.url() === origin + "/").toBe(true);
  expect(f.redirects).toEqual(["cleared", "unchanged"]);
  expect(flow.deliveries).toEqual(["accepted"]);
  expect(f.login).toEqual(["start", "callback"]);
  expect(f.sessions()).toBe(1);
  const after = await recoveryLanding.context().cookies(origin);
  expect(after.length).toBe(signedIn.length);
  expect(
    signedIn.every(({ name, value }) =>
      after.some((c) => c.name === name && c.value === value),
    ),
  ).toBe(true);
});
