import { fontPage, own, shared } from "../fixtures/fonts.js";
import { localizedAppScript } from "../../apps/admin-web/src/assets/localized-app-script.js";
import { appRenderPage } from "../../apps/admin-web/src/templates-app.js";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Browser, Route } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import {
  browserSettings,
  launchTestBrowser,
  newTestPage,
  routeConnectionCheck,
} from "../helpers/browser-engine.js";
import { routeWebFonts } from "../helpers/browser-web-fonts.js";
import { holdLongTimers } from "../helpers/held-timers.js";
import { localizedAdminScript } from "../../apps/admin-web/src/assets/admin-script.js";
import { adminPage } from "../../apps/admin-web/src/templates-admin.js";
import { siteCatalog } from "../../apps/admin-web/src/site-messages.js";
import { adminLabels } from "../../apps/admin-web/src/admin-messages.js";
import { readBrowserAsset } from "../../apps/admin-web/src/browser-assets.js";
import { styles } from "../../apps/admin-web/src/assets/styles.js";
import type { DisplayLocale } from "../../packages/shared/src/locale.js";
import { inspectZipCandidates } from "../../apps/admin-web/src/browser/render/zip-inspection.js";
import {
  zipSingleTex,
  zipStoredFiles,
} from "../../apps/admin-web/src/browser/render/zip-writer.js";
import {
  readSourceZipEntries,
  sourceArchiveBenchmarkFiles,
  sourceArchiveBenchmarkSha256,
  sourceArchiveEntrypoint,
} from "../fixtures/source-archive.mjs";

const origin = "https://renderer.invalid",
  sourceId = `source_${"a".repeat(32)}`;
const jobId = (n: number) => `job_${String(n).padStart(32, "0")}`;
let browser: Browser;
const pages: Awaited<ReturnType<typeof newTestPage>>[] = [];
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.close()));
});
afterAll(async () => {
  await browser.close();
});

async function fixture(
  intercept: (route: Route) => Promise<boolean>,
  {
    slowFile = false,
    controlTime = false,
    locale = "ja",
  }: {
    slowFile?: boolean;
    controlTime?: boolean;
    locale?: DisplayLocale;
  } = {},
) {
  const page = await newTestPage(browser);
  page.setDefaultTimeout(8_000);
  pages.push(page);
  if (controlTime) await page.clock.install();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  if (slowFile)
    await page.addInitScript(() => {
      const fetchOriginal = globalThis.fetch.bind(globalThis);
      const capture = globalThis as typeof globalThis & {
        uploadBodies: number[][];
      };
      capture.uploadBodies = [];
      // WebKit's intercepted Request omits Blob bodies. Observe the exact
      // supplied bytes in-page, then forward the original fetch unchanged.
      globalThis.fetch = async (input, init) => {
        if (init?.method === "PUT" && init.body instanceof Blob)
          capture.uploadBodies.push(
            Array.from(new Uint8Array(await init.body.arrayBuffer())),
          );
        return fetchOriginal(input, init);
      };
      File.prototype.arrayBuffer = async function () {
        const bytes = await Blob.prototype.arrayBuffer.bind(this)();
        if (this.name.startsWith("A.")) {
          await new Promise<void>((resolve) => {
            (
              globalThis as typeof globalThis & { releaseA?: () => void }
            ).releaseA = resolve;
          });
          document.body.dataset.readA = "complete";
        }
        return bytes;
      };
    });
  let next = 0;
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/admin/api/v1/notifications")
      return route.fulfill({ json: { items: [] } });
    if (await intercept(route)) return;
    if (url.pathname === "/app/")
      return route.fulfill({
        contentType: "text/html",
        body: appRenderPage(locale),
      });
    if (url.pathname === "/app/assets/app.js")
      return route.fulfill({
        contentType: "application/javascript",
        body: localizedAppScript(locale, "render"),
      });
    if (
      url.pathname === "/admin/assets/site.js" ||
      url.pathname === "/app/assets/site.js"
    )
      return route.fulfill({
        contentType: "application/javascript",
        body: readBrowserAsset("site"),
      });
    if (
      url.pathname === "/admin/assets/styles.css" ||
      url.pathname === "/app/assets/styles.css"
    )
      return route.fulfill({ contentType: "text/css", body: styles });
    if (
      url.pathname === "/app/api/v1/jobs" ||
      url.pathname === "/app/api/v1/projects"
    )
      return route.fulfill({
        json: { items: [], hasMore: false, nextCursor: null },
      });
    if (url.pathname === "/app/api/v1/me")
      return route.fulfill({
        json: { role: "owner", userId: "user_fixture", isAdmin: true },
      });
    if (url.pathname === "/admin/api/v1/me")
      return route.fulfill({ json: { role: "owner", userId: "user_fixture" } });
    if (url.pathname === "/auth/session")
      return route.fulfill({ json: { csrfToken: "fixture-csrf" } });
    if (url.pathname === "/app/api/v1/environment")
      return route.fulfill({ json: { engines: ["lualatex"] } });
    if (url.pathname.endsWith("/render-targets"))
      return route.fulfill({
        json: {
          items: [
            {
              apiKeyId: "key_fixture",
              apiKeyName: "Fixture",
              serviceAccountId: "sa_fixture",
              serviceAccountName: "Fixture",
              userId: "user_fixture",
              userLabel: "Fixture",
            },
          ],
        },
      });
    if (url.pathname.endsWith("/source-tickets"))
      return route.fulfill({
        json: {
          sourceId,
          uploadRequired: true,
          uploadTicket: "fixture-source-upload-ticket",
          uploadUrl: `${origin}/api/v1/sources/${sourceId}/content`,
          expiresAt: "2099-01-01T00:00:00Z",
        },
      });
    if (url.pathname.endsWith("/render-tickets"))
      return route.fulfill({ json: ticket(++next) });
    if (route.request().method() === "PUT")
      return route.fulfill({ status: 204 });
    if (/^\/api\/v1\/jobs\/job_[a-f0-9]{32}$/.test(url.pathname))
      return route.fulfill({
        json: job(url.pathname.split("/").at(-1) ?? "", "succeeded"),
      });
    if (url.pathname === "/favicon.ico") return route.fulfill({ status: 204 });
    errors.push(`Unexpected request: ${url.pathname}`);
    return route.abort();
  });
  await routeConnectionCheck(page, origin);
  await routeWebFonts(page, origin);
  await page.goto(`${origin}/app/`);
  await page
    .locator("#app-files:visible,#session-pending #app-error:not(:empty)")
    .first()
    .waitFor({ state: "attached" });
  await page
    .locator("#app-render-options")
    .evaluate((node: HTMLDetailsElement) => {
      node.open = true;
    });
  return { page, errors };
}
function ticket(n: number) {
  return {
    jobId: jobId(n),
    jobTicket: `fixture-job-ticket-${n}`,
    expiresAt: "2099-01-01T00:00:00Z",
  };
}
function job(id: string, status: string) {
  return {
    id,
    status,
    errorCode: null,
    errorMessage: null,
    retentionExpiresAt: null,
    artifacts: [],
    previews: [],
  };
}
function zip(names = ["main.tex"], content = "Fixture") {
  return Buffer.from(
    zipStoredFiles(
      names.map((name) => ({ name, bytes: Buffer.from(content) })),
    ),
  );
}
async function prepare(page: (typeof pages)[number], names = ["main.tex"]) {
  await page.locator("#app-files").setInputFiles({
    name: "project.zip",
    mimeType: "application/zip",
    buffer: zip(names),
  });
  await page.locator("#app-render-form").waitFor();
  await page
    .locator("#app-render-options")
    .evaluate((node: HTMLDetailsElement) => {
      node.open = true;
    });
  if (names.length > 1 && !names.includes("main.tex"))
    await page.locator("#toggle-choices").click();
  await page.locator("#render-target").selectOption("key_fixture");
  await expect
    .poll(() => page.locator("#app-render-start").isEnabled())
    .toBe(true);
}

