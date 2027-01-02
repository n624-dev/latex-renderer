import { aiMessages } from "@latex-renderer/shared/ai-messages";
import type { Page } from "playwright";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  openGatewayScreen,
  startGatewayFixture,
} from "../helpers/gateway-screen.js";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
import { expect, it } from "vitest";
import { browserMessages } from "../../apps/public-mcp-gateway/src/browser-messages.js";
import {
  checkConsentLayout,
  checkLayout,
  checkSingleLine,
  checkOrDivider,
  cssPixels,
} from "../helpers/browser-layout.js";

async function checkConnectionMethods(page: Page, locale: "ja" | "de") {
  const bounds = async (selector: string) => {
    const rect = await page.locator(selector).boundingBox();
    if (!rect) throw new Error("Hidden control " + selector);
    return rect;
  };
  const t = browserMessages[locale];
  const methods = page.locator(".connection-methods");
  const divider = methods.locator(".or");
  const input = page.locator("#renderer");
  const normalDesktop = new Map<string, { y: number; gap: number }>();
  for (const error of [false, true]) {
    if (error) {
      await input.fill("http://invalid.test/");
      await input.press("Enter");
      await page.locator("#address-error[role=alert]").waitFor();
      expect(await input.inputValue()).toBe("http://invalid.test/");
    }
    expect(await methods.locator("h2").allTextContents()).toEqual([
      t.byAddress,
      t.byCode,
    ]);
    expect(await page.locator("form button").allTextContents()).toEqual([
      t.continue,
      t.useCode,
      t.cancel,
    ]);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const width of [1200, 320]) {
        await page.setViewportSize({ width, height: 800 });
        await checkLayout(page);
        const logo = await bounds(
          "header .gateway-brand > svg[aria-hidden=true]",
        );
        expect([logo.width, logo.height]).toEqual([22, 22]);
        const hints = await methods
          .locator("#address-hint, section:last-child > p")
          .evaluateAll((nodes) =>
            nodes.map((el) => {
              const { fontSize, color } = getComputedStyle(el);
              return { fontSize, color };
            }),
          );
        expect(hints).toHaveLength(2);
        expect(hints[1]).toEqual(hints[0]);
        const [field, next, pair, cancel, row] = await Promise.all([
          bounds("#renderer"),
          bounds("button[value=https]"),
          bounds("button[value=pair]"),
          bounds("button[value=deny]"),
          bounds(".connection-methods"),
        ]);
        expect(next.width).toBeCloseTo(field.width, 0);
        expect(next.x).toBeCloseTo(field.x, 0);
        expect(next.y).toBeGreaterThan(field.y + field.height);
        expect(cancel.y).toBeGreaterThan(row.y + row.height);
        expect(cancel.x + cancel.width / 2).toBeCloseTo(
          row.x + row.width / 2,
          0,
        );
        if (width === 320) {
          expect(pair.y).toBeGreaterThan(next.y + next.height);
          await checkOrDivider(divider, t.or);
        } else {
          expect(pair.x).toBeGreaterThan(next.x + next.width);
          const hint = await bounds(
            ".connection-methods section:last-child > p",
          );
          const position = {
            y: cssPixels(pair.y),
            gap: cssPixels(pair.y - (hint.y + hint.height)),
          };
          if (error) {
            expect(position).toEqual(normalDesktop.get(colorScheme));
          } else {
            const inputGap = cssPixels(next.y - (field.y + field.height));
            expect(inputGap).toBeCloseTo(12, 1);
            expect(position.gap).toBeCloseTo(inputGap, 1);
            normalDesktop.set(colorScheme, position);
          }
          expect(
            await divider.evaluate((el) => [
              getComputedStyle(el).borderLeftWidth,
              getComputedStyle(el).fontSize,
            ]),
          ).toEqual(["1px", "0px"]);
          const line = await bounds(".connection-methods .or");
          expect(line.x).toBeGreaterThan(next.x + next.width);
          expect(line.x).toBeLessThan(pair.x);
          expect(line.height).toBeCloseTo(row.height, 0);
        }
        const colors = await page
          .locator("form button")
          .evaluateAll((nodes) =>
            nodes.map((el) => getComputedStyle(el).backgroundColor),
          );
        expect(colors[0]).toBe(
          colorScheme === "dark" ? "rgb(4, 94, 222)" : "rgb(5, 109, 255)",
        );
        expect(colors.slice(1)).not.toContain(colors[0]);
      }
    }
  }
}

