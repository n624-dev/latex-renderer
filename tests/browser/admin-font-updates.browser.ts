import { familyFixture, shared } from "../fixtures/fonts.js";
import { checkSingleLine, checkTextReflow } from "../helpers/browser-layout.js";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Browser, Locator, Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  it,
  onTestFinished,
} from "vitest";
import {
  adminCatalog,
  createAdminMessage,
} from "../../apps/admin-web/src/admin-messages.js";
import { fontUpdateViewLimit } from "../../packages/contracts/src/font-supply.js";
import { openAdminPage } from "../helpers/admin-page.js";
import { launchTestBrowser } from "../helpers/browser-engine.js";
import {
  fontUpdateFixture,
  initialFontPolicy,
} from "../helpers/font-update-view.js";

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterEach(async () => {
  await page.close();
});
afterAll(async () => {
  await browser.close();
});

async function open(
  locale: "en" | "ja" | "de",
  value = fontUpdateFixture(),
  standalone = true,
) {
  const state = {
    value,
    tag: '"first"',
    status: 200,
    userId: "user_owner",
    writeEnabled: true,
  };
  const reads: (string | undefined)[] = [];
  const unchangedTags: string[] = [];
  // WebKit cannot fulfill intercepted 304s. Exercise conditional HTTP on loopback.
  const server = createServer((request, response) => {
    if (
      request.method !== "GET" ||
      request.url !== "/admin/api/v1/system/font-updates"
    ) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader("Cache-Control", "private, no-store");
    if (state.status !== 200) {
      response
        .writeHead(state.status, { "Content-Type": "application/json" })
        .end("{}");
      return;
    }
    response.setHeader("ETag", state.tag);
    if (request.headers["if-none-match"] === state.tag) {
      unchangedTags.push(state.tag);
      response.writeHead(304).end();
      return;
    }
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(state.value));
  });
  onTestFinished(async () => {
    if (server.listening) {
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing font update listener");
  const baseURL = `http://127.0.0.1:${address.port}`;
  page = await openAdminPage(
    browser,
    locale,
    (route, url) => {
      const request = route.request();
      expect(request.method()).toBe("GET");
      if (url.endsWith("/system/font-fetch-policy"))
        return route.fulfill({ json: initialFontPolicy });
      if (url.endsWith("/system/font-updates")) {
        expect(request.headers()["x-expected-admin-actor"]).toBe(
          "owner:user_owner",
        );
        const tag = request.headers()["if-none-match"];
        reads.push(tag);
        expect(request.headers()["x-background-refresh"]).toBe("1");
        expect(request.headers()["x-font-family-links"]).toBe("1");
        return route.continue();
      }
      if (url.endsWith("/system/status"))
        return route.fulfill({
          json: {
            maintenance: "normal",
            worker: "running",
            writeEnabled: state.writeEnabled,
            fontsourcePaused: true,
          },
        });
      return route.fulfill({ json: { items: [] } });
    },
    {
      baseURL,
      ...(locale === "en" ? { viewport: { width: 1280, height: 900 } } : {}),
    },
  );
  await page.route("**/admin/api/v1/me", (route) => {
    expect(route.request().headers()["x-expected-admin-actor"]).toBeUndefined();
    return route.fulfill({
      json: { role: "owner", userId: state.userId, displayLocale: locale },
    });
  });
  await page.route("**/app/api/v1/fonts/families**", (route) =>
    route.fulfill({ json: familyFixture("shared") }),
  );
  await page.goto(baseURL + "/admin/fonts/?locale=" + locale);
  await page.locator("#font-shared .row-options > summary").waitFor();
  if (standalone) await page.locator("#font-log > summary").click();
  const panel = page.locator(standalone ? "#font-log > div" : ".font-record");
  if (standalone) await panel.locator("h3").first().waitFor();
  return { state, reads, unchangedTags, panel };
}

for (const locale of ["ja", "en"] as const)
  it(
    "opens only the matching shared history and keeps unmatched records in " +
      locale,
    async () => {
      const value = fontUpdateFixture();
      const target = value.targets[0];
      if (!target) throw new Error("Missing target");
      target.provider = "google-fonts";
      target.sharedFontId = shared.id;
      const active = target.history[1];
      if (!active) throw new Error("Missing successful operation");
      active.role = "active";
      target.retirement = {
        collection: "disabled",
        lastDeferral: {
          reason: "run_record_unknown",
          checkedAt: "2026-12-29T01:02:03.004Z",
        },
      };
      const { panel, state } = await open(locale, value, false);
      await panel.waitFor({ state: "attached" });
      expect(await panel.isVisible()).toBe(false);
      expect(await page.locator("#font-log").isVisible()).toBe(false);
      const name = page.locator(
        "#update-" + shared.id + " .main > details > summary",
      );
      await name.press("Enter");
      await panel
        .getByText(adminCatalog(locale).fontRunRecord, { exact: true })
        .waitFor();
      expect(await panel.locator('[id^="font-target-"]').count()).toBe(0);
      expect(await name.locator("..").locator("ul").count()).toBe(0);
      await panel.locator("#font-history-42 summary").press("Enter");
      await panel.getByRole("table").waitFor();
      const current = panel
        .getByRole("row")
        .filter({ hasText: adminCatalog(locale).fontActive });
      expect(
        await current.locator("time").last().getAttribute("datetime"),
      ).toBe(active.finishedAt);
      expect(await current.locator('[data-icon="success"]').count()).toBe(1);
      expect(await panel.locator('[data-icon="failure"]').count()).toBe(1);
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await checkTextReflow(panel);
        expect(await panel.locator("[role=columnheader]").count()).toBe(4);
        const last = panel.locator(".font-history > [role=row]").last();
        expect(
          await last.evaluate((row) =>
            parseFloat(getComputedStyle(row).paddingBottom),
          ),
        ).toBeGreaterThan(0);
        for (const date of await panel.locator("time").all())
          await checkSingleLine(date);
        expect(await panel.innerText()).not.toMatch(
          /font_|run_record_unknown|\br\d+\b/,
        );
        expect(
          await panel.evaluate((node) => {
            const table = node.closest("table");
            return (
              table &&
              node.getBoundingClientRect().width >=
                table.getBoundingClientRect().width - 1
            );
          }),
        ).toBe(true);
      }
      await name.press("Enter");
      await panel.waitFor({ state: "hidden" });
      state.value.targets.push({
        ...target,
        id: 41,
        sharedFontId: "font_" + "d".repeat(32),
      });
      state.tag = '"extra"';
      await refresh();
      await page.locator("#font-log > summary").waitFor();
      await page.locator("#font-log > summary").press("Enter");
      await page.locator("#font-log #font-history-41 summary").waitFor();
      expect(await page.locator("#font-log #font-history-42").count()).toBe(0);
      expect(await page.locator("#font-history-42").count()).toBe(1);
      state.status = 403;
      await refresh();
      await page
        .locator("#font-updates")
        .getByText(adminCatalog(locale).unavailable, { exact: true })
        .waitFor();
      expect(await page.locator(".font-settings").count()).toBe(0);
    },
  );

it.each(["ja", "en", "de"] as const)(
  "wraps the shared font deferral reason in %s",
  async (locale) => {
    const value = fontUpdateFixture();
    const target = value.targets[0];
    if (!target) throw new Error("Missing target");
    target.provider = "google-fonts";
    target.sharedFontId = shared.id;
    target.retirement = {
      collection: "disabled",
      lastDeferral: {
        reason: "lease_unknown",
        checkedAt: "2026-12-29T01:02:03.004Z",
      },
    };
    const { panel } = await open(locale, value, false);
    await page
      .locator("#update-" + shared.id + " .main > details > summary")
      .press("Enter");
    const reason = panel.locator(".font-removal dd").first();
    await reason.waitFor();
    expect(await reason.textContent()).toBe(adminCatalog(locale).fontLease);
    const parts = reason.locator(".font-sentence");
    if (locale === "ja") expect(await parts.count()).toBe(2);
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(panel);
      await checkTextReflow(page.locator("#font-weekly-owners"));
      if (locale === "ja") {
        for (const part of await parts.all()) await checkSingleLine(part);
        if (width === 1280) await checkSingleLine(reason);
      }
    }
  },
);

