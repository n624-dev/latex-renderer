import { aiMessages } from "@latex-renderer/shared/ai-messages";
import { once } from "node:events";
import { createServer } from "node:http";
import { startGatewayFixture } from "../helpers/gateway-screen.js";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
import { expect, it } from "vitest";
import { checkConsentLayout } from "../helpers/browser-layout.js";

it.each([
  ["127.0.0.1", "deny"],
  ["localhost", "deny"],
  ["[::1]", "deny"],
  ["[::1]", "approve"],
] as const)(
  "delivers a consent decision to %s under the gateway form policy (%s)",
  async (host, decision) => {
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
      });
      await page.goto(fixture.authorize(callback));
      if (decision === "approve") {
        const input = page.getByLabel("Your LaTeX Renderer address");
        expect(await page.locator("details").getAttribute("open")).toBeNull();
        expect(await page.locator("button[value=pair]").isVisible()).toBe(
          false,
        );
        expect(
          await page.locator("button[value=deny]").getAttribute("class"),
        ).toBe("quiet");
        expect(await page.locator("form button").first().innerText()).toBe(
          "Continue",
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
        await page.locator("summary").click();
        await checkConsentLayout(page);
        await page.locator('button[value="pair"]').click();
        const code = await page.locator(".code").innerText();
        expect(await page.locator(".code + p").innerText()).toMatch(
          /AI connections.*\/oauth\/relay/,
        );
        expect(code).toMatch(/^\d{8}$/);
        expect(await page.locator(".code span").innerText()).toBe(
          code.slice(4),
        );
        expect(await page.locator("time").innerText()).toBe("5 minutes");
        expect(await page.locator("time").getAttribute("datetime")).toMatch(
          /Z$/,
        );
        await checkConsentLayout(page);
        fixture.approve(code);
        await page.locator('button[value="status"]').click();
        expect(await page.locator("button[value=approve]").innerText()).toBe(
          "Allow connection",
        );
        expect(await page.locator("dd").allTextContents()).toContain(
          "Signed-in account local-user",
        );
        expect(await page.locator("dd small bdi").innerText()).toBe(
          "local-user",
        );
        expect(await page.locator("main br").count()).toBe(0);
        const permissions = page.locator("ul.permissions");
        expect(await permissions.locator("li span").allTextContents()).toEqual([
          aiMessages.en.readScope,
          aiMessages.en.renderScope,
        ]);
        expect(await permissions.locator("small").allTextContents()).toEqual([
          aiMessages.en.readHint,
          aiMessages.en.renderHint,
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
          expect.arrayContaining([
            "Status",
            "Last successful contact",
            "Permissions",
          ]),
        );
        expect(await connection.innerText()).not.toContain(" · ");
        expect(
          await connection.locator(".permissions li").allTextContents(),
        ).toEqual([aiMessages.en.readScope, aiMessages.en.renderScope]);
        await checkConsentLayout(page);
        const disconnect = connection.locator("button[value=disconnect]");
        expect(await disconnect.isVisible()).toBe(false);
        await connection.locator("summary").click();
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
