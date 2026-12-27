export const disclosureIcon = `<!-- @license lucide-static v1.89.0 - ISC -->
<svg
  class="lucide lucide-chevron-right"
  xmlns="http://www.w3.org/2000/svg"
  width="24"
  height="24"
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="2"
  stroke-linecap="round"
  stroke-linejoin="round"
>
  <path d="m9 18 6-6-6-6" />
</svg>
`;

import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { setupTexts } from "./setup-messages.mjs";

const escapeSetupHtml = (value) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export const setupHtml = serverSetupHtml("ja");

export function serverSetupHtml(locale, deliveryAvailable = true) {
  const catalog = setupTexts(locale);
  const t = (key) => catalog[key];
  const label = (key) => escapeSetupHtml(t(key));
  const secretField = (id, caption, kind = "Password", hidden = false) => {
    const attrs = `id="${id}" data-secret="${kind}" autocapitalize="none" autocorrect="off" spellcheck="false"`;
    const control =
      kind === "Key"
        ? `<textarea ${attrs} class="masked-key" rows="4" autocomplete="off"></textarea>`
        : `<input ${attrs} type="password" autocomplete="${kind === "Password" ? "new-password" : "off"}">`;
    return `<div class="field" data-secret-row${hidden ? " hidden" : ""}><label for="${id}">${label(caption)}</label>${control}</div>`;
  };
  const messageData = JSON.stringify(catalog).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeSetupHtml(t("serverSettings"))}</title><link rel="stylesheet" href="/style.css">
<header>LaTeX Renderer<button id="close" class="quiet" type="button" hidden>${label("webExit")}</button></header>
<main><button id="home" type="button" class="quiet" hidden>${label("serverSettings")}</button>
<h1 id="title" tabindex="-1">${label("serverSettings")}</h1>
<p id="deadline" class="help"></p>
<ol id="steps" hidden>${["publicExposure", "loginOwner", "advancedSettings", "installReview", "backups"].map((key) => `<li>${label(key)}</li>`).join("")}</ol>
<p id="scope" hidden></p>
<p id="status" role="status" aria-live="polite">${label("connecting")}</p>
<p id="audit-warning" role="alert" class="empty setting-warning"></p>
<div id="problem"></div>
<div id="overview" hidden>
<div id="health"></div><div id="issues"></div>
<section><h2>${label("currentStatus")}</h2><dl id="readings"></dl>
<details><summary><span aria-hidden="true">${disclosureIcon}</span>${label("serviceChecks")}</summary><div id="checks"></div></details></section>
<section><h2>${label("settings")}</h2>
${["network", "authentication", "runtime", "idle", "relayHttps", "agent", "points", "ticketKeys", "delivery"].map((key) => `<div class="line"${key === "delivery" && !deliveryAvailable ? " hidden" : ""}><div><strong>${label(key === "agent" ? "optionalChatGptConnection" : key === "authentication" ? "signInMethod" : key)}</strong><small id="hint-${key}"></small></div><button type="button" id="open-${key}">${label(["relayHttps", "agent", "points", "ticketKeys"].includes(key) ? "open" : "change")}</button></div>`).join("")}
</section>
</div>
<section id="tools" hidden></section>
<section id="delivery" hidden>
<p class="help">${label("deliveryHelp")}</p>
${["webhook", "smtp"]
  .map(
    (
      channel,
    ) => `<section id="delivery-${channel}"><h2>${channel === "webhook" ? "Webhook" : "SMTP"} <span class="muted" id="state-${channel}"></span></h2>
<div id="kinds-${channel}"></div>
${
  channel === "webhook"
    ? secretField("notify-url", "delivery_url") +
      secretField("notify-key", "delivery_key", "Password") +
      `<label>${label("delivery_privateHost")}<input id="notify-privateHost" autocomplete="off"></label>`
    : `<label>${label("delivery_host")}<input id="notify-host" autocomplete="off"></label>
<label>${label("delivery_connection")}<select id="notify-connection">
<option value="">${label("selectAnOption")}</option>
<option value="tls">${label("delivery_tls")}</option>
<option value="starttls">${label("delivery_starttls")}</option>
<option value="plainLoopback">${label("delivery_plainLoopback")}</option>
</select></label>
<label>${label("delivery_port")}<input id="notify-port" type="number" min="1" max="65535"></label>
<label>${label("delivery_from")}<input id="notify-from" type="email" autocomplete="off"></label>
<label>${label("delivery_to")}<input id="notify-to" type="email" autocomplete="off"></label>
<label>${label("delivery_login")}<input id="notify-login" autocomplete="off"></label>
${secretField("notify-password", "password")}`
}
<p class="help" role="status" hidden id="save-first-${channel}"></p>
<div class="actions" id="actions-${channel}"></div>
<p class="help" hidden id="feedback-${channel}"></p></section>`,
  )
  .join("")}
