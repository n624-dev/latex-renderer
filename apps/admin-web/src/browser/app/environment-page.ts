import type { PackageCheck } from "@latex-renderer/contracts/renderer-mcp-definitions";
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
  let searchFailed = false;
  const clearSearchError = () => {
    if (searchFailed) document.querySelector("#app-error")?.replaceChildren();
    searchFailed = false;
  };
  const clearSearch = () => {
    latest++;
    output.replaceChildren();
    clearSearchError();
  };
  term.oninput = clearSearch;
  kind.onchange = () => {
    clearSearch();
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
  form.onsubmit = (event) => {
    event.preventDefault();
    clearSearch();
    const search = latest,
      query = term.value;
    const url = `/app/api/v1/environment/${kind.value}/search?query=${encodeURIComponent(query)}`;
    const matches = new Set<string>();
    output.textContent = appMessage("loading");
    const load = async (cursor?: string) => {
      try {
        const result = (await json(
          fetcher,
          url + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
        )) as SearchPage;
        if (latest !== search) return;
        for (const name of result.matches) matches.add(name);
        output.innerHTML = searchResults(query, result, matches);
        const more = output.querySelector("button");
        if (more && result.nextCursor) {
          const next = result.nextCursor;
          more.onclick = () => {
            more.disabled = true;
            clearSearchError();
            void load(next);
          };
        }
      } catch (error) {
        if (latest !== search) return;
        if (!cursor) output.replaceChildren();
        const more = output.querySelector("button");
        if (more) more.disabled = false;
        showError(error);
        searchFailed = true;
      }
    };
    void load();
  };
}

type SearchPage = {
  state?: "not_checked";
  check?: PackageCheck;
  matches: string[];
  suggestedName?: string;
  nextCursor?: string | null;
};

function searchResults(query: string, page: SearchPage, matches: Set<string>) {
  const { check, nextCursor } = page;
  const processing = check?.externalProcessing;
  const shown = new Set<string>();
  let answer = "";
  let partial = !!nextCursor;
  if (page.state === "not_checked" || check?.state === "not_checked") {
    answer = `<p class="muted">${m("inventoryUnavailable")}</p>`;
  } else if (
    check?.kind &&
    (check.available || check.reason === "wrong_kind")
  ) {
    const name = check.name.replace(/\.(?:cls|sty)$/, "");
    shown.add(name);
    for (const kind of ["class", "package"] as const) {
      if (check.kind !== "both" && check.kind !== kind) continue;
      if (
        check.available &&
        check.name.endsWith(kind === "class" ? ".sty" : ".cls")
      )
        continue;
      const command = kind === "class" ? "\\documentclass" : "\\usepackage";
      const label =
        check.reason === "wrong_kind"
          ? m(kind === "class" ? "wrongKindClass" : "wrongKindPackage", {
              file: query,
              name,
            })
          : kind === "package" && processing?.state === "depends_on_use"
            ? m("packageInstalled", { name })
            : m(kind === "class" ? "classAvailable" : "packageAvailable", {
                name,
              });
      answer += `<p><strong>${label}</strong><br><code>${command}{${escape(name)}}</code></p>`;
    }
  } else if (check?.reason === "distribution_only") {
    answer = `<p>${m("distributionOnly", { name: query })}</p>`;
    for (const name of check.provides ?? []) shown.add(name);
    if (shown.size)
      answer += `<p>${m("loadableNames")}</p><p class="mono">${[...shown].map(escape).join(", ")}</p>`;
    if (check.providesTruncated)
      answer += `<p class="muted">${m("loadableNamesTruncated")} ${m("searchHint")}</p>`;
  } else {
    const suggestion = page.suggestedName ?? check?.suggestedName;
    const names = check?.suggestedNames ?? (suggestion ? [suggestion] : []);
    if (names.length) {
      answer = `<p>${m("packageSpelling", { name: query, spelling: names.join(", ") })}</p>`;
      for (const name of names) shown.add(name);
      partial ||= !!check?.suggestionsTruncated;
    }
  }
  if (processing?.state === "depends_on_use")
    answer += `<p class="notice warning">${m(processing.requires === "shell_escape" ? "packageShell" : "packageProgram")}</p>`;
  const rest = [...matches].filter((name) => !shown.has(name));
  if (rest.length)
    answer += `<ul class="files mono">${rest.map((name) => `<li>${escape(name)}</li>`).join("")}</ul>`;
  if (partial) answer += `<p class="muted">${m("partialMatches")}</p>`;
  if (nextCursor)
    answer += `<button type="button" class="btn">${m("moreResults")}</button>`;
  return (
    answer ||
    `<p><strong>${m("fileMissing", { file: query })}</strong></p><p class="muted small">${m("searchHint")}</p>`
  );
}
