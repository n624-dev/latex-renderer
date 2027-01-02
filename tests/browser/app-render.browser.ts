import { fontCheckFixture, fontPage, own } from "../fixtures/fonts.js";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { PreviewRecovery } from "../../packages/contracts/src/index.js";
import { storageDiagnosticsPreference } from "../../packages/contracts/src/storage-diagnostics.js";
import {
  displayLocales,
  type DisplayLocale,
} from "../../packages/shared/src/locale.js";
import {
  DEFAULT_RESOURCE_LIMITS,
  effectiveResourceLimits,
  type ResourceLimits,
} from "@latex-renderer/shared/resource-limits";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import { createServer, type Server } from "node:http";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import {
  checkJobListLayout,
  longDocument,
} from "../helpers/job-list-layout.js";
import {
  checkActionMenu,
  checkScreenSpacing,
  checkSingleLine,
  checkTextReflow,
  cssPixels,
} from "../helpers/browser-layout.js";
import type { Browser, Locator, Page } from "playwright";
import {
  sourceArchiveBenchmarkFiles,
  sourceArchiveBenchmarkSha256,
  sourceArchiveEntrypoint,
} from "../fixtures/source-archive.mjs";
import { previewResolutionLimits } from "../../packages/contracts/src/preview-resolution-limits.js";
import { previewPng } from "../fixtures/preview-png.js";
import {
  browserSettings,
  holdResponse,
  triggerRefreshAndWaitForBody,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";
import { routeWebFonts } from "../helpers/browser-web-fonts.js";
import {
  assertion,
  createAppApiFixture,
  mutation,
} from "../helpers/app-api.js";
import { readFixtureBody } from "../helpers/fixture-http.js";
import { holdLongTimers } from "../helpers/held-timers.js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import yazl from "yazl";
import {
  zipSingleTex,
  zipSourceFiles,
  zipStoredFiles,
} from "../../apps/admin-web/src/browser/render/zip-writer.js";
import {
  inspectSourceZip,
  inspectZipCandidates,
} from "../../apps/admin-web/src/browser/render/zip-inspection.js";
import { styles } from "../../apps/admin-web/src/assets/styles.js";

// The tests use the shipped UI in a real browser with a simulated renderer.
const expiresAt = "2099-01-01T00:00:00.000Z";
const previewSha = createHash("sha256").update(previewPng).digest("hex");
const web = createWebApp({ archive: new Uint8Array() } as ClientDistribution);
let browser: Browser | undefined;
const pages: Page[] = [];
const uploadServers: Server[] = [];
const jobFixtures: ReturnType<typeof createAppApiFixture>[] = [];
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.close()));
  for (const { database, root } of jobFixtures.splice(0)) {
    database.close();
    rmSync(root, { recursive: true });
  }
  await Promise.all(
    uploadServers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
});
afterAll(async () => {
  await browser?.close();
});

async function fixture(
  beforeSession?: (page: Page) => Promise<void>,
  locale: DisplayLocale = "ja",
  sourceLimits?: ResourceLimits,
) {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser, { timezoneId: "UTC" });
  pages.push(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let resumeSession = () => {};
  const sessionReady = beforeSession
    ? new Promise<void>((resolve) => {
        resumeSession = resolve;
      })
    : Promise.resolve();
  const state = {
    sources: [] as Array<{ size: number; sha256: string }>,
    uploads: [] as Buffer[],
    projects: [] as unknown[],
    requests: [] as Array<{
      body: Record<string, unknown>;
      key: string | undefined;
    }>,
    active: new Set<string>(),
    maxActive: 0,
    polls: 0,
    complete: true,
    staged: false,
    svgFailed: false,
    svgRetries: [] as string[],
    resourceWait: false,
    rejectCapacity: 0,
    capacityAlways: false,
    ticketError: "",
    sourceError: false,
    statusErrors: new Set<string>(),
    sourceGate: Promise.resolve(),
    lazyPages: 0,
    previewMetadata: {} as Record<string, unknown>,
    previewReady: undefined as number | undefined,
    previewRecovery: undefined as PreviewRecovery | undefined,
    previewPending: 0,
    previewCalls: [] as number[],
    previewDigestMismatch: false,
  };
  // WebKit cannot fulfill an intercepted 304. Let the API handle conditional
  // reads over the same loopback connection used for uploads.
  const conditionalReads: {
    handle?: (url: string, headers: Headers) => Promise<Response>;
  } = {};
  // WebKit's interception protocol does not expose Blob request bytes through
  // postDataBuffer(). Receive real network bytes instead, in both engines;
  // never replace a missing body with an empty successful synthetic upload.
  const server = createServer((request, response) => {
    void (async () => {
      try {
        if (
          request.method === "GET" &&
          request.url &&
          conditionalReads.handle &&
          /^\/app\/api\/v1\/(?:jobs|me)(?:[/?]|$)/.test(request.url)
        ) {
          const headers = new Headers();
          for (const [name, values] of Object.entries(request.headersDistinct))
            for (const value of values ?? []) headers.append(name, value);
          const result = await conditionalReads.handle(
            origin + request.url,
            headers,
          );
          response.writeHead(result.status, Object.fromEntries(result.headers));
          response.end(result.status === 304 ? undefined : await result.text());
          return;
        }
        if (
          request.method !== "PUT" ||
          !/^\/api\/v1\/sources\/source_[a-f0-9]{32}\/content$/.test(
            request.url ?? "",
          )
        ) {
          response.writeHead(404).end();
          return;
        }
        expect(request.headers.authorization).toBe(
          "Bearer test-upload-ticket-1234567890",
        );
        state.uploads.push(await readFixtureBody(request));
        response.writeHead(204).end();
      } catch {
        errors.push(`Fixture ${request.method} failed`);
        response.writeHead(500).end();
      }
    })();
  });
  uploadServers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing upload listener");
  const origin = `http://127.0.0.1:${address.port}`;
  await page.addInitScript(() => {
    // Delayed reads reproduce selection races without relying on file size.
    const reads = new Map<
      string,
      { resolve: (bytes: ArrayBuffer) => void; reject: () => void }
    >();
    Object.assign(window, { delayedReads: reads });
    const original = (file: File) => Blob.prototype.arrayBuffer.call(file);
    File.prototype.arrayBuffer = function () {
      if (!this.name.startsWith("slow")) return original(this);
      return new Promise<ArrayBuffer>((resolve, reject) => {
        reads.set(this.name, {
          resolve,
          reject: () => reject(new Error("stale read failure")),
        });
      });
    };
  });
  await page.route(/^https?:\/\//, async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, json: body });
    if (request.url().split("/").slice(0, 3).join("/") !== origin) {
      errors.push("unexpected external request");
      await route.abort();
      return;
    }
    if (
      request.isNavigationRequest() ||
      path === "/app/assets/app.js" ||
      path === "/app/assets/site.js"
    ) {
      const response = await web.request(request.url(), {
        headers: { "Accept-Language": locale },
      });
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
      return;
    }
    if (path === "/app/assets/styles.css") {
      await route.fulfill({ contentType: "text/css", body: styles });
      return;
    }
    if (path === "/auth/session") {
      await json({ csrfToken: "test-csrf" });
      return;
    }
    if (path === "/app/api/v1/me") {
      await sessionReady;
      await json({ isAdmin: false, userId: "user_one", sourceLimits });
      return;
    }
    if (request.method() === "POST")
      expect(request.headers()["x-csrf-token"]).toBe("test-csrf");
    if (path === "/app/api/v1/projects") {
      if (request.method() === "POST") {
        state.projects.push(request.postDataJSON());
        await json({ id: "project_new" });
      } else
        await json({
          items: [
            { id: "project_one", displayName: "One" },
            { id: "project_two", displayName: "Two" },
          ],
          hasMore: false,
          nextCursor: null,
        });
      return;
    }
    if (/^\/app\/api\/v1\/jobs\/job_[a-f0-9]{32}\/previews\//.test(path)) {
      await route.fulfill({ contentType: "image/png", body: previewPng });
      return;
    }
    if (path === "/app/api/v1/jobs") {
      await json({ items: [], hasMore: false, nextCursor: null });
      return;
    }
    if (/^\/app\/api\/v1\/jobs\/job_[a-f0-9]{32}$/.test(path)) {
      await json({
        entrypoint: "main.tex",
        status: state.svgFailed
          ? "failed"
          : state.complete
            ? "succeeded"
            : "running",
        canRetry: state.complete,
        retryOfJobId: null,
      });
      return;
    }
    if (path === "/app/api/v1/environment") {
      await json({ engines: ["lualatex", "xelatex"] });
      return;
    }
    if (path === "/app/api/v1/source-tickets") {
      state.sources.push(
        request.postDataJSON() as { size: number; sha256: string },
      );
      const id = `source_${state.sources.length.toString(16).padStart(32, "0")}`;
      await state.sourceGate;
      if (state.sourceError) {
        await json({ error: { code: "SOURCE_NOT_READY" } }, 409);
        return;
      }
      await json({
        sourceId: id,
        uploadRequired: true,
        expiresAt,
        uploadTicket: "test-upload-ticket-1234567890",
        uploadUrl: `${origin}/api/v1/sources/${id}/content`,
      });
      return;
    }
    if (/^\/app\/api\/v1\/sources\/source_[a-f0-9]{32}$/.test(path)) {
      await json({ availability: "ready", expiresAt, paths: ["main.tex"] });
      return;
    }
    if (/^\/api\/v1\/sources\/source_[a-f0-9]{32}\/content$/.test(path)) {
      expect(request.headers().authorization).toBe(
        "Bearer test-upload-ticket-1234567890",
      );
      await route.continue();
      return;
    }
    if (path === "/app/api/v1/render-tickets") {
      state.requests.push({
        body: request.postDataJSON() as Record<string, unknown>,
        key: request.headers()["idempotency-key"],
      });
      if (state.ticketError) {
        const quota = state.ticketError === "USER_STORAGE_QUOTA";
        if (quota)
          expect(request.headers().prefer).toBe(storageDiagnosticsPreference);
        await json(
          {
            error: {
              code: state.ticketError,
              ...(quota
                ? {
                    message: "User storage quota is exhausted",
                    details: {
                      storageUsage:
                        "Quota usage is 12 of 12 bytes. Source archives 8, Job input metadata 4.",
                      storageGuidance:
                        "Waiting alone will not free referenced Source archives.",
                    },
                  }
                : {}),
            },
          },
          quota ? 429 : 503,
        );
        return;
      }
      if (
        state.capacityAlways ||
        state.rejectCapacity-- > 0 ||
        state.active.size >= 5
      ) {
        await json({ error: { code: "ACCOUNT_QUEUE_LIMIT" } }, 429);
        return;
      }
      const id = `job_${state.requests.length.toString(16).padStart(32, "0")}`;
      state.active.add(id);
      state.maxActive = Math.max(state.maxActive, state.active.size);
      await json({
        jobId: id,
        jobTicket: "test-job-ticket-1234567890",
        expiresAt,
      });
      return;
    }
    if (/^\/app\/api\/v1\/jobs\/job_[a-f0-9]{32}\/access-ticket$/.test(path)) {
      await json({
        jobId: path.split("/").at(-2),
        jobTicket: "test-job-ticket-1234567890",
        expiresAt,
      });
      return;
    }
    if (
      /^\/api\/v1\/jobs\/job_[a-f0-9]{32}\/previews\/page-[1-9][0-9]*\.png$/.test(
        path,
      )
    ) {
      const selected = Number(/page-(\d+)\.png$/.exec(path)?.[1]);
      state.previewCalls.push(selected);
      expect(request.method()).toBe("GET");
      expect(request.headers().authorization).toBe(
        "Bearer test-job-ticket-1234567890",
      );
      if (state.previewPending-- > 0) {
        await route.fulfill({
          status: 503,
          json: { error: { code: "PREVIEW_PENDING" } },
          headers: { "Retry-After": "2" },
        });
      } else {
        state.previewReady = selected;
        if (selected === 1) state.previewRecovery = undefined;
        await route.fulfill({ contentType: "image/png", body: previewPng });
      }
      return;
    }
    if (/^\/app\/api\/v1\/jobs\/job_[a-f0-9]{32}\/retry-svg$/.test(path)) {
      expect(request.method()).toBe("POST");
      const key = request.headers()["idempotency-key"];
      expect(key).toMatch(/^[a-f0-9-]{36}$/);
      state.svgRetries.push(key ?? "");
      state.svgFailed = false;
      state.complete = true;
      await json(
        {
          jobId: path.split("/").at(-2),
          jobTicket: "test-job-ticket-1234567890",
          expiresAt,
        },
        202,
      );
      return;
    }
    if (/^\/api\/v1\/jobs\/job_[a-f0-9]{32}$/.test(path)) {
      state.polls++;
      const id = path.split("/").at(-1) ?? "";
      if (state.statusErrors.has(id)) {
        await route.fulfill({ status: 503 });
        return;
      }
      if (state.complete) state.active.delete(id);
      await json({
        id,
        status: state.svgFailed
          ? "failed"
          : state.resourceWait
            ? "queued"
            : state.complete
              ? "succeeded"
              : "running",
        errorCode: state.resourceWait ? "HOST_RESOURCE_WAIT" : null,
        errorMessage: state.resourceWait
          ? "Waiting for host resources (reason=memory_low; longWait=false). The Job starts automatically when resources are available. Cancel it if it is no longer needed."
          : null,
        retentionExpiresAt: state.staged ? expiresAt : null,
        artifacts: state.staged
          ? [
              {
                type: "pdf",
                relativePath: "result.pdf",
                size: 100,
                sha256: "a".repeat(64),
                createdAt: "2026-01-01T00:00:00.000Z",
                downloadUrl: `/api/v1/jobs/${id}/artifacts/result.pdf`,
              },
              ...(state.svgFailed
                ? [
                    {
                      type: "log",
                      relativePath: "svg/compile.log",
                      size: 10,
                      sha256: "b".repeat(64),
                      createdAt: "2026-01-01T00:00:00.000Z",
                      downloadUrl: `/api/v1/jobs/${id}/artifacts/svg/compile.log`,
                    },
                  ]
                : []),
            ]
          : [],
        ...(state.lazyPages > 0 ? { previewPageCount: state.lazyPages } : {}),
        ...state.previewMetadata,
        ...(state.previewRecovery && {
          previewRecovery: {
            ...state.previewRecovery,
            retryUrl: state.previewRecovery.retryable
              ? `/api/v1/jobs/${id}/previews/page-1.png`
              : null,
          },
        }),
        previews:
          state.lazyPages > 0
            ? [
                ...(state.previewRecovery ? [] : [1]),
                ...(state.previewReady && state.previewReady !== 1
                  ? [state.previewReady]
                  : []),
              ].map((number) => ({
                type: "preview",
                relativePath: `previews/page-${number}.png`,
                size: previewPng.length,
                sha256:
                  state.previewDigestMismatch && number === 3
                    ? "0".repeat(64)
                    : previewSha,
                createdAt: "2026-01-01T00:00:00.000Z",
                downloadUrl: `/api/v1/jobs/${id}/previews/page-${number}.png`,
              }))
            : [],
        ...(state.staged
          ? {
              stages: {
                pdf: {
                  status: "succeeded",
                  sha256: "a".repeat(64),
                  completedAt: "2026-01-01T00:00:00.000Z",
                  errorCode: null,
                  errorMessage: null,
                },
                svg: {
                  status: state.svgFailed
                    ? "failed"
                    : state.complete
                      ? "succeeded"
                      : "running",
                  attempt: state.svgRetries.length + 1,
                  completedAt: state.complete
                    ? "2026-01-01T00:00:00.000Z"
                    : null,
                  errorCode: state.svgFailed ? "SVG_GENERATION_FAILED" : null,
                  errorMessage: null,
                },
              },
            }
          : {}),
      });
      return;
    }
    errors.push(`unexpected route ${path}`);
    await route.fulfill({ status: 404 });
  });
  await routeWebFonts(page, origin);
  await page.goto(`${origin}/app/`);
  try {
    await beforeSession?.(page);
  } finally {
    resumeSession();
  }
  await page
    .waitForFunction(
      () =>
        document.querySelector<HTMLSelectElement>("#app-project-select")
          ?.options.length === 3,
      undefined,
      { timeout: 5_000 },
    )
    .catch(() => {
      throw new Error(`App failed to initialize: ${JSON.stringify(errors)}`);
    });
  return { page, state, errors, conditionalReads };
}

const tex = (name: string, text = name) => ({
  name,
  mimeType: "text/plain",
  buffer: Buffer.from(text),
});
const start = (page: Page) => page.locator("#app-render-start");
async function ready(page: Page) {
  await expect
    .poll(() => start(page).isEnabled(), { timeout: 5_000 })
    .toBe(true)
    .catch(async (error: unknown) => {
      throw new Error(
        `Render button did not become ready: ${await page.locator("#app-error").textContent()}`,
        { cause: error },
      );
    });
}
async function finish(page: Page) {
  await ready(page);
  expect(await page.locator("#app-error").textContent()).toBe("");
}
async function fastTimers(page: Page) {
  await page.evaluate(() => {
    const original = window.setTimeout.bind(window);
    window.setTimeout = ((
      handler: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) =>
      original(
        handler,
        // Accelerate polling without cutting transfer and request deadlines.
        delay === 15_000 || delay === 30_000 ? delay : Math.min(delay ?? 0, 10),
        ...args,
      )) as typeof window.setTimeout;
  });
}
async function releaseRead(page: Page, name: string, fail = false) {
  await page.evaluate(
    ({ name, fail }) => {
      const read = (
        window as unknown as {
          delayedReads: Map<
            string,
            { resolve: (bytes: ArrayBuffer) => void; reject: () => void }
          >;
        }
      ).delayedReads.get(name);
      if (!read) throw new Error("missing delayed read");
      if (fail) read.reject();
      else read.resolve(new TextEncoder().encode("STALE").buffer);
    },
    { name, fail },
  );
}

it.each([true, false])(
  "explains TeX errors with original text and warnings (revision %s)",
  async (revision) => {
    const { page, errors } = await fixture(undefined, "en");
    const id = "job_" + "a".repeat(32),
      projectId = "project_" + "b".repeat(32),
      revisionId = "revision_" + "c".repeat(32);
    let pastDeadline = false;
    const url = "/app/api/v1/jobs/" + id;
    const artifacts = await Promise.all(
      (
        [
          [
            "log",
            "compile.log",
            "! Undefined control sequence.\nl.42 A \\typo\n            {foo}",
          ],
          ["log", "svg/compile.log", "SVG log"],
          [
            "errors",
            "errors.json",
            JSON.stringify({
              errors: [
                {
                  file: "a & b.tex",
                  line: 42,
                  logLine: 1,
                  message: "Undefined control sequence.",
                },
              ],
              warnings: [
                { line: 7, file: "", message: "Unknown reference" },
                { message: "Rerun", texPass: { number: 1, isFinal: false } },
              ],
            }),
          ],
        ] as const
      ).map(async ([type, relativePath, body]) => {
        await page.route("**" + url + "/artifacts/" + relativePath, (route) =>
          route.fulfill({ body }),
        );
        return {
          type,
          relativePath,
          size: Buffer.byteLength(body),
          sha256: createHash("sha256").update(body).digest("hex"),
          createdAt: "2026-01-01T00:00:00.000Z",
          downloadUrl: "/api/v1/jobs/" + id + "/artifacts/" + relativePath,
        };
      }),
    );
    await page.route("**/api/v1/jobs/" + id, (route) =>
      route.fulfill({
        headers: {
          date: pastDeadline
            ? "Tue, 03 Jan 2034 00:00:00 GMT"
            : "Sun, 01 Jan 2034 00:00:00 GMT",
        },
        json: route.request().url().includes("/app/api/")
          ? {
              id,
              entrypoint: "main.tex",
              logExpiresAt: "2034-01-02T00:00:00Z",
              status: "failed",
              sourceId: "source_" + "e".repeat(32),
              ...(revision ? { projectId, revisionId } : {}),
            }
          : {
              id,
              status: "failed",
              artifacts,
              previews: [],
              retentionExpiresAt: null,
              errorCode: null,
              errorMessage: null,
            },
      }),
    );
    await page.goto(new URL("/app/jobs/" + id + "/", page.url()).href);
    const issue = page.locator(".issue.lead");
    await issue.waitFor();
    expect(await page.locator(".primary-actions .primary").count()).toBe(1);
    expect(await issue.locator("mark").textContent()).toBe("\\typo");
    expect(await issue.locator(".orig code").textContent()).toBe(
      "Undefined control sequence.",
    );
    expect(await page.locator(".log .hit").count()).toBe(3);
    await page.locator(".logs summary").first().click();
    expect(await page.locator(".warnrow:visible").innerText()).toContain(
      "Line 7",
    );
    const earlier = page.getByText("Earlier TeX warnings 1");
    expect(await earlier.isVisible()).toBe(true);
    await earlier.click();
    expect(await page.getByText("Rerun", { exact: true }).isVisible()).toBe(
      true,
    );
    if (revision) {
      const href =
        "/app/projects/" +
        projectId +
        "/edit/?revision=" +
        revisionId +
        "&file=a+%26+b.tex&line=42";
      expect(await issue.locator("a").getAttribute("href")).toBe(href);
      expect(await page.locator("[data-edit]").getAttribute("href")).toBe(href);
      expect(
        await page
          .getByRole("link", { name: "Choose corrected files" })
          .getAttribute("href"),
      ).toBe("/app/");
    } else {
      expect(await issue.locator("a").count()).toBe(0);
      await page
        .getByRole("link", { name: "Choose corrected files" })
        .waitFor();
      await page.getByRole("link", { name: "Download Source ZIP" }).waitFor();
      expect(await page.locator('a[href$="/archive"]').count()).toBe(1);
    }
    pastDeadline = true;
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await page
      .locator(".log-expiry")
      .filter({ hasText: /expired/ })
      .waitFor();
    expect(await page.locator("[data-save-log]").count()).toBe(2);
    expect(await page.locator("[data-save-log]:enabled").count()).toBe(0);
    expect(await page.locator(".log .hit").count()).toBe(3);
    // Both lists stay open: the current warning and the one of an earlier pass.
    expect(await page.locator(".warnrow:visible").allInnerTexts()).toEqual([
      expect.stringContaining("Unknown reference"),
      expect.stringContaining("Rerun"),
    ]);
    expect(errors).toEqual([]);
  },
);

it("checks the engine and pins selected fonts on the project conversion and Job detail", async () => {
  const { page, state, errors } = await fixture(undefined, "en");
  const font = {
    id: "font_" + "a".repeat(32),
    family: "Demo",
    filename: "Demo.ttf",
    scope: "private",
    version: "v1",
    licenseName: "Example",
    size: 1000,
    state: "ready",
    engines: ["lualatex"],
    faces: [{ family: "Demo", style: "Italic" }],
  };
  await page.route("**/app/api/v1/fonts?*", (route) =>
    route.fulfill({ json: { items: [font], nextCursor: null } }),
  );
  await page.locator("#app-files").setInputFiles(tex("local.tex"));
  await ready(page);
  await page.locator("#app-render-options > summary").click();
  await page.locator("#app-render-fonts summary").click();
  expect(
    await page.locator('#app-render-fonts a[href="/app/fonts/"]').count(),
  ).toBe(1);
  const choice = page.locator("#app-render-fonts input");
  await page.locator("#app-render-engine").selectOption("xelatex");
  await choice.waitFor();
  expect(await choice.isDisabled()).toBe(true);
  await page.locator("#app-render-engine").selectOption("lualatex");
  await choice.check();
  expect(
    await page
      .locator("#app-render-fonts .font-options > label > span")
      .last()
      .evaluate((el) => getComputedStyle(el).gridColumnStart),
  ).toBe("2");
  const status = page.locator("#app-render-fonts [role=status]");
  await page.locator("#app-render-engine").selectOption("xelatex");
  expect(await status.innerText()).toBe(
    "Demo Italic works only with LuaLaTeX.",
  );
  await page.locator("#app-render-engine").selectOption("lualatex");
  expect(await status.textContent()).toBe("");
  // After a lost response, even a now-incompatible form selection must
  // leave the original request and its font versions intact.
  await page.route("**/app/api/v1/render-tickets", (route) => route.abort(), {
    times: 1,
  });
  await start(page).click();
  await ready(page);
  const id = "job_" + "1".padStart(32, "0");
  await page.route("**/app/api/v1/jobs/" + id, (route) =>
    route.fulfill({
      json: {
        id,
        status: "succeeded",
        entrypoint: "local.tex",
        fontIds: [font.id],
        fontEvidence: {
          pinned: {
            status: "recorded",
            items: [
              { id: font.id, name: font.filename, version: font.version },
            ],
          },
        },
      },
    }),
  );
  let lookups = 0;
  await page.route("**/app/api/v1/fonts/" + font.id, (route) => {
    lookups++;
    return route.fulfill({ json: font });
  });
  await page.locator("#app-render-engine").selectOption("xelatex");
  await start(page).click();
  await expect.poll(() => state.requests[0]?.body.fontIds).toEqual([font.id]);
  expect(state.requests[0]?.body.engine).toBeUndefined();
  expect(state.projects).toHaveLength(1);
  await finish(page);
  await page
    .locator("#app-render-results .pinned-fonts")
    .getByText(font.filename)
    .waitFor();
  expect(lookups).toBe(0);
  await page.goto(new URL("/app/jobs/" + id + "/", page.url()).href);
  const pins = page.locator("#app-job-detail .pinned-fonts");
  await pins.getByText("Demo Italic", { exact: true }).waitFor();
  await pins.getByText(font.filename, { exact: true }).waitFor();
  expect(await pins.innerText()).toContain("Version v1");
  expect(await pins.innerText()).not.toContain(font.id);
  expect(await pins.innerText()).toContain("fonts used in the PDF");
  expect(lookups).toBe(1);
  expect(errors).toEqual([]);
});