it("keeps management options out of the document when job write access is denied", async () => {
  let attempts = 0;
  const { page, errors } = await fixture(async (route) => {
    if (!route.request().url().endsWith("/render-targets")) return false;
    attempts++;
    await route.fulfill({
      status: 403,
      json: { error: { code: "ADMIN_FORBIDDEN" } },
    });
    return true;
  });
  await expect.poll(() => attempts).toBe(1);
  await page.locator("#app-files").setInputFiles({
    name: "one.tex",
    mimeType: "text/plain",
    buffer: Buffer.from("fixture"),
  });
  await page.locator("#app-render-start:enabled").waitFor();
  expect(
    await page
      .locator(
        "#render-target,#render-now,#create-source-ref,#render-items,#toggle-choices",
      )
      .count(),
  ).toBe(0);
  expect(errors).toEqual([]);
});

it("shows who will own delegated results and keeps those jobs out of personal detail links", async () => {
  const submitted: unknown[] = [];
  const { page, errors } = await fixture(async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/app/api/v1/fonts") {
      await route.fulfill({ json: fontPage });
      return true;
    }
    if (path.endsWith("/render-tickets"))
      submitted.push(route.request().postDataJSON());
    if (!route.request().url().endsWith("/render-targets")) return false;
    await route.fulfill({
      json: {
        items: [
          {
            apiKeyId: "key_fixture",
            apiKeyName: "Key",
            serviceAccountId: "sa",
            serviceAccountName: "Account",
            userId: "other",
            userLabel: "Other Owner",
          },
          {
            apiKeyId: "key_second",
            apiKeyName: "Key",
            serviceAccountId: "sa_second",
            serviceAccountName: "PDF",
            userId: "second",
            userLabel: "Aki",
          },
        ],
      },
    });
    return true;
  });
  await page.locator("#app-files").setInputFiles({
    name: "one.tex",
    mimeType: "text/plain",
    buffer: Buffer.from("fixture"),
  });
  await page.locator("#render-target").waitFor();
  expect(await page.locator("#render-target").inputValue()).toBe("");
  expect(
    await page.locator('label[for="render-target"] strong').innerText(),
  ).toBe("使用するAPIキー");
  expect(
    await page
      .locator('#render-target option[value="key_fixture"]')
      .getAttribute("aria-label"),
  ).toBe("名前: Key — 所有者: Other Owner — サービスアカウント: Account");
  await page.locator("#app-render-fonts > summary").click();
  const privateFont = page.locator(
    `#app-render-fonts input[value="${own.id}"]`,
  );
  await privateFont.check();
  await page.locator("#render-target").selectOption("key_fixture");
  expect(await privateFont.isHidden()).toBe(true);
  expect(await privateFont.isChecked()).toBe(false);
  const target = page.locator("#render-target");
  const owner = page.locator("#app-output-summary #result-owner[role=status]");
  expect(await target.getAttribute("aria-describedby")).toBe("result-owner");
  await target.selectOption("key_second");
  expect(await target.locator("option:checked").textContent()).toBe(
    "Key（Aki、PDF）",
  );
  expect(await page.locator("#app-output-summary dt").innerText()).toBe(
    "結果の持ち主",
  );
  expect(await owner.innerText()).toBe("Aki");
  expect(await page.locator("#app-output-summary").innerText()).not.toContain(
    "Other Owner",
  );
  await target.selectOption("key_fixture");
  expect(await owner.innerText()).not.toContain("Aki");
  await page.locator(`#app-render-fonts input[value="${shared.id}"]`).check();
  expect(
    await page.locator("#result-owner[role=status]").innerText(),
  ).toContain("Other Owner");
  expect(await target.locator("option:checked").textContent()).toBe(
    "Key（Other Owner、Account）",
  );
  expect(
    await target.locator("option:checked").getAttribute("title"),
  ).toContain("サービスアカウント: Account");
  await page.locator("#app-render-start").click();
  await page
    .locator(`#render-items a[href="/admin/jobs/?job=${jobId(1)}"]`)
    .waitFor({ state: "attached" });
  expect(submitted).toMatchObject([
    { apiKeyId: "key_fixture", fontIds: [shared.id] },
  ]);
  expect(
    await page.locator("#render-items a[href^='/app/jobs/']").count(),
  ).toBe(0);
  expect(await page.locator("#render-batch-summary").isVisible()).toBe(false);
  expect(errors).toEqual([]);
});

it("requires a verified account and retries the session before accepting a batch", async () => {
  let profiles = 0,
    targets = 0;
  const { page, errors } = await fixture(async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/render-targets")) targets++;
    if (path !== "/app/api/v1/me" || ++profiles > 1) return false;
    await route.fulfill({ status: 503, json: {} });
    return true;
  });
  await page.locator("#session-pending #app-error:not(:empty)").waitFor();
  expect(targets).toBe(0);
  expect(await page.locator("#app-render-start").isDisabled()).toBe(true);
  await page
    .getByRole("link", { name: siteCatalog("ja").reloadPage, exact: true })
    .click();
  await page.locator("#app-files").waitFor();
  await prepare(page);
  expect(profiles).toBe(2);
  expect(await page.locator("#app-error").textContent()).toBe("");
  expect(errors).toEqual([]);
});

it("uses recovered render targets for inspection after the first read fails", async () => {
  let reads = 0;
  const { page, errors } = await fixture(async (route) => {
    if (!route.request().url().endsWith("/render-targets") || ++reads > 1)
      return false;
    await route.fulfill({ status: 503, json: {} });
    return true;
  });
  await expect
    .poll(() => page.locator("#app-error").textContent())
    .toContain("503");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page
    .locator("#render-target option[value=key_fixture]")
    .waitFor({ state: "attached" });
  await prepare(page);
  expect(await page.locator("#app-error").textContent()).toBe("");
  expect(errors).toEqual([]);
});

it.each(["source-tickets", "render-tickets"])(
  "replays only the lost %s request with its original key and body",
  async (stage) => {
    const attempts: { key: string | undefined; body: string | null }[] = [];
    let sources = 0,
      jobs = 0;
    const { page, errors } = await fixture(async (route) => {
      const request = route.request();
      if (request.url().endsWith("/source-tickets")) sources++;
      if (request.url().endsWith("/render-tickets")) jobs++;
      if (!request.url().endsWith("/" + stage)) return false;
      attempts.push({
        key: request.headers()["idempotency-key"],
        body: request.postData(),
      });
      if (attempts.length !== 1) return false;
      await route.abort("connectionreset");
      return true;
    });
    await prepare(page);
    await page.locator("#app-render-svg").check();
    await page.locator("#app-render-start").click();
    const t = adminLabels("ja");
    const retry = page.getByRole("button", {
      name: t("retryWithTheSameInput"),
    });
    await retry.waitFor();
    await page.evaluate(() => {
      (document.querySelector("#app-render-svg") as HTMLInputElement).checked =
        false;
      (document.querySelector("#render-target") as HTMLSelectElement).value =
        "";
    });
    await retry.click();
    await expect
      .poll(() => page.locator("#render-status").textContent())
      .toBe(t("allProcessingFinished"));
    expect(attempts[0]?.key).toBeTruthy();
    expect(attempts).toEqual([attempts[0], attempts[0]]);
    expect([sources, jobs]).toEqual(
      stage === "source-tickets" ? [2, 1] : [1, 2],
    );
    expect(errors).toEqual([]);
  },
);

it.each(["reserve", "upload"])(
  "stops a shared Source at %s when all selected documents are canceled",
  async (stage) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = false,
      uploads = 0,
      jobs = 0;
    const { page, errors } = await fixture(async (route) => {
      const request = route.request();
      if (request.url().endsWith("/render-tickets")) jobs++;
      const put = request.method() === "PUT";
      if (put) uploads++;
      if (
        stage === "reserve" ? request.url().endsWith("/source-tickets") : put
      ) {
        held = true;
        await gate;
        if (put) return true;
      }
      return false;
    });
    try {
      await prepare(page, ["a.tex", "b.tex", "c.tex"]);
      await page.locator("#app-entrypoints input").last().uncheck();
      await page.locator("#app-render-start").click();
      await expect.poll(() => held).toBe(true);
      await page.locator("#cancel-all-render").click();
      await page.locator("#cancel-batch .danger").click();
      if (stage === "reserve") release();
      await expect
        .poll(() => page.locator("#app-files").isEnabled())
        .toBe(true);
      expect(uploads).toBe(stage === "reserve" ? 0 : 1);
      expect(jobs).toBe(0);
      const totals = await page.locator("#render-batch-summary").textContent();
      expect(totals).toContain(adminLabels("ja")("canceled") + " 2");
      expect(totals).toContain(adminLabels("ja")("failed") + " 0");
      expect(errors).toEqual([]);
    } finally {
      release();
    }
  },
);

