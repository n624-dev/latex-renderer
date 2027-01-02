import { appLabels } from "../../apps/admin-web/src/app-messages.js";
import { checkInlineNotice } from "../helpers/browser-layout.js";
import { localizedAppScript } from "../../apps/admin-web/src/assets/localized-app-script.js";
import { readBrowserAsset } from "../../apps/admin-web/src/browser-assets.js";
import type { Browser, Page } from "playwright";
import {
  browserSettings,
  holdResponse,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";
import { routeWebFonts } from "../helpers/browser-web-fonts.js";
import { holdLongTimers } from "../helpers/held-timers.js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  appHistoryPage,
  appProjectPage,
  appProjectsPage,
} from "../../apps/admin-web/src/templates-app.js";
import { styles } from "../../apps/admin-web/src/assets/styles.js";

const origin = "http://127.0.0.1:43128";
const projectId = `project_${"a".repeat(32)}`;
type Kind = "jobs" | "projects" | "revisions" | "revisionJobs";
let browser: Browser | undefined;
const pages: Page[] = [];

beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.close()));
});
afterAll(async () => {
  await browser?.close();
});

function pageFor(kind: Kind): string {
  return kind === "jobs"
    ? "/app/history/"
    : kind === "projects"
      ? "/app/projects/"
      : `/app/projects/${projectId}/`;
}

function nextButtonFor(kind: Kind): string {
  return kind === "jobs"
    ? "#app-jobs-next"
    : kind === "projects"
      ? "#project-pages-next"
      : kind === "revisionJobs"
        ? "#revision-history-next"
        : "#app-revisions-next";
}

function pageData(kind: Kind, second: boolean): unknown {
  if (kind === "revisionJobs") {
    const job = (number: string) => ({
      id: `job_${number.repeat(32)}`,
      status: "succeeded",
      createdAt: "2026-10-19T00:00:00.000Z",
      outputs: ["pdf"],
    });
    return second
      ? { items: [job("2")], hasMore: false, nextCursor: null }
      : {
          displayName: "Project",
          revisions: [
            {
              id: "revision_1",
              revisionNumber: 1,
              displayName: "First revision",
              originalFilename: "main.tex",
              entrypoint: "main.tex",
              createdAt: "2026-10-19T00:00:00.000Z",
              jobs: [job("1")],
              jobCount: 2,
              jobsHasMore: true,
              jobsNextCursor: "next",
            },
          ],
          revisionsHasMore: false,
          revisionsNextCursor: null,
        };
  }
  if (kind === "jobs")
    return {
      items: [
        {
          id: `job_${(second ? "2" : "1").repeat(32)}`,
          documentName: second ? "Second job" : "First job",
          status: "succeeded",
          createdAt: "2026-09-28T00:00:00.000Z",
        },
      ],
      hasMore: !second,
      nextCursor: second ? null : "next",
    };
  if (kind === "projects")
    return {
      items: [
        {
          id: `project_${(second ? "2" : "1").repeat(32)}`,
          displayName: second ? "Second project" : "First project",
          revisionCount: 1,
          updatedAt: "2026-09-28T00:00:00.000Z",
        },
      ],
      hasMore: !second,
      nextCursor: second ? null : "next",
    };
  return {
    displayName: "Project",
    revisions: [
      {
        id: `revision_${second ? "2" : "1"}`,
        revisionNumber: second ? 2 : 1,
        displayName: second ? "Second revision" : "First revision",
        originalFilename: "main.tex",
        entrypoint: "main.tex",
        createdAt: "2026-09-28T00:00:00.000Z",
        jobs: [],
        jobCount: 0,
        jobsHasMore: false,
      },
    ],
    revisionsHasMore: !second,
    revisionsNextCursor: second ? null : "next",
  };
}