it("keeps the old pin after a 404 and adds faces only for the same visible registration", async () => {
  const { page, errors } = await fixture(undefined, "en");
  const id = "job_" + "b".repeat(32);
  const items = ["Old", "Other", "Changed", "Disabled", "Visible"].map(
    (name, index) => ({
      id: "font_" + String(index + 1).repeat(32),
      name: name + ".ttf",
      version: "v1",
    }),
  );
  const fontIds = items.map((font) => font.id);
  await page.route("**/app/api/v1/jobs/" + id, (route) =>
    route.fulfill({
      json: {
        id,
        entrypoint: "main.tex",
        status: "expired",
        canRetry: true,
        expiredAt: "2026-04-01T00:00:00Z",
        fontIds,
        fontEvidence: { pinned: { status: "recorded", items } },
      },
    }),
  );
  const reads: string[] = [];
  await page.route("**/app/api/v1/fonts/*", (route) => {
    const requested = route.request().url().split("/").at(-1) ?? "";
    reads.push(requested);
    const font = items.find((item) => item.id === requested);
    if (!font || font.name === "Old.ttf") return route.fulfill({ status: 404 });
    return route.fulfill({
      json: {
        ...own,
        id: font.name === "Other.ttf" ? own.id : font.id,
        filename: font.name,
        version: font.name === "Changed.ttf" ? "v2" : font.version,
        ...(font.name === "Disabled.ttf" && {
          scope: "shared",
          state: "disabled",
        }),
        faces: [
          {
            family: font.name === "Visible.ttf" ? "Allowed" : "Hidden",
            style: "Bold",
          },
        ],
      },
    });
  });
  await page.goto(new URL("/app/jobs/" + id + "/", page.url()).href);
  const pins = page.locator("#app-job-detail .pinned-fonts");
  await pins.getByText("Allowed Bold").waitFor();
  const old = pins.locator("div").filter({ hasText: "Old.ttf" });
  expect(await old.innerText()).toContain("Version v1");
  expect(await old.innerText()).not.toContain(fontIds[0]);
  expect(await pins.innerText()).not.toMatch(/Hidden|v2/);
  expect(reads).toEqual(fontIds);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(new URL("?locale=de", page.url()).href);
  const de = appCatalog("de");
  await pins.getByText("Allowed Bold").waitFor();
  for (const label of [
    de.pinnedFonts,
    de.rerunFontPins,
    de.fontVersion + " v1",
    "Old.ttf",
  ])
    expect(await pins.innerText()).toContain(label);
  await checkTextReflow(pins);
  expect(errors).toEqual([]);
});

it("distinguishes empty, unknown, legacy and mismatched pins before retry", async () => {
  const { page, errors } = await fixture(undefined, "en");
  const id = "job_" + "b".repeat(32),
    font = "font_" + "a".repeat(32);
  const url = new URL("/app/jobs/" + id + "/", page.url()).href;
  for (const [fields, expected] of [
    [
      {
        fontIds: [],
        fontEvidence: { pinned: { status: "recorded", items: [] } },
      },
      "",
    ],
    [
      {
        fontIds: [],
        fontEvidence: { pinned: { status: "not_recorded", items: [] } },
      },
      "Not recorded",
    ],
    [{ fontIds: [font] }, "Cannot verify versions"],
    [
      {
        fontIds: [font],
        fontEvidence: {
          pinned: {
            status: "recorded",
            items: [
              {
                id: "font_" + "c".repeat(32),
                name: "Wrong.ttf",
                version: "v2",
              },
            ],
          },
        },
      },
      "Cannot verify versions",
    ],
  ] as const) {
    await page.route("**/app/api/v1/jobs/" + id, (route) =>
      route.fulfill({
        json: {
          id,
          entrypoint: "main.tex",
          status: "expired",
          canRetry: true,
          expiredAt: "2026-04-01T00:00:00Z",
          ...fields,
        },
      }),
    );
    await page.goto(url);
    const pins = page.locator("#app-job-detail .pinned-fonts");
    await pins.waitFor({ state: "attached" });
    if (expected) {
      await pins.waitFor();
      expect(await pins.innerText()).toContain(expected);
    } else {
      expect(await pins.isHidden()).toBe(true);
      expect(await pins.textContent()).toBe("");
    }
    expect(await pins.innerText()).not.toContain("Wrong.ttf");
    if (fields.fontIds.length)
      expect(await pins.innerText()).not.toContain(font);
    expect(await page.locator('[data-mutation="retry"]').isEnabled()).toBe(
      true,
    );
  }
  expect(errors).toEqual([]);
});

it("preserves the selected file and form during sign-in and resumes only for the original owner", async () => {
  const { page, state, errors } = await fixture(undefined, "en");
  await page.locator("#app-files").setInputFiles(tex("local.tex"));
  await ready(page);
  await page.locator("#app-render-options > summary").click();
  const input = page.locator("#app-project-name");
  await input.fill("Unsaved");
  await page.route(
    "**/app/api/v1/jobs?*",
    (route) => route.fulfill({ status: 401 }),
    { times: 1 },
  );
  const focus = () =>
    page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await focus();
  const login = page.locator(".livebar a");
  await login.waitFor();
  expect(await login.getAttribute("target")).toBe("_blank");
  expect(await start(page).isDisabled()).toBe(true);
  await page.route(
    "**/app/api/v1/me",
    (route) => route.fulfill({ json: { userId: "other" } }),
    { times: 1 },
  );
  await triggerRefreshAndWaitForBody(page, "/app/api/v1/me", "focus");
  expect(await start(page).isDisabled()).toBe(true);
  await focus();
  await ready(page);
  expect(await input.inputValue()).toBe("Unsaved");
  expect(await input.evaluate((node) => node === document.activeElement)).toBe(
    true,
  );
  expect(state.requests).toHaveLength(0);
  expect(errors).toEqual([]);
});

it("resumes a render after ticket renewal signs out and releases the batch for the same user", async () => {
  const { page, state, errors } = await fixture(undefined, "en");
  const id = "job_" + "1".padStart(32, "0");
  const renderer = new URL("/api/v1/jobs/" + id, page.url()).href;
  const tokens: (string | undefined)[] = [];
  await page.route(renderer, (route) =>
    route.request().headers().authorization === "Bearer renewed-ticket"
      ? route.fallback()
      : route.fulfill({ status: 401 }),
  );
  await page.route("**/app/api/v1/jobs/*/access-ticket", (route) => {
    tokens.push(route.request().headers()["x-csrf-token"]);
    return tokens.length === 1
      ? route.fulfill({ status: 401 })
      : route.fulfill({
          json: { jobId: id, jobTicket: "renewed-ticket", expiresAt },
        });
  });
  await page.locator("#app-files").setInputFiles(tex("resume.tex"));
  await ready(page);
  await start(page).click();
  await page.locator(".livebar a").waitFor();
  expect(await start(page).isDisabled()).toBe(true);
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { csrfToken: "renewed-csrf" } }),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.locator('#app-render-items [data-run="succeeded"]').waitFor();
  await finish(page);
  expect(
    await page
      .locator("main .primary:visible")
      .evaluateAll((nodes) => nodes.map((node) => node.id)),
  ).toEqual(["app-render-start"]);
  expect(tokens).toEqual(["test-csrf", "renewed-csrf"]);
  expect(state.requests).toHaveLength(1);
  expect(errors).toEqual([]);
});

it.each([410, 404])(
  "checks owner history when ticket renewal returns %i after suspension",
  async (status) => {
    const { page, state, errors } = await fixture(undefined, "en");
    state.complete = false;
    state.staged = true;
    const id = "job_" + "d".repeat(32);
    const owner = "**/app/api/v1/jobs/" + id;
    await page.goto(new URL("/app/jobs/" + id + "/", page.url()).href);
    const detail = page.locator("#app-job-detail");
    await detail.locator("[data-pdf]").waitFor();
    expect(await detail.locator("[data-pdf].primary").count()).toBe(1);
    const timers = await holdLongTimers(page);
    await timers.setHidden(true);
    let renewals = 0;
    await page.route(new URL("/api/v1/jobs/" + id, page.url()).href, (route) =>
      route.fulfill({ status: 401 }),
    );
    await page.route(owner + "/access-ticket", (route) => {
      renewals++;
      return route.fulfill({ status });
    });
    const metadata = page.waitForRequest(owner);
    await page.route(owner, (route) => {
      return route.fulfill(
        status === 404
          ? { status }
          : {
              json: {
                id,
                status: "expired",
                expiredAt: "2026-01-01T00:00:00Z",
                canRetry: true,
              },
            },
      );
    });
    await timers.setHidden(false);
    expect((await metadata).headers()["x-background-refresh"]).toBe("1");
    await detail
      .getByText(status === 410 ? "Expired" : "Deleted", { exact: true })
      .waitFor();
    expect(await detail.locator(".wait").isVisible()).toBe(false);
    expect(
      await detail.locator('[data-pdf],[data-mutation="cancel"]').count(),
    ).toBe(0);
    if (status === 410) {
      expect(await detail.locator(".explanation").textContent()).toContain(
        "The PDF expired on",
      );
      expect(await detail.locator('[data-mutation="retry"]').isEnabled()).toBe(
        true,
      );
    } else {
      expect(await detail.getAttribute("data-readonly")).toBe("");
    }
    expect(renewals).toBe(1);
    expect(errors).toEqual([]);
  },
);

it.each([true, false])(
  "keeps PDF available when only the preview and log have expired (retention metadata %s)",
  async (withMetadata) => {
    const { page, state, errors } = await fixture(undefined, "en");
    state.staged = true;
    const id = "job_" + "d".repeat(32);
    const expired = "2026-01-01T00:00:00Z";
    const retention = {
      state: "timed",
      deadline: expired,
      origin: "host",
      reasons: ["host"],
    };
    await page.route("**/app/api/v1/jobs/" + id, (route) =>
      route.fulfill({
        json: {
          id,
          entrypoint: "main.tex",
          status: "succeeded",
          isFinal: true,
          previewExpiresAt: expired,
          logExpiresAt: expired,
          ...(withMetadata && {
            previewRetention: retention,
            logRetention: retention,
          }),
        },
      }),
    );
    await page.goto(new URL("/app/jobs/" + id + "/", page.url()).href);
    await page.getByText(/The preview and log expired/).waitFor();
    expect(await page.locator(".explanation").textContent()).toMatch(
      withMetadata
        ? /^The preview and log expired on [^\n]+\. You can still save the PDF\.\nHost setting$/
        : /^The preview and log expired on [^\n]+\. You can still save the PDF\.$/,
    );
    expect(await page.locator(".log-expiry").textContent()).toBe("");
    expect(await page.locator(".meta .state").textContent()).toBe("Succeeded");
    expect(
      await page
        .getByRole("button", { name: "Save PDF", exact: true })
        .isEnabled(),
    ).toBe(true);
    expect(state.previewCalls).toEqual([]);
    expect(errors).toEqual([]);
  },
);

it.each(["en", "ja"] as const)(
  "gives long document names room in recent conversions and history in %s",
  async (locale) => {
    const sourceId = "source_" + "e".repeat(32);
    const items = ["main.tex", longDocument].map((documentName, index) => ({
      id: "job_" + String(index + 1).repeat(32),
      sourceId,
      documentName,
      engine: "lualatex",
      status: "failed",
      createdAt: "2026-01-01T00:00:00Z",
    }));
    const { page, errors } = await fixture(async (page) => {
      await page.route("**/app/api/v1/jobs?*", (route) =>
        route.fulfill({ json: { items, hasMore: false, nextCursor: null } }),
      );
    }, locale);
    await checkJobListLayout(
      page.locator("#app-recent-jobs tbody tr"),
      locale,
      "recent",
    );
    await page.locator('.sec-head > a[href="/app/history/"]').click();
    await checkJobListLayout(
      page.locator("#app-history tbody tr"),
      locale,
      "history",
    );
    await page.route("**/app/api/v1/sources/" + sourceId, (route) =>
      route.fulfill({
        json: { availability: "ready", paths: ["main.tex"], expiresAt },
      }),
    );
    await page.goto(new URL("/app/sources/" + sourceId + "/", page.url()).href);
    await checkJobListLayout(
      page.locator("#app-source-jobs tbody tr"),
      locale,
      "source",
    );
    expect(errors).toEqual([]);
  },
);

it("lists Japanese retention reasons together on the source page", async () => {
  const { page, errors } = await fixture();
  const id = "source_" + "e".repeat(32);
  await page.route("**/app/api/v1/sources/" + id, (route) =>
    route.fulfill({
      json: {
        availability: "ready",
        paths: ["main.tex"],
        expiresAt,
        retention: {
          deadline: expiresAt,
          state: "timed",
          origin: "user",
          reasons: ["user", "job", "download"],
        },
      },
    }),
  );
  await page.goto(new URL("/app/sources/" + id + "/", page.url()).href);
  const status = page.locator('#app-source-detail [role="status"]');
  await status.filter({ hasText: "まで保存" }).waitFor();
  await page
    .locator("#app-source-jobs")
    .getByText("変換履歴はありません。", { exact: true })
    .waitFor();
  expect(await page.locator("main .tz").allInnerTexts()).toEqual(["日時はUTC"]);
  expect(await status.textContent()).toBe(
    "2099/01/01 00:00まで保存 (利用者の設定、変換で使用中、ダウンロード中)",
  );
  expect(errors).toEqual([]);
});

it.each(["user", "unknown"] as const)(
  "separates matching expiry times with a different log policy (%s)",
  async (origin) => {
    const { page, state, errors } = await fixture();
    state.staged = true;
    const id = "job_" + "d".repeat(32);
    const deadline = "2026-01-01T00:00:00Z";
    await page.route("**/app/api/v1/jobs/" + id, (route) =>
      route.fulfill({
        json: {
          id,
          entrypoint: "main.tex",
          status: "succeeded",
          isFinal: true,
          previewExpiresAt: deadline,
          logExpiresAt: deadline,
          previewRetention: {
            state: "timed",
            deadline,
            origin: "host",
            reasons: ["host"],
          },
          logRetention: { state: "timed", deadline, origin, reasons: [origin] },
        },
      }),
    );
    await page.goto(new URL("/app/jobs/" + id + "/", page.url()).href);
    await page.locator(".log-expiry").filter({ hasText: "保存期限" }).waitFor();
    expect(await page.locator(".explanation").textContent()).toBe(
      "プレビューの保存期限は2026/01/01 00:00に切れました。\nサーバー設定",
    );
    expect(await page.locator(".log-expiry").textContent()).toBe(
      "ログの保存期限は2026/01/01 00:00に切れました。" +
        (origin === "user" ? "\n利用者の設定" : ""),
    );
    expect(errors).toEqual([]);
  },
);

it.each([true, false])(
  "shows an expired result without requesting retired artifacts and uses its revision to retry (retention metadata %s)",
  async (withMetadata) => {
    const { page, errors } = await fixture(undefined, "en");
    const id = "job_" + "b".repeat(32),
      projectId = "project_" + "c".repeat(32),
      revisionId = "revision_" + "d".repeat(32);
    const fontId = "font_" + "a".repeat(32);
    await page.route("**/app/api/v1/fonts/" + fontId, (route) =>
      route.fulfill({ status: 404 }),
    );
    const next = "job_" + "f".repeat(32);
    const url = "/app/api/v1/jobs/" + id;
    let tickets = 0;
    await page.route("**" + url + "/access-ticket", async (route) => {
      tickets++;
      await route.abort();
    });
    await page.route("**" + url, (route) =>
      route.fulfill({
        json: {
          id,
          entrypoint: "main.tex",
          status: "expired",
          expiredAt: "2026-04-01T00:00:00Z",
          ...(withMetadata && {
            fontIds: [fontId],
            fontEvidence: {
              pinned: {
                status: "recorded",
                items: [{ id: fontId, name: "Original.ttf", version: "v1" }],
              },
            },
            retention: {
              state: "timed",
              deadline: "2026-04-01T00:00:00Z",
              origin: "project",
              reasons: ["project"],
            },
          }),
          projectId,
          revisionId,
          canRetry: true,
        },
      }),
    );
    await page.route(
      "**/app/api/v1/projects/" +
        projectId +
        "/revisions/" +
        revisionId +
        "/render",
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({});
        expect(route.request().method()).toBe("POST");
        expect(route.request().headers()["x-csrf-token"]).toBe("test-csrf");
        expect(route.request().headers()["idempotency-key"]).toBeTruthy();
        await route.fulfill({
          json: {
            jobId: next,
            jobTicket: "test-job-ticket-1234567890",
            expiresAt,
          },
        });
      },
    );
    await page.goto(new URL("/app/jobs/" + id + "/", page.url()).href);
    await page.getByText(/The PDF expired on/).waitFor();
    expect(await page.locator(".explanation").textContent()).toMatch(
      withMetadata
        ? /^The PDF expired on [^\n]+\.\nProject rule\n/
        : /^The PDF expired on [^\n]+\.\n/,
    );
    const pins = page.locator("#app-job-detail .pinned-fonts");
    expect(await pins.innerText()).toContain(
      withMetadata ? "Original.ttf" : "Cannot verify versions",
    );
    await page.getByRole("button", { name: "Convert again" }).click();
    await page.waitForURL("**/app/jobs/" + next + "/");
    expect(tickets).toBe(0);
    expect(errors).toEqual([]);
  },
);

