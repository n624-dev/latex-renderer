import { checkScreenSpacing } from "../helpers/browser-layout.js";
import { startClientFixture } from "../helpers/client-screen.js";
import { clientSetupTrace } from "../helpers/client-setup-trace.js";
import type { Browser, Request, Response } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  browserSettings,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";
import { createSetupWebServer } from "../../packages/setup-web/src/index.js";
import { clientSetupMessages } from "../../packages/setup-web/src/messages.js";

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});

it("translates the missing setup token notice when the language changes", async () => {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser, { locale: "ja-JP" });
  const web = await createSetupWebServer();
  try {
    await page.goto(web.origin);
    const notice = page.locator("#connection.error");
    expect(await notice.textContent()).toBe(
      clientSetupMessages("ja").tokenMissing,
    );
    await page.locator("header details.menu summary").click();
    await page.locator("header select").selectOption("en");
    await page.locator('html[lang="en"]').waitFor();
    expect(await notice.textContent()).toBe(
      clientSetupMessages("en").tokenMissing,
    );
    expect(await page.locator("#connection + code").count()).toBe(1);
  } finally {
    await Promise.all([page.close(), web.close()]);
  }
});

it.each([
  { width: 320, packageManager: undefined },
  { width: 390, packageManager: undefined },
  { width: 768, packageManager: undefined },
  { width: 1200, packageManager: undefined },
  { width: 768, packageManager: "apt" as const },
])(
  "shows diagnostics at $width px with package manager $packageManager",
  async ({ width, packageManager }) => {
    if (!browser) throw new Error("Browser not started");
    const page = await newTestPage(browser, {
      locale: "ja-JP",
      viewport: { width, height: 844 },
    });
    const web = await startClientFixture(packageManager, "both");
    const requests = new Map<string, Request>();
    const responses = new Map<string, Response>();
    const trace = clientSetupTrace();
    page.on("request", (request) => {
      const pathname = new URL(request.url()).pathname;
      requests.set(pathname, request);
      trace.start(request, pathname);
    });
    page.on("response", (response) => {
      responses.set(new URL(response.url()).pathname, response);
      trace.respond(response.request(), response.status());
    });
    page.on("requestfinished", (request) => trace.end(request, "finished"));
    page.on("requestfailed", (request) => trace.end(request, "failed"));
    page.on("domcontentloaded", () => trace.domContentLoaded());
    page.on("load", () => trace.load());
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      const navigation = await page.goto(web.bootstrapUrl);
      await page.waitForFunction(() =>
        document
          .querySelector("#status-summary")
          ?.textContent.includes("要確認"),
      );
      await checkScreenSpacing(page);
      expect(page.url()).toBe(`${web.origin}/`);
      const controller = responses.get("/assets/setup.js");
      expect(controller?.status()).toBe(200);
      expect(controller?.request().resourceType()).toBe("script");
      expect(controller?.headers()["cache-control"]).toContain("no-store");
      const policy = controller?.headers()["content-security-policy"];
      expect(policy).toContain("script-src 'self'");
      expect(policy).toBe(navigation?.headers()["content-security-policy"]);
      const bootstrap = requests.get("/api/session");
      expect(bootstrap?.method()).toBe("POST");
      expect(bootstrap?.postDataJSON()).toEqual({
        bootstrapToken: new URL(web.bootstrapUrl).hash.slice(1),
      });
      expect(await bootstrap?.allHeaders()).not.toHaveProperty("authorization");
      if (packageManager === "apt") {
        expect(
          await page
            .locator("#skill-target, #mcp-target, #repair, #update")
            .count(),
        ).toBe(0);
      } else {
        expect(await page.locator("#repair").innerText()).toBe(
          "選んだ連携を設定",
        );
        expect(await page.locator("#update").innerText()).toBe(
          "クライアントを更新",
        );
        expect(await page.locator("#skill-target").inputValue()).toBe("both");
        expect(await page.locator("#mcp-target").inputValue()).toBe("none");
      }
      expect(
        await page
          .getByRole("heading", { name: "AI連携", exact: true })
          .isVisible(),
      ).toBe(true);
      const key = page.locator("#api-key");
      const toggle = page.locator('button[aria-controls="api-key"]');
      expect(await key.getAttribute("type")).toBe("password");
      expect(await toggle.getAttribute("aria-label")).toBe(
        clientSetupMessages("ja").showKey,
      );
      await key.fill("fixture-client-key");
      await toggle.click();
      expect(await key.getAttribute("type")).toBe("text");
      expect(await key.inputValue()).toBe("fixture-client-key");
      expect(await toggle.getAttribute("aria-label")).toBe(
        clientSetupMessages("ja").hideKey,
      );
      expect(await toggle.locator("svg.lucide-eye-off").count()).toBe(1);
      await toggle.click();
      expect(await key.getAttribute("type")).toBe("password");
      expect(requests.has("/api/auth")).toBe(false);
      await key.fill("");
      expect(await page.locator("#status").isVisible()).toBe(false);
      expect(await page.locator("#status-summary").textContent()).toContain(
        "注意",
      );
      expect(
        await page.locator("#status-summary dl dd").allTextContents(),
      ).toEqual(["work", "https://work.example"]);
      expect(await page.locator("#status-summary").textContent()).not.toContain(
        " · ",
      );
      expect(await page.locator(".eyebrow").count()).toBe(0);
      const row = page
        .locator("#status-summary tr")
        .filter({ hasText: "Fixture credential warning" });
      expect(await row.locator("td").first().innerText()).toBe("認証情報");
      await page.locator("#remove-key").click();
      await page.locator("#remove [value=cancel]").click();
      await page.locator("#remove").waitFor({ state: "hidden" });
      expect(requests.has("/api/auth/logout")).toBe(false);
      const sampleButton = page.locator("#sample");
      if (width === 390 && browserSettings().hasTouch) await sampleButton.tap();
      else await sampleButton.click();
      await page.waitForFunction(() =>
        document
          .querySelector("#result-summary")
          ?.textContent.includes("Fixture failure"),
      );
      const sample = requests.get("/api/sample-render");
      expect(sample?.method()).toBe("POST");
      expect(responses.get("/api/sample-render")?.status()).toBe(200);
      const sampleHeaders = await sample?.allHeaders();
      expect(sampleHeaders?.authorization).toMatch(
        /^Bearer [A-Za-z0-9_-]{43}$/,
      );
      expect(sampleHeaders?.["x-csrf-token"]).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(await page.locator("#result-summary").textContent()).toContain(
        "失敗",
      );
      expect(await page.locator("#result-summary b").count()).toBe(0);
      expect(await page.locator("#result").isVisible()).toBe(false);
      for (const zoom of ["1", "2"]) {
        await page.evaluate((value) => {
          document.documentElement.style.zoom = value;
        }, zoom);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
      }
      expect(errors).toEqual([]);
    } catch (error) {
      // Capture pending requests before closing the page can cancel them.
      console.error("Client setup navigation", trace.report());
      throw error;
    } finally {
      await Promise.all([page.close(), web.close()]);
    }
  },
);
