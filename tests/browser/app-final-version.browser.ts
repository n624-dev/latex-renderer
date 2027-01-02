import { fontCheckFixture, own, shared } from "../fixtures/fonts.js";
import type { Browser } from "playwright";
import {
  checkActionMenu,
  checkSingleLine,
  checkStatusAlignment,
  checkTextReflow,
} from "../helpers/browser-layout.js";
import {
  displayLocales,
  displayTime,
} from "../../packages/shared/src/locale.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import type {
  ProjectFinalVersion,
  ProjectFinalVersionUpdate,
} from "@latex-renderer/contracts";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import {
  holdResponse,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";

const origin = "https://renderer.invalid";
const projectId = `project_${"a".repeat(32)}`;
const revisionId = `revision_${"b".repeat(32)}`;
const revisionCreatedAt = "2026-12-01T00:00:00.000Z";
const jobs = {
  first: `job_${"1".repeat(32)}`,
  second: `job_${"2".repeat(32)}`,
  failed: `job_${"3".repeat(32)}`,
};
const text = appCatalog("en");
const web = createWebApp({ archive: new Uint8Array() } as ClientDistribution);

let browser: Browser;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser.close();
});

function selection(number: number, jobId: string | null): ProjectFinalVersion {
  return {
    projectId,
    selectionRevision: `final_${String(number).repeat(32)}`,
    finalVersion:
      jobId === null
        ? null
        : {
            revisionId,
            jobId,
            sourceId: `source_${"c".repeat(32)}`,
            markedAt: "2026-12-01T00:00:00.000Z",
            artifacts: [
              {
                relativePath: "result.pdf",
                type: "pdf",
                size: 10,
                sha256: "d".repeat(64),
                generation: 1,
              },
            ],
          },
  };
}

async function projectPage(
  fontIds?: string[],
  locale = "en",
  revisionTitle = "Submission",
  timezoneId?: string,
) {
  const page = await newTestPage(
    browser,
    timezoneId ? { locale, timezoneId } : { locale },
  );
  const updates: ProjectFinalVersionUpdate[] = [];
  let current: ProjectFinalVersion = {
    projectId,
    selectionRevision: null,
    finalVersion: null,
  };
  let conflict = false;
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/auth/session")
      return route.fulfill({ json: { csrfToken: "test-csrf" } });
    if (url.pathname === `/app/api/v1/projects/${projectId}`) {
      const job = (id: string, status: string) => ({
        id,
        status,
        createdAt: "2026-12-01T00:00:00.000Z",
        outputs: ["pdf"],
      });
      return route.fulfill({
        json: {
          displayName: "Paper",
          revisions: [
            {
              id: revisionId,
              fontIds,
              revisionNumber: 4,
              displayName: revisionTitle,
              originalFilename: "main.tex",
              entrypoint: "main.tex",
              createdAt: revisionCreatedAt,
              jobCount: 3,
              jobs: [
                job(jobs.first, "succeeded"),
                job(jobs.second, "succeeded"),
                job(jobs.failed, "failed"),
              ],
              jobsHasMore: false,
              jobsNextCursor: null,
            },
          ],
          revisionsHasMore: false,
          revisionsNextCursor: null,
        },
      });
    }
    if (url.pathname === `/app/api/v1/projects/${projectId}/final-version`) {
      if (request.method() === "PATCH") {
        const update = request.postDataJSON() as ProjectFinalVersionUpdate;
        updates.push(update);
        if (conflict) {
          current = selection(9, jobs.first);
          return route.fulfill({
            status: 409,
            json: {
              error: { code: "FINAL_VERSION_CHANGED", message: "Changed" },
            },
          });
        }
        current = selection(updates.length, update.target?.jobId ?? null);
      }
      return route.fulfill({ json: current });
    }
    if (url.pathname.startsWith("/app/api/"))
      return route.fulfill({ json: { isAdmin: false } });
    const response = await web.request(url.href, {
      headers: { "Accept-Language": locale },
    });
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await page.goto(`${origin}/app/projects/${projectId}/`);
  return {
    page,
    updates,
    changeElsewhere: () => {
      conflict = true;
    },
  };
}

