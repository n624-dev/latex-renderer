import { requestError } from "./request-error.js";
import { installSignOut } from "./sign-out.js";
import { installSessionGate } from "./session-gate.js";
import { installDialogTriggers } from "./dialogs.js";
import { fontCheck } from "./app/font-check.js";
import { installFonts } from "./app/fonts-page.js";
import { installStorage } from "./app/storage-page.js";
import { synchronizeDisplayLocale } from "../browser-locale.js";
import {
  clearCsrfToken,
  type Fetcher,
  establishSession,
  recoverSession,
  json,
} from "./app/api.js";
import { installEnvironment } from "./app/environment-page.js";
import { showError, showInitialLoadError } from "./app/errors.js";
import { installJob } from "./app/history-page.js";
import { loadJobs } from "./app/job-list.js";
import {
  type AppBrowserConfig,
  appLanguage,
  appMessage,
  setAppMessages,
} from "./app/messages.js";
import { installProjects } from "./app/projects-page.js";
import { installRender } from "./app/render-page.js";
import { loadSourceDownloads } from "./app/source-downloads.js";
import { readSourceLimits } from "./render/capabilities.js";
import { uploadMessages } from "./upload-messages.js";
import type { AppBrowserPage } from "../browser-pages.js";

// esbuild substitutes a view name, so each entry only contains its own page.
declare const __APP_BROWSER_PAGE__: AppBrowserPage | "all" | undefined;