</section>
<details id="environment" hidden><summary><span aria-hidden="true">${disclosureIcon}</span>${label("environmentInventory")}</summary><div id="inventory"></div></details>
<form id="settings" hidden novalidate><fieldset disabled id="fields"><legend class="sr">${label("reviewCapacityTimeLimitsAndAuthentication")}</legend>
<details id="prerequisites" hidden><summary><span aria-hidden="true">${disclosureIcon}</span>${label("preflight")}</summary><dl id="requirements"></dl></details>
<p id="origin"></p>
<section id="network-settings" hidden><h2 id="network-heading">${label("publicExposure")}</h2>
<div id="network-fields"></div></section>
<section id="authentication-settings" hidden><h2>${escapeSetupHtml(t("authentication"))}</h2>
<label>${escapeSetupHtml(t("signInMethod"))}<select id="setup-auth" aria-describedby="description-authentication.backend"><option value="password">${escapeSetupHtml(t("password"))}</option><option value="oidc">OIDC</option><option value="both">${escapeSetupHtml(t("passwordAndOidc"))}</option><option value="cloudflare-access">Cloudflare Access</option></select></label>
<div id="authentication-metadata"></div><div id="authentication-fields"></div></section>
<section id="runtime-settings"><div id="limits"></div></section>
<section id="idle-settings"><h2>${escapeSetupHtml(t("idle"))}</h2><div id="idle-fields"></div></section>
<section id="prepare-owner" hidden><h2>${escapeSetupHtml(t("prepareOwnerImpact"))}</h2>
<p id="prepare-prompt"></p>
<button type="button" id="cancel-prepare" hidden>${escapeSetupHtml(t("skipOwnerPreparation"))}</button>
<label>${escapeSetupHtml(t("prepareMethod"))}<select id="prepare-method"></select></label>
<label id="owner-choice" hidden>${label("owner")}<select id="owners"></select></label>
<div id="owner-command"></div>
<label>${escapeSetupHtml(t("prepareOwnerId"))}<input id="prepare-id" autocomplete="off"></label>
<label>${escapeSetupHtml(t("secretOnly"))}<input id="prepare-secret-only" type="checkbox"></label>
<label>${escapeSetupHtml(t("ownerLoginName").replace(/\s*[:：]$/, ""))}<input id="prepare-login" autocomplete="off"></label>
${secretField("prepare-password", "ownerPassword")}
${secretField("prepare-confirm", "confirmPassword")}
<label>${escapeSetupHtml(t("exactProviderSubjectNotEmail").replace(/\s*[:：]$/, ""))}<input id="prepare-subject" autocomplete="off"></label>
${secretField("prepare-secret", "oidcClientSecret", "Secret")}
</section>
<section id="initial" hidden><h2 id="credentials-heading">${escapeSetupHtml(t("administratorAndCredentials"))}</h2>
<p>${escapeSetupHtml(t("secretsAreExcludedFromTheReview"))}</p>
<label>${escapeSetupHtml(t("ownerDisplayName"))}<input id="owner-name" autocomplete="off"></label>
<label>${escapeSetupHtml(t("existingNonRootUserForUpdater"))}<input id="deployment-user" autocomplete="off"></label>
<label>${escapeSetupHtml(t("ownerEmailOptionalNeverUsedFor"))}<input id="owner-email" type="email" autocomplete="off"></label>
<label>${escapeSetupHtml(t("loginNameWhenUsingPasswordAuthentication"))}<input id="owner-login" autocomplete="off"></label>
${secretField("owner-password", "ownerPassword")}
${secretField("owner-confirm", "confirmPassword")}
<label>${escapeSetupHtml(t("exactIdpSubjectOidcOnlyOr"))}<input id="owner-subject" autocomplete="off"></label>
${secretField("oidc-secret", "oidcClientSecret", "Secret")}
</section><section id="certificates" hidden><h2>${label("httpsCertificate")}</h2>${secretField("lan-invitation", "customServerInvitationCodeOnlyIf", "Code", true)}
<p id="reuse-tls" hidden>${escapeSetupHtml(t("reuseTlsHelp"))}</p>
<label>${escapeSetupHtml(t("certificatePem"))}<textarea id="tls-certificate" rows="4" spellcheck="false" autocomplete="off"></textarea></label>
${secretField("tls-key", "privateKeyPem", "Key")}
</section>
<div class="actions"><button type="button" id="back">${label("back")}</button><button type="submit" id="review" class="primary">${label("reviewSettings")}</button></div></fieldset></form>
<section id="confirmation" hidden>
<div id="summary"></div><button type="button" id="optional-prepare" hidden>${escapeSetupHtml(t("optionalOwnerPreparation"))}</button><div class="actions"><button type="button" id="edit">${label("back")}</button><button class="primary" id="apply" type="button">${escapeSetupHtml(t("applyTheseSettings"))}</button></div></section>
<output id="elapsed" hidden></output><div id="outcome"></div>
<section id="backup-retention" hidden>
<h2>${escapeSetupHtml(t("initialBackupRetention"))}</h2>
<p>${escapeSetupHtml(t("initialBackupRetentionHelp"))}</p>
<div id="backup-information" aria-live="polite" role="status"></div>
<fieldset id="backup-limits" hidden>
${["maxAgeDays", "maxGenerations", "maxTotalBytes"]
  .map(
    (name) =>
      `<label>${escapeSetupHtml(t(name))}<input id="${name}" type="number" min="${name === "maxTotalBytes" ? 0 : 1}" required></label>`,
  )
  .join("")}
