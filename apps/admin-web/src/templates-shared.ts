import { readBrowserAsset } from "./browser-assets.js";
import { styles } from "./assets/styles.js";
import { publicAssetUrl } from "./asset-url.js";
import {
  displayLocales,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";
import { languageName, siteCatalog, siteText } from "./site-messages.js";
import {
  fontStylesheet,
  regionalFontStylesheets,
} from "./assets/font-assets.js";

const browserKeys = [
  "themeLight",
  "themeDark",
  "themeSystem",
  "themeLabel",
  "themeAria",
  "sessionError",
  "sessionReload",
  "signOutError",
  "table",
  "codeExample",
  "copy",
  "copied",
  "copyError",
  "noMatches",
  "searchError",
  "invalidResponse",
  "signInError",
  "cloudflareLogin",
  "loginName",
  "password",
  "signIn",
  "or",
  "providerLogin",
] as const;

export function siteLanguagePicker(
  locale: DisplayLocale,
  url: (locale: DisplayLocale) => string,
  languages: readonly DisplayLocale[] = displayLocales,
): string {
  const label = siteText(locale)("language");
  return `<details class="language-picker"><summary>${escapeHtml(label)}</summary><ul>${languages
    .map(
      (choice) =>
        `<li><a href="${escapeHtml(url(choice))}" lang="${choice}" hreflang="${choice}"${choice === locale ? ' aria-current="true"' : ""}>${escapeHtml(languageName(choice))}</a></li>`,
    )
    .join("")}</ul></details>`;
}

export function shell(
  title: string,
  body: string,
  language: DisplayLocale = "ja",
  options?: {
    docsRoot?: string;
    languages?: readonly DisplayLocale[];
    languageUrl?: (locale: DisplayLocale) => string;
    /** Public pages which `languageUrl` gives a permanent address. */
    search?: { description: string; origin?: string | undefined };
  },
): string {
  const t = siteText(language);
  const root =
    options?.docsRoot ?? (language === "ja" ? "/docs/" : `/${language}/docs/`);
  const languagePicker =
    options?.languageUrl &&
    siteLanguagePicker(language, options.languageUrl, options.languages);
  const search =
    options?.search && options.languageUrl
      ? searchMetadata(
          language,
          options.languageUrl,
          options.search,
          options.languages,
        )
      : "";
  const nav = `<nav aria-label="${escapeHtml(t("navigation"))}"><a href="${root}">${escapeHtml(t("guides"))}</a><a href="${root}api/">API</a><a href="/${language}/downloads/">${escapeHtml(t("downloads"))}</a><a href="/status/?locale=${language}">${escapeHtml(t("status"))}</a></nav>`;
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8">${siteMessageMetadata(language)}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)} | LaTeX Renderer</title>${search}<link rel="stylesheet" href="${publicAssetUrl("/assets/styles.css", styles)}"><script data-cfasync="false" src="${publicAssetUrl("/assets/site.js", readBrowserAsset("site"))}"></script></head><body><a class="skip-link" href="#main-content">${escapeHtml(t("skipContent"))}</a><header class="site-header"><strong><a href="/${language}/">LaTeX Renderer</a></strong>${nav}<div class="header-meta">${languagePicker ?? ""}<button type="button" class="secondary" data-theme-toggle>${escapeHtml(t("themeLabel", { theme: t("themeSystem") }))}</button></div></header><main id="main-content">${body}</main></body></html>`;
}

function searchMetadata(
  language: DisplayLocale,
  url: (locale: DisplayLocale) => string,
  { description, origin }: { description: string; origin?: string | undefined },
  languages: readonly DisplayLocale[] = displayLocales,
): string {
  const summary = `<meta name="description" content="${escapeHtml(description)}">`;
  if (origin === undefined) return summary;
  const link = (attributes: string, locale: DisplayLocale) =>
    `<link ${attributes} href="${escapeHtml(origin + url(locale))}">`;
  return [
    summary,
    link('rel="canonical"', language),
    ...languages.map((locale) =>
      link(`rel="alternate" hreflang="${locale}"`, locale),
    ),
    link('rel="alternate" hreflang="x-default"', "en"),
  ].join("");
}

export function siteMessageMetadata(
  language: DisplayLocale,
  liveLocale = false,
): string {
  const catalog = siteCatalog(language);
  const messages = Object.fromEntries(
    browserKeys.map((key) => [key, catalog[key]]),
  );
  const href =
    language === "ja" || language === "zh-CN" || language === "ko"
      ? regionalFontStylesheets[language]
      : undefined;
  const regional = href
    ? `<link id="regional-web-font" rel="stylesheet" href="${escapeHtml(href)}">`
    : "";
  const switcher = liveLocale
    ? `<meta name="regional-web-fonts" content="${escapeHtml(JSON.stringify(regionalFontStylesheets))}">`
    : "";
  return `<link rel="icon" type="image/svg+xml" sizes="any" href="/favicon.svg"><meta name="site-messages" content="${escapeHtml(JSON.stringify(messages))}"><link rel="stylesheet" href="${escapeHtml(fontStylesheet)}">${regional}${switcher}`;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
