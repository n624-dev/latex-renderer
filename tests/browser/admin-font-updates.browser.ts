import { checkTextReflow } from "../helpers/browser-layout.js";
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
import {
  holdResponse,
  launchTestBrowser,
  triggerRefreshAndWaitForBody,
} from "../helpers/browser-engine.js";
import { fontUpdateFixture } from "../helpers/font-update-view.js";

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

async function open(locale: "en" | "ja" | "de", value = fontUpdateFixture()) {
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
      if (url.endsWith("/system/font-updates")) {
        expect(request.headers()["x-expected-admin-actor"]).toBe(
          "owner:user_owner",
        );
        const tag = request.headers()["if-none-match"];
        reads.push(tag);
        expect(request.headers()["x-background-refresh"]).toBe("1");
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
      if (url.endsWith("/system/ticket-keys"))
        return route.fulfill({
          json: { activeKid: "active", verificationKids: [] },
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
  await page.goto(baseURL + "/admin/system/?locale=" + locale);
  const panel = page.locator("#font-updates");
  await panel.locator("h3").waitFor();
  return { state, reads, unchangedTags, panel };
}

async function refresh() {
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
}

for (const locale of ["en", "ja", "de"] as const)
  it(`shows saved preferences, quota and bounded history in ${locale}`, async ({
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
    expect(
      await panel
        .locator("button:not([data-font-edit]),input,form,select")
        .count(),
    ).toBe(0);
    expect(await panel.locator("button[data-font-edit]").count()).toBe(1);
    expect(await panel.locator("button[data-font-edit]").innerText()).toBe(
      t.edit,
    );
    expect(await panel.locator("a").getAttribute("href")).toBe(
      "/admin/notifications/",
    );
    expect(
      await page.getByText(t.fontsourcePaused, { exact: false }).count(),
    ).toBe(1);
    for (const text of [
      t.fontCollection,
      t.fontLastDeferral,
      t.fontBackupRunning,
      t.fontCheckedAt,
      checkedAt,
    ]) {
      const field = panel.getByText(text, { exact: true });
      expect(await field.count()).toBe(1);
      expect(await field.isVisible()).toBe(true);
    }
    expect(
      await panel
        .getByText(t.fontCollection, { exact: true })
        .evaluate((node) => node.nextElementSibling?.textContent),
    ).toBe(t.disabled);
    expect(await panel.textContent()).not.toContain("backup_running");
    await panel.locator("summary").click();
    const rows = panel.locator("details dl");
    expect(await rows.nth(1).innerText()).not.toContain(t.fontRetired);
    const retired = await rows.last().innerText();
    expect(retired).toContain(t.succeeded);
    expect(retired).toContain(t.fontRetired);
    expect(retired).not.toContain(t.fontRetained);
    expect(
      await panel
        .locator("details :is(button,a,input,form,[role=button])")
        .count(),
    ).toBe(0);
    const text = await panel.innerText();
    for (const item of [
      t.fontUpdatesOff,
      t.fontSaved,
      t.fontHolds,
      "2 KiB / 8 KiB / 6 KiB",
      "#42",
      "official-pack",
      "r18",
      t.fontActive,
      "r4",
      t.fontLastGood,
      "r2",
      t.fontPinned,
      t.enabled,
      t.disabled,
      t.fontValidation,
      t.fontRetained,
      t.succeeded,
      t.failed,
    ])
      expect(text).toContain(item);
    expect(await panel.getByText(t.fontRecent, { exact: false }).count()).toBe(
      2,
    );
    if (locale === "de") {
      await checkTextReflow(panel, { stackedValues: true });
      await panel.locator("[data-font-edit]").click();
      const dialog = page.locator("dialog[open]");
      await dialog.getByRole("checkbox", { name: t.fontWeekly }).waitFor();
      expect(await dialog.innerText()).toContain(t.fontPinned);
      await checkTextReflow(dialog);
      await page.keyboard.press("Escape");
    }
    if (process.env.CI)
      await annotate(
        "System font updates with past deferral and retired version " + locale,
        {
          body: await page.screenshot({ fullPage: true }),
          contentType: "image/png",
        },
      );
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
  expect(await field(t.fontBackupRunning).count()).toBe(0);
  await refresh();
  await expect.poll(() => unchangedTags.at(-1)).toBe(state.tag);
  expect(await field(t.fontLastDeferral).count()).toBe(1);
  target.retirement.lastDeferral = { reason: "unknown", checkedAt };
  state.tag = '"unknown"';
  await refresh();
  await field(t.fontUnknownReason).waitFor();
  expect(await field(t.fontExclusion).count()).toBe(0);
  expect(await field(checkedAt).count()).toBe(1);
  target.retirement.lastDeferral = null;
  state.tag = '"empty"';
  await refresh();
  await field(t.fontLastDeferral).waitFor({ state: "detached" });
  expect(await field(t.fontCollection).count()).toBe(1);
  expect(await field(checkedAt).count()).toBe(0);
  expect(await field(t.fontUnknownReason).count()).toBe(0);
  delete target.retirement;
  state.tag = '"legacy"';
  await refresh();
  await field(t.fontCollection).waitFor({ state: "detached" });
  expect(await panel.locator("[data-font-edit]").count()).toBe(1);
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
  await panel.locator("summary").click();
  const t = adminCatalog("ja");
  const rows = panel.locator("details dl");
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
  const summary = panel.locator("summary");
  await summary.click();
  await summary.focus();
  const heading = panel.locator("h3");

  state.value = fontUpdateFixture(19);
  state.tag = '"second"';
  const recheck = page.waitForResponse("**/admin/api/v1/me");
  await refresh();
  await recheck;
  expect(reads.at(-1)).toBe('"first"');
  expect(
    await summary.evaluate((node) => node === document.activeElement),
  ).toBe(true);
  expect(await heading.textContent()).toContain("r18");
  await panel.locator("a").focus();
  await heading.evaluate((node) =>
    document.getSelection()?.selectAllChildren(node),
  );
  const before = unchangedTags.length;
  const checked = page.waitForResponse("**/admin/api/v1/me");
  await refresh();
  await checked;
  expect(unchangedTags.slice(before)).toEqual(['"second"']);
  expect(
    await page.evaluate(() => document.getSelection()?.toString()),
  ).toContain("r18");
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await panel.locator("a").focus();
  await refresh();
  await expect.poll(() => heading.textContent()).toContain("r19");
  expect(await panel.locator("details[open]").count()).toBe(1);
  state.userId = "another_owner";
  await summary.focus();
  await refresh();
  await panel
    .getByText(adminCatalog("en").unavailable, { exact: true })
    .waitFor();
  expect(reads.at(-1)).toBe('"second"');
  expect(await panel.textContent()).not.toContain("official-pack");
});

it("rejects B's conditional snapshot even when the session switches back to A before /me", async () => {
  const { panel, state } = await open("en");
  const other = fontUpdateFixture(99);
  state.userId = "another_owner";
  await page.route(
    "**/admin/api/v1/system/font-updates",
    (route) => {
      const headers = route.request().headers();
      const actor = `owner:${state.userId}`;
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
  await panel
    .getByText(adminCatalog("en").unavailable, { exact: true })
    .waitFor();
  expect(await panel.textContent()).not.toMatch(/r18|r99|official-pack|KiB/);
});

it("withholds stale, malformed and failed reads without disabling System", async ({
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
    await panel.getByText(t.unavailable, { exact: true }).waitFor();
    expect(await panel.textContent()).not.toMatch(/official-pack|private|KiB/);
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
  await panel.getByText(t.none, { exact: true }).waitFor();
  expect(await panel.locator("button,input,form,select").count()).toBe(0);
  expect(await panel.textContent()).not.toContain(t.fontRecent);
  expect(await panel.textContent()).toContain("2 KiB");
  state.status = 403;
  await refresh();
  await panel.getByText(t.unavailable, { exact: true }).waitFor();
  expect(await panel.textContent()).not.toContain("2 KiB");
  expect(await panel.getByText(t.none, { exact: true }).count()).toBe(0);
});

const endpoint = "**/admin/api/v1/system/font-updates";
const changed = {
  enabled: false,
  normalUpdates: true,
  securityUpdates: false,
  pinned: true,
};
function savedReply() {
  const { sources, effective, fontsourcePaused } = fontUpdateFixture();
  return {
    sources,
    effective,
    fontsourcePaused,
    id: 42,
    revision: 19,
    configured: changed,
  };
}

async function beginEdit(locale: "ja" | "en" = "en") {
  const context = await open(locale);
  const { panel } = context;
  await panel.locator("[data-font-edit]").click();
  const dialog = page.locator("dialog[open]");
  expect(await dialog.locator("input").count()).toBe(4);
  expect(await dialog.innerText()).toContain(adminCatalog(locale).fontPinned);
  expect(await dialog.innerText()).toContain(
    adminCatalog(locale).fontUpdatesOff,
  );
  const enabled = dialog.locator("[name=enabled]");
  const weekly = dialog.locator("[name=normalUpdates]");
  const security = dialog.locator("[name=securityUpdates]");
  expect(await enabled.isChecked()).toBe(true);
  expect(await weekly.isChecked()).toBe(false);
  expect(await security.isChecked()).toBe(true);
  await enabled.uncheck();
  expect(await security.isChecked()).toBe(true);
  await weekly.check();
  await security.uncheck();
  const reason = dialog.locator("[name=reason]");
  const submit = dialog.locator("button[type=submit]");
  await reason.fill("  Review  ");
  return { ...context, reason, dialog, submit };
}

for (const locale of ["ja", "en"] as const)
  it(`saves independent choices once and reloads the guarded snapshot in ${locale}`, async ({
    annotate,
  }) => {
    const { panel, state, reason, dialog, submit, reads } =
      await beginEdit(locale);
    const t = adminCatalog(locale);
    const gate = holdResponse();
    const writes: unknown[] = [];
    await page.route(endpoint, async (route) => {
      const request = route.request();
      if (request.method() !== "PATCH") return route.fallback();
      writes.push(request.postDataJSON());
      expect(request.headers()).toMatchObject({
        "x-expected-admin-actor": "owner:user_owner",
        "x-csrf-token": "fixture-csrf",
        "content-type": "application/json",
      });
      await gate.wait;
      return route.fulfill({ json: savedReply() });
    });
    onTestFinished(() => gate.release());
    await reason.fill("   ");
    await submit.click();
    expect(
      await reason.evaluate((input: HTMLInputElement) => input.validity.valid),
    ).toBe(false);
    expect(writes).toEqual([]);
    expect(await reason.getAttribute("maxlength")).toBe("500");
    await reason.fill("  Review  ");
    await reason.focus();
    await reason.selectText();
    state.tag = '"capacity"';
    state.value.capacity = {
      usedBytes: 4096,
      limitBytes: 8192,
      remainingBytes: 4096,
    };
    await triggerRefreshAndWaitForBody(
      page,
      "/admin/api/v1/me",
      "visibilitychange",
    );
    expect(
      await reason.evaluate((input: HTMLInputElement) => [
        document.activeElement === input,
        input.selectionStart,
        input.selectionEnd,
      ]),
    ).toEqual([true, 0, 10]);
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    if (process.env.CI)
      await annotate("Font preferences " + locale, {
        body: await page.screenshot(),
        contentType: "image/png",
      });
    await submit.click();
    await expect.poll(() => writes.length).toBe(1);
    expect(await submit.isDisabled()).toBe(true);
    await dialog
      .locator("form")
      .evaluate((form: HTMLFormElement) => form.requestSubmit());
    state.value = fontUpdateFixture(19);
    const row = state.value.targets[0];
    if (!row) throw new Error("Missing target");
    row.configured = changed;
    state.tag = '"saved"';
    gate.release();
    await panel.getByText(t.fontStored).waitFor();
    expect(writes).toEqual([
      {
        id: 42,
        expectedRevision: 18,
        enabled: false,
        normalUpdates: true,
        securityUpdates: false,
        reason: "Review",
      },
    ]);
    expect(reads.at(-1)).toBeUndefined();
    expect(await panel.locator("h3").innerText()).toContain("r19");
    expect(await panel.locator("h4 + dl dd").allTextContents()).toEqual([
      t.disabled,
      t.enabled,
      t.disabled,
      t.enabled,
    ]);
    expect(
      await panel.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    expect(await panel.innerText()).toContain("2 KiB / 8 KiB / 6 KiB");
    expect(
      await page.getByText(t.fontsourcePaused, { exact: false }).count(),
    ).toBe(1);
    expect(await page.locator("#fontsource-preview").isEnabled()).toBe(true);
    if (process.env.CI)
      await annotate("Saved font preferences " + locale, {
        body: await panel.screenshot(),
        contentType: "image/png",
      });
  });

for (const failure of [
  "conflict",
  "mismatch",
  "lost",
  "denied",
  "missing",
] as const)
  it(`discards edits after ${failure} without replaying or claiming success`, async ({
    annotate,
  }) => {
    const { panel, state, submit, reads } = await beginEdit();
    const t = adminCatalog("en");
    let attempts = 0;
    const before = reads.length;
    await page.route(endpoint, (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      attempts++;
      state.tag = '"new"';
      state.value = fontUpdateFixture(20);
      if (failure === "lost") return route.abort();
      if (failure === "denied") return route.fulfill({ status: 403, json: {} });
      if (failure === "conflict")
        return route.fulfill({
          status: 409,
          json: { error: { code: "FONT_PREFERENCES_CONFLICT" } },
        });
      if (failure === "missing") state.value.targets = [];
      return route.fulfill({
        json: { ...savedReply(), id: failure === "missing" ? 42 : 41 },
      });
    });
    await submit.click();
    await panel
      .getByText(
        failure === "denied"
          ? t.unavailable
          : failure === "conflict"
            ? t.fontConflict
            : t.fontUnconfirmed,
        { exact: true },
      )
      .waitFor();
    if (failure === "denied" || failure === "missing")
      expect(await panel.locator("button,h3").count()).toBe(0);
    else expect(await panel.locator("h3").innerText()).toContain("r20");
    if (failure !== "denied") expect(reads.length).toBeGreaterThan(before);
    expect(await panel.innerText()).not.toContain(t.fontStored);
    expect(await page.locator("dialog[open]").count()).toBe(0);
    expect(attempts).toBe(1);
    if (process.env.CI && failure === "conflict")
      await annotate("Font preference conflict", {
        body: await panel.screenshot(),
        contentType: "image/png",
      });
  });

it("blocks a changed target without overwriting the draft and clears it on identity loss", async () => {
  const { state, dialog, submit, reason, panel } = await beginEdit();
  state.value = fontUpdateFixture(19);
  state.tag = '"other"';
  await refresh();
  await dialog.getByText(adminCatalog("en").fontConflict).waitFor();
  expect(await submit.isDisabled()).toBe(true);
  expect(await reason.inputValue()).toBe("  Review  ");
  state.userId = "other";
  await refresh();
  await panel.getByText(adminCatalog("en").unavailable).waitFor();
  expect(await dialog.count()).toBe(0);
  expect(await panel.innerText()).not.toContain("official-pack");
});

it("ignores a delayed save after another account takes over", async () => {
  const { state, submit, panel } = await beginEdit();
  const gate = holdResponse();
  onTestFinished(() => gate.release());
  const sent = holdResponse();
  await page.route(endpoint, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    sent.release();
    await gate.wait;
    return route.fulfill({ json: savedReply() });
  });
  await submit.click();
  await sent.wait;
  state.userId = "another";
  await refresh();
  const t = adminCatalog("en");
  await panel.getByText(t.unavailable).waitFor();
  const reply = page.waitForResponse((r) => r.request().method() === "PATCH");
  gate.release();
  await (await reply).finished();
  await triggerRefreshAndWaitForBody(
    page,
    "/admin/api/v1/system/status",
    "visibilitychange",
  );
  expect(await panel.innerText()).not.toContain(t.fontStored);
  expect(await panel.locator("button,h3").count()).toBe(0);
});

it("disables saving when System switches to read-only and restores editing only after a fresh status", async () => {
  const { state, panel, submit } = await beginEdit();
  state.writeEnabled = false;
  await triggerRefreshAndWaitForBody(
    page,
    "/admin/api/v1/system/status",
    "visibilitychange",
  );
  expect(await submit.isDisabled()).toBe(true);
  expect(await panel.locator("[data-font-edit]").isDisabled()).toBe(true);
  state.writeEnabled = true;
  await triggerRefreshAndWaitForBody(
    page,
    "/admin/api/v1/system/status",
    "visibilitychange",
  );
  expect(await panel.locator("[data-font-edit]").isEnabled()).toBe(true);
  expect(await submit.isDisabled()).toBe(true);
});

it("withholds a matching receipt when the subsequent GET falls behind", async () => {
  const { state, panel, submit } = await beginEdit();
  const t = adminCatalog("en");
  await page.route(endpoint, (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ json: savedReply() })
      : route.fallback(),
  );
  await submit.click();
  await panel.getByText(t.unavailable, { exact: true }).waitFor();
  expect(await panel.innerText()).not.toContain(t.fontStored);
  expect(await panel.locator("button,h3").count()).toBe(0);
  state.value = fontUpdateFixture(19);
  const target = state.value.targets[0];
  if (!target) throw new Error("Missing target");
  target.configured = changed;
  state.tag = '"caught-up"';
  await refresh();
  await panel.getByText(t.fontStored).waitFor();
});
