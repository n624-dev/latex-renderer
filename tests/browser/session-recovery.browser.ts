import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { siteCatalog } from "../../apps/admin-web/src/site-messages.js";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import {
  launchTestBrowser,
  triggerRefreshAndWaitForBody,
} from "../helpers/browser-engine.js";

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
  ["/app/projects/", "#app-logout", "#app-error"],
  ["/admin/users/", "#logout", "#error"],
  ["/admin/docs/", "[data-session-logout]", "#session-error"],
])("stays on %s until the sign-out succeeds", async (path, button, error) => {
  page = await openAdminPage(browser, "en", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  let token = "original";
  let sessionStatus = 200;
  let answer: "refuse" | "disconnect" | "accept" = "refuse";
  const sent: (string | undefined)[] = [];
  await page.route(origin + "/app/api/v1/**", (route) =>
    route.fulfill({
      json: route.request().url().endsWith("/me")
        ? { ...owner, isAdmin: false }
        : { items: [], nextCursor: null },
    }),
  );
  await page.route(origin + "/auth/session", (route) =>
    route.fulfill({ status: sessionStatus, json: { csrfToken: token } }),
  );
  await page.route(origin + "/auth/logout", (route) => {
    sent.push(route.request().headers()["x-csrf-token"]);
    if (answer === "disconnect") return route.abort();
    return answer === "refuse"
      ? route.fulfill({ status: 403, json: {} })
      : route.fulfill({ status: 204 });
  });
  await page.goto(origin + path + "?locale=en");
  const menu = page.locator(".top .menu > summary");
  const signOut = async () => {
    await menu.click();
    await page.locator(button).click();
  };
  await menu.waitFor();
  // Another tab signed in again after this page was opened.
  token = "renewed";
  const text = siteCatalog("en");
  for (const [next, status, message, guidance] of [
    ["refuse", 200, text.signOutError, "Could not sign out. Please try again."],
    [
      "disconnect",
      200,
      "Could not reach the server.",
      "Could not reach the server. Check your connection and try again.",
    ],
    [
      "accept",
      503,
      text.sessionError,
      "Could not verify your session. Try signing out again.",
    ],
  ] as const) {
    answer = next;
    sessionStatus = status;
    await signOut();
    await expect
      .poll(() => page.locator(error).textContent())
      .toContain(message);
    expect(await page.locator(error).innerText()).toContain(guidance);
    expect(
      await page.locator("main > *:visible").first().getAttribute("id"),
    ).toBe(error.slice(1));
    expect(await menu.evaluate((node) => document.activeElement === node)).toBe(
      true,
    );
    expect(await page.locator(".top .menu[open]").count()).toBe(0);
    expect(
      await page.locator(error).evaluate((node) => {
        const box = node.getBoundingClientRect();
        return box.height > 0 && box.top >= 0 && box.bottom <= innerHeight;
      }),
    ).toBe(true);
    expect(new URL(page.url()).pathname).toBe(path);
    expect(await page.locator(button).isEnabled()).toBe(true);
    const notice = page.locator(
      error + ' > .notice.bad[data-icon="failure"]:only-child',
    );
    const details = notice.locator("details");
    expect(await details.locator("summary").innerText()).toBe(
      "Show technical details",
    );
    expect(await details.locator("code").isVisible()).toBe(false);
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      expect(
        await notice.evaluate((el) => {
          const main = el.closest("main");
          if (!main) throw new Error("Missing main");
          const style = getComputedStyle(main);
          const available =
            main.clientWidth -
            parseFloat(style.paddingLeft) -
            parseFloat(style.paddingRight);
          return (
            Math.abs(el.getBoundingClientRect().width - available) < 1 &&
            el.scrollWidth <= el.clientWidth
          );
        }),
      ).toBe(true);
    }
    expect(
      await details.evaluate((node) => getComputedStyle(node).marginBlockStart),
    ).toBe("8px");
    await details.locator("summary").press("Enter");
    const diagnostic = await details.locator("code").innerText();
    if (next === "disconnect") {
      expect(diagnostic).not.toBe("");
      expect(diagnostic).not.toBe(guidance);
    } else expect(diagnostic).toBe(guidance);
    await details.locator("summary").press("Enter");
  }
  if (path === "/admin/users/") {
    const refreshed = page.waitForRequest("**/admin/api/v1/notifications");
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await refreshed;
  }
  sessionStatus = 200;
  token = "";
  await signOut();
  await expect
    .poll(() => page.locator(error).innerText())
    .toContain(text.sessionReload);
  token = "renewed";
  await signOut();
  await page.waitForURL(origin + "/login/");
  expect(sent).toEqual(["renewed", "renewed", "renewed"]);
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
    await triggerRefreshAndWaitForBody(page, "/app/api/v1/me", "focus");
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
