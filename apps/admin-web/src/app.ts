import { brandContext } from "./branding.js";
import type { Brand } from "@latex-renderer/shared";
import { escapeHtml } from "./templates-shared.js";
import { appCatalog } from "./app-messages.js";
import { assetHash, publicAssetUrl } from "./asset-url.js";
import { randomBytes } from "node:crypto";
import {
  displayLocales,
  matchDisplayLocale,
  preferredDisplayLanguages,
  resolveDisplayLocale,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { localizedAdminScript } from "./assets/admin-script.js";
import { localizedAppScript } from "./assets/localized-app-script.js";
import { readBrowserAsset } from "./browser-assets.js";
import {
  adminBrowserPages,
  adminPageRoutes,
  appBrowserPages,
} from "./browser-pages.js";
import { publicIcons } from "./assets/icons.js";
import { styles } from "./assets/styles.js";
import { isVersionedWebFont, webFontAsset } from "./assets/font-assets.js";
import { sharedContentSecurityPolicy } from "./content-security-policy.js";
import { createEditorAssets } from "./editor-assets.js";
import { favicon, faviconETag, faviconUrl } from "./favicon.js";
import { policyPages, policyTranslations } from "./policy-pages.js";
import { robotsTxt, sitemapXml } from "./search-metadata.js";
import type { StatusProbe } from "./status-probe.js";
import {
  binaryResponse,
  type ClientDistribution,
} from "./client-distribution.js";
import {
  localizedDocumentation,
  publicDocumentationPages,
} from "./docs-pages.js";
import { publicDocsSearchJson } from "./markdown-docs.js";
import {
  adminPage,
  adminDocsPage,
  appEnvironmentPage,
  appHistoryPage,
  appJobPage,
  appProjectPage,
  appProjectEditorPage,
  appProjectsPage,
  appFontsPage,
  appStoragePage,
  appRenderPage,
  appSourcePage,
  downloadsPage,
  homePage,
  loginPage,
  publicPage404,
  recoveryPage,
  statusPage,
} from "./templates.js";

const displayLocaleCookie = "latex_renderer_locale";
const recoveryPath = "/login/recovery/";

function pageLocale(c: Context, routeLocale?: DisplayLocale): DisplayLocale {
  const choice = c.req.query("locale");
  const selected =
    routeLocale ??
    (choice === undefined ? undefined : matchDisplayLocale(choice));
  if (selected !== undefined)
    setCookie(c, displayLocaleCookie, selected, {
      path: "/",
      sameSite: "Lax",
      maxAge: 365 * 24 * 60 * 60,
      secure: new URL(c.req.url).protocol === "https:",
    });
  return resolveDisplayLocale({
    selected,
    saved: getCookie(c, displayLocaleCookie),
    preferred: preferredDisplayLanguages(c.req.header("Accept-Language")),
  });
}

export function createWebApp(
  distribution: ClientDistribution,
  statusProbe: StatusProbe = () =>
    Promise.resolve({
      api: false,
      rendering: false,
      downloads: distribution.archive.byteLength > 0,
      checkedAt: new Date().toISOString(),
    }),
  editorAssets = createEditorAssets(),
  origin?: string,
  appAvailable?: () => Promise<boolean>,
  readBrand?: () => Promise<Brand>,
): Hono {
  const app = new Hono();
  const editorVersion = editorAssets.version;
  const editorPrefix = editorVersion && `/app/assets/editor/${editorVersion}/`;
  const editorNonces = new WeakMap<Request, string>();
  app.use("/app/projects/:id/edit/", async (c, next) => {
    editorNonces.set(c.req.raw, randomBytes(18).toString("base64"));
    await next();
  });

  const staticRequests = new WeakMap<Request, boolean>();
  function asset(c: Context, content: string) {
    const version = c.req.query("v");
    const matches = version !== undefined && version === assetHash(content);
    // A controller from another release can disagree with the HTML gate.
    if (
      version !== undefined &&
      !matches &&
      /^\/(app|admin)\/assets\/[^/]+\.js$/.test(c.req.path)
    )
      return c.body(null, 404);
    staticRequests.set(c.req.raw, matches);
    return c.body(content);
  }

  app.use("*", async (c, next) => {
    await next();
    const legacyIcon =
      c.req.path === "/favicon.svg" &&
      (c.res.status === 200 || c.res.status === 304);
    const isAsset =
      c.res.status === 200 &&
      (staticRequests.has(c.req.raw) ||
        c.req.path.startsWith("/assets/fonts/") ||
        c.req.path.startsWith("/app/assets/"));
    const immutable =
      c.res.status === 200 &&
      (staticRequests.get(c.req.raw) ||
        (editorPrefix && c.req.path.startsWith(editorPrefix)) ||
        isVersionedWebFont(c.req.path));
    c.header(
      "Cache-Control",
      immutable
        ? "public, max-age=31536000, immutable"
        : legacyIcon
          ? "public, max-age=300, must-revalidate"
          : isAsset
            ? "public, max-age=0, must-revalidate"
            : "private, no-store, no-cache, max-age=0, must-revalidate, no-transform",
    );
    c.header("Cloudflare-CDN-Cache-Control", "no-store");
    c.header("CDN-Cache-Control", "no-store");
    if (!immutable && !legacyIcon) {
      c.header("Pragma", "no-cache");
      c.header("Expires", "0");
    }
  });

  // A native POST under no-referrer can send Origin: null. Keep the
  // exact-origin check and restrict this exception to the pairing page.
  const recoveryHeaders = secureHeaders({
    referrerPolicy: "strict-origin",
    contentSecurityPolicy: {
      ...sharedContentSecurityPolicy,
      baseUri: ["'none'"],
      scriptSrc: ["'none'"],
      connectSrc: ["'none'"],
      workerSrc: ["'none'"],
    },
  });
  const webHeaders = secureHeaders({
    contentSecurityPolicy: {
      ...sharedContentSecurityPolicy,
      styleSrc: [
        "'self'",
        (c) => {
          const nonce = editorNonces.get(c.req.raw);
          return nonce === undefined ? "'self'" : `'nonce-${nonce}'`;
        },
      ],
      workerSrc: ["'self'"],
    },
  });
  const applyHeaders: MiddlewareHandler = (c, next) =>
    c.req.path === recoveryPath && ["GET", "HEAD"].includes(c.req.method)
      ? recoveryHeaders(c, next)
      : webHeaders(c, next);
  app.use("*", applyHeaders);

  if (readBrand)
    app.use("*", async (c: Context, next) => {
      const path = c.req.path;
      if (
        !path.endsWith("/") ||
        path.includes("/assets/") ||
        !(
          path === "/" ||
          /^\/(?:admin|app|login|status|downloads)\//.test(path) ||
          displayLocales.some(
            (lang) =>
              path === "/" + lang + "/" || path === "/" + lang + "/downloads/",
          )
        )
      )
        return next();
      return brandContext.run(await readBrand(), next);
    });
  if (appAvailable)
    app.use("*", async (c: Context, next) => {
      // Scripts and styles hold no user data. An open page may still need them.
      if (
        !/^\/(?:app(?!\/assets\/)|render|admin\/render)(?:\/|$)/.test(
          c.req.path,
        )
      )
        return next();
      if (await appAvailable()) return next();
      c.header("X-Renderer-Error", "LOCKDOWN");
      c.header("X-Robots-Tag", "noindex");
      const locale = pageLocale(c);
      const messages = appCatalog(locale);
      return c.html(
        `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="10"><title>503 LOCKDOWN</title><link rel="stylesheet" href="${publicAssetUrl("/assets/styles.css", styles)}"><main class="page narrow stack"><p>${escapeHtml(messages.emergencyStop)}</p><a href="/admin/">${escapeHtml(messages.administration)}</a></main></html>`,
        503,
      );
    });

  for (const root of ["/app", "/admin", "/login"])
    app.use(`${root}/*`, async (c, next) => {
      await next();
      c.header("X-Robots-Tag", "noindex");
    });
  app.get("/robots.txt", (c) => c.text(robotsTxt(origin)));
  if (origin !== undefined)
    app.get("/sitemap.xml", (c) => {
      c.header("Content-Type", "application/xml; charset=utf-8");
      return c.body(sitemapXml(origin, policyTranslations(origin)));
    });

  app.get("/favicon.svg", (c) => {
    c.header("Content-Type", "image/svg+xml");
    c.header("ETag", faviconETag);
    const tags = c.req.header("If-None-Match")?.split(",") ?? [];
    if (
      tags.some(
        (tag) =>
          tag.trim() === "*" || tag.trim().replace(/^W\//, "") === faviconETag,
      )
    )
      return c.body(null, 304);
    return c.body(favicon);
  });
  app.get(faviconUrl, (c) => {
    c.header("Content-Type", "image/svg+xml");
    staticRequests.set(c.req.raw, true);
    return c.body(favicon);
  });
  function publicAsset(path: string, type: string, read: () => string) {
    app.get(path, (c) => {
      c.header("Content-Type", type + "; charset=utf-8");
      return asset(c, read());
    });
    if (path.startsWith("/assets/icons/")) return;
    app.get(path.replace("/assets/", "/assets/:digest{[a-f0-9]{24}}/"), (c) => {
      const content = read();
      if (c.req.path !== publicAssetUrl(path, content)) return c.notFound();
      c.header("Content-Type", type + "; charset=utf-8");
      staticRequests.set(c.req.raw, true);
      return c.body(content);
    });
  }
  for (const file of publicIcons)
    publicAsset("/" + file.path, file.type, () => file.content);
  publicAsset("/assets/styles.css", "text/css", () => styles);
  publicAsset("/assets/site.js", "text/javascript", () =>
    readBrowserAsset("site"),
  );
  publicAsset("/assets/docs-search.json", "application/json", () =>
    publicDocsSearchJson(),
  );
  app.get(
    "/assets/fonts/:name",
    async (c) =>
      (await webFontAsset(c.req.param("name"), c.req.method === "HEAD")) ??
      c.notFound(),
  );
  publicAsset("/assets/login.js", "text/javascript", () =>
    readBrowserAsset("login"),
  );
  for (const locale of displayLocales) {
    app.get(`/${locale}`, (c) => c.redirect(`/${locale}/`, 308));
    app.get(`/${locale}/downloads`, (c) =>
      c.redirect(`/${locale}/downloads/`, 308),
    );
    publicAsset(`/${locale}/assets/docs-search.json`, "application/json", () =>
      publicDocsSearchJson(locale),
    );
  }
  app.get("/admin/assets/admin.js", (c) => {
    c.header("Content-Type", "text/javascript; charset=utf-8");
    return asset(
      c,
      localizedAdminScript(
        resolveDisplayLocale({
          selected: c.req.query("locale") ?? "ja",
        }),
        adminBrowserPages.find((page) => page === c.req.query("page")),
      ),
    );
  });
  app.get("/admin/assets/site.js", (c) => {
    c.header("Content-Type", "text/javascript; charset=utf-8");
    return asset(c, readBrowserAsset("site"));
  });
  app.get("/admin/assets/styles.css", (c) => {
    c.header("Content-Type", "text/css; charset=utf-8");
    return asset(c, styles);
  });
  app.get("/app/assets/app.js", (c) => {
    const locale = resolveDisplayLocale({ selected: c.req.query("locale") });
    c.header("Content-Type", "text/javascript; charset=utf-8");
    return asset(
      c,
      localizedAppScript(
        locale,
        appBrowserPages.find((page) => page === c.req.query("page")),
      ),
    );
  });
  app.get("/app/assets/site.js", (c) => {
    c.header("Content-Type", "text/javascript; charset=utf-8");
    return asset(c, readBrowserAsset("site"));
  });
  app.get("/app/assets/styles.css", (c) => {
    c.header("Content-Type", "text/css; charset=utf-8");
    return asset(c, styles);
  });
  app.get("/app/assets/editor.js", (c) =>
    editorAssets.serve("editor.js", c.req.raw),
  );
  app.get("/app/assets/editor/:version/*", (c) => {
    if (!editorPrefix || c.req.param("version") !== editorVersion)
      return c.notFound();
    return editorAssets.serve(c.req.path.slice(editorPrefix.length), c.req.raw);
  });
  app.get("/app/assets/editor-locales/:dictionary", (c) =>
    editorAssets.serve(`locales/${c.req.param("dictionary")}`, c.req.raw),
  );
  app.get("/app/assets/pdf/*", (c) =>
    editorAssets.serve(c.req.path.slice("/app/assets/".length), c.req.raw),
  );

  app.get("/", (c) => c.html(homePage(pageLocale(c), origin)));
  app.get("/login", (c) => c.redirect("/login/", 308));
  app.get("/login/recovery", (c) => c.redirect(recoveryPath, 308));
  app.get(recoveryPath, (c) => c.html(recoveryPage(pageLocale(c))));
  app.get("/login/", (c) => {
    const locale = pageLocale(c);
    return c.html(
      loginPage(locale, (choice) => {
        const query = new URL(c.req.url).searchParams;
        query.set("locale", choice);
        return `?${query}`;
      }),
    );
  });
  app.get("/render", (c) => c.redirect("/app/", 308));
  app.get("/render/", (c) => c.redirect("/app/", 308));
  for (const { url, render } of [
    ...publicDocumentationPages,
    ...localizedDocumentation.flatMap(({ pages }) => pages),
  ]) {
    app.get(url.slice(0, -1), (c) => c.redirect(url, 308));
    app.get(url, (c) => c.html(render(origin)));
  }
  for (const { url, content } of policyPages(origin)) {
    app.get(url.slice(0, -1), (c) => c.redirect(url, 308));
    app.get(url, (c) => c.html(content));
  }
  for (const locale of displayLocales) {
    app.get(`/${locale}/`, (c) =>
      c.html(homePage(pageLocale(c, locale), origin)),
    );
    app.get(`/${locale}/downloads/`, (c) =>
      c.html(
        downloadsPage(
          distribution.version,
          distribution.archiveName,
          distribution.mcpbName,
          pageLocale(c, locale),
          origin,
        ),
      ),
    );
  }
  app.get("/status", (c) => c.redirect("/status/", 308));
  app.get("/status/", async (c) => {
    c.header("Vary", "X-Background-Refresh, Accept-Language, Cookie");
    const snapshot = await statusProbe().catch(() => undefined);
    if (c.req.header("X-Background-Refresh") === "1") {
      if (!snapshot) return c.body(null, 503);
      // Only the public indicators belong in the response, not the internal
      // diagnostics. The check time changes, so there is no 304 answer.
      const {
        api,
        rendering,
        downloads,
        apiIdle = false,
        checkedAt,
      } = snapshot;
      return c.json({ api, rendering, downloads, apiIdle, checkedAt });
    }
    return c.html(
      statusPage(
        snapshot ?? {
          api: false,
          rendering: false,
          downloads: false,
          checkedAt: new Date().toISOString(),
        },
        pageLocale(c),
      ),
    );
  });
  app.get("/downloads", (c) => c.redirect("/downloads/", 308));
  app.get("/downloads/", (c) =>
    c.html(
      downloadsPage(
        distribution.version,
        distribution.archiveName,
        distribution.mcpbName,
        pageLocale(c),
        origin,
      ),
    ),
  );

  if (
    distribution.mcpb !== undefined &&
    distribution.mcpbMetadata !== undefined &&
    distribution.mcpbName !== undefined
  ) {
    app.get("/downloads/mcpb/mcpb.json", () =>
      binaryResponse(
        distribution.mcpbMetadata as Uint8Array,
        "application/json; charset=utf-8",
      ),
    );
    app.get("/downloads/mcpb/latest.mcpb", () =>
      binaryResponse(
        distribution.mcpb as Uint8Array,
        "application/octet-stream",
        distribution.mcpbName,
      ),
    );
    app.get(`/downloads/mcpb/${distribution.mcpbName}`, () =>
      binaryResponse(
        distribution.mcpb as Uint8Array,
        "application/octet-stream",
        distribution.mcpbName,
      ),
    );
  }

  app.get("/downloads/windows/manifest.json", () =>
    binaryResponse(distribution.manifest, "application/json; charset=utf-8"),
  );
  app.get("/downloads/client/manifest.json", () =>
    binaryResponse(distribution.manifest, "application/json; charset=utf-8"),
  );
  app.get("/downloads/client/install.mjs", () =>
    binaryResponse(
      distribution.commonInstaller,
      "text/javascript; charset=utf-8",
      "install-latex-renderer.mjs",
    ),
  );
  app.get("/downloads/client/uninstall.mjs", () =>
    binaryResponse(
      distribution.commonUninstaller,
      "text/javascript; charset=utf-8",
      "uninstall-latex-renderer.mjs",
    ),
  );
  app.get("/downloads/windows/install.ps1", () =>
    binaryResponse(
      distribution.installer,
      "text/plain; charset=utf-8",
      "install-latex-renderer.ps1",
    ),
  );
  app.get("/downloads/windows/uninstall.ps1", () =>
    binaryResponse(
      distribution.uninstaller,
      "text/plain; charset=utf-8",
      "uninstall-latex-renderer.ps1",
    ),
  );
  app.get("/openapi/gateway.openapi.yaml", () =>
    binaryResponse(
      distribution.gatewayOpenApi,
      "application/yaml; charset=utf-8",
      "gateway.openapi.yaml",
    ),
  );
  app.get("/openapi/renderer.openapi.yaml", () =>
    binaryResponse(
      distribution.rendererOpenApi,
      "application/yaml; charset=utf-8",
      "renderer.openapi.yaml",
    ),
  );
  app.get("/admin/openapi/admin.openapi.yaml", () =>
    binaryResponse(
      distribution.adminOpenApi,
      "application/yaml; charset=utf-8",
      "admin.openapi.yaml",
    ),
  );
  app.get("/downloads/windows/latest.zip", () =>
    binaryResponse(
      distribution.archive,
      "application/zip",
      distribution.archiveName,
    ),
  );
  app.get("/downloads/client/latest.zip", () =>
    binaryResponse(
      distribution.archive,
      "application/zip",
      distribution.archiveName,
    ),
  );
  app.get(`/downloads/client/${distribution.archiveName}`, () =>
    binaryResponse(
      distribution.archive,
      "application/zip",
      distribution.archiveName,
    ),
  );
  app.get(`/downloads/windows/${distribution.archiveName}`, () =>
    binaryResponse(
      distribution.archive,
      "application/zip",
      distribution.archiveName,
    ),
  );

  app.get("/client", (c) => c.redirect("/downloads/", 308));
  app.get("/client/", (c) => c.redirect("/downloads/", 308));
  app.get("/client/manifest.json", (c) =>
    c.redirect("/downloads/client/manifest.json", 308),
  );
  app.get("/client/install.mjs", (c) =>
    c.redirect("/downloads/client/install.mjs", 308),
  );
  app.get("/client/uninstall.mjs", (c) =>
    c.redirect("/downloads/client/uninstall.mjs", 308),
  );
  app.get("/client/install.ps1", (c) =>
    c.redirect("/downloads/windows/install.ps1", 308),
  );
  app.get("/client/latest.zip", (c) =>
    c.redirect("/downloads/client/latest.zip", 308),
  );
  app.get(`/client/${distribution.archiveName}`, (c) =>
    c.redirect(`/downloads/client/${distribution.archiveName}`, 308),
  );

  app.get("/admin", (c) => c.redirect("/admin/", 308));
  app.get("/admin/tex-environment", (c) =>
    c.redirect("/admin/tex-environment/", 308),
  );
  app.get("/admin/updates", (c) => c.redirect("/admin/updates/", 308));
  for (const path of [
    "/admin/fonts",
    "/admin/settings",
    "/admin/backups",
    "/admin/notifications",
  ])
    app.get(path, (c) =>
      c.redirect(path + "/" + new URL(c.req.url).search, 308),
    );
  app.get("/admin/docs", (c) => c.redirect("/admin/docs/", 308));
  app.get("/admin/docs/", (c) =>
    c.html(adminDocsPage(pageLocale(c), origin ?? new URL(c.req.url).origin)),
  );
  app.get("/admin/render", (c) =>
    c.redirect("/app/" + new URL(c.req.url).search, 308),
  );
  app.get("/admin/render/", (c) =>
    c.redirect("/app/" + new URL(c.req.url).search, 308),
  );
  for (const [path, page] of Object.entries(adminPageRoutes))
    app.get(path, (c) => c.html(adminPage(page, pageLocale(c))));

  app.get("/app", (c) => c.redirect("/app/", 308));
  app.get("/app/", (c) => c.html(appRenderPage(pageLocale(c))));
  app.get("/app/fonts", (c) => c.redirect("/app/fonts/", 308));
  app.get("/app/fonts/", (c) => c.html(appFontsPage(pageLocale(c))));
  app.get("/app/history", (c) => c.redirect("/app/history/", 308));
  app.get("/app/history/", (c) => c.html(appHistoryPage(pageLocale(c))));
  for (const path of ["/app/storage", "/app/projects/:id/storage"]) {
    app.get(path, (c) =>
      c.redirect(c.req.path + "/" + new URL(c.req.url).search, 308),
    );
    app.get(path + "/", (c) => c.html(appStoragePage(pageLocale(c))));
  }
  app.get("/app/projects", (c) => c.redirect("/app/projects/", 308));
  app.get("/app/projects/", (c) => c.html(appProjectsPage(pageLocale(c))));
  app.get("/app/projects/:id", (c) =>
    c.redirect(`/app/projects/${encodeURIComponent(c.req.param("id"))}/`, 308),
  );
  app.get("/app/projects/:id/", (c) => c.html(appProjectPage(pageLocale(c))));
  app.get("/app/projects/:id/edit", (c) => c.redirect(`${c.req.path}/`, 308));
  app.get("/app/projects/:id/edit/", (c) => {
    const id = c.req.param("id");
    if (!/^project_[a-f0-9]{32}$/.test(id)) return c.notFound();
    return c.html(
      appProjectEditorPage(
        id,
        editorNonces.get(c.req.raw) ?? "",
        editorVersion,
        pageLocale(c),
      ),
    );
  });
  app.get("/app/jobs/:id", (c) =>
    c.redirect(`/app/jobs/${encodeURIComponent(c.req.param("id"))}/`, 308),
  );
  app.get("/app/jobs/:id/", (c) => c.html(appJobPage(pageLocale(c))));
  app.get("/app/sources/:id", (c) => c.redirect(`${c.req.path}/`, 308));
  app.get("/app/sources/:id/", (c) => {
    if (!/^source_[a-f0-9]{32}$/.test(c.req.param("id"))) return c.notFound();
    return c.html(appSourcePage(pageLocale(c)));
  });
  app.get("/app/environment", (c) => c.redirect("/app/environment/", 308));
  app.get("/app/environment/", (c) =>
    c.html(appEnvironmentPage(pageLocale(c))),
  );

  app.get("/health", (c) => c.json({ status: "ok" }));
  app.notFound((c) => c.html(publicPage404(pageLocale(c)), 404));
  return app;
}