function historyValues(history: Locator, label: string) {
  return history
    .locator("dt")
    .evaluateAll(
      (nodes, name) =>
        nodes
          .filter((node) => node.textContent === name)
          .map((node) => node.nextElementSibling?.textContent),
      label,
    );
}

async function refresh() {
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
}

for (const locale of ["en", "ja", "de"] as const)
  it(`shows bounded diagnostic history without quota or inactive controls in ${locale}`, async ({
    annotate,
  }) => {
    const value = fontUpdateFixture();
    const target = value.targets[0];
    if (!target) throw new Error("Missing target");
    const checkedAt = "2026-12-29T01:02:03.004Z";
    target.retirement = {
      collection: "disabled",
      lastDeferral: { reason: "backup_running", checkedAt },
    };
    const history = target.history;
    const success = history[1];
    if (!success) throw new Error("Missing successful operation");
    history.push({
      ...success,
      retired: true,
      startedAt: "2026-12-26T10:00:00.000Z",
      finishedAt: "2026-12-26T10:02:00.000Z",
    });
    const { panel } = await open(locale, value);
    if (locale === "de")
      await page.setViewportSize({ width: 320, height: 844 });
    const t = adminCatalog(locale);
    expect(await panel.locator("button,input,form,select").count()).toBe(0);
    expect(await panel.innerText()).not.toContain(t.fontSaved);
    expect(await panel.innerText()).not.toContain("KiB");
    expect(await page.locator("h1").innerText()).toBe(t.fonts);
    expect(await panel.innerText()).not.toContain(t.fontUpdatesOff);
    expect(
      await page.getByText(t.fontsourcePaused, { exact: false }).count(),
    ).toBe(1);
    for (const text of [
      t.fontCollection,
      t.fontLastDeferral,
      t.fontBackupRunning,
      t.checkedAt,
    ]) {
      const field = panel.getByText(text, { exact: true });
      expect(await field.count()).toBe(1);
      expect(await field.isVisible()).toBe(true);
    }
    expect(await panel.locator("h4").allTextContents()).toEqual([
      t.fontCollection,
    ]);
    expect(await historyValues(panel, t.fontLastDeferral)).toEqual([
      t.fontBackupRunning,
    ]);
    expect(await panel.getByText(t.disabled, { exact: true }).count()).toBe(0);
    expect(
      await panel.getByText(t.fontFixedCollection, { exact: true }).count(),
    ).toBe(0);
    expect(
      await panel.locator(".font-settings > div > dl dt").allTextContents(),
    ).toEqual([t.fontLastDeferral, t.checkedAt]);
    const checked = panel.locator(".font-removal time");
    expect(await checked.getAttribute("datetime")).toBe(checkedAt);
    expect(await checked.innerText()).toContain("2026");
    expect(await checked.innerText()).not.toMatch(/UTC|\d{2}:\d{2}:\d{2}/);
    expect(await page.locator("main .tz").count()).toBe(1);
    expect(await panel.textContent()).not.toContain("backup_running");
    expect(await panel.locator("#font-target-42").count()).toBe(0);
    await panel.locator("#font-history-42 summary").click();
    const rows = panel.locator("#font-history-42 [role=row]:has([role=cell])");
    expect(await rows.nth(1).innerText()).not.toContain(t.fontRetired);
    const retired = await rows.last().innerText();
    expect(retired).toContain(t.succeeded);
    expect(retired).toMatch(/\d{2}:\d{2}:00/);
    expect(retired).toContain(t.fontRetired);
    expect(retired).not.toContain(t.fontRetained);
    expect(
      await panel
        .locator("details :is(button,a,input,form,[role=button])")
        .count(),
    ).toBe(0);
    const text = await panel.innerText();
    expect(text).not.toMatch(/#42|debian-main|\br\d+\b/);
    expect(text).not.toContain(t.versionDetails);
    expect(text).toContain(t.fontRemovalRetry);
    for (const item of [
      "Debian",
      t.fontValidation,
      t.fontRetained,
      t.succeeded,
      t.failed,
    ])
      expect(text).toContain(item);
    expect(await page.locator("[data-history-status]").textContent()).toBe("");
    expect(await panel.locator("#font-history-42 summary").innerText()).toBe(
      `${t.texHistory} (3)`,
    );
    expect(text).not.toContain(t.fontRecent);
    expect(
      await panel.locator("[role=columnheader]").allTextContents(),
    ).toEqual([t.date, t.type, t.result, t.fontContent]);
    expect(await rows.first().locator("[role=cell]").allTextContents()).toEqual(
      [
        expect.stringContaining(t.started),
        t.applyAutomatically,
        t.failed,
        t.fontValidation,
      ],
    );
    expect(
      await rows.locator("[role=cell]:last-child").allTextContents(),
    ).toEqual([t.fontValidation, t.fontRetained, t.fontRetired]);
    expect(
      await rows.locator("[role=cell]:first-child").allTextContents(),
    ).toEqual(Array(3).fill(expect.stringContaining(t.finished)));
    if (locale === "de") {
      await checkTextReflow(panel, { stackedValues: true });
    }
    if (process.env.CI)
      await annotate(
        "Font updates with past deferral and retired version " + locale,
        {
          body: await page.screenshot({ fullPage: true }),
          contentType: "image/png",
        },
      );
  });

for (const locale of ["ja", "en"] as const)
  it(`aligns font history values and keeps short endings together in ${locale}`, async () => {
    const value = fontUpdateFixture();
    const target = value.targets[0];
    const success = target?.history[1];
    if (!target || !success) throw new Error("Missing successful operation");
    success.retired = true;
    target.retirement = {
      collection: "disabled",
      lastDeferral: {
        reason: "upload_protection_unknown",
        checkedAt: "2026-12-29T01:02:03.004Z",
      },
    };
    const { panel } = await open(locale, value);
    const t = adminCatalog(locale);
    expect(await historyValues(panel, t.fontLastDeferral)).toEqual([
      t.fontUploadProtection,
    ]);
    expect(t.fontUploadProtection).toMatch(
      locale === "ja" ? /読み取り/ : /reading the fonts/,
    );
    expect(t.fontUploadProtection).not.toMatch(/送信|upload/i);
    expect(await panel.getByText(t.disabled, { exact: true }).count()).toBe(0);
    const history = panel.locator("#font-history-42");
    const summary = history.locator("summary");
    await summary.click();
    const retired = history.getByText(adminCatalog(locale).fontRetired, {
      exact: true,
    });
    await retired.waitFor();
    for (const width of [1280, 320, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(panel, { stackedValues: width < 481 });
      await checkSingleLine(panel.locator(".font-removal time"));
      const dates = history.locator(".nowrap");
      expect(await dates.count()).toBe(4);
      const positions = await dates.evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().left),
      );
      expect(
        Math.max(...positions) - Math.min(...positions),
      ).toBeLessThanOrEqual(1);
      for (const date of await dates.all()) await checkSingleLine(date);
      if (width === 1280) {
        for (const index of [1, 2, 3, 4]) {
          const left = await history
            .locator(`[role=row] > :nth-child(${index})`)
            .evaluateAll((nodes) =>
              nodes.map((node) => node.getBoundingClientRect().left),
            );
          expect(left).toHaveLength(3);
          expect(new Set(left).size).toBe(1);
        }
      } else if (locale === "en") {
        for (const field of [summary.locator("span"), retired]) {
          const lastLine = await field.evaluate((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const rects = Array.from(range.getClientRects());
            const last = rects.at(-1);
            if (!last) throw new Error("Missing text");
            return (
              rects
                .filter(
                  (rect) => rect.bottom > last.top && rect.top < last.bottom,
                )
                .reduce((width, rect) => width + rect.width, 0) /
              parseFloat(getComputedStyle(node).fontSize)
            );
          });
          expect(lastLine, field.toString()).toBeGreaterThan(4);
        }
      }
    }
  });

