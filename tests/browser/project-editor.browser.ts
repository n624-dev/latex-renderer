import { once } from "node:events";
import { readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import { checkSingleLine, checkTextReflow } from "../helpers/browser-layout.js";
import type { Browser } from "playwright";
import type { DisplayLocale } from "../../packages/shared/src/locale.js";
import {
  english,
  type EditorMessage,
} from "../../apps/admin-web/src/editor/messages.js";
import {
  browserSettings,
  holdResponse,
  triggerRefreshAndWaitForBody,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import { DRAFT_WORK_CACHE_VERSION } from "@latex-renderer/database";
import {
  assertion,
  createAppApiFixture,
  mutation,
} from "../helpers/app-api.js";
import { defined } from "../helpers/assert-defined.js";
import { holdLongTimers } from "../helpers/held-timers.js";

const origin = "http://127.0.0.1";

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing editor listener");
  return `http://127.0.0.1:${address.port}`;
}

it("keeps concurrent editor fixtures on separate listeners", async () => {
  const first = createServer(),
    second = createServer();
  try {
    const firstOrigin = await listen(first);
    expect(await listen(second)).not.toBe(firstOrigin);
  } finally {
    first.close();
    second.close();
  }
});
const projectId = `project_${"a".repeat(32)}`;
const otherProjectId = `project_${"b".repeat(32)}`;
const jobId = `job_${"1".repeat(32)}`;
const failedJobId = `job_${"2".repeat(32)}`;
const editorPath = `/app/projects/${projectId}/edit/`;
const draftPath = `/app/api/v1/projects/${projectId}/draft`;
let browser: Browser | undefined;

beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});

function fixturePdf(padded = true, lines?: string[]) {
  const content = lines
    ? lines
        .map(
          (line, i) => `BT /F1 12 Tf 10 ${160 - 24 * i} Td (${line}) Tj ET\n`,
        )
        .join("")
    : "0 0 0 rg\n10 10 50 50 re f\n";
  const padding = padded ? "unused image data\n".repeat(90000) : "";
  const page =
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents 4 0 R >>";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >>",
    page,
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    `<< /Length ${padding.length} >>\nstream\n${padding}endstream`,
    page,
  ];
  let output = "%PDF-1.4\n";
  const offsets = objects.map((item, index) => {
    const offset = output.length;
    output += `${index + 1} 0 obj\n${item}\nendobj\n`;
    return offset;
  });
  const xref = output.length;
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets)
    output += `${String(offset).padStart(10, "0")} 00000 n \n`;
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output);
}

