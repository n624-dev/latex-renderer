import { shot } from "../helpers/browser-engine.js";
import { once } from "node:events";
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  BrowserAuthenticationService,
  SESSION_COOKIE,
} from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import { aiMessages } from "@latex-renderer/shared/ai-messages";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import type { Page } from "playwright";
import { styles } from "../../apps/admin-web/src/assets/styles.js";
import { expect, it, vi } from "vitest";
import { createRemoteMcpApp } from "../../apps/remote-mcp/src/app.js";
import { createRemoteMcpHandler } from "../../apps/remote-mcp/src/mcp.js";
import {
  createLocalRelay,
  localApprovalPath,
} from "../../apps/remote-mcp/src/relay-agent.js";
import { LocalRelayGrants } from "../../apps/remote-mcp/src/relay-grants.js";
import {
  RemoteOAuthService,
  RemoteRenderService,
} from "../../packages/remote-mcp-core/src/index.js";
import { ingressTlsFixture } from "../fixtures/server-ingress.js";
import {
  browserSettings,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";
import { checkConsentLayout } from "../helpers/browser-layout.js";

async function checkPermissions(page: Page, locale: DisplayLocale) {
  await page.setViewportSize({ width: 320, height: 800 });
  const t = aiMessages[locale];
  expect(await page.locator(".permissions span").allTextContents()).toEqual([
    t.readScope,
    t.renderScope,
  ]);
  expect(await page.locator(".permissions small").allTextContents()).toEqual([
    t.readHint,
    t.renderHint,
  ]);
  for (const key of ["cancel", "delete"] as const) {
    const box = page.getByRole("checkbox", {
      name: t[`${key}Scope`],
      exact: true,
    });
    const id = "allow_" + key;
    expect(await box.getAttribute("aria-describedby")).toBe(id + "-hint");
    const label = page.locator("#" + id + "-label");
    const hint = page.locator("#" + id + "-hint");
    expect(await hint.innerText()).toBe(t[`${key}Hint`]);
    expect(await box.isChecked()).toBe(false);
    if (key === "cancel") await shot(page, locale === "en" ? "consent-choices-en" : "consent-direct-" + locale);
    for (const [target, checked] of [
      [label, true],
      [hint, false],
    ] as const) {
      if (browserSettings().hasTouch) await target.tap();
      else await target.click();
      expect(await box.isChecked()).toBe(checked);
      const inputRect = await box.boundingBox();
      const textRect = await label.boundingBox();
      if (!inputRect || !textRect) throw new Error("Hidden permission");
      expect(Math.abs(inputRect.y - textRect.y)).toBeLessThan(8);
      expect(inputRect.x + inputRect.width).toBeLessThan(textRect.x);
    }
    await box.check();
  }
  await checkConsentLayout(page);
}

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("No browser fixture address");
  return `https://127.0.0.1:${address.port}`;
}

async function forward(
  handle: (request: Request) => Promise<Response> | Response,
  origin: string,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(incoming.headers))
    if (value !== undefined)
      headers.set(key, Array.isArray(value) ? value.join(",") : value);
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) {
    if (!Buffer.isBuffer(chunk)) throw new Error("Expected a binary chunk");
    chunks.push(chunk);
  }
  const response = await handle(
    new Request(new URL(incoming.url ?? "/", origin), {
      method: incoming.method ?? "GET",
      headers,
      ...(chunks.length
        ? { body: Buffer.concat(chunks).toString("utf8") }
        : {}),
    }),
  );
  outgoing.statusCode = response.status;
  response.headers.forEach((value, key) => {
    if (key !== "set-cookie") outgoing.setHeader(key, value);
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length) outgoing.setHeader("Set-Cookie", cookies);
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}

function agentPath(input: Parameters<typeof fetch>[0]) {
  return new URL(input instanceof Request ? input.url : input).pathname;
}