for (const truncated of [false, true])
  it(`keeps each history limit independent when target truncation is ${truncated}`, async () => {
    const value = fontUpdateFixture();
    const target = value.targets[0];
    const success = target?.history[1];
    const failure = target?.history[0];
    if (!target || !success || !failure) throw new Error("Missing history");
    value.truncated = truncated;
    for (let i = 1; i < fontUpdateViewLimit; i++)
      value.targets.push({
        ...target,
        id: target.id - i,
        history: [],
        historyTruncated: false,
      });
    target.historyTruncated = !truncated;
    target.history = [
      { ...success, role: "staged", status: "running", finishedAt: null },
      { ...failure, failure: "preparation" },
      { ...success, role: "active" },
      { ...success, role: "last_good" },
    ];
    if (target.historyTruncated)
      while (target.history.length < fontUpdateViewLimit)
        target.history.push({ ...success });
    const { panel } = await open("ja", value);
    await page.setViewportSize({ width: 320, height: 844 });
    const t = adminCatalog("ja");
    const message = createAdminMessage(t);
    const limit = { count: fontUpdateViewLimit };
    expect(
      await page.locator("[data-history-status]:not(:empty)").allTextContents(),
    ).toEqual(truncated ? [message("fontRecentTargets", limit)] : []);
    if (truncated) await checkSingleLine(page.locator("[data-history-status]"));
    const history = panel.locator("#font-history-42");
    const summary = history.locator("summary");
    expect(await summary.innerText()).toBe(
      `${t.texHistory} (${truncated ? "4" : message("fontHistoryLimit", limit)})`,
    );
    await summary.click();
    expect(
      await history.locator("[role=cell]:last-child").allTextContents(),
    ).toEqual([
      t.fontStaged,
      t.fontPreparation,
      t.fontActive,
      t.fontLastGood,
      ...target.history.slice(4).map(() => t.fontRetained),
    ]);
    expect(await history.locator("[role=cell]:first-child time").count()).toBe(
      target.history.length * 2 - 1,
    );
    await checkTextReflow(panel, { stackedValues: true });
  });

