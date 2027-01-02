import {
  admissionStatus,
  createResourceMonitor,
} from "../../deploy/scripts/host-resources.mjs";
import { hostResources } from "../helpers/host-resources.js";
import type { HealthComponents } from "../../deploy/scripts/worker-health.mjs";
import {
  checkSingleLine,
  checkStatusAlignment,
  checkTextReflow,
  checkValueColumn,
} from "../helpers/browser-layout.js";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Browser, Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import { openAdminPage } from "../helpers/admin-page.js";
import { launchTestBrowser } from "../helpers/browser-engine.js";

const api = "/admin/api/v1/notifications";
const path = "/admin/notifications/?locale=en";
const opened = "2026-12-04T10:00:00.000Z";
const seen = "2026-12-04T10:02:00.000Z";
const closed = "2026-12-04T11:00:00.000Z";
const labels = adminCatalog("en");
const causes = [
  ["update_failed", "critical", "/admin/updates/"],
  ["update_withheld", "warning", "/admin/updates/"],
  ["image_failed", "critical", "/admin/tex-environment/"],
  ["image_withheld", "warning", "/admin/tex-environment/"],
  ["security_fix_missing", "critical", "/admin/tex-environment/"],
  ["security_check_failed", "warning", "/admin/tex-environment/"],
  ["backup_failed", "critical", "/admin/backups/"],
  ["backup_stale", "warning", "/admin/backups/"],
  ["storage_low", "warning", "/admin/system/#storage"],
  ["worker_unavailable", "critical", "/admin/system/"],
  ["updater_unavailable", "critical", "/admin/updates/"],
] as const;
const fontCauses = [
  "font_update_available",
  "font_license_changed",
  "font_security_issue",
  "font_original_damaged",
  "font_compatibility_changed",
  "font_auto_update_failed",
  "font_auto_repair_failed",
  "font_unavailable",
] as const;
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

function refresh(page: Page) {
  return page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
}

function entryId(i: number) {
  return "2ef2f219-3037-4250-b33e-" + String(i).padStart(12, "0");
}

async function fixture(locale: "en" | "ja" = "en") {
  const state = {
    role: "owner",
    health: null as HealthComponents | null,
    admission: null as ReturnType<typeof admissionStatus>,
    writeEnabled: true,
    expired: false,
    failMark: false,
    includeHidden: false,
    delivery: [
      { channel: "webhook", enabled: true, failed: true, pending: 3 },
      { channel: "smtp", enabled: false, failed: false, pending: 0 },
    ],
    entries: causes.map<{
      id: string;
      cause:
        | (typeof causes)[number][0]
        | (typeof fontCauses)[number]
        | "backup_verification_failed";
      fontScope?: "shared" | "private";
      severity: (typeof causes)[number][1] | "info";
      openedAt: string;
      seenAt: string | null;
      closedAt: string | null;
    }>(([cause, severity], i) => ({
      id: entryId(i),
      cause,
      severity,
      openedAt: opened,
      seenAt: i === 1 ? seen : null,
      closedAt: i === 2 ? closed : null,
    })),
  };
  const reads: {
    query: string;
    tag: string | undefined;
    background: string | undefined;
  }[] = [];
  const writes: string[] = [];
  let version = 1;
  // WebKit rejects intercepted 304 responses. Serve list reads over the
  // page's own loopback origin so all engines exercise conditional HTTP.
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== api || request.method !== "GET") {
      response.writeHead(404).end();
      return;
    }
    const tag = request.headers["if-none-match"];
    reads.push({
      query: url.search,
      tag,
      background: request.headersDistinct["x-background-refresh"]?.[0],
    });
    if (state.expired) {
      response.writeHead(401).end();
      return;
    }
    const etag = `"v${version}"`;
    response.setHeader("ETag", etag);
    response.setHeader("Cache-Control", "private, no-store");
    if (tag === etag) {
      response.writeHead(304).end();
      return;
    }
    const items = state.entries.filter(
      (item) =>
        (state.includeHidden ||
          state.role === "owner" ||
          !item.cause.startsWith("backup_")) &&
        (url.searchParams.get("all") === "true" || !item.closedAt),
    );
    response.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        items,
        delivery: state.delivery,
      }),
    );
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
    throw new Error("Missing notification listener");
  const page = await openAdminPage(
    browser,
    locale,
    (route, endpoint) => {
      const req = route.request();
      if (endpoint === "/admin/api/v1/system/status")
        return route.fulfill({
          json: {
            writeEnabled: state.writeEnabled,
            worker: "running",
            maintenance: "normal",
            health: state.health,
            rendering: { admission: state.admission },
          },
        });
      if (endpoint === api) return route.continue();
      const item = state.entries.find(
        (entry) => endpoint === api + "/" + entry.id + "/seen",
      );
      if (item && req.method() === "POST") {
        writes.push(item.cause);
        if (state.failMark)
          return route.fulfill({
            status: 503,
            json: { error: { message: "Service unavailable" } },
          });
        item.seenAt = seen;
        version++;
        return route.fulfill({ json: item });
      }
    },
    {
      baseURL: `http://127.0.0.1:${address.port}`,
      viewport: { width: 1280, height: 850 },
    },
  );
  pages.push(page);
  page.setDefaultTimeout(6000);
  await page.route("**/admin/api/v1/me", (route) =>
    route.fulfill({
      json: { role: state.role, userId: "user_owner", displayLocale: locale },
    }),
  );
  return { page, state, reads, writes, changed: () => version++ };
}