<button id="backup-preview" type="button">${escapeSetupHtml(t("reviewSettings"))}</button>
</fieldset>
<p id="backup-plan" role="status"></p>
<pre id="backup-deletions" hidden></pre>
<button id="backup-create" type="button" hidden>${escapeSetupHtml(t("createFirstBackup"))}</button>

<button id="backup-confirm" type="button" hidden>${escapeSetupHtml(t("backupConfirm"))}</button>
</section>
<section id="chatgpt-setup" hidden>
  <h2>${escapeSetupHtml(t("optionalChatGptConnection"))}</h2>
  <button id="setup-relay" type="button">${label("relayHttps")}</button>
  <button id="register-agent" type="button">${label("register")}</button>
</section>
<button id="recover" type="button" hidden>${label("recoverInterruptedSetup")}</button>
<div class="livebar" id="expiry" hidden><span id="remaining"></span> <button id="continue" type="button">${label("continue")}</button></div>
<div class="livebar" id="connection" hidden><span role="status" id="last-read"></span> <button id="reconnect" type="button">${label("reconnect")}</button></div>
<dialog id="decision" closedby="any" aria-labelledby="question"><form method="dialog"><h2 id="question"></h2><div id="impact"></div><div class="dialog-actions"><button value="cancel" autofocus>${label("cancel")}</button><button class="primary" id="confirm" value="confirm"></button></div></form></dialog>
</main><script type="application/json" id="setup-messages">${messageData}</script><script src="/script.js" defer></script></html>`;
}

// The verified server runtime ships the browser bundle without client sources.
export const setupStyle = `
:root {
  color-scheme: light dark;
  --bg: #ffffff; --bg-subtle: #fafafa; --bg-strong: #f0f0f0;
  --text: #171717; --text-muted: #666666; --line: #e5e5e5; --line-control: #8a8a8a;
  --action: #056dff; --action-hover: #045ede; --focus: #056dff;
  --success: #1d6f43; --success-soft: #f3faf5; --warning: #855600; --warning-soft: #fffaef;
  --danger: #b3261e; --danger-soft: #fdf1f0; --on-danger: #ffffff;
  --code-command: #624197; --code-brace: #393939; --code-math: #8a3d6b; --code-comment: #666666;
  --paper: #fff; --canvas: var(--bg-strong);
  --link: var(--text); --selected: var(--bg-strong); --on-action: #ffffff;
  --progress: #056dff; --action-edge: #056dff;
  --space-1: 0.25rem; --space-2: 0.5rem; --space-3: 0.75rem; --space-4: 1rem; --space-5: 1.5rem; --space-6: 2rem; --space-7: 3rem;
  --font-xs: 0.75rem; --font-sm: 0.875rem; --font-md: 1rem; --font-lg: 1.125rem; --font-xl: 1.5rem; --font-figure: 2rem;
  --radius: 0.5rem; --radius-lg: 0.75rem;
  --border: 1px solid var(--line); --border-control: 1px solid var(--line-control);
  --shadow-control: 0 1px 2px rgb(0 0 0 / 0.06);
  --shadow-overlay: 0 2px 4px rgb(0 0 0 / 0.12);
  --focus-ring: 2px solid var(--focus); --focus-offset: 2px;
  --control: 2.25rem; --header: 3.5rem; --shell: 72rem; --wide: 105.5rem; --gutter: 1.25rem;
  --font-ui: "Inter Variable", Inter, "Inter Web", var(--regional-ui-font, ui-sans-serif), system-ui, sans-serif;
  --font-code: ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", var(--regional-ui-font, monospace), monospace;
}
:root:lang(ja) { --regional-ui-font: "Noto Sans JP", "Noto Sans CJK JP", "Noto Sans JP Web"; }
@media (prefers-color-scheme: dark) { :root:where(:not([data-theme="light"])) {
  --bg: #0f0f0f; --bg-subtle: #080808; --bg-strong: #262626;
  --text: #f5f5f5; --text-muted: #a1a1a1; --line: #2b2b2b; --line-control: #737373;
  --action: #045ede; --action-hover: #034fbf; --focus: #579aff;
  --success: #7cc79a; --success-soft: #142219; --warning: #e2b65f; --warning-soft: #262014;
  --danger: #f3a199; --danger-soft: #2b1919; --on-danger: #35100d;
  --code-command: #d2b4f5; --code-brace: #d4d4d4; --code-math: #e6a3c8; --code-comment: #a1a1a1;
} }
:root[data-theme="dark"] { color-scheme: dark;
  --bg: #0f0f0f; --bg-subtle: #080808; --bg-strong: #262626;
  --text: #f5f5f5; --text-muted: #a1a1a1; --line: #2b2b2b; --line-control: #737373;
  --action: #045ede; --action-hover: #034fbf; --focus: #579aff;
  --success: #7cc79a; --success-soft: #142219; --warning: #e2b65f; --warning-soft: #262014;
  --danger: #f3a199; --danger-soft: #2b1919; --on-danger: #35100d;
  --code-command: #d2b4f5; --code-brace: #d4d4d4; --code-math: #e6a3c8; --code-comment: #a1a1a1;
}
:root[data-theme="light"] { color-scheme: light; }
@media (prefers-contrast: more) {
  :root, :root[data-theme] {
    --text-muted: var(--text); --line: var(--text); --line-control: var(--text);
    --action-edge: var(--text); --focus-ring: 3px solid var(--text);
    --code-command: var(--text); --code-brace: var(--text); --code-comment: var(--text); --code-math: var(--text);
  }
}
@media (forced-colors: active) { :root, :root[data-theme] { --focus-ring: 2px solid Highlight; } }
/* Touch devices and narrow screens keep 44px targets. */
@media (any-pointer: coarse), (max-width: 720px) { :root { --control: 2.75rem; --header: 3.25rem; } }
@media (max-width: 720px) { :root { --gutter: 1rem; } }
:root:lang(zh-CN) { --regional-ui-font: "Noto Sans SC", "Noto Sans CJK SC", "Noto Sans SC Web"; }
:root:lang(ko) { --regional-ui-font: "Noto Sans KR", "Noto Sans CJK KR", "Noto Sans KR Web"; }


