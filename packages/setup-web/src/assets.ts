import { disclosureIcon } from "./icons.js";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { clientSetupMessages } from "./messages.js";
import {
  setupDiagnosticCatalog,
  type ClientPackageManager,
} from "@latex-renderer/setup-core";

export const setupHtml = clientSetupHtml();

function escapeSetupHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function clientSetupHtml(
  packageManager?: ClientPackageManager,
  locale: DisplayLocale = "ja",
): string {
  const catalog = clientSetupMessages(locale);
  const t = (key: keyof typeof catalog) => catalog[key];
  const copy = escapeSetupHtml(
    JSON.stringify({
      messages: catalog,
      diagnostics: setupDiagnosticCatalog(locale),
    }),
  );
  return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="latex-renderer-setup-copy" content="${copy}">
  <title>${escapeSetupHtml(t("clientSettingsLatexRenderer"))}</title>
  <link rel="stylesheet" href="/assets/setup.css">
</head>
<body>
  <header>LaTeX Renderer
      <button id="close" class="quiet" type="button">${escapeSetupHtml(t("exitSetup"))}</button>
    </header><main><h1>${escapeSetupHtml(t("clientSettings"))}</h1>
    <p id="connection" class="notice">${escapeSetupHtml(t("startingASecureLocalSession"))}</p>
    <div id="controls" hidden><section>

      <div id="status-summary" role="status" aria-live="polite">${escapeSetupHtml(t("waiting"))}</div>
      <button id="refresh" type="button">${escapeSetupHtml(t("runDiagnosticsAgain"))}</button><details><summary><span aria-hidden="true">${disclosureIcon}</span>${escapeSetupHtml(t("detailedDiagnosticData"))}</summary><pre id="status"></pre></details>
    </section>
    <div>
      <section>
        <h2>${escapeSetupHtml(t("authentication"))}</h2>
        <p>${escapeSetupHtml(t("theKeyIsStoredSecurelyAnd"))}</p>
        <label for="api-key">${escapeSetupHtml(t("renderApiKey"))}</label>
        <input id="api-key" type="password" autocomplete="off" spellcheck="false" autocapitalize="none" autocorrect="off" placeholder="lrk_">
        <div class="actions"><button id="save-key" class="primary" type="button">${escapeSetupHtml(t("save"))}</button><button id="remove-key" class="quiet" type="button">${escapeSetupHtml(t("delete"))}</button></div><div id="legacy" hidden><p>${escapeSetupHtml(t("legacyRemains"))}</p><button id="remove-legacy" class="quiet" type="button">${escapeSetupHtml(t("deleteLegacy"))}</button></div>
      </section>
      <section>
        <h2>${escapeSetupHtml(t("aiIntegrations"))}</h2>
        ${
          packageManager === "apt"
            ? `<p>${escapeSetupHtml(t("registerLocalMcpManuallyForApt"))}</p>`
            : `
        <p>${escapeSetupHtml(t("onlyTheSelectedIntegrationsAreConfigured"))}</p>
        <label for="skill-target">${escapeSetupHtml(t("skill"))}</label>
        <select id="skill-target"><option value="both">Codex + Claude</option><option value="codex">Codex</option><option value="claude">Claude</option><option value="none">${escapeSetupHtml(t("doNotConfigure"))}</option></select>
        <label for="mcp-target">MCP</label>
        <select id="mcp-target"><option value="both">Codex + Claude</option><option value="codex">Codex</option><option value="claude">Claude</option><option value="none">${escapeSetupHtml(t("doNotConfigure"))}</option></select>
        <div class="actions"><button id="repair" type="button">${escapeSetupHtml(t(packageManager ? "configureIntegrations" : "repairAndIntegrate"))}</button>${packageManager ? "" : `<button id="update" class="quiet" type="button">${escapeSetupHtml(t("clientUpdate"))}</button>`}</div>
        `
        }
      ${packageManager ? `<p class="help">${escapeSetupHtml(t("packageUpdate"))}</p>` : ""}</section>
    </div>
    <section>
      <div><h2>${escapeSetupHtml(t("sampleRender"))}</h2><p>${escapeSetupHtml(t("testTheFullPathFromAuthentication"))}</p></div>
      <div id="result-summary" role="status" aria-live="polite">${escapeSetupHtml(t("notRun"))}</div>
      <button id="sample" type="button">${escapeSetupHtml(t("run"))}</button><details id="result-details" hidden><summary><span aria-hidden="true">${disclosureIcon}</span>${escapeSetupHtml(t("detailedResultData"))}</summary><pre id="result"></pre></details>
    </section>
</div>
<dialog id="remove" closedby="any" aria-labelledby="remove-title"><form method="dialog"><h2 id="remove-title"></h2><p id="impact"></p><div class="dialog-actions"><button autofocus value="cancel">${escapeSetupHtml(t("cancel"))}</button><button id="confirm" class="danger solid" value="confirm"></button></div></form></dialog>
  </main>
  <script src="/assets/setup.js" defer></script>
</body>
</html>`;
}

export { setupTheme as setupCss } from "./theme.js";
// The CJS client build resolves this module to its embedded variant.
export { setupJavaScript } from "./setup-script.fs.js";
