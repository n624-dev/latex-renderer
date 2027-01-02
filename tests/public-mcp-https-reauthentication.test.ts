import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { displayLocales } from "@latex-renderer/shared/locale";
import {
  rendererRelayIdentityMessage,
  rendererRelayPublicIdentityPath,
  rendererRelayVersion,
  rendererRelayRevokePath,
  type RendererMcpScope,
} from "../packages/contracts/src/index.js";
import { chosenScopes } from "../apps/remote-mcp/src/permission-choices.js";
import { GatewayAgentPairing } from "../apps/public-mcp-gateway/src/agent-pairing.js";
import { createBrowserConsent } from "../apps/public-mcp-gateway/src/browser-consent.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import { browserMessages } from "../apps/public-mcp-gateway/src/browser-messages.js";
import {
  HttpsResponseError,
  HttpsUnavailableError,
  type HttpsJsonClient,
} from "../apps/public-mcp-gateway/src/https-json.js";
import { GatewayOAuthTokens } from "../apps/public-mcp-gateway/src/oauth-tokens.js";
import { RelayReferences } from "../apps/public-mcp-gateway/src/relay-references.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import { createHttpsDispatch } from "../apps/public-mcp-gateway/src/https-dispatch.js";
import {
  RendererDispatch,
  type DispatchTransport,
} from "../apps/public-mcp-gateway/src/renderer-dispatch.js";
import { connectionCode, publicGatewaySession } from "./helpers/public-mcp.js";

const gateway = "https://gateway.example.com";
const renderer = "https://renderer.example.com";
const resource = `${renderer}/mcp`;
const callback = `${gateway}/oauth/renderer/callback`;
const manage = `${gateway}/oauth/connection`;
const key = Buffer.alloc(32, 3);
const scopes = ["mcp:read", "mcp:render"] as const;
const startTime = 1_000_000;

function fixture(renew = true, lifetimeMs = 120_000, mode?: "existing") {
  const original: readonly RendererMcpScope[] =
    mode === "existing" ? [...scopes, "mcp:fonts:prepare"] : scopes;
  let now = startTime;
  const clock = () => now;
  const store = new SqliteConnectionStore(":memory:");
  const keys = new HttpsCredentialKeys("test", new Map([["test", key]]));
  const references = new RelayReferences(key);
  const tokens = new GatewayOAuthTokens(
    gateway,
    store.oauth,
    key,
    300_000,
    clock,
  );
  const initialKeys = generateKeyPairSync("ed25519");
  const localKeys = {
    key: initialKeys,
    account: "local-user",
    scope: original.join(" "),
    permissionChoices: false,
    prepareFonts: false,
    legacy: false,
    identityConfigured: true,
    mcpAccount: null as string | null,
    displayName: undefined as string | undefined,
  };
  const instance = {
    id: `instance_${"a".repeat(32)}`,
    publicKey: initialKeys.publicKey.export({ format: "jwk" }).x ?? "",
  };
  store.putVerifiedInstance(instance);
  const transport = store.addTransport(instance.id, {
    kind: "https",
    mcpUrl: resource,
  });
  const profile = store.profileFor(instance.id, "local-user");
  const pending = store.createAuthorization(
    {
      profileId: profile.id,
      transportId: transport.id,
      localGrantId: "original-grant",
      scopes: original,
      expiresAt: now + 600_000,
    },
    now,
    (id) =>
      keys.seal(id, {
        clientId: "original-client",
        accessToken: "original-access",
        refreshToken: "original-refresh",
        scopes: [...original],
        expiresAt: renew ? now : now + 600_000,
      }),
  );
  const {
    pair,
    token,
    auth: authorization,
  } = publicGatewaySession(
    tokens,
    pending,
    "test-client",
    mode === "existing" ? original : undefined,
  );
  if (renew) store.requireReauthentication(authorization.id, 1);
  const registration = "renderer-new-client";
  let codeChallenge: string | null = null;
  function rendererResponse({
    url,
    body,
    bearer,
  }: Parameters<HttpsJsonClient>[0]): unknown {
    expect(url.origin).toBe(renderer);
    switch (url.pathname) {
      case "/.well-known/oauth-protected-resource/mcp":
        return { resource, authorization_servers: [renderer] };
      case "/.well-known/oauth-authorization-server":
        return {
          issuer: renderer,
          ...(localKeys.prepareFonts && {
            scopes_supported: ["mcp:fonts:prepare"],
          }),
          ...(localKeys.permissionChoices && {
            renderer_permission_choices: true,
          }),
          authorization_endpoint: `${renderer}/oauth/authorize`,
          registration_endpoint: `${renderer}/oauth/register`,
          token_endpoint: `${renderer}/oauth/token`,
          code_challenge_methods_supported: ["S256"],
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          token_endpoint_auth_methods_supported: ["none"],
          authorization_response_iss_parameter_supported: true,
        };
      case "/oauth/register":
        expect(JSON.parse(body?.text ?? "{}")).toMatchObject({
          redirect_uris: [callback],
        });
        return {
          client_id: registration,
          token_endpoint_auth_method: "none",
          redirect_uris: [callback],
        };
      case rendererRelayRevokePath:
        return { revoked: true };
      case "/oauth/token": {
        const form = new URLSearchParams(body?.text);
        expect(Object.fromEntries(form)).toMatchObject({
          grant_type: "authorization_code",
          client_id: registration,
          code: "renderer-code",
          resource,
          redirect_uri: callback,
        });
        expect(
          createHash("sha256")
            .update(form.get("code_verifier") ?? "")
            .digest("base64url"),
        ).toBe(codeChallenge);
        return {
          token_type: "bearer",
          access_token: "new-access",
          refresh_token: "new-refresh",
          scope: localKeys.scope,
          expires_in: 600,
        };
      }
      case rendererRelayPublicIdentityPath: {
        if (!localKeys.identityConfigured) throw new HttpsResponseError(404);
        if (localKeys.legacy) return { version: 0 };
        expect(bearer).toBe("new-access");
        const { nonce } = JSON.parse(body?.text ?? "{}") as { nonce: string };
        const identity = {
          instance: {
            ...instance,
            publicKey:
              localKeys.key.publicKey.export({ format: "jwk" }).x ?? "",
          },
          version: rendererRelayVersion,
          grant: "new-grant",
          profile: localKeys.account,
        } as const;
        const message = rendererRelayIdentityMessage(renderer, nonce, identity);
        return {
          ...identity,
          signature: sign(
            null,
            Buffer.from(message),
            localKeys.key.privateKey,
          ).toString("base64url"),
        };
      }
      case "/mcp": {
        expect(bearer).toBe("new-access");
        const rpc = JSON.parse(body?.text ?? "{}") as { id: string };
        expect(rpc).toMatchObject({
          jsonrpc: "2.0",
          method: "tools/call",
          params: { name: "get_profile", arguments: {} },
        });
        return {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            structuredContent: {
              id: localKeys.mcpAccount ?? localKeys.account,
              ...(localKeys.displayName
                ? { displayName: localKeys.displayName }
                : {}),
            },
          },
        };
      }
      default:
        throw new Error("Unexpected upstream request");
    }
  }
  const request = vi.fn<HttpsJsonClient>((input) =>
    Promise.resolve(rendererResponse(input)),
  );
  function holdExchange() {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<AbortSignal>((resolve) => {
      request.mockImplementationOnce(async (input) => {
        resolve(input.signal);
        await wait;
        input.signal.throwIfAborted();
        return rendererResponse(input);
      });
    });
    return { started, release };
  }
  const pairing = new GatewayAgentPairing(
    store.agentPairing,
    key,
    {
      perTransport: 2,
      perInstance: 2,
      total: 5,
    },
    clock,
    lifetimeMs,
  );
  const https = createHttpsDispatch({
    store,
    keys,
    request,
    clock,
    ordinaryBytes: 4096,
    timeoutMs: 1000,
    maxResponseBytes: 8192,
  });
  const revokeHttps = vi.fn(https.revoke);
  const verifyAgentGrant = vi
    .fn<() => Promise<boolean>>()
    .mockResolvedValue(true);
  const browser = createBrowserConsent({
    tokens,
    store,
    keys,
    references,
    request,
    capacity: 5,
    capacityPerPeer: 2,
    timeoutMs: 1000,
    maxMetadataBytes: 8192,
    pairing,
    revokeHttps,
    verifyAgentGrant,
    agentOnline: () => false,
    deliverAgentRevocations: () => Promise.resolve(),
  });
  const manageCookie = `relay_manage_${authorization.id}=${references.seal(authorization, "manage-connection", authorization.id)}`;
  const post = (
    action: string,
    cookie = manageCookie,
    flow = "",
    origin = gateway,
  ) =>
    browser.handle(
      new Request(manage, {
        method: "POST",
        headers: { Cookie: cookie, Origin: origin },
        body: new URLSearchParams({
          id: authorization.id,
          action,
          flow,
          renderer: resource,
        }),
      }),
    );
  async function start() {
    const response = await post("reauthenticate");
    expect(response?.status).toBe(303);
    expect(response?.headers.get("Set-Cookie")).toContain("Max-Age=120");
    return callbackFor(response, response, original.join(" "));
  }
  function callbackFor(
    response: Response | undefined,
    session = response,
    expectedScope = scopes.join(" "),
  ) {
    const location = new URL(response?.headers.get("Location") ?? "");
    expect(location.origin + location.pathname).toBe(
      `${renderer}/oauth/authorize`,
    );
    expect(Object.fromEntries(location.searchParams)).toMatchObject({
      scope: expectedScope,
      resource,
      code_challenge_method: "S256",
    });
    codeChallenge = location.searchParams.get("code_challenge");
    const url = new URL(callback);
    url.search = new URLSearchParams({
      code: "renderer-code",
      state: location.searchParams.get("state") ?? "",
      iss: renderer,
    }).toString();
    const flowCookie = session?.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const flow = /^relay_consent_(.+)=/.exec(flowCookie)?.[1] ?? "";
    const cookie = `${flowCookie}; ${manageCookie}`;
    return { url, cookie, flowCookie, flow };
  }
  return {
    pair,
    verifyAgentGrant,
    pairing,
    instance,
    references,
    revokeHttps,
    callbackFor,
    holdExchange,
    authorization,
    browser,
    clock,
    keys,
    localKeys,
    manageCookie,
    post,
    profile,
    request,
    start,
    store,
    token,
    tokens,
    advance: (ms: number) => {
      now += ms;
    },
    readCallback: (url: URL, cookie: string) =>
      browser.handle(new Request(url, { headers: { Cookie: cookie } })),
    [Symbol.dispose]: () => store.close(),
  };
}