it("shows delivery failures and queued counts only for owners", async () => {
  const { page, state } = await fixture();
  await page.goto(path);
  const status = page.locator("#delivery");
  await expect.poll(() => status.textContent()).toContain(labels.failed);
  expect(await status.textContent()).toContain(labels.queued + " 3");
  expect(await status.innerText()).toContain(labels.disabled);
  state.role = "admin";
  await page.reload();
  await page.locator("#notificationOpen").waitFor();
  expect(await status.count()).toBe(0);
});

const setupCommand = "sudo n624-latex server setup --web";

it("keeps delivery controls focused through queue changes and removes them on demotion", async () => {
  const { page, state, changed, writes } = await fixture();
  state.entries = [];
  const [webhook, smtp] = state.delivery;
  if (!webhook || !smtp) throw new Error("Missing delivery fixture");
  webhook.pending = 0;
  await page.goto(path);
  const panel = page.locator("#delivery");
  const rows = panel.getByRole("listitem");
  const summary = panel.locator("summary");
  const copy = panel.getByRole("button", { name: labels.copyCredential });
  await summary.waitFor();
  expect(await rows.first().innerText()).toContain(labels.enabled);
  expect(await rows.first().innerText()).toContain(labels.failed);
  expect(await rows.last().innerText()).toContain(labels.disabled);
  expect(await panel.innerText()).not.toMatch(/Queued|0/);
  expect(await panel.locator("code").isVisible()).toBe(false);
  expect(await copy.count()).toBe(0);

  await summary.press("Enter");
  await copy.waitFor();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: (text: string) => {
          document.body.dataset.copied = text;
          return Promise.resolve();
        },
      },
    });
  });
  await copy.press("Enter");
  expect(await page.locator("body").getAttribute("data-copied")).toBe(
    setupCommand,
  );
  smtp.pending = 1;
  changed();
  await refresh(page);
  await rows.last().getByText("Queued 1", { exact: true }).waitFor();
  expect(await rows.last().innerText()).toContain(labels.disabled);
  expect(await copy.evaluate((node) => node === document.activeElement)).toBe(
    true,
  );

  await summary.press("Enter");
  smtp.pending = 0;
  webhook.failed = false;
  changed();
  await refresh(page);
  await expect.poll(() => panel.innerText()).not.toContain(labels.failed);
  expect(await panel.innerText()).not.toContain(labels.queued);
  expect(await panel.locator("details[open]").count()).toBe(0);
  expect(
    await summary.evaluate((node) => node === document.activeElement),
  ).toBe(true);

  await summary.press("Enter");
  await copy.focus();
  state.role = "admin";
  await refresh(page);
  await expect.poll(() => panel.count()).toBe(0);
  await page.locator("#notificationOpen").waitFor();
  expect(await page.locator("#content").textContent()).not.toContain(
    setupCommand,
  );
  expect(writes).toEqual([]);
});