it("refreshes a past check without changing target revision or duplicating rows", async () => {
  const { state, panel, unchangedTags } = await open("en");
  const t = adminCatalog("en");
  const target = state.value.targets[0];
  if (!target) throw new Error("Missing target");
  const field = (text: string) => panel.getByText(text, { exact: true });
  expect(await field(t.fontCollection).count()).toBe(0);
  const checkedAt = "2026-12-29T01:02:03.004Z";
  target.retirement = {
    collection: "disabled",
    lastDeferral: { reason: "exclusion_unavailable", checkedAt },
  };
  state.tag = '"deferred"';
  await refresh();
  await field(t.fontExclusion).waitFor();
  expect(await field(t.fontRemovalRetry).count()).toBe(1);
  expect(await field(t.fontBackupRunning).count()).toBe(0);
  target.retirement.lastDeferral = { reason: "run_record_unknown", checkedAt };
  state.tag = '"incomplete"';
  await refresh();
  await field(t.fontRunRecord).waitFor();
  expect(await field(t.fontExclusion).count()).toBe(0);
  await refresh();
  await expect.poll(() => unchangedTags.at(-1)).toBe(state.tag);
  expect(await field(t.fontLastDeferral).count()).toBe(1);
  target.retirement.lastDeferral = { reason: "unknown", checkedAt };
  state.tag = '"unknown"';
  await refresh();
  await field(t.fontUnknownReason).waitFor();
  expect(await field(t.fontExclusion).count()).toBe(0);
  expect(await panel.locator(`time[datetime="${checkedAt}"]`).count()).toBe(1);
  target.retirement.lastDeferral = null;
  state.tag = '"empty"';
  await refresh();
  await field(t.fontLastDeferral).waitFor({ state: "detached" });
  expect(await field(t.fontRemovalRetry).count()).toBe(0);
  expect(await field(t.fontCollection).count()).toBe(0);
  expect(await field(t.disabled).count()).toBe(0);
  expect(await panel.locator(".font-settings > div > dl").count()).toBe(0);
  expect(await panel.locator(`time[datetime="${checkedAt}"]`).count()).toBe(0);
  expect(await field(t.fontUnknownReason).count()).toBe(0);
  target.retirement.lastDeferral = { reason: "backup_running", checkedAt };
  state.tag = '"recorded"';
  await refresh();
  await field(t.fontBackupRunning).waitFor();
  expect(await field(t.fontCollection).count()).toBe(1);
  delete target.retirement;
  state.tag = '"legacy"';
  await refresh();
  await field(t.fontCollection).waitFor({ state: "detached" });
  expect(await field(t.fontLastDeferral).count()).toBe(0);
  expect(await panel.locator("[data-font-edit]").count()).toBe(0);
});

