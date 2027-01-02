import { loginLink } from "../login-link.js";
import { resumeControls } from "../session-recovery.js";
import {
  startRefresh,
  type RefreshOptions,
  type RefreshEvent,
} from "@latex-renderer/client-core/browser-refresh";
import { appLanguage, appMessage } from "./messages.js";
import { dateHtml, formatDate } from "../format.js";
import { escape, messageHtml as m } from "./html.js";
import { showInitialLoadError } from "./errors.js";

import { clearCsrfToken, recoverSession } from "./api.js";

const recoverableInputs =
  "#app-render-form,#app-environment-search,.png-size dialog[open],.output-retention[open],.pdf-comparison[open]";
const suspended = new Set<() => void>();
let recovery: ReturnType<typeof recoverSession> | undefined;

function connectionNotice() {
  const bar = document.createElement("div");
  bar.hidden = true;
  bar.setAttribute("role", "status");
  document.querySelector("main")?.prepend(bar);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return ({ state, lastSuccess }: RefreshEvent) => {
    if (state === "stale") return;
    clearTimeout(timer);
    if (state === "fresh") {
      bar.hidden = true;
      return;
    }
    const recovered = state === "recovered",
      login = state === "signed-out";
    bar.dataset.conversionConnection = state;
    bar.hidden = false;
    bar.className = recovered ? "livebar" : "livebar stale";
    const date = lastSuccess ? formatDate(lastSuccess, appLanguage()) : "";
    bar.toggleAttribute("data-dated", !recovered && !!date);
    const label = recovered
      ? "backOnline"
      : login
        ? "signInAgain"
        : state === "forbidden"
          ? "accessToThisConversionResultHas"
          : "offline";
    const inputs = !!document.querySelector(recoverableInputs);
    bar.innerHTML = `<div class="notice" data-icon="${recovered ? "success" : "warning"}"><div><strong>${m(label)}</strong>${!recovered && date ? `<br>${dateHtml(date, () => appMessage("lastRead", { date }))}` : ""}${login ? `<div class="actions"><a class="btn" ${inputs ? 'target="_blank" rel="noopener"' : ""} href="${escape(loginLink())}">${m("login")}</a></div>` : ""}</div></div>`;
    if (recovered)
      timer = setTimeout(() => {
        bar.hidden = true;
      }, 4000);
    if (login || state === "forbidden") {
      for (const b of document.querySelectorAll<HTMLButtonElement>(
        "main [data-mutation],#app-render-start,dialog button.solid",
      ))
        if (!b.disabled) {
          if (!b.closest("dialog")) b.dataset.paused = "";
          b.disabled = true;
        }
      const main = document.querySelector("main");
      if (main && main.dataset.readonly !== "forbidden") {
        clearCsrfToken();
        main.dataset.readonly = state;
        if (!login) {
          recovery?.stop();
          recovery = undefined;
          suspended.clear();
        } else if (inputs) {
          recovery ??= recoverSession(() => {
            recovery = undefined;
            if (main.dataset.readonly !== "signed-out") return;
            main.removeAttribute("data-readonly");
            resumeControls();
            document.dispatchEvent(new Event("conversion-resume"));
            for (const restart of suspended) restart();
            suspended.clear();
          });
          return true;
        }
      }
    }
  };
}

export function watchConversion(
  options: RefreshOptions,
  initial?: HTMLElement,
) {
  const notice = connectionNotice();
  let restart: (() => void) | undefined;
  let error: Node | null = null;
  const start = () =>
    startRefresh({
      ...options,
      headers: {
        "Accept-Language": appLanguage(),
        Accept: "application/json",
        ...Object.fromEntries(new Headers(options.headers)),
      },
      event(e) {
        if (!e.lastSuccess && e.state === "stale" && initial) {
          showInitialLoadError(initial, {
            code: "HTTP_ERROR",
            message: appMessage("theServerReturnedHttpStatus", {
              status: e.status,
            }),
          });
          error = document.querySelector("#app-error")?.firstChild ?? null;
        }
        if (e.state === "recovered" || e.state === "fresh")
          error?.parentNode?.removeChild(error);
        if (notice(e)) {
          restart = () => {
            notice({ ...e, state: "recovered" });
            controller = start();
          };
          suspended.add(restart);
        }
        options.event(e);
      },
    });
  let controller = start();
  return {
    refresh: () => controller.refresh(),
    stop: () => {
      controller.stop();
      if (restart && suspended.delete(restart) && !suspended.size) {
        recovery?.stop();
        recovery = undefined;
      }
      notice({
        state: "fresh",
        lastSuccess: controller.lastSuccess,
        status: 200,
      });
    },
  };
}

export function held(node: Element) {
  return (
    node.contains(document.activeElement) ||
    Boolean(document.getSelection()?.containsNode(node, true)) ||
    Boolean(node.querySelector("details[open],dialog[open]"))
  );
}
