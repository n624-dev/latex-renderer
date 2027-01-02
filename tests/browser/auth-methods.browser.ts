import { localizedAdminScript } from "../../apps/admin-web/src/assets/admin-script.js";
import { styles as shippedStyles } from "../../apps/admin-web/src/assets/styles.js";
import type { Browser, Page } from "playwright";
import {
  browserSettings,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";
import { routeWebFonts } from "../helpers/browser-web-fonts.js";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { readBrowserAsset } from "../../apps/admin-web/src/browser-assets.js";
import { siteCatalog } from "../../apps/admin-web/src/site-messages.js";
import { loginPage } from "../../apps/admin-web/src/templates-pages.js";
import { adminPage } from "../../apps/admin-web/src/templates-admin.js";
import { checkOrDivider, cssPixels } from "../helpers/browser-layout.js";

const loginScript = readBrowserAsset("login");
const adminScript = localizedAdminScript("ja", "users");
const origin = "http://127.0.0.1:43129";
const password = { id: "password" };
const oidc = { id: "oidc", displayName: "School Account" };
const native = (methods: unknown[]) => ({ backend: "native", methods });
const dual = native([password, oidc]);
const cloudflare = { backend: "cloudflare-access", methods: [] };
let browser: Browser | undefined;
const pages: Page[] = [];
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.close()));
});
afterAll(async () => {
  await browser?.close();
});

function gate() {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release };
}

interface FixtureOptions {
  locale?: "ja" | "de";
  config?: unknown;
  configFailure?: "http" | "json";
  admin?: boolean;
  sessionMode?: string;
  role?: string;
  configGate?: ReturnType<typeof gate>;
  loginGate?: ReturnType<typeof gate>;
  loginFails?: boolean;
  rejectPassword?: boolean;
  sessionFails?: boolean;
  query?: string;
}

async function fixture(options: FixtureOptions = {}) {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser);
  pages.push(page);
  if (options.admin && options.configGate) await page.clock.install();
  const state = { config: options.config ?? dual, invalidJson: false };
  const errors: string[] = [],
    unexpected: string[] = [];
  const writes: { path: string; body: unknown; csrf: string | undefined }[] =
    [];
  const sessionReads: string[] = [];
  const configRequests: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) {
      unexpected.push(request.url());
      await route.abort();
      return;
    }
    const respond = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (url.pathname === "/auth/config") {
      configRequests.push(url.pathname);
      await options.configGate?.pending;
      if (options.configFailure === "http") {
        await respond(
          { error: { message: "fixture config unavailable" } },
          503,
        );
      } else if (state.invalidJson || options.configFailure === "json") {
        await route.fulfill({
          contentType: "application/json",
          body: "not-json",
        });
      } else await respond(state.config);
    } else if (url.pathname === "/auth/session") {
      sessionReads.push(url.pathname);
      if (options.sessionFails)
        await respond({ error: { message: "fixture access denied" } }, 401);
      else
        await respond({
          csrfToken: "fixture-csrf",
          authMode: options.sessionMode ?? "oidc",
        });
    } else if (url.pathname === "/admin/api/v1/notifications") {
      await respond({ items: [] });
    } else if (url.pathname === "/admin/api/v1/me") {
      await respond({
        userId: "user_owner",
        role: options.role ?? "owner",
        displayName: "Owner",
      });
    } else if (
      url.pathname === "/admin/api/v1/users" &&
      request.method() === "GET"
    ) {
      await respond({
        items: [
          {
            id: "user_member",
            display_name: "Member",
            role: "user",
            status: "active",
            email: null,
            credential: { login_name: "member" },
            identities: [
              {
                id: "identity_member",
                provider: "oidc",
                issuer: "https://idp.example",
                subject: "member",
              },
            ],
          },
        ],
        nextCursor: null,
      });
    } else if (
      url.pathname === "/admin/api/v1/users" ||
      url.pathname === "/admin/api/v1/users/user_member/password" ||
      url.pathname === "/auth/password/login"
    ) {
      writes.push({
        path: url.pathname,
        body: request.postDataJSON(),
        csrf: request.headers()["x-csrf-token"],
      });
      if (options.rejectPassword) {
        await respond(
          { error: { code: "PASSWORD_POLICY", message: "Rejected" } },
          400,
        );
        return;
      }
      await options.loginGate?.pending;
      await respond(
        options.loginFails
          ? { error: { message: "fixture login denied" } }
          : { ok: true },
        options.loginFails ? 401 : 200,
      );
    } else if (url.pathname === "/login/" || url.pathname === "/admin/users/") {
      await route.fulfill({
        contentType: "text/html",
        body: options.admin ? adminPage("users") : loginPage(options.locale),
      });
    } else if (
      /^\/assets\/[a-f0-9]{24}\/login\.js$/.test(url.pathname) ||
      url.pathname === "/admin/assets/admin.js"
    ) {
      await route.fulfill({
        contentType: "application/javascript",
        body: options.admin ? adminScript : loginScript,
      });
    } else if (
      url.pathname.endsWith("styles.css") ||
      url.pathname.endsWith("site.js")
    ) {
      await route.fulfill({
        contentType: url.pathname.endsWith(".css")
          ? "text/css"
          : "application/javascript",
        body: url.pathname.endsWith(".css")
          ? shippedStyles
          : options.admin
            ? readBrowserAsset("site")
            : "",
      });
    } else if (
      url.pathname === "/auth/oidc/start" ||
      url.pathname === "/app/" ||
      url.pathname === "/app/history/"
    ) {
      await route.fulfill({
        contentType: "text/html",
        body: "<h1>Navigation completed</h1>",
      });
    } else {
      unexpected.push(url.pathname);
      await route.abort();
    }
  });
  await routeWebFonts(page, origin);
  await page.goto(
    origin +
      (options.admin ? "/admin/users/" : "/login/") +
      (options.query ?? ""),
    // The async admin scripts can still be starting at DOMContentLoaded.
    // Finish navigation before resizing the Firefox viewport. API reads
    // still run independently and are checked by the individual tests.
    { waitUntil: options.admin ? "load" : "domcontentloaded" },
  );
  return {
    page,
    state,
    writes,
    errors,
    unexpected,
    sessionReads,
    configRequests,
  };
}

