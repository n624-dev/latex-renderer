import {
  fontUpdateFixture,
  initialFontPolicy,
} from "../helpers/font-update-view.js";
import {
  checkResetErrorLayout,
  checkTextReflow,
} from "../helpers/browser-layout.js";
import {
  displayLocales,
  type DisplayLocale,
} from "../../packages/shared/src/locale.js";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import {
  launchTestBrowser,
  triggerRefreshAndWaitForBody,
} from "../helpers/browser-engine.js";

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

const job = "job_" + "a".repeat(32);
const source = "source_" + "a".repeat(32);
const unit = { active: "inactive", result: "success" };
const answers: Record<string, unknown> = {
  "/system/status": {
    maintenance: "normal",
    worker: "running",
    writeEnabled: true,
    extra: 1,
  },
  "/system/ticket-keys": { activeKid: "active", verificationKids: [] },
  "/system/font-fetch-policy": initialFontPolicy,
  "/system/font-updates": fontUpdateFixture(),
  "/tex-environment/state": { current: null, previous: null, extra: true },
  "/tex-environment/images": { repository: null, registryUnavailable: true },
  "/tex-environment/languages": {
    items: [{ id: "ja" }],
    countryOverride: null,
  },
  "/backups/status": {
    backup: unit,
    verification: unit,
    latestVerification: null,
  },
  "/backups/retention": {
    schedule: "custom",
    freeBytes: 100,
    plan: { warnings: [], protected: [], delete: [] },
  },
  ["/sources/" + source]: {
    id: source,
    status: "ready",
    size: 10,
    sha256: "hash",
    paths: ["main.tex"],
    entrypoints: ["main.tex"],
    jobs: [],
    deletable: false,
    owner_user_id: "owner",
  },
};
const brokenJson = Symbol();
const unavailable = Symbol();
const serviceUnavailable = Symbol();
async function open(
  path: string,
  changes: Record<string, unknown>,
  locale: DisplayLocale = "ja",
) {
  const errors: string[] = [];
  page = await openAdminPage(browser, locale, (route, url) => {
    const key = url.slice("/admin/api/v1".length);
    const json = Object.hasOwn(changes, key)
      ? changes[key]
      : (answers[key] ?? { items: [] });
    if (json === brokenJson) return route.fulfill({ body: "{" });
    if (json === unavailable) return route.abort();
    if (json === serviceUnavailable)
      return route.fulfill({
        status: 503,
        json: { error: { code: "BACKUP_CONTROL_UNAVAILABLE" } },
      });
    return route.fulfill({ json });
  });
  page.on("pageerror", (error) => errors.push(error.message));
  if (path === "users/") {
    await page.route(origin + "/auth/config", (route) =>
      route.fulfill({ json: { mode: "oidc" } }),
    );
    await page.route(origin + "/admin/api/v1/me", (route) =>
      route.fulfill({
        json: {
          userId: "user_owner",
          role: "owner",
          displayLocale: "ja",
          requestCount: 1,
        },
      }),
    );
  }
  const url = new URL("/admin/" + path, origin);
  url.searchParams.set("locale", locale);
  await page.goto(url.href);
  return errors;
}
const invalid = adminCatalog("ja").theServerReturnedAnInvalidResponse;
it.each([
  [
    "tex-environment/",
    "/tex-environment/languages",
    { items: [null] },
    "#tex-apply",
  ],
  ["settings/", "/system/config", { effective: [null] }, "[data-config]"],
  [
    "users/",
    "/users/requests",
    { items: [{ id: "pending" }] },
    "[data-review]",
  ],
  [
    "api-keys/?account=other",
    "/service-accounts/other",
    { id: "other", status: "active" },
    "[name=serviceAccountId]",
  ],
  [
    "jobs/?job=" + job,
    "/jobs/" + job,
    {
      id: job,
      status: "queued",
      created_at: "today",
      source_size: 1,
      artifacts_available: true,
      retries: [],
      artifacts: [null],
      previews: [],
    },
    "#job-actions",
  ],
  [
    "sources/?source=" + source,
    "/jobs/render-targets",
    { items: [{ userId: "owner" }] },
    "#source-render",
  ],
  ["", "/jobs", { items: [null] }, "#dashboard-status"],
  [
    "audit-logs/",
    "/audit-logs",
    { items: [null], page: 1, pageSize: 50, total: 1, totalPages: 1 },
    "[data-log]",
  ],
] as const)(
  "shows a localized error for malformed data on /admin/%s",
  async (path, key, bad, control) => {
    const errors = await open(path, { [key]: bad });
    await expect.poll(() => page.locator("#error").textContent()).toBe(invalid);
    expect(await page.locator("[data-admin-loading]," + control).count()).toBe(
      0,
    );
    expect(errors).toEqual([]);
  },
);

