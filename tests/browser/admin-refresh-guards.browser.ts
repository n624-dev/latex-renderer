import {
  admissionStatus,
  createResourceMonitor,
} from "../../deploy/scripts/host-resources.mjs";
import { hostResources } from "../helpers/host-resources.js";
import {
  checkScreenSpacing,
  checkSingleLine,
  checkTextReflow,
  checkValueColumn,
} from "../helpers/browser-layout.js";
import {
  displayLocales,
  type DisplayLocale,
} from "../../packages/shared/src/locale.js";
import type { Browser, Page, Route } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import {
  batchStatus,
  expiresAt,
  openAdminBatch,
} from "../helpers/admin-batch.js";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import { runningHealth } from "../helpers/admin-health.js";
import {
  browserSettings,
  launchTestBrowser,
} from "../helpers/browser-engine.js";
import { holdLongTimers } from "../helpers/held-timers.js";
import {
  checkJobListLayout,
  longDocument,
} from "../helpers/job-list-layout.js";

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

async function open(
  path: string,
  api: (route: Route, path: string) => Promise<void> | undefined,
  locale: DisplayLocale = "en",
) {
  page = await openAdminPage(browser, locale, (route, path) =>
    api(route, path.slice("/admin/api/v1".length)),
  );
  await page.route(origin + "/auth/config", (route) =>
    route.fulfill({ json: { mode: "password" } }),
  );
  const url = new URL("/admin/" + path, origin);
  url.searchParams.set("locale", locale);
  await page.goto(url.href);
}
async function refresh() {
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
}
const job = {
  id: "job_" + "a".repeat(32),
  status: "running",
  entrypoint: "main.tex",
  source_size: 20,
  created_at: "2026-01-01T00:00:00Z",
};
const user = {
  id: "owner",
  display_name: "Owner",
  role: "owner",
  status: "active",
};
const account = {
  id: "account",
  name: "First",
  owner_user_id: user.id,
  status: "active",
  client_type: "generic",
};
const key = {
  id: "key",
  name: "Key",
  service_account_id: account.id,
  prefix: "abc",
  last_used_at: null,
  revoked_at: null,
};
it.each([
  ["jobs", "status=running", job],
  ["jobs", "query=main", job],
  ["jobs", "sourceId=source", job],
  ["jobs", "cursor=next", job],
  [
    "sources",
    "query=main",
    { id: "source", status: "ready", entrypoints: ["main.tex"], size: 20 },
  ],
  ["users", "query=Owner", user],
  ["service-accounts", "cursor=next", account],
  ["api-keys", "cursor=next", key],
] as const)(
  "retires missing rows without claiming deletion on %s?%s",
  async (list, query, item) => {
    let visible = true;
    await open(list + "/?" + query, (route, path) =>
      route.fulfill({
        json: {
          items:
            path === "/" + list
              ? visible
                ? [item]
                : []
              : path === "/users"
                ? [user]
                : [account],
        },
      }),
    );
    const row = page.locator("[data-row]").first();
    await row.waitFor();
    const box = row.locator("[data-select]");
    if (list === "jobs") await box.check();
    visible = false;
    await refresh();
    await expect
      .poll(() => row.locator(".state").textContent())
      .toBe(labels.dailyChanged);
    expect(await row.locator(".act button,.act a").count()).toBe(0);
    if (list === "jobs") {
      await page.locator("#select-all").click();
      expect(await box.isDisabled()).toBe(true);
      expect(await box.isChecked()).toBe(false);
      expect(await page.locator("#delete-selected").isHidden()).toBe(true);
      visible = true;
      await refresh();
      await expect.poll(() => box.isEnabled()).toBe(true);
    }
  },
);
it.each(["en", "ja"] as const)(
  "distinguishes unknown users from deleted users and resolves job owners on the %s overview",
  async (locale) => {
    const t = adminCatalog(locale);
    const owner = locale === "ja" ? "青木 葵" : "Aoi Aoki";
    const second = { ...job, id: "job_" + "b".repeat(32) };
    let items: (typeof job & {
      user_id?: string;
      user_display_name?: string;
      job_user_name?: string | null;
      job_user_deleted?: boolean;
    })[] = [job, second];
    const reads: string[] = [];
    await open(
      "",
      (route, path) => {
        if (path === "/system/status") return route.fulfill({ json: system });
        if (path === "/jobs") return route.fulfill({ json: { items } });
        if (path.startsWith("/users/")) {
          reads.push(path);
          return route.fulfill({ json: { id: user.id, display_name: owner } });
        }
        return route.fulfill({ json: { items: [] } });
      },
      locale,
    );
    const table = page.locator("table.jobs");
    const heading = table.locator("th.job-user");
    const cells = table.locator("td.job-user");
    await table.waitFor();
    expect(await cells.count()).toBe(2);
    expect(await cells.allTextContents()).toEqual([t.unknown, t.unknown]);
    await page.setViewportSize({ width: 1280, height: 900 });
    expect(await heading.isVisible()).toBe(true);
    expect(reads).toEqual([]);
    items = [
      { ...job, user_id: user.id },
      { ...second, user_display_name: "  " },
    ];
    await refresh();
    await expect.poll(() => cells.first().textContent()).toBe(owner);
    expect(await heading.isVisible()).toBe(true);
    expect(await heading.textContent()).toBe(t.user);
    expect(reads).toEqual(["/users/owner"]);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await cells.first().isVisible()).toBe(true);
    expect(await cells.first().getAttribute("data-label")).toBe(t.user);
    expect(
      await cells
        .first()
        .evaluate((cell) => getComputedStyle(cell, "::before").content),
    ).not.toBe("none");
    expect(await cells.nth(1).innerText()).toBe(t.unknown);
    items = [job, { ...second, user_display_name: owner }];
    await refresh();
    await expect.poll(() => cells.nth(1).textContent()).toBe(owner);
    expect(await cells.first().innerText()).toBe(t.unknown);
    items = [
      { ...job, user_id: user.id, job_user_name: "Build <team>" },
      {
        ...second,
        user_id: user.id,
        job_user_deleted: true,
        job_user_name: null,
      },
    ];
    await refresh();
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expect
        .poll(() => cells.allTextContents())
        .toEqual(["Build <team>", t.deleted]);
      expect(await cells.locator("team").count()).toBe(0);
    }
    expect(reads).toEqual(["/users/owner"]);
  },
);

it.each(["ja", "en"] as const)(
  "uses the same resolved name in the %s Job list and details",
  async (locale) => {
    const name = "Build <team>";
    const item = {
      ...job,
      user_id: user.id,
      job_user_name: name,
      artifacts_available: false,
      previews: [],
      artifacts: [],
      retries: [],
    };
    const reads: string[] = [];
    await open(
      "jobs/",
      (route, path) => {
        if (path.startsWith("/users/")) reads.push(path);
        return route.fulfill({
          json: path === "/jobs/" + job.id ? item : { items: [item] },
        });
      },
      locale,
    );
    const cell = page.locator("td.job-user");
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await cell.innerText()).toBe(name);
    }
    await page
      .locator('a[href*="?job=' + job.id + '"]')
      .first()
      .click();
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.locator("#job-user").innerText()).toBe(name);
      expect(await page.locator("#job-info dd").first().textContent()).toBe(
        name,
      );
    }
    expect(reads).toEqual([]);
  },
);

