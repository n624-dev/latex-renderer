import {
  chromium,
  firefox,
  webkit,
  type Browser,
  type BrowserContextOptions,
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

export function holdResponse() {
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}
