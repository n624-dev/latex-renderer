import type { Browser, Page } from "playwright";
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
import { startServerSetupWeb } from "../../deploy/scripts/server-setup-web.mjs";
import {
  importServerSetupReview,
  type ServerSetupReview,
  type ServerSetupSessionHost,
} from "../../packages/server-setup-core/src/index.mjs";
import { ingressTlsFixture } from "../fixtures/server-ingress.js";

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
    options,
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
  await page.goto(web.bootstrapUrl);
  await page.waitForFunction(() =>
    document.getElementById("status")?.textContent.includes("変更を入力"),
  );
  return { apply, preview, web, page, errors };
}

describe("real server-settings Web flow", () => {
  it("reviews MiB memory values as distinct admission, RAM and additional swap limits", async () => {
    const f = await fixture();
    await f.page
      .getByRole("spinbutton", {
        name: "開始に必要な空きRAM（MiB）",
        exact: true,
      })
      .fill("500");
    await f.page
      .getByRole("spinbutton", { name: "実行RAMの上限（MiB）", exact: true })
      .fill("2048");
    await f.page
      .getByRole("spinbutton", {
        name: "追加swapの上限（MiB・0は無効）",
        exact: true,
      })
      .fill("1024");
    await f.page
      .getByRole("button", { name: "変更内容を確認", exact: true })
      .click();
    await f.page.locator("#confirmation").waitFor({ state: "visible" });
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
      expect(await f.page.locator("#owner-subject").isVisible()).toBe(true);
      expect(await f.page.locator("#owner-password").isVisible()).toBe(false);
      expect(await f.page.locator("#oidc-secret").isVisible()).toBe(
        !cloudflare,
      );
      expect(await f.page.locator("#tls-key").isVisible()).toBe(!cloudflare);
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
      expect(await f.page.locator("#owner-login").isVisible()).toBe(
        scope === "initial-prepared-host",
      );
      expect(await f.page.locator("#owner-subject").isVisible()).toBe(false);
      expect(await f.page.locator("#oidc-secret").isVisible()).toBe(false);
      expect(await f.page.locator("#tls-key").isVisible()).toBe(true);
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
      name: "待機ジョブ数",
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
    expect(await f.page.locator("#limits input").count()).toBe(
      Object.keys(model().runtime.limits).length,
    );
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.errors).toEqual([]);
  });
  it("edits, reviews and applies the exact candidate, then shuts down the bootstrap", async () => {
    const f = await fixture();
    await f.page
      .getByRole("spinbutton", { name: "待機ジョブ数", exact: true })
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
      document.getElementById("status")?.textContent.startsWith("適用完了"),
    );
    await f.web.closed;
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
    await f.page
      .getByRole("spinbutton", { name: "待機ジョブ数", exact: true })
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
      await f.page.locator("#owner-name").fill("Owner");
      await f.page.locator("#deployment-user").fill("ubuntu");
      await f.page.locator("#owner-login").fill("owner");
      await f.page
        .locator("#owner-password")
        .fill("long-private-fixture-passphrase");
      await f.page
        .locator("#owner-confirm")
        .fill("long-private-fixture-passphrase");
      await f.page.locator("#tls-certificate").fill(tls.certificate.toString());
      await f.page.locator("#tls-key").fill(tls.key.toString());
      await f.page
        .getByRole("button", { name: "変更内容を確認", exact: true })
        .click();
      await f.page.locator("#summary").waitFor({ state: "visible" });
      expect(await f.page.locator("#summary").textContent()).not.toMatch(
        /private-fixture|PRIVATE KEY/,
      );
      expect(
        await f.page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await f.page
        .getByRole("button", { name: "この内容で適用する", exact: true })
        .click();
      await f.page.waitForFunction(() =>
        document.getElementById("status")?.textContent.startsWith("適用完了"),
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
    await f.page
      .getByRole("button", { name: "中断した設定を復旧する", exact: true })
      .click();
    await f.page.waitForFunction(() =>
      document.getElementById("status")?.textContent.startsWith("復旧完了"),
    );
    await f.web.closed;
    expect(recover).toHaveBeenCalledOnce();
    expect(f.errors).toEqual([]);
  });
});