it.each(displayLocales)(
  "keeps long job names and row controls readable in %s",
  async (locale) => {
    const name = "Integration".repeat(12);
    const items = [
      {
        ...job,
        engine: "lualatex",
        job_user_name: "Owner",
        status: "failed",
        error_code: "LATEX_COMPILE_FAILED",
      },
      {
        ...job,
        id: "job_" + "b".repeat(32),
        engine: "lualatex",
        job_user_name: name,
        entrypoint: name + ".tex",
      },
    ];
    await open("jobs/", (route) => route.fulfill({ json: { items } }), locale);
    const table = page.locator("table.jobs");
    const rows = table.locator("tbody tr");
    const userCell = rows.last().locator(".job-user");
    for (const width of [1280, 390, 320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(userCell);
      await checkTextReflow(rows.last().locator(".main"));
      expect(await userCell.innerText()).toBe(name);
      expect(await rows.last().locator(".main a").innerText()).toBe(
        name + ".tex",
      );
      for (const selector of [".pick input", ".act summary"]) {
        const positions = await rows
          .locator(selector)
          .evaluateAll((nodes) =>
            nodes.map((node) => node.getBoundingClientRect().left),
          );
        expect(positions).toHaveLength(2);
        expect(positions[0]).toBe(positions[1]);
        await checkTextReflow(rows.last().locator(selector));
      }
      if (width >= 1280 && (locale === "ja" || locale === "en")) {
        await checkSingleLine(table.locator("th").nth(1));
        const first = rows.first();
        await checkSingleLine(first.locator(".main a"));
        await checkSingleLine(first.getByText("LuaLaTeX", { exact: true }));
        await checkSingleLine(first.locator(".when"));
        await checkSingleLine(first.locator(".small"));
      }
    }
    if (locale === "en" || locale === "ja") {
      await page.setViewportSize({ width: 390, height: 900 });
      const selected = rows.last().locator(".pick input");
      await selected.check();
      await checkJobListLayout(rows, locale, "jobs");
      expect(await selected.isChecked()).toBe(true);
    }
  },
);

it.each(["en", "ja"] as const)(
  "keeps dates clear of long document names on the %s overview",
  async (locale) => {
    const items = [
      job,
      { ...job, id: "job_" + "b".repeat(32), entrypoint: longDocument },
    ];
    await open(
      "",
      (route, path) =>
        route.fulfill({
          json:
            path === "/system/status"
              ? system
              : { items: path === "/jobs" ? items : [] },
        }),
      locale,
    );
    await checkJobListLayout(
      page.locator("table.jobs tbody tr"),
      locale,
      "overview",
    );
  },
);

it("fills Job names as each of six parallel lookups returns", async () => {
  const items = Array.from({ length: 9 }, (_, i) => ({
    ...job,
    id: "job_" + String(i).padStart(32, "0"),
    user_id: "user_" + String(i % 8),
  }));
  const waiting = new Map<string, Route>();
  let reads = 0;
  await open("jobs/", (route, path) => {
    if (!path.startsWith("/users/")) return route.fulfill({ json: { items } });
    reads++;
    waiting.set(path.slice(7), route);
    return Promise.resolve();
  });
  const answer = async (id: string) => {
    const route = waiting.get(id);
    waiting.delete(id);
    await route?.fulfill({ json: { id, display_name: "Name " + id } });
  };
  await expect.poll(() => waiting.size).toBe(6);
  await answer("user_0");
  await expect
    .poll(() => page.locator("[data-user=user_0]").allTextContents())
    .toEqual(["Name user_0", "Name user_0"]);
  await expect.poll(() => reads).toBe(7);
  await answer("user_1");
  await expect.poll(() => reads).toBe(8);
  await Promise.all([...waiting.keys()].map(answer));
  await expect
    .poll(() => page.locator("#content [data-user]").allTextContents())
    .toEqual(items.map((item) => "Name " + item.user_id));
  expect(reads).toBe(8);
});

// Playwright cannot fulfill a request with 304 in WebKit.
it.skipIf(browserSettings().engine === "webkit")(
  "looks up a renamed user once after five minutes even when Jobs return 304",
  async () => {
    const items = [job, { ...job, id: "job_" + "b".repeat(32) }].map(
      (item) => ({
        ...item,
        user_id: user.id,
      }),
    );
    let name = user.display_name,
      reads = 0,
      unchanged = 0;
    await open("jobs/", (route, path) => {
      if (path === "/notifications")
        return route.fulfill({ json: { items: [] } });
      if (path === "/users/" + user.id) {
        reads++;
        return route.fulfill({ json: { ...user, display_name: name } });
      }
      if (route.request().headers()["if-none-match"] === '"jobs"') {
        unchanged++;
        return route.fulfill({ status: 304 });
      }
      return route.fulfill({ headers: { ETag: '"jobs"' }, json: { items } });
    });
    const cells = page.locator("[data-user=owner]");
    await expect.poll(() => cells.allTextContents()).toEqual([name, name]);
    const now = await page.evaluate(() => Date.now());
    const advance = async (minutes: number) => {
      await page.evaluate(
        (time) => {
          Date.now = () => time;
        },
        now + minutes * 60_000,
      );
      await refresh();
    };
    name = "Renamed";
    // Visibility also refreshes the notification count. Leave its minute
    // poll and the 30-second request deadlines out of the Jobs timers.
    const timers = await holdLongTimers(page, { below: 30_000 });
    await advance(4);
    // Wait for the first background snapshot and its next scheduled poll.
    await expect
      .poll(async () => (await timers.delays()).at(-1) ?? Infinity)
      .toBeLessThan(20_000);
    expect(reads).toBe(1);
    expect(await cells.allTextContents()).toEqual([
      user.display_name,
      user.display_name,
    ]);
    await advance(5);
    await expect.poll(() => cells.allTextContents()).toEqual([name, name]);
    expect(unchanged).toBe(1);
    expect(reads).toBe(2);
  },
);

it("refreshes the account label even when the key is unchanged", async () => {
  let name = account.name;
  await open("api-keys/", (route, path) =>
    route.fulfill({
      json: { items: path === "/api-keys" ? [key] : [{ ...account, name }] },
    }),
  );
  const row = page.locator("[data-row]");
  await row.getByText(name).waitFor();
  name = "Renamed";
  await refresh();
  await expect.poll(() => row.textContent()).toContain(name);
});

const system = { maintenance: "normal", worker: "running", writeEnabled: true };
const updateState = {
  activeOperationId: null,
  policy: { channel: "stable", mode: "notify" },
};
const management: Record<string, unknown> = {
  "/updates/state": updateState,
  "/system/status": system,
  "/system/ticket-keys": { activeKid: "current", verificationKids: [] },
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
  "/backups/status": {
    backup: { active: "inactive", result: "success" },
    verification: { active: "inactive", result: "success" },
    latestVerification: null,
  },
  "/backups/retention": {
    schedule: "custom",
    freeBytes: 100,
    plan: { delete: [], protected: [], warnings: [] },
  },
};

it.each([
  ["updates", "#update-policy"],
  ["updates", "#update-apply"],
  ["updates", "#update-refresh"],
  ["backups", "[data-backup=create]"],
  ["system", "[data-worker=pause]"],
  ["settings", "[data-config=max_queue_length]"],
])(
  "blocks %s dialog %s on the first failed read and recovers without losing input",
  async (path, trigger) => {
    let offline = false;
    const writes: string[] = [];
    await open(path + "/", (route, url) => {
      if (route.request().method() !== "GET") writes.push(url);
      return route.fulfill(
        offline ? { status: 503, json: {} } : { json: management[url] },
      );
    });
    if (trigger === "#update-refresh")
      await page.locator("#update-candidates summary").click();
    await page.locator(trigger).click();
    const dialog = page.locator("dialog[open]");
    const reason = dialog.locator("[name=reason]");
    if (await reason.count()) await reason.fill("Keep this reason");
    if (trigger === "#update-policy")
      await dialog.locator("select").selectOption("automatic");
    const submit = dialog.locator("[type=submit]");
    offline = true;
    await refresh();
    await page.locator("#content.outdated").waitFor();
    expect(await submit.isDisabled()).toBe(true);
    expect(await dialog.locator(".dialog-error").textContent()).toContain(
      "Reconnecting",
    );
    await dialog
      .locator("form")
      .evaluate((form: HTMLFormElement) => form.requestSubmit());
    await refresh();
    await page.locator(".livebar.stale:visible").waitFor();
    expect(await submit.isDisabled()).toBe(true);
    offline = false;
    await refresh();
    await expect.poll(() => submit.isEnabled()).toBe(true);
    if (await reason.count())
      expect(await reason.inputValue()).toBe("Keep this reason");
    if (trigger === "#update-policy")
      expect(await dialog.locator("select").inputValue()).toBe("automatic");
    expect(writes).toEqual([]);
  },
);

it.each([false, true])(
  "keeps backup confirmation paused through both reads after sign-in (changed: %s)",
  async (changed) => {
    let signedOut = false,
      returning = false,
      writes = 0;
    let retention: Route | undefined;
    await open("backups/", (route, path) => {
      if (route.request().method() !== "GET") writes++;
      if (signedOut) return route.fulfill({ status: 401, json: {} });
      if (returning && path === "/backups/retention") {
        retention = route;
        return Promise.resolve();
      }
      return route.fulfill({ json: management[path] });
    });
    const create = page.locator("[data-backup=create]");
    await create.click();
    const dialog = page.locator("dialog[open]");
    const submit = dialog.locator("[type=submit]");
    signedOut = true;
    await refresh();
    await dialog.locator(".livebar a").waitFor();
    signedOut = false;
    returning = true;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => Boolean(retention)).toBe(true);
    expect(await create.isDisabled()).toBe(true);
    expect(await submit.isDisabled()).toBe(true);
    await dialog
      .locator("form")
      .evaluate((form: HTMLFormElement) => form.requestSubmit());
    expect(writes).toBe(0);
    await retention?.fulfill({
      json: {
        ...(management["/backups/retention"] as object),
        confirmationRequired: changed || undefined,
      },
    });
    await expect.poll(() => create.isEnabled()).toBe(true);
    expect(await submit.isDisabled()).toBe(changed);
    if (changed)
      expect(await dialog.locator(".dialog-error").textContent()).toBe(
        labels.managementChanged,
      );
    expect(writes).toBe(0);
  },
);

