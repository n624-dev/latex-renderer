import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { displayLocales } from "../../packages/shared/src/locale.js";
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
const adminPages = ["/admin/users/", "/admin/notifications/"];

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

async function checkAccountSpacing(page: Page) {
  const { gaps, groupRight, arrowRight } = await page
    .locator(".top [data-name]")
    .evaluate((label) => {
      const icon = label.previousElementSibling;
      const arrow = label.nextElementSibling;
      const group = label.parentElement;
      if (!icon || !arrow || !group)
        throw new Error("Missing account controls");
      const box = label.getBoundingClientRect();
      const end = arrow.getBoundingClientRect();
      const groupRight = group.getBoundingClientRect().right;
      const gaps = [
        box.left - icon.getBoundingClientRect().right,
        end.left - box.right,
        groupRight - end.right,
      ].map(Math.round);
      return { gaps, groupRight, arrowRight: end.right };
    });
  // Verify the edges land on the same pixel before comparing signed zero.
  expect(Math.round(groupRight)).toBe(Math.round(arrowRight));
  expect(gaps.map((gap) => (Object.is(gap, -0) ? 0 : gap))).toEqual([8, 8, 0]);
}

async function checkCountSpacing(
  page: Page,
  selector = "[data-notification-count]:visible strong",
) {
  const gap = await page.locator(selector).evaluate((number) => {
    const label = number.closest(".menu-count")?.previousElementSibling;
    if (!label) throw new Error("Missing notification label");
    return (
      number.getBoundingClientRect().left - label.getBoundingClientRect().right
    );
  });
  expect(Math.round(gap)).toBe(4);
}

for (const path of [...adminPages, "/admin/docs/", "/app/", "/app/projects/"]) {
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
          if (path === "/app/")
            await page.route("**/app/api/v1/jobs*", (route) =>
              route.fulfill({
                json: { items: [], nextCursor: null, hasMore: false },
              }),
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
                ...(history ? { requestCount: 1 } : {}),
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
          if (!phone) await checkAccountSpacing(page);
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
          if (path === "/app/")
            await page.locator("#app-recent-jobs").waitFor();
          else if (app)
            await page.locator("#projects-list").waitFor({ state: "attached" });
          else
            await expect
              .poll(() =>
                nav.locator("[data-notification-count] strong").textContent(),
              )
              .toBe("100");
          expect(await positions(page)).toEqual(before);
          if (!app) await checkCountSpacing(page);
          if (history)
            await checkCountSpacing(page, "[data-request-count]:visible");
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

it.each(displayLocales)(
  "keeps the account slot stable when there are no unseen notifications in %s",
  async (locale) => {
    const page = await openAdminPage(
      browser,
      locale,
      (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
      { viewport: { width: 1280, height: 850 } },
    );
    const notifications = holdResponse();
    const longName = "Alexandra".repeat(12);
    try {
      await observeMenu(page);
      await page.route("**/admin/api/v1/me", (route) =>
        route.fulfill({
          json: { userId: "first", role: "owner", displayName: longName },
        }),
      );
      await page.route("**/admin/api/v1/notifications*", async (route) => {
        await notifications.wait;
        await route.fulfill({ json: { items: [], nextCursor: null } });
      });
      await page.goto(origin + "/admin/users/?locale=" + locale);
      const html = page.locator("html[data-first-menu]");
      await html.waitFor({ state: "attached" });
      expect(await html.getAttribute("lang")).toBe(locale);
      expect(await html.getAttribute("data-first-menu")).toBe(
        JSON.stringify({ name: longName, backups: 2, admin: 0 }),
      );
      const before = await positions(page);
      await checkAccountSpacing(page);
      const label = page.locator(".top [data-name]");
      expect(
        await label.evaluate((node) => node.scrollWidth > node.clientWidth),
      ).toBe(true);
      notifications.release();
      await expect
        .poll(() =>
          page
            .locator(".side-nav [data-notification-count] strong")
            .textContent(),
        )
        .toBe("0");
      expect(
        await page.locator(".side-nav [data-notification-count]").isHidden(),
      ).toBe(true);
      expect(await positions(page)).toEqual(before);
      // Compare the same controls with a short name in the same font.
      const summary = page.locator(".top .menu > summary");
      const slot = await summary.boundingBox();
      await label.evaluate((node) => {
        node.textContent = "Li";
      });
      await checkAccountSpacing(page);
      expect(
        await label.evaluate((node) => {
          const text = document.createRange();
          text.selectNodeContents(node);
          return Math.abs(
            node.getBoundingClientRect().width -
              text.getBoundingClientRect().width,
          );
        }),
      ).toBeLessThan(1);
      expect(await summary.boundingBox()).toEqual(slot);
      const gap = await label.evaluate((node) => {
        const link = document.querySelector('.top-end > a[href="/app/"]');
        const icon = node.previousElementSibling;
        if (!link || !icon) throw new Error("Missing PDF link or account icon");
        return (
          icon.getBoundingClientRect().left - link.getBoundingClientRect().right
        );
      });
      expect(gap).toBeGreaterThanOrEqual(4);
      expect(gap).toBeLessThanOrEqual(16);
      await label.evaluate((node, full) => {
        node.textContent = full;
      }, longName);
      await page.setViewportSize({ width: 320, height: 800 });
      await summary.click();
      expect(
        await page.locator(".phone [data-notification-count]").isHidden(),
      ).toBe(true);
      const identity = page.locator("#identity");
      expect(await identity.innerText()).toBe(longName);
      expect(
        await identity.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      expect(
        await page.locator(".top .menu > div").evaluate((menu) => {
          const box = menu.getBoundingClientRect();
          return (
            box.left >= 0 &&
            box.right <= innerWidth &&
            menu.scrollWidth <= menu.clientWidth
          );
        }),
      ).toBe(true);
    } finally {
      notifications.release();
      await page.close();
    }
  },
);

it.each([...adminPages, "/app/"])(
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
      if (path === "/app/")
        await page.route("**/app/api/v1/me", (route) =>
          route.fulfill({
            json: { role: "owner", userId: "user_owner", isAdmin: true },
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
      viewport: { width: 1440, height: 900 },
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
      await page.locator(".top .menu > summary").waitFor();
      await page.locator('.side-nav a[href="/admin/docs/"]').waitFor();
      expect(await page.locator("[data-account]").isVisible()).toBe(false);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".top .menu > summary").click();
      await page.locator('.phone a[href="/admin/docs/"]').waitFor();
      if (failure !== "offline")
        expect(await page.locator("[data-session-logout]").isVisible()).toBe(
          false,
        );
      expect(
        await page.locator("[data-owner-only]:not([hidden])").count(),
      ).toBe(0);
      expect(reads).toEqual(failure === "offline" ? ["/admin/api/v1/me"] : []);
    } finally {
      await page.close();
    }
  },
);