async function overlappingReviews(
  f: ReturnType<typeof fixture>,
  { url, cookie, flowCookie, flow }: ReturnType<typeof f.callbackFor>,
  action: "approve" | "confirm-reauthentication" | "switch-confirm",
) {
  const managed = action !== "approve";
  const proof = managed ? cookie : flowCookie;
  const controller = new AbortController();
  const exchange = f.holdExchange();
  using timeout = vi.spyOn(AbortSignal, "timeout");
  const first = f.browser.handle(
    new Request(url, { headers: { Cookie: proof }, signal: controller.signal }),
  );
  const signal = await exchange.started;
  expect(f.request.mock.calls.at(-1)?.[0].url.pathname).toBe("/oauth/token");
  controller.abort();
  const received = vi.fn();
  const second = f.readCallback(url, proof).then((response) => {
    received();
    return response;
  });
  try {
    const invalid = [
      new Request(url),
      new Request(url, {
        headers: { Cookie: proof.replace(flowCookie, flowCookie + "x") },
      }),
    ];
    if (managed)
      for (const partial of [flowCookie, f.manageCookie, cookie + "x"])
        invalid.push(new Request(url, { headers: { Cookie: partial } }));
    for (const [key, value] of [
      ["state", "different"],
      ["code", "different"],
      ["iss", "https://other.example.com"],
      ["error", "access_denied"],
      ["extra", "1"],
    ] as const) {
      const other = new URL(url);
      if (key === "error") other.searchParams.delete("code");
      other.searchParams.set(key, value);
      invalid.push(new Request(other, { headers: { Cookie: proof } }));
    }
    for (const request of invalid) {
      const refused = await f.browser.handle(request);
      expect(refused?.status).toBe(400);
      expect(await refused?.text()).toContain(
        browserMessages.en.requestExpired,
      );
    }
    expect(received).not.toHaveBeenCalled();
    expect(signal.aborted).toBe(false);
  } finally {
    exchange.release();
  }
  const [original, duplicate] = await Promise.all([first, second]);
  expect(timeout).toHaveBeenCalledExactlyOnceWith(1000);
  expect(original?.status).toBe(200);
  expect(duplicate?.status).toBe(200);
  expect(duplicate).not.toBe(original);
  const html = await original?.text();
  expect(await duplicate?.text()).toBe(html);
  expect(html).toContain(`name="flow" value="${flow}"`);
  expect(html).toContain(`value="${action}"`);
  expect((await f.readCallback(url, proof))?.status).toBe(400);
  for (const path of [
    "/oauth/token",
    rendererRelayPublicIdentityPath,
    "/mcp",
  ]) {
    const calls = f.request.mock.calls.filter(
      ([input]) => input.url.pathname === path,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0].signal).toBe(signal);
  }
  return html;
}

async function openConsent(
  f: ReturnType<typeof fixture>,
  locale = "en",
  requested: readonly RendererMcpScope[] = scopes,
) {
  const url = `${gateway}/oauth/authorize`;
  const consent = await f.browser.showConsent(
    new Request(url, { headers: { "Accept-Language": locale } }),
    {
      clientId: "https://client.example.com/client.json",
      redirectUri: "https://client.example.com/callback",
      resource: `${gateway}/mcp`,
      codeChallenge: createHash("sha256")
        .update("a".repeat(43))
        .digest("base64url"),
      state: null,
      scopes: requested,
    },
    { clientIdHost: "client.example.com", declaredName: null },
  );
  const cookie = consent.headers.get("Set-Cookie")?.split(";")[0] ?? "";
  const flow = /^relay_consent_(.+)=/.exec(cookie)?.[1] ?? "";
  const submit = (
    action: string,
    address = "",
    fields: Record<string, string> = {},
  ) =>
    f.browser.submitConsent(
      new Request(url, {
        method: "POST",
        headers: { Cookie: cookie, Origin: gateway, "Accept-Language": locale },
      }),
      new URLSearchParams({ flow, action, renderer: address, ...fields }),
    );
  return { consent, submit };
}

async function reviewConnection(f: ReturnType<typeof fixture>) {
  const { consent, submit } = await openConsent(f);
  const { url, flowCookie } = f.callbackFor(
    await submit("https", renderer),
    consent,
  );
  expect((await f.readCallback(url, flowCookie))?.status).toBe(200);
  return submit;
}

/** The access token sent with each revocation that the Renderer received. */
function revocations(f: ReturnType<typeof fixture>) {
  return f.request.mock.calls
    .filter(([input]) => input.url.pathname === rendererRelayRevokePath)
    .map(([input]) => input.bearer);
}