it("allows both backup reads to outlast the server's 100 second deadline", async () => {
  await open("backups/", (route, path) =>
    route.fulfill({ json: management[path] }),
  );
  await page.locator("[data-backup=create]").waitFor();
  const timers = await holdLongTimers(page);
  await refresh();
  await expect
    .poll(async () => (await timers.delays()).filter((ms) => ms > 100_000))
    .toEqual([120_000, 120_000]);
});

const backupName = (day: number) =>
  `latex-renderer-2026-01-${String(day).padStart(2, "0")}T03-04-05.000Z.tar.age`;

function backupInventory(days: number) {
  const policy = { maxAgeDays: 30, maxGenerations: 30, maxTotalBytes: 1048576 };
  const archives = Array.from({ length: days }, (_, index) => ({
    name: backupName(index + 1),
    bytes: 2048,
  }));
  return {
    schedule: "weekly",
    freeBytes: 2048,
    policy,
    candidates: { ...policy, maxAgeDays: 15 },
    archives,
    latestBackup: {
      archive: backupName(days),
      modifiedAt: "2026-01-30T03:05:00.000Z",
    },
    plan: { delete: [], protected: [backupName(days)], warnings: [] },
    lastRun: {
      at: "2026-01-30T03:06:00.000Z",
      status: "succeeded",
      deleted: [],
      warnings: [],
    },
  };
}

for (const locale of ["en", "ja", "ru", "fi"] as const) {
  it(`fits the three backup limit columns on phones in ${locale}`, async () => {
    const inventory = backupInventory(2);
    inventory.policy.maxAgeDays = 730;
    inventory.policy.maxTotalBytes = 60000;
    inventory.candidates.maxTotalBytes = 120000;
    await open(
      "backups/",
      (route, path) =>
        route.fulfill({
          json: path === "/backups/status" ? management[path] : inventory,
        }),
      locale,
    );
    const t = adminCatalog(locale);
    const limits = page.locator("#retention-summary .backup-limits");
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await checkTextReflow(limits);
      expect(await limits.locator("thead th").allTextContents()).toEqual([
        t.backupLimit,
        t.retentionCurrentPolicy,
        t.retentionSuggestedLimits,
      ]);
      expect(
        await limits.locator("tbody tr:first-child td").allTextContents(),
      ).toEqual(["730", "15"]);
      if (locale === "en" || locale === "ja")
        await checkSingleLine(limits.locator("thead th:last-child"));
    }
  });
}

