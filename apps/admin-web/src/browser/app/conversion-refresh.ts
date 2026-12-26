import {
  startRefresh,
  type RefreshOptions,
  type RefreshEvent,
} from "@latex-renderer/client-core/browser-refresh";
import { appLanguage, appMessage } from "./messages.js";
import { formatDate } from "../format.js";
import { messageHtml as m } from "./html.js";
import { showInitialLoadError } from "./errors.js";

import { establishSession, type Fetcher } from "./api.js";

let resuming: Promise<unknown> | undefined;
function resumeOnReturn(fetcher: Fetcher) {
  const check = () => {
    if (document.hidden || resuming) return;
    resuming = establishSession(fetcher, true)
      .then((me) => {
        if (!me) return;
        window.removeEventListener("focus", check);
        document.removeEventListener("visibilitychange", check);
        const main = document.querySelector("main");
        if (main?.dataset.readonly !== "signed-out") return;
        main.removeAttribute("data-readonly");
        for (const button of main.querySelectorAll<HTMLButtonElement>(
          "[data-suspended]",
        )) {
          delete button.dataset.suspended;
          button.disabled = false;
        }
        document.dispatchEvent(new Event("conversion-resume"));
      })
      .catch(() => {})
      .finally(() => {
        resuming = undefined;
      });
  };
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
}

function connectionNotice(fetcher: Fetcher) {
  const bar = document.createElement("div");
  bar.hidden = true;
  bar.setAttribute("role", "status");
  document.querySelector("main")?.append(bar);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return ({ state, lastSuccess }: RefreshEvent) => {
    clearTimeout(timer);
    if (state === "stale") return;
    if (state === "fresh") {
      bar.hidden = true;
      return;
    }
    const recovered = state === "recovered",
      login = state === "signed-out";
    bar.hidden = false;
    bar.className = recovered ? "livebar" : "livebar stale";
    const date = lastSuccess
      ? formatDate(new Date(lastSuccess).toISOString(), appLanguage())
      : "";
    const label = recovered
      ? "backOnline"
      : login
        ? "signInAgain"
        : state === "forbidden"
          ? "accessToThisConversionResultHas"
          : "offline";
    const inputs = !!document.querySelector(
      "#app-render-form,#app-environment-search,.png-size dialog[open]",
    );
    bar.innerHTML = `<div class="notice" data-icon="${recovered ? "success" : "warning"}"><div><strong>${m(label)}</strong>${!recovered && date ? `<br>${m("lastRead", { date })}` : ""}${login ? `<div class="actions"><a class="btn primary" ${inputs ? 'target="_blank" rel="noopener"' : ""} href="/login/?return_to=${encodeURIComponent(location.pathname + location.search)}">${m("login")}</a></div>` : ""}</div></div>`;
    if (recovered)
      timer = setTimeout(() => {
        bar.hidden = true;
      }, 4000);
    if (login || state === "forbidden") {
      for (const b of document.querySelectorAll<HTMLButtonElement>(
        "main [data-mutation],#app-render-start,dialog button.solid",
      ))
        if (!b.disabled) {
          if (!b.closest("dialog")) b.dataset.suspended = "";
          b.disabled = true;
        }
      const main = document.querySelector("main");
      if (main && main.dataset.readonly !== "forbidden") {
        const suspended = main.dataset.readonly;
        main.dataset.readonly = state;
        if (login && inputs && !suspended) resumeOnReturn(fetcher);
      }
    }
  };
}

export function watchConversion(
  options: RefreshOptions,
  initial?: HTMLElement,
  sessionFetcher: Fetcher = options.fetcher ?? fetch,
) {
  const notice = connectionNotice(sessionFetcher);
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
        notice(e);
        if (
          e.state === "signed-out" &&
          document.querySelector(
            "#app-render-form,#app-environment-search,.png-size dialog[open]",
          )
        ) {
          document.addEventListener(
            "conversion-resume",
            () => {
              notice({ ...e, state: "recovered" });
              controller = start();
            },
            { once: true },
          );
        }
        options.event(e);
      },
    });
  let controller = start();
  return {
    refresh: () => controller.refresh(),
    stop: () => {
      controller.stop();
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
