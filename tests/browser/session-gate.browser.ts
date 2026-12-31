import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { projectId } from "../fixtures/accessibility-answers.js";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import { holdResponse, launchTestBrowser } from "../helpers/browser-engine.js";
import { siteCatalog } from "../../apps/admin-web/src/site-messages.js";

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterEach(async () => {
  await page.close();
});
afterAll(async () => {
  await browser.close();
});

const pair = ["/app/projects/", "/admin/users/"];
const entries = [
  ...pair,
  "/admin/render/",
  `/app/projects/${projectId}/edit/`,
  "/app/fonts/",
  "/app/environment/",
];

async function setup(javaScriptEnabled = true) {
  page = await openAdminPage(browser, "en", () => undefined, {
    javaScriptEnabled,
  });
  const reads = { session: 0, profile: 0 };
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/auth/session") reads.session++;
    if (path.endsWith("/api/v1/me")) reads.profile++;
  });
  await page.route("**/api/v1/**", (route) =>
    route.fulfill({
      json: route.request().url().endsWith("/me")
        ? { userId: "first", role: "owner", isAdmin: true }
        : { items: [], nextCursor: null },
    }),
  );
  await page.route("**/auth/config", (route) =>
    route.fulfill({
      json: { backend: "native", methods: [{ id: "password" }] },
    }),
  );
  return reads;
}

async function expectClosed() {
  expect(await page.locator("#session-pending").isVisible()).toBe(true);
  expect(await page.locator("#session-content[hidden][inert]").count()).toBe(1);
  expect(
    await page
      .locator(".skip-link:visible, header:visible, main:visible")
      .count(),
  ).toBe(0);
  expect(await page.getByRole("link").count()).toBe(0);
  expect(await page.getByRole("heading").count()).toBe(0);
  await page
    .locator(".skip-link")
    .evaluate((node: HTMLElement) => node.focus());
  await page.keyboard.press("Tab");
  expect(await page.locator("#session-content :focus").count()).toBe(0);
}

it.each(entries)(
  "opens %s after one session and profile read, before page data",
  async (path) => {
    const reads = await setup();
    const session = holdResponse(),
      profile = holdResponse(),
      data = holdResponse();
    await page.route("**/auth/session", async (route) => {
      await session.wait;
      await route.fallback();
    });
    await page.route(/\/api\/v1\/|\/editor\.js/, async (route) => {
      await (route.request().url().endsWith("/me") ? profile : data).wait;
      await route.fallback();
    });
    try {
      await page.goto(origin + path);
      await expect.poll(() => reads.session).toBe(1);
      await expectClosed();
      expect(reads.profile).toBe(0);
      session.release();
      await expect.poll(() => reads.profile).toBe(1);
      await expectClosed();
      profile.release();
      await page
        .locator("#session-content:not([hidden]):not([inert])")
        .waitFor();
      expect(await page.locator("#session-pending").isVisible()).toBe(false);
      await page.locator(".skip-link").focus();
      expect(await page.locator(".skip-link:focus").count()).toBe(1);
      expect(reads).toEqual({ session: 1, profile: 1 });
    } finally {
      session.release();
      profile.release();
      data.release();
    }
  },
);

// Record even a short-lived reveal in the document that is about to be replaced.
async function watchReveals() {
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (
        document.querySelector("#session-content:not([hidden])") &&
        !document.body.hidden
      )
        sessionStorage.setItem("revealed", "yes");
    }).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
  });
}