it("finishes a batch without counting unselected ZIP entrypoints as processing", async () => {
  const { page, errors } = await fixture(() => Promise.resolve(false));
  await prepare(page, ["main.tex", "other.tex"]);
  expect(await page.locator("#app-entrypoints input:checked").count()).toBe(1);
  await page.locator("#app-render-start").click();
  const t = adminLabels("ja");
  await expect
    .poll(() => page.locator("#render-status").textContent())
    .toBe(t("allProcessingFinished"));
  expect(await page.locator("#render-items tr").count()).toBe(1);
  expect(await page.locator("#render-batch-summary").textContent()).toContain(
    t("processing") + " 0",
  );
  expect(errors).toEqual([]);
});

it("shows the French ZIP limit in the admin alert and reports readiness after reselection", async () => {
  const { page, errors } = await fixture(
    async (route) => {
      if (route.request().url().endsWith("/render-targets")) {
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      if (!route.request().url().endsWith("/app/api/v1/me")) return false;
      await route.fulfill({
        json: {
          userId: "user_fixture",
          role: "owner",
          isAdmin: true,
          sourceLimits: {
            maxUploadBytes: 10_000,
            maxExtractedBytes: 1_234,
            maxFileCount: 5,
            maxZipEntries: 5,
          },
        },
      });
      return true;
    },
    { locale: "fr" },
  );
  const files = page.locator("#app-files");
  const alert = page.getByRole("alert").and(page.locator("#app-error"));
  await files.setInputFiles({
    name: "too-large.zip",
    mimeType: "application/zip",
    buffer: zip(["main.tex"], "%".repeat(1_235)),
  });
  const limit = new Intl.NumberFormat("fr").format(1_234);
  await expect
    .poll(() => alert.textContent())
    .toBe(`Le contenu extrait du ZIP doit faire au plus ${limit} B.`);
  expect(await page.locator("#render-status").textContent()).toBe("");
  expect(await page.locator("#app-render-form").isHidden()).toBe(true);

  await files.setInputFiles({
    name: "valid.zip",
    mimeType: "application/zip",
    buffer: zip(),
  });
  await page.locator("#app-render-form:visible").waitFor();
  expect(await page.locator("#render-status").textContent()).toBe("");
  expect(await page.locator("#toggle-choices").count()).toBe(0);
  expect(await page.locator("#no-key").isVisible()).toBe(true);
  expect(await alert.textContent()).toBe("");
  expect(errors).toEqual([]);
});

it("uses the Runtime's engines and submits the selected engine for every document", async () => {
  const engines = ["lualatex", "pdflatex", "xelatex", "uplatex", "platex"];
  const submitted: unknown[] = [];
  const { page, errors } = await fixture(async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/app/api/v1/environment") {
      await route.fulfill({
        json: {
          engines,
          engineOutputs: engines.map((engine) => ({
            engine,
            pdf: true,
            svg: engine !== "xelatex",
            placement: engine !== "xelatex",
          })),
        },
      });
      return true;
    }
    if (path.endsWith("/render-tickets"))
      submitted.push(request.postDataJSON());
    if (/^\/api\/v1\/jobs\/job_[a-f0-9]{32}$/.test(path)) {
      await route.fulfill({
        json: {
          ...job(path.split("/").at(-1) ?? "", "succeeded"),
          engine: "xelatex",
        },
      });
      return true;
    }
    return false;
  });

  await prepare(page, ["main.tex", "report.tex"]);
  await page.locator("#app-entrypoints input").nth(1).check();
  const select = page.locator("#app-render-engine");
  await expect.poll(() => select.locator("option").count()).toBe(5);
  expect(
    await select
      .locator("option")
      .evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value),
      ),
  ).toEqual(engines);
  expect(await select.inputValue()).toBe("lualatex");
  const svg = page.locator("#app-render-svg");
  await svg.check();
  await select.selectOption("xelatex");
  expect(await svg.isDisabled()).toBe(true);
  expect(await page.locator("#app-render-engine-notice").isVisible()).toBe(
    true,
  );
  await select.selectOption("pdflatex");
  expect(await svg.isEnabled()).toBe(true);
  expect(await page.locator("#app-render-engine-notice").isVisible()).toBe(
    false,
  );
  await select.selectOption("xelatex");
  await page.locator("#app-render-start").click();
  const rows = page.locator("#render-items tr");
  await expect
    .poll(() => rows.getByText("XeLaTeX", { exact: true }).count())
    .toBe(2);
  expect(submitted).toHaveLength(2);
  expect(submitted).toEqual(
    expect.arrayContaining(
      ["main.tex", "report.tex"].map((entrypoint) => ({
        apiKeyId: "key_fixture",
        sourceId,
        entrypoint,
        engine: "xelatex",
        outputs: ["pdf"],
      })),
    ),
  );
  expect(errors).toEqual([]);
});

it.each(["zip", "tex"])(
  "only uploads the latest %s selection when the previous read completes late",
  async (extension) => {
    let uploads = 0;
    const reservations: Record<string, unknown>[] = [];
    const f = await fixture(
      async (route) => {
        if (route.request().method() === "PUT") {
          uploads++;
          await route.fulfill({ status: 204 });
          return true;
        }
        if (
          route.request().url().endsWith("/render-tickets") ||
          route.request().url().endsWith("/source-tickets")
        )
          reservations.push(
            route.request().postDataJSON() as Record<string, unknown>,
          );
        return false;
      },
      { slowFile: true },
    );
    const a =
      extension === "zip" ? zip(["main.tex"], "Old A") : Buffer.from("Old A");
    const b =
      extension === "zip"
        ? zip(["main.tex"], "Current B")
        : Buffer.from("Current B");
    const input = f.page.locator("#app-files");
    await input.setInputFiles({
      name: `A.${extension}`,
      mimeType: "application/octet-stream",
      buffer: a,
    });
    await f.page.waitForFunction(() =>
      Boolean(
        (globalThis as typeof globalThis & { releaseA?: () => void }).releaseA,
      ),
    );
    await input.setInputFiles({
      name: `B.${extension}`,
      mimeType: "application/octet-stream",
      buffer: b,
    });
    await expect
      .poll(() => f.page.locator("#app-render-form").innerText())
      .toContain(`B.${extension}`);
    // Hashing now happens at submission. Finish the older read before the
    // current archive is hashed, then check the reservation and upload bytes.
    await f.page.evaluate(() => {
      (globalThis as typeof globalThis & { releaseA: () => void }).releaseA();
    });
    await f.page
      .locator('body[data-read-a="complete"]')
      .waitFor({ state: "attached" });
    expect(await f.page.locator("#app-render-form").innerText()).toContain(
      `B.${extension}`,
    );
    await f.page.locator("#render-target").selectOption("key_fixture");
    await f.page.locator("#app-render-start").click();
    await expect.poll(() => uploads).toBe(1);
    const expected = extension === "zip" ? b : Buffer.from(zipSingleTex(b));
    const bodies = await f.page.evaluate(
      () =>
        (globalThis as typeof globalThis & { uploadBodies: number[][] })
          .uploadBodies,
    );
    expect(bodies).toHaveLength(1);
    expect(Buffer.from(bodies[0] ?? [])).toEqual(expected);
    expect(reservations[0]?.sha256).toBe(
      createHash("sha256").update(expected).digest("hex"),
    );
    expect(f.errors).toEqual([]);
  },
);

