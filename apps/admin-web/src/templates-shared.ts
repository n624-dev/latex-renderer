import { brandLinks, isolatedName, standardName } from "@latex-renderer/shared";
import { currentBrand } from "./branding.js";
import { faviconUrl } from "./favicon.js";
import { icon } from "./assets/icons.js";
import { adminLabels } from "./admin-messages.js";
import { appLabels } from "./app-messages.js";
import { readBrowserAsset } from "./browser-assets.js";
import { styles } from "./assets/styles.js";
import { assetFingerprint, publicAssetUrl } from "./asset-url.js";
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
  "searchCount",
  "searchError",
  "invalidResponse",
  "requestTitle",
  "requestAccess",
  "requestIntro",
  "requestWaiting",
  "requestDeclined",
  "requestRetryAt",
  "requestFull",
  "requestOtherAccount",
  "signInError",
  "signInIncomplete",
  "signInTimeout",
  "signInUnavailable",
  "signInContact",
  "cloudflareLogin",
  "loginName",
  "password",
  "showPassword",
  "hidePassword",
  "signIn",
  "or",
  "providerLogin",
] as const;

export function siteLanguagePicker(
  locale: DisplayLocale,
  url: (locale: DisplayLocale) => string,
  languages: readonly DisplayLocale[] = displayLocales,
  standalone = false,
): string {
  const label = siteText(locale)("language");
  const list = `<ul class="langlist">${languages
    .map(
      (choice) =>
        `<li><a class="item" href="${escapeHtml(url(choice))}" lang="${choice}" hreflang="${choice}"${choice === locale ? ' aria-current="true"' : ""}>${escapeHtml(languageName(choice))}</a></li>`,
    )
    .join("")}</ul>`;
  if (standalone)
    return `<details class="menu language-picker"><summary class="btn quiet"><span><span class="sr">${escapeHtml(label)} </span>${escapeHtml(languageName(locale))}${icon("expand")}</span></summary><div>${list}</div></details>`;
  return `<details class="language-picker langs"><summary class="item">${icon("expand")}<span>${escapeHtml(label)}</span><span class="muted">${escapeHtml(languageName(locale))}</span></summary>${list}</details>`;
}

export function serverTitle() {
  return escapeHtml(isolatedName(currentBrand().name));
}
export function brand(home: string, suffix = "") {
  const { name, icon } = currentBrand();
  const fullName = escapeHtml(name);
  const label =
    name === standardName
      ? standardName
      : `<bdi title="${fullName}">${fullName}</bdi>`;
  return `<a class="brand" href="${escapeHtml(home)}"><img src="${icon ?? faviconUrl}" width="22" height="22" alt="">${label}${suffix ? `<small>${escapeHtml(suffix)}</small>` : ""}</a>`;
}

export function preferences(
  locale: DisplayLocale,
  {
    phone = "",
    accountLinks = "",
    languageUrl = (choice) => `?locale=${choice}`,
    languages,
    logout,
  }: {
    phone?: string;
    accountLinks?: string;
    languageUrl?: (choice: DisplayLocale) => string;
    languages?: readonly DisplayLocale[] | undefined;
    logout?: "logout" | "app-logout" | "session";
  } = {},
) {
  const t = siteText(locale),
    a = adminLabels(locale);
  const title = logout
    ? `${icon("account")}<span class="name" data-name>${escapeHtml(a("accountAndAppearance"))}</span>`
    : escapeHtml(t("appearanceLanguage"));
  const identity = logout
    ? `<div class="menu-head" data-account hidden><strong id="identity"></strong><span data-role data-admin="${escapeHtml(a("administrator"))}" data-owner="${escapeHtml(a("owner"))}" data-user="${escapeHtml(a("user"))}"></span></div>`
    : "";
  const signOut = logout
    ? `<hr><button type="button" class="item" data-technical-label="${escapeHtml(appLabels(locale)("showTechnicalDetails"))}" ${logout === "session" ? "data-session-logout" : `id="${logout}"`}>${icon("logout")}<span>${escapeHtml(a("signOut"))}</span></button>`
    : "";
  return `<details class="menu"><summary class="btn quiet"><span class="only-phone">${icon("menu")}${escapeHtml(t("menu"))}</span><span class="not-phone">${title}${icon("expand")}</span></summary>
 <div>${phone ? `<div class="only-phone">${phone}<hr></div>` : ""}${identity}${accountLinks}${logout ? `<a class="item" data-ai-connection hidden>${icon("keys")}<span>${escapeHtml(t("aiIntegrations"))}</span></a>` : ""}
 <p class="label">${escapeHtml(t("appearance"))}</p><div class="seg" role="group" aria-label="${escapeHtml(t("appearance"))}">${(["system", "light", "dark"] as const).map((value) => `<button type="button" data-theme-set="${value}" aria-pressed="${value === "system"}">${escapeHtml(t(value === "system" ? "themeSystem" : value === "dark" ? "themeDark" : "themeLight"))}</button>`).join("")}</div>
 ${siteLanguagePicker(locale, languageUrl, languages)}${signOut}</div></details>`;
}

