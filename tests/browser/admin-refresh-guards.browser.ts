import type { Browser, Page, Route } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import {
  batchStatus,
  expiresAt,
  openAdminBatch,
} from "../helpers/admin-batch.js";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import {
  browserSettings,
  launchTestBrowser,
} from "../helpers/browser-engine.js";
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

async function open(
  path: string,
  api: (route: Route, path: string) => Promise<void> | undefined,
) {
  page = await openAdminPage(browser, "en", (route, path) =>
    api(route, path.slice("/admin/api/v1".length)),
  );
  await page.route(origin + "/auth/config", (route) =>
    route.fulfill({ json: { mode: "password" } }),
  );
  const url = new URL("/admin/" + path, origin);
  url.searchParams.set("locale", "en");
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
    const timers = await holdLongTimers(page);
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

it("opens the retention plan when confirmation becomes necessary and keeps it open", async () => {
  let required = false;
  await open("backups/", (route, path) =>
    route.fulfill({
      json:
        path === "/backups/retention"
          ? { ...(management[path] as object), confirmationRequired: required }
          : management[path],
    }),
  );
  const plan = page.locator("#retention-summary details");
  await plan.waitFor();
  expect(await plan.getAttribute("open")).toBeNull();
  required = true;
  await refresh();
  await page.locator("#retention-summary details[open]").waitFor();
  required = false;
  await refresh();
  await page
    .getByText(labels.retentionReview, { exact: true })
    .waitFor({ state: "hidden" });
  expect(await plan.getAttribute("open")).not.toBeNull();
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

it("keeps open service rows in place and expands a closed list on failure", async () => {
  let failed = false;
  const running = { state: "running" };
  await open("system/", (route, path) =>
    route.fulfill({
      json:
        path === "/system/status"
          ? {
              ...system,
              health: {
                api: running,
                authentication: failed ? { state: "failed" } : running,
                worker: running,
                docker: running,
                metrics: { enabled: false },
                jobIntake: { state: "accepting" },
                renderStart: { state: "ready" },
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
  const services = page.locator("#overview details");
  await services.first().locator("summary").click();
  const row = services.first().locator("tr").nth(1);
  const original = await row.elementHandle();
  failed = true;
  await refresh();
  await row.getByText(labels.failed).waitFor();
  await services.nth(1).getByText(labels.unavailable).waitFor();
  expect(
    await row.evaluate((node, previous) => node === previous, original),
  ).toBe(true);
  failed = false;
  await refresh();
  await row.getByText(labels.running).waitFor();
  expect(await page.locator("#overview details[open]").count()).toBe(2);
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
    await page.locator("#start-render").click();
    await page
      .locator('[data-connection="forbidden"]')
      .getByText(labels.dailyDenied)
      .waitFor();
    expect(await page.locator("[data-connection] a").count()).toBe(0);
    const resume = page.getByRole("button", { name: labels.resumeMonitoring });
    await expect.poll(() => resume.count()).toBe(2);
    await expect.poll(() => resume.first().isEnabled()).toBe(true);
    expect(await page.locator("#project-files").isEnabled()).toBe(true);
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
  await page.locator("#start-render").click();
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
    await page.locator("#start-render").click();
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
