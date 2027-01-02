import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
import { routeWebFonts } from "../helpers/browser-web-fonts.js";
import {
  publicDocsSearchJson,
  renderPublicDoc,
} from "../../apps/admin-web/src/markdown-docs.js";
import { readBrowserAsset } from "../../apps/admin-web/src/browser-assets.js";
import { styles } from "../../apps/admin-web/src/assets/styles.js";

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});

it.each([320, 390, 768, 821, 960, 1100, 1200])(
  "keeps document navigation accessible at %ipx",
  async (width) => {
    if (!browser) throw new Error("Browser not started");
    const page = await newTestPage(browser, {
      viewport: { width, height: 900 },
    });
    try {
      await page.route("https://renderer.invalid/**", (route) => {
        const path = new URL(route.request().url()).pathname.replace(
          /\/assets\/[a-f0-9]{24}\//,
          "/assets/",
        );
        const resource =
          path === "/assets/site.js"
            ? { contentType: "text/javascript", body: readBrowserAsset("site") }
            : path === "/assets/styles.css"
              ? { contentType: "text/css", body: styles }
              : { contentType: "text/html", body: renderPublicDoc("index") };
        return route.fulfill(resource);
      });
      await routeWebFonts(page, "https://renderer.invalid");
      await page.goto("https://renderer.invalid/docs/");
      const menu = page.locator(".docs-menu");
      expect(
        await menu.evaluate((element) => (element as HTMLDetailsElement).open),
      ).toBe(width > 820);
      if (width <= 820) {
        await page.locator(".top .menu > summary").click();
        await menu.locator("summary").click();
        expect(await menu.locator('a[href="/docs/web/"]').isVisible()).toBe(
          true,
        );
        await menu.locator("summary").click();
        expect(await menu.locator('a[href="/docs/web/"]').isVisible()).toBe(
          false,
        );
      }
      const layout = await page.evaluate(() => {
        const article = document.querySelector(".docs-content");
        const metadata = document.querySelector(".docs-meta");
        if (!article || !metadata) throw new Error("Missing document content");
        const link = article.querySelector('li a[href="/app/"]');
        if (!link) throw new Error("Missing app link");
        return {
          overflow: document.documentElement.scrollWidth > innerWidth,
          inlineLink: getComputedStyle(link).display,
          metadataAfterArticle:
            metadata.getBoundingClientRect().top >=
            article.getBoundingClientRect().bottom,
          hasDecorativeHeading: document.querySelector(".eyebrow") !== null,
        };
      });
      expect(layout).toEqual({
        overflow: false,
        inlineLink: "inline",
        metadataAfterArticle: true,
        hasDecorativeHeading: false,
      });
      await page.setViewportSize({
        width: width > 820 ? 390 : 1200,
        height: 900,
      });
      // A viewport change updates matchMedia asynchronously.
      await page.waitForFunction((expected) => {
        const element =
          document.querySelector<HTMLDetailsElement>(".docs-menu");
        return element?.open === expected;
      }, width <= 820);
    } finally {
      await page.close();
    }
  },
);

it("opens relocated technical details for an existing heading fragment", async () => {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser, {
    viewport: { width: 960, height: 900 },
  });
  try {
    await page.route("https://renderer.invalid/**", (route) => {
      const path = new URL(route.request().url()).pathname.replace(
        /\/assets\/[a-f0-9]{24}\//,
        "/assets/",
      );
      return route.fulfill(
        path === "/assets/site.js"
          ? { contentType: "text/javascript", body: readBrowserAsset("site") }
          : path === "/assets/styles.css"
            ? { contentType: "text/css", body: styles }
            : { contentType: "text/html", body: renderPublicDoc("reference") },
      );
    });
    const id = "v1-2-xのroot-updaterから権限分離updaterへ移行する場合";
    await routeWebFonts(page, "https://renderer.invalid");
    await page.goto(
      `https://renderer.invalid/docs/reference/#${encodeURIComponent(id)}`,
    );
    expect(await page.locator(`[id="${id}"]`).isVisible()).toBe(true);
    expect(
      await page.locator(`[id="${id}"]`).evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return bounds.top >= 0 && bounds.top < innerHeight;
      }),
    ).toBe(true);
    expect(await page.locator(".docs-content").textContent()).toContain(
      "Web や API に sudo 権限や GitHub トークンを渡しません",
    );
  } finally {
    await page.close();
  }
});