it("queues the third Source upload and waits for Retry-After before retrying", async () => {
  let releaseUploads!: () => void;
  const firstUploads = new Promise<void>((resolve) => {
    releaseUploads = resolve;
  });
  let reservations = 0;
  let firstUploadsHeld = true;
  const attempts: number[] = [];
  let rejected = false;
  const { page, errors } = await fixture(
    async (route) => {
      const request = route.request();
      if (request.url().endsWith("/source-tickets")) {
        const id = `source_${String(++reservations).padStart(32, "0")}`;
        await route.fulfill({
          json: {
            sourceId: id,
            uploadRequired: true,
            uploadTicket: "fixture-source-upload-ticket",
            uploadUrl: `${origin}/api/v1/sources/${id}/content`,
            expiresAt: "2099-01-01T00:00:00Z",
          },
        });
        return true;
      }
      if (request.method() !== "PUT") return false;
      const upload = Number(
        request.url().split("/").at(-2)?.slice("source_".length),
      );
      attempts.push(upload);
      if (upload <= 2) await firstUploads;
      if (upload === 3 && (firstUploadsHeld || !rejected)) {
        rejected = true;
        await route.fulfill({
          status: 503,
          headers: { "Retry-After": "2" },
          json: {
            error: { code: "ZIP_INTAKE_BUSY", message: "Retry shortly." },
          },
        });
      } else await route.fulfill({ status: 204 });
      return true;
    },
    { controlTime: true },
  );
  // The page clock can advance independently of the test runner's clock.
  const retryTimer = await holdLongTimers(page, 2_000);
  try {
    await page.locator("#app-files").setInputFiles(
      ["a", "b", "c"].map((name) => ({
        name: `${name}.tex`,
        mimeType: "text/plain",
        buffer: Buffer.from(`Document ${name}`),
      })),
    );
    await page.locator("#render-target").selectOption("key_fixture");
    await page.locator("#app-upload-source").click();
    await expect.poll(() => attempts.slice().sort()).toEqual([1, 2]);
    await page.clock.fastForward(2_300);
    expect(attempts.slice().sort()).toEqual([1, 2]);
    expect(await retryTimer.delays()).toEqual([]);
  } finally {
    firstUploadsHeld = false;
    releaseUploads();
  }
  await expect.poll(retryTimer.delays).toEqual([2_000]);
  expect(attempts.slice().sort()).toEqual([1, 2, 3]);
  await retryTimer.endLast();
  await expect
    .poll(() => page.locator("#render-items a").count(), { timeout: 8_000 })
    .toBe(3);
  expect(attempts.slice().sort()).toEqual([1, 2, 3, 3]);
  expect(await retryTimer.delays()).toEqual([2_000]);
  expect(errors).toEqual([]);
});

it.each(
  ["main.tex", "other.tex"].flatMap((entrypoint) => [
    { entrypoint, retry: false, cancelFailure: false },
    { entrypoint, retry: true, cancelFailure: false },
    { entrypoint, retry: false, cancelFailure: true },
  ]),
)(
  "honors cancellation during reservation (entrypoint=$entrypoint, retry=$retry, cancel failure=$cancelFailure)",
  async ({ entrypoint, retry, cancelFailure }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reserved = 0,
      canceled = 0,
      uploads = 0;
    const f = await fixture(async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/source-tickets")) {
        await route.fulfill({
          json: {
            sourceId,
            uploadRequired: false,
            expiresAt: "2099-01-01T00:00:00Z",
          },
        });
        return true;
      }
      if (path.endsWith("/render-tickets")) {
        reserved++;
        if (retry && reserved === 1) {
          await route.fulfill({
            status: 503,
            json: { error: { code: "QUEUE_FULL", message: "Retry fixture" } },
          });
          return true;
        }
        await gate;
        await route.fulfill({ json: ticket(1) });
        return true;
      }
      if (path.endsWith("/cancel")) {
        canceled++;
        await route.fulfill(
          cancelFailure
            ? {
                status: 503,
                json: {
                  error: {
                    code: "FIXTURE_CANCEL_FAILURE",
                    message: "Cancellation unavailable",
                  },
                },
              }
            : { status: 202, json: { status: "canceled" } },
        );
        return true;
      }
      if (route.request().method() === "PUT") {
        uploads++;
        await route.fulfill({ status: 204 });
        return true;
      }
      if (path === `/api/v1/jobs/${jobId(1)}`) {
        await route.fulfill({
          json: job(jobId(1), canceled ? "canceled" : "running"),
        });
        return true;
      }
      return false;
    });
    try {
      await prepare(f.page, [entrypoint]);
      await f.page.locator("#app-render-start").click();
      await expect.poll(() => reserved).toBe(retry ? 2 : 1);
      await f.page
        .locator("#render-items [data-primary-action]")
        .first()
        .click();
      release();
      await expect.poll(() => canceled).toBe(1);
      if (cancelFailure) {
        await expect
          .poll(() => f.page.locator("#render-items").innerText())
          .toContain("中止を確認できませんでした");
        await expect
          .poll(() => f.page.locator("#app-files").isEnabled())
          .toBe(true);
        expect(await f.page.locator("#render-status").textContent()).not.toBe(
          "すべての処理が終了しました。",
        );
      } else {
        await expect
          .poll(() => f.page.locator("#render-status").textContent())
          .toBe("すべての処理が終了しました。");
        expect(await f.page.locator("#render-items").innerText()).toContain(
          adminLabels("ja")("canceled"),
        );
        const totals = await f.page
          .locator("#render-batch-summary")
          .textContent();
        expect(totals).toContain(adminLabels("ja")("canceled") + " 1");
        expect(totals).toContain(adminLabels("ja")("failed") + " 0");
      }
      expect(uploads).toBe(0);
      expect(f.errors).toEqual([]);
    } finally {
      release();
    }
  },
);

it("shows a cancellation at once during a longer wait for resources", async () => {
  let canceled = false;
  const f = await fixture(async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/cancel")) {
      canceled = true;
      await route.fulfill({ status: 202, json: { status: "canceled" } });
      return true;
    }
    if (path === `/api/v1/jobs/${jobId(1)}`) {
      await route.fulfill({
        json: canceled
          ? job(jobId(1), "canceled")
          : { ...job(jobId(1), "queued"), errorCode: "HOST_RESOURCE_WAIT" },
      });
      return true;
    }
    return false;
  });
  await prepare(f.page);
  const timers = await holdLongTimers(f.page);
  await f.page.locator("#app-render-start").click();
  const waits = async () => (await timers.delays()).filter((d) => d < 10000);
  await expect.poll(waits).toHaveLength(1);
  const [delay = 0] = await waits();
  expect(delay).toBeGreaterThanOrEqual(3_000);
  expect(delay).toBeLessThanOrEqual(5_000);
  await f.page.locator("#render-items [data-primary-action]").first().click();
  await expect
    .poll(() => f.page.locator("#render-status").textContent())
    .toBe("すべての処理が終了しました。");
  expect(await waits()).toHaveLength(1);
  expect(f.errors).toEqual([]);
});

it("keeps monitoring a running Job when an inspection submit is forced", async () => {
  let completed = false,
    polls = 0;
  const f = await fixture(async (route) => {
    if (
      new URL(route.request().url()).pathname === `/api/v1/jobs/${jobId(1)}`
    ) {
      polls++;
      await route.fulfill({
        json: job(jobId(1), completed ? "succeeded" : "running"),
      });
      return true;
    }
    return false;
  });
  await prepare(f.page);
  await f.page.locator("#app-render-start").click();
  await expect.poll(() => polls).toBeGreaterThan(0);
  expect(await f.page.locator("#app-files").isDisabled()).toBe(true);
  await f.page
    .locator("#app-render-form")
    .evaluate((element) =>
      element.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      ),
    );
  await expect.poll(() => polls, { timeout: 5_000 }).toBeGreaterThan(1);
  expect(await f.page.locator("#app-files").isDisabled()).toBe(true);
  expect(await f.page.locator("#render-status").textContent()).not.toBe(
    "すべての処理が終了しました。",
  );
  completed = true;
  await expect
    .poll(() => f.page.locator("#app-files").isEnabled(), {
      timeout: 5_000,
    })
    .toBe(true);
  expect(await f.page.locator("#render-status").textContent()).toBe(
    "すべての処理が終了しました。",
  );
  expect(f.errors).toEqual([]);
});

it("resumes an existing Job after reauthentication without creating another Job", () =>
  checkJobResume("sign-in"));

it("resumes an existing Job manually after repeated renewal failures", () =>
  checkJobResume("manual"));

