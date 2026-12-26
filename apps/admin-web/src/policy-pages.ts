import { readFileSync } from "node:fs";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { renderMarkdown } from "./markdown-docs.js";
import { escapeHtml, shell } from "./templates-shared.js";

const effectiveDate = "2026-12-26";
const languages = ["ja", "en"] as const;
const titles = {
  privacy: { ja: "プライバシーポリシー", en: "Privacy policy" },
  terms: { ja: "利用規約", en: "Terms of service" },
};

export const policies = (["privacy", "terms"] as const).map((slug) => ({
  slug,
  title: titles[slug],
  urls: { ja: `/ja/${slug}/`, en: `/en/${slug}/` },
}));

export function policyFooter(locale: DisplayLocale): string {
  const language = locale === "ja" ? "ja" : "en";
  const links = policies.map(
    ({ title, urls }) =>
      `<a href="${urls[language]}" lang="${language}" hreflang="${language}">${escapeHtml(title[language])}</a>`,
  );
  return `<footer class="docs-meta">${links.join("")}</footer>`;
}

export function policyPages(origin: string) {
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
        `<div class="docs-main"><div class="docs-hero"><h1>${escapeHtml(title[language])}</h1><p>${label} <time datetime="${effectiveDate}">${date}</time></p></div><article class="docs-content">${renderMarkdown(markdown, language)}</article></div>`,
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