it.each(["ja", "en"] as const)(
  "shows the private font grant selected on the Renderer without another checkbox in %s",
  async (locale) => {
    const browser = await launchTestBrowser();
    try {
      const page = await newTestPage(browser, {
        ignoreHTTPSErrors: true,
        javaScriptEnabled: false,
        locale,
      });
      await openGatewayScreen(page, "approval", true);
      const t = aiMessages[locale];
      expect(
        await page.locator(".permissions li span").allTextContents(),
      ).toEqual([t.readScope, t.renderScope, t.prepareFontsScope]);
      expect(
        await page.locator(".permissions small").allTextContents(),
      ).toEqual([t.readHint, t.renderHint, t.prepareFontsReview]);
      expect(await page.locator("main").innerText()).not.toContain(
        t.prepareFontsHint,
      );
      expect(
        await page
          .locator("header .gateway-brand > svg[aria-hidden=true]")
          .isVisible(),
      ).toBe(true);
      if (locale === "ja") {
        await page.setViewportSize({ width: 1280, height: 850 });
        await checkSingleLine(page.getByText(t.requestedBy, { exact: true }));
      }
      expect(await page.getByRole("checkbox").count()).toBe(0);
      await checkConsentLayout(page);
    } finally {
      await browser.close();
    }
  },
);