it("explains only the cancellation with a recorded storage change", async () => {
  const value = fontUpdateFixture();
  const target = value.targets[0];
  const op = target?.history[0];
  if (!target || !op) throw new Error("Missing history");
  const cancelled = { ...op, failure: "cancelled" } as const;
  target.history = [
    { ...cancelled, cancellationReason: "storage_changed" },
    cancelled,
  ];
  const { panel } = await open("ja", value);
  await panel.locator("#font-history-42 summary").click();
  const t = adminCatalog("ja");
  const rows = panel.locator("#font-history-42 [role=row]:has([role=cell])");
  const changed = await rows.first().innerText();
  expect(changed).toContain(t.failed);
  expect(changed).toContain(t.fontCancelled);
  expect(changed).toContain(t.fontStorageChanged);
  expect(changed).not.toContain("storage_changed");
  const legacy = await rows.last().innerText();
  expect(legacy).toContain(t.fontCancelled);
  expect(legacy).not.toContain(t.fontStorageChanged);
});

it("revalidates without losing focus, selection or open history and clears on an actor switch", async () => {
  const { panel, state, reads, unchangedTags } = await open("en");
  const summary = panel.locator("#font-history-42 summary");
  await summary.click();
  await summary.focus();
  const heading = panel
    .locator("#font-history-42 [role=row]")
    .last()
    .locator("[role=cell]")
    .last();

  state.value = fontUpdateFixture(19);
  const changed = state.value.targets[0];
  if (!changed) throw new Error("Missing target");
  changed.lastGoodRevision = null;
  const prior = changed.history[1];
  if (!prior) throw new Error("Missing operation");
  prior.retired = true;
  const t = adminCatalog("en");
  state.tag = '"second"';
  const recheck = page.waitForResponse("**/admin/api/v1/system/font-updates");
  await refresh();
  await (await recheck).finished();

  expect(reads.at(-1)).toBe('"first"');
  expect(
    await summary.evaluate((node) => node === document.activeElement),
  ).toBe(true);
  expect(await heading.textContent()).toBe(t.fontRetained);
  await page.locator("#font-log > summary").focus();
  await heading.evaluate((node) =>
    document.getSelection()?.selectAllChildren(node),
  );
  const before = unchangedTags.length;
  const checked = page.waitForResponse("**/admin/api/v1/system/font-updates");
  await refresh();
  await (await checked).finished();
  expect(unchangedTags.slice(before)).toEqual(['"second"']);
  expect(
    await page.evaluate(() => document.getSelection()?.toString()),
  ).toContain(t.fontRetained);
  expect(await heading.textContent()).toBe(t.fontRetained);
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await page.locator("#font-log > summary").focus();
  await refresh();
  await expect.poll(() => heading.textContent()).toBe(t.fontRetired);
  expect(await panel.locator("#font-history-42[open]").count()).toBe(1);
  expect(await page.locator("#font-log[open]").count()).toBe(1);
  await summary.focus();
  expect(
    await summary.evaluate((node) => node === document.activeElement),
  ).toBe(true);
  state.userId = "another_owner";
  await refresh();
  await page
    .locator("#font-updates")
    .getByText(adminCatalog("en").unavailable, { exact: true })
    .waitFor();
  expect(reads.at(-1)).toBe('"second"');
  expect(await page.locator("#font-updates").textContent()).not.toContain(
    "Debian",
  );
  expect(await page.locator("#font-updates").textContent()).not.toContain(
    "debian-main",
  );
});

