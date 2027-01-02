import type { HostnameStatus } from "../../deploy/scripts/server-setup-hostname.mjs";
import { publish } from "../fixtures/installation-return.js";
import {
  checkInlineNotice,
  checkScreenSpacing,
  checkSingleLine,
  checkTextReflow,
} from "../helpers/browser-layout.js";
import type { Browser, Locator, Page } from "playwright";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  deliveryReview,
  changeDelivery,
} from "../../deploy/scripts/setup-notifications.mjs";
import type { DeliverySettings } from "../../deploy/scripts/notification-settings.mjs";
import {
  startServerSetupWeb,
  type SetupIngressPolicy,
} from "../../deploy/scripts/server-setup-web.mjs";
import type { SetupBackupRetention } from "../../deploy/scripts/server-setup-backup.mjs";
import { runServerSetupCui } from "../../deploy/scripts/server-setup-cui.mjs";
import { createIngressSetupWizard } from "../../deploy/scripts/server-setup-initial-host.mjs";
import { createExistingSetupWizardHost } from "../../deploy/scripts/server-setup-operations.mjs";
import {
  setupTexts,
  terminalSetupText,
} from "../../deploy/scripts/setup-messages.mjs";
import {
  importServerSetupReview,
  initialServerSetupDefaults,
  patchServerSetupReview,
  type ServerSetupReview,
  type ServerSetupSessionHost,
} from "../../packages/server-setup-core/src/index.mjs";
import { ingressTlsFixture } from "../fixtures/server-ingress.js";
import {
  displayLocales,
  type DisplayLocale,
} from "../../packages/shared/src/locale.js";

let browser: Browser;
const fixtures: {
  page: Page;
  web: Awaited<ReturnType<typeof startServerSetupWeb>>;
}[] = [];
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.page.close();
    f.web.close();
    await f.web.closed;
  }
});
afterAll(async () => {
  await browser.close();
});

async function openSetup(
  page: Page,
  web: Awaited<ReturnType<typeof startServerSetupWeb>>,
) {
  const [response] = await Promise.all([
    page.waitForResponse(web.origin + "/api/session"),
    page.goto(web.bootstrapUrl),
  ]);
  // Report bootstrap rejection before waiting for controls that stay hidden.
  expect(response.status(), "Setup session exchange").toBe(200);
}