describe("Owned Job detail actions in the selected browser", () => {
  async function openJob(
    status: "queued" | "failed" | "succeeded",
    visitor: "user" | "other" = "user",
    eligibility:
      "ready" | "no source" | "expired source" | "read only" = "ready",
    svgError?: string,
    locale: DisplayLocale = "ja",
  ) {
    const { page, errors, conditionalReads } = await fixture(undefined, locale);
    const origin = new URL(page.url()).origin;
    const api = createAppApiFixture({}, origin);
    jobFixtures.push(api);
    const { database } = api;
    const reserve = (path: string, input: object) =>
      api.app.request("/app/api/v1/" + path, {
        method: "POST",
        headers: {
          ...mutation("user"),
          "Idempotency-Key": "browser-job-" + path,
        },
        body: JSON.stringify(input),
      });
    const source = await reserve("source-tickets", {
      size: 10,
      sha256: "a".repeat(64),
    });
    expect(source.status).toBe(201);
    const { sourceId } = (await source.json()) as { sourceId: string };
    const now = new Date().toISOString();
    database.raw
      .prepare(
        "UPDATE sources SET status='ready',paths_json=?,uploaded_at=? WHERE id=?",
      )
      .run('["main.tex"]', now, sourceId);
    const project = await reserve("projects", {
      displayName: "Owned Job fixture",
    });
    expect(project.status).toBe(201);
    const { id: projectId } = (await project.json()) as { id: string };
    const queued = await reserve("render-tickets", {
      sourceId,
      projectId,
      entrypoint: "main.tex",
      displayName: "main.tex",
      originalFilename: "main.tex",
      engine: "xelatex",
      outputs: ["pdf", "svg"],
    });
    expect(queued.status).toBe(201);
    const { jobId } = (await queued.json()) as { jobId: string };
    if (status !== "queued") {
      database.raw
        .prepare(
          "UPDATE jobs SET status=?,updated_at=?,completed_at=? WHERE id=?",
        )
        .run(status, now, now, jobId);
    }
    if (eligibility === "no source") {
      database.raw
        .prepare("UPDATE jobs SET source_id=NULL WHERE id=?")
        .run(jobId);
    } else if (eligibility === "expired source") {
      database.raw
        .prepare("UPDATE sources SET status='expired' WHERE id=?")
        .run(sourceId);
    } else if (eligibility === "read only") {
      database.raw
        .prepare(
          "UPDATE api_keys SET scopes_json=? WHERE id=(SELECT api_key_id FROM jobs WHERE id=?)",
        )
        .run('["render:read:own"]', jobId);
    }

    const url = new URL(`/app/jobs/${jobId}/`, origin);
    const jobApi = `/app/api/v1/jobs/${jobId}`;
    const unchangedTags: string[] = [];
    conditionalReads.handle = async (href, headers) => {
      for (const [key, value] of Object.entries(assertion(visitor)))
        headers.set(key, value);
      const result = await api.app.request(href, { headers });
      if (href === url.origin + jobApi && result.status === 304) {
        const tag = headers.get("if-none-match");
        if (!tag || tag !== result.headers.get("etag"))
          errors.push("Unexpected Job validator");
        else unchangedTags.push(tag);
      }
      return result;
    };
    const jobMutations: Array<{
      path: string;
      method: string;
      csrfToken: string | undefined;
      idempotencyKey: string | undefined;
      status: number;
    }> = [];
    await page.route(url.origin + "/auth/session", (route) =>
      route.fulfill({ json: { csrfToken: mutation(visitor)["X-CSRF-Token"] } }),
    );
    await page.route(
      (requestUrl) =>
        requestUrl.origin === url.origin &&
        (/^\/app\/api\/v1\/jobs(?:\/|$)/.test(requestUrl.pathname) ||
          requestUrl.pathname === "/app/api/v1/me"),
      async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const headers = request.headers();
        if (request.method() === "GET" && headers["if-none-match"])
          return route.continue();
        const response = await api.app.request(request.url(), {
          method: request.method(),
          headers: { ...headers, ...assertion(visitor) },
          body: request.postData(),
        });
        if (request.method() === "DELETE" || /\/(?:cancel|retry)$/.test(path)) {
          jobMutations.push({
            path,
            method: request.method(),
            csrfToken: headers["x-csrf-token"],
            idempotencyKey: headers["idempotency-key"],
            status: response.status,
          });
        }
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        });
      },
    );
    // The worker is simulated. The renderer status reflects the real Job row.
    await page.route(
      (requestUrl) =>
        requestUrl.origin === url.origin &&
        /^\/api\/v1\/jobs\/job_[a-f0-9]{32}$/.test(requestUrl.pathname),
      async (route) => {
        const id =
          new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
        const row = database.jobs.get(id);
        const partial = id === jobId && svgError;
        await route.fulfill(
          row
            ? {
                json: {
                  id,
                  status: row.status,
                  errorCode: row.error_code,
                  errorMessage: row.error_message,
                  retentionExpiresAt: partial ? expiresAt : null,
                  ...(partial && {
                    stages: {
                      pdf: {
                        status: "succeeded",
                        sha256: "a".repeat(64),
                        completedAt: now,
                        errorCode: null,
                        errorMessage: null,
                      },
                      svg: {
                        status: "failed",
                        attempt: 1,
                        completedAt: now,
                        errorCode: svgError,
                        errorMessage: null,
                      },
                    },
                  }),
                  artifacts:
                    partial || row.status === "succeeded"
                      ? [
                          {
                            type: "pdf",
                            relativePath: "result.pdf",
                            size: 5,
                            sha256: "a".repeat(64),
                            createdAt: row.updated_at,
                            downloadUrl: `/api/v1/jobs/${id}/artifacts/result.pdf`,
                          },
                        ]
                      : [],
                  previews: [],
                },
              }
            : { status: 404 },
        );
      },
    );
    await page.goto(url.href);
    const detail = page.locator("#app-job-detail");
    if (visitor === "user") {
      await detail
        .getByRole("heading", { name: "main.tex" })
        .waitFor({ timeout: 5_000 });
      await detail
        .locator("[data-mutation]")
        .first()
        .waitFor({ state: "attached" });
      expect(await page.locator("#admin-link").isVisible()).toBe(false);
    }
    return {
      page,
      errors,
      url: url.href,
      detail,
      api,
      database,
      projectId,
      jobId,
      jobApi,
      jobMutations,
      unchangedTags,
    };
  }

  async function dismissConfirmation(page: Page, button: Locator) {
    await button.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    expect(
      await dialog
        .locator("[autofocus]")
        .evaluate((b) => b === document.activeElement),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }
  const accept = (page: Page) => page.locator("dialog[open] .solid").click();
  const openActions = (page: Page) =>
    page.locator("#app-job-detail details.menu > summary").click();

  it.each(["status", "retry"] as const)(
    "offers a new PDF and SVG conversion on a Runtime change from %s",
    async (when) => {
      const { page, database, jobId, jobApi, detail, errors, jobMutations } =
        await openJob(
          "failed",
          "user",
          "ready",
          when === "status" ? "SVG_RUNTIME_CHANGED" : "SVG_GENERATION_FAILED",
        );
      if (when === "retry") {
        await page.setViewportSize({ width: 360, height: 800 });
        await page.emulateMedia({ colorScheme: "dark" });
      }
      const original = detail.locator("[data-pdf]");
      await original.waitFor();
      const download = detail.locator(".outputs a");
      const pdf = jobApi + "/artifacts/result.pdf";
      expect(await download.getAttribute("href")).toBe(pdf);
      const retrySvg = detail.locator('[data-mutation="retry-svg"]');
      if (when === "retry") {
        await page.route("**/retry-svg", (route) =>
          route.fulfill({
            status: 409,
            json: {
              error: {
                code: "SVG_RUNTIME_CHANGED",
                message: "untranslated server text",
              },
            },
          }),
        );
        await retrySvg.focus();
        await page.keyboard.press("Enter");
      }
      const retry = detail.getByRole("button", {
        name: "新しいジョブでPDFとSVGを生成",
      });
      await retry.waitFor();
      expect(await detail.locator(".svg-notice").textContent()).toContain(
        "TeX環境が変わりました",
      );
      expect(await retrySvg.count()).toBe(0);
      if (when === "retry") {
        expect(
          await retry.evaluate((button) => button === document.activeElement),
        ).toBe(true);
        expect(
          await retry.evaluate(
            (button) => button.getBoundingClientRect().right <= innerWidth,
          ),
        ).toBe(true);
      }
      expect(await detail.locator('[data-mutation="retry"]').count()).toBe(1);
      expect(await original.isEnabled()).toBe(true);
      expect(await download.getAttribute("href")).toBe(pdf);
      expect(await detail.locator(".runtime").isHidden()).toBe(true);
      expect(jobMutations).toEqual([]);
      const setRuntime = database.raw.prepare(
        "UPDATE jobs SET runtime_digest=? WHERE id=?",
      );
      const old = "sha256:" + "1".repeat(64);
      const current = "sha256:" + "2".repeat(64);
      setRuntime.run(old, jobId);
      await retry.click();
      await page.waitForURL(
        (url) =>
          url.pathname.startsWith("/app/jobs/") &&
          !url.pathname.includes(jobId),
      );
      const next = new URL(page.url()).pathname.split("/").at(-2) ?? "";
      expect(database.jobs.get(next)).toMatchObject({
        retry_of_job_id: jobId,
        outputs_json: '["pdf","svg"]',
      });
      expect(database.jobs.get(jobId)?.status).toBe("failed");
      // Wait for the new Job's first status so reload cannot abort session setup.
      await detail.locator('[data-mutation="cancel"]').waitFor();
      setRuntime.run(current, next);
      await page.reload();
      await detail.locator(".runtime").waitFor();
      expect(await detail.locator(".runtime").textContent()).toContain(
        "前回と異なるTeX環境",
      );
      for (const digest of [old, current])
        expect(await detail.locator(`code[title="${digest}"]`).count()).toBe(1);
      expect(
        await detail
          .getByRole("link", {
            name: appCatalog("ja").conversionResult,
            exact: true,
          })
          .getAttribute("href"),
      ).toBe(`/app/jobs/${jobId}/`);
      expect(errors).toEqual([]);
    },
  );

  /** A Job whose SVG failed, retried from elsewhere while its page is open. */
  async function openPartialJob() {
    const job = await openJob(
      "failed",
      "user",
      "ready",
      "SVG_GENERATION_FAILED",
      "ja",
    );
    const { page, database, jobId, jobApi, detail } = job;
    database.raw
      .prepare(
        `INSERT INTO job_output_stages(job_id,source_sha256,source_id,entrypoint,project_revision_id,renderer_image,
          pdf_status,pdf_generation,pdf_sha256,synctex_sha256,pdf_completed_at)
         SELECT id,source_sha256,source_id,entrypoint,project_revision_id,?,'succeeded',1,?,?,? FROM jobs WHERE id=?`,
      )
      .run(
        "sha256:" + "a".repeat(64),
        "a".repeat(64),
        "b".repeat(64),
        new Date().toISOString(),
        jobId,
      );
    const setSvg = (
      attempt: number,
      status: "running" | "succeeded" | "failed",
      message: string | null = null,
    ) => {
      const completed = status === "running" ? null : new Date().toISOString();
      database.raw
        .prepare("UPDATE jobs SET status=?,completed_at=? WHERE id=?")
        .run(status, completed, jobId);
      database.raw
        .prepare(
          "UPDATE job_output_stages SET svg_attempt=?,svg_status=?,svg_generation=?,svg_completed_at=?,svg_error_code=?,svg_error_message=? WHERE job_id=?",
        )
        .run(
          attempt,
          status,
          status === "succeeded" ? attempt : null,
          completed,
          message && "SVG_GENERATION_FAILED",
          message,
          jobId,
        );
    };
    setSvg(1, "failed", "First SVG error");
    const reads = { job: 0, previews: 0 };
    await page.route(
      (url) => url.pathname === `/api/v1/jobs/${jobId}`,
      async (route) => {
        reads.job++;
        const row = database.jobs.get(jobId);
        const artifact = (type: string, relativePath: string) => ({
          type,
          relativePath,
          size: 5,
          sha256: "a".repeat(64),
          createdAt: row?.created_at,
          downloadUrl: `/api/v1/jobs/${jobId}/artifacts/${relativePath}`,
        });
        await route.fulfill({
          json: {
            id: jobId,
            status: row?.status,
            errorCode: null,
            errorMessage: null,
            retentionExpiresAt: expiresAt,
            stages: database.outputStages.publicState(jobId),
            artifacts: [
              artifact("pdf", "result.pdf"),
              ...(row?.status === "succeeded"
                ? [
                    artifact("svg_manifest", "svg/manifest.json"),
                    artifact("svg", "svg/objects/math-000001.svg"),
                  ]
                : [artifact("log", "svg/compile.log")]),
            ],
            previewPageCount: 2,
            previews: [1, 2].map((number) => ({
              type: "preview",
              relativePath: `previews/page-${number}.png`,
              size: previewPng.length,
              sha256: previewSha,
              createdAt: row?.created_at,
              downloadUrl: `/api/v1/jobs/${jobId}/previews/page-${number}.png`,
            })),
          },
        });
      },
    );
    await page.route(
      (url) => url.pathname.startsWith(`${jobApi}/previews/`),
      async (route) => {
        reads.previews++;
        await route.fulfill({ contentType: "image/png", body: previewPng });
      },
    );
    await page.reload();
    const notice = detail.locator(".svg-notice");
    await notice.getByText("First SVG error").waitFor();
    await detail.locator(".preview img").waitFor();
    return {
      ...job,
      notice,
      reads,
      setSvg,
      refresh: () =>
        triggerRefreshAndWaitForBody(page, jobApi, "visibilitychange"),
      badge: detail.locator(".meta .state"),
      list: detail.locator(".svg-artifacts"),
    };
  }

  it("shows an SVG result retried elsewhere without moving the PDF page", async () => {
    const {
      page,
      detail,
      notice,
      reads,
      setSvg,
      refresh,
      badge,
      list,
      errors,
      jobApi,
      unchangedTags,
    } = await openPartialJob();
    const messages = appCatalog("ja");
    await page.setViewportSize({ width: 360, height: 400 });
    const select = detail.getByLabel(messages.previewPage, {
      exact: true,
    });
    await select.selectOption("2");
    const image = detail.locator(".preview img");
    await expect.poll(() => reads.previews).toBe(2);
    await image.waitFor();
    await select.focus();
    const view = () =>
      detail.locator(".preview").evaluate((node) => ({
        top: Math.round(node.getBoundingClientRect().top),
        source: node.querySelector("img")?.src,
        page: node.querySelector("select")?.value,
        focused: document.activeElement === node.querySelector("select"),
      }));
    await detail
      .locator(".preview")
      .evaluate((node) => node.scrollIntoView({ behavior: "instant" }));
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
    const before = await view();
    expect(before).toMatchObject({ page: "2", focused: true });
    const read = reads.job;

    // The retry starts and ends between two reads of this page.
    setSvg(2, "succeeded");
    await refresh();
    await expect.poll(() => list.isVisible()).toBe(true);
    expect(await list.locator("summary").textContent()).toBe(
      messages.svgArtifactsCount.replace("{count}", "1"),
    );
    expect(await list.locator("button").allTextContents()).toEqual([
      "manifest.json",
      "math-000001.svg",
    ]);
    expect(await notice.isHidden()).toBe(true);
    expect(await detail.locator('[data-mutation="retry-svg"]').count()).toBe(0);
    expect(await badge.textContent()).toBe(messages.succeeded);
    expect(await badge.getAttribute("data-icon")).toBe("success");
    const after = await view();
    expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
    expect({ ...after, top: 0 }).toEqual({ ...before, top: 0 });

    // The same result is read and drawn only once.
    await list
      .locator("li")
      .first()
      .evaluate((node) => {
        node.dataset.kept = "";
      });
    // While the preview has focus, the owner update is deferred and its
    // snapshot is discarded. Apply it once before testing cache validation.
    await select.evaluate((node) => {
      node.blur();
      document.getSelection()?.removeAllRanges();
    });
    const [applied] = await Promise.all([
      page.waitForResponse("**" + jobApi),
      refresh(),
    ]);
    expect(applied.request().headers()["if-none-match"]).toBeUndefined();
    expect(applied.status()).toBe(200);
    const tag = applied.headers().etag;
    expect(tag).toBeTruthy();
    await select.evaluate((node) => node.focus({ preventScroll: true }));

    // An unchanged conditional read has no Response.text() to wait for.
    const beforeChecks = unchangedTags.length;
    for (let i = 0; i < 2; i++) {
      const checked = page.waitForResponse("**" + jobApi);
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      const response = await checked;
      expect(response.request().headers()["if-none-match"]).toBe(tag);
      await response.finished();
    }
    // The loopback handler records only actual 304s with a matching ETag.
    expect(unchangedTags.slice(beforeChecks)).toEqual([tag, tag]);
    const retained = await view();
    expect(Math.abs(retained.top - before.top)).toBeLessThanOrEqual(1);
    expect({ ...retained, top: 0 }).toEqual({ ...before, top: 0 });
    expect(await list.locator("[data-kept]").count()).toBe(1);
    expect(reads.job).toBe(read + 1);
    expect(reads.previews).toBe(2);
    expect(errors).toEqual([]);
  });

  it("follows repeated SVG retries from elsewhere around focus, menus and selected text", async () => {
    const { page, detail, notice, setSvg, refresh, badge, list, errors } =
      await openPartialJob();
    const messages = appCatalog("ja");
    const log = notice.getByRole("button", { name: messages.svgLog });
    const retry = notice.locator('[data-mutation="retry-svg"]');
    const cancel = detail.locator('[data-mutation="cancel"]');
    const menu = detail.locator("details.menu");
    await log.focus();
    setSvg(2, "running");
    await refresh();
    await expect.poll(() => badge.textContent()).toBe(messages.converting);
    expect(await log.evaluate((node) => node === document.activeElement)).toBe(
      true,
    );
    setSvg(2, "failed", "Second SVG error");
    await refresh();
    await notice.getByText("Second SVG error").waitFor();
    expect(await log.evaluate((node) => node === document.activeElement)).toBe(
      true,
    );
    expect(await retry.count()).toBe(1);
    expect(await badge.getAttribute("data-icon")).toBe("partial");

    await menu.locator("summary").click();
    setSvg(3, "failed", "Third SVG error");
    await refresh();
    await notice.getByText("Third SVG error").waitFor();
    expect(await menu.getAttribute("open")).not.toBeNull();
    await menu.locator("summary").click();
    await page.evaluate(() => {
      (document.activeElement as HTMLElement).blur();
      document.getSelection()?.removeAllRanges();
    });

    setSvg(4, "running");
    await refresh();
    await cancel.waitFor();
    expect(await notice.isHidden()).toBe(true);
    expect(await menu.isHidden()).toBe(true);
    setSvg(4, "failed", "Fourth SVG error");
    await refresh();
    const error = notice.getByText("Fourth SVG error");
    await error.waitFor();
    expect(await cancel.count()).toBe(0);
    expect(await menu.isVisible()).toBe(true);

    await error.evaluate((node) =>
      document.getSelection()?.selectAllChildren(node),
    );
    setSvg(5, "succeeded");
    await refresh();
    await expect.poll(() => badge.textContent()).toBe(messages.succeeded);
    expect(await page.evaluate(() => document.getSelection()?.toString())).toBe(
      "Fourth SVG error",
    );
    await page.evaluate(() => {
      document.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await list.waitFor();
    expect(await notice.isHidden()).toBe(true);
    expect(errors).toEqual([]);
  });

  it("keeps the PDF without offering a forbidden Runtime rerun", async () => {
    const { detail } = await openJob(
      "failed",
      "user",
      "read only",
      "SVG_RUNTIME_CHANGED",
    );
    await detail.locator(".svg-notice").waitFor();
    expect(await detail.locator("[data-pdf]").isEnabled()).toBe(true);
    expect(await detail.locator('[data-mutation^="retry"]').count()).toBe(0);
  });

  it("confirms cancellation of a queued Job and renders the canceled status", async () => {
    const { page, database, jobId, jobApi, jobMutations, errors, url, detail } =
      await openJob("queued");
    const cancel = page.getByRole("button", {
      name: "中止",
      exact: true,
    });
    expect(
      await detail
        .locator(".meta")
        .getByText("待機中", { exact: true })
        .isVisible(),
    ).toBe(true);
    expect(
      await page.getByRole("button", { name: "削除", exact: true }).count(),
    ).toBe(0);
    expect(
      await page
        .getByRole("button", { name: "もう一度変換", exact: true })
        .count(),
    ).toBe(0);

    await dismissConfirmation(page, cancel);
    expect(jobMutations).toEqual([]);
    expect(page.url()).toBe(url);

    await cancel.click();
    await accept(page);
    await page
      .getByRole("status")
      .filter({ hasText: "中止を要求しました。" })
      .waitFor();
    await detail.getByText("中止", { exact: true }).waitFor();
    await expect.poll(() => cancel.count()).toBe(0);
    expect(jobMutations).toEqual([
      {
        path: `${jobApi}/cancel`,
        method: "POST",
        csrfToken: "1",
        idempotencyKey: undefined,
        status: 202,
      },
    ]);
    expect(database.jobs.get(jobId)?.status).toBe("canceled");
    expect(errors).toEqual([]);
  });

  it("checks a waiting Job at once when shown or canceled", async () => {
    const { page, database, jobId, errors, detail } = await openJob("queued");
    let reads = 0;
    page.on("response", (response) => {
      if (new URL(response.url()).pathname === `/api/v1/jobs/${jobId}`) reads++;
    });
    const setWaiting = (waiting: boolean) =>
      database.worker.setAdmissionReason(
        waiting,
        new Date().toISOString(),
        jobId,
      );
    const timers = await holdLongTimers(page);
    await timers.setHidden(true);
    const previous = reads;
    setWaiting(true);
    await timers.setHidden(false);
    await expect.poll(() => reads).toBeGreaterThan(previous);
    await detail.locator(".reason:not(:empty)").waitFor();
    await detail.locator('[data-mutation="cancel"]').click();
    await accept(page);
    await detail.getByText("中止", { exact: true }).waitFor();
    expect(errors).toEqual([]);
  });

  it.each(["ja", "en"] as const)(
    "keeps the open conversion menu on screen in %s",
    async (locale) => {
      const { detail } = await openJob(
        "succeeded",
        "user",
        "ready",
        undefined,
        locale,
      );
      await checkActionMenu(detail.locator("details.menu"));
    },
  );

  it.each(["ja", "en"] as const)(
    "keeps deletion buttons and the conversion date intact in %s",
    async (locale) => {
      const { page, detail, jobMutations, errors } = await openJob(
        "succeeded",
        "user",
        "ready",
        undefined,
        locale,
      );
      await openActions(page);
      await detail.locator('[data-mutation="remove"]').click();
      const dialog = page.getByRole("dialog");
      const cancel = dialog.locator('[value="cancel"]');
      await cancel.waitFor();
      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height: 850 });
        const lines = await dialog
          .locator("time, .foot button")
          .evaluateAll((nodes) =>
            nodes.map((node) => {
              const range = document.createRange();
              range.selectNodeContents(node);
              return new Set(
                Array.from(range.getClientRects(), (rect) =>
                  Math.round(rect.top),
                ),
              ).size;
            }),
          );
        expect(lines).toEqual([1, 1, 1]);
        expect(
          await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
        ).toBe(true);
        if (width <= 390) {
          const heights = await dialog
            .locator(".foot button")
            .evaluateAll((nodes) =>
              nodes.map((node) => node.getBoundingClientRect().height),
            );
          expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
        }
      }
      expect(
        await cancel.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "hidden" });
      expect(jobMutations).toEqual([]);
      expect(errors).toEqual([]);
    },
  );

  it("confirms deletion of a completed Job and returns to conversion history", async () => {
    const { page, database, jobId, jobApi, jobMutations, errors, url } =
      await openJob("succeeded");
    const remove = page.getByRole("button", {
      name: "削除",
      exact: true,
    });
    await openActions(page);
    await dismissConfirmation(page, remove);
    expect(jobMutations).toEqual([]);
    expect(page.url()).toBe(url);

    await openActions(page);
    await remove.click();
    const [navigation] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().isNavigationRequest(),
      ),
      accept(page),
    ]);
    expect(navigation.url()).toBe(new URL("/app/history/", url).href);
    expect(navigation.status()).toBe(200);
    await page.getByRole("heading", { name: "変換履歴" }).waitFor();
    expect(jobMutations).toEqual([
      {
        path: jobApi,
        method: "DELETE",
        csrfToken: "1",
        idempotencyKey: undefined,
        status: 204,
      },
    ]);
    expect(database.jobs.get(jobId)?.status).toBe("deleting");
    expect(errors).toEqual([]);
  });

  it("links to the localized final-version guide when a Job is protected", async () => {
    const {
      database,
      jobId,
      jobApi,
      jobMutations,
      page,
      projectId,
      url,
      errors,
    } = await openJob("succeeded");
    // Another client protects the Job after confirmation. Earlier protection
    // lets a background read correctly remove Delete before the click.
    await page.route(new URL(jobApi, url).href, async (route) => {
      if (route.request().method() === "DELETE") {
        database.raw
          .prepare(
            "INSERT INTO project_final_versions(project_id,job_id,marked_at) VALUES (?,?,?)",
          )
          .run(projectId, jobId, new Date().toISOString());
      }
      await route.fallback();
    });
    await openActions(page);
    await page.getByRole("button", { name: "削除", exact: true }).click();
    await accept(page);
    const error = page.locator("#app-error");
    const guide = error.getByRole("link", {
      name: "プロジェクトの最終版の使い方",
    });
    await guide.waitFor();
    expect(jobMutations).toEqual([
      {
        path: jobApi,
        method: "DELETE",
        csrfToken: "1",
        idempotencyKey: undefined,
        status: 409,
      },
    ]);
    expect(database.jobs.deletionProtection(jobId)?.code).toBe(
      "FINAL_VERSION_PROTECTED",
    );
    expect(errors).toEqual([]);
    expect(await error.textContent()).toContain(
      "このジョブを削除する前に、プロジェクトの最終版の指定を解除してください。",
    );
    expect(await guide.getAttribute("href")).toBe(
      "/ja/docs/cli/#project-final-version",
    );
    expect(page.url()).toBe(url);
    expect(database.jobs.get(jobId)?.status).toBe("succeeded");
  });

  it("replays a whole-Job retry after a lost response and shows the new Job result", async () => {
    const {
      page,
      api,
      database,
      jobId,
      jobApi,
      jobMutations,
      errors,
      url,
      detail,
    } = await openJob("queued");
    expect(
      await page
        .getByRole("button", { name: "もう一度変換", exact: true })
        .count(),
    ).toBe(0);
    const state = database.raw.prepare(
      "UPDATE jobs SET status=?,completed_at=? WHERE id=?",
    );
    state.run("failed", new Date().toISOString(), jobId);
    await detail.getByText("失敗", { exact: true }).waitFor();
    const retry = page.getByRole("button", {
      name: "もう一度変換",
      exact: true,
    });
    await openActions(page);
    await retry.waitFor();
    expect(
      await page.getByRole("button", { name: "中止", exact: true }).count(),
    ).toBe(0);

    type AcceptedRetry = { jobId: string; key: string };
    let acceptRetry: (value: AcceptedRetry) => void = () => {};
    const accepted = new Promise<AcceptedRetry>((resolve) => {
      acceptRetry = resolve;
    });
    let dropResponse = () => {};
    const responseHeld = new Promise<void>((resolve) => {
      dropResponse = resolve;
    });
    await page.route(
      new URL(`${jobApi}/retry`, url).href,
      async (route) => {
        const request = route.request();
        const headers = request.headers();
        const response = await api.app.request(request.url(), {
          method: request.method(),
          headers: { ...headers, ...assertion("user") },
          body: request.postData(),
        });
        expect(response.status).toBe(202);
        const key = headers["idempotency-key"];
        expect(key).toMatch(/^[a-f0-9-]{36}$/);
        expect(headers["x-csrf-token"]).toBe("1");
        const body = (await response.json()) as { jobId: string };
        acceptRetry({ jobId: body.jobId, key: key ?? "" });
        await responseHeld;
        await route.abort();
      },
      { times: 1 },
    );

    await retry.click();
    let created: AcceptedRetry;
    try {
      created = await accepted;
      expect(await retry.isDisabled()).toBe(true);
      await retry.evaluate((button: HTMLButtonElement) => button.click());
      expect(
        await page
          .getByRole("button", { name: "削除", exact: true })
          .isDisabled(),
      ).toBe(true);
      expect(jobMutations).toEqual([]);
    } finally {
      dropResponse();
    }
    await page.locator("#app-error summary").waitFor();
    const alert = page.locator("#app-error");
    expect(await alert.innerText()).toContain(
      "通信を確認して、もう一度お試しください。",
    );
    expect(await alert.innerText()).not.toMatch(
      /Failed to fetch|Load failed|NetworkError/,
    );
    expect(
      await alert.evaluate((el) => getComputedStyle(el).borderTopWidth),
    ).toBe("0px");
    expect(
      await alert
        .locator(":scope > .notice")
        .evaluate((el) => getComputedStyle(el).borderTopWidth),
    ).toBe("1px");
    expect(await retry.isEnabled()).toBe(true);
    expect(page.url()).toBe(url);

    await retry.click();
    await page.waitForURL(new URL(`/app/jobs/${created.jobId}/`, url).href);
    await detail
      .locator(".meta")
      .getByText("待機中", { exact: true })
      .waitFor();
    const original = detail.locator(".meta").getByRole("link", {
      name: appCatalog("ja").conversionResult,
      exact: true,
    });
    expect(await detail.locator(".meta").innerText()).not.toContain(jobId);
    expect(await original.getAttribute("href")).toBe(`/app/jobs/${jobId}/`);
    expect(jobMutations).toEqual([
      {
        path: `${jobApi}/retry`,
        method: "POST",
        csrfToken: "1",
        idempotencyKey: created.key,
        status: 200,
      },
    ]);
    const source = database.jobs.get(jobId);
    expect(database.jobs.get(created.jobId)).toMatchObject({
      status: "queued",
      retry_of_job_id: jobId,
      user_id: source?.user_id,
      source_id: source?.source_id,
      project_revision_id: source?.project_revision_id,
      outputs_json: source?.outputs_json,
      engine: source?.engine,
      entrypoint: source?.entrypoint,
    });
    expect(source?.status).toBe("failed");
    expect(database.jobs.listOwned("user_one")).toHaveLength(2);
    state.run("succeeded", new Date().toISOString(), created.jobId);
    await detail.getByText("成功", { exact: true }).waitFor();
    expect(
      await detail
        .getByRole("button", { name: "PDFを保存", exact: true })
        .isEnabled(),
    ).toBe(true);
    expect(errors).toEqual([]);
  });

  it.each(["no source", "expired source", "read only"] as const)(
    "hides whole-Job retry for an owned terminal Job with %s",
    async (eligibility) => {
      const { page, database, jobId, jobApi, jobMutations, detail, errors } =
        await openJob("failed", "user", eligibility);
      expect(await detail.getByText("失敗", { exact: true }).isVisible()).toBe(
        true,
      );
      expect(
        await page
          .getByRole("button", { name: "もう一度変換", exact: true })
          .count(),
      ).toBe(0);
      const denied = await page.evaluate(async (path) => {
        const response = await fetch(path, {
          method: "POST",
          headers: {
            "X-CSRF-Token": "1",
            "Idempotency-Key": crypto.randomUUID(),
          },
        });
        return {
          status: response.status,
          body: (await response.json()) as unknown,
        };
      }, `${jobApi}/retry`);
      expect(denied).toMatchObject(
        eligibility === "read only"
          ? { status: 403, body: { error: { code: "JOB_IDENTITY_REVOKED" } } }
          : { status: 410, body: { error: { code: "SOURCE_EXPIRED" } } },
      );
      expect(jobMutations).toHaveLength(1);
      expect(database.jobs.listOwned("user_one").map((job) => job.id)).toEqual([
        jobId,
      ]);
      expect(errors).toEqual([]);
    },
  );

  it.each([
    ["queued", "POST", "/cancel"],
    ["succeeded", "DELETE", ""],
    ["failed", "POST", "/retry"],
  ] as const)(
    "denies %s Job access and %s %s to a different owner",
    async (status, method, suffix) => {
      const { page, errors, database, jobApi, jobMutations } = await openJob(
        status,
        "other",
      );
      const rows = () =>
        database.raw.prepare("SELECT * FROM jobs ORDER BY id").all();
      const before = rows();

      const error = page.locator("#app-error");
      await error.locator("summary").waitFor();
      await error.locator("summary").click();
      await error
        .locator("code")
        .filter({ hasText: "JOB_NOT_FOUND:" })
        .waitFor();
      for (const name of ["中止", "削除", "もう一度変換"])
        expect(
          await page.getByRole("button", { name, exact: true }).count(),
        ).toBe(0);

      const path = jobApi + suffix;
      const denied = await page.evaluate(
        async ({ path, method }) => {
          const response = await fetch(path, {
            method,
            headers: {
              "X-CSRF-Token": "1",
              "Content-Type": "application/json",
              "Idempotency-Key": crypto.randomUUID(),
            },
            body: method === "POST" ? "{}" : null,
          });
          return {
            status: response.status,
            body: (await response.json()) as unknown,
          };
        },
        { path, method },
      );
      expect(denied).toMatchObject({
        status: 404,
        body: { error: { code: "JOB_NOT_FOUND" } },
      });
      expect(jobMutations).toMatchObject([
        { path, method, csrfToken: "1", status: 404 },
      ]);
      expect(rows()).toEqual(before);
      expect(errors).toEqual([]);
    },
  );
});

