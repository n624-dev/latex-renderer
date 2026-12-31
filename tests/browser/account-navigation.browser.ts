import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import { holdResponse, launchTestBrowser } from "../helpers/browser-engine.js";

let browser: Browser;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser.close();
});

const name = "Alex Example";
const adminPages = ["/admin/users/", "/admin/render/", "/admin/notifications/"];

async function observeMenu(page: Page) {
  await page.addInitScript(() => {
    const owner = "[data-owner-only]";
    // Record even a temporary removal of hidden between animation frames.
    new MutationObserver((changes) => {
      if (
        changes.some(
          ({ target, oldValue }) =>
            target instanceof Element &&
            target.matches(owner) &&
            (oldValue === null || !target.hasAttribute("hidden")),
        )
      )
        document.documentElement.dataset.exposedOwner = "yes";
    }).observe(document, {
      subtree: true,
      attributeFilter: ["hidden"],
      attributeOldValue: true,
    });
    function firstFrame() {
      const top = document.querySelector(".top");
      if (
        !top?.getClientRects().length ||
        getComputedStyle(top).visibility !== "visible"
      ) {
        requestAnimationFrame(firstFrame);
        return;
      }
      document.documentElement.dataset.firstMenu = JSON.stringify({
        name: top.querySelector("[data-name]")?.textContent,
        backups: document.querySelectorAll("[data-owner-only]:not([hidden])")
          .length,
        admin: document.querySelectorAll(
          "#admin-link:not([hidden]), #admin-phone:not([hidden])",
        ).length,
      });
    }
    requestAnimationFrame(firstFrame);
  });
}

async function positions(page: Page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    return Array.from(
      document.querySelectorAll(
        ".top .menu > summary, [data-name], .top .btn, .top .tabs a, .top .item, .group a, .group h2, .menu-count",
      ),
    )
      .filter((node) => node.getClientRects().length)
      .map((node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [x, y, width, height];
      });
  });
}