*, *::before, *::after { box-sizing: border-box; }
html { background: var(--bg); color: var(--text); font-family: var(--font-ui); -webkit-text-size-adjust: 100%; scroll-padding-block: calc(var(--header) + 1rem) 1rem; }
body { background: var(--bg); margin: 0; min-block-size: 100svh; font: 400 var(--font-md)/1.6 var(--font-ui); overflow-wrap: anywhere; }
[hidden] { display: none !important; }
h1, h2, h3, p, dl, dd, ul, ol, pre, figure { margin: 0; }
ul[class], ol[class] { padding: 0; list-style: none; }
h1 { font-size: var(--font-xl); font-weight: 600; line-height: 1.35; }
h2 { font-size: var(--font-lg); font-weight: 600; line-height: 1.4; }
h3 { font-size: var(--font-md); font-weight: 600; }
a { color: var(--link); text-decoration-line: underline; text-underline-offset: 0.2em; text-decoration-thickness: 1px; }
a:hover { text-decoration-thickness: 2px; }
code, pre, .mono { font-family: var(--font-code); font-size: var(--font-sm); }
strong, b { font-weight: 500; }
h4, h5, h6 { font-weight: 600; }
input { accent-color: var(--text); }
progress { accent-color: var(--progress); }
@media (forced-colors: active) { input, progress { accent-color: auto; } }
small { font-size: var(--font-sm); }
@media (forced-colors: active), (prefers-contrast: more) {
  :where(a[aria-current],button[aria-current],button[aria-pressed=true],tr:has(input:checked)):not(:focus-visible) { outline: 1px solid currentColor; outline-offset: -2px; }
}
/* Lucide icons. The line is 1.5px wide at every size. */
svg.i { inline-size: 1.125rem; block-size: 1.125rem; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
svg.i * { vector-effect: non-scaling-stroke; }
@media (prefers-reduced-motion: no-preference) { .lucide-loader-circle { animation: turn 1s linear infinite; } }
@keyframes turn { to { transform: rotate(1turn); } }
:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); border-radius: var(--radius); }
.muted { color: var(--text-muted); }
.small { font-size: var(--font-sm); }
.nowrap { white-space: nowrap; }
.num { font-variant-numeric: tabular-nums; }
.sr { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.skip-link { position: absolute; z-index: 50; inset-block-start: 0.5rem; inset-inline-start: 0.75rem; padding: 0.5rem 0.875rem; background: var(--text); color: var(--bg); border-radius: var(--radius); transform: translateY(-200%); }
.skip-link:focus { transform: none; color: var(--bg); }


::selection { background: var(--text); color: var(--bg); }
main, section, article, fieldset, .card, .stack, .form-grid > *, .grid > *, label { min-inline-size:0; }
img, svg, video, button, .button, pre { max-inline-size:100%; }
time, td { font-variant-numeric: tabular-nums; }
pre { overflow:auto; padding:var(--space-3); border-radius:var(--radius); background:var(--bg-subtle); }
.job-technical code { white-space: pre-wrap; display:block; }
.touch { display: none; }
@media (hover: none), (max-width: 720px) { .touch { display: inline; } .mouse { display: none; } }
main :where(td, ul > li, dd) > a:only-child:where(:not(.btn,.button,.item)) { display:inline-flex; align-items:center; min-block-size:1.5rem; }
@media(any-pointer:coarse),(max-width:720px){
 main :where(td, ul > li, dd) > a:only-child:where(:not(.btn,.button,.item)) { min-block-size:var(--control); min-inline-size:var(--control); }
 td > input[type=checkbox]{width:var(--control);height:var(--control);}
}


/* Buttons */
:is(.btn, .button, button:where(:not(.item, .seg button))) { display: inline-flex; align-items: center; justify-content: center; gap: 0.375rem; min-block-size: var(--control); min-inline-size: var(--control); padding: 0.25rem 0.875rem; border: var(--border-control); border-radius: var(--radius); background: var(--bg); color: var(--text); box-shadow: var(--shadow-control); font: 500 var(--font-sm)/1.35 var(--font-ui); text-align: center; text-decoration: none; cursor: pointer; }
:is(.btn, .button, button:where(:not(.item, .seg button))):hover { background: var(--bg-subtle); }
:is(.btn, .button, button:where(:not(.item, .seg button))).primary { background: var(--action); border-color: var(--action-edge); color: var(--on-action); }
:is(.btn, .button, button:where(:not(.item, .seg button))).primary:where(:hover) { background: var(--action-hover); }
:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost) { border-color: transparent; background: transparent; box-shadow: none; }
:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost):hover { background: var(--bg-strong); }

:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost):where(:not(.icon, [data-icon], :has(svg))) { text-decoration: underline; text-underline-offset: 0.2em; }
:is(.btn, .button, button).danger:where(:enabled, a) { color: var(--danger); }
dialog button.danger.solid:enabled { background: var(--danger); border-color: var(--danger); color: var(--on-danger); }
:is(.btn, .button, button:where(:not(.item, .seg button))).icon { padding: 0; inline-size: var(--control); }
:is(.btn, .button, button:where(:not(.item, .seg button))):disabled { color: var(--text-muted); border-style: dashed; border-color: var(--line-control); background: transparent; box-shadow: none; cursor: not-allowed; }
:is(.btn, .button, button:where(:not(.item, .seg button))):is(.quiet,.ghost):disabled { border-color: transparent; text-decoration: none; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }


.actions-group { display:flex; flex-wrap:wrap; gap:var(--space-2); align-items:center; }
.actions > details:not(.menu) { flex:1 1 100%; }


/* Fields */
/* The input keeps its own end space for a password manager. */
.secret-field { display:grid; grid-template-columns:minmax(0,1fr) auto; min-inline-size:0; max-inline-size:28rem; border:var(--border-control); border-radius:var(--radius); background:var(--bg); }
.secret-field > :is(input,textarea) { min-inline-size:0; border:0; }
.secret-field > input { padding-inline-end:2rem; }
.secret-field > input::-ms-reveal { display:none; }
.secret-field > button.icon { min-inline-size:max(44px,var(--control)); min-block-size:max(44px,var(--control)); align-self:center; }
.secret-field > :focus-visible { outline:var(--focus-ring); outline-offset:-2px; }
textarea.masked-key { -webkit-text-security:disc; }
@supports not (-webkit-text-security:disc) {
 textarea.masked-key, textarea.masked-key::selection { forced-color-adjust:none; color:transparent; caret-color:var(--text); }
}