const messages = adminCatalog("ja");
const refresh = () =>
  page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

it.each(displayLocales)(
  "distinguishes pending HTTPS setup and reload in %s",
  async (locale) => {
    const t = adminCatalog(locale);
    const httpsManagement = {
      policy: "unavailable",
      eligibility: "unavailable",
      recovery: "setup-pending",
    };
    const errors = await open(
      "system/",
      {
        "/system/status": {
          maintenance: "normal",
          worker: "running",
          writeEnabled: false,
          httpsManagement,
        },
      },
      locale,
    );
    await page.setViewportSize({ width: 320, height: 844 });
    const panel = page.locator("#overview section").filter({
      has: page.getByRole("heading", { name: t.httpsManagement, exact: true }),
    });
    await expect.poll(() => panel.innerText()).toContain(t.httpsSetupPending);
    expect(await panel.innerText()).not.toContain(t.httpsReloadPending);
    await checkTextReflow(panel);
    httpsManagement.recovery = "reload-pending";
    await refresh();
    await expect.poll(() => panel.innerText()).toContain(t.httpsReloadPending);
    const text = await panel.innerText();
    expect(text).not.toContain(t.httpsSetupPending);
    expect(text).not.toContain(t.httpsClear);
    for (const item of [t.httpsRoot, t.httpsRecover, t.httpsConflict])
      expect(text).toContain(item);
    expect(await panel.locator("code").last().textContent()).toBe(
      "n624-latex server config recover",
    );
    await checkTextReflow(panel);
    expect(errors).toEqual([]);
  },
);

it.each(displayLocales)(
  "separates current TeX protection from the last check in %s",
  async (locale) => {
    const t = adminCatalog(locale);
    const checked = "2026-12-03T12:00:00.000Z";
    const errors = await open(
      "tex-environment/",
      {
        "/tex-environment/state": {
          updatePolicy: {
            effectiveNormalAutoUpdateMode: "weekly",
            securityAutoUpdateEnabled: true,
            securityAutoUpdateStatus: "awaiting-trusted-evidence",
            lastSecurityCheckStatus: "no-applicable-advisory",
            securityCheckedAt: checked,
          },
        },
      },
      locale,
    );
    await page.setViewportSize({ width: 320, height: 844 });
    const policy = page.locator("#tex-policy");
    await expect
      .poll(() => policy.innerText())
      .toContain(t.texSecurityAwaitingEvidence);
    const fields = policy.locator(":scope > dl.kv");
    expect(await fields.locator("dl").count()).toBe(0);
    const time = fields.locator(":scope > dd > time");
    expect(await time.isVisible()).toBe(true);
    expect(await time.getAttribute("datetime")).toBe(checked);
    const displayed = await time.innerText();
    expect(displayed).toMatch(/\d/);
    const terms = await fields.locator(":scope > dt").allInnerTexts();
    const values = await fields.locator(":scope > dd").allInnerTexts();
    expect(terms).toHaveLength(values.length);
    expect(terms.slice(-4)).toEqual([
      t.securityTexUpdates,
      t.status,
      t.lastVerification,
      t.checkedAt,
    ]);
    expect(values.slice(-4)).toEqual([
      t.enabled,
      t.texSecurityAwaitingEvidence,
      t.texSecurityNoApplicableAdvisory,
      displayed,
    ]);
    await checkTextReflow(policy, { stackedValues: true });
    expect(errors).toEqual([]);
  },
);

