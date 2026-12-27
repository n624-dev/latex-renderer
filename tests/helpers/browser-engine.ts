import {
  chromium,
  firefox,
  webkit,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from "playwright";

export function browserSettings(environment = process.env): {
  engine: "chromium" | "webkit" | "firefox";
  hasTouch: boolean;
} {
  const engine = environment.TEST_BROWSER ?? "chromium";
  if (engine !== "chromium" && engine !== "webkit" && engine !== "firefox")
    throw new Error("TEST_BROWSER must be chromium, firefox or webkit");
  const touch = environment.TEST_BROWSER_TOUCH ?? "0";
  if (touch !== "0" && touch !== "1")
    throw new Error("TEST_BROWSER_TOUCH must be 0 or 1");
  return { engine, hasTouch: touch === "1" };
}

export function launchTestBrowser(): Promise<Browser> {
  return { chromium, webkit, firefox }[browserSettings().engine].launch();
}

async function plainTestPage(
  browser: Browser,
  options: BrowserContextOptions = {},
) {
  const page = await browser.newPage({
    hasTouch: browserSettings().hasTouch,
    ...options,
  });
  // A slow runner can need longer to open a page than to update it. This limit
  // stays in effect when a test shortens the default timeout.
  page.setDefaultNavigationTimeout(15_000);
  // Leave time for diagnostics and cleanup before Vitest cancels the test.
  page.setDefaultTimeout(5000);
  return page;
}

export async function routeConnectionCheck(
  page: Page,
  origin: string,
  available = false,
) {
  const methods: string[] = [];
  await page.route(origin + "/oauth/relay", async (route) => {
    const method = route.request().method();
    if (method !== "HEAD") return route.fallback();
    await route.fulfill(
      available
        ? {
            status: 204,
            headers: { "X-Renderer-Connection-Codes": "available" },
          }
        : { status: 404 },
    );
    methods.push(method);
  });
  return methods;
}

// A refresh may deliberately leave the DOM unchanged. Wait for the page to
// consume the reply and run its synchronous change handler after await text().
export async function triggerRefreshAndWaitForBody(
  page: Page,
  path: string,
  event: "focus" | "visibilitychange",
) {
  const state = await page.evaluateHandle(
    ({ path, event }) => {
      const state = { processed: false };
      // Preserve the receiver of each call and restore the original method.
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const read = Response.prototype.text;
      Response.prototype.text = async function (this: Response) {
        if (!this.url || new URL(this.url).pathname !== path)
          return read.call(this);
        Response.prototype.text = read;
        const body = await read.call(this);
        requestAnimationFrame(() => {
          state.processed = true;
        });
        return body;
      };
      if (event === "focus") window.dispatchEvent(new Event(event));
      else document.dispatchEvent(new Event(event));
      return state;
    },
    { path, event },
  );
  await page.waitForFunction((value) => value.processed, state);
  await state.dispose();
}

export function holdResponse() {
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

import { mkdirSync } from "node:fs";
import { expect as shotExpect } from "vitest";
let shotPage = 0;
/** Capture run only: saves a picture whenever the visible text changes. */
export async function newTestPage(
  ...input: Parameters<typeof plainTestPage>
): ReturnType<typeof plainTestPage> {
  const page = await plainTestPage(...input);
  const test = shotExpect.getState().currentTestName ?? "";
  if (/captures |explains TeX errors/.test(test) || /app-render\.browser/.test(shotExpect.getState().testPath ?? "")) return page;
  mkdirSync("shots/flows", { recursive: true });
  const name = `${String(++shotPage).padStart(3, "0")}-${test.replaceAll(/[^a-z0-9]+/gi, "-").slice(0, 70)}`;
  let last = "",
    count = 0,
    busy = false;
  const timer = setInterval(() => {
    if (busy || page.isClosed() || count >= 14) return;
    busy = true;
    void (async () => {
      const text = await page.locator("body").innerText({ timeout: 500 });
      const key = `${page.viewportSize()?.width} ${text}`;
      if (key !== last && text.trim()) {
        last = key;
        await page.screenshot({ path: `shots/flows/${name}-${++count}.jpg`, type: "jpeg", quality: 70, fullPage: true, timeout: 3000 });
      }
    })().catch(() => undefined).finally(() => { busy = false; });
  }, 400);
  page.once("close", () => clearInterval(timer));
  return page;
}

/** Capture run only. */
export async function shot(page: Page, name: string, phoneWidth = 390) {
  mkdirSync("shots/new", { recursive: true });
  const size = page.viewportSize();
  for (const [kind, width, height, colorScheme] of [
    ["pc", 1440, 900, "light"],
    ["phone", phoneWidth, 844, "light"],
    ["pc-dark", 1440, 900, "dark"],
    ["phone-dark", phoneWidth, 844, "dark"],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(200);
    await page.screenshot({ path: `shots/new/${name}_${kind}.jpg`, type: "jpeg", quality: 75, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "light" });
  if (size) await page.setViewportSize(size);
}
