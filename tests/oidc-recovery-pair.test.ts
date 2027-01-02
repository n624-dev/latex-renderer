import { createHash } from "node:crypto";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { displayLocales } from "@latex-renderer/shared/locale";
import { RendererDatabase } from "@latex-renderer/database";
import {
  BrowserAuthenticationService,
  OIDC_STATE_COOKIE,
  oidcStateCookieName,
  recoveryCookieName,
} from "@latex-renderer/auth";
import {
  createAdminApp,
  type AdminDependencies,
} from "../apps/admin-api/src/app.js";
import { defined } from "./helpers/assert-defined.js";

const origin = "https://renderer.example.test";
const other = "https://other.example.test";
const path = "/auth/oidc/start";
const media = "application/x-www-form-urlencoded";
const form = "pairing=" + "a".repeat(43);
const state = "recovery." + "b".repeat(43);
const authorizationUrl = "https://id.example.test/authorize?state=" + state;
const setCookie =
  defined(recoveryCookieName(state)) +
  "=" +
  "c".repeat(43) +
  "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=299";
const start = { authorizationUrl, setCookie };
const navigation = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Sec-Fetch-Site": "same-origin",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Dest": "document",
};
const address = "X-Latex-Renderer-Client-IP";
type Recovery = NonNullable<AdminDependencies["oidcRecovery"]>;

afterEach(() => vi.restoreAllMocks());

function fixture(
  deploymentMode: AdminDependencies["deploymentMode"] = "standalone",
) {
  const logs: string[] = [];
  for (const method of ["log", "warn", "error", "info", "debug"] as const)
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logs.push(JSON.stringify(args));
    });
  let now = 1_800_000_000_000;
  const database = new RendererDatabase(":memory:");
  database.migrate();
  onTestFinished(() => database.close());
  const browserAuth = new BrowserAuthenticationService({
    mode: "password",
    publicOrigin: origin,
    database,
    passwordPepper: new Uint8Array(32),
    scryptLogN: 12,
    now: () => new Date(now),
  });
  const pair = vi.fn<Recovery["pair"]>().mockResolvedValue(start);
  const callback = vi.fn<Recovery["callback"]>();
  const login = vi.spyOn(browserAuth, "beginOidc");
  const effects = [
    callback,
    login,
    vi.spyOn(browserAuth, "finishOidc"),
    vi.spyOn(browserAuth, "establishSession"),
    vi.spyOn(browserAuth, "authenticateSession"),
    vi.spyOn(browserAuth, "accessRequest"),
    vi.spyOn(browserAuth, "logout"),
  ];
  const app = createAdminApp({
    database,
    browserAuth,
    oidcRecovery: { pair, callback },
    deploymentMode,
    writeEnabled: false,
    publicOrigin: origin,
    allowedOrigins: new Set([origin, other]),
  } as unknown as AdminDependencies);

  function post(
    body: BodyInit | null = form,
    headers: Record<string, string> = {},
    query = "",
    signal?: AbortSignal,
  ) {
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      body,
      duplex: "half",
      ...(signal ? { signal } : {}),
      headers: {
        Origin: origin,
        "Content-Type": media,
        Cookie: "session=private; " + OIDC_STATE_COOKIE + "=private",
        Authorization: "Bearer private",
        [address]: "192.0.2.10",
        "CF-Connecting-IP": "192.0.2.11",
        ...headers,
      },
    };
    return app.request(origin + path + query, init);
  }
  function isolated() {
    expect(effects.every((spy) => spy.mock.calls.length === 0)).toBe(true);
    expect(logs.length).toBe(0);
  }
  return {
    app,
    database,
    post,
    pair,
    login,
    browserAuth,
    isolated,
    logs,
    advance() {
      now += 900_000;
    },
  };
}

async function check(response: Response, success = false) {
  expect(response.status).toBe(303);
  expect(response.headers.get("Content-Security-Policy")).toBe(
    "default-src 'none'",
  );
  expect(
    response.headers.get("Location") === (success ? authorizationUrl : "/"),
  ).toBe(true);
  const cookies = response.headers.getSetCookie();
  expect(cookies.length).toBe(success ? 1 : 0);
  if (success) expect(cookies[0] === setCookie).toBe(true);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(response.headers.get("CDN-Cache-Control")).toBe("no-store");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect((await response.text()).length).toBe(0);
}