it("keeps HTTPS policy separate from routing through System refreshes", async () => {
  const base = {
    maintenance: "normal",
    worker: "running",
    writeEnabled: false,
  };
  const standalone = {
    ...base,
    httpsManagement: {
      policy: "unavailable",
      eligibility: "unavailable",
      recovery: "unavailable",
    },
  };
  const changes: Record<string, unknown> = {
    "/system/status": { ...standalone, reverseProxyWarning: null },
  };
  const errors = await open("system/", changes);
  const overview = page.locator("#overview");
  const panel = overview.locator("section").filter({
    has: page.getByRole("heading", {
      name: messages.httpsManagement,
      exact: true,
    }),
  });
  await panel.waitFor();
  expect(await panel.textContent()).toContain(messages.httpsDirect);
  expect(await panel.textContent()).toContain(messages.httpsUnavailable);
  expect(await panel.textContent()).toContain(messages.httpsConflict);
  expect(await panel.textContent()).toContain(messages.httpsInspect);
  expect(await panel.textContent()).toContain(messages.httpsRoot);
  expect(messages.httpsRoot).toContain("root");
  expect(await panel.locator("code").allTextContents()).toEqual([
    "n624-latex server config ingress-policy status --format text",
    "n624-latex server config status",
    "n624-latex server config recover",
  ]);
  expect(await panel.locator("button,form,details").count()).toBe(0);
  for (const [code, warning] of [
    ["REVERSE_PROXY_OUTDATED", messages.reverseProxyOutdated],
    ["REVERSE_PROXY_UNKNOWN", messages.reverseProxyUnknown],
  ] as const) {
    changes["/system/status"] = {
      ...standalone,
      reverseProxyWarning: { code },
    };
    await refresh();
    await expect.poll(() => overview.textContent()).toContain(warning);
    expect(await panel.textContent()).not.toContain(messages.httpsDirect);
    expect(await panel.textContent()).toContain(messages.httpsUnavailable);
    expect(await panel.textContent()).toContain(messages.httpsOperator);
    if (code === "REVERSE_PROXY_OUTDATED")
      expect(await overview.textContent()).toContain(
        messages.reverseProxyUpdateGuidance,
      );
  }
  changes["/system/status"] = { ...base, reverseProxyWarning: null };
  await refresh();
  await panel.waitFor({ state: "detached" });
  expect(await overview.textContent()).not.toContain("ingress-policy");
  expect(errors).toEqual([]);
});

it.each([
  ["/system/status", { worker: [] }, messages.systemStatusInvalid],
  ["/system/status", brokenJson, messages.systemStatusInvalid],
  [
    "/system/ticket-keys",
    { verificationKids: ["old"] },
    messages.ticketKeysInvalid,
  ],
  ["/system/ticket-keys", brokenJson, messages.ticketKeysInvalid],
] as const)(
  "explains an unreadable %s and restarts live updates on Refresh",
  async (key, bad, message) => {
    const changes: Record<string, unknown> = { [key]: bad };
    const errors = await open("system/", changes);
    const alert = page.locator("#error");
    await expect.poll(() => alert.textContent()).toBe(message);
    expect(
      await page
        .locator(
          "[data-admin-loading],[data-worker],[data-maint],#ticket-revoke",
        )
        .count(),
    ).toBe(0);
    const retry = page.getByRole("button", {
      name: messages.refresh,
      exact: true,
    });
    expect(await retry.getAttribute("aria-describedby")).toBe("error");
    changes[key] = answers[key];
    changes["/system/ticket-keys"] = {
      activeKid: "active",
      verificationKids: ["active", "old"],
    };
    await retry.press("Enter");
    await page.locator("#ticket-revoke").waitFor();
    expect(await page.locator("[data-worker=pause]").isEnabled()).toBe(true);
    expect(await page.locator("#refresh").isHidden()).toBe(true);
    expect(await alert.textContent()).toBe("");
    delete changes["/system/ticket-keys"];
    await refresh();
    await page.locator("#ticket-revoke").waitFor({ state: "detached" });
    expect(await alert.textContent()).toBe("");
    expect(errors).toEqual([]);
  },
);

function backupRefresh() {
  const requests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/admin/api/v1/backups/") || request.method() !== "GET")
      requests.push(request.method() + " " + path);
  });
  const button = page.getByRole("button", {
    name: messages.refresh,
    exact: true,
  });
  return {
    button,
    async read(key: "Enter" | "Space") {
      requests.length = 0;
      const retention = page.waitForResponse(
        "**/admin/api/v1/backups/retention",
      );
      await button.press(key);
      await retention;
      expect(requests).toEqual([
        "GET /admin/api/v1/backups/status",
        "GET /admin/api/v1/backups/retention",
      ]);
      expect(await page.locator("dialog[open]").count()).toBe(0);
    },
  };
}

