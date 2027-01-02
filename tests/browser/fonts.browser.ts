import { createHash } from "node:crypto";
import type { Browser, Request } from "playwright";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import { familyFixture, fontPage, own, shared } from "../fixtures/fonts.js";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";

const web = createWebApp({ archive: new Uint8Array() } as ClientDistribution);
const origin = "https://renderer.invalid",
  path = "/app/api/v1/fonts",
  text = appCatalog("en");
let browser: Browser;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser.close();
});

async function fixture(admin = false, disabled = false) {
  const page = await newTestPage(browser, {
    viewport: { width: 360, height: 800 },
    locale: "en",
    timezoneId: "UTC",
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
    if (name === "/app/api/v1/storage-usage")
      return route.fulfill({
        json: { quotaUsedBytes: 1024, quotaBytes: 4096 },
      });
    if (name === path + "/families")
      return route.fulfill({
        json: disabled
          ? {
              ...familyFixture(),
              items: familyFixture().items.map((item) => ({
                ...item,
                state: "disabled",
              })),
            }
          : familyFixture(),
      });
    if (name.startsWith(path)) {
      if (request.method() !== "GET") {
        writes.push(request);
        if (request.headers()["x-csrf-token"] !== "csrf") errors.push("CSRF");
        if (
          name === path + "/transfers" ||
          name === path + "/transfers/test/files"
        )
          return route.fulfill({
            status: 202,
            json: {
              transferId: "test",
              state: name.endsWith("/files") ? "added" : "upload",
              fontId: own.id,
            },
          });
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
        return route.fulfill({
          json: { id: own.id, action: name.split("/").at(-1) },
        });
      }
      if (name === path) {
        if (url.searchParams.get("includeFaces") !== "true")
          errors.push("missing faces");
        return route.fulfill({
          json: {
            ...fontPage,
            items: [own, { ...shared, source: "github-releases" }],
          },
        });
      }
      return route.fulfill({
        json: {
          ...own,
          shareTerms: [
            {
              ...own,
              share: "deny",
              licenseText: "No redistribution <img src=x>",
              faces: [
                {
                  ...own.faces[0],
                  fsType: 258,
                  licenseText: "Embedded terms <script>",
                },
              ],
            },
            {
              filename: "Second.ttf",
              licenseName: "Example",
              licenseText: "More terms",
              faces: [{ family: "Sample", style: "Regular", fsType: 0 }],
              share: "unknown",
            },
          ],
          licenseText: "<img src=x>\nRights " + "Example".repeat(70),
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

it("separates disabled status from the font link and limits the personal note to regular users", async () => {
  const { page, row } = await fixture(true, true);
  expect(await page.locator("#font-weekly-owners").count()).toBe(0);
  const mark = row.locator('.main button + .status[data-icon="stopped"]');
  expect(await mark.innerText()).toBe(text.disabled);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    expect(
      await mark.evaluate((node) => {
        const btn = node.previousElementSibling?.getBoundingClientRect();
        const badge = node.getBoundingClientRect();
        return (
          btn &&
          btn.right <= badge.left &&
          badge.top < btn.bottom &&
          btn.top < badge.bottom
        );
      }),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  expect(
    await mark.evaluate((node) => getComputedStyle(node).textDecorationLine),
  ).toBe("none");
  expect(await row.locator(".main button").innerText()).not.toContain(
    text.disabled,
  );
  expect(
    await row.locator("[data-action=share],[data-action=disable]").count(),
  ).toBe(0);
});

it("shows faces and licence text safely and limits changes to private fonts", async () => {
  const { page, row, writes, dialog } = await fixture();
  expect(await row.innerText()).toContain(
    "Sample (" + text.fontCount.replace("{count}", "2") + ")",
  );
  expect(await row.innerText()).toContain("LuaLaTeX");
  expect(await row.innerText()).toContain("v2");
  expect(await page.locator("#font-weekly-owners").innerText()).toBe(
    text.fontPersonalUpdates,
  );
  await page.locator("#shared-list").getByText("GitHub Releases").waitFor();
  expect(
    await page.locator("#app-fonts th:nth-child(2)").allTextContents(),
  ).toEqual([text.fontProvider, text.fontProvider]);
  expect(await page.locator("#shared-list tr").last().innerText()).toContain(
    "XeLaTeX",
  );
  expect(
    await page.locator("#shared-list tr").last().locator("summary").count(),
  ).toBe(0);
  expect(await row.locator("[data-action=share]").count()).toBe(0);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360);
  await row.locator("[data-action=detail]").press("Enter");
  await dialog.locator("pre").first().waitFor();
  expect(await dialog.locator(".tz").allInnerTexts()).toEqual(["Times in UTC"]);
  expect((await dialog.locator("time").innerText()).replace(/\s/g, " ")).toBe(
    "01/01/2026, 01:00 AM",
  );
  expect(await dialog.locator("pre").first().textContent()).toContain(
    "<img src=x>",
  );
  expect(await dialog.locator("img").count()).toBe(0);
  expect(
    await dialog
      .getByRole("button", { name: text.fontClose, exact: true })
      .count(),
  ).toBe(1);
  expect(
    await dialog.locator("dl.kv").first().locator("dt").allTextContents(),
  ).toEqual([
    text.file,
    text.fontVersion,
    text.storageSize,
    text.fontDate,
    text.engine,
    text.fontLicense,
  ]);
  expect(
    await dialog.locator(".font-faces li > div").allTextContents(),
  ).toEqual(["Regular 400", "Bold 700"]);
  expect(await dialog.locator("h3").allTextContents()).toContain(text.fontText);
  expect(await dialog.innerText()).not.toContain(own.id);
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const terms = dialog.locator("pre").first();
    expect(await terms.textContent()).toContain("Example".repeat(70));
    expect(
      await terms.evaluate(
        (node) => node.scrollWidth <= node.clientWidth && node.clientWidth > 0,
      ),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 320, height: 780 });
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
  await page.setViewportSize({ width: 1280, height: 800 });
  const columns = await page
    .locator("#app-fonts table")
    .evaluateAll((tables) =>
      tables.map((table) =>
        Array.from(
          table.querySelectorAll("th"),
          (cell) => cell.getBoundingClientRect().left,
        ),
      ),
    );
  expect(columns).toHaveLength(2);
  expect(
    await page.locator("#app-fonts section").evaluateAll((sections) =>
      sections.map((section) => {
        const title = section.querySelector("h2"),
          table = section.querySelector("table");
        return (
          !!title &&
          !!table &&
          table.getBoundingClientRect().top >
            title.getBoundingClientRect().bottom
        );
      }),
    ),
  ).toEqual([true, true]);
  expect(columns[0]).toEqual(columns[1]);
  await row.locator("[data-action=detail]").click();
  await dialog
    .getByRole("button", { name: text.fontClose, exact: true })
    .click();
  await dialog.waitFor({ state: "detached" });
  expect(writes).toHaveLength(0);
  await page.setViewportSize({ width: 320, height: 780 });
  await row.locator("summary").click();
  await row.locator("[data-action=disable]").click();
  expect(await dialog.innerText()).toContain(text.fontDisableNote);
  expect(await dialog.innerText()).not.toContain(text.fontPins);
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
  expect(writes).toHaveLength(0);
  await row.locator("summary").click();
  await row.locator("[data-action=delete]").click();
  expect(await dialog.innerText()).toContain(text.permanent);
  expect(await dialog.innerText()).not.toContain(text.fontPins);
  expect(await dialog.innerText()).not.toContain(text.fontDisableNote);
  await dialog.locator("[type=submit]").click();
  await dialog.locator(".dialog-error .notice").waitFor();
  expect(await dialog.locator(".dialog-error").innerText()).toContain(
    text.fontPins,
  );
  expect(writes[0]?.method()).toBe("DELETE");
});

it("requires confirmation of terms and audience even when the recorded terms prohibit sharing", async () => {
  const { page, row, dialog, writes } = await fixture(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await row.locator("summary").click();
  await row.locator("[data-action=share]").click();
  await dialog.getByText(text.fontShareDenied).waitFor();
  for (const message of [
    text.fontShareAccess,
    text.fontEmbedRestricted,
    text.fontEmbedWhole,
    text.fontShareUnknown,
    "No redistribution <img src=x>",
    "Embedded terms <script>",
    "Second.ttf",
    "More terms",
  ])
    expect(await dialog.innerText()).toContain(message);
  expect(await dialog.locator("img,script").count()).toBe(0);
  expect(
    await dialog.locator(".font-condition strong").allTextContents(),
  ).toEqual(["Sample Bold", "Sample Regular"]);
  expect(await dialog.locator(".font-condition").first().innerText()).toContain(
    text.fontEmbedWhole,
  );
  expect(
    await dialog.locator(".font-condition").last().innerText(),
  ).not.toContain(text.fontEmbedWhole);
  expect(await dialog.locator(".font-count").count()).toBe(0);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await dialog.locator("[type=submit]").click();
  expect(writes).toHaveLength(0);
  await dialog.getByLabel(text.fontRights).check();
  await dialog.locator("[type=submit]").click();
  await dialog.waitFor({ state: "hidden" });
  expect(writes[0]?.url()).toBe(origin + path + "/" + own.id + "/share");
  await page.locator("#shared-list tr").first().waitFor();
  expect(
    await page
      .locator(
        "#shared-list [data-action=delete], #shared-list [data-action=disable]",
      )
      .count(),
  ).toBe(0);
});

it("cannot confirm a different font or skip loading the sharing terms", async () => {
  const { page, row, writes, dialog } = await fixture(true);
  await page.route(origin + path + "/" + own.id, async (route) => {
    await route.fulfill({ json: { ...own, id: shared.id, shareTerms: [] } });
  });
  await row.locator("summary").click();
  await row.locator("[data-action=share]").click();
  await dialog.getByText(text.fontUnavailable).waitFor();
  expect(await dialog.locator("[type=submit]").isDisabled()).toBe(true);
  expect(await dialog.locator("[type=checkbox]").count()).toBe(0);
  expect(writes).toHaveLength(0);
});

it("uploads one ordered batch without declarations or automatic retries", async () => {
  const { page, dialog, writes } = await fixture();
  await page.locator("#font-upload").click();
  await dialog.getByText(text.selectFiles, { exact: true }).waitFor();
  expect(await dialog.innerText()).toContain(text.fontBatchLimit);
  expect(await dialog.innerText()).toContain("TTF, OTF, TTC, OTC");
  expect(await dialog.locator("[type=file]").getAttribute("accept")).toContain(
    ".otc",
  );
  await dialog.locator("[type=file]").setInputFiles({
    name: "bad name.ttf",
    mimeType: "font/ttf",
    buffer: Buffer.from([1]),
  });
  await dialog.locator("[type=submit]").click();
  await dialog.getByRole("alert").filter({ hasText: "bad name.ttf" }).waitFor();
  expect(writes).toHaveLength(0);
  expect(
    await dialog.locator("textarea,[name=licenseName],[name=version]").count(),
  ).toBe(0);
  const first = Buffer.from([0, 1, 2, 255]),
    second = Buffer.from([3, 4]);
  await dialog.locator("input[type=file]").setInputFiles([
    { name: "one.otc", mimeType: "font/otf", buffer: first },
    { name: "two.ttf", mimeType: "font/ttf", buffer: second },
  ]);
  expect(await dialog.locator("[data-files]").textContent()).toBe(
    "one.otc, two.ttf",
  );
  await dialog.locator("[type=submit]").click();
  await page.getByText(text.fontDone).waitFor();
  expect(writes.map((w) => w.url())).toEqual([
    origin + path + "/transfers",
    origin + path + "/transfers/test/files",
  ]);
  expect(writes[0]?.postDataJSON()).toEqual({
    scope: "private",
    request: {
      source: "local",
      files: [
        {
          filename: "one.otc",
          size: 4,
          sha256: createHash("sha256").update(first).digest("hex"),
        },
        {
          filename: "two.ttf",
          size: 2,
          sha256: createHash("sha256").update(second).digest("hex"),
        },
      ],
    },
  });
  expect(writes[1]?.headers()["content-type"]).toBe("application/octet-stream");
  const bytes = await page.evaluate(
    () => (window as typeof window & { fontUpload: number[] }).fontUpload,
  );
  expect(Buffer.from(bytes)).toEqual(Buffer.concat([first, second]));
});