const model = () =>
  importServerSetupReview(
    [
      "DEPLOYMENT_MODE=standalone",
      "AUTH_MODE=password",
      "PUBLIC_ORIGIN=https://renderer.example.test",
      "RENDERER_PUBLIC_URL=https://renderer.example.test",
      "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
      "STORAGE_ROOT=/var/lib/latex-renderer/storage",
      `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
      "",
    ].join("\n"),
  );
async function fixture(
  mobile = false,
  supplied?: ServerSetupSessionHost,
  options?: Parameters<typeof startServerSetupWeb>[1],
) {
  const apply = vi.fn(),
    preview = vi.fn((review: ServerSetupReview) => ({ review }));
  const web = await startServerSetupWeb(
    supplied ?? { current: model, preview, apply },
    {
      terms: () => Promise.resolve("https://ca.example.test/terms"),
      ...options,
    },
  );
  const page = await newTestPage(browser, {
    locale: "ja-JP",
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1200, height: 800 },
  });
  fixtures.push({ page, web });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openSetup(page, web);
  if (
    supplied?.scope === "initial-prepared-host" ||
    supplied?.scope === "ingress-prepared-host"
  ) {
    await page.locator("#network-settings").waitFor();
  } else {
    await page.locator("#open-runtime").click();
    await page.locator("#runtime-settings").waitFor();
  }

  return { apply, preview, web, page, errors };
}

async function changeLanguage(page: Page, locale: DisplayLocale) {
  const menu = page.locator("header summary");
  await menu.click();
  await page.locator("header select").selectOption(locale);
  await page.locator(`html[lang=${locale}]`).waitFor();
  await menu.click();
}

async function checkCommand(line: Locator, width: number) {
  const code = line.locator("code");
  await checkSingleLine(code);
  await checkTextReflow(line);
  expect(
    await code.evaluate((node) => node.scrollWidth > node.clientWidth),
  ).toBe(width <= 390);
  if (width <= 390) {
    await code.focus();
    await code.press("ArrowRight");
    await expect
      .poll(() => code.evaluate((node) => node.scrollLeft))
      .toBeGreaterThan(0);
  }
}

for (const [locale, width] of [
  ["de", 320],
  ["ja", 320],
  ["ja", 390],
  ["ja", 1280],
  ["en", 320],
  ["en", 390],
  ["en", 1200],
  ["en", 1280],
] as const) {
  it(`keeps terminal guidance and ambiguous hints off the ${locale} overview at ${width}px`, async ({
    annotate,
  }) => {
    const preview = vi.fn(),
      apply = vi.fn();
    const web = await startServerSetupWeb({ current: model, preview, apply });
    const page = await newTestPage(browser, {
      locale,
      viewport: { width, height: 850 },
    });
    fixtures.push({ web, page });
    const unexpected: string[] = [];
    const allowed = new Set([
      "/",
      "/style.css",
      "/script.js",
      "/api/session",
      "/api/status",
      "/api/network",
      "/api/overview",
      "/api/continue",
      "/favicon.ico",
    ]);
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === web.origin && allowed.has(url.pathname) && !url.search)
        return route.continue();
      unexpected.push(url.pathname);
      return route.abort();
    });
    await openSetup(page, web);
    const box = page.locator("#overview");
    await page.locator("#read-publicUrl").waitFor();
    await checkSingleLine(page.locator("#deadline time"));
    await checkTextReflow(page.locator("#deadline"));
    const next = locale === "ja" ? "en" : "ja";
    for (const language of [locale, next] as const) {
      if (language !== locale) await changeLanguage(page, next);
      const labels = setupTexts(language);
      expect(
        await box.locator("#font-status, #hint-runtime, #hint-idle").count(),
      ).toBe(0);
      const text = await box.textContent();
      for (const omitted of [
        labels.fontStatus,
        labels.fontPolicy,
        labels.fontAuthorization,
        labels.fontSafety,
        labels.fontRetirementCheck,
        labels.fontArchiveCheck,
        labels.fontDelivery,
        labels.fontAccount,
        labels.fontAdmin,
        labels.fontCli,
        "n624-latex admin system font-updates --format text",
      ])
        expect(text).not.toContain(omitted);
      expect(await box.locator("#hint-delivery").textContent()).toBe(
        new Intl.ListFormat(language).format(["Webhook", "SMTP"]),
      );
      for (const key of ["runtime", "idle"])
        expect(await box.locator("#open-" + key).isEnabled()).toBe(true);
      await checkTextReflow(box);
      await checkSingleLine(box.locator("#hint-relayHttps"));
      if (
        language === locale &&
        (process.env.CI === "true" || process.env.CI === "1")
      )
        await annotate(`setup-overview-${locale}-${width}`, {
          contentType: "image/png",
          body: await box.screenshot(),
        });
    }
    const refresh = () =>
      page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
    await page.route(
      "**/api/overview",
      (route) => route.fulfill({ status: 503, json: {} }),
      { times: 2 },
    );
    await refresh();
    const bar = page.locator("#connection");
    await page.locator("#reconnect").waitFor();
    expect(await page.locator("#health").isVisible()).toBe(false);
    expect(await page.locator("#open-runtime").isDisabled()).toBe(true);
    expect(await page.locator("#open-idle").isDisabled()).toBe(true);
    expect(await box.locator(".line button:enabled").count()).toBe(0);
    await checkInlineNotice(bar, box);
    await page.locator("#reconnect").click();
    await page.locator("#decision[open]").waitFor();
    expect(await page.locator("#impact code").allTextContents()).toEqual([
      expect.stringContaining("ssh -N -L"),
      "sudo n624-latex server setup --web",
    ]);
    await page.locator("#decision [value=cancel]").click();
    await refresh();
    await page.locator('#connection[data-connection="offline"]').waitFor();
    expect(await box.locator(".line button:enabled").count()).toBe(0);
    expect(await page.locator("#reconnect").isEnabled()).toBe(true);
    await refresh();
    await expect
      .poll(() => page.locator("#last-read").textContent())
      .toBe(setupTexts(next).connectedAgain);
    await checkInlineNotice(bar, box);
    expect(await page.locator("#health").isVisible()).toBe(true);
    expect(await page.locator("#open-runtime").isEnabled()).toBe(true);
    expect(await page.locator("#open-idle").isEnabled()).toBe(true);
    expect(await page.locator("#reconnect").isVisible()).toBe(false);
    expect(unexpected).toEqual([]);
    expect(preview).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });
}

describe("real server-settings Web flow", () => {
  it("keeps settings locked until an interrupted setup is recovered after reconnecting", async () => {
    const recover = vi.fn(() => ({ committed: true }));
    const apply = vi.fn();
    const web = await startServerSetupWeb(
      { current: model, preview: vi.fn(), apply, recover },
      {
        dashboard: {
          setupOverview: () => Promise.resolve({ recovery: "existing" }),
          setupOwners: () => [],
          setupTerms: () => Promise.resolve(""),
          setupPoints: () => Promise.resolve({}),
          setupAction: vi.fn(),
        },
      },
    );
    const page = await newTestPage(browser, { locale: "en" });
    fixtures.push({ page, web });
    const refresh = () =>
      page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
    const failRead = () =>
      page.route(
        web.origin + "/api/overview",
        (route) => route.fulfill({ status: 503, json: {} }),
        { times: 1 },
      );
    const settings = page.locator("#overview .line button:enabled");
    const recovery = page.locator("#recover");
    await failRead();
    await openSetup(page, web);
    await page.locator("#reconnect").waitFor();
    expect(await settings.count()).toBe(0);
    await refresh();
    await recovery.waitFor();
    expect(await settings.count()).toBe(0);
    expect(await recovery.isEnabled()).toBe(true);
    await failRead();
    await refresh();
    await page.locator("#reconnect").waitFor();
    expect(await recovery.isDisabled()).toBe(true);
    expect(await settings.count()).toBe(0);
    await refresh();
    await page.locator("#connection").waitFor({ state: "hidden" });
    expect(await settings.count()).toBe(0);
    expect(await recovery.isEnabled()).toBe(true);
    await recovery.click();
    await page.locator("#decision[open]").waitFor();
    expect(recover).not.toHaveBeenCalled();
    await page.locator("#confirm").click();
    await expect
      .poll(() => page.locator("#status").textContent())
      .toBe(setupTexts("en").recoveredAndVerified);
    expect(recover).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();
  });
  it.each([320, 1200])(
    "masks multiline keys and credentials across setup steps at %ipx",
    async (width) => {
      const { page, errors } = await fixture(false, {
        scope: "initial-prepared-host",
        current: model,
        preview: (review) => ({ review }),
        apply: () => {},
      });
      await page.setViewportSize({ width, height: 850 });
      const toggle = (id: string) =>
        page.locator('button[aria-controls="' + id + '"]');
      expect(
        await page
          .locator("#network-fields label")
          .filter({ has: page.locator("#lan-provider") })
          .textContent(),
      ).toContain(setupText("ja")("certificateMethod"));
      const key = page.locator("#tls-key");
      expect(
        await key.evaluate((node) => node.classList.contains("masked-key")),
      ).toBe(true);
      await key.fill("first line\nsecond line");
      await toggle("tls-key").click();
      expect(
        await key.evaluate((node) => node.classList.contains("masked-key")),
      ).toBe(false);
      expect(await key.inputValue()).toBe("first line\nsecond line");
      await page.locator("#review").click();
      expect(
        await key.evaluate((node) => node.classList.contains("masked-key")),
      ).toBe(true);
      await page.locator("#setup-auth").selectOption("both");
      await changeLanguage(page, "en");
      for (const id of ["owner-password", "owner-confirm", "oidc-secret"]) {
        const input = page.locator("#" + id);
        const button = toggle(id);
        expect(await input.getAttribute("type")).toBe("password");
        expect(await button.getAttribute("aria-label")).toBe(
          id === "oidc-secret" ? "Show client secret" : "Show password",
        );
        await input.fill("fixture-value-1234");
        await button.click();
        expect(await input.inputValue()).toBe("fixture-value-1234");
        expect(await input.getAttribute("type")).toBe("text");
        expect(await button.locator("svg.lucide-eye-off").count()).toBe(1);
        expect(
          await button.evaluate((node) => {
            const box = node.getBoundingClientRect();
            return (
              box.height >= 44 && box.width >= 44 && box.right <= innerWidth
            );
          }),
        ).toBe(true);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.locator("#setup-auth").selectOption("password");
      expect(await page.locator("#oidc-secret").getAttribute("type")).toBe(
        "password",
      );
      await page.locator("#review").click();
      expect(await page.locator("#owner-password").getAttribute("type")).toBe(
        "password",
      );
      expect(await page.locator("#owner-confirm").getAttribute("type")).toBe(
        "password",
      );
      expect(
        await page.evaluate(() => localStorage.length + sessionStorage.length),
      ).toBe(0);
      expect(errors).toEqual([]);
    },
  );
  it("translates the existing review and a pending apply without submitting either again", async () => {
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const apply = vi.fn(() => pending);
    const preview = vi.fn((review: ServerSetupReview) => ({ review }));
    const { page, errors } = await fixture(false, {
      current: model,
      preview,
      apply,
    });
    expect(
      await page
        .locator("#home")
        .evaluate((button) => getComputedStyle(button).paddingInlineStart),
    ).not.toBe("0px");
    const queue = page.locator('[id="setting-runtime.maxQueueLength"]');
    await queue.fill("42");
    await page.locator("#review").click();
    await page.locator("#confirmation").waitFor();
    const english = setupText("en");
    await changeLanguage(page, "en");
    const reviewText = await page.locator("#summary").textContent();
    for (const key of [
      "outputEffective",
      "outputFilesystem",
      "outputVerification",
      "outputAutomaticWarning",
      "outputMonitoringWarning",
      "outputTmpfsWarning",
    ])
      expect(reviewText).not.toContain(english(key));
    expect(await page.locator("#summary").textContent()).toContain(
      english("queuedJobs"),
    );
    expect(await page.locator("#status").textContent()).toBe(
      english("reviewed"),
    );
    expect(await queue.inputValue()).toBe("42");
    expect(preview).toHaveBeenCalledOnce();
    try {
      await page.locator("#apply").click();
      await expect.poll(() => apply.mock.calls.length).toBe(1);
      await changeLanguage(page, "ja");
      expect(await page.locator("#status").textContent()).toBe(
        setupTexts("ja").applying,
      );
      expect(await page.locator("#close").isDisabled()).toBe(true);
      expect(await page.locator("#elapsed").innerText()).toMatch(
        /^経過 \d+秒$/,
      );
    } finally {
      release();
    }
    await expect
      .poll(() => page.locator("#status").textContent())
      .toBe(setupTexts("ja").applied);
    expect(apply).toHaveBeenCalledOnce();
    expect(errors).toEqual([]);
  });

  it("shows the audit warning alongside a completed change without replaying it", async () => {
    const { page, apply } = await fixture();
    apply.mockResolvedValue({ audit: "failed", internal: "private-host-data" });
    await page.locator('[id="setting-runtime.maxQueueLength"]').fill("42");
    await page.locator("#review").click();
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/api/apply"),
    );
    await page.locator("#apply").click();
    expect(await (await response).json()).toEqual({
      phase: "complete",
      audit: "failed",
    });
    const warning = page.locator("#audit-warning");
    await warning.waitFor();
    expect(await warning.innerText()).toBe(setupTexts("ja").auditWriteFailed);
    expect(await page.locator("#status").textContent()).toBe(
      setupTexts("ja").applied,
    );
    await changeLanguage(page, "en");
    expect(await warning.innerText()).toBe(setupTexts("en").auditWriteFailed);
    expect(apply).toHaveBeenCalledOnce();
  });

  it.each(["zfs-quota", "tmpfs"])(
    "reviews the explicit %s output mode in Japanese (mocked host)",
    async (backend) => {
      const f = await fixture();
      await f.page
        .locator('[data-group="outputGroup"]')
        .evaluate((d: HTMLDetailsElement) => {
          d.open = true;
        });
      const mode = f.page.getByRole("combobox", { name: "出力方式" });
      expect(await mode.inputValue()).toBe("auto");
      await mode.selectOption(backend);
      await f.page
        .getByRole("button", { name: "変更内容を確認", exact: true })
        .click();
      await f.page.locator("#confirmation").waitFor({ state: "visible" });
      const summary = await f.page.locator("#summary").textContent();
      const warning = setupText("ja")("outputTmpfsWarning");
      if (backend === "tmpfs") expect(summary).toContain(warning);
      else {
        expect(summary).not.toContain(warning);
        expect(summary).toContain("ZFS クォータ");
        expect(summary).toContain(setupText("ja")("outputUnavailable"));
      }
      expect(summary).not.toContain("Prepare /var/");
      expect(summary).toContain("最終検証");
      expect(f.preview.mock.calls[0]?.[0].runtime.outputMode).toBe(backend);
      expect(f.errors).toEqual([]);
    },
  );

  it("keeps a storage refusal without the status table when only the queue changes", async () => {
    const current = patchServerSetupReview(
      model(),
      { "runtime.outputMode": "zfs-quota" },
      "existing",
    );
    const { page } = await fixture(false, {
      current: () => current,
      preview: (review) => ({ review }),
      apply: vi.fn(),
    });
    await page.locator('[id="setting-runtime.maxQueueLength"]').fill("42");
    await page.locator("#review").click();
    await page.locator("#confirmation").waitFor();
    const summary = await page.locator("#summary").innerText();
    const t = setupText("ja");
    expect(summary).toContain(t("outputUnavailable"));
    expect(summary).not.toContain(t("outputEffective"));
    expect(summary).not.toContain(t("outputVerification"));
  });

  it.each([
    ["maximumMemoryBytes", String(1024 ** 2), true],
    ["minimumAvailableMemoryBytes", String(1024 ** 2), true],
    ["jobTimeoutSeconds", "300", false],
  ])(
    "reviews a changed %s with tmpfs output (low memory notice: %s)",
    async (name, value, shown) => {
      // One TiB for TeX does not fit on any test host.
      const current = patchServerSetupReview(
        model(),
        {
          "runtime.outputMode": "tmpfs",
          ...(!shown && { "runtime.maximumMemoryBytes": 1024 ** 4 }),
        },
        "existing",
      );
      const { page, errors } = await fixture(false, {
        current: () => current,
        preview: (review) => ({ review }),
        apply: vi.fn(),
      });
      const input = page.locator(`[id="setting-runtime.${name}"]`);
      await input
        .locator("xpath=ancestor::details")
        .evaluate((d: HTMLDetailsElement) => {
          d.open = true;
        });
      await input.fill(value);
      await page.locator("#review").click();
      await page.locator("#confirmation").waitFor();
      const summary = await page.locator("#summary").innerText();
      expect(summary.includes(setupText("ja")("outputLowMemory"))).toBe(shown);
      expect(errors).toEqual([]);
    },
  );

  it("updates byte equivalents without rounding the quota input or changing validation", async () => {
    const { page, preview, errors } = await fixture(true);
    const quota = page.locator('[id="setting-runtime.maxUserStorageBytes"]');
    const hint = page.locator('[id="bytes-runtime.maxUserStorageBytes"]');
    const row = quota.locator("../..");
    expect(await row.innerText()).toContain(setupText("ja")("quotaHelp"));
    expect(await quota.inputValue()).toBe("1073741824");
    expect(await hint.innerText()).toBe("1 GiB");
    expect(
      await page
        .locator('[id="bytes-runtime.minFreeStorageBytes"]')
        .innerText(),
    ).toBe("5 GiB");
    expect(
      await page.locator('[id="bytes-runtime.maximumMemoryBytes"]').count(),
    ).toBe(0);
    await quota.fill("");
    expect(await hint.isHidden()).toBe(true);
    await quota.fill("1073741824.5");
    expect(
      await quota.evaluate(
        (input: HTMLInputElement) => input.validity.stepMismatch,
      ),
    ).toBe(true);
    expect(await hint.isHidden()).toBe(true);
    await quota.fill("1610612737");
    expect(await hint.innerText()).toBe("1.5 GiB");
    expect(await row.locator(".current-value").innerText()).toContain("1 GiB");
    await changeLanguage(page, "en");
    expect(await row.innerText()).toContain(
      "Input files, conversion results and reserved space",
    );
    const source = page.locator(
      '#limits [data-group="serviceGroup"] > summary small',
    );
    expect(await source.innerText()).toBe("Default");
    expect(
      await source.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      }),
    ).toBe(1);
    expect(await quota.inputValue()).toBe("1610612737");
    await page.locator("#review").click();
    await page.locator("#confirmation").waitFor();
    expect(preview.mock.calls[0]?.[0].runtime.limits.maxUserStorageBytes).toBe(
      1610612737,
    );
    expect(await page.locator("#summary").innerText()).toContain(
      "1 GiB → 1.5 GiB",
    );
    expect(errors).toEqual([]);
  });

  it("gives narrow setup headings room above the setting source", async () => {
    const { page } = await fixture(true, {
      current: () =>
        patchServerSetupReview(
          model(),
          { "operator.sourceRetentionHours": 336 },
          "existing",
        ),
      preview: (review) => ({ review }),
      apply: vi.fn(),
    });
    await page.setViewportSize({ width: 320, height: 800 });
    await changeLanguage(page, "de");
    const summary = page.locator(
      '#limits [data-group="retentionGroup"] > summary',
    );
    const heading = summary.locator("span");
    expect(await heading.innerText()).toBe("Aufbewahrung");
    const source = summary.locator("small");
    expect(await source.innerText()).toBe("Host-Konfiguration");
    const { lines, bottom } = await heading.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return {
        lines: range.getClientRects().length,
        bottom: el.getBoundingClientRect().bottom,
      };
    });
    expect(lines).toBe(1);
    const sourceTop = await source.evaluate(
      (el) => el.getBoundingClientRect().top,
    );
    expect(sourceTop).toBeGreaterThanOrEqual(bottom);
  });

  it("submits an explicit reset when the Source retention override is cleared", async () => {
    const current = patchServerSetupReview(
      model(),
      {
        "operator.artifactRetentionHours": 72,
        "operator.sourceRetentionHours": 336,
      },
      "existing",
    );
    const preview = vi.fn((review: ServerSetupReview) => ({ review }));
    const { page, errors } = await fixture(false, {
      current: () => current,
      preview,
      apply: vi.fn(),
    });
    const source = page.locator('[id="setting-operator.sourceRetentionHours"]');
    await source
      .locator("xpath=ancestor::details")
      .evaluate((d: HTMLDetailsElement) => {
        d.open = true;
      });
    expect(await source.inputValue()).toBe("336");
    await source.fill("");
    await page
      .getByRole("button", { name: "変更内容を確認", exact: true })
      .click();
    await page.locator("#confirmation").waitFor();
    expect(
      preview.mock.calls[0]?.[0].operator?.sourceRetentionHours,
    ).toBeNull();
    const labels = await page.locator("#summary dt").allTextContents();
    expect(labels).toContain(setupText("ja")("web_SOURCE_RETENTION_HOURS"));
    expect(labels).not.toContain(setupText("ja")("trustProxy"));
    expect(errors).toEqual([]);
  });

  it.each([320, 1200])(
    "uses named retention choices and reviews their labels at %ipx",
    async (width) => {
      const { page, preview } = await fixture();
      await page.setViewportSize({ width, height: 800 });
      await page
        .locator('[data-group="retentionGroup"]')
        .evaluate((el: HTMLDetailsElement) => {
          el.open = true;
        });
      const mode = page.locator('[id="setting-operator.projectOutputMode"]');
      expect(await mode.locator("option").allTextContents()).toEqual([
        "期限付き",
        "最終版のみ",
        "選んだ変換",
        "成功した最新の変換",
        "成功した変換すべて",
      ]);
      await mode.selectOption({ label: "選んだ変換" });
      const permission = page.getByRole("checkbox", {
        name: "変換結果を期限なしで保存することを許可",
        exact: true,
      });
      const help = setupTexts("ja").projectPinningHelp;
      if (!help) throw new Error("Missing Japanese project permission help");
      expect(await page.locator("#project-pinning-help").innerText()).toBe(
        help,
      );
      for (const control of [mode, permission])
        expect(await control.getAttribute("aria-describedby")).toContain(
          "project-pinning-help",
        );
      await permission.uncheck();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.locator("#review").click();
      await page.locator("#confirmation").waitFor();
      expect(preview.mock.calls[0]?.[0].operator).toMatchObject({
        allowProjectArtifactPinning: 0,
        projectOutputMode: 3,
      });
      const summary = await page.locator("#summary").innerText();
      expect(summary).toContain("最終版のみ → 選んだ変換");
      expect(summary).toContain("はい → いいえ");
      expect(summary).toContain("変換結果を期限なしで保存することを許可");
      expect(summary).toContain(
        "既定の設定にかかわらず新規プロジェクトの結果は期限付きになります。すでに期限なしで保存した結果に期限は付きません。",
      );
      expect(summary.split(help)).toHaveLength(2);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    },
  );

  it.each(["projectOutputMode", "allowProjectArtifactPinning"])(
    "explains a single %s change on review",
    async (key) => {
      const { page, apply } = await fixture();
      await changeLanguage(page, "en");
      await page
        .locator('[data-group="retentionGroup"]')
        .evaluate((el: HTMLDetailsElement) => {
          el.open = true;
        });
      const field = page.locator(`[id="setting-operator.${key}"]`);
      if (key === "projectOutputMode") await field.selectOption("latest");
      else await field.uncheck();
      await page.locator("#review").click();
      await page.locator("#confirmation").waitFor();
      const summary = await page.locator("#summary").innerText();
      expect(summary).toContain(
        "new projects start with timed results regardless of the default. Existing holds remain.",
      );
      expect(summary).toContain(
        key === "projectOutputMode"
          ? "Final version only → Latest successful conversion"
          : "Yes → No",
      );
      expect(apply).not.toHaveBeenCalled();
    },
  );

  it("shows the lower start memory warning once in each setup review", async () => {
    const host: ServerSetupSessionHost = {
      current: model,
      preview: (review) => ({ review }),
      apply: vi.fn(),
    };
    const { page } = await fixture(false, host);
    await page
      .locator('[data-group="memoryGroup"]')
      .evaluate((d: HTMLDetailsElement) => {
        d.open = true;
      });
    await page
      .locator('[id="setting-runtime.minimumAvailableMemoryBytes"]')
      .fill("500");
    await page.locator("#review").click();
    await page.locator("#confirmation").waitFor();
    const key = "resourceStartMemoryBelowRenderLimit";
    expect(
      (await page.locator("#summary").innerText()).split(setupText("ja")(key)),
    ).toHaveLength(2);
    const lines: string[] = [];
    const select = (label: string) => () =>
      menu(lines, terminalSetupText(label));
    await runServerSetupCui(host, {
      ask: answerPrompts([
        select("runtime"),
        select("freeRam"),
        "500",
        "",
        select("reviewMenu"),
        "",
      ]),
      print: (line) => lines.push(line),
    });
    expect(lines.join("\n").split(terminalSetupText(key))).toHaveLength(2);
    expect(host.apply).not.toHaveBeenCalled();
  });

  it("reviews distinct MiB memory limits, a backup preset and destination reserve", async () => {
    const f = await fixture();
    for (const group of ["backups", "memoryGroup"])
      await f.page
        .locator(`[data-group="${group}"]`)
        .evaluate((d: HTMLDetailsElement) => {
          d.open = true;
        });
    const schedule = f.page.locator("#setting-backupSchedule");
    expect(await schedule.inputValue()).toBe("daily");
    expect(await schedule.locator("option").allTextContents()).toEqual([
      "毎日",
      "12 時間ごと",
      "毎週",
    ]);
    const current = schedule.locator("../..").locator(".current-value");
    expect(await current.isHidden()).toBe(true);
    await schedule.selectOption({ label: "毎週" });
    expect(await current.innerText()).toBe("現在の値 毎日");
    expect(await schedule.locator("../..").innerText()).not.toContain("許容値");
    const reserve = f.page.locator(
      "[id='setting-backupPreflight.destinationReserveBytes']",
    );
    await reserve
      .locator("xpath=ancestor::details")
      .evaluate((d: HTMLDetailsElement) => {
        d.open = true;
      });
    expect(await reserve.inputValue()).toBe("0");
    await reserve.fill("65536");
    await f.page
      .getByRole("spinbutton", {
        name: "開始に必要な空きメモリ（MiB）",
        exact: true,
      })
      .fill("500");
    await f.page
      .getByRole("spinbutton", {
        name: "1件が使えるメモリの上限（MiB）",
        exact: true,
      })
      .fill("2048");
    await f.page
      .getByRole("spinbutton", {
        name: "追加スワップの上限（MiB、0で無効）",
        exact: true,
      })
      .fill("1024");
    await f.page
      .getByRole("button", { name: "変更内容を確認", exact: true })
      .click();
    await f.page.locator("#confirmation").waitFor({ state: "visible" });
    expect(f.preview.mock.calls[0]?.[0].backupSchedule).toBe("weekly");
    expect(f.preview.mock.calls[0]?.[0].backupPreflight).toEqual({
      destinationReserveBytes: 65536,
    });
    expect(await f.page.locator("#summary").textContent()).toContain(
      "毎日 → 毎週",
    );
    expect(f.preview.mock.calls[0]?.[0].runtime.limits).toMatchObject({
      minimumAvailableMemoryBytes: 500 * 1024 ** 2,
      maximumMemoryBytes: 2 * 1024 ** 3,
      maximumSwapBytes: 1024 ** 3,
    });
    expect(await f.page.locator("#summary").textContent()).toContain(
      "2048 MiB",
    );
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.errors).toEqual([]);
  });
  it.each(["oidc", "cloudflare-access"] as const)(
    "shows only applicable initial credentials for %s",
    async (auth) => {
      const cloudflare = auth === "cloudflare-access";
      const review = importServerSetupReview(
        [
          `DEPLOYMENT_MODE=${cloudflare ? "cloudflare" : "standalone"}`,
          `AUTH_MODE=${auth}`,
          "PUBLIC_ORIGIN=https://renderer.example.test",
          "RENDERER_PUBLIC_URL=https://renderer.example.test",
          "OIDC_ISSUER=https://identity.example.test/tenant",
          "OIDC_CLIENT_ID=fixture-renderer",
          "CLOUDFLARE_ACCESS_ISSUER=https://fixture.cloudflareaccess.com",
          `CLOUDFLARE_ADMIN_AUDIENCE=${"a".repeat(64)}`,
          `CLOUDFLARE_REMOTE_MCP_AUDIENCE=${"b".repeat(64)}`,
          "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
          "STORAGE_ROOT=/var/lib/latex-renderer/storage",
          `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
          "",
        ].join("\n"),
      );
      const f = await fixture(false, {
        scope: "initial-prepared-host",
        current: () => review,
        preview: (candidate) => ({ candidate }),
        apply: () => {},
      });
      expect(await f.page.locator("#certificates").isVisible()).toBe(
        !cloudflare,
      );
      expect(await f.page.locator("#tls-key").isVisible()).toBe(!cloudflare);
      await f.page.locator("#review").click();
      expect(await f.page.locator("#owner-subject").isVisible()).toBe(true);
      expect(
        await f.page.locator("#owner-subject").locator("..").innerText(),
      ).toBe(setupTexts("ja").externalUserIdentifier);
      expect(await f.page.locator("#owner-password").isVisible()).toBe(false);
      expect(await f.page.locator("#oidc-secret").isVisible()).toBe(
        !cloudflare,
      );

      expect(f.errors).toEqual([]);
    },
  );

  it.each(["initial-prepared-host", "ingress-prepared-host"] as const)(
    "does not expose irrelevant authentication inputs in %s",
    async (scope) => {
      const f = await fixture(false, {
        scope,
        current: model,
        preview: (review) => ({ review }),
        apply: () => {},
      });
      expect(await f.page.locator("#tls-key").isVisible()).toBe(true);
      if (scope === "initial-prepared-host")
        await f.page.locator("#review").click();
      expect(await f.page.locator("#owner-login").isVisible()).toBe(
        scope === "initial-prepared-host",
      );
      expect(await f.page.locator("#owner-subject").isVisible()).toBe(false);
      expect(await f.page.locator("#oidc-secret").isVisible()).toBe(false);

      expect(await f.page.locator("#confirmation").isVisible()).toBe(false);
      expect(await f.page.locator("#credentials-heading").textContent()).toBe(
        scope === "initial-prepared-host" ? "管理者と認証情報" : "HTTPS証明書",
      );
      expect(f.errors).toEqual([]);
    },
  );

  it("preserves reviewed settings through layout zoom and viewport rotation", async () => {
    const f = await fixture(true);
    await f.page.setViewportSize({ width: 780, height: 900 });
    await f.page.evaluate(() => {
      document.documentElement.style.zoom = "2";
    });
    const limit = f.page.getByRole("spinbutton", {
      name: "受付待ちの上限",
      exact: true,
    });
    await limit.fill("42");
    expect(
      await f.page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await f.page.evaluate(() => {
      document.documentElement.style.zoom = "1";
    });
    await f.page.setViewportSize({ width: 844, height: 390 });
    const review = f.page.getByRole("button", {
      name: "変更内容を確認",
      exact: true,
    });
    if (await f.page.evaluate(() => navigator.maxTouchPoints > 0))
      await review.tap();
    else await review.click();
    await f.page.waitForFunction(
      () => !document.getElementById("confirmation")?.hidden,
    );
    expect(f.preview.mock.calls[0]?.[0].runtime.limits.maxQueueLength).toBe(42);
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.errors).toEqual([]);
  });

  it("exchanges/removes the fragment and works without storage or terminal switching", async () => {
    const f = await fixture();
    expect(f.page.url()).toBe(`${f.web.origin}/`);
    expect(
      await f.page.evaluate(() => ({
        local: localStorage.length,
        session: sessionStorage.length,
      })),
    ).toEqual({ local: 0, session: 0 });
    expect(
      await f.page
        .locator(
          "#limits input:not([id^='setting-backupPreflight.'], [id^='setting-operator.'])",
        )
        .count(),
    ).toBe(Object.keys(model().runtime.limits).length);
    expect(
      await f.page.locator("#limits [id^='setting-backupPreflight.']").count(),
    ).toBe(2);
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.errors).toEqual([]);
  });
  it("edits, reviews and applies the exact candidate, then returns to the overview", async () => {
    const f = await fixture();
    await f.page
      .getByRole("spinbutton", { name: "受付待ちの上限", exact: true })
      .fill("42");
    await f.page
      .getByRole("button", { name: "変更内容を確認", exact: true })
      .click();
    await f.page.waitForFunction(
      () => !document.getElementById("confirmation")?.hidden,
    );
    expect(f.preview.mock.calls[0]?.[0].runtime.limits.maxQueueLength).toBe(42);
    expect(f.apply).not.toHaveBeenCalled();
    await f.page
      .getByRole("button", { name: "この内容で適用する", exact: true })
      .click();
    await f.page.waitForFunction(() =>
      document
        .getElementById("status")
        ?.textContent.startsWith("変更を適用しました"),
    );
    await f.page.locator("#home").click();
    await f.page.locator("#overview").waitFor();
    expect(f.apply).toHaveBeenCalledTimes(1);
    expect(f.errors).toEqual([]);
  });
  it("invalidates confirmation when the user edits after preview", async () => {
    const f = await fixture();
    await f.page
      .getByRole("button", { name: "変更内容を確認", exact: true })
      .click();
    await f.page.waitForFunction(
      () => !document.getElementById("confirmation")?.hidden,
    );
    await f.page.locator("#edit").click();
    await f.page
      .getByRole("spinbutton", { name: "受付待ちの上限", exact: true })
      .fill("43");
    expect(await f.page.locator("#confirmation").isVisible()).toBe(false);
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.errors).toEqual([]);
  });
  it("keeps all controls inside a narrow mobile viewport", async () => {
    const f = await fixture(true);
    const dimensions = await f.page.evaluate(() => ({
      width: innerWidth,
      body: document.documentElement.scrollWidth,
    }));
    expect(dimensions.body).toBeLessThanOrEqual(dimensions.width);
    const button = await f.page
      .getByRole("button", { name: "変更内容を確認", exact: true })
      .boundingBox();
    expect(button?.height).toBeGreaterThanOrEqual(44);
    expect(f.errors).toEqual([]);
  });
  it("completes initial Web input without secrets in preview, storage or a terminal handoff", async () => {
    const tls = ingressTlsFixture();
    try {
      const review = importServerSetupReview(
        [
          "DEPLOYMENT_MODE=standalone",
          "AUTH_MODE=password",
          "PUBLIC_ORIGIN=https://localhost",
          "RENDERER_PUBLIC_URL=https://localhost",
          "INGRESS_ACCESS_SCOPE=local",
          "INGRESS_TLS_PROVIDER=custom",
          "INGRESS_LISTEN_ADDRESS=127.0.0.1",
          "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
          "STORAGE_ROOT=/var/lib/latex-renderer/storage",
          `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
          "",
        ].join("\n"),
      );
      let appliedLogin: string | undefined;
      const apply = vi.fn<ServerSetupSessionHost["apply"]>(
        (_envelope, credentials) => {
          if (credentials && "owner" in credentials)
            appliedLogin = credentials.owner.loginName;
        },
      );
      const f = await fixture(true, {
        scope: "initial-prepared-host",
        current: () => review,
        preview: (candidate) => ({ candidate }),
        apply,
      });
      await f.page.locator("#tls-certificate").fill(tls.certificate.toString());
      await f.page.locator("#tls-key").fill(tls.key.toString());
      await f.page.locator("#review").click();
      await f.page.locator("#owner-name").fill("Owner");
      await f.page.locator("#deployment-user").fill("ubuntu");
      await f.page.locator("#owner-login").fill("owner");
      await f.page
        .locator("#owner-password")
        .fill("long-private-fixture-passphrase");
      await f.page
        .locator("#owner-confirm")
        .fill("long-private-fixture-passphrase");
      await f.page.locator("#review").click();

      await f.page
        .getByRole("button", { name: "変更内容を確認", exact: true })
        .click();
      await f.page.locator("#summary").waitFor({ state: "visible" });
      const summary = await f.page.locator("#summary").innerText();
      const text = setupText("ja");
      expect(summary).toContain(text("outputMode"));
      expect(
        (await f.page.locator("#summary dt").allTextContents()).filter(
          (label) => label === text("trustProxy"),
        ),
      ).toHaveLength(1);
      for (const key of [
        "outputEffective",
        "outputFilesystem",
        "outputProtection",
        "outputVerification",
        "outputTmpfsWarning",
      ])
        expect(summary).not.toContain(text(key));
      const defaults = f.page.locator("#summary details").first();
      expect(await defaults.getAttribute("open")).toBeNull();
      expect(await defaults.innerText()).toContain(
        setupText("ja")("unchangedDefaults"),
      );
      expect(await f.page.locator("#summary").textContent()).not.toMatch(
        /private-fixture|PRIVATE KEY|SOURCE_TREE_|Automatic mode uses|1073741824 B/,
      );
      expect(
        await f.page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await f.page
        .getByRole("button", { name: "この内容で導入する", exact: true })
        .click();
      await f.page.waitForFunction(() =>
        document
          .getElementById("status")
          ?.textContent.startsWith("変更を適用しました"),
      );
      await f.web.closed;
      expect(appliedLogin).toBe("owner");
      expect(apply).toHaveBeenCalledOnce();
      expect(await f.page.locator("#owner-password").inputValue()).toBe("");
      expect(await f.page.locator("#tls-key").inputValue()).toBe("");
      expect(
        await f.page.evaluate(
          () => localStorage.length + sessionStorage.length,
        ),
      ).toBe(0);
      expect(f.errors).toEqual([]);
    } finally {
      tls.cleanup();
    }
  });
  it("requires fresh initial OIDC credentials after provider edits and recovery", async () => {
    const review = patchServerSetupReview(
      initialServerSetupDefaults(),
      {
        deploymentMode: "cloudflare",
        publicOrigin: "https://renderer.example.test",
        "authentication.passwordEnabled": false,
        "authentication.oidcEnabled": true,
        "authentication.oidc.issuer": "https://issuer.example.test",
        "authentication.oidc.clientId": "first-client",
      },
      "initial",
    );
    const apply = vi.fn(() => {
      throw new Error("injected apply failure");
    });
    const recover = vi.fn(() => ({ awaitingCredentials: true }));
    const { page } = await fixture(false, {
      scope: "initial-prepared-host",
      current: () => review,
      preview: (candidate) => ({ candidate }),
      apply,
      recover,
    });
    await page
      .locator('[id="setting-publicOrigin"]')
      .fill("https://renderer.example.test");
    await page.locator("#review").click();
    const subject = page.locator("#owner-subject");
    const secret = page.locator("#oidc-secret");
    const credentials = async () => {
      await subject.fill("fixture-owner-subject");
      await secret.fill("fixture-oidc-client-secret");
    };
    for (const edit of [
      () =>
        page
          .locator('[id="setting-authentication.oidc.issuer"]')
          .fill("https://new-issuer.example.test"),
      () =>
        page
          .locator('[id="setting-authentication.oidc.clientId"]')
          .fill("new-client"),
      async () => {
        await page.locator("#setup-auth").selectOption("password");
        await page.locator("#setup-auth").selectOption("oidc");
      },
    ]) {
      await credentials();
      await edit();
      expect(await subject.inputValue()).toBe("");
      expect(await secret.inputValue()).toBe("");
    }

    await page.locator("#owner-name").fill("Owner");
    await page.locator("#deployment-user").fill("ubuntu");
    await page.locator("#review").click();
    await page
      .getByRole("button", { name: "変更内容を確認", exact: true })
      .click();
    await page.locator("#summary").waitFor({ state: "visible" });
    await page.locator("#apply").click();
    expect(apply).not.toHaveBeenCalled();
    await credentials();
    await page.locator("#review").click();
    await page
      .getByRole("button", { name: "変更内容を確認", exact: true })
      .click();
    await page.locator("#summary").waitFor({ state: "visible" });
    await page.locator("#apply").click();
    await page.locator("#recover").waitFor({ state: "visible" });
    expect(apply).toHaveBeenCalledOnce();
    await page.locator("#recover").click();
    await page.locator("#confirm").click();
    await page.waitForFunction(
      () => !document.querySelector<HTMLFieldSetElement>("#fields")?.disabled,
    );
    expect(recover).toHaveBeenCalledOnce();
    expect(await subject.inputValue()).toBe("");
    expect(await secret.inputValue()).toBe("");
  });
  it("recovers a failed host apply within the same Web session", async () => {
    const recover = vi.fn(() => ({ committed: true }));
    const f = await fixture(false, {
      current: model,
      preview: (review) => ({ review }),
      apply: () => {
        throw new Error("private-host-detail");
      },
      recover,
    });
    await f.page.locator('[id="setting-runtime.maxQueueLength"]').fill("42");
    await f.page
      .getByRole("button", { name: "変更内容を確認", exact: true })
      .click();
    await f.page.locator("#summary").waitFor({ state: "visible" });
    await f.page
      .getByRole("button", { name: "この内容で適用する", exact: true })
      .click();
    await f.page
      .getByRole("button", { name: "中断した設定を復旧する", exact: true })
      .waitFor({ state: "visible" });
    expect(await f.page.locator("#status").textContent()).not.toContain(
      "private-host-detail",
    );
    const line = f.page.locator("#recovery-log .cmd");
    const journal = "sudo journalctl -u 'latex-renderer-*' -n 50";
    await f.page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: (text: string) => {
            document.body.dataset.copied = text;
          },
        },
      });
    });
    for (const locale of ["en", "ja"] as const) {
      await changeLanguage(f.page, locale);
      expect(
        await f.page
          .locator("#recover + #recovery-log > p:first-child")
          .innerText(),
      ).toBe(setupTexts(locale).recoveryLog);
      expect(await line.locator("code").textContent()).toBe(journal);
      for (const width of [1280, 320, 390]) {
        await f.page.setViewportSize({ width, height: 844 });
        await checkCommand(line, width);
      }
      await line.locator("code").press("Tab");
      expect(
        await line
          .locator("button")
          .evaluate((button) => button.matches(":focus")),
      ).toBe(true);
      await f.page.keyboard.press("Enter");
      expect(await f.page.locator("body").getAttribute("data-copied")).toBe(
        journal,
      );
      await f.page.evaluate(() => {
        delete document.body.dataset.copied;
      });
    }
    await f.page
      .getByRole("button", { name: "中断した設定を復旧する", exact: true })
      .click();
    await f.page.locator("#confirm").click();
    await f.page.waitForFunction(() =>
      document.getElementById("status")?.textContent.startsWith("復旧"),
    );
    await f.page.locator("#home").click();
    await f.page.locator("#overview").waitFor();
    expect(recover).toHaveBeenCalledOnce();
    expect(f.errors).toEqual([]);
  });
});

async function lanFixture(
  preview: ServerSetupSessionHost["preview"],
  options: Parameters<typeof startServerSetupWeb>[1] = {},
) {
  const f = await fixture(
    true,
    {
      scope: "ingress-prepared-host",
      current: model,
      preview,
      apply: () => {},
    },
    {
      ...options,
      interfaces: {
        eth0: [
          {
            address: "192.168.1.50",
            netmask: "255.255.255.0",
            family: "IPv4",
            mac: "00:00:00:00:00:00",
            internal: false,
            cidr: "192.168.1.50/24",
          },
        ],
      },
    },
  );
  await f.page.locator("#network-scope").selectOption("lan");
  await f.page.locator("#lan-interface").selectOption("192.168.1.50");
  await f.page
    .locator('[id="setting-ingress.tlsProvider"]')
    .selectOption("automatic");
  await f.page.locator("#lan-provider").selectOption("akebi-local-acme");
  return f;
}

it("retries failed terms on request and enables acceptance only for a valid link", async () => {
  const terms = vi
    .fn<(provider: unknown, issuerId: string) => Promise<string>>()
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValueOnce("http://ca.example.test/terms")
    .mockResolvedValue("https://ca.example.test/terms");
  const { page, errors } = await lanFixture(vi.fn(), { terms });
  const checkbox = page.locator("#lan-terms");
  const retry = page.locator(".terms button");
  await retry.waitFor();
  await checkScreenSpacing(page);
  expect(await retry.textContent()).toBe(setupText("ja")("retry"));
  expect(await checkbox.isDisabled()).toBe(true);
  await page.locator("#lan-interface").dispatchEvent("change");
  await changeLanguage(page, "en");
  expect(await retry.textContent()).toBe(setupText("en")("retry"));
  expect(terms).toHaveBeenCalledOnce();
  await retry.press("Enter");
  await retry.waitFor();
  expect(await retry.evaluate((node) => node === document.activeElement)).toBe(
    true,
  );
  expect(await checkbox.isDisabled()).toBe(true);
  await retry.press("Enter");
  const link = page.locator(".terms a");
  await link.waitFor();
  await checkScreenSpacing(page);
  expect(await link.getAttribute("href")).toBe("https://ca.example.test/terms");
  expect(await link.evaluate((node) => node === document.activeElement)).toBe(
    true,
  );
  expect(await checkbox.isChecked()).toBe(false);
  await checkbox.check();
  expect(terms).toHaveBeenCalledTimes(3);
  expect(terms.mock.calls[2]).toEqual(terms.mock.calls[0]);
  expect(errors).toEqual([]);
});

it("reviews a mobile LAN interface and custom local-ACME provider without PEM or secret leakage", async () => {
  let checked: ServerSetupReview | undefined;
  const f = await lanFixture((review) => {
    checked = review;
    return { review };
  });
  await f.page.locator("#lan-authority").selectOption("custom");
  await f.page.locator("#network-settings details").evaluate((details) => {
    (details as HTMLDetailsElement).open = true;
  });
  await f.page.locator("#lan-server").fill("https://akebi.example.test");
  await f.page.locator("#lan-server").dispatchEvent("change");
  await f.page.locator("#lan-domain").fill("lan.example.test");
  await f.page.locator("#lan-domain").dispatchEvent("change");
  await f.page.locator("#lan-issuer").fill("ca");
  await f.page.locator("#lan-issuer").dispatchEvent("change");
  await f.page.locator("#lan-terms").check();
  expect(await f.page.locator(".terms a").getAttribute("href")).toBe(
    "https://ca.example.test/terms",
  );
  expect(await f.page.locator("#tls-key").isVisible()).toBe(false);
  await f.page
    .getByRole("button", { name: "変更内容を確認", exact: true })
    .click();
  await f.page.locator("#confirmation").waitFor({ state: "visible" });
  expect(checked?.deployment.ingress).toMatchObject({
    accessScope: "lan",
    tlsProvider: "automatic",
    listenAddress: "192.168.1.50",
    publicOrigin: "https://192-168-1-50.lan.example.test",
    lanHttps: { issuerId: "ca", termsAccepted: true },
  });
  await f.page.locator("#edit").click();
  await f.page.locator("#lan-invitation").fill("A".repeat(43));
  await f.page.locator('button[aria-controls="lan-invitation"]').click();
  expect(await f.page.locator("#lan-invitation").getAttribute("type")).toBe(
    "text",
  );
  await f.page.locator("#lan-server").fill("https://other.example.test");
  expect(await f.page.locator("#lan-invitation").inputValue()).toBe("");
  expect(await f.page.locator("#lan-invitation").getAttribute("type")).toBe(
    "password",
  );
  expect(f.errors).toEqual([]);
  expect(
    await f.page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

it.each(["success", "before preparation", "after preparation"] as const)(
  "applies reviewed Owner preparation in Web and CUI (%s)",
  async (scenario) => {
    const current = importServerSetupReview(
      [
        "DEPLOYMENT_MODE=cloudflare",
        "AUTH_MODE=cloudflare-access",
        "PUBLIC_ORIGIN=https://renderer.example.test",
        "RENDERER_PUBLIC_URL=https://renderer.example.test",
        "CLOUDFLARE_ACCESS_ISSUER=https://fixture.cloudflareaccess.com",
        `CLOUDFLARE_ADMIN_AUDIENCE=${"a".repeat(64)}`,
        `CLOUDFLARE_REMOTE_MCP_AUDIENCE=${"b".repeat(64)}`,
        "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
        "STORAGE_ROOT=/var/lib/latex-renderer/storage",
        `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
      ].join("\n"),
    );
    const ownerId = "user_" + "a".repeat(32);
    const password = "fixture-only-owner-passphrase";
    const reviewed = {
      current,
      binding: {
        envelope: "installed snapshot",
        oidcSecret: null,
        ownerReady: false,
      },
      overrides: { MAX_QUEUE_LENGTH: 30 },
      unchanged: false,
      units: [
        "latex-renderer-admin-api.service",
        "latex-renderer-remote-mcp.service",
      ],
      ownerReady: false,
    };
    const changedOverrides = { MAX_QUEUE_LENGTH: 31 };
    function ownerFixture() {
      const writes: string[] = [];
      const prepare = vi.fn<
        NonNullable<
          NonNullable<
            Parameters<typeof createExistingSetupWizardHost>[2]
          >["prepare"]
        >
      >((_candidate, _request, confirm) => {
        const inspection = {
          binding: { envelope: reviewed.binding.envelope, secretBefore: null },
          overrides: reviewed.overrides,
          units: [],
          secretChanged: false,
          unchanged: false,
        };
        if (confirm) {
          confirm(
            scenario === "before preparation"
              ? { ...inspection, overrides: changedOverrides }
              : inspection,
          );
          writes.push("Owner preparation");
        }
        return Promise.resolve(inspection);
      });
      const host = createExistingSetupWizardHost("release", () => current, {
        settings: () => ({ overrides: reviewed.overrides }),
        requireIdle: () => {},
        inspect: () => Promise.resolve(reviewed),
        prepare,
        apply: (_scope, _candidate, _credentials, confirm) => {
          confirm({
            ...reviewed,
            ownerReady: true,
            overrides:
              scenario === "after preparation"
                ? changedOverrides
                : reviewed.overrides,
          });
          writes.push("cutover");
          return Promise.resolve({ unchanged: false });
        },
      });
      return { host, prepare, writes };
    }
    const web = ownerFixture();
    const f = await fixture(
      false,
      web.host,
      scenario === "success"
        ? {
            dashboard: {
              setupOwners: () => [
                { id: ownerId, name: "Demo Owner", login: "demo" },
              ],
              setupAction: vi.fn(),
              setupOverview: () => Promise.resolve({ pending: false }),
              setupTerms: () => Promise.resolve(""),
              setupPoints: () => Promise.resolve({}),
            },
          }
        : undefined,
    );
    const page = f.page;
    await page.locator("#home").click();
    await page.locator("#open-authentication").click();
    await page.locator("#authentication-settings").waitFor();
    expect(await page.locator("textarea:visible").count()).toBe(0);
    expect(
      await page
        .locator('[id="setting-authentication.adminAudience"]')
        .isVisible(),
    ).toBe(true);
    await page.locator("#setup-auth").selectOption("password");
    expect(
      await page
        .locator('[id="setting-authentication.adminAudience"]')
        .isVisible(),
    ).toBe(false);
    const reviewButton = page.getByRole("button", {
      name: "変更内容を確認",
      exact: true,
    });
    await reviewButton.click();
    await page.locator("#prepare-owner").waitFor();
    expect(
      await page
        .getByText(setupText("ja")("ownerRequired"), { exact: true })
        .count(),
    ).toBe(1);
    expect(
      await page.locator("#prepare-method option:checked").textContent(),
    ).toBe(setupTexts("ja").password);
    expect(await page.locator("#prepare-login").locator("..").innerText()).toBe(
      "所有者のログイン名",
    );
    expect(await page.locator("#confirmation").isVisible()).toBe(false);
    expect(await page.locator("#prepare-subject").isVisible()).toBe(false);
    if (scenario === "success") {
      await page.locator("#owners").selectOption({ label: "Demo Owner, demo" });
      expect(await page.locator("#prepare-id").isVisible()).toBe(false);
      expect(await page.locator("#owner-command").isVisible()).toBe(false);
      expect(await page.locator("#owners").innerText()).not.toContain(ownerId);
    } else await page.locator("#prepare-id").fill(ownerId);
    await page.locator("#prepare-login").fill("owner");
    await page.locator("#prepare-password").fill(password);
    await page.locator("#prepare-confirm").fill(password);
    await page.locator('button[aria-controls="prepare-password"]').click();
    expect(await page.locator("#prepare-password").getAttribute("type")).toBe(
      "text",
    );
    const response = page.waitForResponse((response) =>
      response.url().endsWith("/api/preview"),
    );
    await reviewButton.click();
    expect(await (await response).text()).not.toContain(password);
    await page.locator("#confirmation").waitFor();
    expect(await page.locator("#summary").textContent()).toContain(
      "latex-renderer-admin-api.service",
    );
    expect(await page.locator("#summary").textContent()).toContain("Access");
    if (scenario === "success") {
      expect(await page.locator("#summary").innerText()).toContain(
        "Demo Owner, demo",
      );
      expect(await page.locator("#summary").innerText()).not.toContain(ownerId);
    }
    expect(await page.locator("#prepare-password").inputValue()).toBe("");
    expect(await page.locator("#prepare-password").getAttribute("type")).toBe(
      "password",
    );
    expect(web.prepare.mock.calls[0]?.[1]).toMatchObject({
      ownerId,
      method: "password",
      loginName: "owner",
      password,
    });
    expect(
      web.prepare.mock.calls[0]?.[0].deployment.authentication.authentication,
    ).toEqual({
      backend: "native",
      passwordEnabled: true,
      oidcEnabled: false,
    });
    expect(web.writes).toEqual([]);
    const applied = page.waitForResponse((response) =>
      response.url().endsWith("/api/apply"),
    );
    await page.locator("#apply").click();
    expect((await applied).ok()).toBe(scenario === "success");
    const code =
      scenario === "before preparation"
        ? "SETTINGS_CHANGED"
        : "OWNER_PREPARATION_COMMITTED";
    if (scenario !== "success")
      await page.waitForFunction(
        (message) => document.getElementById("status")?.textContent === message,
        setupTexts("ja")[code],
      );
    expect(f.errors).toEqual([]);

    const cui = ownerFixture();
    const lines: string[] = [];
    const answers = ["1", "1", "1", "", "4", ownerId, "owner", "APPLY", ""];
    const outcome = runServerSetupCui(cui.host, {
      ask: answerPrompts(answers),
      askSecret: () => Promise.resolve(password),
      print: (line) => lines.push(line),
    });
    if (scenario === "after preparation")
      await expect(outcome).rejects.toThrow("Recovery required");
    else
      await expect(outcome).resolves.toEqual({
        applied: scenario === "success",
      });
    if (scenario !== "success") expect(lines).toContain(setupTexts("en")[code]);

    const expectedWrites =
      scenario === "success"
        ? ["Owner preparation", "cutover"]
        : scenario === "before preparation"
          ? []
          : ["Owner preparation"];
    expect(web.writes).toEqual(expectedWrites);
    expect(cui.writes).toEqual(expectedWrites);
  },
);

it("shows the Admin override and keeps it outside the settings apply", async () => {
  const apply = vi.fn();
  const preview = vi.fn((review: ServerSetupReview) => ({ review }));
  const f = await fixture(false, {
    current: model,
    preview,
    apply,
    settings: () => ({
      overrides: { MAX_QUEUE_LENGTH: 35 },
      configuredEnvironment: [],
    }),
  });
  const queue = f.page.getByRole("spinbutton", {
    name: "受付待ちの上限",
    exact: true,
  });
  const item = queue.locator("../..");
  const current = item.locator(".current-value");
  expect(await current.innerText()).toBe("現在の値 35");
  expect(await item.locator("dl").count()).toBe(0);
  expect(await item.innerText()).not.toContain("admin system config reset");
  expect(await item.locator('[id^="range-"]').count()).toBe(0);
  expect(
    await f.page
      .locator('[id="range-runtime.jobTimeoutSeconds"]')
      .textContent(),
  ).toMatch(/1–840/);
  await queue.fill("35");
  expect(await current.isHidden()).toBe(true);
  await queue.fill("42");
  expect(await current.isVisible()).toBe(true);
  expect(await f.page.locator("#inventory").textContent()).toContain(
    "admin system config reset max_queue_length",
  );
  const inventory = f.page.getByText("設定の実効値の一覧", { exact: true });
  await inventory.click();
  expect(
    await inventory
      .locator("..")
      .getByRole("listitem")
      .filter({ hasText: "MAX_QUEUE_LENGTH (renderer.env)" })
      .locator(":scope > span:first-child, :scope > span > span")
      .allTextContents(),
  ).toEqual(["MAX_QUEUE_LENGTH (renderer.env)", "35", "SQLite"]);
  await f.page.setViewportSize({ width: 390, height: 850 });
  const inventoryItem = f.page
    .locator("#inventory li")
    .filter({ hasText: "MAX_QUEUE_LENGTH (renderer.env)" });
  expect(await inventoryItem.innerText()).toContain(
    setupText("ja")("effectiveValue"),
  );
  expect(await inventoryItem.innerText()).toContain(
    setupText("ja")("settingSource"),
  );
  const history = f.page.locator(
    "[id='setting-operator.jobHistoryRetentionDays']",
  );
  await history
    .locator("xpath=ancestor::details")
    .evaluate((d: HTMLDetailsElement) => {
      d.open = true;
    });
  await history.fill("25");
  await f.page
    .getByRole("button", { name: "変更内容を確認", exact: true })
    .click();
  await f.page.locator("#confirmation").waitFor();
  const summary = await f.page.locator("#summary").textContent();
  expect(summary).toContain("100 → 42");
  expect(summary).toContain(setupText("ja")("effectiveValue") + "35");
  expect(summary).toMatch(/30\s*日 → 25\s*日/);
  expect(summary).toContain("既存のデータ");
  expect(preview.mock.calls[0]?.[0].operator?.jobHistoryRetentionDays).toBe(25);
  expect(summary).not.toContain("2048 MiB");
  expect(preview.mock.calls[0]?.[0].runtime.limits).toEqual({
    ...model().runtime.limits,
    maxQueueLength: 42,
  });
  expect(apply).not.toHaveBeenCalled();
  expect(f.errors).toEqual([]);
});

it("shows the fresh image policy in the Web and CUI settings inventories", async () => {
  const host: ServerSetupSessionHost = {
    scope: "initial-prepared-host",
    current: model,
    preview: vi.fn(),
    apply: vi.fn(),
  };
  const { page } = await fixture(false, host);
  await page.locator("#review").click();
  await page.locator("#review").click();
  const inventory = page.getByText("設定の実効値の一覧", { exact: true });
  await inventory.click();
  const rows = inventory.locator("..").getByRole("listitem");
  for (const [key, value] of [
    ["normalAutoUpdateMode", "weekly"],
    ["securityAutoUpdateEnabled", setupTexts("ja").enabled],
  ] as const) {
    const row = rows.filter({ hasText: key });
    expect(
      await row
        .locator(":scope > span:first-child, :scope > span > span")
        .allTextContents(),
    ).toEqual([`${key} (image-manager/state.json)`, value, "initial setup"]);
    expect(await row.locator("dl dt").first().textContent()).toBe(
      setupTexts("ja").defaultValue,
    );
  }

  const lines: string[] = [];
  await expect(
    runServerSetupCui(host, {
      print: (line) => lines.push(line),
      ask: answerPrompts([
        () => menu(lines, terminalSetupText("environmentInventory")),
        "",
      ]),
    }),
  ).resolves.toEqual({ applied: false });
  expect(lines).toEqual(
    expect.arrayContaining([
      expect.stringContaining(
        "normalAutoUpdateMode (image-manager/state.json) weekly initial setup",
      ),
      expect.stringContaining(
        "securityAutoUpdateEnabled (image-manager/state.json) true initial setup",
      ),
    ]),
  );
});

it("configures Cloudflare and conditional provider details from the initial form", async () => {
  const current = model();
  const preview = vi.fn((review: ServerSetupReview) => ({ review }));
  const f = await fixture(false, {
    scope: "initial-prepared-host",
    current: () => current,
    preview,
    apply: () => {},
  });
  f.page.setDefaultTimeout(5000);
  const field = (name: string) => f.page.locator(`[id="setting-${name}"]`);
  await field("deploymentMode").selectOption("cloudflare");
  await field("publicOrigin").fill("https://cloud.example.test");
  await f.page.locator("#review").click();
  await f.page.locator("#setup-auth").selectOption("both");
  expect(await field("authentication.oidc.issuer").isVisible()).toBe(true);
  expect(await f.page.locator("#owner-password").isVisible()).toBe(true);
  expect(await f.page.locator("#oidc-secret").isVisible()).toBe(true);
  await f.page.locator("#setup-auth").selectOption("cloudflare-access");
  expect(await field("authentication.oidc.issuer").isVisible()).toBe(false);
  expect(await f.page.locator("#owner-password").isVisible()).toBe(false);
  expect(await f.page.locator("#oidc-secret").isVisible()).toBe(false);
  expect(await f.page.locator("#owner-subject").isVisible()).toBe(true);
  expect(await f.page.locator("#tls-key").isVisible()).toBe(false);
  await field("authentication.issuer").fill(
    "https://fixture.cloudflareaccess.com",
  );
  await field("authentication.adminAudience").fill("a".repeat(64));
  await field("authentication.remoteMcpAudience").fill("b".repeat(64));
  await f.page.locator("#review").click();
  await field("idle.runtimeMode").selectOption("compact");
  await f.page
    .locator("#idle-settings details")
    .evaluate((d: HTMLDetailsElement) => {
      d.open = true;
    });
  await field("idle.workerEnabled").check();
  await f.page
    .getByRole("button", { name: "変更内容を確認", exact: true })
    .click();
  await f.page.waitForFunction(
    () => !document.getElementById("fields")?.hasAttribute("disabled"),
  );
  expect(
    await f.page.locator("#confirmation").isVisible(),
    (await f.page.locator("#status").textContent()) ?? "",
  ).toBe(true);
  expect(preview.mock.calls[0]?.[0]).toMatchObject({
    deployment: {
      authentication: { authentication: { backend: "cloudflare-access" } },
      ingress: {
        mode: "cloudflare",
        accessScope: "internet",
        tlsProvider: "cloudflare",
        publicOrigin: "https://cloud.example.test",
      },
    },
    idle: { runtimeMode: "compact" },
  });
  expect(f.errors).toEqual([]);
});

it("changes an Ingress runtime setting while reusing installed custom TLS", async () => {
  const imported = model();
  const current: ServerSetupReview = {
    ...imported,
    deployment: {
      ...imported.deployment,
      ingress: {
        format: 1,
        mode: "standalone",
        publicOrigin: "https://renderer.example.test",
        accessScope: "local",
        listenAddress: "127.0.0.1",
        tlsProvider: "custom",
      },
    },
  };
  const apply = vi.fn<ServerSetupSessionHost["apply"]>();
  const f = await fixture(false, {
    scope: "ingress-prepared-host",
    current: () => current,
    preview: (review) => ({ review }),
    apply,
  });
  await f.page.locator("#home").click();
  await f.page.locator("#open-runtime").click();
  await f.page
    .getByRole("spinbutton", { name: "受付待ちの上限", exact: true })
    .fill("42");
  await f.page
    .getByRole("button", { name: "変更内容を確認", exact: true })
    .click();
  await f.page.locator("#confirmation").waitFor();
  expect(await f.page.locator("#summary").textContent()).toContain(
    setupTexts("ja").reuseTlsImpact,
  );
  await f.page.locator("#apply").click();
  await f.page.locator("#home").waitFor();
  expect(apply).toHaveBeenCalledWith(
    {
      review: {
        ...current,
        runtime: {
          ...current.runtime,
          limits: { ...current.runtime.limits, maxQueueLength: 42 },
        },
      },
    },
    {},
  );
  expect(f.errors).toEqual([]);
});

function setupText(locale: "en" | "ja" | "de") {
  const catalog = setupTexts(locale);
  return (key: string) => {
    const text = catalog[key];
    if (text === undefined)
      throw new Error(`Missing ${locale} setup message ${key}`);
    return text;
  };
}

function answerPrompts(answers: (string | (() => string))[]) {
  return () => {
    const answer = answers.shift() ?? "";
    return Promise.resolve(typeof answer === "function" ? answer() : answer);
  };
}

function menu(lines: string[], label: string) {
  const entry = lines.findLast(
    (line) =>
      line.replace(/^\d+\. /, "").startsWith(label) && /^\d+\. /.test(line),
  );
  if (!entry) throw new Error(`Missing menu entry ${label}`);
  return entry.split(".")[0] ?? "";
}

const lanCustom = () =>
  patchServerSetupReview(
    model(),
    {
      "ingress.accessScope": "lan",
      "ingress.tlsProvider": "custom",
      "ingress.listenAddress": "192.168.1.50",
      "ingress.allowedNetworks": ["192.168.1.0/24"],
    },
    "ingress",
  );
const lanAcme = () =>
  patchServerSetupReview(
    lanCustom(),
    {
      "ingress.tlsProvider": "automatic",
      "ingress.lanHttps.termsAccepted": true,
    },
    "ingress",
  );

it.each([
  {
    setting: "issuer",
    value: "https://other.example.test/tenant",
    label: "issuerUrl",
  },
  { setting: "clientId", value: "another-client", label: "oidcClientId" },
])(
  "requires disabling active OIDC before changing $setting in Web and CUI",
  async ({ setting, value, label }) => {
    const current = patchServerSetupReview(
      model(),
      {
        "authentication.oidcEnabled": true,
        "authentication.oidc.issuer": "https://id.example.test/tenant",
        "authentication.oidc.clientId": "renderer",
      },
      "existing",
    );
    const apply = vi.fn();
    const prepare = vi.fn();
    const host = createExistingSetupWizardHost("release", () => current, {
      settings: () => ({}),
      requireIdle: () => {},
      inspect: () =>
        Promise.resolve({
          current,
          binding: {
            envelope: "installed",
            oidcSecret: "fixture-secret",
            ownerReady: true,
          },
          overrides: {},
          unchanged: false,
          units: [],
          ownerReady: true,
        }),
      apply,
      prepare,
    });
    const { page } = await fixture(false, host);
    await page.locator("#home").click();
    await page.locator("#open-authentication").click();
    await page.locator("#authentication-settings").waitFor();
    await page
      .locator(`[id="setting-authentication.oidc.${setting}"]`)
      .fill(value);
    await page
      .getByRole("button", { name: "変更内容を確認", exact: true })
      .click();
    await page.waitForFunction(
      (message) => document.querySelector("#status")?.textContent === message,
      setupTexts("ja").ACTIVE_OIDC_PROVIDER,
    );
    expect(await page.locator("#confirmation").isVisible()).toBe(false);

    const lines: string[] = [];
    const text = setupText("en");
    const answers = [
      () => menu(lines, text("authentication")),
      () => menu(lines, text(label)),
      value,
      "",
      () => menu(lines, text("reviewMenu")),
      "",
    ];
    expect(
      await runServerSetupCui(host, {
        ask: answerPrompts(answers),
        print: (line) => lines.push(line),
      }),
    ).toEqual({ applied: false });
    expect(lines).toContain(text("ACTIVE_OIDC_PROVIDER"));
    expect(prepare).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  },
);

it("carries the managed image through setup and reviews retention after Web apply", async () => {
  const digest = `sha256:${"b".repeat(64)}`;
  const current = patchServerSetupReview(
    initialServerSetupDefaults(digest),
    {
      deploymentMode: "cloudflare",
      publicOrigin: "https://prepared.example.test",
    },
    "initial",
  );
  const preview = vi.fn((candidate: ServerSetupReview) => ({ candidate }));
  const apply = vi.fn<ServerSetupSessionHost["apply"]>();
  const host: ServerSetupSessionHost = {
    scope: "initial-prepared-host",
    current: () => current,
    preview,
    apply,
  };
  const policy = { maxAgeDays: 7, maxGenerations: 7, maxTotalBytes: 1000 };
  const archive = "latex-renderer-2026-11-25T02-00-00.000Z.tar.age";
  const previewToken = "a".repeat(64);
  const backupRetention = vi.fn<SetupBackupRetention>((input) => {
    if ("confirmation" in input && input.confirmation)
      return Promise.resolve({
        status: "confirmed",
        prune: { status: "succeeded", warnings: [] },
      });
    return Promise.resolve({
      status: "review",
      schedule: "daily",
      freeBytes: 10000,
      candidates: policy,
      firstBackup: { name: archive, bytes: 100 },
      proposedPlan:
        "policy" in input
          ? {
              configured: true,
              delete: [archive],
              keep: [],
              protected: [],
              keptBytes: 0,
              deletedBytes: 100,
              warnings: [],
            }
          : null,
      previewToken: "policy" in input ? previewToken : null,
    });
  });
  const { page, web } = await fixture(false, host, { backupRetention });

  await page.locator("#review").click();
  await page.locator("#owner-name").fill("Owner");
  await page.locator("#owner-login").fill("owner");
  await page.locator("#owner-password").fill("fixture-owner-password");
  await page.locator("#owner-confirm").fill("fixture-owner-password");
  await page.locator("#deployment-user").fill("deploy");
  await page.locator("#review").click();
  await page.locator("#environment").waitFor();
  await page
    .locator('[data-group="memoryGroup"]')
    .evaluate((d: HTMLDetailsElement) => {
      d.open = true;
    });
  await page.locator("#setting-rendererImage").fill("managed");
  await page
    .getByRole("button", { name: "変更内容を確認", exact: true })
    .click();
  await page.locator("#confirmation").waitFor();
  expect(await page.locator("#backup-retention").isHidden()).toBe(true);
  expect(backupRetention).not.toHaveBeenCalled();
  await page.locator("#apply").click();
  await page.locator("#backup-limits").waitFor();
  expect(
    await page
      .locator("#backup-preview")
      .evaluate((node) => parseFloat(getComputedStyle(node).marginTop)),
  ).toBeGreaterThanOrEqual(8);
  expect(await page.locator("#maxAgeDays").inputValue()).toBe("7");
  await page.locator("#backup-preview").click();
  await page.locator("#backup-confirm").waitFor();
  const deletion = page.locator("#backup-deletions");
  expect(await deletion.textContent()).toContain("2026");
  expect(await deletion.textContent()).not.toContain(archive);
  await page.locator("#maxAgeDays").fill("8");
  expect(await page.locator("#backup-confirm").isHidden()).toBe(true);
  await page.locator("#backup-preview").click();
  await page.locator("#backup-confirm").waitFor();
  const requests = backupRetention.mock.calls.length;
  await changeLanguage(page, "en");
  expect(await page.locator("#backup-information").textContent()).toContain(
    setupTexts("en").daily,
  );
  expect(await page.locator("#backup-plan").textContent()).toBe(
    setupText("en")("backupDeleteCount").replace("{count}", "1"),
  );
  expect(await page.locator("#maxAgeDays").inputValue()).toBe("8");
  expect(backupRetention).toHaveBeenCalledTimes(requests);
  await page.locator("#backup-confirm").click();
  await page.locator("#confirm").click();
  await page.locator("#backup-retention").waitFor({ state: "hidden" });
  expect(backupRetention).toHaveBeenLastCalledWith({
    policy: { ...policy, maxAgeDays: 8 },
    confirmation: previewToken,
  });
  await page.locator("#close").click();
  expect(await page.locator("#decision").isHidden()).toBe(true);
  await web.closed;

  const lines: string[] = [];
  const text = setupText("en");
  const answers = [
    () => menu(lines, text("network")),
    () => menu(lines, text("pinnedTexImage")),
    "managed",
    "",
    () => menu(lines, text("reviewMenu")),
    "Owner",
    "",
    "owner",
    "deploy",
    "APPLY",
  ];
  expect(
    await runServerSetupCui(host, {
      ask: answerPrompts(answers),
      askSecret: () => Promise.resolve("fixture-owner-password"),
      print: (line) => lines.push(line),
    }),
  ).toEqual({ applied: true });
  expect(preview).toHaveBeenCalledTimes(2);
  expect(apply).toHaveBeenCalledTimes(2);
  for (const call of preview.mock.calls)
    expect(call[0].runtime.rendererImage).toBe(digest);
  for (const [envelope] of apply.mock.calls)
    expect(envelope).toMatchObject({
      candidate: { runtime: { rendererImage: digest } },
    });
});

it("offers retention after Web recovery completes initial installation", async () => {
  const backupRetention = vi.fn<SetupBackupRetention>(() =>
    Promise.resolve({ status: "configured" }),
  );
  const { page, web } = await fixture(
    false,
    {
      scope: "initial-prepared-host",
      current: model,
      preview: (review) => ({ review }),
      apply: () => undefined,
      recover: () => ({ committed: true }),
    },
    { backupRetention },
  );
  expect(backupRetention).not.toHaveBeenCalled();
  await page.locator("#recover").click();
  await page.locator("#confirm").click();
  await page
    .getByText(setupText("ja")("RETENTION_ALREADY_CONFIGURED"))
    .waitFor();
  expect(backupRetention).toHaveBeenCalledExactlyOnceWith({});
  await page.locator("#close").click();
  expect(await page.locator("#decision").isHidden()).toBe(true);
  await web.closed;
});

it.each([
  "unchanged",
  "reused TLS",
  "invitation only",
  "generated configuration only",
  "loopback proxy trust",
  "automatic default",
  "explicit Keyless",
  "stale overrides",
] as const)(
  "reviews the same ingress transition in Web and CUI (%s)",
  async (scenario) => {
    const automatic =
      scenario === "invitation only" || scenario === "explicit Keyless";
    const current = automatic ? lanAcme() : lanCustom();
    const invitation = "A".repeat(43);
    const unchanged = scenario === "unchanged";
    const stale = scenario === "stale overrides";
    const changes = scenario === "invitation only" ? ["lanInvitation"] : [];
    const generated =
      scenario === "generated configuration only" ? ["nginx"] : [];
    const units = unchanged ? [] : ["latex-renderer-ingress.service"];
    const runtime = scenario === "reused TLS" || stale;
    const trustLoopback = scenario === "loopback proxy trust";
    const text = setupText("en");

    function ingressFixture() {
      const overrides = { MAX_QUEUE_LENGTH: 30 };
      const inspect = vi.fn<Parameters<typeof createIngressSetupWizard>[0]>(
        (candidate) =>
          Promise.resolve({
            envelope: { candidate, baseSha256: "installed snapshot" },
            pendingId: null,
            current,
            overrides,
            unchanged,
            units,
            credentialChanges: changes,
            generatedConfigChanges: generated,
          }),
      );
      const mutate = vi.fn();
      const host: ServerSetupSessionHost = {
        scope: "ingress-prepared-host",
        current: () => current,
        settings: () => ({ overrides }),
        ...createIngressSetupWizard(
          inspect,
          async (candidate, credentials, confirm) => {
            const reviewed = await inspect(candidate, credentials);
            confirm(
              stale
                ? { ...reviewed, overrides: { MAX_QUEUE_LENGTH: 31 } }
                : reviewed,
            );
            if (!reviewed.unchanged) mutate();
          },
        ),
      };
      return { host, inspect, mutate };
    }

    const web = ingressFixture();
    const { page, errors } = await fixture(false, web.host);
    if (runtime || trustLoopback) {
      await page.locator("#home").click();
      await page.locator("#open-runtime").click();
    }
    if (runtime)
      await page
        .getByRole("spinbutton", { name: "受付待ちの上限", exact: true })
        .fill("42");
    if (trustLoopback) {
      // Opening Runtime replaces the hidden controls from the overview.
      const runtimeSettings = page.locator("#runtime-settings");
      await runtimeSettings.waitFor({ state: "visible" });
      const services = runtimeSettings.locator('[data-group="serviceGroup"]');
      if ((await services.getAttribute("open")) === null)
        await services.locator("summary").click();
      const trust = services.locator(
        '[id="setting-operator.trustLoopbackProxy"]',
      );
      await trust.check();
      expect(await trust.isChecked()).toBe(true);
    }
    if (scenario === "automatic default") {
      await page
        .locator('[id="setting-ingress.tlsProvider"]')
        .selectOption("automatic");
      expect(await page.locator("#lan-provider").inputValue()).toBe(
        "akebi-local-acme",
      );
      await page.locator("#lan-terms").check();
    }
    if (scenario === "explicit Keyless")
      await page.locator("#lan-provider").selectOption("akebi-keyless");
    if (scenario === "invitation only")
      await page.locator("#lan-invitation").fill(invitation);
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/api/preview"),
    );
    await page
      .getByRole("button", { name: "変更内容を確認", exact: true })
      .click();
    const review: unknown = await (await response).json();
    expect(review).toMatchObject({
      unchanged,
      credentialChanges: changes,
      generatedConfigChanges: generated,
      services: units,
      trustLoopbackProxy: trustLoopback,
    });
    expect(JSON.stringify(review)).not.toContain(invitation);
    expect(review).not.toHaveProperty("envelope");
    await page.locator("#confirmation").waitFor();
    const summary = await page.locator("#summary").textContent();
    const japanese = setupText("ja");
    expect(summary?.includes(japanese("noChanges"))).toBe(unchanged);
    expect(summary?.includes(japanese("lanInvitation"))).toBe(
      changes.length > 0,
    );
    expect(summary?.includes(japanese("nginx"))).toBe(generated.length > 0);
    const proxy = page
      .locator("#summary dt")
      .filter({ hasText: japanese("trustProxy") });
    expect(await proxy.count()).toBe(1);
    if (trustLoopback)
      expect(
        await proxy.locator("xpath=following-sibling::dd[1]").innerText(),
      ).toBe(`${japanese("disabled")} → ${japanese("enabled")}`);
    if (unchanged) expect(await page.locator("#apply").isHidden()).toBe(true);
    else {
      const applied = page.waitForResponse((r) =>
        r.url().endsWith("/api/apply"),
      );
      await page.locator("#apply").click();
      expect((await applied).ok()).toBe(!stale);
      if (stale)
        await expect
          .poll(() => page.locator("#status").textContent())
          .toBe(japanese("SETTINGS_CHANGED"));
    }
    expect(errors).toEqual([]);

    const cui = ingressFixture();
    const lines: string[] = [];
    type Answer = string | (() => string);
    const item = (label: string) => () => menu(lines, label);
    const answers: Answer[] = [
      ...(runtime
        ? [item(text("runtime")), item(text("queuedJobs")), "42", ""]
        : []),
      ...(trustLoopback
        ? [item(text("runtime")), item(text("trustProxy")), "true", ""]
        : []),
      ...(scenario === "automatic default"
        ? [
            item(text("network")),
            item(`${text("httpsMethod")} [custom]`),
            "automatic",
            item(text("acceptTheSelectedCertificateAuthorityS")),
            "true",
            "",
          ]
        : []),
      ...(scenario === "explicit Keyless"
        ? [
            item(text("network")),
            item(`${text("certificateMethod")} [akebi-local-acme]`),
            "akebi-keyless",
            "",
          ]
        : []),
      item(text("reviewMenu")),
      ...(!automatic && scenario !== "automatic default" ? [""] : []),
      "APPLY",
    ];
    const readFile = vi.fn();
    expect(
      await runServerSetupCui(cui.host, {
        ask: answerPrompts(answers),
        askSecret: () =>
          Promise.resolve(scenario === "invitation only" ? invitation : ""),
        readFile,
        print: (line) => lines.push(line),
      }),
    ).toEqual({ applied: !stale });
    expect(readFile).not.toHaveBeenCalled();
    expect(lines.includes(text("noChanges"))).toBe(unchanged);
    expect(lines.includes(`  ${text("lanInvitation")}`)).toBe(
      changes.length > 0,
    );
    expect(lines.includes(`  ${text("nginx")}`)).toBe(generated.length > 0);
    expect(lines.includes(`  ${units[0]}`)).toBe(units.length > 0);
    expect(lines.filter((line) => line.startsWith(text("trustProxy")))).toEqual(
      [
        `${text("trustProxy")}  ${trustLoopback ? `${text("disabled")} → ${text("enabled")}` : text("disabled")}`,
      ],
    );
    if (stale) expect(lines).toContain(text("SETTINGS_CHANGED"));
    expect(lines.join("\n")).not.toContain(invitation);
    const expectedCredentials = changes.length
      ? { lanInvitation: invitation }
      : {};
    expect(web.inspect).toHaveBeenCalledTimes(unchanged ? 1 : 2);
    expect(cui.inspect.mock.calls[0]).toEqual(web.inspect.mock.calls[0]);
    if (!unchanged)
      expect(cui.inspect.mock.calls[1]).toEqual(web.inspect.mock.calls[1]);
    expect(web.inspect.mock.calls[0]?.[1]).toEqual(expectedCredentials);
    if (!unchanged)
      expect(web.inspect.mock.calls[1]).toEqual(web.inspect.mock.calls[0]);
    expect(web.mutate).toHaveBeenCalledTimes(unchanged || stale ? 0 : 1);
    expect(cui.mutate).toHaveBeenCalledTimes(unchanged || stale ? 0 : 1);
    if (scenario === "automatic default" || scenario === "explicit Keyless")
      expect(web.inspect.mock.calls[0]?.[0].deployment.ingress).toMatchObject({
        lanHttps: {
          provider: {
            provider:
              scenario === "automatic default"
                ? "akebi-local-acme"
                : "akebi-keyless",
            keylessFallback: scenario === "explicit Keyless",
          },
        },
      });
  },
);

