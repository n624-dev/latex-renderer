import { formatEngine } from "../format.js";
import { type Fetcher, json } from "./api.js";
import { showError, showInitialLoadError } from "./errors.js";
import { escape } from "./html.js";
import { appLanguage, appMessage } from "./messages.js";

export function installEnvironment(fetcher: Fetcher) {
  const summary = document.querySelector<HTMLElement>(
    "#app-environment-summary",
  );
  if (!summary) return;
  void json(fetcher, "/app/api/v1/environment")
    .then((raw) => {
      const value = raw as {
        texliveVersion: string;
        engines: string[];
        engineOutputs?: Array<{
          engine: string;
          pdf: boolean;
          svg: boolean;
          placement: boolean;
        }>;
        shellEscape: boolean;
        networkAccess: boolean;
      };
      summary.innerHTML = `<h2>${escape(appMessage("currentEnvironment"))}</h2><dl class="details"><dt>TeX Live</dt><dd>${escape(value.texliveVersion)}</dd><dt>${escape(appMessage("engines"))}</dt><dd>${escape(value.engines.map(formatEngine).join(", "))}</dd><dt>${escape(appMessage("shellEscape"))}</dt><dd>${escape(appMessage(value.shellEscape ? "enabled" : "disabled"))}</dd><dt>${escape(appMessage("networkAccess"))}</dt><dd>${escape(appMessage(value.networkAccess ? "enabled" : "disabled"))}</dd></dl>`;
      if (value.engineOutputs?.length) {
        const features = value.engineOutputs
          .map(
            ({ engine, pdf, svg, placement }) =>
              `<tr><th scope="row">${escape(formatEngine(engine))}</th>${[pdf, svg, placement].map((verified) => `<td>${escape(appMessage(verified ? "verified" : "unverified"))}</td>`).join("")}</tr>`,
          )
          .join("");
        summary.insertAdjacentHTML(
          "beforeend",
          `<div class="table-wrap"><table><caption>${escape(appMessage("verificationByEngine"))}</caption><thead><tr><th>${escape(appMessage("engines"))}</th><th>PDF</th><th>SVG</th><th>${escape(appMessage("svgPlacement"))}</th></tr></thead><tbody>${features}</tbody></table></div>`,
        );
      }
    })
    .catch((error: unknown) => showInitialLoadError(summary, error));
  for (const [kind, formId, outputId] of [
    ["packages", "#app-package-search", "#app-package-results"],
    ["fonts", "#app-font-search", "#app-font-results"],
  ] as const) {
    const form = document.querySelector<HTMLFormElement>(formId),
      output = document.querySelector<HTMLElement>(outputId);
    if (!form || !output) continue;
    let latestSearch = 0;
    form.onsubmit = (event) => {
      event.preventDefault();
      const search = ++latestSearch;
      output.textContent = "";
      const rawQuery = new FormData(form).get("query"),
        query = typeof rawQuery === "string" ? rawQuery : "";
      void json(
        fetcher,
        `/app/api/v1/environment/${kind}/search?query=${encodeURIComponent(query)}`,
      )
        .then((raw) => {
          if (search !== latestSearch) return;
          const value = raw as { matches: string[] };
          output.textContent = value.matches.length
            ? new Intl.ListFormat(appLanguage()).format(value.matches)
            : appMessage("noMatchingItems");
        })
        .catch((error: unknown) => {
          if (search === latestSearch) showError(error);
        });
    };
  }
}