export function pageScript(
  path: string,
  content: string,
  attributes = 'type="module"',
) {
  const { version, integrity } = assetFingerprint(content);
  const url = path + (path.includes("?") ? "&" : "?") + "v=" + version;
  const scheduling = attributes === "data-admin-guide" ? "" : " async";
  return `<script data-cfasync="false" integrity="${integrity}"${scheduling} ${attributes} src="${escapeHtml(url)}"></script>`;
}

export function siteScript(area: "app" | "admin", guide = false) {
  // Parse the recovery instructions even if the site bundle never arrives.
  return pageScript(
    `/${area}/assets/site.js`,
    readBrowserAsset("site"),
    guide ? "data-admin-guide" : "data-session-site",
  );
}

export function sessionGate(locale: DisplayLocale, content: string) {
  const site = siteText(locale);
  return `<div id="session-pending" class="page narrow">
<p role="status">${escapeHtml(appLabels(locale)("loading").replace(/…$/u, ""))}</p>
<noscript><p>${escapeHtml(site("signInJavascript"))}</p></noscript>
<div class="session-reload"><p class="muted">${escapeHtml(site("sessionReload"))}</p>
<a class="btn" href="">${escapeHtml(site("reloadPage"))}</a></div>
</div><div id="session-content" hidden inert>${content}</div>`;
}

export function shell(
  title: string,
  body: string,
  language: DisplayLocale = "ja",
  options?: {
    docsRoot?: string;
    login?: boolean | "recovery";
    current?: "downloads" | "status";
    languages?: readonly DisplayLocale[];
    languageUrl?: (locale: DisplayLocale) => string;
    /** Public pages which `languageUrl` gives a permanent address. */
    search?: { description: string; origin?: string | undefined };
  },
): string {
  const t = siteText(language);
  const root =
    options?.docsRoot ?? (language === "ja" ? "/docs/" : `/${language}/docs/`);
  const search =
    options?.search && options.languageUrl
      ? searchMetadata(
          language,
          options.languageUrl,
          options.search,
          options.languages,
        )
      : "";
  const links = [
    [root, t("guides"), Boolean(options?.docsRoot)],
    [root + "api/", "API", false],
    [
      `/${language}/downloads/`,
      t("downloads"),
      options?.current === "downloads",
    ],
    [`/status/?locale=${language}`, t("status"), options?.current === "status"],
  ] as const;
  const nav = (kind: "tabs" | "links" | "phone") =>
    `<nav class="${kind}" aria-label="${escapeHtml(t("navigation"))}">${links.map(([href, label, current]) => `<a href="${escapeHtml(href)}"${kind === "phone" ? ' class="item"' : ""}${current ? ' aria-current="page"' : ""}>${escapeHtml(label)}</a>`).join("")}</nav>`;
  const login = options?.login;
  const recovery = login === "recovery";
  const languageUrl =
    options?.languageUrl ?? ((choice: DisplayLocale) => `/${choice}/`);
  const menu = recovery
    ? siteLanguagePicker(language, languageUrl, options?.languages, true)
    : preferences(language, {
        phone: login ? "" : nav("phone"),
        languageUrl,
        languages: options?.languages,
      });
  const script = recovery
    ? ""
    : `<script data-cfasync="false" src="${publicAssetUrl("/assets/site.js", readBrowserAsset("site"))}"></script>`;
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8">${recovery ? siteAssets(language) : siteMessageMetadata(language)}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)} | ${serverTitle()}</title>${search}<link rel="stylesheet" href="${publicAssetUrl("/assets/styles.css", styles)}">${script}</head><body><a class="skip-link" href="#main-content">${escapeHtml(t("skipContent"))}</a><header class="top ${login ? "full" : "public"}">${brand(`/${language}/`)}${login ? "" : nav("tabs")}<div class="top-end">${menu}</div></header><main id="main-content" class="${login ? "auth" : "page"}">${login ? `<div>${body}${nav("links")}</div>` : body}</main></body></html>`;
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
  return siteAssets(
    language,
    `<meta name="site-messages" content="${escapeHtml(JSON.stringify(messages))}">`,
    liveLocale,
  );
}

function siteAssets(
  language: DisplayLocale,
  metadata = "",
  liveLocale = false,
) {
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
  return `${brandLinks(currentBrand(), faviconUrl)}<meta name="server-name" content="${escapeHtml(currentBrand().name)}"><meta name="standard-name" content="${standardName}">${metadata}<link rel="stylesheet" href="${escapeHtml(fontStylesheet)}">${regional}${switcher}`;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