async function ready(page: Page, admin = false) {
  try {
    await page
      .locator(admin ? "#user-create" : "#login-methods button")
      .first()
      .waitFor({ state: "visible", timeout: 10_000 });
  } catch (error) {
    const messages = await page
      .locator("#error, #login-message")
      .allTextContents();
    throw new Error(
      `Authentication UI did not become ready: ${messages.join("; ")}`,
      { cause: error },
    );
  }
}

// Wait for explicit fixture/UI conditions, allowing slow local/CI scheduling.
// No test retry: an actual application failure still fails within this bound.
function waitFor(assertion: () => void | Promise<void>) {
  return vi.waitFor(assertion, { timeout: 10_000, interval: 50 });
}

async function discardEdits(page: Page) {
  await page.keyboard.press("Escape");
  await page
    .locator('dialog[aria-labelledby^="discard-title-"] .danger')
    .click();
  await expect.poll(() => page.locator("dialog[open]").count()).toBe(0);
}

async function checkPasswordToggle(page: Page) {
  const input = page.locator('[name="password"]');
  const button = page.locator(".secret-field button");
  expect(await input.getAttribute("type")).toBe("password");
  expect(await button.getAttribute("type")).toBe("button");
  expect(await button.getAttribute("aria-label")).toBe("パスワードを表示");
  expect(await button.getAttribute("aria-pressed")).toBeNull();
  await input.fill("fixture-password-123");
  await input.evaluate((node: HTMLInputElement) =>
    node.setSelectionRange(2, 6),
  );
  const geometry = () =>
    input.evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      const eye = node.nextElementSibling?.getBoundingClientRect();
      return {
        width: bounds.width,
        height: bounds.height,
        separate:
          !!eye &&
          bounds.right <= eye.left &&
          eye.width >= 44 &&
          eye.height >= 44,
      };
    });
  const before = await geometry();
  expect(before.separate).toBe(true);
  await button.click();
  expect(await input.inputValue()).toBe("fixture-password-123");
  expect(
    await input.evaluate((node: HTMLInputElement) => [
      node.type,
      document.activeElement === node,
      node.selectionStart,
      node.selectionEnd,
      // Firefox reports an empty property while the field shows its text.
      node.getAttribute("autocomplete"),
      node.spellcheck,
      node.getAttribute("autocorrect"),
      node.getAttribute("autocapitalize"),
    ]),
  ).toEqual([
    "text",
    true,
    2,
    6,
    (await page.locator("dialog[open]").count())
      ? "new-password"
      : "current-password",
    false,
    "off",
    "none",
  ]);
  expect(await geometry()).toEqual(before);
  expect(await button.getAttribute("aria-label")).toBe("パスワードを隠す");
  await button.focus();
  await page.keyboard.press("Space");
  expect(await button.evaluate((node) => node === document.activeElement)).toBe(
    true,
  );
  expect(await input.getAttribute("type")).toBe("password");
  expect(await input.inputValue()).toBe("fixture-password-123");
  await page.keyboard.press("Enter");
  expect(await input.getAttribute("type")).toBe("text");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