it.each([
  ["127.0.0.1", "deny", "ja"],
  ["127.0.0.1", "deny", "de"],
  ["127.0.0.1", "deny", "en"],
  ["localhost", "deny", "en"],
  ["[::1]", "deny", "en"],
  ["127.0.0.1", "approve", "ja"],
  ["[::1]", "approve", "en"],
] as const)(
  "delivers a consent decision to %s under the gateway form policy (%s, %s)",
  async (host, decision, locale) => {
    const browser = await launchTestBrowser();
    const fixture = await startGatewayFixture(host);
    const { origin } = fixture;
    const callbackReferrers: (string | undefined)[] = [];
    const listener = createServer((request, response) => {
      // A later request such as /favicon.ico can refer to the callback page.
      if (!request.url?.startsWith("/callback?")) {
        response.writeHead(404).end();
        return;
      }
      callbackReferrers.push(request.headers.referer);
      response.end("Decision received");
    });
    try {
      listener.listen(0, host === "[::1]" ? "::1" : "127.0.0.1");
      await once(listener, "listening");
      const address = listener.address();
      if (!address || typeof address === "string")
        throw new Error("Missing local port");
      const callback = `http://${host}:${address.port}/callback`;
      const page = await newTestPage(browser, {
        ignoreHTTPSErrors: true,
        javaScriptEnabled: false,
        locale,
      });
      await page.goto(fixture.authorize(callback));
      const t = browserMessages[locale];
      if (locale !== "en" && decision === "deny") {
        await checkConnectionMethods(page, locale);
      }
      if (decision === "approve") {
        const input = page.getByLabel(t.httpsUrl);
        expect(await page.locator("details,summary").count()).toBe(0);
        expect(await page.locator("button[value=pair]").isVisible()).toBe(true);
        expect(
          await page.locator(".connection-methods h2").allTextContents(),
        ).toEqual([t.byAddress, t.byCode]);
        expect(
          await page.locator("button[value=deny]").getAttribute("class"),
        ).toBe("quiet");
        expect(await page.locator("form button").first().innerText()).toBe(
          t.continue,
        );
        await checkConsentLayout(page);
        await input.fill("http://latex.example.com/app/history/");
        await input.press("Enter");
        await page.locator("#address-error").waitFor();
        expect(await input.inputValue()).toBe(
          "http://latex.example.com/app/history/",
        );
        expect(await input.getAttribute("aria-invalid")).toBe("true");
        await input.press("End");
        expect(
          await input.evaluate((el) => getComputedStyle(el).outlineStyle),
        ).not.toBe("none");
        expect(await page.locator("details,summary").count()).toBe(0);
        expect(await page.locator("button[value=pair]").isVisible()).toBe(true);
        await checkConsentLayout(page);
        await page.locator('button[value="pair"]').click();
        const code = await page.locator(".code").innerText();
        expect(await page.locator(".code + p").innerText()).toBe(t.enterCode);
        expect(code).toMatch(/^\d{8}$/);
        expect(await page.locator(".code span").innerText()).toBe(
          code.slice(4),
        );
        expect(await page.locator("time").innerText()).toBe(
          locale === "ja" ? "5分" : "5 minutes",
        );
        expect(await page.locator("time").getAttribute("datetime")).toMatch(
          /Z$/,
        );
        await checkConsentLayout(page);
        fixture.approve(code);
        await page.locator('button[value="status"]').click();
        expect(await page.locator("button[value=approve]").innerText()).toBe(
          t.allowConnection,
        );
        expect(await page.locator("button[value=deny]").innerText()).toBe(
          t.denyConnection,
        );
        expect(await page.locator("main").innerText()).not.toContain(
          t.prepareFontsHint,
        );
        expect(await page.locator("dd").allTextContents()).toContain(
          t.signedInAccount + " local-user",
        );
        const ids = page.locator("dd details");
        expect(await ids.locator("summary").allTextContents()).toEqual([
          t.privateRenderer,
          t.signedInAccount,
        ]);
        for (const id of await ids.all()) {
          expect(await id.locator("small").isVisible()).toBe(false);
          await id.locator("summary").press("Enter");
          expect(await id.locator("small").isVisible()).toBe(true);
        }
        expect(await ids.first().locator("bdi").innerText()).toBe("instance");
        expect(await ids.last().locator("small bdi").innerText()).toBe(
          "local-user",
        );
        expect(await page.locator("main br").count()).toBe(0);
        const permissions = page.locator("ul.permissions");
        expect(await permissions.locator("li span").allTextContents()).toEqual([
          aiMessages[locale].readScope,
          aiMessages[locale].renderScope,
        ]);
        expect(await permissions.locator("small").allTextContents()).toEqual([
          aiMessages[locale].readHint,
          aiMessages[locale].renderHint,
        ]);
        expect(await page.getByRole("checkbox").count()).toBe(0);
        await checkConsentLayout(page);
      }
      await page
        .locator(`button[value="${decision}"]`)
        .click({ timeout: 5000 });
      await page.waitForURL((url) => url.href.startsWith(callback + "?"), {
        timeout: 5000,
      });
      expect(fixture.formOrigin()).toBe(origin);
      expect(callbackReferrers).toHaveLength(1);
      expect(callbackReferrers[0]).toBeUndefined();
      const params = new URL(page.url()).searchParams;
      if (decision === "approve") {
        expect(params.get("code")).toMatch(/^gateway_code_/);
        expect(params.has("error")).toBe(false);
      } else expect(params.get("error")).toBe("access_denied");
      expect(params.get("iss")).toBe(origin);
      expect(params.get("state")).toBe("consent");
      expect(await page.locator("body").textContent()).toContain(
        "Decision received",
      );
      if (decision === "approve") {
        await page.goto(origin + "/oauth/connection");
        const connection = page.locator("section.connection");
        expect(await connection.count()).toBe(1);
        const labels = await connection.locator("dt").allTextContents();
        expect(labels).toEqual(
          expect.arrayContaining([t.status, t.lastContact, t.permissions]),
        );
        expect(await connection.innerText()).not.toContain(" · ");
        expect(await connection.innerText()).not.toContain("local-user");
        expect(
          await connection.locator("dd details small").allTextContents(),
        ).toEqual(["instance", "local-user"]);
        expect(
          await connection.locator(".permissions li span").allTextContents(),
        ).toEqual([
          aiMessages[locale].readScope,
          aiMessages[locale].renderScope,
        ]);
        await checkConsentLayout(page);
        expect(
          await connection.locator(".permissions small").allTextContents(),
        ).toEqual([aiMessages[locale].readHint, aiMessages[locale].renderHint]);
        const disconnect = connection.locator("button[value=disconnect]");
        expect(await disconnect.isVisible()).toBe(false);
        await connection.locator("form summary").click();
        expect(await disconnect.isVisible()).toBe(true);
        await checkConsentLayout(page);
      }
    } finally {
      listener.closeAllConnections();
      listener.close();
      fixture.close();
      await browser.close();
    }
  },
);