for (const locale of ["ja", "en"] as const) {
  it(`keeps the delivery command on one line on desktop and phone in ${locale}`, async ({
    annotate,
  }) => {
    const { page, state, changed } = await fixture();
    state.entries = [];
    const messages = adminCatalog(locale);
    await page.goto(`/admin/notifications/?locale=${locale}`);
    const panel = page.locator("#delivery");
    expect(await page.locator("#notificationOpen").innerText()).toBe(
      messages.noOpenNotifications,
    );
    expect(await page.locator("#notificationPast").count()).toBe(0);
    await panel.getByText(messages.deliverySetup, { exact: true }).click();
    await panel
      .getByRole("button", { name: messages.copyCredential })
      .waitFor();
    expect(await panel.locator("code").innerText()).toBe(setupCommand);
    expect(await panel.locator("p").innerText()).toBe(
      locale === "ja"
        ? "サーバーの端末で実行し、開いた設定画面で「通知の送信」を選びます。"
        : "Run this command in a terminal on the server. In the setup screen that opens, select “Notification delivery”.",
    );
    expect(await panel.locator("li strong").allTextContents()).toEqual([
      "Webhook",
      locale === "ja" ? "メール（SMTP）" : "Email (SMTP)",
    ]);
    expect(await panel.innerText()).toContain(
      locale === "ja" ? "送信待ち 3件" : "Queued 3",
    );
    const code = panel.locator("code");
    for (const width of [2560, 1920, 1280, 721, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await checkTextReflow(panel);
      if (width > 720) await checkValueColumn(panel.locator("li strong"));
      else {
        expect(
          await panel.locator("li").evaluateAll((rows) =>
            rows.every((row) => {
              const [name, state] = row.children;
              return (
                name &&
                state &&
                name.getBoundingClientRect().bottom <=
                  state.getBoundingClientRect().top
              );
            }),
          ),
        ).toBe(true);
      }
      const command = await code.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return {
          lines: new Set([...range.getClientRects()].map((rect) => rect.top))
            .size,
          overflow: node.scrollWidth - node.clientWidth,
          scroll: getComputedStyle(node).overflowX,
        };
      });
      expect(command.lines).toBe(1);
      expect(command.scroll).toBe("auto");
      if (width >= 390) expect(command.overflow).toBeLessThanOrEqual(1);
      if (process.env.CI && [1920, 1280, 390, 320].includes(width)) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await annotate(`Notification delivery ${locale} ${width}px`, {
          body: await page.screenshot({ fullPage: true }),
          contentType: "image/png",
        });
      }
    }
    // Enlarged text forces overflow even with narrow fallback fonts.
    await page.locator("#content").evaluate((node) => {
      node.style.setProperty("--font-sm", "1.25rem");
    });
    await code.focus();
    const offset = await code.evaluate((node) => {
      node.scrollLeft = node.scrollWidth;
      return node.scrollLeft;
    });
    expect(offset).toBeGreaterThan(0);
    await checkTextReflow(panel);
    const webhook = state.delivery[0];
    if (!webhook) throw new Error("Missing webhook");
    webhook.pending = 0;
    changed();
    await refresh(page);
    await expect
      .poll(() => panel.innerText())
      .not.toContain(locale === "ja" ? "送信待ち 3件" : "Queued 3");
    expect(
      await code.evaluate(
        (node) => node === document.activeElement && node.scrollLeft,
      ),
    ).toBe(offset);
    await page.keyboard.press("Tab");
    expect(await page.locator("[data-copy-delivery]:focus").count()).toBe(1);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: () => Promise.reject(new Error("Denied")) },
      });
    });
    await page.keyboard.press("Enter");
    await panel.locator('code[tabindex="0"]:focus').waitFor();
    expect(await page.evaluate(() => document.getSelection()?.toString())).toBe(
      setupCommand,
    );
  });
}

