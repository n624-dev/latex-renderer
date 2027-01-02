import {
  checkScreenSpacing,
  checkTextReflow,
} from "../helpers/browser-layout.js";
import { expect, it } from "vitest";
import {
  openScreen,
  useScreenFixture,
  screens,
} from "../helpers/browser-screens.js";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import { jobId } from "../fixtures/accessibility-answers.js";

const open = useScreenFixture();
const t = adminCatalog("en");
it.each([
  "login",
  "recovery",
  "expired login",
  "login: request",
  "login: waiting",
  "login: declined",
  "login: full",
])("keeps all four English links in complete rows on %s", async (name) => {
  const { page, origin } =
    name === "recovery" ? await open() : await openScreen(open, name, "en-US");
  try {
    if (name === "recovery")
      await page.goto(origin + "/login/recovery/?locale=en");
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      const links = await page.locator(".auth .links a").evaluateAll((nodes) =>
        nodes.map((node) => {
          const { top, left, right, width, height } =
            node.getBoundingClientRect();
          return { top, left, right, width, height };
        }),
      );
      expect(links).toHaveLength(4);
      for (const link of links) {
        expect(link.left).toBeGreaterThanOrEqual(0);
        expect(link.right).toBeLessThanOrEqual(width);
        expect(links.filter((other) => other.top === link.top)).toHaveLength(
          width === 320 ? 2 : 4,
        );
        if (width <= 390) {
          expect(link.width).toBeGreaterThanOrEqual(44);
          expect(link.height).toBeGreaterThanOrEqual(44);
        }
      }
    }
  } finally {
    await page.close();
  }
});

it.each(["/app/", "/admin/"])(
  "only links to an available code entry page on %s",
  async (path) => {
    for (const available of [false, true]) {
      const { page, origin, connectionChecks } = await open({
        "/oauth/relay": available,
      });
      try {
        await page.goto(origin + path);
        await page
          .locator(".top [data-account]:not([hidden])")
          .waitFor({ state: "attached" });
        const menu = page.locator(".top .menu > summary").first();
        const link = page.locator('.top a[href="/oauth/relay"]');
        if (path === "/app/")
          expect(
            await page
              .locator('.top a[href="/app/fonts/"] svg.lucide-type')
              .count(),
          ).toBe(1);
        expect(await link.count()).toBe(0);
        expect(connectionChecks).toEqual([]);
        await menu.click();
        await expect.poll(() => connectionChecks).toEqual(["HEAD"]);
        if (available) {
          await link.waitFor();
          expect(await link.innerText()).toBe(t.aiIntegrations);
        } else expect(await link.count()).toBe(0);
        await menu.click();
        await menu.click();
        expect(await link.isVisible()).toBe(available);
        expect(connectionChecks).toEqual(["HEAD"]);
      } finally {
        await page.close();
      }
    }
  },
);

it("asks again for AI connections after no answer or a server error", async () => {
  const { page, origin } = await open();
  try {
    let checks = 0;
    await page.route(origin + "/oauth/relay", (route) =>
      ++checks === 1
        ? route.abort()
        : checks === 2
          ? route.fulfill({ status: 502 })
          : route.fulfill({
              status: 204,
              headers: { "X-Renderer-Connection-Codes": "available" },
            }),
    );
    await page.goto(origin + "/app/");
    await page
      .locator(".top [data-account]:not([hidden])")
      .waitFor({ state: "attached" });
    const menu = page.locator(".top .menu > summary").first();
    const failed = page.waitForEvent("requestfailed");
    await menu.click();
    await failed;
    const link = page.locator('.top a[href="/oauth/relay"]');
    await expect
      .poll(async () => {
        await menu.click();
        return link.count();
      })
      .toBe(1);
    expect(checks).toBe(3);
  } finally {
    await page.close();
  }
});

