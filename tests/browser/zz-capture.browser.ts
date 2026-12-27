import { mkdirSync } from "node:fs";
import { expect, it } from "vitest";
import { screens, useScreenFixture } from "../helpers/browser-screens.js";
import type { Page } from "playwright";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
import { openClientSetupScreen } from "../helpers/client-screen.js";
import { openGatewayScreen } from "../helpers/gateway-screen.js";
const openPage = useScreenFixture();
const dir = "shots/pages";
mkdirSync(dir, { recursive: true });
it.each(Object.entries(screens))("captures %s", async (name, screen) => {
  const { page, origin } = await openPage(screen.answers, "ja-JP");
  const notes: string[] = [];
  try {
    const path = screen.path.replace("/en/", "/ja/").replace("locale=en", "locale=ja");
    for (const [size, width, height, colorScheme] of [
      ["pc", 1440, 900, "light"],
      ["phone", 390, 844, "light"],
      ["pc-dark", 1440, 900, "dark"],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      await page.goto(origin + path);
      await page.locator(screen.ready).first().waitFor({ timeout: 6000 }).catch((e: unknown) => notes.push(String(e).slice(0, 200)));
      await screen.prepare?.(page).catch((e: unknown) => notes.push(String(e).slice(0, 200)));
      // Some preparations change the size of the window.
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${dir}/${name.replaceAll(/[^a-z0-9]+/gi, "-")}_${size}.jpg`, type: "jpeg", quality: 72, fullPage: true });
    }
    if (notes.length) console.log(name, notes.join(" | "));
  } finally {
    await page.close();
  }
  expect(true).toBe(true);
}, 60_000);

it.each(
  Object.entries(screens).flatMap(([name, screen]) =>
    (["de", "en"] as const).map((lang) => [name, lang, screen] as const),
  ),
)("captures %s in %s", async (name, lang, screen) => {
  const { page, origin } = await openPage(screen.answers, lang === "de" ? "de-DE" : "en-US");
  try {
    const path = screen.path.replace("/en/", `/${lang}/`).replace("locale=en", `locale=${lang}`);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + path);
    await page.locator(screen.ready).first().waitFor({ timeout: 6000 }).catch(() => undefined);
    await screen.prepare?.(page).catch(() => undefined);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${dir}/${name.replaceAll(/[^a-z0-9]+/gi, "-")}_phone-${lang}.jpg`, type: "jpeg", quality: 60, fullPage: true });
  } finally {
    await page.close();
  }
  expect(true).toBe(true);
}, 60_000);

it.each([
  ["client-setup", openClientSetupScreen],
  ["gateway-address", (page: Page) => openGatewayScreen(page, "address")],
  ["gateway-code", (page: Page) => openGatewayScreen(page, "code")],
  ["gateway-approval", (page: Page) => openGatewayScreen(page, "approval")],
] as const)("captures %s", async (name, open) => {
  const browser = await launchTestBrowser();
  try {
    const page = await newTestPage(browser, { ignoreHTTPSErrors: true, locale: "ja-JP" });
    const close: unknown = await open(page);
    for (const [size, width, height, colorScheme] of [["pc", 1440, 900, "light"], ["phone", 390, 844, "light"], ["pc-dark", 1440, 900, "dark"]] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${dir}/${name}_${size}.jpg`, type: "jpeg", quality: 72, fullPage: true });
    }
    if (typeof close === "function") await (close as () => Promise<void>)();
  } finally {
    await browser.close();
  }
}, 60_000);