describe("Project editor", () => {
  it("lazily loads the editor and PDF worker, then keeps the last PDF on a failed build", async () => {
    const appPath = new URL("../../apps/admin-web/dist/app.js", import.meta.url)
      .href;
    const { createWebApp } = (await import(
      appPath
    )) as typeof import("../../apps/admin-web/src/app.js");
    const app = createWebApp({
      archive: new Uint8Array(),
    } as ClientDistribution);
    const editorPage = await app.request(origin + editorPath);
    expect(editorPage.headers.get("Cache-Control")).toContain("no-store");
    const entrypoint = (await editorPage.text()).match(
      /data-editor-entrypoint="(\/app\/assets\/editor\/[a-f0-9]{64}\/editor\.js)"/,
    )?.[1];
    if (!entrypoint) throw new Error("Missing versioned editor entrypoint");
    const assetRoot = entrypoint.slice(0, -"editor.js".length);
    const assetUrl = origin + entrypoint;
    const encoded = await app.request(assetUrl, {
      headers: { "Accept-Encoding": "gzip" },
    });
    const plain = await app.request(assetUrl, {
      headers: { "Accept-Encoding": "gzip;q=0" },
    });
    expect(encoded.headers.get("content-encoding")).toBe("gzip");
    expect(encoded.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(encoded.headers.get("pragma")).toBeNull();
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(Number(encoded.headers.get("content-length"))).toBeLessThan(
      Number(plain.headers.get("content-length")),
    );
    await encoded.body?.cancel();
    await plain.body?.cancel();
    for (const path of [
      entrypoint.replace(/[a-f0-9]{64}/, "0".repeat(64)),
      assetRoot + "version.txt",
    ]) {
      const missing = await app.request(origin + path);
      expect(missing.status).toBe(404);
      expect(missing.headers.get("Cache-Control")).toContain("no-store");
    }
    const css = await app.request(origin + assetRoot + "styles.css");
    expect(css.headers.get("Content-Type")).toContain("text/css");
    expect(css.headers.get("Cache-Control")).toContain("immutable");
    await css.body?.cancel();
    if (browser === undefined) throw new Error("Test browser did not start");
    const page = await newTestPage(browser);
    page.setDefaultTimeout(8_000);
    const observed: string[] = [],
      failures: string[] = [],
      failedRequests: string[] = [];
    const pdf = fixturePdf(),
      ranges: number[] = [];
    const pdfPath = `/app/api/v1/jobs/${jobId}/artifacts/result.pdf`;
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
      "base64",
    );
    const browserCss = await app.request(origin + assetRoot + "styles.css");
    const cssBytes = Buffer.from(await browserCss.arrayBuffer());
    let initialBytes = 0,
      cssRequests = 0;
    const server = createServer((request, response) => {
      if (request.url === "/favicon.ico") {
        response.writeHead(204).end();
        return;
      }
      if (request.url === assetRoot + "styles.css") {
        cssRequests++;
        response
          .writeHead(browserCss.status, Object.fromEntries(browserCss.headers))
          .end(cssBytes);
        return;
      }
      if (request.url?.startsWith("/cache-check/")) {
        response
          .writeHead(200, { "Content-Type": "text/html" })
          .end(
            `<!doctype html><link rel="stylesheet" href="${assetRoot}styles.css">`,
          );
        return;
      }
      if (request.url?.split("?")[0] !== pdfPath) {
        response.writeHead(404).end();
        return;
      }
      const headers = {
        "Content-Type": "application/pdf",
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store, no-transform",
      };
      const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "");
      if (match) {
        const start = Number(match[1]),
          end = Number(match[2]);
        const chunk = pdf.subarray(start, end + 1);
        ranges.push(chunk.length);
        response
          .writeHead(206, {
            ...headers,
            "Content-Range": `bytes ${start}-${end}/${pdf.length}`,
            "Content-Length": chunk.length,
          })
          .end(chunk);
        return;
      }
      response.writeHead(200, { ...headers, "Content-Length": pdf.length });
      // Hold the full transfer after one chunk. The viewer cancels it and
      // requests ranges, independent of how quickly the worker starts.
      const chunk = pdf.subarray(0, 16384);
      initialBytes += chunk.length;
      response.write(chunk);
    });
    const editorOrigin = await listen(server);
    const templateSave = holdEditorRequest();
    try {
      let savedOutputs: unknown, savedFonts: unknown;
      const font = {
        id: "font_" + "a".repeat(32),
        family: "Sample",
        filename: "Sample.ttf",
        version: "1",
        licenseName: "Example",
        scope: "shared",
        state: "ready",
        size: 123,
        engines: ["lualatex"],
      };
      let version = 1,
        text = "Original",
        fail = false,
        running = false,
        posts = 0,
        replacements = 0,
        retiredPdfAssets = false,
        locale = "ja",
        engine = "lualatex";
      const engines = ["lualatex", "pdflatex", "xelatex", "platex", "uplatex"];
      let previewGate: Promise<void> | undefined;
      const failedJobStatus = () => (running ? "running" : "failed");
      const draft = () => ({
        version,
        entrypoint: "main.tex",
        engine,
        files: [{ path: "main.tex" }],
      });
      page.on("requestfailed", (request) =>
        failedRequests.push(
          `${new URL(request.url()).pathname}: ${request.failure()?.errorText}`,
        ),
      );
      page.on("pageerror", (error) =>
        failures.push(error.stack ?? error.message),
      );
      page.on("console", (message) => {
        if (message.type() === "error")
          failures.push(`${message.text()} (${message.location().url})`);
      });
      await page.goto(editorOrigin + "/cache-check/first");
      await page.goto(editorOrigin + "/cache-check/second");
      if (browserSettings().engine === "chromium") expect(cssRequests).toBe(1);
      await page.route(/^https?:\/\//, async (route) => {
        const request = route.request(),
          url = new URL(request.url()),
          path = url.pathname;
        observed.push(path);
        const json = (value: unknown) => route.fulfill({ json: value });
        if (retiredPdfAssets && path.startsWith(assetRoot + "pdf/"))
          return route.fulfill({ status: 404 });
        if (path === "/auth/session") return json({ csrfToken: "fixture" });
        if (path === "/app/api/v1/me")
          return json({ isAdmin: false, resolvedDisplayLocale: locale });
        if (path === "/app/api/v1/me/locale") {
          locale = (request.postDataJSON() as { locale: string }).locale;
          return json({ displayLocale: locale });
        }
        if (path === "/app/api/v1/environment") return json({ engines });
        if (path === "/app/api/v1/projects")
          return json({ items: [], hasMore: false });
        if (path === draftPath.slice(0, -6))
          return json({ displayName: "物理学実験レポート", revisions: [] });
        if (path === "/app/api/v1/fonts")
          return json({ items: [font], nextCursor: null });
        if (path === draftPath) {
          if (url.searchParams.has("includeFonts"))
            return json({
              ...draft(),
              fontIds: [font.id],
              fontEngines: { [font.id]: font.engines },
            });
          if (request.method() === "PATCH") {
            const change = request.postDataJSON() as {
              version: number;
              engine: string;
              files: unknown[];
            };
            expect(change.version).toBe(version);
            expect(engines).toContain(change.engine);
            expect(change.files).toEqual([]);
            engine = change.engine;
            version++;
          }
          return json(draft());
        }
        if (path === draftPath + "/replace") {
          const input = request.postDataJSON() as { version: number };
          expect(input.version).toBe(version);
          replacements++;
          text = "";
          version++;
          return json(draft());
        }
        if (path === draftPath + "/revisions") {
          const saved = request.postDataJSON() as {
            version: number;
            outputs: unknown;
          };
          expect(saved.version).toBe(version);
          savedFonts = (saved as { fontIds?: string[] }).fontIds;
          savedOutputs = saved.outputs;
          return json({ revisionId: "revision_" + "c".repeat(32) });
        }
        if (path === draftPath + "/file") {
          if (request.method() === "PUT") {
            const data = request.postDataJSON() as {
              version: number;
              text: string;
            };
            if (data.version !== version)
              return route.fulfill({
                status: 409,
                json: {
                  error: {
                    code: "DRAFT_VERSION_CONFLICT",
                    message: "Draft changed",
                  },
                },
              });
            text = data.text;
            version++;
            // Receiving a template update precedes the editor seeing its acknowledgement.
            if (replacements === 2) await templateSave.promise;
            return json(draft());
          }
          return json({ text, version });
        }
        if (path === draftPath + "/preview") {
          if (request.method() === "GET") {
            return json({
              latest:
                posts === 0
                  ? null
                  : {
                      jobId: fail ? failedJobId : jobId,
                      version,
                      status: fail ? failedJobStatus() : "succeeded",
                    },
              successful:
                posts === 0 ? null : { jobId, version: 1, pageCount: 2 },
            });
          }
          const requested = request.postDataJSON() as { version: number };
          const held = previewGate;
          posts++;
          if (held) {
            await held;
            return route.fulfill({
              status: 503,
              json: {
                error: {
                  code: "TEMPORARY_FAILURE",
                  message: "Preview unavailable",
                },
              },
            });
          }
          return json({
            jobId: fail ? failedJobId : jobId,
            version: requested.version,
          });
        }
        if (path === `/app/api/v1/jobs/${jobId}`)
          return json({ status: "succeeded", pdfPageCount: 2 });
        if (path === `/app/api/v1/jobs/${failedJobId}`)
          return json({ status: failedJobStatus() });
        if (path === `/app/api/v1/jobs/${failedJobId}/artifacts/errors.json`)
          return json({
            success: false,
            exitCode: 1,
            errors: [
              {
                file: "main.tex",
                line: 2,
                message: "Undefined control sequence.",
                logLine: 1,
              },
            ],
            warnings: [],
          });
        if (path === `/app/api/v1/jobs/${failedJobId}/artifacts/compile.log`)
          return route.fulfill({
            body: "! Undefined control sequence.\nl.2 \\badcommand\n",
          });
        if (path === pdfPath) return route.continue();
        if (path === `/app/api/v1/jobs/${jobId}/previews/page-1.png`)
          return route.fulfill({
            body: png,
            contentType: "image/png",
          });
        const response = await app.request(url, {
          headers: { "Accept-Language": locale },
        });
        return route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer()),
        });
      });
      await page.goto(editorOrigin + "/app/projects/");
      await expect
        .poll(() => page.locator("#app-projects").textContent(), {
          timeout: 8000,
        })
        .toContain("プロジェクトはありません。");
      await page.setViewportSize({ width: 390, height: 780 });
      // Finish the current Japanese font requests before navigating away
      // or removing the regional stylesheet on a language switch.
      const finishFonts = async () => {
        await page.waitForFunction(() =>
          Boolean(
            document.querySelector<HTMLLinkElement>("#regional-web-font")
              ?.sheet,
          ),
        );
        await page.evaluate(async () => {
          document.body.getBoundingClientRect();
          await document.fonts.ready;
        });
      };
      await finishFonts();
      expect(observed).not.toContain(entrypoint);
      expect(observed.some((path) => path.startsWith(assetRoot + "pdf/"))).toBe(
        false,
      );
      await page.goto(editorOrigin + editorPath);
      await page.locator(".cm-content").waitFor({ timeout: 7000 });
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
      expect(
        await page.locator("#editor-files option:checked").textContent(),
      ).toBe("main.tex（メイン）");
      for (const id of [
        "editor-cancel",
        "editor-engine",
        "editor-upload",
        "editor-save-revision",
        "editor-language",
      ]) {
        expect(await page.locator(`#${id}`).isVisible(), id).toBe(false);
      }
      expect(observed).toContain(entrypoint);
      await expect
        .poll(() => page.locator("#editor-preview-status").textContent(), {
          timeout: 8000,
        })
        .toBe("コンパイル完了");
      expect(observed.some((path) => path.startsWith(assetRoot + "pdf/"))).toBe(
        false,
      );
      const pdfStart = performance.now();
      await page.getByRole("button", { name: "PDF", exact: true }).click();
      await page.locator("#editor-canvas:visible").waitFor({ timeout: 9000 });
      const pdfMs = Math.round(performance.now() - pdfStart);
      expect(observed).toContain(assetRoot + "pdf/pdf.worker.mjs");
      const pdfBytes =
        initialBytes + ranges.reduce((sum, size) => sum + size, 0);
      expect(ranges.length).toBeGreaterThan(0);
      expect(pdfBytes).toBeLessThan(pdf.length / 2);
      await page.setViewportSize({ width: 1100, height: 810 });
      expect(observed).toContain(assetRoot + "locales/ja.js");
      expect(
        await page.locator("#editor-canvas").getAttribute("aria-label"),
      ).toBe("PDF 全2ページ中1ページ目");
      expect(await page.locator(".cm-content").isVisible()).toBe(true);
      expect(await page.locator("#editor-panels").isVisible()).toBe(false);
      await page.locator("#editor-next").click();
      await expect
        .poll(() => page.locator("#editor-canvas").getAttribute("aria-label"))
        .toBe("PDF 全2ページ中2ページ目");
      await openOptions("preview");
      await page.locator("#editor-zoom").selectOption("150%");
      await page.keyboard.press("Escape");
      await openOptions("settings");
      await finishFonts();
      await page.locator("#editor-language").selectOption("en");
      await expect
        .poll(() => page.locator("#editor-preview-status").textContent())
        .toBe("Compilation complete");
      expect(await page.locator("#app-editor").getAttribute("lang")).toBe("en");
      expect(await page.locator(".cm-content").textContent()).toBe("Original");
      expect(await page.locator("#editor-canvas").isVisible()).toBe(true);
      expect(await page.locator("#editor-zoom").inputValue()).toBe("150%");
      expect(
        await page.locator("#editor-canvas").getAttribute("aria-label"),
      ).toBe("PDF page 2 of 2");
      expect(posts).toBe(1);
      await page.locator("#editor-language").selectOption("ja");
      await expect
        .poll(() => page.locator("#app-editor").getAttribute("lang"))
        .toBe("ja");
      await page.keyboard.press("Escape");
      await openOptions("file");
      await page.locator("#editor-search").click();
      const searchField = page.locator(".cm-search input[name=search]");
      await searchField.waitFor();
      expect(
        await searchField.evaluate((node) => getComputedStyle(node).fontSize),
      ).toBe("16px");
      await page.keyboard.press("Escape");
      await page.locator("#editor-prev").click();
      await expect
        .poll(() => page.locator("#editor-canvas").getAttribute("aria-label"))
        .toBe("PDF 全2ページ中1ページ目");
      fail = true;
      running = true;
      await page.locator(".cm-content").fill("Edited\n\\badcommand");
      await expect
        .poll(() => text, { timeout: 5000 })
        .toBe("Edited\n\\badcommand");
      await expect.poll(() => posts, { timeout: 5000 }).toBe(2);
      await expect
        .poll(() => page.locator("#editor-preview-status").textContent())
        .toBe("コンパイル中…");
      expect(
        await page.locator("#editor-build").getAttribute("aria-disabled"),
      ).toBe("true");
      await page
        .locator("#editor-build")
        .evaluate((b) => (b as HTMLButtonElement).click());
      expect(posts).toBe(2);
      const activeJob = await page
        .locator("#editor-build-detail")
        .getAttribute("href");
      expect(activeJob).toBe(`/app/jobs/${failedJobId}/`);
      await openOptions("settings");
      await finishFonts();
      await page.locator("#editor-language").selectOption("en");
      await expect
        .poll(() => page.locator("#app-editor").getAttribute("lang"))
        .toBe("en");
      expect(
        await page.locator("#editor-build-detail").getAttribute("href"),
      ).toBe(activeJob);
      expect(
        await page.locator("#editor-canvas").getAttribute("aria-label"),
      ).toBe("PDF page 1 of 2");
      expect(posts).toBe(2);
      await page.locator("#editor-language").selectOption("ja");
      await expect
        .poll(() => page.locator("#app-editor").getAttribute("lang"))
        .toBe("ja");
      await page.keyboard.press("Escape");
      running = false;
      await expect
        .poll(() => page.locator("#editor-preview-status").textContent(), {
          timeout: 5_000,
        })
        .toBe("コンパイル失敗");
      expect(await page.locator("#editor-canvas").isVisible()).toBe(true);
      expect(
        await page.locator("#editor-canvas").getAttribute("aria-label"),
      ).toBe("PDF 全2ページ中1ページ目");
      expect(await page.locator("#editor-pdf").getAttribute("href")).toBe(
        pdfPath,
      );
      const retainedVersion = await page
        .locator("#editor-preview-version")
        .textContent();
      expect(retainedVersion).toContain("下書き版 1");
      expect(retainedVersion).toContain("前回のPDF");
      await page.setViewportSize({ width: 390, height: 780 });
      await page.getByRole("button", { name: "エラー 1", exact: true }).click();
      expect(await page.locator("#editor-error-list mark").textContent()).toBe(
        "\\badcommand",
      );
      expect(await page.locator("#editor-error-detail").isVisible()).toBe(true);
      await page.getByRole("button", { name: "main.tex（2行目）" }).click();
      expect(
        await page.locator("#editor-layout").getAttribute("data-panel"),
      ).toBe("source");
      expect(await page.locator(".cm-activeLine").textContent()).toBe(
        "\\badcommand",
      );
      await page.getByRole("button", { name: "PDF", exact: true }).click();
      const pngStart = performance.now();
      await openOptions("preview");
      await page.locator("#editor-preview-mode").selectOption("png");
      await page.keyboard.press("Escape");
      await expect
        .poll(() => page.locator("#editor-canvas").getAttribute("aria-label"))
        .toBe("PNG 全2ページ中1ページ目");
      const pngMs = Math.round(performance.now() - pngStart);
      // The canvas is painted before the previous PDF is torn down and timed.
      await page.waitForFunction(
        () =>
          performance.getEntriesByName(
            "latex-renderer:editor:png-load-and-paint",
            "measure",
          ).length > 0,
      );
      const browserTiming = await page.evaluate(() =>
        performance
          .getEntriesByType("measure")
          .filter(({ name }) => name.startsWith("latex-renderer:editor:"))
          .map(({ name, duration }) => ({ name, ms: Math.round(duration) })),
      );
      expect(browserTiming.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          "latex-renderer:editor:input-idle",
          "latex-renderer:editor:save",
          "latex-renderer:editor:queue",
          "latex-renderer:editor:pdf-load-and-paint",
          "latex-renderer:editor:png-load-and-paint",
        ]),
      );
      const measures = await page.evaluate(() =>
        ["save", "queue"].map((name) =>
          performance
            .getEntriesByName("latex-renderer:editor:" + name, "measure")
            .map(({ startTime, duration }) => ({ startTime, duration })),
        ),
      );
      const saveTiming = defined(measures[0]?.[0]);
      // Compare intervals to avoid rounding the reconstructed end time up.
      expect(
        defined(measures[1]?.[0]).startTime - saveTiming.startTime,
      ).toBeGreaterThanOrEqual(saveTiming.duration);
      if (process.env.EDITOR_PREVIEW_BENCHMARK === "1")
        console.log(
          JSON.stringify({
            event: "editor_preview_fixture",
            pdfMs,
            pngMs,
            pdfBytes,
            pngBytes: png.length,
            pdfFullBytes: pdf.length,
            rangeRequests: ranges.length,
            cssRequests,
            browserTiming,
          }),
        );
      expect(failures).toEqual([]);
      await page.setViewportSize({ width: 1100, height: 800 });
      const beforeReload = observed.length;
      await page.reload();
      await page.locator("#editor-canvas:visible").waitFor({ timeout: 9000 });
      expect(
        await page.locator("#editor-canvas").getAttribute("aria-label"),
      ).toBe("PNG 全2ページ中1ページ目");
      expect(
        observed
          .slice(beforeReload)
          .some((path) => path.startsWith(assetRoot + "pdf/")),
      ).toBe(false);
      expect(await page.locator("#editor-preview-status").textContent()).toBe(
        "コンパイル失敗",
      );
      await expect
        .poll(() => page.locator("#editor-preview-version").textContent())
        .toContain("下書き版 1");
      expect(posts).toBe(2);
      const savedRevision =
        editorOrigin + editorPath + "?revision=revision_" + "b".repeat(32);
      await page.goto(savedRevision + "&file=main.tex&line=2");
      await page.locator("#editor-dismiss").click();
      await page
        .locator("#editor-message")
        .filter({ hasText: "行番号" })
        .waitFor();
      expect(await page.locator(".cm-activeLine").textContent()).toBe(
        "\\badcommand",
      );
      await page
        .locator(".cm-content")
        .filter({ hasText: "Edited" })
        .waitFor({ timeout: 10_000 });
      expect(replacements).toBe(0);

      await page.goto(savedRevision);
      await page.locator("#editor-accept.danger.solid").click();
      await page.locator(".cm-content").waitFor();
      expect(replacements).toBe(1);
      expect(await page.locator(".cm-content").textContent()).toBe("");
      expect(
        await page.locator("#editor-template-japanese").getAttribute("hidden"),
      ).not.toBeNull();
      await openOptions("settings");
      await page.locator("#editor-auto").uncheck();
      await page.keyboard.press("Escape");
      await openOptions("file");
      await page.locator("#editor-template").selectOption("report");
      await expect
        .poll(() => text, { timeout: 5000 })
        .toContain("\\documentclass{report}");
      const listGate = holdResponse();
      await page.route(
        "**/app/api/v1/fonts?*",
        async (route) => {
          await listGate.wait;
          await route.fallback();
        },
        { times: 1 },
      );
      await page.locator("#editor-more summary").click();
      await page.locator("#editor-fonts").click();
      const picker = page.locator("#editor-revision-fonts");
      try {
        await picker.locator("[aria-busy=true] input").waitFor();
        expect(await picker.innerText()).not.toContain(font.id);
        expect(await picker.locator("input").inputValue()).toBe(font.id);
      } finally {
        listGate.release();
      }
      await picker.getByText(font.filename, { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await openOptions("settings");
      await page.locator("#editor-engine").selectOption("xelatex");
      await page.locator("#editor-engine:enabled").waitFor();
      await page.keyboard.press("Escape");
      await openOptions("keep");
      await page.locator("#editor-revision-name").fill("Draft revision");
      await page.locator("#editor-revision-outputs").selectOption("svg");
      await page.locator("#editor-keep-dialog .primary").click();
      await page
        .locator("#editor-revision-fonts[open] [role=status]")
        .waitFor();
      expect(
        await page
          .locator("#editor-revision-fonts [role=status]")
          .textContent(),
      ).toContain("LuaLaTeX");
      expect(
        await page.locator("#editor-revision-fonts").innerText(),
      ).not.toContain(font.id);
      await page
        .locator("#editor-revision-fonts")
        .getByText(font.filename, { exact: true })
        .waitFor();
      expect(
        await page.locator("#editor-revision-fonts [role=status]").innerText(),
      ).toContain("Sample");
      expect(savedOutputs).toBeUndefined();
      const fontChoice = page.locator("#editor-revision-fonts input");
      await fontChoice.waitFor();
      expect(await fontChoice.isChecked()).toBe(true);
      await fontChoice.uncheck();
      await page.locator("#editor-keep-dialog .primary").click();
      await expect.poll(() => savedFonts).toEqual([]);
      await expect.poll(() => savedOutputs).toEqual(["pdf", "svg"]);
      const source = page.locator(".cm-content");
      await expect
        .poll(() => source.getAttribute("contenteditable"))
        .toBe("true");
      const savedSource = await source.textContent();
      expect(savedSource).toContain("\\documentclass{report}");
      // Exercise a distinct typing operation. Firefox can treat insertText as
      // a continuation of composition and join it to the template's undo step.
      await source.pressSequentially("Temporary document edit");
      await expect
        .poll(() => source.textContent())
        .toContain("Temporary document edit");
      const editedSource = await source.textContent();
      await openOptions("settings");
      await page.locator("#editor-language").selectOption("de");
      await expect
        .poll(() => page.locator("#app-editor").getAttribute("lang"))
        .toBe("de");
      expect(await page.locator("html").getAttribute("lang")).toBe("de");
      for (const theme of ["light", "dark"]) {
        const option = page.locator(`[data-theme-set="${theme}"]`);
        await option.click();
        expect(await option.getAttribute("aria-pressed")).toBe("true");
        expect(await page.locator("html").getAttribute("data-theme")).toBe(
          theme,
        );
      }
      expect(observed).toContain(assetRoot + "locales/de.js");
      expect(await source.textContent()).toBe(editedSource);
      await page.keyboard.press("Escape");
      await source.focus();
      await page.keyboard.press(
        process.platform === "darwin" ? "Meta+z" : "Control+z",
      );
      expect(await source.textContent()).toBe(savedSource);
      await page.setViewportSize({ width: 320, height: 650 });
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0);
      expect(posts).toBe(2);

      // A second editor saves the same file while this tab has a draft open.
      version++;
      text = "Server-side edit";
      await source.focus();
      await page.keyboard.insertText("Pending local edit");
      const review = page.locator("#editor-review-conflict");
      await review.waitFor({ state: "visible" });
      expect(await page.locator("#editor-retry-save").isHidden()).toBe(true);
      await review.click();
      await expect
        .poll(() => page.locator("#editor-conflict-server").textContent())
        .toContain("Server-side edit");
      await expect
        .poll(() => page.locator("#editor-conflict-local").textContent())
        .toContain("Pending local edit");
      await page.locator("#editor-conflict-apply").click();
      await review.waitFor({ state: "hidden" });
      expect(text).toContain("Pending local edit");

      // Keep unsaved source open while an old PDF module stops being served.
      retiredPdfAssets = true;
      await source.focus();
      await page.keyboard.insertText("Keep this tab");
      await page.getByRole("button", { name: "PDF", exact: true }).click();
      await openOptions("preview");
      await page.locator("#editor-preview-mode").selectOption("pdf");
      await page.keyboard.press("Escape");
      await page
        .locator("#editor-preview-notice")
        .waitFor({ state: "visible" });
      await expect
        .poll(() => page.locator("#editor-canvas").getAttribute("aria-label"))
        .toBe("PNG, Seite 1 von 2");
      expect(await source.textContent()).toContain("Keep this tab");

      // Autosave must keep working while the preview request is held open.
      const initialPosts = posts;
      let resumePreview: (() => void) | undefined;
      previewGate = new Promise<void>((resolve) => {
        resumePreview = resolve;
      });
      try {
        await openOptions("settings");
        await page.locator("#editor-auto").check();
        await page.keyboard.press("Escape");
        await expect
          .poll(() => posts, { timeout: 5_000 })
          .toBe(initialPosts + 1);
        await page.locator('button[data-panel="source"]').click();
        await source.focus();
        await page.keyboard.insertText("Save before the preview reply");
        await expect
          .poll(() => source.textContent())
          .toContain("Save before the preview reply");
        await expect
          .poll(() => text, { timeout: 5_000 })
          .toContain("Save before the preview reply");
        expect(posts).toBe(initialPosts + 1);
      } finally {
        previewGate = undefined;
        resumePreview?.();
      }
      await expect.poll(() => posts, { timeout: 5_000 }).toBe(initialPosts + 2);

      // Verify the starter source saved for each advertised engine.
      await page.setViewportSize({ width: 1100, height: 810 });
      for (const [nextEngine, choice, documentClass] of [
        ["lualatex", "article", "\\documentclass{article}"],
        ["pdflatex", "report", "\\documentclass{report}"],
        ["xelatex", "article", "\\documentclass{article}"],
        ["platex", "japanese", "\\documentclass[dvipdfmx]{jsarticle}"],
        ["uplatex", "japanese", "\\documentclass[uplatex,dvipdfmx]{jsarticle}"],
      ] as const) {
        await page.goto(savedRevision);
        await page.locator("#editor-accept").click();
        await page.locator(".cm-content").waitFor();
        await openOptions("settings");
        const enginePicker = page.locator("#editor-engine");
        const availableEngines = await enginePicker
          .locator("option")
          .evaluateAll((items) =>
            items.map((item) => (item as HTMLOptionElement).value),
          );
        expect(availableEngines.sort()).toEqual([...engines].sort());
        if ((await enginePicker.inputValue()) !== nextEngine)
          await enginePicker.selectOption(nextEngine);
        await page.locator("#editor-engine:enabled").waitFor();
        expect(await enginePicker.inputValue()).toBe(nextEngine);
        await page.keyboard.press("Escape");
        const japanese = page.locator("#editor-template-japanese");
        if (choice === "japanese") {
          await expect.poll(() => japanese.getAttribute("hidden")).toBeNull();
          expect(await japanese.textContent()).toBe("Japanisches Dokument");
        } else {
          expect(await japanese.getAttribute("hidden")).not.toBeNull();
        }
        await openOptions("file");
        await page.locator("#editor-template").selectOption(choice);
        await source.filter({ hasText: documentClass }).waitFor();
        await expect
          .poll(() => text, { timeout: 5_000 })
          .toBe(
            `${documentClass}\n\\begin{document}\n${choice === "japanese" ? "日本語の文書" : "Hello, LaTeX!"}\n\\end{document}\n`,
          );
        if (replacements === 2) {
          expect(
            await page
              .locator("#editor-save-status")
              .getAttribute("data-state"),
          ).toBe("saving");
          templateSave.resolve();
        }
        await expect
          .poll(() =>
            page.locator("#editor-save-status").getAttribute("data-state"),
          )
          .toBe("saved");
      }
    } catch (error) {
      throw new Error(
        `${String(error)}\n${JSON.stringify({
          observed,
          failures,
          failedRequests,
          text: await page
            .locator("main")
            .textContent()
            .catch(() => null),
        })}`,
        { cause: error },
      );
    } finally {
      templateSave.resolve();
      await page.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 50_000);
});