const historyUrl = `**/app/api/v1/projects/${projectId}/revisions/${revisionId}/jobs?*`;
const savedPins = {
  projectId,
  revisionId,
  fontEvidence: {
    pinned: {
      status: "recorded",
      items: [
        { id: own.id, name: "Earlier.ttf", version: "v1" },
        { id: shared.id, name: shared.filename, version: shared.version },
      ],
    },
  },
};

it("shares a single saved selection with history and keeps it after a switch", async ({
  annotate,
}) => {
  const { page } = await projectPage([own.id, shared.id]);
  try {
    const reads: string[] = [];
    await page.route(historyUrl, (route) => {
      reads.push(new URL(route.request().url()).search);
      return route.fulfill({ json: savedPins });
    });
    await page.route("**/app/api/v1/fonts/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      reads.push(path);
      return path.endsWith(own.id)
        ? route.fulfill({ status: 404, json: {} })
        : route.fulfill({ json: shared });
    });
    const menu = page.locator("#revisions details");
    await menu.locator("summary").click();
    await menu.getByText("Earlier.ttf").waitFor();
    expect(await menu.innerText()).not.toContain(own.id);
    expect(await menu.innerText()).toContain("Version v1");
    expect(reads).toEqual(["?pageSize=1&includeFonts=true"]);
    if (process.env.CI)
      await annotate("Saved revision before rerender", {
        contentType: "image/png",
        body: await page.screenshot(),
      });
    await menu.locator("[data-history]").click();
    const pins = page.locator("dialog .pinned-fonts");
    await pins.locator("summary").click();
    await pins.getByText("Shared Regular").waitFor();
    expect(await pins.innerText()).toContain("Earlier.ttf");
    expect(await pins.innerText()).toContain("Version v1");
    expect(reads).toEqual([
      "?pageSize=1&includeFonts=true",
      "/app/api/v1/fonts/" + own.id,
      "/app/api/v1/fonts/" + shared.id,
    ]);
    if (process.env.CI)
      await annotate("Saved revision after font switch", {
        contentType: "image/png",
        body: await page.screenshot(),
      });
  } finally {
    await page.close();
  }
});

it("ignores a late menu read and distinguishes old, absent and empty selections", async () => {
  const { page } = await projectPage([]);
  const { wait: pending, release } = holdResponse();
  try {
    let count = 0;
    const empty = (status: string) => ({
      projectId,
      revisionId,
      fontEvidence: { pinned: { status, items: [] } },
    });
    const replies = [
      empty("recorded"),
      empty("not_recorded"),
      {},
      { ...empty("recorded"), revisionId: "other" },
      savedPins,
      empty("recorded"),
    ];
    await page.route(historyUrl, async (route) => {
      const index = count++;
      if (!index) await pending;
      await route.fulfill({ json: replies[index] });
    });
    const menu = page.locator("#revisions details"),
      toggle = menu.locator("summary"),
      box = menu.locator(".pinned-fonts");
    await toggle.click();
    await expect.poll(() => count).toBe(1);
    await toggle.click();
    await toggle.click();
    await expect.poll(() => box.innerText()).toContain(text.notRecorded);
    const late = page.waitForResponse(historyUrl);
    release();
    await (await late).finished();
    expect(await box.innerText()).toContain(text.notRecorded);
    for (const expected of [
      text.fontVersionsUnknown,
      text.fontVersionsUnknown,
      text.fontVersionsUnknown,
      text.noExtraFontsSaved,
    ]) {
      await toggle.click();
      await toggle.click();
      await expect.poll(() => box.innerText()).toContain(expected);
      expect(await box.innerText()).not.toContain("Earlier.ttf");
    }
  } finally {
    release();
    await page.close();
  }
});

