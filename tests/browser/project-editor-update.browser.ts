import { createHash } from "node:crypto";
import {
  appendFile,
  cp,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  startEditorBrowserFixture,
  type EditorBrowserRequest,
} from "../fixtures/editor-browser-server.mjs";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";

const immutable = "public, max-age=31536000, immutable";
const candidateCss = "\n/* Candidate release fixture */\n";
const builtAssets = new URL(
  "../../apps/admin-web/dist/editor-assets/",
  import.meta.url,
);
let browser: Browser | undefined;
let updateRoot: string | undefined;
let nextEditorAssetsDirectory: URL;
let oldAssetRoot: string;
let newAssetRoot: string;

beforeAll(async () => {
  updateRoot = await mkdtemp(join(tmpdir(), "editor-update-"));
  nextEditorAssetsDirectory = pathToFileURL(updateRoot + "/");
  await cp(builtAssets, nextEditorAssetsDirectory, { recursive: true });
  const oldVersion = (
    await readFile(new URL("version.txt", builtAssets), "utf8")
  ).trim();
  const newVersion = createHash("sha256")
    .update(oldVersion)
    .update(candidateCss)
    .digest("hex");
  await appendFile(
    new URL("styles.css", nextEditorAssetsDirectory),
    candidateCss,
  );
  await writeFile(
    new URL("version.txt", nextEditorAssetsDirectory),
    newVersion + "\n",
  );
  oldAssetRoot = `/app/assets/editor/${oldVersion}/`;
  newAssetRoot = `/app/assets/editor/${newVersion}/`;
  browser = await launchTestBrowser();
});

afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    if (updateRoot) await rm(updateRoot, { recursive: true, force: true });
  }
});

it.each(["pdf.mjs", "pdf.worker.mjs"])(
  "keeps unsaved edits when the open editor first requests the retired %s",
  async (filename) => {
    if (!browser) throw new Error("Test browser did not start");
    const library = oldAssetRoot + "pdf/pdf.mjs";
    const retired = oldAssetRoot + "pdf/" + filename;
    const requests: EditorBrowserRequest[] = [];
    const fixture = await startEditorBrowserFixture({
      nextEditorAssetsDirectory,
      onRequest(request) {
        if (request.path.includes("/assets/editor/")) requests.push(request);
        // Hand off after the old library response exists but before the browser
        // receives it and starts the worker for the first time.
        if (
          filename === "pdf.worker.mjs" &&
          request.path === library &&
          request.method === "GET" &&
          request.status === 200
        )
          fixture.activateUpdate();
      },
    });
    try {
      const page = await newTestPage(browser, {
        locale: "en-US",
        viewport: { width: 1100, height: 800 },
      });
      try {
        const editorUrl = fixture.origin + fixture.editorPath;
        await page.clock.install();
        await page.addInitScript(() => {
          const preference = "latex-renderer-editor-preview-format";
          if (localStorage.getItem(preference) === null)
            localStorage.setItem(preference, "png");
        });
        await page.goto(editorUrl);
        const source = page.locator(".cm-content");
        const canvas = page.locator("#editor-canvas");
        const mode = page.locator("#editor-preview-mode");
        const notice = page.locator("#editor-preview-notice");
        const saveStatus = page.locator("#editor-save-status");
        const openOptions = async (panel: string) => {
          if (panel === "settings" || panel === "keep") {
            await page.locator("#editor-more summary").click();
            await page
              .locator(`[data-editor-dialog="editor-${panel}-dialog"]`)
              .click();
          } else
            await page
              .locator(
                panel === "file"
                  ? "#editor-file-menu summary"
                  : "#editor-view-menu summary",
              )
              .click();
        };

        await source.waitFor();
        await openOptions("settings");
        await page.locator("#editor-auto").uncheck();
        await page.keyboard.press("Escape");
        await page.locator("#editor-build").click();
        await expect
          .poll(() => canvas.getAttribute("aria-label"))
          .toBe("PNG page 1 of 1");
        expect(
          requests.some(({ path }) => path.startsWith(oldAssetRoot + "pdf/")),
        ).toBe(false);
        expect(requests).toContainEqual(
          expect.objectContaining({
            method: "GET",
            path: oldAssetRoot + "editor.js",
            status: 200,
            cacheControl: immutable,
          }),
        );

        const saved = fixture.state.text;
        await page.clock.pauseAt(
          (await page.evaluate(() => Date.now())) + 1000,
        );
        await source.focus();
        await page.keyboard.insertText("% Unsaved during update\n");
        const edited = await source.textContent();
        expect(edited).toContain("% Unsaved during update");
        if (filename === "pdf.mjs") fixture.activateUpdate();

        await openOptions("preview");
        await mode.selectOption("pdf");
        await page.keyboard.press("Escape");
        await notice.waitFor({ state: "visible" });
        expect(await notice.textContent()).toContain(
          "Save your changes before reloading",
        );
        await expect
          .poll(() => page.locator("#editor-pdf-error").isHidden())
          .toBe(true);
        expect(await mode.inputValue()).toBe("png");
        expect(await canvas.getAttribute("aria-label")).toBe("PNG page 1 of 1");
        expect(await source.textContent()).toBe(edited);
        expect(await saveStatus.getAttribute("data-state")).toBe("unsaved");
        expect(fixture.state.text).toBe(saved);
        for (const method of ["GET", "HEAD"]) {
          const missing = requests.find(
            (request) =>
              request.method === method &&
              request.path === retired &&
              request.status === 404,
          );
          expect(missing?.cacheControl).toContain("no-store");
        }
        if (filename === "pdf.worker.mjs")
          expect(requests).toContainEqual(
            expect.objectContaining({
              method: "GET",
              path: library,
              status: 200,
              cacheControl: immutable,
            }),
          );

        await page.clock.runFor(1500);
        await expect
          .poll(() => saveStatus.getAttribute("data-state"))
          .toBe("saved");
        expect(fixture.state.text).toContain("% Unsaved during update");
        await page.clock.resume();
        const [stylesheet] = await Promise.all([
          page.waitForResponse(fixture.origin + newAssetRoot + "styles.css"),
          page.reload(),
        ]);
        expect(stylesheet.status()).toBe(200);
        expect(await stylesheet.headerValue("Cache-Control")).toBe(immutable);
        expect(await stylesheet.text()).toContain(candidateCss);
        await expect
          .poll(() => canvas.getAttribute("aria-label"))
          .toBe("PDF page 1 of 1");
        expect(await source.textContent()).toBe(edited);
        expect(await notice.isHidden()).toBe(true);
        for (const file of ["editor.js", "pdf/pdf.mjs", "pdf/pdf.worker.mjs"])
          expect(requests).toContainEqual(
            expect.objectContaining({
              method: "GET",
              path: newAssetRoot + file,
              status: 200,
              cacheControl: immutable,
            }),
          );
        const worker = await page.request.head(
          fixture.origin + newAssetRoot + "pdf/pdf.worker.mjs",
          { headers: { "Accept-Encoding": "gzip" } },
        );
        expect(worker.status()).toBe(200);
        expect(worker.headers()).toMatchObject({
          "cache-control": immutable,
          "content-encoding": "gzip",
          vary: "Accept-Encoding",
        });
        expect(Number(worker.headers()["content-length"])).toBeGreaterThan(0);
        expect(await worker.body()).toHaveLength(0);
      } finally {
        await page.close();
      }
    } finally {
      await fixture.close();
    }
  },
);

