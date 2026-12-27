import { required } from "../admin/view.js";
import { formatEngine } from "../format.js";
import { statusBadge } from "../status.js";
import { type Fetcher, json } from "./api.js";
import { showError } from "./errors.js";
import { escape, messageHtml as m } from "./html.js";
import { appMessage } from "./messages.js";
import { watchConversion, held } from "./conversion-refresh.js";

export function installEnvironment(fetcher: Fetcher) {
  const summary = document.querySelector<HTMLElement>(
      "#app-environment-summary",
    ),
    limits = document.querySelector<HTMLElement>("#app-limits"),
    form = document.querySelector<HTMLFormElement>("#app-environment-search"),
    output = document.querySelector<HTMLElement>("#app-environment-results");
  if (!summary || !limits || !form || !output) return;
  let latest = 0;
  const kind = required(form.querySelector("select"), "select"),
    term = required(form.querySelector("input"), "input");
  kind.onchange = () => {
    latest++;
    output.replaceChildren();
    term.placeholder = kind.value === "packages" ? "tikz" : "Harano Aji";
  };
  watchConversion(
    {
      mode: "return",
      event() {},
      sources: [
        {
          url: "/app/api/v1/environment",
          read: fetcher,
          change(raw) {
            const v = raw as {
              texliveVersion: string;
              engines: string[];
              engineOutputs?: {
                engine: string;
                pdf: boolean;
                svg: boolean;
                placement: boolean;
              }[];
              shellEscape: boolean;
              networkAccess: boolean;
            };
            // Replacing the table above a pressed button can move it before
            // pointerup and cancel the click. Let the refresh controller defer it.
            if (
              held(summary) ||
              held(limits) ||
              form.querySelector("button:active")
            )
              return false;
            const headers = ["PDF", "SVG", m("svgPlacement")];
            const rows = v.engines
              .map((engine) => {
                const flags = v.engineOutputs?.find((r) => r.engine === engine);
                return `<tr role="row"><th class="main" scope="row" role="rowheader">${escape(formatEngine(engine))}</th>${[flags?.pdf, flags?.svg, flags?.placement].map((verified, i) => `<td class="st" role="cell"><span class="phone-only small muted" aria-hidden="true">${headers[i]}</span>${statusBadge(verified ? "success" : "unconfirmed", appMessage(verified ? "verified" : "unverified"))}</td>`).join("")}</tr>`;
              })
              .join("");
            summary.innerHTML = `<table class="list engine-table" role="table" aria-label="${m("verificationByEngine")}"><thead role="rowgroup"><tr role="row">${[m("engine"), ...headers].map((h) => `<th scope="col" role="columnheader">${h}</th>`).join("")}</tr></thead><tbody role="rowgroup">${rows}</tbody></table><p class="under muted">${m("verifiedHere")}</p>`;
            const shell = v.shellEscape
              ? m("enabled")
              : `${m("shellEscapeDisabled")}<div class="small muted">${m("shellEscapePackages")}</div>`;
            required(limits.querySelector("dl"), "dl").innerHTML =
              `<dt>TeX Live</dt><dd>${escape(v.texliveVersion)}</dd><dt>${m("shellEscape")}</dt><dd>${shell}</dd><dt>${m("networkAccess")}</dt><dd>${m(v.networkAccess ? "enabled" : "disabled")}</dd>`;
            limits.hidden = false;
          },
        },
      ],
    },
    summary,
  );
  let searchFailed = false;
  form.onsubmit = (event) => {
    event.preventDefault();
    const search = ++latest,
      query = term.value;
    // Keep an error from loading the environment itself.
    if (searchFailed) document.querySelector("#app-error")?.replaceChildren();
    searchFailed = false;
    output.textContent = appMessage("loading");
    void json(
      fetcher,
      `/app/api/v1/environment/${kind.value}/search?query=${encodeURIComponent(query)}`,
    )
      .then((raw) => {
        if (search !== latest) return;
        const { matches } = raw as { matches: string[] };
        output.innerHTML = matches.length
          ? `<p>${escape(query)} <span class="small muted">${m(kind.value === "packages" ? "packages" : "fonts")} (${matches.length})</span></p><ul class="files mono">${matches.map((name) => `<li>${escape(name)}</li>`).join("")}</ul>`
          : `<p><strong>${m("fileMissing", { file: query })}</strong></p><p class="muted small">${m("searchHint")}</p>`;
      })
      .catch((error: unknown) => {
        if (search === latest) {
          output.replaceChildren();
          showError(error);
          searchFailed = true;
        }
      });
  };
}