describe("Independent Source upload", () => {
  it("checks the uploaded Source with explicit choices and clears findings on changes", async ({
    annotate,
  }) => {
    const { page, state, errors } = await fixture(undefined, "en");
    await page.setViewportSize({ width: 390, height: 844 });
    const calls: unknown[] = [];
    await page.route("**/app/api/v1/fonts?*", (route) =>
      route.fulfill({ json: fontPage }),
    );
    await page.route("**/app/api/v1/fonts/check", async (route) => {
      const request = route.request();
      calls.push([
        request.method(),
        request.headers()["x-csrf-token"],
        request.postDataJSON(),
      ]);
      await route.fulfill({ json: fontCheckFixture() });
    });
    await page.locator("#app-files").setInputFiles(tex("local.tex"));
    await ready(page);
    await page.locator("#app-render-options > summary").click();
    await page.locator("#app-render-fonts summary").click();
    const choice = page.locator("#app-render-fonts input").first();
    await choice.check();
    await page.locator("#app-upload-source").click();
    const panel = page.locator(".font-check");
    const sample = panel.locator("input");
    await sample.fill("A字e\u0301");
    expect(calls).toEqual([]);
    await panel.getByRole("button", { name: "Check fonts" }).click();
    await panel.getByText(/U\+5B57/).waitFor();
    expect(calls).toEqual([
      [
        "POST",
        "test-csrf",
        {
          sourceId: "source_" + "1".padStart(32, "0"),
          entrypoint: "main.tex",
          engine: "lualatex",
          fontIds: [own.id],
          diagnosis: { characters: "A字e\u0301" },
        },
      ],
    ]);
    expect(await panel.innerText()).toContain("U+0065, U+0301");
    expect(await panel.innerText()).toContain("unicode-math");
    if (process.env.CI)
      await annotate("Uploaded Source font check, phone", {
        contentType: "image/png",
        body: await panel.screenshot(),
      });
    expect(await choice.isChecked()).toBe(true);
    await choice.uncheck();
    expect(await panel.locator("[role=status]").textContent()).toBe("");
    expect(state.requests).toEqual([]);
    expect(state.projects).toEqual([]);
    expect(errors).toEqual([]);
  });
  it.each(["ja", "en"] as const)(
    "explains only attempts to exceed the sample limit in %s",
    async (locale) => {
      const { page, errors } = await fixture(undefined, locale);
      const labels = appCatalog(locale);
      const sent: unknown[] = [];
      await page.route("**/app/api/v1/fonts/check", (route) => {
        sent.push(route.request().postDataJSON());
        return route.fulfill({
          json: { ...fontCheckFixture(), diagnosis: undefined },
        });
      });
      await page.goto(
        new URL("/app/sources/source_" + "e".repeat(32) + "/", page.url()).href,
      );
      const panel = page.locator(".font-check");
      const sample = panel.getByRole("textbox", {
        name: labels.fontSample,
        exact: true,
      });
      const status = panel.locator(":scope > [role=status]");
      const full = "😀".repeat(16);
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 850 });
        await sample.fill(full);
        expect(await sample.inputValue()).toBe(full);
        await sample.press("Tab");
        expect(await sample.getAttribute("maxlength")).toBe("32");
        expect(await panel.innerText()).not.toMatch(/UTF-16|Runtime|32/);
        await sample.press("End");
        expect(await status.textContent()).toBe("");
        await sample.press("a");
        expect(await sample.inputValue()).toBe(full);
        expect(await status.textContent()).toBe(labels.fontSampleLimit);
        await checkTextReflow(panel);
        await sample.selectText();
        await sample.press("b");
        expect(await sample.inputValue()).toBe("b");
        expect(await status.textContent()).toBe("");
      }
      await sample.fill("a");
      await sample.press("End");
      await page.keyboard.insertText(full);
      expect(await sample.inputValue()).toBe("a");
      expect(await status.innerText()).toBe(labels.fontSampleLimit);
      const fits = "😀".repeat(15);
      await page.keyboard.insertText(fits);
      expect(await sample.inputValue()).toBe("a" + fits);
      expect(await status.textContent()).toBe("");
      await sample.press("b");
      expect(await sample.inputValue()).toBe("a" + fits + "b");
      expect(await status.textContent()).toBe("");
      await sample.press("Shift+ArrowLeft");
      await page.keyboard.insertText("😀");
      expect(await sample.inputValue()).toBe("a" + fits + "b");
      expect(await status.innerText()).toBe(labels.fontSampleLimit);
      await sample.press("c");
      expect(await sample.inputValue()).toBe("a" + fits + "c");
      expect(await status.textContent()).toBe("");
      expect(sent).toEqual([]);
      await sample.fill(full);
      await sample.press("Enter");
      await expect
        .poll(() => status.innerText())
        .toContain(labels.fontNoDiagnosis);
      expect(sent).toEqual([
        expect.objectContaining({ diagnosis: { characters: full } }),
      ]);
      expect(errors).toEqual([]);
    },
  );
  it.each(displayLocales)(
    "renders Source font findings without private review in %s",
    async (locale) => {
      const { page, errors } = await fixture(undefined, locale);
      const t = appCatalog(locale);
      await page.setViewportSize({ width: 320, height: 844 });
      await page.route("**/app/api/v1/fonts/check", (route) =>
        route.fulfill({ json: fontCheckFixture() }),
      );
      await page.goto(
        new URL("/app/sources/source_" + "e".repeat(32) + "/", page.url()).href,
      );
      const panel = page.locator(".font-check");
      await panel
        .getByRole("textbox", { name: t.fontSample })
        .fill("A字e\u0301");
      await panel
        .getByRole("button", { name: t.checkFonts, exact: true })
        .click();
      const findings = panel.locator(":scope > [role=status]");
      await findings.getByText(/U\+5B57/).waitFor();
      const text = await findings.innerText();
      expect(text).not.toMatch(/font_[a-f0-9]{32}/);
      for (const label of [
        t.fontCheckLimits,
        t.fontChecked.replace("{count}", "2"),
        t.fontMissingGlyphs,
        t.fontChoose,
        t.fontTexAdvice,
        "unicode-math",
        "U+0065, U+0301",
      ])
        expect(text).toContain(label);
      expect(await findings.locator("button,section").count()).toBe(0);
      expect(await findings.locator('a[href="/app/fonts/"]').count()).toBe(1);
      await checkTextReflow(panel);
      expect(errors).toEqual([]);
    },
  );
  it("drops stale results and keeps errors, samples and names out of links and stored data", async () => {
    const { page, errors } = await fixture(undefined, "en");
    const sourceId = "source_" + "e".repeat(32);
    await page.goto(new URL("/app/sources/" + sourceId + "/", page.url()).href);
    const panel = page.locator(".font-check");
    const sample = panel.getByRole("textbox", {
      name: appCatalog("en").fontSample,
      exact: true,
    });
    const button = panel.getByRole("button", { name: "Check fonts" });
    const status = panel.locator(":scope > [role=status]");
    const calls: unknown[] = [];
    const gate = holdResponse();
    await page.route("**/app/api/v1/fonts/check", async (route) => {
      calls.push(route.request().postDataJSON());
      if (calls.length === 1) {
        await gate.wait;
        await route.fulfill({ json: fontCheckFixture() }).catch(() => {});
      } else if (calls.length === 2)
        await route.fulfill({
          status: 403,
          json: { error: { message: "private-error" } },
        });
      else
        await route.fulfill({
          json: { ...fontCheckFixture(), diagnosis: undefined },
        });
    });
    await sample.fill("A字e\u0301");
    await button.click();
    await expect.poll(() => calls.length).toBe(1);
    await sample.fill("private-sample");
    await button.click();
    await expect.poll(() => status.innerText()).toBe("Unavailable");
    gate.release();
    await sample.fill("");
    await button.click();
    await expect.poll(() => status.innerText()).toContain("no diagnosis");
    expect(calls[2]).toEqual({
      sourceId,
      entrypoint: "main.tex",
      engine: "lualatex",
      diagnosis: {},
    });
    expect(await panel.innerText()).not.toMatch(
      /private-error|Sample Bold|unicode-math/,
    );
    const path = "/app/api/v1/sources/" + sourceId;
    await page.route("**" + path, (route) =>
      route.fulfill({
        json: { availability: "expired", paths: [], expiresAt },
      }),
    );
    await triggerRefreshAndWaitForBody(page, path, "visibilitychange");
    await panel.waitFor({ state: "detached" });
    expect(
      await page.evaluate(() =>
        JSON.stringify([
          location.href,
          localStorage,
          sessionStorage,
          Array.from(document.links, (a) => a.href),
        ]),
      ),
    ).not.toMatch(/private-sample|private-error|unicode-math/);
    expect(errors).toEqual([]);
  });
  it("uploads one ZIP without selecting an entrypoint or creating a Project or Job", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    const archive = Buffer.from(
      zipStoredFiles(
        ["a.tex", "b.tex"].map((name) => ({ name, bytes: Buffer.from(name) })),
      ),
    );
    await page.locator("#app-files").setInputFiles({
      name: "input.zip",
      mimeType: "application/zip",
      buffer: archive,
    });
    const upload = page.getByRole("button", {
      name: "Upload without converting",
    });
    await upload.waitFor();
    expect(await start(page).isDisabled()).toBe(true);
    await upload.press("Enter");
    await page
      .locator("#app-render-results a[href^='/app/sources/']")
      .waitFor();
    expect(state.uploads).toEqual([archive]);
    expect(state.projects).toEqual([]);
    expect(state.requests).toEqual([]);
    expect(errors).toEqual([]);
  });
  it("can retry a failed folder upload and keeps nested paths", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    const folder = await mkdtemp(join(tmpdir(), "source-only-"));
    try {
      await mkdir(join(folder, "parts"));
      await writeFile(join(folder, "parts", "first.tex"), "text");
      await writeFile(join(folder, "build.aux"), "excluded");
      await page.locator("#app-directory").setInputFiles(folder);
      const upload = page.locator("#app-upload-source");
      state.sourceError = true;
      await upload.click();
      await expect
        .poll(() => page.locator("#app-error").textContent())
        .not.toBe("");
      state.sourceError = false;
      await upload.click();
      await page
        .locator("#app-render-results a[href^='/app/sources/']")
        .waitFor();
      expect(
        inspectZipCandidates(state.uploads[0] ?? Buffer.alloc(0)),
      ).toMatchObject({ files: 1, texFiles: ["parts/first.tex"] });
      expect(state.projects).toEqual([]);
      expect(state.requests).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe("Missing file warnings before upload", () => {
  it("adds a chapter at the referenced path and checks its own references", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    await page
      .locator("#app-files")
      .setInputFiles(tex("paper.tex", "Title\n\\input{sections/first}"));
    const notice = page.locator("#app-missing-files");
    const add = notice.getByRole("button", {
      name: /Add file sections\/first.tex/,
    });
    await add.waitFor();
    expect(await notice.textContent()).toContain("paper.tex, line 2");
    expect(await notice.getAttribute("role")).toBe("status");
    expect(
      cssPixels((await add.boundingBox())?.height ?? 0),
    ).toBeGreaterThanOrEqual(36);
    await page.setViewportSize({ width: 390, height: 800 });
    expect(
      cssPixels((await add.boundingBox())?.height ?? 0),
    ).toBeGreaterThanOrEqual(44);
    expect(state.sources).toEqual([]);
    const chooser = page.waitForEvent("filechooser");
    await add.press("Enter");
    await (await chooser).setFiles(tex("first.tex", "\\bibliography{refs}"));
    await expect.poll(() => notice.textContent()).toContain("refs.bib");
    expect(await notice.textContent()).toContain("sections/first.tex, line 1");
    expect(state.sources).toEqual([]);
    await start(page).click();
    await finish(page);
    const bytes = state.uploads[0];
    if (!bytes) throw new Error("Expected one upload");
    expect(inspectZipCandidates(bytes).texFiles).toContain(
      "sections/first.tex",
    );
    expect(errors).toEqual([]);
  });

  it("keeps the selected ZIP entrypoint and adds a graphic under graphicspath", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    const bytes = zipStoredFiles([
      { name: "one.tex", bytes: Buffer.from("\\input{missing}") },
      {
        name: "two.tex",
        bytes: Buffer.from("\\graphicspath{{art/}}\\includegraphics{plot}"),
      },
    ]);
    await page.locator("#app-files").setInputFiles({
      name: "report.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(bytes),
    });
    const notice = page.locator("#app-missing-files");
    const first = page.getByRole("checkbox", { name: "one.tex" });
    await first.check();
    await expect.poll(() => notice.textContent()).toContain("missing.tex");
    await first.uncheck();
    await page.getByRole("checkbox", { name: "two.tex" }).check();
    await expect.poll(() => notice.textContent()).toContain("art/plot");
    expect(await notice.textContent()).not.toContain("missing.tex");
    const chooser = page.waitForEvent("filechooser");
    await notice.getByRole("button", { name: /Add file/ }).click();
    await (await chooser).setFiles(tex("plot.png"));
    await expect.poll(() => notice.textContent()).toBe("");
    await start(page).click();
    await finish(page);
    const uploaded = state.uploads[0];
    if (!uploaded) throw new Error("Expected one upload");
    expect(uploaded.includes("art/plot.png")).toBe(true);
    const before = inspectSourceZip(bytes, DEFAULT_RESOURCE_LIMITS);
    const after = inspectSourceZip(uploaded, DEFAULT_RESOURCE_LIMITS);
    expect(after.records.subarray(0, before.records.length)).toEqual(
      Buffer.from(before.records),
    );
    expect(after.directory.subarray(0, before.directory.length)).toEqual(
      Buffer.from(before.directory),
    );
    expect(state.requests.map(({ body }) => body.entrypoint)).toEqual([
      "two.tex",
    ]);
    expect(errors).toEqual([]);
  });

  it("ignores the completion of an earlier check after reselection", async () => {
    const { page, errors } = await fixture(undefined, "en");
    // Hold the first decompression after the selection is already usable.
    await page.evaluate(() => {
      const original = DecompressionStream;
      window.DecompressionStream = class extends original {
        constructor(format: CompressionFormat) {
          super(format);
          window.DecompressionStream = original;
          const gate = new TransformStream<Uint8Array, Uint8Array>({
            async transform(chunk, controller) {
              await new Promise<void>((resolve) =>
                Object.assign(window, { resumeScan: resolve }),
              );
              controller.enqueue(chunk);
            },
          });
          Object.defineProperty(this, "readable", {
            value: this.readable.pipeThrough(gate),
          });
        }
      };
    });
    const files = page.locator("#app-files");
    await files.setInputFiles(tex("old.tex", "\\input{old-part}"));
    await page.waitForFunction(() => "resumeScan" in window);
    await ready(page);
    await files.setInputFiles(tex("new.tex", "\\input{new-part}"));
    const notice = page.locator("#app-missing-files");
    await expect.poll(() => notice.textContent()).toContain("new-part.tex");
    await page.evaluate(async () => {
      (window as unknown as { resumeScan: () => void }).resumeScan();
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    });
    expect(await notice.textContent()).toContain("new-part.tex");
    expect(errors).toEqual([]);
  });

  it("keeps queued jobs on the submitted archive when a file is added", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    const files = ["a.tex", "b.tex", "c.tex", "d.tex"].map((name) =>
      tex(name, name === "d.tex" ? "\\input{chapter}" : name),
    );
    await page.locator("#app-files").setInputFiles(files);
    const notice = page.locator("#app-missing-files");
    await expect.poll(() => notice.textContent()).toContain("chapter.tex");
    let release = () => {};
    state.sourceGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await start(page).click();
      await expect.poll(() => state.sources.length).toBe(3);
      await checkScreenSpacing(page);
      const chooser = page.waitForEvent("filechooser");
      await notice.getByRole("button", { name: /Add file/ }).click();
      await (await chooser).setFiles(tex("chapter.tex"));
      await page
        .locator("#app-render-form #app-file-added", { hasText: "chapter.tex" })
        .waitFor();
      await checkScreenSpacing(page);
      await expect.poll(() => notice.textContent()).toBe("");
    } finally {
      release();
    }
    await finish(page);
    expect(state.uploads).toHaveLength(4);
    expect(
      state.uploads.every((bytes) => inspectZipCandidates(bytes).files === 1),
    ).toBe(true);
    await start(page).click();
    await finish(page);
    expect(
      state.uploads
        .slice(4)
        .filter((bytes) => inspectZipCandidates(bytes).files === 2),
    ).toEqual([
      Buffer.from(
        zipSourceFiles([
          { name: "main.tex", bytes: Buffer.from("\\input{chapter}") },
          { name: "chapter.tex", bytes: Buffer.from("chapter.tex") },
        ]),
      ),
    ]);
    expect(errors).toEqual([]);
  });

  it("offers every missing file, including those after the first five", async () => {
    const { page, errors } = await fixture(undefined, "en");
    const names = ["one", "two", "three", "four", "five", "six"];
    await page
      .locator("#app-files")
      .setInputFiles(
        tex("main.tex", names.map((name) => `\\input{${name}}`).join("\n")),
      );
    const notice = page.locator("#app-missing-files");
    await expect.poll(() => notice.textContent()).toContain("1 more");
    const last = notice.getByRole("button", { name: /six\.tex/ });
    expect(await last.count()).toBe(0);
    await notice.locator("summary").click();
    const chooser = page.waitForEvent("filechooser");
    await last.click();
    await (await chooser).setFiles(tex("six.tex"));
    // The old notice is cleared before the replacement archive is scanned.
    await expect
      .poll(() => notice.locator("li code").allTextContents())
      .toEqual(names.slice(0, 5).map((name) => name + ".tex"));
    expect(await notice.textContent()).not.toContain("six.tex");
    expect(await notice.getByRole("button").count()).toBe(5);
    expect(errors).toEqual([]);
  });

  it("cannot start converting while a file is being added", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    await page
      .locator("#app-files")
      .setInputFiles([tex("one.tex", "\\input{part}"), tex("two.tex")]);
    const notice = page.locator("#app-missing-files");
    const chooser = page.waitForEvent("filechooser");
    await notice.getByRole("button", { name: /Add file/ }).click();
    // The packer reads slices, which are not covered by delayed File reads.
    await page.evaluate(() => {
      const original = Object.getOwnPropertyDescriptor(
        Blob.prototype,
        "arrayBuffer",
      );
      if (!original) throw new Error("Expected arrayBuffer");
      Blob.prototype.arrayBuffer = async function () {
        Object.defineProperty(Blob.prototype, "arrayBuffer", original);
        await new Promise<void>((resolve) =>
          Object.assign(window, { resumeRead: resolve }),
        );
        return this.arrayBuffer();
      };
    });
    await (await chooser).setFiles(tex("part.tex"));
    await page.waitForFunction(() => "resumeRead" in window);
    expect(await start(page).isDisabled()).toBe(true);
    const choices = page.locator(
      "#app-entrypoints input, #app-file-mode input",
    );
    expect(
      await choices.evaluateAll((inputs) =>
        inputs.map((input) => (input as HTMLInputElement).disabled),
      ),
    ).toEqual([true, true, true, true]);
    await page.evaluate(() =>
      (window as unknown as { resumeRead: () => void }).resumeRead(),
    );
    await ready(page);
    expect(
      await start(page).evaluate((button) => button === document.activeElement),
    ).toBe(true);
    await start(page).click();
    await finish(page);
    expect(
      state.uploads
        .map((bytes) => inspectZipCandidates(bytes).files)
        .sort()
        .reverse(),
    ).toEqual([2, 1]);
    expect(errors).toEqual([]);
  });

  it("names a folder with another spelling instead of offering an addition", async () => {
    const { page, errors } = await fixture(undefined, "en");
    await page.locator("#app-files").setInputFiles({
      name: "report.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(
        zipStoredFiles([
          {
            name: "main.tex",
            bytes: Buffer.from("\\includegraphics{images/plot}"),
          },
          { name: "Images/plot.png", bytes: Buffer.from("image") },
        ]),
      ),
    });
    const notice = page.locator("#app-missing-files");
    await expect
      .poll(() => notice.textContent())
      .toContain("Same name at Images/");
    expect(await notice.textContent()).toContain("images/plot");
    expect(await notice.getByRole("button", { name: /Add file/ }).count()).toBe(
      0,
    );
    expect(errors).toEqual([]);
  });

  it("ignores a file chosen for an earlier selection", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    const input = page.locator("#app-files");
    const notice = page.locator("#app-missing-files");
    await input.setInputFiles(tex("old.tex", "\\input{first}"));
    const chooser = page.waitForEvent("filechooser");
    await notice.getByRole("button", { name: /Add file/ }).click();
    const picker = await chooser;
    const next = tex("next.tex", "\\input{second}");
    await input.setInputFiles(next);
    await expect.poll(() => notice.textContent()).toContain("second.tex");
    await picker.setFiles(tex("first.tex"));
    await start(page).click();
    await finish(page);
    expect(state.uploads).toEqual([Buffer.from(zipSingleTex(next.buffer))]);
    expect(await notice.textContent()).toContain("second.tex");
    expect(errors).toEqual([]);
  });

  it("keeps the combined byte limit for separate documents", async () => {
    const { page, state, errors } = await fixture(
      undefined,
      "en",
      effectiveResourceLimits({ maxExtractedBytes: 32 }),
    );
    await page
      .locator("#app-files")
      .setInputFiles([
        tex("first.tex", "\\input{part}"),
        tex("second.tex", "1234567890"),
      ]);
    const notice = page.locator("#app-missing-files");
    const chooser = page.waitForEvent("filechooser");
    await notice.getByRole("button", { name: /Add file/ }).click();
    await (await chooser).setFiles(tex("part.tex", "12345678901"));
    await expect.poll(() => notice.textContent()).toContain("32 B");
    expect(await start(page).isEnabled()).toBe(true);
    expect(state.sources).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("preserves omitted folder entries and recovers from an invalid addition", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    const folder = await mkdtemp(join(tmpdir(), "render-folder-"));
    try {
      await writeFile(join(folder, "main.tex"), "\\input{chapters/first}");
      await writeFile(join(folder, "old.aux"), "ignored");
      await page.locator("#app-directory").setInputFiles(folder);
      const notice = page.locator("#app-missing-files");
      const add = async (name: string) => {
        const chooser = page.waitForEvent("filechooser");
        await notice.getByRole("button", { name: /Add file/ }).click();
        await (await chooser).setFiles(tex(name));
      };
      await add("wrong.png");
      await expect.poll(() => notice.textContent()).toContain("wrong.png");
      expect(await start(page).isEnabled()).toBe(true);
      await add("first.tex");
      await expect.poll(() => notice.textContent()).toBe("");
      expect(
        await page.locator("#app-selection-files li").allTextContents(),
      ).toEqual(["chapters/first.tex", "main.tex", "old.aux"]);
      expect(state.sources).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("keeps the normal conversion error after warning about the same file", async () => {
    const { page, errors } = await fixture(undefined, "en");
    const message = "File 'absent.tex' not found.";
    await page.route(/\/api\/v1\/jobs\/job_[a-f0-9]{32}$/, async (route) => {
      await route.fulfill({
        json: {
          id: route.request().url().split("/").at(-1),
          status: "failed",
          artifacts: [],
          previews: [],
          retentionExpiresAt: null,
          errorCode: "COMPILE_ERROR",
          errorMessage: message,
        },
      });
    });
    await page
      .locator("#app-files")
      .setInputFiles(tex("main.tex", "\\input{absent}"));
    await expect
      .poll(() => page.locator("#app-missing-files").textContent())
      .toContain("absent.tex");
    await start(page).click();
    await finish(page);
    expect(
      await page.locator(".job-technical code.diagnostic").textContent(),
    ).toContain("COMPILE_ERROR\n" + message);
    expect(errors).toEqual([]);
  });

  it("limits the list and converts the unchanged selection despite a warning", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    const main = tex("main.tex", "\\bibliography{a,b,c,d,e,f}");
    const image = tex("image.png");
    await page.locator("#app-files").setInputFiles([main, image]);
    const notice = page.locator("#app-missing-files");
    await expect.poll(() => notice.textContent()).toContain("1 more");
    expect(await notice.getByRole("button").count()).toBe(5);
    expect(await start(page).textContent()).toBe("Convert to PDF");
    expect(state.sources).toEqual([]);
    await start(page).click();
    await finish(page);
    expect(state.uploads).toEqual([
      Buffer.from(
        zipSourceFiles([
          { name: main.name, bytes: main.buffer },
          { name: image.name, bytes: image.buffer },
        ]),
      ),
    ]);
    expect(errors).toEqual([]);
  });
});

describe("App render in the selected browser", () => {
  it.each([false, true])(
    "loads projects by keyboard with earlier markup: %s",
    async (earlier) => {
      const { page, errors } = await fixture(undefined, "en");
      if (earlier) {
        await page.route("**/app/", async (route) => {
          const html = await (
            await web.request("/app/", {
              headers: { "Accept-Language": "en" },
            })
          ).text();
          await route.fulfill({
            contentType: "text/html",
            body: html.replace(
              /<button [^>]*id="app-project-more".*?<\/span>/,
              "",
            ),
          });
        });
      }
      const cursors: (string | null)[] = [];
      await page.route("**/app/api/v1/projects**", async (route) => {
        const cursor = new URL(route.request().url()).searchParams.get(
          "cursor",
        );
        cursors.push(cursor);
        if (cursors.length === 2)
          return route.fulfill({
            status: 503,
            json: { message: "Unavailable" },
          });
        await route.fulfill({
          json: {
            items: cursor
              ? [{ id: "older", displayName: "Older" }]
              : [{ id: "recent", displayName: "Recent" }],
            hasMore: !cursor,
            nextCursor: cursor ? null : "next",
          },
        });
      });
      await page.reload();
      await page.locator("#app-files").setInputFiles(tex("main.tex"));
      await page.locator("#app-render-options > summary").click();
      const select = page.locator("#app-project-select");
      await select.selectOption("recent");
      expect(cursors).toEqual([null]);
      const more = page.getByRole("button", { name: "Load more projects" });
      const status = page.locator("#app-project-count");
      const alert = page.locator("#app-error");
      await alert.evaluate((node) => {
        node.textContent = "Other message";
      });
      await more.press("Enter");
      await expect
        .poll(() => status.textContent())
        .toContain("Could not complete the operation.");
      expect(await alert.textContent()).toBe("Other message");
      await more.press("Enter");
      await expect.poll(() => status.textContent()).toBe("");
      expect(await select.locator("option").count()).toBe(3);
      expect(cursors).toEqual([null, "next", "next"]);
      expect(await select.inputValue()).toBe("recent");
      expect(
        await select.evaluate((node) => node === document.activeElement),
      ).toBe(true);
      expect(await alert.textContent()).toBe("Other message");
      expect(errors).toEqual([]);
    },
  );

  it.each([
    [false, "Les fichiers sélectionnés ne contiennent aucun document TeX."],
    [true, "L'archive ZIP ne doit pas dépasser 1 KiB."],
  ] as const)(
    "clears the French ZIP alert after reselection (oversized=%s)",
    async (oversized, message) => {
      const { page, state, errors } = await fixture(
        undefined,
        "fr",
        effectiveResourceLimits({ maxUploadBytes: 1024 }),
      );
      const files = page.locator("#app-files");
      const error = page.getByRole("alert").and(page.locator("#app-error"));
      const rejected = oversized
        ? Buffer.from(
            zipStoredFiles([{ name: "main.tex", bytes: Buffer.alloc(1024) }]),
          )
        : await zip(["README.md"]);
      await files.setInputFiles({
        name: "rejected.zip",
        mimeType: "application/zip",
        buffer: rejected,
      });
      await expect.poll(() => error.textContent()).toContain(message);
      if (oversized)
        expect(await error.locator("details code").textContent()).toBe(message);
      expect(await start(page).isDisabled()).toBe(true);
      expect(state.sources).toHaveLength(0);

      await files.setInputFiles({
        name: "valid.zip",
        mimeType: "application/zip",
        buffer: await zip(["main.tex"]),
      });
      await ready(page);
      expect(await error.textContent()).toBe("");
      expect(errors).toEqual([]);
    },
  );

  it("keeps a newer conversion alert when reselecting after an inspection failure", async () => {
    const { page, state, errors } = await fixture();
    const files = page.locator("#app-files");
    const error = page.locator("#app-error");
    let release = () => {};
    state.sourceGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.sourceError = true;
    try {
      await files.setInputFiles(tex("submitted.tex"));
      await ready(page);
      await start(page).click();
      await expect.poll(() => state.sources.length).toBe(1);
      await files.setInputFiles(tex("README.md"));
      await expect.poll(() => error.textContent()).toContain("TeX");
    } finally {
      release();
    }
    await expect.poll(() => error.textContent()).toContain("SOURCE_NOT_READY");
    const conversionAlert = await error.textContent();

    await files.setInputFiles(tex("replacement.tex"));
    await ready(page);
    expect(await error.textContent()).toBe(conversionAlert);
    expect(errors).toEqual([]);
  });

  it.each(["tex", "zip"])(
    "inspects the %s selected before session initialization completes",
    async (kind) => {
      const file =
        kind === "tex"
          ? tex("early.tex")
          : {
              name: "early.zip",
              mimeType: "application/zip",
              buffer: await zip(["main.tex"]),
            };
      const { page, state, errors } = await fixture(async (page) => {
        await page.locator("#app-files").setInputFiles(file);
        expect(await start(page).isDisabled()).toBe(true);
      });
      await ready(page);
      await start(page).click();
      await finish(page);
      expect(state.requests).toHaveLength(1);
      expect(state.requests[0]?.body.originalFilename).toBe(file.name);
      expect(errors).toEqual([]);
    },
  );
  it("reports an unsupported file selected before session initialization completes", async () => {
    const { page, state, errors } = await fixture(async (page) => {
      await page.locator("#app-files").setInputFiles(tex("README.md"));
    });
    await expect
      .poll(() => page.locator("#app-error").textContent())
      .toContain("TeX");
    expect(await start(page).isDisabled()).toBe(true);
    expect(state.sources).toHaveLength(0);
    expect(errors).toEqual([]);
  });
  it("keeps a selection cleared before session initialization empty", async () => {
    const { page, state, errors } = await fixture(async (page) => {
      await page.locator("#app-files").setInputFiles(tex("cleared.tex"));
      await page.locator("#app-files").setInputFiles([]);
    });
    expect(await start(page).isDisabled()).toBe(true);
    expect(state.sources).toHaveLength(0);
    expect(errors).toEqual([]);
  });
  it.each([false, true])(
    "requests only the selected missing PNG, retries pending generation and verifies SHA before display: mismatch=%s",
    async (mismatch) => {
      const { page, state, errors } = await fixture();
      state.lazyPages = 3;
      state.previewPending = 1;
      state.previewDigestMismatch = mismatch;
      await page.locator("#app-files").setInputFiles(tex("lazy.tex"));
      await ready(page);
      await start(page).click();
      await finish(page);
      const select = page.getByLabel("プレビューのページ");
      await expect.poll(() => select.count()).toBe(1);
      expect(state.previewCalls).toEqual([]);
      const timers = await holdLongTimers(page, 2000);
      await select.selectOption("3");
      await expect.poll(async () => (await timers.delays()).at(-1)).toBe(2000);
      expect(state.previewCalls).toEqual([3]);
      await timers.endLast();
      await expect.poll(() => state.previewCalls.length).toBe(2);
      expect(state.previewCalls).toEqual([3, 3]);
      if (mismatch) {
        await expect
          .poll(() => page.locator("#app-error").textContent())
          .toContain("SHA-256");
        expect(await page.locator(".sheet img").isHidden()).toBe(true);
      } else {
        await page.locator(".sheet img").waitFor();
        expect(await page.locator("#app-error").textContent()).toBe("");
      }
      expect(state.previewCalls).toEqual([3, 3]);
      expect(state.requests).toHaveLength(1);
      expect(errors).toEqual([]);
    },
  );
  it.each(["button", "Escape"])(
    "aborts a pending PNG save on %s and ignores a late reply",
    async (close) => {
      const { page, state, errors } = await fixture();
      state.staged = true;
      state.lazyPages = 3;
      const id = "job_" + "1".padStart(32, "0");
      await page.addInitScript(() => {
        const original = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          if (typeof input !== "string" || !input.includes(".png?dpi="))
            return original(input, init);
          const reply = await original(input, init);
          // Hold the completed response beyond cancellation.
          await new Promise<void>((release) => {
            Object.assign(window, {
              pngSignal: init?.signal,
              releasePng: release,
            });
          });
          return reply;
        };
        document.addEventListener(
          "click",
          (event) => {
            if (
              event.target instanceof HTMLAnchorElement &&
              event.target.download
            ) {
              event.preventDefault();
              document.documentElement.dataset.download = event.target.download;
            }
          },
          true,
        );
      });
      await page.route("**/previews/*.png?dpi=*", (route) =>
        route.fulfill({
          contentType: "image/png",
          body: previewPng,
          headers: { "X-Artifact-SHA256": previewSha },
        }),
      );
      await page.goto(new URL("/app/jobs/" + id + "/", page.url()).href);
      const settings = page.locator("#app-job-detail .png-size");
      const trigger = settings.locator(":scope > button");
      await trigger.click();
      const save = settings.locator("dialog .primary");
      await save.click();
      await page.waitForFunction(() => "releasePng" in window);
      if (close === "button")
        await settings.locator("dialog .foot button").first().click();
      else await page.keyboard.press("Escape");
      await trigger.click();
      expect(await save.isEnabled()).toBe(true);
      expect(
        await page.evaluate(() => {
          const { pngSignal, releasePng } = window as unknown as {
            pngSignal?: AbortSignal;
            releasePng: () => void;
          };
          releasePng();
          return pngSignal?.aborted;
        }),
      ).toBe(true);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          ),
      );
      expect(
        await page.locator("html").getAttribute("data-download"),
      ).toBeNull();
      expect(await settings.getByRole("status").textContent()).toBe("");
      expect(errors).toEqual([]);
    },
  );

  it("keeps waiting for a chosen-size PNG after twelve quick busy replies", async () => {
    const { page, state, errors } = await fixture();
    state.staged = true;
    state.lazyPages = 3;
    const id = "job_" + "1".padStart(32, "0");
    let calls = 0;
    await page.route("**/previews/*.png?dpi=*", (route) =>
      ++calls <= 12
        ? route.fulfill({
            status: 503,
            headers: { "Retry-After": calls === 1 ? "9" : "2" },
            json: { error: { code: "PREVIEW_BUSY" } },
          })
        : route.fulfill({
            contentType: "image/png",
            body: previewPng,
            headers: { "X-Artifact-SHA256": previewSha },
          }),
    );
    await page.goto(new URL("/app/jobs/" + id + "/", page.url()).href);
    const settings = page.locator("#app-job-detail .png-size");
    await settings.locator(":scope > button").click();
    const timers = await holdLongTimers(page);
    await timers.setHidden(true);
    await settings.locator("dialog .primary").click();
    for (let i = 0; i < 12; i++) {
      await expect.poll(async () => (await timers.delays()).length).toBe(i + 1);
      expect((await timers.delays()).at(-1)).toBe(
        i === 0 ? 9000 : i === 1 ? 4000 : 8000,
      );
      await timers.endLast();
    }
    await expect
      .poll(() => settings.getByRole("status").textContent())
      .toContain("保存しました");
    expect(calls).toBe(13);
    // An emergency stop is final even with time left for more retries.
    await page.route("**/previews/*.png?dpi=*", (route) =>
      route.fulfill({
        status: 503,
        headers: { "X-Renderer-Error": "LOCKDOWN" },
        json: { error: { code: "LOCKDOWN" } },
      }),
    );
    await settings.locator("dialog .primary").click();
    await expect
      .poll(() => settings.locator('[role="status"]').textContent())
      .toContain("HTTP 503");
    expect(errors).toEqual([]);
  });

  it("plans the selected page from the rotated PDF box and respects server limits before saving", async () => {
    const { page, state, errors } = await fixture();
    const requested: string[] = [];
    await page.route("**/app/api/v1/jobs/*/previews/*", (route) => {
      const url = new URL(route.request().url());
      if (!url.search) return route.fallback();
      requested.push(url.search);
      return route.fulfill({
        status: 409,
        json: { error: { code: "PREVIEW_VARIANT_LIMIT" } },
      });
    });
    state.staged = true;
    state.lazyPages = 4;
    state.previewMetadata = {
      previewLimits: {
        ...previewResolutionLimits,
        maxDpi: 300,
        maxEdgePixels: 4000,
        maxPixels: 9_000_000,
      },
      previewVariants: [
        {
          page: 2,
          resolution: { mode: "heightPx", value: 2101 },
          pixelWidth: 4202,
          pixelHeight: 2101,
        },
        {
          page: 3,
          resolution: { mode: "heightPx", value: 4200 },
          pixelWidth: 2000,
          pixelHeight: 4200,
        },
      ],
      previewPageSizes: [
        { width: 595.28, height: 841.89 },
        { width: 720, height: 360 },
        null,
        { width: 360000, height: 720 },
      ],
    };
    const id = "job_00000000000000000000000000000001";
    await page.goto(new URL(`/app/jobs/${id}/`, page.url()).href);
    const settings = page.locator("#app-job-detail .png-size");
    const open = settings.locator(":scope > button");
    const mode = settings.getByRole("combobox");
    const value = settings.getByRole("spinbutton");
    const save = settings.locator("dialog .primary");
    const lines = settings.locator("form p");
    async function discardAndOpenPage(number: string) {
      await page.keyboard.press("Escape");
      await page
        .getByRole("dialog", { name: "変更を破棄しますか？" })
        .getByRole("button", { name: "破棄する" })
        .click();
      await settings.getByRole("dialog").waitFor({ state: "hidden" });
      await page.getByLabel("プレビューのページ").selectOption(number);
      await open.click();
      expect(await mode.inputValue()).toBe("dpi");
      expect(await value.inputValue()).toBe("150");
    }
    await open.click();
    await value.fill("300");
    expect(await value.getAttribute("max")).toBe("300");
    await settings.getByText("予定寸法 2481 × 3508 px").waitFor();
    await discardAndOpenPage("2");
    await value.fill("300");
    await settings.getByText("予定寸法 3000 × 1500 px").waitFor();
    await mode.selectOption("heightPx");
    expect(await value.getAttribute("max")).toBe("4000");
    await value.fill("2100");
    const overLimit = [
      "予定寸法 4200 × 2100 px",
      "このページには大きすぎるサイズです。2000 px 以下を指定してください。",
    ];
    expect(await save.isDisabled()).toBe(true);
    expect(await lines.allTextContents()).toEqual(overLimit);
    expect(await settings.getByText("大きすぎる").count()).toBe(1);
    expect(await settings.getByRole("status").isVisible()).toBe(true);
    await settings
      .locator("form")
      .evaluate((form: HTMLFormElement) => form.requestSubmit());
    expect(await lines.allTextContents()).toEqual(overLimit);
    expect(await save.isDisabled()).toBe(true);
    expect(requested).toEqual([]);
    await value.fill("2101");
    expect(await lines.allTextContents()).toEqual([
      "予定寸法 4202 × 2101 px",
      "",
    ]);
    expect(await save.isEnabled()).toBe(true);
    await value.fill("2001");
    expect(await save.isDisabled()).toBe(true);
    await value.fill("2000");
    expect(await lines.allTextContents()).toEqual([
      "予定寸法 4000 × 2000 px",
      "",
    ]);
    expect(await save.isEnabled()).toBe(true);
    await value.fill("901");
    await settings.getByText("予定寸法 1802 × 901 px").waitFor();
    await discardAndOpenPage("4");
    // Even 1 DPI would exceed the edge limit. The default preview is exempt.
    expect(await save.isEnabled()).toBe(true);
    await value.fill("1");
    expect(await save.isDisabled()).toBe(true);
    expect(await lines.allTextContents()).toEqual([
      "予定寸法 5000 × 10 px",
      "この指定方法では上限内に収まりません。標準の解像度（150 DPI）をお試しください。",
    ]);
    await discardAndOpenPage("3");
    await mode.selectOption("heightPx");
    await value.fill("900");
    expect(await lines.allTextContents()).toEqual([
      "保存前にPNGの寸法を計算できません。指定したサイズで保存を試せます。",
      "",
    ]);
    expect(await save.isEnabled()).toBe(true);
    await value.fill("4200");
    await settings
      .getByText("予定寸法 2000 × 4200 px", { exact: true })
      .waitFor();
    expect(await save.isEnabled()).toBe(true);
    await save.click();
    await expect
      .poll(() => settings.getByRole("status").textContent())
      .toContain("上限に達しています");
    expect(requested).toEqual(["?heightPx=4200"]);
    expect(await save.isEnabled()).toBe(true);
    expect(errors).toEqual([]);
  });

  it("saves the selected page as a PNG in another size and explains refusals", async () => {
    const { page, state, errors } = await fixture();
    const id = "job_00000000000000000000000000000001";
    const width = previewPng.readUInt32BE(16),
      height = previewPng.readUInt32BE(20);
    const requested: string[] = [];
    const reply: { failure?: object; signedOut?: boolean } = {};
    await page.route("**/app/api/v1/jobs/*/previews/*", async (route) => {
      const url = new URL(route.request().url());
      if (!url.search) return route.fallback();
      requested.push(`${url.pathname.split("/").at(-1)}${url.search}`);
      if (requested.length === 1)
        await route.fulfill({
          status: 503,
          json: { error: { code: "PREVIEW_PENDING" } },
        });
      else if (reply.signedOut)
        await route.fulfill({
          status: 401,
          json: { error: { code: "UNAUTHENTICATED" } },
        });
      else if (reply.failure)
        await route.fulfill({ status: 409, json: { error: reply.failure } });
      else
        await route.fulfill({
          contentType: "image/png",
          body: previewPng,
          headers: { "X-Artifact-SHA256": previewSha },
        });
    });
    state.staged = true;
    state.lazyPages = 3;
    await page.goto(new URL(`/app/jobs/${id}/`, page.url()).href);
    const settings = page.locator("#app-job-detail .png-size");
    await page.getByLabel("プレビューのページ").selectOption("2");
    await settings.locator(":scope > button").click();
    const status = settings.getByRole("status");
    const save = settings.getByRole("dialog").getByRole("button", {
      name: "PNGを保存",
      exact: true,
    });
    expect(await settings.getByRole("spinbutton").inputValue()).toBe("150");
    await expect.poll(() => state.previewCalls).toEqual([2]);
    await settings.getByRole("combobox").selectOption("widthPx");
    const pixels = settings.getByRole("spinbutton");
    await settings
      .getByText(
        "保存前にPNGの寸法を計算できません。指定したサイズで保存を試せます。",
        { exact: true },
      )
      .waitFor();
    expect(await save.isEnabled()).toBe(true);
    await pixels.fill("8193");
    expect(await save.isDisabled()).toBe(true);
    await settings
      .locator("form")
      .evaluate((form: HTMLFormElement) => form.requestSubmit());
    expect(await status.textContent()).toBe(
      "1～8192 の整数を入力してください。",
    );
    expect(requested).toEqual([]);

    await pixels.fill(String(width));
    expect(await status.textContent()).toBe("");
    expect(await save.isEnabled()).toBe(true);
    const download = page.waitForEvent("download");
    await save.click();
    expect((await download).suggestedFilename()).toBe(
      `page-2-width-${width}.png`,
    );
    await expect
      .poll(() => status.textContent())
      .toBe(`2 ページを保存しました：${width} × ${height} px`);
    expect(requested).toEqual(Array(2).fill(`page-2.png?widthPx=${width}`));

    // A reply in another size is not saved as the requested one.
    await pixels.fill(String(width + 1));
    await save.click();
    await expect
      .poll(() => status.textContent())
      .toBe("PNGを取得できませんでした（HTTP 200）。");
    reply.failure = {
      code: "PREVIEW_FAILED",
      previewErrorCode: "PREVIEW_PIXEL_LIMIT",
    };
    await save.click();
    await expect
      .poll(() => status.textContent())
      .toBe(
        "このページには大きすぎるサイズです。小さいサイズを指定してください。",
      );
    await expect.poll(() => save.isEnabled()).toBe(true);
    expect(errors).toEqual([]);

    // Signing in must leave the size and selected page intact.
    await page.route("**/login/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "" }),
    );
    reply.signedOut = true;
    await save.click();
    const login = status.getByRole("link");
    await login.waitFor();
    expect(await login.getAttribute("target")).toBe("_blank");
    expect(await pixels.inputValue()).toBe(String(width + 1));
  });
  it.each([
    ["missing", 1, true, "1ページ目のプレビューがありません。"],
    ["failed", 3, true, "1ページ目のプレビューを生成できませんでした。"],
    ["failed", 3, false, "1ページ目のプレビューを生成できませんでした。"],
  ] as const)(
    "shows first-page preview %s on a %i-page Job (retryable: %s) and keeps the PDF available",
    async (recoveryState, pageCount, retryable, message) => {
      const { page, state, errors } = await fixture();
      const id = "job_00000000000000000000000000000001";
      state.staged = true;
      state.lazyPages = pageCount;
      state.previewPending = 1;
      state.previewRecovery = {
        page: 1,
        state: recoveryState,
        errorCode:
          recoveryState === "missing" ? null : "PREVIEW_CONVERSION_FAILED",
        retryable,
      };
      await page.goto(new URL(`/app/jobs/${id}/`, page.url()).href);

      const result = page.locator("#app-job-detail");
      const notice = result.getByRole("status").filter({ hasText: message });
      const pdf = result.getByRole("button", {
        name: "PDFを保存",
        exact: true,
      });
      const retry = result.getByRole("button", { name: "プレビューを再試行" });
      const preview = result.getByRole("button", {
        name: "プレビュー",
        exact: true,
      });
      await notice.waitFor();
      expect(await pdf.isEnabled()).toBe(true);
      expect(await preview.count()).toBe(0);
      expect(state.previewCalls).toEqual([]);

      if (retryable) {
        const timers = await holdLongTimers(page, 2000);
        const opened = page.waitForEvent("popup");
        await retry.click();
        const popup = await opened;
        pages.push(popup);
        const pending = result.getByRole("button", {
          name: "プレビュー生成を待っています…",
        });
        await pending.waitFor();
        expect(await pending.isDisabled()).toBe(true);
        expect(await pdf.isEnabled()).toBe(true);
        await expect.poll(timers.delays).toEqual([2000]);
        expect(state.previewCalls).toEqual([1]);
        await timers.endLast();

        await expect
          .poll(() => popup.url(), { timeout: 5_000 })
          .toMatch(/^blob:/);
        await preview.waitFor();
        expect(await notice.count()).toBe(0);
        expect(await retry.count()).toBe(0);
        expect(state.previewCalls).toEqual([1, 1]);
        expect(page.url()).toContain(`/app/jobs/${id}/`);
        expect(await pdf.isEnabled()).toBe(true);
      } else {
        expect(await retry.count()).toBe(0);
        await result.getByLabel("プレビューのページ").selectOption("2");
        expect(await preview.isEnabled()).toBe(true);
      }
      expect(state.requests).toHaveLength(0);
      expect(errors).toEqual([]);
    },
  );
  it("keeps PDF available while SVG runs, then retries only SVG on the same Job", async () => {
    const { page, state, errors } = await fixture();
    await fastTimers(page);
    state.staged = true;
    state.complete = false;
    expect(await page.locator("#app-render-svg").isVisible()).toBe(false);
    await page.locator("#app-files").setInputFiles(tex("staged.tex"));
    await page.locator("#app-render-options > summary").click();
    await page.locator("#app-render-engine").selectOption("xelatex");
    await ready(page);
    await page.locator("#app-render-svg").check();
    await start(page).click();
    await expect.poll(() => state.requests[0]?.body.engine).toBe("xelatex");
    await expect
      .poll(() =>
        page.getByRole("button", { name: "PDFを保存", exact: true }).count(),
      )
      .toBe(1);
    await expect
      .poll(() => page.locator("body").textContent())
      .toContain("SVG: 変換中");
    state.svgFailed = true;
    state.complete = true;
    await expect
      .poll(() => page.locator("body").textContent())
      .toContain("一部成功");
    const retry = page.getByRole("button", {
      name: "SVGだけ再試行",
      exact: true,
    });
    await expect.poll(() => retry.count()).toBe(1);
    await retry.click();
    await expect.poll(() => state.svgRetries.length).toBe(1);
    await expect
      .poll(() => page.locator("body").textContent())
      .toContain("SVG: 成功");
    expect(state.requests).toHaveLength(1);
    expect(state.sources).toHaveLength(1);
    expect(state.uploads).toHaveLength(1);
    expect(errors).toEqual([]);
  });
  it("preserves file selection through reflow zoom and rotation, with touch submission when enabled", async () => {
    const { page, state, errors } = await fixture();
    const name = `${"日本語の長いファイル名".repeat(8)}.tex`;
    await page.setViewportSize({ width: 780, height: 900 });
    await page.locator("#app-files").setInputFiles(tex(name));
    await ready(page);
    // CSS layout zoom tests reflow; this is not physical Safari/pinch acceptance.
    await page.evaluate(() => {
      document.documentElement.style.zoom = "2";
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.evaluate(() => {
      document.documentElement.style.zoom = "1";
    });
    await page.setViewportSize({ width: 844, height: 390 });
    await start(page).scrollIntoViewIfNeeded();
    const touch = await page.evaluate(() => navigator.maxTouchPoints > 0);
    if (touch) await start(page).tap();
    else await start(page).click();
    await finish(page);
    expect(state.requests).toHaveLength(1);
    expect(state.requests[0]?.body.originalFilename).toBe(name);
    expect(errors).toEqual([]);
  });

  it.each([false, true])(
    "ignores stale read completion (failure=%s) and submits the visible file",
    async (fail) => {
      const { page, state, errors } = await fixture();
      await page.locator("#app-files").setInputFiles(tex("slow.tex"));
      await page
        .locator("#app-files")
        .setInputFiles(tex("visible.tex", "VISIBLE"));
      await ready(page);
      await releaseRead(page, "slow.tex", fail);
      await start(page).click();
      await finish(page);
      expect(state.requests).toHaveLength(1);
      expect(state.requests[0]?.body.originalFilename).toBe("visible.tex");
      const bytes = Buffer.from(zipSingleTex(Buffer.from("VISIBLE")));
      expect(state.uploads).toEqual([bytes]);
      expect(state.sources[0]?.sha256).toBe(
        createHash("sha256").update(bytes).digest("hex"),
      );
      expect(errors).toEqual([]);
    },
  );

  it("immediately invalidates a previous selection and stays empty after a delayed read", async () => {
    const { page, state, errors } = await fixture();
    await page.locator("#app-files").setInputFiles(tex("old.tex"));
    await ready(page);
    await page.locator("#app-files").setInputFiles(tex("slow.tex"));
    expect(await start(page).isDisabled()).toBe(true);
    await page.locator("#app-render-form").dispatchEvent("submit");
    await page.locator("#app-files").setInputFiles([]);
    await releaseRead(page, "slow.tex");
    await page.locator("#app-render-form").dispatchEvent("submit");
    expect(await start(page).isDisabled()).toBe(true);
    expect(await page.locator("#app-entrypoints").textContent()).toBe("");
    expect(state.sources).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  it("snapshots Project/output options, rejects duplicate submit, and preserves a new selection", async () => {
    const { page, state, errors } = await fixture();
    await page.locator("#app-files").setInputFiles(tex("first.tex"));
    await page.locator("#app-render-options > summary").click();
    let release!: () => void;
    state.sourceGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await ready(page);
    await page.locator("#app-project-select").selectOption("project_one");
    await page.locator("#app-render-svg").check();
    await start(page).click();
    await expect.poll(() => state.sources.length).toBe(1);
    await page.locator("#app-project-select").selectOption("project_two");
    await page.locator("#app-render-svg").uncheck();
    await page.locator("#app-files").setInputFiles(tex("next.tex"));
    expect(await start(page).isDisabled()).toBe(true);
    await page.locator("#app-render-form").dispatchEvent("submit");
    release();
    await finish(page);
    expect(state.requests).toHaveLength(1);
    expect(state.requests[0]?.body).toMatchObject({
      projectId: "project_one",
      outputs: ["pdf", "svg"],
      originalFilename: "first.tex",
    });
    await start(page).click();
    await finish(page);
    expect(state.requests[1]?.body).toMatchObject({
      projectId: "project_two",
      outputs: ["pdf"],
      originalFilename: "next.tex",
    });
    expect(state.projects).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  it("keeps a cleared selection disabled after the submitted batch finishes", async () => {
    const { page, state, errors } = await fixture();
    await page.locator("#app-files").setInputFiles(tex("submitted.tex"));
    await page.locator("#app-render-options > summary").click();
    let release!: () => void;
    state.sourceGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await ready(page);
    await page.locator("#app-project-name").fill("Submitted name");
    await start(page).click();
    await expect.poll(() => state.sources.length).toBe(1);
    await page.locator("#app-project-name").fill("Changed name");
    await page.locator("#app-files").setInputFiles([]);
    release();
    await page.waitForFunction(() =>
      document.querySelector("#app-render-items")?.textContent.includes("成功"),
    );
    await page.locator("#app-render-form").dispatchEvent("submit");
    expect(await start(page).isDisabled()).toBe(true);
    expect(state.requests).toHaveLength(1);
    expect(state.projects).toEqual([{ displayName: "Submitted name" }]);
    expect(errors).toEqual([]);
  });

  it("explains resource admission waits without treating a queued job as failed", async () => {
    const { page, state, errors } = await fixture();
    state.complete = false;
    state.resourceWait = true;
    await fastTimers(page);
    await page.locator("#app-files").setInputFiles(tex("waiting.tex"));
    await ready(page);
    await start(page).click();
    await expect
      .poll(async () =>
        (await page.locator("#app-render-items").textContent())?.includes(
          "空きメモリが不足しているため、サーバー資源の空きを待っています。",
        ),
      )
      .toBe(true);
    // The host's memory values are shown to administrators only.
    expect(await page.locator("#app-render-items").textContent()).not.toContain(
      "MiB",
    );
    expect(state.requests).toHaveLength(1);
    state.resourceWait = false;
    state.complete = true;
    await finish(page);
    expect(await page.locator("#app-render-items").textContent()).not.toContain(
      "サーバー資源の空きを待っています",
    );
    expect(errors).toEqual([]);
  });

  async function checkInputArchive(result: Locator) {
    const inputs = result.locator(".inputs");
    const labels = appCatalog("en");
    await inputs
      .getByRole("heading", { name: labels.inputArchiveFiles, exact: true })
      .waitFor();
    await inputs
      .getByRole("link", { name: labels.inputZip, exact: true })
      .waitFor();
    await inputs
      .getByRole("link", { name: "Download main.tex", exact: true })
      .waitFor();
  }

  it("shows input ZIP files and technical details directly for a single document", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    state.staged = true;
    await page.locator("#app-files").setInputFiles(tex("report.tex"));
    await ready(page);
    await start(page).click();
    const result = page.locator('#app-render-items [data-run="succeeded"]');
    await checkInputArchive(result);
    await result.locator(".job-technical > summary").waitFor();
    await result
      .getByRole("button", { name: appCatalog("en").savePdf, exact: true })
      .waitFor();
    await finish(page);
    expect(state.requests).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it.each(["ja", "en"] as const)(
    "aligns row actions and moves corrected files into More on phones in %s",
    checkFailureRow,
  );

  it.each(["ja", "en"] as const)(
    "chooses corrected files from More without retrying the old input in %s",
    async (locale) => {
      const { page, state, errors, failure, choose } =
        await failedBatch(locale);
      await failure.locator(".row-details > summary").press("Enter");
      await choose.press("Enter");
      await page
        .locator("#app-render-items .document-row")
        .first()
        .waitFor({ state: "detached" });
      await page
        .locator("#app-project-select option")
        .nth(2)
        .waitFor({ state: "attached" });
      await page.locator("#app-files").setInputFiles(tex("corrected.tex"));
      await ready(page);
      expect(await start(page).isEnabled()).toBe(true);
      expect(state.requests).toHaveLength(2);
      expect(errors).toEqual([]);
    },
  );

  async function renderMixedBatch(
    locale: DisplayLocale,
    failureCount: 1 | 2 | 4,
    withDetails = false,
  ) {
    const { page, state, errors } = await fixture(undefined, locale);
    const labels = appCatalog(locale);
    await page.setViewportSize({ width: 390, height: 850 });
    state.staged = true;
    const diagnostics = JSON.stringify({ errors: [] });
    if (withDetails)
      await page.route("**/app/api/v1/jobs/*/artifacts/errors.json", (route) =>
        route.fulfill({ body: diagnostics }),
      );
    const failedIds = new Set(
      Array.from(
        { length: failureCount },
        (_, i) => "job_" + (i + 1).toString(16).padStart(32, "0"),
      ),
    );
    const projectId = "project_" + "a".repeat(32);
    const revisionId = "revision_" + "b".repeat(32);
    await page.route("**/api/v1/jobs/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      const id = path.split("/").at(-1) ?? "";
      if (path.startsWith("/app/"))
        return route.fulfill({
          json: {
            id,
            projectId,
            revisionId,
            entrypoint: "main.tex",
            status: failedIds.has(id) ? "failed" : "succeeded",
            fontIds: [],
          },
        });
      if (!failedIds.has(id)) return route.fallback();
      state.active.delete(id);
      return route.fulfill({
        json: {
          id,
          status: "failed",
          errorCode: "LATEX_COMPILE_FAILED",
          errorMessage: null,
          artifacts: withDetails
            ? [
                {
                  type: "errors",
                  relativePath: "errors.json",
                  size: Buffer.byteLength(diagnostics),
                  sha256: createHash("sha256")
                    .update(diagnostics)
                    .digest("hex"),
                  createdAt: "2026-01-01T00:00:00.000Z",
                  downloadUrl: `/api/v1/jobs/${id}/artifacts/errors.json`,
                },
              ]
            : [],
          previews: [],
          retentionExpiresAt: null,
        },
      });
    });
    const files = [tex("one.tex"), tex("two.tex")];
    if (failureCount > 1)
      files.push(tex("three.tex"), tex("four.tex"), tex("five.tex"));
    await page.locator("#app-files").setInputFiles(files);
    await ready(page);
    await start(page).click();
    await finish(page);
    const rows = page.locator("#app-render-items .document-row");
    const failure = rows.locator('[data-run="failed"]');
    return {
      page,
      state,
      errors,
      labels,
      projectId,
      revisionId,
      rows,
      failure,
    };
  }

  it.each(["ja", "en"] as const)(
    "spaces the error download equally between Log and Technical information in %s",
    async (locale) => {
      const { page, failure, labels, errors } = await renderMixedBatch(
        locale,
        1,
        true,
      );
      await failure.locator(".row-details > summary").click();
      const action = failure.getByRole("button", {
        name: labels.errorDetails,
        exact: true,
      });
      await action.waitFor();
      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height: 850 });
        const log = await failure
          .locator(".logs details[open] > summary")
          .boundingBox();
        const button = await action.boundingBox();
        const info = await failure
          .locator(".job-technical > summary")
          .boundingBox();
        if (!log || !button || !info)
          throw new Error("Missing diagnostic controls");
        const above = button.y - log.y - log.height;
        const below = info.y - button.y - button.height;
        expect(above).toBeGreaterThanOrEqual(8);
        expect(Math.abs(above - below)).toBeLessThanOrEqual(1);
      }
      expect(errors).toEqual([]);
    },
  );

  async function failedBatch(locale: "ja" | "en") {
    const batch = await renderMixedBatch(locale, 1);
    const { failure, labels } = batch;
    const reason = failure.getByRole("heading", {
      name: labels.renderTexHelp,
    });
    await reason.waitFor();
    const choose = failure.getByRole("link", {
      name: locale === "ja" ? "直したファイルを選ぶ" : "Choose corrected files",
      exact: true,
    });
    return { ...batch, reason, choose };
  }

  async function checkRowActions(
    rows: Locator,
    width: number,
    allowWrap = false,
  ) {
    const measurements = await rows
      .locator('[data-run="failed"], [data-run="succeeded"]')
      .locator(
        "[data-pdf], [data-edit], [data-choose-fixed]:visible, .row-details > summary",
      )
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const button = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          const row = node.closest(".document-row")?.getBoundingClientRect();
          const result = node.closest("[data-run]");
          if (!row || !result) throw new Error("Missing document row");
          return {
            status: result.getAttribute("data-run"),
            expanded: !!result.querySelector(".row-details[open]"),
            choose: node.hasAttribute("data-choose-fixed"),
            inDetails: node.matches(".row-details > [data-choose-fixed]"),
            label: node.textContent.trim(),
            rowLeft: row.left,
            rowRight: row.right,
            rowWidth: row.width,
            buttonLeft: button.left,
            buttonRight: button.right,
            buttonWidth: button.width,
            leftExcess: row.left - button.left,
            rightExcess: button.right - row.right,
            top: button.top,
            bottom: button.bottom,
            height: button.height,
            overflow: node.scrollWidth - node.clientWidth,
            verticalOverflow: node.scrollHeight - node.clientHeight,
            start: parseFloat(style.paddingInlineStart),
            end: parseFloat(style.paddingInlineEnd),
          };
        }),
      );
    // Log raw differences even if they round to zero. Round only the
    // difference, as in date-fit, so a single layout unit still fails.
    if (
      measurements.some(
        ({ leftExcess, rightExcess }) => leftExcess > 0 || rightExcess > 0,
      )
    )
      console.log(JSON.stringify({ width, measurements }));
    const outside = measurements.filter(
      ({ leftExcess, rightExcess }) =>
        cssPixels(leftExcess) > 0 || cssPixels(rightExcess) > 0,
    );
    expect(
      outside,
      `Conversion actions outside their rows at ${width}px`,
    ).toEqual([]);
    for (const status of ["failed", "succeeded"]) {
      const actions = measurements.filter((action) => action.status === status);
      const phone = width <= 720;
      const choose = actions.filter((action) => action.choose);
      const showChoose =
        status === "failed" && (!phone || actions[0]?.expanded);
      expect(choose).toHaveLength(showChoose ? 1 : 0);
      if (showChoose) expect(choose[0]?.inDetails).toBe(phone);
      const main = actions.filter((action) => !action.inDetails);
      expect(main).toHaveLength(status === "failed" && phone ? 2 : 3);
      if (!allowWrap || (status === "failed" && actions[0]?.expanded)) {
        const tops = main.map((action) => action.top);
        expect(
          Math.max(...tops) - Math.min(...tops),
          JSON.stringify({ width, actions }),
        ).toBeLessThanOrEqual(1);
        if (status === "failed") {
          for (const [index, action] of main.entries()) {
            const next = main[index + 1];
            if (next)
              expect(
                next.buttonLeft - action.buttonRight,
              ).toBeGreaterThanOrEqual(6);
          }
        }
      }
      for (const [index, action] of actions.entries()) {
        for (const other of actions.slice(index + 1)) {
          expect(
            action.buttonRight <= other.buttonLeft ||
              other.buttonRight <= action.buttonLeft ||
              action.bottom <= other.top ||
              other.bottom <= action.top,
            JSON.stringify({ width, action, other }),
          ).toBe(true);
        }
        expect(action.buttonWidth).toBeGreaterThan(0);
        expect(action.height).toBeGreaterThan(0);
        expect(action.overflow).toBeLessThanOrEqual(0);
        expect(action.verticalOverflow).toBeLessThanOrEqual(0);
        if (width <= 390) expect(action.height).toBeGreaterThanOrEqual(44);
        if (status === "failed") {
          expect(action.start).toBeGreaterThanOrEqual(6);
          expect(action.end).toBeGreaterThanOrEqual(6);
        }
      }
    }
    expect(
      await rows.page().evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }

  async function checkUnconfirmed(
    page: Page,
    locale: "ja" | "en",
    count: number,
  ) {
    const notice = page.locator("[data-retry-notice]");
    await notice.waitFor();
    const names = await page
      .locator('[data-run="unconfirmed"] h2 a')
      .allInnerTexts();
    expect(names).toHaveLength(count);
    expect(await notice.getAttribute("data-icon")).toBe("partial");
    if (locale === "ja")
      expect(await notice.innerText()).toBe(
        names.join("、") + "の再実行を確認できませんでした。",
      );
    expect(await start(page).isDisabled()).toBe(true);
    expect(
      await page.locator("#app-file-mode input:checked").isDisabled(),
    ).toBe(true);
    const check = page.locator("#app-check-retry");
    expect(await check.isEnabled()).toBe(true);
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      const message = await notice.boundingBox();
      const button = await check.boundingBox();
      if (!message || !button) throw new Error("Missing retry controls");
      if (width === 1280) {
        expect(button.x - message.x - message.width).toBeGreaterThanOrEqual(8);
        expect(Math.abs(button.y - message.y)).toBeLessThanOrEqual(1);
      } else {
        expect(button.y - message.y - message.height).toBeGreaterThanOrEqual(8);
        expect(Math.abs(button.x - message.x)).toBeLessThanOrEqual(1);
      }
      await checkTextReflow(notice);
      if (locale === "ja") await checkSingleLine(notice, "ませんでした。");
    }
  }

  it.each(["ja", "en"] as const)(
    "blocks submitting the successful siblings of two unconfirmed retries in %s",
    async (locale) => {
      const { page, state, errors } = await renderMixedBatch(locale, 2);
      const attempts: string[] = [];
      await page.route("**/app/api/v1/jobs/*/retry", (route) => {
        attempts.push(route.request().url());
        return route.abort();
      });
      await page.locator("#app-retry-failed-render").click();
      await checkUnconfirmed(page, locale, 2);
      expect(await page.locator("#app-pdf-save-scope").isVisible()).toBe(true);
      await page.locator("#app-render-form").dispatchEvent("submit");
      expect(await page.locator("#app-check-retry").isEnabled()).toBe(true);
      expect(await page.locator('[data-run="succeeded"]').count()).toBe(3);
      expect(state.requests).toHaveLength(5);
      expect(attempts).toHaveLength(2);
      expect(errors).toEqual([]);
    },
  );

  it.each(["ja", "en"] as const)(
    "keeps failed and successful actions together beside unconfirmed retries in %s",
    async (locale) => {
      const { page, rows, failure, errors } = await renderMixedBatch(locale, 4);
      await page.route("**/app/api/v1/jobs/*/retry", (route) => route.abort());
      await page.locator("#app-retry-failed-render").click();
      await checkUnconfirmed(page, locale, 3);
      expect(await page.locator("#app-pdf-save-scope").isVisible()).toBe(true);
      expect(await rows.locator('[data-run="unconfirmed"]').count()).toBe(3);
      expect(await failure.count()).toBe(1);
      const more = failure.locator(".row-details > summary");
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 850 });
        await checkRowActions(rows, width);
        const positions = () =>
          failure
            .locator(".primary-actions a:visible, .row-details > summary")
            .evaluateAll((nodes) =>
              nodes.map((node) => {
                const row = node
                  .closest(".document-row")
                  ?.getBoundingClientRect();
                if (!row) throw new Error("Missing document row");
                const box = node.getBoundingClientRect();
                return [
                  box.left - row.left,
                  box.top - row.top,
                  box.width,
                  box.height,
                ];
              }),
            )
            .then((boxes) => boxes.map((box) => box.map(cssPixels)));
        const before = await positions();
        await more.press("Enter");
        await failure.locator(".inputs h2").waitFor();
        expect(await positions()).toEqual(before);
        await checkRowActions(rows, width);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
        await more.press("Space");
        expect(await failure.locator(".row-details[open]").count()).toBe(0);
        expect(await positions()).toEqual(before);
      }
      expect(errors).toEqual([]);
    },
  );

  it("keeps long translated result actions within their rows before and after opening More", async () => {
    const { page, rows, failure, errors } = await renderMixedBatch("ru", 1);
    const more = failure.locator(".row-details > summary");
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      await checkRowActions(rows, width, true);
      await more.click();
      const panel = failure.locator(".row-details[open]");
      if (width <= 390) await panel.locator("[data-choose-fixed]").waitFor();
      await checkRowActions(rows, width, true);
      await checkTextReflow(failure);
      expect(
        await panel
          .locator(".result")
          .evaluate((node) => node.getBoundingClientRect().width),
      ).toBeGreaterThanOrEqual(160);
      await more.press("Space");
      expect(await panel.count()).toBe(0);
    }
    expect(errors).toEqual([]);
  });

  async function checkFailureRow(locale: "ja" | "en") {
    const {
      page,
      state,
      errors,
      labels,
      projectId,
      revisionId,
      rows,
      failure,
      reason,
      choose,
    } = await failedBatch(locale);
    const edit = failure.getByRole("link", {
      name: locale === "ja" ? "TeXを編集" : "Edit TeX",
      exact: true,
    });
    expect(await choose.isVisible()).toBe(false);
    expect(await edit.getAttribute("href")).toBe(
      `/app/projects/${projectId}/edit/?revision=${revisionId}`,
    );
    expect(
      await failure
        .locator('.row-details > summary.btn [data-icon="expand"]')
        .count(),
    ).toBe(1);
    expect(await failure.locator(".row-details > summary.quiet").count()).toBe(
      0,
    );
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await checkRowActions(rows, width);
      expect(
        await page.locator("#app-download-successful-render").innerText(),
      ).toBe(locale === "ja" ? "PDFをまとめて保存" : "Save all PDFs");
      const scope = page.locator("#app-pdf-save-scope");
      await checkTextReflow(scope);
      const counts = page.locator("#app-render-batch-summary > span");
      expect(await counts.count()).toBe(2);
      for (const count of await counts.all()) await checkSingleLine(count);
      expect(await scope.innerText()).toBe(
        locale === "ja"
          ? "PDFの生成に成功した分だけ保存します。"
          : "Only successfully generated PDFs are included.",
      );
      const button = await page
        .locator("#app-download-successful-render")
        .boundingBox();
      const note = await scope.boundingBox();
      if (!button || !note) throw new Error("Missing PDF save controls");
      expect(note.y - button.y - button.height).toBeLessThanOrEqual(12);
      const reset = await page.locator("#app-reselect").evaluate((node) => {
        const { right, height, top, bottom } = node.getBoundingClientRect();
        const title = document
          .querySelector("#app-selection-status")
          ?.getBoundingClientRect();
        if (!title || title.bottom <= top || title.top >= bottom)
          throw new Error("Choose again wrapped below the file count");
        return { right, height };
      });
      if (width <= 390) {
        expect(reset.height).toBeGreaterThanOrEqual(44);
      }
      const gaps = await rows.evaluateAll((nodes) =>
        nodes.map((row) => {
          const box = row.querySelector("input")?.getBoundingClientRect();
          const title = row.querySelector("h2 a")?.getBoundingClientRect();
          const more = row
            .querySelector(".row-details > summary")
            ?.getBoundingClientRect();
          if (!box || !title || !more)
            throw new Error("Missing conversion row controls");
          return {
            offset: Math.abs(
              box.y + box.height / 2 - title.y - title.height / 2,
            ),
            below: row.getBoundingClientRect().bottom - more.bottom,
            right: row.getBoundingClientRect().right,
          };
        }),
      );
      for (const gap of gaps) {
        expect(Math.abs(gap.right - reset.right)).toBeLessThanOrEqual(2);
        expect(gap.offset).toBeLessThanOrEqual(2);
        expect(gap.below).toBeGreaterThan(width <= 390 ? 8 : 2);
      }
      expect(
        await page
          .locator("#app-reselect")
          .evaluate((node) =>
            parseFloat(getComputedStyle(node).paddingInlineEnd),
          ),
      ).toBe(0);
    }
    const more = failure.locator(".row-details > summary");
    const saveAction = rows.locator('[data-run="succeeded"] [data-pdf]');
    await saveAction.waitFor();
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 850 });
      const [first, last, saved, title, issue] = await Promise.all(
        [edit, more, saveAction, failure.locator("h2 a"), reason].map((node) =>
          node.evaluate((el) => {
            const { left, right, top, bottom, height } =
              el.getBoundingClientRect();
            return { left, right, top, bottom, height };
          }),
        ),
      );
      if (!first || !last || !saved || !title || !issue)
        throw new Error("Missing actions");
      expect(first.left).toBe(saved.left);
      expect(first.left).toBe(title.left);
      expect(first.height).toBeGreaterThanOrEqual(44);
      expect(last.height).toBeGreaterThanOrEqual(44);
      expect(first.top - issue.bottom).toBeGreaterThanOrEqual(8);
      expect(last.top - issue.bottom).toBeGreaterThanOrEqual(8);
      expect(last.left - first.right).toBeGreaterThanOrEqual(6);
      expect(last.top).toBeLessThan(first.bottom);
      expect(last.right).toBeLessThanOrEqual(width);
      expect(await choose.isVisible()).toBe(false);
    }
    await edit.press("Tab");
    expect(await more.evaluate((node) => node === document.activeElement)).toBe(
      true,
    );
    await more.press("Enter");
    await failure.locator(".inputs h2").waitFor();
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await checkRowActions(rows, width);
      // More stays beside Edit. Measure the disclosed body below both
      // controls, not the native details element that also owns the toggle.
      const panel = await failure
        .locator(".row-details[open] > .result")
        .evaluate((node) => {
          const box = node.getBoundingClientRect();
          const row = node.closest(".conversion")?.getBoundingClientRect();
          const toggle = node.parentElement
            ?.querySelector("summary")
            ?.getBoundingClientRect();
          if (!row || !toggle) throw new Error("Missing conversion actions");
          return {
            width: box.width,
            gap: box.top - toggle.bottom,
            edges: Math.max(
              Math.abs(box.left - row.left),
              Math.abs(box.right - row.right),
            ),
            overflow: node.scrollWidth - node.clientWidth,
          };
        });
      expect(panel.gap).toBeGreaterThanOrEqual(6);
      expect(panel.edges).toBeLessThanOrEqual(1);
      expect(panel.width).toBeGreaterThanOrEqual(160);
      expect(panel.overflow).toBeLessThanOrEqual(0);
      if (locale === "ja") {
        const intact = await failure
          .locator(".inputs [data-dated]")
          .evaluate((node) => {
            const suffix = node.lastChild;
            if (!suffix || suffix.textContent !== "まで保存") return false;
            const range = document.createRange();
            range.selectNodeContents(suffix);
            return range.getClientRects().length === 1;
          });
        expect(intact).toBe(true);
      }
      const left = await failure
        .locator("[data-edit], .inputs h2, .job-technical > summary")
        .evaluateAll((nodes) =>
          nodes.map((n) => n.getBoundingClientRect().left),
        );
      expect(left).toHaveLength(3);
      expect(Math.max(...left) - Math.min(...left)).toBeLessThanOrEqual(1);
      const success = rows.locator('[data-run="succeeded"]');
      const buttons = await success
        .locator("[data-pdf],.row-details > summary")
        .evaluateAll((nodes) =>
          nodes.map((el) => el.getBoundingClientRect().top),
        );
      expect(buttons).toHaveLength(2);
      expect(Math.max(...buttons) - Math.min(...buttons)).toBeLessThanOrEqual(
        1,
      );
    }
    await page.keyboard.press("Tab");
    expect(
      await choose.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    expect(await choose.getAttribute("href")).toBe("/app/");
    expect(
      await failure.locator(".row-details [data-choose-fixed]").isVisible(),
    ).toBe(true);
    expect(
      await choose.evaluate((node) => node.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(44);
    expect(
      await choose.evaluate((node) =>
        parseFloat(getComputedStyle(node).paddingInlineStart),
      ),
    ).toBeGreaterThanOrEqual(6);
    await choose.press("Shift+Tab");
    await more.press("Space");
    expect(await failure.locator(".row-details[open]").count()).toBe(0);
    await page.setViewportSize({ width: 1280, height: 900 });
    expect(await choose.getAttribute("href")).toBe("/app/");
    await edit.press("Tab");
    expect(
      await choose.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    await choose.press("Tab");
    expect(await more.evaluate((node) => node === document.activeElement)).toBe(
      true,
    );
    expect(
      await more.evaluate((node) => node.getBoundingClientRect().top),
    ).toBeLessThan(
      await edit.evaluate((node) => node.getBoundingClientRect().bottom),
    );
    await page.setViewportSize({ width: 390, height: 850 });
    const success = rows.locator('[data-run="succeeded"]');
    const save = success.getByRole("button", {
      name: labels.savePdf,
    });
    await save.waitFor();
    expect(
      await success
        .getByRole("link", { name: locale === "ja" ? "TeXを編集" : "Edit TeX" })
        .isVisible(),
    ).toBe(true);
    const moreTop = await success
      .locator(".row-details > summary")
      .evaluate((node) => node.getBoundingClientRect().top);
    expect(moreTop).toBeLessThan(
      await save.evaluate((node) => node.getBoundingClientRect().bottom),
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.route("**/app/api/v1/jobs/*/retry", (route) => route.abort());
    await page.locator("#app-retry-failed-render").click();
    await page
      .getByRole("button", {
        name: locale === "ja" ? "もう一度確認" : "Check again",
        exact: true,
      })
      .waitFor();
    const unknown = rows.locator('[data-run="unconfirmed"]');
    expect(await unknown.locator(".state").innerText()).toBe(
      locale === "ja" ? "未確認" : "Not confirmed",
    );
    const documentName = await unknown.locator("h2 a").innerText();
    expect(await page.locator("[data-retry-notice]").innerText()).toBe(
      locale === "ja"
        ? documentName + "の再実行を確認できませんでした。"
        : "Could not confirm the retry for " + documentName + ".",
    );
    expect(await reason.isVisible()).toBe(false);
    expect(await edit.isVisible()).toBe(false);
    expect(await choose.isVisible()).toBe(false);
    expect(await save.isVisible()).toBe(true);
    expect(state.requests).toHaveLength(2);
    expect(errors).toEqual([]);
  }

  it.each(["ja", "en"] as const)(
    "separates the batch closing hint from the first document in %s",
    async (locale) => {
      const { page, state, errors } = await fixture(undefined, locale);
      await fastTimers(page);
      state.complete = false;
      await page
        .locator("#app-files")
        .setInputFiles([tex("one.tex"), tex("two.tex")]);
      await ready(page);
      await start(page).click();
      const items = page.locator("#app-render-items");
      const hint = items.getByText(appCatalog(locale).canClose, {
        exact: true,
      });
      await hint.waitFor();
      const first = items.locator(".document-row").first();
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 850 });
        await checkTextReflow(hint);
        if (locale === "en") await checkSingleLine(hint, "this page.");
        const hintEnd = await hint.evaluate(
          (node) => node.getBoundingClientRect().bottom,
        );
        const rowStart = await first.evaluate(
          (node) => node.getBoundingClientRect().top,
        );
        expect(cssPixels(rowStart - hintEnd)).toBeGreaterThanOrEqual(12);
      }
      state.complete = true;
      await finish(page);
      expect(await hint.isHidden()).toBe(true);
      expect(errors).toEqual([]);
    },
  );

  it("selects documents by keyboard and retries only the failed owner job after a lost reply", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    await page.setViewportSize({ width: 320, height: 800 });
    expect(
      await page
        .locator(
          "#render-target,#render-now,#admin-link,#admin-phone,#create-source-ref",
        )
        .count(),
    ).toBe(0);
    await page
      .locator("#app-files")
      .setInputFiles([tex("one.tex"), tex("two.tex")]);
    const toggle = page.locator("#toggle-choices");
    await toggle.waitFor();
    const rows = page.locator("#app-entrypoints .document-row");
    expect(await rows.count()).toBe(2);
    const first = rows.getByRole("checkbox", { name: "one.tex", exact: true });
    await first.press("Space");
    expect(await first.isChecked()).toBe(false);
    expect(
      await rows
        .getByRole("checkbox", { name: "two.tex", exact: true })
        .isChecked(),
    ).toBe(true);
    await first.press("Space");
    expect(await first.isChecked()).toBe(true);
    expect(await page.locator("#app-entrypoints-title").innerText()).toBe(
      appCatalog("en").documentsToConvert,
    );
    expect(await page.locator("#app-output-summary").innerText()).toContain(
      appCatalog("en").projectPerDocument,
    );
    await toggle.press("Space");
    expect(await start(page).isDisabled()).toBe(true);
    await toggle.press("Enter");
    expect(await page.locator("#app-entrypoints input:checked").count()).toBe(
      2,
    );
    const id = "job_" + "1".padStart(32, "0");
    const next = "job_" + "3".padStart(32, "0");
    const pdf = Buffer.from("%PDF-1.7 fixture");
    const success = "job_" + "2".padStart(32, "0");
    await page.route("**/api/v1/jobs/*", async (route) => {
      const path = new URL(route.request().url()).pathname;
      const jobId = path.split("/").at(-1);
      if (jobId !== success && jobId !== id) return route.fallback();
      const failed = jobId === id;
      const status = failed ? "failed" : "succeeded";
      if (path.startsWith("/app/"))
        return route.fulfill({
          json: {
            id: jobId,
            entrypoint: "main.tex",
            status,
            canRetry: true,
            fontIds: [],
            fontEvidence: { pinned: { status: "recorded", items: [] } },
          },
        });
      return route.fulfill({
        json: {
          id: jobId,
          status,
          errorCode: null,
          errorMessage: null,
          retentionExpiresAt: null,
          previews: [],
          artifacts: failed
            ? []
            : [
                {
                  type: "pdf",
                  relativePath: "result.pdf",
                  size: pdf.length,
                  sha256: createHash("sha256").update(pdf).digest("hex"),
                  createdAt: "2026-01-01T00:00:00Z",
                  downloadUrl: path + "/artifacts/result.pdf",
                },
              ],
        },
      });
    });
    await page.route("**/api/v1/jobs/*/artifacts/result.pdf*", (route) => {
      expect(route.request().url()).toContain(success);
      expect(route.request().headers().authorization).toBe(
        "Bearer test-job-ticket-1234567890",
      );
      return route.fulfill({ body: pdf, contentType: "application/pdf" });
    });
    const keys: (string | undefined)[] = [];
    await page.route("**/app/api/v1/jobs/*/retry", (route) => {
      expect(route.request().url()).toContain(id);
      expect(route.request().headers()["x-csrf-token"]).toBe("test-csrf");
      keys.push(route.request().headers()["idempotency-key"]);
      if (keys.length === 1) return route.abort();
      return route.fulfill({
        json: {
          jobId: next,
          jobTicket: "test-job-ticket-1234567890",
          expiresAt,
          retryOfJobId: id,
        },
      });
    });
    await start(page).click();
    const retry = page.locator("#app-retry-failed-render");
    await retry.waitFor();
    expect(
      await page.locator("#app-render-batch-summary[role=status]").innerText(),
    ).toContain(appCatalog("en").failed);
    const labels = appCatalog("en");
    expect(await rows.count()).toBe(2);
    expect(state.requests).toHaveLength(2);
    for (const [index, request] of state.requests.entries()) {
      const name = String(request.body.displayName);
      const row = rows.filter({
        has: page.getByRole("checkbox", { name, exact: true }),
      });
      const link = row.getByRole("link", { name, exact: true });
      expect(await link.isVisible()).toBe(true);
      expect(await link.getAttribute("href")).toBe(
        `/app/jobs/${index === 0 ? id : success}/`,
      );
      expect(await row.locator(".meta .state span").innerText()).toBe(
        index === 0 ? labels.failed : labels.succeeded,
      );
    }
    const result = rows.locator('[data-run="succeeded"]');
    const failure = rows.locator('[data-run="failed"]');
    await result
      .getByRole("button", { name: labels.savePdf, exact: true })
      .waitFor();
    await failure
      .getByRole("heading", { name: labels.conversionFailed, exact: true })
      .waitFor();
    const failureMore = failure.locator(".row-details > summary");
    await failureMore.press("Enter");
    await failure
      .getByRole("link", { name: labels.chooseFixed, exact: true })
      .waitFor();
    await failureMore.press("Space");
    expect(await rows.locator(".row-details[open]").count()).toBe(0);
    const more = result.locator(".row-details > summary");
    expect(await more.innerText()).toBe(labels.more);
    await more.press("Enter");
    await checkInputArchive(result);
    expect(await failure.locator(".row-details[open]").count()).toBe(0);
    await result.locator(".outputs h2").waitFor();
    await expect
      .poll(() => result.locator(".outputs p").textContent())
      .toBe("");
    expect(await result.locator(".outputs p").isVisible()).toBe(false);
    expect(await result.locator(".pinned-fonts").isHidden()).toBe(true);
    expect(await result.locator(".pinned-fonts").textContent()).not.toContain(
      appCatalog("en").fontVersionsUnknown,
    );
    await more.press("Enter");
    expect(await result.locator(".inputs h2").isHidden()).toBe(true);
    expect(
      await page.locator("#app-render-form .primary:visible").count(),
    ).toBe(1);
    expect(
      await page.locator("#app-render-batch-summary").innerText(),
    ).toContain("2 of 2 completed");
    expect(
      await page.locator("#app-download-successful-render").innerText(),
    ).toBe("Save all PDFs");
    const scope = page.locator(
      "#app-download-successful-render + #app-pdf-save-scope",
    );
    expect(await scope.innerText()).toBe(
      "Only successfully generated PDFs are included.",
    );
    expect(
      await page
        .locator("#app-download-successful-render")
        .getAttribute("aria-describedby"),
    ).toBe("app-pdf-save-scope");
    await checkTextReflow(scope);
    const downloading = page.waitForEvent("download");
    await page.locator("#app-download-successful-render").click();
    expect((await downloading).suggestedFilename()).toBe(
      "latex-renderer-pdfs.zip",
    );
    await retry.click();
    const checkAgain = page.getByRole("button", {
      name: "Check again",
      exact: true,
    });
    await checkAgain.waitFor();
    expect(await page.locator("#app-error").textContent()).toBe("");
    expect(await retry.isHidden()).toBe(true);
    const uncertain = rows.locator('[data-run="unconfirmed"]');
    expect(await uncertain.locator(".state").innerText()).toBe("Not confirmed");
    expect(await uncertain.locator("h2 a").getAttribute("href")).toBe(
      `/app/jobs/${id}/`,
    );
    expect(await failure.count()).toBe(0);
    expect(await uncertain.locator(".issues, .primary-actions").count()).toBe(
      0,
    );
    await checkAgain.press("Enter");
    await page
      .locator(`#app-render-items a[href="/app/jobs/${next}/"]`)
      .waitFor();
    await ready(page);
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(state.requests).toHaveLength(2);
    expect(
      await page.locator("#app-render-items [data-run=succeeded]").count(),
    ).toBe(2);
    expect(await retry.isHidden()).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  });
  it("stops only unfinished owner jobs and skips documents still waiting locally", async () => {
    const { page, state, errors } = await fixture();
    state.complete = false;
    const stopped = new Set<string>();
    await page.route("**/app/api/v1/jobs/*/cancel", (route) => {
      stopped.add(route.request().url());
      expect(route.request().headers()["x-csrf-token"]).toBe("test-csrf");
      return route.fulfill({ status: 204 });
    });
    await page
      .locator("#app-files")
      .setInputFiles(["a", "b", "c", "d"].map((name) => tex(name + ".tex")));
    await ready(page);
    await start(page).click();
    await expect.poll(() => state.polls).toBeGreaterThanOrEqual(3);
    await page.locator("#app-cancel-all-render").click();
    await page.locator("#cancel-batch .danger").click();
    await expect.poll(() => stopped.size).toBe(3);
    state.complete = true;
    await finish(page);
    expect(state.requests).toHaveLength(3);
    expect(
      await page.locator("#app-render-batch-summary").innerText(),
    ).toContain(appCatalog("ja").canceled);
    expect(errors).toEqual([]);
  });

  it.each([
    ["ja", "新しいプロジェクト「one」"],
    ["en", "New project “one”"],
  ] as const)(
    "shows accepted conversions immediately and updates the same history row in %s",
    async (locale, destination) => {
      const { page, state, errors } = await fixture(undefined, locale);
      const labels = appCatalog(locale);
      const recent = page.locator("#app-recent-jobs");
      const history = page.locator('.sec-head > a[href="/app/history/"]');
      await recent
        .getByText(labels.noConversionHistory, { exact: true })
        .waitFor();
      expect(await history.isVisible()).toBe(false);
      await fastTimers(page);
      state.complete = false;
      const id = "job_" + "1".padStart(32, "0");
      await page.route(/\/app\/api\/v1\/jobs\?pageSize=5$/, (route) =>
        route.fulfill({
          json: {
            items: state.requests.length
              ? [
                  {
                    id,
                    documentName: "one.tex",
                    entrypoint: "main.tex",
                    status: state.complete ? "succeeded" : "running",
                    projectName: "one",
                    createdAt: "2026-01-01T00:00:00Z",
                    updatedAt: "2026-01-01T00:00:01Z",
                  },
                ]
              : [],
            hasMore: false,
            nextCursor: null,
          },
        }),
      );
      await page.locator("#app-files").setInputFiles(tex("one.tex"));
      await ready(page);
      expect(
        await page.locator("#app-output-summary dd").first().innerText(),
      ).toBe(destination);
      await start(page).click();
      const rows = recent.locator("tbody tr");
      await rows.getByText(labels.converting, { exact: true }).waitFor();
      expect(await rows.locator("a").getAttribute("href")).toBe(
        `/app/jobs/${id}/`,
      );
      expect(await start(page).isDisabled()).toBe(true);
      state.complete = true;
      await finish(page);
      await rows.getByText(labels.succeeded, { exact: true }).waitFor();
      expect(await rows.count()).toBe(1);
      expect(await rows.locator("a").innerText()).toBe("one.tex");
      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height: 850 });
        const [link, row] = await Promise.all([
          history.boundingBox(),
          rows.boundingBox(),
        ]);
        if (!link || !row)
          throw new Error(
            `Missing visible history link or conversion row at ${width}px`,
          );
        const title = await page
          .getByRole("heading", { name: labels.recentConversions, exact: true })
          .boundingBox();
        if (!title) throw new Error("Missing recent conversions heading");
        expect(
          Math.abs(title.y + title.height / 2 - link.y - link.height / 2),
        ).toBeLessThanOrEqual(2);
        expect(await history.innerText()).toBe(
          width <= 360 ? labels.history : labels.allConversionHistory,
        );
        if (width <= 390) {
          expect(cssPixels(link.height)).toBeGreaterThanOrEqual(44);
          const end = await history
            .locator("span:visible")
            .evaluate((node) => node.getBoundingClientRect().right);
          const reset = await page.locator("#app-reselect").boundingBox();
          if (!reset) throw new Error("Missing reselect button");
          expect(Math.abs(end - (reset.x + reset.width))).toBeLessThanOrEqual(
            2,
          );
        }
        expect(
          Math.abs(link.x + link.width - (row.x + row.width)),
          `History alignment at ${width}px`,
        ).toBeLessThanOrEqual(2);
      }
      expect(errors).toEqual([]);
    },
  );

  it("links each immediate result to its own Job detail and management controls", async () => {
    const { page, state, errors } = await fixture();
    state.complete = false;
    await fastTimers(page);
    await page
      .locator("#app-files")
      .setInputFiles([tex("one.tex"), tex("two.tex")]);
    await ready(page);
    await start(page).click();

    const cards = page.locator("#app-render-items .render-result-card");
    const links = cards.locator('.head h2 a[href^="/app/jobs/"]');
    expect(await page.locator("#app-selection-files li").count()).toBe(0);
    expect(
      await page
        .locator("#app-entrypoints .document-row input:checked")
        .count(),
    ).toBe(2);
    await expect.poll(() => links.count()).toBe(2);
    // A reload must not replace the batch with one of its Jobs.
    expect(new URL(page.url()).pathname).toBe("/app/");
    await page.route(/\/app\/api\/v1\/jobs\?pageSize=5$/, (route) =>
      route.fulfill({
        json: {
          items: state.requests.map((request, i) => ({
            id: "job_" + String(i + 1).padStart(32, "0"),
            entrypoint: "main.tex",
            documentName: request.body.displayName,
            projectName: "Fixture",
            status: "succeeded",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:01Z",
          })),
          hasMore: false,
          nextCursor: null,
        },
      }),
    );
    await page.setViewportSize({ width: 390, height: 500 });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    state.complete = true;
    await finish(page);
    await expect
      .poll(() => page.locator("#app-recent-jobs tbody tr").count())
      .toBe(2);
    const announcement = page.locator("#app-render-status[role=status]");
    expect(await announcement.textContent()).toContain(".tex");
    expect(
      await announcement.evaluate(
        (node) => node.getBoundingClientRect().height,
      ),
    ).toBeLessThanOrEqual(1);

    for (const [index, request] of state.requests.entries()) {
      const id = `job_${(index + 1).toString(16).padStart(32, "0")}`;
      const card = cards.filter({
        has: page.getByRole("heading", {
          name: String(request.body.displayName),
          exact: true,
        }),
      });
      expect(
        await card
          .locator(".head")
          .getByRole("link", {
            name: String(request.body.displayName),
            exact: true,
          })
          .getAttribute("href"),
      ).toBe(`/app/jobs/${id}/`);
      await card.locator(".row-details > summary").click();
      expect(
        await card
          .getByRole("link", { name: "ZIPで保存" })
          .getAttribute("href"),
      ).toBe(`/app/api/v1/sources/${String(request.body.sourceId)}/archive`);
    }
    await links.first().click();
    await page
      .locator("#app-job-detail")
      .getByRole("heading", { name: "main.tex" })
      .waitFor();
    await page.locator("#app-job-detail details.menu > summary").click();
    await page
      .getByRole("button", { name: "もう一度変換", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "削除", exact: true }).waitFor();
    expect(errors).toEqual([]);
  });

  it("holds at most three Jobs until terminal status, then completes eight documents", async () => {
    const { page, state, errors } = await fixture();
    state.complete = false;
    await fastTimers(page);
    await page
      .locator("#app-files")
      .setInputFiles(Array.from({ length: 8 }, (_, i) => tex(`${i}.tex`)));
    await ready(page);
    await start(page).click();
    await expect.poll(() => state.polls).toBeGreaterThanOrEqual(6);
    expect(state.requests).toHaveLength(3);
    expect(state.maxActive).toBe(3);
    state.complete = true;
    await finish(page);
    expect(state.requests).toHaveLength(8);
    expect(state.maxActive).toBeLessThanOrEqual(3);
    expect(await page.locator("#app-render-items").textContent()).not.toContain(
      "開始できません",
    );
    expect(errors).toEqual([]);
  });

  it("uploads a multi-entrypoint ZIP once and shares its immutable Source", async () => {
    const { page, state, errors } = await fixture();
    const bytes = await zip([
      "first.tex",
      "second.tex",
      "third.tex",
      "fourth.tex",
    ]);
    await page.locator("#app-files").setInputFiles({
      name: "project.zip",
      mimeType: "application/zip",
      buffer: bytes,
    });
    await page.waitForFunction(
      () => document.querySelectorAll("#app-entrypoints input").length === 4,
    );
    for (const checkbox of await page.locator("#app-entrypoints input").all())
      await checkbox.check();
    await start(page).click();
    await finish(page);
    expect(state.sources).toHaveLength(1);
    expect(state.uploads).toEqual([bytes]);
    expect(state.requests.map((r) => r.body.entrypoint).sort()).toEqual([
      "first.tex",
      "fourth.tex",
      "second.tex",
      "third.tex",
    ]);
    expect(new Set(state.requests.map((r) => r.body.sourceId)).size).toBe(1);
    expect(new Set(state.requests.map((r) => r.key)).size).toBe(4);
    expect(errors).toEqual([]);
  });

  it("shares a failed Source promise instead of reserving it repeatedly", async () => {
    const { page, state, errors } = await fixture();
    state.sourceError = true;
    await page.locator("#app-files").setInputFiles({
      name: "project.zip",
      mimeType: "application/zip",
      buffer: await zip(["one.tex", "two.tex", "three.tex", "four.tex"]),
    });
    await page.waitForFunction(
      () => document.querySelectorAll("#app-entrypoints input").length === 4,
    );
    for (const checkbox of await page.locator("#app-entrypoints input").all())
      await checkbox.check();
    await start(page).click();
    await ready(page);
    expect(state.sources).toHaveLength(1);
    expect(state.requests).toHaveLength(0);
    expect(await page.locator("#app-error").textContent()).toContain(
      "SOURCE_NOT_READY",
    );
    expect(errors).toEqual([]);
  });

  it("retries capacity only, with identical body/key and no repeated Project creation", async () => {
    const { page, state, errors } = await fixture();
    state.rejectCapacity = 1;
    await fastTimers(page);
    await page.locator("#app-files").setInputFiles(tex("one.tex"));
    await ready(page);
    await start(page).click();
    await finish(page);
    expect(state.requests).toHaveLength(2);
    expect(state.requests[0]).toEqual(state.requests[1]);
    expect(state.projects).toHaveLength(1);
    expect(state.sources).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it("repeats a request with a lost response instead of starting a second one", async () => {
    const { page, state, errors } = await fixture();
    const sourceId = `source_${"a".repeat(32)}`;
    const sourceKeys: (string | undefined)[] = [];
    await page.route("**/app/api/v1/source-tickets", (route) => {
      sourceKeys.push(route.request().headers()["idempotency-key"]);
      return route.fulfill({
        json: { sourceId, uploadRequired: false, expiresAt },
      });
    });
    const attempts: { key: string | undefined; body: unknown }[] = [];
    await page.route("**/app/api/v1/render-tickets", (route) => {
      const request = route.request();
      attempts.push({
        key: request.headers()["idempotency-key"],
        body: request.postDataJSON(),
      });
      return attempts.length === 1 ? route.abort("failed") : route.fallback();
    });
    await page.locator("#app-files").setInputFiles(tex("one.tex"));
    await ready(page);
    await start(page).click();
    await expect.poll(() => attempts.length).toBe(1);
    await ready(page);
    // An uncertain request must keep its exact payload even if options change.
    await page.locator("#app-render-options > summary").click();
    await page.locator("#app-render-svg").check();
    await start(page).click();
    await expect.poll(() => attempts.length).toBe(2);
    await ready(page);
    expect(attempts[1]).toEqual(attempts[0]);
    expect(sourceKeys).toHaveLength(1);
    expect(state.projects).toHaveLength(1);
    await page.locator("#app-render-svg").uncheck();
    await start(page).click();
    await expect.poll(() => attempts.length).toBe(3);
    await ready(page);
    expect(attempts[2]?.key).not.toBe(attempts[0]?.key);
    expect(errors).toEqual([]);
  });

  it.each(["capacity", "permanent"])(
    "stops bounded %s failures without an infinite loop",
    async (failure) => {
      const { page, state, errors } = await fixture();
      state.capacityAlways = failure === "capacity";
      state.ticketError = failure === "permanent" ? "MAINTENANCE" : "";
      // A ready Source can be reused even after a definite Job refusal.
      await page.route("**/app/api/v1/source-tickets", (route) =>
        route.fulfill({
          json: {
            sourceId: "source_" + "a".repeat(32),
            uploadRequired: false,
            expiresAt,
          },
        }),
      );
      await fastTimers(page);
      await page.locator("#app-files").setInputFiles(tex("one.tex"));
      await ready(page);
      await start(page).click();
      await ready(page);
      expect(state.requests).toHaveLength(failure === "capacity" ? 6 : 1);
      expect(new Set(state.requests.map((r) => r.key)).size).toBe(1);
      state.capacityAlways = false;
      state.ticketError = "";
      await start(page).click();
      await finish(page);
      expect(state.requests.at(-1)?.body).toEqual(state.requests[0]?.body);
      expect(state.requests.at(-1)?.key).not.toBe(state.requests[0]?.key);
      expect(state.projects).toHaveLength(1);
      expect(errors).toEqual([]);
    },
  );

  it("shows quota usage, cleanup guidance and a Storage link without retrying admission", async () => {
    const { page, state, errors } = await fixture();
    state.ticketError = "USER_STORAGE_QUOTA";
    await fastTimers(page);
    await page.locator("#app-files").setInputFiles(tex("quota.tex"));
    await ready(page);
    await start(page).click();
    await ready(page);
    const message = page.locator("#app-error");
    expect(await message.textContent()).toContain(
      "User storage quota is exhausted Quota usage is 12 of 12 bytes. Source archives 8, Job input metadata 4.",
    );
    expect(await message.textContent()).toContain(
      "Waiting alone will not free referenced Source archives.",
    );
    expect(await message.locator("a").getAttribute("href")).toBe(
      "/app/storage/",
    );
    expect(state.requests).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it("reserves lost retry slots across deselection and new conversions, then recovers with the same job and key", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    const originals = new Set(
      Array.from(
        { length: 5 },
        (_, i) => "job_" + (i + 1).toString(16).padStart(32, "0"),
      ),
    );
    await page.route("**/api/v1/jobs/*", (route) => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1);
      if (!id || !originals.has(id)) return route.fallback();
      state.active.delete(id);
      return route.fulfill({
        json: {
          id,
          status: "failed",
          entrypoint: "main.tex",
          fontIds: [],
          canRetry: true,
          errorCode: null,
          errorMessage: null,
          retentionExpiresAt: null,
          previews: [],
          artifacts: [],
        },
      });
    });
    const attempts = new Map<string, string[]>();
    const created = new Map<string, string>();
    await page.route("**/app/api/v1/jobs/*/retry", (route) => {
      const request = route.request();
      const original = new URL(request.url()).pathname.split("/").at(-2) ?? "";
      const key = request.headers()["idempotency-key"] ?? "";
      expect(originals.has(original)).toBe(true);
      expect(key).toBeTruthy();
      expect(request.headers()["x-csrf-token"]).toBe("test-csrf");
      attempts.set(original, [...(attempts.get(original) ?? []), key]);
      const jobId = created.get(key);
      if (!jobId) {
        const id = "job_" + (101 + created.size).toString(16).padStart(32, "0");
        created.set(key, id);
        state.active.add(id);
        state.maxActive = Math.max(state.maxActive, state.active.size);
        return route.abort();
      }
      return route.fulfill({
        json: {
          jobId,
          retryOfJobId: original,
          expiresAt,
          jobTicket: "test-job-ticket-1234567890",
        },
      });
    });
    await page
      .locator("#app-files")
      .setInputFiles(
        Array.from({ length: 5 }, (_, i) => tex("part" + String(i) + ".tex")),
      );
    await ready(page);
    await start(page).click();
    const retry = page.locator("#app-retry-failed-render");
    const notice = page.locator("[data-retry-notice][role=status]");
    await retry.click();
    await notice.waitFor();
    const checkAgain = page.getByRole("button", {
      name: "Check again",
      exact: true,
    });
    expect(await notice.innerText()).toMatch(
      /^Could not confirm the retry for part/,
    );
    expect(await checkAgain.getAttribute("aria-describedby")).toBe(
      await notice.getAttribute("id"),
    );
    const summary = page.locator("#app-render-batch-summary");
    expect(await summary.innerText()).toContain("Not confirmed 3");
    expect(
      await page.locator("#app-render-batch-summary + .actions").isHidden(),
    ).toBe(true);
    expect(await page.locator("#app-pdf-save-scope").isHidden()).toBe(true);
    expect(await summary.innerText()).toContain("Failed 2");
    expect(await page.locator('[data-run="unconfirmed"]').count()).toBe(3);
    expect(await page.locator('[data-run="failed"]').count()).toBe(2);
    expect(created.size).toBe(3);
    expect(state.active.size).toBe(3);
    expect(await start(page).isDisabled()).toBe(true);
    expect(await checkAgain.isEnabled()).toBe(true);
    expect(await retry.isDisabled()).toBe(true);
    expect(await retry.isHidden()).toBe(true);
    await page.locator("#app-render-form").dispatchEvent("submit");
    expect(state.requests).toHaveLength(5);
    await checkAgain.click();
    await ready(page);
    // Checking receipts must not start the other two failed documents.
    expect(created.size).toBe(3);
    expect(state.active.size).toBe(0);
    expect(await notice.isHidden()).toBe(true);
    expect(await retry.isEnabled()).toBe(true);
    await retry.click();
    await expect.poll(() => created.size).toBe(5);
    await notice.waitFor();
    expect(attempts.size).toBe(5);
    expect(state.active.size).toBe(2);
    const pending = page
      .locator(".document-row")
      .filter({ has: page.locator('[data-run="unconfirmed"]') });
    expect(await pending.count()).toBe(2);
    expect(await retry.isHidden()).toBe(true);
    expect(await summary.innerText()).toContain("Not confirmed 2");
    // A spare worker must not implicitly resubmit the three finished files.
    for (const box of await pending.getByRole("checkbox").all()) {
      expect(await start(page).isDisabled()).toBe(true);
      await page.locator("#app-render-form").dispatchEvent("submit");
      expect(await checkAgain.isEnabled()).toBe(true);
      expect(state.requests).toHaveLength(5);
      await box.uncheck();
    }
    expect(await start(page).isEnabled()).toBe(true);
    await start(page).click();
    await finish(page);
    expect(state.requests).toHaveLength(8);
    expect(state.active.size).toBe(2);
    expect(state.maxActive).toBe(3);
    expect(await notice.isVisible()).toBe(true);
    // A fresh file selection must also leave the original receipts reachable.
    await page.locator("#app-reselect").click();
    await page.locator("#app-files").setInputFiles(tex("next.tex"));
    await ready(page);
    await start(page).click();
    await finish(page);
    expect(state.requests).toHaveLength(9);
    await checkAgain.click();
    await finish(page);
    expect(state.active.size).toBe(0);
    expect(state.maxActive).toBe(3);
    expect(created.size).toBe(5);
    for (const keys of attempts.values())
      expect(keys).toEqual([keys[0], keys[0]]);
    expect(await notice.isHidden()).toBe(true);
    expect(await retry.isHidden()).toBe(true);
    expect(errors).toEqual([]);
  });

  it("uses a free slot for a refused document without replaying the unconfirmed one", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    const job = (n: number) => "job_" + String(n).padStart(32, "0");
    const calls = new Map<string, string[]>();
    for (const original of [job(1), job(2)]) {
      const keys: string[] = [];
      calls.set(original, keys);
      await page.route("**/api/v1/jobs/" + original, (route) => {
        state.active.delete(original);
        return route.fulfill({
          json: {
            id: original,
            status: "failed",
            entrypoint: "main.tex",
            canRetry: true,
            fontIds: [],
            previews: [],
            artifacts: [],
            errorCode: null,
            errorMessage: null,
            retentionExpiresAt: null,
          },
        });
      });
      await page.route("**/app/api/v1/jobs/" + original + "/retry", (route) => {
        keys.push(route.request().headers()["idempotency-key"] ?? "");
        if (keys.length === 1)
          return original === job(1)
            ? route.abort()
            : route.fulfill({
                status: 503,
                json: { error: { code: "QUEUE_FULL" } },
              });
        return route.fulfill({
          json: {
            jobId: original === job(1) ? job(3) : job(4),
            retryOfJobId: original,
            expiresAt,
            jobTicket: "test-job-ticket-1234567890",
          },
        });
      });
    }
    await page
      .locator("#app-files")
      .setInputFiles([tex("one.tex"), tex("two.tex")]);
    await ready(page);
    await start(page).click();
    const retry = page.locator("#app-retry-failed-render");
    const check = page.getByRole("button", {
      name: "Check again",
      exact: true,
    });
    await retry.click();
    await check.waitFor();
    expect(await retry.isEnabled()).toBe(true);
    expect(await page.locator('[data-run="unconfirmed"]').count()).toBe(1);
    expect(await page.locator('[data-run="failed"]').count()).toBe(1);
    await retry.click();
    await check.waitFor();
    expect(calls.get(job(1))).toHaveLength(1);
    expect(new Set(calls.get(job(2))).size).toBe(2);
    expect(await retry.isHidden()).toBe(true);
    await check.click();
    await finish(page);
    expect(calls.get(job(1))).toHaveLength(2);
    expect(new Set(calls.get(job(1))).size).toBe(1);
    expect(calls.get(job(2))).toHaveLength(2);
    expect(await page.locator('[data-run="succeeded"]').count()).toBe(2);
    expect(errors).toEqual([]);
  });

  it("keeps a mismatched retry receipt unresolved and releases its key on a definite refusal", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    const original = "job_" + "1".padStart(32, "0");
    const next = "job_" + "3".padStart(32, "0");
    const keys: string[] = [];
    await page.route("**/api/v1/jobs/" + original, (route) => {
      state.active.delete(original);
      return route.fulfill({
        json: {
          id: original,
          entrypoint: "main.tex",
          status: "failed",
          errorCode: null,
          errorMessage: null,
          retentionExpiresAt: null,
          previews: [],
          artifacts: [],
          fontIds: [],
          canRetry: true,
        },
      });
    });
    await page.route("**/app/api/v1/jobs/*/retry", (route) => {
      expect(new URL(route.request().url()).pathname).toBe(
        "/app/api/v1/jobs/" + original + "/retry",
      );
      keys.push(route.request().headers()["idempotency-key"] ?? "");
      if (keys.length === 2)
        return route.fulfill({
          status: 503,
          json: { error: { code: "QUEUE_FULL" } },
        });
      return route.fulfill({
        json: {
          jobId: next,
          jobTicket: "test-job-ticket-1234567890",
          expiresAt,
          retryOfJobId: keys.length === 1 ? next : original,
        },
      });
    });
    await page
      .locator("#app-files")
      .setInputFiles([tex("one.tex"), tex("two.tex")]);
    await ready(page);
    await start(page).click();
    const retry = page.locator("#app-retry-failed-render");
    const notice = page.locator("[data-retry-notice]");
    await retry.click();
    await notice.waitFor();
    expect(
      await page
        .locator(`#app-render-items a[href="/app/jobs/${next}/"]`)
        .count(),
    ).toBe(0);
    await page.getByRole("button", { name: "Check again" }).click();
    await ready(page);
    expect(await notice.isHidden()).toBe(true);
    expect(await page.locator('[data-run="failed"] .issues').count()).toBe(1);
    expect(await page.locator('[data-run="unconfirmed"]').count()).toBe(0);
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0]]);
    await retry.click();
    await page
      .locator(`#app-render-items a[href="/app/jobs/${next}/"]`)
      .waitFor();
    await finish(page);
    expect(keys).toHaveLength(3);
    expect(keys[2]).toBeTruthy();
    expect(keys[2]).not.toBe(keys[0]);
    expect(state.requests).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  it("holds three slots during a status outage and resumes the rest on retry", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    await fastTimers(page);
    for (const n of [1, 2, 3])
      state.statusErrors.add("job_" + String(n).padStart(32, "0"));
    await page
      .locator("#app-files")
      .setInputFiles(Array.from({ length: 4 }, (_, i) => tex(`${i}.tex`)));
    await ready(page);
    await start(page).click();
    await ready(page);
    // A 503 does not mean the Job ended. The server allows five by default
    // per account and that limit can be raised, so keep the browser cap.
    expect(state.requests).toHaveLength(3);
    expect(state.sources).toHaveLength(3);
    expect(state.projects).toHaveLength(3);
    expect(state.active).toEqual(state.statusErrors);
    const polls = state.polls;
    expect(await page.locator("#app-render-items").innerText()).toContain(
      "Status unknown",
    );
    const resume = page.getByRole("button", {
      name: "Send again",
      exact: true,
    });
    await resume.waitFor();
    await checkScreenSpacing(page);
    const accepted = (await page.locator("#app-entrypoints input").all()).slice(
      0,
      3,
    );
    for (const checkbox of accepted) await checkbox.uncheck();
    expect(await start(page).isDisabled()).toBe(true);
    expect(await resume.isDisabled()).toBe(true);
    for (const checkbox of accepted) await checkbox.check();
    state.statusErrors.clear();
    await resume.click();
    await finish(page);
    expect(state.active.size).toBe(0);
    expect(state.polls - polls).toBe(4);
    expect(state.maxActive).toBe(3);
    expect(state.requests).toHaveLength(4);
    expect(state.sources).toHaveLength(4);
    expect(state.projects).toHaveLength(4);
    expect(
      await page.locator('#app-render-items [data-run="succeeded"]').count(),
    ).toBe(4);
    expect(errors).toEqual([]);
  });

  it("names separate projects by document and promotes only a complete PDF archive", async () => {
    const { page, state, errors } = await fixture();
    state.staged = true;
    await page
      .locator("#app-files")
      .setInputFiles([tex("One.tex"), tex("two.notes.tex"), tex("three.tex")]);
    await ready(page);
    await start(page).click();
    await finish(page);
    expect(state.projects).toHaveLength(3);
    expect(state.projects).toEqual(
      expect.arrayContaining([
        { displayName: "One" },
        { displayName: "two.notes" },
        { displayName: "three" },
      ]),
    );
    expect(
      state.requests.every(
        (request) => request.body.projectId === "project_new",
      ),
    ).toBe(true);
    expect(
      await page.locator("#app-render-form .primary:visible").innerText(),
    ).toBe("PDFをまとめて保存");
    expect(await page.locator("#app-pdf-save-scope").isHidden()).toBe(true);
    expect(
      await page
        .locator("#app-download-successful-render")
        .getAttribute("aria-describedby"),
    ).toBeNull();
    expect(await start(page).isEnabled()).toBe(true);
    await page.locator("#app-reselect").click();
    await page
      .locator("#app-files")
      .setInputFiles([tex("one.tex"), tex("two.tex")]);
    await ready(page);
    await page.locator("#app-render-options > summary").click();
    await page.locator("#app-project-name").fill("Series");
    state.staged = false;
    await start(page).click();
    await finish(page);
    expect(state.projects.slice(3)).toEqual(
      expect.arrayContaining([
        { displayName: "Series - one.tex" },
        { displayName: "Series - two.tex" },
      ]),
    );
    expect(
      await page.locator("#app-download-successful-render").isHidden(),
    ).toBe(true);
    expect(
      await page
        .locator("#app-render-form .primary:visible")
        .getAttribute("id"),
    ).toBe("app-render-start");
    await page.locator("#app-project-select").selectOption("project_two");
    await start(page).click();
    await finish(page);
    expect(state.projects).toHaveLength(5);
    expect(
      state.requests.slice(5).map((request) => request.body.projectId),
    ).toEqual(["project_two", "project_two"]);
    expect(errors).toEqual([]);
  });

  it("replays only the lost Project creation with its original key", async () => {
    const { page, state, errors } = await fixture();
    const attempts: { name: string; key: string | undefined }[] = [];
    await page.route("**/app/api/v1/projects", (route) => {
      const request = route.request();
      const { displayName } = request.postDataJSON() as { displayName: string };
      attempts.push({
        name: displayName,
        key: request.headers()["idempotency-key"],
      });
      return attempts.length === 1 ? route.abort() : route.fallback();
    });
    await page
      .locator("#app-files")
      .setInputFiles([tex("one.tex"), tex("two.tex")]);
    await ready(page);
    await start(page).click();
    await ready(page);
    expect(state.requests).toHaveLength(1);
    const completed = state.requests[0]?.body.displayName;
    await page
      .getByRole("checkbox", { name: String(completed), exact: true })
      .uncheck();
    await start(page).click();
    await finish(page);
    expect(attempts).toHaveLength(3);
    expect(
      attempts
        .slice(0, 2)
        .map((attempt) => attempt.name)
        .sort(),
    ).toEqual(["one", "two"]);
    expect(attempts[0]?.key).toBeTruthy();
    expect(attempts[1]?.key).not.toBe(attempts[0]?.key);
    expect(attempts[2]).toEqual(attempts[0]);
    expect(state.requests.map(({ body }) => body.displayName).sort()).toEqual([
      "one.tex",
      "two.tex",
    ]);
    expect(errors).toEqual([]);
  });

  it.each([320, 375, 768, 1024, 1440])(
    "keeps render controls within a %ipx viewport",
    async (width) => {
      const { page, errors } = await fixture();
      await page.setViewportSize({ width, height: 900 });
      await page.locator("#app-files").setInputFiles(tex("document.tex"));
      await ready(page);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      const bounds = await start(page).boundingBox();
      expect(bounds).not.toBeNull();
      expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(
        width,
      );
      await start(page).click();
      await finish(page);
      expect(errors).toEqual([]);
    },
  );

  it("sends a folder as one Source and reports the files left out", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    const folder = await mkdtemp(join(tmpdir(), "app-web-folder-"));
    try {
      for (const { path, bytes } of [
        ...sourceArchiveBenchmarkFiles,
        { path: ".git/config", bytes: Buffer.from("config") },
        { path: ".git/objects/notes.tex", bytes: Buffer.from("object") },
        { path: "report/main.aux", bytes: Buffer.from("aux") },
      ]) {
        const file = join(folder, path);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, bytes);
      }
      await page.locator("#app-directory").setInputFiles(folder);
      const choices = page.getByRole("group", {
        name: "Which document do you want to convert to PDF?",
      });
      await expect.poll(() => choices.getByRole("checkbox").count()).toBe(4);
      expect(await start(page).isDisabled()).toBe(true);
      expect(await page.locator("#app-selection-status").textContent()).toBe(
        "Files to send: 6",
      );
      expect(await page.locator("#app-start-hint").innerText()).toBe(
        "Select a document to convert.",
      );
      expect(await page.locator("#app-output-summary.kv dt").count()).toBe(3);
      const root = basename(folder);
      // WebKit does not pass hidden files of a chosen folder to the page.
      const omitted =
        browserSettings().engine === "webkit"
          ? ["report/main.aux"]
          : [".git/", "report/main.aux"];
      await page
        .getByText(`Not sent, unsupported or hidden: ${omitted.length}`)
        .click();
      expect(
        await page
          .locator("#app-selection-files details[open]")
          .locator("li")
          .allTextContents(),
      ).toEqual(omitted);
      await choices
        .getByRole("checkbox", { name: sourceArchiveEntrypoint })
        .check();
      expect(await page.locator("#app-start-hint").isHidden()).toBe(true);
      await start(page).click();
      await finish(page);
      expect(state.sources).toHaveLength(1);
      // The Source is identical to the ZIP which the other clients create.
      expect(state.sources[0]?.sha256).toBe(sourceArchiveBenchmarkSha256);
      expect(state.requests.map((request) => request.body)).toMatchObject([
        { entrypoint: sourceArchiveEntrypoint, originalFilename: "main.tex" },
      ]);
      expect(state.projects).toEqual([{ displayName: root }]);
      expect(errors).toEqual([]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("converts loose files together and prefers main.tex", async () => {
    const { page, state, errors } = await fixture();
    await page
      .locator("#app-files")
      .setInputFiles([
        tex("refs.bib"),
        tex("main.tex"),
        tex("chapter.tex"),
        tex("figure.png"),
      ]);
    await ready(page);
    expect(await page.locator("#app-entrypoints").isHidden()).toBe(true);
    expect(await page.locator("#app-file-mode").isHidden()).toBe(true);
    await start(page).click();
    await finish(page);
    expect(state.uploads).toEqual([
      Buffer.from(
        zipSourceFiles(
          ["chapter.tex", "figure.png", "main.tex", "refs.bib"].map((name) => ({
            name,
            bytes: Buffer.from(name),
          })),
        ),
      ),
    ]);
    expect(state.requests.map((request) => request.body.entrypoint)).toEqual([
      "main.tex",
    ]);
    expect(state.projects).toEqual([{ displayName: "main" }]);
    expect(errors).toEqual([]);
  });

  it("offers separate and combined conversion for several TeX files", async () => {
    const { page, state, errors } = await fixture(undefined, "en");
    const separate = page.getByRole("radio", {
      name: "Each file as a separate document",
    });
    const together = page.getByRole("radio", {
      name: "Together as one document",
    });
    const files = page.locator("#app-files");
    await files.setInputFiles([tex("one.tex"), tex("two.tex")]);
    await ready(page);
    expect(await separate.isChecked()).toBe(true);
    await separate.press("ArrowDown");
    expect(await together.isChecked()).toBe(true);
    expect(
      await together.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    await expect
      .poll(() => page.locator("#app-selection-status").textContent())
      .toContain("Files to send: 2");
    expect(await start(page).isDisabled()).toBe(true);

    await together.press("ArrowUp");
    await ready(page);
    expect(await separate.isChecked()).toBe(true);
    expect(
      await separate.evaluate((node) => node === document.activeElement),
    ).toBe(true);

    await files.setInputFiles([tex("main.tex"), tex("part.tex")]);
    await ready(page);
    expect(await together.isChecked()).toBe(true);
    await start(page).click();
    await finish(page);
    expect(state.requests.map((request) => request.body.entrypoint)).toEqual([
      "main.tex",
    ]);
    await separate.check();
    await ready(page);
    await start(page).click();
    await finish(page);
    expect(state.sources).toHaveLength(3);
    expect(
      state.requests
        .slice(1)
        .map((request) => request.body.originalFilename)
        .sort(),
    ).toEqual(["main.tex", "part.tex"]);
    expect(errors).toEqual([]);
  });

  it("explains why a set of files cannot be converted", async () => {
    const { page, state, errors } = await fixture(
      undefined,
      "en",
      effectiveResourceLimits({ maxFileCount: 2, maxUploadBytes: 1024 }),
    );
    const files = page.locator("#app-files");
    const error = page.locator("#app-error");
    for (const [selected, message] of [
      [["main.tex", "figure.eps"], "figure.eps cannot be used."],
      [["main.tex", "source.zip"], "Select one ZIP file on its own."],
      [["main.tex", "aux.bib"], "The path of aux.bib cannot be used."],
      [
        ["refs.bib", "figure.png"],
        "The selected files contain no TeX document.",
      ],
      [["main.tex", "a.bib", "b.bib"], "The input can contain up to 2 files."],
    ] as const) {
      await files.setInputFiles(selected.map((name) => tex(name)));
      await expect.poll(() => error.textContent()).toContain(message);
      expect(await start(page).isDisabled()).toBe(true);
      expect(await page.locator("#app-selection-status").textContent()).toBe(
        "",
      );
    }
    await files.setInputFiles([
      tex("main.tex"),
      tex("a.bib", "a".repeat(1025)),
    ]);
    await expect
      .poll(() => error.textContent())
      .toContain("Each file in the ZIP must be 1,024 B or smaller.");
    await files.setInputFiles([tex("main.tex"), tex("a.bib")]);
    await ready(page);
    expect(await error.textContent()).toBe("");
    expect(state.sources).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  it("lists an omitted root even when no files remain to convert", async () => {
    const { page, state } = await fixture(undefined, "en");
    await page.locator("#app-drop-zone").evaluate((zone) => {
      const event = new Event("drop", { cancelable: true });
      const hidden = { name: ".git", isDirectory: true, isFile: false };
      Object.assign(event, {
        dataTransfer: { items: [{ webkitGetAsEntry: () => hidden }] },
      });
      zone.dispatchEvent(event);
    });
    await page.locator("#app-error summary").click();
    await page
      .locator("#app-error")
      .getByText(".git/", { exact: true })
      .waitFor();
    expect(await start(page).isDisabled()).toBe(true);
    expect(state.sources).toEqual([]);
  });

  it("reads a dropped folder and ignores it after a newer selection", async () => {
    const { page, state, errors } = await fixture();
    const drop = () =>
      page.locator("#app-drop-zone").evaluate((zone) => {
        type Entry = {
          name: string;
          isFile: boolean;
          isDirectory: boolean;
          file?: (resolve: (file: File) => void) => void;
          createReader?: () => {
            readEntries: (resolve: (entries: Entry[]) => void) => void;
          };
        };
        const file = (name: string): Entry => ({
          name,
          isFile: true,
          isDirectory: false,
          file: (resolve) => resolve(new File([name], name)),
        });
        const folder = (name: string, children: Entry[]): Entry => ({
          name,
          isFile: false,
          isDirectory: true,
          createReader: () => {
            const rest = [...children];
            return {
              // Browsers return the entries in several parts.
              readEntries: (resolve) => {
                const deliver = () => resolve(rest.splice(0, 1));
                const held = window as unknown as {
                  holdDrop?: boolean;
                  releaseDrop?: () => void;
                };
                if (held.holdDrop) held.releaseDrop = deliver;
                else deliver();
              },
            };
          },
        });
        const thesis = folder("thesis", [
          file("main.tex"),
          folder(".git", [file("config.txt")]),
          folder("images", [file("figure.png"), file("source.svg")]),
          file("refs.bib"),
        ]);
        const event = new Event("drop", { bubbles: true, cancelable: true });
        Object.assign(event, {
          dataTransfer: { items: [{ webkitGetAsEntry: () => thesis }] },
        });
        zone.dispatchEvent(event);
      });
    await drop();
    await ready(page);
    await start(page).click();
    await finish(page);
    expect(state.uploads).toEqual([
      Buffer.from(
        zipSourceFiles(
          ["images/figure.png", "main.tex", "refs.bib"].map((name) => ({
            name,
            bytes: Buffer.from(name.split("/").at(-1) ?? ""),
          })),
        ),
      ),
    ]);
    expect(state.projects).toEqual([{ displayName: "thesis" }]);

    await page.evaluate(() => Object.assign(window, { holdDrop: true }));
    await drop();
    expect(await start(page).isDisabled()).toBe(true);
    await page.locator("#app-files").setInputFiles(tex("newer.tex"));
    await ready(page);
    await page.evaluate(() =>
      (window as unknown as { releaseDrop: () => void }).releaseDrop(),
    );
    await start(page).click();
    await finish(page);
    expect(state.requests[1]?.body.originalFilename).toBe("newer.tex");
    expect(errors).toEqual([]);
  });
});

async function zip(names: string[]): Promise<Buffer> {
  const archive = new yazl.ZipFile(),
    chunks: Buffer[] = [];
  for (const name of names) archive.addBuffer(Buffer.from(name), name);
  const result = new Promise<Buffer>((resolve, reject) => {
    archive.outputStream.on("data", (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on("end", () => resolve(Buffer.concat(chunks)));
    archive.outputStream.on("error", reject);
  });
  archive.end();
  return result;
}
