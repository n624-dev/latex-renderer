import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import { batchStatus, openAdminBatch } from "../helpers/admin-batch.js";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import { launchTestBrowser } from "../helpers/browser-engine.js";
import { holdLongTimers } from "../helpers/held-timers.js";

const labels = adminCatalog("en");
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

async function refresh() {
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
}

async function restore() {
  await page.evaluate(() => {
    for (const type of ["pagehide", "pageshow"])
      window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
  });
}

it("retries a deferred key menu without a second focus event", async () => {
  let revoked = false;
  page = await openAdminPage(browser, "en", (route, path) =>
    route.fulfill({
      json: {
        items: path.endsWith("/api-keys")
          ? [
              {
                id: "key",
                name: "Key",
                prefix: "prefix",
                service_account_id: "account",
                last_used_at: null,
                revoked_at: revoked ? "2026-01-02T00:00:00Z" : null,
              },
            ]
          : [],
      },
    }),
  );
  await page.goto(origin + "/admin/api-keys/?locale=en");
  const menu = page.locator("[data-row] details.menu");
  await menu.evaluate((el: HTMLDetailsElement) => {
    el.open = true;
  });
  // End the menu retry even if the notification count finishes reading last.
  const timers = await holdLongTimers(page, { below: 30_000 });
  revoked = true;
  await refresh();
  await expect
    .poll(async () => (await timers.delays()).at(-1) ?? Infinity)
    .toBeLessThanOrEqual(2100);
  const rotate = menu.locator("[data-k-rotate]");
  expect(await rotate.count()).toBe(1);
  await menu.evaluate((el: HTMLDetailsElement) => {
    el.open = false;
  });
  await timers.endLast();
  await expect.poll(() => rotate.count()).toBe(0);
});

const job = (n: number) => ({
  id: "job_" + String(n).padStart(32, "0"),
  entrypoint: `doc-${n}.tex`,
  source_size: 20,
  created_at: "2026-01-01T00:00:00Z",
  status: "running",
});
async function jobs() {
  let items = [job(0)];
  page = await openAdminPage(browser, "en", (route) =>
    route.fulfill({
      json: { items, nextCursor: "next" },
    }),
  );
  await page.goto(origin + "/admin/jobs/?locale=en");
  await page.locator("#job-filter input[name=query]").focus();
  return async (next: typeof items, count: number) => {
    items = next;
    await refresh();
    const banner = page.locator("[data-pending] button");
    await expect
      .poll(() => banner.textContent())
      .toBe(
        count > 100
          ? labels.refresh
          : labels.dailyNewJobs.replace("{count}", String(count)),
      );
    return banner;
  };
}

it("keeps earlier arrivals across moving pages and uses the latest copy of each job", async () => {
  const receive = await jobs();
  await receive([job(2), job(1)], 2);
  const button = await receive(
    [job(3), { ...job(2), entrypoint: "changed.tex" }],
    3,
  );
  await button.click();
  await expect
    .poll(() => page.locator("[data-row] .main").allTextContents())
    .toEqual(["doc-3.tex", "changed.tex", "doc-1.tex", "doc-0.tex"]);
  expect(
    await page.locator('[data-select="' + job(1).id + '"]').isDisabled(),
  ).toBe(true);
  expect(await page.locator("[data-pending]").count()).toBe(0);
});

it("offers a fresh list when more than 100 rows are waiting", async () => {
  const receive = await jobs();
  await receive(
    Array.from({ length: 50 }, (_, i) => job(i + 1)),
    50,
  );
  await receive(
    Array.from({ length: 50 }, (_, i) => job(i + 51)),
    100,
  );
  const button = await receive([job(101)], 101);
  await button.click();
  await expect
    .poll(() => page.locator("[data-row] .main").allTextContents())
    .toEqual(["doc-101.tex"]);
});

