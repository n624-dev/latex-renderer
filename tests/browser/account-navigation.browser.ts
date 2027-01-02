import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { displayLocales } from "../../packages/shared/src/locale.js";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import { checkTextReflow } from "../helpers/browser-layout.js";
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
  const { gaps, groupRight, arrowRight, nameRight, contentRight, linkGap } =
    await page.locator(".top [data-name]").evaluate((label) => {
      const icon = label.previousElementSibling;
      const arrow = label.nextElementSibling;
      const group = label.parentElement;
      if (!icon || !arrow || !group)
        throw new Error("Missing account controls");
      const box = label.getBoundingClientRect();
      const end = arrow.getBoundingClientRect();
      const groupRight = group.getBoundingClientRect().right;
      const main = document.querySelector(".admin > main");
      const link = document.querySelector(
        main ? '.top-end > a[href="/app/"]' : "#admin-link:not([hidden])",
      );
      const gaps = [
        box.left - icon.getBoundingClientRect().right,
        end.left - box.right,
        groupRight - end.right,
      ].map(Math.round);
      return {
        gaps,
        groupRight,
        arrowRight: end.right,
        nameRight: box.right,
        contentRight: main
          ? main.getBoundingClientRect().right -
            parseFloat(getComputedStyle(main).paddingRight)
          : null,
        linkGap: link
          ? icon.getBoundingClientRect().left -
            link.getBoundingClientRect().right
          : null,
      };
    });
  // Verify the edges land on the same pixel before comparing signed zero.
  expect(Math.round(groupRight)).toBe(Math.round(arrowRight));
  expect(gaps.map((gap) => (Object.is(gap, -0) ? 0 : gap))).toEqual([8, 8, 0]);
  if (contentRight !== null) {
    expect(Math.abs(nameRight - contentRight)).toBeLessThan(1);
    expect(linkGap).not.toBeNull();
  }
  if (linkGap !== null) {
    expect(linkGap).toBeGreaterThanOrEqual(4);
    expect(linkGap).toBeLessThanOrEqual(16);
  }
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
      // Only the text width may change. A fixed button width would leave
      // that difference as empty space between the link and a short name.
      const summary = page.locator(".top .menu > summary");
      const slot = await summary.boundingBox();
      const frame = () =>
        summary.evaluate((button) => {
          const name = button.querySelector<HTMLElement>("[data-name]");
          if (!(button instanceof HTMLElement) || !name)
            throw new Error("Missing account controls");
          const { right, top, height } = button.getBoundingClientRect();
          return {
            right: Math.round(right),
            top,
            height,
            controls: button.offsetWidth - name.offsetWidth,
          };
        });
      const longFrame = await frame();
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
      expect(await frame()).toEqual(longFrame);
      await label.evaluate((node, full) => {
        node.textContent = full;
      }, longName);
      expect(await summary.boundingBox()).toEqual(slot);
      expect(await positions(page)).toEqual(before);
      await page.setViewportSize({ width: 2560, height: 900 });
      await checkAccountSpacing(page);
      await page.setViewportSize({ width: 1280, height: 850 });
      expect(
        await label.evaluate((el) => {
          const root = document.documentElement;
          const content = document.querySelector("#content");
          if (!content) throw new Error("Missing admin content");
          root.style.zoom = "2";
          const box = el.getBoundingClientRect();
          const edge = content.getBoundingClientRect().right;
          root.style.removeProperty("zoom");
          return box.width > 0 && Math.abs(box.right - edge) < 1;
        }),
      ).toBe(true);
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

it.each(displayLocales)(
  "keeps the app administration link beside the account in %s",
  async (locale) => {
    const page = await openAdminPage(browser, locale, () => undefined, {
      viewport: { width: 1280, height: 850 },
    });
    try {
      await page.route("**/app/api/v1/**", (route) =>
        route.fulfill({
          json: route.request().url().endsWith("/me")
            ? {
                userId: "first",
                role: "owner",
                isAdmin: true,
                displayName: "Li",
              }
            : { items: [], nextCursor: null },
        }),
      );
      await page.goto(origin + "/app/projects/?locale=" + locale);
      await page.locator("#admin-link").waitFor();
      const header = page.locator(".top");
      for (const value of ["Li", "Alexandra".repeat(12)]) {
        await header.locator("[data-name]").evaluate((el, text) => {
          el.textContent = text;
        }, value);
        await checkTextReflow(header);
        await checkAccountSpacing(page);
        expect(
          await header.evaluate((top) => {
            const tabs = top.querySelector(".tabs");
            const link = top.querySelector("#admin-link");
            return (
              tabs &&
              link &&
              tabs.getBoundingClientRect().right <=
                link.getBoundingClientRect().left
            );
          }),
        ).toBe(true);
      }
      const toggle = header.locator(".menu > summary");
      for (const width of [390, 320, 1280]) {
        await page.setViewportSize({ width, height: 850 });
        if (width === 1280)
          await page.evaluate(() => {
            document.documentElement.style.zoom = "2";
          });
        await toggle.press("Enter");
        await page.locator("#admin-phone").waitFor();
        expect(await page.locator("#admin-link").isVisible()).toBe(false);
        if (width < 1280) await checkTextReflow(header);
        const choices = header.locator(".seg > button[data-theme-set]");
        for (const choice of [null, "light", "dark", "system"]) {
          const theme = choice ?? "system";
          if (choice)
            await header.locator(`[data-theme-set="${theme}"]`).press("Enter");
          const sizes = await choices.evaluateAll(async (buttons) => {
            await document.fonts.ready;
            return buttons.map((button) => {
              const bounds = button.parentElement?.getBoundingClientRect();
              const box = button.getBoundingClientRect();
              return {
                label: button.textContent,
                selected:
                  button.getAttribute("aria-pressed") === "true"
                    ? button.getAttribute("data-theme-set")
                    : null,
                inside:
                  bounds &&
                  box.left >= bounds.left &&
                  box.right <= bounds.right,
                scroll: button.scrollWidth,
                client: button.clientWidth,
              };
            });
          });
          expect(sizes).toHaveLength(3);
          expect(sizes.map((item) => item.selected).filter(Boolean)).toEqual([
            theme,
          ]);
          for (const size of sizes) {
            const detail = `${locale} ${width}px ${theme} ${size.label}`;
            expect(size.inside, detail).toBe(true);
            expect(size.client, detail).toBeGreaterThan(0);
            expect(size.scroll, detail).toBeLessThanOrEqual(size.client);
          }
          expect(
            await header.locator(".menu > div").evaluate((panel) => {
              const box = panel.getBoundingClientRect();
              return (
                box.left >= 0 &&
                box.right <= innerWidth &&
                panel.scrollWidth <= panel.clientWidth
              );
            }),
          ).toBe(true);
        }
        await page.keyboard.press("Escape");
        expect(
          await toggle.evaluate((el) => document.activeElement === el),
        ).toBe(true);
      }
    } finally {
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