async function checkJobResume(mode: "sign-in" | "manual") {
  let authenticated = false,
    reservations = 0,
    renewals = 0;
  const f = await fixture(async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/auth/session") {
      await route.fulfill({
        json: {
          csrfToken: authenticated ? "reauthenticated-csrf" : "fixture-csrf",
        },
      });
      return true;
    }
    if (path.endsWith("/render-tickets")) {
      reservations++;
      await route.fulfill({ json: ticket(1) });
      return true;
    }
    if (path.endsWith("/access-ticket")) {
      renewals++;
      if (!authenticated && mode === "manual")
        await route.fulfill({ status: 503, json: {} });
      else if (!authenticated)
        await route.fulfill({
          status: 401,
          json: {
            error: { code: "SESSION_REQUIRED", message: "Log in again" },
          },
        });
      else if (
        route.request().headers()["x-csrf-token"] !== "reauthenticated-csrf"
      )
        await route.fulfill({
          status: 403,
          json: { error: { code: "CSRF_TOKEN_REQUIRED" } },
        });
      else
        await route.fulfill({
          json: {
            jobId: jobId(1),
            jobTicket: "fixture-renewed-job-ticket",
            expiresAt: "2099-01-01T00:00:00Z",
          },
        });
      return true;
    }
    if (path === `/api/v1/jobs/${jobId(1)}`) {
      if (
        route.request().headers().authorization ===
        "Bearer fixture-renewed-job-ticket"
      )
        await route.fulfill({ json: job(jobId(1), "succeeded") });
      else
        await route.fulfill({
          status: 401,
          json: { error: { code: "TICKET_EXPIRED" } },
        });
      return true;
    }
    return false;
  });
  await prepare(f.page);
  const timers = await holdLongTimers(f.page);
  await f.page.locator("#app-render-start").click();
  const resume = f.page.getByRole("button", {
    name: adminLabels("ja")("resumeMonitoring"),
  });
  if (mode === "manual") {
    for (const attempt of [1, 2]) {
      await expect
        .poll(
          async () =>
            (await timers.delays()).filter((delay) => delay < 10_000).length,
        )
        .toBe(attempt);
      await timers.endLast();
    }
    await expect.poll(() => resume.isEnabled()).toBe(true);
    expect(renewals).toBe(3);
  } else {
    await f.page.locator('[data-connection="signed-out"] a').waitFor();
    expect(renewals).toBe(1);
  }
  expect(await f.page.locator("#render-status").textContent()).not.toBe(
    "すべての処理が終了しました。",
  );
  authenticated = true;
  if (mode === "manual") await resume.click();
  else await f.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect
    .poll(() => f.page.locator("#render-status").textContent())
    .toBe(
      adminLabels("ja")(
        mode === "manual" ? "jobFinalStateConfirmed" : "allProcessingFinished",
      ),
    );
  expect(await f.page.locator("#render-items").innerText()).toContain(
    adminLabels("ja")("succeeded"),
  );
  expect(reservations).toBe(1);
  expect(renewals).toBe(mode === "manual" ? 5 : 2);
  expect(f.errors).toEqual([]);
}

it.each([false, true])(
  "tracks both retried Job IDs without duplicate creation (second response lost: %s)",
  async (loseSecond) => {
    let reservations = 0,
      retryRequests = 0,
      renewals = 0,
      lost = false;
    const retries = new Map<string, { id: string; retryOfJobId: string }>();
    const f = await fixture(async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/render-tickets")) {
        await route.fulfill({ json: ticket(++reservations) });
        return true;
      }
      if (path.endsWith("/retry")) {
        retryRequests++;
        const key = route.request().headers()["idempotency-key"];
        if (key === undefined) throw new Error("Missing retry idempotency key");
        const reply = retries.get(key) ?? {
          id: jobId(10 + retries.size),
          retryOfJobId: path.split("/").at(-2) ?? "",
        };
        retries.set(key, reply);
        if (loseSecond && retries.size === 2 && !lost) {
          lost = true;
          await route.abort("failed");
        } else await route.fulfill({ status: 202, json: reply });
        return true;
      }
      if (path.endsWith("/access-ticket")) {
        renewals++;
        const id = path.split("/").at(-2) ?? "";
        await route.fulfill({
          json: {
            jobId: id,
            jobTicket: `fixture-renewed-${id}`,
            expiresAt: "2099-01-01T00:00:00Z",
          },
        });
        return true;
      }
      if (/^\/api\/v1\/jobs\/job_[a-f0-9]{32}$/.test(path)) {
        const id = path.split("/").at(-1) ?? "";
        await route.fulfill({
          json: job(
            id,
            [jobId(1), jobId(2)].includes(id) ? "failed" : "succeeded",
          ),
        });
        return true;
      }
      return false;
    });
    await prepare(f.page, ["a.tex", "b.tex"]);
    await f.page.locator("#app-render-start").click();
    await expect
      .poll(() => f.page.locator("#retry-failed-render").isEnabled())
      .toBe(true);
    expect(await f.page.locator("#render-items tr").count()).toBe(2);
    expect(
      await f.page
        .locator("#render-items td.main input:checked:disabled")
        .count(),
    ).toBe(2);
    expect(
      await f.page
        .locator('#render-items td.main a[href^="/admin/jobs/?job="]')
        .allTextContents(),
    ).toEqual(["a.tex", "b.tex"]);
    expect(await f.page.locator("#render-batch-title").innerText()).toBe(
      "2件中2件完了",
    );
    await f.page.locator("#retry-failed-render").click();
    await expect.poll(() => retries.size).toBe(2);
    if (loseSecond) {
      await expect
        .poll(() => f.page.locator("#retry-failed-render").isEnabled())
        .toBe(true);
      await f.page.locator("#retry-failed-render").click();
    }
    await expect
      .poll(() =>
        f.page.locator(`#render-items code[title="${jobId(11)}"]`).count(),
      )
      .toBe(1);
    await expect.poll(() => renewals).toBe(2);
    await expect
      .poll(() => f.page.locator("#app-files").isEnabled())
      .toBe(true);
    expect(await f.page.locator("#retry-failed-render").isEnabled()).toBe(
      false,
    );
    expect(retries.size).toBe(2);
    expect(retryRequests).toBe(loseSecond ? 3 : 2);
    expect(f.errors).toEqual([]);
  },
);

it("keeps personal upload separate until an authorized API key is available", async () => {
  let issued = false;
  const reads: string[] = [];
  const mutations: string[] = [];
  const f = await fixture(async (route) => {
    const request = route.request();
    if (
      request.headers()["x-background-refresh"] &&
      request.url().includes("/admin/api/")
    )
      reads.push(new URL(request.url()).pathname);
    if (request.url().endsWith("/render-targets")) {
      if (issued) return false;
      await route.fulfill({ json: { items: [] } });
      return true;
    }
    if (request.method() === "POST" || request.method() === "PUT")
      mutations.push(request.url());
    return false;
  });
  await f.page.locator("#app-files").setInputFiles({
    name: "project.zip",
    mimeType: "application/zip",
    buffer: zip(["one.tex", "two.tex"]),
  });
  await f.page.locator("#app-render-form").waitFor();
  expect(await f.page.locator("#render-now").count()).toBe(0);
  expect(await f.page.locator("#app-upload-source").innerText()).toBe(
    "変換せずにアップロード",
  );
  expect(await f.page.locator("#render-target").isDisabled()).toBe(true);
  expect(await f.page.locator("#no-key").textContent()).toContain(
    adminLabels("ja")("noSourceOwnerKeys"),
  );
  expect(await f.page.locator("#app-render-start").isDisabled()).toBe(true);
  await f.page.locator("#app-render-form").dispatchEvent("submit");
  expect(mutations).toEqual([]);
  const link = f.page.locator("#no-key a");
  expect(await link.getAttribute("target")).toBe("_blank");
  expect(await link.getAttribute("href")).toBe("/admin/api-keys/");
  const choices = f.page.locator("#app-entrypoints input");
  await choices.nth(0).uncheck();
  await choices.nth(1).check();
  issued = true;
  await f.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await f.page.locator("#render-target").selectOption("key_fixture");
  expect(await choices.nth(0).isChecked()).toBe(false);
  expect(await choices.nth(1).isChecked()).toBe(true);
  expect(await f.page.locator("#app-upload-source").innerText()).toBe(
    adminLabels("ja")("registerInputFiles"),
  );
  expect(reads).toEqual(["/admin/api/v1/jobs/render-targets"]);
  expect(mutations).toEqual([]);
  expect(f.errors).toEqual([]);
});