it.each([320, 1200])(
  "preserves sign-in edits and masks on page exit and submit at %ipx",
  async (width) => {
    const { page, writes, errors } = await fixture({ loginFails: true });
    await page.setViewportSize({ width, height: 850 });
    await ready(page);
    await page.locator('[name="loginName"]').fill("member");
    await checkPasswordToggle(page);
    const password = page.locator('[name="password"]');
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    expect(await password.getAttribute("type")).toBe("password");
    await page.locator(".secret-field button").click();
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
      Reflect.deleteProperty(document, "hidden");
    });
    expect(await password.getAttribute("type")).toBe("password");
    await page.locator(".secret-field button").click();
    expect(writes).toHaveLength(0);
    await page.locator("#password-login button[type=submit]").click();
    expect(await password.getAttribute("type")).toBe("password");
    await expect.poll(() => writes.length).toBe(1);
    expect(errors).toEqual([]);
  },
);

for (const action of ["create", "reset"]) {
  it.each([320, 1200])(
    "generates and masks passwords in " + action + " at %ipx",
    async (width) => {
      const { page, writes, errors, unexpected } = await fixture({
        admin: true,
        config: native([password]),
        rejectPassword: true,
      });
      await page.setViewportSize({ width, height: 850 });
      await ready(page, true);
      if (action === "create") await page.locator("#user-create").click();
      else {
        await page
          .locator("details.row-options:has([data-u-password]) summary")
          .click();
        await page.locator("[data-u-password]").click();
      }
      const dialog = page.locator("dialog[open]");
      const input = dialog.locator("#user-password");
      await dialog.locator('[name="loginName"]').fill("member");
      await dialog
        .locator(
          action === "create" ? '[name="displayName"]' : '[name="reason"]',
        )
        .fill("Member");
      expect(await dialog.locator("#password-policy").textContent()).toContain(
        "12",
      );
      await page.evaluate(() => {
        let storageWrites = 0;
        Storage.prototype.setItem = () => {
          storageWrites++;
        };
        Object.defineProperty(window, "storageWrites", {
          get: () => storageWrites,
        });
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText(text: string) {
              document.body.dataset.copiedCurrent = String(
                text ===
                  document.querySelector<HTMLInputElement>("#user-password")
                    ?.value,
              );
              return Promise.resolve();
            },
          },
        });
      });
      await input.pressSequentially("short");
      await dialog.locator("button[type=submit]").click();
      expect(await input.getAttribute("aria-invalid")).toBe("true");
      expect(writes).toHaveLength(0);
      await checkPasswordToggle(page);
      await page.locator(".secret-field button").click();
      await dialog.locator("[data-generate-password]").click();
      expect(await input.getAttribute("type")).toBe("text");
      expect(await dialog.locator("[data-save-password]").isVisible()).toBe(
        true,
      );
      expect(
        await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      await dialog.locator("[data-copy-password]").click();
      expect(
        await page.evaluate(() => document.body.dataset.copiedCurrent),
      ).toBe("true");
      expect(
        await input.evaluate((node: HTMLInputElement) => {
          const value = node.value;
          return (
            value.length === 24 &&
            ![
              location.href,
              document.body.innerText,
              JSON.stringify(localStorage),
              JSON.stringify(sessionStorage),
            ].some((text) => text.includes(value)) &&
            Reflect.get(window, "storageWrites") === 0
          );
        }),
      ).toBe(true);
      expect(writes).toHaveLength(0);
      await dialog.locator("button[type=submit]").click();
      await expect.poll(() => input.getAttribute("aria-invalid")).toBe("true");
      expect(await input.getAttribute("type")).toBe("password");
      expect(await dialog.locator("#password-error").innerText()).toContain(
        "ログイン名",
      );
      expect(writes).toHaveLength(1);
      expect(writes[0]?.csrf).toBe("fixture-csrf");
      expect(writes[0]?.path).toBe(
        action === "create"
          ? "/admin/api/v1/users"
          : "/admin/api/v1/users/user_member/password",
      );
      await dialog.locator("[data-generate-password]").click();
      expect(await input.getAttribute("aria-invalid")).toBeNull();
      expect(await input.getAttribute("type")).toBe("text");
      const original = await input.elementHandle();
      await discardEdits(page);
      // The dialog loses "open" before its close event clears the field.
      await expect
        .poll(() =>
          original.evaluate(
            (node) =>
              node instanceof HTMLInputElement && [node.type, node.value],
          ),
        )
        .toEqual(["password", ""]);
      expect(errors).toEqual([]);
      expect(unexpected).toEqual([]);
    },
  );
}