for (const locale of ["ja", "en"] as const) {
  it(`fits backup creation and verification confirmations in ${locale}`, async () => {
    const inventory = backupInventory(2);
    inventory.freeBytes = 1_000_000;
    await open(
      "backups/",
      (route, path) =>
        route.fulfill({
          json: path === "/backups/status" ? management[path] : inventory,
        }),
      locale,
    );
    const dialog = page.locator("dialog[open]");
    const t = adminCatalog(locale);
    for (const action of ["create", "verify"]) {
      await page.locator(`[data-backup=${action}]`).click();
      const date = dialog.locator("dd time");
      const size = dialog.getByText("(2 KiB)", { exact: true });
      expect(await date.getAttribute("datetime")).toBe(
        "2026-01-02T03:04:05.000Z",
      );
      expect(await dialog.locator(".tz").count()).toBe(1);
      expect(
        await dialog.locator(".dialog-actions button").allTextContents(),
      ).toEqual([
        t.cancel,
        action === "create" ? t.createBackup : t.verifyLatestBackup,
      ]);
      if (action === "create")
        expect(await dialog.locator("dd").first().innerText()).toBe("977 KiB");
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await checkTextReflow(dialog, { stackedValues: width < 480 });
        await checkSingleLine(date);
        await checkSingleLine(size);
        expect(
          await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        if (width < 480) {
          const buttons = dialog.locator(
            ".dialog-close, .dialog-actions button",
          );
          expect(await buttons.count()).toBe(3);
          for (const button of await buttons.all()) {
            const box = await button.boundingBox();
            expect(box?.width).toBeGreaterThanOrEqual(44);
            expect(box?.height).toBeGreaterThanOrEqual(44);
          }
        }
      }
      await dialog.locator("[data-dialog-cancel]").click();
    }
  });

  it(`compares backup limits without a deletion warning in ${locale}`, async ({
    annotate,
  }) => {
    const inventory = backupInventory(2);
    inventory.policy.maxTotalBytes = 60000;
    const proposedPlan = {
      ...inventory.plan,
      keep: inventory.archives.map(({ name }) => name),
      keptBytes: 4096,
    };
    await open(
      "backups/",
      (route, path) =>
        route.fulfill({
          json:
            path === "/backups/status"
              ? management[path]
              : { ...inventory, proposedPlan },
        }),
      locale,
    );
    const t = adminCatalog(locale);
    await page.setViewportSize({ width: 1280, height: 900 });
    const headings = page.locator("#retention-summary h2");
    await headings.first().waitFor();
    expect(await headings.allTextContents()).toEqual([
      t.overview,
      t.retentionTitle,
    ]);
    const tops = await headings.evaluateAll(async (nodes) => {
      await document.fonts.ready;
      return nodes.map((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getBoundingClientRect().top;
      });
    });
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
    await page.locator("#retention-edit").click();
    await page.locator('#retention-form [name="maxGenerations"]').fill("29");
    await page.locator('#retention-form [name="maxTotalBytes"]').fill("60001");
    await page.locator('#retention-form button[type="submit"]').click();
    const dialog = page.locator("dialog[open]");
    const preview = dialog.locator("#retention-preview");
    await preview.waitFor();
    expect(await dialog.locator("h2").textContent()).toBe(t.changeLimits);
    expect(
      await dialog.locator("#retention-confirm.primary").textContent(),
    ).toBe(t.changeLimits);
    expect(
      await dialog.locator("textarea[name=reason][required]").count(),
    ).toBe(1);
    expect(await preview.locator("tbody td").allTextContents()).toEqual([
      "30",
      "30",
      "30",
      "29",
      "60000 B",
      "60001 B",
    ]);
    expect(await preview.locator(".warning").count()).toBe(0);
    expect(await preview.locator("h3 + p").first().textContent()).toBe(
      t.retentionNoDeletions,
    );
    expect(await preview.locator(":scope > p").last().textContent()).toBe(
      t.backupAutoPrune,
    );
    expect(await preview.locator("ul.attributes time").count()).toBe(2);
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(dialog);
      expect(
        await preview.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      if (process.env.CI)
        await annotate(`backup-change-${locale}-${width}`, {
          body: await page.screenshot({ fullPage: true }),
          contentType: "image/png",
        });
    }
  });

  it(`identifies backups by date in the cleanup preview in ${locale}`, async ({
    annotate,
  }) => {
    const inventory = backupInventory(4);
    const proposedPlan = {
      delete: [backupName(1)],
      deletedBytes: 2048,
      keep: [backupName(4), backupName(3), backupName(2)],
      keptBytes: 6144,
      protected: [backupName(4), backupName(2)],
      warnings: [],
    };
    const latestVerification = {
      archive: backupName(2),
      verifiedAt: "2026-01-02T04:05:00.000Z",
    };
    await open(
      "backups/",
      (route, path) =>
        route.fulfill({
          json:
            path === "/backups/status"
              ? {
                  ...(management[path] as object),
                  automaticVerification: "waiting",
                  latestVerification,
                }
              : {
                  ...inventory,
                  latestVerification,
                  proposedPlan,
                  previewToken: "preview",
                },
        }),
      locale,
    );
    await page.locator("#retention-edit").click();
    await page.locator('#retention-form [name="maxGenerations"]').fill("3");
    await page.locator('#retention-form button[type="submit"]').click();
    const preview = page.locator("#retention-preview");
    await preview.waitFor();
    const t = adminCatalog(locale);
    expect(
      await preview.locator(".backup-limits thead th").allTextContents(),
    ).toEqual([t.backupLimit, t.currentValue, t.newValue]);
    expect(await preview.locator("tbody td").allTextContents()).toEqual([
      "30",
      "30",
      "30",
      "3",
      "1 MiB",
      "1 MiB",
    ]);
    expect(await preview.locator("h3 + p").allTextContents()).toEqual([
      locale === "ja" ? "1件 (2 KiB)" : "1 (2 KiB)",
      locale === "ja" ? "3件 (6 KiB)" : "3 (6 KiB)",
    ]);
    expect(await preview.locator(".warning").allTextContents()).toEqual([
      t.retentionImmediateDeletion,
    ]);
    expect(await page.locator("#retention-confirm.danger").textContent()).toBe(
      t.backupDelete.replace("{count}", "1"),
    );
    expect(
      await preview.locator("ul.attributes").first().locator("time").count(),
    ).toBe(1);
    expect(
      await preview.locator("ul.attributes").last().locator("time").count(),
    ).toBe(3);
    expect(await preview.locator("h3").allTextContents()).toEqual([
      t.backupToDelete,
      t.backupToKeep,
    ]);
    expect([t.backupToDelete, t.backupToKeep]).toEqual(
      locale === "ja"
        ? ["削除されるバックアップ", "残るバックアップ"]
        : ["Backups to delete", "Backups to keep"],
    );
    expect(await preview.textContent()).not.toContain(".tar.age");
    expect(await preview.innerText()).not.toMatch(/UTC|GMT|\d{2}:\d{2}:\d{2}/);
    expect(await page.locator("dialog[open] .tz").count()).toBe(1);
    for (const width of [1280, 1920, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(page.locator("dialog[open]"));
      for (const value of await preview
        .locator(".attributes :is(time, .r)")
        .all())
        await checkSingleLine(value);
      expect(
        await preview.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      if (process.env.CI)
        await annotate(`backup-preview-${locale}-${width}`, {
          body: await page.screenshot({ fullPage: true }),
          contentType: "image/png",
        });
    }
  });
  it(`shows automatic verification and off-host custody in ${locale}`, async ({
    annotate,
  }) => {
    const t = adminCatalog(locale);
    const idle = { active: "inactive", result: "success" };
    const state: Record<string, unknown> = {
      backup: idle,
      verification: idle,
      latestVerification: null,
      nextRuns: { verification: null },
    };
    const inventory = backupInventory(3);
    const plan = {
      ...inventory.plan,
      delete: [backupName(1)],
      deletedBytes: 2048,
      protected: [backupName(3), backupName(2)],
    };
    const previous = {
      archive: backupName(2),
      verifiedAt: "2026-01-02T04:05:00.000Z",
    };
    state.latestVerification = previous;
    await open(
      "backups/",
      (route, path) =>
        route.fulfill({
          json:
            path === "/backups/status"
              ? state
              : {
                  ...inventory,
                  plan,
                  latestVerification: state.latestVerification,
                },
        }),
      locale,
    );
    const panel = page.locator("#backup-state");
    async function capture(name: string, text: string) {
      await panel.getByText(text, { exact: true }).first().waitFor();
      const list = panel.locator("#stored-backups");
      expect(await list.locator("th").count()).toBe(3);
      expect(await list.textContent()).not.toContain(".tar.age");
      expect(await list.locator("tbody tr").last().innerText()).toContain(
        t.backupWillDelete,
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      if (
        text === t.backupVerificationWaiting ||
        text === t.backupChecking ||
        text === t.backupVerificationUnknown
      ) {
        expect(
          await panel
            .locator(
              '.head [data-icon="failure"], .head [data-icon="warning"], .head [data-icon="partial"]',
            )
            .count(),
        ).toBe(0);
      }
      if (process.env.CI)
        await annotate(`backups-${locale}-${name}`, {
          body: await page.screenshot({ fullPage: true }),
          contentType: "image/png",
        });
    }
    await capture("before-legacy-response", t.notScheduled);
    state.automaticVerification = "after_backup";
    await refresh();
    await capture("after", t.backupAutomatic);
    const overview = panel.locator("#retention-summary section").first();
    expect(await overview.locator("dt").allTextContents()).toContain(
      t.nextBackupVerification,
    );
    expect(
      await overview
        .locator("time + strong")
        .evaluate((el) => parseFloat(getComputedStyle(el).marginInlineStart)),
    ).toBeGreaterThan(0);
    state.nextRuns = { verification: "waiting" };
    state.verification = { active: "failed", result: "timeout" };
    await refresh();
    await capture("queued", t.backupVerificationWaiting);
    expect(await panel.innerText()).not.toContain(t.backupVerifyTimeout);
    state.nextRuns = { verification: null };
    state.verification = idle;
    await refresh();
    await capture("scheduled", t.backupAutomatic);
    const scheduledCheck = "2030-02-01T02:03:04.000Z";
    state.nextRuns = { verification: scheduledCheck };
    await refresh();
    const verificationTime = overview.locator(
      `dd time[datetime="${scheduledCheck}"]`,
    );
    await verificationTime.waitFor();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await overview.locator("dt").allTextContents()).toContain(
        t.backupVerificationMode,
      );
      expect(
        await verificationTime.evaluate(
          (el) => el.closest("dd")?.previousElementSibling?.textContent,
        ),
      ).toBe(t.nextBackupVerification);
      expect(
        await overview
          .locator("dd")
          .filter({ hasText: t.backupAutomatic })
          .locator("time")
          .count(),
      ).toBe(0);
    }
    state.nextRuns = { verification: null };
    state.automaticVerification = "waiting";
    await refresh();
    await capture("waiting", t.backupVerificationWaiting);
    for (const width of [1920, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await capture(String(width), t.backupVerificationWaiting);
    }
    const rows = panel.locator("#stored-backups tbody tr");
    expect(await rows.nth(1).innerText()).toContain(t.backupKeepVerified);
    expect(await rows.first().locator("td").last().textContent()).toBe(
      t.backupVerificationWaiting,
    );
    const buttons = panel.locator(".head .actions");
    const beforeFailure = await buttons.boundingBox();
    state.verification = { active: "activating", result: "success" };
    state.automaticVerification = "after_backup";
    await refresh();
    await capture("running", t.backupChecking);
    state.verification = idle;
    state.automaticVerification = "waiting";
    state.backup = { active: "failed", result: "exit-code" };
    state.backupFailure = "other";
    inventory.lastRun.status = "failed";
    await refresh();
    await capture("cleanup-failed", t.backupFailureOther);
    expect(await panel.innerText()).toContain(t.backupVerificationWaiting);
    expect(await panel.innerText()).not.toContain(t.backupPreviousFailure);
    expect(await panel.innerText()).not.toContain(t.backupCheckFailed);
    state.backup = idle;
    delete state.backupFailure;
    inventory.lastRun.status = "succeeded";
    state.automaticVerification = "after_backup";
    state.latestVerification = {
      archive: backupName(3),
      verifiedAt: "2026-01-30T04:05:00.000Z",
    };
    state.verificationOutcome = "failed";
    await refresh();
    await capture("failed", t.backupCheckFailed);
    expect(await rows.first().locator("td").last().textContent()).toBe(
      t.backupVerificationFailed,
    );
    expect(await buttons.boundingBox()).toMatchObject({
      x: beforeFailure?.x,
      y: beforeFailure?.y,
    });
    expect(
      await panel.locator(".head time").evaluate((el) => {
        const badge = el.closest(".counts")?.querySelector(".state");
        return (
          !!badge &&
          el.getBoundingClientRect().top >=
            badge.getBoundingClientRect().bottom - 1
        );
      }),
    ).toBe(true);
    expect(await panel.locator(".head time").getAttribute("datetime")).toBe(
      "2026-01-03T03:04:05.000Z",
    );
    expect(await rows.first().innerText()).not.toContain(t.backupKeepVerified);
    expect(await panel.innerText()).not.toContain(t.backupNotVerified);
    expect(await panel.innerText()).not.toContain(t.latestVerified);
    state.automaticVerification = "unknown";
    delete state.verificationOutcome;
    await refresh();
    await capture("old-policy", t.backupVerificationUnknown);
    expect(await panel.innerText()).not.toContain(t.lastVerification);
    expect(await panel.innerText()).not.toContain(t.latestVerified);
    expect(await panel.innerText()).not.toContain(t.backupCheckFailed);
    expect(await panel.innerText()).not.toContain(t.notScheduled);
    expect(await panel.locator("[data-backup=verify]").isEnabled()).toBe(true);
    state.automaticVerification = "no_key";
    await refresh();
    await capture("no-key", t.backupNoKey);
    expect(await panel.innerText()).not.toContain(t.backupNotVerified);
    expect(await panel.locator("[data-backup=verify]").isDisabled()).toBe(true);
    expect(await panel.locator("[data-backup=create]").isEnabled()).toBe(true);
    state.automaticVerification = "waiting";
    state.verification = { active: "failed", result: "timeout" };
    await refresh();
    await capture("key-returned", t.backupVerificationWaiting);
    expect(await panel.innerText()).not.toContain(t.backupNoKey);
    expect(await panel.innerText()).not.toContain(t.backupVerifyTimeout);
    expect(await panel.locator("[data-backup=verify]").isEnabled()).toBe(true);
    state.automaticVerification = "after_backup";
    state.verificationOutcome = "succeeded";
    state.latestVerification = {
      archive: backupName(3),
      verifiedAt: "2026-01-30T04:05:00.000Z",
    };
    await refresh();
    await capture("verified", t.latestVerified);
    await expect
      .poll(() => rows.first().innerText())
      .toContain(t.backupKeepVerified);
    await page.setViewportSize({ width: 390, height: 844 });
    await capture("phone-verified", t.latestVerified);
    expect(await rows.first().innerText()).toContain(t.backupKeepVerified);
    state.automaticVerification = "waiting";
    delete state.verificationOutcome;
    await refresh();
    await capture("phone-waiting", t.backupVerificationWaiting);
    state.automaticVerification = "after_backup";
    state.verification = { active: "activating", result: "success" };
    delete state.verificationOutcome;
    await refresh();
    await capture("phone-running", t.backupChecking);
    expect(await panel.innerText()).not.toContain(t.latestVerified);
    state.verification = { active: "failed", result: "exit-code" };
    state.verificationOutcome = "failed";
    await refresh();
    await capture("phone-failed", t.backupCheckFailed);
    expect(await rows.first().innerText()).toContain(
      t.backupVerificationFailed,
    );
    expect(
      await buttons.evaluate(
        (el) =>
          el.getBoundingClientRect().left ===
          el.parentElement?.getBoundingClientRect().left,
      ),
    ).toBe(true);
    delete state.verificationOutcome;
    state.automaticVerification = "unknown";
    await refresh();
    await capture("phone-old-policy", t.backupVerificationUnknown);
    expect(await panel.innerText()).not.toContain(t.latestVerified);
    expect(await panel.innerText()).not.toContain(t.backupCheckFailed);
    state.automaticVerification = "disabled";
    await refresh();
    await capture("phone-disabled", t.disabled);
    expect(await panel.innerText()).not.toContain(t.backupCheckFailed);
    expect(await panel.locator("[data-backup=verify]").isEnabled()).toBe(true);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
    expect(await panel.innerText()).not.toContain(t.backupNoKey);
  });
}

it("shows the current cleanup and keeps the newly revealed row focused as backups arrive", async () => {
  let days = 23;
  let required = false;
  await open("backups/", (route, path) =>
    route.fulfill({
      json:
        path === "/backups/retention"
          ? { ...backupInventory(days), confirmationRequired: required }
          : management[path],
    }),
  );
  const list = page.locator("#stored-backups");
  const rows = list.locator("tbody tr");
  const more = list.getByRole("button", { name: labels.backupShowMore });
  await more.waitFor();
  expect(await rows.count()).toBe(20);
  expect(await rows.first().locator("time").getAttribute("datetime")).toBe(
    "2026-01-23T03:04:05.000Z",
  );
  expect(await rows.last().locator("time").getAttribute("datetime")).toBe(
    "2026-01-04T03:04:05.000Z",
  );
  expect(await list.locator("details,code,[data-copy-backup]").count()).toBe(0);
  expect(await list.innerText()).not.toContain(".tar.age");
  const summary = page.locator("#retention-summary");
  expect(await summary.innerText()).toContain(labels.retentionNoDeletions);
  expect(await summary.innerText()).toContain(
    labels.retentionNoDeletedArchives,
  );
  expect(await summary.innerText()).not.toContain(labels.backupSpaceRisk);
  expect(
    await summary.locator("tbody td:last-child").allTextContents(),
  ).toEqual(["15", "30", "1 MiB"]);
  await more.click();
  expect(await rows.count()).toBe(23);
  expect(await more.isVisible()).toBe(false);
  const row = list.locator('tr:has(time[datetime="2026-01-03T03:04:05.000Z"])');
  expect(await row.evaluate((el) => document.activeElement === el)).toBe(true);
  days++;
  required = true;
  await refresh();
  const warning = page.getByText(labels.retentionReview, { exact: true });
  await warning.waitFor();
  expect(await rows.count()).toBe(24);
  expect(await row.evaluate((el) => document.activeElement === el)).toBe(true);
  required = false;
  await refresh();
  await warning.waitFor({ state: "hidden" });
  expect(await row.isVisible()).toBe(true);
  expect(await summary.innerText()).toContain(labels.backupCleanupWhen);
  await page.setViewportSize({ width: 320, height: 780 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(await row.locator("time").isVisible()).toBe(true);
  expect(await row.innerText()).toContain("2 KiB");
  expect(await page.locator("#error").innerText()).not.toContain(".tar.age");
});

it("distinguishes idle, running and failed backups from a successful check", async () => {
  const inventory = backupInventory(3);
  const idle = { active: "inactive", result: "success" };
  const state = {
    backup: idle,
    verification: idle,
    nextRuns: { backup: "2030-01-01T02:27:43.000Z" },
    latestVerification: {
      archive: backupName(3),
      verifiedAt: "2026-01-03T03:12:00.000Z",
    },
  };
  await open("backups/", (route, path) =>
    route.fulfill({
      json: path === "/backups/status" ? state : inventory,
    }),
  );
  const panel = page.locator("#backups-content");
  const create = panel.locator("[data-backup=create]");
  const verify = panel.locator("[data-backup=verify]");
  await panel.getByText(labels.latestVerified, { exact: true }).waitFor();
  expect(await panel.innerText()).not.toMatch(/Idle|Waiting|\.tar\.age/);
  expect(await panel.locator(".head .state").count()).toBe(1);
  const newest = panel.locator("#stored-backups tbody tr").first();
  expect(await newest.innerText()).not.toContain(
    labels.retentionLatestLocalBackup,
  );
  expect(await newest.innerText()).toContain(labels.backupKeepVerified);
  for (const button of [create, verify]) {
    await button.click();
    const dialog = page.locator("dialog[open]");
    expect(await dialog.locator("time").getAttribute("datetime")).toBe(
      "2026-01-03T03:04:05.000Z",
    );
    expect(await dialog.innerText()).toContain("2 KiB");
    expect(await dialog.innerText()).not.toContain(".tar.age");
    expect(await dialog.textContent()).not.toContain(backupName(3));
    await dialog.locator("[data-dialog-cancel]").click();
    await expect
      .poll(() => button.evaluate((el) => document.activeElement === el))
      .toBe(true);
  }
  state.backup = { active: "activating", result: "success" };
  const scheduled = panel.locator('time[datetime="2030-01-01T02:27:43.000Z"]');
  expect(await scheduled.count()).toBe(1);
  state.nextRuns.backup = "waiting";
  await refresh();
  await panel.getByText(labels.workWaiting, { exact: true }).waitFor();
  expect(await scheduled.count()).toBe(0);
  expect(await panel.innerText()).not.toContain(labels.backupCreating);
  state.nextRuns.backup = "2030-01-02T02:27:43.000Z";
  await refresh();
  await panel.getByText(labels.backupCreating, { exact: true }).waitFor();
  expect(await panel.innerText()).toContain(labels.progressContinues);
  expect(await panel.innerText()).not.toContain("Status checked at");
  for (const button of [create, verify, panel.locator("#retention-edit")])
    expect(await button.isDisabled()).toBe(true);
  state.backup = { active: "failed", result: "exit-code" };
  inventory.lastRun.status = "failed";
  inventory.freeBytes = 2047;
  await refresh();
  await panel.getByText(labels.backupSpaceRisk, { exact: true }).waitFor();
  await checkScreenSpacing(page);
  await panel.getByText(labels.backupCreateFailed, { exact: false }).waitFor();
  expect(await panel.innerText()).toContain("Last cleanup failed at");
  expect(await panel.innerText()).not.toContain(
    labels.retentionSavedPruneFailed,
  );
  expect(await panel.innerText()).not.toContain(labels.progressContinues);
  expect(await create.isEnabled()).toBe(true);
  expect(await verify.isEnabled()).toBe(true);
});

it.each(["ja", "en"] as const)(
  "separates toolchain results and check times in %s",
  async (locale) => {
    const t = adminCatalog(locale);
    const checkedAt = "2026-12-03T12:00:00.000Z";
    await open(
      "updates/",
      (route) =>
        route.fulfill({
          json: {
            ...updateState,
            toolchain: {
              node: { version: "22" },
              update: {
                status: "failed",
                checkedAt,
                error: "secret-raw-error",
                reason: "secret-reason",
                log: "secret-log",
                id: "secret-id",
              },
            },
          },
        }),
      locale,
    );
    const fields = page
      .locator("#update-info dl")
      .filter({ has: page.locator(`time[datetime="${checkedAt}"]`) });
    await fields.waitFor();
    const panel = page.locator("#update-toolchain");
    expect(await panel.innerText()).toContain(t.runtimeCheckLogs);
    expect(await panel.textContent()).not.toContain("secret-");
    expect(await panel.innerText()).not.toContain(t.runtimeRestored);
    expect(await panel.locator("code").allTextContents()).toEqual([
      "latex-renderer-host-runtime-refresh.service",
      "latex-renderer-host-runtime-recovery.service",
    ]);
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(panel);
      await checkSingleLine(fields.locator("time"));
      expect(await fields.locator("dt").allTextContents()).toEqual([
        t.result,
        t.checkedAt,
      ]);
      expect(await fields.locator("dd").first().innerText()).toBe(t.failed);
      expect(
        await fields.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    }
  },
);

it("distinguishes restoration from current compatibility and unknown outcomes", async () => {
  const update = { status: "applied", checkedAt: "2026-12-03T12:00:00.000Z" };
  const node = { version: "26.13.0", compatible: true };
  const apt = {
    status: "current",
    nodeVersion: "26.13.0",
    corepackVersion: "0.36.0",
  };
  await open("updates/", (route) =>
    route.fulfill({
      json: {
        ...updateState,
        toolchain: { node, apt, corepack: { version: "0.36.0" }, update },
      },
    }),
  );
  const panel = page.locator("#update-toolchain");
  await panel.locator("summary").click();
  expect(await panel.innerText()).toContain(labels.completedSuccessfully);
  expect(await panel.innerText()).not.toContain(labels.runtimeCheckLogs);
  await panel.locator("summary").click();
  update.status = "rolled-back";
  await refresh();
  await panel.getByText(labels.runtimeRestored).waitFor();
  expect(await panel.innerText()).toContain(labels.runtimeCheckLogs);
  expect(await panel.innerText()).toContain(labels.failed);
  expect(await panel.innerText()).not.toContain(labels.runtimeIncompatible);
  await panel.locator("summary").click();
  await refresh();
  await expect.poll(() => panel.getAttribute("open")).toBeNull();
  update.status = "secret-future-status";
  apt.status = "incompatible";
  apt.nodeVersion = "24.12.0";
  await page.reload();
  await panel.getByText(labels.runtimeIncompatible).waitFor();
  expect(await panel.locator(".state").innerText()).toBe(labels.unknown);
  expect(await panel.textContent()).not.toContain("secret-");
  expect(await panel.innerText()).not.toContain(labels.runtimeCheckLogs);
  node.compatible = false;
  node.version = "22.0.0";
  await page.reload();
  await panel.getByText(labels.runtimeUnsupportedNode).waitFor();
  expect(await panel.innerText()).toContain("22.0.0");
});

it("requires review when the saved policy changed and keeps both fields", async () => {
  let mode = "notify";
  const writes: unknown[] = [];
  await open("updates/", (route, path) => {
    if (path === "/updates/policy") {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { channel: "stable", mode } });
    }
    return route.fulfill({
      json: { ...updateState, policy: { channel: "stable", mode } },
    });
  });
  await page.locator("#update-policy").click();
  const form = page.locator("#update-policy-form");
  await form.locator("select").selectOption("automatic");
  await form.locator("textarea").fill("Keep");
  mode = "automatic";
  await refresh();
  await form.getByText(labels.managementChanged).waitFor();
  const submit = form.locator("[type=submit]");
  expect(await submit.isDisabled()).toBe(true);
  await form.evaluate((node: HTMLFormElement) => node.requestSubmit());
  await form.locator("[data-review]").click();
  expect(writes).toEqual([]);
  await submit.click();
  await form.waitFor({ state: "hidden" });
  expect(writes).toEqual([
    { channel: "stable", mode: "automatic", reason: "Keep" },
  ]);
});

it("syncs the TeX controls until a draft is edited, including typing before blur", async () => {
  let desired = {
    selector: { mode: "latest", value: "" },
    languages: ["english"],
  };
  await open("tex-environment/", (route, path) =>
    route.fulfill({
      json: path.endsWith("/languages")
        ? { items: [{ id: "english" }, { id: "japanese" }] }
        : path.endsWith("/state")
          ? { desired }
          : {},
    }),
  );
  const mode = page.locator("#tex-image-mode"),
    value = page.locator("#tex-image-value");
  await mode.waitFor();
  desired = {
    selector: { mode: "date", value: "2026-10-20" },
    languages: ["japanese"],
  };
  await refresh();
  await expect.poll(() => mode.inputValue()).toBe("date");
  expect(await value.inputValue()).toBe("2026-10-20");
  expect(await page.locator("[value=japanese]").isChecked()).toBe(true);
  expect(await page.locator("[value=english]").isChecked()).toBe(false);
  await value.fill("2026-10-21");
  desired = { selector: { mode: "weekly", value: "2026-W44" }, languages: [] };
  await refresh();
  await page.locator("#tex-changed").waitFor();
  expect(await value.inputValue()).toBe("2026-10-21");
  expect(await page.locator("#tex-apply").isDisabled()).toBe(true);
  await page.locator("#tex-changed a").click();
  await expect.poll(() => mode.inputValue()).toBe("weekly");
  expect(await page.locator("#tex-apply").isEnabled()).toBe(true);
});

it("changes from standby to a stale measurement warning when work arrives", async () => {
  const now = Date.now();
  const monitor = createResourceMonitor({
    now: () => now,
    read: () => hostResources(2 ** 31),
    limits: () => ({ memory: 10, io: 50 }),
  });
  const admission = admissionStatus(
    {
      ...monitor.assess({ memoryBytes: 2 ** 30 }),
      blockedSince: null,
      findings: [
        { code: "start_memory_below_render_limit", severity: "warning" },
      ],
    },
    now + 180000,
  );
  const idle = { state: "idle" };
  let count = 0;
  await open("system/", (route, path) =>
    route.fulfill({
      json:
        path === "/system/status"
          ? {
              ...system,
              jobs: [{ status: "queued", count }],
              rendering: { ...idle, operational: true, admission },
              health: {
                api: { state: "running" },
                authentication: { state: "running" },
                worker: idle,
                docker: { state: "unverified" },
                jobIntake: { state: "accepting" },
                renderStart: idle,
                metrics: { enabled: false },
              },
            }
          : management[path],
    }),
  );
  await page.locator("#overview [data-healthy]").waitFor();
  const storage = page.locator("#storage");
  await storage.getByText(labels.resourceRemeasure, { exact: false }).waitFor();
  expect(await storage.locator(".warning").count()).toBe(0);
  const unsupported = storage
    .locator("tr")
    .filter({ hasText: labels.resourceContainerLimit });
  expect(await unsupported.count()).toBe(0);
  expect(await storage.innerText()).not.toMatch(/PSI|≥|—/);
  expect(await storage.innerText()).toContain("At least 1 GiB");
  expect(await storage.innerText()).toContain("Below 10%");
  const services = page
    .locator("#overview [data-service-list] summary")
    .first();
  expect(await services.innerText()).toContain(labels.serviceStandby);
  expect(await services.innerText()).not.toContain(
    labels.standbyStartsOnRequest,
  );
  const condition = storage.locator("td.named").nth(1);
  expect(await condition.getAttribute("data-label")).toBe(
    labels.resourceCondition,
  );
  expect(await condition.innerText()).toContain("At least 1 GiB");
  expect(
    await condition.evaluate(
      (cell) => getComputedStyle(cell, "::before").content,
    ),
  ).not.toBe("none");
  const counts = services.locator("span");
  expect(
    await counts.evaluateAll((items) => {
      const [first, second] = items.map((item) => item.getBoundingClientRect());
      return (
        first &&
        second &&
        (second.top >= first.bottom || second.left - first.right >= 8)
      );
    }),
  ).toBe(true);
  const reading = storage.locator("td.named").first();
  expect(await reading.getAttribute("data-label")).toBe(
    labels.resourceLastReading,
  );
  expect(
    await reading.evaluate(
      (cell) => getComputedStyle(cell, "::before").content,
    ),
  ).not.toBe("none");
  expect(await storage.locator("time").getAttribute("datetime")).toBe(
    admission?.checkedAt,
  );
  const start = page
    .locator("#overview .health tr")
    .filter({ hasText: labels.healthRenderStart });
  expect(await start.innerText()).toContain(
    "Resources are measured when the next render starts.",
  );
  expect(await services.textContent()).toContain(
    labels.serviceStandby + "\u00a01",
  );
  count = 1;
  await refresh();
  await page
    .locator(".lead-state")
    .getByText(labels.resourceQueuedStale, { exact: false })
    .waitFor();
  expect(await storage.innerText()).toContain(labels.resourceRemeasure);
  expect(await storage.innerText()).not.toContain(labels.resourceNotCurrent);
  expect(await start.innerText()).toContain(labels.healthWaiting);
  expect(await start.innerText()).not.toContain(labels.healthUnverified);
  expect(await start.innerText()).not.toContain(labels.healthIdle);
  expect(await page.locator(".lead-state").innerText()).toContain(
    "A render is queued but has not started. Check the Worker logs.",
  );
  count = 0;
  await refresh();
  await page.locator("#overview [data-healthy]").waitFor();
  expect(await start.innerText()).toContain(labels.healthIdle);
});

it.each(["en", "ja"] as const)(
  "offers pause and resumes an existing drain in %s",
  async (locale) => {
    const t = adminCatalog(locale);
    const checkedAt = "2026-12-03T12:00:00.000Z";
    const health = runningHealth();
    let worker = "running";
    const writes: string[] = [];
    await open(
      "system/",
      (route, path) => {
        if (route.request().method() === "POST") {
          writes.push(path);
          worker = "running";
          return route.fulfill({ json: { worker } });
        }
        return route.fulfill({
          json:
            path === "/system/status"
              ? {
                  ...system,
                  worker,
                  health: {
                    ...health,
                    jobIntake: { ...health.jobIntake, checkedAt },
                  },
                }
              : management[path],
        });
      },
      locale,
    );
    const actions = page
      .locator(".ops li")
      .filter({ has: page.locator("[data-worker=pause]") });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await actions.innerText()).toContain(t.pauseHelp);
      const reading = page.locator(
        `table.health td:has(time[datetime="${checkedAt}"])`,
      );
      expect(await reading.getAttribute("data-label")).toBe(t.checkedAt);
      expect(await reading.locator(".state").count()).toBe(0);
      expect(await page.locator("[data-worker=drain]").count()).toBe(0);
      await actions.locator("[data-worker=pause]").click();
      const dialog = page.locator("dialog[open]");
      expect(await dialog.innerText()).toContain(
        t.confirmWorkerState.replace("{state}", t.paused),
      );
      expect(await dialog.innerText()).toContain(t.pauseHelp);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    }
    worker = "draining";
    await refresh();
    const resume = page.locator(".ops [data-worker=resume]");
    await resume.waitFor();
    expect(await page.locator("#content").innerText()).toContain(
      t.waitingForRunningJobsToFinish,
    );
    await resume.click();
    expect(await page.locator("dialog[open]").innerText()).toContain(
      t.confirmWorkerState.replace("{state}", t.running),
    );
    await page.locator('dialog[open] button[type="submit"]').click();
    await expect.poll(() => [...writes]).toEqual(["/worker/resume"]);
    await actions.waitFor();
  },
);