describe("Project editor failure recovery", () => {
  it.each(["de", "ja"] as const)(
    "%s localizes every visible reload recovery state",
    async (locale) => {
      const messagesUrl = new URL(
        "../../apps/admin-web/dist/editor/messages.js",
        import.meta.url,
      );
      const { loadEditorCatalog } = (await import(
        messagesUrl.href
      )) as typeof import("../../apps/admin-web/src/editor/messages.js");
      const { messages } = await loadEditorCatalog(locale);
      const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
      const message = (key: EditorMessage) => {
        expect(Object.hasOwn(messages, key), `${locale}/${key}`).toBe(true);
        const value = messages[key];
        expect(value.trim(), `${locale}/${key}`).not.toBe("");
        expect(normalize(value), `${locale}/${key}`).not.toBe(
          normalize(english[key]),
        );
        return value;
      };
      const title = message("unsaved");
      const restoreLabel = message("restoreUnsaved");
      const copyLabel = message("saveUnsavedCopy");
      const discardLabel = message("discardUnsaved");
      const fileMessage = message("recoveryFile");
      expect(fileMessage.match(/\{\w+\}/g), locale).toEqual(["{path}"]);
      const file = fileMessage.replace("{path}", "main.tex");
      const f = await editorRecoveryFixture({
        locale,
        pausedClock: true,
        previewRequest: () =>
          Response.json({
            latest: null,
            successful: { jobId, version: 1, pageCount: 2 },
          }),
      });
      const hold = holdEditorRequest();
      const dialog = f.page.getByRole("dialog", { name: title, exact: true });
      const restore = dialog.getByRole("button", {
        name: restoreLabel,
        exact: true,
      });
      const copy = dialog.getByRole("button", {
        name: copyLabel,
        exact: true,
      });
      const discard = dialog.getByRole("button", {
        name: discardLabel,
        exact: true,
      });
      const checkDialog = async (status?: EditorMessage, canRestore = true) => {
        await dialog.waitFor();
        const statusText = status ? message(status) : "";
        const visible = [
          title,
          file,
          statusText,
          canRestore ? restoreLabel : "",
          copyLabel,
          discardLabel,
        ];
        await expect
          .poll(async () => normalize(await dialog.innerText()))
          .toBe(normalize(visible.join(" ")));
        expect(
          await dialog.locator("#editor-recovery-path").textContent(),
        ).toBe(file);
        expect(await dialog.getByRole("status").textContent()).toBe(statusText);
        expect(await dialog.getAttribute("aria-describedby")).toBe(
          "editor-recovery-path editor-recovery-status",
        );
        expect(await restore.isVisible()).toBe(canRestore);
        expect(await copy.isVisible()).toBe(true);
        expect(await discard.isVisible()).toBe(true);
      };
      try {
        const label = message("previewPage")
          .replace("{format}", "PNG")
          .replace("{page}", "1")
          .replace("{total}", "2");
        await f.page.getByRole("img", { name: label, exact: true }).waitFor();
        await f.source.press("Home");
        await f.page.keyboard.insertText("Unsaved ");
        await f.reloadWithUnsavedEdit();
        await checkDialog();
        expect(await f.page.locator("html").getAttribute("lang")).toBe(locale);

        f.state.holdRead = hold.promise;
        f.state.failRead = "main.tex";
        await restore.click();
        await checkDialog("loading");
        expect(await restore.isDisabled()).toBe(true);
        expect(await discard.isDisabled()).toBe(true);
        hold.resolve();
        await checkDialog("restoreUnsavedFailed");
        expect(await dialog.getByRole("status").getAttribute("data-icon")).toBe(
          "failure",
        );
        expect(await discard.isEnabled()).toBe(true);
        expect(f.state.writes).toEqual([]);

        f.state.failRead = undefined;
        await restore.click();
        await dialog.waitFor({ state: "hidden" });
        expect(await f.source.textContent()).toBe("Unsaved Original");
        await f.saveStatus.waitFor({ state: "visible" });
        expect(await f.saveStatus.innerText()).toBe(title);

        await f.reloadWithUnsavedEdit();
        await checkDialog();
        f.state.version++;
        f.state.files.set("main.tex", "Server changed");
        await restore.click();
        await dialog.waitFor({ state: "hidden" });
        await f.saveStatus.waitFor({ state: "visible" });
        expect(await f.saveStatus.innerText()).toBe(message("conflict"));
        await f.page
          .getByRole("button", { name: copyLabel, exact: true })
          .waitFor();
        await f.page.clock.runFor(1600);
        await f.page
          .getByRole("button", { name: message("reviewConflict"), exact: true })
          .click();
        const conflictDialog = f.page.locator("#editor-conflict-dialog");
        await conflictDialog.locator("#editor-conflict-diff").waitFor();
        expect(
          await conflictDialog.locator("#editor-conflict-server").innerText(),
        ).toBe("Server changed");
        expect(
          await conflictDialog.locator("#editor-conflict-local").innerText(),
        ).toBe("Unsaved Original");
        expect(f.state.writes).toEqual([]);
        expect(f.state.files.get("main.tex")).toBe("Server changed");
        await conflictDialog.locator('form[method="dialog"] button').click();
        await conflictDialog.waitFor({ state: "hidden" });

        await f.reloadWithUnsavedEdit();
        await checkDialog();
        f.state.version++;
        f.state.entrypoint = "replacement.tex";
        f.state.files.delete("main.tex");
        f.state.files.set("replacement.tex", "Replacement");
        await restore.click();
        await checkDialog("conflictFileMissing", false);
        await discard.click();
        await dialog.waitFor({ state: "hidden" });
        await f.source.waitFor({ state: "visible" });
        expect(await f.source.innerText()).toBe("Replacement");
        expect(await f.saveStatus.isVisible()).toBe(true);
        expect(await f.saveStatus.textContent()).toBe(message("saved"));
        expect(await f.page.locator("#editor-files").inputValue()).toBe(
          "replacement.tex",
        );
        expect(f.state.files.has("main.tex")).toBe(false);
        expect(f.state.writes).toEqual([]);
      } finally {
        hold.resolve();
        await f.page.close();
      }
    },
  );

  it("rebuilds on reload without displaying a legacy warm preview", async () => {
    const api = createAppApiFixture({}, origin);
    let editor: Awaited<ReturnType<typeof editorRecoveryFixture>> | undefined;
    try {
      const post = (path: string, value: unknown) =>
        api.app.request(path, {
          method: "POST",
          headers: mutation("user"),
          body: JSON.stringify(value),
        });
      const projects = "/app/api/v1/projects";
      const project = await post(projects, { displayName: "Cache upgrade" });
      expect(project.ok).toBe(true);
      const { id } = (await project.json()) as { id: string };
      const base = projects + "/" + id + "/draft";
      expect((await post(base, {})).ok).toBe(true);
      const previewRequest = (version?: number) =>
        version === undefined
          ? api.app.request(base + "/preview", { headers: assertion("user") })
          : post(base + "/preview", { version });
      const ticket = await previewRequest(1);
      expect(ticket.status).toBe(202);
      const { jobId: legacyJob } = (await ticket.json()) as { jobId: string };
      const time = new Date().toISOString();
      const claim = defined(
        api.database.worker.claimNext(
          "fixture-worker",
          time,
          new Date(Date.now() + 60_000).toISOString(),
        ),
      );
      expect(claim.id).toBe(legacyJob);
      api.database.raw
        .prepare(
          "UPDATE jobs SET status='succeeded',lease_owner=NULL,completed_at=? WHERE id=?",
        )
        .run(time, legacyJob);
      api.database.artifacts.insert({
        id: "legacy-preview",
        job_id: legacyJob,
        type: "pdf",
        relative_path: "result.pdf",
        storage_generation: claim.lease_generation,
        size: 1,
        sha256: "a".repeat(64),
        created_at: time,
      });
      api.database.jobs.recordStageObservation({
        jobId: legacyJob,
        stage: "pdf",
        generation: claim.lease_generation,
        rendererMs: 1,
        workCacheUsed: true,
        draftWorkCacheVersion: DRAFT_WORK_CACHE_VERSION,
      });
      const f = await editorRecoveryFixture({
        autoCompile: true,
        previewRequest,
      });
      editor = f;
      const canvas = f.page.locator("#editor-canvas");
      await expect
        .poll(() => canvas.getAttribute("aria-label"))
        .toBe("PNG 全1ページ中1ページ目");
      expect(f.state.previewPosts).toBe(0);

      // Simulate reopening after an upgrade with a retained legacy warm result.
      api.database.raw
        .prepare(
          "UPDATE job_stage_observations SET container_sample_json=json_remove(container_sample_json, '$.draftWorkCacheVersion') WHERE job_id=? AND stage='pdf'",
        )
        .run(legacyJob);
      const legacyRequests: string[] = [];
      f.page.on("request", (request) => {
        if (request.url().includes("/jobs/" + legacyJob + "/"))
          legacyRequests.push(request.url());
      });
      await f.page.reload();
      await expect.poll(() => f.state.previewPosts, { timeout: 7000 }).toBe(1);
      expect(legacyRequests).toEqual([]);
      expect(await canvas.isVisible()).toBe(false);
      await expect
        .poll(async () => {
          const activity: unknown = await (await previewRequest()).json();
          return activity;
        })
        .toMatchObject({
          latest: { version: 1, status: "queued" },
          successful: null,
        });
    } finally {
      await editor?.page.close();
      api.database.close();
      await rm(api.root, { recursive: true, force: true });
    }
  });

  it("finishes a failed build while selected diagnostics wait for replacement", async () => {
    let status = "running",
      reads = 0;
    const f = await editorRecoveryFixture({
      previewRequest: () =>
        Response.json({
          latest: { jobId, version: 1, status },
          successful: null,
        }),
      jobStatus: () => {
        reads++;
        return { id: jobId, status, errorCode: null };
      },
    });
    const { page } = f;
    try {
      await page.route("**/jobs/" + jobId + "/artifacts/errors.json", (route) =>
        route.fulfill({
          json: {
            errors: [{ file: "main.tex", line: 1, message: "New diagnostic" }],
          },
        }),
      );
      await expect.poll(() => reads).toBeGreaterThan(0);
      const selected = await page
        .locator("#editor-diagnostics-status")
        .evaluate((node) => {
          document.getSelection()?.selectAllChildren(node);
          return document.getSelection()?.toString();
        });
      expect(selected).toBeTruthy();
      status = "failed";
      const errors = page.waitForResponse((r) =>
        r.url().endsWith("/artifacts/errors.json"),
      );
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await (await errors).finished();
      // The editor marks the source line even while the list is deferred.
      await page
        .locator(".cm-content .editor-error-line")
        .waitFor({ state: "attached" });
      expect(
        await page.locator("#editor-preview-status").getAttribute("data-state"),
      ).toBe("failed");
      expect(
        await page.locator("#editor-build").getAttribute("aria-disabled"),
      ).toBeNull();
      expect(await page.locator("#editor-cancel").isHidden()).toBe(true);
      expect(
        await page.evaluate(() => document.getSelection()?.toString()),
      ).toBe(selected);
      const list = page.locator("#editor-error-list");
      expect(await list.textContent()).toBe("");
      const terminalReads = reads;
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await expect.poll(() => list.textContent()).toContain("New diagnostic");
      expect(reads).toBe(terminalReads);
    } finally {
      await page.close();
    }
  });

  it("checks a preview at once when shown or canceled during a wait for resources", async () => {
    let status = "queued",
      reads = 0;
    const f = await editorRecoveryFixture({
      previewRequest: () =>
        Response.json({
          latest: { jobId, version: 1, status: "queued" },
          successful: null,
        }),
      jobStatus: () => {
        reads++;
        return {
          id: jobId,
          status,
          errorCode: status === "queued" ? "HOST_RESOURCE_WAIT" : null,
        };
      },
    });
    try {
      await f.page.route(`**/jobs/${jobId}/cancel`, (route) => {
        status = "canceled";
        return route.fulfill({ status: 202, json: { status } });
      });
      await expect.poll(() => reads).toBeGreaterThan(0);
      const timers = await holdLongTimers(f.page);
      await timers.setHidden(false);
      // Exclude request timeouts from the refresh intervals.
      const waits = async () =>
        (await timers.delays()).filter((ms) => ms < 30000);
      await expect.poll(waits).toHaveLength(1);
      const [delay = 0] = await waits();
      expect(delay).toBeGreaterThanOrEqual(3_000);
      expect(delay).toBeLessThanOrEqual(5_000);
      const before = reads;
      await f.page.locator("#editor-cancel").click();
      await expect
        .poll(() => f.page.locator("#editor-preview-status").textContent())
        .toBe("コンパイルを中断しました");
      expect(reads).toBe(before + 1);
      expect(await waits()).toHaveLength(1);
    } finally {
      await f.page.close();
    }
  });

  it("offers an unsaved edit after reload only for the same user and Project", async () => {
    const f = await editorRecoveryFixture({ pausedClock: true });
    const prompt = f.page.locator("#editor-recovery-dialog");
    try {
      await f.source.press("Home");
      await f.page.keyboard.insertText("Unsaved ");
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("unsaved");
      await f.reloadWithUnsavedEdit();
      await prompt.waitFor();
      expect(await f.source.count()).toBe(0);
      expect(f.state.writes).toEqual([]);

      await f.page.goto(`${origin}/app/projects/${otherProjectId}/edit/`);
      await f.source.waitFor();
      expect(await prompt.isHidden()).toBe(true);
      expect(await f.source.textContent()).toBe("Other Project");

      f.state.userId = "other-user";
      await f.page.goto(origin + editorPath);
      await f.source.waitFor();
      expect(await prompt.isHidden()).toBe(true);
      expect(await f.source.textContent()).toBe("Original");

      f.state.userId = "fixture-user";
      await f.page.reload();
      await f.restoreUnsavedEdit();
      expect(await f.source.textContent()).toBe("Unsaved Original");
      await f.page.clock.runFor(1500);
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("saved");
      expect(f.state.writes).toEqual([
        { path: "main.tex", version: 1, text: "Unsaved Original" },
      ]);
      await f.page.reload();
      await f.source.waitFor();
      expect(await prompt.isHidden()).toBe(true);
      expect(await f.source.textContent()).toBe("Unsaved Original");

      await f.source.press("Home");
      await f.page.keyboard.insertText("Discard me ");
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("unsaved");
      await f.reloadWithUnsavedEdit();
      await prompt.getByRole("button", { name: "未保存の編集を破棄" }).click();
      await expect.poll(() => f.source.textContent()).toBe("Unsaved Original");
      await f.page.reload();
      await f.source.waitFor();
      expect(await prompt.isHidden()).toBe(true);
      expect(f.state.writes).toHaveLength(1);
    } finally {
      await f.page.close();
    }
  });

  it("routes a recovered edit based on an older version through conflict review", async () => {
    const f = await editorRecoveryFixture({ pausedClock: true });
    try {
      await f.source.press("Home");
      await f.page.keyboard.insertText("Local ");
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("unsaved");
      f.state.version++;
      f.state.files.set("main.tex", "Server changed");
      await f.reloadWithUnsavedEdit();
      await f.restoreUnsavedEdit();
      expect(await f.source.textContent()).toBe("Local Original");
      await f.page.clock.runFor(1600);
      expect(f.state.writes).toEqual([]);

      await f.page.locator("#editor-review-conflict").click();
      await expect
        .poll(() => f.page.locator("#editor-conflict-server").textContent())
        .toBe("Server changed");
      await f.page.locator("#editor-conflict-apply").click();
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("saved");
      expect(f.state.writes).toEqual([
        { path: "main.tex", version: 2, text: "Local Original" },
      ]);
      await f.page.reload();
      await f.source.waitFor();
      expect(await f.page.locator("#editor-recovery-dialog").isHidden()).toBe(
        true,
      );
    } finally {
      await f.page.close();
    }
  });

  it.each(["deleted", "renamed"])(
    "exports pending edits and opens the latest draft when the file was remotely %s",
    async (change) => {
      const path = "parts/chapter.tex";
      const pending = "未保存 Original chapter";
      const f = await editorRecoveryFixture({
        pausedClock: true,
        extraFiles: { [path]: "Original chapter" },
      });
      const check = holdEditorRequest();
      f.state.holdDraftCheck = check.promise;
      const files = f.page.locator("#editor-files");
      const dialog = f.page.locator("#editor-conflict-dialog");
      const saveCopy = dialog.getByRole("button", {
        name: "原稿のコピーを保存",
      });
      const openLatest = dialog.getByRole("button", {
        name: "最新の下書きを開く",
      });
      const navigations: string[] = [];
      f.page.on("framenavigated", (frame) => {
        if (frame === f.page.mainFrame()) navigations.push(frame.url());
      });
      try {
        await files.selectOption(path);
        await expect
          .poll(() => f.source.textContent())
          .toBe("Original chapter");
        await f.source.press("Home");
        await f.page.keyboard.insertText("未保存 ");
        f.state.files.delete(path);
        if (change === "renamed")
          f.state.files.set("parts/renamed.tex", "Original chapter");
        f.state.version++;
        // The first clock advance also starts the background draft check.
        // Only the rejected autosave should open conflict review here.
        const [save] = await Promise.all([
          f.page.waitForResponse(
            (response) =>
              response.url() === origin + draftPath + "/file" &&
              response.request().method() === "PUT",
          ),
          f.page.clock.runFor(1500),
        ]);
        expect(save.status()).toBe(409);
        const review = f.page.locator("#editor-review-conflict");
        await review.waitFor();
        check.resolve();
        await review.click();
        await saveCopy.waitFor();
        expect(
          await dialog.locator("#editor-conflict-path").textContent(),
        ).toBe(path);
        expect(await dialog.locator("#editor-conflict-apply").isHidden()).toBe(
          true,
        );
        expect(await openLatest.isEnabled()).toBe(false);

        const [download] = await Promise.all([
          f.page.waitForEvent("download"),
          saveCopy.click(),
        ]);
        expect(download.suggestedFilename()).toBe("chapter.tex");
        expect(await readFile(await download.path(), "utf8")).toBe(pending);

        // The draft can change again while the conflict dialog is open.
        f.state.files.set("latest.tex", "Latest main");
        f.state.entrypoint = "latest.tex";
        f.state.version++;
        if (change === "renamed") {
          f.state.failRead = "latest.tex";
          await openLatest.click();
          await expect
            .poll(() => dialog.locator("#editor-conflict-status").textContent())
            .toBe("Draft file read failed");
          expect(
            await dialog
              .locator("#editor-conflict-status")
              .getAttribute("data-icon"),
          ).toBe("failure");
          expect(await f.source.textContent()).toBe(pending);
          expect(await files.inputValue()).toBe(path);
          expect(f.state.writes).toHaveLength(1);
          f.state.failRead = undefined;
        }
        await openLatest.click();
        await dialog.waitFor({ state: "hidden" });
        expect(await files.inputValue()).toBe("latest.tex");
        expect(await files.locator(`option[value="${path}"]`).count()).toBe(0);
        expect(await f.source.textContent()).toBe("Latest main");
        expect(await f.saveStatus.getAttribute("data-state")).toBe("saved");
        expect(f.state.writes).toEqual([{ path, version: 1, text: pending }]);
        expect(
          await f.page.evaluate(() =>
            Object.keys(sessionStorage).some((key) =>
              key.startsWith("latex-renderer:editor:unsaved:"),
            ),
          ),
        ).toBe(false);

        await f.source.press("End");
        await f.page.keyboard.insertText(" updated");
        await f.page.clock.runFor(1500);
        await expect
          .poll(() => f.saveStatus.getAttribute("data-state"))
          .toBe("saved");
        expect(f.state.writes.slice(1)).toEqual([
          { path: "latest.tex", version: 3, text: "Latest main updated" },
        ]);
        expect(f.state.files.has(path)).toBe(false);
        if (change === "renamed")
          expect(f.state.files.get("parts/renamed.tex")).toBe(
            "Original chapter",
          );
        expect(navigations).toEqual([]);
      } finally {
        check.resolve();
        await f.page.close();
      }
    },
  );

  it("keeps focus that moved before the close event of a dialog", async () => {
    const f = await editorRecoveryFixture();
    try {
      const summary = f.page.locator("#editor-more summary");
      const close = (move: boolean) =>
        f.page.evaluate(async (move) => {
          const dialog = document.querySelector<HTMLDialogElement>(
            "#editor-settings-dialog",
          );
          if (!dialog) throw new Error("Missing dialog");
          const closed = new Promise((resolve) =>
            dialog.addEventListener("close", resolve, { once: true }),
          );
          dialog.close();
          // The close event is still queued here.
          if (move) document.querySelector<HTMLElement>(".cm-content")?.focus();
          await closed;
          return document.activeElement?.className;
        }, move);
      await f.openOptions("settings");
      expect(await close(true)).toContain("cm-content");
      await f.openOptions("settings");
      await close(false);
      expect(
        await summary.evaluate((node) => node === document.activeElement),
      ).toBe(true);
    } finally {
      await f.page.close();
    }
  });
  it("keeps the buffer and selection when a return check finds a newer draft", async () => {
    const f = await editorRecoveryFixture();
    try {
      // Hold only autosave. A focus check may have to follow the startup read.
      const timers = await holdLongTimers(f.page, 1500);
      await f.source.press("End");
      await f.page.keyboard.insertText(" local");
      await f.page.keyboard.press("Shift+ArrowLeft");
      const before = await f.page.evaluate(() => getSelection()?.toString());
      expect(before).toBe("l");
      f.state.version++;
      f.state.files.set("main.tex", "Remote");
      const read = f.page.waitForRequest(
        (r) =>
          r.url().endsWith(draftPath) &&
          r.headers()["x-background-refresh"] === "1",
      );
      await f.page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await read;
      await f.page.locator("#editor-review-conflict").waitFor();
      expect(await timers.delays()).toContain(1500);
      expect(await f.source.textContent()).toBe("Original local");
      expect(await f.page.evaluate(() => getSelection()?.toString())).toBe(
        before,
      );
      // Name the focused element and the page state if this ever fails.
      expect(
        await f.page.evaluate(() => {
          const { activeElement: active } = document;
          return {
            page: document.hasFocus(),
            editor: active?.classList.contains("cm-content"),
            element: active?.outerHTML.slice(0, 200),
          };
        }),
      ).toMatchObject({ page: true, editor: true });
      expect(f.state.writes).toHaveLength(0);
    } finally {
      await f.page.close();
    }
  });
  it.each([true, false])(
    "preserves an unsaved edit across history verification (same user: %s)",
    async (same) => {
      const f = await editorRecoveryFixture({ pausedClock: true });
      const profile = holdResponse();
      let reads = 0;
      try {
        await f.source.press("End");
        await f.page.keyboard.insertText(" local");
        await f.page.route(
          "**/app/api/v1/me",
          async (route) => {
            reads++;
            await profile.wait;
            await route.fallback();
          },
          { times: 1 },
        );
        if (!same) f.state.userId = "another-user";
        await f.page.evaluate(() => {
          for (const type of ["pagehide", "pageshow"])
            window.dispatchEvent(
              new PageTransitionEvent(type, { persisted: true }),
            );
        });
        await f.page.clock.runFor(10);
        await expect.poll(() => reads).toBe(1);
        await f.page.clock.runFor(2000);
        expect(await f.source.isVisible()).toBe(false);
        expect(await f.source.textContent()).toBe("Original local");
        expect(f.state.writes).toEqual([]);
        profile.release();
        if (!same) {
          await f.page.waitForURL(
            (url) =>
              url.pathname === "/login/" &&
              url.searchParams.get("return_to") === editorPath,
          );
          expect(f.state.writes).toEqual([]);
          f.state.userId = "fixture-user";
          await f.page.goto(origin + editorPath);
          await f.restoreUnsavedEdit();
        }
        await f.source.waitFor();
        expect(await f.source.textContent()).toBe("Original local");
        await f.page.clock.runFor(1500);
        await expect
          .poll(() => f.state.files.get("main.tex"))
          .toBe("Original local");
        expect(f.state.writes).toHaveLength(1);
      } finally {
        profile.release();
        await f.page.close();
      }
    },
  );
  it("keeps edits on session expiry and resumes only for the same account", async () => {
    const f = await editorRecoveryFixture();
    try {
      await f.source.press("End");
      await f.page.keyboard.insertText(" local");

      await f.page.route(
        "**/draft/file",
        (r) => r.fulfill({ status: 401, json: {} }),
        { times: 1 },
      );
      await f.page.locator("#editor-build").click();
      const login = f.page.locator("#editor-login");
      await login.waitFor();
      expect(await login.getAttribute("target")).toBe("_blank");
      expect(await f.source.textContent()).toBe("Original local");
      const user = f.state.userId;
      f.state.userId = "another-user";
      await triggerRefreshAndWaitForBody(f.page, "/app/api/v1/me", "focus");
      expect(await f.page.locator("#editor-build").isDisabled()).toBe(true);
      f.state.userId = user;
      await f.page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await login.waitFor({ state: "hidden" });
      await expect
        .poll(() => f.state.files.get("main.tex"))
        .toBe("Original local");
      expect(f.state.writes).toHaveLength(1);
    } finally {
      await f.page.close();
    }
  });
  it("saves edits after the session was renewed in another tab", async () => {
    const f = await editorRecoveryFixture();
    try {
      await f.page.locator("#editor-login").evaluate((login) => {
        new MutationObserver(() => {
          login.dataset.toggled = "yes";
        }).observe(login, { attributes: true, attributeFilter: ["hidden"] });
      });
      await f.page.route("**/auth/session", (r) =>
        r.fulfill({ json: { csrfToken: "renewed" } }),
      );
      const tokens: (string | undefined)[] = [];
      f.page.on("request", (request) => {
        if (request.url().endsWith("/draft/file") && request.method() === "PUT")
          tokens.push(request.headers()["x-csrf-token"]);
      });
      await f.source.press("End");
      await f.page.keyboard.insertText(" local");
      await f.page.route(
        "**/draft/file",
        (r) =>
          r.fulfill({
            status: 403,
            json: {
              error: {
                code: "CSRF_TOKEN_REQUIRED",
                message: "CSRF token is invalid",
              },
            },
          }),
        { times: 1 },
      );
      await f.page.locator("#editor-build").click();
      await expect
        .poll(() => f.state.files.get("main.tex"))
        .toBe("Original local");
      expect(await f.page.locator("#editor-login").isHidden()).toBe(true);
      expect(
        await f.page.locator("#editor-login").getAttribute("data-toggled"),
      ).toBeNull();
      expect(tokens).toEqual(["fixture", "renewed"]);
      await expect.poll(() => f.state.previewPosts).toBe(1);
      expect(await f.page.locator("#editor-build").isEnabled()).toBe(true);
    } finally {
      await f.page.close();
    }
  });
  it("asks for sign-in without replaying the draft for a different account", async () => {
    const f = await editorRecoveryFixture();
    try {
      f.state.userId = "other";
      await f.page.route(
        "**/draft/file",
        (route) =>
          route.fulfill({
            status: 403,
            json: { error: { code: "CSRF_TOKEN_REQUIRED" } },
          }),
        { times: 1 },
      );
      await f.source.press("End");
      await f.page.keyboard.insertText(" private");
      await f.page.locator("#editor-build").click();
      await f.page.locator("#editor-login").waitFor();
      expect(f.state.writes).toHaveLength(0);
      expect(await f.source.textContent()).toBe("Original private");
      expect(await f.page.locator("#editor-build").isDisabled()).toBe(true);
    } finally {
      await f.page.close();
    }
  });
  it("opens a nested file at a linked line and preserves the editor on resize", async () => {
    const path = "parts/chapter.tex";
    const f = await editorRecoveryFixture({
      extraFiles: { [path]: "first\nsecond\nthird" },
    });
    try {
      await f.page.setViewportSize({ width: 1440, height: 850 });
      await f.page.goto(
        origin +
          editorPath +
          "?revision=revision_" +
          "a".repeat(32) +
          "&file=parts%2Fchapter.tex&line=2",
      );
      await f.page.locator("#editor-dismiss").click();
      await f.page.locator("#editor-tree [aria-current]").waitFor();
      expect(
        await f.page
          .locator("#editor-tree [aria-current]")
          .getAttribute("value"),
      ).toBe(path);
      expect(await f.page.locator(".cm-activeLine").textContent()).toBe(
        "second",
      );
      expect(f.page.url()).toBe(origin + editorPath);
      for (const width of [1100, 720, 390, 320, 1440]) {
        await f.page.setViewportSize({ width, height: 720 });
        expect(await f.page.locator("#editor-tree").isVisible()).toBe(
          width > 1100,
        );
        expect(await f.page.locator("#editor-files").isVisible()).toBe(
          width <= 1100,
        );
        expect(await f.page.locator("#editor-error-tab").isVisible()).toBe(
          width <= 720,
        );
        expect(await f.saveStatus.isVisible()).toBe(true);
        expect(
          await f.page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        expect(await f.page.locator("#editor-canvas").count()).toBe(1);
      }
      expect(await f.page.locator(".cm-activeLine").textContent()).toBe(
        "second",
      );
    } finally {
      await f.page.close();
    }
  });
  it("keeps edits made during an in-flight save on the newly saved version", async () => {
    const f = await editorRecoveryFixture({ pausedClock: true });
    const hold = holdEditorRequest();
    try {
      f.state.holdSave = hold.promise;
      await f.source.press("Home");
      await f.page.keyboard.insertText("First ");
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("unsaved");
      await f.page.clock.runFor(1500);
      await expect.poll(() => f.state.writes).toHaveLength(1);
      await f.page.keyboard.insertText("Second ");
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("unsaved");
      hold.resolve();
      await expect
        .poll(() => f.page.locator("#editor-retry-save").isEnabled())
        .toBe(true);

      await f.reloadWithUnsavedEdit();
      await f.restoreUnsavedEdit();
      expect(await f.source.textContent()).toBe("First Second Original");
      await f.page.clock.runFor(1500);
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("saved");
      expect(f.state.writes).toEqual([
        { path: "main.tex", version: 1, text: "First Original" },
        { path: "main.tex", version: 2, text: "First Second Original" },
      ]);
    } finally {
      hold.resolve();
      await f.page.close();
    }
  });

  it.each(["ja", "en"] as const)(
    "names the unreadable file and keeps the open buffer until retry in %s",
    async (locale) => {
      const path = "chapter.tex";
      const f = await editorRecoveryFixture({
        locale,
        extraFiles: { [path]: "Chapter" },
        viewport: { width: 390, height: 850 },
      });
      try {
        const files = f.page.locator("#editor-files");
        const notice = f.page.locator("#editor-message");
        const generic = appCatalog(locale).couldNotCompleteTheOperationPlease;
        await f.page.route(
          "**/draft/file?*",
          (route) =>
            route.fulfill({
              status: 503,
              json: { error: { code: "UNAVAILABLE", message: generic } },
            }),
          { times: 1 },
        );
        await files.selectOption(path);
        await expect
          .poll(() => notice.textContent())
          .toBe(
            locale === "ja"
              ? "「chapter.tex」を読み込めませんでした。もう一度開いてください。"
              : "Could not read “chapter.tex”. Try opening it again.",
          );
        expect(await notice.getAttribute("data-icon")).toBe("failure");
        expect(await files.inputValue()).toBe("main.tex");
        expect(await f.source.textContent()).toBe("Original");
        for (const width of [1280, 320, 390]) {
          await f.page.setViewportSize({ width, height: 850 });
          await checkTextReflow(notice);
          const band = defined(await notice.boundingBox());
          expect(band.x).toBeGreaterThanOrEqual(8);
          expect(width - band.x - band.width).toBeCloseTo(band.x, 0);
        }
        f.state.failRead = path;
        await files.selectOption(path);
        await expect
          .poll(() => notice.textContent())
          .toContain("Draft file read failed");
        expect(await notice.textContent()).toContain(path);
        expect(await f.source.textContent()).toBe("Original");
        f.state.failRead = undefined;
        await files.selectOption(path);
        await expect.poll(() => f.source.textContent()).toBe("Chapter");
        expect(await notice.textContent()).toBe("");
        expect(await notice.getAttribute("data-icon")).toBeNull();
        expect(f.state.writes).toEqual([]);
      } finally {
        await f.page.close();
      }
    },
  );

  it("discards the old buffer when a committed rename is followed by a failed read", async () => {
    const f = await editorRecoveryFixture();
    try {
      f.state.failRead = "renamed.tex";
      await f.fileAction("#editor-rename-file", "renamed.tex");
      await expect
        .poll(() => f.page.locator("#editor-message").textContent())
        .toContain("Draft file read failed");
      await f.page
        .locator('#editor-message.notice[data-icon="failure"]')
        .waitFor();
      expect(f.state.files).toEqual(new Map([["renamed.tex", "Original"]]));
      expect(f.state.version).toBe(2);
      expect(await f.source.count()).toBe(0);
      expect(f.state.writes).toEqual([]);

      f.state.failRead = undefined;
      await f.page.reload();
      await f.source.waitFor();
      expect(await f.page.locator("#editor-files").inputValue()).toBe(
        "renamed.tex",
      );
      expect(await f.source.textContent()).toBe("Original");
    } finally {
      await f.page.close();
    }
  });

  it("explains unsupported file names without closing the dialog", async () => {
    const f = await editorRecoveryFixture();
    const input = f.page.locator("#editor-input");
    const error = f.page.locator("#editor-question-error");
    try {
      await f.fileAction("#editor-new-file", "chapter1");
      await error.waitFor();
      expect(await error.textContent()).toContain(".tex");
      expect(await error.textContent()).not.toContain(".png");
      expect(await input.inputValue()).toBe("chapter1");
      await input.fill("chapter1.docx");
      expect(await error.isVisible()).toBe(false);
      await f.page.locator("#editor-accept").click();
      await error.waitFor();
      expect(f.state.writes).toEqual([]);
      await input.fill("chapter1.tex");
      await f.page.locator("#editor-accept").click();
      await expect
        .poll(() => f.page.locator("#editor-files").inputValue())
        .toBe("chapter1.tex");

      await f.fileAction("#editor-rename-file", "chapter2");
      await error.waitFor();
      expect(await error.textContent()).toContain(".png");
      await input.fill("chapter1.tex");
      await f.page.locator("#editor-dismiss").click();
      await input.waitFor({ state: "hidden" });

      await f.page.locator("#editor-upload").setInputFiles({
        name: "notes.docx",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("notes"),
      });
      await input.waitFor();
      expect(await error.isVisible()).toBe(false);
      await f.page.locator("#editor-accept").click();
      await error.waitFor();
      expect(await error.textContent()).toContain(".png");
      await f.page.locator("#editor-dismiss").click();
      await input.waitFor({ state: "hidden" });

      await f.page.locator("#editor-files").selectOption("main.tex");
      await f.source.filter({ hasText: "Original" }).waitFor();
      await f.fileAction("#editor-rename-file", "main.txt");
      await error.waitFor();
      expect(await error.textContent()).toBe(
        "ファイル名の末尾を .tex にしてください。",
      );
      expect([...f.state.files.keys()]).toEqual(["main.tex", "chapter1.tex"]);
    } finally {
      await f.page.close();
    }
  });

  it.each(["ja", "en"] as const)(
    "keeps each extension together in file name alerts in %s",
    async (locale) => {
      const f = await editorRecoveryFixture({
        locale,
        extraFiles: { "chapter.tex": "Chapter" },
        viewport: { width: 320, height: 850 },
      });
      const { page } = f;
      const input = page.locator("#editor-input");
      const error = page.locator("#editor-question-error");
      const editable = [
        ".tex",
        ".sty",
        ".cls",
        ".bib",
        ".bst",
        ".csv",
        ".dat",
        ".txt",
      ];
      const all = [...editable, ".png", ".jpg", ".jpeg", ".pdf"];
      const checkAlert = async (extensions: string[], originalName: string) => {
        await error.waitFor();
        const list = await page.evaluate(
          ({ locale, extensions }) =>
            new Intl.ListFormat(locale, { type: "disjunction" }).format(
              extensions,
            ),
          { locale, extensions },
        );
        expect(await error.textContent()).toBe(
          locale === "ja"
            ? `ファイル名の末尾を ${list.replace(/または(?=\.)/, "または ")} にしてください。`
            : `The file name must end in ${list}.`,
        );
        expect(await error.getAttribute("role")).toBe("alert");
        expect(await input.getAttribute("aria-describedby")).toBe(
          "editor-question-error",
        );
        expect(await input.getAttribute("aria-invalid")).toBe("true");
        expect(await error.getAttribute("data-icon")).toBe("failure");
        const items = error.locator(".nowrap");
        expect(await items.allTextContents()).toEqual(extensions);
        for (const width of [320, 390, 1280]) {
          await page.setViewportSize({ width, height: 850 });
          await checkTextReflow(error);
          if (locale === "ja") {
            await checkSingleLine(error, "ください。");
            if (extensions.length > 1) {
              const conjunction = error.locator(".extension-conjunction");
              expect(await conjunction.textContent()).toBe("または");
              await checkSingleLine(conjunction);
            }
          }
          const dialog = defined(
            await page.locator("#editor-question").boundingBox(),
          );
          expect(
            Math.abs(dialog.x + dialog.width / 2 - width / 2),
          ).toBeLessThan(2);
          expect(Math.abs(dialog.y + dialog.height / 2 - 425)).toBeLessThan(2);
          for (const item of await items.all()) await checkSingleLine(item);
        }
        await input.fill("corrected.tex");
        expect(await error.isHidden()).toBe(true);
        expect(await input.getAttribute("aria-invalid")).toBeNull();
        await input.fill(originalName);
        await page.locator("#editor-dismiss").click();
        await input.waitFor({ state: "hidden" });
      };
      try {
        await f.fileAction("#editor-new-file", "chapter");
        await checkAlert(editable, "");
        await page.locator("#editor-upload").setInputFiles({
          name: "notes.docx",
          mimeType: "application/octet-stream",
          buffer: Buffer.from("notes"),
        });
        await page.locator("#editor-accept").click();
        await checkAlert(all, "notes.docx");
        await f.fileAction("#editor-rename-file", "main.txt");
        await checkAlert([".tex"], "main.tex");
        await page.setViewportSize({ width: 320, height: 850 });
        await page.locator("#editor-files").selectOption("chapter.tex");
        await expect.poll(() => f.source.textContent()).toBe("Chapter");
        await f.fileAction("#editor-rename-file", "chapter.docx");
        await checkAlert(all, "chapter.tex");
        expect(f.state.mutations).toBe(0);
      } finally {
        await page.close();
      }
    },
  );

  it.each(["ja", "en"] as const)(
    "keeps a duplicate rename editable in %s",
    async (locale) => {
      const f = await editorRecoveryFixture({
        locale,
        extraFiles: { "chapter.tex": "Chapter" },
        viewport: { width: 1280, height: 850 },
      });
      const { page } = f;
      try {
        expect(await page.locator("#editor-files-pane h2").innerText()).toBe(
          locale === "en" ? "Files" : "ファイル",
        );
        await page.locator('#editor-tree button[value="chapter.tex"]').click();
        await expect.poll(() => f.source.textContent()).toBe("Chapter");
        const main = page.locator('#editor-tree button[value="main.tex"]');
        expect(
          await main.evaluate(
            (node) => getComputedStyle(node).textDecorationLine,
          ),
        ).toBe("none");
        expect(
          await main
            .locator("span")
            .evaluate((node) => getComputedStyle(node).textDecorationLine),
        ).toBe("underline");
        expect(
          await main
            .locator("small")
            .evaluate((node) => getComputedStyle(node).textDecorationLine),
        ).toBe("none");
        await f.fileAction("#editor-rename-file", "main.tex");
        const error = page.locator(
          '#editor-question[open] #editor-question-error.notice[data-icon="failure"]',
        );
        await error.waitFor();
        expect(await error.innerText()).toBe(
          locale === "en"
            ? english.existingFile
            : "同じ名前のファイルがすでにあります。",
        );
        const input = page.locator("#editor-input");
        expect(await input.inputValue()).toBe("main.tex");
        expect(await input.getAttribute("aria-invalid")).toBe("true");
        expect(
          await input.evaluate((node) => node === document.activeElement),
        ).toBe(true);
        expect(await page.locator("#editor-message").textContent()).toBe("");
        expect(f.state.mutations).toBe(0);
        await input.fill("renamed.tex");
        expect(await error.isHidden()).toBe(true);
        expect(await input.getAttribute("aria-invalid")).toBeNull();
        await input.press("Enter");
        await expect
          .poll(() => page.locator("#editor-files").inputValue())
          .toBe("renamed.tex");
        expect(f.state.files).toEqual(
          new Map([
            ["main.tex", "Original"],
            ["renamed.tex", "Chapter"],
          ]),
        );
        expect(f.state.mutations).toBe(1);
      } finally {
        await page.close();
      }
    },
  );

  it("removes an old file error but keeps an unrelated notice on the next file action", async () => {
    const f = await editorRecoveryFixture();
    const message = f.page.locator("#editor-message");
    const selected = () => f.page.locator("#editor-files").inputValue();
    try {
      await f.fileAction("#editor-new-file", "main.tex");
      const duplicate = f.page.locator(
        '#editor-question[open] #editor-question-error.notice[data-icon="failure"]',
      );
      await duplicate.waitFor();
      expect(await duplicate.textContent()).toBe(
        "同じ名前のファイルがすでにあります。",
      );
      expect(await message.textContent()).toBe("");
      const input = f.page.locator("#editor-input");
      expect(await input.inputValue()).toBe("main.tex");
      expect(f.state.mutations).toBe(0);
      f.state.failSaves = 1;
      await input.fill("chapter.tex");
      expect(await duplicate.isHidden()).toBe(true);
      await f.page.locator("#editor-accept").click();
      await expect
        .poll(() => message.textContent())
        .toContain("Temporary save failure");
      expect(await message.getAttribute("data-icon")).toBe("failure");
      await f.fileAction("#editor-new-file", "chapter.tex");
      await expect.poll(selected).toBe("chapter.tex");
      expect(await message.textContent()).toBe("");
      expect(await message.getAttribute("data-icon")).toBeNull();

      await f.page.route("**/app/api/v1/me/locale", (route) =>
        route.fulfill({
          status: 503,
          json: { error: { code: "FIXTURE", message: "Language not saved" } },
        }),
      );
      await f.openOptions("settings");
      await f.page.locator("#editor-language").selectOption("en");
      await expect
        .poll(() => message.textContent())
        .toContain("Language not saved");
      await f.page.locator("#editor-settings-dialog .foot button").click();
      await f.page
        .locator("#editor-settings-dialog")
        .waitFor({ state: "hidden" });
      await f.fileAction("#editor-new-file", "appendix.tex");
      await expect.poll(selected).toBe("appendix.tex");
      expect(await message.textContent()).toContain("Language not saved");
    } finally {
      await f.page.close();
    }
  });

  it("creates a file after the in-flight autosave commits its newer Draft version", async () => {
    const f = await editorRecoveryFixture();
    const hold = holdEditorRequest();
    try {
      f.state.holdSave = hold.promise;
      await f.source.focus();
      await f.page.keyboard.press("Home");
      await f.page.keyboard.insertText("Autosaved edit ");
      await expect.poll(() => f.state.writes.length, { timeout: 4000 }).toBe(1);
      await f.fileAction("#editor-new-file", "chapter.tex");
      expect(f.state.writes).toEqual([
        { version: 1, path: "main.tex", text: "Autosaved edit Original" },
      ]);
      hold.resolve();

      await expect
        .poll(() => f.page.locator("#editor-files").inputValue())
        .toBe("chapter.tex");
      expect(f.state.writes).toEqual([
        { version: 1, path: "main.tex", text: "Autosaved edit Original" },
        { version: 2, path: "chapter.tex", text: "" },
      ]);
      expect(f.state.files.get("main.tex")).toBe("Autosaved edit Original");
      expect(f.state.version).toBe(3);
    } finally {
      hold.resolve();
      await f.page.close();
    }
  });

  it.each(["ja", "en"] as const)(
    "shows one local date and zone while reconnecting in %s",
    async (locale) => {
      const { page } = await editorRecoveryFixture({ locale });
      try {
        await triggerRefreshAndWaitForBody(page, draftPath, "focus");
        await page.route("**" + draftPath, (route) =>
          route.fulfill({ status: 503 }),
        );
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        const panel = page.locator("#editor-connection-label");
        await panel
          .locator("time")
          .waitFor({ state: "attached", timeout: 8000 });
        expect(await panel.locator("time").textContent()).toMatch(
          locale === "ja"
            ? /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}(?: [①②])?$/
            : /^\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}\s[AP]M(?: [①②])?$/,
        );
        expect(await panel.locator(".tz").allTextContents()).toEqual([
          expect.stringMatching(locale === "ja" ? /^日時は.+/ : /^Times in .+/),
        ]);
        expect(await panel.innerText()).toContain(
          locale === "ja" ? "自動で再接続" : english.reconnect,
        );
        for (const width of [320, 390, 1280]) {
          await page.setViewportSize({ width, height: 800 });
          await checkSingleLine(panel.locator("time"));
          const bounds = await panel.evaluate((node) => {
            const layout = document.querySelector("#editor-layout");
            if (!layout) throw new Error("Missing editor");
            const rect = node.getBoundingClientRect();
            return {
              top: rect.top,
              bottom: rect.bottom,
              layout: layout.getBoundingClientRect().bottom,
              overflow: document.documentElement.scrollWidth > innerWidth,
            };
          });
          expect(bounds.top).toBeGreaterThanOrEqual(bounds.layout);
          expect(bounds.bottom).toBeLessThanOrEqual(800);
          expect(bounds.overflow).toBe(false);
        }
        await page.unroute("**" + draftPath);
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await page
          .locator('#editor-connection-label[data-state="recovered"]')
          .waitFor();
        expect(await panel.innerText()).toBe(
          locale === "ja" ? "再接続しました" : english.recovered,
        );
        expect(await panel.locator("time,.tz").count()).toBe(0);
      } finally {
        await page.close();
      }
    },
  );
  it("recovers on reconnect after exhausting five autosave retries", async () => {
    const f = await editorRecoveryFixture({ pausedClock: true });
    try {
      f.state.failSaves = 2;
      await f.source.focus();
      await f.page.keyboard.press("Home");
      await f.page.keyboard.insertText("First ");
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("unsaved");
      const failAfter = async (milliseconds: number, attempt: number) => {
        await f.page.clock.runFor(milliseconds);
        await expect
          .poll(() => f.page.locator("#editor-banner").textContent())
          .toContain(`Temporary save failure ${attempt}`);
        expect(f.state.writes).toHaveLength(attempt);
      };
      await failAfter(1500, 1);
      await failAfter(1000, 2);
      await f.page.clock.runFor(2000);
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("saved");
      expect(f.state.files.get("main.tex")).toBe("First Original");
      expect(f.state.writes.map(({ version }) => version)).toEqual([1, 1, 1]);

      f.state.failSaves = 20;
      await f.page.keyboard.insertText("Second ");
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("unsaved");
      for (const [index, delay] of [
        1500, 1000, 2000, 4000, 8000, 8000,
      ].entries())
        await failAfter(delay, 4 + index);
      await f.page.clock.runFor(16_000);
      expect(f.state.writes).toHaveLength(9);
      expect(f.state.files.get("main.tex")).toBe("First Original");
      expect(await f.source.textContent()).toBe("First Second Original");
      expect(await f.page.locator("#editor-banner").textContent()).toContain(
        "Temporary save failure 9",
      );
      expect(await f.page.locator("#editor-retry-save").isVisible()).toBe(true);

      const context = f.page.context();
      await context.setOffline(true);
      await expect
        .poll(() => f.page.evaluate(() => navigator.onLine))
        .toBe(false);
      f.state.failSaves = 0;
      await context.setOffline(false);
      await expect
        .poll(() => f.page.evaluate(() => navigator.onLine))
        .toBe(true);
      await f.page.clock.runFor(1500);
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("saved");
      expect(f.state.writes).toHaveLength(10);
      expect(f.state.writes.at(-1)).toEqual({
        version: 2,
        path: "main.tex",
        text: "First Second Original",
      });
      expect(f.state.files.get("main.tex")).toBe("First Second Original");
      expect(await f.page.locator("#editor-retry-save").isHidden()).toBe(true);
    } finally {
      await f.page.close();
    }
  });

  it("retries a failed autosave without compiling when auto compile is enabled", async () => {
    const f = await editorRecoveryFixture({
      autoCompile: true,
      pausedClock: true,
    });
    const hold = holdEditorRequest();
    try {
      f.state.failSaves = 1;
      await f.source.focus();
      await f.page.keyboard.press("Home");
      await f.page.keyboard.insertText("Retained edit ");
      await f.page.clock.runFor(1500);
      const retry = f.page.getByRole("button", { name: "保存を再試行" });
      await retry.waitFor();
      expect(f.state.writes).toHaveLength(1);
      expect(f.state.files.get("main.tex")).toBe("Original");

      f.state.holdSave = hold.promise;
      await retry.click();
      await expect.poll(() => f.state.writes).toHaveLength(2);
      expect(await retry.isDisabled()).toBe(true);
      hold.resolve();
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("saved");
      await f.page.clock.runFor(8000);
      expect(await retry.isHidden()).toBe(true);
      expect(f.state.writes).toEqual([
        { version: 1, path: "main.tex", text: "Retained edit Original" },
        { version: 1, path: "main.tex", text: "Retained edit Original" },
      ]);
      expect(f.state.files.get("main.tex")).toBe("Retained edit Original");
      expect(f.state.previewPosts).toBe(0);
    } finally {
      hold.resolve();
      await f.page.close();
    }
  });

  it("automatically submits both edits and displays the resulting PDF", async () => {
    const path = "parts/chapter.tex";
    const main =
      "\\documentclass{article}\n\\begin{document}\nFirst edit\n\\input{parts/chapter.tex}\n\\end{document}";
    const submissions: number[] = [];
    let pdf: Buffer | undefined;
    const f = await editorRecoveryFixture({
      autoCompile: true,
      pausedClock: true,
      format: "pdf",
      locale: "en",
      extraFiles: { [path]: "Old chapter" },
      previewRequest(version, files) {
        if (version === undefined)
          return Response.json({ latest: null, successful: null });
        submissions.push(version);
        // Snapshot the submitted files in the simulated renderer.
        const source = files.get("main.tex") ?? "";
        const input = /\\input\{([^}]+)\}/.exec(source)?.[1];
        pdf = fixturePdf(false, [
          source.split("\n")[2] ?? "",
          files.get(input ?? "") ?? "",
        ]);
        return Response.json({ jobId, version }, { status: 202 });
      },
      jobStatus: () => ({ status: "succeeded", pdfPageCount: 2 }),
      loadPdf: () => pdf,
    });
    try {
      await f.source.fill(main);
      await f.page.locator("#editor-files").selectOption(path);
      await f.page
        .locator('.cm-content[aria-label="parts/chapter.tex"]')
        .waitFor();
      await f.source.fill("Second edit");
      expect(submissions).toEqual([]);
      const url = `/app/api/v1/jobs/${jobId}/artifacts/result.pdf`;
      const response = f.page.waitForResponse(origin + url);
      await f.page.clock.runFor(1500);
      await f.page.clock.resume();
      const body = (await (await response).body()).toString("ascii");
      expect(f.state.writes).toEqual([
        { version: 1, path: "main.tex", text: main },
        { version: 2, path, text: "Second edit" },
      ]);
      expect(submissions).toEqual([3]);
      expect(body).toContain("(First edit) Tj");
      expect(body).toContain("(Second edit) Tj");
      const image = f.page.getByRole("img", {
        name: "PDF page 1 of 2",
        exact: true,
      });
      await image.waitFor({ timeout: 9000 });
      expect(await f.page.locator("#editor-pdf").getAttribute("href")).toBe(
        url,
      );
      // Both text lines have ink in their own bands on the rendered page.
      expect(
        await image.evaluate((canvas: HTMLCanvasElement) => {
          const context = canvas.getContext("2d");
          return [40, 64].map((y) =>
            context
              ?.getImageData(
                0,
                ((y - 14) * canvas.height) / 200,
                canvas.width,
                (16 * canvas.height) / 200,
              )
              .data.some((v, i) => i % 4 === 0 && v < 128),
          );
        }),
      ).toEqual([true, true]);
    } finally {
      await f.page.close();
    }
  });

  it.each(["ja", "en"] as const)(
    "keeps the PNG fallback notice readable in %s",
    async (locale) => {
      const f = await editorRecoveryFixture({
        locale,
        format: "pdf",
        viewport: { width: 390, height: 850 },
        loadPdf: () => Buffer.from("invalid PDF"),
      });
      try {
        await f.page.locator('button[data-panel="preview"]').click();
        const notice = f.page.locator("#editor-preview-notice");
        await notice.waitFor();
        expect(await notice.textContent()).toBe(
          locale === "ja"
            ? "PDFを表示できないため、PNGで表示しています。"
            : english.previewFallback,
        );
        for (const width of [390, 320, 1280]) {
          await f.page.setViewportSize({ width, height: 850 });
          await checkTextReflow(notice);
          await checkSingleLine(
            notice,
            locale === "ja" ? "います。" : "PNG instead.",
          );
        }
      } finally {
        await f.page.close();
      }
    },
  );

  it("releases obsolete workers and canvases and falls back to the requested PNG page", async () => {
    const f = await editorRecoveryFixture({
      locale: "en",
      loadPdf: (n) =>
        n === 3 ? Buffer.from("invalid PDF") : fixturePdf(false),
    });
    try {
      const { page } = f;
      await page.getByRole("img", { name: "PNG page 1 of 2" }).waitFor();
      const requests: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes("/previews/"))
          requests.push(new URL(request.url()).pathname);
      });
      const resources = await page.evaluateHandle(() => {
        const workers = new Set<Worker>();
        const canvases: HTMLCanvasElement[] = [];
        window.Worker = new Proxy(Worker, {
          construct(target, args: ConstructorParameters<typeof Worker>) {
            const worker = new target(...args);
            workers.add(worker);
            const terminate = worker.terminate.bind(worker);
            worker.terminate = () => {
              workers.delete(worker);
              terminate();
            };
            return worker;
          },
        });
        const context = document
          .querySelector<HTMLCanvasElement>("#editor-canvas")
          ?.getContext("2d");
        if (!context) throw new Error("Missing visible canvas");
        const draw = context.drawImage.bind(context);
        context.drawImage = new Proxy(draw, {
          apply(target, receiver, args: unknown[]) {
            if (args[0] instanceof HTMLCanvasElement) canvases.push(args[0]);
            Reflect.apply(target, receiver, args);
          },
        });
        return { workers, canvases };
      });
      const live = () => resources.evaluate(({ workers }) => workers.size);
      const select = async (mode: string) => {
        await f.openOptions("preview");
        await page.locator("#editor-preview-mode").selectOption(mode);
        await page.keyboard.press("Escape");
      };
      await select("pdf");
      await page.getByRole("img", { name: "PDF page 1 of 2" }).waitFor();
      await page.locator("#editor-next").click();
      await page.getByRole("img", { name: "PDF page 2 of 2" }).waitFor();
      await expect.poll(live).toBe(1);
      await select("png");
      await page.getByRole("img", { name: "PNG page 2 of 2" }).waitFor();
      await expect.poll(live).toBe(0);
      await select("pdf");
      await page.getByRole("img", { name: "PDF page 2 of 2" }).waitFor();
      requests.length = 0;
      await page.locator("#editor-preview-mode").dispatchEvent("change");
      await page.getByRole("img", { name: "PNG page 2 of 2" }).waitFor();
      expect(requests).toEqual([
        `/app/api/v1/jobs/${jobId}/previews/page-2.png`,
      ]);
      expect(await page.locator("#editor-preview-notice").textContent()).toBe(
        english.previewFallback,
      );
      expect(await page.locator("#editor-preview-mode").inputValue()).toBe(
        "png",
      );
      expect(
        await page.evaluate(() =>
          localStorage.getItem("latex-renderer-editor-preview-format"),
        ),
      ).toBe("pdf");
      await expect.poll(live).toBe(0);
      expect(
        await resources.evaluate(({ canvases }) =>
          canvases.map((c) => [c.width, c.height]),
        ),
      ).toEqual([
        [0, 0],
        [0, 0],
        [0, 0],
      ]);
      await select("pdf");
      await page.getByRole("img", { name: "PDF page 2 of 2" }).waitFor();
      await expect.poll(live).toBe(1);
      await page.evaluate(() =>
        window.dispatchEvent(new PageTransitionEvent("pagehide")),
      );
      await expect.poll(live).toBe(0);
      expect(
        await page
          .locator("#editor-canvas")
          .evaluate((c: HTMLCanvasElement) => [c.width, c.height, c.hidden]),
      ).toEqual([0, 0, true]);
    } finally {
      await f.page.close();
    }
  });

  it.each(["en", "ja"] as const)(
    "spaces the PDF controls at narrow and wide widths in %s",
    async (locale) => {
      const f = await editorRecoveryFixture({
        locale,
        viewport: { width: 320, height: 850 },
        loadPdf: () => fixturePdf(false),
      });
      const { page } = f;
      try {
        await page.locator('button[data-panel="preview"]').click();
        const bar = page.locator("#editor-preview .editor-pane-bar");
        const save = page.locator("#editor-pdf");
        const menu = bar.locator("#editor-view-menu");
        const panel = menu.locator(":scope > div");
        const summary = menu.locator("summary");
        await save.waitFor();
        for (const width of [320, 390, 1280]) {
          await page.setViewportSize({ width, height: 850 });
          expect(await menu.getAttribute("open")).toBeNull();
          expect(await panel.isHidden()).toBe(true);
          await checkTextReflow(bar);
          const bounds = defined(await bar.boundingBox());
          const prev = defined(
            await page.locator("#editor-prev").boundingBox(),
          );
          const fit = defined(await summary.boundingBox());
          const pdf = defined(await save.boundingBox());
          const inset = prev.x - bounds.x;
          expect(inset).toBeGreaterThanOrEqual(8);
          expect(
            bounds.x + bounds.width - pdf.x - pdf.width,
          ).toBeGreaterThanOrEqual(inset - 1);
          expect(pdf.x - fit.x - fit.width).toBeGreaterThanOrEqual(8);

          // A closed details element can still report rectangles for its contents.
          // Check the positioned panel and both controls while they are in use.
          await summary.click();
          await checkTextReflow(panel);
          await checkTextReflow(bar);
          for (const id of ["editor-zoom", "editor-preview-mode"]) {
            const control = panel.locator("#" + id);
            await checkTextReflow(control);
            await control.click({ trial: true });
          }
          expect(await save.boundingBox()).toEqual(pdf);
          await page.keyboard.press("Escape");
          await panel.waitFor({ state: "hidden" });
          expect(await menu.getAttribute("open")).toBeNull();
          await checkTextReflow(bar);
        }
      } finally {
        await page.close();
      }
    },
  );

  it.each(["new result", "format switch"] as const)(
    "clears the previous desktop preview on failure and retries the requested page: %s",
    async (action) => {
      const nextJob = `job_${"6".repeat(32)}`;
      const f = await editorRecoveryFixture({
        locale: "en",
        format: "pdf",
        viewport: { width: 1280, height: 850 },
        loadPdf: () => fixturePdf(false),
        previewRequest: (version) =>
          version === undefined
            ? Response.json({
                latest: null,
                successful: { jobId, version: 1, pageCount: 2 },
              })
            : Response.json({ jobId: nextJob, version }, { status: 202 }),
        jobStatus: () => ({ status: "succeeded", pdfPageCount: 2 }),
      });
      const { page } = f;
      try {
        await page.getByRole("img", { name: "PDF page 1 of 2" }).waitFor();
        await page.locator("#editor-next").click();
        await page.getByRole("img", { name: "PDF page 2 of 2" }).waitFor();
        const currentJob = action === "new result" ? nextJob : jobId;
        const root = `/app/api/v1/jobs/${currentJob}`;
        await page.route(
          "**" + root + "/previews/page-2.png",
          (route) => route.fulfill({ status: 500 }),
          { times: 1 },
        );
        if (action === "new result") {
          await page.route("**" + root + "/artifacts/result.pdf", (route) =>
            route.fulfill({ status: 404 }),
          );
          await f.source.fill("New draft");
          await page.locator("#editor-build").click();
        } else {
          await f.openOptions("preview");
          await page.locator("#editor-preview-mode").selectOption("png");
          await page.keyboard.press("Escape");
        }
        const retry = page.getByRole("button", { name: "Retry preview" });
        await retry.waitFor();
        expect(
          await page
            .locator(".editor-preview-scroll > :visible")
            .evaluateAll((nodes) => nodes.map((node) => node.id)),
        ).toEqual(["editor-pdf-error", "editor-retry-preview"]);
        expect(await page.locator("#editor-pdf-error").innerText()).toBe(
          english.pngUnavailable,
        );
        expect(
          await page
            .locator("#editor-canvas")
            .evaluate((c: HTMLCanvasElement) => [
              c.width,
              c.height,
              c.getAttribute("aria-label"),
            ]),
        ).toEqual([0, 0, null]);
        expect(
          await page.locator("#editor-pdf").getAttribute("href"),
        ).toBeNull();
        expect(await page.locator("#editor-page").textContent()).toBe("");
        expect(await page.locator("#editor-prev").isDisabled()).toBe(true);
        expect(await page.locator("#editor-next").isDisabled()).toBe(true);
        await retry.click();
        await page.getByRole("img", { name: "PNG page 2 of 2" }).waitFor();
        expect(
          await page
            .locator(".editor-preview-scroll")
            .evaluate((node) => node === document.activeElement),
        ).toBe(true);
        expect(await retry.isHidden()).toBe(true);
        expect(await page.locator("#editor-pdf-error").isHidden()).toBe(true);
        expect(await page.locator("#editor-pdf").getAttribute("href")).toBe(
          root + "/artifacts/result.pdf",
        );
        expect(await page.locator("#editor-preview-notice").isVisible()).toBe(
          action === "new result",
        );
        if (action === "new result") {
          // A failed page turn must remove the fallback notice along with the image.
          await page.route(
            "**" + root + "/previews/page-1.png",
            (route) => route.fulfill({ status: 500 }),
            { times: 1 },
          );
          await page.locator("#editor-prev").click();
          await retry.waitFor();
          expect(await page.locator("#editor-preview-notice").isHidden()).toBe(
            true,
          );
          expect(await page.locator("#editor-canvas").isHidden()).toBe(true);
          await retry.click();
        } else {
          await page.locator("#editor-prev").click();
        }
        await page.getByRole("img", { name: "PNG page 1 of 2" }).waitFor();
        expect(f.state.previewPosts).toBe(action === "new result" ? 1 : 0);
      } finally {
        await page.close();
      }
    },
  );

  it("keeps paging usable across held, failed and successful PDF switches", async () => {
    const hold = holdEditorRequest();
    const holdPng = holdEditorRequest();
    const f = await editorRecoveryFixture({
      async loadPdf(requestNumber) {
        if (requestNumber === 1) await hold.promise;
        if (requestNumber >= 3) return fixturePdf(false);
      },
    });
    try {
      const canvas = f.page.locator("#editor-canvas");
      await expect
        .poll(() => canvas.getAttribute("aria-label"))
        .toBe("PNG 全2ページ中1ページ目");
      await f.openOptions("preview");
      const mode = f.page.locator("#editor-preview-mode");
      await mode.selectOption("pdf");
      await expect
        .poll(() => f.state.pdfRequests, { timeout: 5000 })
        .toBeGreaterThan(0);
      const next = f.page.locator("#editor-next");
      expect(await next.isDisabled()).toBe(true);
      const png = f.page.waitForResponse((response) =>
        response.url().endsWith("/previews/page-1.png"),
      );
      await mode.selectOption("png");
      await f.page.keyboard.press("Escape");
      await png;
      await expect.poll(() => next.isEnabled()).toBe(true);
      await next.click();
      await expect
        .poll(() => canvas.getAttribute("aria-label"))
        .toBe("PNG 全2ページ中2ページ目");

      const previous = f.page.locator("#editor-prev");
      const error = f.page.locator("#editor-pdf-error");
      await f.page.route(
        "**/previews/page-2.png",
        (route) => route.fulfill({ status: 500 }),
        { times: 1 },
      );
      await f.openOptions("preview");
      await mode.selectOption("pdf");
      await f.page.keyboard.press("Escape");
      await error.waitFor({ state: "visible" });
      expect(await canvas.isHidden()).toBe(true);
      expect(await canvas.getAttribute("aria-label")).toBeNull();
      expect(await previous.isDisabled()).toBe(true);
      expect(await f.page.locator("#editor-retry-preview").isVisible()).toBe(
        true,
      );

      await f.openOptions("preview");
      f.state.holdPng = holdPng.promise;
      const isPageTwoPng = (url: string) =>
        url.endsWith("/previews/page-2.png");
      const pendingPng = f.page.waitForRequest((request) =>
        isPageTwoPng(request.url()),
      );
      await mode.selectOption("png");
      await pendingPng;
      await Promise.all([
        f.page.waitForEvent("requestfailed", (request) =>
          isPageTwoPng(request.url()),
        ),
        mode.selectOption("pdf"),
      ]);
      await f.page.keyboard.press("Escape");
      await expect
        .poll(() => canvas.getAttribute("aria-label"))
        .toBe("PDF 全2ページ中2ページ目");
      hold.resolve();
      await previous.click();
      await expect
        .poll(() => canvas.getAttribute("aria-label"))
        .toBe("PDF 全2ページ中1ページ目");
      expect(await error.isHidden()).toBe(true);
      expect(await next.isEnabled()).toBe(true);
    } finally {
      hold.resolve();
      holdPng.resolve();
      await f.page.close();
    }
  });

  it.each(["", "Second "])(
    "adopts its own save when the reply is lost (later edit: %j)",
    async (later) => {
      const f = await editorRecoveryFixture({ pausedClock: true });
      try {
        f.state.lostReplies = 1;
        await f.source.press("Home");
        await f.page.keyboard.insertText("First ");
        await f.page.clock.runFor(1500);
        await expect
          .poll(() => f.saveStatus.getAttribute("data-state"))
          .toBe("notSaved");
        expect(f.state.files.get("main.tex")).toBe("First Original");
        if (later) await f.page.keyboard.insertText(later);
        await f.page.clock.runFor(1500);
        await expect
          .poll(() => f.saveStatus.getAttribute("data-state"))
          .toBe("saved");
        const text = `First ${later}Original`;
        expect(await f.source.textContent()).toBe(text);
        expect(f.state.files.get("main.tex")).toBe(text);
        expect(f.state.writes).toEqual([
          { path: "main.tex", version: 1, text: "First Original" },
          { path: "main.tex", version: 1, text },
          ...(later ? [{ path: "main.tex", version: 2, text }] : []),
        ]);
        expect(await f.page.locator("#editor-banner").isHidden()).toBe(true);
      } finally {
        await f.page.close();
      }
    },
  );

  it("reviews a change from elsewhere after a lost save reply", async () => {
    const f = await editorRecoveryFixture({ pausedClock: true });
    try {
      f.state.lostReplies = 1;
      await f.source.press("Home");
      await f.page.keyboard.insertText("Local ");
      await f.page.clock.runFor(1500);
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("notSaved");
      f.state.files.set("main.tex", "Remote");
      f.state.version++;
      await f.page.clock.runFor(1500);
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("conflict");
      expect(await f.source.textContent()).toBe("Local Original");
      expect(f.state.files.get("main.tex")).toBe("Remote");

      // Applying the reviewed edits can lose its reply as well.
      await f.page.locator("#editor-review-conflict").click();
      const apply = f.page.locator("#editor-conflict-apply");
      f.state.lostReplies = 1;
      await apply.click();
      await expect
        .poll(() => f.page.locator("#editor-conflict-status").textContent())
        .toContain("サーバーに接続できませんでした");
      await apply.click();
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("saved");
      expect(f.state.version).toBe(4);
      expect(f.state.files.get("main.tex")).toBe("Local Original");
      expect(await f.source.textContent()).toBe("Local Original");
    } finally {
      await f.page.close();
    }
  });

  it.each(["add", "rename", "delete", "attach"] as const)(
    "finishes a file action whose reply is lost: %s",
    async (action) => {
      const f = await editorRecoveryFixture({
        extraFiles: { "extra.tex": "Extra" },
      });
      try {
        const files = f.page.locator("#editor-files");
        if (action === "delete") {
          await files.selectOption("extra.tex");
          await expect.poll(() => f.source.textContent()).toBe("Extra");
        }
        f.state.lostReplies = 1;
        if (action === "add")
          await f.fileAction("#editor-new-file", "chapter.tex");
        else if (action === "rename")
          await f.fileAction("#editor-rename-file", "renamed.tex");
        else if (action === "delete") {
          await f.openOptions("file");
          await f.page.locator("#editor-remove-file").click();
          await f.page.locator("#editor-accept").click();
        } else {
          await f.page.locator("#editor-upload").setInputFiles({
            name: "data.txt",
            mimeType: "text/plain",
            buffer: Buffer.from("Attached"),
          });
          await f.page.locator("#editor-accept").click();
        }
        const [path, text] = {
          add: ["chapter.tex", ""],
          rename: ["renamed.tex", "Original"],
          delete: ["main.tex", "Original"],
          attach: ["data.txt", "Attached"],
        }[action];
        await expect.poll(() => f.state.version).toBe(2);
        await expect.poll(() => files.inputValue()).toBe(path);
        await expect.poll(() => f.source.textContent()).toBe(text);
        expect(
          await files
            .locator("option")
            .evaluateAll((options) =>
              options.map((option) => (option as HTMLOptionElement).value),
            ),
        ).toEqual([...f.state.files.keys()]);
        expect(await f.page.locator("#editor-message").textContent()).toBe("");
        expect(await f.page.locator("#editor-banner").isHidden()).toBe(true);
        expect(f.state.version).toBe(2);
      } finally {
        await f.page.close();
      }
    },
  );

  it.each([
    "add",
    "overwrite",
    "delete upload",
    "rename",
    "rename source path",
    "rename main",
    "unreadable upload",
  ] as const)(
    "reviews a lost file reply when the resulting file cannot be confirmed: %s",
    async (action) => {
      const f = await editorRecoveryFixture({
        extraFiles: { "extra.tex": "Extra" },
      });
      try {
        const target =
          action === "add" || action.startsWith("rename")
            ? "new.tex"
            : "extra.tex";
        f.state.lostReplies = 1;
        f.state.afterLostReply = () => {
          if (action === "delete upload") f.state.files.delete(target);
          else if (action === "rename source path")
            f.state.sourcePaths.set(target, "other.tex");
          else if (action === "rename main") f.state.entrypoint = "extra.tex";
          else if (action === "unreadable upload") f.state.failRead = target;
          else f.state.files.set(target, "Remote");
          f.state.version++;
        };
        if (action === "add") await f.fileAction("#editor-new-file", target);
        else if (action.startsWith("rename"))
          await f.fileAction("#editor-rename-file", target);
        else {
          await f.page.locator("#editor-upload").setInputFiles({
            name: target,
            mimeType: "text/plain",
            buffer: Buffer.from("Attached"),
          });
          await f.page.locator("#editor-accept").click();
          await f.page.locator("#editor-accept").click();
        }
        await expect
          .poll(() => f.saveStatus.getAttribute("data-state"))
          .toBe("conflict");
        expect(
          await f.page.locator("#editor-review-conflict").isVisible(),
        ).toBe(true);
        expect(await f.source.textContent()).toBe("Original");
        expect(f.state.version).toBe(3);
        expect(f.state.mutations).toBe(1);
        if (action === "delete upload")
          expect(f.state.files.has(target)).toBe(false);
        if (["add", "overwrite", "rename"].includes(action))
          expect(f.state.files.get(target)).toBe("Remote");
      } finally {
        await f.page.close();
      }
    },
  );

  it("accepts an identical replacement even when storage reuses the source", async () => {
    const f = await editorRecoveryFixture({
      extraFiles: { "extra.tex": "Attached" },
    });
    try {
      f.state.lostReplies = 1;
      await f.page.locator("#editor-upload").setInputFiles({
        name: "extra.tex",
        mimeType: "text/plain",
        buffer: Buffer.from("Attached"),
      });
      await f.page.locator("#editor-accept").click();
      await f.page.locator("#editor-accept").click();
      await expect.poll(() => f.source.textContent()).toBe("Attached");
      expect(f.state.mutations).toBe(1);
      expect(await f.saveStatus.getAttribute("data-state")).toBe("saved");
    } finally {
      await f.page.close();
    }
  });

  it.each(["entrypoint", "engine"] as const)(
    "confirms a lost %s reply without another patch",
    async (setting) => {
      const f = await editorRecoveryFixture({
        extraFiles: { "extra.tex": "Extra" },
      });
      try {
        f.state.lostReplies = 1;
        if (setting === "entrypoint") {
          await f.page.locator("#editor-files").selectOption("extra.tex");
          await expect.poll(() => f.source.textContent()).toBe("Extra");
          await f.openOptions("file");
          await f.page.locator("#editor-entrypoint").click();
          await expect
            .poll(() => f.page.locator("#editor-entrypoint").isDisabled())
            .toBe(true);
          expect(f.state.entrypoint).toBe("extra.tex");
        } else {
          await f.openOptions("settings");
          await f.page.locator("#editor-engine").selectOption("xelatex");
          await f.page.locator("#editor-engine:enabled").waitFor();
          expect(await f.page.locator("#editor-engine").inputValue()).toBe(
            "xelatex",
          );
          expect(f.state.engine).toBe("xelatex");
        }
        expect(f.state.files.size).toBe(2);
        expect(f.state.version).toBe(2);
        expect(f.state.mutations).toBe(1);
        expect(await f.page.locator("#editor-banner").isHidden()).toBe(true);
      } finally {
        await f.page.close();
      }
    },
  );

  it("keeps later typing for review when the same source points to another file", async () => {
    const f = await editorRecoveryFixture({ pausedClock: true });
    try {
      await f.page.route(
        "**" + draftPath,
        (route) => route.abort("connectionreset"),
        { times: 1 },
      );
      f.state.lostReplies = 1;
      await f.fileAction("#editor-new-file", "chapter.tex");
      await expect
        .poll(() => f.page.locator("#editor-message").textContent())
        .toContain("サーバーに接続できませんでした");
      f.state.sourcePaths.set("main.tex", "other.tex");
      f.state.version++;
      await f.source.press("Home");
      await f.page.keyboard.insertText("Typed ");
      await f.page.clock.runFor(1500);
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("conflict");
      expect(await f.source.textContent()).toBe("Typed Original");
      expect(f.state.files.get("main.tex")).toBe("Original");
      expect(f.state.version).toBe(3);
      await f.page.locator("#editor-review-conflict").click();
      await expect
        .poll(() => f.page.locator("#editor-conflict-local").textContent())
        .toContain("Typed Original");
    } finally {
      await f.page.close();
    }
  });

  it("keeps typing after a file action whose result could not be read", async () => {
    const f = await editorRecoveryFixture({ pausedClock: true });
    try {
      await f.page.route(
        "**" + draftPath,
        (route) => route.abort("connectionreset"),
        { times: 1 },
      );
      f.state.lostReplies = 1;
      await f.fileAction("#editor-new-file", "chapter.tex");
      await expect
        .poll(() => f.page.locator("#editor-message").textContent())
        .toContain("サーバーに接続できませんでした");
      await f.source.press("Home");
      await f.page.keyboard.insertText("Typed ");
      await f.page.clock.runFor(1500);
      await expect
        .poll(() => f.saveStatus.getAttribute("data-state"))
        .toBe("saved");
      expect(f.state.files).toEqual(
        new Map([
          ["main.tex", "Typed Original"],
          ["chapter.tex", ""],
        ]),
      );
      expect(await f.source.textContent()).toBe("Typed Original");
      expect(await f.page.locator("#editor-files option").count()).toBe(2);
    } finally {
      await f.page.close();
    }
  });

  it("repeats an unanswered revision save as the same request", async () => {
    const f = await editorRecoveryFixture();
    try {
      const keys: (string | undefined)[] = [];
      await f.page.route("**/draft?includeFonts=true", (route) =>
        route.fulfill({ json: { fontIds: [] } }),
      );
      await f.page.route("**/app/api/v1/fonts?*", (route) =>
        route.fulfill({ json: { items: [], nextCursor: null } }),
      );
      await f.page.route("**/draft/revisions", (route) => {
        keys.push(route.request().headers()["idempotency-key"]);
        return keys.length === 1
          ? route.abort("connectionreset")
          : route.fulfill({
              json: { revisionId: "revision_" + "c".repeat(32) },
            });
      });
      const message = f.page.locator("#editor-message");
      for (const expected of [
        "サーバーに接続できませんでした",
        "保存しました",
      ]) {
        await f.openOptions("keep");
        await f.page.locator("#editor-revision-name").fill("Version");
        await f.page.locator("#editor-keep-form button.primary").click();
        await expect.poll(() => message.textContent()).toContain(expected);
      }
      expect(keys[0]).toBeTruthy();
      expect(keys).toEqual([keys[0], keys[0]]);
    } finally {
      await f.page.close();
    }
  });

  it.each([true, false])(
    "replaces a PDF that loads too slowly on a narrow screen (PNG available: %s)",
    async (available) => {
      const hold = holdEditorRequest();
      const f = await editorRecoveryFixture({
        autoCompile: true,
        format: "pdf",
        locale: "en",
        viewport: { width: 390, height: 800 },
        async loadPdf(requestNumber) {
          if (requestNumber > 1) return fixturePdf(false);
          await hold.promise;
          return undefined;
        },
      });
      try {
        if (!available)
          await f.page.route("**/previews/page-1.png", (route) =>
            route.fulfill({ status: 500 }),
          );
        await f.page.locator('button[data-panel="preview"]').click();
        await expect.poll(() => f.state.pdfRequests, { timeout: 5000 }).toBe(1);
        const canvas = f.page.locator("#editor-canvas");
        const error = f.page.locator("#editor-pdf-error");
        const retry = f.page.getByRole("button", { name: "Retry preview" });
        if (available) {
          await expect
            .poll(() => canvas.getAttribute("aria-label"), { timeout: 16_000 })
            .toBe("PNG page 1 of 2");
          expect(
            await f.page.locator("#editor-preview-notice").innerText(),
          ).toBe(english.previewFallback);
          expect(await error.isHidden()).toBe(true);
          expect(await retry.isHidden()).toBe(true);
          return;
        }
        await error.waitFor({ timeout: 16_000 });
        expect(await error.innerText()).toBe(english.pngUnavailable);
        expect(await canvas.isHidden()).toBe(true);
        expect(await f.page.locator("#editor-pdf").isHidden()).toBe(true);
        expect(
          await f.page.locator("#editor-pdf").getAttribute("href"),
        ).toBeNull();
        await retry.click();
        await expect
          .poll(() => canvas.getAttribute("aria-label"), { timeout: 5000 })
          .toBe("PDF page 1 of 2");
        expect(await error.isHidden()).toBe(true);
        expect(await retry.isHidden()).toBe(true);
      } finally {
        hold.resolve();
        await f.page.close();
      }
    },
  );

  it("shows a successful preview whose display was interrupted before a failed compilation", async () => {
    const holdPng = holdEditorRequest();
    const failedJob = `job_${"5".repeat(32)}`;
    const tickets: Array<{ jobId: string; version: number }> = [];
    const f = await editorRecoveryFixture({
      previewRequest(version) {
        if (version !== undefined) {
          const ticket = {
            jobId: tickets.length === 0 ? jobId : failedJob,
            version,
          };
          tickets.push(ticket);
          return Response.json(ticket, { status: 202 });
        }
        const [succeeded, failed] = tickets;
        return Response.json({
          latest: failed
            ? { ...failed, status: "failed" }
            : ((succeeded && { ...succeeded, status: "succeeded" }) ?? null),
          successful: succeeded
            ? { ...succeeded, status: "succeeded", pageCount: 1 }
            : null,
        });
      },
      jobStatus: (id) =>
        id === jobId
          ? { status: "succeeded", pdfPageCount: 1 }
          : { status: "failed" },
    });
    try {
      const canvas = f.page.locator("#editor-canvas");
      const build = f.page.locator("#editor-build");
      const isPng = (url: string) =>
        url.endsWith(`/jobs/${jobId}/previews/page-1.png`);
      f.state.holdPng = holdPng.promise;
      const interrupted = f.page.waitForRequest((request) =>
        isPng(request.url()),
      );
      await build.click();
      await interrupted;
      expect(await canvas.isVisible()).toBe(false);

      // Later image requests answer at once; the first one stays held.
      f.state.holdPng = undefined;
      await f.source.focus();
      await f.page.keyboard.press("Home");
      await f.page.keyboard.insertText("Broken ");
      const retried = f.page.waitForRequest((request) => isPng(request.url()));
      await build.click();
      await retried;
      await expect
        .poll(() => canvas.getAttribute("aria-label"))
        .toBe("PNG 全1ページ中1ページ目");
      expect(tickets).toEqual([
        { jobId, version: 1 },
        { jobId: failedJob, version: 2 },
      ]);
    } finally {
      holdPng.resolve();
      await f.page.close();
    }
  });

  it("bounds a deferred format change and keeps the retained preview pageable", async () => {
    const holdPdf = holdEditorRequest();
    const f = await editorRecoveryFixture({
      async loadPdf(requestNumber) {
        if (requestNumber === 1) {
          await holdPdf.promise;
          return;
        }
        return fixturePdf(false);
      },
    });
    try {
      const canvas = f.page.locator("#editor-canvas");
      await expect
        .poll(() => canvas.getAttribute("aria-label"))
        .toBe("PNG 全2ページ中1ページ目");
      await f.openOptions("preview");
      await f.page.setViewportSize({ width: 640, height: 800 });
      await f.page
        .locator("#editor-preview-mode")
        .selectOption("pdf", { force: true });
      await f.page.keyboard.press("Escape");
      expect(f.state.pdfRequests).toBe(0);
      const previewPanel = f.page.locator('button[data-panel="preview"]');
      const next = f.page.locator("#editor-next");
      await previewPanel.click();
      await expect.poll(() => f.state.pdfRequests, { timeout: 5000 }).toBe(1);
      expect(await next.isDisabled()).toBe(true);
      await expect.poll(() => next.isEnabled(), { timeout: 16_000 }).toBe(true);
      expect(await canvas.getAttribute("aria-label")).toBe(
        "PNG 全2ページ中1ページ目",
      );
      await next.click();
      await expect
        .poll(() => canvas.getAttribute("aria-label"))
        .toBe("PNG 全2ページ中2ページ目");
      await f.page.locator("#editor-prev").click();
      await expect
        .poll(() => canvas.getAttribute("aria-label"))
        .toBe("PNG 全2ページ中1ページ目");

      await f.page.locator('button[data-panel="source"]').click();
      await previewPanel.click();
      await expect
        .poll(() => canvas.getAttribute("aria-label"))
        .toBe("PDF 全2ページ中1ページ目");
      await next.click();
      await expect
        .poll(() => canvas.getAttribute("aria-label"))
        .toBe("PDF 全2ページ中2ページ目");
    } finally {
      holdPdf.resolve();
      await f.page.close();
    }
  });
});