.field { display: grid; gap: 0.25rem; min-inline-size: 0; }
.field > span, .field > label { font-size: var(--font-sm); font-weight: 500; }
.field > small { color: var(--text-muted); font-size: var(--font-sm); }
:where(.input, select, textarea, input:not([type=checkbox],[type=radio])) { inline-size: 100%; min-block-size: var(--control); padding: 0.25rem 0.625rem; border: var(--border-control); border-radius: var(--radius); background: var(--bg); color: var(--text); font: 400 var(--font-md)/1.5 var(--font-ui); }

:is(input, textarea)::placeholder { color: var(--text-muted); opacity: 1; }
.check { display: flex; gap: 0.625rem; align-items: flex-start; min-block-size: 1.75rem; padding-block: 0.125rem; cursor: pointer; }
.check input { inline-size: 1.0625rem; block-size: 1.0625rem; margin: 0.25rem 0 0; flex: none; }
@media (any-pointer: coarse), (max-width: 720px) { .input { font-size: 1rem; } .check { min-block-size: 2.75rem; align-items: center; } .check input { margin: 0; } }


label { display:grid; gap:var(--space-1); font-size:var(--font-sm); }
label :is(select,textarea,input) { font-size:var(--font-md); }
:where(main) :is(input,select,textarea) { min-inline-size:0; max-inline-size:28rem; }
input:disabled, select:disabled, textarea:disabled { background:var(--bg-subtle); color:var(--text-muted); border-style:dashed; cursor:not-allowed; }
input[type=file]::file-selector-button { font: inherit; font-weight:500; box-shadow:var(--shadow-control); min-height:var(--control); margin-inline-end:var(--space-2); padding:var(--space-1) var(--space-3); border:var(--border-control); border-radius:var(--radius); background:var(--bg); color:var(--text); cursor:pointer; }
input:is([type=checkbox],[type=radio]) { inline-size:1.125rem; block-size:1.125rem; flex:none; margin:0; }
label:has(> input:is([type=checkbox],[type=radio])) { display:flex; align-items:center; gap:var(--space-2); min-height:var(--control); cursor:pointer; }
.check > span { min-width:0; overflow-wrap:anywhere; }
.check > span > small { display:block; color:var(--text-muted); }
textarea { min-height:7rem; resize:vertical; }
fieldset { border:0; margin:0; padding:0; }
legend { font-weight:500; }
.inline-form, .filter-bar { display:flex; flex-wrap:wrap; align-items:end; gap:var(--space-2); }
:is(.inline-form, .filter-bar) > :is(input,select,label) { flex:1 1 14rem; max-inline-size:28rem; }
.form-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr)); gap:var(--space-4); align-items:end; }
.form-grid .wide { grid-column:1/-1; }
.png-size fieldset { display:flex; flex-wrap:wrap; align-items:end; gap:var(--space-2); margin-block-start:var(--space-3); }
.png-size fieldset > label { flex:1 1 12rem; }
@media (forced-colors:active) { select { appearance:auto; background-image:none; } }

header button#close {margin-inline-start:auto}
header details.menu > summary {text-decoration:underline;text-underline-offset:.2em}
header details.menu {position:relative;margin:0; margin-inline-start:.25rem; font-weight:400}
header details.menu > div {position:absolute;z-index:5;inset-inline-end:0;top:100%;width:min(21rem,100vw - 2rem);background:var(--bg);box-shadow:var(--shadow-overlay);padding:1rem;border-radius:var(--radius-lg);border:var(--border)}
header details.menu.start > div{inset-inline-start:0;inset-inline-end:auto}
header .seg {display:flex;gap:.25rem;flex-wrap:wrap}
header .seg button {flex:1;min-height:var(--control);padding:.25rem .5rem;border:var(--border-control);border-radius:var(--radius);background:var(--bg);color:var(--text);font:500 var(--font-sm)/1.35 var(--font-ui);cursor:pointer}
header .seg button:hover {background:var(--bg-subtle)}
header .seg button[aria-pressed=true] {border-color:var(--text);background:var(--selected);text-decoration:underline}
header { display:flex; align-items:center; justify-content:space-between; gap:.5rem; min-block-size:var(--header); border-bottom:var(--border); padding-inline:var(--gutter); font-weight:600 }
main { width:min(100%,49rem); margin:auto; padding:2rem var(--gutter) 5rem }
main > * + *, section > * + *, form > * + * { margin-block-start:1rem }
section { margin-block-start:2.25rem }
label { max-width:28rem; font-weight:500; margin-block-start:.75rem }
#controls label + :is(input,select,.secret-field) { margin-block-start:var(--space-1); max-inline-size:min(28rem,100%); width:100% }
#controls label + :is(input,select) {display:block}
#legacy p + button {margin-block-start:var(--space-3)}
input,select,textarea { min-width:0; max-width:100%; font:400 1rem/1.5 var(--font-ui) }
label > input[type=checkbox] { order:-1 }
label:has(input[type=checkbox]),label:has(input[type=radio]) { display:flex; align-items:center; gap:.5rem; min-height:var(--control); cursor:pointer }
summary { color:var(--text); min-block-size:var(--control); cursor:pointer; align-content:center }
summary:hover { text-decoration:underline }
small,dt { color:var(--text-muted) }
dl { display:grid; grid-template-columns:minmax(7rem,1fr) minmax(0,2fr); gap:.5rem 1rem }
@media(max-width:540px){dl { grid-template-columns:minmax(0,1fr); gap:.25rem } dd + dt { margin-top:.5rem }}