it("hides registration IDs when the owner read is denied", async () => {
  const { page } = await projectPage([own.id]);
  try {
    let lookups = 0;
    await page.route(historyUrl, (route) =>
      route.fulfill({ status: 403, json: savedPins }),
    );
    await page.route("**/app/api/v1/fonts/*", (route) => {
      lookups++;
      return route.fulfill({ json: own });
    });
    await page.locator("#revisions summary").click();
    await page.locator("[data-history]").click();
    const section = page.locator("dialog .pinned-fonts");
    await section.locator("summary").click();
    await expect
      .poll(() => section.innerText())
      .toContain(text.fontVersionsUnknown);
    expect(await section.innerText()).not.toContain(own.id);
    expect(await section.innerText()).not.toContain("Earlier.ttf");
    expect(lookups).toBe(0);
  } finally {
    await page.close();
  }
});

it("checks saved fonts using only the revision identity and sample", async ({
  annotate,
}) => {
  const { page, updates } = await projectPage([own.id]);
  await page.route(historyUrl, (route) =>
    route.fulfill({
      json: {
        projectId,
        revisionId,
        fontEvidence: {
          pinned: {
            status: "recorded",
            items: [savedPins.fontEvidence.pinned.items[0]],
          },
        },
      },
    }),
  );
  await page.route("**/app/api/v1/fonts/" + own.id, (route) =>
    route.fulfill({ json: own }),
  );
  try {
    const calls: unknown[] = [];
    await page.route("**/app/api/v1/fonts/check", async (route) => {
      calls.push(route.request().postDataJSON());
      await route.fulfill({ json: fontCheckFixture() });
    });
    await page.locator("#app-project-detail tbody summary").click();
    await page.locator("[data-font-check]").press("Enter");
    const dialog = page.locator("dialog[open]");
    await dialog.locator(".pinned-fonts").waitFor();
    await dialog.locator(".pinned-fonts summary").click();
    await dialog.getByText("Earlier.ttf").waitFor();
    expect(calls).toEqual([]);
    const sample = dialog.locator(".font-check input");
    await sample.fill("A字e\u0301");
    await sample.press("Enter");
    await dialog.getByText(text.fontChoose).waitFor();
    expect(calls).toEqual([
      { projectId, revisionId, diagnosis: { characters: "A字e\u0301" } },
    ]);
    expect(await dialog.innerText()).toContain(text.fontSelected);
    const fixed = await dialog.locator(".pinned-fonts").innerText();
    expect(fixed).toContain("Earlier.ttf");
    expect(fixed).not.toContain(own.filename);
    expect(fixed).not.toContain("Sample Bold");
    expect(
      await dialog.locator("a[href*='edit/']").getAttribute("href"),
    ).toContain("?revision=" + revisionId);
    if (process.env.CI)
      await annotate("Saved revision font check", {
        contentType: "image/png",
        body: await page.screenshot(),
      });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(updates).toEqual([]);
  } finally {
    await page.close();
  }
});