for (const path of [...pair, "/admin/render/"]) {
  it.each([
    [401, false],
    [403, false],
    [401, true],
    [403, true],
  ] as const)(
    `redirects ${path} on HTTP %i without revealing the page (profile: %s)`,
    async (status, profile) => {
      const reads = await setup();
      await watchReveals();
      const target = path + "?query=a%26b";
      await page.route(
        profile ? "**/api/v1/me" : "**/auth/session",
        (route) =>
          route.fulfill({
            status,
            json: {
              error: {
                code:
                  status === 401
                    ? "UNAUTHENTICATED"
                    : "IDENTITY_NOT_PROVISIONED",
              },
            },
          }),
        { times: 1 },
      );
      await page.route("**/auth/request", (route) =>
        route.fulfill({ json: { state: "available" } }),
      );
      await page.goto(origin + target, { waitUntil: "commit" });
      await page.waitForURL(
        (url) =>
          url.pathname === "/login/" &&
          url.searchParams.get("return_to") === target,
      );
      expect(
        await page.evaluate(() => sessionStorage.getItem("revealed")),
      ).toBeNull();
      expect(reads).toEqual({ session: 1, profile: Number(profile) });
      if (status === 403) {
        expect(new URL(page.url()).searchParams.get("request")).toBe("1");
        await page.locator('[data-request-state="available"]').waitFor();
        return;
      }
      await page.route("**/auth/password/login", (route) =>
        route.fulfill({ json: {} }),
      );
      await page.locator("#login-loginName").fill("tester");
      await page.locator("#login-password").fill("fixture password");
      await page.locator("#password-login button[type=submit]").click();
      await page.waitForURL(origin + target);
      await page.locator("#session-content").waitFor();
      expect(reads).toEqual({ session: 2, profile: 1 + Number(profile) });
    },
  );

  it(`rejects a mismatched session on ${path}`, async () => {
    const reads = await setup();
    await page.route("**/auth/session", (route) =>
      route.fulfill({
        json: { csrfToken: "test", user: { id: "second", role: "owner" } },
      }),
    );
    await page.goto(origin + path);
    await page.locator("#session-pending [role=alert]:not(:empty)").waitFor();
    await expectClosed();
    expect(reads).toEqual({ session: 1, profile: 1 });
  });

  it.each(["offline", "503", "script", "disabled"])(
    `keeps guidance outside ${path} on %s`,
    async (failure) => {
      const reads = await setup(failure !== "disabled");
      if (failure === "script")
        await page.route(/\/assets\/(app|admin|render)\.js\?/, (route) =>
          route.abort(),
        );
      if (failure === "offline" || failure === "503")
        await page.route("**/auth/session", (route) =>
          failure === "offline"
            ? route.abort()
            : route.fulfill({
                status: 503,
                json: { error: { message: "Unavailable" } },
              }),
        );
      await page.goto(origin + path + "?locale=en");
      const failed = failure === "offline" || failure === "503";
      if (failed)
        await page
          .locator("#session-pending [role=alert]:not(:empty)")
          .waitFor();
      await expectClosed();
      const guidance = await page.locator("#session-pending").innerText();
      expect(guidance).toContain(siteCatalog("en").sessionReload);
      if (failure === "disabled")
        expect(guidance).toContain(siteCatalog("en").signInJavascript);
      expect(reads).toEqual({ session: failed ? 1 : 0, profile: 0 });
    },
  );
}

it.each([...pair, "/admin/render/"])(
  "discards the cached %s after another tab signs out",
  async (path) => {
    const reads = await setup();
    await watchReveals();
    await page.goto(origin + path);
    await page.locator("#session-content").waitFor();
    await page.route("**/auth/session", (route) =>
      route.fulfill({ status: 401, json: {} }),
    );
    // Browser automation can disable the history cache. Exercise its event
    // path deterministically as well as the real history navigation below.
    await page.evaluate(() => {
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      );
      sessionStorage.removeItem("revealed");
      localStorage.setItem("latex-renderer-sign-out", "1");
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      );
    });
    await page.waitForURL(
      (url) =>
        url.pathname === "/login/" &&
        url.searchParams.get("return_to") === path,
    );
    expect(
      await page.evaluate(() => sessionStorage.getItem("revealed")),
    ).toBeNull();
    expect(reads.session).toBe(2);
  },
);

it.each(pair)("keeps %s private when going back after logout", async (path) => {
  await setup();
  await watchReveals();
  await page.goto(origin + path);
  await page.locator("#session-content").waitFor();
  await page.goto(origin + path + "?second=1");
  await page.locator("#session-content").waitFor();
  await page.route("**/auth/logout", (route) => route.fulfill({ status: 204 }));
  await page.route("**/auth/session", (route) =>
    route.fulfill({ status: 401, json: {} }),
  );
  await page.locator(".top .menu > summary").click();
  await page.locator("#app-logout, #logout").click();
  await page.waitForURL(origin + "/login/");
  await page.evaluate(() => sessionStorage.removeItem("revealed"));
  await page.goBack({ waitUntil: "commit" });
  await page.waitForURL(
    (url) =>
      url.pathname === "/login/" && url.searchParams.get("return_to") === path,
  );
  expect(
    await page.evaluate(() => sessionStorage.getItem("revealed")),
  ).toBeNull();
});

it.each([...pair, "/admin/render/", "/admin/notifications/"])(
  "hides cached %s and resumes its existing readers",
  async (path) => {
    const reads = await setup();
    await page.goto(origin + path);
    await page.locator("#session-content").waitFor();
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      ),
    );
    expect(await page.locator("main").isVisible()).toBe(false);
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      ),
    );
    await page.locator("#session-content").waitFor();
    const count =
      path.startsWith("/admin/") && path !== "/admin/render/" ? 2 : 1;
    expect(reads.session).toBe(count);
  },
);
