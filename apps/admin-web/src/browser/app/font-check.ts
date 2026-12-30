import { required } from "../admin/view.js";
import { fontChoice, fontsPath } from "../font-choice.js";
import { formatEngine } from "../format.js";
import { populateRenderEngines } from "../render/capabilities.js";
import { json, type Fetcher } from "./api.js";
import { fontFindings } from "./font-findings.js";
import { messageHtml as t } from "./html.js";
import { appMessage as msg } from "./messages.js";

type Source = {
  sourceId: string;
  paths: string[];
  render?: {
    engine: HTMLSelectElement;
    picker: HTMLDetailsElement;
    options: HTMLDetailsElement | null;
    fonts: ReturnType<typeof fontChoice>;
  };
};
type Revision = { projectId: string; revisionId: string; engine: string };

export type MountFontReview = (
  host: HTMLElement,
  read: () => unknown,
) => () => void;
export function fontCheck(
  fetcher: Fetcher,
  target: Source | Revision,
  mountReview?: MountFontReview,
) {
  const root = document.createElement("section");
  root.className = "stack font-check";
  root.innerHTML = `${"sourceId" in target ? `<h2>${t("checkFonts")}</h2>` : ""}<label class="field"><span>${t("fontSample")}</span><input maxlength="32" autocomplete="off" spellcheck="false"><small>${t("fontCoverage")}</small></label>
    <div class="actions"><button type="button" class="btn">${t("checkFonts")}</button></div>
    <div role="status" class="stack" aria-atomic="true"></div>`;
  const sample = required(root.querySelector("input"), "sample");
  const button = required(root.querySelector("button"), "check");
  const result = required(
    root.querySelector<HTMLElement>("[role=status]"),
    "findings",
  );
  let request: AbortController | undefined;
  let closeReview: (() => void) | undefined;
  function clear() {
    closeReview?.();
    closeReview = undefined;
    request?.abort();
    request = undefined;
    result.replaceChildren();
    button.removeAttribute("aria-disabled");
  }
  root.oninput = clear;
  root.onchange = (event) => {
    if (event.target !== sample) clear();
  };
  sample.onkeydown = (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      button.click();
    }
  };
  const listeners = new AbortController();
  const main = document.querySelector("main");
  const access = new MutationObserver(() => {
    clear();
    sample.value = "";
    button.disabled = !!main?.hasAttribute("data-readonly");
  });
  if (main)
    access.observe(main, {
      attributes: true,
      attributeFilter: ["data-readonly"],
    });
  function dispose() {
    clear();
    access.disconnect();
    listeners.abort();
    root.remove();
  }
  function field(key: "documentToConvert" | "engine") {
    const label = document.createElement("label");
    label.className = "field";
    const select = document.createElement("select");
    const caption = document.createElement("span");
    caption.textContent = msg(key);
    label.append(caption, select);
    const heading = root.querySelector("h2");
    if (heading) heading.after(label);
    else root.prepend(label);
    return select;
  }
  let input: () => { engine: string; body: object } | null;
  if ("sourceId" in target) {
    const { sourceId, paths, render } = target;
    const engine = render?.engine ?? field("engine");
    let fonts: ReturnType<typeof fontChoice>;
    if (render) {
      fonts = render.fonts;
      const { signal } = listeners;
      engine.addEventListener("change", clear, { signal });
      render.picker.addEventListener("change", clear, { signal });
    } else {
      engine.add(new Option(formatEngine("lualatex"), "lualatex"));
      const loadEngines = () => {
        engine.onfocus = null;
        void json(fetcher, "/app/api/v1/environment", {
          signal: listeners.signal,
        })
          .then((raw) => populateRenderEngines(engine, raw))
          .catch(() => {
            engine.onfocus = loadEngines;
          });
      };
      loadEngines();
      const picker = document.createElement("details");
      picker.innerHTML = `<summary>${t("extraFonts")}</summary>`;
      engine.parentElement?.after(picker);
      fonts = fontChoice(picker, engine, (url) => json(fetcher, url), msg);
    }
    const entry = field("documentToConvert");
    for (const path of paths) entry.add(new Option(path, path));
    if (paths.includes("main.tex")) entry.value = "main.tex";
    input = () => {
      const selection = fonts.selection();
      if (selection === null) {
        if (render?.options) render.options.open = true;
        render?.picker.querySelector<HTMLElement>("[role=status]")?.focus();
        return null;
      }
      return {
        engine: engine.value,
        body: {
          sourceId,
          entrypoint: entry.value,
          engine: engine.value,
          ...selection,
        },
      };
    };
  } else {
    const { projectId, revisionId, engine } = target;
    input = () => ({ engine, body: { projectId, revisionId } });
  }

  button.onclick = async () => {
    if (request || root.closest("[data-readonly],[data-changed]")) return;
    clear();
    const current = input();
    if (!current) return;
    const characters = sample.value;
    const body = JSON.stringify({
      ...current.body,
      diagnosis: characters ? { characters } : {},
    });
    if (characters.length > 32 || /[\uD800-\uDFFF]/u.test(characters)) {
      result.textContent = msg("fontSample");
      return;
    }
    request = new AbortController();
    const { signal } = request;
    const active = () =>
      !signal.aborted &&
      root.isConnected &&
      !root.closest("[data-readonly],[data-changed],dialog:not([open])");
    button.setAttribute("aria-disabled", "true");
    result.textContent = msg("loading");
    try {
      const raw = await json(fetcher, fontsPath + "/check", {
        method: "POST",
        body,
        signal,
      });
      if (!active()) return;
      try {
        result.innerHTML = fontFindings(raw, current.engine, characters);
        if (mountReview) {
          const dialog = root.closest("dialog");
          if (dialog)
            access.observe(dialog, {
              attributes: true,
              attributeFilter: ["data-changed", "open"],
            });
          closeReview = mountReview(result, () => {
            const latest = active() ? input() : null;
            if (
              !latest ||
              latest.engine !== current.engine ||
              sample.value !== characters ||
              JSON.stringify(latest.body) !== JSON.stringify(current.body)
            )
              return null;
            return JSON.parse(body) as unknown;
          });
        }
      } catch {
        result.textContent = msg("theServerReturnedAnInvalidResponse");
      }
    } catch (error) {
      if (!active()) return;
      const status = (error as { status?: number } | null)?.status;
      result.textContent = msg(
        status === 401
          ? "projectSignIn"
          : status === 403 || status === 404
            ? "fontUnavailable"
            : status === 429
              ? "fontWait"
              : "fontLoadError",
      );
    } finally {
      if (!signal.aborted) {
        request = undefined;
        button.removeAttribute("aria-disabled");
      }
    }
  };
  return { root, dispose, clear };
}
