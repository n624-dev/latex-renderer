import { createHash } from "node:crypto";
import type { PreviewRecovery } from "../../packages/contracts/src/index.js";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import { createServer, type Server } from "node:http";
import type { Browser, Locator, Page } from "playwright";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
import { routeWebFonts } from "../helpers/browser-web-fonts.js";
import { readFixtureBody } from "../helpers/fixture-http.js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import yazl from "yazl";
import { zipSingleTex } from "../../apps/admin-web/src/assets/render-script.js";
import { styles } from "../../apps/admin-web/src/assets/styles.js";

// Real browser, real File/crypto/fetch/DOM, shipped HTML/CSS/script. The API
// boundary is simulated; this does not claim to run TeX or production auth.
const expiresAt = "2099-01-01T00:00:00.000Z";
const previewPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT1cAAAAASUVORK5CYII=",
  "base64",
);
const previewSha = createHash("sha256").update(previewPng).digest("hex");
const web = createWebApp({ archive: new Uint8Array() } as ClientDistribution);
const ownedJobId = `job_${"a".repeat(32)}`;
const retryJobId = `job_${"b".repeat(32)}`;
const ownedJobPath = `/app/jobs/${ownedJobId}/`;
const ownedJobApi = `/app/api/v1/jobs/${ownedJobId}`;
let browser: Browser | undefined;
const pages: Page[] = [];
const uploadServers: Server[] = [];
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.close()));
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