async function fixture(kind: Kind, locale: "ja" | "en" = "ja") {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser);
  pages.push(page);
  const errors: string[] = [];
  const cursors: Array<string | null> = [];
  const first = holdResponse(),
    second = holdResponse();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      errors.push(`unexpected origin: ${url.origin}`);
      await route.abort();
      return;
    }
    if (url.pathname === pageFor(kind)) {
      await route.fulfill({
        contentType: "text/html",
        body:
          kind === "jobs"
            ? appHistoryPage(locale)
            : kind === "projects"
              ? appProjectsPage()
              : appProjectPage(),
      });
      return;
    }
    if (url.pathname === "/app/assets/app.js") {
      await route.fulfill({
        contentType: "text/javascript",
        body: localizedAppScript(
          locale,
          kind === "jobs" ? "history" : "projects",
        ),
      });
      return;
    }
    if (url.pathname === "/app/assets/styles.css") {
      await route.fulfill({ contentType: "text/css", body: styles });
      return;
    }
    if (url.pathname === "/app/assets/site.js") {
      await route.fulfill({
        contentType: "text/javascript",
        body: readBrowserAsset("site"),
      });
      return;
    }
    if (url.pathname === "/auth/session") {
      await route.fulfill({ json: { csrfToken: "test-csrf" } });
      return;
    }
    if (url.pathname === "/app/api/v1/me") {
      await route.fulfill({ json: { isAdmin: false } });
      return;
    }
    if (url.pathname === `/app/api/v1/projects/${projectId}/final-version`) {
      await route.fulfill({
        json: { projectId, selectionRevision: null, finalVersion: null },
      });
      return;
    }
    if (
      kind === "revisionJobs" &&
      url.pathname === `/app/api/v1/projects/${projectId}`
    ) {
      if (!cursors.length) cursors.push(null);
      await route.fulfill({ json: pageData(kind, false) });
      return;
    }
    const expectedApi =
      kind === "jobs"
        ? "/app/api/v1/jobs"
        : kind === "projects"
          ? "/app/api/v1/projects"
          : kind === "revisionJobs"
            ? `/app/api/v1/projects/${projectId}/revisions/revision_1/jobs`
            : `/app/api/v1/projects/${projectId}`;
    if (url.pathname === expectedApi) {
      const cursor = url.searchParams.get("cursor");
      if (cursor || !cursors.length) cursors.push(cursor);
      if (cursor === "next" && cursors.length === 2) {
        await first.wait;
        await route.fulfill({
          status: 503,
          json: { error: { message: "Temporary failure" } },
        });
      } else {
        if (cursor === "next") await second.wait;
        await route.fulfill({ json: pageData(kind, cursor === "next") });
      }
      return;
    }
    errors.push(`unexpected path: ${url.pathname}`);
    await route.abort();
  });
  await routeWebFonts(page, origin);
  await page.goto(`${origin}${pageFor(kind)}`);
  if (kind === "revisionJobs") {
    await page.locator("#revisions summary").click();
    await page.locator("[data-history]").click();
  }
  return {
    page,
    errors,
    cursors,
    releaseFirst: first.release,
    releaseSecond: second.release,
  };
}