it.each(["ja", "en"] as const)(
  "keeps the full revision name above the status and save time on phones in %s",
  async (locale) => {
    const title =
      "ConferenceProceedingsSupplementaryMaterialsWithAppendicesAndIllustrations";
    const zone = locale === "ja" ? "Asia/Tokyo" : "UTC";
    const { page } = await projectPage(undefined, locale, title, zone);
    try {
      const row = page.locator("#revisions tr");
      const state = row.locator(".latest .state > span");
      const saved = row.locator(".when");
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await checkTextReflow(row.locator(".main"));
        expect(await row.locator(".main a").innerText()).toContain(title);
        expect(await state.innerText()).toBe(appCatalog(locale).succeeded);
        expect((await saved.innerText()).replace(/\s/g, " ")).toBe(
          displayTime(revisionCreatedAt, locale, zone)?.replace(/\s/g, " "),
        );
        await checkSingleLine(state);
        await checkSingleLine(saved);
        if (width === 1280) {
          const edges = (nodes: Element[]) =>
            nodes.map((node) => node.getBoundingClientRect().left);
          const headings = await page
            .locator("#revision-list thead th")
            .evaluateAll(edges);
          expect(headings).toHaveLength(4);
          expect(await row.locator("td").evaluateAll(edges)).toEqual(headings);
          continue;
        }
        const { bounds, name, status, date, menu } = await row.evaluate(
          (tr) => {
            const box = (selector?: string) => {
              const node = selector ? tr.querySelector(selector) : tr;
              if (!node) throw new Error("Missing revision field");
              const { top, bottom, left, right, width, height } =
                node.getBoundingClientRect();
              return { top, bottom, left, right, width, height };
            };
            return {
              bounds: box(),
              name: box(".main a"),
              status: box(".latest"),
              date: box(".when"),
              menu: box(".act summary"),
            };
          },
        );
        expect(menu.width).toBeGreaterThanOrEqual(44);
        expect(menu.height).toBeGreaterThanOrEqual(44);
        expect(menu.right).toBeLessThanOrEqual(width);
        expect(menu.top).toBeLessThan(name.bottom);
        expect(menu.bottom).toBeGreaterThan(name.top);
        expect(name.left).toBe(bounds.left);
        expect(name.right).toBeLessThanOrEqual(menu.left);
        expect(menu.left - name.right).toBeLessThanOrEqual(10);
        expect(status.left).toBe(bounds.left);
        expect(date.right).toBe(bounds.right);
        expect(Math.min(status.top, date.top)).toBeGreaterThanOrEqual(
          Math.max(name.bottom, menu.bottom) - 1,
        );
        expect(date.left).toBeGreaterThanOrEqual(status.right);
        expect(Math.max(status.top, date.top)).toBeLessThan(
          Math.min(status.bottom, date.bottom),
        );
      }
    } finally {
      await page.close();
    }
  },
);

it.each(displayLocales)(
  "fits revision results and final version controls in %s",
  async (locale) => {
    const title = "Submission".repeat(12);
    const { page } = await projectPage(undefined, locale, title);
    try {
      await page.setViewportSize({ width: 1280, height: 900 });
      const revision = page.locator("#revisions");
      await checkTextReflow(revision.locator(".main"));
      expect(await revision.locator(".main a").innerText()).toContain(title);
      if (locale === "en" || locale === "ja") {
        await checkSingleLine(revision.locator(".latest .state > span"));
        await checkSingleLine(revision.locator(".when"));
      }
      await page.locator("#revisions summary").click();
      await page.locator("[data-history]").click();
      const dialog = page.locator("dialog[open]");
      const result = dialog.locator(".attributes > li").first();
      await result.locator("[data-final-job]").waitFor();
      expect(await dialog.locator(".foot button").allTextContents()).toEqual([
        appCatalog(locale).fontClose,
      ]);
      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await checkTextReflow(dialog);
        const buttons = dialog.locator("[data-final-job]");
        const positions = await buttons.evaluateAll((nodes) =>
          nodes.map((node) => node.getBoundingClientRect().left),
        );
        expect(positions).toHaveLength(2);
        expect(positions[0]).toBe(positions[1]);
        if (locale === "en" || locale === "ja") {
          await checkSingleLine(result.locator(".state > span"));
          if (width === 1280) {
            await checkStatusAlignment(result, ":scope > span:nth-child(2)");
            await checkStatusAlignment(result, "a[data-dated]");
          }
          await checkSingleLine(result.locator("a[data-dated]"));
          await checkSingleLine(buttons.first());
        }
      }
    } finally {
      await page.close();
    }
  },
);