it("keeps API examples searchable and update commands readable and copyable", async () => {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser, {
    viewport: { width: 320, height: 700 },
  });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: (value: string) => {
            document.body.dataset.copiedExample = value;
            return Promise.resolve();
          },
        },
      });
    });
    await page.route("https://renderer.invalid/**", (route) => {
      const path = new URL(route.request().url()).pathname.replace(
        /\/assets\/[a-f0-9]{24}\//,
        "/assets/",
      );
      if (path === "/assets/site.js")
        return route.fulfill({
          contentType: "text/javascript",
          body: readBrowserAsset("site"),
        });
      if (path === "/assets/styles.css")
        return route.fulfill({ contentType: "text/css", body: styles });
      if (path === "/assets/docs-search.json")
        return route.fulfill({
          contentType: "application/json",
          body: publicDocsSearchJson(),
        });
      return route.fulfill({
        contentType: "text/html",
        body: path.endsWith("/docs/updates/")
          ? renderPublicDoc("updates", path.startsWith("/en/") ? "en" : "ja")
          : renderPublicDoc("api"),
      });
    });

    await routeWebFonts(page, "https://renderer.invalid");
    await page.goto("https://renderer.invalid/docs/api/");
    const toc = page.locator(".docs-toc");
    const curl = toc.getByRole("link", { name: "curlの例" });
    expect(await curl.isVisible()).toBe(false);
    await toc.getByText("このページの内容", { exact: true }).click();
    await curl.click();

    const example = page.locator(".docs-details").filter({
      hasText: "ZIP を送信して PDF を取得する例を表示",
    });
    await example.locator("summary").click();
    await example.getByRole("button", { name: "コピー", exact: true }).click();
    await page.waitForFunction(() =>
      document.body.dataset.copiedExample?.includes("--output result.pdf"),
    );

    const dimensions = await page.evaluate(() => {
      const table = document.querySelector<HTMLElement>(".table-wrap");
      const code = Array.from(document.querySelectorAll("pre")).find((pre) =>
        pre.textContent.includes("--output result.pdf"),
      );
      if (!table || !code) throw new Error("Missing API content");
      return {
        pageFits: document.documentElement.scrollWidth <= innerWidth,
        tableFits: table.scrollWidth <= table.clientWidth,
        pathLabel:
          table
            .querySelector("tbody td:nth-child(2)")
            ?.getAttribute("data-label") ===
          table.querySelector("thead th:nth-child(2)")?.textContent.trim(),
        stacked:
          getComputedStyle(table.querySelector("tbody tr") ?? table).display ===
          "flex",
        inline:
          getComputedStyle(
            document.querySelector(".docs-content p a.inline-link") ?? table,
          ).display === "inline",
        sharedBackground:
          getComputedStyle(code).backgroundColor ===
          getComputedStyle(code.previousElementSibling ?? table)
            .backgroundColor,
        codeScrolls: code.scrollWidth > code.clientWidth,
        tableFocusable: table.tabIndex === 0,
        codeFocusable: code.tabIndex === 0,
      };
    });
    expect(dimensions).toEqual({
      pageFits: true,
      tableFits: true,
      pathLabel: true,
      stacked: true,
      inline: true,
      sharedBackground: true,
      codeScrolls: true,
      tableFocusable: true,
      codeFocusable: true,
    });

    await page.locator(".top .menu > summary").click();
    await page
      .getByRole("searchbox", { name: "ガイド内を検索" })
      .fill("CLI インストール");
    const firstResult = page.locator("#docs-search-results a").first();
    expect(await firstResult.getAttribute("href")).toBe("/docs/client/");
    for (const prefix of ["", "/en"]) {
      await page.goto("https://renderer.invalid" + prefix + "/docs/updates/");
      const block = page
        .locator(".code-block")
        .filter({ hasText: "set-font-updates" });
      const pre = block.locator("pre");
      await block.locator(".code-copy").click();
      await page.waitForFunction(() =>
        document.body.dataset.copiedExample?.includes("--reason Review --yes"),
      );
      expect(
        await page.evaluate(() => document.body.dataset.copiedExample),
      ).toBe(await pre.locator("code").textContent());
      expect((await pre.locator("code").textContent())?.trim()).toBe(
        "n624-latex admin system set-font-updates '<id>' --expected-revision '<revision>' --enabled on --normal-updates on --security-updates off --reason Review --yes",
      );
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 700 });
        expect(
          await pre.evaluate((el) => {
            return (
              el.tabIndex === 0 &&
              el.scrollWidth <= el.clientWidth + 1 &&
              document.documentElement.scrollWidth <= innerWidth
            );
          }),
        ).toBe(true);
      }
    }
  } finally {
    await page.close();
  }
});

type SearchProbe = { queries: string[]; normalizations: string[] };