describe("App pagination retry in a real browser", () => {
  it.each(["jobs", "projects", "revisions", "revisionJobs"] as const)(
    "keeps %s history and pagination usable on phone and tablet",
    async (kind) => {
      const { page, errors, releaseSecond } = await fixture(kind);
      try {
        const next = page.locator(nextButtonFor(kind));
        await next.waitFor();
        for (const width of [320, 768, 1024, 1440]) {
          await page.setViewportSize({ width, height: 800 });
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          const box = await next.boundingBox();
          if (box === null)
            throw new Error("Pagination button has no visible bounds");
          expect(box.height).toBeGreaterThanOrEqual(
            width <= 720 || browserSettings().hasTouch ? 44 : 36,
          );
          expect(box.x + box.width).toBeLessThanOrEqual(width);
        }
        expect(errors).toEqual([]);
      } finally {
        releaseSecond();
      }
    },
  );

  it.each(["jobs", "projects", "revisions", "revisionJobs"] as const)(
    "retries the same cursor after a transient %s failure without double submission",
    async (kind) => {
      const { page, errors, cursors, releaseFirst, releaseSecond } =
        await fixture(kind);
      const selector = nextButtonFor(kind);
      try {
        const button = page.locator(selector);
        await button.waitFor();
        await button.click();
        await expect.poll(() => cursors).toEqual([null, "next"]);
        expect(await button.isEnabled()).toBe(false);
        releaseFirst();
        await expect.poll(() => button.isEnabled()).toBe(true);
        expect(
          await page
            .locator(
              kind === "revisionJobs"
                ? "dialog[open] .dialog-error"
                : "#app-error",
            )
            .textContent(),
        ).toContain("Temporary failure");
        expect(cursors).toEqual([null, "next"]);
        await button.click();
        await expect.poll(() => cursors.length).toBe(3);
        expect(await button.isEnabled()).toBe(false);
        await page.evaluate((target) => {
          const element = document.querySelector<HTMLButtonElement>(target);
          element?.onclick?.(new PointerEvent("click"));
        }, selector);
        expect(cursors).toEqual([null, "next", "next"]);
        const stale = await button.elementHandle();
        releaseSecond();
        await button.waitFor({ state: "detached" });
        expect(cursors).toEqual([null, "next", "next"]);
        if (kind === "revisions") {
          await stale.evaluate((el) => (el as HTMLButtonElement).click());
          expect(cursors).toEqual([null, "next", "next"]);
        }
        const content = await page.locator("main").textContent();
        expect(content).toContain("First");
        if (kind === "revisionJobs") {
          expect(
            await page.locator('dialog a[href^="/app/jobs/"]').count(),
          ).toBe(2);
          expect(content).not.toContain("詳細APIのcursor");
        } else expect(content).toContain("Second");
        expect(errors).toEqual([]);
      } finally {
        releaseFirst();
        releaseSecond();
      }
    },
  );
});

it("refreshes the latest conversion of a revision loaded on the second page", async () => {
  const { page, errors, releaseSecond } = await fixture("revisions");
  releaseSecond();
  const older = pageData("revisions", true) as { revisions: object[] };
  const font = "font_" + "c".repeat(32);
  let reads = 0;
  await page.route("**/revisions/revision_2/jobs?*", (route) => {
    reads++;
    return route.fulfill({
      json: {
        projectId,
        revisionId: "revision_2",
        fontEvidence: {
          pinned: {
            status: "recorded",
            items: [{ id: font, name: "Second.ttf", version: "v1" }],
          },
        },
      },
    });
  });
  const job = {
    id: "job_" + "a".repeat(32),
    status: "succeeded",
    createdAt: "2026-09-29T00:00:00Z",
  };
  let converted = false;
  await page.route(
    "**/app/api/v1/projects/" + projectId + "?*cursor=next",
    (route) => {
      const background =
        route.request().headers()["x-background-refresh"] === "1";
      return route.fulfill({
        json:
          converted && background
            ? {
                ...older,
                revisions: older.revisions.map((revision) => ({
                  ...revision,
                  fontIds: [font],
                  jobs: [job],
                  jobCount: 1,
                })),
              }
            : older,
      });
    },
  );
  await page.locator("#app-revisions-next").click();
  const row = page.locator('#revisions [data-id="revision_2"]');
  await row.waitFor();
  const result = row.locator(".main a");
  expect(await result.count()).toBe(0);
  converted = true;
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await result.waitFor();
  expect(await result.getAttribute("href")).toBe("/app/jobs/" + job.id + "/");
  expect(await page.locator("#revisions tr").count()).toBe(2);
  expect(reads).toBe(0);
  await row.locator("summary").click();
  await row.getByText("Second.ttf").waitFor();
  expect(reads).toBe(1);
  expect(await row.innerText()).not.toContain(font);
  expect(errors).toEqual([]);
});

