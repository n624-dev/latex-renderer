import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { validateSiteCatalogs } from "../apps/admin-web/src/site-messages.js";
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

  const server = createWebApp(
    distribution,
    undefined,
    undefined,
    PUBLIC_ORIGIN,
  );
  const read = async (path: string) => {
    const response = await server.request(path);
    expect(response.status, path).toBe(200);
    return response.text();
  };

  it("links the two translations and defaults to Japanese", async () => {
    const sitemap = await read("/sitemap.xml");
    expect(sitemap).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
    expect(sitemap).toContain(`<loc>${PUBLIC_ORIGIN}/ja/docs/</loc>`);
    for (const [slug, title] of Object.entries(titles)) {
      for (const locale of displayLocales) {
        const target = locale === "ja" ? "ja" : "en";
        expect(await read(`/${locale}/`)).toContain(
          `href="/${target}/${slug}/" lang="${target}"`,
        );
      }
      expect((await server.request(`/fr/${slug}/`)).status).toBe(404);
      for (const prefix of ["", "/ja", "/en"]) {
        const path = `${prefix}/${slug}/`;
        const html = await read(path);
        const lang = prefix === "/en" ? "en" : "ja";
        const canonical = `${PUBLIC_ORIGIN}/${lang}/${slug}/`;
        expect(html).toContain(`<html lang="${lang}">`);
        expect(html).toContain(
          `<title>${title[lang]} | LaTeX Renderer</title>`,
        );
        expect(html).toContain(lang === "ja" ? "2026/12/26" : "12/26/2026");
        expect(html).toContain(`<link rel="canonical" href="${canonical}">`);
        expect(html).not.toMatch(/Proposed|確認事項|operator to confirm/);
        expect(html).toContain("contact@n624.jp");
        if (slug === "privacy") {
          expect(html).toContain(
            'href="https://www.cloudflare.com/privacypolicy/"',
          );
          expect(html).toContain(
            'href="https://latex-mcp.n624.jp/oauth/connection"',
          );
        }
        const redirect = await server.request(path.slice(0, -1));
        expect(redirect.status).toBe(308);
        expect(redirect.headers.get("Location")).toBe(path);
        const entry = sitemap
          .split("\n")
          .find((line) => line.includes(`<loc>${canonical}</loc>`));
        expect(html.match(/<a [^>]*hreflang=/g)).toHaveLength(2);
        for (const choice of ["ja", "en"]) {
          const url = `/${choice}/${slug}/`;
          expect(html).toContain(
            `<a class="item" href="${url}" lang="${choice}"`,
          );
          const alternate = `rel="alternate" hreflang="${choice}" href="${PUBLIC_ORIGIN}${url}"`;
          expect(html).toContain(alternate);
          expect(entry).toContain(alternate);
        }
      }
      expect(sitemap).not.toContain(`<loc>${PUBLIC_ORIGIN}/${slug}/</loc>`);
    }
  });

  it("links the policies from the static home page of the official site", () => {
    const home = createPublicStaticAssets(distribution, PUBLIC_ORIGIN).find(
      ({ path }) => path === "index.html",
    );
    for (const slug of Object.keys(titles))
      expect(home?.content).toContain(`href="/en/${slug}/"`);
  });

  it.each([undefined, "https://renderer.example.com"])(
    "omits policies for origin %s",
    async (origin) => {
      const app = createWebApp(distribution, undefined, undefined, origin);
      for (const prefix of ["", "/ja", "/en"]) {
        expect(await (await app.request(`${prefix}/`)).text()).not.toMatch(
          policyPath,
        );
        for (const slug of Object.keys(titles))
          expect((await app.request(`${prefix}/${slug}/`)).status).toBe(404);
      }
      expect(await (await app.request("/sitemap.xml")).text()).not.toMatch(
        policyPath,
      );
      for (const { path, content } of createPublicStaticAssets(
        distribution,
        origin,
      ))
        if (path.endsWith(".html")) expect(content).not.toMatch(policyPath);
    },
  );
});