/* Dialog */
dialog { inline-size: min(28rem, calc(100% - 2rem)); max-block-size: calc(100dvh - 2rem); overflow: auto; padding: 1.25rem; border: var(--border); border-radius: var(--radius-lg); background: var(--bg); color: var(--text); box-shadow: var(--shadow-overlay); }
dialog::backdrop { background: rgb(0 0 0 / 0.4); }
/* The column never grows with its content, so only a code box scrolls sideways. */
dialog form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; }
dialog .foot { display: flex; justify-content: flex-end; gap: 0.5rem; }
dialog fieldset { display: grid; gap: 0.75rem; margin: 0; padding: 0; border: 0; }
dialog legend { padding: 0; margin-block-end: 0.5rem; font-size: var(--font-sm); font-weight: 500; float: inline-start; inline-size: 100%; }
dialog .inline { display: flex; align-items: end; gap: 0.5rem; } dialog .inline .field { flex: 1; }


body:has(dialog[open]) { overflow:hidden; }
dialog :focus-visible { scroll-margin-block:1rem; }
dialog.wide { inline-size:min(54rem,100% - 2rem); }
.dialog-heading,.dialog-actions { display:flex; align-items:flex-start; gap:var(--space-2); }
.dialog-heading { margin-block-end:var(--space-3); }
.dialog-heading h2 { flex:1; }
.dialog-actions { flex-wrap:wrap; justify-content:flex-end; margin-block-start:var(--space-3); }
.dialog-description { color:var(--text-muted); margin-block-end:var(--space-3); }
.dialog-fields { align-items:start; }
.dialog-json { max-height:65vh; }
.credential { user-select:all; padding:var(--space-3); border-radius:var(--radius); background:var(--bg-subtle); }
.admin-dialog[data-busy=true] .dialog-close { visibility:hidden; }