it.each(["admin: rotate API key", "admin: revoke API key"])(
  "identifies the key by name and separates the warning on %s",
  async (name) => {
    const { page } = await openScreen(open, name);
    try {
      const dialog = page.locator("dialog[open]");
      expect(await dialog.innerText()).not.toContain("key-active");
      expect(
        await dialog.locator(".dialog-summary strong").first().innerText(),
      ).toBe("Active");
      await dialog.locator(".dialog-summary > dl + .notice").waitFor();
      await checkScreenSpacing(page);
    } finally {
      await page.close();
    }
  },
);

it.each([
  ["ja-JP", "Etc/GMT-9", "日時はGMT+9", "2026/12/26 21:00", "2027/01/02 18:00"],
  [
    "en-US",
    "UTC",
    "Times in UTC",
    "12/26/2026, 12:00 PM",
    "01/02/2027, 09:00 AM",
  ],
] as const)(
  "shows one time zone per page and approval dialog in %s",
  async (locale, zone, label, requested, retry) => {
    const { page, origin } = await open(
      screens["admin: approve"]?.answers,
      locale,
      zone,
    );
    try {
      const lang = new Intl.Locale(locale).language;
      await page.goto(origin + "/admin/users/?locale=" + lang);
      await page.locator("[data-review]").click();
      const dialog = page.locator("dialog[open]");
      await dialog.locator("time").waitFor();
      expect(await page.locator("#admin-title + .tz").allInnerTexts()).toEqual([
        label,
      ]);
      expect(await dialog.locator(".tz").allInnerTexts()).toEqual([label]);
      expect(
        (await dialog.locator("time").innerText()).replace(/\s/g, " "),
      ).toBe(requested);
      expect(
        (await page.locator(".pending-requests").innerText()).replace(
          /\s/g,
          " ",
        ),
      ).toContain(requested);
      await page.route("**/auth/request", (route) =>
        route.fulfill({
          json: { state: "cooldown", retryAt: "2027-01-02T09:00:59Z" },
        }),
      );
      await page.goto(origin + "/login/?request=1&locale=" + lang);
      await page.locator('[data-request-state="cooldown"]').waitFor();
      expect(await page.locator(".login-panel .tz").allInnerTexts()).toEqual([
        label,
      ]);
      expect(
        (await page.locator("#login-message").innerText()).replace(/\s/g, " "),
      ).toContain(retry);
    } finally {
      await page.close();
    }
  },
);

it("shows which offset a local expiry uses when the clock repeats", async () => {
  const screen = screens["admin: issue API key"];
  if (!screen) throw new Error("Missing issue screen");
  const { page, origin } = await open(
    screen.answers,
    "en-US",
    "America/New_York",
  );
  try {
    await page.setViewportSize({ width: 320, height: 850 });
    await page.goto(origin + screen.path);
    await page.locator(screen.ready).first().waitFor();
    await screen.prepare?.(page);
    const dialog = page.locator("dialog[open]");
    const field = dialog.locator('input[name="expiresAt"]');
    const zone = dialog.locator(".tz");
    expect(await zone.innerText()).toBe(
      "Times in ① EST (GMT-5), ② EDT (GMT-4)",
    );
    expect(await field.getAttribute("aria-describedby")).toBe(
      await zone.getAttribute("id"),
    );
    for (const [value, mark] of [
      ["2026-11-01T01:30", "②"],
      ["2026-11-01T02:30", "①"],
    ] as const) {
      await field.fill(value);
      expect(await dialog.locator("[data-zone-mark]").innerText()).toBe(mark);
      await checkTextReflow(dialog);
    }
  } finally {
    await page.close();
  }
});
it("names the account search and expiry time zone when issuing a key", async () => {
  const { page } = await openScreen(open, "admin: issue API key");
  try {
    const dialog = page.locator("dialog[open]");
    expect(
      await dialog
        .getByLabel(t.searchServiceAccounts, { exact: true })
        .isVisible(),
    ).toBe(true);
    expect(await dialog.locator(".dialog-description").innerText()).toBe(
      t.theNewKeyAppearsOnlyOnce,
    );
    const expiry = await dialog
      .locator('label:has([name="expiresAt"])')
      .innerText();
    expect(expiry).toContain(t.expires);
    expect(expiry).not.toMatch(/\(.+\)/);
    expect(await dialog.locator(".tz").innerText()).toMatch(/^Times in .+/);
  } finally {
    await page.close();
  }
});