it("shows the open unseen count on other pages and reads history once on the notification page", async () => {
  const { page, reads, writes } = await fixture();
  await page.goto("/admin/docs/?locale=en");
  const link = page.locator('.side-nav a[href="/admin/notifications/"]');
  await expect.poll(() => link.locator("strong").textContent()).toBe("9");
  expect(reads[0]?.query).toBe("");
  await refresh(page);
  await expect.poll(() => reads.at(-1)?.tag).toBe('"v1"');
  const before = reads.length;
  await link.click();
  await page.locator("#content [data-seen]").first().waitFor();
  expect(reads.slice(before).map((read) => read.query)).toEqual(["?all=true"]);
  expect(await link.getAttribute("aria-current")).toBe("page");
  expect(await page.locator("#content h2").allTextContents()).toEqual([
    "Open (10)",
    "Resolved (1)",
    labels.delivery,
  ]);
  for (const [cause, severity, href] of causes) {
    const row = page.locator("#content li").filter({ hasText: labels[cause] });
    expect(await row.locator("a").getAttribute("href")).toBe(href);
    expect(await row.locator(".state").textContent()).toBe(
      severity === "critical"
        ? labels.notificationCritical
        : labels.notificationWarning,
    );
    expect(await row.locator("time").first().getAttribute("datetime")).toBe(
      cause === "update_withheld" ? seen : opened,
    );
  }
  expect(await page.locator("main .tz").count()).toBe(1);
  expect(
    await page.locator(".notification-dates").first().innerText(),
  ).not.toMatch(/UTC|\d{2}:\d{2}:\d{2}/);
  const past = page.locator('[aria-labelledby="notificationPast"]');
  expect(await past.locator("time").last().getAttribute("datetime")).toBe(
    closed,
  );
  expect(await page.locator("[data-seen]").count()).toBe(10);
  const details = past.getByRole("button", { name: labels.details });
  await details.press("Enter");
  await page.locator("dialog[open]").waitFor();
  expect(await page.locator("dialog .tz").count()).toBe(1);
  expect(await page.locator("dialog time").first().innerText()).not.toMatch(
    /UTC|\d{2}:\d{2}:\d{2}/,
  );
  expect(await page.locator("dialog pre").textContent()).toContain(
    "image_failed",
  );
  await page.keyboard.press("Escape");
  await expect
    .poll(() => details.evaluate((node) => node === document.activeElement))
    .toBe(true);
  expect(writes).toEqual([]);
  for (const width of [360, 721, 1101, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (width === 360) {
      await page.locator(".top .menu > summary").click();
      const phone = page.locator(".phone [data-notification-count] strong");
      await phone.waitFor();
      expect(await phone.textContent()).toBe("9");
      await page.keyboard.press("Escape");
    }
  }
});

it.each([0, 1, 11, 100])(
  "fits the German navigation label and %i unseen notifications on one line",
  async (count) => {
    const { page, state } = await fixture();
    const [entry] = state.entries;
    if (!entry) throw new Error("Missing notification fixture");
    state.entries = Array.from({ length: count }, (_, i) => ({
      ...entry,
      id: entryId(i),
    }));
    const de = adminCatalog("de");
    const link = page.locator('.side-nav a[href="/admin/notifications/"]');
    for (const view of ["docs", "notifications"]) {
      await page.goto(`/admin/${view}/?locale=de`);
      await expect
        .poll(() => link.locator("strong").textContent())
        .toBe(String(count));
      expect(await link.getAttribute("aria-current")).toBe(
        view === "notifications" ? "page" : null,
      );
      expect(await link.locator(".sr").textContent()).toBe(
        de.notificationUnseen,
      );
      if (count === 0) {
        expect(await link.locator("[data-notification-count]").isHidden()).toBe(
          true,
        );
        expect(await link.isVisible()).toBe(true);
        continue;
      }
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      for (const width of [1101, 1440]) {
        await page.setViewportSize({ width, height: 850 });
        const layout = await link.evaluate((row) => {
          const nav = row.closest("nav");
          const label = row.querySelector("span");
          const number = row.querySelector("strong");
          if (!nav || !label || !number)
            throw new Error("Missing notification navigation");
          const range = document.createRange();
          const line = (element: Element) => {
            range.selectNodeContents(element);
            const rects = range.getClientRects();
            if (rects.length !== 1)
              throw new Error(
                `Expected one visible line for ${element.textContent}`,
              );
            return range.getBoundingClientRect();
          };
          const text = line(label);
          const digits = line(number);
          return {
            label: label.textContent,
            beside:
              text.right < digits.left &&
              text.top < digits.bottom &&
              digits.top < text.bottom,
            inside: digits.right <= row.getBoundingClientRect().right,
            fits:
              row.scrollWidth <= row.clientWidth &&
              nav.scrollWidth <= nav.clientWidth,
          };
        });
        expect(layout).toEqual({
          label: de.notifications,
          beside: true,
          inside: true,
          fits: true,
        });
      }
    }
  },
);

it("keeps the issue open on a shared seen mark and follows conditional changes through resolution", async () => {
  const { page, state, reads, writes, changed } = await fixture();
  const [entry] = state.entries;
  if (!entry) throw new Error("Missing notification fixture");
  state.entries = [entry];
  await page.goto(path);
  const button = page.getByRole("button", { name: labels.notificationMark });
  await button.waitFor();
  const count = page.locator(".side-nav [data-notification-count] strong");
  expect(await count.textContent()).toBe("1");
  state.failMark = true;
  await button.click();
  await page.locator("#error").getByText("Service unavailable").waitFor();
  expect(await count.textContent()).toBe("1");
  state.failMark = false;
  await button.press("Enter");
  await page.locator(`time[datetime="${seen}"]`).waitFor();
  expect(writes).toEqual(["update_failed", "update_failed"]);
  expect(await count.textContent()).toBe("0");
  expect(await page.locator("[data-notification-count][hidden]").count()).toBe(
    2,
  );
  expect(await button.count()).toBe(0);
  expect(await page.locator("#notificationOpen").textContent()).toBe(
    "Open (1)",
  );
  expect(await page.locator("#notificationPast").count()).toBe(0);
  await expect.poll(() => reads.some((read) => read.tag === '"v1"')).toBe(true);
  expect(
    reads.every(
      (read) => read.query === "?all=true" && read.background === "1",
    ),
  ).toBe(true);
  entry.closedAt = closed;
  changed();
  await refresh(page);
  await page.locator(`time[datetime="${closed}"]`).waitFor();
  expect(await page.locator("#notificationOpen").textContent()).toBe(
    labels.noOpenNotifications,
  );
  expect(await page.locator("#notificationPast").textContent()).toBe(
    "Resolved (1)",
  );
  state.entries.unshift({
    ...entry,
    id: "ed30f875-b082-4422-9465-6635779e8b48",
    closedAt: null,
    seenAt: null,
  });
  changed();
  await refresh(page);
  await button.waitFor();
  expect(await count.textContent()).toBe("1");
});

it("removes owner data after a role change and hides seen controls when writes are off", async () => {
  const { page, state, reads, writes } = await fixture();
  await page.goto(path);
  const marks = page.getByRole("button", { name: labels.notificationMark });
  await marks.first().waitFor();
  expect(await page.locator('#content [href="/admin/backups/"]').count()).toBe(
    2,
  );
  state.writeEnabled = false;
  state.role = "admin";
  await Promise.all([
    page.waitForResponse("**/admin/api/v1/system/status"),
    refresh(page),
  ]);
  await expect
    .poll(() => page.locator("#notificationOpen").textContent())
    .toBe("Open (8)");
  expect(
    await page
      .locator(
        '#content [href="/admin/backups/"], [data-seen], [data-owner-only]:visible',
      )
      .count(),
  ).toBe(0);
  expect(
    await page
      .locator(".side-nav [data-notification-count] strong")
      .textContent(),
  ).toBe("7");
  state.writeEnabled = true;
  const before = reads.length;
  await refresh(page);
  // WebKit can report an unchanged read as 200, so check it on the server.
  await expect.poll(() => reads.slice(before).at(-1)?.tag).toBe('"v1"');
  // Seven unseen open entries and one unseen resolved entry remain visible.
  await expect.poll(() => marks.count()).toBe(8);
  expect(await page.locator('#content [href="/admin/backups/"]').count()).toBe(
    0,
  );
  expect(writes).toEqual([]);
});

it("clears private entries on expiry and uses the renewed session for the next mark", async () => {
  const { page, state } = await fixture();
  await page.goto(path);
  await page.locator("[data-seen]").first().waitFor();
  state.expired = true;
  await refresh(page);
  await page.locator('[data-connection="signed-out"] a').waitFor();
  expect(await page.locator("#content li").count()).toBe(0);
  expect(await page.locator("[data-notification-count]:visible").count()).toBe(
    0,
  );
  state.expired = false;
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { csrfToken: "renewed" } }),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const mark = page.locator("[data-seen]").first();
  await mark.waitFor();
  let csrf: string | undefined;
  await page.route("**/notifications/*/seen", (route) => {
    csrf = route.request().headers()["x-csrf-token"];
    return route.fulfill({ json: { ...state.entries[0], seenAt: seen } });
  });
  await mark.click();
  await expect.poll(() => csrf).toBe("renewed");
});