export function installApp(
  config: AppBrowserConfig,
  fetcher: Fetcher = globalThis.fetch.bind(globalThis),
): Promise<void> {
  setAppMessages(config.messages);
  clearCsrfToken();
  // Keep unsaved editor state in place while the service is stopped.
  const request = fetcher;
  let notice: HTMLDialogElement | undefined;
  let initialized = false;
  function pause() {
    if (notice) return;
    notice = document.createElement("dialog");
    notice.textContent = appMessage("emergencyStop");
    notice.addEventListener("cancel", (event) => event.preventDefault());
    document.body.append(notice);
    notice.showModal();
    const check = async () => {
      try {
        const response = await request("/auth/config", { cache: "no-store" });
        await response.body?.cancel();
        if (
          response.ok &&
          response.headers.get("X-Renderer-Access") === "open"
        ) {
          if (!initialized) location.reload();
          notice?.remove();
          notice = undefined;
          return;
        }
      } catch {
        // Keep the notice until the server confirms access.
      }
      window.setTimeout(() => void check(), 5000);
    };
    window.setTimeout(() => void check(), 5000);
  }
  fetcher = async (input, init) => {
    const response = await request(input, init).catch(requestError);
    if (
      response.status === 503 &&
      response.headers.get("X-Renderer-Error") === "LOCKDOWN"
    )
      pause();
    return response;
  };
  const gate = installSessionGate("#app-error");
  const startup = (
    gate?.ready
      ? gate.ready.then((ok) => (ok ? establishSession(fetcher) : undefined))
      : establishSession(fetcher)
  )
    .then(async (authenticated) => {
      if (!authenticated) return;
      const selected = synchronizeDisplayLocale(
        authenticated.displayLocale,
        (locale) =>
          json(fetcher, "/app/api/v1/me/locale", {
            method: "PATCH",
            body: JSON.stringify({ locale }),
          }),
        showError,
      );
      if (selected === false) return;
      if (
        authenticated.isAdmin &&
        config.adminIcon &&
        document.body.dataset.appPage === "render" &&
        !document.querySelector("#admin-link")
      ) {
        const link = document.createElement("a");
        link.href = "/admin/";
        link.id = "admin-link";
        link.className = "btn quiet not-phone";
        link.textContent = appMessage("administration");
        document.querySelector(".top .top-end")?.prepend(link);
        const mobile = link.cloneNode(true) as HTMLAnchorElement;
        mobile.id = "admin-phone";
        mobile.className = "item";
        mobile.insertAdjacentHTML("afterbegin", config.adminIcon);
        document.querySelector(".top nav.phone")?.after(mobile);
      }
      gate?.open(recoverSession);
      const page = document.body.dataset.appPage;
      if (page === "projects" || page === "storage" || page === "fonts") {
        installDialogTriggers();
      }
      if (
        (typeof __APP_BROWSER_PAGE__ === "undefined" ||
          __APP_BROWSER_PAGE__ === "all" ||
          __APP_BROWSER_PAGE__ === "render") &&
        page === "render"
      ) {
        if (
          !config.batch ||
          config.jobDetails === undefined ||
          config.upload === undefined
        )
          throw new Error("Missing render messages");
        installRender(
          fetcher,
          readSourceLimits(authenticated.sourceLimits),
          config.jobDetails,
          uploadMessages(config.upload, appLanguage()),
          { me: authenticated, labels: config.batch },
        );
      }
      if (
        (typeof __APP_BROWSER_PAGE__ === "undefined" ||
          __APP_BROWSER_PAGE__ === "all" ||
          __APP_BROWSER_PAGE__ === "history") &&
        page === "history"
      ) {
        const history = document.querySelector<HTMLElement>("#app-history");
        if (history)
          void loadJobs(fetcher, history).catch((error: unknown) =>
            showInitialLoadError(history, error),
          );
        if (!config.jobActions) throw new Error("Missing job action messages");
        installJob(fetcher, config.jobActions);
      }
      if (
        (typeof __APP_BROWSER_PAGE__ === "undefined" ||
          __APP_BROWSER_PAGE__ === "all" ||
          __APP_BROWSER_PAGE__ === "source") &&
        page === "source"
      ) {
        const panel = document.querySelector<HTMLElement>("#app-source-detail"),
          id = /^\/app\/sources\/(source_[a-f0-9]{32})\/$/.exec(
            location.pathname,
          )?.[1];
        const history = document.querySelector<HTMLElement>("#app-source-jobs");
        if (panel && id) {
          let check: ReturnType<typeof fontCheck> | undefined;
          let shown: string[] | undefined;
          loadSourceDownloads(fetcher, panel, id, false, (archive, paths) => {
            history?.toggleAttribute("data-source-ready", !!archive);
            if (archive && shown === paths) return;
            check?.dispose();
            shown = archive ? paths : undefined;
            const tex = shown?.filter((path) => /\.tex$/i.test(path));
            if (tex?.length) {
              check = fontCheck(fetcher, { sourceId: id, paths: tex });
              panel.after(check.root);
            }
          });
          if (history) void loadJobs(fetcher, history, 10, id);
        }
      }
      if (
        (typeof __APP_BROWSER_PAGE__ === "undefined" ||
          __APP_BROWSER_PAGE__ === "all" ||
          __APP_BROWSER_PAGE__ === "projects") &&
        page === "projects"
      )
        installProjects(fetcher);
      if (
        (typeof __APP_BROWSER_PAGE__ === "undefined" ||
          __APP_BROWSER_PAGE__ === "all" ||
          __APP_BROWSER_PAGE__ === "storage") &&
        page === "storage"
      )
        installStorage(fetcher);
      if (
        (typeof __APP_BROWSER_PAGE__ === "undefined" ||
          __APP_BROWSER_PAGE__ === "all" ||
          __APP_BROWSER_PAGE__ === "fonts") &&
        page === "fonts"
      )
        installFonts(fetcher, authenticated.isAdmin);
      if (
        (typeof __APP_BROWSER_PAGE__ === "undefined" ||
          __APP_BROWSER_PAGE__ === "all" ||
          __APP_BROWSER_PAGE__ === "environment") &&
        page === "environment"
      )
        installEnvironment(fetcher);
      if (
        (typeof __APP_BROWSER_PAGE__ === "undefined" ||
          __APP_BROWSER_PAGE__ === "all" ||
          __APP_BROWSER_PAGE__ === "editor") &&
        page === "editor"
      ) {
        const path =
          document.getElementById("app-editor-script")?.dataset
            .editorEntrypoint ?? "/app/assets/editor.js";
        const editor = (await import(
          path
        )) as typeof import("../editor/index.js");

        await editor.installEditor(
          (url, init) => json(fetcher, url, init),
          selected ?? authenticated.resolvedDisplayLocale,
          authenticated.userId,
          recoverSession,
          appMessage("couldNotCompleteTheOperationPlease"),
        );
      }
    })
    .then(() => {
      initialized = true;
    })
    .catch((error: unknown) => {
      if (!notice) {
        showInitialLoadError(document, error);
        gate?.fail();
      }
    });
  installSignOut(
    document.querySelector<HTMLButtonElement>("#app-logout"),
    document.querySelector<HTMLElement>("#app-error"),
  );
  return startup;
}