it("keeps the Japanese select-all label on one line in desktop search", async () => {
  const { page } = await openScreen(open, "editor: search", "ja-JP");
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const button = page.locator(
      "#editor-source .cm-search button[name=select]",
    );
    expect(await button.innerText()).toBe("すべて選択");
    expect(
      await button.evaluate(async (element) => {
        await document.fonts.ready;
        const range = document.createRange();
        range.selectNodeContents(element);
        return new Set([...range.getClientRects()].map((rect) => rect.top))
          .size;
      }),
    ).toBe(1);
  } finally {
    await page.close();
  }
});

it("names failing services and keeps the dashboard action under its text", async () => {
  const { page, origin } = await open();
  try {
    await page.setViewportSize({ width: 390, height: 820 });
    await page.goto(origin + "/admin/");
    const alert = page.locator("#dashboard-status .alerts li");
    await alert.waitFor();
    await checkScreenSpacing(page);
    expect(await alert.locator("dt").allTextContents()).toEqual([
      t.aiIntegrations,
    ]);
    expect(await alert.locator("dd").innerText()).toBe(t.unavailable);
    expect(
      await alert.evaluate(
        (el) =>
          getComputedStyle(el.querySelector(".btn") ?? el).gridColumnStart,
      ),
    ).toBe("2");
    await page.goto(origin + "/admin/system/");
    expect(await page.locator(".lead-state").first().innerText()).toContain(
      t.systemIssueState
        .replace("{name}", t.aiIntegrations)
        .replace("{state}", t.unavailable),
    );
    const services = page.locator("details[data-service-list]");
    expect(await services.count()).toBe(1);
    expect(await services.locator("summary").innerText()).toContain(t.service);
    expect(await services.locator("h2").count()).toBe(0);
    expect(await services.locator("[data-icon=warning]").innerText()).toBe(
      t.unavailable,
    );
  } finally {
    await page.close();
  }
});

it.each([
  ["/admin/settings/", ".val", t.effectiveValue],
  ["/admin/settings/", "td:nth-child(4)", t.hostDefault],
  ["/admin/sources/", "td:nth-child(5)", t.convert],
  ["/admin/api-keys/", "td:nth-child(5)", t.expires],
])("restores the phone column name on %s %s", async (path, selector, label) => {
  const { page, origin } = await open();
  try {
    await page.setViewportSize({ width: 390, height: 820 });
    await page.goto(origin + path);
    const cell = page.locator(selector).first();
    await cell.waitFor();
    expect(await cell.getAttribute("data-label")).toBe(label);
    const content = await cell.evaluate(
      (el) => getComputedStyle(el, "::before").content,
    );
    expect(
      content.includes(label) || content.includes("attr(data-label)"),
    ).toBe(true);
    await page.setViewportSize({ width: 1440, height: 820 });
    expect(
      await cell.evaluate((el) => getComputedStyle(el, "::before").content),
    ).toBe("none");
  } finally {
    await page.close();
  }
});

