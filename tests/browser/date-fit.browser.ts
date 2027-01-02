import type { Locator } from "playwright";
import { expect, it } from "vitest";
import { displayLocales } from "../../packages/shared/src/locale.js";
import { answers, jobId, sourceId } from "../fixtures/accessibility-answers.js";
import {
  checkSingleLine,
  checkTextReflow,
  cssPixels,
} from "../helpers/browser-layout.js";
import { useScreenFixture } from "../helpers/browser-screens.js";

const openPage = useScreenFixture();
async function checkDates(dates: Locator, count: number, files?: Locator) {
  await dates.first().waitFor();
  expect(await dates.count()).toBe(count);
  for (const width of [320, 390, 1280]) {
    await dates.page().setViewportSize({ width, height: 900 });
    if (files) {
      const edges = await files.evaluateAll((links) =>
        links.map((link) => {
          const row = link.closest("tr");
          if (!row) throw new Error("Missing file row");
          const bounds = row.getBoundingClientRect();
          const button = link.getBoundingClientRect();
          return {
            rowLeft: bounds.left,
            rowRight: bounds.right,
            buttonLeft: button.left,
            buttonRight: button.right,
          };
        }),
      );
      const outside = edges.filter(
        ({ rowLeft, rowRight, buttonLeft, buttonRight }) =>
          cssPixels(rowLeft - buttonLeft) > 0 ||
          cssPixels(buttonRight - rowRight) > 0,
      );
      expect(outside, `File actions at ${width}px`).toEqual([]);
    }
    for (const date of await dates.all()) {
      await checkSingleLine(date);
      await checkTextReflow(date);
      const overflow = await date.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const text = range.getBoundingClientRect();
        for (
          let parent = node.parentElement;
          parent;
          parent = parent.parentElement
        ) {
          const bounds = parent.getBoundingClientRect();
          if (
            !parent.clientWidth ||
            getComputedStyle(parent).display === "inline"
          )
            continue;
          if (
            text.left < bounds.left - 1 ||
            text.right > bounds.right + 1 ||
            parent.scrollWidth > parent.clientWidth + 1
          )
            return {
              parent: parent.id || parent.className || parent.tagName,
              edges: [bounds.left, bounds.right],
              text: [text.left, text.right],
              client: parent.clientWidth,
              scroll: parent.scrollWidth,
            };
        }
        return null;
      });
      expect(overflow, `${date.toString()} at ${width}px`).toBeNull();
    }
  }
}

it.each(displayLocales)(
  "keeps both input history deadlines and the download notice intact in %s",
  async (locale) => {
    const { page, origin, errors } = await openPage(
      {},
      locale,
      locale === "ja" ? "Asia/Tokyo" : "UTC",
    );
    try {
      await page.goto(
        origin + "/app/sources/" + sourceId + "/?locale=" + locale,
      );
      await page
        .locator("#app-source-jobs[data-source-ready] [data-bundle]")
        .first()
        .waitFor();
      expect(await page.locator("html").getAttribute("lang")).toBe(locale);
      const dates = page.locator(
        "#app-source-detail [role=status] time,#app-source-jobs tbody td:nth-child(5) time",
      );
      const files = page.locator("#app-source-detail .list .act a");
      expect(await files.count()).toBeGreaterThan(0);
      await checkDates(dates, 3, files);
      for (const value of await dates.allTextContents()) {
        expect(value).toContain("2099");
        if (locale === "en")
          expect(value.replace(/\s/g, " ")).toBe("01/02/2099, 03:04 AM");
        if (locale === "ja") expect(value).toBe("2099/01/02 12:04");
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

it.each(["ja", "en"])(
  "keeps receipt times, job details and deletion confirmations intact in %s",
  async (locale) => {
    const openedAt = "2026-12-30T17:34:56Z";
    const { page, origin, errors } = await openPage(
      {
        ["/admin/api/v1/jobs/" + jobId]: {
          ...(answers["/admin/api/v1/jobs/" + jobId] as object),
          started_at: openedAt,
          completed_at: "2026-12-30T17:39:56Z",
        },
        "/admin/api/v1/notifications": {
          items: [
            {
              id: "31a23141-e950-4505-8f23-e31e35fc432c",
              cause: "storage_low",
              severity: "warning",
              openedAt,
              seenAt: "2026-12-30T17:39:56Z",
              closedAt: "2026-12-30T18:03:56Z",
            },
          ],
          hasMore: false,
          nextCursor: null,
          total: 1,
        },
      },
      locale,
      locale === "ja" ? "Asia/Tokyo" : "UTC",
    );
    try {
      await page.goto(origin + "/admin/notifications/?locale=" + locale);
      await checkDates(page.locator(".notification-dates time"), 3);
      await page.locator("[data-notification-details]").click();
      await checkDates(page.locator("dialog[open] time"), 3);
      await page.goto(
        origin + "/admin/jobs/?job=" + jobId + "&locale=" + locale,
      );
      await checkDates(page.locator("#job-info time"), 3);
      await page.goto(origin + "/admin/jobs/?locale=" + locale);
      await page.locator("[data-select]").first().check();
      await page.locator("#delete-selected").click();
      await checkDates(page.locator("dialog[open] .attributes time"), 1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);
