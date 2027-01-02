import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startEditorBrowserFixture } from "../fixtures/editor-browser-server.mjs";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";

const requests: string[] = [];
let browser: Browser | undefined;
let fixture: Awaited<ReturnType<typeof startEditorBrowserFixture>> | undefined;

beforeAll(async () => {
  fixture = await startEditorBrowserFixture({
    onRequest({ path }) {
      requests.push(path);
    },
  });
  browser = await launchTestBrowser();
});

afterAll(async () => {
  await browser?.close();
  await fixture?.close();
});

// Observe the server. Playwright routing disables the browser HTTP cache,
// and browser request events can include reads from memory.
it.each([
  ["/en/docs/", "/en/docs/cli/", ""],
  ["/en/", "/login/?locale=en", "login.js"],
  ["/app/", "/app/history/", "app.js"],
  ["/admin/", "/admin/jobs/", "admin.js"],
])(
  "reuses shared resources from %s on navigation to %s",
  async (first, second, entry) => {
    if (!browser || !fixture) throw new Error("Web fixture did not start");
    const origin = fixture.origin;
    const page = await newTestPage(browser, { locale: "en-US" });
    let indexUrl: string | undefined;
    const visit = async (path: string) => {
      requests.length = 0;
      const response =
        path === "/en/docs/cli/"
          ? (
              await Promise.all([
                page.waitForResponse(origin + path),
                page.locator('.docs-nav a[href="/en/docs/cli/"]').click(),
              ])
            )[0]
          : await page.goto(origin + path);
      await page.waitForURL(origin + path);
      expect(response?.status()).toBe(200);
      expect(requests).toContain(new URL(path, origin).pathname);
      await page.evaluate(async () => {
        await document.fonts.load('400 16px "Inter Web"', "Renderer");
        await document.fonts.ready;
        await document.querySelector<HTMLImageElement>(".brand img")?.decode();
      });
      if (path.startsWith("/en/docs/")) {
        const search = page.locator("#docs-search");
        const url = await search.getAttribute("data-index-url");
        if (!url) throw new Error("Missing search index");
        if (path === first) {
          indexUrl = url;
          const fetched = page.waitForResponse(origin + url);
          await search.fill("PDF");
          const index = await fetched;
          expect(index.status()).toBe(200);
          expect(await index.headerValue("cache-control")).toBe(
            "public, max-age=31536000, immutable",
          );
          expect(await index.finished()).toBeNull();
        } else {
          expect(url).toBe(indexUrl);
          await search.fill("PDF");
        }
        await page.locator("#docs-search-results a").first().waitFor();
        await page.locator("#docs-search").clear();
      }
      const icon = await page.locator('link[rel="icon"]').getAttribute("href");
      expect(icon).toMatch(/^\/assets\/[a-f0-9]{24}\/favicon\.svg$/);
      expect(await page.locator(".brand img").getAttribute("src")).toBe(icon);
      const shared = await page
        .locator('link[rel="stylesheet"],script[src],.brand img')
        .evaluateAll((nodes) =>
          nodes.map(
            (node) =>
              node.getAttribute("href") ?? node.getAttribute("src") ?? "",
          ),
        );
      const specific = shared.find((url) =>
        /\/(?:login|app|admin)\.js(?:\?|$)/.test(url),
      );
      return {
        specific,
        shared: shared.filter((url) => url !== specific),
        traffic: requests.filter(
          (url) => url.includes("/assets/") || url.endsWith("/favicon.svg"),
        ),
      };
    };
    try {
      const cold = await visit(first);
      for (const suffix of [
        "/styles.css",
        "/site.js",
        "/favicon.svg",
        ".woff2",
      ])
        expect(
          cold.traffic.some((url) => url.endsWith(suffix)),
          suffix,
        ).toBe(true);
      expect(
        cold.traffic.some(
          (url) => url.startsWith("/assets/fonts/") && url.endsWith(".css"),
        ),
      ).toBe(true);
      if (first.startsWith("/en/docs/"))
        expect(
          cold.traffic.some((url) => url.endsWith("/docs-search.json")),
        ).toBe(true);
      const next = await visit(second);
      expect(next.shared).toEqual(cold.shared);
      if (entry) {
        expect(next.specific).not.toBe(cold.specific);
        expect(
          next.traffic.filter((url) => url.endsWith("/" + entry)),
        ).toHaveLength(1);
      }
      // A new page may introduce glyphs outside the first Unicode ranges.
      expect(
        next.traffic.filter(
          (url) =>
            !(entry && url.endsWith("/" + entry)) &&
            !(url.endsWith(".woff2") && !cold.traffic.includes(url)),
        ),
      ).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

describe("Language-specific Web fonts", () => {
  it.each([
    ["en", undefined],
    ["ja", "jp"],
    ["zh-CN", "sc"],
    ["ko", "kr"],
  ])("loads the %s fallback from the same origin", async (locale, region) => {
    if (!browser || !fixture) throw new Error("Web fixture did not start");
    const origin = fixture.origin;
    const page = await newTestPage(browser);
    try {
      const requested = new Set<string>();
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname.startsWith("/assets/fonts/")) requested.add(url.href);
      });
      await page.route("**/assets/*/styles.css", async (route) => {
        const response = await route.fetch();
        const style = (await response.text())
          .replace('"Inter Variable", Inter, "Inter Web"', '"Inter Web"')
          .replace(/"Noto Sans (?:CJK )?(?:JP|SC|KR)", /g, "");
        await route.fulfill({ response, body: style });
      });
      await page.goto(origin + `/${locale}/`);
      const loaded = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts]
          .filter((face) => face.status === "loaded")
          .map((face) => face.family.replaceAll('"', ""));
      });
      expect(
        await page
          .locator(".top .brand")
          .evaluate((el) => getComputedStyle(el).fontFamily),
      ).toContain("Inter Web");
      const assets = [...requested].map((href) => new URL(href));
      expect(assets.every((url) => url.origin === origin)).toBe(true);
      expect(loaded).toContain("Inter Web");
      const names = assets.map((url) => url.pathname.split("/").at(-1));
      expect(names.some((name) => name?.startsWith("inter-normal-"))).toBe(
        true,
      );
      const regional = names.filter((name) => name?.startsWith("noto-"));
      if (region) {
        expect(loaded).toContain(`Noto Sans ${region.toUpperCase()} Web`);
        expect(regional.some((name) => name?.endsWith(".woff2"))).toBe(true);
        expect(
          regional.every(
            (name) =>
              name?.startsWith(`noto-${region}.`) ||
              name?.startsWith(`noto-${region}-`),
          ),
        ).toBe(true);
      } else expect(regional).toEqual([]);
      expect(await page.locator("html").getAttribute("lang")).toBe(locale);
    } finally {
      await page.close();
    }
  });
});
