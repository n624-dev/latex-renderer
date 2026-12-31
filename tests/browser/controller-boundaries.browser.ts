import { routes } from "../helpers/browser-screens.js";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import {
  holdResponse,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";

const origin = "http://127.0.0.1:43185";
const hostile = `"><img src=x onerror="window.injected=true"><script>window.injected=true</script>`;
const bytes = new Uint8Array();
const app = createWebApp({
  version: "1.0.0",
  archiveName: "test.zip",
  manifest: bytes,
  installer: bytes,
  uninstaller: bytes,
  commonInstaller: bytes,
  commonUninstaller: bytes,
  archive: bytes,
  gatewayOpenApi: bytes,
  rendererOpenApi: bytes,
  adminOpenApi: bytes,
});
let browser: Browser | undefined;

beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});

/** Serves the real pages, scripts and headers with a fixed API. */
async function openPage(
  api: Readonly<Record<string, { status?: number; json: unknown }>>,
) {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser);
  page.setDefaultTimeout(5000);
  const requests: string[] = [];
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy"))
      problems.push(message.text());
  });
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/auth/") || path.includes("/api/v1/")) {
      requests.push(`${request.method()} ${path}`);
      const reply = api[path];
      return route.fulfill(
        reply === undefined
          ? { status: 404, json: { error: { code: "NOT_FOUND" } } }
          : { status: reply.status ?? 200, json: reply.json },
      );
    }
    const response = await app.request(request.url(), { redirect: "manual" });
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  return { page, requests, problems };
}

const signedIn = {
  "/auth/session": { json: { csrfToken: "fixture-csrf" } },
  "/admin/api/v1/me": {
    json: { userId: "user_1", displayName: hostile, role: "owner" },
  },
  "/auth/config": {
    json: { backend: "native", methods: [{ id: "password" }] },
  },
};

const protectedPages = routes
  .map(({ path }) => path)
  .filter(
    (path) =>
      path.startsWith("/app/") ||
      (path.startsWith("/admin/") && path !== "/admin/docs/"),
  )
  .map((path) => path + (path.includes("?") ? "&" : "?") + "locale=en");

