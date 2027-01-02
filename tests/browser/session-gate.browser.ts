import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { projectId } from "../fixtures/accessibility-answers.js";
import {
  openAdminPage,
  openSlowScriptPage,
  origin,
} from "../helpers/admin-page.js";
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
  "/app/",
  `/app/projects/${projectId}/edit/`,
  "/app/fonts/",
  "/app/environment/",
];

async function setup(javaScriptEnabled = true) {
  page = await openAdminPage(browser, "en", () => undefined, {
    javaScriptEnabled,
    locale: "en",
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

async function expectClosed(reload = false) {
  expect(await page.locator("#session-pending").isVisible()).toBe(true);
  expect(await page.locator("#session-content[hidden][inert]").count()).toBe(1);
  expect(
    await page
      .locator(".skip-link:visible, header:visible, main:visible")
      .count(),
  ).toBe(0);
  expect(await page.locator("#session-content").getByRole("link").count()).toBe(
    0,
  );
  expect(await page.getByRole("link").allTextContents()).toEqual(
    reload ? [siteCatalog("en").reloadPage] : [],
  );
  expect(
    await page.locator("#session-pending .session-reload").isVisible(),
  ).toBe(reload);
  if (reload) {
    expect(
      await page.locator("#session-pending [role=status]").isVisible(),
    ).toBe(false);
    expect(await page.locator("#session-pending .muted").innerText()).toBe(
      siteCatalog("en").sessionReload,
    );
  }
  expect(await page.getByRole("heading").count()).toBe(0);
  await page
    .locator(".skip-link")
    .evaluate((node: HTMLElement) => node.focus());
  await page.keyboard.press("Tab");
  expect(await page.locator("#session-content :focus").count()).toBe(0);
  if (!reload)
    expect(await page.locator("#session-pending a:focus").count()).toBe(0);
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

for (const path of [...pair, "/app/"]) {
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
    await expectClosed(true);
    expect(reads).toEqual({ session: 1, profile: 1 });
  });

  it.each(["offline", "503", "script", "site", "disabled"])(
    `keeps guidance outside ${path} on %s`,
    async (failure) => {
      const reads = await setup(failure !== "disabled");
      if (failure === "site")
        await page.route("**/assets/site.js*", (route) => route.abort());
      if (failure === "script")
        await page.route(/\/assets\/(app|admin)\.js\?/, (route) =>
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
      await expectClosed(true);
      const guidance = await page.locator("#session-pending").innerText();
      expect(guidance).toContain(siteCatalog("en").sessionReload);
      if (failure === "disabled")
        expect(guidance).toContain(siteCatalog("en").signInJavascript);
      expect(reads).toEqual({ session: failed ? 1 : 0, profile: 0 });
    },
  );

  it.each(["site", "controller"] as const)(
    `starts ${path} once when %s finishes last`,
    async (asset) => {
      const delayed = await openSlowScriptPage(browser, asset, "en");
      page = delayed.page;
      const reads = delayed.reads;
      try {
        await page.goto(delayed.base + path, {
          waitUntil: "domcontentloaded",
          timeout: 5000,
        });
        await expect.poll(() => reads.held).toBe(1);
        await page.waitForFunction(
          (late) =>
            late === "site"
              ? document.querySelector<HTMLElement>("#session-pending")?.dataset
                  .sessionState === "checking"
              : !document.querySelector("script[data-session-site]"),
          asset,
          { polling: 25 },
        );
        await expectClosed();
        expect(reads).toEqual({ held: 1, session: 0, profile: 0 });
      } finally {
        delayed.release();
      }
      await page.locator("#session-content").waitFor();
      expect(reads).toEqual({ held: 1, session: 1, profile: 1 });
    },
  );

  it.each(["site", "controller"] as const)(
    `keeps a stalled or mismatched %s script out of ${path} until reload`,
    async (asset) => {
      const stalled = await openSlowScriptPage(browser, asset, "en", true);
      page = stalled.page;
      const reads = stalled.reads;
      const target = stalled.base + path + "?retry=1";
      try {
        await page.goto(target, { waitUntil: "commit" });
        await expect.poll(() => reads.held).toBe(1);
        await page.locator("#session-pending [role=status]").waitFor();
        await expectClosed();
      } finally {
        stalled.release();
      }
      await page.waitForLoadState();
      await expectClosed(true);
      expect(await page.locator("html[data-wrong-release]").count()).toBe(0);
      expect(reads).toEqual({ held: 1, session: 0, profile: 0 });
      await page.locator("#session-pending a").click();
      await page.locator("#session-content").waitFor();
      expect(page.url()).toBe(target);
      expect(reads).toEqual({ held: 1, session: 1, profile: 1 });
    },
  );
}

it.each([...pair, "/app/"])(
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

async function restoreCachedPage() {
  await page.evaluate(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    );
    sessionStorage.removeItem("revealed");
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
  });
}

for (const path of ["/app/", ...pair, `/app/projects/${projectId}/edit/`]) {
  it.each([
    "401",
    "request access",
    "another account",
    "lost role",
    "profile changed",
  ])(
    `keeps cached ${path} hidden on %s with an unchanged logout marker`,
    async (failure) => {
      const reads = await setup();
      await watchReveals();
      await page.goto(origin + path);
      await page.locator("#session-content").waitFor();
      const profile = {
        userId: failure === "another account" ? "other" : "first",
        role: failure === "lost role" ? "admin" : "owner",
        isAdmin: true,
      };
      await page.route("**/auth/session", (route) => {
        if (failure === "401") return route.fulfill({ status: 401, json: {} });
        if (failure === "request access")
          return route.fulfill({
            status: 403,
            json: { error: { code: "IDENTITY_NOT_PROVISIONED" } },
          });
        return route.fulfill({
          json: {
            authenticated: true,
            csrfToken: "replacement",
            user: { id: profile.userId, role: profile.role },
          },
        });
      });
      await page.route("**/auth/request", (route) =>
        route.fulfill({ json: { state: "available" } }),
      );
      await page.route("**/api/v1/me", (route) =>
        route.fulfill({
          json:
            failure === "profile changed"
              ? { ...profile, userId: "other" }
              : profile,
        }),
      );
      await restoreCachedPage();
      await page.waitForURL(
        (url) =>
          url.pathname === "/login/" &&
          url.searchParams.get("return_to") === path,
      );
      expect(
        await page.evaluate(() => sessionStorage.getItem("revealed")),
      ).toBeNull();
      expect(reads.session).toBe(2);
      if (failure === "request access")
        expect(new URL(page.url()).searchParams.get("request")).toBe("1");
      const sessionPassed = failure !== "401" && failure !== "request access";
      const requiresProfile =
        path === "/admin/users/" || failure === "profile changed";
      expect(reads.profile).toBe(1 + Number(sessionPassed && requiresProfile));
    },
  );
}

it("keeps a late editor import failure separate from a pending history check", async () => {
  const reads = await setup();
  const editor = holdResponse(),
    session = holdResponse();
  const path = `/app/projects/${projectId}/edit/`;
  const importing = page.waitForRequest(/\/editor\.js$/);
  await page.route(/\/editor\.js$/, async (route) => {
    await editor.wait;
    await route.abort();
  });
  try {
    await page.goto(origin + path, { waitUntil: "domcontentloaded" });
    await importing;
    await page.locator("#session-content").waitFor();
    await page.route("**/auth/session", async (route) => {
      await session.wait;
      await route.fallback();
    });
    await restoreCachedPage();
    await expect.poll(() => reads.session).toBe(2);
    editor.release();
    await page
      .locator("#session-content #app-error:not(:empty)")
      .waitFor({ state: "attached" });
    await page.locator("#session-pending [role=status]").waitFor();
    await expectClosed();
    session.release();
    await page.locator("#session-content #app-error").waitFor();
    expect(page.url()).toBe(origin + path);
    expect(reads).toEqual({ session: 2, profile: 2 });
  } finally {
    editor.release();
    session.release();
  }
});

it.each([...entries, "/admin/notifications/"])(
  "hides cached %s and resumes its existing readers",
  async (path) => {
    const reads = await setup();
    await page.goto(origin + path);
    await page.locator("#session-content").waitFor();
    if (path === "/admin/notifications/")
      await expect.poll(() => reads.profile).toBe(2);
    const session = holdResponse(),
      profile = holdResponse();
    const initialProfiles = reads.profile;
    await page.route("**/auth/session", async (route) => {
      await session.wait;
      await route.fulfill({
        json: {
          authenticated: true,
          csrfToken: "renewed",
          user: { id: "first", role: "owner" },
        },
      });
    });
    await page.route("**/api/v1/me", async (route) => {
      await profile.wait;
      await route.fallback();
    });
    try {
      await restoreCachedPage();
      await expect.poll(() => reads.session).toBe(2);
      await expectClosed();
      expect(await page.locator("main").isVisible()).toBe(false);
      expect(
        await page
          .locator("body[hidden] #session-content[hidden][inert]")
          .count(),
      ).toBe(1);
      session.release();
      await expect.poll(() => reads.profile).toBe(initialProfiles + 1);
      await page.locator("#session-pending [role=status]").waitFor();
      await expectClosed();
      expect(await page.locator("main").isVisible()).toBe(false);
      expect(
        await page
          .locator("body[hidden] #session-content[hidden][inert]")
          .count(),
      ).toBe(1);
      profile.release();
      await page.locator("#session-content").waitFor();
      expect(reads.session).toBe(2);
    } finally {
      session.release();
      profile.release();
    }
  },
);
