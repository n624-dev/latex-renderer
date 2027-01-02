import { expect, it } from "vitest";
import { displayLocales } from "../../packages/shared/src/locale.js";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import { siteCatalog } from "../../apps/admin-web/src/site-messages.js";
import { english } from "../../apps/admin-web/src/editor/messages.js";
import { routes, useScreenFixture } from "../helpers/browser-screens.js";

const openPage = useScreenFixture();

// Keep the stylesheet and page. Parse only the HTML for each language, without
// starting another session, PDF worker, polling loop or upload.
it.each(routes.map(({ path }) => path))(
  "checks translated text and phone width in every language on %s",
  async (path) => {
    const { page, origin, errors } = await openPage();
    try {
      await page.setViewportSize({ width: 390, height: 850 });
      const editor = path.endsWith("/edit/");
      const url = new URL(
        "../../apps/admin-web/dist/editor/messages.js",
        import.meta.url,
      );
      const catalog = editor
        ? ((await import(
            url.href
          )) as typeof import("../../apps/admin-web/src/editor/messages.js"))
        : undefined;
      await page.goto(origin + "/en/");
      const variants = [];
      for (const locale of displayLocales) {
        const app = appCatalog(locale);
        const site = siteCatalog(locale);
        const admin = adminCatalog(locale);
        const target = new URL(path.replace(/^\/en\//, `/${locale}/`), origin);
        target.searchParams.set("locale", locale);
        const skip = path.startsWith("/admin/")
          ? admin.skipToContent
          : path.startsWith("/app/")
            ? app.skipToContent
            : site.skipContent;
        const loading = path.startsWith("/admin/")
          ? admin.loading2
          : path.startsWith("/login/")
            ? site.checkingSignIn
            : app.loading;
        if (path === "/app/" && locale !== "en") {
          for (const key of [
            "loading",
            "noProjectsYet",
            "noConversionHistory",
            "noRevisionsYet",
            "removeThisProjectFromYourList",
            "couldNotCompleteTheOperationPlease",
            "theServerReturnedHttpStatus",
            "showTechnicalDetails",
            "verificationByEngine",
          ] as const) {
            expect(app[key].trim(), locale + "/" + key).not.toBe("");
            expect(app[key], locale + "/" + key).not.toBe(
              appCatalog("en")[key],
            );
          }
        }
        const messages = catalog
          ? (await catalog.loadEditorCatalog(locale)).messages
          : undefined;
        if (messages) {
          for (const key of [
            "unsaved",
            "restoreUnsaved",
            "saveUnsavedCopy",
            "discardUnsaved",
            "recoveryFile",
            "loading",
            "restoreUnsavedFailed",
            "conflict",
            "reviewConflict",
            "conflictFileMissing",
            "saved",
            "failed",
          ] as const) {
            expect(Object.hasOwn(messages, key)).toBe(true);
            expect(messages[key].trim(), `${locale}/${key}`).not.toBe("");
            if (locale !== "en")
              expect(messages[key].trim(), `${locale}/${key}`).not.toBe(
                english[key].trim(),
              );
          }
          expect(messages.recoveryFile.match(/\{\w+\}/g)).toEqual(["{path}"]);
        }
        variants.push({
          locale,
          href: target.href,
          skip,
          loading,
          nav: app.applicationNavigation,
          signInError: site.signInError,
          sessionReload: site.sessionReload,
          reloadPage: site.reloadPage,
          sessionLoading: app.loading.replace(/…$/u, ""),
          messages,
        });
      }
      const issues = await page.evaluate(async (variants) => {
        const errors: string[] = [];
        for (const {
          locale,
          href,
          skip,
          loading,
          nav,
          signInError,
          sessionReload,
          reloadPage,
          sessionLoading,
          messages,
        } of variants) {
          const html = await (await fetch(href)).text();
          const doc = new DOMParser().parseFromString(html, "text/html");
          doc.querySelectorAll("script").forEach((script) => script.remove());
          document.documentElement.lang = doc.documentElement.lang;
          document.body.replaceWith(doc.body);
          // This layout fixture strips scripts. Check the initial state and
          // then expose the same content as the authenticated controller.
          const content =
            document.querySelector<HTMLElement>("#session-content");
          if (content) {
            const pending =
              document.querySelector<HTMLElement>("#session-pending");
            if (
              !content.hidden ||
              !content.inert ||
              pending?.querySelector('[role="status"]')?.textContent !==
                sessionLoading ||
              pending.querySelector(".muted")?.textContent !== sessionReload ||
              pending.querySelector('a.btn[href=""]')?.textContent !==
                reloadPage ||
              document.documentElement.scrollWidth > innerWidth
            )
              errors.push(locale + " incorrect session state");
            pending?.remove();
            content.hidden = content.inert = false;
          }
          if (
            document.documentElement.lang !== locale ||
            document.querySelector(".skip-link")?.textContent !== skip ||
            !document.querySelector("main")?.textContent.trim()
          )
            errors.push(locale + " incorrect language or missing content");
          const pending = document.querySelector(
            "[data-app-loading],[data-admin-loading],#login-message",
          );
          if (pending && pending.textContent !== loading)
            errors.push(locale + " incorrect loading label");
          if (
            document.body.dataset.appPage &&
            !messages &&
            document.querySelector(".top nav")?.getAttribute("aria-label") !==
              nav
          )
            errors.push(locale + " incorrect navigation");
          const login = document.querySelector("#login-message");
          if (login) login.textContent = signInError;
          if (messages) {
            const dialog = document.querySelector<HTMLDialogElement>(
              "#editor-recovery-dialog",
            );
            if (!dialog) throw new Error("Missing recovery dialog");
            for (const node of document.querySelectorAll<HTMLElement>(
              "#app-editor [data-editor-message]",
            ))
              node.textContent =
                messages[node.dataset.editorMessage as keyof typeof messages];
            const file = dialog.querySelector("#editor-recovery-path");
            const status = dialog.querySelector("#editor-recovery-status");
            if (!file || !status) throw new Error("Missing recovery fields");
            file.textContent = messages.recoveryFile.replace(
              "{path}",
              "main.tex",
            );
            dialog.showModal();
            for (const text of [
              messages.unsaved,
              messages.restoreUnsaved,
              messages.saveUnsavedCopy,
              messages.discardUnsaved,
            ])
              if (!dialog.innerText.includes(text))
                errors.push(locale + " missing " + text);
            for (const label of [
              messages.loading,
              messages.restoreUnsavedFailed,
              messages.conflictFileMissing,
            ]) {
              status.textContent = label;
              if (dialog.scrollWidth > dialog.clientWidth)
                errors.push(locale + " recovery overflow");
            }
            dialog.close();
          }
          if (document.documentElement.scrollWidth > innerWidth)
            errors.push(locale + " page overflow");
        }
        return errors;
      }, variants);
      expect(issues).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);