it.each([
  [
    "project_output_mode",
    { oldValue: 2, newValue: 4 },
    t.finalOnly,
    t.latestSuccess,
  ],
  [
    "allow_project_artifact_pinning",
    { currentValue: 1, proposedValue: 0 },
    t.storageYes,
    t.storageNo,
  ],
] as const)(
  "shows words for stored %s in audit rows and details",
  async (key, metadata, before, after) => {
    const { page, origin } = await open({
      "/admin/api/v1/audit-logs": {
        items: [
          {
            id: "log",
            created_at: "2026-10-19T00:00:00Z",
            action: "system.config_updated",
            actor_type: "system",
            target_type: "system_setting",
            target_id: key,
            result: "success",
            metadata_json: JSON.stringify(metadata),
          },
        ],
        total: 1,
        page: 1,
        pageSize: 50,
        totalPages: 1,
      },
    });
    try {
      await page.goto(origin + "/admin/audit-logs/");
      await page.locator("#audit-table summary").first().click();
      expect(await page.locator("#audit-table").textContent()).toContain(
        before + " → " + after,
      );
      await page.locator("[data-log]").first().click();
      const dialog = page.locator("dialog[open]");
      await dialog.locator("dl").waitFor();
      expect(await dialog.locator("dd").allTextContents()).toEqual(
        expect.arrayContaining([before, after]),
      );
      expect(await dialog.locator("details pre").textContent()).toContain(
        after,
      );
    } finally {
      await page.close();
    }
  },
);
it.each([
  ["operator.projectOutputMode", "operator.allowProjectArtifactPinning"],
  ["project_output_mode", "allow_project_artifact_pinning"],
  ["PROJECT_OUTPUT_MODE", "ALLOW_PROJECT_ARTIFACT_PINNING"],
] as const)(
  "labels both retention changes in one server event for %s and %s",
  async (mode, pinning) => {
    const reason = "Review <2> settings";
    const { page, origin } = await open({
      "/admin/api/v1/audit-logs": {
        items: [
          {
            id: "log",
            created_at: "2026-10-19T00:00:00Z",
            action: "server.settings.applied",
            actor_type: "local",
            actor_id: "server-setup",
            target_type: "system",
            target_id: "server-settings",
            result: "success",
            metadata_json: JSON.stringify({
              reason,
              changes: [
                { name: mode, before: 2, after: 4 },
                { name: pinning, before: 1, after: 0 },
              ],
            }),
          },
        ],
        total: 1,
        page: 1,
        pageSize: 50,
        totalPages: 1,
      },
    });
    try {
      const row = page.locator("#audit-table tbody tr:not(.audit-changes)");
      for (const locale of ["ja", "en"] as const) {
        const labels = adminCatalog(locale);
        await page.goto(origin + "/admin/audit-logs/?locale=" + locale);
        const changes = page.locator("#audit-table tr + .audit-changes");
        await changes.waitFor();
        expect(await page.locator("#audit-table th").allTextContents()).toEqual(
          [
            labels.auditEvent,
            labels.result,
            labels.actor,
            labels.target,
            labels.date,
            labels.actions,
          ],
        );
        expect(await row.locator("td.main").textContent()).not.toContain("→");
        expect(await changes.locator("strong").innerText()).toBe(
          labels.auditChanges,
        );
        expect(await changes.locator("dt").allTextContents()).toEqual([
          labels.projectOutputMode,
          labels.pinningSetting,
        ]);
        expect(await changes.locator("dd").allTextContents()).toEqual([
          `${labels.finalOnly} → ${labels.latestSuccess}`,
          `${labels.storageYes} → ${labels.storageNo}`,
        ]);
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 900 });
          expect(
            await changes.evaluate((el) => el.scrollWidth <= el.clientWidth),
          ).toBe(true);
          expect(await row.locator("summary").isVisible()).toBe(true);
        }
      }
      await row.locator("summary").click();
      await row.locator("[data-log]").click();
      const dialog = page.locator("dialog[open]");
      await dialog.locator("dl").waitFor();
      const fields = await dialog
        .locator("dl dt")
        .evaluateAll((terms) =>
          terms.map((term) => [
            term.textContent,
            term.nextElementSibling?.textContent,
          ]),
        );
      expect(fields).toEqual(
        expect.arrayContaining([
          [`${t.projectOutputMode} — ${t.oldValue}`, t.finalOnly],
          [`${t.projectOutputMode} — ${t.newValue}`, t.latestSuccess],
          [`${t.pinningSetting} — ${t.oldValue}`, t.storageYes],
          [`${t.pinningSetting} — ${t.newValue}`, t.storageNo],
          [t.reason, reason],
        ]),
      );
      const record = JSON.parse(
        (await dialog.locator("details pre").textContent()) ?? "",
      ) as { metadata_json: string };
      expect(JSON.parse(record.metadata_json)).toEqual({
        reason,
        changes: [
          { name: mode, before: t.finalOnly, after: t.latestSuccess },
          { name: pinning, before: t.storageYes, after: t.storageNo },
        ],
      });
    } finally {
      await page.close();
    }
  },
);
it("shows the setting change and reason with the original record still available", async () => {
  const { page, origin } = await open({
    "/admin/api/v1/audit-logs": {
      items: [
        {
          id: "log",
          created_at: "2026-10-19T00:00:00Z",
          action: "system.config_updated",
          actor_type: "system",
          target_type: "system_setting",
          target_id: "max_queue_length",
          result: "success",
          metadata_json: JSON.stringify({
            oldValue: 0,
            newValue: 32,
            reason: "<test>",
          }),
        },
      ],
      total: 1,
      page: 1,
      pageSize: 50,
      totalPages: 1,
    },
  });
  try {
    await page.goto(origin + "/admin/audit-logs/");
    await page.locator("#audit-table summary").first().click();
    await page.locator("[data-log]").first().click();
    const dialog = page.locator("dialog[open]");
    await dialog.locator("dl").waitFor();
    expect(await dialog.locator("dd").allTextContents()).toEqual(
      expect.arrayContaining([t.maximumQueueLength, "0", "32", "<test>"]),
    );
    expect(await dialog.locator("details pre").textContent()).toContain(
      "max_queue_length",
    );
  } finally {
    await page.close();
  }
});

