import {
  statusKeys,
  statusSummary,
  serviceStates,
  serviceIcon,
  type ServiceState,
} from "./status-view.js";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { publicAssetUrl } from "./asset-url.js";
import { readBrowserAsset } from "./browser-assets.js";
import { docUrl } from "./markdown-docs.js";
import { siteText } from "./site-messages.js";
import { escapeHtml, shell } from "./templates-shared.js";
import { dateZone } from "@latex-renderer/shared/locale";
import { formatStatusTime } from "./status-time.js";
import type { StatusSnapshot } from "./status-probe.js";
import { policyFooter } from "./policy-pages.js";

const claudeListing =
  "https://claude.ai/plugins/id/fe9a51f9-03b9-4f45-9c0b-87eeb570f3f4%40anthropic-plugin-directory?via=directory";

export function homePage(
  locale: DisplayLocale = "ja",
  origin?: string,
): string {
  const t = siteText(locale);
  const doc = (slug: string) => docUrl(slug, locale);
  const method = (slug: string, label: string, description: string) =>
    `<dt>${link(doc(slug), label)}</dt><dd>${escapeHtml(description)}</dd>`;
  return shell(
    t("home"),
    `<div class="head hero" data-public-page="home"><div><h1>${escapeHtml(t("convert"))}</h1></div></div>
    <div class="narrow stack"><p>${escapeHtml(t("homeDescription"))}${locale === "ja" ? "" : " "}${escapeHtml(t("homeFailure"))}</p>
    <div class="actions"><a class="btn primary" href="/app/">${escapeHtml(t("convertInBrowser"))}</a><a class="btn" href="/${locale}/downloads/">${escapeHtml(t("downloadClient"))}</a></div></div>
    <section class="sec" aria-labelledby="methods"><div class="sec-head"><h2 id="methods">${escapeHtml(t("getStarted"))}</h2>${link(doc("index"), t("readGuides"))}</div>
    <dl class="defs">${method("web", t("webApp"), t("homeSignIn"))}${method("cli", t("cliName"), t("cliUse"))}${method("mcp", t("externalName"), t("externalUse"))}<dt>${link(claudeListing, "Claude")}</dt><dd>${escapeHtml(t("claudeUse"))}</dd>${method("api", "API", t("apiUse"))}</dl></section>${policyFooter(locale, origin)}`,
    locale,
    {
      languageUrl: (choice) => `/${choice}/`,
      search: {
        description: `${t("convert")} – ${t("homeDescription")}`,
        origin,
      },
    },
  );
}

export function loginPage(
  locale: DisplayLocale = "ja",
  languageUrl?: (choice: DisplayLocale) => string,
): string {
  const t = siteText(locale);
  return shell(
    t("signIn"),
    `<section class="login-panel"><h1>${escapeHtml(t("signIn"))}</h1>
    <div id="login-expired" class="notice" data-icon="info" role="status" hidden><div><strong>${escapeHtml(t("expired"))}</strong><br>${escapeHtml(t("afterLogin"))}</div></div>
    <div id="login-message" role="status">${escapeHtml(t("checkingSignIn"))}</div><div id="login-methods" data-config-error="${escapeHtml(t("configError"))}" data-provider="${escapeHtml(t("identityProvider"))}"></div><noscript>${escapeHtml(t("signInJavascript"))}</noscript></section><script data-cfasync="false" type="module" src="${publicAssetUrl("/assets/login.js", readBrowserAsset("login"))}"></script>`,
    locale,
    {
      login: true,
      languageUrl: languageUrl ?? ((choice) => `?locale=${choice}`),
    },
  );
}

export function recoveryPage(locale: DisplayLocale): string {
  const label = siteText(locale, escapeHtml);
  return shell(
    siteText(locale)("recoveryTitle"),
    `<section class="login-panel"><h1>${label("recoveryTitle")}</h1>
    <form method="post" action="/auth/oidc/start" enctype="application/x-www-form-urlencoded" autocomplete="off">
      <div class="field">
        <label for="pairing">${label("pairingCode")}</label>
        <input class="input" id="pairing" name="pairing" type="password" required minlength="43" maxlength="43" pattern="[A-Za-z0-9_\\-]{43}" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" aria-describedby="pairing-help">
        <small id="pairing-help">${label("pairingHelp")}</small>
      </div>
      <button class="primary" type="submit">${label("pairingSubmit")}</button>
    </form></section>`,
    locale,
    { login: "recovery", languageUrl: (choice) => `?locale=${choice}` },
  );
}

