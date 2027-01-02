import { localizedAppScript } from "../../apps/admin-web/src/assets/localized-app-script.js";
import { appRenderPage } from "../../apps/admin-web/src/templates-app.js";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
import { routeWebFonts } from "../helpers/browser-web-fonts.js";
import { styles } from "../../apps/admin-web/src/assets/styles.js";
import { readBrowserAsset } from "../../apps/admin-web/src/browser-assets.js";
import { zipStoredFiles } from "../../apps/admin-web/src/browser/render/zip-writer.js";

// Exercise the browser asset built for distribution.
const origin = "https://renderer.invalid";
const sourceId = `source_${"a".repeat(32)}`;
let browser: Browser | undefined;
const pages: Page[] = [];
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.close()));
});
afterAll(async () => {
  await browser?.close();
});

it.each([true, false])(
  "restores every input after a shared Source batch (reservation failure: %s)",
  async (failSource) => {
    if (!browser) throw new Error("Browser not started");
    const page = await newTestPage(browser, {
      viewport: { width: 390, height: 844 },
    });
    page.setDefaultTimeout(5_000);
    pages.push(page);
    const errors: string[] = [];
    let reservations = 0,
      jobs = 0;
    const keys = new Set<string | undefined>();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/favicon.ico")
        return route.fulfill({ status: 204 });
      if (url.pathname === "/app/")
        return route.fulfill({
          contentType: "text/html",
          body: appRenderPage(),
        });
      if (
        url.pathname === "/admin/assets/styles.css" ||
        url.pathname === "/app/assets/styles.css"
      )
        return route.fulfill({ contentType: "text/css", body: styles });
      if (
        url.pathname === "/admin/assets/site.js" ||
        url.pathname === "/app/assets/site.js"
      )
        return route.fulfill({
          contentType: "application/javascript",
          body: readBrowserAsset("site"),
        });
      if (url.pathname === "/app/assets/app.js")
        return route.fulfill({
          contentType: "application/javascript",
          body: localizedAppScript("ja", "render"),
        });
      if (url.pathname === "/admin/api/v1/notifications")
        return route.fulfill({ json: { items: [] } });
      if (
        url.pathname === "/app/api/v1/jobs" ||
        url.pathname === "/app/api/v1/projects"
      )
        return route.fulfill({
          json: { items: [], hasMore: false, nextCursor: null },
        });
      if (url.pathname === "/app/api/v1/me")
        return route.fulfill({
          json: { role: "owner", userId: "user_fixture", isAdmin: true },
        });
      if (url.pathname === "/admin/api/v1/me")
        return route.fulfill({
          json: { role: "owner", userId: "user_fixture" },
        });
      if (url.pathname === "/auth/session")
        return route.fulfill({ json: { csrfToken: "fixture-csrf" } });
      if (url.pathname === "/app/api/v1/environment")
        return route.fulfill({ json: { engines: ["lualatex"] } });
      if (url.pathname.endsWith("/render-targets"))
        return route.fulfill({
          json: {
            items: [
              {
                apiKeyId: "key_fixture",
                apiKeyName: "Fixture",
                serviceAccountId: "sa_fixture",
                serviceAccountName: "Fixture",
                userId: "user_fixture",
                userLabel: "Fixture",
              },
            ],
          },
        });
      if (url.pathname.endsWith("/source-tickets")) {
        reservations++;
        keys.add(request.headers()["idempotency-key"]);
        return route.fulfill(
          failSource && reservations <= 4
            ? {
                status: 503,
                json: {
                  error: {
                    code: "MAINTENANCE",
                    message: "Fixture reservation failure",
                  },
                },
              }
            : {
                json: {
                  sourceId,
                  uploadRequired: true,
                  uploadTicket: "fixture-source-ticket",
                  uploadUrl: `${origin}/api/v1/sources/${sourceId}/content`,
                  expiresAt: "2099-01-01T00:00:00Z",
                },
              },
        );
      }
      if (request.method() === "PUT") return route.fulfill({ status: 204 });
      if (url.pathname.endsWith("/render-tickets")) {
        const jobId = `job_${String(++jobs).padStart(32, "0")}`;
        return route.fulfill({
          json: {
            jobId,
            jobTicket: "fixture-job-ticket",
            expiresAt: "2099-01-01T00:00:00Z",
          },
        });
      }
      if (/^\/api\/v1\/jobs\/job_[a-f0-9]{32}$/.test(url.pathname))
        return route.fulfill({
          json: {
            id: url.pathname.split("/").at(-1),
            status: "succeeded",
            errorCode: null,
            errorMessage: null,
            retentionExpiresAt: null,
            artifacts: [],
            previews: [],
          },
        });
      errors.push(`Unexpected fixture request ${url.pathname}`);
      return route.abort();
    });
    await routeWebFonts(page, origin);
    await page.goto(`${origin}/app/`);
    await page.locator("#app-files").waitFor();
    const document = Buffer.from(
      "\\documentclass{article}\\begin{document}Fixture\\end{document}",
    );
    await page.locator("#app-files").setInputFiles({
      name: "project.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(
        zipStoredFiles(
          ["a.tex", "b.tex"].map((name) => ({ name, bytes: document })),
        ),
      ),
    });
    await page.locator("#toggle-choices").click();
    await page.locator("#app-render-options > summary").click();
    await page.locator("#render-target").selectOption("key_fixture");
    await expect
      .poll(() => page.locator("#app-render-start").isEnabled())
      .toBe(true);
    await page.locator("#app-render-start").click();
    if (failSource) {
      // The shipped UI retries HTTP 503 four times (300 + 600 + 1200 ms).
      // Wait for that bounded retry path, not the default one-second poll.
      await expect
        .poll(() => page.locator("#render-items").innerText(), {
          timeout: 5_000,
        })
        .toContain("Fixture reservation failure");
      expect(reservations).toBe(4);
      await page.locator("#render-items button").first().click();
      await expect.poll(() => jobs).toBe(2);
      expect(reservations).toBe(5);
      expect(keys.size).toBe(1);
      expect(keys.has(undefined)).toBe(false);
    } else {
      // The click returns before the page sends its first request.
      await expect.poll(() => jobs).toBe(2);
      expect(reservations).toBe(1);
      await expect
        .poll(() => page.locator("#render-status").textContent())
        .toBe("すべての処理が終了しました。");
    }
    for (const selector of ["#app-files", "#app-directory", "#render-target"])
      await expect.poll(() => page.locator(selector).isEnabled()).toBe(true);
    await page.locator("[data-batch-reset]").click();
    await page.locator("#app-files").setInputFiles({
      name: "next.tex",
      mimeType: "application/x-tex",
      buffer: document,
    });
    await expect
      .poll(() => page.locator("#app-render-start").isEnabled())
      .toBe(true);
    expect(errors).toEqual([]);
  },
);