it("escapes the server name without replacing the recovery provider", async () => {
  const f = fixture();
  f.database.settings.upsert(
    "server_branding",
    { name: "School </title><script>" },
    "admin",
    new Date().toISOString(),
  );
  const html = await (await f.post(form, navigation)).text();
  expect(html).toContain("<bdi>School &lt;/title&gt;&lt;script&gt;</bdi>");
  expect(html).toContain("<bdi>https://id.example.test</bdi>");
  expect(html).not.toContain("<script>");
});
it("ends a native pairing POST with one escaped link and a hash-bound stylesheet", async () => {
  const f = fixture();
  // Entity-like query names must survive HTML parsing, including the ampersand.
  const url =
    authorizationUrl + "&quot;=keep&scope=openid%20email&client_id=a%22b";
  f.pair.mockResolvedValueOnce({ ...start, authorizationUrl: url });
  const response = await f.post(form, {
    ...navigation,
    Cookie: "session=private; latex_renderer_locale=ja",
    "Accept-Language": "fr",
  });
  expect(response.status).toBe(200);
  const { headers } = response;
  expect(headers.get("Content-Type")).toMatch(/^text\/html;\s*charset=utf-8$/i);
  expect(headers.get("Cache-Control")).toBe("private, no-store");
  expect(headers.get("Cloudflare-CDN-Cache-Control")).toBe("no-store");
  expect(headers.get("CDN-Cache-Control")).toBe("no-store");
  expect(headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(headers.get("X-Frame-Options")).toBe("DENY");
  expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(headers.get("X-Robots-Tag")).toContain("noindex");
  expect(headers.get("Vary")).toContain("Origin");
  expect(headers.get("Vary")).toContain("Accept");
  for (const name of ["Location", "Refresh", "Link", "ETag"])
    expect(headers.has(name)).toBe(false);
  expect(headers.getSetCookie()).toEqual([setCookie]);
  const html = await response.text();
  expect(html).toContain('<html lang="ja">');
  expect(html).toContain("<bdi>https://id.example.test</bdi>");
  expect(html.match(/<a\b/g)).toHaveLength(1);
  expect(html).toContain('href="' + url.replaceAll("&", "&amp;") + '"');
  expect(html).toContain('referrerpolicy="no-referrer"');
  expect(html).toContain('rel="noreferrer noopener"');
  expect(html).not.toMatch(
    /<(?:script|form|input|link|img|iframe|details|base)\b|http-equiv|\bsrc=|\bon\w+=|url\(/i,
  );
  for (const secret of [
    form.slice(8),
    "private",
    "c".repeat(43),
    OIDC_STATE_COOKIE,
  ])
    expect(html.includes(secret)).toBe(false);
  const css = defined(html.match(/<style>([\s\S]+?)<\/style>/)?.[1]);
  const digest = createHash("sha256").update(css).digest("base64");
  expect(headers.get("Content-Security-Policy")).toBe(
    "default-src 'none'; style-src 'sha256-" +
      digest +
      "'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  expect(f.pair).toHaveBeenCalledTimes(1);
  f.isolated();
});

it("uses explicit acceptable HTML and respects supplied navigation metadata", async () => {
  const f = fixture();
  for (const headers of [
    { Accept: "text/html" },
    { ...navigation, Accept: "application/xml, TEXT/HTML; q=0.5" },
  ]) {
    const response = await f.post(form, headers);
    expect(response.status).toBe(200);
    expect(response.headers.has("Location")).toBe(false);
  }
  for (const headers of [
    {},
    { Accept: "*/*" },
    { ...navigation, Accept: "text/*" },
    { ...navigation, Accept: "application/json" },
    { ...navigation, Accept: "text/html;q=0, */*;q=1" },
    { ...navigation, Accept: "text/html;q=invalid" },
    { ...navigation, Accept: "text/html-extra" },
    { ...navigation, "Sec-Fetch-Mode": "cors" },
    { ...navigation, "Sec-Fetch-Dest": "empty" },
    { ...navigation, "Sec-Fetch-Dest": "iframe" },
  ])
    await check(await f.post(form, headers), true);
  const opaque = authorizationUrl + "&opaque=%FF";
  f.pair.mockResolvedValueOnce({ ...start, authorizationUrl: opaque });
  const redirect = await f.post();
  expect(redirect.status).toBe(303);
  expect(redirect.headers.get("Location")).toBe(opaque);
  f.isolated();
});

it("localizes the confirmation without creating a session or locale cookie", async () => {
  const f = fixture();
  for (const locale of displayLocales) {
    const response = await f.post(form, {
      ...navigation,
      "Accept-Language": "unsupported, " + locale + ";q=0.9",
    });
    expect(response.headers.getSetCookie()).toEqual([setCookie]);
    const html = await response.text();
    expect(html).toContain('<html lang="' + locale + '">');
    const title = defined(html.match(/<h1>([^<]+)<\/h1>/)?.[1]);
    const action = defined(
      html.match(/<a class="btn primary"[^>]*>([^<]+)<\/a>/)?.[1],
    );
    expect(title + action).not.toMatch(/[·・]/);
    if (locale === "en") {
      expect(title).toBe("Browser paired");
      expect(action).toBe("Verify identity with provider");
    } else {
      expect(title).not.toBe("Browser paired");
      expect(action).not.toBe("Verify identity with provider");
    }
  }
  f.isolated();
});

it("keeps failed HTML pairing indistinguishable and never renders a rejected reply", async () => {
  const f = fixture();
  await check(await f.post(form, { ...navigation, Origin: other }));
  await check(
    await f.post(form, { ...navigation, "Sec-Fetch-Site": "same-site" }),
  );
  await check(await f.post(form, navigation, "?return_to=/"));
  await check(await f.post(form + "&extra=1", navigation));
  expect(f.pair).not.toHaveBeenCalled();
  for (const reply of [
    undefined,
    { ...start, authorizationUrl: "javascript:alert(1)" },
    { ...start, authorizationUrl: authorizationUrl + '&x=" onclick="bad' },
    { ...start, authorizationUrl: authorizationUrl + "&state=" + state },
    { ...start, authorizationUrl: authorizationUrl + "&x=" + "%61".repeat(43) },
    { ...start, setCookie: setCookie.replace("c".repeat(43), form.slice(8)) },
    { ...start, setCookie: "session=private" },
  ]) {
    f.pair.mockResolvedValueOnce(reply);
    await check(await f.post(form, navigation));
  }
  f.pair.mockRejectedValueOnce(new Error(form + authorizationUrl));
  await check(await f.post(form, navigation));
  f.isolated();
});

it("pairs with only a bounded form and cancellation signal, even without current OIDC login", async () => {
  const f = fixture();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Buffer.from(form.slice(0, 10)));
      controller.enqueue(Buffer.from(form.slice(10)));
      controller.close();
    },
  });
  await check(
    await f.post(body, {
      "Content-Type": media + "; charset=UTF-8",
      "Sec-Fetch-Site": "same-origin",
      "Content-Length": String(form.length),
    }),
    true,
  );
  const args = defined(f.pair.mock.calls[0]);
  expect(
    args.length === 2 && args[0] === form && args[1] instanceof AbortSignal,
  ).toBe(true);
  await check(
    await f.post("%70" + form.slice(1), { "Transfer-Encoding": "chunked" }),
    true,
  );
  f.pair.mockResolvedValueOnce(undefined);
  await check(await f.post());
  expect(f.pair.mock.calls.length).toBe(3);
  f.isolated();
});

