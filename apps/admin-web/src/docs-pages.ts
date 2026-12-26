import { displayLocales } from "@latex-renderer/shared/locale";
import { docUrl, publicDocSlugs, renderPublicDoc } from "./markdown-docs.js";

export const publicDocumentationPages = publicDocSlugs.map((slug) => ({
  slug,
  url: docUrl(slug),
  render: (origin?: string) => renderPublicDoc(slug, undefined, origin),
}));

export const localizedDocumentation = displayLocales.map((locale) => ({
  locale,
  pages: publicDocSlugs.map((slug) => ({
    slug,
    url: docUrl(slug, locale),
    render: (origin?: string) => renderPublicDoc(slug, locale, origin),
  })),
}));
