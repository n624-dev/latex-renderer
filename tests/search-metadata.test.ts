import { describe, expect, it } from "vitest";
import { createWebApp } from "../apps/admin-web/src/app.js";
import {
  publicDocs,
  publicDocSlugs,
} from "../apps/admin-web/src/markdown-docs.js";
import { siteOrigin } from "../apps/admin-web/src/search-metadata.js";
import { createPublicStaticAssets } from "../apps/admin-web/src/static-site.js";
import { displayLocales } from "../packages/shared/src/locale.js";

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
const origin = "https://latex.example.com";
const web = (configured?: string) =>
  createWebApp(distribution, undefined, undefined, configured);

function links(html: string): Record<string, string> {
  return Object.fromEntries(
    [
      ...html.matchAll(
        /<link rel="(canonical|alternate)"(?: hreflang="([^"]+)")? href="([^"]+)">/g,
      ),
    ].map(([, rel = "", language, href = ""]) => [language ?? rel, href]),
  );
}

const alternates = (path: string) =>
  Object.fromEntries([
    ...displayLocales.map((locale) => [locale, `${origin}/${locale}${path}`]),
    ["x-default", `${origin}/en${path}`],
  ]) as Record<string, string>;

describe("search metadata", () => {
  it.each([
    ["/", "/ja/", "/"],
    ["/fr/", "/fr/", "/"],
    ["/docs/cli/", "/ja/docs/cli/", "/docs/cli/"],
    ["/de/docs/cli/", "/de/docs/cli/", "/docs/cli/"],
    ["/zh-CN/downloads/", "/zh-CN/downloads/", "/downloads/"],
  ])("connects the languages of %s", async (path, canonical, shared) => {
    const response = await web(origin).request(path, {
      headers: { "Accept-Language": "ja" },
    });
    const html = await response.text();
    expect(links(html)).toEqual({
      canonical: `${origin}${canonical}`,
      ...alternates(shared),
    });
    expect(html).toMatch(/<meta name="description" content="[^"]{10,}">/);
    expect(response.headers.get("x-robots-tag")).toBeNull();
  });

  it("describes guides with their own summary", async () => {
    const guide = publicDocs.find(({ slug }) => slug === "cli");
    const html = await (await web().request("/ja/docs/cli/")).text();
    expect(html).toContain(
      `<meta name="description" content="${guide?.description}">`,
    );
  });

  it("never links an instance without an origin to another site", async () => {
    for (const path of ["/", "/en/docs/", "/en/downloads/"])
      expect(links(await (await web().request(path)).text())).toEqual({});
    for (const { path, content } of createPublicStaticAssets(distribution))
      if (path.endsWith(".html"))
        expect(links(String(content)), path).toEqual({});
    expect((await web().request("/sitemap.xml")).status).toBe(404);
    expect(await (await web().request("/robots.txt")).text()).not.toContain(
      "Sitemap",
    );
    expect(siteOrigin(undefined)).toBeUndefined();
    expect(siteOrigin("latex.example.com")).toBeUndefined();
    expect(siteOrigin(`${origin}/`)).toBe(origin);
  });

  it("adds the configured origin to a static build", () => {
    const pages = new Map(
      createPublicStaticAssets(distribution, origin).map((asset) => [
        asset.path,
        asset.content,
      ]),
    );
    for (const [path, canonical, shared] of [
      ["index.html", "/en/", "/"],
      ["docs/web/index.html", "/ja/docs/web/", "/docs/web/"],
      ["it/downloads/index.html", "/it/downloads/", "/downloads/"],
    ] as const)
      expect(links(String(pages.get(path)))).toEqual({
        canonical: `${origin}${canonical}`,
        ...alternates(shared),
      });
    expect(links(String(pages.get("404.html")))).toEqual({});
  });

  it("lists every public page in the sitemap", async () => {
    const app = web(origin);
    const robots = await app.request("/robots.txt");
    expect(robots.headers.get("content-type")).toContain("text/plain");
    const rules = await robots.text();
    expect(rules).toContain(`Sitemap: ${origin}/sitemap.xml\n`);
    // A blocked page could not tell crawlers that it must not be listed.
    expect(rules).not.toMatch(/^Disallow: *\S/m);
    const sitemap = await app.request("/sitemap.xml");
    expect(sitemap.headers.get("content-type")).toContain("application/xml");
    const locations = [
      ...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g),
    ].map(([, location]) => location ?? "");
    expect(new Set(locations).size).toBe(
      displayLocales.length * (publicDocSlugs.length + 2),
    );
    for (const location of locations.filter((url) =>
      /\/(en|zh-CN)\//.test(url),
    ))
      expect((await app.request(location)).status, location).toBe(200);
  });

  it("keeps sign-in, app and administration pages out of search results", async () => {
    const app = web(origin);
    for (const path of [
      "/login",
      "/login/",
      "/app",
      "/app/",
      "/app/projects/",
      "/app/missing",
      "/admin",
      "/admin/",
      "/admin/updates/",
    ])
      expect((await app.request(path)).headers.get("x-robots-tag"), path).toBe(
        "noindex",
      );
    const login = await (await app.request("/login/")).text();
    expect(links(login)).toEqual({});
    expect(login).not.toContain('name="description"');
  });
});
