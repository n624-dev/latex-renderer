import { routeWebFonts } from "../helpers/browser-web-fonts.js";
import { standardName } from "@latex-renderer/shared";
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
import { favicon } from "../../apps/admin-web/src/favicon.js";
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
import { checkConsentLayout, checkLayout } from "../helpers/browser-layout.js";

async function checkPermissions(
  page: Page,
  locale: DisplayLocale,
  selectFonts: boolean,
) {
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
  expect(await page.locator("main dt").first().innerText()).toBe(
    t.connectionServer,
  );
  expect(await page.locator("button[value=approve]").innerText()).toBe(
    t.approve,
  );
  expect(
    await page
      .locator("button[value=deny], form:has(button[value=approve]) > a.btn")
      .innerText(),
  ).toBe(t.denyConnection);
  expect(await page.getByRole("checkbox").count()).toBe(3);
  for (const key of ["cancel", "delete", "prepareFonts"] as const) {
    const box = page.getByRole("checkbox", {
      name: t[`${key}Scope`],
      exact: true,
    });
    const id = key === "prepareFonts" ? "allow_fonts_prepare" : "allow_" + key;
    expect(await box.getAttribute("aria-describedby")).toBe(id + "-hint");
    const label = page.locator("#" + id + "-label");
    const hint = page.locator("#" + id + "-hint");
    expect(await hint.innerText()).toBe(t[`${key}Hint`]);
    expect(await box.isChecked()).toBe(false);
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
    if (key !== "prepareFonts" || selectFonts) await box.check();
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

it.for([false, true])("relay fonts %s", async (selectFonts, { annotate }) => {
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
            scopes: [
              "mcp:read",
              "mcp:render",
              "mcp:cancel",
              "mcp:delete",
              "mcp:fonts:prepare",
            ],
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
      await routeWebFonts(page, origin);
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
      if (process.env.CI)
        await annotate("Connection code permissions before approval", {
          contentType: "image/png",
          body: await page.screenshot({ fullPage: true }),
        });
      await checkPermissions(page, "en", selectFonts);
      expect((await submit("Allow connection", origin)).status()).toBe(200);
      expect(await page.locator("body").innerText()).toContain(
        "Access approved",
      );
      expect(grants.list(userId, Date.now())).toMatchObject([
        {
          scopes: [
            "mcp:read",
            "mcp:render",
            "mcp:cancel",
            "mcp:delete",
            ...(selectFonts ? ["mcp:fonts:prepare"] : []),
          ],
        },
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
        ...(selectFonts ? [t.prepareFontsScope] : []),
      ]);
      expect(await permissions.locator("small").allTextContents()).toEqual([
        t.readHint,
        t.renderHint,
        t.cancelHint,
        t.deleteHint,
        ...(selectFonts ? [t.prepareFontsHint] : []),
      ]);
      await checkConsentLayout(page);
      expect((await submit("Disconnect", origin)).status()).toBe(303);
      expect(grants.list(userId, Date.now())).toEqual([]);
      expect(agent.mock.calls.map(([input]) => agentPath(input))).toEqual([
        "/pair/claim",
        "/pair/approve",
        "/pair/revoke",
      ]);

      // Direct approval uses the main web stylesheet, served separately in production.
      await page.route(origin + "/assets/styles.css", (route) =>
        route.fulfill({ contentType: "text/css", body: styles }),
      );
      await page.route(origin + "/favicon.svg", (route) =>
        route.fulfill({ contentType: "image/svg+xml", body: favicon }),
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
      const authorize = origin + "/oauth/authorize?" + query.toString();
      const account = page.locator(
        "header.top.full .top-end.consent-account bdi",
      );
      const icon = page.locator(
        'header.top.full .brand img[src="/favicon.svg"]',
      );
      for (const locale of ["en", "ja", "de"] as const) {
        database.users.setDisplayLocale(userId, locale);
        await page.goto(authorize);
        expect(await page.locator("details, summary, main code").count()).toBe(
          0,
        );
        expect(await account.innerText()).toBe("Relay user");
        expect(
          await page
            .locator(
              '.consent-account > svg.i.lucide-user[aria-hidden="true"] + bdi',
            )
            .count(),
        ).toBe(1);
        expect(
          await page
            .locator(
              ".consent-account :is(button,a,[tabindex],svg:not(.lucide-user))",
            )
            .count(),
        ).toBe(0);
        expect(
          await icon.evaluate((img: HTMLImageElement) => img.naturalWidth),
        ).toBeGreaterThan(0);
        for (const colorScheme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme });
          for (const width of [320, 390, 1280, 1200]) {
            await page.setViewportSize({ width, height: 800 });
            await checkLayout(page);
            const title = page.locator("header .brand bdi");
            expect(await title.innerText()).toBe(standardName);
            expect(
              await title.evaluate(
                (node) => node.scrollWidth <= node.clientWidth,
              ),
            ).toBe(true);
            const brand = await icon.boundingBox();
            const name = await account.boundingBox();
            if (!name || !brand) throw new Error("Missing approval header");
            expect(brand.x).toBe(
              await page
                .locator("header")
                .evaluate((node) =>
                  parseFloat(getComputedStyle(node).paddingLeft),
                ),
            );
            if (width === 320) {
              const body = await page
                .locator("main.auth > .stack")
                .boundingBox();
              if (!body) throw new Error("Missing approval body");
              expect(brand.x).toBe(body.x);
              expect(name.x + name.width).toBeCloseTo(body.x + body.width, 0);
              expect(body.x).toBe(20);
            }
            expect(name.x).toBeGreaterThan(width / 2);
            expect(name.x + name.width).toBeLessThanOrEqual(width);
          }
        }
        if (process.env.CI && locale === "ja") {
          await page.setViewportSize({ width: 320, height: 800 });
          await annotate("Remote MCP permissions before approval", {
            contentType: "image/png",
            body: await page.screenshot({ fullPage: true }),
          });
        }
        if (locale === "ja")
          expect(await page.locator("main").innerText()).toContain(
            "Permission testがLaTeX Rendererへの",
          );
        await checkPermissions(page, locale, selectFonts);
      }

      // Another tab signed in as a different user after this form was opened.
      const secondName = "Second <em>account</em> & team";
      database.users.insertInvitation({
        id: "user_second",
        email: "second@example.test",
        displayName: secondName,
        role: "user",
        createdBy: "test",
        timestamp: new Date().toISOString(),
      });
      await browserAuth.createPasswordCredential({
        userId: "user_second",
        loginName: "second-user",
        password,
      });
      const second = await browserAuth.loginPassword({
        loginName: "second-user",
        password,
        ipAddress: "127.0.0.1",
        request: new Request(origin, {
          method: "POST",
          headers: { Origin: origin },
        }),
      });
      await page.context().addCookies([
        {
          name: SESSION_COOKIE,
          value: second.token,
          url: origin,
          secure: true,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      const [rejected] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            response.url() === origin + "/oauth/authorize",
        ),
        page.locator("button[value=approve]").click(),
      ]);
      expect(rejected.status()).toBe(403);
      expect(await rejected.json()).toMatchObject({
        error_description: "Authorization confirmation expired",
      });
      await page.goto(authorize);
      await page.setViewportSize({ width: 320, height: 800 });
      expect(await account.innerText()).toBe(secondName);
      expect(
        await account.evaluate((node) => ({
          truncated: node.scrollWidth > node.clientWidth,
          overflow: getComputedStyle(node).textOverflow,
          full: node.textContent,
        })),
      ).toEqual({ truncated: false, overflow: "clip", full: secondName });
      expect(await account.locator("*").count()).toBe(0);
      expect(await page.locator("header").innerText()).not.toContain(
        "Relay user",
      );
      await checkConsentLayout(page);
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
