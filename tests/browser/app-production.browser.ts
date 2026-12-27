import { shot } from "../helpers/browser-engine.js";
import type {
  ProjectRetention,
  ProjectRetentionUpdate,
} from "@latex-renderer/contracts";
import { sha256Hex } from "@latex-renderer/shared";
import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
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
    oneOff?: boolean;
    unavailable?: boolean;
    passed?: boolean;
    failedVersion?: number;
    timed?: boolean;
    inherited?: boolean;
    pinningAllowed?: boolean;
    project?: boolean;
    wrongProject?: boolean;
    conflict?: boolean;
    capturePages?: boolean;
    denied?: boolean;
  } = {},
) {
  const page = await newTestPage(browser, {
    locale: options.locale ?? "en",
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
  const kept = {
    jobId: current,
    revisionId,
    sourceId: "source_" + "3".repeat(32),
    reason: "individual",
    final: false,
    bytes: 2048,
    originalExpiresAt: createdAt,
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
        if (!input.planHash)
          return send({
            ...state,
            plan: {
              change: input.change,
              immediate: !!input.immediate,
              planHash: hash,
              target:
                input.change === "release" || input.change === "pin"
                  ? kept
                  : null,
              expiresOnRelease: input.change === "release",
              ...((input.change === "hours" || input.change === "inherit") && {
                proposedHours: input.hours ?? (input.target ? 48 : 72),
                ...(input.target && {
                  job: {
                    ...input.target,
                    bytes: 2048,
                    currentHours: 36,
                    currentExpiresAt: "2026-12-25T09:00:00.000Z",
                    proposedExpiresAt: createdAt,
                    expiresNow: true,
                  },
                }),
              }),
              ...(input.change === "cleanup" && {
                cleanup: {
                  planHash: hash,
                  applied: false,
                  changed: 1,
                  nextCursor: options.capturePages && !input.cursor ? other : null,
                  expiresAt: "2026-12-21T09:15:00.000Z",
                  estimatedReleaseBytes: 2048,
                  entries: [
                    {
                      id: input.cursor ? "job_"+"5".repeat(32) : current,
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
                      id: input.cursor ? "job_"+"6".repeat(32) : other,
                      bytes: 1024,
                      currentExpiresAt: null,
                      reasons: ["final", "backup_protection", "download_lease"],
                    },
                  ],
                },
              }),
              ...(input.change === "release-all" && {
                releaseAll: { count: 74, bytes: 2048, expireNow: 71 },
              }),
            },
          });
        if (options.conflict)
          return send({ error: { code: "RETENTION_CHANGED" } }, 409);
        if (input.change === "release-all") state.keptJobs = [];
        if (input.change === "cleanup")
          return send({ ...state, cleanup: { applied: true, planHash: hash, nextCursor: options.capturePages && !input.cursor ? other : null } });
        if (input.change === "latest") {
          state.mode = "latest";
          state.immediate = !!input.immediate;
        }
      }
      return send(state);
    }
    const id = path.includes(other) ? other : current;
    const job = {
      id,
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
            ...(!options.timed && { keptReason: "individual" }),
          }),
    };
    if (path === "/app/api/v1/jobs") {
      if (url.searchParams.get("projectId") !== projectId) return send({}, 400);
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
      if (offset && !failed) {
        failed = true;
        return send({}, 503);
      }
      return send({
        jobId: id,
        production: {
          projectId: options.wrongProject && id === other ? "other" : projectId,
          rendererVersion: "1.12",
          qualityReport: {
            inspectorVersion: options.failedVersion ?? 8,
            structure: {
              status: options.passed ? "passed" : options.unavailable
                ? "not_checked"
                : options.failedVersion
                  ? "failed"
                  : "requires_review",
              reasons: options.passed ? [] : options.unavailable
                ? ["Permission denied"]
                : ["bad object <img src=x>"],
              truncated: !options.passed,
            },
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
            queueWaitMs: null,
            runtimePhaseSeconds: { compile: 3 },
            recorderResources: {
              items: [
                { path: offset ? "next.sty" : "<img src=x>", scope: "runtime" },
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
          comparedPages: 3,
          maxPageSidePixels: 512,
          changedPreviewPages: [2],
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
    await panel.locator("summary").click();
    await panel.getByText("Font A").waitFor();
    const detail = (label: string) =>
      panel
        .getByText(label, { exact: true })
        .evaluate((term) => term.nextElementSibling?.textContent);
    expect(await detail(source)).toBe("source_" + "3".repeat(32));
    expect(await detail(queued)).toMatch(/:\d{2}:17\b/);
    expect(await panel.locator("a[download]").innerText()).toBe(save);
  },
);

it("shows a tool access problem separately from PDF failures", async () => {
  const { page } = await fixture({ oneOff: true, unavailable: true });
  const panel = page.locator(".production");
  await panel.locator("summary").press("Enter");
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
  await shot(page, "pdf-check-not-possible");
  const content = await panel.innerText();
  expect(content).toContain("Permission denied");
  expect(content).not.toContain(text.pdfReviewNotice);
  expect(content).not.toContain(text.pdfStructureNotice);
  expect(content).not.toContain(text.pdfCheckFailed);
});

it.each([7, 8])(
  "puts reasons before the failure advice for inspector %i",
  async (failedVersion) => {
    const { page } = await fixture({ oneOff: true, failedVersion });
    const panel = page.locator(".production");
    await panel.locator("summary").click();
    await panel
      .locator("h3 + p > strong")
      .filter({ hasText: text.pdfCheckFailed })
      .waitFor();
    const content = await panel.innerText();
    expect(content).not.toContain(text.pdfReviewNotice);
    await shot(page, "pdf-check-failed-" + failedVersion);
    expect(content).toContain("bad object");
    expect(
      content.indexOf(
        failedVersion < 8 ? text.pdfCheckLegacy : text.pdfStructureNotice,
      ),
    ).toBeGreaterThan(content.indexOf("bad object"));
  },
);

it("loads paged production evidence on demand and retries the same offset", async () => {
  const { page, manifests, errors } = await fixture({ oneOff: true });
  const panel = page.locator(".production");
  expect(manifests).toEqual([]);
  expect(await page.locator(".output-retention,.pdf-comparison").count()).toBe(
    0,
  );
  await panel.locator("summary").press("Enter");
  await panel.getByText("Font A").waitFor();
  await shot(page, "pdf-check-needs-review");
  const content = await panel.innerText();
  for (const label of [
    text.fontSubset,
    text.pdfStructureCheck,
    text.pdfCheckReview,
    text.pdfReviewNotice,
    "bad object <img src=x>",
    "Title.ttf",
    "v2",
    "0 ms",
    "3 s",
    "<img src=x>",
    text.unknownValue,
    text.recordTruncated,
    text.documentSupplied,
    "LuaLaTeX",
  ])
    expect(content).toContain(label);
  expect(await panel.locator("img").count()).toBe(0);
  expect(await panel.locator("a[download]").getAttribute("href")).toBe(
    "/app/api/v1/jobs/" + current + "/manifest",
  );
  await panel.locator("button").click();
  await page.locator("#app-error .notice").waitFor();
  await panel.locator("button").click();
  await panel.getByText("Font B").waitFor();
  expect(manifests.slice(-2)).toEqual([
    "?offset=25&limit=25",
    "?offset=25&limit=25",
  ]);
  expect(await panel.innerText()).toContain("second.tex");
  expect(await panel.innerText()).toContain("next.sty");
  const input = panel.locator("li").filter({ hasText: "second.tex" }).first();
  expect(await input.locator("bdi").textContent()).toBe("second.tex");
  expect(await input.locator("code").count()).toBe(1);
  await page.setViewportSize({ width: 320, height: 800 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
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
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  },
);

it("compares only two different saved PDFs from this project and opens the changed page", async () => {
  const { page, comparisons, errors } = await fixture();
  const panel = page.locator(".pdf-comparison");
  await panel.locator("summary").click();
  await panel.locator("[data-more]").click();
  await panel.locator("[data-compare]").click();
  await panel.getByText(text.changedPages).waitFor();
  await shot(page, "pdf-comparison-fonts");
  expect(await panel.locator("option").count()).toBe(1);
  const selection = panel.locator("[data-selected]");
  const choice = await panel.locator("option").innerText();
  expect(choice.startsWith(other.slice(-8) + ", ")).toBe(true);
  expect(choice).toMatch(/\d+:\d\d(?!:)/);
  expect(choice).not.toMatch(/\d+:\d\d:\d\d|main\.tex|LuaLaTeX/);
  expect(await selection.innerText()).toBe("main.tex, LuaLaTeX");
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
    expect.stringContaining("3"),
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

it("rechecks project membership before sending the PDF pair", async () => {
  const { page, comparisons } = await fixture({ wrongProject: true });
  const panel = page.locator(".pdf-comparison");
  await panel.locator("summary").click();
  await panel.locator("[data-more]").click();
  await panel.locator("[data-compare]").click();
  await page.locator("#app-error").filter({ hasText: text.changed }).waitFor();
  expect(comparisons).toEqual([]);
});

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
    expect(await selection.isVisible()).toBe(true);
    expect(await selection.innerText()).toBe(label);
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
  const settings = await panel.locator("[data-policy] dl.kv").innerText();
  expect(settings).toContain("保存期間（時間）");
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
    text.releaseDeadlines,
    text.finalProtected,
  ])
    expect(await dialog.innerText()).toContain(label);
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
    text.releaseDeadlines,
  ])
    expect(await dialog.innerText()).toContain(label);
  expect(await dialog.innerText()).not.toContain(text.newOutputsOnly);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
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
    expect(review).toContain("48");
    expect(review).toContain(text.proposedChange);
    expect(review).not.toContain(text.newOutputsOnly);
    expect(review).toContain(text.futureOutputs);
    expect(review).toContain(change === "hours" ? "24" : "72");
    expect(review).toContain(text.expireNow.replace("{count}", "0"));
    expect(changes).toEqual([input]);
    await dialog.locator("[type=submit]").click();
    await panel.getByText(text.retentionSaved).waitFor();
    expect(changes).toEqual([input, { ...input, planHash: hash }]);
    expect(errors).toEqual([]);
  },
);

it("confirms only the reviewed unprotected Project results", async () => {
  const { page, changes, errors } = await fixture({ project: true });
  const panel = page.locator(".output-retention"),
    dialog = page.locator("dialog[open]");
  await panel.locator("summary").click();
  await panel.locator("select").selectOption("cleanup");
  await panel.locator("[data-mutation]").click();
  await dialog.waitFor();
  expect(changes).toEqual([{ change: "cleanup" }]);
  await dialog
    .getByText(/You can apply the reviewed changes until .*09:15:00/)
    .waitFor();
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
  for (const label of [
    current,
    other,
    text.finalVersion,
    "2 KiB",
    text.cleanupEffect,
    "Project rule",
  ])
    expect(await dialog.innerText()).toContain(label);
  await dialog.locator("[type=submit]").click();
  await panel.getByText(text.retentionSaved).waitFor();
  expect(changes[1]).toEqual({ change: "cleanup", planHash: hash });
  expect(errors).toEqual([]);
});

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
  expect(await dialog.innerText()).toContain(current);
  expect(await dialog.locator("dl.kv").count()).toBe(2);
  expect(await dialog.locator("dl.kv dt").allTextContents()).toEqual([
    text.conversionResult,
    text.retentionHours,
    text.project,
    text.retentionHours,
    "ID",
    text.storageSize,
    text.originalDeadline,
  ]);
  expect(await dialog.locator("dl.kv dd").allTextContents()).toEqual([
    expect.stringContaining("Available until "),
    "36",
    text.individualOutputs,
    "1",
    current,
    "2 KiB",
    expect.any(String),
  ]);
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

it.each(["ja", "de", "en"] as const)("captures PDF checks in %s", async (locale) => {
  for (const state of ["passed","failed","unavailable","review"] as const) {
    if (locale === "en" && state !== "passed") continue;
    const {page} = await fixture({oneOff:true, locale, passed:state==="passed", unavailable:state==="unavailable", failedVersion:state==="failed"?8:undefined});
    const panel = page.locator(".production");
    await panel.locator("summary").press("Enter");
    await panel.locator("h3 + p > strong").first().waitFor();
    await panel.getByText("Font A").waitFor();
    await shot(page,"pdf-check-"+state+"-"+locale);
  }
  if (locale === "en") return;
  const {page} = await fixture({locale});
  const panel = page.locator(".pdf-comparison");
  await panel.locator("summary").click();
  await panel.locator("[data-more]").click();
  await panel.locator("[data-compare]").click();
  await panel.getByText(appCatalog(locale).changedPages).waitFor();
  await shot(page,"pdf-comparison-fonts-"+locale);
},60000);

it.each(["ja","en","de"] as const)("captures v112 retention cleanup in %s",async(locale)=>{
const {page}=await fixture({locale,project:true});
 const panel=page.locator(".output-retention");
 await panel.locator("summary").click();
 await panel.locator("select").selectOption("cleanup");
await shot(page,"v112-retention-cleanup-"+locale);

 await panel.locator("[data-mutation]").click();
 await page.locator("dialog[open]").waitFor();
await shot(page,"v112-review-cleanup-"+locale);

},60000);

it.each(["ja","en","de"] as const)("captures v112 retention release-all in %s",async(locale)=>{
const {page}=await fixture({locale,project:true});
 const panel=page.locator(".output-retention");
 await panel.locator("summary").click();
 await panel.locator("select").selectOption("release-all");
await shot(page,"v112-retention-release-all-"+locale);

 await panel.locator("[data-mutation]").click();
 await page.locator("dialog[open]").waitFor();
await shot(page,"v112-review-release-all-"+locale);

},60000);

it.each(["ja","en","de"] as const)("captures v112 retention hours in %s",async(locale)=>{
const {page}=await fixture({locale,timed:true});
 const panel=page.locator(".output-retention");
 await panel.locator("summary").click();
 await panel.locator("select").selectOption("hours");await panel.locator("[type=number]").fill("1");
await shot(page,"v112-retention-hours-"+locale);

 await panel.locator("[data-mutation]").click();
 await page.locator("dialog[open]").waitFor();
await shot(page,"v112-review-hours-"+locale);

},60000);

it.each(["ja","en","de"] as const)("captures v112 retention latest in %s",async(locale)=>{
const {page}=await fixture({locale,project:true});
 const panel=page.locator(".output-retention");
 await panel.locator("summary").click();
 await panel.locator("select").selectOption("latest");await panel.locator("[type=checkbox]").check();
await shot(page,"v112-retention-latest-"+locale);

 await panel.locator("[data-mutation]").click();
 await page.locator("dialog[open]").waitFor();
await shot(page,"v112-review-latest-"+locale);

},60000);

it.each(["ja","en","de"] as const)("captures supplemental limited retention in %s",async(locale)=>{
const {page}=await fixture({locale,project:true,pinningAllowed:false,conflict:true});
const panel=page.locator(".output-retention");
await panel.locator("summary").click();
await shot(page,"v112-pinning-disabled-"+locale);

await panel.locator("select").selectOption("release-all");
await panel.locator("[data-mutation]").click();
await page.locator("dialog[open] [type=submit]").click();
await page.locator("dialog[open] .dialog-error").filter({hasText:appCatalog(locale).retentionPreviewChanged}).waitFor();
await shot(page,"v112-retention-conflict-"+locale);

},60000);

it.each(["ja","en","de"] as const)("captures followup pin in %s",async(locale)=>{
const {page}=await fixture({locale,timed:true});

    const panel=page.locator(".output-retention");
    await panel.locator("summary").click();
    await panel.locator("select").selectOption('pin');
    await shot(page,"v112-retention-pin-"+locale);

    await panel.locator('[data-mutation="retention"]').first().click();
    await page.locator("dialog[open]").waitFor();
    await shot(page,"v112-review-pin-"+locale);

},60000);

it.each(["ja","en","de"] as const)("captures followup release in %s",async(locale)=>{
const {page}=await fixture({locale,timed:false});

    const panel=page.locator(".output-retention");
    await panel.locator("summary").click();
    await panel.locator("select").selectOption('release');
    await shot(page,"v112-retention-release-"+locale);

    await panel.locator('[data-mutation="retention"]').first().click();
    await page.locator("dialog[open]").waitFor();
    await shot(page,"v112-review-release-"+locale);

},60000);

it.each(["ja","en","de"] as const)("captures followup inherit in %s",async(locale)=>{
const {page}=await fixture({locale,project:true});

    const panel=page.locator(".output-retention");
    await panel.locator("summary").click();
    await panel.locator("select").selectOption('inherit');
    await shot(page,"v112-retention-inherit-"+locale);

    await panel.locator('[data-mutation="retention"]').first().click();
    await page.locator("dialog[open]").waitFor();
    await shot(page,"v112-review-inherit-"+locale);

},60000);

it.each(["ja","en","de"] as const)("captures followup cleanup pages in %s",async(locale)=>{
  const {page}=await fixture({locale,project:true,capturePages:true});
  const panel=page.locator(".output-retention"), dialog=page.locator("dialog[open]");
  await panel.locator("summary").click();
  await panel.locator("select").selectOption("cleanup");
  await panel.locator("[data-mutation]").first().click();
  await dialog.waitFor();
  await shot(page,"v112-cleanup-first-"+locale);
  await dialog.locator("[type=submit]").click();
  await panel.locator("[data-continue]").waitFor();
  await shot(page,"v112-cleanup-continue-"+locale);
  await panel.locator("[data-continue]").click();
  await dialog.getByText("job_"+"5".repeat(32)).waitFor();
  await shot(page,"v112-cleanup-second-"+locale);
  await dialog.locator("[type=submit]").click();
  await panel.getByText(appCatalog(locale).retentionSaved).waitFor();
  await shot(page,"v112-cleanup-complete-"+locale);
},60000);
it.each(["ja","en","de"] as const)("captures followup released results in %s",async(locale)=>{
  const {page}=await fixture({locale,project:true});
  const panel=page.locator(".output-retention");
  await panel.locator("summary").click();
  await panel.locator("select").selectOption("release-all");
  await panel.locator("[data-mutation]").first().click();
  await page.locator("dialog[open] [type=submit]").click();
  await panel.getByText(appCatalog(locale).retentionSaved).waitFor();
  await shot(page,"v112-release-all-complete-"+locale);
},60000);