it("approves and revokes relay access through native HTTPS forms with strict Origin and CSRF checks", async () => {
  const tls = ingressTlsFixture();
  const database = new RendererDatabase(":memory:");
  const grants = new LocalRelayGrants(":memory:");
  const https = { key: tls.key, cert: tls.certificate };
  const renderer = createServer(https);
  const foreign = createServer(https, (_incoming, outgoing) => {
    outgoing.setHeader("Content-Type", "text/html");
    outgoing.end("<!doctype html><title>Foreign origin fixture</title>");
  });
  try {
    const origin = await listen(renderer);
    const foreignOrigin = await listen(foreign);
    const url = `${origin}${localApprovalPath}`;
    const userId = "user_test";
    const password = "relay consent browser fixture password";
    database.migrate();
    database.users.insertInvitation({
      id: userId,
      email: "user@example.test",
      displayName: "Relay user",
      role: "admin",
      createdBy: "test",
      timestamp: new Date().toISOString(),
    });
    const browserAuth = new BrowserAuthenticationService({
      database,
      publicOrigin: origin,
      mode: "password",
      passwordPepper: Buffer.alloc(32, 4),
      scryptLogN: 12,
    });
    await browserAuth.createPasswordCredential({
      userId,
      loginName: "relay-user",
      password,
    });
    const session = await browserAuth.loginPassword({
      loginName: "relay-user",
      password,
      ipAddress: "127.0.0.1",
      request: new Request(origin, {
        method: "POST",
        headers: { Origin: origin },
      }),
    });
    const oauth = new RemoteOAuthService(database, origin, `${origin}/mcp`);
    const mcp = createRemoteMcpHandler(
      new RemoteRenderService(
        database,
        tls.root,
        "renderer:test",
        origin,
        100,
        1024 ** 3,
      ),
      "test",
    );
    const deps = { database, browserAuth, oauth, mcp, publicOrigin: origin };
    const agent = vi.fn<typeof fetch>().mockImplementation((input) => {
      if (agentPath(input) === "/pair/claim")
        return Promise.resolve(
          Response.json({
            id: "claim-fixture",
            nonce: "nonce-fixture",
            clientId: "Browser client",
            scopes: ["mcp:read", "mcp:render", "mcp:cancel", "mcp:delete"],
            expiresAt: Date.now() + 60_000,
          }),
        );
      return Promise.resolve(Response.json(true));
    });
    const relay = createLocalRelay(deps, {
      grants,
      relayFetch: agent,
      instanceId: "instance-fixture",
      agentOrigin: "http://127.0.0.1:3111",
      secret: "local-agent-fixture",
    });
    const app = createRemoteMcpApp({ ...deps, localRelay: relay.handle });
    let lastPostHeaders: IncomingMessage["headers"] = {};
    renderer.on("request", (incoming, outgoing) => {
      if (incoming.method === "POST" && incoming.url === localApprovalPath)
        lastPostHeaders = incoming.headers;
      void forward(app.fetch, origin, incoming, outgoing).catch(
        (error: unknown) => {
          outgoing.destroy(
            error instanceof Error ? error : new Error(String(error)),
          );
        },
      );
    });
    const browser = await launchTestBrowser();
    try {
      const page = await newTestPage(browser, {
        ignoreHTTPSErrors: true,
        javaScriptEnabled: false,
      });
      await page.context().addCookies([
        {
          name: SESSION_COOKIE,
          value: session.token,
          url: origin,
          secure: true,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      const submit = async (name: string, expectedOrigin: string) => {
        lastPostHeaders = {};
        const [response] = await Promise.all([
          page.waitForResponse(
            (value) =>
              value.url() === url && value.request().method() === "POST",
          ),
          page.getByRole("button", { name, exact: true }).click(),
        ]);
        // WebKit's request metadata can omit cookies on a redirect response.
        expect(lastPostHeaders.origin).toBe(expectedOrigin);
        expect(lastPostHeaders.cookie).toContain(`${SESSION_COOKIE}=`);
        return response;
      };

      const form = await page.goto(url);
      expect(form?.status()).toBe(200);
      expect(await form?.headerValue("referrer-policy")).toBe("same-origin");
      await checkConsentLayout(page);
      const codeInput = page.getByLabel("Connection code");
      const codeWidth = () =>
        codeInput.evaluate((node) => node.getBoundingClientRect().width);
      const firstWidth = await codeWidth();
      expect(await codeInput.getAttribute("aria-describedby")).toBe(
        "code-hint",
      );
      expect(await page.locator("#code-hint").innerText()).toContain(
        "8 digits",
      );
      const csrf = await page.locator("input[name=csrf]").first().inputValue();

      await page.goto(foreignOrigin);
      await page.setContent(
        `<form method="post" action="${url}"><input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="code" value="12345678"><button name="action" value="claim">Continue</button></form>`,
      );
      const foreignPost = await submit("Continue", foreignOrigin);
      expect(foreignPost.status()).toBe(403);
      expect(lastPostHeaders.cookie).toContain("relay_csrf=");
      expect(await foreignPost.json()).toMatchObject({
        error: { code: "ORIGIN_REJECTED" },
      });
      expect(agent).not.toHaveBeenCalled();

      await page.goto(url);
      await page.getByLabel("Connection code").fill("12345678");
      await page
        .locator("input[name=csrf]")
        .first()
        .evaluate((input: HTMLInputElement) => {
          input.value = "invalid";
        });
      expect((await submit("Continue", origin)).status()).toBe(403);
      expect(agent).not.toHaveBeenCalled();

      await page.goto(url);
      await page.getByLabel("Connection code").fill("12345678");
      expect((await submit("Continue", origin)).status()).toBe(200);
      await checkPermissions(page, "en");
      expect((await submit("Approve access", origin)).status()).toBe(200);
      expect(await page.locator("body").innerText()).toContain(
        "Access approved",
      );
      expect(grants.list(userId, Date.now())).toMatchObject([
        { scopes: ["mcp:read", "mcp:render", "mcp:cancel", "mcp:delete"] },
      ]);

      await page.goto(url);
      expect(await codeWidth()).toBe(firstWidth);
      expect(
        await page
          .locator('button[value="claim"]')
          .evaluate((node) => node.getBoundingClientRect().width),
      ).toBeLessThanOrEqual(firstWidth + 1);
      await page.locator("details summary").click();
      const t = aiMessages.en;
      const permissions = page.locator("ul.permissions");
      expect(await permissions.locator("li span").allTextContents()).toEqual([
        t.readScope,
        t.renderScope,
        t.cancelScope,
        t.deleteScope,
      ]);
      expect(await permissions.locator("small").allTextContents()).toEqual([
        t.deleteHint,
      ]);
      await checkConsentLayout(page);
      expect((await submit("Disconnect", origin)).status()).toBe(303);
      expect(grants.list(userId, Date.now())).toEqual([]);
      expect(agent.mock.calls.map(([input]) => agentPath(input))).toEqual([
        "/pair/claim",
        "/pair/approve",
        "/pair/revoke",
      ]);
      for (const lang of ["ja-JP", "de-DE", "fr-FR"]) {
        const other = await newTestPage(browser, { ignoreHTTPSErrors: true, locale: lang });
        await other.context().addCookies([{ name: SESSION_COOKIE, value: session.token, url: origin, secure: true, httpOnly: true, sameSite: "Lax" }]);
        await other.goto(url);
        await shot(other, "consent-code-" + lang.slice(0, 2));
        await other.locator("input[name=code]").fill("12345678");
        await other.locator("button[value=claim]").click();
        await other.locator("input[name=allow_delete]").waitFor();
        await shot(other, "consent-choices-" + lang.slice(0, 2));
        await other.close();
      }

      // Direct approval uses the main web stylesheet, served separately in production.
      await page.route(origin + "/assets/styles.css", (route) =>
        route.fulfill({ contentType: "text/css", body: styles }),
      );
      const redirectUri = "https://client.example/callback";
      const { clientId } = oauth.registerClient({
        clientName: "Permission test",
        redirectUris: [redirectUri],
      });
      const query = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        resource: origin + "/mcp",
        code_challenge_method: "S256",
        code_challenge: "x".repeat(43),
        state: "consent",
      });
      for (const locale of ["ja", "de"] as const) {
        database.users.setDisplayLocale(userId, locale);
        await page.goto(origin + "/oauth/authorize?" + query.toString());
        await checkPermissions(page, locale);
      }
    } finally {
      await browser.close();
    }
  } finally {
    await Promise.all(
      [renderer, foreign].map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ),
    );
    grants.close();
    database.close();
    tls.cleanup();
  }
});
