import { execFileSync } from "node:child_process";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  browserSettings,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";
import { consentStyle } from "../../apps/public-mcp-gateway/src/consent-style.js";
import { setupCss } from "../../packages/setup-web/src/assets.js";
import { setupStyle } from "../../deploy/scripts/server-setup-assets.mjs";

// The WebKit job builds the Web application, not the client distribution.
// Setup CSS is a static string: import it directly without adding unrelated
// package builds to that job. The public stylesheet comes from the actual build.
const css = [
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      "const module=await import(process.argv[1]);process.stdout.write(module.styles);",
      new URL("../../apps/admin-web/dist/assets/styles.js", import.meta.url)
        .href,
    ],
    { encoding: "utf8", timeout: 10_000, maxBuffer: 256 * 1024 },
  ),
  setupCss,
  setupStyle,
  consentStyle,
] as const;

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});

const themes = [
  { name: "system light", system: "light", expected: "light" },
  { name: "system dark", system: "dark", expected: "dark" },
  {
    name: "explicit light over dark system",
    system: "dark",
    explicit: "light",
    expected: "light",
  },
  {
    name: "explicit dark over light system",
    system: "light",
    explicit: "dark",
    expected: "dark",
  },
] as const;

describe.each(css.map((_, index) => index))("shipped stylesheet %i", (kind) => {
  const stylesheet = css[kind];
  if (!stylesheet) throw new Error("Stylesheet not found");
  for (const theme of themes) {
    it.each([390, 1280])(
      `${theme.name} at %ipx keeps control sizes and contrast`,
      async (width) => {
        if (!browser) throw new Error("Browser not started");
        const page = await newTestPage(browser, {
          viewport: { width, height: 900 },
        });
        try {
          await page.emulateMedia({ colorScheme: theme.system });
          await page.setContent(`<!doctype html><html lang="ja"><head><style>${stylesheet}</style></head><body><main>
          <h1>レンダリング</h1><section><h2>文書と設定</h2>
          <p class="muted">日本語とEnglish。状態は文字でも確認できます。</p>
          <a href="/docs/">ガイド</a><label>文書名<input id="field" value="日本語文書"></label>
          <label>実行先<select><option>標準</option></select></label>
          <label><input type="checkbox" checked>SVGを生成</label>
          <div class="actions"><button id="primary" ${stylesheet === consentStyle ? 'value="approve"' : 'class="primary"'}>開始</button><button class="secondary quiet">戻る</button><button class="danger">削除</button></div>
          <p class="notice success">完了しました</p><p class="notice warning">警告：内容を確認</p><p class="notice error">エラー：文書がありません</p>
          <p class="error-summary">変換失敗</p><p><span class="status succeeded">成功</span> <span class="status failed">失敗</span> <span class="status queued">待機中</span></p>
          <pre>診断結果</pre></section></main></body></html>`);
          if ("explicit" in theme)
            await page.evaluate((value) => {
              document.documentElement.dataset.theme = value;
            }, theme.explicit);
          const result = await page.evaluate(() => {
            const channels = (color: string) => {
              const values = color.match(/[\d.]+/g)?.map(Number);
              const [red, green, blue, alpha] = values ?? [];
              if (
                red === undefined ||
                green === undefined ||
                blue === undefined
              )
                throw new Error(`Unsupported color: ${color}`);
              return [red, green, blue, alpha ?? 1] as const;
            };
            const luminance = (color: string) => {
              const linear = (value: number) => {
                const c = value / 255;
                return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
              };
              const [red, green, blue] = channels(color);
              return (
                0.2126 * linear(red) +
                0.7152 * linear(green) +
                0.0722 * linear(blue)
              );
            };
            const contrast = (a: string, b: string) => {
              const x = luminance(a),
                y = luminance(b);
              return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
            };
            const style = (selector: string) => {
              const element = document.querySelector(selector);
              if (!element) throw new Error("Missing " + selector);
              return getComputedStyle(element);
            };
            const link = style("a");
            const input = style("#field");
            const primary =
              document.querySelector<HTMLButtonElement>("#primary");
            if (!primary) throw new Error("Theme fixture is incomplete");
            const body = getComputedStyle(document.body),
              section = style("section"),
              muted = style(".muted");
            const background = (s: CSSStyleDeclaration) =>
              channels(s.backgroundColor)[3] === 0
                ? body.backgroundColor
                : s.backgroundColor;
            const buttons = [...document.querySelectorAll("button")].map(
              (button) => {
                const s = getComputedStyle(button);
                return {
                  contrast: contrast(s.color, background(s)),
                  height: button.getBoundingClientRect().height,
                };
              },
            );
            primary.focus();
            const focus = getComputedStyle(primary);
            return {
              action: focus.backgroundColor,
              actionText: focus.color,
              text: body.color,
              link: link.color,
              underline: link.textDecorationLine,
              checkbox: style("input[type=checkbox]").getPropertyValue(
                "accent-color",
              ),
              deleteColor: style(".danger").color,
              fieldContrast: contrast(
                input.borderTopColor,
                background(section),
              ),
              fieldSize: input.fontSize,
              radius: focus.borderRadius,
              background: body.backgroundColor,
              textContrast: contrast(body.color, body.backgroundColor),
              mutedContrast: contrast(muted.color, background(section)),
              buttons,
              focusWidth: focus.outlineWidth,
              focusContrast: contrast(focus.outlineColor, background(section)),
              overflow: document.documentElement.scrollWidth > innerWidth,
            };
          });
          expect(result.action).toBe(
            theme.expected === "light" ? "rgb(5, 109, 255)" : "rgb(4, 94, 222)",
          );
          expect(result.actionText).toBe("rgb(255, 255, 255)");
          expect(result.link).toBe(result.text);
          expect(result.underline).toContain("underline");
          if (result.checkbox) expect(result.checkbox).toBe(result.text);
          expect(result.deleteColor).toBe(
            theme.expected === "light"
              ? "rgb(179, 38, 30)"
              : "rgb(243, 161, 153)",
          );
          expect(result.fieldContrast).toBeGreaterThanOrEqual(3);
          expect(result.fieldSize).toBe("16px");
          expect(result.radius).toBe("8px");
          expect(result.background).toBe(
            theme.expected === "light"
              ? "rgb(255, 255, 255)"
              : "rgb(15, 15, 15)",
          );
          expect(result.textContrast).toBeGreaterThanOrEqual(7);
          expect(result.mutedContrast).toBeGreaterThanOrEqual(4.5);
          for (const button of result.buttons) {
            expect(button.contrast).toBeGreaterThanOrEqual(4.5);
            expect(button.height).toBeGreaterThanOrEqual(
              width > 720 && !browserSettings().hasTouch ? 36 : 44,
            );
          }
          expect(result.focusWidth).toBe("2px");
          expect(result.focusContrast).toBeGreaterThanOrEqual(3);
          expect(result.overflow).toBe(false);
        } finally {
          await page.close();
        }
      },
    );
  }
});