it("keeps open service rows in place and expands a closed list on failure", async () => {
  let failed = false;
  let httpOnly = false;
  const health = runningHealth();
  await open("system/", (route, path) =>
    route.fulfill({
      json:
        path === "/system/status"
          ? {
              ...system,
              health: {
                ...health,
                authentication:
                  failed && !httpOnly
                    ? { state: "failed" }
                    : health.authentication,
              },
              httpServices: {
                managed: true,
                services: [
                  { service: "web", state: failed ? "unavailable" : "running" },
                ],
              },
            }
          : management[path],
    }),
  );
  const services = page.locator("#overview details[data-service-list]");
  await services.locator("summary").waitFor();
  expect(await services.count()).toBe(1);
  const statusTable = page.locator("#overview table.health").first();
  expect(await statusTable.innerText()).toContain(labels.resourceNotMeasured);
  expect(
    await page
      .locator("#overview table.health")
      .getByText(labels.worker, { exact: true })
      .count(),
  ).toBe(1);
  expect(await services.locator("td.main").allTextContents()).not.toContain(
    labels.worker,
  );
  expect(
    await statusTable
      .locator("tbody tr")
      .nth(1)
      .locator("[data-icon=success]")
      .innerText(),
  ).toBe(labels.running);
  expect(await page.locator("#overview [data-healthy]").count()).toBe(1);
  expect(await services.locator("summary").textContent()).toContain(
    labels.running + "\u00a04",
  );
  await services.locator("summary").click();
  const row = services.locator("tbody tr").nth(1);
  const original = await row.elementHandle();
  failed = true;
  await refresh();
  await row.getByText(labels.failed).waitFor();
  await services
    .locator("td")
    .getByText(labels.unavailable, { exact: true })
    .waitFor();
  expect(
    await row.evaluate((node, previous) => node === previous, original),
  ).toBe(true);
  failed = false;
  await refresh();
  await row.getByText(labels.running).waitFor();
  expect(await page.locator("#overview details[open]").count()).toBe(1);
  await services.locator("summary").click();
  httpOnly = true;
  failed = true;
  await refresh();
  await services
    .locator("td")
    .getByText(labels.unavailable, { exact: true })
    .waitFor();
  for (const width of [1280, 1920, 2560]) {
    await page.setViewportSize({ width, height: 900 });
    const tables = page.locator("#overview table.health");
    expect(await tables.count()).toBe(2);
    const status = tables.first();
    expect(await status.locator("tbody tr").count()).toBe(5);
    expect(await status.innerText()).toContain(labels.maintenance);
    expect(await status.innerText()).toContain(labels.healthRenderStart);
    await checkValueColumn(tables.locator("tr > :first-child"));
  }
});