it("restarts daily reads after a persisted pageshow", async () => {
  let name = "first.tex";
  page = await openAdminPage(browser, "en", (route) =>
    route.fulfill({
      json: { items: [{ ...job(1), entrypoint: name }] },
    }),
  );
  await page.goto(origin + "/admin/jobs/?locale=en");
  await page.getByText(name).waitFor();
  name = "restored.tex";
  await restore();
  await page.getByText(name).waitFor();
  name = "later.tex";
  await refresh();
  await page.getByText(name).waitFor();
});

it("settles the original batch poll after restoring the cached document", async () => {
  const batch = await openAdminBatch(browser, (route) => route.abort());
  page = batch.page;
  let done = false;
  await page.route(origin + "/api/v1/jobs/**", (route) =>
    batchStatus(route, done ? "succeeded" : "running"),
  );
  const timers = await holdLongTimers(page);
  await page.locator("#app-render-start").click();
  await expect
    .poll(async () => (await timers.delays()).at(-1) ?? Infinity)
    .toBeLessThan(2000);
  done = true;
  await restore();
  await expect
    .poll(() => page.locator("#render-status").textContent())
    .toBe(labels.allProcessingFinished);
  expect(batch.created()).toBe(1);
  expect(await page.locator("#app-files").isEnabled()).toBe(true);
});

it("skips a resource wait on ordinary batch ticks, including after an unchanged read", async () => {
  const batch = await openAdminBatch(browser, (route) => route.abort(), 2);
  page = batch.page;
  const now = Date.now();
  const setTime = (time: number) =>
    page.evaluate((value) => {
      Date.now = () => value;
    }, time);
  await setTime(now);
  const timers = await holdLongTimers(page);
  let waiting = "",
    waits = 0,
    ordinary = 0;
  await page.route(origin + "/api/v1/jobs/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    waiting ||= path;
    if (waiting === path) {
      waits++;
      return batchStatus(route, "queued", "HOST_RESOURCE_WAIT");
    }
    ordinary++;
    return batchStatus(route, "running");
  });
  await page.locator("#app-render-start").click();
  const ticks = async () =>
    (await timers.delays()).filter((delay) => delay < 2000).length;
  await expect.poll(ticks).toBe(1);
  for (const [step, elapsed] of [1200, 6000, 7200].entries()) {
    await setTime(now + elapsed);
    await timers.endLast();
    await expect.poll(ticks).toBe(step + 2);
    expect(ordinary).toBe(step + 2);
    expect(waits).toBe(step === 0 ? 1 : 2);
  }
});

it.each([
  ["updates", "/updates/state", "#update-policy"],
  ["settings", "/system/config", "[data-config]"],
  ["system", "/system/ticket-keys", "[data-worker=pause]"],
  ["tex-environment", "/tex-environment/images", "#tex-apply"],
])("recovers %s after an initial read fails", async (path, failed, ready) => {
  let reads = 0;
  const data: Record<string, unknown> = {
    "/updates/state": {
      activeOperationId: null,
      policy: { channel: "stable", mode: "notify" },
    },
    "/system/config": {
      effective: [
        {
          key: "max_queue_length",
          value: 12,
          source: "database",
          fallback: 32,
          minimum: 1,
          maximum: 100,
          unit: "jobs",
        },
      ],
    },
    "/system/status": {
      maintenance: "normal",
      worker: "running",
      writeEnabled: true,
    },
    "/system/ticket-keys": { activeKid: "current", verificationKids: [] },
    "/tex-environment/languages": { items: [] },
  };
  page = await openAdminPage(browser, "en", (route, url) => {
    const key = url.slice("/admin/api/v1".length);
    if (key === failed && ++reads === 1)
      return path === "settings"
        ? route.abort()
        : route.fulfill({ status: 503, body: "Unavailable" });
    return route.fulfill({ json: data[key] ?? {} });
  });
  await page.goto(origin + "/admin/" + path + "/?locale=en");
  await page
    .locator("#error")
    .filter({ hasText: labels.reconnectingToAdminApi })
    .waitFor();
  if (path !== "updates") await refresh();
  await page.locator(ready).first().waitFor();
  expect(reads).toBe(2);
  expect(await page.locator("#error").textContent()).toBe("");
});