it("rejects absent, allowlisted but different, and cross-site origins and any query before IPC", async () => {
  const f = fixture();
  await check(
    await f.app.request(path, {
      method: "POST",
      body: form,
      headers: { "Content-Type": media },
    }),
  );
  await check(await f.post(form, { Origin: other }));
  await check(await f.post(form, { "Sec-Fetch-Site": "same-site" }));
  for (const query of ["?", "?return_to=/app/", "?" + form])
    await check(await f.post(form, {}, query));
  f.isolated();
  for (const value of ["null", "https://foreign.example.test"]) {
    const rejected = await f.post(form, { Origin: value });
    expect(rejected.status).toBe(403);
    expect(rejected.headers.has("Set-Cookie")).toBe(false);
  }
  expect(
    f.logs.some((line) => line.includes(form) || line.includes("private")),
  ).toBe(false);
  expect(f.pair.mock.calls.length).toBe(0);
});

it("refuses ambiguous forms, media types and encodings before calling the client", async () => {
  const f = fixture();
  for (const body of [
    null,
    "",
    "pairing=",
    form.slice(0, -1),
    form + "a",
    "?" + form,
    "\uFEFF" + form,
    form + "&",
    form + "&extra=1",
    form + "&%70" + form.slice(1),
    form.slice(0, -1) + "%",
    form.slice(0, -1) + "%FF",
  ])
    await check(await f.post(body));
  for (const type of [
    "text/plain",
    "application/json",
    media + "; charset=utf-16",
    media + "; x=1",
    media + ", " + media,
  ])
    await check(await f.post(form, { "Content-Type": type }));
  await check(await f.post(form, { "Content-Encoding": "gzip" }));
  expect(f.pair.mock.calls.length).toBe(0);
  await check(await f.post(), true);
  f.isolated();
});