it.each([
  ["a rebuilt document", "cmap", "cmaps/UniJIS-UTF16-H.bcmap"],
  ["a later page", "cmap", "cmaps/UniJIS-UTF16-H.bcmap"],
  ["a later page", "image", "wasm/jbig2_nowasm_fallback.js"],
] as const)(
  "shows PNG when %s first needs the retired PDF %s data",
  async (first, kind, asset) => {
    if (!browser) throw new Error("Test browser did not start");
    const later = first === "a later page";
    const requests: EditorBrowserRequest[] = [];
    const fixture = await startEditorBrowserFixture({
      nextEditorAssetsDirectory,
      onRequest(request) {
        requests.push(request);
      },
    });
    fixture.state.pages = later ? ["plain", kind] : ["plain"];
    try {
      const page = await newTestPage(browser, {
        locale: "en-US",
        viewport: { width: 1100, height: 800 },
      });
      try {
        await page.goto(fixture.origin + fixture.editorPath);
        const source = page.locator(".cm-content");
        const canvas = page.locator("#editor-canvas");
        await source.waitFor();
        await page.locator("#editor-more summary").click();
        await page
          .locator('[data-editor-dialog="editor-settings-dialog"]')
          .click();
        await page.locator("#editor-auto").uncheck();
        await page.keyboard.press("Escape");
        await page.locator("#editor-build").click();
        await expect
          .poll(() => canvas.getAttribute("aria-label"))
          .toBe(later ? "PDF page 1 of 2" : "PDF page 1 of 1");
        const assetRequests = () =>
          requests.filter(({ path }) => path.endsWith("/pdf/" + asset));
        expect(assetRequests()).toEqual([]);

        fixture.activateUpdate();
        const notice = page.locator("#editor-preview-notice");
        if (later) {
          await source.focus();
          await page.keyboard.insertText("% Unsaved during update\n");
          await page.locator("#editor-next").click();
        } else {
          fixture.state.pages = [kind];
          await page.locator("#editor-build").click();
        }
        await expect.poll(assetRequests).toContainEqual(
          expect.objectContaining({
            path: oldAssetRoot + "pdf/" + asset,
            status: 404,
          }),
        );
        const label = later ? "PNG page 2 of 2" : "PNG page 1 of 1";
        await expect.poll(() => canvas.getAttribute("aria-label")).toBe(label);
        expect(await notice.isVisible()).toBe(true);
        expect(await page.locator("#editor-preview-mode").inputValue()).toBe(
          "png",
        );
        expect(await page.locator("#editor-pdf-error").isHidden()).toBe(true);
        if (!later) {
          await page.reload();
          await expect
            .poll(() => canvas.getAttribute("aria-label"))
            .toBe("PDF page 1 of 1");
          expect(assetRequests()).toContainEqual(
            expect.objectContaining({
              path: newAssetRoot + "pdf/" + asset,
              status: 200,
            }),
          );
          return;
        }
        expect(await source.textContent()).toContain("% Unsaved during update");
        await page.locator("#editor-prev").click();
        await expect
          .poll(() => canvas.getAttribute("aria-label"))
          .toBe("PNG page 1 of 2");
      } finally {
        await page.close();
      }
    } finally {
      await fixture.close();
    }
  },
);
