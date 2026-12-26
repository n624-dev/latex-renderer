import {
  displayLocales,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";
import { getPublicDocs, docUrl } from "./markdown-docs.js";

/** Origin for absolute links in public pages. An unset or invalid origin gives
 * pages without such links instead of links to another instance. */
export function siteOrigin(value: string | undefined): string | undefined {
  return value !== undefined &&
    /^https?:\/\//.test(value) &&
    URL.canParse(value)
    ? new URL(value).origin
    : undefined;
}

/** Signed-in pages must stay crawlable, or their noindex header is not read. */
export function robotsTxt(origin?: string): string {
  return `User-agent: *\nDisallow:\n${origin === undefined ? "" : `\nSitemap: ${origin}/sitemap.xml\n`}`;
}

export function sitemapXml(
  origin: string,
  translations: readonly Readonly<Record<string, string>>[] = [],
): string {
  const entry = (path: string, updated?: string) =>
    `<url><loc>${new URL(path, origin).href}</loc>${updated === undefined ? "" : `<lastmod>${updated}</lastmod>`}</url>`;
  const entries = displayLocales.flatMap((locale: DisplayLocale) => [
    entry(`/${locale}/`),
    entry(`/${locale}/downloads/`),
    ...getPublicDocs(locale).map(({ slug, updated }) =>
      entry(docUrl(slug, locale), updated),
    ),
  ]);
  for (const urls of translations) {
    const links = Object.entries(urls)
      .map(
        ([language, path]) =>
          `<xhtml:link rel="alternate" hreflang="${language}" href="${new URL(path, origin).href}"/>`,
      )
      .join("");
    for (const path of Object.values(urls))
      entries.push(
        `<url><loc>${new URL(path, origin).href}</loc>${links}</url>`,
      );
  }
  const namespace = translations.length
    ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"'
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${namespace}>\n${entries.join("\n")}\n</urlset>\n`;
}