it("rejects invalid declared sizes and cancels overflowing chunks at the pairing limit", async () => {
  const f = fixture();
  for (const length of ["0", "051", "51, 51", "52", "257"])
    await check(await f.post(form, { "Content-Length": length }));
  await check(
    await f.post(form, {
      "Content-Length": String(form.length),
      "Transfer-Encoding": "chunked",
    }),
  );
  let reads = 0;
  const unopened = () =>
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          reads++;
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
  await check(await f.post(unopened(), { Origin: other }));
  await check(await f.post(unopened(), { "Content-Length": "257" }));
  expect(reads).toBe(0);
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(256));
      controller.enqueue(new Uint8Array(1));
    },
    cancel() {
      cancelled = true;
    },
  });
  await check(await f.post(stream));
  expect(cancelled).toBe(true);
  const failed = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.error(new Error(form));
    },
  });
  await check(await f.post(failed));
  expect(f.pair.mock.calls.length).toBe(0);
  f.isolated();
});

it("keeps invalid replies, cancellation and transport errors out of cookies, redirects and logs", async () => {
  const f = fixture();
  for (const reply of [
    { ...start, authorizationUrl: "invalid" },
    { ...start, authorizationUrl: authorizationUrl.replace("https:", "http:") },
    { ...start, authorizationUrl: authorizationUrl + "&state=" + state },
    { ...start, authorizationUrl: authorizationUrl + "#private" },
    { ...start, authorizationUrl: authorizationUrl + "&x=%" },
    {
      ...start,
      authorizationUrl: authorizationUrl + "&x=" + "x".repeat(16384),
    },
    {
      ...start,
      setCookie: setCookie.replace(state, "recovery." + "d".repeat(43)),
    },
    { ...start, setCookie: OIDC_STATE_COOKIE + "=private" },
    { ...start, setCookie: setCookie.replace("Secure; ", "") },
    { ...start, setCookie: setCookie.replace("299", "301") },
    { ...start, setCookie: setCookie + "\r\nSet-Cookie: session=private" },
  ]) {
    f.pair.mockResolvedValueOnce(reply);
    await check(await f.post());
  }
  f.pair.mockRejectedValueOnce(new Error(form + setCookie + authorizationUrl));
  await check(await f.post());
  const controller = new AbortController();
  f.pair.mockImplementationOnce(() => {
    controller.abort();
    return Promise.resolve(start);
  });
  await check(await f.post(form, {}, "", controller.signal));
  expect(controller.signal.aborted).toBe(true);
  f.isolated();
});

it.each(["cloudflare", "standalone"] as const)(
  "uses a separate address window for pairing in %s",
  async (deploymentMode) => {
    const f = fixture(deploymentMode);
    f.pair.mockResolvedValue(undefined);
    for (let index = 0; index < 20; index++) await check(await f.post());
    const trusted =
      deploymentMode === "cloudflare" ? "CF-Connecting-IP" : address;
    const ignored =
      deploymentMode === "cloudflare" ? address : "CF-Connecting-IP";
    f.pair.mockResolvedValue(start);
    await check(await f.post(form, { [ignored]: "192.0.2.22" }));
    expect(f.pair.mock.calls.length).toBe(20);
    expect(f.browserAuth.idleBlockedUntil()).toBe(1_800_000_900_000);
    await check(await f.post(form, { [trusted]: "192.0.2.22" }), true);
    f.isolated();

    const normal = "d".repeat(43);
    f.login.mockResolvedValue({
      authorizationUrl: "https://id.example.test/authorize?state=" + normal,
      state: normal,
      expiresAt: new Date(1_800_000_300_000).toISOString(),
    });
    const get = await f.app.request(
      path + "?return_to=/app/&prompt=select_account",
      {
        headers: {
          ...navigation,
          [address]: "192.0.2.10",
          "CF-Connecting-IP": "192.0.2.11",
        },
      },
    );
    expect(get.status).toBe(302);
    expect(get.headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'",
    );
    expect(get.headers.get("Location")).toContain("prompt=select_account");
    expect(
      get.headers.getSetCookie().map((cookie) => cookie.split("=")[0]),
    ).toEqual([oidcStateCookieName(normal), OIDC_STATE_COOKIE]);
    expect(f.pair.mock.calls.length).toBe(21);
    f.advance();
    expect(f.browserAuth.idleBlockedUntil()).toBe(0);
    await check(await f.post(), true);
  },
);