it.each(["ja", "en"] as const)(
  "shows the final revision, file and retained file count separately in %s",
  async (locale) => {
    const { page } = await projectPage(undefined, locale);
    await page.locator("#revisions summary").click();
    await page.locator("[data-history]").click();
    await page.locator(`[data-final-job="${jobs.first}"]`).click();
    const section = page.locator("#app-project-detail .fin");
    await section.locator("a[download]").waitFor();
    const fields = section.locator(":scope > p");
    expect(await fields.count()).toBe(3);
    expect(await fields.nth(1).innerText()).toBe("result.pdf");
    expect(await fields.last().innerText()).toContain("1");
    await checkActionMenu(
      page.locator("#app-project-detail .head details.menu"),
    );
    await checkActionMenu(section.locator("details.menu"));
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      expect(
        await section.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      const actions = await page
        .locator("#app-project-detail .head > .actions")
        .locator(":scope > a, :scope > details > summary")
        .evaluateAll((nodes) =>
          nodes.map((el) => {
            const { top, height, width, left, right } =
              el.getBoundingClientRect();
            return { top, height, width, left, right };
          }),
        );
      expect(actions).toHaveLength(3);
      const tops = actions.map(({ top }) => top);
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
      if (width <= 390) {
        for (const action of actions) {
          expect(Math.min(action.width, action.height)).toBeGreaterThanOrEqual(
            44,
          );
          expect(action.left).toBeGreaterThanOrEqual(0);
          expect(action.right).toBeLessThanOrEqual(width);
        }
      }
      if (width === 1280) {
        const left = await fields.evaluateAll((nodes) =>
          nodes.map((n) => n.getBoundingClientRect().left),
        );
        expect(new Set(left).size).toBe(3);
      }
    }
    await page.close();
  },
);

it("sets, replaces and clears the Project final version only after showing the effect", async () => {
  const { page, updates, changeElsewhere } = await projectPage();
  const detail = page.locator("#app-project-detail"),
    section = detail.locator(".fin");
  const status = page.locator("#app-project-status");
  const dialog = page.locator("dialog[open]");
  const button = (id: string) => dialog.locator(`[data-final-job="${id}"]`);
  const history = async () => {
    await detail.locator("tbody summary").click();
    await page.locator("[data-history]").click();
    await dialog.locator("#revision-history").waitFor({ state: "attached" });
  };
  await history();
  expect(await button(jobs.failed).count()).toBe(0);
  await button(jobs.first).click();
  await expect.poll(() => status.textContent()).toBe(text.finalVersionSet);
  expect(await section.innerText()).toContain("Submission");
  expect(await section.locator("a[download]").getAttribute("href")).toContain(
    "result.pdf?sha256=",
  );
  expect(await section.locator("a.item").getAttribute("href")).toBe(
    `/app/jobs/${jobs.first}/`,
  );
  await history();
  expect(await button(jobs.first).count()).toBe(0);
  await button(jobs.second).click();
  await dialog.getByText(text.confirmReplaceFinalVersion).waitFor();
  expect(await dialog.locator("button:focus").innerText()).toBe(
    text.projectCancel,
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  expect(updates).toHaveLength(1);
  await history();
  await button(jobs.second).click();
  await dialog.locator("button[type=submit]").click();
  await expect
    .poll(() => section.locator("a.item").getAttribute("href"))
    .toBe(`/app/jobs/${jobs.second}/`);
  await detail.locator(".head summary").click();
  await detail.locator("[data-delete]").click();
  await dialog
    .getByRole("heading", { name: text.projectReleaseFirst })
    .waitFor();
  await dialog.locator("button[type=submit]").click();
  await dialog.getByText(text.confirmClearFinalVersion).waitFor();
  expect(updates).toHaveLength(2);
  await dialog.locator("button[type=submit]").click();
  await expect.poll(() => status.textContent()).toBe(text.finalVersionCleared);
  await section.waitFor({ state: "hidden" });
  changeElsewhere();
  await history();
  await button(jobs.second).click();
  await expect
    .poll(() => page.locator("#app-error").textContent())
    .toContain(text.finalVersionChangedElsewhere);
  await section.locator("summary").click();
  await section.locator("#app-final-version-clear").waitFor();
  expect(updates).toEqual([
    {
      expectedSelectionRevision: null,
      target: { revisionId, jobId: jobs.first },
    },
    {
      expectedSelectionRevision: selection(1, null).selectionRevision,
      target: { revisionId, jobId: jobs.second },
    },
    {
      expectedSelectionRevision: selection(2, null).selectionRevision,
      target: null,
    },
    {
      expectedSelectionRevision: selection(3, null).selectionRevision,
      target: { revisionId, jobId: jobs.second },
    },
  ]);
  await page.close();
});