it("defers new conversions while focused and shows expired results without a PDF", async () => {
  const { page, errors, releaseSecond } = await fixture("jobs");
  try {
    const link = page.getByRole("link", { name: "First job" });
    await link.focus();
    const previous = pageData("jobs", false) as { items: object[] };
    await page.route("**/app/api/v1/jobs?*", async (route) => {
      expect(route.request().headers()["x-background-refresh"]).toBe("1");
      await route.fulfill({
        json: {
          items: [
            {
              id: "job_" + "3".repeat(32),
              documentName: "Expired",
              createdAt: "2026-09-29T00:00:00Z",
              status: "expired",
              canRetry: true,
              projectId,
              revisionId: "revision_1",
            },
            ...previous.items,
          ],
          historyRetentionDays: 17,
          hasMore: false,
          nextCursor: null,
        },
      });
    });
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    const reveal = page.locator(".livebar button");
    await reveal.waitFor();
    expect(await link.evaluate((node) => node === document.activeElement)).toBe(
      true,
    );
    expect(await page.locator("tbody tr").count()).toBe(1);
    await reveal.click();
    const expired = page.locator("tbody tr").first();
    expect(await expired.textContent()).toContain("再変換できます");
    expect(await expired.locator("a[download]").count()).toBe(0);
    expect(await page.locator(".pager").textContent()).toContain("17");
    const id = "job_" + "3".repeat(32),
      font = "font_" + "2".repeat(32);
    let reads = 0;
    await page.route("**/app/api/v1/jobs/" + id, (route) =>
      ++reads === 1
        ? route.fulfill({
            json: {
              id,
              fontIds: [font],
              fontEvidence: {
                pinned: {
                  status: "recorded",
                  items: [{ id: font, name: "Old.ttf", version: "v1" }],
                },
              },
            },
          })
        : route.fulfill({ status: 404 }),
    );
    const menu = expired.locator(".menu");
    const trigger = menu.locator("summary");
    await trigger.click();
    await menu.getByText("Old.ttf").waitFor();
    expect(await menu.innerText()).toContain("v1");
    expect(await menu.innerText()).not.toContain(font);
    await trigger.click();
    await menu
      .locator(".pinned-fonts")
      .filter({ hasText: "Old.ttf" })
      .waitFor({ state: "detached" });
    await trigger.click();
    await menu
      .getByText("バージョンを確認できません", { exact: false })
      .waitFor();
    expect(await menu.innerText()).not.toContain("Old.ttf");
    expect(await menu.locator('[data-mutation="retry"]').isEnabled()).toBe(
      true,
    );
    expect(reads).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    releaseSecond();
  }
});

it("marks missing conversions deleted only through the refreshed history cursor", async () => {
  const { page, errors, releaseSecond } = await fixture("jobs");
  releaseSecond();
  const next = page.locator("#app-jobs-next");
  await next.waitFor();
  const boundary = {
    id: "job_" + "1".padStart(32, "0"),
    documentName: "Boundary",
    status: "succeeded",
    createdAt: "2026-09-28T00:00:00.000Z",
  };
  const older = [
    { ...boundary, id: "job_" + "0".repeat(32), documentName: "Same time" },
    {
      ...boundary,
      id: "job_" + "f".repeat(32),
      documentName: "Earlier",
      createdAt: "2026-09-27T00:00:00.000Z",
    },
  ];
  await page.route("**/app/api/v1/jobs?*", (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    return route.fulfill({
      json: cursor
        ? { items: [boundary, ...older], hasMore: false, nextCursor: null }
        : { items: [boundary], hasMore: true, nextCursor: "changed" },
    });
  });
  await next.click();
  await next.waitFor({ state: "detached" });
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  const removed = page.locator("tbody tr").filter({ hasText: "First job" });
  await removed.getByText("削除済み").waitFor();
  expect(await removed.locator("a[href],button").count()).toBe(0);
  for (const item of [boundary, ...older])
    expect(
      await page
        .getByRole("link", { name: item.documentName, exact: true })
        .isVisible(),
    ).toBe(true);
  expect(errors).toEqual([]);
});