it("wraps long labels on a phone and opens the server storage section", async () => {
  const { page, state } = await fixture();
  state.role = "admin";
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto("/admin/notifications/?locale=de");
  const de = adminCatalog("de");
  await page
    .getByRole("heading", { name: de.notifications, exact: true })
    .waitFor();
  const row = page.locator("#content li").filter({ hasText: de.storage_low });
  await row.getByRole("button", { name: de.notificationMark }).waitFor();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await row.getByRole("link", { name: de.resourceFreeStorage }).click();
  await page.locator("#storage h2").waitFor();
  expect(new URL(page.url()).hash).toBe("#storage");
});

for (const [kind, locale] of [
  ["absent", "en"],
  ["empty", "en"],
  ["docker", "en"],
  ["data", "en"],
  ["docker", "ja"],
  ["data", "ja"],
] as const)
  it(`explains the storage notification with ${kind} readings in ${locale}`, async () => {
    const { page, state } = await fixture(locale);
    const messages = adminCatalog(locale);
    if (locale === "ja")
      await page.setViewportSize({ width: 390, height: 850 });
    state.role = "admin";
    state.health = {
      checkedAt: opened,
      api: { state: "running" },
      authentication: { state: "running" },
      worker: { state: "idle" },
      docker: { state: "unverified" },
      jobIntake: { state: "accepting" },
      renderStart: { state: "idle" },
      metrics: { enabled: false, access: "host-administrator" },
    };
    if (kind !== "absent") {
      const monitor = createResourceMonitor({
        read: () =>
          hostResources(2 ** 31, {
            storage:
              kind === "empty"
                ? []
                : [
                    {
                      roles: [kind === "docker" ? "docker" : "data"],
                      status: "ok",
                      totalBytes: 2 ** 33,
                      availableBytes: 2 ** 30,
                      availableInodes: null,
                      writable: true,
                    },
                  ],
          }),
        limits: () => ({ memory: 10, io: 50 }),
      });
      state.admission = admissionStatus({
        ...monitor.assess({
          memoryBytes: 1024,
          storage: {
            data: { bytes: 2 ** 29, inodes: 0 },
            docker: { bytes: 2 ** 29, inodes: 0 },
          },
        }),
        findings: [],
        blockedSince: null,
      });
    }
    await page.goto("/admin/notifications/?locale=" + locale);
    const notice = page
      .locator("#content li")
      .filter({ hasText: messages.storage_low });
    await notice
      .getByRole("link", { name: messages.resourceFreeStorage })
      .click();
    const section = page.locator("#storage");
    await section.waitFor();
    expect(new URL(page.url()).hash).toBe("#storage");
    const lead = page.locator("#overview .lead-state");
    expect(await lead.innerText()).not.toContain(messages.healthUnreadable);
    expect(await lead.innerText()).not.toContain(messages.needsAttention);
    expect(await section.innerText()).toContain(
      kind === "data"
        ? messages.storageAlertThreshold
        : messages.storageReadingMissing,
    );
    const hint = section.locator("p").first();
    expect(await hint.textContent()).not.toContain(
      kind === "data"
        ? messages.storageReadingMissing
        : messages.storageAlertThreshold,
    );
    if (kind === "data" && locale === "ja") {
      expect(
        await hint.evaluate(async (node) => {
          await document.fonts.ready;
          const range = document.createRange();
          range.selectNodeContents(node);
          return new Set(
            Array.from(range.getClientRects(), (rect) => Math.round(rect.top)),
          ).size;
        }),
      ).toBe(1);
    }
    if (kind === "docker") {
      expect(await section.innerText()).not.toContain(messages.resourceReady);
      expect(await lead.innerText()).toContain(messages.resourcePartial);
      expect(await hint.textContent()).toContain(
        locale === "ja"
          ? "データ保存先の空き容量の測定値がありません。"
          : "No free space reading is available for data storage.",
      );
      const docker = section.locator("tr").filter({ hasText: "Docker" });
      expect(await docker.innerText()).toContain("1 GiB");
      expect(await docker.innerText()).toContain("512 MiB");
      // A real health read failure takes priority over the missing data reading.
      state.health = null;
      await page.reload();
      await section.waitFor();
      expect(await lead.innerText()).toContain(messages.needsAttention);
      expect(await lead.innerText()).toContain(messages.healthUnreadable);
      expect(await section.innerText()).toContain(
        messages.storageReadingMissing,
      );
      expect(await section.innerText()).not.toContain(messages.resourceReady);
    }
    if (kind === "data") {
      const row = section
        .locator("tr")
        .filter({ hasText: messages.resourceFreeStorage });
      expect(await row.innerText()).toContain("1 GiB");
      expect(await row.innerText()).toContain("512 MiB");
      if (!state.admission) throw new Error("Missing storage measurement");
      state.admission = { ...state.admission, fresh: false };
      await page.reload();
      await section
        .getByText(messages.resourceRemeasure, { exact: false })
        .waitFor();
      expect(await section.innerText()).not.toContain(
        messages.resourceNotCurrent,
      );
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await checkTextReflow(section);
        await checkSingleLine(section.locator("time"));
      }
      if (!state.health) throw new Error("Missing health status");
      state.health = { ...state.health, renderStart: { state: "ready" } };
      await page.reload();
      const start = page
        .locator("#overview .health tr")
        .filter({ hasText: messages.healthRenderStart });
      expect(await start.innerText()).toContain(messages.resourceRemeasure);
      expect(await start.innerText()).not.toContain(
        messages.resourceNotCurrent,
      );
    }
  });