it("reuses the Source reservation key when issuing a reference after a lost response", async () => {
  const keys: (string | undefined)[] = [];
  const { page, errors } = await fixture(async (route) => {
    const request = route.request();
    if (request.url().endsWith("/source-tickets")) {
      keys.push(request.headers()["idempotency-key"]);
      if (keys.length === 1) {
        await route.abort("connectionreset");
        return true;
      }
    }
    if (!request.url().endsWith("/source-refs")) return false;
    await route.fulfill({
      json: {
        sourceRef: "source_ref_" + "c".repeat(32),
        expiresAt: "2099-01-01T00:00:00Z",
      },
    });
    return true;
  });
  await prepare(page);
  await page.locator("#reference-options > summary").click();
  const issue = page.locator("#create-source-ref");
  await issue.click();
  await expect
    .poll(() => page.locator("#app-error").textContent())
    .not.toBe("");
  await issue.click();
  await page.locator("dialog .key").waitFor();
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0]]);
  expect(errors).toEqual([]);
});

it.each(["lost reply", "rate limit"])(
  "retries only the reference for the uploaded Source after a %s",
  async (failure) => {
    let reservations = 0,
      uploads = 0;
    const references: unknown[] = [];
    const { page, errors } = await fixture(async (route) => {
      const request = route.request();
      if (request.url().endsWith("/source-tickets")) reservations++;
      if (request.method() === "PUT") uploads++;
      if (!request.url().endsWith("/source-refs")) return false;
      references.push(request.postDataJSON());
      if (references.length === 1) {
        if (failure === "lost reply") await route.abort("connectionreset");
        else await route.fulfill({ status: 429, json: {} });
      } else
        await route.fulfill({
          json: {
            sourceRef: "source_ref_" + "c".repeat(32),
            expiresAt: "2099-01-01T00:00:00Z",
          },
        });
      return true;
    });
    await prepare(page, ["main.tex", "other.tex"]);
    await page.locator("#reference-options > summary").click();
    const issue = page.locator("#create-source-ref");
    await issue.click();
    await page.locator("#app-error:not(:empty)").waitFor();
    if (failure === "rate limit") {
      // Different entrypoints in this ZIP still refer to the same Source.
      const choices = page.locator("#app-entrypoints input");
      await choices.first().uncheck();
      await choices.last().check();
    }
    await issue.click();
    await page.locator("dialog .key").waitFor();
    expect([reservations, uploads]).toEqual([1, 1]);
    const expected = { apiKeyId: "key_fixture", sourceId };
    expect(references).toEqual([expected, expected]);
    expect(errors).toEqual([]);
  },
);

it("keeps reference creation disabled when the engine capabilities arrive during issuance", async () => {
  let releaseCapabilities!: () => void;
  let releaseIssuance!: () => void;
  const capabilities = new Promise<void>((resolve) => {
    releaseCapabilities = resolve;
  });
  const issuance = new Promise<void>((resolve) => {
    releaseIssuance = resolve;
  });
  let reservations = 0,
    references = 0;
  const sourceRef = `source_ref_${"c".repeat(32)}`;
  const { page, errors } = await fixture(async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/app/api/v1/environment") {
      await capabilities;
      await route.fulfill({ json: { engines: ["lualatex", "xelatex"] } });
      return true;
    }
    if (path.endsWith("/source-tickets")) reservations++;
    if (path.endsWith("/source-refs")) {
      references++;
      await issuance;
      await route.fulfill({
        json: { sourceRef, expiresAt: "2099-01-01T00:00:00Z" },
      });
      return true;
    }
    return false;
  });

  try {
    await prepare(page);
    await page.locator("#reference-options > summary").click();
    const createRef = page.locator("#create-source-ref");
    await createRef.click();
    await expect.poll(() => references).toBe(1);
    expect(await createRef.isDisabled()).toBe(true);
    releaseCapabilities();
    await page
      .locator('#app-render-engine option[value="xelatex"]')
      .waitFor({ state: "attached" });
    expect(await createRef.isDisabled()).toBe(true);
    await createRef.dispatchEvent("click");
    releaseIssuance();
    await expect
      .poll(() => page.locator("dialog .key").textContent())
      .toContain(sourceRef);
    expect(await createRef.isEnabled()).toBe(true);
    expect(reservations).toBe(1);
    expect(references).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    releaseCapabilities();
    releaseIssuance();
  }
});

it("registers a ZIP without a Job and later converts the stored Source with XeLaTeX", async () => {
  const requests: {
    path: string;
    body: unknown;
    auth?: string;
    csrf?: string;
  }[] = [];
  const f = await fixture(async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const headers = request.headers();
    if (request.method() === "POST" || request.method() === "PUT")
      requests.push({
        path,
        body: request.method() === "POST" ? request.postDataJSON() : undefined,
        ...(headers.authorization ? { auth: headers.authorization } : {}),
        ...(headers["x-csrf-token"] ? { csrf: headers["x-csrf-token"] } : {}),
      });
    switch (path) {
      case "/admin/sources/":
      case "/admin/jobs/":
        await route.fulfill({
          contentType: "text/html",
          body: adminPage(path === "/admin/sources/" ? "sources" : "jobs"),
        });
        return true;
      case "/admin/assets/admin.js":
        await route.fulfill({
          contentType: "application/javascript",
          body: localizedAdminScript(
            "ja",
            url.searchParams.get("page") === "sources" ? "sources" : "jobs",
          ),
        });
        return true;
      case "/admin/api/v1/me":
        await route.fulfill({
          json: { role: "admin", userId: "user_fixture" },
        });
        return true;
      case "/app/api/v1/environment":
        await route.fulfill({ json: { engines: ["lualatex", "xelatex"] } });
        return true;
      case `/admin/api/v1/sources/${sourceId}`:
        await route.fulfill({
          json: {
            id: sourceId,
            owner_user_id: "user_fixture",
            status: "ready",
            size: 100,
            sha256: "a".repeat(64),
            paths: ["chapter-1.tex"],
            entrypoints: ["chapter-1.tex"],
            jobs: [],
            deletable: false,
          },
        });
        return true;
      case `/admin/api/v1/sources/${sourceId}/render`:
        await route.fulfill({ json: ticket(1), status: 201 });
        return true;
      case `/admin/api/v1/jobs/${jobId(1)}`:
        await route.fulfill({
          json: { ...job(jobId(1), "succeeded"), retries: [] },
        });
        return true;
      default:
        return false;
    }
  });
  const archive = zip(
    Array.from({ length: 21 }, (_, i) => `chapter-${i + 1}.tex`),
  );
  await f.page.locator("#app-files").setInputFiles({
    name: "project.zip",
    mimeType: "application/zip",
    buffer: archive,
  });
  await f.page.locator("#app-render-form").waitFor();
  expect(await f.page.locator("#render-now,#batch-limits").count()).toBe(0);
  expect(await f.page.locator("#app-render-start").isDisabled()).toBe(true);
  await f.page.locator("#render-target").selectOption("key_fixture");
  expect(await f.page.locator("#app-render-start").isDisabled()).toBe(true);
  const register = f.page.locator("#app-upload-source");
  expect(await register.isEnabled()).toBe(true);
  await register.click();
  const link = f.page.locator(`a[href="/admin/sources/?source=${sourceId}"]`);
  await link.waitFor();
  expect(await link.textContent()).toBe(adminLabels("ja")("dailyOpenSource"));
  expect(requests).toEqual([
    {
      path: "/admin/api/v1/jobs/source-tickets",
      csrf: "fixture-csrf",
      body: {
        apiKeyId: "key_fixture",
        size: archive.length,
        sha256: createHash("sha256").update(archive).digest("hex"),
      },
    },
    {
      path: `/api/v1/sources/${sourceId}/content`,
      auth: "Bearer fixture-source-upload-ticket",
      body: undefined,
    },
  ]);
  expect(
    await f.page.locator('#render-items a[href^="/admin/jobs/"]').count(),
  ).toBe(0);

  await link.click();
  await f.page.locator("#source-render").click();
  const engine = f.page.locator('dialog select[name="engine"]');
  expect(await engine.inputValue()).toBe("lualatex");
  await engine.selectOption("xelatex");
  await f.page.locator('dialog button[type="submit"]').click();
  await f.page.waitForURL(`${origin}/admin/jobs/?job=${jobId(1)}`);
  expect(requests).toHaveLength(3);
  expect(requests[2]).toEqual({
    path: `/admin/api/v1/sources/${sourceId}/render`,
    csrf: "fixture-csrf",
    body: {
      apiKeyId: "key_fixture",
      entrypoint: "chapter-1.tex",
      engine: "xelatex",
      outputs: ["pdf"],
    },
  });
  expect(f.errors).toEqual([]);
});

