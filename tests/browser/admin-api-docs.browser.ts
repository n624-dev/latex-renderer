import { afterAll, beforeAll, expect, it } from "vitest";
import type { Browser } from "playwright";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import { launchTestBrowser } from "../helpers/browser-engine.js";
import { accessibilityViolations } from "../helpers/accessibility.js";
import { siteCatalog } from "../../apps/admin-web/src/site-messages.js";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});

it.each(["en", "ja"] as const)(
  "searches and copies on a 320px screen in %s",
  async (locale) => {
    const page = await openAdminPage(
      browser,
      locale,
      (route) => route.fulfill({ json: { items: [] } }),
      { viewport: { width: 320, height: 760 } },
    );
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: (value: string) => {
              document.body.dataset.copied = value;
              return Promise.resolve();
            },
          },
        });
      });
      await page.goto(origin + "/admin/docs/?locale=" + locale);
      await page.locator("[data-account]").waitFor({ state: "attached" });
      await expect
        .poll(() => page.locator("[data-account][hidden]").count())
        .toBe(0);
      const main = page.locator("main");
      const group = main.locator("#api-operations details");
      expect(await group.count()).toBeGreaterThan(1);
      expect(await main.locator("details[open]").count()).toBe(0);
      const search = main.getByRole("searchbox", {
        name: adminCatalog(locale).search,
      });
      const rows = main.locator("#api-operations tbody tr:visible");
      for (const query of [
        "SYSTEM STATUS",
        "/system/status",
        adminCatalog(locale).systemStatus,
      ]) {
        await search.fill(query);
        expect(await rows.count()).toBe(1);
        expect(await rows.textContent()).toContain(
          "GET /admin/api/v1/system/status",
        );
      }
      await search.fill("Idempotency-Key");
      const request = rows.first();
      for (const width of [1280, 320]) {
        await page.setViewportSize({ width, height: 760 });
        expect(
          await request.locator('td[data-label="HTTP"]').innerText(),
        ).not.toContain("Idempotency-Key");
        expect(
          await request.locator("td").nth(3).getAttribute("data-label"),
        ).toBe(adminCatalog(locale).httpHeaders);
        expect(await request.locator("td").nth(3).textContent()).toContain(
          "Idempotency-Key",
        );
        expect(
          await request.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
      }
      await search.fill("admin:tex-environment:write");
      expect(await rows.count()).toBeGreaterThan(1);
      expect(await main.locator("details[open]").count()).toBe(1);
      expect(await accessibilityViolations(page)).toEqual([]);
      await search.fill("no-such-operation");
      expect(await main.locator("details:visible").count()).toBe(0);
      expect(await main.locator("output").textContent()).toContain("0");
      await search.clear();
      expect(await main.locator("details[open]").count()).toBe(0);
      const examples = main.locator(".code-block");
      expect(await examples.count()).toBe(3);
      for (const [i, expected] of [
        "n624-latex admin auth login --api-key-stdin",
        "n624-latex admin system status",
        origin + "/admin/api/v1/system/status",
      ].entries()) {
        const block = examples.nth(i);
        const value = await block.locator("code").textContent();
        expect(value).toContain(expected);
        if (i !== 1) expect(value).toContain("read -rs");
        if (i === 2) expect(value).toContain("curl --header @-");
        const button = block.getByRole("button", {
          name: siteCatalog(locale).copy,
        });
        await button.click();
        expect(await page.locator("body").getAttribute("data-copied")).toBe(
          value,
        );
      }
      await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
      expect(await main.locator("details:not([open])").count()).toBe(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(320);
      await page.emulateMedia({ media: "print" });
      expect(await main.locator(".code-copy").first().isVisible()).toBe(false);
      expect(await rows.count()).toBeGreaterThan(50);
      await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
      expect(await main.locator("details[open]").count()).toBe(0);
      expect(await page.locator("#session-error").textContent()).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  30000,
);