for (const locale of ["ja", "en"] as const) {
  it(`aligns open and resolved notifications in ${locale}`, async () => {
    const { page, state } = await fixture(locale);
    state.entries = state.entries.filter(
      (item) =>
        item.cause === "image_failed" || item.cause === "update_withheld",
    );
    for (const item of state.entries) item.seenAt = seen;
    await page.goto("/admin/notifications/?locale=" + locale);
    const rows = page.locator(".notification-entries > li");
    await rows.nth(1).waitFor();
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      for (const row of await rows.all()) {
        await checkTextReflow(row);
        await checkStatusAlignment(row, ":scope > strong");
        for (const time of await row.locator("time").all())
          await checkSingleLine(time);
      }
      const [open, past] = await rows.evaluateAll((items) =>
        items.map((item) =>
          Array.from(
            item.children,
            (field) => field.getBoundingClientRect().left,
          ),
        ),
      );
      expect(open).toHaveLength(4);
      expect(past).toEqual(open);
    }
    const past = rows.nth(1);
    expect(await past.locator("time").count()).toBe(3);
    await past.locator("[data-notification-details]").click();
    expect(await page.locator("dialog dl").innerText()).not.toContain(
      entryId(2),
    );
    expect(await page.locator("dialog pre").textContent()).toContain(
      entryId(2),
    );
  });

  it(`shows a separate verification incident in ${locale}`, async ({
    annotate,
  }) => {
    const { page, state, changed } = await fixture();
    const t = adminCatalog(locale);
    state.entries = state.entries.filter(
      (item) => item.cause === "backup_failed",
    );
    await page.goto("/admin/notifications/?locale=" + locale);
    await page
      .locator("#content")
      .getByText(t.backup_failed, { exact: true })
      .first()
      .waitFor();
    if (process.env.CI)
      await annotate(`notifications-${locale}-before`, {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
    const id = entryId(45);
    state.entries.push({
      id,
      cause: "backup_verification_failed",
      severity: "critical",
      openedAt: opened,
      seenAt: null,
      closedAt: null,
    });
    changed();
    await refresh(page);
    const row = page.locator("#entry-" + id);
    await row
      .getByText(t.backup_verification_failed, { exact: true })
      .waitFor();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await row.locator(":scope > strong + .state").innerText()).toBe(
        t.notificationCritical,
      );
      expect(
        await row.locator(":scope > .notification-dates time").count(),
      ).toBe(1);
      expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
        true,
      );
    }
    expect(await row.locator("a").getAttribute("href")).toBe("/admin/backups/");
    expect(await row.locator(`time[datetime="${opened}"]`).isVisible()).toBe(
      true,
    );
    expect(await row.textContent()).not.toContain(".tar.age");
    if (process.env.CI)
      await annotate(`notifications-${locale}-after`, {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
  });
}

