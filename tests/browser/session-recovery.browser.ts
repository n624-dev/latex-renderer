import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import { launchTestBrowser } from "../helpers/browser-engine.js";

const path = "/app/projects/?q=a%26b";
const owner = { userId: "first", role: "user" };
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

async function projects(signedIn = true) {
  page = await openAdminPage(browser, "en", () => undefined);
  const state = {
    signedIn,
    me: owner,
    token: "original",
    writes: [] as string[],
  };
  await page.route(origin + "/auth/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/auth/config")
      return route.fulfill({
        json: { backend: "native", methods: [{ id: "password" }] },
      });
    if (url.pathname === "/auth/logout") {
      state.signedIn = false;
      return route.fulfill({ status: 204 });
    }
    return state.signedIn
      ? route.fulfill({ json: { csrfToken: state.token } })
      : route.fulfill({ status: 401, json: {} });
  });
  await page.route(origin + "/app/api/v1/**", (route) => {
    const request = route.request();
    if (!state.signedIn) return route.fulfill({ status: 401, json: {} });
    if (request.url().endsWith("/me"))
      return route.fulfill({
        json: { ...state.me, isAdmin: state.me.role !== "user" },
      });
    if (request.method() === "POST") {
      state.writes.push(request.headers()["x-csrf-token"] ?? "");
      return route.fulfill({ json: {} });
    }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto(origin + path);
  if (signedIn)
    await page.locator("#projects-list").waitFor({ state: "attached" });
  return state;
}

async function expectLogin(expired: boolean) {
  await page.waitForURL(
    (url) =>
      url.pathname === "/login/" && url.searchParams.get("return_to") === path,
  );
  expect(new URL(page.url()).searchParams.get("reason")).toBe(
    expired ? "expired" : null,
  );
  await page.locator("#password-login").waitFor();
  expect(await page.locator("#login-expired").isVisible()).toBe(expired);
}

it("does not report expiry on a first visit", async () => {
  await projects(false);
  await expectLogin(false);
});

it("explains expiry on a later visit in this tab", async () => {
  const state = await projects();
  state.signedIn = false;
  await page.reload();
  await expectLogin(true);
});

it("forgets a normal sign-out before the next visit", async () => {
  await projects();
  await page
    .locator("#app-logout")
    .evaluate((button: HTMLButtonElement) => button.click());
  await page.waitForURL(origin + "/login/");
  await page.goto(origin + path);
  await expectLogin(false);
});

it.each([
  ["the original user", owner, true],
  ["another user", { ...owner, userId: "second" }, false],
  ["the original user with a new role", { ...owner, role: "admin" }, false],
] as const)(
  "checks the draft before continuing as %s",
  async (_, me, allowed) => {
    const state = await projects();
    await page.locator("#app-new-project").click();
    const field = page.locator("dialog input[name=displayName]");
    await field.fill("Unfinished");
    state.signedIn = false;
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    const signIn = page.locator("dialog a[href*='reason=expired']");
    await signIn.waitFor();
    expect(await signIn.getAttribute("target")).toBe("_blank");
    const submit = page.locator("dialog button[type=submit]");
    expect(await submit.isDisabled()).toBe(true);
    state.me = me;
    state.token = "renewed";
    state.signedIn = true;
    const checked = page.waitForResponse(origin + "/app/api/v1/me");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await (await checked).finished();
    await page.evaluate(
      () => new Promise<void>((done) => requestAnimationFrame(() => done())),
    );
    expect(await field.inputValue()).toBe("Unfinished");
    expect(await submit.isEnabled()).toBe(allowed);
    expect(state.writes).toEqual([]);
    if (allowed) {
      await submit.click();
      await expect.poll(() => state.writes).toEqual(["renewed"]);
    } else {
      await field.press("Enter");
      expect(await signIn.isVisible()).toBe(true);
      expect(state.writes).toEqual([]);
    }
  },
);
