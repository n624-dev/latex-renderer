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

export function serverSetupHtml(locale) {
  const catalog = setupTexts(locale);
  const t = (key) => catalog[key];
  const messageData = JSON.stringify(catalog).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeSetupHtml(t("serverSettings"))}</title><link rel="stylesheet" href="/style.css">
<main><h1>${escapeSetupHtml(t("serverSettings"))}</h1>
<p id="scope">${escapeSetupHtml(t("setStorageAndTimeLimitsFor"))}</p>
<details><summary><span aria-hidden="true">${disclosureIcon}</span>${escapeSetupHtml(t("scopeOfChangesAndPrecautions"))}</summary><p>${escapeSetupHtml(t("theOsDockerUsersAndDisk"))}</p></details>
<p id="status" role="status" aria-live="polite">${escapeSetupHtml(t("connecting"))}</p>
<form id="settings"><fieldset disabled id="fields"><legend>${escapeSetupHtml(t("reviewCapacityTimeLimitsAndAuthentication"))}</legend>
<p id="origin"></p>
<section id="network-settings" hidden><h2>${escapeSetupHtml(t("network"))}</h2>
<div id="network-fields"></div></section>
<section id="authentication-settings" hidden><h2>${escapeSetupHtml(t("authentication"))}</h2>
<label>${escapeSetupHtml(t("signInMethod"))}<select id="setup-auth"><option value="password">${escapeSetupHtml(t("password"))}</option><option value="oidc">OIDC</option><option value="both">${escapeSetupHtml(t("passwordAndOidc"))}</option><option value="cloudflare-access">Cloudflare Access</option></select></label>
<div id="authentication-metadata"></div><div id="authentication-fields"></div></section>
<section id="runtime-settings"><h2>${escapeSetupHtml(t("runtime"))}</h2><div id="limits"></div></section>
<section id="idle-settings"><h2>${escapeSetupHtml(t("idle"))}</h2><div id="idle-fields"></div></section>
<section id="prepare-owner" hidden><h2>${escapeSetupHtml(t("prepareOwnerImpact"))}</h2>
<p id="prepare-prompt"></p>
<button type="button" id="cancel-prepare" hidden>${escapeSetupHtml(t("skipOwnerPreparation"))}</button>
<label>${escapeSetupHtml(t("prepareMethod"))}<select id="prepare-method"></select></label>
<label>${escapeSetupHtml(t("prepareOwnerId"))}<input id="prepare-id" autocomplete="off"></label>
<label>${escapeSetupHtml(t("secretOnly"))}<input id="prepare-secret-only" type="checkbox"></label>
<label>${escapeSetupHtml(t("ownerLoginName"))}<input id="prepare-login" autocomplete="off"></label>
<label>${escapeSetupHtml(t("ownerPassword"))}<input id="prepare-password" type="password" autocomplete="new-password"></label>
<label>${escapeSetupHtml(t("confirmPassword"))}<input id="prepare-confirm" type="password" autocomplete="new-password"></label>
<label>${escapeSetupHtml(t("exactProviderSubjectNotEmail"))}<input id="prepare-subject" autocomplete="off"></label>
<label>${escapeSetupHtml(t("oidcClientSecret"))}<input id="prepare-secret" type="password" autocomplete="off"></label>
</section>
<section id="initial" hidden><h2 id="credentials-heading">${escapeSetupHtml(t("administratorAndCredentials"))}</h2>
<p>${escapeSetupHtml(t("secretsAreExcludedFromTheReview"))}</p>
<label>${escapeSetupHtml(t("ownerDisplayName"))}<input id="owner-name" autocomplete="off"></label>
<label>${escapeSetupHtml(t("existingNonRootUserForUpdater"))}<input id="deployment-user" autocomplete="off"></label>
<label>${escapeSetupHtml(t("ownerEmailOptionalNeverUsedFor"))}<input id="owner-email" type="email" autocomplete="off"></label>
<label>${escapeSetupHtml(t("loginNameWhenUsingPasswordAuthentication"))}<input id="owner-login" autocomplete="off"></label>
<label>${escapeSetupHtml(t("ownerPassword"))}<input id="owner-password" type="password" autocomplete="new-password"></label>
<label>${escapeSetupHtml(t("confirmPassword"))}<input id="owner-confirm" type="password" autocomplete="new-password"></label>
<label>${escapeSetupHtml(t("exactIdpSubjectOidcOnlyOr"))}<input id="owner-subject" autocomplete="off"></label>
<label>${escapeSetupHtml(t("oidcClientSecret"))}<input id="oidc-secret" type="password" autocomplete="off"></label>
<label hidden>${escapeSetupHtml(t("customServerInvitationCodeOnlyIf"))}<input id="lan-invitation" type="password" autocomplete="off"></label>
<p id="reuse-tls" hidden>${escapeSetupHtml(t("reuseTlsHelp"))}</p>
<label>${escapeSetupHtml(t("certificatePem"))}<textarea id="tls-certificate" rows="4" spellcheck="false" autocomplete="off"></textarea></label>
<label>${escapeSetupHtml(t("privateKeyPem"))}<textarea id="tls-key" rows="4" spellcheck="false" autocomplete="off"></textarea></label>
</section>
<button type="submit">${escapeSetupHtml(t("reviewSettings"))}</button></fieldset></form>
<section id="confirmation" hidden><h2>${escapeSetupHtml(t("reviewBeforeApplying"))}</h2>
<div id="summary"></div><button type="button" id="optional-prepare" hidden>${escapeSetupHtml(t("optionalOwnerPreparation"))}</button><button id="apply" type="button">${escapeSetupHtml(t("applyTheseSettings"))}</button></section>
<button id="close" type="button">${escapeSetupHtml(t("exitAndDiscardUnappliedChanges"))}</button>
<section id="backup-retention" hidden>
<h2>${escapeSetupHtml(t("initialBackupRetention"))}</h2>
<p>${escapeSetupHtml(t("initialBackupRetentionHelp"))}</p>
<output id="backup-information" aria-live="polite"></output>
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
<button id="backup-refresh" type="button">${escapeSetupHtml(t("refreshBackup"))}</button>
<button id="backup-confirm" type="button" hidden>${escapeSetupHtml(t("backupConfirm"))}</button>
</section>
<section id="chatgpt-setup" hidden>
  <h2>${escapeSetupHtml(t("optionalChatGptConnection"))}</h2>
  <p>${escapeSetupHtml(t("enableChatGptFromTerminal"))} <code>sudo n624-latex server ai --connect GATEWAY_HTTPS_ORIGIN</code></p>
  <button id="skip-chatgpt" type="button">${escapeSetupHtml(t("skipChatGptConnection"))}</button>
