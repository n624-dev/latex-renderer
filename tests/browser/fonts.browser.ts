import type { Browser, Request } from "playwright";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";

const web = createWebApp({ archive: new Uint8Array() } as ClientDistribution);
const origin = "https://renderer.invalid",
  path = "/app/api/v1/fonts",
  text = appCatalog("en");
const own = {
  id: "font_" + "a".repeat(32),
  filename: "Sample.ttf",
  family: "Sample",
  version: "v2",
  scope: "private",
  licenseName: "Example",
  size: 1200,
  state: "ready",
  engines: ["lualatex"],
  faces: [{ family: "Sample", style: "Bold", index: 0 }],
};
const shared = {
  ...own,
  id: "font_" + "b".repeat(32),
  scope: "shared",
  engines: ["xelatex", "lualatex"],
  filename: "Shared.otf",
};
let browser: Browser;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser.close();
});

async function fixture(admin = false) {
  const page = await newTestPage(browser, {
    viewport: { width: 360, height: 800 },
    locale: "en",
  });
  const errors: string[] = [],
    writes: Request[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  onTestFinished(async () => {
    await page.close();
    expect(errors).toEqual([]);
  });
  // WebKit omits Blob bytes from intercepted requests.
  await page.addInitScript(() => {
    const send = globalThis.fetch.bind(globalThis);
    globalThis.fetch = async (input, init) => {
      if (init?.method === "POST" && init.body instanceof Blob) {
        const bytes = new Uint8Array(await init.body.arrayBuffer());
        Object.assign(window, { fontUpload: Array.from(bytes) });
      }
      return send(input, init);
    };
  });
  await page.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      name = url.pathname;
    if (name === "/auth/session")
      return route.fulfill({ json: { csrfToken: "csrf" } });
    if (name === "/app/api/v1/me")
      return route.fulfill({ json: { isAdmin: admin, userId: "one" } });
    if (name.startsWith(path)) {
      if (request.method() !== "GET") {
        writes.push(request);
        if (request.headers()["x-csrf-token"] !== "csrf") errors.push("CSRF");
        if (name === path && writes.length === 1)
          return route.fulfill({
            status: 400,
            json: { error: { code: "INVALID_FONT" } },
          });
        if (request.method() === "DELETE")
          return route.fulfill({
            status: 409,
            json: { error: { code: "FONT_IN_USE" } },
          });
        return route.fulfill({ json: own });
      }
      if (name === path) {
        if (url.searchParams.get("includeFaces") !== "true")
          errors.push("missing faces");
        return route.fulfill({
          json: { items: [own, shared], nextCursor: null },
        });
      }
      return route.fulfill({
        json: {
          ...own,
          licenseText: "<img src=x>\nRights",
          createdAt: "2026-01-01T01:00:00Z",
        },
      });
    }
    const response = await web.request(url.href, {
      headers: { "Accept-Language": "en" },
    });
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await page.goto(origin + "/app/fonts/");
  const row = page.locator("#font-list tr").first();
  await row.waitFor();
  return { page, row, writes, dialog: page.locator("dialog[open]") };
}

it("shows faces and licence text safely and limits changes to private fonts", async () => {
  const { page, row, writes, dialog } = await fixture();
  expect(await row.innerText()).toContain("Sample Bold");
  expect(await row.innerText()).toContain("LuaLaTeX");
  expect(await row.innerText()).toContain("v2");
  expect(await page.locator("#font-list tr").last().innerText()).toContain(
    "XeLaTeX",
  );
  expect(
    await page.locator("#font-list tr").last().locator("summary").count(),
  ).toBe(0);
  expect(await row.locator("[data-action=share]").count()).toBe(0);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360);
  await row.locator("[data-action=detail]").press("Enter");
  await dialog.locator("pre").first().waitFor();
  expect(await dialog.locator("pre").first().textContent()).toContain(
    "<img src=x>",
  );
  expect(await dialog.locator("img").count()).toBe(0);
  expect(await dialog.locator("dl.kv dt").allTextContents()).toEqual([
    text.file,
    text.fontVersion,
    text.storageSize,
    text.createdTime,
    text.engine,
  ]);
  await page.setViewportSize({ width: 320, height: 780 });
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
  await row.locator("summary").click();
  await row.locator("[data-action=disable]").click();
  expect(await dialog.innerText()).toContain(text.fontPins);
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
  expect(writes).toHaveLength(0);
  await row.locator("summary").click();
  await row.locator("[data-action=delete]").click();
  await dialog.locator("[type=submit]").click();
  await dialog.locator(".dialog-error .notice").waitFor();
  expect(await dialog.locator(".dialog-error").innerText()).toContain(
    text.fontPins,
  );
  expect(writes[0]?.method()).toBe("DELETE");
});

it("requires an explicit redistribution check before sharing", async () => {
  const { page, row, dialog, writes } = await fixture(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await row.locator("summary").click();
  await row.locator("[data-action=share]").click();
  await dialog.locator("[type=submit]").click();
  expect(writes).toHaveLength(0);
  await dialog.getByLabel(text.fontRights).check();
  await dialog.locator("[type=submit]").click();
  await dialog.waitFor({ state: "hidden" });
  expect(writes[0]?.url()).toBe(origin + path + "/" + own.id + "/share");
  const second = page.locator(`#font-list tr[data-id="${shared.id}"]`);
  await second.locator("summary").click();
  await second.locator("[data-action=disable]").click();
  await dialog.locator("[type=submit]").click();
  await dialog.waitFor({ state: "hidden" });
  expect(writes[1]?.url()).toBe(origin + path + "/" + shared.id + "/disable");
});

it("checks UTF-8 byte limits and retains the form after a refused upload", async () => {
  const { page, writes, dialog } = await fixture();
  await page.locator("#font-upload").click();
  const bytes = Buffer.from([0, 1, 2, 255]);
  await dialog
    .locator("[type=file]")
    .setInputFiles({ name: own.filename, mimeType: "font/ttf", buffer: bytes });
  await dialog.locator("[name=version]").fill(own.version);
  const license = dialog.locator("[name=licenseName]");
  await license.fill("名".repeat(100));
  await dialog.locator("textarea").fill("A\nB");
  const submit = dialog.locator("[type=submit]");
  await submit.click();
  await dialog.locator(".notice").waitFor();
  expect(writes).toHaveLength(0);
  await license.fill("Example");
  await submit.click();
  await expect
    .poll(() => dialog.locator(".dialog-error").innerText())
    .toContain(text.fontInvalid);
  expect(writes[0]?.headers()["content-type"]).toBe("application/octet-stream");
  const uploaded = await page.evaluate(
    () => (window as typeof window & { fontUpload: number[] }).fontUpload,
  );
  expect(Buffer.from(uploaded)).toEqual(
    Buffer.concat([
      Buffer.from(
        JSON.stringify({
          filename: own.filename,
          version: own.version,
          licenseName: "Example",
          licenseText: "A\nB",
        }) + "\n",
      ),
      bytes,
    ]),
  );
  await submit.click();
  await dialog.waitFor({ state: "hidden" });
  expect(writes).toHaveLength(2);
});
