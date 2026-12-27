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

export async function newTestPage(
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