</section>
<button id="recover" type="button" hidden>${escapeSetupHtml(t("recoverInterruptedSetup"))}</button>
</main><script type="application/json" id="setup-messages">${messageData}</script><script src="/script.js" defer></script></html>`;
}

export const setupStyle = `
:root { font-family:system-ui,sans-serif; color-scheme:light dark; line-height:1.6; accent-color:var(--accent);
  --page:#f5f5f5; --surface:#ffffff; --text:#1a1a1a; --border:#808080; --accent:#262626; --on-accent:#ffffff; }
@media(prefers-color-scheme:dark) { :root { --page:#111111; --surface:#1b1b1b; --text:#f5f5f5; --border:#737373; --accent:#ededed; --on-accent:#171717; } }
* { box-sizing:border-box; }
[hidden] { display:none !important; }
::selection { background:var(--accent); color:var(--on-accent); }
body { margin:0; background:var(--page); color:var(--text); overflow-wrap:anywhere; }
main { max-width:56rem; margin:auto; padding:clamp(.75rem,3vw,2rem); }
h1,h2 { line-height:1.25; text-wrap:balance; }
fieldset,section { min-width:0; margin:1rem 0; border:1px solid var(--border); border-radius:.8rem; background:var(--surface); padding:clamp(.65rem,2vw,1.25rem); }
legend { padding:0 .4rem; font-weight:700; }
label { display:grid; gap:.4rem; margin:.85rem 0; min-width:0; }
input,textarea,select,button { font:inherit; font-size:max(1rem,16px); min-width:0; max-width:100%; }
input,textarea,select { width:100%; min-height:44px; padding:.65rem; color:var(--text); background:var(--page); border:1px solid var(--border); border-radius:.45rem; }
input:disabled,textarea:disabled,select:disabled { opacity:.65; }
summary { list-style:none; }
summary::-webkit-details-marker { display:none }
summary svg { width:18px; height:18px; vertical-align:middle; stroke-width:1.5; }
summary svg * { vector-effect:non-scaling-stroke; }
details[open] > summary svg { transform:rotate(90deg); }
summary { padding:.65rem 0; min-height:44px; cursor:pointer; }
dl { display:grid; grid-template-columns:minmax(6rem,1fr) minmax(0,2fr); gap:.5rem 1rem; } dd { margin:0; }
input[type=checkbox] { width:1.25rem; height:1.25rem; min-height:0; accent-color:var(--accent); }
label:has(>input[type=checkbox]) { display:flex; align-items:center; min-height:44px; }
button { min-height:44px; min-width:44px; padding:.65rem 1rem; margin:.4rem 0; cursor:pointer; border:1px solid var(--accent); border-radius:.5rem; background:var(--accent); color:var(--on-accent); font-weight:650; }
button:disabled { cursor:wait; opacity:.55; }
:focus-visible { outline:3px solid var(--accent); outline-offset:3px; }
textarea { font-family:ui-monospace,monospace; }
#backup-deletions { white-space:pre-wrap; }
.setting { margin-block:1rem; }
.setting label { margin-bottom:.25rem; }
.setting p, #authentication-metadata p { margin:.25rem 0; }
.setting small, #authentication-metadata small { display:block; }
.setting-warning { border-inline-start:3px solid var(--border); padding-inline-start:.65rem; }
@media(max-width:600px) { button { width:100%; } }
`;

export const setupScript = readFileSync(
  new URL(
    "../../packages/setup-web/dist/browser-assets/server-setup.js",
    import.meta.url,
  ),
  "utf8",
);