describe("starting a connection in the browser", () => {
  it.each(displayLocales)(
    "keeps consent, address errors and code expiry in %s",
    async (locale) => {
      using f = fixture();
      const { consent, submit } = await openConsent(f, locale);
      const t = browserMessages[locale];
      const first = await consent.text();
      for (const label of [
        t.httpsUrl,
        t.addressHint,
        t.continue,
        t.byAddress,
        t.byCode,
        t.or,
        t.agentHint,
        t.useCode,
      ])
        expect(first).toContain(label);
      expect(first).toContain(
        t.sameHost.replace("{host}", "<strong>client.example.com</strong>"),
      );
      expect(first).not.toContain("{host}");
      expect(first).not.toContain("<script");
      const bad = await submit("https", 'http://bad.example/"<x>');
      expect(bad.status).toBe(400);
      const html = await bad.text();
      expect(html).toContain(t.enterUrl);
      for (const view of [first, html]) {
        expect(view).not.toMatch(/<details|<summary/);
        expect(view).toContain(`<h2>${t.byAddress}</h2>`);
        expect(view).toContain(`<h2>${t.byCode}</h2>`);
        expect(view).toContain(`<p class="or">${t.or}</p>`);
        expect(view).toContain(t.agentHint);
        expect(view.match(/<button name="action" value="[^"]+"/g)).toEqual(
          ["https", "pair", "deny"].map(
            (action) => `<button name="action" value="${action}"`,
          ),
        );
      }
      expect(html).toContain('value="http://bad.example/&quot;&lt;x&gt;"');
      expect(html).toContain(
        'aria-describedby="address-hint address-error" aria-invalid="true"',
      );
      expect(html).toContain('id="address-error"');
      expect(f.request).not.toHaveBeenCalled();
      f.advance(59_999);
      const pairing = await (await submit("pair")).text();
      expect(connectionCode(pairing)).toHaveLength(8);
      expect(pairing).toContain(
        t.enterCode.replace(
          "/oauth/relay",
          '<span class="nowrap">/oauth/relay</span>',
        ),
      );
      expect(pairing).toContain(t.checkApproval);
      const deadline = new Date(startTime + 120_000).toISOString();
      const minutes = new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "minute",
        unitDisplay: "long",
      });
      const expected = (count: number) =>
        t.validUntil.replace(
          "{time}",
          `<time datetime="${deadline}">${locale === "ja" ? `${count}分` : minutes.format(count)}</time>`,
        );
      expect(pairing).toContain(expected(2));
      f.advance(1);
      expect(await (await submit("status")).text()).toContain(expected(1));
      f.advance(60_000);
      const expired = await submit("status");
      expect(expired.status).toBe(400);
      const message = await expired.text();
      expect(message).toContain(t.codeExpired);
      expect(message).toContain(t.newCode);
      expect(message).toContain(`<strong>${t.useCode}</strong>`);
      expect(message).not.toContain("→");
      expect(message).not.toContain('class="code"');
      expect((await submit("pair")).status).toBe(400);
    },
  );

  it.each([
    ["en", "Approve within 5 minutes."],
    ["ja", "あと5分以内に承認してください。"],
  ])("shows the remaining five minutes in %s", async (locale, expected) => {
    using f = fixture(false, 300_000);
    const { submit } = await openConsent(f, locale);
    const html = await (await submit("pair")).text();
    expect(
      [...html.matchAll(/>([^<]*)/g)].map(([, text]) => text).join(""),
    ).toContain(expected);
    expect(html).not.toContain("UTC");
  });

  it.each([
    { choices: false, allow: false, granted: false },
    { choices: false, allow: true, granted: true },
    { choices: true, allow: false, granted: true },
    { choices: true, allow: true, granted: false },
  ])(
    "handles the 1.10.1 approve form and the Renderer choice form ($choices, $allow)",
    async ({ choices, allow, granted }) => {
      using f = fixture(false);
      const requested = [...scopes, "mcp:cancel"] as const;
      f.localKeys.permissionChoices = choices;
      const { consent, submit } = await openConsent(f, "en", requested);
      const start = await submit("https", renderer);
      const callback = f.callbackFor(
        start,
        consent,
        choices ? [...requested, "mcp:delete"].join(" ") : requested.join(" "),
      );
      // The 1.10.1 Renderer posts the authorization fields unchanged plus
      // csrf and decision. Its gateway review alone has allow_cancel.
      const form = new URL(start.headers.get("Location") ?? "").searchParams;
      form.set("csrf", "test");
      form.set("decision", "approve");
      if (choices && granted) form.set("allow_cancel", "1");
      f.localKeys.scope = choices
        ? (chosenScopes([...requested, "mcp:delete"], form)?.join(" ") ?? "")
        : (form.get("scope") ?? "");
      const review = await f.readCallback(callback.url, callback.cookie);
      const html = await review?.text();
      expect(html?.includes('name="allow_cancel"')).toBe(!choices);
      expect(html).not.toMatch(/<input[^>]*allow_cancel[^>]*checked/);
      expect(html?.includes(browserMessages.en.cancelScope)).toBe(
        !choices || granted,
      );
      const approved = await submit(
        "approve",
        "",
        allow ? { allow_cancel: "1" } : {},
      );
      const code =
        new URL(approved.headers.get("Location") ?? "").searchParams.get(
          "code",
        ) ?? "";
      const pair = f.tokens.exchangeCode(
        "https://client.example.com/client.json",
        new URLSearchParams({
          code,
          resource: f.tokens.resource,
          redirect_uri: "https://client.example.com/callback",
          code_verifier: "a".repeat(43),
        }),
      );
      expect(pair.scope).toBe((granted ? requested : scopes).join(" "));
    },
  );

  it.each([false, true])(
    "requires prior base access for an explicit 1.10.1 deletion request (%s)",
    async (prior) => {
      using f = fixture(false);
      if (!prior) f.localKeys.account = "another-user";
      const requested = [...scopes, "mcp:delete"] as const;
      f.localKeys.scope = requested.join(" ");
      const { consent, submit } = await openConsent(f, "en", requested);
      const callback = f.callbackFor(
        await submit("https", renderer),
        consent,
        f.localKeys.scope,
      );
      const review = await f.readCallback(callback.url, callback.cookie);
      expect(await review?.text()).toContain(browserMessages.en.deleteHint);
      const approved = await submit("approve");
      expect(approved.status).toBe(prior ? 303 : 403);
    },
  );

  it.each([
    { supported: false, fonts: false, selected: false },
    { supported: true, fonts: false, selected: false },
    { supported: false, fonts: true, selected: false },
    { supported: true, fonts: true, selected: false },
    { supported: true, fonts: true, selected: true },
  ])(
    "uses only verified HTTPS choices ($supported, fonts $fonts, selected $selected)",
    async ({ supported, fonts, selected }) => {
      using f = fixture(false);
      f.localKeys.permissionChoices = supported;
      if (supported) f.localKeys.scope += " mcp:delete";
      f.localKeys.prepareFonts = fonts;
      const font = "mcp:fonts:prepare";
      if (selected) f.localKeys.scope += " " + font;
      const { consent, submit } = await openConsent(
        f,
        "en",
        fonts && !supported ? [...scopes, font] : scopes,
      );
      const callback = f.callbackFor(
        await submit("https", renderer),
        consent,
        supported
          ? [
              ...scopes,
              "mcp:cancel",
              "mcp:delete",
              ...(fonts ? [font] : []),
            ].join(" ")
          : scopes.join(" "),
      );
      const review = await f.readCallback(callback.url, callback.cookie);
      expect(review?.status).toBe(200);
      const reviewHtml = await review?.text();
      expect(reviewHtml).not.toContain("allow_cancel");
      expect(reviewHtml).not.toContain("allow_fonts_prepare");
      expect(reviewHtml?.includes(browserMessages.en.prepareFontsScope)).toBe(
        selected,
      );
      expect(reviewHtml?.includes(browserMessages.en.prepareFontsHint)).toBe(
        false,
      );
      expect(reviewHtml?.includes(browserMessages.en.prepareFontsReview)).toBe(
        selected,
      );
      expect(reviewHtml).toContain(browserMessages.en.renderHint);
      expect(reviewHtml?.includes(browserMessages.en.deleteHint)).toBe(
        supported,
      );
      const approved = await submit("approve", "", {
        allow_cancel: "1",
        allow_delete: "1",
        allow_fonts_prepare: "1",
      });
      const code =
        new URL(approved.headers.get("Location") ?? "").searchParams.get(
          "code",
        ) ?? "";
      const pair = f.tokens.exchangeCode(
        "https://client.example.com/client.json",
        new URLSearchParams({
          code,
          resource: f.tokens.resource,
          redirect_uri: "https://client.example.com/callback",
          code_verifier: "a".repeat(43),
        }),
      );
      expect(pair.scope).toBe(f.localKeys.scope);
      expect(f.tokens.authenticate(f.token)?.scopes).toEqual(scopes);
      const cookie = approved.headers.get("Set-Cookie")?.split(";")[0] ?? "";
      const list = await f.browser.handle(
        new Request(manage, { headers: { Cookie: cookie } }),
      );
      const overview = await list?.text();
      expect(overview).toContain(browserMessages.en.renderScope);
      expect(overview).toContain(
        `<span>${browserMessages.en.renderScope}</span><small>${browserMessages.en.renderHint}</small>`,
      );
      expect(overview?.includes(browserMessages.en.deleteScope)).toBe(
        supported,
      );
      expect(overview?.includes(browserMessages.en.deleteHint)).toBe(supported);
      expect(overview?.includes(browserMessages.en.prepareFontsScope)).toBe(
        selected,
      );
    },
  );

  it.each([
    ["mcp:cancel", false],
    ["mcp:cancel", true],
    ["mcp:fonts:prepare", true],
  ] as const)(
    "checks the local grant again before issuing %s through a code (font support %s)",
    async (scope, supported) => {
      using f = fixture(false);
      const { submit } = await openConsent(f);
      const code = connectionCode(await (await submit("pair")).text());
      const channel = {
        instanceId: f.instance.id,
        transportId: f.store.addTransport(f.instance.id, {
          kind: "agent",
          publicKey: "agent-key",
        }).id,
        publicKey: "agent-key",
      };
      const claim = f.pairing.claim(
        channel,
        "local-user",
        code,
        true,
        supported,
      );
      if (!claim) throw new Error("Missing claim");
      expect(claim.scopes.includes("mcp:fonts:prepare")).toBe(supported);
      expect(
        f.pairing.approve(channel, {
          id: claim.id,
          nonce: claim.nonce,
          localProfileId: "local-user",
          localGrantId: "agent-grant",
          scopes: [...scopes, scope],
        }),
      ).toBe(true);
      const status = await submit("status");
      expect(status.status).toBe(200);
      const review = await status.text();
      expect(review).not.toContain("allow_fonts_prepare");
      expect(review.includes(browserMessages.en.prepareFontsScope)).toBe(
        scope === "mcp:fonts:prepare",
      );
      expect(review.includes(browserMessages.en.prepareFontsHint)).toBe(false);
      expect(review.includes(browserMessages.en.prepareFontsReview)).toBe(
        scope === "mcp:fonts:prepare",
      );
      expect(review).toContain(browserMessages.en.renderHint);
      expect(review.includes(browserMessages.en.cancelHint)).toBe(
        scope === "mcp:cancel",
      );

      f.verifyAgentGrant.mockResolvedValueOnce(false);
      expect((await submit("approve")).status).toBe(503);
      const approval = await submit("approve", "", {
        allow_delete: "1",
        allow_fonts_prepare: "1",
      });
      expect(approval.status).toBe(303);
      const cookie = approval.headers.get("Set-Cookie")?.split(";")[0] ?? "";
      const managed = await f.browser.handle(
        new Request(manage, { headers: { Cookie: cookie } }),
      );
      expect(await managed?.text()).toContain(browserMessages.en.renderScope);
      const codeValue =
        new URL(approval.headers.get("Location") ?? "").searchParams.get(
          "code",
        ) ?? "";
      expect(
        f.tokens.exchangeCode(
          "https://client.example.com/client.json",
          new URLSearchParams({
            code: codeValue,
            resource: f.tokens.resource,
            redirect_uri: "https://client.example.com/callback",
            code_verifier: "a".repeat(43),
          }),
        ).scope,
      ).toBe("mcp:read mcp:render " + scope);
    },
  );

  it("shows the same safe profile in overlapping callbacks and stores it only on confirmation", async () => {
    using f = fixture(false);
    f.localKeys.displayName = "  Ana\u202e <A> & B  ";
    const { consent, submit } = await openConsent(f);
    const callback = f.callbackFor(await submit("https", renderer), consent);
    const review = await overlappingReviews(f, callback, "approve");
    const label = "<dt>Account</dt><dd><bdi>Ana &lt;A&gt; &amp; B</bdi></dd>";
    expect(review).toContain(label);
    expect(f.store.profile(f.profile.id)?.displayName).toBeNull();
    const approved = await submit("approve");
    expect(approved.status).toBe(303);
    expect(
      (await f.readCallback(callback.url, callback.flowCookie))?.status,
    ).toBe(400);
    const cookie = approved.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const list = await f.browser.handle(
      new Request(manage, { headers: { Cookie: cookie } }),
    );
    expect(await list?.text()).toContain(label);
    expect(f.store.profile(f.profile.id)).toEqual({
      ...f.profile,
      displayName: "Ana <A> & B",
    });
  });

  it("discards both callbacks if the browser declines during exchange", async () => {
    using f = fixture(false);
    const { consent, submit } = await openConsent(f);
    const { url, flowCookie } = f.callbackFor(
      await submit("https", renderer),
      consent,
    );
    const exchange = f.holdExchange();
    const first = f.readCallback(url, flowCookie);
    await exchange.started;
    const second = f.readCallback(url, flowCookie);
    const denied = await submit("deny");
    exchange.release();
    expect(denied.headers.get("Location")).toContain("error=access_denied");
    for (const response of await Promise.all([first, second])) {
      expect(response?.status).toBe(400);
      expect(await response?.text()).toContain(
        browserMessages.en.requestExpired,
      );
    }
    expect((await submit("approve")).status).toBe(400);
    await f.browser.cleanup(f.clock() + 120_000);
    expect(revocations(f)).toEqual(["new-access"]);
  });

  it("revokes the Renderer approval when the review is cancelled", async () => {
    using f = fixture(false);
    const submit = await reviewConnection(f);
    expect(revocations(f)).toEqual([]);
    const denied = await submit("deny");
    expect(denied.headers.get("Location")).toContain("error=access_denied");
    await f.revokeHttps.mock.results[0]?.value;
    await f.browser.cleanup(f.clock() + 120_000);
    expect(revocations(f)).toEqual(["new-access"]);
    expect(f.tokens.authenticate(f.token)).toEqual(f.authorization);
  });

  it.each([
    { peer: "an unreachable Renderer", status: null },
    { peer: "a Renderer without revocation", status: 404 },
  ])("cancels at once and retries later with $peer", async ({ status }) => {
    using f = fixture(false);
    using report = vi.spyOn(console, "error").mockImplementation(() => {});
    const submit = await reviewConnection(f);
    f.request.mockRejectedValueOnce(
      status === null
        ? new HttpsUnavailableError()
        : new HttpsResponseError(status),
    );
    const denied = await submit("deny");
    expect(denied.status).toBe(303);
    expect(denied.headers.get("Location")).toContain("error=access_denied");
    await vi.waitFor(() => expect(report).toHaveBeenCalledOnce());
    expect(JSON.stringify(report.mock.calls)).not.toContain("new-access");
    await f.browser.cleanup(f.clock());
    await f.browser.cleanup(f.clock());
    expect(revocations(f)).toEqual(["new-access", "new-access"]);
  });

  it("revokes the Renderer approval when the page is closed and the review expires", async () => {
    using f = fixture(false);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const submit = await reviewConnection(f);
    f.advance(119_999);
    await f.browser.cleanup(f.clock());
    vi.advanceTimersByTime(119_999);
    expect(revocations(f)).toEqual([]);
    f.advance(1);
    vi.advanceTimersByTime(1);
    await f.revokeHttps.mock.results[0]?.value;
    expect(revocations(f)).toEqual(["new-access"]);
    expect((await submit("approve")).status).toBe(400);
  });

  it("revokes only the failed attempt after a retry is approved", async () => {
    using f = fixture(false);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const { consent, submit } = await openConsent(f);
    f.localKeys.mcpAccount = "another-user";
    const first = f.callbackFor(await submit("https", renderer), consent);
    expect((await f.readCallback(first.url, first.flowCookie))?.status).toBe(
      400,
    );
    await f.revokeHttps.mock.results[0]?.value;
    expect(revocations(f)).toEqual(["new-access"]);
    f.localKeys.mcpAccount = null;
    const retry = f.callbackFor(await submit("https", renderer), consent);
    expect((await f.readCallback(retry.url, retry.flowCookie))?.status).toBe(
      200,
    );
    expect((await submit("approve")).status).toBe(303);
    f.advance(120_000);
    vi.advanceTimersByTime(120_000);
    await f.browser.cleanup(f.clock());
    expect(revocations(f)).toHaveLength(1);
  });

  it("revokes the Renderer approval when its connection cannot be saved", async () => {
    using f = fixture(false);
    const submit = await reviewConnection(f);
    vi.spyOn(f.store.oauth, "recordCode").mockImplementationOnce(() => {
      throw new Error("Code write interrupted");
    });
    await expect(submit("approve")).rejects.toThrow("Code write interrupted");
    await f.revokeHttps.mock.results[0]?.value;
    await f.browser.cleanup(f.clock() + 120_000);
    expect(revocations(f)).toEqual(["new-access"]);
    expect((await submit("approve")).status).toBe(400);
  });

  it("does not save a connection once its revocation is due", () => {
    using f = fixture(false);
    const stagedId = "staged";
    const credentials = {
      clientId: "client",
      accessToken: "access",
      refreshToken: null,
      scopes: [...scopes],
      expiresAt: f.clock() + 600_000,
    };
    const create = () =>
      f.store.createAuthorization(
        {
          profileId: f.profile.id,
          transportId: f.authorization.transportId,
          localGrantId: "new-grant",
          scopes,
          expiresAt: f.clock() + 600_000,
        },
        f.clock(),
        (id) => f.keys.seal(id, credentials),
        stagedId,
      );
    const stage = () =>
      f.store.stageHttpsRevocation(
        {
          id: stagedId,
          authorizationId: stagedId,
          mcpUrl: resource,
          generation: 1,
          envelope: f.keys.seal(stagedId, credentials),
        },
        f.clock() + 1000,
        f.clock(),
      );
    stage();
    expect(create().localGrantId).toBe("new-grant");
    expect(create).toThrow();
    stage();
    f.advance(1000);
    expect(create).toThrow();
    expect(f.store.dueHttpsRevocations(f.clock())).toHaveLength(1);
  });

  it("keeps the address on transport, relay and version errors and permits a corrected retry", async () => {
    using f = fixture();
    const { consent, submit } = await openConsent(f);
    const address = renderer + "/app/history/";
    for (const [error, message] of [
      [new HttpsUnavailableError(), browserMessages.en.unreachableHint],
      [new HttpsResponseError(404), browserMessages.en.relayHint],
      [new HttpsResponseError(426), browserMessages.en.updateHint],
    ] as const) {
      f.request.mockRejectedValueOnce(error);
      const failure = await submit("https", address);
      expect(failure.status).toBe(400);
      expect(failure.headers.get("Cache-Control")).toBe("no-store");
      const html = await failure.text();
      expect(html).toContain(message);
      expect(html).toContain(`value="${address}"`);
    }
    f.localKeys.legacy = true;
    const { url, cookie } = f.callbackFor(
      await submit("https", address),
      consent,
    );
    const exchange = f.holdExchange();
    const first = f.readCallback(url, cookie);
    await exchange.started;
    const second = f.readCallback(url, cookie);
    exchange.release();
    const legacy = await (await first)?.text();
    expect(await (await second)?.text()).toContain(
      browserMessages.en.requestExpired,
    );
    expect(legacy).toContain(browserMessages.en.updateHint);
    expect(legacy).toContain(`value="${address}"`);
    expect((await f.readCallback(url, cookie))?.status).toBe(400);
    f.localKeys.legacy = false;
    const retry = f.callbackFor(
      await submit("https", "renderer.example.com"),
      consent,
    );
    expect(retry.url.searchParams.get("state")).not.toBe(
      url.searchParams.get("state"),
    );
    const review = await (
      await f.readCallback(retry.url, retry.cookie)
    )?.text();
    expect(review).toContain("<dt>Server</dt><dd>renderer.example.com</dd>");
    expect(review).toContain(
      "<dt>Account</dt><dd><details><summary>Signed-in account</summary> <small><bdi>local-user</bdi></small></details></dd>",
    );
    expect(review).toContain(
      `<span>${browserMessages.en.readScope}</span><small>${browserMessages.en.readHint}</small>`,
    );
    expect(review).not.toMatch(/ · |<br>/);
  });
});