it("packages a folder and links to the Source and Job under the selected render key", async () => {
  let reservation: unknown, render: unknown;
  const f = await fixture(
    (route) => {
      const request = route.request();
      if (request.url().endsWith("/source-tickets"))
        reservation = request.postDataJSON();
      if (request.url().endsWith("/render-tickets"))
        render = request.postDataJSON();
      return Promise.resolve(false);
    },
    { slowFile: true },
  );
  const folder = await mkdtemp(join(tmpdir(), "admin-web-source-"));
  try {
    for (const { path, bytes } of sourceArchiveBenchmarkFiles) {
      const file = join(folder, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes);
    }
    await f.page.evaluate(() => {
      // The packer uses bounded reads for file contents. The upload itself
      // still uses Blob.arrayBuffer in fixture().
      File.prototype.arrayBuffer = () => {
        throw new Error("Folder packing read an entire input File");
      };
    });
    await f.page.locator("#app-directory").setInputFiles(folder);
    await f.page
      .locator("#app-entrypoints")
      .getByRole("checkbox", { name: new RegExp(sourceArchiveEntrypoint) })
      .check();
    await f.page.locator("#render-target").selectOption("key_fixture");
    expect(await f.page.locator("#app-render-engine").isEnabled()).toBe(true);
    await f.page.locator("#app-render-svg").check();
    await f.page.locator("#app-render-start").click();
    await f.page
      .locator(`a[href="/admin/jobs/?job=${jobId(1)}"]`)
      .waitFor({ state: "attached" });
    await f.page
      .locator(`a[href="/admin/sources/?source=${sourceId}"]`)
      .waitFor({ state: "attached" });
    const [body] = await f.page.evaluate(
      () =>
        (globalThis as typeof globalThis & { uploadBodies: number[][] })
          .uploadBodies,
    );
    const bytes = new Uint8Array(body ?? []);
    expect(inspectZipCandidates(bytes).texFiles).toContain(
      sourceArchiveEntrypoint,
    );
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      sourceArchiveBenchmarkSha256,
    );
    const entries = await readSourceZipEntries(Buffer.from(bytes));
    expect(
      entries.find(({ path }) => path === "report/notes.tex")?.central,
    ).toMatchObject({ uncompressedSize: 0 });
    expect(reservation).toEqual({
      apiKeyId: "key_fixture",
      size: bytes.length,
      sha256: sourceArchiveBenchmarkSha256,
    });
    expect(render).toEqual({
      apiKeyId: "key_fixture",
      sourceId,
      entrypoint: sourceArchiveEntrypoint,
      outputs: ["pdf", "svg"],
    });
    expect(f.errors).toEqual([]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it.each([
  ["unreadable", "Cannot read the selected bibliography."],
  ["nonempty", "One or more files could not be added to the ZIP."],
] as const)(
  "blocks Source tickets when a reported zero-byte file is %s",
  async (condition, message) => {
    let reservations = 0;
    const { page, errors } = await fixture(
      (route) => {
        if (route.request().url().endsWith("/source-tickets")) reservations++;
        return Promise.resolve(false);
      },
      { locale: "en" },
    );
    const folder = await mkdtemp(join(tmpdir(), "admin-web-zero-byte-"));
    try {
      await writeFile(join(folder, "main.tex"), "Fixture");
      await writeFile(join(folder, "refs.bib"), "");
      await page.evaluate((condition) => {
        File.prototype.stream = function () {
          if (this.name !== "refs.bib") return Blob.prototype.stream.call(this);
          return new ReadableStream<Uint8Array<ArrayBuffer>>({
            start(controller) {
              if (condition === "unreadable") {
                controller.error(
                  new DOMException(
                    "Cannot read the selected bibliography.",
                    "NotReadableError",
                  ),
                );
              } else {
                controller.enqueue(Uint8Array.of(0x61));
                controller.close();
              }
            },
          });
        };
      }, condition);
      await page.locator("#app-directory").setInputFiles(folder);
      await page
        .locator("#render-target")
        .selectOption("key_fixture", { force: true });
      await expect
        .poll(() => page.locator("#app-error").textContent())
        .toBe(message);
      expect(await page.locator("#app-render-form").isHidden()).toBe(true);
      expect(await page.locator("#app-render-start").isDisabled()).toBe(true);
      expect(await page.locator("#create-source-ref").isDisabled()).toBe(true);
      expect(reservations).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
);

it.each(["en", "ja"] as const)(
  "localizes render target loading failures and HTTP errors in %s",
  async (locale) => {
    const { page, errors } = await fixture(
      async (route) => {
        if (!route.request().url().endsWith("/render-targets")) return false;
        await route.fulfill({
          status: 503,
          contentType: "text/plain",
          body: "unavailable",
        });
        return true;
      },
      { locale },
    );
    const t = adminLabels(locale);
    await page.locator("#app-error:not(:empty)").waitFor();
    expect(await page.locator("#render-target").count()).toBe(0);
    expect(await page.locator("#app-error").textContent()).toBe(
      t("theServerReturnedHttpStatus").replace("{status}", "503"),
    );
    expect(errors).toEqual([]);
  },
);

it("logs out from the render page", async () => {
  const logouts: (string | undefined)[] = [];
  const { page, errors } = await fixture(async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path === "/auth/logout") {
      logouts.push(request.headers()["x-csrf-token"]);
      await route.fulfill({ status: 204 });
      return true;
    }
    if (path === "/login/") {
      await route.fulfill({ contentType: "text/html", body: "Login" });
      return true;
    }
    return false;
  });
  await page.locator(".top .menu > summary").click();
  await page.locator("#app-logout").last().click();
  await page.waitForURL(`${origin}/login/`);
  expect(logouts).toEqual(["fixture-csrf"]);
  expect(errors).toEqual([]);
});

it.each(["completes", "fails"])(
  "keeps a document canceled when its Source reservation %s late",
  async (outcome) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { page, errors } = await fixture(async (route) => {
      if (!route.request().url().endsWith("/source-tickets")) return false;
      await held;
      if (outcome === "completes") return false;
      await route.fulfill({
        status: 400,
        json: { error: { code: "INVALID_REQUEST", message: "Fixture" } },
      });
      return true;
    });
    await prepare(page);
    await page.locator("#app-render-start").click();
    const row = page.locator("#render-items tr");
    await row.getByRole("button").click();
    await expect.poll(() => row.getByRole("button").count()).toBe(0);
    const state = row.locator("td").nth(1);
    const stateText = async () =>
      (await state.innerText()).replace(/\s+/g, " ").trim();
    const canceled = await stateText();
    release();
    expect(canceled).toBe(adminLabels("ja")("canceledBeforeStart"));
    await expect
      .poll(() => page.locator("#render-status").textContent())
      .toBe("すべての処理が終了しました。");
    // The Source link is added, but the document keeps its canceled state.
    expect(await stateText()).toBe(canceled);
    if (outcome === "completes") expect(errors).toEqual([]);
  },
);

it("downloads more than 100 successful PDFs together", async () => {
  const pdf = Buffer.from("%PDF-1.7 fixture"),
    names = Array.from({ length: 101 }, (_, index) => `doc-${index}.tex`);
  const { page, errors } = await fixture(async (route) => {
    const path = new URL(route.request().url()).pathname,
      id =
        /^\/api\/v1\/jobs\/(job_[a-f0-9]{32})(\/artifacts\/result\.pdf)?$/.exec(
          path,
        );
    if (!id?.[1]) return false;
    const downloadUrl = `/api/v1/jobs/${id[1]}/artifacts/result.pdf`;
    await route.fulfill(
      id[2]
        ? { contentType: "application/pdf", body: pdf }
        : {
            json: {
              ...job(id[1], "succeeded"),
              artifacts: [
                {
                  type: "pdf",
                  relativePath: "result.pdf",
                  size: pdf.length,
                  sha256: createHash("sha256").update(pdf).digest("hex"),
                  createdAt: "2026-01-01T00:00:00Z",
                  downloadUrl,
                },
              ],
            },
          },
    );
    return true;
  });
  await page.locator("#app-files").setInputFiles({
    name: "project.zip",
    mimeType: "application/zip",
    buffer: Buffer.from(
      zipStoredFiles(
        names.map((name) => ({ name, bytes: Buffer.from("Fixture") })),
        names.length,
      ),
    ),
  });
  await page.locator("#render-target").selectOption("key_fixture");
  await page.locator("#app-entrypoints input").last().waitFor();
  await page.evaluate(() => {
    for (const box of document.querySelectorAll<HTMLInputElement>(
      "#app-entrypoints input",
    ))
      if (!box.checked) box.click();
  });
  await expect
    .poll(() => page.locator("#app-render-start").isEnabled())
    .toBe(true);
  await page.locator("#app-render-start").click();
  await expect
    .poll(() => page.locator("#render-status").textContent(), {
      timeout: 20_000,
    })
    .toBe("すべての処理が終了しました。");
  expect(
    await page.locator("#download-successful-render.primary").innerText(),
  ).toBe("PDFをまとめて保存");
  expect(await page.locator("#pdf-save-scope").isHidden()).toBe(true);
  const downloading = page.waitForEvent("download").catch(() => undefined);
  await page.locator("#download-successful-render").click();
  await expect
    .poll(() => page.locator("#download-successful-render").isEnabled())
    .toBe(true);
  expect(await page.locator("#app-error").textContent()).toBe("");
  const path = await (await downloading)?.path();
  if (!path) throw new Error("No archive was downloaded");
  const archive = await readFile(path);
  // Total entry count in the end of central directory record.
  expect(archive.readUInt16LE(archive.length - 12)).toBe(names.length);
  expect(errors).toEqual([]);
});

it("bundles a PDF whose SVG output failed", async () => {
  const pdf = Buffer.from("%PDF-1.7 partial");
  const { page, errors } = await fixture(async (route) => {
    const path = new URL(route.request().url()).pathname;
    const downloadUrl = `/api/v1/jobs/${jobId(1)}/artifacts/result.pdf`;
    if (path === downloadUrl) {
      await route.fulfill({ contentType: "application/pdf", body: pdf });
      return true;
    }
    if (path !== `/api/v1/jobs/${jobId(1)}`) return false;
    const sha256 = createHash("sha256").update(pdf).digest("hex"),
      completedAt = "2026-01-01T00:00:00Z";
    await route.fulfill({
      json: {
        ...job(jobId(1), "failed"),
        artifacts: [
          {
            type: "pdf",
            relativePath: "result.pdf",
            size: pdf.length,
            sha256,
            createdAt: completedAt,
            downloadUrl,
          },
        ],
        stages: {
          pdf: {
            status: "succeeded",
            sha256,
            completedAt,
            errorCode: null,
            errorMessage: null,
          },
          svg: {
            status: "failed",
            attempt: 1,
            completedAt,
            errorCode: "SVG_GENERATION_FAILED",
            errorMessage: null,
          },
        },
      },
    });
    return true;
  });
  await prepare(page, ["a.tex", "b.tex"]);
  await page.locator("#app-render-start").click();
  const bulk = page.locator("#download-successful-render");
  await expect.poll(() => bulk.isEnabled()).toBe(true);
  expect(await bulk.getAttribute("aria-describedby")).toBe("pdf-save-scope");
  expect(await page.locator("#pdf-save-scope").innerText()).toBe(
    "PDFの生成に成功した分だけ保存します。",
  );
  expect(
    await bulk.evaluate((node) => node.classList.contains("primary")),
  ).toBe(false);
  const downloading = page.waitForEvent("download");
  await bulk.click();
  const archive = await readFile(await (await downloading).path());
  expect(archive.includes(pdf)).toBe(true);
  expect(errors).toEqual([]);
});

it("shows the result of a Job that ended before its cancellation", async () => {
  let ended = false;
  const { page, errors } = await fixture(async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/cancel")) {
      ended = true;
      await route.fulfill({
        status: 409,
        json: { error: { code: "JOB_NOT_CANCELABLE", message: "Fixture" } },
      });
      return true;
    }
    if (path !== `/api/v1/jobs/${jobId(1)}`) return false;
    await route.fulfill({
      json: job(jobId(1), ended ? "succeeded" : "running"),
    });
    return true;
  });
  await prepare(page);
  await page.locator("#app-render-start").click();
  const state = page.locator("#render-items tr td").nth(1);
  await expect
    .poll(() => state.innerText())
    .toBe(adminLabels("ja")("processing"));
  await page.locator("#render-items [data-primary-action]").first().click();
  await expect
    .poll(() => page.locator("#render-status").textContent())
    .toBe("すべての処理が終了しました。");
  expect(await state.innerText()).toBe(adminLabels("ja")("succeeded"));
  expect(errors).toEqual([]);
});