export function downloadsPage(
  version: string,
  archiveName: string,
  mcpbName?: string,
  locale: DisplayLocale = "ja",
  origin?: string,
): string {
  const t = siteText(locale);
  const doc = (slug: string) => docUrl(slug, locale);
  const label = siteText(locale, escapeHtml);
  const setupGuide = link(
    doc("mcp") + "#ローカルファイルを直接扱う",
    t("claudeSetupGuide"),
  );
  const versionLabel = version
    ? `<div class="meta">${escapeHtml(t("clientVersion", { version }))}</div>`
    : "";
  const mcpbSection =
    mcpbName === undefined
      ? ""
      : `<section class="sec" aria-labelledby="extension"><div class="sec-head"><h2 id="extension">${label("desktopExtension")}</h2></div>
    <p class="small">${label("extensionUse")} ${setupGuide}</p>
    <div class="actions"><a class="btn" href="/downloads/mcpb/latest.mcpb" download>${label("getExtension")}</a></div></section>`;
  const platforms = new Intl.ListFormat(locale, { type: "disjunction" });
  const row = (url: string, os: string, method: string, needs = "") =>
    `<tr role="row"><td role="cell" class="main">${link(url, os)}</td><td role="cell" class="sub">${escapeHtml(method)}</td><td role="cell" class="sub">${escapeHtml(needs)}</td></tr>`;
  const file = (path: string, name: string, note = "") =>
    `<li><a href="/downloads/${path}" download>${escapeHtml(name)}</a> ${escapeHtml(note)}</li>`;
  return shell(
    t("downloads"),
    `<div class="head"><div><h1>${label("downloads")}</h1>${versionLabel}</div></div>
    <section aria-labelledby="install"><div class="sec-head"><h2 id="install">${label("installHeading")}</h2></div><p class="small">${label("installIntro")}</p>
    ${tableHead([t("os"), t("method"), t("needs")])}
    ${row(doc("client") + "#debian-ubuntu-の-apt-パッケージ", platforms.format(["Debian", "Ubuntu"]), "APT", t("bundledNode"))}
    ${row(doc("windows"), "Windows", t("installer"), t("requiredNode"))}
    ${row(doc("client") + "#homebrew-でインストール", "Mac (Apple Silicon)", "Homebrew", t("automaticNode"))}
    ${row(doc("client") + "#linux-macos", platforms.format(["Mac (Intel)", t("otherLinux")]), t("commonInstaller"), t("requiredNode"))}
    </tbody></table></section>
    ${mcpbSection}
    <div class="sec"><details><summary>${label("directDownloads")}</summary><ul class="direct-files">
    ${file("client/" + encodeURIComponent(archiveName), archiveName)}
    ${file("client/latest.zip", t("latestZip"))}
    ${file("client/install.mjs", "install.mjs", t("commonInstaller"))}
    ${file("client/uninstall.mjs", "uninstall.mjs", t("uninstaller"))}
    ${file("client/manifest.json", "SHA-256 (ZIP)")}
    ${mcpbName === undefined ? "" : file("mcpb/" + encodeURIComponent(mcpbName), mcpbName) + file("mcpb/mcpb.json", "SHA-256 (MCPB)")}
    </ul></details></div>`,
    locale,
    {
      current: "downloads",
      languageUrl: (choice) => `/${choice}/downloads/`,
      search: {
        description: `${t("installCli")} – ${t("chooseOs")}`,
        origin,
      },
    },
  );
}

function tableHead(columns: string[], kind = "") {
  return `<table class="list${kind}" role="table"><thead role="rowgroup"><tr role="row">${columns.map((text) => `<th scope="col" role="columnheader">${escapeHtml(text)}</th>`).join("")}</tr></thead><tbody role="rowgroup">`;
}

export function statusPage(
  status: StatusSnapshot,
  locale: DisplayLocale = "ja",
): string {
  const t = siteText(locale);
  const label = siteText(locale, escapeHtml);
  const summary = statusSummary(status);
  const item = (name: string, state: ServiceState) =>
    `<tr role="row"><td role="cell" class="main">${escapeHtml(name)}</td><td role="cell" class="st"><span class="state" data-icon="${serviceIcon(state)}"><span>${label(state)}</span></span></td></tr>`;
  const troubleshooting = link(
    docUrl("troubleshooting", locale),
    t("statusGuide"),
  );
  const [website, api, rendering, downloads] = serviceStates(status);
  const messages = Object.fromEntries(statusKeys.map((key) => [key, t(key)]));
  return shell(
    t("status"),
    `<div class="head"><div><h1>${label("status")}</h1></div></div>
    <p class="tz small muted" data-server-zone>${escapeHtml(dateZone(locale, "UTC"))}</p>
    <div data-rendering-status="${status.rendering ? "online" : "offline"}" data-status-labels="${escapeHtml(JSON.stringify(messages))}">
    <div class="lead-state" data-icon="${serviceIcon(summary)}" role="status"><div><strong>${label(summary)}</strong><p${status.rendering ? " hidden" : ""}>${label("renderStopped")}</p></div></div>
    ${tableHead([t("service"), t("serviceState")], " duo")}
    ${item(t("website"), website)}${item("API", api)}${item(t("renderingService"), rendering)}${item(t("downloads"), downloads)}
    </tbody></table><p class="small muted">${label("statusUpdated")}<time datetime="${escapeHtml(status.checkedAt)}" data-local-time>${escapeHtml(formatStatusTime(status.checkedAt, locale, "UTC") ?? status.checkedAt)}</time></p>
    <p class="small">${label("statusTroubleshooting", { troubleshooting })}</p></div><div class="livebar" role="status"></div>`,
    locale,
    { current: "status", languageUrl: (choice) => `?locale=${choice}` },
  );
}

export function publicPage404(locale: DisplayLocale = "ja"): string {
  const t = siteText(locale);
  return shell(
    t("notFound"),
    `<div class="head"><div><h1>${escapeHtml(t("notFound"))}</h1></div></div><p>${escapeHtml(t("missingPage"))}</p><div class="actions back-home"><a class="btn" href="/${locale}/">${escapeHtml(t("backHome"))}</a></div>`,
    locale,
    { languageUrl: (choice) => `/${choice}/` },
  );
}

function link(href: string, label: string): string {
  return `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
}