async function prepareBatch(renew: (route: Route) => Promise<void>, count = 1) {
  const batch = await openAdminBatch(browser, renew, count);
  page = batch.page;
  return batch.created;
}
it.each(["read", "renewal"])(
  "reports denied access from a job %s without spending the polling retry budget",
  async (stage) => {
    const created = await prepareBatch(
      (route) => route.fulfill({ status: 403, json: {} }),
      2,
    );
    await page.route(origin + "/api/v1/jobs/**", (route) =>
      route.fulfill({ status: stage === "read" ? 403 : 401, json: {} }),
    );
    await page.locator("#app-render-start").click();
    await page
      .locator('[data-connection="forbidden"]')
      .getByText(labels.dailyDenied)
      .waitFor();
    expect(await page.locator("[data-connection] a").count()).toBe(0);
    const resume = page.getByRole("button", { name: labels.resumeMonitoring });
    await expect.poll(() => resume.count()).toBe(2);
    await expect.poll(() => resume.first().isEnabled()).toBe(true);
    expect(await page.locator("#app-files").isEnabled()).toBe(true);
    await page.route(origin + "/api/v1/jobs/**", (route) =>
      batchStatus(route, "succeeded"),
    );
    await resume.first().click();
    await page
      .locator("#render-items")
      .getByText(labels.succeeded, { exact: true })
      .waitFor();
    expect(created()).toBe(2);
  },
);