it("drops a Source reference that was requested for an earlier selection", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let references = 0;
  const { page, errors } = await fixture(async (route) => {
    if (!route.request().url().endsWith("/source-refs")) return false;
    references++;
    await held;
    await route.fulfill({
      json: {
        sourceRef: `source_ref_${"c".repeat(32)}`,
        expiresAt: "2099-01-01T00:00:00Z",
      },
    });
    return true;
  });
  try {
    await prepare(page);
    await page.locator("#reference-options > summary").click();
    const createRef = page.locator("#create-source-ref");
    await createRef.click();
    await expect.poll(() => references).toBe(1);
    await prepare(page, ["main.tex", "other.tex"]);
    expect(await createRef.isDisabled()).toBe(true);
    release();
    await expect.poll(() => createRef.isEnabled()).toBe(true);
    expect(await page.locator("#source-ref-output").textContent()).toBe("");
    expect(errors).toEqual([]);
  } finally {
    release();
  }
});

it("leaves hidden and unsupported folder files out and limits the total size", async () => {
  const { page, errors } = await fixture(
    async (route) => {
      if (route.request().url().endsWith("/render-targets")) {
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      if (!route.request().url().endsWith("/app/api/v1/me")) return false;
      await route.fulfill({
        json: {
          userId: "user_fixture",
          role: "owner",
          isAdmin: true,
          sourceLimits: {
            maxUploadBytes: 1_000,
            maxExtractedBytes: 1_500,
            maxFileCount: 5,
            maxZipEntries: 5,
          },
        },
      });
      return true;
    },
    { locale: "en" },
  );
  const folder = await mkdtemp(join(tmpdir(), "admin-web-omitted-"));
  try {
    for (const name of ["main.tex", ".env", "figure.eps"])
      await writeFile(join(folder, name), "Fixture");
    await page.locator("#app-directory").setInputFiles(folder);
    const lists = page.locator("#app-selection-files ul");
    await expect.poll(() => lists.count()).toBe(2);
    expect(await lists.nth(0).locator("li").allTextContents()).toEqual([
      "main.tex",
    ]);
    // WebKit does not pass hidden files of a chosen folder to the page.
    expect(await lists.nth(1).locator("li").allTextContents()).toEqual(
      browserSettings().engine === "webkit"
        ? ["figure.eps"]
        : [".env", "figure.eps"],
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  const error = page.locator("#app-error");
  for (const [names, message] of [
    [["main.tex", "figure.eps"], "figure.eps cannot be used."],
    [["a.tex", "b.tex"], "The files must be 1,500 B or smaller in total."],
  ] as const) {
    await page.locator("#app-files").setInputFiles(
      names.map((name) => ({
        name,
        mimeType: "text/plain",
        buffer: Buffer.alloc(800, "%"),
      })),
    );
    await expect.poll(() => error.textContent()).toContain(message);
  }
  expect(errors).toEqual([]);
});
