import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import {
  triggerRefreshAndWaitForBody,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";

const origin = "http://127.0.0.1:43171";
let app: ReturnType<
  typeof import("../../apps/admin-web/src/app.js").createWebApp
>;

let browser: Browser | undefined;

beforeAll(async () => {
  const appPath = new URL("../../apps/admin-web/dist/app.js", import.meta.url)
    .href;
  const { createWebApp } = (await import(
    appPath
  )) as typeof import("../../apps/admin-web/src/app.js");
  app = createWebApp({
    archive: new Uint8Array(),
    archiveName: "test.zip",
    version: "1.0.0",
  } as ClientDistribution);
  browser = await launchTestBrowser();
});

afterAll(async () => {
  await browser?.close();
});

async function openPage(
  locale: string,
  account: { language: string | null } = { language: null },
) {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser, {
    locale,
    viewport: { width: 375, height: 800 },
  });
  await page.route(origin + "/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    switch (url.pathname) {
      case "/app/assets/app.js": {
        const asset = await app.request(url.pathname + url.search);
        return route.fulfill({
          status: asset.status,
          headers: Object.fromEntries(asset.headers),
          body: await asset.text(),
        });
      }
      case "/auth/config":
        return route.fulfill({
          json: { methods: [{ id: "password" }], backend: "native" },
        });
      case "/auth/session":
        return route.fulfill({ json: { csrfToken: "test-csrf" } });
      case "/app/api/v1/me":
        return route.fulfill({
          json: {
            isAdmin: false,
            displayLocale: account.language,
            resolvedDisplayLocale: account.language ?? "en",
          },
        });
      case "/app/api/v1/me/locale":
        expect(request.method()).toBe("PATCH");
        expect(request.headers()["x-csrf-token"]).toBe("test-csrf");
        account.language = (
          request.postDataJSON() as { locale: string }
        ).locale;
        return route.fulfill({ json: { displayLocale: account.language } });
      case "/app/api/v1/projects":
        return route.fulfill({ json: { items: [], hasMore: false } });
    }
    const response = await app.request(request.url(), {
      headers: await request.allHeaders(),
      redirect: "manual",
    });
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  return page;
}