it("rejects B's conditional snapshot even when the session switches back to A before /me", async () => {
  const { state } = await open("en");
  const other = fontUpdateFixture(99);
  const changedActor = "another_owner";
  await page.route(
    "**/admin/api/v1/system/font-updates",
    (route) => {
      const headers = route.request().headers();
      const actor = `owner:${changedActor}`;
      state.userId = "user_owner";
      const expected = headers["x-expected-admin-actor"];
      // An unbound caller would receive B's data, then read A from /me.
      if (expected !== undefined && expected !== actor)
        return route.fulfill({ status: 403, json: {} });
      return route.fulfill({ json: other, headers: { ETag: '"other"' } });
    },
    { times: 1 },
  );
  const response = page.waitForResponse("**/admin/api/v1/system/font-updates");
  await refresh();
  const result = await response;
  expect(result.request().headers()).toMatchObject({
    "if-none-match": '"first"',
    "x-expected-admin-actor": "owner:user_owner",
  });
  expect(result.status()).toBe(403);
  expect(state.userId).toBe("user_owner");
  await page
    .locator("#font-updates")
    .getByText(adminCatalog("en").unavailable, { exact: true })
    .waitFor();
  expect(await page.locator("#font-updates").textContent()).not.toMatch(
    /r18|r99|Debian|debian-main|KiB/,
  );
});