describe("public web static build", () => {
  it("has complete site labels in every language", () => {
    expect(validateSiteCatalogs()).toEqual([]);
  });
  it("returns only public status values to the background refresh", async () => {
    let rendering = true,
      failed = false;
    let tick = 0;
    const app = createWebApp(distribution, () => {
      if (failed) return Promise.reject(new Error("probe unavailable"));
      return Promise.resolve({
        api: true,
        apiIdle: true,
        rendering,
        downloads: true,
        checkedAt: new Date(++tick * 1000).toISOString(),
        internal: "private",
      });
    });
    const read = () =>
      app.request("/status/", { headers: { "X-Background-Refresh": "1" } });
    const first = await read();
    expect(first.headers.get("cache-control")).toContain("private, no-store");
    expect(first.headers.get("vary")).toContain("X-Background-Refresh");
    expect(first.headers.has("etag")).toBe(false);
    expect(await first.json()).toEqual({
      api: true,
      apiIdle: true,
      rendering: true,
      downloads: true,
      checkedAt: new Date(1000).toISOString(),
    });
    expect(await (await read()).json()).toMatchObject({
      rendering: true,
      checkedAt: new Date(2000).toISOString(),
    });
    rendering = false;
    expect(await (await read()).json()).toMatchObject({
      rendering: false,
      checkedAt: new Date(3000).toISOString(),
    });
    const page = await (await app.request("/status/?locale=ja")).text();
    expect(page).toMatch(
      /API<\/td><td [^>]+><span class="state" data-icon="waiting"><span>待機中（アクセス時に起動）<\/span>/,
    );
    expect(page).toContain('data-rendering-status="offline"');
    failed = true;
    expect((await read()).status).toBe(503);
    const fallback = await (await app.request("/status/?locale=en")).text();
    expect(fallback).toContain('data-rendering-status="offline"');
    expect(fallback).not.toContain("probe unavailable");
  });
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
    const versioned = paths.filter((path) =>
      /(?:^|\/)assets\/[a-f0-9]{24}\//.test(path),
    );
    expect(versioned).toHaveLength(5 + displayLocales.length);
    for (const path of versioned) {
      const original = path.endsWith("/favicon.svg")
        ? "favicon.svg"
        : path.replace(/assets\/[a-f0-9]{24}\//, "assets/");
      const content = String(assets.get(original));
      expect(assets.get(path)).toBe(content);
      expect(path).toContain(
        createHash("sha256").update(content).digest("hex").slice(0, 24),
      );
      localPaths.add(path);
    }
    expect(assets.get("_headers")).toContain(
      "/assets/styles.css\n  ! Cache-Control\n  Cache-Control: public, max-age=60, must-revalidate",
    );
    for (const locale of displayLocales) {
      const html = String(assets.get(`${locale}/docs/index.html`));
      const index = /data-index-url="\/([^"]+)"/.exec(html)?.[1] ?? "";
      expect(index).toMatch(/\/assets\/[a-f0-9]{24}\/docs-search\.json$/);
      expect(assets.get(index)).toBe(
        assets.get(locale + "/assets/docs-search.json"),
      );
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
      "assets/icons/Lucide-LICENSE.txt",
      "assets/icons/chevron.svg",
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
    expect(assets.get("index.html")).toMatch(
      /href="\/assets\/[a-f0-9]{24}\/favicon\.svg"/,
    );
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
    expect(assets.get("ja/downloads/index.html")).toContain(
      '<h2 id="install">コマンドライン版をインストール</h2>',
    );
    expect(assets.get("en/downloads/index.html")).toContain(
      '<h2 id="install">Install the command line client</h2>',
    );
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

  it("only overrides the default for exact published immutable names", () => {
    const files = createPublicStaticAssets({
      ...distribution,
      mcpbName: "client.mcpb",
    });
    const headers = String(
      files.find((file) => file.path === "_headers")?.content,
    );
    const blocks = headers.trim().split(/\n\n+/);
    expect(blocks.length).toBeLessThanOrEqual(100);
    expect(headers).not.toContain("/assets/fonts/*");
    const policy = "public, max-age=31536000, immutable";
    const expected = files
      .filter(({ path }) =>
        /^assets\/(?:fonts\/[a-z0-9-]+\.[a-f0-9]{16}\.(?:woff2|css)|[a-f0-9]{24}\/[^/]+)$/.test(
          path,
        ),
      )
      .map(({ path }) => "/" + path)
      .sort();
    expect(
      blocks.filter((block) => block.includes("immutable")).sort(),
    ).toEqual(
      expected.map(
        (path) => path + "\n  ! Cache-Control\n  Cache-Control: " + policy,
      ),
    );
    expect(expected).toContainEqual(expect.stringMatching(/\.woff2$/));
    expect(expected).toContainEqual(expect.stringMatching(/\/fonts\/.*\.css$/));
    for (const { path, source } of publicWebFontFiles) {
      if (path.endsWith(".txt")) continue;
      const hash = createHash("sha256")
        .update(readFileSync(source))
        .digest("hex")
        .slice(0, 16);
      expect(path).toContain("." + hash + ".");
    }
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
      "拡張をダウンロード",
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