it("adds older conversions in date order when the first page loses its newest row", async () => {
  const { page, errors, releaseSecond } = await fixture("jobs");
  try {
    const link = page.getByRole("link", { name: "First job" });
    await link.waitFor();
    const row = (digit: string, day: string) => ({
      id: "job_" + digit.repeat(32),
      documentName: "Document " + digit,
      status: "succeeded",
      createdAt: `2026-09-${day}T00:00:00.000Z`,
    });
    let items = [row("4", "27"), row("5", "25")];
    await page.route("**/app/api/v1/jobs?*", (route) =>
      route.fulfill({ json: { items, hasMore: false, nextCursor: null } }),
    );
    const names = () => page.locator("tbody tr td:first-child").allInnerTexts();
    const refresh = () =>
      page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
    await refresh();
    await expect.poll(names).toEqual(["First job", "Document 4", "Document 5"]);
    items = [row("4", "27"), row("6", "26"), row("5", "25")];
    await refresh();
    await expect
      .poll(names)
      .toEqual(["First job", "Document 4", "Document 6", "Document 5"]);
    expect(await page.locator(".livebar button").isVisible()).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    releaseSecond();
  }
});

for (const locale of ["ja", "en"] as const)
  it(`keeps the ${locale} history and open actions through disconnection and recovery`, async () => {
    const { page, releaseSecond, errors } = await fixture("jobs", locale);
    const checkNotice = async () => {
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await checkInlineNotice(
          page.locator("main > .livebar:not(.only-btn)"),
          page.locator("#app-history"),
        );
      }
    };
    try {
      const menu = page.locator("#app-history details.menu");
      await menu.locator("summary").click();
      let failed = true;
      const path = "**/app/api/v1/jobs?*";
      await page.route(path, (route) =>
        route.fulfill(
          failed ? { status: 503 } : { json: pageData("jobs", false) },
        ),
      );
      const refresh = () =>
        Promise.all([
          page.waitForResponse(path),
          page.evaluate(() =>
            document.dispatchEvent(new Event("visibilitychange")),
          ),
        ]);
      const timers = await holdLongTimers(page);
      await refresh();
      // Response headers arrive before the refresh controller counts the
      // failure. Its first backoff is 10 seconds with 5% jitter.
      await expect
        .poll(async () =>
          (await timers.delays()).some((ms) => ms >= 9500 && ms <= 10500),
        )
        .toBe(true);
      await refresh();
      await page.locator(".livebar.stale").waitFor();
      await checkNotice();
      expect(await menu.evaluate((node) => node.hasAttribute("open"))).toBe(
        true,
      );
      expect(await page.getByText("First job", { exact: true }).count()).toBe(
        1,
      );
      failed = false;
      await refresh();
      await page.getByText(appLabels(locale)("backOnline")).waitFor();
      await checkNotice();
      expect(await menu.evaluate((node) => node.hasAttribute("open"))).toBe(
        true,
      );
      expect(errors).toEqual([]);
    } finally {
      releaseSecond();
    }
  });

it("keeps the selected Job status when requesting the next history page", async () => {
  const { page, releaseFirst, releaseSecond, errors } = await fixture("jobs");
  try {
    await page.locator("#app-jobs-next").waitFor();
    const filtered = page.waitForRequest(
      (request) =>
        request.url().includes("/app/api/v1/jobs?") &&
        new URL(request.url()).searchParams.get("status") === "succeeded",
    );
    await page.locator("#app-history-status").selectOption("succeeded");
    await filtered;
    const next = page.waitForRequest(
      (request) =>
        request.url().includes("/app/api/v1/jobs?") &&
        request.url().includes("cursor=next"),
    );
    await page.locator("#app-jobs-next").click();
    expect(new URL((await next).url()).searchParams.get("status")).toBe(
      "succeeded",
    );
    expect(errors).toEqual([]);
  } finally {
    releaseFirst();
    releaseSecond();
  }
});