it("withholds stale, malformed and failed reads without disabling restore checks", async ({
  annotate,
}) => {
  const { panel, state } = await open("en");
  const t = adminCatalog("en");
  for (const failure of ["stale", "private", "invalidCheck", "offline"]) {
    state.tag = '"' + failure + '"';
    if (failure === "stale") state.value = fontUpdateFixture(17);
    if (failure === "private")
      state.value = Object.assign(fontUpdateFixture(), { pin: "private" });
    if (failure === "invalidCheck") {
      const target = state.value.targets[0];
      if (!target) throw new Error("Missing target");
      target.retirement = {
        collection: "disabled",
        lastDeferral: { reason: "unknown", checkedAt: "private/path" },
      };
    }
    if (failure === "offline") state.status = 503;
    await refresh();
    await expect
      .poll(() => page.locator("[data-history-status]").textContent())
      .toBe(t.unavailable);
    expect(await panel.textContent()).not.toMatch(
      /Debian|debian-main|private|KiB/,
    );
    expect(await page.locator("#fontsource-preview").isEnabled()).toBe(true);
    if (process.env.CI && failure === "offline")
      await annotate("Font status unavailable", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
    state.status = 200;
    state.tag = '"first"';
    state.value = fontUpdateFixture();
    await refresh();
    await panel.locator("h3").waitFor();
  }
});

it("distinguishes an empty account from a denied read and hides private data on session loss", async () => {
  const { panel, state } = await open("en");
  const t = adminCatalog("en");
  state.value = { ...fontUpdateFixture(), targets: [], truncated: false };
  state.tag = '"empty"';
  await refresh();
  await page.locator("#font-log").waitFor({ state: "hidden" });
  expect(await page.locator("[data-history-status]").textContent()).toBe("");
  expect(await panel.locator("button,input,form,select").count()).toBe(0);
  expect(await panel.textContent()).not.toContain(t.fontRecent);
  expect(await panel.locator("p,details").count()).toBe(0);
  expect(await panel.textContent()).not.toContain("KiB");
  state.status = 403;
  await refresh();
  await page
    .locator("#font-updates")
    .getByText(t.unavailable, { exact: true })
    .waitFor();
  expect(await page.locator("#font-updates").textContent()).not.toContain(
    "2 KiB",
  );
  expect(await page.locator("#font-log").count()).toBe(0);
});