it.each(["light", "dark"] as const)(
  "keeps selection neutral and paper white in %s mode",
  async (colorScheme) => {
    if (!browser) throw new Error("Browser not started");
    const page = await newTestPage(browser);
    try {
      await page.emulateMedia({ colorScheme });
      await page.setContent(`<!doctype html><html lang="ja"><style>${css[0]}</style><body>
      <nav class="group"><a href="/" aria-current="page">変換</a></nav>
      <div class="seg"><button aria-pressed="true">表示</button></div>
      <table class="list"><tbody><tr><td><input type="checkbox" checked>文書</td></tr></tbody></table>
      <div class="notice error">エラー</div>
      <div id="editor-source"><div class="cm-searchMatch">検索</div></div>
      <canvas id="editor-canvas"></canvas>
      <dialog open><button class="danger solid">削除</button></dialog></body></html>`);
      const selected =
        colorScheme === "light" ? "rgb(240, 240, 240)" : "rgb(38, 38, 38)";
      const text = await page
        .locator("body")
        .evaluate((node) => getComputedStyle(node).color);
      for (const selector of [
        "nav a",
        ".seg button",
        "tr",
        ".cm-searchMatch",
      ]) {
        const values = await page.locator(selector).evaluate((node) => {
          const style = getComputedStyle(node);
          return [style.backgroundColor, style.color];
        });
        expect(values, selector).toEqual([selected, text]);
      }
      expect(
        await page
          .locator("canvas")
          .evaluate((node) => getComputedStyle(node).backgroundColor),
      ).toBe("rgb(255, 255, 255)");
      expect(
        await page.locator(".notice").evaluate((node) => {
          const style = getComputedStyle(node);
          return [
            style.borderLeftWidth,
            style.borderLeftColor === style.borderRightColor,
          ];
        }),
      ).toEqual(["1px", true]);
      expect(
        await page
          .locator("dialog")
          .evaluate((node) => getComputedStyle(node).borderRadius),
      ).toBe("12px");
      expect(
        await page
          .locator("dialog button")
          .evaluate((node) => getComputedStyle(node).backgroundColor),
      ).toBe(
        colorScheme === "light" ? "rgb(179, 38, 30)" : "rgb(243, 161, 153)",
      );
    } finally {
      await page.close();
    }
  },
);