for (const trigger of ["Refresh", "visibility"]) {
  it.each([
    [
      "/backups/status",
      { backup: unit, verification: {} },
      messages.backupStatusInvalid,
    ],
    ["/backups/status", brokenJson, messages.backupStatusInvalid],
    ["/backups/status", unavailable, messages.backupStatusUnavailable],
    [
      "/backups/retention",
      { schedule: "custom", freeBytes: 0, plan: {} },
      messages.retentionInvalid,
    ],
    ["/backups/retention", brokenJson, messages.retentionInvalid],
    ["/backups/retention", unavailable, messages.retentionUnavailable],
  ] as const)(
    "shows only the affected panel warning for %s and recovers via " + trigger,
    async (key, bad, message) => {
      const changes: Record<string, unknown> = { [key]: bad };
      const errors = await open("backups/", changes);
      const panel = page.locator("#backup-state");
      await panel.waitFor();
      const warnings = panel.locator(".notice.warning");
      expect(await warnings.allTextContents()).toEqual([message]);
      expect(await page.locator("#error").textContent()).toBe("");
      const badStatus = key === "/backups/status";
      const actions = panel.locator("[data-backup]:enabled");
      const overview = panel.locator("#retention-summary dl");
      expect(await panel.locator("[data-backup=create]").count()).toBe(
        badStatus ? 0 : 1,
      );
      expect(await actions.count()).toBe(badStatus ? 0 : 2);
      expect(await overview.count()).toBe(badStatus ? 1 : 0);
      const retry = backupRefresh();
      expect(await retry.button.getAttribute("aria-describedby")).toBe(
        "backup-read-warnings",
      );
      expect(await panel.locator("#backup-read-warnings").textContent()).toBe(
        message,
      );
      changes[key] = answers[key];
      if (trigger === "Refresh") await retry.read("Enter");
      else await refresh();
      await expect.poll(() => warnings.count()).toBe(0);
      expect(await retry.button.count()).toBe(0);
      if (trigger === "Refresh")
        expect(
          await panel.evaluate((node) => node === document.activeElement),
        ).toBe(true);
      expect(await panel.locator("[data-backup=create]").isEnabled()).toBe(
        true,
      );
      expect(await panel.locator("[data-backup=verify]").isDisabled()).toBe(
        true,
      );
      expect(await overview.count()).toBe(1);
      expect(await page.locator("#error").textContent()).toBe("");
      expect(errors).toEqual([]);
    },
  );
}

it("keeps focus on a usable backup control when retention returns automatically", async () => {
  const changes: Record<string, unknown> = {
    "/backups/retention": unavailable,
  };
  const errors = await open("backups/", changes);
  const create = page.locator("[data-backup=create]");
  await create.focus();
  delete changes["/backups/retention"];
  await refresh();
  await page.locator("#retention-summary dl").waitFor();
  expect(await create.evaluate((node) => node === document.activeElement)).toBe(
    true,
  );
  expect(await page.locator("#backup-read-warnings").count()).toBe(0);
  expect(errors).toEqual([]);
});

it("keeps one focused Refresh separate from verification while status recovers first", async () => {
  const changes: Record<string, unknown> = {
    "/backups/status": unavailable,
    "/backups/retention": brokenJson,
  };
  const errors = await open("backups/", changes);
  const panel = page.locator("#backup-state");
  await panel.waitFor();
  const retry = backupRefresh();
  const warnings = panel.locator(".notice.warning");
  expect(await warnings.allTextContents()).toEqual([
    messages.backupStatusUnavailable,
    messages.retentionInvalid,
  ]);
  expect(await panel.locator("button").count()).toBe(1);
  changes["/backups/status"] = {
    backup: unit,
    verification: { active: "failed", result: "timeout" },
    latestVerification: null,
  };
  await retry.read("Space");
  const timeout = panel.getByText(messages.backupVerifyTimeout, {
    exact: true,
  });
  await timeout.waitFor();
  expect(await warnings.allTextContents()).toEqual([messages.retentionInvalid]);
  expect(await panel.locator("#backup-read-warnings").textContent()).toBe(
    messages.retentionInvalid,
  );
  expect(await panel.locator("#retention-edit").count()).toBe(0);
  expect(
    await retry.button.evaluate((node) => node === document.activeElement),
  ).toBe(true);
  delete changes["/backups/retention"];
  await retry.read("Enter");
  await panel.locator("#retention-summary dl").waitFor();
  expect(await timeout.count()).toBe(1);
  expect(await warnings.count()).toBe(0);
  expect(await retry.button.count()).toBe(0);
  expect(await panel.locator("[data-backup=verify]").isDisabled()).toBe(true);
  expect(await page.locator("#error").textContent()).toBe("");
  expect(errors).toEqual([]);
});

