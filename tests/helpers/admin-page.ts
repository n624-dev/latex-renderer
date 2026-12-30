import type { DisplayLocale } from "../../packages/shared/src/locale.js";
import type { Browser, BrowserContextOptions, Route } from "playwright";
import { expect } from "vitest";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import { newTestPage, routeConnectionCheck } from "./browser-engine.js";

export const origin = "https://renderer.invalid";
const empty = new Uint8Array();
const web = createWebApp({
  version: "1.0.0",
  archiveName: "fixture.zip",
  manifest: empty,
  installer: empty,
  uninstaller: empty,
  commonInstaller: empty,
  commonUninstaller: empty,
  archive: empty,
  gatewayOpenApi: empty,
  rendererOpenApi: empty,
  adminOpenApi: empty,
});

/** Serves the real administration pages; `api` answers their API requests. */
export async function openAdminPage(
  browser: Browser | undefined,
  locale: DisplayLocale,
  api: (route: Route, path: string) => Promise<void> | undefined,
  options: BrowserContextOptions = {},
) {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser, {
    viewport: { width: 390, height: 844 },
    ...options,
  });
  const pageOrigin = options.baseURL ? new URL(options.baseURL).origin : origin;
  await page.route(pageOrigin + "/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/auth/session")
      return route.fulfill({ json: { csrfToken: "fixture-csrf" } });
    if (path === "/admin/api/v1/me")
      return route.fulfill({
        json: { role: "owner", userId: "user_owner", displayLocale: locale },
      });
    if (path.startsWith("/admin/api/v1/")) {
      if (request.method() === "POST")
        expect(request.headers()["x-csrf-token"]).toBe("fixture-csrf");
      const handled = api(route, path);
      if (handled) return handled;
    }
    const response = await web.request(request.url(), {
      headers: request.headers(),
    });
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await routeConnectionCheck(page, pageOrigin);
  return page;
}