it("searches after a pause and announces only the result count", async () => {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser);
  const article = (title: string) => ({
    title,
    description: `About ${title}`,
    category: "Guides",
    url: `/docs/${title.toLowerCase()}/`,
    headings: [{ text: `${title} heading` }],
    text: `Shared text ${title}`,
  });
  const index = ["Alpha", "Beta", "Gamma"].map(article);
  let releaseIndex: (() => void) | undefined;
  const indexReady = new Promise<void>((resolve) => {
    releaseIndex = resolve;
  });
  try {
    await page.addInitScript(() => {
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const original = String.prototype.normalize;
      const probe = window as unknown as SearchProbe;
      probe.queries = [];
      probe.normalizations = [];
      for (const eventName of ["input", "compositionend"])
        document.addEventListener(
          eventName,
          (event) => {
            if (
              event.target instanceof HTMLInputElement &&
              event.target.id === "docs-search"
            )
              probe.queries.push(event.target.value);
          },
          true,
        );
      String.prototype.normalize = function (this: string, form?: string) {
        if (form === "NFKC") probe.normalizations.push(this.valueOf());
        return Reflect.apply(original, this, [form]);
      };
    });
    await page.route("https://renderer.invalid/**", async (route) => {
      const path = new URL(route.request().url()).pathname.replace(
        /\/assets\/[a-f0-9]{24}\//,
        "/assets/",
      );
      if (path === "/assets/site.js")
        return route.fulfill({
          contentType: "text/javascript",
          body: readBrowserAsset("site"),
        });
      if (path === "/assets/styles.css")
        return route.fulfill({ contentType: "text/css", body: styles });
      if (path === "/en/assets/docs-search.json") {
        await indexReady;
        return route.fulfill({
          json: index,
          headers: { "Cache-Control": "no-store" },
        });
      }
      return route.fulfill({
        contentType: "text/html",
        body: renderPublicDoc("index", "en"),
      });
    });
    await routeWebFonts(page, "https://renderer.invalid");
    await page.clock.install();
    await page.goto("https://renderer.invalid/en/docs/");
    await page.clock.pauseAt(Date.now() + 3_600_000);
    if (!(await page.locator("#docs-search").isVisible()))
      await page.locator(".top .menu > summary").click();
    const search = page.locator("#docs-search");
    const status = page
      .getByRole("status")
      .and(page.locator("#docs-search-status"));
    const links = page.locator("#docs-search-results a");
    expect(
      await page
        .locator("#docs-search-results")
        .evaluate(
          (node) => node.closest("[aria-live], [role=status]") === null,
        ),
    ).toBe(true);

    // The first search waits for the index and must not replace the second.
    const requested = page.waitForRequest(/docs-search\.json/);
    await search.fill("alpha");
    await page.clock.runFor(150);
    await requested;
    await search.fill("beta");
    releaseIndex?.();
    await page.clock.runFor(150);
    await expect
      .poll(() => links.allTextContents())
      .toEqual(["Beta — About Beta"]);
    expect(await status.textContent()).toBe("Pages shown: 1");

    expect(
      await page.evaluate(() =>
        sessionStorage.getItem("latex-renderer.docs-index"),
      ),
    ).toBeNull();

    // Engines differ in the events sent by fill. Each search event should
    // normalize its query once, without revisiting any article.
    await page.evaluate(() => {
      const probe = window as unknown as SearchProbe;
      probe.queries.length = 0;
      probe.normalizations.length = 0;
    });
    await search.press("End");
    await search.pressSequentially(" text");
    await page.clock.runFor(149);
    expect(await links.count()).toBe(1);
    await search.fill("shared");
    await page.clock.runFor(149);
    expect(await links.count()).toBe(1);
    await page.clock.runFor(1);
    await expect.poll(() => links.count()).toBe(3);
    expect(await status.textContent()).toBe("Pages shown: 3");
    const { queries, normalizations } = await page.evaluate(() => {
      const probe = window as unknown as SearchProbe;
      return { queries: probe.queries, normalizations: probe.normalizations };
    });
    expect(queries.slice(0, 5)).toEqual([
      "beta ",
      "beta t",
      "beta te",
      "beta tex",
      "beta text",
    ]);
    expect(queries.at(-1)).toBe("shared");
    expect(normalizations).toEqual(queries);

    // Text which an IME has not confirmed is not announced.
    await search.evaluate((node: HTMLInputElement) => {
      node.value = "gamma";
      node.dispatchEvent(
        new InputEvent("input", { bubbles: true, isComposing: true }),
      );
    });
    await page.clock.runFor(150);
    await expect.poll(() => links.count()).toBe(1);
    expect(await status.textContent()).toBe("");
    await search.dispatchEvent("compositionend");
    await page.clock.runFor(150);
    await expect.poll(() => status.textContent()).toBe("Pages shown: 1");

    await search.fill("missing");
    await page.clock.runFor(150);
    await expect.poll(() => status.textContent()).toBe("No matching pages.");
    expect(await links.count()).toBe(0);
    await search.fill("");
    expect(await status.textContent()).toBe("");
  } finally {
    releaseIndex?.();
    await page.close();
  }
});
