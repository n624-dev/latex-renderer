import { readFileSync } from "node:fs";
import { PUBLIC_ORIGIN } from "@latex-renderer/shared";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { renderMarkdown } from "./markdown-docs.js";
import { escapeHtml, shell } from "./templates-shared.js";

const effectiveDate = "2026-12-26";
const languages = ["ja", "en"] as const;
const titles = {
  privacy: { ja: "プライバシーポリシー", en: "Privacy policy" },
  terms: { ja: "利用規約", en: "Terms of service" },
};

const policies = (["privacy", "terms"] as const).map((slug) => ({
  slug,
  title: titles[slug],
  urls: { ja: `/ja/${slug}/`, en: `/en/${slug}/` },
}));

/** Other operators need policies of their own. */
export function policyFooter(locale: DisplayLocale, origin?: string): string {
  if (origin !== PUBLIC_ORIGIN) return "";
  const language = locale === "ja" ? "ja" : "en";
  const links = policies.map(
    ({ title, urls }) =>
      `<a href="${urls[language]}" lang="${language}" hreflang="${language}">${escapeHtml(title[language])}</a>`,
  );
  return `<footer class="docs-meta"><div class="pager">${links.join("")}</div></footer>`;
}

export function policyTranslations(origin: string) {
  return origin === PUBLIC_ORIGIN ? policies.map(({ urls }) => urls) : [];
}

export function policyPages(origin?: string) {
  if (origin !== PUBLIC_ORIGIN) return [];
  return policies.flatMap(({ slug, title, urls }) =>
    languages.flatMap((language) => {
      const markdown = readFileSync(
        new URL(
          `../../public-web/policies/${slug}.${language}.md`,
          import.meta.url,
        ),
        "utf8",
      );
      const date = new Intl.DateTimeFormat(language, {
        dateStyle: "long",
        timeZone: "UTC",
      }).format(new Date(effectiveDate));
      const label = language === "ja" ? "適用日" : "Effective date";
      const content = shell(
        title[language],
        `<div class="docs-main"><div class="head"><div><h1>${escapeHtml(title[language])}</h1></div></div><p>${label} <time datetime="${effectiveDate}">${date}</time></p><article class="docs-content">${renderMarkdown(markdown, language)}</article></div>`,
        language,
        {
          languages,
          languageUrl: (choice) => urls[choice === "ja" ? "ja" : "en"],
          search: {
            description: `${title[language]} | LaTeX Renderer`,
            origin,
          },
        },
      );
      return [
        { url: urls[language], content },
        ...(language === "ja" ? [{ url: `/${slug}/`, content }] : []),
      ];
    }),
  );
}