describe("Served browser controllers", () => {
  it.each([...protectedPages, "/admin/users/?locale=en&query=a%26b"])(
    "sends an expired session on %s to sign-in and back",
    async (path) => {
      const { page, requests, problems } = await openPage({
        "/auth/session": {
          status: 401,
          json: { error: { code: "UNAUTHENTICATED" } },
        },
      });
      try {
        await page.goto(origin + path);
        await page.waitForURL(
          (url) =>
            url.pathname === "/login/" &&
            url.searchParams.get("return_to") === path,
        );
        expect(requests.filter((entry) => entry.includes("/api/v1/"))).toEqual(
          [],
        );
        expect(problems).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );

  it.each(protectedPages)(
    "leaves loading on denial or failure at %s",
    async (path) => {
      const admin = path.startsWith("/admin/");
      const batch = path.startsWith("/admin/render/");
      const { page, requests, problems } = await openPage({
        "/auth/session": signedIn["/auth/session"],
      });
      try {
        for (const status of [403, 503]) {
          const message =
            status === 403 ? "Permission denied" : "Service unavailable";
          const gate = holdResponse();
          // A signed-in account can be refused by /me. Batch rendering checks
          // the session itself before exposing any render targets.
          const endpoint =
            status === 403 && !batch
              ? admin
                ? "/admin/api/v1/me"
                : "/app/api/v1/me"
              : "/auth/session";
          await page.route(
            origin + endpoint,
            async (route) => {
              await gate.wait;
              await route.fulfill({ status, json: { error: { message } } });
            },
            { times: 1 },
          );
          try {
            const response = await page.goto(origin + path);
            expect(await response?.text()).toContain(
              '<div id="session-content" hidden inert>',
            );
            expect(await page.locator("#session-pending").isVisible()).toBe(
              true,
            );
            expect(await page.locator("#main-content").isVisible()).toBe(false);
            expect(await page.getByRole("heading").count()).toBe(0);
            expect(await page.getByRole("navigation").count()).toBe(0);
            expect(await page.getByRole("button").count()).toBe(0);
            await page.keyboard.press("Tab");
            expect(await page.locator("#session-content :focus").count()).toBe(
              0,
            );
            if (batch) {
              expect(await page.locator("#render-target").isDisabled()).toBe(
                true,
              );
              expect(await page.locator("#start-render").isDisabled()).toBe(
                true,
              );
            } else {
              const loading = page.locator(
                "[data-app-loading], [data-admin-loading]",
              );
              const label = admin
                ? adminCatalog("en").loading2
                : appCatalog("en").loading;
              expect(await loading.allInnerTexts()).toEqual(
                path.startsWith("/app/sources/") ? [label, label] : [label],
              );
            }
          } finally {
            gate.release();
          }
          await page
            .locator("#error, #render-error, #app-error")
            .filter({ hasText: message })
            .waitFor();
          expect(await page.locator("#main-content").isVisible()).toBe(false);
          expect(
            await page
              .locator(
                "[data-app-loading], [data-admin-loading], [data-owner-only]:not([hidden])",
              )
              .count(),
          ).toBe(0);
          expect(
            await page
              .locator(
                "#content button:visible:enabled, #start-render:enabled, #app-render-start:enabled, #editor-build:enabled",
              )
              .count(),
          ).toBe(0);
        }
        expect(requests).toEqual(batch ? [] : ["GET /auth/session"]);
        expect(problems).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );

  it.each([401, 403, 503])(
    "keeps owner navigation private on the static API guide after HTTP %i",
    async (status) => {
      const unavailable = {
        status,
        json: { error: { message: "Unavailable" } },
      };
      const { page, requests, problems } = await openPage({
        "/auth/session": unavailable,
        "/admin/api/v1/me": unavailable,
        "/auth/config": signedIn["/auth/config"],
      });
      try {
        await page.goto(origin + "/admin/docs/?locale=en");
        await expect.poll(() => requests).toContain("GET /admin/api/v1/me");
        await page.locator(".top .menu > summary").waitFor();
        await page.locator(".top .menu > summary").press("Enter");
        expect(
          await page.locator("[data-owner-only]:not([hidden])").count(),
        ).toBe(0);
        await page.locator("[data-session-logout]").click();
        if (status === 401) await page.waitForURL(origin + "/login/");
        else await page.locator("#session-error:not(:empty)").waitFor();
        expect(requests).not.toContain("POST /auth/logout");
        expect(problems).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );

  it("shows hostile list values as text under the shipped policy", async () => {
    const { page, problems } = await openPage({
      ...signedIn,
      "/admin/api/v1/users": {
        json: {
          items: [
            {
              id: hostile,
              email: hostile,
              display_name: hostile,
              role: "user",
              status: "active",
              last_login_at: null,
              credential: null,
            },
          ],
          nextCursor: hostile,
        },
      },
    });
    try {
      await page.goto(`${origin}/admin/users/?locale=en`);
      await page
        .getByRole("cell", { name: hostile, exact: true })
        .first()
        .waitFor();
      expect(await page.locator("#content img, #content script").count()).toBe(
        0,
      );
      expect(await page.locator("#identity").textContent()).toContain(hostile);
      expect(await page.evaluate(() => Reflect.has(window, "injected"))).toBe(
        false,
      );
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it.each([
    ["/admin/users/", "/admin/api/v1/users"],
    ["/admin/jobs/", "/admin/api/v1/jobs"],
    ["/admin/sources/", "/admin/api/v1/sources"],
  ])("reports a malformed list on %s", async (path, endpoint) => {
    const { page, problems } = await openPage({
      ...signedIn,
      [endpoint]: { json: { items: [{ id: 1 }], nextCursor: null } },
    });
    try {
      await page.goto(`${origin}${path}?locale=en`);
      await expect
        .poll(() => page.locator("#error").textContent())
        .toBe(adminCatalog("en").theServerReturnedAnInvalidResponse);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