fieldset { border:none; padding:0; margin:0; min-width:0 }
section > h2 { margin-bottom:.75rem }
main:has(#steps:not([hidden])) { max-width:49rem }
#steps { display:flex; flex-wrap:wrap; gap:.5rem 1.5rem; padding:0; list-style-position:inside; color:var(--text-muted); font-size:var(--font-sm) }
#steps [aria-current] { color:var(--text); font-weight:500 }
#steps li { list-style:decimal inside }
#steps + p, #scope, .setting small, .help { color:var(--text-muted); font-size:var(--font-sm) }
#status:empty,.empty:empty {display:none}
.setting, .setting-warning, details, #summary p { margin-block:.75rem }
.setting small { display:block; margin-top:.25rem; max-width:46rem }
.setting-warning,.bad,[aria-invalid=true]+small { background:var(--danger-soft); color:var(--text); border:var(--border); border-radius:var(--radius); padding:var(--space-2) }
.setting-warning { background:var(--warning-soft) }
[data-icon=failure] svg {color:var(--danger)}
[aria-invalid=true] { border-color:var(--danger) }
[data-icon=success] svg {color:var(--success)}
[data-icon=warning] svg {color:var(--warning)}
[data-icon] {display:flex; align-items:start; gap:.5rem}
[data-icon] > svg.i { inline-size:var(--status-icon,1.125rem); block-size:var(--status-icon,1.125rem); margin-block-start:calc((1lh - var(--status-icon,1.125rem))/2) }
.stale [data-icon] svg {color:var(--text-muted)}
.lead { --status-icon:1.5rem; font-size:var(--font-lg);font-weight:600 }
.setting input:disabled { color:var(--text-muted) }
pre { max-height:22rem; white-space:pre-wrap }
table { width:100%; border-collapse:collapse; font-size:var(--font-sm) }
td,th,.line { text-align:start; border-bottom:var(--border); padding:.75rem 0 }
th { color:var(--text-muted); font-weight:500 }
td+td,th+th { padding-inline-start:1rem }
.line { display:flex; align-items:center; gap:1rem; justify-content:space-between }
.line button {flex-shrink:0;max-width:45%}
.line small { display:block }
summary {display:flex;align-items:center;gap:.375rem; list-style:none;}
summary::-webkit-details-marker {display:none}
summary svg { width:18px;height:18px;stroke-width:1.5;flex:none;vertical-align:middle }
summary svg * {vector-effect:non-scaling-stroke}
details[open] > summary svg {transform:rotate(90deg)}
.livebar { position:sticky;bottom:1rem;background:var(--bg);box-shadow:var(--shadow-overlay);border-radius:var(--radius);padding:.75rem;max-height:40vh;overflow:auto }
.cmd {display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;margin-block:.5rem}
.cmd code {flex:1 1 16rem;min-width:0;overflow:auto;overflow-wrap:normal;user-select:all;padding:.5rem .75rem;border:var(--border);background:var(--bg-subtle);border-radius:var(--radius)}
#limits > details {border-bottom:var(--border);padding-bottom:.75rem}
#limits summary {font-size:var(--font-lg);font-weight:600;color:var(--text)}
#limits summary small {margin-inline-start:auto;max-inline-size:45%;overflow-wrap:break-word;font-weight:400;text-align:end}
@media(max-width:24rem){
 #limits summary {display:grid;grid-template-columns:auto minmax(0,1fr);row-gap:0}
 #limits summary small {grid-column:2;margin-inline-start:0;max-inline-size:none;text-align:start}
}
#limits .setting:not([hidden]) {display:grid;align-items:start;gap:.375rem;margin-block:1.25rem}
#limits label {margin:0}
#limits .setting small {margin-block:0}
#limits summary svg {transform:none}
#limits details[open] > summary svg {transform:rotate(90deg)}
#settings .actions,#confirmation .actions {justify-content:flex-end}
#checks [data-icon] {display:grid;grid-template-columns:auto minmax(0,1fr) minmax(0,1fr);padding-block:.5rem;border-bottom:var(--border)}
#readings dd,.line small {white-space:pre-line}
#home {margin-inline-start:-.5rem; padding-inline-start:.5rem; text-align:start}
#backup-plan, #decision #impact > p {white-space:pre-line}
#backup-preview, #legacy button {margin-block-start:var(--space-2)}
:is(#outcome, #issues, #problem, .terms) > a {display:inline-flex; align-items:center; min-block-size:var(--control); min-inline-size:var(--control)}
#issues button + a {margin-inline-start:var(--space-2)}
#impact dl + p {margin-block-start:var(--space-3)}
@media(min-width:541px){#impact dl {grid-template-columns:fit-content(50%) minmax(0,1fr)}}
.setting > .terms {margin-block-start:var(--space-2)}
#tools .ticket-key {display:flex; align-items:center; gap:var(--space-3)}
#tools .ticket-key span {min-width:0; overflow-wrap:anywhere}
#tools > dl + dl {margin-block-start:1.5rem}
#summary .actions {justify-content:flex-start}
#authentication-metadata small {display:block; color:var(--text-muted)}
#inventory li > span > small {display:none}
.attributes {display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) minmax(0,2fr);gap:.75rem;padding:0;list-style:none}
.attributes > li {display:grid;grid-template-columns:subgrid;grid-column:1/-1;row-gap:.25rem}
.attributes dl {grid-template-columns:repeat(2,minmax(0,1fr))}
@media(max-width:720px){
 .attributes > li,.attributes dl {grid-template-columns:minmax(0,1fr)}
 #inventory li > span > small {display:inline}
 #checks [data-icon] {grid-template-columns:auto minmax(0,1fr)}
 #checks [data-icon] span {grid-column:2}
}
#issues p {margin-block:.5rem}
#issues p:first-child {font-weight:600}
.sr{position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip-path:inset(50%)}
#settings .actions,#summary+button {margin-top:1.5rem}
#summary dl {margin-block:1rem}
@media(max-width:720px){main{padding-block-start:1rem}.actions button{flex:1 1 auto}header{flex-wrap:wrap;gap:var(--space-1)}
header details.menu > summary,header button#close {font-size:var(--font-sm)}
header button#close {padding-inline:var(--space-2);min-inline-size:var(--control)}}
`;

export const setupScript = readFileSync(
  new URL(
    "../../packages/setup-web/dist/browser-assets/server-setup.js",
    import.meta.url,
  ),
  "utf8",
);