it.each(["#lan-server", "#lan-issuer"])(
  "clears a LAN invitation tied to a draft authority on recovery (%s)",
  async (field) => {
    const current = lanAcme();
    const preview = vi.fn<ServerSetupSessionHost["preview"]>(() => ({}));
    const { page } = await fixture(false, {
      scope: "ingress-prepared-host",
      current: () => current,
      preview,
      apply: () => {},
      recover: () => ({ committed: false }),
    });
    await page.locator("#network-settings details").evaluate((details) => {
      (details as HTMLDetailsElement).open = true;
    });
    await page
      .locator(field)
      .fill(
        field === "#lan-server" ? "https://other.example.test" : "another-ca",
      );
    await page.locator("#lan-invitation").fill("B".repeat(43));
    await page.locator("#recover").click();
    await page.locator("#confirm").click();
    await page.waitForFunction(
      (message) => document.querySelector("#status")?.textContent === message,
      setupTexts("ja").reviewRecovery,
    );
    expect(await page.locator("#lan-invitation").inputValue()).toBe("");
    await page
      .getByRole("button", { name: "変更内容を確認", exact: true })
      .click();
    await page.locator("#confirmation").waitFor();
    expect(preview).toHaveBeenCalledWith(current, {});
  },
);

it("keeps the open status details and entered limits on background reads", async () => {
  let active = true;
  const dashboard = {
    setupOverview: () =>
      Promise.resolve({
        diagnostics: {
          credentials: [
            { id: "password-pepper", ready: true },
            { id: "https-private-key", ready: true },
          ],
          services: [
            {
              service: "worker.service",
              state: active ? "running" : "unavailable",
            },
          ],
        },
      }),
    setupOwners: () => Promise.resolve([]),
    setupTerms: () => Promise.resolve(""),
    setupAction: async () => {},
    setupPoints: () => Promise.resolve({}),
  };
  let current = model();
  const { page, errors } = await fixture(
    false,
    { current: () => current, preview: vi.fn(), apply: vi.fn() },
    { dashboard, idleMs: 90_000 },
  );
  await page.locator("#expiry").waitFor();
  const queue = page.getByRole("spinbutton", {
    name: "受付待ちの上限",
    exact: true,
  });
  await queue.fill("47");
  await page.locator("header summary").click();
  await page.locator("header select").selectOption("de");
  await page.locator("html[lang=de]").waitFor();
  expect(
    await page.locator('[id="setting-runtime.maxQueueLength"]').inputValue(),
  ).toBe("47");
  await page.locator("header select").selectOption("ja");
  await page.locator("html[lang=ja]").waitFor();
  await page.locator("header summary").click();
  // An unchanged overview can return 304. Change the saved limit and wait
  // for the page to compare it with the settings it opened.
  current = patchServerSetupReview(
    current,
    { "runtime.maxQueueLength": 71 },
    "existing",
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect
    .poll(() => page.locator("#status").textContent())
    .toBe(setupTexts("ja").SETTINGS_CHANGED);
  expect(await queue.inputValue()).toBe("47");
  await page.locator("#home").click();
  await page.locator("#overview summary").click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page
    .locator("#checks")
    .getByText(/worker.service/)
    .waitFor();
  const checks = await page.locator("#checks").innerText();
  expect(checks).not.toMatch(/password-pepper|https-private-key/);
  expect(checks).toContain(setupTexts("ja").passwordAuthentication);
  expect(checks).toContain(setupTexts("ja").privateKey);
  await checkScreenSpacing(page);
  active = false;
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await page
    .locator("#issues")
    .getByText(/worker.service/)
    .first()
    .waitFor();
  expect(await page.locator("#checks").isVisible()).toBe(true);
  await page.locator("#close").click();
  await page.locator("#decision [value=cancel]").click();
  expect(await page.locator("#overview").isVisible()).toBe(true);
  expect(errors).toEqual([]);
});

for (const locale of ["ja", "en"] as const)
  it(
    "keeps missing keys, pending and unknown checks out of setup warnings in " +
      locale,
    async ({ annotate }) => {
      const backup: Record<string, unknown> = {
        latest: {
          archive: "latex-renderer-2030-01-01T00-00-00.000Z.tar.age",
          modifiedAt: "2030-01-01T00:00:00Z",
        },
        verified: false,
        automaticVerification: "no_key",
      };
      const { page, errors } = await fixture(false, undefined, {
        dashboard: {
          setupOverview: () => Promise.resolve({ backup }),
          setupOwners: () => [],
          setupTerms: () => Promise.resolve(""),
          setupPoints: () => Promise.resolve({}),
          setupAction: async () => {},
        },
      });
      await page.locator("#home").click();
      if (locale === "en") await changeLanguage(page, locale);
      const labelFor = setupText(locale);
      const field = page.locator("#read-retentionLatestLocalBackup");
      const issues = page.locator("#issues");
      for (const [mode, label] of [
        ["no_key", labelFor("backupNoKey")],
        ["waiting", labelFor("backupVerificationWaiting")],
        ["unknown", labelFor("couldNotVerify")],
        ["disabled", labelFor("healthUnverified")],
        ["after_backup", labelFor("backup_verification_failed")],
      ] as const) {
        backup.automaticVerification = mode;
        if (mode === "after_backup") backup.verificationOutcome = "failed";
        await page.evaluate(() =>
          document.dispatchEvent(new Event("visibilitychange")),
        );
        await expect.poll(() => field.textContent()).toContain(label);
        expect(await field.textContent()).toContain("2030");
        expect(await field.textContent()).not.toContain(".tar.age");
        if (mode === "after_backup")
          expect(await issues.textContent()).toContain(label);
        else
          expect(await issues.textContent()).not.toContain(
            labelFor("retentionLatestLocalBackup"),
          );
        if (process.env.CI)
          await annotate("setup-backup-" + locale + "-" + mode, {
            body: await page.screenshot({ fullPage: true }),
            contentType: "image/png",
          });
      }
      backup.verified = true;
      backup.verificationOutcome = "succeeded";
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await expect
        .poll(() => field.textContent())
        .toContain(labelFor("backupKeepVerified"));
      expect(await issues.textContent()).not.toContain(
        labelFor("backup_verification_failed"),
      );
      expect(errors).toEqual([]);
    },
  );

it("offers scheduled backup restore only in the host terminal", async () => {
  const host = { current: model, preview: vi.fn(), apply: vi.fn() };
  const { page, errors } = await fixture(false, host);
  await page.locator("#home").click();
  await page.locator("#overview").waitFor();
  expect(
    await page
      .getByText(setupText("ja")("restoreMenu"), { exact: true })
      .count(),
  ).toBe(0);
  expect(
    await page.evaluate(
      async () => (await fetch("/api/restore", { method: "POST" })).status,
    ),
  ).toBe(404);
  expect(errors).toEqual([]);

  const lines: string[] = [];
  const prompts: string[] = [];
  await expect(
    runServerSetupCui(host, {
      ask(prompt) {
        prompts.push(prompt.trim());
        return Promise.resolve(
          prompts.length === 1
            ? menu(lines, terminalSetupText("restoreMenu"))
            : "",
        );
      },
      print: (line) => lines.push(line),
    }),
  ).resolves.toEqual({ applied: false });
  expect(prompts).toEqual([
    terminalSetupText("selectCategory"),
    terminalSetupText("restorePrompt"),
  ]);
  expect(host.preview).not.toHaveBeenCalled();
  expect(host.apply).not.toHaveBeenCalled();
});

async function agentTools(origin: string | null, failed = false) {
  const setupAction = vi.fn(() => Promise.resolve());
  const { page, errors } = await fixture(false, undefined, {
    dashboard: {
      setupAction,
      setupTerms: () => Promise.resolve(""),
      setupOwners: () => [],
      setupPoints: () => Promise.resolve({}),
      setupOverview: () =>
        Promise.resolve({
          agent: {
            origin,
            installed: true,
            active: false,
            enabled: false,
            failed,
          },
        }),
    },
  });
  await page.locator("#home").click();
  await page.locator("#open-agent").click();
  const tools = page.locator("#tools");
  await tools.locator("button").first().waitFor();
  return { page, tools, setupAction, errors };
}

it("keeps a draft relay address when translating the registration form", async () => {
  const { page, tools, setupAction, errors } = await agentTools(null);
  const input = tools.locator("input");
  await input.fill("https://draft.example");
  await changeLanguage(page, "en");
  expect(await input.inputValue()).toBe("https://draft.example");
  expect(await tools.locator("label").textContent()).toBe(
    setupTexts("en").relay,
  );
  expect(await tools.locator("button").textContent()).toContain(
    setupTexts("en").register,
  );
  expect(setupAction).not.toHaveBeenCalled();
  expect(errors).toEqual([]);
});

it.each(["stopped", "failed"])(
  "offers confirmed retirement for a registered %s agent in the selected language",
  async (state) => {
    const origin = "https://relay.example";
    const { page, tools, setupAction, errors } = await agentTools(
      origin,
      state === "failed",
    );
    await changeLanguage(page, "en");
    const english = setupText("en");
    expect(await tools.textContent()).toContain(
      english(state === "failed" ? "operationFailed" : "healthStopped"),
    );
    const retire = tools.getByRole("button", { name: english("retire") });
    expect(await retire.getAttribute("class")).toContain("danger");
    expect(
      await tools
        .locator(".actions")
        .evaluate((node) => parseFloat(getComputedStyle(node).gap)),
    ).toBeGreaterThanOrEqual(8);
    await retire.click();
    expect(await page.locator("#impact").textContent()).toContain(
      origin + " " + english("retireHelp"),
    );
    expect(setupAction).not.toHaveBeenCalled();
    await page.locator("#confirm").click();
    await expect.poll(() => setupAction.mock.calls.length).toBe(1);
    expect(setupAction).toHaveBeenCalledWith("retire", origin);
    expect(errors).toEqual([]);
  },
);

it.each([
  { enabled: true, createIdentity: false, locale: "en" },
  { enabled: true, createIdentity: false, locale: "ja", offline: true },
  { enabled: false, createIdentity: false, locale: "en" },
  { enabled: true, createIdentity: false, locale: "de" },
  { enabled: false, createIdentity: true, locale: "de" },
] as const)(
  "checks and previews the HTTPS relay before changing enabled=$enabled in $locale",
  async (scenario) => {
    const { enabled, createIdentity, locale } = scenario;
    const offline = "offline" in scenario;
    const origin = "https://renderer.example.test";
    const setupRelay = vi.fn((input: Record<string, string>) =>
      Promise.resolve({
        origin,
        enabled,
        reachable: !enabled,
        issue: enabled ? "relayMetadata" : null,
        createIdentity,
        approval: input.action === "status" || input.approval ? "" : "approved",
        offline,
        units: offline ? [] : ["latex-renderer-remote-mcp.service"],
      }),
    );
    const { page, errors } = await fixture(true, undefined, {
      dashboard: {
        setupRelay,
        setupAction: vi.fn(),
        setupTerms: () => Promise.resolve(""),
        setupOwners: () => [],
        setupOverview: () => Promise.resolve({ pending: false }),
        setupPoints: () => Promise.resolve({}),
      },
    });
    await page.locator("#home").click();
    await page.locator("#open-relayHttps").click();
    await page.locator("#tools dl").waitFor();
    const buttons = page.locator("#tools .actions button");
    expect(await buttons.allTextContents()).toEqual([
      setupText("ja")(enabled ? "relayDisable" : "relayEnable"),
      setupText("ja")("retry"),
    ]);
    const action = await buttons.first().boundingBox();
    const retry = await buttons.last().boundingBox();
    if (!action || !retry) throw new Error("Missing relay controls");
    expect(
      Math.max(
        retry.x - action.x - action.width,
        retry.y - action.y - action.height,
      ),
    ).toBeGreaterThanOrEqual(7.5);
    await changeLanguage(page, locale);
    const t = setupText(locale);
    const tools = page.locator("#tools");
    expect(await tools.textContent()).toContain(origin);
    if (enabled)
      expect(await tools.textContent()).toContain(t("relayMetadata"));
    await tools
      .getByRole("button", {
        name: t(enabled ? "relayDisable" : "relayEnable"),
      })
      .click();
    await page.locator("#decision[open]").waitFor();
    expect(await page.locator("#impact dl dt").allTextContents()).toEqual([
      t("publicUrl"),
      t("details"),
      ...(offline ? [] : [t("ticketServices")]),
    ]);
    expect(await page.locator("#impact dl dd").allTextContents()).toEqual([
      origin,
      t(
        offline ? "relayOffline" : createIdentity ? "relayCreate" : "relayKeep",
      ),
      ...(offline ? [] : ["latex-renderer-remote-mcp.service"]),
    ]);
    expect(await page.locator("#impact").textContent()).not.toContain(
      t("ticketHelp"),
    );
    expect(
      await page
        .locator("#impact")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    expect(setupRelay).toHaveBeenCalledTimes(2);
    await page.locator("#confirm").click();
    await expect.poll(() => setupRelay.mock.calls.length).toBe(4);
    if (offline)
      await expect
        .poll(() => page.locator("#status").textContent())
        .toBe(t("relayOffline"));
    expect(setupRelay).toHaveBeenNthCalledWith(3, {
      action: enabled ? "disable" : "enable",
      approval: "approved",
    });
    expect(errors).toEqual([]);
  },
);

it.each([
  { before: "managed", actions: ["disable"], action: "disable" },
  { before: "disabled", actions: ["enable"], action: "enable" },
  {
    before: "confirmation-required",
    actions: ["adopt", "disable"],
    action: "adopt",
  },
  {
    before: "confirmation-required",
    actions: ["adopt", "disable"],
    action: "disable",
  },
  { before: "unmanaged", actions: [], action: null },
] as const)(
  "offers only verified HTTPS choices for $before and reviews $action",
  async ({ before, actions, action }) => {
    const approval = "v1." + "a".repeat(64);
    const templateVersion = "1.10.1";
    const after = action === "disable" ? "disabled" : "managed";
    let saved = false;
    const ingressPolicy = vi.fn<SetupIngressPolicy>(
      (operation, requested, id) => {
        if (operation === "apply") {
          if (requested !== action || id !== approval)
            throw new Error("Wrong review");
          saved = true;
          return Promise.resolve({
            ingressPolicy: after,
            audit: "failed",
          } as const);
        }
        return Promise.resolve({
          ingressPolicy: saved ? after : before,
          ...(before === "unmanaged" ? {} : { templateVersion }),
          ...(requested ? { action: requested, approval } : {}),
        });
      },
    );
    const { page, web, apply, preview, errors } = await fixture(
      true,
      undefined,
      {
        ingressPolicy,
      },
    );
    await page.locator("#home").click();
    await page.locator("#open-httpsUpdates").click();
    const tools = page.locator("#tools");
    await tools.locator("dl").waitFor();
    expect(await tools.innerText()).toContain(
      setupText("ja")("httpsPolicy-" + before),
    );
    if (action === "adopt") {
      await page.setViewportSize({ width: 320, height: 844 });
      await changeLanguage(page, "de");
      const de = setupText("de");
      expect(await tools.innerText()).toContain(de("httpsPolicy-" + before));
      await tools
        .getByRole("button", { name: de("httpsPolicy-adopt") })
        .waitFor();
      await checkTextReflow(tools);
    }
    await changeLanguage(page, "en");
    const t = setupText("en");
    const label = (name: string) => t("httpsPolicy-" + name);
    expect(await tools.locator("button").allTextContents()).toEqual([
      ...actions.map(label),
      t("retry"),
    ]);
    expect(await tools.locator("details").count()).toBe(0);
    expect(ingressPolicy.mock.calls).toEqual([["status"]]);
    if (action) {
      const trigger = tools.getByRole("button", {
        name: label(action),
        exact: true,
      });
      await trigger.click();
      await page.locator("#decision[open]").waitFor();
      expect(await page.locator("#impact dl dd").allTextContents()).toEqual([
        label(before),
        templateVersion,
        "/etc/latex-renderer/ingress-nginx.conf",
      ]);
      expect(await page.locator("#impact").textContent()).toContain(
        t("httpsPolicyEffect"),
      );
      expect(await page.locator("#confirm").textContent()).toBe(label(action));
      expect(await page.locator("#decision").textContent()).not.toContain(
        approval,
      );
      const [cancelled] = await Promise.all([
        page.waitForResponse(web.origin + "/api/ingress-policy"),
        page.locator('#decision [value="cancel"]').click(),
      ]);
      expect(cancelled.ok()).toBe(true);
      await page.locator("#decision").waitFor({ state: "hidden" });
      expect(saved).toBe(false);
      await trigger.click();
      await page.locator("#confirm").click();
      await tools.getByText(label(after), { exact: true }).waitFor();
      expect(await page.locator("#audit-warning").innerText()).toBe(
        t("auditWriteFailed"),
      );
      expect(ingressPolicy.mock.calls).toEqual([
        ["status"],
        ["preview", action],
        ["preview", action],
        ["apply", action, approval],
        ["status"],
      ]);
    }
    expect(preview).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  },
);

async function deliveryFixture(initial: DeliverySettings = {}) {
  let settings = initial;
  const setupNotifications = vi.fn((input: unknown) => {
    if ((input as { action: string }).action !== "status")
      settings = changeDelivery(settings, input);
    return Promise.resolve(deliveryReview(settings));
  });
  const { page, errors } = await fixture(true, undefined, {
    dashboard: {
      setupNotifications,
      setupAction: vi.fn(),
      setupTerms: () => Promise.resolve(""),
      setupOwners: () => [],
      setupOverview: () => Promise.resolve({ pending: false }),
      setupPoints: () => Promise.resolve({}),
    },
  });
  await page.locator("#home").click();
  await page.locator("#open-delivery").click();
  await page.locator("#delivery").waitFor();
  return { page, errors, setupNotifications, settings: () => settings };
}

it("saves STARTTLS and tests the stored webhook without echoing secrets", async () => {
  const { page, errors, setupNotifications, settings } =
    await deliveryFixture();
  await changeLanguage(page, "de");
  const title = page.locator("#title");
  expect(await title.textContent()).toBe("Benachrichtigungen senden");
  const wordLines = await title.evaluate((heading) => {
    const range = document.createRange();
    const text = heading.firstChild;
    if (!(text instanceof Text)) throw new Error("Missing delivery heading");
    return Array.from(text.data.matchAll(/\S+/g), (word) => {
      range.setStart(text, word.index);
      range.setEnd(text, word.index + word[0].length);
      return range.getClientRects().length;
    });
  });
  expect(wordLines).toEqual([1, 1]);
  await changeLanguage(page, "ja");
  const key = "x".repeat(40);
  await page.locator("#notify-url").fill("https://example.test/private-token");
  await page.locator("#notify-key").fill(key);
  await page.locator("#kinds-webhook input").first().check();
  await page.locator("#actions-webhook button").first().click();
  expect(await page.locator("#impact").textContent()).not.toMatch(
    /private-token|x{40}/,
  );
  await page.locator("#confirm").click();
  const test = page.locator("#actions-webhook button").nth(1);
  await test.waitFor();
  expect(await page.locator("#notify-key").inputValue()).toBe("");
  expect(await page.locator("#notify-url").inputValue()).toBe("");
  await test.click();
  await page.locator("#confirm").click();
  await expect.poll(() => settings().webhook?.test).toBeTruthy();
  expect(setupNotifications.mock.calls.at(-1)?.[0]).not.toHaveProperty(
    "destination",
  );
  await page.locator("#notify-host").fill("mail.example.test");
  await page.locator("#notify-connection").selectOption("starttls");
  await page.locator("#notify-port").fill("587");
  await page.locator("#notify-from").fill("alerts@example.test");
  await page.locator("#notify-to").fill("ops@example.test");
  await page.locator("#kinds-smtp input").first().check();
  await page.locator("#actions-smtp button").first().click();
  const impact = await page.locator("#impact").innerText();
  expect(impact).toContain(setupTexts("ja").deliveryNew);
  expect(impact).toContain("STARTTLS");
  expect(impact).toContain("587");
  expect(impact).not.toMatch(/example.test|送信待ち/);
  await page.locator("#confirm").click();
  await page.locator("#actions-smtp button").nth(1).waitFor();
  expect(settings().smtp?.destination).toMatchObject({
    port: 587,
    connection: "starttls",
  });
  expect(await page.locator("#notify-connection").inputValue()).toBe("");
  expect(errors).toEqual([]);
});

it.each(["set", "test", "disable"])(
  "requires a fresh browser review before %s after a concurrent event edit",
  async (action) => {
    const initial = changeDelivery(
      {},
      {
        action: "set",
        channel: "webhook",
        kinds: ["storage_low"],
        destination: {
          url: "https://hooks.example.test/",
          key: "x".repeat(40),
        },
      },
    );
    const { page, setupNotifications, settings, errors } =
      await deliveryFixture(initial);
    const draft = page.locator("#notify-host");
    await draft.fill("draft.example.test");
    if (action === "set")
      await page.locator('#kinds-webhook input[value="update_failed"]').check();
    await page
      .locator("#actions-webhook button")
      .nth(["set", "test", "disable"].indexOf(action))
      .click();
    const concurrent = await setupNotifications({
      action: "set",
      channel: "webhook",
      kinds: ["backup_failed"],
    });
    expect(concurrent.saved).toEqual(deliveryReview(initial).saved);
    await page.locator("#confirm").click();
    await expect
      .poll(() => page.locator("#status").textContent())
      .toBe(setupTexts("ja").SETTINGS_CHANGED);
    expect(await page.locator("#feedback-webhook").innerText()).toBe(
      setupTexts("ja").SETTINGS_CHANGED,
    );
    expect(setupNotifications.mock.calls.at(-1)?.[0]).toMatchObject({
      action,
      channel: "webhook",
      expectedVersion: deliveryReview(initial).versions.webhook,
    });
    expect(settings().webhook?.kinds).toEqual(["backup_failed"]);
    expect(settings().webhook?.test).toBeUndefined();
    expect(await draft.inputValue()).toBe("draft.example.test");
    expect(errors).toEqual([]);
  },
);

it.each(["webhook", "smtp"] as const)(
  "distinguishes rejected, uncertain and queued %s tests and clears obsolete results",
  async (channel) => {
    const smtp = channel === "smtp";
    const name = smtp ? "SMTP" : "Webhook";
    const other = smtp ? "webhook" : "smtp";
    const initial = changeDelivery(
      {},
      {
        action: "set",
        channel,
        kinds: ["storage_low"],
        destination: smtp
          ? {
              host: "mail.example.test",
              connection: "tls",
              port: 465,
              from: "from@example.test",
              to: "to@example.test",
            }
          : { url: "https://hooks.example.test/", key: "x".repeat(40) },
      },
    );
    const { page, errors, settings, setupNotifications } =
      await deliveryFixture(initial);
    const draft = page.locator(smtp ? "#notify-key" : "#notify-password");
    await draft.fill("private-draft");
    const status = page.locator('#status[role="status"][aria-live="polite"]');
    const feedback = page.locator("#feedback-" + channel);
    const sibling = page.locator("#feedback-" + other);
    const test = page.locator("#actions-" + channel + " button").nth(1);
    const submit = async () => {
      await test.click();
      await page.locator("#confirm").click();
    };
    const result = async (message: string) => {
      await expect.poll(() => status.textContent()).toBe(message);
      expect(await feedback.isVisible()).toBe(true);
      expect(await feedback.innerText()).toBe(message);
      expect(await sibling.isHidden()).toBe(true);
      expect(await sibling.textContent()).toBe("");
      expect(await draft.inputValue()).toBe("private-draft");
      expect(await test.isEnabled()).toBe(true);
    };
    const path = "**/api/notifications";
    await page.route(
      path,
      (route) =>
        route.fulfill({
          status: 400,
          json: { code: "INVALID_REQUEST", detail: "private-detail" },
        }),
      { times: 1 },
    );
    await submit();
    await result(`サーバーが${name}のテスト送信を受け付けませんでした。`);
    expect(settings()[channel]?.test).toBeUndefined();
    await changeLanguage(page, "en");
    await result(`The server rejected the ${name} test request.`);

    const unknown = `Could not confirm whether the ${name} test was queued. Check delivery status before retrying.`;
    setupNotifications.mockRejectedValueOnce(new Error("private-error"));
    await submit();
    await result(unknown);
    expect(settings()[channel]?.test).toBeUndefined();

    // Lose the response after the fixture has recorded the test.
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      path,
      async (route) => {
        await route.fetch();
        await pending;
        await route.abort();
      },
      { times: 1 },
    );
    try {
      await submit();
      await expect.poll(() => settings()[channel]?.test).toBeTruthy();
      expect(await status.textContent()).toBe("");
      expect(await feedback.isHidden()).toBe(true);
      expect(await feedback.textContent()).toBe("");
    } finally {
      release();
    }
    await result(unknown);
    const first = settings()[channel]?.test;
    await submit();
    const queued = `${name} test queued. Delivery is unconfirmed.`;
    await result(queued);
    expect(settings()[channel]?.test).not.toBe(first);
    expect(setupNotifications).toHaveBeenCalledTimes(4);
    await page.route(
      path,
      (route) =>
        route.fulfill({
          json: { ...deliveryReview(initial), saved: undefined },
        }),
      { times: 1 },
    );
    await submit();
    await result(unknown);
    await submit();
    await result(queued);
    await draft.fill("updated");
    expect(await status.textContent()).toBe(queued);
    await page.route(
      path,
      (route) =>
        route.fulfill({
          json: { saved: { [channel]: "private-detail" } },
        }),
      { times: 1 },
    );
    await draft.fill("private-draft");
    await submit();
    await result(unknown);
    const event = page.locator(
      "#kinds-" + channel + " input[value=update_failed]",
    );
    await event.check();
    expect(await test.isDisabled()).toBe(true);
    expect(await feedback.isHidden()).toBe(true);
    expect(await feedback.textContent()).toBe("");
    expect(await status.textContent()).toBe("");
    await event.uncheck();
    await submit();
    await result(queued);
    await page.locator("#home").click();
    await page.locator("#open-delivery").click();
    await page.locator("#delivery").waitFor();
    expect(await feedback.isHidden()).toBe(true);
    expect(await feedback.textContent()).toBe("");
    expect(await status.textContent()).toBe("");
    await draft.fill("private-draft");
    await page.route(
      path,
      (route) =>
        route.fulfill({
          status: 403,
          json: { code: "FORBIDDEN" },
        }),
      { times: 1 },
    );
    await submit();
    await expect
      .poll(() => status.textContent())
      .toBe(setupTexts("en").SESSION_CLOSED);
    expect(await draft.inputValue()).toBe("");
    expect(await page.locator("#delivery").isHidden()).toBe(true);
    expect(await feedback.textContent()).toBe("");
    expect(errors).toEqual([]);
  },
);

it.each(["webhook", "smtp"] as const)(
  "tests only the reviewed saved %s destination and protects drafts",
  async (channel) => {
    const other = channel === "smtp" ? "webhook" : "smtp";
    const destinations = {
      webhook: {
        url: "https://hooks.example.test/path?token=private-token",
        key: "x".repeat(40),
        privateHost: "hooks.example.test",
      },
      smtp: {
        host: "mail.example.test",
        connection: "starttls",
        port: 2525,
        from: "from@example.test",
        to: "to@example.test",
        login: "private-login",
        password: "private-password",
      },
    };
    let initial: DeliverySettings = {};
    for (const name of [channel, other] as const)
      initial = changeDelivery(initial, {
        action: "set",
        channel: name,
        kinds: ["update_failed", "storage_low"],
        destination: destinations[name],
      });
    const { page, errors, setupNotifications, settings } =
      await deliveryFixture(initial);
    const buttons = page.locator("#actions-" + channel + " button");
    const test = buttons.nth(1);
    const hint = page.locator("#save-first-" + channel);
    const event = page.locator(
      "#kinds-" + channel + ' input[value="storage_low"]',
    );
    const decision = page.locator("#decision");
    const confirm = page.locator("#confirm");
    const labels = setupTexts("ja");
    const id = deliveryReview(settings()).saved[channel];
    expect(await test.innerText()).toBe(labels.deliveryTest);
    expect(await page.locator("#state-" + channel).innerText()).toContain(id);
    await event.uncheck();
    expect(await test.isDisabled()).toBe(true);
    expect(await hint.isVisible()).toBe(true);
    expect(await hint.innerText()).toContain(labels.applyTheseSettings);
    await test.dispatchEvent("click");
    expect(await decision.isVisible()).toBe(false);
    await buttons.first().click();
    const filtered = await decision.innerText();
    expect(filtered).toContain(labels.deliveryKeep);
    expect(filtered).toContain(labels.deliveryEvents);
    expect(filtered).toContain(labels.update_failed);
    expect(filtered).not.toContain(labels.storage_low);
    expect(filtered).toContain(labels.deliveryFilter);
    await page.keyboard.press("Escape");
    await event.check();
    expect(await test.isEnabled()).toBe(true);
    expect(await hint.isVisible()).toBe(false);

    await buttons.first().click();
    expect(await decision.innerText()).toContain(labels.deliveryRetain);
    await page.keyboard.press("Escape");

    const secret = page.locator(
      channel === "smtp" ? "#notify-password" : "#notify-key",
    );
    await secret.fill("private-edit");
    expect(await test.isDisabled()).toBe(true);
    await secret.fill("");
    await test.click();
    await secret.evaluate((node) => {
      (node as HTMLInputElement).value = "private-edit";
    });
    await confirm.click();
    await hint.waitFor();
    expect(setupNotifications).toHaveBeenCalledTimes(1);
    await secret.fill("");
    if (channel === "smtp") {
      await page.locator("#notify-connection").selectOption("starttls");
      expect(await test.isDisabled()).toBe(true);
      await page.locator("#notify-connection").selectOption("");
      expect(await test.isEnabled()).toBe(true);
    }
    for (const [key, value] of Object.entries(destinations[channel])) {
      const field = page.locator("#notify-" + key);
      if (key === "connection") await field.selectOption(String(value));
      else await field.fill(String(value));
      expect(await test.isDisabled()).toBe(true);
    }
    const otherTest = page.locator("#actions-" + other + " button").nth(1);
    await otherTest.click();
    await confirm.click();
    await expect.poll(() => settings()[other]?.test).toBeTruthy();
    await buttons.first().click();
    const replacement = await decision.innerText();
    expect(replacement).toContain(labels.deliveryReplace);
    expect(replacement).toContain(labels.deliveryClear);
    expect(replacement).not.toMatch(/example.test|private-|x{40}/);
    if (channel === "smtp") {
      expect(replacement).toContain("STARTTLS");
      expect(replacement).toContain("2525");
      expect(await decision.locator("dd").allTextContents()).not.toContain(
        "587",
      );
    }
    await confirm.click();
    await expect.poll(() => test.isEnabled()).toBe(true);
    expect(await secret.inputValue()).toBe("");
    const saved = deliveryReview(settings()).saved[channel];
    expect(saved).not.toBe(id);
    await test.click();
    const question = await decision.innerText();
    expect(question).toContain(channel === "smtp" ? "SMTP" : "Webhook");
    expect(question).toContain("保存済みの宛先");
    expect(question).toContain(saved);
    expect(question).not.toMatch(/example.test|private-|x{40}/);
    await confirm.click();
    await expect.poll(() => settings()[channel]?.test).toBeTruthy();
    expect(setupNotifications.mock.calls.at(-1)?.[0]).toEqual({
      action: "test",
      channel,
      expectedId: saved,
      expectedVersion: deliveryReview(settings()).versions[channel],
      locale: "ja",
    });
    await buttons.last().click();
    const disable = await decision.innerText();
    expect(disable).toContain(labels.deliveryRemove);
    expect(disable).toContain(labels.storage_low);
    expect(disable).toContain(labels.deliveryClear);
    expect(disable).not.toMatch(/example.test|private-|x{40}/);
    await confirm.click();
    await expect.poll(() => settings()[channel]).toBeUndefined();
    const disabled = [
      channel === "smtp" ? "SMTP" : "Webhook",
      labels.deliveryDisable,
      labels.hostDone,
    ].join(" — ");
    await expect
      .poll(() => page.locator("#feedback-" + channel).textContent())
      .toBe(disabled);
    expect(await page.locator("#status").textContent()).toBe(disabled);
    expect(errors).toEqual([]);
  },
);

it.each(["rotate", "remove"])(
  "previews and confirms ticket key %s",
  async (action) => {
    const setupTickets = vi.fn((input: Record<string, string>) =>
      Promise.resolve(
        input.action === "status"
          ? {
              activeKid: "current",
              verification: [{ kid: "old", removable: true }],
            }
          : {
              activeKid: "current",
              kid: input.kid || "new",
              approval: input.approval ? "" : "approved",
              units: ["signer.service"],
            },
      ),
    );
    const { page, errors } = await fixture(false, undefined, {
      dashboard: {
        setupTickets,
        setupAction: vi.fn(),
        setupTerms: () => Promise.resolve(""),
        setupOwners: () => [],
        setupOverview: () => Promise.resolve({ pending: false }),
        setupPoints: () => Promise.resolve({}),
      },
    });
    await page.locator("#home").click();
    await page.locator("#open-ticketKeys").click();
    if (action === "remove")
      await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#tools input").fill("routine");
    const row = page.locator("#tools .ticket-key");
    expect(await row.locator("span").innerText()).toBe("old");
    expect(await row.locator("button").innerText()).toBe("削除");
    const nameBox = await row.locator("span").boundingBox();
    const buttonBox = await row.locator("button").boundingBox();
    if (!nameBox || !buttonBox) throw new Error("Missing key controls");
    expect(buttonBox.x - nameBox.x - nameBox.width).toBeGreaterThanOrEqual(
      11.5,
    );
    expect(
      Math.abs(
        buttonBox.y + buttonBox.height / 2 - nameBox.y - nameBox.height / 2,
      ),
    ).toBeLessThan(2);
    await checkScreenSpacing(page);
    await page
      .locator("#tools button")
      .nth(action === "rotate" ? 0 : 1)
      .click();
    await page.locator("#decision[open]").waitFor();
    const t = setupText("ja");
    expect(await page.locator("#impact dt").allTextContents()).toEqual([
      t("currentSigningKey"),
      t("affectedKey"),
      t("ticketReason"),
      t("ticketServices"),
    ]);
    await page.locator("#impact dl + p").waitFor();
    expect(await page.locator("#impact dl + p").innerText()).toBe(
      t("ticketHelp"),
    );
    await checkScreenSpacing(page);
    expect(await page.locator("#impact dd").allTextContents()).toEqual([
      "current",
      action === "rotate" ? "new" : "old",
      "routine",
      "signer.service",
    ]);
    expect(setupTickets).toHaveBeenCalledTimes(2);
    await page.locator("#confirm").click();
    await expect.poll(() => setupTickets.mock.calls.length).toBe(4);
    await expect
      .poll(() => page.locator("#status").textContent())
      .toBe(t(action === "rotate" ? "ticketRotated" : "ticketRemoved"));
    expect(setupTickets).toHaveBeenNthCalledWith(3, {
      action,
      reason: "routine",
      kid: action === "rotate" ? "" : "old",
      approval: "approved",
    });
    expect(errors).toEqual([]);
  },
);

function setupWidths(locale: DisplayLocale) {
  return locale === "ja" || locale === "en" ? [320, 390, 1280] : [320];
}

it.each(displayLocales)("fits owner labels in %s", async (locale) => {
  const current = patchServerSetupReview(
    initialServerSetupDefaults(`sha256:${"b".repeat(64)}`),
    {
      deploymentMode: "cloudflare",
      publicOrigin: "https://prepared.example.test",
    },
    "initial",
  );
  const { page, errors } = await fixture(true, {
    scope: "initial-prepared-host",
    current: () => current,
    preview: vi.fn(),
    apply: vi.fn(),
  });
  await page.locator("#review").click();
  await page.locator("#deployment-user").waitFor();
  if (locale !== "ja") await changeLanguage(page, locale);
  const name = page.locator("label:has(#deployment-user) > span");
  expect(await name.innerText()).toBe(
    setupTexts(locale).existingNonRootUserForUpdater,
  );
  for (const width of setupWidths(locale)) {
    await page.setViewportSize({ width, height: 844 });
    await checkTextReflow(page.locator("#initial"));
    if (locale === "ja") {
      const lastWord = await name.evaluate((node) => {
        const text = node.firstChild as Text;
        const range = document.createRange();
        range.setStart(text, text.length - "ユーザー".length);
        range.setEnd(text, text.length);
        return (
          range.getBoundingClientRect().height /
          parseFloat(getComputedStyle(node).lineHeight)
        );
      });
      expect(lastWord).toBeLessThan(1.5);
    }
  }
  expect(errors).toEqual([]);
});

it.each(displayLocales)(
  "keeps delivery choices and recovery dates readable in %s",
  async (locale) => {
    const id = "rp-1782279060000-3f9a1c2b4d5e";
    const setupAction = vi.fn();
    const { page, errors } = await fixture(true, undefined, {
      dashboard: {
        setupAction,
        setupTerms: () => Promise.resolve(""),
        setupOwners: () => [],
        setupOverview: () => Promise.resolve({ pending: true }),
        setupNotifications: () => Promise.resolve(deliveryReview({})),
        setupPoints: () =>
          Promise.resolve({
            pending: { id },
            points: [{ id, createdAt: 1782279060000, bytes: 1000 }],
            bytes: 1000,
          }),
      },
    });
    await page.locator("#home").click();
    await page.locator("#open-delivery").click();
    await page.locator("#kinds-smtp input").first().waitFor();
    if (locale !== "ja") await changeLanguage(page, locale);
    for (const width of setupWidths(locale)) {
      await page.setViewportSize({ width, height: 844 });
      for (const channel of ["webhook", "smtp"]) {
        const choices = page.locator("#kinds-" + channel);
        await checkTextReflow(choices);
        const offsets = await choices.locator("label").evaluateAll((labels) =>
          labels.map((label) => {
            const text = label.querySelector("span");
            const input = label.querySelector("input");
            if (!text || !input) throw new Error("Missing delivery choice");
            const box = input.getBoundingClientRect();
            return Math.abs(
              box.top +
                box.height / 2 -
                text.getBoundingClientRect().top -
                parseFloat(getComputedStyle(text).lineHeight) / 2,
            );
          }),
        );
        expect(offsets.length).toBeGreaterThan(0);
        expect(Math.max(...offsets)).toBeLessThan(2);
      }
    }
    await page.locator("#home").click();
    await page.locator("#open-points").click();
    const created = page.locator("#tools dd").first();
    const date = await created.innerText();
    if (locale === "en") expect(date).toMatch(/\d{2}:\d{2}\s*[AP]M/);
    const zone = await page.locator("main > .tz").innerText();
    expect(zone).toBeTruthy();
    await page.locator("#tools button").click();
    const dialog = page.locator("#decision[open]");
    expect(await dialog.locator("dt").innerText()).toBe(
      setupTexts(locale).pointCreated,
    );
    expect(await dialog.locator("time").innerText()).toBe(date);
    expect(await dialog.locator(".tz").count()).toBe(1);
    expect(await dialog.locator(".tz").innerText()).toBe(zone);
    expect(await dialog.innerText()).toContain(setupTexts(locale).pointWarning);
    expect(await dialog.innerText()).not.toContain(id);
    for (const width of setupWidths(locale)) {
      await page.setViewportSize({ width, height: 844 });
      await checkSingleLine(created);
      await checkSingleLine(dialog.locator("time"));
      expect(await dialog.locator(".tz").isVisible()).toBe(true);
      await checkTextReflow(dialog);
    }
    await dialog.locator("[value=cancel]").click();
    await page.locator("#close").click();
    expect(await dialog.locator("#question").innerText()).toBe(
      setupTexts(locale).webExit,
    );
    expect(await dialog.locator("time, .tz").count()).toBe(0);
    await dialog.locator("[value=cancel]").click();
    await page.locator("#tools button").click();
    expect(await dialog.locator(".tz").allInnerTexts()).toEqual([zone]);
    await checkSingleLine(dialog.locator("time"));
    await dialog.locator("[value=cancel]").click();
    expect(setupAction).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  },
);

it("requires confirmation for a pending recovery point and invalidates an outdated decision", async () => {
  const id = "rp-1782279060000-3f9a1c2b4d5e";
  let pending = true;
  const setupAction = vi.fn(() => Promise.resolve());
  const { page, errors } = await fixture(false, undefined, {
    dashboard: {
      setupAction,
      setupTerms: () => Promise.resolve(""),
      setupOwners: () => [],
      setupOverview: () => Promise.resolve({ pending }),
      setupPoints: () =>
        Promise.resolve({
          pending: { id },
          points: [{ id, createdAt: 1782279060000, bytes: 1000 }],
          bytes: 1000,
        }),
    },
  });
  await page.locator("#home").click();
  await page.locator("#open-points").click();
  await page.locator("#tools button").waitFor();
  await changeLanguage(page, "en");
  expect(await page.locator("#tools").textContent()).toContain(
    setupTexts("en").pointWarning,
  );
  await page.setViewportSize({ width: 320, height: 800 });
  const labels = setupTexts("en");
  expect(await page.locator("#tools dt").allTextContents()).toEqual([
    labels.pointCreated,
    labels.status,
    labels.pointSize,
    labels.pointTotal,
  ]);
  expect(await page.locator("#tools dd").first().innerText()).toMatch(
    /\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}\s*[AP]M/,
  );
  expect(await page.locator("main .tz").innerText()).toMatch(
    /^Times in .*(UTC|GMT|JST)/,
  );
  expect(await page.locator("#tools dd").last().innerText()).toBe("1000 B");
  await page.locator("#tools button").click();
  expect(await page.locator("#tools").textContent()).not.toContain(id);
  expect(await page.locator("#impact").textContent()).not.toContain(id);
  expect(await page.locator("#impact").textContent()).toContain(
    await page.locator("#tools dd").first().textContent(),
  );
  pending = false;
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await page.locator("#confirm:disabled").waitFor();
  await page.locator("#decision [value=cancel]").click();
  expect(setupAction).not.toHaveBeenCalled();
  expect(errors).toEqual([]);
});

