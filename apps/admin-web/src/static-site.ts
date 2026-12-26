import { readFileSync } from "node:fs";
import { PUBLIC_ORIGIN } from "@latex-renderer/shared";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { readBrowserAsset } from "./browser-assets.js";
import { styles } from "./assets/styles.js";
import { publicWebFontFiles } from "./assets/font-assets.js";
import type { ClientDistribution } from "./client-distribution.js";
import { staticContentSecurityPolicy } from "./content-security-policy.js";
import {
  localizedDocumentation,
  publicDocumentationPages,
} from "./docs-pages.js";
import { publicDocsSearchJson } from "./markdown-docs.js";
import { favicon } from "./favicon.js";
import { policies, policyFooter, policyPages } from "./policy-pages.js";
import { sitemapXml } from "./search-metadata.js";
import { downloadsPage, homePage, publicPage404 } from "./templates.js";

export { siteOrigin } from "./search-metadata.js";

export interface StaticAsset {
  path: string;
  content: string | Uint8Array;
}

function headers(archiveName: string, mcpbName?: string): string {
  // Workers match paths only. Replace the HTML default for known files.
  const cache = (paths: string[], policy: string) =>
    paths
      .map((path) => `${path}\n  ! Cache-Control\n  Cache-Control: ${policy}`)
      .join("\n\n");
  return `/*
  Cache-Control: no-store, no-transform
  Content-Security-Policy: ${staticContentSecurityPolicy}
  Permissions-Policy: camera=(), geolocation=(), microphone=()
  Referrer-Policy: no-referrer
  X-LaTeX-Renderer-Serving: workers-static
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY

${cache(["/assets/styles.css", "/assets/site.js", "/assets/login.js", "/assets/docs-search.json", "/:locale/assets/docs-search.json"], "public, max-age=60, must-revalidate")}

${cache(["/client", "/client/*", "/downloads", "/assets/fonts/*", "/downloads/client/*", "/downloads/windows/*", "/downloads/mcpb/*", "/openapi/*"], "public, max-age=0, must-revalidate")}

/favicon.svg
  Content-Type: image/svg+xml
  ! Cache-Control
  Cache-Control: public, max-age=0, must-revalidate

/downloads/windows/manifest.json
  Content-Type: application/json; charset=utf-8

/downloads/windows/*.ps1
  Content-Type: text/plain; charset=utf-8
  Content-Disposition: attachment

/downloads/windows/latest.zip
  Content-Type: application/zip
  Content-Disposition: attachment; filename="${archiveName}"

/downloads/windows/${archiveName}
  Content-Type: application/zip
  Content-Disposition: attachment; filename="${archiveName}"

/downloads/client/manifest.json
  Content-Type: application/json; charset=utf-8

/downloads/client/*.mjs
  Content-Type: text/javascript; charset=utf-8
  Content-Disposition: attachment

/downloads/client/latest.zip
  Content-Type: application/zip
  Content-Disposition: attachment; filename="${archiveName}"

/downloads/client/${archiveName}
  Content-Type: application/zip
  Content-Disposition: attachment; filename="${archiveName}"
${
  mcpbName === undefined
    ? ""
    : `
/downloads/mcpb/*.mcpb
  Content-Type: application/octet-stream
  Content-Disposition: attachment; filename="${mcpbName}"

/downloads/mcpb/mcpb.json
  Content-Type: application/json; charset=utf-8
`
}

/openapi/*.yaml
  Content-Type: application/yaml; charset=utf-8
  Content-Disposition: attachment
`;
}

function redirects(
  archiveName: string,
  extraPages: readonly { url: string }[],
): string {
  const docRedirects = [
    ...publicDocumentationPages,
    ...localizedDocumentation.flatMap(({ pages }) => pages),
    ...extraPages,
  ]
    .map(({ url }) => `${url.slice(0, -1)} ${url} 308`)
    .join("\n");
  return `${docRedirects}
/downloads /downloads/ 308
/client /downloads/ 308
/client/ /downloads/ 308
/client/manifest.json /downloads/client/manifest.json 308
/client/install.mjs /downloads/client/install.mjs 308
/client/uninstall.mjs /downloads/client/uninstall.mjs 308
/client/install.ps1 /downloads/windows/install.ps1 308
/client/latest.zip /downloads/client/latest.zip 308
/client/${archiveName} /downloads/client/${archiveName} 308
`;
}

export function createPublicStaticAssets(
  distribution: ClientDistribution,
  origin?: string,
): readonly StaticAsset[] {
  const official = origin === PUBLIC_ORIGIN;
  const pages = official ? policyPages(origin) : [];
  const home = (locale: DisplayLocale) =>
    homePage(locale, origin, official ? policyFooter(locale) : "");
  const assets = [
    { path: "assets/styles.css", content: styles },
    { path: "assets/site.js", content: readBrowserAsset("site") },
    { path: "assets/docs-search.json", content: publicDocsSearchJson() },
    ...localizedDocumentation.map(({ locale }) => ({
      path: `${locale}/assets/docs-search.json`,
      content: publicDocsSearchJson(locale),
    })),
  ];
  const docAsset = ({
    url,
    render,
  }: {
    url: string;
    render: (origin?: string) => string;
  }) => ({
    path: `${url.slice(1)}index.html`,
    content: render(origin),
  });
  return [
    {
      path: "index.html",
      content: localizedEntry(home("en"), "/"),
    },
    ...pages.map(({ url, content }) => ({
      path: `${url.slice(1)}index.html`,
      content,
    })),
    ...(official
      ? [
          {
            path: "sitemap.xml",
            content: sitemapXml(
              origin,
              policies.map(({ urls }) => urls),
            ),
          },
        ]
      : []),
    ...publicDocumentationPages.map(docAsset),
    ...localizedDocumentation.flatMap(({ locale, pages }) => [
      ...pages.map(docAsset),
      { path: `${locale}/index.html`, content: home(locale) },
      {
        path: `${locale}/downloads/index.html`,
        content: downloadsPage(
          distribution.version,
          distribution.archiveName,
          distribution.mcpbName,
          locale,
          origin,
        ),
      },
    ]),
    ...assets,
    {
      path: "downloads/index.html",
      content: localizedEntry(
        downloadsPage(
          distribution.version,
          distribution.archiveName,
          distribution.mcpbName,
          "en",
          origin,
        ),
        "/downloads/",
      ),
    },
    {
      path: "downloads/client/manifest.json",
      content: distribution.manifest,
    },
    {
      path: "downloads/client/install.mjs",
      content: distribution.commonInstaller,
    },
    {
      path: "downloads/client/uninstall.mjs",
      content: distribution.commonUninstaller,
    },
    {
      path: "downloads/client/latest.zip",
      content: distribution.archive,
    },
    {
      path: `downloads/client/${distribution.archiveName}`,
      content: distribution.archive,
    },
    {
      path: "downloads/windows/manifest.json",
      content: distribution.manifest,
    },
    {
      path: "downloads/windows/install.ps1",
      content: distribution.installer,
    },
    {
      path: "downloads/windows/uninstall.ps1",
      content: distribution.uninstaller,
    },
    {
      path: "downloads/windows/latest.zip",
      content: distribution.archive,
    },
    {
      path: `downloads/windows/${distribution.archiveName}`,
      content: distribution.archive,
    },
    ...(distribution.mcpb === undefined ||
    distribution.mcpbMetadata === undefined ||
    distribution.mcpbName === undefined
      ? []
      : [
          {
            path: "downloads/mcpb/mcpb.json",
            content: distribution.mcpbMetadata,
          },
          { path: "downloads/mcpb/latest.mcpb", content: distribution.mcpb },
          {
            path: `downloads/mcpb/${distribution.mcpbName}`,
            content: distribution.mcpb,
          },
        ]),
    {
      path: "openapi/gateway.openapi.yaml",
      content: distribution.gatewayOpenApi,
    },
    {
      path: "openapi/renderer.openapi.yaml",
      content: distribution.rendererOpenApi,
    },
    { path: "404.html", content: publicPage404() },
    { path: "favicon.svg", content: favicon },
    { path: "assets/login.js", content: readBrowserAsset("login") },
    ...publicWebFontFiles.map(({ path, source }) => ({
      path,
      get content() {
        return readFileSync(source);
      },
    })),
    {
      path: "_headers",
      content: headers(distribution.archiveName, distribution.mcpbName),
    },
    { path: "_redirects", content: redirects(distribution.archiveName, pages) },
  ];
}

function localizedEntry(html: string, pathname: "/" | "/downloads/"): string {
  return html.replace(
    "<head>",
    `<head><meta name="public-locale-entry" content="${pathname}">`,
  );
}