describe("renewing an HTTPS connection", () => {
  it("consumes a denial without exchanging a code or sharing a review", async () => {
    using f = fixture();
    const { url, cookie } = await f.start();
    const denied = new URL(url);
    denied.searchParams.delete("code");
    denied.searchParams.set("error", "access_denied");
    const [first, second] = await Promise.all([
      f.readCallback(denied, cookie),
      f.readCallback(denied, cookie),
    ]);
    expect(first?.status).toBe(400);
    expect(await first?.text()).toContain(
      browserMessages.en.rendererNotVerified,
    );
    expect(second?.status).toBe(400);
    expect(await second?.text()).toContain(browserMessages.en.requestExpired);
    expect((await f.readCallback(url, cookie))?.status).toBe(400);
    expect(
      f.request.mock.calls.some(
        ([input]) => input.url.pathname === "/oauth/token",
      ),
    ).toBe(false);
  });

  it.each(["expiry", "revocation", "account mismatch"])(
    "withholds the review after %s during code exchange",
    async (change) => {
      using f = fixture();
      const { url, cookie, flow } = await f.start();
      const exchange = f.holdExchange();
      const first = f.readCallback(url, cookie);
      await exchange.started;
      const second = f.readCallback(url, cookie);
      if (change === "expiry") f.advance(120_000);
      if (change === "revocation")
        f.store.revokeAuthorization(f.authorization.id, f.clock());
      if (change === "account mismatch") f.localKeys.account = "other";
      if (change !== "account mismatch")
        expect((await f.readCallback(url, cookie))?.status).toBe(400);
      exchange.release();
      expect((await first)?.status).toBe(
        change === "account mismatch" ? 409 : 400,
      );
      expect((await second)?.status).toBe(400);
      expect(
        (await f.post("confirm-reauthentication", cookie, flow))?.status,
      ).toBe(400);
      expect(
        f.request.mock.calls.filter(
          ([input]) => input.url.pathname === "/oauth/token",
        ),
      ).toHaveLength(1);
      await f.browser.cleanup(f.clock());
      expect(revocations(f)).toEqual(["new-access"]);
    },
  );

  it("excludes preparation from unsupported HTTPS offers and rejects unsolicited credentials", async () => {
    using f = fixture(false);
    f.localKeys.permissionChoices = true;
    f.localKeys.prepareFonts = false;
    const { consent, submit } = await openConsent(f, "en", [
      ...scopes,
      "mcp:fonts:prepare",
    ]);
    const { url, cookie } = f.callbackFor(
      await submit("https", renderer),
      consent,
      [...scopes, "mcp:cancel", "mcp:delete"].join(" "),
    );
    f.localKeys.scope += " mcp:fonts:prepare";
    const review = await (await f.readCallback(url, cookie))?.text();
    expect(review).not.toContain(browserMessages.en.prepareFontsScope);
    expect(review).not.toContain('value="approve"');
    expect(
      (await submit("approve", "", { allow_fonts_prepare: "1" })).status,
    ).toBe(400);
    expect(f.tokens.authenticate(f.token)?.scopes).toEqual(scopes);
  });

  it("reauthenticates the exact existing font grant without offering a new choice", async () => {
    using f = fixture(true, 120_000, "existing");
    f.localKeys.permissionChoices = true;
    f.localKeys.prepareFonts = true;
    const { url, cookie, flow } = await f.start();
    const review = await f.readCallback(url, cookie);
    expect(review?.status).toBe(200);
    expect(await review?.text()).not.toContain("allow_fonts_prepare");
    expect(
      (await f.post("confirm-reauthentication", cookie, flow))?.headers.get(
        "Location",
      ),
    ).toBe(manage);
    expect(f.store.authorization(f.authorization.id)?.scopes).toEqual([
      ...scopes,
      "mcp:fonts:prepare",
    ]);
  });

  it("does not expand an existing grant when the Renderer adds font support", async () => {
    using f = fixture();
    f.localKeys.permissionChoices = true;
    f.localKeys.prepareFonts = true;
    const { url, cookie } = await f.start();
    f.localKeys.scope += " mcp:fonts:prepare";
    expect((await f.readCallback(url, cookie))?.status).toBe(400);
    expect(f.store.authorization(f.authorization.id)?.scopes).toEqual(scopes);
  });
  it.each(["ja", "en"] as const)(
    "distinguishes an empty connection list from a missing contact time in %s",
    async (locale) => {
      using f = fixture();
      const messages = browserMessages[locale];
      const read = async (cookie: string) => {
        const response = await f.browser.handle(
          new Request(manage, {
            headers: { Cookie: cookie, "Accept-Language": locale },
          }),
        );
        expect(response?.status).toBe(200);
        return response?.text();
      };
      for (const cookie of ["", f.manageCookie + "x"]) {
        const empty = await read(cookie);
        expect(empty).toContain(`<p>${messages.noConnections}</p>`);
        expect(empty).not.toContain('class="connection"');
        expect(empty).not.toContain('class="tz ');
      }
      const entry = await read(f.manageCookie);
      expect(entry).toContain('class="connection"');
      expect(entry).toContain(
        `<dt>${messages.lastContact}</dt><dd>${messages.unavailable}</dd>`,
      );
      expect(entry).not.toContain(messages.noConnections);
      expect(entry).not.toContain('class="tz ');
    },
  );
  it.each(displayLocales)(
    "renders consent and managed status in %s",
    async (locale) => {
      using f = fixture();
      f.store.recordHttpsContact(f.authorization.transportId, f.clock(), true);
      const headers = {
        Cookie: f.manageCookie,
        "Accept-Language": `xx-YY, ${locale};q=0.8, *;q=0.1`,
      };
      const consent = await f.browser.showConsent(
        new Request(`${gateway}/oauth/authorize`, { headers }),
        {
          clientId: "https://client.example.com/client.json",
          redirectUri: "http://127.0.0.1:4000/callback",
          resource: `${gateway}/mcp`,
          codeChallenge: "a".repeat(43),
          state: null,
          scopes,
        },
        { clientIdHost: "client.example.com", declaredName: "Fixture" },
      );
      const index = await f.browser.handle(new Request(manage, { headers }));
      for (const page of [consent, index]) {
        expect(page?.status).toBe(200);
        expect(page?.headers.get("Content-Language")).toBe(locale);
        expect(page?.headers.get("Vary")).toContain("Accept-Language");
        const html = await page?.text();
        expect(html).toContain(`<html lang="${locale}">`);
        if (page === consent) {
          // The client hosts, the declared name and the local-app notice are all present.
          expect(html).toContain("<strong>client.example.com</strong>");
          expect(html).toContain("<strong>127.0.0.1:4000</strong>");
          expect(html).toMatch(/<small>[^<]+<bdi>Fixture<\/bdi><\/small>/);
          expect(html).toMatch(
            /<\/small><\/p><p><strong>[^<]{20,}<\/strong><\/p><form/,
          );
        } else {
          expect(html).toContain(browserMessages[locale].signedInAccount);
          expect(html).toContain(browserMessages[locale].readScope);
          expect(html).toContain(browserMessages[locale].renderScope);
          expect(html).toContain(
            `<span>${browserMessages[locale].readScope}</span><small>${browserMessages[locale].readHint}</small>`,
          );
          expect(html).toContain(
            `<span>${browserMessages[locale].renderScope}</span><small>${browserMessages[locale].renderHint}</small>`,
          );
          expect(html).toContain("<small><bdi>local-user</bdi></small>");
          const contact = new Date(f.clock()).toISOString();
          expect(html).not.toContain(browserMessages[locale].noConnections);
          expect(html).toContain(`<time datetime="${contact}">`);
          expect(
            html?.match(/class="tz small muted">[^<]*UTC<\/p>/g),
          ).toHaveLength(1);
          expect(html).not.toContain(" UTC</time>");
          expect(html).not.toContain(`title="${contact}"`);
        }
        if (locale !== "en") {
          expect(html).not.toMatch(
            /Connect with HTTPS|View connections|Under maintenance|Sign in again/,
          );
          expect(html).not.toMatch(
            /Requested by|After approval|Name given by|on this computer/,
          );
        }
      }
    },
  );

  it("shows verification guidance when relay identity is unavailable", async () => {
    using f = fixture();
    f.localKeys.identityConfigured = false;
    for (const locale of displayLocales) {
      const { url, cookie } = await f.start();
      const result = await f.browser.handle(
        new Request(url, {
          headers: { Cookie: cookie, "Accept-Language": locale },
        }),
      );
      expect(result?.status).toBe(400);
      const html = await result?.text();
      expect(html).toContain(browserMessages[locale].rendererNotVerified);
      expect(html).not.toContain(browserMessages[locale].updateRequired);
    }
    expect(f.tokens.authenticate(f.token)).toBeUndefined();
  });

  it("shows the update requirement for an older Renderer identity response", async () => {
    using f = fixture();
    const { url, cookie } = await f.start();
    f.localKeys.legacy = true;
    const result = await f.browser.handle(
      new Request(url, {
        headers: { Cookie: cookie, "Accept-Language": "ja" },
      }),
    );
    expect(result?.status).toBe(400);
    expect(await result?.text()).toContain("更新が必要です");
    expect(f.tokens.authenticate(f.token)).toBeUndefined();
  });

  it("shows localized maintenance and recovery alongside the independent sign-in state", async () => {
    using f = fixture();
    const index = () =>
      f.browser.handle(
        new Request(manage, {
          headers: { Cookie: f.manageCookie, "Accept-Language": "ja-JP" },
        }),
      );
    f.store.recordHttpsContact(f.authorization.transportId, f.clock(), true);
    expect(await (await index())?.text()).toContain(
      "<p>再ログイン</p><p>メンテナンス中</p></dd><dt>接続方式</dt><dd>HTTPS",
    );
    f.advance(1000);
    f.store.recordHttpsContact(f.authorization.transportId, f.clock(), false);
    const normal = await (await index())?.text();
    expect(normal).toContain("再ログイン</dd><dt>接続方式</dt><dd>HTTPS");
    expect(normal).not.toContain("メンテナンス中");
    const invalidCallback = await f.browser.handle(
      new Request(callback, {
        headers: { "Accept-Language": "fr-CA" },
      }),
    );
    expect(invalidCallback?.status).toBe(400);
    expect(await invalidCallback?.text()).toContain(
      "La demande de connexion a expiré",
    );
  });

  it("keeps a previously confirmed name when an older server returns only the ID", async () => {
    using f = fixture();
    f.store.profileFor(f.instance.id, f.profile.localProfileId, "Mika");
    const { url, cookie, flow } = await f.start();
    const review = await f.readCallback(url, cookie);
    expect(await review?.text()).toContain("<bdi>Mika</bdi>");
    expect(
      (await f.post("confirm-reauthentication", cookie, flow))?.status,
    ).toBe(303);
    expect(f.store.profile(f.profile.id)?.displayName).toBe("Mika");
  });

  it("requires both browser proofs on overlapping callbacks and preserves the original grant, profile and expiry", async () => {
    using f = fixture();
    const index = await f.browser.handle(
      new Request(manage, { headers: { Cookie: f.manageCookie } }),
    );
    const html = await index?.text();
    expect(html).toContain('value="reauthenticate"');
    expect(html).toContain("Last successful contact</dt><dd>unavailable");
    const unverified = await f.browser.handle(new Request(manage));
    expect(await unverified?.text()).not.toContain("Last successful contact");
    expect(f.tokens.authenticate(f.token)).toBeUndefined();
    expect((await f.post("reauthenticate", ""))?.status).toBe(404);
    expect(
      (
        await f.post(
          "reauthenticate",
          f.manageCookie,
          "",
          "https://other.example.com",
        )
      )?.status,
    ).toBe(403);
    expect(f.request).not.toHaveBeenCalled();

    f.localKeys.displayName = "Renée";
    const session = await f.start();
    const { url, cookie, flow, flowCookie } = session;
    expect((await f.readCallback(url, f.manageCookie))?.status).toBe(400);
    expect((await f.readCallback(url, flowCookie))?.status).toBe(400);
    expect(f.request).toHaveBeenCalledTimes(3);
    const reviewHtml = await overlappingReviews(
      f,
      session,
      "confirm-reauthentication",
    );
    expect(reviewHtml).toContain("Confirm Renderer sign-in");
    expect(reviewHtml).toContain("<bdi>Renée</bdi>");
    expect(f.store.profile(f.profile.id)?.displayName).toBeNull();
    expect((await f.readCallback(url, cookie))?.status).toBe(400);
    expect(
      (await f.post("confirm-reauthentication", f.manageCookie, flow))?.status,
    ).toBe(400);
    expect(f.tokens.authenticate(f.token)).toBeUndefined();
    const contact = new Date(f.clock()).toISOString();
    f.advance(3_000);
    const complete = await f.post("confirm-reauthentication", cookie, flow);
    expect(complete?.headers.get("Location")).toBe(manage);
    expect(f.store.profile(f.profile.id)?.displayName).toBe("Renée");
    const updated = await f.browser.handle(
      new Request(manage, { headers: { Cookie: f.manageCookie } }),
    );
    expect(await updated?.text()).toContain(
      `Last successful contact</dt><dd><time datetime="${contact}"`,
    );
    expect(
      (await f.post("confirm-reauthentication", cookie, flow))?.status,
    ).toBe(400);
    expect(f.tokens.authenticate(f.token)).toEqual({
      ...f.authorization,
      localGrantId: "new-grant",
    });
    const stored = f.store.httpsCredentials(f.authorization.id, f.clock());
    expect(stored?.generation).toBe(2);
    expect(stored?.envelope).not.toContain("new-refresh");
    expect(
      f.keys.open(f.authorization.id, stored?.envelope ?? ""),
    ).toMatchObject({
      accessToken: "new-access",
      refreshToken: "new-refresh",
      scopes,
    });
    expect(f.store.requireReauthentication(f.authorization.id, 1)).toBe(false);
    f.advance(120_000);
    await f.browser.cleanup(f.clock());
    expect(revocations(f)).toEqual([]);
  });

  it.each([
    "account",
    "key",
    "profile",
    "scope",
    "revoked",
    "expired",
  ] as const)(
    "leaves the original binding intact after %s changes",
    async (changed) => {
      using f = fixture();
      const { url, cookie, flow } = await f.start();
      f.localKeys.displayName = "local-user";
      if (changed === "account") f.localKeys.account = "another-user";
      if (changed === "key") f.localKeys.key = generateKeyPairSync("ed25519");
      if (changed === "profile") f.localKeys.mcpAccount = "another-user";
      if (changed === "scope") f.localKeys.scope = "mcp:read";
      const review = await f.readCallback(url, cookie);
      if (changed === "profile") {
        expect(review?.status).toBe(400);
      } else if (changed === "account" || changed === "scope") {
        expect(review?.status).toBe(409);
      } else {
        expect(review?.status).toBe(200);
        if (changed === "revoked")
          f.store.revokeAuthorization(f.authorization.id, f.clock());
        if (changed === "expired")
          f.advance(f.authorization.expiresAt - f.clock());
        expect(
          (await f.post("confirm-reauthentication", cookie, flow))?.status,
        ).toBe(changed === "expired" ? 400 : 409);
      }
      expect(f.store.profile(f.profile.id)?.displayName).toBeNull();
      expect(f.store.authorization(f.authorization.id)).toMatchObject({
        reauthRequired: true,
        localGrantId: "original-grant",
      });
      expect(f.tokens.authenticate(f.token)).toBeUndefined();
      expect(
        f.store.transport(f.authorization.transportId)?.lastContactAt,
      ).toBeNull();
      // By then the access token has expired too, so delivery needs a refresh.
      if (changed === "expired")
        expect(f.store.dueHttpsRevocations(f.clock())).toHaveLength(1);
      else {
        await f.browser.cleanup(f.clock());
        expect(revocations(f)).toEqual(["new-access"]);
      }
    },
  );
});

