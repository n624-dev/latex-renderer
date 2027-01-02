import { brandContext } from "../../apps/admin-web/src/branding.js";
import type { Brand } from "@latex-renderer/shared";
import { once } from "node:events";
import { createServer } from "node:http";
import type { DisplayLocale } from "../../packages/shared/src/locale.js";
import type { Browser, BrowserContextOptions, Route } from "playwright";
import { expect } from "vitest";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import {
  holdResponse,
  newTestPage,
  routeConnectionCheck,
} from "./browser-engine.js";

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
  brand?: () => Brand,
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
    const serve = () =>
      web.request(request.url(), { headers: request.headers() });
    const response = await (brand ? brandContext.run(brand(), serve) : serve());
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await routeConnectionCheck(page, pageOrigin);
  return page;
}

// Delay bytes on a real connection. Holding a Playwright interception open
// can also suspend unrelated resources and rendering in WebKit.
export async function openSlowScriptPage(
  browser: Browser,
  asset: "site" | "controller",
  locale: "en" | "ja",
  mismatch = false,
) {
  const hold = holdResponse();
  const reads = { session: 0, profile: 0, held: 0 };
  const server = createServer((request, outgoing) => {
    const serve = () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const path = url.pathname;
      if (path === "/auth/session") {
        reads.session++;
        return Response.json({ csrfToken: "fixture" });
      }
      if (path.endsWith("/api/v1/me")) {
        reads.profile++;
        return Response.json({ userId: "first", role: "owner", isAdmin: true });
      }
      if (path === "/auth/config")
        return Response.json({
          backend: "native",
          methods: [{ id: "password" }],
        });
      if (path.includes("/api/v1/"))
        return Response.json({ items: [], nextCursor: null });
      return web.request(url, { headers: { "Accept-Language": locale } });
    };
    void Promise.resolve(serve())
      .then(async (response) => {
        const path = request.url ?? "";
        const selected =
          asset === "site"
            ? path.includes("/assets/site.js?")
            : /\/assets\/(app|admin|render)\.js\?/.test(path);
        const delay = selected && !reads.held;
        const body =
          delay && mismatch
            ? Buffer.from(
                'document.documentElement.dataset.wrongRelease = "yes";',
              )
            : Buffer.from(await response.arrayBuffer());
        outgoing.writeHead(response.status, {
          ...Object.fromEntries(response.headers),
          "cache-control": "no-store",
          "content-length": body.length,
        });
        if (delay) {
          reads.held++;
          outgoing.write(body.subarray(0, 1));
          await hold.wait;
        }
        outgoing.end(delay ? body.subarray(1) : body);
      })
      .catch(() => outgoing.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No script fixture listener");
  const base = `http://127.0.0.1:${address.port}`;
  const close = () => {
    hold.release();
    server.close();
    server.closeAllConnections();
  };
  const page = await newTestPage(browser, {
    locale,
    reducedMotion: "reduce",
    viewport: { width: 390, height: 844 },
  }).catch((error: unknown) => {
    close();
    throw error;
  });
  page.once("close", close);
  return { page, base, reads, release: hold.release };
}
