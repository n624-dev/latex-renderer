import type {
  ProjectRetention,
  ProjectRetentionUpdate,
  RetentionCleanup,
} from "@latex-renderer/contracts";
import { sha256Hex } from "@latex-renderer/shared";
import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
import {
  checkSingleLine,
  checkValueColumn,
} from "../helpers/browser-layout.js";
import { previewPng } from "../fixtures/preview-png.js";

const origin = "https://renderer.invalid",
  projectId = "project_" + "a".repeat(32),
  revisionId = "revision_" + "b".repeat(32),
  current = "job_" + "1".repeat(32),
  other = "job_" + "2".repeat(32),
  createdAt = "2026-12-23T09:00:00.000Z",
  hash = "e".repeat(64),
  text = appCatalog("en");
const digest = (id: string) => (id === current ? "c" : "d").repeat(64);
const web = createWebApp({ archive: new Uint8Array() } as ClientDistribution);
let browser: Browser;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser.close();
});

async function fixture(
  options: {
    locale?: "en" | "ja" | "de";
    sameFontDetails?: boolean;
    comparisonPages?: boolean;
    singlePage?: boolean;
    pinned?: "matching" | "different-version";
    oneOff?: boolean;
    inspection?: "missing" | "older" | "passed" | "removed";
    unavailable?: boolean;
    failedVersion?: number;
    timed?: boolean;
    expiresNow?: boolean;
    inherited?: boolean;
    pinningAllowed?: boolean;
    project?: boolean;
    omitCleanupApplied?: boolean;
    cleanup?: (input: ProjectRetentionUpdate) => Partial<RetentionCleanup>;
    wrongProject?: boolean;
    conflict?: boolean;
    denied?: boolean;
  } = {},
) {
  const page = await newTestPage(browser, {
    locale: options.locale ?? "en",
    timezoneId: "UTC",
    viewport: { width: 360, height: 800 },
    colorScheme: "dark",
  });
  onTestFinished(async () => {
    await page.close();
  });
  page.setDefaultTimeout(5000);
  const errors: string[] = [],
    manifests: string[] = [],
    comparisons: unknown[] = [],
    changes: ProjectRetentionUpdate[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const expiresNow = options.expiresNow ?? true;
  const kept = {
    jobId: current,
    revisionId,
    sourceId: "source_" + "3".repeat(32),
    reason: "individual",
    final: false,
    bytes: 2048,
    originalExpiresAt: expiresNow ? createdAt : "2099-01-01T00:00:00.000Z",
    keptAt: createdAt,
  } as const;
  const state: ProjectRetention = {
    projectId,
    mode: "individual",
    pinningAllowed: options.pinningAllowed,
    immediate: false,
    plan: null,
    nextCursor: null,
    keptJobs: options.timed ? [] : [kept],
    hours: options.inherited
      ? { maximum: 72, effective: 72, override: null, source: "default" }
      : { maximum: 72, effective: 48, override: 48, source: "project" },
  };
  let failed = false;
  // WebKit also intercepts blob: previews with a wildcard route.
  await page.route(/^https?:\/\//, async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    const send = (json: unknown, status = 200) =>
      route.fulfill({ json, status });
    if (path === "/auth/session") return send({ csrfToken: "csrf" });
    if (path === "/app/api/v1/me")
      return send({ isAdmin: false, userId: "user" });
    if (path === `/app/api/v1/projects/${projectId}`)
      return send({
        id: projectId,
        displayName: "Paper",
        updatedAt: createdAt,
        revisions: [],
        revisionsNextCursor: null,
      });
    if (path.endsWith("/final-version"))
      return send({ projectId, selectionRevision: null, finalVersion: null });
    if (path.endsWith("/output-retention")) {
      if (options.denied) return send({}, 404);
      if (request.method() === "PATCH") {
        const input = request.postDataJSON() as ProjectRetentionUpdate;
        changes.push(input);
        if (request.headers()["x-csrf-token"] !== "csrf") return send({}, 403);
        const cleanup =
          input.change === "cleanup" ? options.cleanup?.(input) : undefined;
        if (!input.planHash)
          return send({
            ...state,
            plan: {
              change: input.change,
              immediate: !!input.immediate,
              planHash: cleanup?.planHash ?? hash,
              target:
                input.change === "release" || input.change === "pin"
                  ? kept
                  : null,
              expiresOnRelease:
                expiresNow &&
                (input.change === "release" || input.change === "release-all"),
              ...((input.change === "hours" || input.change === "inherit") && {
                proposedHours: input.hours ?? (input.target ? 48 : 72),
                ...(input.target && {
                  job: {
                    ...input.target,
                    bytes: 2048,
                    currentHours: 36,
                    currentExpiresAt: "2026-12-25T09:00:00.000Z",
                    proposedExpiresAt: kept.originalExpiresAt,
                    expiresNow,
                  },
                }),
              }),
              ...(input.change === "cleanup" && {
                cleanup: {
                  planHash: hash,
                  ...(options.omitCleanupApplied ? {} : { applied: false }),
                  changed: 1,
                  nextCursor: null,
                  expiresAt: "2026-12-21T09:15:00.000Z",
                  estimatedReleaseBytes: 2048,
                  entries: [
                    {
                      id: current,
                      bytes: 2048,
                      currentExpiresAt: createdAt,
                      currentRetention: {
                        deadline: createdAt,
                        state: "timed",
                        origin: "project",
                        reasons: ["project"],
                      },
                      reasons: [],
                    },
                    {
                      id: other,
                      bytes: 1024,
                      currentExpiresAt: null,
                      reasons: ["final", "backup_protection", "download_lease"],
                    },
                  ],
                  ...cleanup,
                },
              }),
              ...(input.change === "release-all" && {
                releaseAll: {
                  count: 74,
                  bytes: 2048,
                  expireNow: expiresNow ? 71 : 0,
                },
              }),
            },
          });
        if (options.conflict)
          return send({ error: { code: "RETENTION_CHANGED" } }, 409);
        if (input.change === "cleanup")
          return send({
            ...state,
            cleanup: {
              applied: true,
              planHash: hash,
              changed: 1,
              nextCursor: null,
              ...cleanup,
            },
          });

        if (input.change === "release" || input.change === "release-all")
          state.keptJobs = [];
        if (input.change === "latest") {
          state.mode = "latest";
          state.immediate = !!input.immediate;
        }
      }
      return send(state);
    }
    const id = path.includes(other) ? other : current;
    const pin = {
      id: "font_" + "a".repeat(32),
      name: "Title.ttf",
      version: "v2",
    };
    if (options.pinned && path === "/app/api/v1/fonts/" + pin.id)
      return send({
        id: pin.id,
        filename: pin.name,
        version: pin.version,
        scope: "private",
        state: "ready",
        faces: [{ family: "Sample", style: "Bold" }],
      });
    const job = {
      id,
      ...(options.pinned && {
        fontIds: [pin.id],
        fontEvidence: { pinned: { status: "recorded", items: [pin] } },
      }),
      createdAt,
      updatedAt: createdAt,
      status: "succeeded",
      engine: "lualatex",
      entrypoint: "main.tex",
      hasOutputs: true,
      ...(options.oneOff
        ? {}
        : {
            projectId,
            projectName: "Paper",
            revisionId,
            ...(state.keptJobs.length > 0 && { keptReason: "individual" }),
          }),
    };
    if (path === "/app/api/v1/jobs") {
      if (url.searchParams.get("projectId") !== projectId) return send({}, 400);
      if (options.comparisonPages) {
        const candidate = (
          digit: string,
          changes: Partial<typeof job> = {},
        ) => ({
          ...job,
          id: "job_" + digit.repeat(32),
          ...changes,
        });
        return url.searchParams.get("cursor") === "next"
          ? send({
              items: [
                candidate("5", { entrypoint: "notes.tex" }),
                candidate("6", { engine: "xelatex" }),
                candidate("7", { createdAt: "2026-12-23T09:00:43.000Z" }),
                candidate("8", { entrypoint: "notes.tex" }),
                candidate("9", { createdAt: "2026-12-23T09:00:44.000Z" }),
                candidate("a", {
                  createdAt: "2026-12-23T09:00:44.000Z",
                  engine: "xelatex",
                }),
              ],
              nextCursor: null,
            })
          : send({
              items: [
                candidate("3", { createdAt: "2026-12-23T09:01:04.000Z" }),
                candidate("2"),
              ],
              nextCursor: "next",
            });
      }
      return url.searchParams.get("cursor") === "next"
        ? send({ items: [{ ...job, id: other }], nextCursor: null })
        : send({
            items: [
              job,
              { ...job, id: "job_" + "3".repeat(32), projectId: "other" },
              { ...job, id: "job_" + "4".repeat(32), status: "expired" },
            ],
            nextCursor: "next",
          });
    }
    if (path === `/app/api/v1/jobs/${id}`) return send(job);
    if (path.endsWith("/access-ticket"))
      return send({
        jobId: id,
        jobTicket: "ticket",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    if (path === `/api/v1/jobs/${id}`)
      return send({
        ...job,
        errorCode: null,
        errorMessage: null,
        retentionExpiresAt: null,
        previews:
          id === other
            ? [
                {
                  type: "preview",
                  relativePath: "previews/page-2.png",
                  size: previewPng.length,
                  sha256: sha256Hex(previewPng),
                  createdAt,
                  downloadUrl: path + "/previews/page-2.png",
                },
              ]
            : [],
        ...(id === other && { previewPageCount: 3 }),
        artifacts: [
          {
            type: "pdf",
            relativePath: "result.pdf",
            sha256: digest(id),
            size: 15,
            createdAt,
            downloadUrl: path + "/artifacts/result.pdf",
          },
        ],
      });
    if (path.endsWith(".png"))
      return route.fulfill({ contentType: "image/png", body: previewPng });
    if (path.endsWith("/manifest")) {
      manifests.push(url.search);
      const offset = Number(url.searchParams.get("offset"));
      if (offset && !failed && options.inspection !== "removed") {
        failed = true;
        return send({}, 503);
      }
      const missing =
        options.inspection === "missing" ||
        (options.inspection === "removed" && manifests.length > 1);
      const structure =
        options.inspection === "passed"
          ? { status: "passed", reasons: [], truncated: false }
          : {
              status: options.unavailable
                ? "not_checked"
                : options.failedVersion
                  ? "failed"
                  : "requires_review",
              reasons: options.unavailable
                ? ["Permission denied"]
                : ["bad object <img src=x>"],
              truncated: true,
            };
      return send({
        jobId: id,
        production: {
          projectId: options.wrongProject && id === other ? "other" : projectId,
          rendererVersion: "1.12",
          qualityReport: missing
            ? null
            : {
                inspectorVersion: options.failedVersion ?? 8,
                structure:
                  options.inspection === "older" ? undefined : structure,
              },
        },
        entrypoint: "main.tex",
        engine: "lualatex",
        outputs: ["pdf", "svg"],
        sourceId: kept.sourceId,
        recordedTiming: { createdAt, queuedAt: "2026-12-23T09:00:17.000Z" },
        pdfSha256: digest(id),
        page: { offset, nextOffset: offset ? null : 25 },
        artifacts: [],
        inputFiles: {
          files: [{ path: offset ? "second.tex" : "main.tex", sha256: hash }],
          truncated: true,
        },
        workerObservations: [
          {
            stage: "pdf",
            generation: 2,
            rendererMs: 0,
            containerSample: { ioReadBytes: 0, ioWriteBytes: 123 },
            evidence: { conditions: { locale: "ja_JP", timeZone: "UTC" } },
            queueWaitMs: null,
            runtimePhaseSeconds: { compile: 3 },
            recorderResources: {
              items: [
                {
                  path: offset ? "next.sty" : "<img src=x>",
                  scope: "runtime",
                  inventory: {
                    state: "installed",
                    packageId: "example",
                    texLiveRevision: 2,
                  },
                },
              ],
            },
          },
        ],
        fontEvidence: {
          pdf: {
            status: "recorded",
            items: [
              {
                name: offset ? "Font B" : "Font A",
                embedded: true,
                subset: true,
              },
            ],
          },
          pinned: {
            status: "recorded",
            items: offset
              ? []
              : options.pinned
                ? [
                    {
                      ...pin,
                      version: options.pinned === "matching" ? "v2" : "v1",
                    },
                  ]
                : [{ name: "Title.ttf", version: "v2", id: "font_1" }],
          },
        },
        pdfFontResources: {
          status: "observed",
          items: [{ name: offset ? "Font B" : "Font A" }],
        },
      });
    }
    if (path.endsWith("/pdf-inspections/compare")) {
      const body = request.postDataJSON() as object;
      comparisons.push(body);
      if (request.headers()["x-csrf-token"] !== "csrf") return send({}, 403);
      return send({
        ...body,
        fontInventory: "changed_observation",
        fontDiff: {
          pdf: {
            before: "recorded",
            after: "recorded",
            added: options.sameFontDetails
              ? []
              : [{ name: "<img>", embedded: true, subset: true }],
            removed: options.sameFontDetails
              ? []
              : [{ name: "OtherFont", embedded: true, subset: false }],
            changed: [],
          },
          pinned: {
            before: "not_recorded",
            after: "recorded",
            added: [],
            removed: [],
            changed: [],
          },
        },
        pdfMetadata: "not_checked",
        extractedText: "same_observation",
        pageInfo: "changed_observation",
        visual: "changed_observation",
        visualCoverage: {
          comparedPages: options.singlePage ? 1 : 3,
          maxPageSidePixels: 512,
          changedPreviewPages: [options.singlePage ? 1 : 2],
        },
      });
    }
    const response = await web.request(url.href, {
      headers: { "Accept-Language": options.locale ?? "en" },
    });
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await page.goto(
    origin +
      (options.project
        ? `/app/projects/${projectId}/`
        : `/app/jobs/${current}/`),
  );
  await page
    .locator(options.project ? ".output-retention" : ".production")
    .waitFor();
  return { page, manifests, errors, comparisons, changes };
}

it.each([
  ["en", "Source ID", "Queued at", "Save JSON"],
  ["ja", "入力ID", "待機開始日時", "JSONを保存"],
] as const)(
  "labels PDF production details in %s",
  async (locale, source, queued, save) => {
    const { page } = await fixture({ oneOff: true, locale });
    const panel = page.locator(".production");
    const summary = panel.locator(":scope > summary");
    const labels = appCatalog(locale);
    const heading = await summary.innerText();
    expect(heading).toBe(labels.productionDetails);
    expect(heading).not.toContain(labels.pdfCheckPassed);
    expect(heading).not.toContain(labels.pdfCheckReview);
    expect(heading).not.toContain(labels.pdfCheckFailed);
    await summary.click();
    await panel.getByText("Font A").waitFor();
    const detail = (label: string) =>
      panel
        .getByText(label, { exact: true })
        .evaluate((term) => term.nextElementSibling?.textContent);
    expect(heading).not.toContain(" / ");
    expect(await panel.getByText(queued, { exact: true }).isHidden()).toBe(
      true,
    );
    await panel.getByText(labels.technicalInfo, { exact: true }).press("Enter");
    expect(await detail(labels.languageTimeZone)).toBe(
      locale === "ja" ? "日本語、UTC" : "Japanese, UTC",
    );
    expect(await detail(labels.compile)).toBe(
      locale === "ja" ? "3秒" : "3 seconds",
    );
    expect(await panel.innerText()).not.toContain("font_1");
    const pins = page.locator("#app-job-detail .pinned-fonts");
    expect(await pins.count()).toBe(1);
    expect(await pins.isHidden()).toBe(true);
    expect(await panel.getByText(source, { exact: true }).count()).toBe(0);
    expect(await panel.innerText()).not.toMatch(
      /(?:source|rev|job)_[a-f0-9]{32}/,
    );
    expect((await detail(queued))?.replace(/\s/g, " ")).toBe(
      locale === "ja" ? "2026/12/23 09:00" : "12/23/2026, 09:00 AM",
    );
    expect(await page.locator("main .tz").allInnerTexts()).toEqual([
      locale === "ja" ? "日時はUTC" : "Times in UTC",
    ]);
    expect(await panel.locator("a[download]").innerText()).toBe(save);
    await summary.click();
    expect(await summary.innerText()).toContain(labels.pdfCheckReview);
  },
);

it.each(["en", "ja"] as const)(
  "aligns results without a preview and shares verified pinned names in %s",
  async (locale) => {
    const { page, errors } = await fixture({
      locale,
      oneOff: true,
      pinned: "matching",
    });
    const detail = page.locator("#app-job-detail");
    await detail.locator(".production > summary").click();
    const pins = detail.locator(".pinned-fonts");
    await pins.getByText("Sample Bold", { exact: true }).waitFor();
    const manifest = detail
      .locator(".production")
      .getByText("Sample Bold Title.ttf", { exact: true });
    await manifest.waitFor();
    expect(await manifest.innerText()).toBe(
      (await pins.locator("div bdi").allInnerTexts()).slice(0, 2).join(" "),
    );
    expect(await detail.locator(".preview").isHidden()).toBe(true);
    for (const width of [1280, 1920, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const title = pins.locator("strong");
      expect(await title.innerText()).toBe(
        appCatalog(locale).pinnedFonts + " (1)",
      );
      await checkSingleLine(title);
      expect(
        await title.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      const gap = await pins.evaluate((node) => {
        const result = node.nextElementSibling;
        if (!result) throw new Error("Missing conversion result");
        return (
          result.getBoundingClientRect().top -
          node.getBoundingClientRect().bottom
        );
      });
      expect(gap).toBeGreaterThanOrEqual(12);
      const left = await detail
        .locator(".result")
        .evaluate((node) => node.getBoundingClientRect().left);
      for (const selector of [".outputs h2", ".inputs h2"]) {
        const heading = detail.locator(selector);
        await heading.waitFor();
        expect(
          Math.abs(
            (await heading.evaluate(
              (node) => node.getBoundingClientRect().left,
            )) - left,
          ),
        ).toBeLessThanOrEqual(1);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
    expect(errors).toEqual([]);
  },
);

it("does not attach a face to a different version in the production record", async () => {
  const { page } = await fixture({ oneOff: true, pinned: "different-version" });
  await page.locator(".pinned-fonts").getByText("Sample Bold").waitFor();
  const panel = page.locator(".production");
  await panel.locator(":scope > summary").click();
  await panel.getByText("Title.ttf", { exact: true }).waitFor();
  expect(await panel.innerText()).toContain("Title.ttf (v1)");
  expect(await panel.innerText()).not.toContain("Sample Bold");
});

it("keeps hashes and package information beside their file names", async () => {
  const { page } = await fixture({ oneOff: true });
  const panel = page.locator(".production");
  await panel.locator(":scope > summary").click();
  await panel.getByText("Font A").waitFor();
  const files = panel.locator(
    "[data-records] .attributes li > bdi:first-child",
  );
  expect(await files.count()).toBeGreaterThanOrEqual(2);
  for (const width of [1920, 2560]) {
    await page.setViewportSize({ width, height: 900 });
    for (const file of await files.all()) await checkValueColumn(file);
  }
});

it.each(["missing", "older", "passed"] as const)(
  "only shows a pass for an explicit PDF check (%s)",
  async (inspection) => {
    const { page } = await fixture({ oneOff: true, inspection });
    const panel = page.locator(".production");
    const summary = panel.locator(":scope > summary");
    const heading = await summary.innerText();
    await summary.click();
    await panel.getByText("Font A").waitFor();
    expect(await summary.innerText()).toBe(heading);
    const records = await panel.locator("[data-records]").innerText();
    if (inspection === "passed") {
      expect(records).toContain(text.pdfCheckPassed);
    } else {
      expect(records).not.toContain(text.pdfStructureCheck);
      expect(records).not.toContain(text.pdfCheckPassed);
    }
  },
);

it("shows a tool access problem separately from PDF failures", async () => {
  const { page } = await fixture({ oneOff: true, unavailable: true });
  const panel = page.locator(".production");
  const heading = await panel.locator(":scope > summary").innerText();
  await panel.locator(":scope > summary").press("Enter");
  await panel
    .getByRole("heading", { name: text.pdfStructureCheck, exact: true })
    .waitFor();
  await panel
    .locator("h3 + p > strong")
    .filter({ hasText: text.pdfCheckUnavailable })
    .waitFor();
  const gap = await panel.evaluate((details) => {
    const summary = details.querySelector("summary");
    const download = details.querySelector("a[download]");
    if (!summary || !download) throw new Error("Missing production controls");
    const style = getComputedStyle(summary);
    return (
      download.getBoundingClientRect().top -
      summary.getBoundingClientRect().bottom -
      parseFloat(style.outlineWidth) -
      parseFloat(style.outlineOffset)
    );
  });
  expect(gap).toBeGreaterThan(0);
  expect(await panel.locator(":scope > summary").innerText()).toBe(heading);
  const content = await panel.innerText();
  expect(content).toContain("Permission denied");
  expect(content).not.toContain(text.pdfReviewNotice);
  expect(content).not.toContain(text.pdfStructureNotice);
  expect(content).not.toContain(text.pdfCheckFailed);
  expect(content).not.toContain(text.pdfCheckPassed);
});

it.each([7, 8])(
  "puts reasons before the failure advice for inspector %i",
  async (failedVersion) => {
    const { page } = await fixture({ oneOff: true, failedVersion });
    const panel = page.locator(".production");
    await panel.locator(":scope > summary").click();
    await panel
      .locator("h3 + p > strong")
      .filter({ hasText: text.pdfCheckFailed })
      .waitFor();
    const content = await panel.innerText();
    expect(content).not.toContain(text.pdfReviewNotice);
    expect(content).toContain("bad object");
    const advice =
      failedVersion < 8 ? text.pdfCheckLegacy : text.pdfStructureNotice;
    expect(content.indexOf(advice)).toBeGreaterThan(
      content.indexOf("bad object"),
    );
    expect(content.indexOf(text.inputs)).toBeGreaterThan(
      content.indexOf(advice),
    );
    const summary = panel.locator(":scope > summary");
    await summary.click();
    expect(await summary.innerText()).toContain(text.pdfCheckFailed);
  },
);

it("loads paged production evidence on demand and retries the same offset", async () => {
  const { page, manifests, errors } = await fixture({ oneOff: true });
  const panel = page.locator(".production");
  expect(manifests).toEqual([]);
  expect(await page.locator(".output-retention,.pdf-comparison").count()).toBe(
    0,
  );
  await panel.locator(":scope > summary").press("Enter");
  await panel.getByText("Font A").waitFor();
  const content = await panel.locator("[data-records]").innerText();
  for (const label of [
    text.fontSubset,
    text.pdfStructureCheck,
    text.pdfCheckReview,
    text.pdfReviewNotice,
    "bad object <img src=x>",
    "Title.ttf",
    "v2",
    "3 seconds",
    "<img src=x>",
    text.dataWritten,
    text.languageTimeZone,
    text.recordTruncated,
    text.documentSupplied,
    "LuaLaTeX",
  ])
    expect(content).toContain(label);
  expect(await panel.locator("img").count()).toBe(0);
  expect(content.indexOf(text.pdfReviewNotice)).toBeGreaterThan(
    content.indexOf("bad object"),
  );
  expect(content.indexOf(text.inputs)).toBeGreaterThan(
    content.indexOf(text.pdfReviewNotice),
  );
  expect(await panel.locator("a[download]").getAttribute("href")).toBe(
    "/app/api/v1/jobs/" + current + "/manifest",
  );
  await panel.locator("button").click();
  await page.locator("#app-error .notice").waitFor();
  await panel.locator("button").click();
  await panel.getByText("Font B").waitFor();
  expect(await panel.locator("[role=status]").innerText()).toBe(
    text.loadedRecords,
  );
  expect(await panel.locator(":scope > summary").innerText()).toContain(
    text.pdfCheckReview,
  );
  expect(manifests.slice(-2)).toEqual([
    "?offset=25&limit=25",
    "?offset=25&limit=25",
  ]);
  expect(await panel.innerText()).toContain("second.tex");
  expect(await panel.innerText()).toContain("next.sty");
  const input = panel.locator("li").filter({ hasText: "second.tex" }).first();
  expect(await input.locator("bdi").textContent()).toBe("second.tex");
  expect(await input.locator("code").count()).toBe(1);
  expect(await input.locator("code").isHidden()).toBe(true);
  await input.locator("summary").press("Enter");
  expect(await input.locator("code").innerText()).toBe(hash);
  expect(content).not.toContain(text.unknownValue);
  expect(content).not.toContain("0 B");
  expect(content).not.toContain(text.dataRead);
  expect(content).not.toContain("0 ms");
  expect(content).not.toContain(text.converting);
  await page.setViewportSize({ width: 320, height: 800 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
});

it("clears the PDF warning when a changed manifest invalidates the page", async () => {
  const { page, manifests } = await fixture({
    oneOff: true,
    inspection: "removed",
  });
  const panel = page.locator(".production");
  const summary = panel.locator(":scope > summary");
  const heading = await summary.innerText();
  await summary.click();
  await panel.getByText("Font A").waitFor();
  expect(await summary.innerText()).toContain(text.pdfCheckReview);
  await panel.locator("button").click();
  await page
    .locator("#app-error .notice")
    .filter({ hasText: text.changed })
    .waitFor();
  expect(await summary.innerText()).toBe(heading);
  expect(await panel.locator("[data-records]").innerText()).toBe("");
  await panel.locator("button").click();
  await panel.getByText("Font A").waitFor();
  expect(manifests.at(-1)).toBe("?offset=0&limit=25");
  expect(await summary.innerText()).toBe(heading);
});

it.each(["en", "ja"] as const)(
  "shows a changed font report even when names and flags match in %s",
  async (locale) => {
    const { page, errors } = await fixture({ locale, sameFontDetails: true });
    const labels = appCatalog(locale);
    const panel = page.locator(".pdf-comparison");
    await panel.locator("summary").click();
    await panel.locator("[data-more]").click();
    await panel.locator("[data-compare]").click();
    await panel.getByText(labels.changedPages).waitFor();
    expect(
      await panel
        .getByText(labels.pdfFontInfo, { exact: true })
        .evaluate((term) => term.nextElementSibling?.textContent),
    ).toBe(labels.pdfChanged);
    const lists = panel.locator("ul.files");
    expect(await lists.first().locator("li").allTextContents()).toEqual([
      labels.pdfFontDetailsSame,
    ]);
    expect(await lists.nth(1).innerText()).toContain(labels.notRecorded);
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      const terms = await panel.locator(".details > dt").evaluateAll((nodes) =>
        nodes.map((node) => {
          const text = node.firstChild;
          if (!text?.textContent) throw new Error("Missing comparison label");
          const range = document.createRange();
          range.selectNodeContents(node);
          const lineHeight = parseFloat(getComputedStyle(node).lineHeight);
          const singleLine = range.getBoundingClientRect().height <= lineHeight;
          range.setStart(text, text.textContent.length - 2);
          range.setEnd(text, text.textContent.length);
          return {
            intactEnding: range.getBoundingClientRect().height <= lineHeight,
            singleLine,
            fits: node.scrollWidth <= node.clientWidth,
          };
        }),
      );
      expect(terms).toHaveLength(5);
      const heading = panel.getByText(labels.changedPages, { exact: true });
      const links = panel.locator("li.actions a");
      const pageNumber = labels.pageNumber.replace("{page}", "2");
      expect(await links.allTextContents()).toEqual([
        labels.otherPdf + " " + pageNumber,
        labels.currentPdf + " " + pageNumber,
      ]);
      for (const link of await links.all()) {
        await checkSingleLine(link);
        expect(
          await link.evaluate((node) => {
            const text = node.firstElementChild;
            return (
              text !== null &&
              node.childNodes.length === 1 &&
              text.textContent === node.textContent &&
              getComputedStyle(node).textDecorationLine === "none" &&
              getComputedStyle(text).textDecorationLine === "underline"
            );
          }),
        ).toBe(true);
      }
      const start = await heading.evaluate(
        (node) => node.getBoundingClientRect().left,
      );
      const positions = await links.evaluateAll((nodes) =>
        nodes.map((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return {
            left: range.getBoundingClientRect().left,
            top: node.getBoundingClientRect().top,
          };
        }),
      );
      expect(positions[0]?.left).toBeCloseTo(start, 0);
      if (positions[0]?.top !== positions[1]?.top)
        expect(positions[1]?.left).toBeCloseTo(start, 0);
      expect(await panel.locator(".page-count").textContent()).toBe(
        locale === "ja" ? "3ページ" : "3 pages",
      );
      const pixels = await panel
        .getByText(labels.pdfVisual, { exact: true })
        .evaluate((term) => {
          const value = term.nextElementSibling;
          const unit = value?.querySelector(".nowrap");
          if (!unit || !value)
            throw new Error("Missing PDF comparison dimensions");
          const range = document.createRange();
          range.selectNodeContents(unit);
          return {
            text: unit.textContent,
            lines: range.getClientRects().length,
            fits: value.scrollWidth <= value.clientWidth,
          };
        });
      expect(pixels).toEqual({ text: "(512 px)", lines: 1, fits: true });
      for (const term of terms) {
        expect(term.fits).toBe(true);
        expect(term.intactEnding).toBe(true);
        if (locale === "ja") expect(term.singleLine).toBe(true);
      }
      expect(
        await panel.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
    expect(errors).toEqual([]);
  },
);

it("uses the singular for one compared page and opens that page in either PDF", async () => {
  const { page } = await fixture({ singlePage: true });
  const panel = page.locator(".pdf-comparison");
  await panel.locator("summary").click();
  await panel.locator("[data-more]").click();
  await panel.locator("[data-compare]").click();
  expect(await panel.locator(".page-count").textContent()).toBe("1 page");
  expect(
    await panel
      .locator("a")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href"))),
  ).toEqual([other, current].map((id) => `/app/jobs/${id}/?page=1#preview`));
});

it("compares only two different saved PDFs from this project and opens the changed page", async () => {
  const { page, comparisons, errors } = await fixture();
  const panel = page.locator(".pdf-comparison");
  await panel.locator("summary").click();
  await panel.locator("[data-more]").click();
  await panel.locator("[data-compare]").click();
  await panel.getByText(text.changedPages).waitFor();
  expect(await panel.locator("option").count()).toBe(1);
  const selection = panel.locator("[data-selected]");
  const choice = await panel.locator("option").innerText();
  expect(choice).toMatch(/^12\/23\/2026,\s+09:00\s+AM$/);
  expect(await panel.locator("select").inputValue()).toBe(other);
  expect(choice).not.toContain(other.slice(-8));
  expect(await panel.locator("option").getAttribute("value")).toBe(other);
  expect(choice).toMatch(/\d+:\d\d(?!:)/);
  expect(choice).not.toMatch(/\d+:\d\d:\d\d|main\.tex|LuaLaTeX/);
  expect(await selection.locator("bdi, .engine").allTextContents()).toEqual([
    "main.tex",
    "LuaLaTeX",
  ]);
  expect(await selection.textContent()).not.toContain(",");
  for (const width of [480, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const form = panel.locator(".inline-form");
    const picker = await form.locator("select").boundingBox();
    const button = await form.locator("[data-compare]").boundingBox();
    const bounds = await form.boundingBox();
    if (!picker || !button || !bounds) throw new Error("Missing PDF controls");
    expect(picker.width).toBeCloseTo(bounds.width, 0);
    expect(button.y).toBeGreaterThanOrEqual(picker.y + picker.height);
  }
  expect(
    await selection.evaluate(
      (node) =>
        node.scrollWidth <= node.clientWidth &&
        node.scrollHeight <= node.clientHeight,
    ),
  ).toBe(true);
  expect(await panel.innerText()).toContain(text.notRecorded);
  expect(await panel.innerText()).toContain(text.fontAdded);
  expect(
    await panel.locator("li").filter({ hasText: "OtherFont" }).innerText(),
  ).toContain(text.fontRemoved);
  expect(await panel.innerText()).toContain("<img>");
  expect(await panel.locator("img").count()).toBe(0);
  expect(comparisons).toEqual([
    {
      before: { jobId: other, pdfSha256: digest(other) },
      after: { jobId: current, pdfSha256: digest(current) },
    },
  ]);
  expect(await panel.locator("dd").allTextContents()).toEqual([
    text.pdfUnchecked,
    text.pdfSame,
    text.pdfChanged,
    text.pdfChanged,
    text.pdfChanged + "3 pages (512 px)",
  ]);
  const links = panel.locator("a");
  expect(await links.count()).toBe(2);
  expect(await links.last().getAttribute("href")).toBe(
    `/app/jobs/${current}/?page=2#preview`,
  );
  await links.first().click();
  expect(await page.locator("#preview select").first().inputValue()).toBe("2");
  const image = page.locator("#preview img");
  await image.waitFor();
  expect(
    await image.evaluate((node: HTMLImageElement) => node.naturalWidth),
  ).toBeGreaterThan(0);
  expect(await page.locator(".outputs a.btn").getAttribute("href")).toContain(
    "sha256=" + digest(other) + "#page=2",
  );
  expect(errors).toEqual([]);
});

async function clippedChoice(node: HTMLSelectElement, prefix: string) {
  await document.fonts.ready;
  const style = getComputedStyle(node);
  const range = document.createElement("span");
  range.style.cssText = "position:absolute;white-space:nowrap";
  range.style.fontFamily = style.fontFamily;
  range.style.fontSize = style.fontSize;
  range.textContent = prefix || node.selectedOptions[0]?.text || "";
  document.body.append(range);
  const measured = range.getBoundingClientRect().width;
  range.remove();
  return (
    measured >
    node.clientWidth -
      parseFloat(style.paddingInlineStart) -
      parseFloat(style.paddingInlineEnd)
  );
}

it.each(["ja", "en"] as const)(
  "relabels earlier same-minute PDFs without changing the selected comparison in %s",
  async (locale) => {
    const { page, comparisons, errors } = await fixture({
      locale,
      comparisonPages: true,
    });
    const panel = page.locator(".pdf-comparison");
    await panel.locator("summary").click();
    const select = panel.locator("select");
    await select.selectOption(other);
    const options = select.locator("option");
    const initial = await options.allTextContents();
    expect(initial).toHaveLength(2);
    expect(initial.join(" ")).not.toMatch(/#|\d+:\d+:\d+|main\.tex|LuaLaTeX/);
    await panel.locator("[data-more]").click();
    await expect.poll(() => options.count()).toBe(8);
    const labels = await options.allTextContents();
    expect(labels[0]).toBe(initial[0]);
    const later = labels[4] ?? "";
    expect(later).toBe(initial[1]?.replace(":00", ":00:43"));
    expect(later).toContain(":00:43");
    const stamp = later.replace(":43", ":00");
    const engineStamp = later.replace(":43", ":44");
    expect(labels.slice(1)).toEqual([
      `${stamp} main.tex LuaLaTeX`,
      `${stamp} (1) notes.tex`,
      `${stamp} main.tex XeLaTeX`,
      later,
      `${stamp} (2) notes.tex`,
      `${engineStamp} LuaLaTeX`,
      `${engineStamp} XeLaTeX`,
    ]);
    expect(new Set(labels).size).toBe(8);
    expect(labels.join(" ")).not.toMatch(/#|job_|[a-f0-9]{8}/);
    expect(await select.inputValue()).toBe(other);
    expect(await panel.locator("[data-selected] bdi").textContent()).toBe(
      "main.tex",
    );
    const selection = panel.locator("[data-selected]");
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      expect(await select.evaluate(clippedChoice, stamp + "…")).toBe(false);
      const clipped = await select.evaluate(clippedChoice, "");
      if (width === 1280) expect(clipped).toBe(false);
      if (width === 320) expect(clipped).toBe(true);
      await expect.poll(() => selection.isVisible()).toBe(clipped);
      if (clipped) {
        expect(
          await selection.locator("time, bdi, .engine").allTextContents(),
        ).toEqual([stamp, "main.tex", "LuaLaTeX"]);
        for (const field of await selection.locator("time, bdi, .engine").all())
          await checkSingleLine(field);
      }
      expect(
        await panel.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    }
    expect(await select.inputValue()).toBe(other);
    await panel.locator("[data-compare]").click();
    await panel.getByText(appCatalog(locale).changedPages).waitFor();
    expect(comparisons).toEqual([
      {
        before: { jobId: other, pdfSha256: digest(other) },
        after: { jobId: current, pdfSha256: digest(current) },
      },
    ]);
    await select.selectOption({ index: 7 });
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      expect(await select.evaluate(clippedChoice, engineStamp + "…")).toBe(
        false,
      );
      const clipped = await select.evaluate(clippedChoice, "");
      await expect
        .poll(() => selection.locator(".engine").isVisible())
        .toBe(clipped);
      expect(await selection.locator("time").isVisible()).toBe(clipped);
      expect(await selection.locator("bdi").innerText()).toBe("main.tex");
      if (width === 1280) expect(clipped).toBe(false);
    }
    await page.setViewportSize({ width: 320, height: 850 });
    await select.selectOption({ index: 4 });
    expect(await select.evaluate(clippedChoice, "")).toBe(false);
    expect(await selection.locator("time").isHidden()).toBe(true);
    expect(
      await selection.locator("bdi:visible, .engine:visible").allTextContents(),
    ).toEqual(["main.tex", "LuaLaTeX"]);
    await select.selectOption({ index: 3 });
    expect(await selection.locator(".engine").innerText()).toBe("XeLaTeX");
    await select.selectOption({ index: 2 });
    expect(await selection.locator("bdi").textContent()).toBe("notes.tex");
    expect(await selection.locator(".engine").innerText()).toBe("LuaLaTeX");
    expect(errors).toEqual([]);
  },
);

it("rechecks project membership before sending the PDF pair", async () => {
  const { page, comparisons } = await fixture({ wrongProject: true });
  const panel = page.locator(".pdf-comparison");
  await panel.locator("summary").click();
  await panel.locator("[data-more]").click();
  await panel.locator("[data-compare]").click();
  await page.locator("#app-error").filter({ hasText: text.changed }).waitFor();
  expect(comparisons).toEqual([]);
});

it.each(["ja", "en"] as const)(
  "separates kept result details on project and job pages in %s",
  async (locale) => {
    const labels = appCatalog(locale);
    for (const project of [true, false]) {
      const { page } = await fixture({ locale, project });
      const panel = page.locator(".output-retention");
      await panel.locator("summary").click();
      const row = panel.locator("tbody tr");
      await row.waitFor();
      expect(await panel.locator("th").allTextContents()).toEqual([
        labels.conversionResult,
        labels.keptOutput,
        labels.projectSaved,
        labels.originalDeadline,
        labels.storageSize,
      ]);
      expect(await row.locator("td").count()).toBe(5);
      expect(await row.locator("a").getAttribute("href")).toBe(
        `/app/jobs/${current}/`,
      );
      expect(await row.locator("br,dl").count()).toBe(0);
      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height: 800 });
        const cells = await row.locator("td").evaluateAll((nodes) =>
          nodes.map((node) => {
            const { left, right, top, width } = node.getBoundingClientRect();
            return { left, right, top, width };
          }),
        );
        for (const cell of cells) {
          expect(cell.width).toBeGreaterThan(0);
          expect(cell.left).toBeGreaterThanOrEqual(0);
          expect(cell.right).toBeLessThanOrEqual(width);
        }
        if (width === 1280)
          expect(new Set(cells.map((cell) => cell.top)).size).toBe(1);
        else
          expect(
            await row
              .locator(".named")
              .evaluateAll((nodes) =>
                nodes.map((n) => n.getAttribute("data-label")),
              ),
          ).toEqual([
            labels.keptOutput,
            labels.projectSaved,
            labels.originalDeadline,
          ]);
      }
    }
  },
);

it("keeps long German actions readable above the preview button on phones", async () => {
  const { page, changes } = await fixture({ project: true, locale: "de" });
  const panel = page.locator(".output-retention"),
    form = panel.locator(".inline-form");
  const labels = appCatalog("de");
  await panel.locator("summary").click();
  const select = form.locator("select"),
    selection = form.locator("[data-selected]");
  for (const [width, action, label] of [
    [480, "latest", labels.latestSuccess],
    [390, "release-all", labels.releaseAllOutputs],
    [320, "all", labels.allSuccesses],
    [320, "cleanup", labels.cleanupOutputs],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await select.selectOption(action);
    const bounds = await form.boundingBox(),
      picker = await select.boundingBox(),
      button = await form.locator("[data-mutation]").boundingBox();
    if (!bounds || !picker || !button)
      throw new Error("Missing retention controls");
    expect(picker.width).toBeCloseTo(bounds.width, 0);
    expect(button.y).toBeGreaterThanOrEqual(picker.y + picker.height);
    expect(await select.locator("option:checked").textContent()).toBe(label);
    const clipped = await select.evaluate(clippedChoice, "");
    await expect.poll(() => selection.isVisible()).toBe(clipped);
    expect(await selection.textContent()).toBe(label);
    expect(
      await selection.evaluate(
        (node) =>
          node.scrollWidth <= node.clientWidth &&
          node.scrollHeight <= node.clientHeight,
      ),
    ).toBe(true);
    if (action === "cleanup") {
      expect(await panel.innerText()).not.toContain(labels.newOutputsOnly);
      expect(await panel.innerText()).not.toContain(labels.releaseDeadlines);
      continue;
    }
    expect(await panel.innerText()).toContain(
      action === "release-all"
        ? labels.releaseDeadlines
        : labels.newOutputsOnly,
    );
  }
  await select.locator("option:checked").evaluate((node) => {
    node.textContent = node.textContent.repeat(3);
    node.parentElement?.dispatchEvent(new Event("change"));
  });
  await selection.waitFor();
  expect(await selection.innerText()).toBe(labels.cleanupOutputs.repeat(3));
  expect(
    await selection.evaluate(
      (node) =>
        node.scrollWidth <= node.clientWidth &&
        node.scrollHeight <= node.clientHeight,
    ),
  ).toBe(true);
  expect(changes).toEqual([]);
});

it("distinguishes the Japanese default duration status from the action", async () => {
  const { page } = await fixture({
    project: true,
    locale: "ja",
    inherited: true,
  });
  const panel = page.locator(".output-retention");
  await panel.locator("summary").click();
  await panel.locator("select").selectOption("inherit");
  const settings = await panel
    .locator("[data-policy] dl.kv")
    .first()
    .innerText();
  expect(settings).toContain("プロジェクトの保存期間");
  expect(settings).toContain("72時間");
  expect(settings).toContain(appCatalog("ja").defaultRetention);
  expect(settings).not.toContain("既定の保存期間に戻す");
  expect(await panel.locator("option:checked").textContent()).toBe(
    "既定の保存期間に戻す",
  );
});

it("does not describe pinning one existing result as a mode change", async () => {
  const { page, changes } = await fixture({ timed: true });
  const panel = page.locator(".output-retention");
  await panel.locator("summary").click();
  await panel.locator("select").selectOption("pin");
  expect(await panel.innerText()).not.toContain(text.newOutputsOnly);
  await panel.locator("[data-mutation]").click();
  const review = await page.locator("dialog[open]").innerText();
  expect(review).toContain(text.pinOutput);
  expect(review).not.toContain(text.newOutputsOnly);
  expect(review).not.toContain(text.releaseDeadlines);
  expect(changes).toEqual([
    { change: "pin", target: { jobId: current, revisionId } },
  ]);
});

it("shows the stored mode but offers only permitted changes when pinning is disabled", async () => {
  const { page, changes } = await fixture({
    timed: true,
    pinningAllowed: false,
  });
  const panel = page.locator(".output-retention");
  await panel.locator("summary").click();
  const select = panel.locator("select");
  await select.waitFor();
  expect(await select.locator("option:checked").isDisabled()).toBe(true);
  expect(await panel.innerText()).toContain(text.pinningDisabled);
  expect(await panel.innerText()).not.toContain(text.newOutputsOnly);
  expect(await select.locator("option:checked").textContent()).toBe(
    text.individualOutputs,
  );
  expect(
    await select
      .locator("option:enabled")
      .evaluateAll((options) =>
        options.map((option) => option.getAttribute("value")),
      ),
  ).toEqual(["timed", "final", "hours", "inherit"]);
  expect(await panel.locator("[data-mutation]").isDisabled()).toBe(true);
  await select.selectOption("timed");
  expect(await panel.innerText()).toContain(text.newOutputsOnly);
  await panel.locator("[data-mutation]").click();
  await page.locator("dialog[open]").waitFor();
  expect(await page.locator("dialog[open]").innerText()).toContain(
    text.newOutputsOnly,
  );
  expect(changes).toEqual([{ change: "timed" }]);
});

it("keeps German retention labels whole on phones and aligns the preview values on desktop", async () => {
  const { page } = await fixture({ locale: "de", pinningAllowed: false });
  const panel = page.locator(".output-retention"),
    dialog = page.locator("dialog[open]");
  await panel.locator("summary").click();
  await panel.locator("select").selectOption("release");
  await panel.locator("[data-mutation]").click();
  const label = dialog.locator("dt").first();
  expect(await label.innerText()).toBe(appCatalog("de").conversionResult);
  const cancel = dialog.locator(".foot [type=button]");
  expect(await cancel.innerText()).toBe("Abbrechen");
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    for (const item of [label, cancel])
      expect(
        await item.evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getClientRects().length;
        }),
      ).toBe(1);
    expect(
      await dialog
        .locator(".foot")
        .evaluate((node) => getComputedStyle(node).flexWrap),
    ).toBe("wrap");
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const positions = await dialog
    .locator("dl.kv dd:first-of-type")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().left),
    );
  expect(positions).toHaveLength(2);
  expect(new Set(positions).size).toBe(1);
});

it("previews a release with pinning disabled and blocks repeat confirmation of a stale plan", async () => {
  const { page, changes, errors } = await fixture({
    conflict: true,
    pinningAllowed: false,
  });
  expect(await page.locator(".outputs").innerText()).toContain(text.keptOutput);
  const panel = page.locator(".output-retention"),
    dialog = page.locator("dialog[open]");
  await panel.locator("summary").click();
  await panel.locator("select").selectOption("release");
  for (const label of [
    text.pinningDisabled,
    text.releaseDeadlines,
    text.finalProtected,
  ])
    expect(await panel.innerText()).toContain(label);
  expect(await panel.innerText()).not.toContain(text.newOutputsOnly);
  expect(await panel.locator('option[value="release-all"]').count()).toBe(1);
  expect(
    await panel
      .locator('option[value="hours"],option[value="inherit"]')
      .count(),
  ).toBe(0);
  await panel.locator("[data-mutation]").click();
  await dialog.waitFor();
  const input = { change: "release", target: { jobId: current, revisionId } };
  expect(changes).toEqual([input]);
  for (const label of [
    text.originalDeadline,
    text.remainingDeadlines,
    "Holds to release: 1 (2 KiB)",
    text.finalProtected,
  ])
    expect(await dialog.innerText()).toContain(label);
  expect(await dialog.innerText()).not.toContain(text.releaseDeadlines);
  expect(await dialog.innerText()).not.toContain(text.newOutputsOnly);
  expect(await dialog.innerText()).toContain(
    text.expireNow.replace("{count}", "1"),
  );
  await dialog.locator("[type=submit]").click();
  await dialog
    .locator(".dialog-error")
    .filter({ hasText: text.retentionPreviewChanged })
    .waitFor();
  expect(await dialog.locator("[type=submit]").isDisabled()).toBe(true);
  expect(await panel.locator("[role=status]").textContent()).toBe("");
  expect(changes).toEqual([input, { ...input, planHash: hash }]);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await panel.locator("select").selectOption("release");
  await panel.locator("[data-mutation]").click();
  await dialog.waitFor();
  expect(await dialog.locator("[type=submit]").isEnabled()).toBe(true);
  expect(changes).toEqual([input, { ...input, planHash: hash }, input]);
  expect(errors).toEqual([]);
});

it("keeps bulk release separate from applying the reviewed Project mode", async () => {
  const { page, changes, errors } = await fixture({ project: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  const panel = page.locator(".output-retention"),
    dialog = page.locator("dialog[open]");
  await panel.locator("summary").click();
  await panel.locator("select").selectOption("release-all");
  expect(await panel.innerText()).toContain(text.releaseDeadlines);
  expect(await panel.innerText()).toContain(text.finalProtected);
  expect(await panel.innerText()).not.toContain(text.newOutputsOnly);
  await panel.locator("[data-mutation]").click();
  await dialog.waitFor();
  for (const label of [
    "74",
    "2 KiB",
    "71",
    text.finalProtected,
    text.remainingDeadlines,
    "Holds to release: 74 (2 KiB)",
    text.expireNow.replace("{count}", "71"),
  ])
    expect(await dialog.innerText()).toContain(label);
  expect(await dialog.innerText()).not.toContain(text.releaseDeadlines);
  expect(await dialog.innerText()).not.toContain("Selected 74");
  expect(await dialog.innerText()).not.toContain(text.newOutputsOnly);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  expect(await panel.locator("[role=status]").textContent()).toBe("");
  await panel.locator("select").selectOption("latest");
  expect(await panel.innerText()).not.toContain(text.releaseDeadlines);
  await panel.locator("[type=checkbox]").check();
  await panel.locator("[data-mutation]").click();
  await dialog.locator("[type=submit]").click();
  await panel.getByText(text.retentionSaved).waitFor();
  expect(changes).toEqual([
    { change: "release-all" },
    { change: "latest", immediate: true },
    { change: "latest", immediate: true, planHash: hash },
  ]);
  expect(errors).toEqual([]);
});

it("does not report a release when confirmation fails", async () => {
  const { page } = await fixture({ project: true });
  const panel = page.locator(".output-retention"),
    dialog = page.locator("dialog[open]");
  await panel.locator("summary").click();
  await panel.locator("select").selectOption("release-all");
  await panel.locator("[data-mutation]").click();
  await dialog.waitFor();
  await page.route("**/output-retention", (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 500, json: {} })
      : route.fallback(),
  );
  await dialog.locator("[type=submit]").click();
  await dialog.locator(".dialog-error:not(:empty)").waitFor();
  expect(await dialog.locator("[type=submit]").isDisabled()).toBe(true);
  expect(await panel.locator("[role=status]").textContent()).toBe("");
});

it.each([
  ["release", false, 1, 0],
  ["release-all", true, 74, 71],
  ["release-all", false, 74, 0],
] as const)(
  "reports %s only after confirmation (immediate expiry %s)",
  async (change, expiresNow, count, expired) => {
    const { page, changes, errors } = await fixture({
      project: change === "release-all",
      expiresNow,
    });
    const panel = page.locator(".output-retention"),
      status = panel.locator("[role=status]"),
      dialog = page.locator("dialog.retention-review[open]");
    await panel.locator("summary").click();
    await panel.locator("select").selectOption(change);
    await panel.locator("[data-mutation]").click();
    const preview = await dialog.innerText();
    expect(preview).toContain(`Holds to release: ${count} (2 KiB)`);
    if (expired)
      expect(preview).toContain(
        text.expireNow.replace("{count}", String(expired)),
      );
    else {
      expect(preview).not.toContain(text.expireNow.replace("{count}", "0"));
      expect(await dialog.locator(".notice").count()).toBe(0);
    }
    expect(preview).toContain(text.remainingDeadlines);
    expect(preview).toContain(text.finalProtected);
    expect(preview).not.toContain(text.releaseDeadlines);
    expect(await status.textContent()).toBe("");
    const input =
      change === "release"
        ? { change, target: { jobId: current, revisionId } }
        : { change };
    expect(changes).toEqual([input]);
    await dialog.locator("[type=submit]").click();
    await dialog.waitFor({ state: "hidden" });
    await panel
      .locator(`option[value="${change}"]`)
      .waitFor({ state: "detached" });
    expect(await status.textContent()).toBe(
      expired
        ? `Holds released: ${count} (2 KiB). Results expired immediately: ${expired}.`
        : `Holds released: ${count} (2 KiB).`,
    );
    expect(changes).toEqual([input, { ...input, planHash: hash }]);
    expect(errors).toEqual([]);
  },
);

it.each(["hours", "inherit"] as const)(
  "reviews %s for future results with zero immediate expirations",
  async (change) => {
    const { page, changes, errors } = await fixture({ project: true });
    const panel = page.locator(".output-retention"),
      dialog = page.locator("dialog[open]");
    await panel.locator("summary").click();
    await panel.locator("select").selectOption(change);
    expect(await panel.innerText()).not.toContain(text.newOutputsOnly);
    const hours = panel.locator("[type=number]"),
      preview = panel.locator("[data-mutation]");
    if (change === "hours") {
      for (const invalid of ["0", "2.5", "73", ""]) {
        await hours.fill(invalid);
        expect(await preview.isDisabled()).toBe(true);
      }
      await hours.fill("24");
    } else expect(await hours.isHidden()).toBe(true);
    await preview.click();
    const input = change === "hours" ? { change, hours: 24 } : { change };
    const review = await dialog.innerText();
    expect(review).toContain(text.currentSettings);
    expect(review).toContain("48 hours");
    expect(review).toContain(text.proposedChange);
    expect(review).not.toContain(text.newOutputsOnly);
    expect(review).toContain(text.futureOutputs);
    expect(review).toContain(change === "hours" ? "24 hours" : "72 hours");
    expect(review).not.toContain(text.expireNow.replace("{count}", "0"));
    expect(await dialog.locator(".notice").count()).toBe(0);
    expect(changes).toEqual([input]);
    await dialog.locator("[type=submit]").click();
    await panel.getByText(text.retentionSaved).waitFor();
    expect(changes).toEqual([input, { ...input, planHash: hash }]);
    expect(errors).toEqual([]);
  },
);

it("requires an explicit preview before offering to delete results", async () => {
  const { page, changes, errors } = await fixture({
    project: true,
    omitCleanupApplied: true,
  });
  const panel = page.locator(".output-retention");
  await panel.locator("summary").click();
  await panel.locator("select").selectOption("cleanup");
  await panel.locator("[data-mutation]").click();
  await page
    .locator("#app-error")
    .filter({ hasText: text.retentionChanged })
    .waitFor();
  expect(await page.locator("dialog[open]").count()).toBe(0);
  expect(changes).toEqual([{ change: "cleanup" }]);
  expect(errors).toEqual([]);
});

async function openCleanup(options: Parameters<typeof fixture>[0] = {}) {
  const { page, changes, errors } = await fixture({
    ...options,
    project: true,
  });
  const panel = page.locator(".output-retention"),
    dialog = page.locator("dialog[open]");
  await panel.locator("summary").click();
  await panel.locator("select").selectOption("cleanup");
  await panel.locator("[data-mutation]").click();
  await dialog.waitFor();
  return {
    page,
    changes,
    errors,
    panel,
    dialog,
    submit: dialog.locator("[type=submit]"),
    status: panel.locator('[role="status"]'),
  };
}

it("confirms only the reviewed unprotected Project results", async () => {
  const { panel, dialog, changes, errors, status, submit } =
    await openCleanup();
  expect(changes).toEqual([{ change: "cleanup" }]);
  await dialog
    .getByText(/You can apply the reviewed changes until .*09:15\s*AM/)
    .waitFor();
  expect(await dialog.locator(".tz").allInnerTexts()).toEqual(["Times in UTC"]);
  const entries = dialog.locator(".retention-review li");
  expect(await entries.count()).toBe(2);
  const removed = await entries.first().innerText();
  expect(removed).toContain(text.cleanupBefore);
  expect(removed).toContain(text.cleanupRemove);
  expect(removed).not.toContain(text.cleanupUnchanged);
  const kept = await entries.last().innerText();
  expect(kept).toContain(text.cleanupUnchanged);
  expect(kept).toContain(text.cleanupBackup);
  expect(kept).toContain("Download in progress");
  expect(kept).not.toContain(text.cleanupRemove);
  expect(await dialog.innerText()).not.toContain("Available until");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  expect(
    await entries
      .locator("a")
      .evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
  ).toEqual([`/app/jobs/${current}/`, `/app/jobs/${other}/`]);
  expect(await dialog.innerText()).not.toMatch(/job_[a-f0-9]{32}/);
  for (const label of [
    text.conversionResult + " #1",
    text.conversionResult + " #2",
    text.finalVersion,
    "2 KiB",
    text.cleanupEffect,
    "Project rule",
  ])
    expect(await dialog.innerText()).toContain(label);
  expect(await dialog.locator(".foot button").allTextContents()).toEqual([
    text.projectCancel,
    "Delete from this page (1)",
  ]);
  await submit.click();
  await dialog.waitFor({ state: "hidden" });
  expect(await status.textContent()).toBe(
    "Deleted from this page: 1. This was the last page.",
  );
  expect(await panel.locator("[data-continue]").count()).toBe(0);
  expect(changes).toEqual([
    { change: "cleanup" },
    { change: "cleanup", planHash: hash },
  ]);
  expect(errors).toEqual([]);
});

it("skips a page, applies only the next page and resumes through a protected page", async () => {
  const secondHash = "b".repeat(64),
    lastHash = "d".repeat(64);
  const entry = (digit: string, reasons: string[] = []) => ({
    id: "job_" + digit.repeat(32),
    userId: "user",
    bytes: 1024,
    currentExpiresAt: createdAt,
    proposedExpiresAt: null,
    reasons,
  });
  const { page, changes, errors, panel, dialog, submit, status } =
    await openCleanup({
      locale: "ja",
      cleanup({ cursor }) {
        switch (cursor) {
          case "second":
            return {
              planHash: secondHash,
              changed: 2,
              nextCursor: "protected",
              entries: [entry("3"), entry("4", ["separate_hold"]), entry("5")],
            };
          case "protected":
            return {
              planHash: "c".repeat(64),
              changed: 0,
              nextCursor: "last",
              estimatedReleaseBytes: 0,
              entries: [entry("6", ["final"])],
            };
          case "last":
            return {
              planHash: lastHash,
              changed: 1,
              nextCursor: null,
              estimatedReleaseBytes: 1024,
              entries: [entry("7")],
            };
          default:
            return { nextCursor: "second" };
        }
      },
    });
  const skip = dialog.getByRole("button", {
      name: "削除せず次のページへ",
      exact: true,
    }),
    resume = panel.getByRole("button", {
      name: "残りの削除候補を確認",
      exact: true,
    });
  expect(await submit.textContent()).toBe("このページの1件を削除");
  expect(await skip.getAttribute("type")).toBe("button");
  await skip.click();
  await dialog.locator(`a[href="/app/jobs/${entry("3").id}/"]`).waitFor();
  expect(await submit.textContent()).toBe("このページの2件を削除");
  expect(await dialog.locator(".foot button:focus").textContent()).toBe(
    appCatalog("ja").projectCancel,
  );
  expect(changes).toEqual([
    { change: "cleanup" },
    { change: "cleanup", cursor: "second" },
  ]);
  expect(await status.textContent()).toBe("");
  await submit.click();
  await resume.waitFor();
  expect(await status.textContent()).toBe(
    "このページの2件を削除しました。まだ確認する結果があります。",
  );
  await resume.click();
  expect(await submit.isHidden()).toBe(true);
  expect(await dialog.innerText()).not.toContain("このページの0件を削除");
  expect(await dialog.locator(".notice").count()).toBe(0);
  expect(await submit.isDisabled()).toBe(true);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await expect
    .poll(() => resume.evaluate((el) => el === document.activeElement))
    .toBe(true);
  await resume.click();
  await skip.click();
  await dialog.locator(`a[href="/app/jobs/${entry("7").id}/"]`).waitFor();
  expect(await skip.count()).toBe(0);
  expect(await submit.textContent()).toBe("このページの1件を削除");
  await submit.click();
  await dialog.waitFor({ state: "hidden" });
  expect(await status.textContent()).toBe(
    "このページの1件を削除しました。これが最後のページです。",
  );
  expect(await panel.locator("[data-continue]").count()).toBe(0);
  expect(changes).toEqual([
    { change: "cleanup" },
    { change: "cleanup", cursor: "second" },
    { change: "cleanup", cursor: "second", planHash: secondHash },
    { change: "cleanup", cursor: "protected" },
    { change: "cleanup", cursor: "protected" },
    { change: "cleanup", cursor: "last" },
    { change: "cleanup", cursor: "last", planHash: lastHash },
  ]);
  expect(errors).toEqual([]);
});

it("reports the applied count and resumes at the receipt cursor even when the preview differs", async () => {
  const { panel, dialog, changes, errors, status } = await openCleanup({
    cleanup: ({ planHash }) =>
      planHash
        ? { changed: 0, nextCursor: "receipt", freedBytes: 0 }
        : { nextCursor: "preview" },
  });
  expect(await dialog.locator(".foot button").allTextContents()).toEqual([
    text.projectCancel,
    "Next page without deleting",
    "Delete from this page (1)",
  ]);
  await dialog
    .getByRole("button", { name: "Delete from this page (1)", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  expect(await status.textContent()).toBe(
    "Deleted from this page: 0. There are more results to review.",
  );
  await panel
    .getByRole("button", { name: "Review remaining candidates", exact: true })
    .click();
  await dialog.waitFor();
  expect(changes).toEqual([
    { change: "cleanup" },
    { change: "cleanup", planHash: hash },
    { change: "cleanup", cursor: "receipt" },
  ]);
  expect(errors).toEqual([]);
});

it.each([
  { applied: false },
  { planHash: "a".repeat(64) },
  { changed: -1 },
  { nextCursor: "" },
  { nextCursor: "bad cursor" },
])(
  "does not report cleanup success or advance for an invalid receipt %j",
  async (invalid) => {
    const { panel, dialog, changes, errors, submit, status } =
      await openCleanup({
        cleanup: ({ planHash }) =>
          planHash ? { nextCursor: "wrong", ...invalid } : {},
      });
    await submit.click();
    await dialog
      .locator(".dialog-error")
      .filter({ hasText: text.retentionPreviewChanged })
      .waitFor();
    expect(await submit.isDisabled()).toBe(true);
    expect(await status.textContent()).toBe("");
    expect(await panel.locator("[data-continue]").count()).toBe(0);
    expect(changes).toEqual([
      { change: "cleanup" },
      { change: "cleanup", planHash: hash },
    ]);
    expect(errors).toEqual([]);
  },
);

it("cannot skip or apply a cleanup page after a refresh invalidates the plan", async () => {
  const { page, dialog, submit, changes, errors } = await openCleanup({
    cleanup: () => ({ nextCursor: "second" }),
  });
  await page.route(
    "**/output-retention",
    (route) =>
      route.fulfill({
        json: {
          projectId,
          mode: "timed",
          immediate: false,
          keptJobs: [],
          nextCursor: null,
          plan: null,
        },
      }),
    { times: 1 },
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await dialog
    .locator(".dialog-error")
    .filter({ hasText: text.retentionPreviewChanged })
    .waitFor();
  expect(await submit.isDisabled()).toBe(true);
  await dialog
    .getByRole("button", { name: text.cleanupSkipPage, exact: true })
    .click();
  expect(await dialog.isVisible()).toBe(true);
  expect(changes).toEqual([{ change: "cleanup" }]);
  expect(errors).toEqual([]);
});

it.each(["ja", "en"] as const)(
  "compares both deadlines and durations for the selected result in %s",
  async (locale) => {
    const { page, changes, errors } = await fixture({
      timed: true,
      locale,
      expiresNow: false,
    });
    const labels = appCatalog(locale);
    const panel = page.locator(".output-retention");
    await panel.locator("summary").click();
    const select = panel.locator("select");
    await select.selectOption("hours");
    expect(await select.locator("option:checked").textContent()).toBe(
      labels.changeDuration,
    );
    expect(await panel.locator("[data-duration] dd").innerText()).toBe(
      "main.tex",
    );
    expect(
      await panel
        .locator("[data-policy] dl")
        .first()
        .locator("dd")
        .allTextContents(),
    ).toEqual([
      labels.individualOutputs,
      locale === "ja" ? "48時間" : "48 hours",
    ]);
    const review = panel.getByRole("button", {
      name: locale === "ja" ? "変更内容を確認" : "Review changes",
      exact: true,
    });
    await panel.locator("[type=number]").fill("24");
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      expect(await panel.locator("[data-selected]").isHidden()).toBe(true);
      expect(
        await panel.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    }
    await review.click();
    const dialog = page.locator("dialog[open]");
    await dialog.waitFor();
    expect(await dialog.locator("dt").allTextContents()).toEqual([
      labels.retentionTarget,
      labels.storageSize,
      labels.cleanupBefore,
      labels.newDeadline,
    ]);
    expect(await dialog.locator("dd .nowrap").allTextContents()).toEqual(
      locale === "ja" ? ["36時間", "24時間"] : ["36 hours", "24 hours"],
    );
    expect(await dialog.innerText()).not.toContain(
      labels.expireNow.replace("{count}", "0"),
    );
    expect(await dialog.locator("time").count()).toBe(2);
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      for (const date of await dialog.locator("time").all())
        await checkSingleLine(date);
      expect(
        await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    }
    expect(changes).toEqual([
      { change: "hours", hours: 24, target: { jobId: current, revisionId } },
    ]);
    expect(errors).toEqual([]);
  },
);

it.each(["hours", "inherit"] as const)(
  "names a Job deadline change for %s without immediate expiry",
  async (change) => {
    const { page, changes } = await fixture({ timed: true, expiresNow: false });
    const panel = page.locator(".output-retention"),
      dialog = page.locator("dialog[open]");
    await panel.locator("summary").click();
    await panel.locator("select").selectOption(change);
    await panel.locator("[data-mutation]").click();
    expect(await dialog.locator("[type=submit]").innerText()).toBe(
      "Change deadline",
    );
    expect(await dialog.innerText()).not.toContain(
      text.expireNow.replace("{count}", "0"),
    );
    expect(await dialog.locator(".notice").count()).toBe(0);
    expect(await dialog.locator("dl time").allTextContents()).toEqual([
      expect.stringMatching(/12\/25\/2026, 09:00\sAM/),
      expect.stringMatching(/01\/01\/2099, 12:00\sAM/),
    ]);
    expect(await dialog.locator("dd .nowrap").allTextContents()).toEqual([
      "36 hours",
      "48 hours",
    ]);
    expect(changes).toEqual([
      {
        change,
        ...(change === "hours" && { hours: 48 }),
        target: { jobId: current, revisionId },
      },
    ]);
  },
);

it("reviews the exact timed result and its immediate expiry", async () => {
  const { page, changes, errors } = await fixture({ timed: true });
  const panel = page.locator(".output-retention"),
    dialog = page.locator("dialog[open]");
  await panel.locator("summary").click();
  await panel.locator("select").selectOption("hours");
  const hours = panel.locator("[type=number]");
  expect(await hours.getAttribute("max")).toBe("48");
  await hours.fill("1");
  await panel.locator("[data-mutation]").click();
  expect(await dialog.innerText()).toContain(
    text.expireNow.replace("{count}", "1"),
  );
  expect(await dialog.innerText()).not.toContain(current);
  expect(await dialog.locator("[type=submit]").innerText()).toBe(
    "Expire result now",
  );
  expect(await dialog.locator("dl.kv").count()).toBe(1);
  expect(await dialog.locator("dl.kv dt").allTextContents()).toEqual([
    text.retentionTarget,
    text.storageSize,
    text.cleanupBefore,
    text.newDeadline,
  ]);
  expect(await dialog.locator("dl.kv dd").allTextContents()).toEqual([
    "main.tex",
    "2 KiB",
    expect.stringMatching(/^12\/25\/2026, 09:00\sAM 36 hours$/),
    expect.stringMatching(/^12\/23\/2026, 09:00\sAM 1 hour$/),
  ]);
  expect(await dialog.locator(".notice[data-icon=warning]").innerText()).toBe(
    text.expireNow.replace("{count}", "1"),
  );
  await dialog.locator("[type=submit]").click();
  await panel.getByText(text.retentionSaved).waitFor();
  const input = {
    change: "hours",
    hours: 1,
    target: { jobId: current, revisionId },
  };
  expect(changes).toEqual([input, { ...input, planHash: hash }]);
  expect(errors).toEqual([]);
});

it("offers no retention controls when the project is unavailable", async () => {
  const { page, changes } = await fixture({ denied: true });
  const panel = page.locator(".output-retention");
  await panel.locator("summary").click();
  await panel.waitFor({ state: "hidden" });
  expect(await panel.locator("select").count()).toBe(0);
  expect(changes).toEqual([]);
});

it.each([false, true])(
  "resumes an open retention form after sign-in without applying it (project page %s)",
  async (project) => {
    const { page, changes, errors } = await fixture({ project });
    const panel = page.locator(".output-retention");
    await panel.locator("summary").click();
    const choice = panel.locator("select");
    await choice.selectOption("latest");
    const preview = panel.locator("[data-mutation]");
    await page.route(
      "**/output-retention",
      (route) => route.fulfill({ status: 401, json: {} }),
      { times: 1 },
    );
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    const login = page.locator("main a[href*='reason=expired']");
    await login.waitFor();
    expect(await login.getAttribute("target")).toBe("_blank");
    expect(await preview.isDisabled()).toBe(true);
    const resumed = page.waitForResponse("**/output-retention");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await (await resumed).finished();
    expect(await choice.inputValue()).toBe("latest");
    expect(await preview.isEnabled()).toBe(true);
    expect(changes).toEqual([]);
    expect(errors).toEqual([]);
  },
);