it("resumes the same job on return from sign-in after the renewed bearer also got a 401", async () => {
  const created = await prepareBatch((route) =>
    route.fulfill({
      json: {
        jobId: new URL(route.request().url()).pathname.split("/").at(-2),
        jobTicket: "renewed-job-ticket",
        expiresAt,
      },
    }),
  );
  let signedIn = false;
  await page.route(origin + "/api/v1/jobs/**", (route) =>
    signedIn
      ? batchStatus(route, "succeeded")
      : route.fulfill({ status: 401, json: {} }),
  );
  await page.locator("#app-render-start").click();
  await page.locator('[data-connection="signed-out"] a').waitFor();
  signedIn = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect
    .poll(() => page.locator("#render-status").textContent())
    .toBe(labels.allProcessingFinished);
  expect(created()).toBe(1);
});

it.each(["access-ticket", "session", "profile"])(
  "aborts a hanging %s renewal and reads the next job in the same pass",
  async (stage) => {
    let renewing = false;
    function hang() {
      // Leave the intercepted request pending until the browser aborts it.
      renewing = true;
      return Promise.resolve();
    }
    await prepareBatch(
      (route) =>
        stage === "access-ticket"
          ? hang()
          : route.fulfill({
              status: 403,
              json: { error: { code: "CSRF_TOKEN_REQUIRED" } },
            }),
      2,
    );
    if (stage === "session") await page.route(origin + "/auth/session", hang);
    if (stage === "profile")
      await page.route(origin + "/admin/api/v1/me", hang);
    let first = "";
    await page.route(origin + "/api/v1/jobs/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      first ||= path;
      return path === first
        ? route.fulfill({ status: 401, json: {} })
        : batchStatus(route, "succeeded");
    });
    const timers = await holdLongTimers(page);
    await page.locator("#app-render-start").click();
    await expect.poll(() => renewing).toBe(true);
    await page
      .locator("#render-items code[title^=job_]")
      .nth(1)
      .waitFor({ state: "attached" });
    expect((await timers.delays()).at(-1)).toBe(30_000);
    await timers.endLast();
    await page
      .locator("#render-items")
      .getByText(labels.succeeded, { exact: true })
      .waitFor();
  },
);