async function fixture(beforeSession?: (page: Page) => Promise<void>) {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser);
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
    statusError: false,
    sourceGate: Promise.resolve(),
    lazyPages: 0,
    previewReady: undefined as number | undefined,
    previewRecovery: undefined as PreviewRecovery | undefined,
    previewPending: 0,
    previewCalls: [] as number[],
    previewDigestMismatch: false,
    ownedJobs: new Map<string, string>(),
    jobMutations: [] as Array<{
      path: string;
      method: string;
      csrfToken: string | undefined;
      idempotencyKey: string | undefined;
    }>,
  };
  // WebKit's interception protocol does not expose Blob request bytes through
  // postDataBuffer(). Receive real network bytes instead, in both engines;
  // never replace a missing body with an empty successful synthetic upload.
  const server = createServer((request, response) => {
    void (async () => {
      try {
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
        errors.push("Fixture upload failed");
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
  await page.route("**/*", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, json: body });
    if (request.url().split("/").slice(0, 3).join("/") !== origin) {
      errors.push("unexpected external request");
      await route.abort();
      return;
    }
    if (request.isNavigationRequest() || path === "/app/assets/app.js") {
      const response = await web.request(request.url(), {
        headers: { "Accept-Language": "ja" },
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
    if (path === "/app/assets/site.js") {
      await route.fulfill({ contentType: "text/javascript", body: "" });
      return;
    }
    if (path === "/auth/session") {
      await json({ csrfToken: "test-csrf" });
      return;
    }
    if (path === "/app/api/v1/me") {
      await sessionReady;
      await json({ isAdmin: false });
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
    if (path === "/app/api/v1/jobs") {
      await json({ items: [], hasMore: false });
      return;
    }
    if (
      request.method() !== "GET" &&
      [ownedJobApi, `${ownedJobApi}/cancel`, `${ownedJobApi}/retry`].includes(
        path,
      )
    ) {
      state.jobMutations.push({
        path,
        method: request.method(),
        csrfToken: request.headers()["x-csrf-token"],
        idempotencyKey: request.headers()["idempotency-key"],
      });
      if (path === `${ownedJobApi}/cancel`) {
        state.ownedJobs.set(ownedJobId, "canceled");
        await json(
          { id: ownedJobId, cancelRequestedAt: new Date().toISOString() },
          202,
        );
      } else if (path === `${ownedJobApi}/retry`) {
        state.ownedJobs.set(retryJobId, "queued");
        await json(
          {
            jobId: retryJobId,
            jobTicket: "test-job-ticket-1234567890",
            expiresAt,
            retryOfJobId: ownedJobId,
          },
          202,
        );
      } else {
        state.ownedJobs.set(ownedJobId, "deleting");
        await route.fulfill({ status: 204 });
      }
      return;
    }
    if (/^\/app\/api\/v1\/jobs\/job_[a-f0-9]{32}$/.test(path)) {
      await json({
        entrypoint: "main.tex",
        status:
          state.ownedJobs.get(path.split("/").at(-1) ?? "") ??
          (state.complete ? "succeeded" : "running"),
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
        await json({ error: { code: state.ticketError } }, 503);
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
      if (state.statusError) {
        await route.fulfill({ status: 503 });
        return;
      }
      const id = path.split("/").at(-1) ?? "";
      if (state.complete) state.active.delete(id);
      await json({
        id,
        status:
          state.ownedJobs.get(id) ??
          (state.svgFailed
            ? "failed"
            : state.resourceWait
              ? "queued"
              : state.complete
                ? "succeeded"
                : "running"),
        errorCode: state.resourceWait ? "HOST_RESOURCE_WAIT" : null,
        errorMessage: state.resourceWait
          ? "空きメモリ不足。利用可能: 700MiB、開始条件: 704MiB。待機だけではJobを失敗にしません。"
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
  return { page, state, errors };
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
        Math.min(delay ?? 0, 10),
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

describe("Owned Job detail actions in the selected browser", () => {
  async function openJob(status: "queued" | "failed" | "succeeded") {
    const result = await fixture();
    const { page, state } = result;
    state.ownedJobs.set(ownedJobId, status);
    const url = new URL(ownedJobPath, page.url()).href;
    await page.goto(url);
    const detail = page.locator("#app-job-detail");
    await detail.getByRole("heading", { name: "main.tex" }).waitFor();
    expect(await page.locator("#admin-link").isVisible()).toBe(false);
    return { ...result, url, detail };
  }

  async function dismissConfirmation(page: Page, button: Locator) {
    let type: string | undefined;
    page.once("dialog", (dialog) => {
      type = dialog.type();
      return dialog.dismiss();
    });
    await button.click();
    expect(type).toBe("confirm");
  }

  it("confirms cancellation of a queued Job and renders the canceled status", async () => {
    const { page, state, errors, url, detail } = await openJob("queued");
    const cancel = page.getByRole("button", {
      name: "ジョブを中止",
      exact: true,
    });
    expect(await detail.getByText("待機中", { exact: true }).isVisible()).toBe(
      true,
    );
    expect(
      await page
        .getByRole("button", { name: "ジョブを削除", exact: true })
        .count(),
    ).toBe(0);
    expect(
      await page.getByRole("button", { name: "再実行", exact: true }).count(),
    ).toBe(0);

    await dismissConfirmation(page, cancel);
    expect(state.jobMutations).toEqual([]);
    expect(page.url()).toBe(url);

    page.once("dialog", (dialog) => dialog.accept());
    await cancel.click();
    await page
      .getByRole("status")
      .filter({ hasText: "中止を要求しました。" })
      .waitFor();
    await detail.getByText("中止", { exact: true }).waitFor();
    expect(await cancel.count()).toBe(0);
    expect(state.jobMutations).toEqual([
      {
        path: `${ownedJobApi}/cancel`,
        method: "POST",
        csrfToken: "test-csrf",
        idempotencyKey: undefined,
      },
    ]);
    expect(errors).toEqual([]);
  });

  it("confirms deletion of a completed Job and returns to conversion history", async () => {
    const { page, state, errors, url } = await openJob("succeeded");
    const remove = page.getByRole("button", {
      name: "ジョブを削除",
      exact: true,
    });
    await dismissConfirmation(page, remove);
    expect(state.jobMutations).toEqual([]);
    expect(page.url()).toBe(url);

    page.once("dialog", (dialog) => dialog.accept());
    const [navigation] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().isNavigationRequest(),
      ),
      remove.click(),
    ]);
    expect(navigation.url()).toBe(new URL("/app/history/", url).href);
    expect(navigation.status()).toBe(200);
    await page.getByRole("heading", { name: "変換履歴" }).waitFor();
    expect(state.jobMutations).toEqual([
      {
        path: ownedJobApi,
        method: "DELETE",
        csrfToken: "test-csrf",
        idempotencyKey: undefined,
      },
    ]);
    expect(errors).toEqual([]);
  });

  it("retries the whole failed Job and opens the new Job detail", async () => {
    const { page, state, errors, url, detail } = await openJob("failed");
    expect(
      await detail.getByText("変換失敗", { exact: true }).isVisible(),
    ).toBe(true);
    expect(
      await page
        .getByRole("button", { name: "ジョブを中止", exact: true })
        .count(),
    ).toBe(0);
    await page.getByRole("button", { name: "再実行", exact: true }).click();
    await page.waitForURL(new URL(`/app/jobs/${retryJobId}/`, url).href);
    await detail.getByText("待機中", { exact: true }).waitFor();
    expect(state.jobMutations).toMatchObject([
      { path: `${ownedJobApi}/retry`, method: "POST", csrfToken: "test-csrf" },
    ]);
    expect(state.jobMutations[0]?.idempotencyKey).toMatch(/^[a-f0-9-]{36}$/);
    expect(errors).toEqual([]);
  });
});

describe("App render in the selected browser", () => {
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
    "requests only the selected missing PNG, retries pending generation and verifies SHA before opening: mismatch=%s",
    async (mismatch) => {
      const { page, state, errors } = await fixture();
      await fastTimers(page);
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
      await select.selectOption("3");
      const opened = page.waitForEvent("popup");
      await page
        .getByRole("button", { name: "プレビュー", exact: true })
        .click();
      const popup = await opened;
      pages.push(popup);
      await expect.poll(() => state.previewCalls.length).toBe(2);
      expect(state.previewCalls).toEqual([3, 3]);
      if (mismatch) {
        await expect
          .poll(() => page.locator("#app-error").textContent())
          .toContain("SHA-256");
        await expect.poll(() => popup.isClosed()).toBe(true);
      } else {
        await expect.poll(() => popup.url()).toMatch(/^blob:/);
        expect(await page.locator("#app-error").textContent()).toBe("");
      }
      expect(state.requests).toHaveLength(1);
      expect(errors).toEqual([]);
    },
  );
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
      const pdf = result.getByRole("button", { name: "PDF", exact: true });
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
    await page.locator("#app-render-options > summary").click();
    await page.locator("#app-render-engine").selectOption("xelatex");
    await page.locator("#app-files").setInputFiles(tex("staged.tex"));
    await ready(page);
    await page.locator("#app-render-svg").check();
    await start(page).click();
    await expect.poll(() => state.requests[0]?.body.engine).toBe("xelatex");
    await expect
      .poll(() =>
        page.getByRole("button", { name: "PDF", exact: true }).count(),
      )
      .toBe(1);
    await expect
      .poll(() => page.locator("body").textContent())
      .toContain("SVG: 変換中");
    state.svgFailed = true;
    state.complete = true;
    await expect
      .poll(() => page.locator("body").textContent())
      .toContain("部分成功");
    const retry = page.getByRole("button", {
      name: "SVGだけ再試行",
      exact: true,
    });
    await expect.poll(() => retry.count()).toBe(1);
    await retry.click();
    await expect.poll(() => state.svgRetries.length).toBe(1);
    await expect
      .poll(() => page.locator("body").textContent())
      .toContain("SVG: 変換成功");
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
    await page.locator("#app-render-options > summary").click();
    let release!: () => void;
    state.sourceGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.locator("#app-files").setInputFiles(tex("first.tex"));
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
    await page.locator("#app-render-options > summary").click();
    let release!: () => void;
    state.sourceGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.locator("#app-files").setInputFiles(tex("submitted.tex"));
    await ready(page);
    await page.locator("#app-project-name").fill("Submitted name");
    await start(page).click();
    await expect.poll(() => state.sources.length).toBe(1);
    await page.locator("#app-project-name").fill("Changed name");
    await page.locator("#app-files").setInputFiles([]);
    release();
    await page.waitForFunction(() =>
      document
        .querySelector("#app-render-items")
        ?.textContent.includes("変換成功"),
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
          "サーバー資源の空きを待っています",
        ),
      )
      .toBe(true);
    expect(await page.locator("#app-render-items").textContent()).toContain(
      "704MiB",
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
    const links = cards.getByRole("link", { name: "ジョブ詳細" });
    await expect.poll(() => links.count()).toBe(2);
    state.complete = true;
    await finish(page);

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
          .getByRole("link", { name: "ジョブ詳細" })
          .getAttribute("href"),
      ).toBe(`/app/jobs/${id}/`);
    }
    await links.first().click();
    await page
      .locator("#app-job-detail")
      .getByRole("heading", { name: "main.tex" })
      .waitFor();
    await page.getByRole("button", { name: "再実行", exact: true }).waitFor();
    await page
      .getByRole("button", { name: "ジョブを削除", exact: true })
      .waitFor();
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

  it.each(["capacity", "permanent"])(
    "stops bounded %s failures without an infinite loop",
    async (failure) => {
      const { page, state, errors } = await fixture();
      state.capacityAlways = failure === "capacity";
      state.ticketError = failure === "permanent" ? "MAINTENANCE" : "";
      await fastTimers(page);
      await page.locator("#app-files").setInputFiles(tex("one.tex"));
      await ready(page);
      await start(page).click();
      await ready(page);
      expect(state.requests).toHaveLength(failure === "capacity" ? 6 : 1);
      expect(new Set(state.requests.map((r) => r.key)).size).toBe(1);
      expect(state.projects).toHaveLength(1);
      expect(errors).toEqual([]);
    },
  );

  it("does not admit more queued Jobs after status tracking is exhausted", async () => {
    const { page, state, errors } = await fixture();
    state.statusError = true;
    await fastTimers(page);
    await page
      .locator("#app-files")
      .setInputFiles(Array.from({ length: 7 }, (_, i) => tex(`${i}.tex`)));
    await ready(page);
    await start(page).click();
    await ready(page);
    expect(state.requests).toHaveLength(3);
    expect(state.active.size).toBe(3);
    expect(await page.locator("#app-render-items").textContent()).toContain(
      "開始していません",
    );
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
