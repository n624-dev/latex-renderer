import { describe, expect, it } from "vitest";
import { displayLocales } from "../packages/shared/src/locale.js";
import { PUBLIC_ORIGIN } from "../packages/shared/src/version.js";
import { publicWebFontFiles } from "../apps/admin-web/src/assets/font-assets.js";
import { createWebApp } from "../apps/admin-web/src/app.js";
import { createPublicStaticAssets } from "../apps/admin-web/src/static-site.js";
import { publicStaticNginx } from "../packages/server-setup-core/src/public-static-nginx.mjs";

const bytes = new TextEncoder().encode("test");
const distribution = {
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

describe("official site policies", () => {
  const titles = {
    privacy: { ja: "プライバシーポリシー", en: "Privacy policy" },
    terms: { ja: "利用規約", en: "Terms of service" },
  };
  const policyPath = /(?:^|\/)(?:privacy|terms)\//;

  it("links the two translations and defaults to Japanese", () => {
    const assets = new Map(
      createPublicStaticAssets(distribution, PUBLIC_ORIGIN).map(
        ({ path, content }) => [path, content],
      ),
    );
    const sitemap = String(assets.get("sitemap.xml"));
    expect(sitemap).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
    expect(sitemap).toContain(`<loc>${PUBLIC_ORIGIN}/ja/docs/</loc>`);
    for (const [slug, title] of Object.entries(titles)) {
      for (const locale of ["", ...displayLocales]) {
        const prefix = locale ? `${locale}/` : "";
        const target = locale === "ja" ? "ja" : "en";
        expect(assets.get(`${prefix}index.html`)).toContain(
          `href="/${target}/${slug}/" lang="${target}"`,
        );
        const path = `${prefix}${slug}/`;
        const html = assets.get(`${path}index.html`);
        if (locale && locale !== "ja" && locale !== "en") {
          expect(html).toBeUndefined();
          continue;
        }
        const lang = locale === "en" ? "en" : "ja";
        const canonical = `${PUBLIC_ORIGIN}/${lang}/${slug}/`;
        expect(html).toContain(`<html lang="${lang}">`);
        expect(html).toContain(
          `<title>${title[lang]} | LaTeX Renderer</title>`,
        );
        expect(html).toContain(
          lang === "ja" ? "2026年12月26日" : "December 26, 2026",
        );
        expect(html).toContain(`<link rel="canonical" href="${canonical}">`);
        expect(html).not.toMatch(
          /Proposed|確認事項|operator to confirm|public-locale-entry/,
        );
        expect(String(html).match(/<script\b/g)).toHaveLength(1);
        expect(html).toContain('src="/assets/site.js?');
        expect(html).toContain("contact@n624.jp");
        if (slug === "privacy") {
          expect(html).toContain(
            'href="https://www.cloudflare.com/privacypolicy/"',
          );
          expect(html).toContain(
            'href="https://latex-mcp.n624.jp/oauth/connection"',
          );
        }
        expect(assets.get("_redirects")).toContain(
          `/${path.slice(0, -1)} /${path} 308\n`,
        );
        const entry = sitemap
          .split("\n")
          .find((line) => line.includes(`<loc>${canonical}</loc>`));
        expect(String(html).match(/<a [^>]*hreflang=/g)).toHaveLength(2);
        for (const choice of ["ja", "en"]) {
          const url = `/${choice}/${slug}/`;
          expect(html).toContain(`<a href="${url}" lang="${choice}"`);
          const alternate = `rel="alternate" hreflang="${choice}" href="${PUBLIC_ORIGIN}${url}"`;
          expect(html).toContain(alternate);
          expect(entry).toContain(alternate);
        }
      }
      expect(sitemap).not.toContain(`<loc>${PUBLIC_ORIGIN}/${slug}/</loc>`);
    }
  });

  it.each([undefined, "https://renderer.example.com"])(
    "omits policies for origin %s",
    (origin) => {
      for (const { path, content } of createPublicStaticAssets(
        distribution,
        origin,
      )) {
        expect(path).not.toMatch(policyPath);
        if (
          path === "_redirects" ||
          path.endsWith(".html") ||
          path === "sitemap.xml"
        )
          expect(content).not.toMatch(policyPath);
      }
    },
  );

  it("keeps policies off the server even when its origin matches", async () => {
    const app = createWebApp(distribution, undefined, undefined, PUBLIC_ORIGIN);
    for (const prefix of ["", "/ja", "/en"]) {
      expect(await (await app.request(`${prefix}/`)).text()).not.toMatch(
        policyPath,
      );
      for (const slug of Object.keys(titles))
        for (const ending of ["", "/"])
          expect((await app.request(`${prefix}/${slug}${ending}`)).status).toBe(
            404,
          );
    }
    expect(await (await app.request("/sitemap.xml")).text()).not.toMatch(
      policyPath,
    );
  });
});

describe("public web static build", () => {
  it("emits all public routes without administrator assets", () => {
    const assets = new Map(
      createPublicStaticAssets(distribution).map((asset) => [
        asset.path,
        asset.content,
      ]),
    );

    const paths = [...assets.keys()].sort();
    const fontPaths = publicWebFontFiles.map(({ path }) => path).sort();
    expect(paths.filter((path) => path.startsWith("assets/fonts/"))).toEqual(
      fontPaths,
    );
    const localPaths = new Set<string>();
    expect(assets.get("_headers")).toContain(
      "/assets/styles.css\n  ! Cache-Control\n  Cache-Control: public, max-age=60, must-revalidate",
    );
    for (const locale of displayLocales) {
      const html = String(assets.get(`${locale}/docs/index.html`));
      const index = /data-index-url="\/([^"]+)"/.exec(html)?.[1] ?? "";
      expect(index).toMatch(/\?v=[a-f0-9]{24}$/);
      expect(index.split("?")[0]).toBe(`${locale}/assets/docs-search.json`);
      const guides = paths.filter((path) => path.startsWith(`${locale}/docs/`));
      expect(guides).toEqual(
        paths
          .filter((path) => path.startsWith("docs/"))
          .map((path) => `${locale}/${path}`),
      );
      for (const path of guides) {
        expect(assets.get(path)).toContain(`<html lang="${locale}">`);
        localPaths.add(path);
      }
      for (const path of [
        "assets/docs-search.json",
        "index.html",
        "downloads/index.html",
      ]) {
        expect(assets.has(`${locale}/${path}`)).toBe(true);
        localPaths.add(`${locale}/${path}`);
      }
    }
    expect(
      paths.filter(
        (path) => !localPaths.has(path) && !fontPaths.includes(path),
      ),
    ).toEqual([
      "404.html",
      "_headers",
      "_redirects",
      "assets/docs-search.json",
      "assets/login.js",
      "assets/site.js",
      "assets/styles.css",
      "docs/ai-connections/index.html",
      "docs/api/index.html",
      "docs/backups/index.html",
      "docs/cli/index.html",
      "docs/client/index.html",
      "docs/contributing/index.html",
      "docs/index.html",
      "docs/integrations/index.html",
      "docs/lan-https-authority/index.html",
      "docs/lan-https/index.html",
      "docs/mcp/index.html",
      "docs/outputs/index.html",
      "docs/projects/index.html",
      "docs/reference/index.html",
      "docs/security/index.html",
      "docs/self-hosting/index.html",
      "docs/server-setup/index.html",
      "docs/troubleshooting/index.html",
      "docs/updates/index.html",
      "docs/web/index.html",
      "docs/windows/index.html",
      "downloads/client/install.mjs",
      "downloads/client/latest.zip",
      "downloads/client/latex-renderer-client-0.2.0.zip",
      "downloads/client/manifest.json",
      "downloads/client/uninstall.mjs",
      "downloads/index.html",
      "downloads/windows/install.ps1",
      "downloads/windows/latest.zip",
      "downloads/windows/latex-renderer-client-0.2.0.zip",
      "downloads/windows/manifest.json",
      "downloads/windows/uninstall.ps1",
      "favicon.svg",
      "index.html",
      "openapi/gateway.openapi.yaml",
      "openapi/renderer.openapi.yaml",
    ]);
    expect(assets.get("index.html")).toContain("Convert LaTeX to PDF");
    expect(assets.get("index.html")).toContain('href="/favicon.svg"');
    expect(assets.get("favicon.svg")).toContain("<svg");
    expect(assets.get("ja/index.html")).toContain("LaTeXをPDFに変換");
    expect(assets.get("assets/login.js")).toContain("/auth/config");
    expect(assets.get("assets/styles.css")).toContain(
      "[hidden] { display: none !important; }",
    );
    expect(assets.has("render/index.html")).toBe(false);
    expect(assets.has("assets/render.js")).toBe(false);
    expect(assets.get("404.html")).toContain("ページが見つかりません");
    expect(assets.get("docs/index.html")).toContain("最短でPDFを作る");
    expect(assets.get("ja/docs/index.html")).toContain('href="/ja/docs/cli/"');
    expect(assets.get("ja/docs/cli/index.html")).toContain('id="レンダリング"');
    expect(assets.get("en/docs/web/index.html")).toContain('<html lang="en">');
    expect(assets.get("en/assets/docs-search.json")).toContain(
      '"url":"/en/docs/web/"',
    );
    expect(assets.get("downloads/index.html")).toContain("0.2.0");
    expect(assets.get("downloads/windows/latest.zip")).toBe(bytes);
    expect(assets.get("downloads/client/latest.zip")).toBe(bytes);
    expect(assets.has("assets/admin.js")).toBe(false);
    expect(assets.has("admin/index.html")).toBe(false);
    expect(assets.has("status/index.html")).toBe(false);
    expect(assets.has("admin/openapi/admin.openapi.yaml")).toBe(false);
  });

  it("sends the same content security policy however the site is served", async () => {
    const headerFile = createPublicStaticAssets(distribution).find(
      (asset) => asset.path === "_headers",
    )?.content;
    const staticPolicy = /^ {2}Content-Security-Policy: (.+)$/m.exec(
      String(headerFile),
    )?.[1];
    if (!staticPolicy) throw new Error("Missing static policy");
    const directives = (policy: string) =>
      Object.fromEntries(
        policy.split("; ").map((directive) => {
          const [name = "", ...sources] = directive.split(" ");
          return [name, [...new Set(sources)].sort()] as const;
        }),
      );
    expect(directives(staticPolicy)).toMatchObject({
      "base-uri": ["'self'"],
      "form-action": ["'self'"],
    });
    expect(publicStaticNginx).toContain(
      `add_header Content-Security-Policy "${staticPolicy}" always;`,
    );

    const app = createWebApp(distribution);
    for (const path of ["/", "/docs/", "/status/", "/app/", "/admin/"]) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(
        directives(response.headers.get("content-security-policy") ?? ""),
      ).toMatchObject(directives(staticPolicy));
    }
    const editor = await app.request(
      `/app/projects/project_${"a".repeat(32)}/edit/`,
    );
    expect(
      directives(editor.headers.get("content-security-policy") ?? ""),
    ).toMatchObject({
      ...directives(staticPolicy),
      "style-src": [expect.stringMatching(/^'nonce-/), "'self'"],
    });
  });

  it("defines explicit cache and security headers", () => {
    const headerFile = createPublicStaticAssets(distribution).find(
      (asset) => asset.path === "_headers",
    )?.content;

    expect(headerFile).toContain("Cache-Control: public, max-age=0");
    expect(headerFile).toContain("no-transform");
    expect(headerFile).toContain("Content-Security-Policy:");
    expect(headerFile).toContain("img-src 'self' data: blob:");
    expect(headerFile).toContain("X-LaTeX-Renderer-Serving: workers-static");
    expect(headerFile).toContain("X-Content-Type-Options: nosniff");
    expect(headerFile).toContain("/favicon.svg\n  Content-Type: image/svg+xml");
    expect(headerFile).toContain("Content-Type: application/zip");
    expect(headerFile).toContain(
      'Content-Disposition: attachment; filename="latex-renderer-client-0.2.0.zip"',
    );
  });

  it("publishes the signed MCPB and metadata when present", () => {
    const mcpbDistribution = {
        ...distribution,
        mcpbName: "latex-renderer-local-0.2.0.mcpb",
        mcpbMetadata: bytes,
        mcpb: bytes,
      },
      assets = new Map(
        createPublicStaticAssets(mcpbDistribution).map((asset) => [
          asset.path,
          asset.content,
        ]),
      );
    expect(assets.get("downloads/mcpb/latest.mcpb")).toBe(bytes);
    expect(assets.get("downloads/mcpb/latex-renderer-local-0.2.0.mcpb")).toBe(
      bytes,
    );
    expect(assets.get("downloads/mcpb/mcpb.json")).toBe(bytes);
    expect(assets.get("ja/downloads/index.html")).toContain(
      "Claude Desktop拡張を取得",
    );
    expect(assets.get("_headers")).toContain("/downloads/mcpb/*.mcpb");
  });

  it("preserves legacy client redirects", () => {
    const redirectFile = createPublicStaticAssets(distribution).find(
      (asset) => asset.path === "_redirects",
    )?.content;

    expect(redirectFile).toContain("/docs/windows /docs/windows/ 308");
    expect(redirectFile).toContain("/docs/security /docs/security/ 308");
    expect(redirectFile).toContain(
      "/docs/self-hosting /docs/self-hosting/ 308",
    );
    expect(redirectFile).toContain(
      "/docs/contributing /docs/contributing/ 308",
    );
    expect(redirectFile).toContain("/downloads /downloads/ 308");
    expect(redirectFile).not.toContain("/render ");
    expect(redirectFile).toContain("/client /downloads/ 308");
    expect(redirectFile).toContain(
      "/client/latest.zip /downloads/client/latest.zip 308",
    );
  });

  it("keeps generated public navigation targets available", () => {
    const assets = new Map(
      createPublicStaticAssets(distribution).map((asset) => [
        asset.path,
        asset.content,
      ]),
    );
    const missing = new Set<string>();

    for (const [path, content] of assets) {
      if (!path.endsWith(".html") || typeof content !== "string") continue;
      for (const match of content.matchAll(/\b(?:href|src)="(\/[^"#?]*)"/g)) {
        const reference = match[1];
        if (
          reference === undefined ||
          reference === "/status/" ||
          reference.startsWith("/app/") ||
          reference.startsWith("/admin/")
        )
          continue;
        const assetPath =
          reference === "/"
            ? "index.html"
            : reference.endsWith("/")
              ? `${reference.slice(1)}index.html`
              : reference.slice(1);
        if (!assets.has(assetPath)) missing.add(`${path}: ${reference}`);
      }
    }

    expect([...missing]).toEqual([]);
  });

  it("is deterministic", () => {
    expect(createPublicStaticAssets(distribution)).toEqual(
      createPublicStaticAssets(distribution),
    );
  });
});