it("keeps input rows short when a document has many TeX files", async () => {
  const chapters = Array.from(
    { length: 30 },
    (_, i) => `subjects/part-${i}.tex`,
  );
  const source = { status: "ready", size: 79_360, jobCount: 0 };
  await open("sources/", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            ...source,
            id: "source_" + "a".repeat(32),
            entrypoints: [...chapters, "main.tex"],
          },
          {
            ...source,
            id: "source_" + "b".repeat(32),
            entrypoints: ["report.tex"],
          },
        ].map((item) => ({ ...item, expires_at: "2026-12-05T01:14:00.000Z" })),
        nextCursor: null,
      },
    }),
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect
    .poll(() => page.locator("[data-row] .main a").allTextContents())
    .toEqual([
      labels.dailyMoreFiles
        .replace("{name}", "main.tex")
        .replace("{count}", "30"),
      "report.tex",
    ]);
  const heights = await page
    .locator("[data-row]")
    .evaluateAll((rows) =>
      rows.map((row) => row.getBoundingClientRect().height),
    );
  expect(heights[0]).toBe(heights[1]);
});

it("closes dialogs from outside but keeps edited forms, saving requests and drags", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await open("service-accounts/", async (route, path) => {
    if (route.request().method() === "PATCH") {
      await held;
      return route.fulfill({ json: account });
    }
    return route.fulfill({
      json: {
        items:
          path === "/users" ? [user] : path === "/api-keys" ? [key] : [account],
      },
    });
  });
  const dialog = page.locator("dialog[open]");
  const menu = page.locator("[data-row] summary").first();
  const outside = () => page.mouse.click(5, 5);

  await menu.click();
  await page.locator("[data-a-detail]").click();
  await dialog.waitFor();
  const box = await dialog.boundingBox();
  if (!box) throw new Error("Dialog has no box");
  // Selecting text can end outside. A press on the padding stays inside.
  await page.mouse.move(box.x + 40, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(5, 5);
  await page.mouse.up();
  await page.mouse.click(box.x + 4, box.y + 4);
  expect(await dialog.count()).toBe(1);
  await outside();
  await expect.poll(() => dialog.count()).toBe(0);

  const edit = async () => {
    await menu.click();
    await page.locator("[data-a-edit]").click();
    await dialog.waitFor();
  };
  await edit();
  await outside();
  await expect.poll(() => dialog.count()).toBe(0);
  await edit();
  const name = dialog.locator('[name="name"]');
  const original = await name.inputValue();
  await name.fill("Second");
  const question = page.locator(
    'dialog[open][aria-labelledby^="discard-title-"]',
  );
  for (const dismiss of [
    outside,
    () => page.keyboard.press("Escape"),
    () => dialog.locator(".dialog-close").click(),
  ]) {
    await dismiss();
    await question.waitFor();
    expect(await dialog.count()).toBe(2);
    await question.locator("button").first().click();
    await question.waitFor({ state: "detached" });
    expect(await name.inputValue()).toBe("Second");
  }
  await name.fill(original);
  await outside();
  await expect.poll(() => dialog.count()).toBe(0);

  await edit();
  await name.fill("Third");
  await dialog.locator("[data-dialog-cancel]").click();
  await question.locator(".danger").click();
  await expect.poll(() => dialog.count()).toBe(0);

  await edit();
  await name.fill("Fourth");
  await dialog.locator("button[type=submit]").click();
  await outside();
  await page.keyboard.press("Escape");
  expect(await dialog.count()).toBe(1);
  release();
  await expect.poll(() => dialog.count()).toBe(0);
});

it.each([721, 1024, 1920])(
  "keeps short table buttons and states on one line at %ipx",
  async (width) => {
    for (const [path, selector] of [
      ["settings/", ".list.set .act button"],
      ["service-accounts/", "[data-row] .state > span"],
    ] as const) {
      await open(path, (route, api) =>
        route.fulfill({
          json: management[api] ?? {
            items: api === "/users" ? [user] : [account],
          },
        }),
      );
      await page.setViewportSize({ width, height: 900 });
      const texts = page.locator(selector);
      await texts.first().waitFor();
      const lines = await texts.evaluateAll((items) =>
        items.map((item) => {
          // Japanese allows a break between any two characters.
          item.textContent = "編集";
          const range = document.createRange();
          range.selectNodeContents(item);
          return new Set(
            [...range.getClientRects()].map((rect) => Math.round(rect.top)),
          ).size;
        }),
      );
      expect(new Set(lines)).toEqual(new Set([1]));
      // afterEach closes the last page.
      if (path === "settings/") await page.close();
    }
  },
);

for (const [failure, failureLabel] of [
  ["conflict", labels.backupFailureConflict],
  ["data_growth", labels.backupFailureDataGrowth],
] as const) {
  it(`keeps the previous backup failure during the next run and drops it after success (${failure})`, async ({
    annotate,
  }) => {
    const idle = { active: "inactive", result: "success" };
    const nextBackupAt = "2030-01-01T02:27:43.000Z";
    const state = {
      backup: { active: "activating", result: "success" },
      verification: idle,
      latestVerification: null,
      backupFailure: failure,
      nextBackupAt,
      nextRuns: { backup: "waiting" },
    };
    await open("backups/", (route, path) =>
      route.fulfill({
        json: path === "/backups/status" ? state : backupInventory(2),
      }),
    );
    const panel = page.locator("#backup-state");
    await panel.getByText(labels.workWaiting, { exact: true }).waitFor();
    expect(await panel.innerText()).toContain(failureLabel);
    const scheduled = panel.locator(`time[datetime="${nextBackupAt}"]`);
    expect(await scheduled.count()).toBe(1);
    if (process.env.CI)
      await annotate("Previous failure and next automatic backup", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
    state.nextRuns.backup = nextBackupAt;
    await refresh();
    await panel.getByText(labels.backupCreating, { exact: true }).waitFor();
    expect(await panel.innerText()).toContain(failureLabel);
    expect(await scheduled.count()).toBe(1);
    state.backup = idle;
    await refresh();
    await expect
      .poll(() => panel.locator("[data-backup=create]").isEnabled())
      .toBe(true);
    expect(await panel.innerText()).not.toContain(failureLabel);
    expect(await scheduled.count()).toBe(1);
    await page.route("**/admin/api/v1/backups/status", (route) =>
      route.fulfill({
        status: 403,
        json: { error: { code: "OWNER_REQUIRED" } },
      }),
    );
    await refresh();
    await panel.waitFor({ state: "hidden" });
    expect(await scheduled.isVisible()).toBe(false);
  });
}
