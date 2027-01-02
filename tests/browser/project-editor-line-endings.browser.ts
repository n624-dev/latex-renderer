import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startEditorBrowserFixture } from "../fixtures/editor-browser-server.mjs";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";

const mixed = "one\ntwo\r\nthree\rfour\r\nfive";
const lines = ["one", "two", "three", "four", "five"];

let browser: Browser;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser.close();
});

async function withMixedFile(
  run: (
    page: Page,
    fixture: Awaited<ReturnType<typeof startEditorBrowserFixture>>,
    writes: string[],
  ) => Promise<void>,
  renderFailure = false,
) {
  const writes: string[] = [];
  const fixture = await startEditorBrowserFixture({
    renderFailure,
    onRequest: ({ method, path }) => {
      if (method === "PUT") writes.push(path);
    },
  });
  Object.assign(fixture.state, { text: mixed });
  const page = await newTestPage(browser, {
    locale: "ja",
    viewport: { width: 1100, height: 800 },
  });
  try {
    await run(page, fixture, writes);
  } finally {
    await page.close();
    await fixture.close();
  }
}

const ready = (page: Page) =>
  page.locator("#editor-build:enabled").waitFor({ state: "attached" });
const shownLines = (page: Page) => page.locator(".cm-line").allTextContents();
const activeLine = (page: Page) => page.locator(".cm-activeLine").textContent();

it("counts the lines of a file with mixed line endings as TeX does", async () => {
  await withMixedFile(async (page, { origin, editorPath, state }, writes) => {
    await page.route("**/artifacts/errors.json", (route) =>
      route.fulfill({
        json: {
          errors: [
            {
              file: "main.tex",
              line: 4,
              message: "Undefined control sequence",
            },
          ],
        },
      }),
    );
    // PDF positions open the editor with the same link.
    await page.goto(`${origin}${editorPath}?file=main.tex&line=3`);
    await ready(page);
    expect(await shownLines(page)).toEqual(lines);
    expect(await activeLine(page)).toBe("three");
    await page.locator("#editor-build").click();
    await expect
      .poll(() => page.locator(".cm-line.editor-error-line").allTextContents())
      .toEqual(["four"]);
    await page.locator("#editor-error-list .jump").dispatchEvent("click");
    await expect.poll(() => activeLine(page)).toBe("four");
    expect(
      await page.locator("#editor-save-status").getAttribute("data-state"),
    ).toBe("saved");
    expect(writes).toEqual([]);
    expect(state.text).toBe(mixed);
  }, true);
});

it("keeps the line endings of unchanged lines when it saves", async () => {
  await withMixedFile(async (page, { origin, editorPath, state }) => {
    await page.goto(origin + editorPath);
    await ready(page);
    const source = page.locator(".cm-content");
    await source.press("ControlOrMeta+Home");
    await page.keyboard.insertText("line ");
    await expect.poll(() => state.text).toBe("line " + mixed);
    // Undo also brings back the line endings of deleted lines.
    await source.press("ControlOrMeta+a");
    await source.press("Delete");
    await expect.poll(() => shownLines(page)).toEqual([""]);
    await source.press("ControlOrMeta+z");
    await expect.poll(() => shownLines(page)).toHaveLength(lines.length);
    await source.press("ControlOrMeta+End");
    await source.press("Enter");
    await page.keyboard.insertText("six");
    await expect.poll(() => state.text).toBe(`line ${mixed}\r\nsix`);
  });
});

it("restores an unsaved edit with its line endings", async () => {
  await withMixedFile(async (page, { origin, editorPath, state }) => {
    await page.route("**/app/api/v1/me", (route) =>
      route.fulfill({ json: { userId: "fixture-user", isAdmin: false } }),
    );
    let offline = true;
    await page.route("**/draft/file", (route) =>
      offline && route.request().method() === "PUT"
        ? route.abort("connectionreset")
        : route.fallback(),
    );
    await page.goto(origin + editorPath);
    await ready(page);
    await page.locator(".cm-content").press("ControlOrMeta+Home");
    await page.keyboard.insertText("line ");
    await expect
      .poll(() =>
        page.locator("#editor-save-status").getAttribute("data-state"),
      )
      .not.toBe("saved");
    page.once("dialog", (dialog) => void dialog.accept());
    await page.reload();
    offline = false;
    await page.locator("#editor-recovery-restore").click();
    await expect
      .poll(() => shownLines(page))
      .toEqual(["line one", ...lines.slice(1)]);
    await expect.poll(() => state.text).toBe("line " + mixed);
  });
});