it.each([
  ["invalid JSON", messages.backupStatusInvalid, brokenJson],
  ["connection failure", messages.backupStatusUnavailable, unavailable],
  ["HTTP 503", messages.backupStatusUnavailable, serviceUnavailable],
] as const)(
  "recovers retention independently while backup status remains unreadable (%s)",
  async (_case, statusWarning, failure) => {
    const changes: Record<string, unknown> = {
      "/backups/status": failure,
      "/backups/retention": {},
    };
    const errors = await open("backups/", changes);
    const panel = page.locator("#backup-state");
    await panel.waitFor();
    const warnings = panel.locator(".notice.warning");
    expect(await warnings.allTextContents()).toEqual([
      statusWarning,
      messages.retentionInvalid,
    ]);
    const retry = backupRefresh();
    delete changes["/backups/retention"];
    await retry.read("Enter");
    await panel.locator("#retention-summary dl").waitFor();
    expect(
      await retry.button.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    expect(await warnings.allTextContents()).toEqual([statusWarning]);
    expect(await page.locator("#error").textContent()).toBe("");
    delete changes["/backups/status"];
    await refresh();
    await panel.locator("[data-backup=create]").waitFor();
    expect(await warnings.count()).toBe(0);
    expect(await page.locator("#error").textContent()).toBe("");
    expect(errors).toEqual([]);
  },
);

it("retains a valid TeX view across a bad refresh and recovers on the next read", async () => {
  const changes: Record<string, unknown> = {};
  const errors = await open("tex-environment/", changes);
  const apply = page.locator("#tex-apply");
  await apply.waitFor();
  changes["/tex-environment/state"] = { current: { languages: [null] } };
  await refresh();
  await expect.poll(() => page.locator("#error").textContent()).toBe(invalid);
  expect(await apply.isVisible()).toBe(true);
  changes["/tex-environment/state"] = {
    current: null,
    activeOperationId: null,
  };
  await refresh();
  await expect.poll(() => page.locator("#error").textContent()).toBe("");
  expect(errors).toEqual([]);
});

it.each(displayLocales)(
  "keeps the detected TeX country below the explanation in %s",
  async (locale) => {
    const t = adminCatalog(locale);
    const errors = await open("tex-environment/", {}, locale);
    await page.locator("#tex-image-form details summary").click();
    expect(await page.locator("#tex-country").innerText()).toBe(
      t.texChooseCountry,
    );
    expect(await page.locator("#tex-image-form details code").count()).toBe(0);
    await page.locator("#tex-country").click();
    const dialog = page.locator("dialog[open]");
    const select = dialog.getByRole("combobox", { name: t.texCountry });
    expect(await select.inputValue()).toBe("");
    expect(
      await select.evaluate(
        (node) => (node as HTMLSelectElement).validity.valueMissing,
      ),
    ).toBe(true);
    expect(
      await select.evaluate((node) => {
        const locale = document.documentElement.lang;
        const names = new Intl.DisplayNames(locale, { type: "region" });
        const collator = new Intl.Collator(locale);
        const options = Array.from((node as HTMLSelectElement).options).filter(
          (option) => option.value,
        );
        return {
          countries: new Set(options.map((option) => option.value)).size,
          localized: options.every(
            (option) =>
              /^[A-Z]{2}$/.test(option.value) &&
              names.of(option.value) === option.text,
          ),
          ordered: options.every(
            (option, i) =>
              collator.compare(options[i - 1]?.text ?? "", option.text) <= 0,
          ),
        };
      }),
    ).toEqual({ countries: 249, localized: true, ordered: true });
    const description = dialog.locator(".dialog-description");
    const row = dialog.locator("dl");
    expect(await description.textContent()).toBe(
      t.thisChangesTheDisplayOrderOnly,
    );
    expect(await row.count()).toBe(0);
    expect(await dialog.locator("#tex-country-clear").textContent()).toBe(
      t.clearOverride,
    );
    await select.selectOption("GS");
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await checkTextReflow(dialog);
      if (locale === "en" && width === 320) {
        const longName = dialog.locator("[data-selected]");
        await longName.waitFor();
        expect(await longName.innerText()).toBe(
          await select.locator("option:checked").innerText(),
        );
        await checkTextReflow(longName);
      }
      const above = await description.boundingBox();
      const below = await select.boundingBox();
      if (!above || !below) throw new Error("Missing country control");
      expect(below.y).toBeGreaterThanOrEqual(above.y + above.height);
    }
    expect(errors).toEqual([]);
  },
);

