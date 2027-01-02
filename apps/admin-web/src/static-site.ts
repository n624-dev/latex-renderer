import { readFileSync } from "node:fs";
import { readBrowserAsset } from "./browser-assets.js";
import { publicIcons } from "./assets/icons.js";
import { styles } from "./assets/styles.js";
import { publicAssetUrl } from "./asset-url.js";
import {
  isVersionedWebFont,
  publicWebFontFiles,
} from "./assets/font-assets.js";
import type { ClientDistribution } from "./client-distribution.js";
import { staticContentSecurityPolicy } from "./content-security-policy.js";
import {
  localizedDocumentation,
  publicDocumentationPages,
} from "./docs-pages.js";
import { publicDocsSearchJson } from "./markdown-docs.js";
import { favicon, faviconUrl } from "./favicon.js";
import { downloadsPage, homePage, publicPage404 } from "./templates.js";

export { siteOrigin } from "./search-metadata.js";

export interface StaticAsset {
  path: string;
  content: string | Uint8Array;
}

function headers(
  immutable: string[],
  archiveName: string,
  mcpbName?: string,
): string {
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

${cache(["/client", "/client/*", "/downloads", "/assets/icons/*", "/downloads/client/*", "/downloads/windows/*", "/downloads/mcpb/*", "/openapi/*"], "public, max-age=0, must-revalidate")}

${cache(immutable, "public, max-age=31536000, immutable")}

/favicon.svg
  Content-Type: image/svg+xml
  ! Cache-Control
  Cache-Control: public, max-age=300, must-revalidate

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

function redirects(archiveName: string): string {
  const docRedirects = [
    ...publicDocumentationPages,
    ...localizedDocumentation.flatMap(({ pages }) => pages),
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
  const assets = [
    { path: "assets/login.js", content: readBrowserAsset("login") },
    { path: "assets/styles.css", content: styles },
    { path: "assets/site.js", content: readBrowserAsset("site") },
    { path: "assets/docs-search.json", content: publicDocsSearchJson() },
    ...localizedDocumentation.map(({ locale }) => ({
      path: `${locale}/assets/docs-search.json`,
      content: publicDocsSearchJson(locale),
    })),
  ];
  const versioned = assets.map(({ path, content }) => ({
    path: publicAssetUrl("/" + path, content).slice(1),
    content,
  }));
  versioned.push({ path: faviconUrl.slice(1), content: favicon });
  // Locale-prefixed routes are served by the origin. Keep Worker rules
  // exact so a missing name can never inherit a year-long lifetime.
  const immutable = [
    ...versioned
      .filter(({ path }) => path.startsWith("assets/"))
      .map(({ path }) => "/" + path),
    ...publicWebFontFiles
      .map(({ path }) => "/" + path)
      .filter(isVersionedWebFont),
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
      content: localizedEntry(homePage("en", origin), "/"),
    },
    ...publicDocumentationPages.map(docAsset),
    ...localizedDocumentation.flatMap(({ locale, pages }) => [
      ...pages.map(docAsset),
      { path: `${locale}/index.html`, content: homePage(locale, origin) },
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
    ...versioned,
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
    ...publicIcons,
    ...publicWebFontFiles.map(({ path, source }) => ({
      path,
      get content() {
        return readFileSync(source);
      },
    })),
    {
      path: "_headers",
      content: headers(
        immutable,
        distribution.archiveName,
        distribution.mcpbName,
      ),
    },
    { path: "_redirects", content: redirects(distribution.archiveName) },
  ];
}

function localizedEntry(html: string, pathname: "/" | "/downloads/"): string {
  return html.replace(
    "<head>",
    `<head><meta name="public-locale-entry" content="${pathname}">`,
  );
}