it("preserves focus and selection with extra contrast and forced colours", async () => {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser);
  try {
    for (const mode of [
      { contrast: "more" },
      { forcedColors: "active", contrast: "no-preference" },
    ] as const) {
      await page.emulateMedia(mode);
      // Open the page with the preference already set, as a reader would.
      await page.setContent(`<!doctype html><html data-theme="dark"><style>${css[0]}</style><body>
      <input aria-label="Guide"><div class="seg"><button aria-pressed="true">Dark</button></div>
      <span class="muted">Note</span></body></html>`);
      await page.locator("input").focus();
      const result = await page.evaluate(() => ({
        extra: matchMedia("(prefers-contrast: more)").matches,
        forced: matchMedia("(forced-colors: active)").matches,
        text: getComputedStyle(document.body).color,
        muted: getComputedStyle(document.querySelector("span") ?? document.body)
          .color,
        focus: getComputedStyle(document.activeElement ?? document.body)
          .outlineWidth,
        selected: getComputedStyle(
          document.querySelector("button") ?? document.body,
        ).outlineWidth,
      }));
      if (browserSettings().engine === "chromium")
        expect(result.extra || result.forced).toBe(true);
      if (result.extra || result.forced) {
        // With forced colours the browser replaces the text colours itself.
        if (!result.forced) expect(result.muted).toBe(result.text);
        expect(parseFloat(result.focus)).toBeGreaterThanOrEqual(2);
        expect(parseFloat(result.selected)).toBeGreaterThanOrEqual(1);
      }
    }
  } finally {
    await page.close();
  }
});

it("turns busy symbols unless reduced motion is requested", async () => {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser);
  try {
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion });
      const expected = reducedMotion === "reduce" ? "none" : "turn";
      for (const style of css) {
        await page.setContent(`<!doctype html><style>${style}</style><body>
          <svg class="i lucide lucide-loader-circle" viewBox="0 0 24 24"></svg></body>`);
        expect(
          await page
            .locator("svg")
            .evaluate((node) => getComputedStyle(node).animationName),
        ).toBe(expected);
      }
      await page.setContent(`<!doctype html><style>${css[0]}</style><body>
        <span class="state" data-icon="processing">Running</span></body>`);
      expect(
        await page
          .locator(".state")
          .evaluate((node) => getComputedStyle(node, "::before").animationName),
      ).toBe(expected);
    }
  } finally {
    await page.close();
  }
});

it("points menu arrows down while closed and up while open", async () => {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser);
  try {
    await page.setContent(`<!doctype html><html lang="en"><head><style>${css[0]}</style></head><body><main>
      <details class="menu"><summary class="btn" data-icon="expand">Other</summary><div>Items</div></details>
      <details id="section"><summary>Technical details</summary><div>Text</div></details></main></body></html>`);
    const directions = () =>
      page.locator("main summary").evaluateAll((items) =>
        items.map((item) => {
          const { transform } = getComputedStyle(item, "::before");
          if (transform === "none") return 0;
          const { a, b } = new DOMMatrix(transform);
          return Math.abs(Math.round((Math.atan2(b, a) * 180) / Math.PI));
        }),
      );
    expect(await directions()).toEqual([0, 0]);
    await page.locator("details").evaluateAll((items) => {
      for (const item of items) (item as HTMLDetailsElement).open = true;
    });
    expect(await directions()).toEqual([180, 90]);
  } finally {
    await page.close();
  }
});