it("saves the ISO country after retry without changing selected TeX languages", async () => {
  const languages = {
    items: [
      { id: "ja", recommended: true },
      { id: "fr", recommended: false },
    ],
    countryOverride: "JP",
    effectiveCountry: "JP",
    detectedCountry: "US",
  };
  const errors = await open(
    "tex-environment/",
    {
      "/tex-environment/state": { desired: { languages: ["ja"] } },
      "/tex-environment/languages": languages,
    },
    "en",
  );
  const requests: unknown[] = [];
  await page.route("**/admin/api/v1/tex-environment/country", (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1)
      return route.fulfill({
        status: 503,
        json: { error: { code: "FIXTURE", message: "Save failed" } },
      });
    languages.countryOverride = "FR";
    languages.effectiveCountry = "FR";
    languages.items = [
      { id: "fr", recommended: true },
      { id: "ja", recommended: false },
    ];
    return route.fulfill({ json: {} });
  });
  const summary = page.locator("#tex-image-form details summary");
  await summary.click();
  const choose = page.locator("#tex-country");
  await choose.click();
  const dialog = page.locator("dialog[open]");
  const select = dialog.locator("select[name=country]");
  expect(await select.inputValue()).toBe("JP");
  expect(await dialog.locator("dd").innerText()).toBe("United States");
  await select.selectOption({ label: "France" });
  const save = dialog.locator("[type=submit]");
  await save.click();
  await expect
    .poll(() => dialog.locator(".dialog-error").textContent())
    .toContain("Save failed");
  expect(await select.inputValue()).toBe("FR");
  expect(await summary.textContent()).toContain("Japan");
  expect(await page.locator("#error").textContent()).toBe("");
  await save.click();
  await dialog.waitFor({ state: "hidden" });
  expect(requests).toEqual([{ country: "FR" }, { country: "FR" }]);
  expect(await summary.textContent()).toContain("France");
  expect(
    await page.locator("#tex-recommended-languages input").inputValue(),
  ).toBe("fr");
  expect(await page.locator("[name=tex-language]:checked").inputValue()).toBe(
    "ja",
  );
  await choose.click();
  expect(await select.inputValue()).toBe("FR");
  expect(errors).toEqual([]);
});

it("wraps a long detected TeX country as text without clipping", async () => {
  const detectedCountry = "<country>" + "W".repeat(80);
  await open("tex-environment/", {
    "/tex-environment/languages": {
      items: [{ id: "ja" }],
      detectedCountry,
      countryOverride: "XZ",
    },
  });
  await page.setViewportSize({ width: 320, height: 844 });
  await page.locator("#tex-image-form details summary").click();
  await page.locator("#tex-country").click();
  const dialog = page.locator("dialog[open]");
  await checkTextReflow(dialog);
  const value = dialog.locator("dd");
  expect(await dialog.locator("select[name=country]").inputValue()).toBe("XZ");
  expect(await value.textContent()).toBe(detectedCountry);
  expect(
    await value.evaluate(
      (node) =>
        node.clientHeight > parseFloat(getComputedStyle(node).lineHeight) &&
        node.scrollHeight <= node.clientHeight + 1,
    ),
  ).toBe(true);
});

it.each(["ja", "en"] as const)(
  "reports a failed TeX country reset inside its dialog in %s",
  async (locale) => {
    await open("tex-environment/", {}, locale);
    await page.route("**/admin/api/v1/tex-environment/country", (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "FIXTURE", message: "Reset failed" } },
      }),
    );
    await page.locator("#tex-image-form details summary").click();
    await page.locator("#tex-country").click();
    const dialog = page.locator("dialog[open]");
    const failure = dialog.locator(".dialog-error");
    expect(await failure.isVisible()).toBe(false);
    await dialog.locator("#tex-country-clear").click();
    await expect
      .poll(() => dialog.locator(".dialog-error").textContent())
      .toContain("Reset failed");
    await checkResetErrorLayout(dialog);
    expect(await failure.isVisible()).toBe(true);
    expect(await page.locator("#error").textContent()).toBe("");
  },
);