describe("Display language in the browser", () => {
  it("keeps the phone menu usable with a keyboard and saves the chosen theme", async () => {
    const page = await openPage("en");
    try {
      await page.setViewportSize({ width: 375, height: 440 });
      await page.goto(origin + "/en/docs/web/");
      const trigger = page.locator(".top .menu > summary");
      await trigger.focus();
      await page.keyboard.press("Enter");
      const dark = page.locator('[data-theme-set="dark"]');
      await dark.click();
      expect(await dark.getAttribute("aria-pressed")).toBe("true");
      await dark.focus();
      await page.keyboard.press("Escape");
      expect(
        await trigger.evaluate((el) => el === document.activeElement),
      ).toBe(true);
      expect(await page.locator(".menu[open]").count()).toBe(0);
      await page.reload();
      expect(await page.locator("html").getAttribute("data-theme")).toBe(
        "dark",
      );
      await trigger.click();
      await page.locator('[data-theme-set="system"]').click();
      expect(await page.locator("html").getAttribute("data-theme")).toBeNull();
    } finally {
      await page.close();
    }
  });
  it("switches guide language, follows legacy fragments and searches in the selected language", async () => {
    const page = await openPage("fr");
    try {
      await page.goto(origin + "/en/docs/web/#edit-a-project");
      expect(await page.locator("#edit-a-project").count()).toBe(1);
      await page.locator(".top .menu > summary").click();
      await page.locator(".language-picker summary").click();
      await page.locator(".language-picker a[lang=fr]").click();
      expect(new URL(page.url()).pathname).toBe("/fr/docs/web/");
      expect(await page.locator("html").getAttribute("lang")).toBe("fr");
      await page.locator(".top .menu > summary").click();
      await page.locator("#docs-search").fill("PDF");
      await page.locator("#docs-search-results a").first().waitFor();
      expect(
        await page
          .locator("#docs-search-results a")
          .first()
          .getAttribute("href"),
      ).toMatch(/^\/fr\/docs\//);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(375);
    } finally {
      await page.close();
    }
  });

  it("falls back to English and applies an account language in a second browser", async () => {
    const account: { language: string | null } = { language: null };
    const first = await openPage("ar", account);
    try {
      await first.goto(origin + "/");
      expect(await first.locator("html").getAttribute("lang")).toBe("en");
      await first.goto(origin + "/app/projects/");
      await first.getByText("No projects yet.", { exact: true }).waitFor();
      await first.locator(".top .menu > summary").click();
      await first.locator(".language-picker summary").click();
      await first.locator(".language-picker a[lang=de]").click();
      await first.waitForFunction(
        () => document.documentElement.lang === "de",
        undefined,
        { timeout: 7_000 },
      );
      await first.waitForURL(origin + "/app/projects/", { timeout: 7_000 });
      expect(account.language).toBe("de");
      expect(await first.locator("html").getAttribute("lang")).toBe("de");
    } finally {
      await first.close();
    }
    const second = await openPage("ja", account);
    try {
      await second.addInitScript(() => {
        Object.defineProperty(document, "cookie", {
          get: () => "",
          set: () => {},
        });
      });
      await second.goto(origin + "/app/projects/");
      await second.waitForFunction(
        () => document.documentElement.lang === "de",
        undefined,
        { timeout: 7_000 },
      );
      expect(await second.locator("h1").textContent()).toBe("Projekte");
      await second.goto(origin + "/app/projects/?locale=fr");
      await second.waitForURL(origin + "/app/projects/", { timeout: 7_000 });
      expect(await second.locator("html").getAttribute("lang")).toBe("fr");
      expect(account.language).toBe("de");
    } finally {
      await second.close();
    }
  });
});

it("keeps public links, direct downloads and the way home usable on a phone", async () => {
  const page = await openPage("de");
  try {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(origin + "/de/");
    expect(await page.locator(".defs dt a").count()).toBe(4);
    expect(await page.locator("main .primary").getAttribute("href")).toBe(
      "/app/",
    );
    await page.locator('main a[href="/de/downloads/"]').click();
    await page.waitForURL(origin + "/de/downloads/");
    expect(await page.locator("tbody tr").count()).toBe(4);
    expect(await page.locator('main a[href*="/mcpb/"]').count()).toBe(0);
    await page.locator("main summary").click();
    await page.locator('a[href="/downloads/client/uninstall.mjs"]').waitFor();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const response = await page.goto(origin + "/missing/?locale=de");
    expect(response?.status()).toBe(404);
    await page.locator(".back-home a").click();
    await page.waitForURL(origin + "/de/");
  } finally {
    await page.close();
  }
});

it("retains selected service text and menu focus across changes, loss and recovery", async () => {
  const page = await openPage("en");
  try {
    let rendering = true,
      fail = false;
    await page.route(origin + "/status/", (route) => {
      if (route.request().headers()["x-background-refresh"] !== "1")
        return route.fallback();
      return fail
        ? route.fulfill({ status: 503 })
        : route.fulfill({
            json: {
              api: true,
              apiIdle: false,
              rendering,
              downloads: true,
              checkedAt: "2099-12-25T05:42:05Z",
            },
          });
    });
    const refresh = async () => {
      const response = page.waitForResponse(
        (r) => r.request().headers()["x-background-refresh"] === "1",
      );
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await (await response).finished();
    };
    await page.goto(origin + "/status/?locale=en");
    const title = page.locator(".lead-state strong");
    await expect
      .poll(() => title.textContent())
      .toBe("All services operational");
    await page
      .locator("[data-status-labels] time[datetime='2099-12-25T05:42:05Z']")
      .waitFor({ state: "attached" });
    await title.evaluate((el) => getSelection()?.selectAllChildren(el));
    rendering = false;
    await triggerRefreshAndWaitForBody(page, "/status/", "visibilitychange");
    expect(await page.evaluate(() => getSelection()?.toString())).toBe(
      "All services operational",
    );
    await page.evaluate(() => getSelection()?.removeAllRanges());
    const trigger = page.locator(".top .menu > summary");
    await trigger.focus();
    await trigger.press("Enter");
    await refresh();
    await expect
      .poll(() => title.textContent())
      .toBe("Conversion may be unavailable");
    fail = true;
    await refresh();
    await page.locator(".livebar.stale").waitFor({ state: "attached" });
    await refresh();
    await expect
      .poll(() => page.locator(".livebar").textContent())
      .toContain("Connection lost");
    expect(await title.textContent()).toBe("Conversion may be unavailable");
    fail = false;
    rendering = true;
    await refresh();
    await expect
      .poll(() => page.locator(".livebar").textContent())
      .toBe("Reconnected");
    expect(await title.textContent()).toBe("All services operational");
    expect(
      await trigger.evaluate(
        (el) =>
          el === document.activeElement &&
          el.parentElement?.hasAttribute("open"),
      ),
    ).toBe(true);
  } finally {
    await page.close();
  }
});