function holdEditorRequest() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}

async function editorRecoveryFixture({
  autoCompile = false,
  extraFiles = {},
  jobStatus,
  loadPdf,
  locale = "ja",
  pausedClock = false,
  format = "png",
  previewRequest,
  viewport = { width: 1100, height: 800 },
}: {
  autoCompile?: boolean;
  extraFiles?: Record<string, string>;
  jobStatus?: (jobId: string) => unknown;
  loadPdf?: (
    requestNumber: number,
  ) => Buffer | undefined | Promise<Buffer | undefined>;
  locale?: DisplayLocale;
  pausedClock?: boolean;
  format?: "pdf" | "png";
  previewRequest?: (
    version: number | undefined,
    files: ReadonlyMap<string, string>,
  ) => Promise<Response> | Response;
  viewport?: { width: number; height: number };
} = {}) {
  if (!browser) throw new Error("Test browser did not start");
  const appPath = new URL("../../apps/admin-web/dist/app.js", import.meta.url)
    .href;
  const { createWebApp } = (await import(
    appPath
  )) as typeof import("../../apps/admin-web/src/app.js");
  const app = createWebApp({ archive: new Uint8Array() } as ClientDistribution);
  const page = await newTestPage(browser, {
    locale,
    viewport,
  });
  page.setDefaultTimeout(4000);
  const state = {
    userId: "fixture-user",
    version: 1,
    entrypoint: "main.tex",
    engine: "lualatex",
    sourcePaths: new Map<string, string>(),
    mutations: 0,
    afterLostReply: undefined as (() => void) | undefined,
    files: new Map([["main.tex", "Original"], ...Object.entries(extraFiles)]),
    writes: [] as Array<{ version: number; path: string; text: string }>,
    failRead: undefined as string | undefined,
    holdRead: undefined as Promise<void> | undefined,
    holdDraftCheck: undefined as Promise<void> | undefined,
    failSaves: 0,
    lostReplies: 0,
    holdSave: undefined as Promise<void> | undefined,
    holdPng: undefined as Promise<void> | undefined,
    pdfRequests: 0,
    previewPosts: 0,
  };
  const draft = () => ({
    version: state.version,
    entrypoint: state.entrypoint,
    engine: state.engine,
    files: Array.from(state.files, ([path, content]) => ({
      path,
      sourceId: `source:${content}`,
      sourcePath: state.sourcePaths.get(path) ?? path,
    })),
  });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
    "base64",
  );
  try {
    if (pausedClock) {
      // Pause on the blank page. Advancing after startup fires the editor's
      // initial auto-compile timer before the first edit can replace it.
      await page.clock.install({ time: new Date("2026-11-28T00:00:00Z") });
      await page.clock.pauseAt(new Date("2026-11-28T00:01:00Z"));
    }
    await page.addInitScript(
      (value) =>
        localStorage.setItem("latex-renderer-editor-preview-format", value),
      format,
    );
    await page.route(/^https?:\/\//, async (route) => {
      const request = route.request(),
        url = new URL(request.url()),
        path = url.pathname;
      if (url.origin !== origin) return route.abort();
      const json = (value: unknown) => route.fulfill({ json: value });
      const error = (
        status: number,
        message: string,
        code = "FIXTURE_FAILURE",
      ) =>
        route.fulfill({
          status,
          json: { error: { code, message } },
        });
      // The change is committed, but the connection may drop before the reply.
      const committed = () => {
        if (state.lostReplies-- <= 0) return json(draft());
        state.afterLostReply?.();
        return route.abort("connectionreset");
      };
      if (request.method() === "PATCH" || request.method() === "PUT")
        state.mutations++;
      const staleDraft = () =>
        error(409, "Stale Draft version", "DRAFT_VERSION_CONFLICT");
      if (path === "/auth/session") return json({ csrfToken: "fixture" });
      if (path === "/app/api/v1/me")
        return json({
          userId: state.userId,
          isAdmin: false,
          resolvedDisplayLocale: locale,
        });
      if (path === "/app/api/v1/environment")
        return json({ engines: ["lualatex", "xelatex"] });
      const otherDraft = `/app/api/v1/projects/${otherProjectId}/draft`;
      if (path === draftPath.slice(0, -6) || path === otherDraft.slice(0, -6))
        return json({ displayName: "Long document ".repeat(8), revisions: [] });
      if (path === otherDraft) return json(draft());
      if (path === otherDraft + "/file")
        return json({ text: "Other Project", version: state.version });
      if (path === otherDraft + "/preview")
        return json({ latest: null, successful: null });
      if (path === draftPath) {
        if (
          request.headers()["x-background-refresh"] === "1" &&
          state.holdDraftCheck
        )
          await state.holdDraftCheck;
        if (request.method() === "PATCH") {
          const edit = request.postDataJSON() as {
            version: number;
            entrypoint?: string;
            engine?: string;
            files: { path: string; remove?: boolean; sourcePath?: string }[];
          };
          if (edit.version !== state.version) return staleDraft();
          const removed = edit.files.find((file) => file.remove);
          const added = edit.files.find((file) => !file.remove);
          if (removed && added) {
            const content = state.files.get(removed.path);
            if (content === undefined || !added.sourcePath)
              return error(404, "Missing rename source");
            state.files.set(added.path, content);
            state.sourcePaths.set(added.path, added.sourcePath);
          }
          if (removed) state.files.delete(removed.path);
          if (edit.entrypoint) state.entrypoint = edit.entrypoint;
          if (edit.engine) state.engine = edit.engine;
          state.version++;
          return committed();
        }
        return json(draft());
      }
      if (path === draftPath + "/file/content") {
        if (Number(url.searchParams.get("version")) !== state.version)
          return staleDraft();
        // Playwright cannot read a Blob body in WebKit.
        state.files.set(url.searchParams.get("path") ?? "", "Attached");
        state.version++;
        return committed();
      }
      if (path === draftPath + "/file") {
        if (request.method() === "PUT") {
          const edit = request.postDataJSON() as (typeof state.writes)[number];
          state.writes.push(edit);
          if (edit.path === "main.tex" && state.holdSave) await state.holdSave;
          if (state.failSaves > 0) {
            state.failSaves--;
            return error(503, `Temporary save failure ${state.writes.length}`);
          }
          if (edit.version !== state.version) return staleDraft();
          state.files.set(edit.path, edit.text);
          state.version++;
          return committed();
        }
        const filePath = url.searchParams.get("path") ?? "";
        if (state.holdRead) await state.holdRead;
        if (Number(url.searchParams.get("version")) !== state.version)
          return staleDraft();
        if (filePath === state.failRead)
          return error(503, "Draft file read failed");
        return json({
          text: state.files.get(filePath),
          version: state.version,
        });
      }
      if (path === draftPath + "/preview") {
        const post = request.method() === "POST";
        if (post) state.previewPosts++;
        if (previewRequest) {
          const input = post
            ? (request.postDataJSON() as { version: number })
            : undefined;
          const response = await previewRequest(input?.version, state.files);
          return route.fulfill({
            status: response.status,
            contentType: "application/json",
            body: await response.text(),
          });
        }
        if (post) return error(503, "Preview unavailable");
        return json({
          latest: null,
          successful: loadPdf
            ? { jobId, version: 1, status: "succeeded", pageCount: 2 }
            : null,
        });
      }
      const polledJob = /^\/app\/api\/v1\/jobs\/(job_[a-f0-9]{32})$/.exec(
        path,
      )?.[1];
      if (polledJob && jobStatus) return json(jobStatus(polledJob));
      if (
        path === `/app/api/v1/jobs/${jobId}/artifacts/result.pdf` &&
        loadPdf
      ) {
        const body = await loadPdf(++state.pdfRequests);
        if (!body) return route.abort().catch(() => {});
        return route.fulfill({ body, contentType: "application/pdf" });
      }
      if (/\/previews\/page-[12]\.png$/.test(path)) {
        await state.holdPng;
        return route
          .fulfill({ body: png, contentType: "image/png" })
          .catch(() => {});
      }
      const response = await app.request(url, {
        headers: { "Accept-Language": locale },
      });
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    await page.goto(origin + editorPath);
    const source = page.locator(".cm-content");
    await source.waitFor();
    await page.locator("#editor-build:enabled").waitFor({ state: "attached" });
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
    if (!autoCompile) {
      await openOptions("settings");
      await page.locator("#editor-auto").uncheck();
      await page.keyboard.press("Escape");
      await page
        .locator("#editor-settings-dialog")
        .waitFor({ state: "hidden" });
    }
    return {
      page,
      source,
      state,
      openOptions,
      saveStatus: page.locator("#editor-save-status"),
      reloadWithUnsavedEdit() {
        page.once("dialog", (dialog) => void dialog.accept());
        return page.reload();
      },
      async restoreUnsavedEdit() {
        await page.getByRole("button", { name: "未保存の編集を復元" }).click();
        // Startup can rearm autosave after the restored text becomes visible.
        await page
          .locator("#editor-build:enabled")
          .waitFor({ state: "attached" });
      },
      async fileAction(selector: string, name: string) {
        await openOptions("file");
        await page.locator(selector).click();
        await page.locator("#editor-input").fill(name);
        await page.locator("#editor-accept").click();
      },
    };
  } catch (error) {
    await page.close();
    throw error;
  }
}