function switchFixture() {
  const f = fixture(false);
  const agent = {
    instanceId: f.instance.id,
    transportId: f.store.addTransport(f.instance.id, {
      kind: "agent",
      publicKey: "agent-key",
    }).id,
    publicKey: "agent-key",
  };

  async function begin() {
    const response = await f.post("switch");
    expect(response?.status).toBe(200);
    const flowCookie = response?.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const flow = /^relay_consent_(.+)=/.exec(flowCookie)?.[1] ?? "";
    const cookie = `${flowCookie}; ${f.manageCookie}`;
    const html = await response?.text();
    const send = (action: string) => f.post(`switch-${action}`, cookie, flow);
    return { response, flowCookie, flow, cookie, html, send };
  }

  async function approve(
    localGrantId = "agent-grant",
    localProfileId = "local-user",
    channel = agent,
    approved: readonly RendererMcpScope[] = scopes,
  ) {
    const session = await begin();
    const code = connectionCode(session.html ?? "");
    const claim = f.pairing.claim(channel, localProfileId, code, true);
    if (!claim) throw new Error("Missing pairing claim");
    expect(claim.callbackHost).toBe("client.example.com");
    expect(claim.scopes).toEqual(scopes);
    const accepted = f.pairing.approve(channel, {
      id: claim.id,
      nonce: claim.nonce,
      localGrantId,
      localProfileId,
      scopes: approved,
    });
    return { ...session, accepted };
  }

  async function toAgent() {
    const session = await approve();
    expect((await session.send("status"))?.status).toBe(200);
    expect((await session.send("confirm"))?.status).toBe(303);
    return f.store.authorization(f.authorization.id);
  }

  async function toHttps() {
    const session = await begin();
    const response = await session.send("https");
    const { url } = f.callbackFor(response, session.response);
    return { ...session, url };
  }
  return { ...f, begin, approve, toAgent, toHttps, agent };
}