it.each([
  "app: render options",
  "editor: conflict",
  "editor: search",
  "app: source",
  "admin: backups",
  "admin: updates",
  "app: environment",
])("keeps the phone layout usable on %s", async (name) => {
  const screen = screens[name];
  if (!screen) throw new Error(name);
  const { page, origin } = await open(screen.answers);
  try {
    await page.setViewportSize({ width: 390, height: 850 });
    await page.goto(origin + screen.path);
    await page.locator(screen.ready).first().waitFor();
    if (name === "editor: search") {
      const keys = page.locator("#editor-keys button");
      await keys.first().waitFor();
      const edges = await keys.evaluateAll((buttons) =>
        buttons.map((button) => {
          const style = getComputedStyle(button);
          return [
            style.borderTopWidth,
            style.borderInlineStartWidth,
            style.borderInlineEndWidth,
          ];
        }),
      );
      expect(edges).toEqual([
        ["1px", "1px", "1px"],
        ["1px", "0px", "1px"],
        ["1px", "0px", "1px"],
        ["1px", "0px", "1px"],
      ]);
    }
    await screen.prepare?.(page);
    if (name === "app: render options") {
      expect(await page.locator("#render-target").inputValue()).toBe("");
      expect(
        await page
          .locator('#render-target option[value="key-active"]')
          .getAttribute("aria-label"),
      ).toBe("Name: Active — Owner: Owner — Service account: Integration");
      expect(await page.locator("#render-now,#batch-limits").count()).toBe(0);
      await page.locator("#render-target").selectOption("key-active");
      expect(await page.locator("#result-owner").innerText()).toContain(
        "Owner",
      );
      expect(
        await page.locator("#render-target option:checked").textContent(),
      ).toBe("Active (Owner, Integration)");
      expect(await page.locator("#app-output-summary dd").innerText()).toBe(
        "Owner",
      );
      const form = page.locator("#app-render-form");
      const options = page.locator("#app-render-options > summary");
      const attribution = "Result owner";
      expect(await form.innerText()).not.toContain("Results belong to");
      expect((await form.innerText()).split(attribution)).toHaveLength(2);
      await options.click();
      expect(await page.locator("#render-target").isHidden()).toBe(true);
      expect(await page.locator("#app-output-summary").innerText()).toContain(
        attribution,
      );
      expect(await page.locator("#result-owner").innerText()).toBe("Owner");
      await options.click();
      await page.locator("#render-target").selectOption("");
      expect(await page.locator("#result-owner").textContent()).toBe("");
      expect(await form.innerText()).not.toContain(attribution);
      expect(await page.locator("#app-output-summary dt").count()).toBe(3);
      await page.locator("#render-target").selectOption("key-active");
      expect((await form.innerText()).split(attribution)).toHaveLength(2);
      expect(await page.locator("#app-upload-source").innerText()).toBe(
        t.registerInputFiles,
      );
      expect(
        await page
          .locator("#app-entrypoints .check")
          .first()
          .evaluate((el) => {
            const box = el.querySelector("input"),
              file = el.querySelector("span");
            return (
              !!box &&
              !!file &&
              file.getBoundingClientRect().left -
                box.getBoundingClientRect().right <
                16
            );
          }),
      ).toBe(true);
    } else if (name === "editor: conflict") {
      expect(
        await page.locator("#editor-conflict-local-title").textContent(),
      ).toBe("My edits (unsaved)");
      expect(
        await page
          .locator("#editor-conflict-dialog .foot")
          .evaluate((el) => getComputedStyle(el).gap),
      ).toBe("8px");
      for (const text of await page
        .locator("#editor-more .item")
        .allTextContents())
        expect(text).not.toMatch(/…$/);
    } else if (name === "editor: search") {
      const panel = page.locator(".cm-search");
      expect(
        (await panel.locator("[name=close]").boundingBox())?.width,
      ).toBeGreaterThanOrEqual(44);
      expect(
        await panel
          .locator("label")
          .evaluateAll(
            (labels) =>
              new Set(labels.map((el) => el.getBoundingClientRect().top)).size,
          ),
      ).toBe(1);
      await page.setViewportSize({ width: 1440, height: 900 });
      const rows = await panel.evaluate((el) => {
        const top = (selector: string) =>
          el.querySelector(selector)?.getBoundingClientRect().top ?? -1;
        return {
          search: top(".cm-textfield"),
          options: top("label"),
          replace: top("input[name=replace]"),
          action: top("button[name=replace]"),
        };
      });
      expect(rows.options).toBeGreaterThan(rows.search);
      expect(rows.replace).toBeGreaterThan(rows.options);
      expect(Math.abs(rows.action - rows.replace)).toBeLessThan(5);
    } else if (name === "app: source") {
      expect(
        await page.locator("#app-source-detail .crumb").getAttribute("href"),
      ).toBe("/app/storage/?inputs=true");
    } else if (name === "admin: backups") {
      expect(
        await page.locator("#stored-backups tbody tr").last().innerText(),
      ).toContain(t.backupWillDelete);
    } else if (name === "admin: updates") {
      expect(await page.locator("#update-versions").innerText()).toContain(
        t.updateServiceHint,
      );
      expect(await page.locator("#update-versions").innerText()).toContain(
        t.stableChannel,
      );
    } else {
      const labels = page
        .locator(".engine-table tbody tr")
        .first()
        .locator('td .phone-only[aria-hidden="true"]:visible');
      expect(await labels.allTextContents()).toEqual(["PDF", "SVG"]);
      expect(
        await page
          .locator(".engine-table .st")
          .first()
          .evaluate((el) => getComputedStyle(el).columnGap),
      ).toBe("6px");
      await page.setViewportSize({ width: 1440, height: 850 });
      expect(await labels.count()).toBe(0);
      const lines = await page
        .locator(".engine-table tbody tr")
        .first()
        .locator("th,td")
        .evaluateAll((cells) =>
          cells.map((el) => getComputedStyle(el).borderTopColor),
        );
      expect(lines).toHaveLength(3);
      expect(new Set(lines).size).toBe(1);
    }
  } finally {
    await page.close();
  }
});

