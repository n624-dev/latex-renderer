import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { siteCatalog } from "../../apps/admin-web/src/site-messages.js";
import {
  openAdminPage,
  openSlowScriptPage,
  origin,
} from "../helpers/admin-page.js";
import { holdResponse, launchTestBrowser } from "../helpers/browser-engine.js";

let browser: Browser;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser.close();
});

async function checkReloadTarget(reload: Locator) {
  expect(await reload.isVisible()).toBe(true);
  expect(await reload.isEnabled()).toBe(true);
  const target = await reload.evaluate((link) => {
    const { x, y, width, height } = link.getBoundingClientRect();
    return {
      hit: document.elementFromPoint(x + width / 2, y + height / 2) === link,
      fits:
        x >= 0 &&
        x + width <= innerWidth &&
        document.documentElement.scrollWidth <= innerWidth,
      touchSize: innerWidth > 720 || (width >= 44 && height >= 44),
    };
  });
  expect(target).toEqual({ hit: true, fits: true, touchSize: true });
}

// Seek the shipped CSS timeline, including its delay. A JS clock would
// leave the browser's own animation clock running.
async function checkTimeline(page: Page) {
  const pending = page.locator("#session-pending");
  await pending.waitFor();
  await page.waitForFunction(
    () =>
      document
        .querySelector("#session-pending .session-reload")
        ?.getAnimations().length,
  );
  const frames = await pending.evaluate((root) => {
    const loading = root.querySelector<HTMLElement>("[role=status]");
    const retry = root.querySelector<HTMLElement>(".session-reload");
    if (!loading || !retry) throw new Error("Missing session guidance");
    const animations = [...loading.getAnimations(), ...retry.getAnimations()];
    for (const animation of animations) animation.pause();
    return [0, 490, 510, 9990, 10010].map((ms) => {
      for (const animation of animations) animation.currentTime = ms;
      return [loading, retry].map((element) => {
        if (getComputedStyle(element).visibility !== "visible") return null;
        const { x, y } = element.getBoundingClientRect();
        return { x, y };
      });
    });
  });
  const position = frames[2]?.[0];
  expect(position).toBeTruthy();
  expect(frames).toEqual([
    [null, null],
    [null, null],
    [position, null],
    [position, null],
    [null, position],
  ]);
  expect(await pending.locator("[role=status]").textContent()).toBe(
    "読み込み中",
  );
  expect(await pending.locator(".muted").innerText()).toBe(
    siteCatalog("ja").sessionReload,
  );
  expect(await page.getByRole("link").allTextContents()).toEqual([
    siteCatalog("ja").reloadPage,
  ]);
  expect(await page.locator("#session-content[hidden][inert]").count()).toBe(1);
}

it.each(["site", "controller"] as const)(
  "shows the reload action on the real clock with a stalled %s response",
  async (asset) => {
    const slow = await openSlowScriptPage(browser, asset, "en");
    const { page, reads } = slow;
    const url = slow.base + "/app/projects/?retry=1";
    try {
      if (asset === "controller")
        await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(url, { waitUntil: "commit" });
      const loading = page.locator("#session-pending [role=status]");
      const reload = page.locator("#session-pending a.btn");
      await loading.waitFor();
      expect(await loading.innerText()).toBe("Loading");
      expect(await reload.isVisible()).toBe(false);
      // Observe the ten-second deadline without pausing or seeking animations.
      await expect
        .poll(() => reload.isVisible(), { timeout: 11000 })
        .toBe(true);
      expect(await loading.isVisible()).toBe(false);
      expect(
        await page.locator("#session-content[hidden][inert]").count(),
      ).toBe(1);
      expect(reads).toEqual({ held: 1, session: 0, profile: 0 });
      await checkReloadTarget(reload);
      await reload.click();
      await page.locator("#session-content").waitFor();
      expect(page.url()).toBe(url);
      expect(reads).toEqual({ held: 1, session: 1, profile: 1 });
    } finally {
      slow.release();
      await page.close();
    }
  },
);

for (const path of ["/app/projects/", "/admin/users/", "/app/"]) {
  it.each(["disabled", "stalled script", "stalled controller", "slow session"])(
    `offers a working page reload on ${path} with %s`,
    async (condition) => {
      const stalled = condition.startsWith("stalled");
      const slow = stalled
        ? await openSlowScriptPage(
            browser,
            condition === "stalled controller" ? "controller" : "site",
            "ja",
          )
        : undefined;
      const page =
        slow?.page ??
        (await openAdminPage(browser, "ja", () => undefined, {
          javaScriptEnabled: condition !== "disabled",
          reducedMotion: "reduce",
          locale: "ja",
        }));
      const hold = holdResponse();
      const base = slow?.base ?? origin;
      const url = base + path + "?locale=ja&view=one%26two";
      let sessions = 0;
      let navigations = 0;
      try {
        page.on("request", (request) => {
          if (request.isNavigationRequest() && request.url() === url)
            navigations++;
          if (request.url() === base + "/auth/session") sessions++;
        });
        if (condition === "slow session") {
          await page.route(
            "**/auth/session",
            async (route) => {
              await hold.wait;
              await route.abort();
            },
            { times: 1 },
          );
        }
        if (!slow)
          await page.route("**/api/v1/**", (route) =>
            route.fulfill({
              json: route.request().url().endsWith("/me")
                ? { role: "owner", userId: "first", isAdmin: true }
                : { items: [], nextCursor: null },
            }),
          );
        if (condition === "disabled" || condition === "stalled controller")
          await page.setViewportSize({ width: 320, height: 720 });
        if (slow) await page.clock.install();
        await page.goto(url, {
          waitUntil: stalled ? "commit" : "load",
        });
        if (slow) {
          await expect.poll(() => slow.reads.held).toBe(1);
          // Verify real rendering before seeking to the ten-second boundary.
          await page.locator("#session-pending [role=status]").waitFor();
          await page.waitForLoadState("domcontentloaded", { timeout: 5000 });
          expect(await page.locator("#session-pending a").isVisible()).toBe(
            false,
          );
        }
        if (condition === "disabled") {
          expect(await page.locator("#session-pending").innerText()).toContain(
            siteCatalog("ja").signInJavascript,
          );
          expect(
            await page.locator("#session-pending [role=status]").isVisible(),
          ).toBe(false);
        } else await checkTimeline(page);
        if (slow) {
          // Seeking CSS above does not run the script watchdog. Exercise
          // it too, without releasing the stalled HTTP response.
          await page.clock.fastForward(10_000);
          expect(slow.reads).toEqual({ held: 1, session: 0, profile: 0 });
          expect(
            await page
              .locator("#session-pending")
              .getAttribute("data-session-state"),
          ).toBe("failed");
        }
        const reload = page.locator("#session-pending a.btn");
        await checkReloadTarget(reload);
        expect(sessions).toBe(Number(condition === "slow session"));
        await Promise.all([
          page.waitForEvent(
            "framenavigated",
            (frame) => frame === page.mainFrame() && frame.url() === url,
          ),
          reload.click(),
        ]);
        expect(navigations).toBe(2);
        expect(new URL(page.url()).searchParams.get("view")).toBe("one&two");
        if (condition === "disabled") {
          await reload.waitFor();
          expect(
            await page.locator("#session-content[hidden][inert]").count(),
          ).toBe(1);
          expect(sessions).toBe(0);
        } else {
          await page.locator("#session-content").waitFor();
          expect(sessions).toBe(condition === "slow session" ? 2 : 1);
        }
      } finally {
        slow?.release();
        hold.release();
        await page.close();
      }
    },
  );
}
