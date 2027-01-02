import { dateZone, inputZoneMark } from "./format.js";

// Use semantic markers rather than searching translated text (or user files).
// Recheck after live table updates, delayed details and changes of language.
let nextLegend = 0;
export function watchDateLegend(root: HTMLElement) {
  const dialog = root.matches("dialog");
  const legend =
    root.querySelector<HTMLElement>("[data-server-zone]") ??
    document.createElement("p");
  legend.className = "tz small muted";
  legend.id = (dialog ? "dialog-zone-" : "page-zone-") + String(++nextLegend);
  const syncInputs = () => {
    for (const input of root.querySelectorAll<HTMLInputElement>(
      'input[type="datetime-local"]',
    )) {
      if (input.closest("dialog") !== (dialog ? root : null)) continue;
      input.setAttribute("aria-describedby", legend.id);
      const mark = inputZoneMark(
        input.value,
        document.documentElement.lang || "en",
      );
      const hint = input.nextElementSibling;
      if (hint?.matches("[data-zone-mark]")) {
        if (!mark) hint.remove();
        else if (hint.textContent !== mark) hint.textContent = mark;
      } else if (mark) {
        const span = document.createElement("span");
        span.dataset.zoneMark = "";
        span.textContent = mark;
        input.after(span);
      }
    }
  };
  const sync = () => {
    const anchor = dialog
      ? root.querySelector(".dialog-heading, h2")
      : root.querySelector("h1:not([hidden] *)");
    const after = dialog ? anchor : (anchor?.closest(".head") ?? anchor);
    const dated =
      root.hasAttribute("data-dated") ||
      root.querySelector(
        ':is(time:not(:empty),[data-dated],input[type="datetime-local"],#updated:not(:empty)):not([hidden],[hidden] *)' +
          (dialog ? "" : ":not(dialog *)"),
      );
    if (!dated) {
      legend.remove();
      return;
    }
    const label = dateZone(document.documentElement.lang || "en");
    if (legend.textContent !== label) legend.textContent = label;
    syncInputs();
    if (after) {
      if (after.nextElementSibling !== legend) after.after(legend);
    } else if (root.firstElementChild !== legend) root.prepend(legend);
  };
  root.addEventListener("input", syncInputs);
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["hidden", "data-dated"],
  });
  const session = root.closest("#session-content");
  if (!dialog && session)
    observer.observe(session, {
      attributes: true,
      attributeFilter: ["hidden"],
    });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["lang"],
  });
  if (dialog)
    root.addEventListener(
      "close",
      () => {
        observer.disconnect();
        root.removeEventListener("input", syncInputs);
        legend.remove();
      },
      { once: true },
    );
}