for (const path of [...adminPages, "/admin/docs/", "/app/projects/"]) {
  const app = path.startsWith("/app/");
  const guide = path === "/admin/docs/";
  const history = path === "/admin/notifications/";
  for (const role of ["owner", app ? "user" : "admin"]) {
    it.each([360, 1440])(
      `shows the complete ${role} menu on ${path} at %ipx without moving links`,
      async (width) => {
        const page = await openAdminPage(
          browser,
          "de",
          (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
          { viewport: { width, height: 850 } },
        );
        const me = holdResponse(),
          content = holdResponse();
        const reads = { session: 0, me: 0, content: 0 };
        try {
          await observeMenu(page);
          await page.route("**/auth/session", (route) => {
            reads.session++;
            return route.fulfill({
              json: {
                authenticated: true,
                csrfToken: "fixture",
                user: { id: "first", role, displayName: "Earlier name" },
              },
            });
          });
          await page.route("**/auth/config", (route) =>
            route.fulfill({ json: { mode: "password" } }),
          );
          await page.route("**/app/api/v1/environment", (route) =>
            route.fulfill({ json: { engines: ["lualatex"] } }),
          );
          await page.route("**/admin/api/v1/system/status", (route) =>
            route.fulfill({ json: { writeEnabled: true } }),
          );
          await page.route("**/api/v1/me", async (route) => {
            reads.me++;
            await me.wait;
            await route.fulfill({
              json: {
                userId: "first",
                role,
                displayName: name,
                ...(app ? { isAdmin: role !== "user" } : {}),
              },
            });
          });
          await page.route(
            app ? "**/app/api/v1/projects*" : "**/admin/api/v1/notifications*",
            async (route) => {
              reads.content++;
              await content.wait;
              await route.fulfill({
                json: {
                  items: app
                    ? []
                    : Array.from({ length: 100 }, (_, index) => ({
                        id: String(index),
                        cause: "storage_low",
                        severity: "warning",
                        openedAt: "2026-12-01T00:00:00Z",
                        seenAt: null,
                        closedAt: null,
                      })),
                  nextCursor: null,
                  hasMore: false,
                },
              });
            },
          );
          await page.goto(origin + path + "?locale=de");
          await expect.poll(() => reads.me).toBe(1);
          expect(await page.locator(".top").isVisible()).toBe(false);
          expect(await page.locator(".side-nav").isVisible()).toBe(false);
          expect(await page.locator("main").isVisible()).toBe(guide);
          expect(await page.getByRole("navigation").count()).toBe(0);
          expect(reads.content).toBe(0);
          me.release();
          await page
            .locator("html[data-first-menu]")
            .waitFor({ state: "attached" });
          expect(
            await page.locator("html").getAttribute("data-first-menu"),
          ).toBe(
            JSON.stringify({
              name,
              backups: !app && role === "owner" ? 2 : 0,
              admin: app && role === "owner" ? 2 : 0,
            }),
          );
          await expect.poll(() => reads.content).toBe(1);
          const phone = width === 360;
          if (phone) await page.locator(".top .menu > summary").click();
          await page.locator(phone ? "#identity" : "[data-name]").waitFor();
          const nav = page.locator(phone ? ".top .phone" : ".side-nav");
          if (app) {
            expect(
              await page
                .locator(phone ? "#admin-phone" : "#admin-link")
                .isVisible(),
            ).toBe(role === "owner");
          } else {
            expect(await nav.locator("[data-owner-only]").isVisible()).toBe(
              role === "owner",
            );
            await nav.locator('a[href="/admin/audit-logs/"]').waitFor();
            await nav.locator('a[href="/admin/docs/"]').waitFor();
            expect(
              await nav.locator("[data-notification-count]").isVisible(),
            ).toBe(false);
          }
          const before = await positions(page);
          content.release();
          if (app)
            await page.locator("#projects-list").waitFor({ state: "attached" });
          else
            await expect
              .poll(() =>
                nav.locator("[data-notification-count] strong").textContent(),
              )
              .toBe("100");
          expect(await positions(page)).toEqual(before);
          if (role !== "owner")
            expect(await page.locator("html[data-exposed-owner]").count()).toBe(
              0,
            );
          // The history reader has its own existing identity check before it reads all receipts.
          expect(reads).toEqual({
            session: guide ? 0 : 1,
            me: history ? 2 : 1,
            content: 1,
          });
        } finally {
          me.release();
          content.release();
          await page.close();
        }
      },
    );
  }
}

it.each(adminPages)(
  "rejects a role change between session and profile on %s",
  async (path) => {
    const page = await openAdminPage(browser, "en", () => undefined);
    try {
      await observeMenu(page);
      await page.route("**/auth/session", (route) =>
        route.fulfill({
          json: {
            authenticated: true,
            csrfToken: "fixture",
            user: { id: "user_owner", role: "admin" },
          },
        }),
      );
      await page.goto(origin + path);
      await page.locator("#session-pending [role=alert]:not(:empty)").waitFor();
      expect(await page.locator(".top").isVisible()).toBe(false);
      expect(
        await page
          .locator(
            "html[data-first-menu],html[data-exposed-owner],[data-owner-only]:not([hidden])",
          )
          .count(),
      ).toBe(0);
    } finally {
      await page.close();
    }
  },
);

it.each(["disabled", "blocked", "offline"])(
  "keeps the public API guide readable with scripts or profile access %s",
  async (failure) => {
    const page = await openAdminPage(browser, "en", () => undefined, {
      javaScriptEnabled: failure !== "disabled",
    });
    const reads: string[] = [];
    try {
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path.startsWith("/auth/") || path.startsWith("/admin/api/"))
          reads.push(path);
      });
      if (failure === "blocked")
        await page.route("**/admin/assets/site.js*", (route) => route.abort());
      await page.route("**/admin/api/v1/me", (route) => route.abort());
      await page.goto(origin + "/admin/docs/?locale=en");
      await page.locator("main.api-docs h1").waitFor();
      if (failure === "offline")
        await page.locator(".top .menu > summary").waitFor();
      expect(
        await page.locator("[data-owner-only]:not([hidden])").count(),
      ).toBe(0);
      expect(reads).toEqual(failure === "offline" ? ["/admin/api/v1/me"] : []);
    } finally {
      await page.close();
    }
  },
);