it.each([
  ["UNKNOWN", "conversionFailed"],
  ["RENDERER_MEMORY_LIMIT", "renderMemoryHelp"],
  ["LATEX_COMPILE_TIMEOUT", "renderTimeoutHelp"],
  ["LATEX_COMPILE_FAILED", "renderTexHelp"],
] as const)(
  "explains %s and keeps the server message in technical details",
  async (errorCode, key) => {
    const { page, origin } = await open(
      {
        [`/api/v1/jobs/${jobId}`]: {
          id: jobId,
          status: "failed",
          errorCode,
          errorMessage: "Original text",
          retentionExpiresAt: "2099-01-02T00:00:00Z",
          artifacts: [],
          previews: [],
        },
      },
      "ja-JP",
    );
    try {
      await page.goto(`${origin}/app/jobs/${jobId}/?locale=ja`);
      expect(await page.locator(".issues h2").innerText()).toBe(
        appCatalog("ja")[key],
      );
      if (key === "conversionFailed")
        expect(await page.locator(".issues h2 + p").innerText()).toBe(
          appCatalog("ja").renderFailureHelp,
        );
      expect(
        await page.locator(".job-technical .diagnostic").textContent(),
      ).toContain("Original text");
    } finally {
      await page.close();
    }
  },
);

it.each(["app: projects", "app: storage"])(
  "labels revision counts on phones in %s",
  async (name) => {
    const { page } = await openScreen(open, name, "ja-JP");
    try {
      const cell = page
        .locator(
          "#app-projects tbody td:has(.wide-count), #storage-projects td:has(.wide-count)",
        )
        .first();
      const count = await cell.locator(".wide-count").innerText();
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await cell.innerText()).toBe(`改訂${count}件`);
      await page.setViewportSize({ width: 1440, height: 900 });
      expect(await cell.innerText()).toBe(count);
    } finally {
      await page.close();
    }
  },
);