describe("changing the connection method", () => {
  it.each(["switch", "disconnect", "forget"])(
    "retains agent revocation past public expiry on %s",
    async (action) => {
      using f = switchFixture();
      await f.toAgent();
      if (action === "switch") {
        const s = await f.toHttps();
        await f.readCallback(s.url, s.cookie);
        expect((await s.send("confirm"))?.status).toBe(303);
      } else {
        if (action === "forget") f.advance(600_001);
        f.store.disconnect(f.authorization.id, f.clock(), action === "forget");
      }
      f.advance(86400_000);
      f.store.pruneExpiredCredentials(f.clock());
      expect(
        f.store.pendingAgentRevocations(f.agent.transportId, f.clock()),
      ).toEqual(["agent-grant"]);
      f.advance(30 * 86400_000);
      expect(
        f.store.pendingAgentRevocations(f.agent.transportId, f.clock()),
      ).toEqual([]);
    },
  );

  it("counts every unfinished flow toward the caller's share", async () => {
    using f = switchFixture();
    const open = async (peer: string, action = "switch") =>
      (
        await f.browser.handle(
          new Request(manage, {
            method: "POST",
            headers: {
              Cookie: f.manageCookie,
              Origin: gateway,
              "X-Real-IP": peer,
            },
            body: new URLSearchParams({ id: f.authorization.id, action }),
          }),
        )
      )?.status;
    expect(await open("192.0.2.1")).toBe(200);
    expect(await open("192.0.2.1")).toBe(200);
    expect(await open("192.0.2.1")).toBe(503);
    f.store.requireReauthentication(f.authorization.id);
    expect(await open("192.0.2.1", "reauthenticate")).toBe(503);
    expect(await open("192.0.2.2", "reauthenticate")).toBe(303);
  });

  it("replays an explicit scope refresh with the remaining permissions", async () => {
    using f = switchFixture();
    const refresh = (scope: string, token = f.pair.refresh_token) =>
      f.tokens.refresh(
        "test-client",
        new URLSearchParams({
          resource: f.tokens.resource,
          refresh_token: token,
          scope,
        }),
      );
    const previous = refresh(scopes.join(" "));
    const s = await f.approve("grant", "local-user", f.agent, ["mcp:read"]);
    await s.send("status");
    expect((await s.send("confirm"))?.status).toBe(303);
    expect(refresh(scopes.join(" "))).toMatchObject({
      access_token: previous.access_token,
      refresh_token: previous.refresh_token,
      scope: "mcp:read",
    });
    expect(() => refresh("mcp:render")).toThrow();
    expect(() => refresh(scopes.join(" "), previous.refresh_token)).toThrow();
    expect(
      f.store.pendingAgentRevocations(f.agent.transportId, f.clock()),
    ).toEqual([]);
    f.advance(30_001);
    expect(() => refresh(scopes.join(" "))).toThrow();
    expect(f.tokens.authenticate(previous.access_token)).toBeUndefined();
    expect(
      f.store.pendingAgentRevocations(f.agent.transportId, f.clock()),
    ).toEqual(["grant"]);
  });

  it.each([true, false])(
    "tries direct revocation if staging fails (delivered %s)",
    async (delivered) => {
      using f = switchFixture();
      using report = vi.spyOn(console, "error").mockImplementation(() => {});
      const original = await f.toAgent();
      const s = await f.toHttps();
      vi.spyOn(f.store, "stageHttpsRevocation").mockImplementationOnce(() => {
        throw new Error("Staging unavailable");
      });
      const request = f.request.getMockImplementation();
      if (!request) throw new Error("Missing Renderer fixture");
      f.request.mockImplementation((input) =>
        !delivered && input.url.pathname === rendererRelayRevokePath
          ? Promise.reject(new Error("Delivery interrupted"))
          : request(input),
      );
      expect((await f.readCallback(s.url, s.cookie))?.status).toBe(400);
      expect(f.tokens.authenticate(f.token)).toEqual(original);
      expect(f.request.mock.calls.at(-1)?.[0]).toMatchObject({
        url: new URL(rendererRelayRevokePath, renderer),
        bearer: "new-access",
      });
      expect(report).toHaveBeenCalledTimes(delivered ? 0 : 1);
      expect(JSON.stringify(report.mock.calls)).not.toContain("new-access");
    },
  );

  it("shows registered hosts when the connection has no saved callback", async () => {
    using f = switchFixture();
    const s = await f.approve();
    vi.spyOn(f.store, "authorizationClient").mockReturnValue({
      id: "test-client",
    });
    vi.spyOn(f.store, "dcrClient").mockReturnValue({
      id: "test-client",
      clientName: "Client",
      redirectUris: [
        "https://one.example.com/a",
        "https://one.example.com/b",
        "https://two.example.com/c",
      ],
    });
    const review = await (await s.send("status"))?.text();
    expect(review).toContain("one.example.com, two.example.com");
    expect(review).not.toContain(browserMessages.en.unknownClient);
  });

  it("keeps an accepted write on HTTPS and resolves its status and references through the agent", async () => {
    using f = switchFixture();
    const original = f.authorization;
    const job = f.references.seal(original, "job", "job-original");
    let interrupt = () => {};
    const https = vi.fn<DispatchTransport>(
      () =>
        new Promise((_resolve, reject) => {
          interrupt = () => reject(new Error("Reply interrupted"));
        }),
    );
    const agent = vi.fn<DispatchTransport>().mockResolvedValue("complete");
    const dispatch = new RendererDispatch(
      f.store,
      { https, agent },
      2,
      f.clock,
    );
    const signal = new AbortController().signal;
    const write = {
      method: "tools/call",
      name: "create_render",
      arguments: {},
    } as const;
    const operation = dispatch.call(original, write, signal);

    const index = await f.browser.handle(
      new Request(manage, { headers: { Cookie: f.manageCookie } }),
    );
    expect(await index?.text()).toContain(browserMessages.en.changeMethod);
    const session = await f.approve("new-agent", "local-user", f.agent, [
      "mcp:read",
    ]);
    expect(session.accepted).toBe(true);
    expect((await session.send("confirm"))?.status).toBe(400);
    const review = await (await session.send("status"))?.text();
    for (const value of [
      "renderer.example.com",
      "client.example.com",
      "HTTPS → Agent",
      "local-user",
      browserMessages.en.readScope,
    ])
      expect(review).toContain(value);
    expect(review).not.toContain(browserMessages.en.renderScope);
    expect(f.tokens.authenticate(f.token)).toEqual(original);
    expect(
      f.store.pendingAgentRevocations(f.agent.transportId, f.clock()),
    ).toEqual([]);
    expect(f.revokeHttps).not.toHaveBeenCalled();
    const refresh = () =>
      f.tokens.refresh(
        "test-client",
        new URLSearchParams({
          resource: f.tokens.resource,
          refresh_token: f.pair.refresh_token,
        }),
      );
    const previous = refresh();
    expect((await session.send("confirm"))?.status).toBe(303);
    expect((await session.send("confirm"))?.status).toBe(400);
    expect(f.request.mock.calls.at(-1)?.[0].bearer).toBe("original-access");
    expect(f.store.httpsCredentials(original.id, f.clock())).toBeUndefined();
    const updated = {
      ...original,
      transportId: f.agent.transportId,
      localGrantId: "new-agent",
      scopes: ["mcp:read"],
    };
    expect(f.tokens.authenticate(f.token)).toEqual(updated);
    expect(f.tokens.authenticate(previous.access_token)).toEqual(updated);
    expect(refresh()).toMatchObject({
      refresh_token: previous.refresh_token,
      scope: "mcp:read",
    });
    expect(
      f.references.open(
        f.store.authorization(original.id) ?? original,
        "job",
        job,
      ),
    ).toBe("job-original");
    interrupt();
    await expect(operation).rejects.toMatchObject({ code: "outcome_unknown" });
    await expect(dispatch.call(original, write, signal)).rejects.toMatchObject({
      code: "insufficient_scope",
    });
    expect(https).toHaveBeenCalledOnce();
    expect(agent).not.toHaveBeenCalled();
    await dispatch.call(
      original,
      {
        method: "tools/call",
        name: "get_render_status",
        arguments: { jobId: "job-original" },
      },
      signal,
    );
    expect(agent).toHaveBeenCalledOnce();
    expect(agent.mock.calls[0]?.[0].authorization).toEqual(updated);
  });

  it("shares overlapping HTTPS reviews and switches only after confirmation of the account and reduced permissions", async () => {
    using f = switchFixture();
    const original = await f.toAgent();
    const s = await f.toHttps();
    f.localKeys.displayName = "Alex";
    f.localKeys.scope = "mcp:read";
    expect((await f.readCallback(s.url, s.flowCookie))?.status).toBe(400);
    expect((await f.readCallback(s.url, f.manageCookie))?.status).toBe(400);
    const reviewHtml = await overlappingReviews(f, s, "switch-confirm");
    expect(reviewHtml).toContain("Agent → HTTPS");
    expect(reviewHtml).toContain("<bdi>Alex</bdi>");
    expect(f.store.profile(f.profile.id)?.displayName).toBeNull();
    expect((await f.readCallback(s.url, s.cookie))?.status).toBe(400);
    expect(f.tokens.authenticate(f.token)).toEqual(original);
    expect(
      f.store.httpsCredentials(f.authorization.id, f.clock()),
    ).toBeUndefined();
    expect((await s.send("confirm"))?.status).toBe(303);
    expect(f.store.profile(f.profile.id)?.displayName).toBe("Alex");
    expect(
      f.store.pendingAgentRevocations(f.agent.transportId, f.clock()),
    ).toEqual(["agent-grant"]);
    expect(f.tokens.authenticate(f.token)).toMatchObject({
      id: f.authorization.id,
      profileId: f.profile.id,
      instanceId: f.instance.id,
      localGrantId: "new-grant",
      scopes: ["mcp:read"],
      expiresAt: f.authorization.expiresAt,
    });
    const stored = f.store.httpsCredentials(f.authorization.id, f.clock());
    expect(
      f.keys.open(f.authorization.id, stored?.envelope ?? "").accessToken,
    ).toBe("new-access");
    expect(f.store.dueHttpsRevocations(f.clock() + 120_000)).toEqual([]);
    expect(f.store.transport(f.agent.transportId)?.disabledAt).toBeNull();
    expect(
      f.store.revokeAgentGrant(f.agent.transportId, "agent-grant", f.clock()),
    ).toBe(false);
    expect(f.tokens.authenticate(f.token)?.localGrantId).toBe("new-grant");
  });

  it.each(["profile", "instance", "permissions"] as const)(
    "refuses an agent approval with different %s",
    async (change) => {
      using f = switchFixture();
      const channel = { ...f.agent };
      if (change === "instance") {
        f.store.putVerifiedInstance({ id: "other", publicKey: "other-key" });
        channel.instanceId = "other";
        channel.publicKey = "other-agent";
        channel.transportId = f.store.addTransport("other", {
          kind: "agent",
          publicKey: channel.publicKey,
        }).id;
      }
      const s = await f.approve(
        "unused",
        change === "profile" ? "other" : "local-user",
        channel,
        change === "permissions" ? [...scopes, "mcp:cancel"] : scopes,
      );
      const response = await s.send("status");
      expect(response?.status).toBe(409);
      expect(await response?.text()).toContain(
        change === "permissions"
          ? browserMessages.en.switchPermissions
          : browserMessages.en.switchMismatch,
      );
      expect(f.tokens.authenticate(f.token)).toEqual(f.authorization);
      expect(f.revokeHttps).not.toHaveBeenCalled();
      if (s.accepted)
        expect(
          f.store.pendingAgentRevocations(channel.transportId, f.clock()),
        ).toEqual(["unused"]);
    },
  );

  it.each([
    "account",
    "key",
    "scope",
    "verification",
    "expiry",
    "cancel",
  ] as const)("retires unused HTTPS credentials after %s", async (change) => {
    using f = switchFixture();
    const original = await f.toAgent();
    const s = await f.toHttps();
    if (change === "account") f.localKeys.account = "other-user";
    if (change === "key") f.localKeys.key = generateKeyPairSync("ed25519");
    if (change === "scope") f.localKeys.scope += " mcp:cancel";
    if (change === "verification") f.localKeys.identityConfigured = false;
    const review = await f.readCallback(s.url, s.cookie);
    if (change === "expiry" || change === "cancel") {
      expect(review?.status).toBe(200);
      if (change === "cancel")
        expect((await s.send("cancel"))?.status).toBe(303);
      f.advance(120_000);
      await f.browser.cleanup(f.clock());
    } else {
      expect(review?.status).toBe(change === "verification" ? 400 : 409);
      if (change === "scope")
        expect(await review?.text()).toContain(
          browserMessages.en.switchPermissions,
        );
    }
    expect((await s.send("confirm"))?.status).toBe(400);
    expect(f.tokens.authenticate(f.token)).toEqual(original);
    expect(f.request.mock.calls.at(-1)?.[0].bearer).toBe("new-access");
    expect(f.revokeHttps).toHaveBeenCalledTimes(2);
    expect(f.store.dueHttpsRevocations(f.clock())).toEqual([]);
  });

  it("retires one staged grant if a switch is cancelled during overlapping callbacks", async () => {
    using f = switchFixture();
    const original = await f.toAgent();
    const s = await f.toHttps();
    f.revokeHttps.mockClear();
    const exchange = f.holdExchange();
    const first = f.readCallback(s.url, s.cookie);
    await exchange.started;
    const second = f.readCallback(s.url, s.cookie);
    const cancelled = await s.send("cancel");
    exchange.release();
    expect(cancelled?.status).toBe(303);
    expect((await first)?.status).toBe(409);
    expect((await second)?.status).toBe(400);
    expect(f.revokeHttps).toHaveBeenCalledOnce();
    expect(f.store.dueHttpsRevocations(f.clock() + 120_000)).toEqual([]);
    expect(f.tokens.authenticate(f.token)).toEqual(original);
    expect((await s.send("confirm"))?.status).toBe(400);
  });

  it("retires the credentials of an abandoned HTTPS switch when it expires", async () => {
    using f = switchFixture();
    await f.toAgent();
    const s = await f.toHttps();
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    expect((await f.readCallback(s.url, s.cookie))?.status).toBe(200);
    f.advance(120_000);
    vi.advanceTimersByTime(119_999);
    expect(f.revokeHttps).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(f.revokeHttps).toHaveBeenCalledTimes(2);
    await f.revokeHttps.mock.results[1]?.value;
    expect(f.request.mock.calls.at(-1)?.[0]).toMatchObject({
      url: new URL(rendererRelayRevokePath, renderer),
      bearer: "new-access",
    });
  });

  it("requires same-origin management and consent sessions and accepts just one concurrent switch", async () => {
    using f = switchFixture();
    const other = "https://other.example.com";
    expect((await f.post("switch", ""))?.status).toBe(404);
    expect((await f.post("switch", f.manageCookie, "", other))?.status).toBe(
      403,
    );
    const first = await f.approve("one");
    const second = await f.approve("two");
    for (const s of [first, second])
      expect((await s.send("status"))?.status).toBe(200);
    expect(
      (await f.post("switch-confirm", first.cookie, first.flow, other))?.status,
    ).toBe(403);
    expect(
      (await f.post("switch-confirm", first.flowCookie, first.flow))?.status,
    ).toBe(404);
    expect(
      (await f.post("switch-confirm", second.cookie, first.flow))?.status,
    ).toBe(400);
    expect(f.tokens.authenticate(f.token)).toEqual(f.authorization);
    const responses = await Promise.all([
      first.send("confirm"),
      second.send("confirm"),
    ]);
    expect(responses.map((r) => r?.status).sort()).toEqual([303, 409]);
    expect(f.revokeHttps).toHaveBeenCalledOnce();
    expect(
      f.store.pendingAgentRevocations(f.agent.transportId, f.clock()),
    ).toEqual([
      f.tokens.authenticate(f.token)?.localGrantId === "one" ? "two" : "one",
    ]);
  });

  it.each(["code", "claim", "approval", "review"])(
    "expires an interrupted pairing after %s",
    async (step) => {
      using f = switchFixture();
      const approved = step === "approval" || step === "review";
      const s = approved ? await f.approve() : await f.begin();
      const code = connectionCode(s.html ?? "");
      if (step === "claim")
        expect(f.pairing.claim(f.agent, "local-user", code)).toBeDefined();
      if (step === "review") expect((await s.send("status"))?.status).toBe(200);
      f.advance(120_000);
      f.store.pruneExpiredCredentials(f.clock());
      expect(f.pairing.claim(f.agent, "local-user", code)).toBeUndefined();
      expect((await s.send("confirm"))?.status).toBe(400);
      expect(f.tokens.authenticate(f.token)).toEqual(f.authorization);
      expect(
        f.store.pendingAgentRevocations(f.agent.transportId, f.clock()),
      ).toEqual(approved ? ["agent-grant"] : []);
    },
  );

  it("rolls back a partial commit and allows the same confirmation to finish once", async () => {
    using f = switchFixture();
    const original = await f.toAgent();
    const s = await f.toHttps();
    expect((await f.readCallback(s.url, s.cookie))?.status).toBe(200);
    vi.spyOn(f.store, "recordHttpsContact").mockImplementationOnce(() => {
      throw new Error("Contact write interrupted");
    });
    await expect(s.send("confirm")).rejects.toThrow(
      "Contact write interrupted",
    );
    expect(f.tokens.authenticate(f.token)).toEqual(original);
    expect(
      f.store.pendingAgentRevocations(f.agent.transportId, f.clock()),
    ).toEqual([]);
    expect(
      f.store.httpsCredentials(f.authorization.id, f.clock()),
    ).toBeUndefined();
    expect((await s.send("confirm"))?.status).toBe(303);
    expect((await s.send("confirm"))?.status).toBe(400);
    expect(f.tokens.authenticate(f.token)?.localGrantId).toBe("new-grant");
  });

  it("ends a switch when approval is withdrawn before confirmation", async () => {
    using f = switchFixture();
    const s = await f.approve();
    expect((await s.send("status"))?.status).toBe(200);
    f.store.revokeAgentGrant(f.agent.transportId, "agent-grant", f.clock());
    expect((await s.send("confirm"))?.status).toBe(409);
    expect(f.tokens.authenticate(f.token)).toEqual(f.authorization);
    expect(f.revokeHttps).not.toHaveBeenCalled();
  });

  it("expires an interrupted HTTPS sign-in before exchanging the code", async () => {
    using f = switchFixture();
    const original = await f.toAgent();
    const s = await f.toHttps();
    f.advance(120_000);
    expect((await f.readCallback(s.url, s.cookie))?.status).toBe(400);
    expect(
      f.request.mock.calls.some(
        ([call]) => call.url.pathname === "/oauth/token",
      ),
    ).toBe(false);
    expect(f.tokens.authenticate(f.token)).toEqual(original);
  });

  it("keeps rotated credentials available only for retrying the previous revocation", async () => {
    using f = switchFixture();
    using report = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = f.authorization.id;
    const previous = f.keys.seal(id, {
      clientId: "previous",
      accessToken: "expired",
      refreshToken: "previous-refresh",
      expiresAt: f.clock(),
      scopes: [...scopes],
    });
    expect(f.store.replaceHttpsCredentials(id, previous, 1, f.clock())).toBe(
      true,
    );
    const session = await f.approve();
    await session.send("status");
    f.request
      .mockResolvedValueOnce({
        token_type: "Bearer",
        access_token: "rotated",
        refresh_token: "rotated-refresh",
        expires_in: 600,
        scope: scopes.join(" "),
      })
      .mockRejectedValueOnce(new Error("Delivery interrupted"));
    await session.send("confirm");
    expect(f.request.mock.calls.at(-2)?.[0]).toMatchObject({
      readOAuthError: true,
      maxResponseBytes: 4096,
    });
    expect(report).toHaveBeenCalledOnce();
    expect(f.store.httpsCredentials(id, f.clock())).toBeUndefined();
    const s = await f.toHttps();
    await f.readCallback(s.url, s.cookie);
    expect((await s.send("confirm"))?.status).toBe(303);
    await f.browser.cleanup(f.clock());
    expect(f.request.mock.calls.at(-1)?.[0].bearer).toBe("rotated");
    expect(f.store.dueHttpsRevocations(f.clock())).toEqual([]);
    expect(
      f.keys.open(id, f.store.httpsCredentials(id, f.clock())?.envelope ?? "")
        .accessToken,
    ).toBe("new-access");
  });

  it("retries an interrupted HTTPS revocation after the route has changed", async () => {
    using f = switchFixture();
    using report = vi.spyOn(console, "error").mockImplementation(() => {});
    const session = await f.approve();
    await session.send("status");
    f.revokeHttps.mockRejectedValueOnce(new Error("Delivery interrupted"));
    const response = await session.send("confirm");
    expect(await response?.text()).toContain(
      browserMessages.en.switchRevocationPending,
    );
    expect(report).toHaveBeenCalledOnce();
    expect(f.tokens.authenticate(f.token)?.transportId).toBe(
      f.agent.transportId,
    );
    expect(f.store.dueHttpsRevocations(f.clock())).toHaveLength(1);
    await f.browser.cleanup(f.clock());
    expect(f.request.mock.calls.at(-1)?.[0].bearer).toBe("original-access");
    expect(f.store.dueHttpsRevocations(f.clock())).toEqual([]);
  });
});
