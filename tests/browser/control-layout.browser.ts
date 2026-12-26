import { cssPixels } from "../helpers/browser-layout.js";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  browserSettings,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";
import { styles } from "../../apps/admin-web/src/assets/styles.js";
import { readBrowserAsset } from "../../apps/admin-web/src/browser-assets.js";

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});

// Actual shipped CSS/site script in an isolated page. This does not claim
// full-service acceptance or physical-device/pinch-zoom verification.
describe.each(["light", "dark"] as const)("control layout: %s", (theme) => {
  it.each([390, 768, 1200])(
    "keeps controls separated and accessible at %ipx",
    async (width) => {
      if (!browser) throw new Error("Browser not started");
      const page = await newTestPage(browser, {
        viewport: { width, height: 900 },
      });
      try {
        await page.emulateMedia({ colorScheme: theme });
        await page.route("https://renderer.invalid/", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="ja"><head><style>${styles}</style><script>${readBrowserAsset("site")}</script></head><body>
        <header class="top"><strong>Renderer</strong><nav><a href="#main">変換</a><a href="#main">プロジェクト</a></nav></header>
        <main id="main" class="page"><div class="page-heading"><h1>文書の変換</h1><form class="inline-form"><input aria-label="文書名" value="日本語の文書"><button>作成</button></form></div>
        <form class="filter-bar"><input aria-label="検索"><button>検索</button><button type="button">クリア</button><button type="button">新規作成</button></form>
        <div class="actions"><button id="pdf">PDF</button><button id="disabled" disabled>実行不可</button><details id="svg"><summary>SVG成果物</summary><div style="height:150px">SVG一覧</div></details></div>
        <div class="table-wrap"><table class="responsive-table"><thead><tr><th>名前</th><th>操作</th></tr></thead><tbody>
        <tr><td data-label="名前">文書1</td><td data-label="操作" class="actions-cell"><div class="actions-group"><button>詳細</button><button class="danger">削除</button></div></td></tr>
        <tr><td data-label="名前">文書2</td><td data-label="操作" class="actions-cell"><div class="actions-group"><button>詳細</button><button class="danger">削除</button></div></td></tr>
        </tbody></table></div>
        <article class="docs-content"><pre><code>${"long_code ".repeat(50)}</code></pre></article>
        <p id="app-error" aria-live="polite"></p>
        <div class="grid"><article class="card">状態</article><article class="card">概要</article></div>
        <label class="check" id="scope"><input type="checkbox"><span>長い権限の説明を折り返してもチェック項目と重ならないことを確認します。</span></label>
        <label>使用できない入力<input id="disabled-input" disabled value="現在は編集できません"></label>
        <label>ファイル<input id="file" type="file"></label><dl class="details"><dt>環境</dt><dd id="environment-value">LuaLaTeX</dd></dl>
        <details class="job-technical"><summary>技術情報</summary><code>Job ID: test\nERROR: example</code></details>
        <button id="open-dialog">設定を開く</button><dialog><div class="dialog-heading"><h2>設定</h2><button class="quiet icon dialog-close" data-icon="close" aria-label="閉じる"></button></div><label hidden>非表示<input value="hidden"></label><div class="dialog-actions"><button>保存</button></div></dialog>
        </main></body></html>`,
          }),
        );
        await page.goto("https://renderer.invalid/");
        const result = await page.evaluate(() => {
          const required = <T extends Element>(element: T | null): T => {
            if (!element) throw new Error("Missing layout fixture element");
            return element;
          };
          const rect = (element: Element) => element.getBoundingClientRect();
          const gaps = [
            ...document.querySelectorAll(
              ".inline-form,.filter-bar,.actions-group",
            ),
          ].flatMap((form) => {
            const children = [...form.children];
            return children.slice(1).map((child, index) => {
              const previous = children[index];
              if (!previous) throw new Error("Missing preceding control");
              const before = rect(previous),
                after = rect(child);
              return after.top >= before.bottom
                ? after.top - before.bottom
                : after.left - before.right;
            });
          });
          const pdf = required(
              document.querySelector<HTMLButtonElement>("#pdf"),
            ),
            svg = required(document.querySelector<HTMLDetailsElement>("#svg")),
            before = rect(pdf).height;
          svg.open = true;
          const heightDifference = rect(pdf).height - before;
          const button = required(
              document.querySelector<HTMLButtonElement>(".code-copy"),
            ),
            pre = required(document.querySelector("pre")),
            code = required(pre.querySelector("code"));
          pre.scrollLeft = 200;
          const copyOutside = !pre.contains(button),
            copyBeforeCode = rect(button).bottom <= rect(code).top;
          const dialog = required(document.querySelector("dialog"));
          dialog.showModal();
          const bounds = rect(dialog),
            close = rect(required(dialog.querySelector(".dialog-close")));
          const hidden = getComputedStyle(
            required(dialog.querySelector("[hidden]")),
          ).display;
          dialog.close();
          const cell = required(document.querySelector("td.actions-cell"));
          return {
            gaps,
            heightDifference,
            copyOutside,
            copyBeforeCode,
            dialog: { left: bounds.left, right: bounds.right },
            close: { width: close.width, height: close.height },
            closeIcon: parseFloat(
              getComputedStyle(
                required(dialog.querySelector(".dialog-close")),
                "::before",
              ).width,
            ),
            hidden,
            overflow: document.documentElement.scrollWidth > innerWidth,
            cellDisplay: getComputedStyle(cell).display,
            lastRowDivider: getComputedStyle(
              required(document.querySelector("tbody tr:last-child td")),
            ).borderBottomWidth,
            technicalWhitespace: getComputedStyle(
              required(document.querySelector(".job-technical code")),
            ).whiteSpace,
            emptyMargin: getComputedStyle(
              required(document.querySelector("#app-error")),
            ).marginTop,
            cardMargin: getComputedStyle(
              required(document.querySelector(".grid .card")),
            ).marginBottom,
            definitionMargin: getComputedStyle(
              required(document.querySelector("#environment-value")),
            ).marginLeft,
            fileButtonHeight: parseFloat(
              getComputedStyle(
                required(document.querySelector("#file")),
                "::file-selector-button",
              ).minHeight,
            ),
            summaryHeight: rect(required(svg.querySelector("summary"))).height,
            scopeGap:
              rect(required(document.querySelector("#scope span"))).left -
              rect(required(document.querySelector("#scope input"))).right,
            disabledBorder: getComputedStyle(
              required(document.querySelector("#disabled-input")),
            ).borderStyle,
          };
        });
        for (const gap of result.gaps)
          expect(cssPixels(gap)).toBeGreaterThanOrEqual(8);
        expect(cssPixels(result.heightDifference)).toBe(0);
        expect(result.copyOutside).toBe(true);
        expect(result.copyBeforeCode).toBe(true);
        expect(result.dialog.left).toBeGreaterThanOrEqual(7);
        expect(result.dialog.right).toBeLessThanOrEqual(width - 7);
        expect(result.closeIcon).toBeGreaterThanOrEqual(20);
        expect(cssPixels(result.close.width)).toBeGreaterThanOrEqual(
          width <= 720 || browserSettings().hasTouch ? 44 : 36,
        );
        expect(cssPixels(result.close.height)).toBeGreaterThanOrEqual(
          width <= 720 || browserSettings().hasTouch ? 44 : 36,
        );
        expect(result.hidden).toBe("none");
        expect(result.overflow).toBe(false);
        expect(result.cellDisplay).toBe(width > 720 ? "table-cell" : "block");
        expect(result.lastRowDivider).toBe("0px");
        expect(result.technicalWhitespace).toBe("pre-wrap");
        expect(result.emptyMargin).toBe("0px");
        expect(result.cardMargin).toBe("0px");
        expect(result.definitionMargin).toBe("0px");
        expect(result.fileButtonHeight).toBeGreaterThanOrEqual(
          width <= 720 || browserSettings().hasTouch ? 44 : 36,
        );
        expect(cssPixels(result.summaryHeight)).toBeGreaterThanOrEqual(
          width <= 720 || browserSettings().hasTouch ? 44 : 36,
        );
        expect(result.scopeGap).toBeGreaterThan(0);
        expect(result.disabledBorder).toBe("dashed");
        await page.locator(".top nav a").first().focus();
        await page.keyboard.press("Tab");
        expect(
          await page
            .locator(".top nav a")
            .nth(1)
            .evaluate(
              (link) =>
                document.activeElement === link &&
                getComputedStyle(link).outlineStyle !== "none",
            ),
        ).toBe(true);
        await page.locator("#disabled").hover();
        expect(
          await page
            .locator("#disabled")
            .evaluate((button) => getComputedStyle(button).filter),
        ).toBe("none");
      } finally {
        await page.close();
      }
    },
  );
});