it("keeps JP after a failed TeX country reset and retries in place", async () => {
  const changes: Record<string, unknown> = {
    "/tex-environment/languages": {
      items: [{ id: "ja" }],
      countryOverride: "JP",
      effectiveCountry: "JP",
    },
  };
  await open("tex-environment/", changes);
  await page.setViewportSize({ width: 320, height: 844 });
  const requests: unknown[] = [];
  await page.route("**/admin/api/v1/tex-environment/country", (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 2) {
      changes["/tex-environment/languages"] = {
        items: [{ id: "ja" }],
        effectiveCountry: null,
      };
      return route.fulfill({ json: {} });
    }
    return route.fulfill({
      status: 503,
      json: { error: { code: "FIXTURE", message: "Reset failed" } },
    });
  });
  await page.locator("#tex-image-form details summary").click();
  await page.locator("#tex-country").click();
  const dialog = page.locator("dialog[open]");
  await dialog.locator("#tex-country-clear").click();
  await expect
    .poll(() => dialog.locator(".dialog-error").textContent())
    .toContain("Reset failed");
  expect(await page.locator("#error").textContent()).toBe("");
  expect(await dialog.locator("select[name=country]").inputValue()).toBe("JP");
  await checkTextReflow(dialog);
  expect(await dialog.locator(".tex-detected-country").count()).toBe(0);
  await dialog.locator("#tex-country-clear").click();
  await dialog.waitFor({ state: "hidden" });
  expect(requests).toEqual([{ country: null }, { country: null }]);
  expect(await page.locator("#success").textContent()).toBe(
    messages.countryOverrideRemoved,
  );
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page
        .locator("#success")
        .evaluate(
          (node) =>
            node.getBoundingClientRect().width ===
            document.getElementById("content")?.getBoundingClientRect().width,
        ),
    ).toBe(true);
  }
  expect(await page.locator("#tex-image-form summary").textContent()).toBe(
    messages.languageDisplaySettings,
  );
  await page.locator("#tex-country").click();
  expect(await dialog.locator("select[name=country]").inputValue()).toBe("");
});

const fontsourceStatus = {
  maintenance: "normal",
  worker: "running",
  writeEnabled: true,
  fontsourcePaused: true,
};
const fontsourceToken = "f".repeat(64);

