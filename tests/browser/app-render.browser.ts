import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import type { PreviewRecovery } from "../../packages/contracts/src/index.js";
import { storageDiagnosticsPreference } from "../../packages/contracts/src/storage-diagnostics.js";
import type { DisplayLocale } from "../../packages/shared/src/locale.js";
import {
  effectiveResourceLimits,
  type ResourceLimits,
} from "@latex-renderer/shared/resource-limits";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import { createServer, type Server } from "node:http";
import type { Browser, Locator, Page } from "playwright";
import { previewPng } from "../fixtures/preview-png.js";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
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
  zipStoredFiles,
} from "../../apps/admin-web/src/assets/render-script.js";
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
      await json({ isAdmin: false, sourceLimits });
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
    if (/^\/app\/api\/v1\/jobs\/job_[a-f0-9]{32}$/.test(path)) {
      await json({
        entrypoint: "main.tex",
        status: state.complete ? "succeeded" : "running",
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
      if (state.statusError) {
        await route.fulfill({ status: 503 });
        return;
      }
      const id = path.split("/").at(-1) ?? "";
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
  async function openJob(
    status: "queued" | "failed" | "succeeded",
    visitor: "user" | "other" = "user",
    eligibility:
      "ready" | "no source" | "expired source" | "read only" = "ready",
  ) {
    const { page, errors } = await fixture();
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
        await route.fulfill(
          row
            ? {
                json: {
                  id,
                  status: row.status,
                  errorCode: row.error_code,
                  errorMessage: row.error_message,
                  retentionExpiresAt: null,
                  artifacts:
                    row.status === "succeeded"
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
    };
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
    const { page, database, jobId, jobApi, jobMutations, errors, url, detail } =
      await openJob("queued");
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
    expect(jobMutations).toEqual([]);
    expect(page.url()).toBe(url);

    page.once("dialog", (dialog) => dialog.accept());
    await cancel.click();
    await page
      .getByRole("status")
      .filter({ hasText: "中止を要求しました。" })
      .waitFor();
    await detail.getByText("中止", { exact: true }).waitFor();
    expect(await cancel.count()).toBe(0);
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

  it("checks a Job less often while it waits for resources, and at once when shown or canceled", async () => {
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
    // Showing the page ends the current wait, so each step below starts with a
    // new status read and records the delay chosen for its answer.
    const nextDelay = async (action: () => Promise<unknown>) => {
      const before = (await timers.delays()).length,
        previousReads = reads;
      await action();
      await expect
        .poll(async () => (await timers.delays()).length)
        .toBe(before + 1);
      expect(reads).toBe(previousReads + 1);
      return (await timers.delays()).at(-1) ?? 0;
    };
    const show = () => timers.setHidden(false);

    setWaiting(true);
    const short = await nextDelay(show);
    expect(short).toBeGreaterThanOrEqual(3_000);
    expect(short).toBeLessThanOrEqual(5_000);
    await timers.setHidden(true);
    const hidden = await nextDelay(timers.endLast);
    expect(hidden).toBeGreaterThanOrEqual(10_000);
    expect(hidden).toBeLessThanOrEqual(15_000);
    setWaiting(false);
    expect(await nextDelay(show)).toBe(1_500);
    setWaiting(true);
    expect(await nextDelay(timers.endLast)).toBeGreaterThanOrEqual(3_000);

    const waits = (await timers.delays()).length;
    page.once("dialog", (dialog) => dialog.accept());
    await page
      .getByRole("button", { name: "ジョブを中止", exact: true })
      .click();
    await detail.getByText("中止", { exact: true }).waitFor();
    // The final state requests no further status read.
    expect(await timers.delays()).toHaveLength(waits);
    expect(errors).toEqual([]);
  });

  it("confirms deletion of a completed Job and returns to conversion history", async () => {
    const { page, database, jobId, jobApi, jobMutations, errors, url } =
      await openJob("succeeded");
    const remove = page.getByRole("button", {
      name: "ジョブを削除",
      exact: true,
    });
    await dismissConfirmation(page, remove);
    expect(jobMutations).toEqual([]);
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
    const { database, jobId, page, projectId, url } =
      await openJob("succeeded");
    database.raw
      .prepare(
        "INSERT INTO project_final_versions(project_id,job_id,marked_at) VALUES (?,?,?)",
      )
      .run(projectId, jobId, new Date().toISOString());
    page.once("dialog", (dialog) => dialog.accept());
    await page
      .getByRole("button", { name: "ジョブを削除", exact: true })
      .click();
    const error = page.locator("#app-error");
    const guide = error.getByRole("link", {
      name: "プロジェクトの最終版の使い方",
    });
    await guide.waitFor();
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
      await page.getByRole("button", { name: "再実行", exact: true }).count(),
    ).toBe(0);
    const state = database.raw.prepare(
      "UPDATE jobs SET status=?,completed_at=? WHERE id=?",
    );
    state.run("failed", new Date().toISOString(), jobId);
    await detail.getByText("変換失敗", { exact: true }).waitFor();
    const retry = page.getByRole("button", { name: "再実行", exact: true });
    await retry.waitFor();
    expect(
      await page
        .getByRole("button", { name: "ジョブを中止", exact: true })
        .count(),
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
          .getByRole("button", { name: "ジョブを削除", exact: true })
          .isDisabled(),
      ).toBe(true);
      expect(jobMutations).toEqual([]);
    } finally {
      dropResponse();
    }
    await page.locator("#app-error summary").waitFor();
    expect(await retry.isEnabled()).toBe(true);
    expect(page.url()).toBe(url);

    await retry.click();
    await page.waitForURL(new URL(`/app/jobs/${created.jobId}/`, url).href);
    await detail.getByText("待機中", { exact: true }).waitFor();
    const original = page.getByRole("link", { name: jobId, exact: true });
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
    await detail.getByText("変換成功", { exact: true }).waitFor();
    expect(
      await detail
        .getByRole("button", { name: "PDF", exact: true })
        .isEnabled(),
    ).toBe(true);
    expect(errors).toEqual([]);
  });

  it.each(["no source", "expired source", "read only"] as const)(
    "hides whole-Job retry for an owned terminal Job with %s",
    async (eligibility) => {
      const { page, database, jobId, jobApi, jobMutations, detail, errors } =
        await openJob("failed", "user", eligibility);
      expect(
        await detail.getByText("変換失敗", { exact: true }).isVisible(),
      ).toBe(true);
      expect(
        await page.getByRole("button", { name: "再実行", exact: true }).count(),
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
      for (const name of ["ジョブを中止", "ジョブを削除", "再実行"])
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
      await expect.poll(() => status.textContent()).toBe("Projects loaded: 2");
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
    [true, "L'archive ZIP ne doit pas dépasser 1.0 KiB."],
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
      expect(
        await card
          .getByRole("link", { name: "Source ZIPをダウンロード" })
          .getAttribute("href"),
      ).toBe(`/app/api/v1/sources/${String(request.body.sourceId)}/archive`);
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

  it("shows quota usage, cleanup guidance and a History link without retrying admission", async () => {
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
      "/app/history/",
    );
    expect(state.requests).toHaveLength(1);
    expect(errors).toEqual([]);
  });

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