it("routes first automatic update failures without a registration to Administration and respects known scopes", async () => {
  const { page, state } = await fixture();
  state.entries = ([undefined, "private", "shared"] as const).map(
    (scope, i) => ({
      id: entryId(i),
      cause: "font_auto_update_failed",
      severity: "critical",
      ...(scope && { fontScope: scope }),
      openedAt: opened,
      seenAt: null,
      closedAt: null,
    }),
  );
  await page.goto(path);
  for (const [i, href] of [
    "/admin/fonts/",
    "/app/fonts/",
    "/admin/fonts/",
  ].entries()) {
    const row = page.locator("#entry-" + entryId(i));
    expect(await row.locator("a").getAttribute("href")).toBe(href);
  }
});

it("shows font notices only to owners with information, warning and critical badges", async ({
  annotate,
}) => {
  const { page, state } = await fixture();
  state.entries = fontCauses.map((cause, i) => ({
    ...(i === 0
      ? { fontScope: "shared" as const }
      : i === 1
        ? { fontScope: "private" as const }
        : {}),
    cause,
    id: entryId(i),
    severity:
      cause === "font_unavailable" ? "warning" : i < 1 ? "info" : "critical",
    openedAt: opened,
    seenAt: null,
    closedAt: null,
  }));
  await page.goto(path);
  await page.locator("#notificationOpen").waitFor();
  for (const [i, cause] of fontCauses.entries()) {
    const row = page.locator("#entry-" + entryId(i));
    expect(await row.locator("strong").first().textContent()).toBe(
      labels[cause],
    );
    const unavailable = cause === "font_unavailable";
    expect(await row.locator(".state").textContent()).toBe(
      unavailable
        ? labels.notificationWarning
        : i < 1
          ? labels.notificationInfo
          : labels.notificationCritical,
    );
    expect(await row.locator("a").getAttribute("href")).toBe(
      unavailable
        ? "/admin/jobs/"
        : i === 0 || cause === "font_auto_update_failed"
          ? "/admin/fonts/"
          : "/app/fonts/",
    );
  }
  if (process.env.CI)
    await annotate("Font notifications", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/admin/notifications/?locale=de");
  const de = adminCatalog("de");
  for (const [i, cause] of fontCauses.entries()) {
    const row = page.locator("#entry-" + entryId(i));
    await row.getByText(de[cause], { exact: true }).waitFor();
    await row.getByRole("button", { name: de.notificationMark }).waitFor();
  }
  await checkTextReflow(page.locator('[aria-labelledby="notificationOpen"]'));
  state.role = "admin";
  await page.reload();
  await page.locator("#notificationOpen").waitFor();
  expect(await page.locator("#content [data-row]").count()).toBe(0);
});

for (const [failure, failureLabel] of [
  ["key", labels.backupFailureKey],
  ["data_growth", labels.backupFailureDataGrowth],
] as const) {
  it(`limits backup details to open owner notices across refresh and navigation (${failure})`, async ({
    annotate,
  }) => {
    const { page, state, changed } = await fixture();
    const backup = state.entries.find((item) => item.cause === "backup_failed");
    const stale = state.entries.find((item) => item.cause === "backup_stale");
    if (!backup || !stale) throw new Error("Missing backup fixtures");
    state.entries = [backup, stale];
    const nextBackupAt = "2030-01-01T02:27:43.000Z";
    const details = { backupFailure: failure, nextBackupAt };
    Object.assign(backup, details, {
      bytes: 123456,
      archive: "latex-renderer-2026-12-04T09-59-00.000Z.tar.age",
      errorText: "/private/key",
    });
    Object.assign(stale, details);
    await page.goto(path);
    const row = page.locator("#entry-" + backup.id);
    const scheduled = page.locator(`#content time[datetime="${nextBackupAt}"]`);
    await row.getByText(failureLabel).waitFor();
    expect(await scheduled.count()).toBe(1);
    expect(await row.innerText()).not.toMatch(/123456|private|\.tar\.age/);
    expect(await page.locator("#entry-" + stale.id).innerText()).not.toContain(
      failureLabel,
    );
    if (process.env.CI)
      await annotate("Owner backup notification", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
    await row.locator("[data-notification-details]").click();
    await page.locator("dialog[open]").getByText(failureLabel).waitFor();
    expect(
      JSON.parse((await page.locator("dialog pre").textContent()) ?? "{}"),
    ).toMatchObject(details);
    expect(await page.locator("dialog pre").textContent()).not.toMatch(
      /"bytes"|"errorText"|private|\.tar\.age/,
    );
    Object.assign(backup, {
      backupFailure: "mismatch",
      nextBackupAt: "2030-02-30T00:00:00.000Z",
    });
    changed();
    await refresh(page);
    await row.getByText(labels.backupFailureMismatch).waitFor();
    expect(await scheduled.count()).toBe(0);
    expect(await page.locator("dialog[open]").count()).toBe(0);
    expect(await row.innerText()).not.toContain(labels.nextAutomaticBackup);
    Object.assign(backup, { ...details, closedAt: closed });
    changed();
    await refresh(page);
    await row.locator(`time[datetime="${closed}"]`).waitFor();
    expect(await row.innerText()).not.toContain(failureLabel);
    expect(await scheduled.count()).toBe(0);
    await page.goto("/admin/docs/?locale=en");
    state.role = "admin";
    state.includeHidden = true;
    backup.closedAt = null;
    changed();
    await page.goto(path);
    await page.locator("#notificationOpen").waitFor();
    expect(await page.locator("#content [data-row]").count()).toBe(0);
    expect(await scheduled.count()).toBe(0);
  });
}

it("drops malformed backup fields from notification details and copied JSON", async () => {
  const { page, state } = await fixture();
  const entry = state.entries.find((item) => item.cause === "backup_failed");
  if (!entry) throw new Error("Missing backup fixture");
  state.entries = [
    Object.assign(entry, {
      backupFailure: "<private>",
      nextBackupAt: "/private/key",
    }),
  ];
  await page.goto(path);
  await page.locator("[data-notification-details]").click();
  await page.locator("dialog[open]").waitFor();
  expect(await page.locator("dialog .tz").count()).toBe(1);
  expect(await page.locator("dialog time").first().innerText()).not.toMatch(
    /UTC|\d{2}:\d{2}:\d{2}/,
  );
  expect(await page.locator("dialog pre").textContent()).not.toContain(
    "private",
  );
  expect(await page.locator("#content").innerText()).not.toContain("private");
});