it("reviews a mobile LAN interface and custom local-ACME provider without PEM or secret leakage", async () => {
  let checked: ServerSetupReview | undefined;
  const f = await fixture(
    true,
    {
      scope: "ingress-prepared-host",
      current: model,
      preview: (review) => {
        checked = review;
        return { review };
      },
      apply: () => {},
    },
    {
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
  await f.page.locator("#lan-invitation").fill("A".repeat(43));
  await f.page.locator("#lan-server").fill("https://other.example.test");
  expect(await f.page.locator("#lan-invitation").inputValue()).toBe("");
  expect(f.errors).toEqual([]);
  expect(
    await f.page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

it("switches an existing Access host to Native Password with in-flow Owner preparation", async () => {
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
  const preview = vi.fn((review: ServerSetupReview, preparation?: unknown) => ({
    review,
    preparation,
    wizard: {
      ready: !!preparation,
      current,
      requirements: { methods: ["password"], secretRequired: false },
      units: [
        "latex-renderer-admin-api.service",
        "latex-renderer-remote-mcp.service",
      ],
      ...(preparation
        ? {
            ownerPreparation: {
              ownerId,
              method: "password",
              revokesOwnerSessions: true,
            },
          }
        : {}),
    },
  }));
  const apply = vi.fn();
  const f = await fixture(false, { current: () => current, preview, apply });
  const page = f.page;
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
  expect(await page.locator("#confirmation").isVisible()).toBe(false);
  expect(await page.locator("#prepare-subject").isVisible()).toBe(false);
  await page.locator("#prepare-id").fill(ownerId);
  await page.locator("#prepare-login").fill("owner");
  await page.locator("#prepare-password").fill(password);
  await page.locator("#prepare-confirm").fill(password);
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
  expect(await page.locator("#prepare-password").inputValue()).toBe("");
  expect(preview.mock.calls[1]?.[1]).toMatchObject({
    ownerId,
    method: "password",
    loginName: "owner",
    password,
  });
  expect(
    preview.mock.calls[1]?.[0].deployment.authentication.authentication,
  ).toEqual({
    backend: "native",
    passwordEnabled: true,
    oidcEnabled: false,
  });
  expect(apply).not.toHaveBeenCalled();
  await page.locator("#apply").click();
  await f.web.closed;
  expect(apply).toHaveBeenCalledOnce();
  expect(f.errors).toEqual([]);
});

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
    name: "待機ジョブ数",
    exact: true,
  });
  const item = queue.locator("../..");
  expect(await item.textContent()).toContain("35");
  expect(await item.textContent()).toContain(
    "admin system config reset max_queue_length",
  );
  await queue.fill("42");
  await f.page
    .getByRole("button", { name: "変更内容を確認", exact: true })
    .click();
  await f.page.locator("#confirmation").waitFor();
  const summary = await f.page.locator("#summary").textContent();
  expect(summary).toContain("100 count → 42 count");
  expect(summary).toContain("35 count");
  expect(summary).not.toContain("2048 MiB");
  expect(preview.mock.calls[0]?.[0].runtime.limits).toEqual({
    ...model().runtime.limits,
    maxQueueLength: 42,
  });
  expect(apply).not.toHaveBeenCalled();
  expect(f.errors).toEqual([]);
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
  await field("idle.runtimeMode").selectOption("compact");
  await f.page.locator("#idle-settings details summary").click();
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
  await f.page
    .getByRole("spinbutton", { name: "待機ジョブ数", exact: true })
    .fill("42");
  await f.page
    .getByRole("button", { name: "変更内容を確認", exact: true })
    .click();
  await f.page.locator("#confirmation").waitFor();
  expect(await f.page.locator("#summary").textContent()).toContain(
    "Use the installed HTTPS certificate and private key.",
  );
  await f.page.locator("#apply").click();
  await f.web.closed;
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