describe("shipped login UI", () => {
  it("keeps a long owner form usable after rotation and layout zoom", async () => {
    const f = await fixture({ admin: true });
    await ready(f.page, true);
    await f.page.setViewportSize({ width: 780, height: 900 });
    await f.page.evaluate(() => {
      document.documentElement.style.zoom = "2";
    });
    await f.page.locator("#user-create").click();
    await f.page
      .locator("dialog select[name=authenticationType]")
      .selectOption("password");
    const dialog = f.page.locator("dialog[open]");
    await dialog
      .locator('[name="displayName"]:visible')
      .fill("長い表示名".repeat(35));
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await f.page.evaluate(() => {
      document.documentElement.style.zoom = "1";
    });
    await f.page.setViewportSize({ width: 844, height: 390 });
    const submit = dialog.locator('button[type="submit"]:visible');
    await submit.scrollIntoViewIfNeeded();
    const box = await submit.boundingBox();
    if (box === null) throw new Error("Submit button has no visible bounds");
    expect(box.y + box.height).toBeLessThanOrEqual(390);
    await discardEdits(f.page);
    expect(f.writes).toEqual([]);
    expect(f.errors).toEqual([]);
  });

  it.each([320, 390, 768, 1024, 1440])(
    "keeps login and admin controls usable at %ipx with shipped CSS",
    async (width) => {
      for (const admin of [false, true]) {
        const f = await fixture({ admin });
        await f.page.setViewportSize({ width, height: 900 });
        await ready(f.page, admin);
        await f.page.emulateMedia({
          colorScheme: "dark",
          reducedMotion: "reduce",
        });
        expect(
          await f.page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        const buttons = await f.page
          .locator("button:visible, a.button:visible")
          .all();
        expect(buttons.length).toBeGreaterThan(0);
        for (const button of buttons) {
          const box = await button.boundingBox();
          if (box === null) throw new Error("Control has no visible bounds");
          expect(cssPixels(box.height)).toBeGreaterThanOrEqual(
            width <= 720 || browserSettings().hasTouch ? 44 : 36,
          );
        }
        expect(f.errors).toEqual([]);
      }
    },
  );

  it.each([320, 768, 1024])(
    "keeps a long administrative dialog scrollable and keyboard-dismissable at %ipx",
    async (width) => {
      const f = await fixture({ admin: true });
      await f.page.setViewportSize({ width, height: 600 });
      await ready(f.page, true);
      const opener = f.page.locator("#user-create");
      await opener.click();
      await f.page
        .locator("dialog select[name=authenticationType]")
        .selectOption("password");
      const dialog = f.page.locator("dialog[open]");
      await dialog.waitFor({ state: "visible" });
      const bounds = await dialog.boundingBox();
      if (bounds === null) throw new Error("Dialog has no visible bounds");
      expect(bounds.width).toBeLessThanOrEqual(width);
      expect(bounds.height).toBeLessThanOrEqual(600);
      expect(
        await dialog.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      const submit = dialog.locator('button[type="submit"]:visible');
      await submit.scrollIntoViewIfNeeded();
      const buttonBounds = await submit.boundingBox();
      if (buttonBounds === null)
        throw new Error("Submit button has no visible bounds");
      expect(cssPixels(buttonBounds.height)).toBeGreaterThanOrEqual(
        width <= 720 || browserSettings().hasTouch ? 44 : 36,
      );
      expect(buttonBounds.y + buttonBounds.height).toBeLessThanOrEqual(600);
      await f.page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await expect
        .poll(() =>
          opener.evaluate((element) => document.activeElement === element),
        )
        .toBe(true);
      expect(f.errors).toEqual([]);
    },
  );
  it.each(["http", "json"] as const)(
    "shows configuration %s failures without alternative login controls",
    async (configFailure) => {
      const { page, errors, writes, sessionReads } = await fixture({
        configFailure,
      });
      await waitFor(async () =>
        expect(
          await page.locator("#login-message").textContent(),
        ).not.toContain("確認しています"),
      );
      expect(await page.locator("#login-message").textContent()).not.toBe("");
      expect(
        await page
          .locator("#login-methods button, #login-methods input")
          .count(),
      ).toBe(0);
      expect(writes).toEqual([]);
      expect(sessionReads).toEqual([]);
      expect(errors).toEqual([]);
    },
  );
  it.each([
    [native([password]), true, false],
    [native([oidc]), false, true],
    [dual, true, true],
    [cloudflare, false, true],
    [{ mode: "password" }, true, false],
    [{ mode: "oidc" }, false, true],
    [{ mode: "cloudflare-access" }, false, true],
  ])(
    "renders only enabled methods: %j",
    async (config, hasPassword, hasExternal) => {
      const { page, errors, unexpected } = await fixture({ config });
      await ready(page);
      expect(await page.locator("#password-login").count()).toBe(
        Number(hasPassword),
      );
      expect(await page.locator("#external-login").count()).toBe(
        Number(hasExternal),
      );
      expect(await page.locator("#login-methods .or").count()).toBe(
        Number(hasPassword && hasExternal),
      );
      if (hasPassword) {
        expect(
          await page.locator('[name="password"]').getAttribute("autocomplete"),
        ).toBe("current-password");
        expect(
          await page.locator('[name="password"]').getAttribute("minlength"),
        ).toBe("12");
      }
      expect(errors).toEqual([]);
      expect(unexpected).toEqual([]);
    },
  );

  it("distinguishes expired sessions from ordinary return links", async () => {
    for (const expired of [true, false]) {
      const { page } = await fixture({
        query:
          "?return_to=%2Fapp%2Fhistory%2F" + (expired ? "&reason=expired" : ""),
      });
      await ready(page);
      expect(await page.locator("#login-expired").isVisible()).toBe(expired);
      expect(await page.locator(".auth .links a").count()).toBe(4);
      expect(await page.locator(".or").textContent()).toBe("または");
      await page.locator("#external-login").click();
      await page.waitForURL((url) => url.pathname === "/auth/oidc/start");
      expect(new URL(page.url()).searchParams.get("return_to")).toBe(
        "/app/history/",
      );
    }
  });

  it.each([
    ["incomplete", "signInIncomplete"],
    ["timeout", "signInTimeout"],
    ["unavailable", "signInUnavailable"],
    ["contact", "signInContact"],
  ] as const)(
    "explains why an external login returned (%s) and lets the user retry",
    async (reason, key) => {
      for (const locale of ["ja", "de"] as const) {
        const { page, errors } = await fixture({
          locale,
          config: dual,
          query: `?reason=${reason}&return_to=%2Fapp%2Fhistory%2F`,
        });
        await ready(page);
        const message = page.locator("#login-message[role=alert]");
        expect(await message.textContent()).toBe(siteCatalog(locale)[key]);
        expect(await message.isVisible()).toBe(true);
        await page.locator("#external-login").click();
        await page.waitForURL((url) => url.pathname === "/auth/oidc/start");
        expect(new URL(page.url()).searchParams.get("return_to")).toBe(
          "/app/history/",
        );
        expect(errors).toEqual([]);
      }
    },
  );

  it("ignores an unknown login reason", async () => {
    const { page } = await fixture({
      query: "?reason=" + encodeURIComponent("<b>Call this number</b>"),
    });
    await ready(page);
    expect(await page.locator("#login-message").textContent()).toBe("");
    expect(await page.locator("body").textContent()).not.toContain("number");
  });

  it.each(["ja", "de"] as const)(
    "centres the login separator in %s",
    async (locale) => {
      const { page } = await fixture({ locale, config: dual });
      await ready(page);
      const divider = page.locator(
        "#password-login + .or:has(+ #external-login)",
      );
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        for (const width of [1200, 320]) {
          await page.setViewportSize({ width, height: 800 });
          await checkOrDivider(divider, locale === "ja" ? "または" : "oder");
        }
      }
    },
  );

  it("does not pre-render credentials before configuration is received", async () => {
    const configGate = gate();
    const { page, configRequests } = await fixture({ configGate });
    try {
      await waitFor(() => expect(configRequests).toHaveLength(1));
      expect(
        await page.locator("#password-login, #external-login").count(),
      ).toBe(0);
      expect(await page.locator("#login-message").textContent()).toContain(
        "確認しています",
      );
    } finally {
      configGate.release();
    }
    await ready(page);
  });

  it.each([
    {},
    { mode: "typo" },
    { ...dual, methods: [] },
    { mode: "password", backend: "native" },
  ])("fails closed for invalid config: %j", async (config) => {
    const { page, errors, sessionReads } = await fixture({ config });
    await waitFor(async () =>
      expect(await page.locator("#login-message").textContent()).toContain(
        "管理者へ",
      ),
    );
    expect(
      await page.locator("#login-methods input, #login-methods button").count(),
    ).toBe(0);
    expect(sessionReads).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("treats a provider display label as literal text", async () => {
    const label = '<img src=x onerror="window.injected=true">';
    const { page, unexpected } = await fixture({
      config: native([{ ...oidc, displayName: label }]),
    });
    await ready(page);
    expect(await page.locator("#external-login").textContent()).toBe(
      label + "でログイン",
    );
    expect(await page.locator("#login-methods img").count()).toBe(0);
    expect(await page.evaluate(() => Object.hasOwn(window, "injected"))).toBe(
      false,
    );
    expect(unexpected).toEqual([]);
  });

  it("sends one password request, permits retry on failure, and retains the OIDC option", async () => {
    const loginGate = gate();
    const { page, writes, errors } = await fixture({
      loginGate,
      loginFails: true,
    });
    await ready(page);
    await page.locator('[name="loginName"]').fill("member");
    await page.locator('[name="password"]').fill("fixture-password-123");
    try {
      await page.locator("#password-login").evaluate((form) => {
        form.dispatchEvent(new Event("submit", { cancelable: true }));
        form.dispatchEvent(new Event("submit", { cancelable: true }));
      });
      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]?.body).toEqual({
        loginName: "member",
        password: "fixture-password-123",
      });
      expect(
        await page.locator("#password-login button[type=submit]").isDisabled(),
      ).toBe(true);
      expect(await page.locator("#external-login").isEnabled()).toBe(true);
    } finally {
      loginGate.release();
    }
    await waitFor(async () =>
      expect(
        await page.locator("#password-login button[type=submit]").isEnabled(),
      ).toBe(true),
    );
    expect(await page.locator("#login-message").textContent()).toContain(
      "fixture login denied",
    );
    await page.locator("#password-login button[type=submit]").click();
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(errors).toEqual([]);
  });

  it("finishes password login at the fixed safe return path", async () => {
    const { page, writes } = await fixture({
      query: "?return_to=%2Fapp%2Fhistory%2F",
    });
    await ready(page);
    await page.locator('[name="loginName"]').fill("member");
    await page.locator('[name="password"]').fill("fixture-password-123");
    await page.locator("#password-login button[type=submit]").click();
    await page.waitForURL(origin + "/app/history/");
    expect(writes).toHaveLength(1);
  });

  it.each([
    "/app/history/",
    "//evil.example/",
    "/\\evil.example/",
    "/bad\npath",
    "/" + "x".repeat(2048),
  ])(
    "preserves safe OIDC return paths and rejects unsafe ones: %s",
    async (candidate) => {
      const { page, writes } = await fixture({
        config: native([oidc]),
        query: "?return_to=" + encodeURIComponent(candidate),
      });
      await ready(page);
      await page.locator("#external-login").click();
      await page.waitForURL((url) => url.pathname === "/auth/oidc/start");
      expect(new URL(page.url()).searchParams.get("return_to")).toBe(
        candidate === "/app/history/" ? candidate : "/app/",
      );
      expect(writes).toEqual([]);
    },
  );

  it("uses only the Access session endpoint for the Cloudflare backend", async () => {
    const { page, sessionReads, writes } = await fixture({
      config: cloudflare,
    });
    await ready(page);
    await page.locator("#external-login").click();
    await page.waitForURL(origin + "/app/");
    expect(sessionReads).toHaveLength(1);
    expect(writes).toEqual([]);
  });

  it("permits retry after an Access session failure without enabling native methods", async () => {
    const { page, sessionReads, writes, errors } = await fixture({
      config: cloudflare,
      sessionFails: true,
    });
    await ready(page);
    await page.locator("#external-login").click();
    await waitFor(async () =>
      expect(await page.locator("#login-message").textContent()).toContain(
        "fixture access denied",
      ),
    );
    expect(await page.locator("#external-login").isEnabled()).toBe(true);
    expect(await page.locator("#password-login").count()).toBe(0);
    await page.locator("#external-login").click();
    await waitFor(() => expect(sessionReads).toHaveLength(2));
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});

describe("shipped admin authentication controls", () => {
  it("waits for admin initialization when configuration takes more than one second", async () => {
    const configGate = gate();
    const { page, errors, writes, configRequests } = await fixture({
      admin: true,
      configGate,
    });
    try {
      await expect.poll(() => configRequests).toEqual(["/auth/config"]);
      await page.clock.fastForward(2_000);
      configGate.release();
      await expect
        .poll(() => page.locator("#user-create").isVisible())
        .toBe(true);
      expect(await page.locator("[data-u-password]").count()).toBe(1);
      expect(errors).toEqual([]);
      expect(writes).toEqual([]);
    } finally {
      configGate.release();
    }
  });

  it.each([
    [native([password]), "oidc", "owner", true, true, false],
    [native([oidc]), "password", "owner", false, false, true],
    [dual, "oidc", "owner", true, true, true],
    [dual, "password", "admin", false, true, true],
    [cloudflare, "cloudflare-access", "owner", false, false, true],
  ])(
    "uses configured capabilities, not session provenance: %j / %s / %s",
    async (config, sessionMode, role, canReset, hasPassword, hasSubject) => {
      const { page, errors, unexpected } = await fixture({
        admin: true,
        config,
        sessionMode,
        role,
      });
      await ready(page, true);
      expect(await page.locator("[data-u-password]").count()).toBe(
        Number(canReset),
      );
      expect(
        await page.locator('td[data-label="ログイン方法"]').textContent(),
      ).toBe("パスワード, OpenID Connect");
      await page.locator("#user-create").click();
      expect(await page.locator('dialog [name="password"]').count()).toBe(
        Number(hasPassword),
      );
      expect(await page.locator('dialog [name="subject"]').count()).toBe(
        Number(hasSubject),
      );
      expect(
        await page
          .locator('dialog [name="role"] option[value="owner"]')
          .count(),
      ).toBe(role === "owner" ? Number(hasPassword) + Number(hasSubject) : 0);
      expect(
        await page.locator('dialog button[type="submit"]:visible').count(),
      ).toBe(Number(hasPassword && !hasSubject));
      expect(
        await page.locator("dialog select[name=authenticationType]").count(),
      ).toBe(Number(hasPassword && hasSubject));
      expect(await page.locator("dialog button[type=submit]").count()).toBe(1);
      if (hasSubject)
        expect(await page.locator('dialog [name="subject"]').isDisabled()).toBe(
          true,
        );
      expect(errors).toEqual([]);
      expect(unexpected).toEqual([]);
    },
  );

  it.each([cloudflare, native([oidc])])(
    "explains requests first and keeps manual creation keyboard accessible on a phone with %j",
    async (config) => {
      const { page, writes, errors } = await fixture({ admin: true, config });
      await page.setViewportSize({ width: 320, height: 600 });
      await ready(page, true);
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: (value: string) => {
              document.body.dataset.copied = value;
            },
          },
        });
      });
      await page.locator("#user-create").press("Enter");
      const dialog = page.locator("dialog[open]");
      await dialog
        .getByText(/ログインして「利用を申請」.*管理者.*承認/)
        .waitFor();
      expect(await dialog.locator("[data-site-address]").inputValue()).toBe(
        origin + "/app/",
      );
      await dialog.locator("[data-copy-address]").press("Enter");
      expect(await page.locator("body").getAttribute("data-copied")).toBe(
        origin + "/app/",
      );
      const manual = dialog.locator("details");
      expect(await manual.locator("summary").textContent()).toBe(
        "識別子を指定して登録",
      );
      expect(await dialog.locator("form :invalid").count()).toBe(0);
      expect(
        await dialog.locator('button[type="submit"]:visible').count(),
      ).toBe(0);
      await manual.locator("summary").press("Enter");
      await manual.locator('[name="displayName"]:enabled').waitFor();
      await page.keyboard.press("Tab");
      expect(await manual.locator('[name="displayName"]:focus').count()).toBe(
        1,
      );
      for (const name of [
        "displayName",
        "email",
        "role",
        "subject",
        "preferredUsername",
      ])
        await manual.locator(`[name="${name}"]`).waitFor();
      await manual.locator('[name="displayName"]').fill("Member");
      await dialog.locator('button[type="submit"]').press("Enter");
      expect(await manual.locator('[name="subject"]:invalid').count()).toBe(1);
      expect(writes).toEqual([]);
      expect(
        await dialog.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      await manual.locator('[name="subject"]').fill("provider-member");
      await manual.locator('[name="subject"]').press("Enter");
      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]?.body).toEqual({
        displayName: "Member",
        role: "user",
        email: null,
        authentication: { type: "external", subject: "provider-member" },
      });
      expect(errors).toEqual([]);
    },
  );

  it("does not direct people to a disabled request queue", async () => {
    const { page } = await fixture({
      admin: true,
      config: {
        ...native([oidc]),
        requestsEnabled: false,
        publicOrigin: "https://site.example.test",
      },
    });
    await ready(page, true);
    await page.locator("#user-create").click();
    await page.getByText(/利用申請は無効です/).waitFor();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { value: undefined });
    });
    await page.locator("[data-copy-address]").click();
    expect(
      await page
        .locator("[data-site-address]")
        .evaluate((input: HTMLInputElement) =>
          input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0),
        ),
    ).toBe("https://site.example.test/app/");
    expect(await page.locator("dialog summary").textContent()).toBe(
      "識別子を指定して登録",
    );
  });

  it.each(["password", "external"])(
    "submits only the selected %s fields with CSRF protection",
    async (type) => {
      const label = '<img src=x onerror="window.injected=true">';
      const { page, writes, errors } = await fixture({
        admin: true,
        config: native([password, { ...oidc, displayName: label }]),
      });
      await ready(page, true);
      await page.locator("#user-create").click();
      const dialog = page.locator("dialog");
      const direct = dialog.locator("[data-method=password]");
      const method = dialog.locator("select[name=authenticationType]");
      expect(await direct.isVisible()).toBe(false);
      await method.selectOption("password");
      const manual = dialog.locator("details");
      const summary = manual.locator("summary");
      expect(await summary.textContent()).toBe("識別子を指定して登録");
      expect(await manual.locator("dd").textContent()).toBe(label);
      expect(await dialog.locator("img").count()).toBe(0);
      await direct.locator('[name="password"]').fill("discard-this-password");
      await method.selectOption("external");
      expect(await direct.isVisible()).toBe(false);
      await summary.press("Enter");
      await manual.locator('[name="displayName"]').fill("Other");
      await manual.locator('[name="email"]').fill("invalid");
      let authentication: unknown;
      if (type === "password") {
        await method.selectOption("password");
        await waitFor(async () =>
          expect(await manual.locator('[name="email"]').isDisabled()).toBe(
            true,
          ),
        );
        expect(await manual.isVisible()).toBe(false);
        await direct.locator('[name="loginName"]').fill("new-member");
        await direct.locator('[name="password"]').fill("fixture-password-123");
        authentication = {
          type: "password",
          loginName: "new-member",
          password: "fixture-password-123",
        };
      } else {
        await manual
          .locator('[name="subject"]')
          .fill("explicit-provider-subject");
        await manual
          .locator('[name="preferredUsername"]')
          .fill("provider-name");
        authentication = {
          type: "external",
          subject: "explicit-provider-subject",
          preferredUsername: "provider-name",
        };
      }
      const active = type === "password" ? direct : manual;
      await active.locator('[name="displayName"]').fill("New Member");
      await active.locator('[name="email"]').fill("member@example.invalid");
      await active.locator('[name="email"]').press("Enter");
      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toEqual({
        path: "/admin/api/v1/users",
        csrf: "fixture-csrf",
        body: {
          email: "member@example.invalid",
          displayName: "New Member",
          role: "user",
          authentication,
        },
      });
      await waitFor(async () =>
        expect(await page.locator("dialog").count()).toBe(0),
      );
      expect(errors).toEqual([]);
    },
  );

  it.each(["bad-selection", "invalid-json"])(
    "removes stale controls when config refresh fails: %s",
    async (failure) => {
      const { page, state, writes, errors } = await fixture({ admin: true });
      await ready(page, true);
      if (failure === "invalid-json") state.invalidJson = true;
      else state.config = { backend: "native", methods: [] };
      await page
        .locator("#refresh")
        .evaluate((button: HTMLElement) => button.click());
      await waitFor(async () =>
        expect(await page.locator("#error").textContent()).not.toBe(""),
      );
      expect(
        await page.locator("#user-create, [data-u-password]").count(),
      ).toBe(0);
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    },
  );
});