it("warns at the absolute deadline even after interaction and erases entered secrets", async () => {
  const web = await startServerSetupWeb(
    {
      current: model,
      scope: "initial-prepared-host",
      preview: vi.fn(),
      apply: vi.fn(),
    },
    { idleMs: 110_000, lifetimeMs: 110_000 },
  );
  const page = await newTestPage(browser, { locale: "ja-JP" });
  fixtures.push({ page, web });
  await page.clock.install();
  await openSetup(page, web);
  await page.locator("#expiry").waitFor();
  expect(await page.locator("#continue").isHidden()).toBe(true);
  await page.locator("#review").click();
  await page.locator("#owner-password").fill("fixture-for-expiry");
  await page.clock.fastForward(111000);
  await page.locator("#settings").waitFor({ state: "hidden" });
  expect(await page.locator("#owner-password").inputValue()).toBe("");
  expect(await page.locator("#status").innerText()).toBe(
    setupTexts("ja").SESSION_CLOSED,
  );
});

for (const [locale, width] of [
  ["ja", 390],
  ["en", 1200],
] as const) {
  it(`shows only current local hostname guidance in ${locale}`, async ({
    annotate,
  }) => {
    let interrupted = false;
    let missing = false;
    const current = importServerSetupReview(publish.after);
    const apply = vi.fn(),
      recover = vi.fn();
    const web = await startServerSetupWeb(
      { current: () => current, preview: vi.fn(), apply, recover },
      {
        dashboard: {
          setupOverview: () =>
            Promise.resolve({
              recovery: interrupted ? "ingress" : false,
            }),
          setupHostname: () =>
            Promise.resolve<HostnameStatus>(
              missing
                ? {
                    status: "unavailable",
                    evidence: "hostnameRecord",
                    unproven: true,
                  }
                : interrupted
                  ? { status: "recover" }
                  : { status: "unproven", record: true },
            ),
          setupOwners: () => [],
          setupPoints: () => Promise.resolve({}),
          setupTerms: () => Promise.resolve(""),
          setupAction: vi.fn(),
        },
      },
    );
    const page = await newTestPage(browser, {
      locale,
      viewport: { width, height: 850 },
    });
    fixtures.push({ web, page });
    await openSetup(page, web);
    const box = page.locator("#hostname-return");
    const text = setupTexts(locale);
    const capture = async (state: string) => {
      if (process.env.CI === "true" || process.env.CI === "1")
        await annotate(`hostname-${state}-${locale}-${width}`, {
          contentType: "image/png",
          body: await box.screenshot(),
        });
    };
    await box.waitFor();
    expect(await box.textContent()).toContain(text.hostnameUnproven);
    expect(await box.textContent()).toContain(text.hostnameSaved);
    expect(await box.locator("code,button").count()).toBe(0);
    await capture("unproven");
    const refresh = () =>
      page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
    missing = true;
    await refresh();
    await box.locator("dt").waitFor();
    expect(await box.textContent()).toContain(text.hostnameRecord);
    expect(await box.textContent()).not.toContain(text.hostnameSaved);
    expect(await box.locator("code").count()).toBe(0);
    await capture("unavailable");
    missing = false;
    interrupted = true;
    await refresh();
    const code = box.locator("code");
    await code.waitFor();
    expect(await code.allTextContents()).toEqual([
      "sudo n624-latex server config hostname recover",
    ]);
    expect(await page.locator("#recover").isVisible()).toBe(false);
    expect(
      await box.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    await capture("interrupted");
    let status = 503;
    await page.route(web.origin + "/api/overview", (route) =>
      route.fulfill({ status, body: "{}" }),
    );
    await refresh();
    await page.locator("#overview.stale").waitFor();
    expect(await code.count()).toBe(0);
    await capture("stale");
    status = 403;
    await refresh();
    await page.locator("#overview").waitFor({ state: "hidden" });
    expect(await box.textContent()).toBe("");
    expect(apply).not.toHaveBeenCalled();
    expect(recover).not.toHaveBeenCalled();
  });
}

it("offers seven font events and the existing availability warning with delivery off", async ({
  annotate,
}) => {
  const { page, settings } = await deliveryFixture();
  await page.setViewportSize({ width: 320, height: 844 });
  await changeLanguage(page, "de");
  const t = setupText("de");
  for (const channel of ["webhook", "smtp"]) {
    const choices = page.locator(
      "#kinds-" + channel + ' input[value^="font_"]',
    );
    await choices.first().waitFor({ state: "attached" });
    expect(
      await choices.evaluateAll((inputs) =>
        inputs.map((input) => input.getAttribute("value")),
      ),
    ).toEqual([
      "font_unavailable",
      "font_update_available",
      "font_license_changed",
      "font_security_issue",
      "font_original_damaged",
      "font_compatibility_changed",
      "font_auto_update_failed",
      "font_auto_repair_failed",
    ]);
    for (const choice of await choices.all()) {
      const key = await choice.inputValue();
      expect(
        await choice.evaluate((input) => input.closest("label")?.textContent),
      ).toBe(t(key));
    }
    await checkTextReflow(page.locator("#kinds-" + channel));
    expect(
      await page.locator("#kinds-" + channel + " input:checked").count(),
    ).toBe(0);
  }
  await page
    .locator('#kinds-webhook input[value="font_security_issue"]')
    .check();
  expect(await page.locator("#kinds-webhook input:checked").count()).toBe(1);
  expect(settings()).toEqual({});
  if (process.env.CI)
    await annotate("Font delivery settings", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
});