it("shows one pause and asks only after checking files, then submits the reviewed token once", async ({
  annotate,
}) => {
  const changes: Record<string, unknown> = {
    "/system/status": fontsourceStatus,
  };
  const errors = await open("fonts/", changes);
  const notice = page
    .locator("#fontsource-review .notice")
    .filter({ hasText: messages.fontsourcePaused });
  const check = page.locator("#fontsource-preview");
  const dialog = page.locator("dialog[open]");
  await check.waitFor();
  expect(await notice.count()).toBe(1);
  expect(await dialog.count()).toBe(0);
  const calls: unknown[] = [];
  let allowPreview = () => {};
  const pending = new Promise<void>((resolve) => {
    allowPreview = resolve;
  });
  await page.route("**/admin/api/v1/system/fontsource/*", async (route) => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    expect(request.headers()["x-csrf-token"]).toBe("fixture-csrf");
    calls.push(request.postDataJSON());
    if (request.url().endsWith("/preview")) {
      await pending;
      return route.fulfill({ json: { previewToken: fontsourceToken } });
    }
    expect(request.url()).toMatch(/\/confirm$/);
    changes["/system/status"] = answers["/system/status"];
    return route.fulfill({ json: { fontsourcePaused: false } });
  });
  if (process.env.CI)
    await annotate("Fontsource restore notice", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  await check.click();
  await expect.poll(() => calls.length).toBe(1);
  expect(await check.isDisabled()).toBe(true);
  expect(await dialog.count()).toBe(0);
  allowPreview();
  await dialog.waitFor();
  expect(await dialog.textContent()).toContain(messages.fontsourceRisk);
  expect(await dialog.textContent()).not.toContain(fontsourceToken);
  if (process.env.CI)
    await annotate("Fontsource confirmation", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  await dialog.locator("[data-dialog-cancel]").click();
  expect(calls).toEqual([{}]);
  await check.click();
  await dialog
    .getByRole("button", { name: messages.fontsourceConfirm, exact: true })
    .click();
  await dialog.waitFor({ state: "detached" });
  await expect.poll(() => notice.count()).toBe(0);
  expect(await check.count()).toBe(0);
  expect(calls).toEqual([{}, {}, { previewToken: fontsourceToken }]);
  expect(errors).toEqual([]);
});

it("keeps the pause until fresh status arrives after dialog close, then removes it despite a caret", async () => {
  const errors = await open("fonts/", {
    "/system/status": fontsourceStatus,
    "/system/fontsource/preview": { previewToken: fontsourceToken },
    "/system/fontsource/confirm": { fontsourcePaused: false },
  });
  const check = page.locator("#fontsource-preview");
  const notice = page.locator("#fontsource-review .notice");
  await check.click();
  const dialog = page.locator("dialog.admin-dialog");
  await dialog.waitFor();
  const status = "**/admin/api/v1/system/status";
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(status, async (route) => {
    await pending;
    return route.fulfill({ json: answers["/system/status"] });
  });
  const read = page.waitForRequest(status);
  try {
    await dialog
      .getByRole("button", { name: messages.fontsourceConfirm, exact: true })
      .click();
    await dialog.waitFor({ state: "detached" });
    expect((await read).headers()["x-background-refresh"]).toBe("1");
    expect(await notice.isVisible()).toBe(true);
    expect(await check.isDisabled()).toBe(true);
    await notice.evaluate((node) => document.getSelection()?.collapse(node, 0));
  } finally {
    release();
  }
  await notice.waitFor({ state: "detached" });
  expect(await check.count()).toBe(0);
  expect(errors).toEqual([]);
});

it.each(["focus", "selection"])(
  "preserves %s in the notice when another administrator confirms",
  async (state) => {
    const changes: Record<string, unknown> = {
      "/system/status": fontsourceStatus,
    };
    const errors = await open("fonts/", changes);
    const check = page.locator("#fontsource-preview");
    const notice = page.locator("#fontsource-review .notice");
    await check.waitFor();
    if (state === "focus") await check.focus();
    else
      await notice.evaluate((node) =>
        document.getSelection()?.selectAllChildren(node),
      );
    changes["/system/status"] = {
      ...fontsourceStatus,
      worker: "paused",
      fontsourcePaused: false,
    };
    await triggerRefreshAndWaitForBody(
      page,
      "/admin/api/v1/system/status",
      "visibilitychange",
    );
    expect(await notice.isVisible()).toBe(true);
    if (state === "focus")
      expect(
        await check.evaluate((node) => node === document.activeElement),
      ).toBe(true);
    else
      expect(
        await page.evaluate(() => document.getSelection()?.toString()),
      ).toContain(messages.fontsourcePaused);
    expect(errors).toEqual([]);
  },
);

it("refuses invalid previews and requires new review after a conflict", async () => {
  const changes: Record<string, unknown> = {
    "/system/status": fontsourceStatus,
    "/system/fontsource/preview": { previewToken: "bad" },
  };
  const errors = await open("fonts/", changes);
  const check = page.locator("#fontsource-preview");
  const dialog = page.locator("dialog[open]");
  await check.click();
  await expect
    .poll(() => page.locator("#error").textContent())
    .toBe(messages.fontsourceFailed);
  expect(await dialog.count()).toBe(0);
  changes["/system/fontsource/preview"] = { previewToken: fontsourceToken };
  let writes = 0;
  await page.route("**/admin/api/v1/system/fontsource/confirm", (route) => {
    writes++;
    return route.fulfill({
      status: 409,
      json: { error: { code: "FONTSOURCE_REVIEW_FAILED" } },
    });
  });
  await check.click();
  const submit = dialog.locator("[type=submit]");
  await submit.click();
  await expect
    .poll(() => dialog.textContent())
    .toContain(messages.fontsourceFailed);
  expect(await submit.isDisabled()).toBe(true);
  await dialog
    .locator("form")
    .evaluate((form: HTMLFormElement) => form.requestSubmit());
  await dialog.locator("[data-dialog-cancel]").click();
  await check.click();
  await submit.waitFor();
  changes["/system/status"] = answers["/system/status"];
  await refresh();
  await expect.poll(() => submit.isDisabled()).toBe(true);
  expect(writes).toBe(1);
  expect(errors).toEqual([]);
});

it("keeps a single pause notice without an action while writes are blocked", async () => {
  const changes: Record<string, unknown> = {
    "/system/status": { ...fontsourceStatus, maintenance: "lockdown" },
  };
  const errors = await open("fonts/", changes);
  await page.locator("#fontsource-review").waitFor();
  expect(await page.locator("#fontsource-preview").count()).toBe(0);
  expect(
    await page
      .locator("#fontsource-review .notice")
      .filter({ hasText: messages.fontsourcePaused })
      .count(),
  ).toBe(1);
  changes["/system/status"] = fontsourceStatus;
  await refresh();
  await page.locator("#fontsource-preview").waitFor();
  expect(
    await page
      .locator("#fontsource-review .notice")
      .filter({ hasText: messages.fontsourcePaused })
      .count(),
  ).toBe(1);
  expect(errors).toEqual([]);
});
