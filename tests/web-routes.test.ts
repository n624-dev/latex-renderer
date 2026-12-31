import { rendererMcpToolPolicies } from "../packages/contracts/src/index.js";
import { auditLabels } from "../packages/shared/src/audit-messages.js";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";
import { createWebApp } from "../apps/admin-web/src/app.js";
import { appCatalog } from "../apps/admin-web/src/app-messages.js";
import { adminRenderMessageKeys } from "../apps/admin-web/src/assets/admin-render-messages.js";
import { adminPageRoutes } from "../apps/admin-web/src/browser-pages.js";
import {
  uploadCatalog,
  validateUploadCatalogs,
} from "../apps/admin-web/src/upload-catalog.js";
import { displayLocales } from "../packages/shared/src/locale.js";
const bytes = new TextEncoder().encode("test"),
  dist = {
    version: "0.2.0",
    archiveName: "latex-renderer-client-0.2.0.zip",
    manifest: bytes,
    installer: bytes,
    uninstaller: bytes,
    commonInstaller: bytes,
    commonUninstaller: bytes,
    archive: bytes,
    gatewayOpenApi: bytes,
    rendererOpenApi: bytes,
    adminOpenApi: bytes,
  };
describe("unified web", () => {
  it("only marks matching asset bytes immutable during updates", async () => {
    const app = createWebApp(dist);
    for (const path of ["/docs/", "/en/docs/", "/app/", "/admin/"]) {
      const page = await app.request(path);
      expect(page.headers.get("cache-control")).toContain("no-store");
      const html = await page.text();
      const urls = [
        ...html.matchAll(/(?:href|src|data-index-url)="([^"]*assets\/[^"]+)"/g),
      ]
        .map((match) => (match[1] ?? "").replaceAll("&amp;", "&"))
        .filter((url) => !url.includes("/fonts/"));
      expect(urls.length).toBeGreaterThanOrEqual(3);
      for (const url of urls) {
        const response = await app.request(url);
        const content = await response.text();
        const hash = createHash("sha256")
          .update(content)
          .digest("hex")
          .slice(0, 24);
        expect(url).toContain(hash);
        expect(response.headers.get("cache-control")).toBe(
          "public, max-age=31536000, immutable",
        );
        const previous = await app.request(url.replace(hash, "0".repeat(24)));
        expect(previous.headers.get("cache-control")).toBe(
          "public, max-age=0, must-revalidate",
        );
        expect(await previous.text()).toBe(content);
      }
    }
    for (const url of [
      "/assets/site.js",
      "/app/assets/app.js",
      "/admin/assets/styles.css",
    ])
      expect((await app.request(url)).headers.get("cache-control")).toBe(
        "public, max-age=0, must-revalidate",
      );
  });
  it("links to and serves the SVG favicon", async () => {
    const app = createWebApp(dist);
    for (const path of ["/", "/docs/", "/app/", "/admin/"]) {
      const page = await app.request(path);
      expect(await page.text()).toContain('href="/favicon.svg"');
    }
    const icon = await app.request("/favicon.svg");
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/svg+xml");
    expect(await icon.text()).toContain("<svg");
  });

  it("serves public, documentation, and admin pages", async () => {
    const app = createWebApp(dist);
    for (const path of [
      "/",
      "/docs/",
      "/docs/web/",
      "/docs/windows/",
      "/docs/cli/",
      "/ja/docs/",
      "/ja/docs/cli/",
      "/en/docs/",
      "/en/docs/web/",
      "/en/assets/docs-search.json",
      "/docs/integrations/",
      "/docs/mcp/",
      "/docs/ai-connections/",
      "/docs/projects/",
      "/docs/troubleshooting/",
      "/docs/security/",
      "/docs/api/",
      "/docs/contributing/",
      "/admin/",
      "/admin/jobs/",
      "/admin/settings/",
      "/admin/notifications/",
      "/admin/backups/",
      "/assets/icons/Lucide-LICENSE.txt",
      "/assets/icons/chevron.svg",
      "/admin/sources/",
      "/admin/render/",
      "/admin/docs/",
      "/downloads/",
      "/app/",
      "/app/history/",
      "/app/projects/",
      "/app/storage/",
      "/app/environment/",
    ])
      expect((await app.request(path)).status).toBe(200);
  });
  it("exposes deployment check markers independently of the display language", async () => {
    const createApp = (rendering: boolean) =>
      createWebApp(dist, () =>
        Promise.resolve({
          api: true,
          rendering,
          downloads: true,
          checkedAt: "2026-11-25T00:00:00Z",
        }),
      );
    const ready = createApp(true),
      unavailable = createApp(false);
    for (const locale of ["en", "ja"]) {
      const init = { headers: { "Accept-Language": locale } };
      const home = await (await ready.request("/", init)).text();
      expect(home).toContain(`lang="${locale}"`);
      expect(home).toContain('data-public-page="home"');
      expect(await (await ready.request("/downloads/", init)).text()).toContain(
        'href="/downloads/client/latest.zip"',
      );
      const online = await (await ready.request("/status/", init)).text();
      const offline = await (
        await unavailable.request("/status/", init)
      ).text();
      expect(online).toContain('data-rendering-status="online"');
      expect(offline).toContain('data-rendering-status="offline"');
      expect(offline).not.toContain('data-rendering-status="online"');
    }
  });
  it("serves user rendering separately from administrator operations", async () => {
    const app = createWebApp(dist),
      legacy = await app.request("/render/", { redirect: "manual" });
    expect(legacy.status).toBe(308);
    expect(legacy.headers.get("location")).toBe("/app/");
    const renderPage = await (
      await app.request("/app/", {
        headers: { "Accept-Language": "ja" },
      })
    ).text();
    expect(renderPage).toContain("LaTeXをPDFに変換");
    expect(renderPage).toContain(
      "TeXファイル、フォルダー、ZIPをここにドロップ",
    );
    expect(renderPage).toContain('id="app-project-select"');
    expect(renderPage).not.toContain("apiKeyId");
    expect(renderPage).not.toContain("sourceRef");
    expect(renderPage).not.toContain("Access保護領域");
    expect(renderPage).not.toContain("短命ticket");
    expect(renderPage).not.toContain("SHA-256");
    const adminRedirect = await app.request("/admin/render?locale=en", {
      redirect: "manual",
    });
    expect(adminRedirect.status).toBe(308);
    expect(adminRedirect.headers.get("location")).toBe(
      "/admin/render/?locale=en",
    );
    const adminRender = await (
      await app.request("/admin/render/?locale=en")
    ).text();
    expect(adminRender).toContain("<h1>Batch conversion</h1>");
    expect(adminRender).toContain("1. Select files");
    expect(adminRender).toContain(
      'src="/admin/assets/render.js?locale=en&amp;v=',
    );
    const script = await (
      await app.request("/admin/assets/render.js?locale=en")
    ).text();
    expect(script).toContain("Select a render key");
    expect((await app.request("/app/assets/app.js")).status).toBe(200);
    expect((await app.request("/admin/assets/render.js")).status).toBe(200);
    expect((await app.request("/assets/render.js")).status).toBe(404);
  });
  it("uses explicit locale, device preference, browser locale and English fallback in order", async () => {
    const app = createWebApp(dist);
    const headers = {
      Cookie: "latex_renderer_locale=fr",
      "Accept-Language": "ja,en;q=0.5",
    };
    const explicit = await app.request(
      "/login/?locale=de&return_to=%2Fapp%2F",
      { headers },
    );
    expect(explicit.headers.get("set-cookie")).toContain(
      "latex_renderer_locale=de",
    );
    const login = await explicit.text();
    expect(login).toContain('<html lang="de">');
    expect(login).toContain('href="?locale=fr&amp;return_to=%2Fapp%2F"');
    expect(await (await app.request("/app/", { headers })).text()).toContain(
      '<html lang="fr">',
    );
    expect(
      await (
        await app.request("/", {
          headers: { "Accept-Language": "zh-Hant, ko;q=0.8" },
        })
      ).text(),
    ).toContain('<html lang="ko">');
    expect(
      await (
        await app.request("/", {
          headers: { "Accept-Language": "ar,zh-Hant;q=0.9" },
        })
      ).text(),
    ).toContain('<html lang="en">');
  });
  it("serves localized guides and search without changing legacy routes or anchors", async () => {
    const app = createWebApp(dist);
    const french = await (await app.request("/fr/docs/web/")).text();
    expect(french).toContain('<html lang="fr">');
    expect(french).toContain('href="/en/docs/web/"');
    expect(french).toMatch(
      /data-index-url="\/fr\/assets\/docs-search\.json\?v=[a-f0-9]{24}"/,
    );
    const japanese = await (
      await app.request("/docs/web/", {
        headers: { "Accept-Language": "fr" },
      })
    ).text();
    expect(japanese).toContain('<html lang="ja">');
    expect(
      (await app.request("/fr/docs/web", { redirect: "manual" })).headers.get(
        "location",
      ),
    ).toBe("/fr/docs/web/");
    expect(await (await app.request("/en/docs/web/")).text()).toContain(
      'id="edit-a-project"',
    );
    expect(
      await (await app.request("/fr/assets/docs-search.json")).text(),
    ).toContain('"url":"/fr/docs/web/"');
  });
  it("serves the login controller without pre-rendering inactive methods", async () => {
    const app = createWebApp(dist),
      page = await (await app.request("/login/")).text(),
      script = await app.request("/assets/login.js"),
      css = await (await app.request("/assets/styles.css")).text();
    expect(page).toContain('src="/assets/login.js"');
    expect(page).toContain('id="login-methods"');
    expect(page).not.toContain('id="password-login"');
    expect(page).not.toContain('id="external-login"');
    expect(script.status).toBe(200);
    expect(await script.text()).toContain("/auth/config");
    expect(css).toContain("[hidden] { display: none !important; }");
  });
  it("redirects legacy client URLs", async () => {
    const response = await createWebApp(dist).request("/client/install.ps1", {
      redirect: "manual",
    });
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(
      "/downloads/windows/install.ps1",
    );
  });
  it.each(["settings", "backups", "notifications"])(
    "serves the %s view with the shared navigation",
    async (view) => {
      const app = createWebApp(dist);
      const path = "/admin/" + view;
      const redirect = await app.request(path + "?locale=fr");
      expect(redirect.status).toBe(308);
      expect(redirect.headers.get("location")).toBe(path + "/?locale=fr");
      const html = await (await app.request(path + "/?locale=fr")).text();
      expect(html).toContain('data-page="' + view + '"');
      expect(html).toContain('class="side-nav"');
      expect(html).toContain('class="phone"');
      expect(html.match(/id="updated"/g)).toHaveLength(1);
      expect(html.match(/data-owner-only hidden/g)).toHaveLength(2);
    },
  );
  it("keeps the query when a storage address gets its trailing slash", async () => {
    const response = await createWebApp(dist).request(
      "/app/storage?inputs=true",
    );
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("/app/storage/?inputs=true");
  });
  it("uses the configured server for admin examples and keeps guide assets versioned", async () => {
    const origin = "https://render.example:8443";
    const app = createWebApp(dist, undefined, undefined, origin);
    const response = await app.request(
      "http://localhost:3101/admin/docs/?locale=en",
    );
    const html = await response.text();
    expect(response.headers.get("cache-control")).toContain(
      "private, no-store",
    );
    expect(response.headers.get("content-security-policy")).toContain(
      "script-src 'self'",
    );
    expect(html).toContain("LATEX_RENDER_BASE_URL=&#39;" + origin + "&#39;");
    expect(html).toContain(
      "LATEX_RENDER_TRUSTED_ADMIN_ORIGINS=&#39;" + origin + "&#39;",
    );
    expect(html).toContain(origin + "/admin/api/v1/system/status");
    expect(html).not.toMatch(/localhost:3101|<script[^>]*>(?!<\/script>)/);
    const urls = Array.from(
      html.matchAll(/(?:href|src)="(\/admin\/assets\/[^"]+\?v=[0-9a-f]{24})"/g),
      (m) => m[1] ?? "",
    );
    expect(urls).toHaveLength(2);
    for (const url of urls) {
      const asset = await app.request(url);
      expect(asset.headers.get("cache-control")).toContain("immutable");
      expect((await asset.arrayBuffer()).byteLength).toBeLessThanOrEqual(
        25 * 1024 * 1024,
      );
    }
  });
  it("keeps sign-in and API guides outside the session gate", async () => {
    const app = createWebApp(dist);
    for (const path of [
      "/login/",
      "/en/docs/",
      "/en/docs/api/",
      "/admin/docs/",
    ]) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain('id="session-content"');
    }
  });
  it("keeps administrator assets on the Access-protected namespace", async () => {
    const app = createWebApp(dist);
    const page = await app.request("/admin/");
    const html = await page.text();
    expect(html).toContain(
      'src="/admin/assets/admin.js?locale=en&amp;page=dashboard&amp;v=',
    );
    expect(html).toContain('data-cfasync="false"');
    expect((await app.request("/admin/assets/admin.js")).status).toBe(200);
    expect((await app.request("/admin/assets/site.js")).status).toBe(200);
    expect((await app.request("/admin/assets/styles.css")).status).toBe(200);
    expect((await app.request("/assets/admin.js")).status).toBe(404);
  });
  it.each(displayLocales)(
    "serves only the %s message subset for each view",
    async (locale) => {
      const app = createWebApp(dist);
      const pages = [
        ...Object.entries(adminPageRoutes),
        ["/admin/render/", "admin-render"],
        ["/app/", "render"],
        ["/app/history/", "history"],
        [`/app/sources/source_${"a".repeat(32)}/`, "source"],
        [`/app/jobs/job_${"a".repeat(32)}/`, "history"],
        ["/app/projects/", "projects"],
        [`/app/projects/project_${"a".repeat(32)}/`, "projects"],
        ["/app/storage/", "storage"],
        ["/app/fonts/", "fonts"],
        [`/app/projects/project_${"a".repeat(32)}/storage/`, "storage"],
        [`/app/projects/project_${"a".repeat(32)}/edit/`, "editor"],
        ["/app/environment/", "environment"],
      ] as const;
      for (const [path, view] of pages) {
        const page = await app.request(`${path}?locale=${locale}`);
        const html = await page.text();
        const source = html.match(
          /<script[^>]* type="module" src="([^"]+)"/,
        )?.[1];
        if (!source) throw new Error(`Missing controller for ${path}`);
        expect(html).toMatch(
          /<div id="session-content" hidden inert><a class="skip-link"[\s\S]*<main id="main-content"[\s\S]*<\/main>(?:<\/div>){1,2}<script/,
        );
        expect(html).toContain(`<html lang="${locale}">`);
        expect(html).not.toMatch(/<script\b[^>]*>(?!<\/script>)/);
        expect(page.headers.get("content-security-policy")).toMatch(
          /script-src 'self'(?:;|$)/,
        );
        const url = new URL(
          source.replaceAll("&amp;", "&"),
          "https://renderer.example",
        );
        expect(url.searchParams.get("page")).toBe(
          view === "admin-render" ? null : view,
        );
        const response = await app.request(url);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toContain("immutable");
        const script = await response.text();
        expect(url.searchParams.get("v")).toBe(
          createHash("sha256").update(script).digest("hex").slice(0, 24),
        );
        const json =
          /\.install(?:Admin(?:Render)?|App)\(([^\n]*)\);\n\}\)\(\);\n$/.exec(
            script,
          )?.[1];
        if (!json) throw new Error(`Missing controller data for ${path}`);
        const config = JSON.parse(json) as Record<string, unknown>;
        const isApp = path.startsWith("/app/");
        const hasUpload = view === "admin-render" || view === "render";
        const labels =
          isApp || hasUpload
            ? (config.messages as Record<string, unknown>)
            : config;
        if (hasUpload) expect(config.upload).toEqual(uploadCatalog(locale));
        else expect(config).not.toHaveProperty("upload");
        if (view === "audit") {
          expect(labels.audit).toEqual(
            auditLabels(locale, Object.keys(rendererMcpToolPolicies)),
          );
          delete labels.audit;
        } else expect(labels).not.toHaveProperty("audit");
        const catalog: Readonly<Record<string, string>> = isApp
          ? appCatalog(locale)
          : adminCatalog(locale);
        const keys = Object.keys(labels);
        expect(keys.length).toBeGreaterThan(0);
        expect(keys.length).toBeLessThan(Object.keys(catalog).length);
        expect(labels).toEqual(
          Object.fromEntries(keys.map((key) => [key, catalog[key]])),
        );
        // A missing key in the generated subset is invisible to catalogue parity checks.
        if (view === "source" || view === "projects" || view === "render")
          expect(keys).toEqual(
            expect.arrayContaining([
              "checkFonts",
              "fontSample",
              "fontCoverage",
              "fontChecked",
              "fontMissingGlyphs",
              "fontChoose",
              "fontTexAdvice",
              "fontNoDiagnosis",
            ]),
          );
        if (view === "history" || view === "projects" || view === "render")
          expect(keys).toEqual(
            expect.arrayContaining([
              "pinnedFonts",
              "fontVersionsUnknown",
              "rerunFontPins",
              "fontVersion",
              "notRecorded",
            ]),
          );
        if (view === "system")
          expect(keys).toEqual(
            expect.arrayContaining([
              "fontUpdatesOff",
              "fontPinned",
              "fontLease",
              "fontRetired",
              "fontLastDeferral",
              "fontStored",
              "fontConflict",
              "httpsSetupPending",
              "httpsReloadPending",
              "httpsConflict",
              "httpsRecover",
            ]),
          );
        if (view === "notifications")
          expect(keys).toEqual(
            expect.arrayContaining(
              Object.keys(catalog).filter((key) => key.startsWith("font_")),
            ),
          );
        if (view === "tex")
          expect(keys).toEqual(
            expect.arrayContaining([
              "texSecurityAwaitingEvidence",
              "texSecurityNoApplicableAdvisory",
              "texAdvisoryFailed",
              "texFixFailed",
              "texRecoveryPause",
            ]),
          );
        if (view === "admin-render")
          expect(keys).toEqual(adminRenderMessageKeys);
        if (isApp && locale !== "en")
          expect(script).not.toContain(
            appCatalog("en").theServerReturnedHttpStatus,
          );
      }
    },
  );
  it("ships complete ZIP catalogs with matching parameters and no English fallbacks", () => {
    expect(validateUploadCatalogs()).toEqual([]);
    const english = uploadCatalog("en");
    for (const locale of displayLocales) {
      if (locale === "en") continue;
      for (const [key, value] of Object.entries(uploadCatalog(locale))) {
        expect(value, `${locale}/${key}`).not.toBe(
          english[key as keyof typeof english],
        );
      }
    }
  });
  it("uses English for an unsupported locale in the view script", async () => {
    const app = createWebApp(dist);
    for (const path of [
      "/admin/assets/admin.js?page=dashboard",
      "/admin/assets/render.js",
      "/app/assets/app.js?page=render",
    ]) {
      const url = new URL(path, "https://renderer.example");
      url.searchParams.set("locale", "ar");
      const response = await app.request(url);
      url.searchParams.set("locale", "en");
      expect(await response.text()).toBe(await (await app.request(url)).text());
    }
  });
  it("prevents Cloudflare HTML rewrites and permits admin blob previews", async () => {
    const response = await createWebApp(dist).request("/admin/");
    expect(response.headers.get("cache-control")).toContain("no-transform");
    expect(response.headers.get("content-security-policy")).toContain(
      "img-src 'self' data: blob:",
    );
  });
});