it("keeps each permission value below its name on phones", async () => {
  const { page, origin } = await open();
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + "/admin/docs/");
    const cells = page.locator("#api-permissions .responsive-table td");
    await cells.first().waitFor();
    expect(
      await cells.evaluateAll((items) =>
        items.every((el) => getComputedStyle(el).flexBasis === "100%"),
      ),
    ).toBe(true);
  } finally {
    await page.close();
  }
});

for (const role of ["owner", "admin"])
  it(
    "limits backup growth in audit results for " + role,
    async ({ annotate }) => {
      const event = {
        id: "end",
        created_at: "2026-12-30T10:00:00Z",
        actor_type: "system",
        target_type: "system",
        target_id: "backup_create_" + "a".repeat(32),
        action: "backup.create_requested",
        result: "failed",
        outcome: "failed",
        backupFailure: "data_growth",
        metadata_json: '{"error":"/private/path"}',
      };
      const { page, origin } = await open(
        {
          "/admin/api/v1/me": {
            userId: "user",
            displayName: "Pat",
            role,
            requestCount: 0,
          },
          "/admin/api/v1/audit-logs": {
            items: [
              {
                id: "start",
                created_at: "2026-12-30T09:55:00Z",
                actor_type: event.actor_type,
                action: event.action,
                target_type: event.target_type,
                target_id: event.target_id,
                result: "requested",
                outcome: "failed",
                completion: event,
              },
            ],
            total: 1,
            page: 1,
            pageSize: 50,
            totalPages: 1,
          },
        },
        "ja-JP",
      );
      try {
        await page.goto(origin + "/admin/audit-logs/?locale=ja");
        const result = page.locator("#audit-table tbody .state");
        expect(await result.innerText()).toBe(
          role === "owner" ? "失敗 (実行中にデータが増えた)" : "失敗",
        );
        expect(
          await page
            .locator('#audit-filter [name="outcome"] [value="failed"]')
            .innerText(),
        ).toBe("失敗");
        expect(await page.locator("#audit-table").innerText()).not.toMatch(
          /data_growth|private|backup_create_/,
        );
        if (process.env.CI && role === "owner")
          await annotate("Backup failure in audit history", {
            body: await page.screenshot({ fullPage: true }),
            contentType: "image/png",
          });
      } finally {
        await page.close();
      }
    },
  );
