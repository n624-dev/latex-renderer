import { mountFontPolicy } from "./font-policy.js";
import { watchFontUpdates } from "./font-updates.js";
import {
  adminSource,
  invalidateDialog,
  managementRefresh,
  updatePanel,
} from "./management-refresh.js";
import { isSystemStatus } from "./system-responses.js";
import { readResponseField, isString, record } from "./response-fields.js";
import { blockDialog, type AdminView } from "./view.js";

import { setAppMessages, type AppBrowserConfig } from "../app/messages.js";
export function createFonts(
  view: AdminView,
  csrf: () => string,
  labels: AppBrowserConfig["messages"] | undefined,
) {
  if (labels) setAppMessages(labels);
  const { adminMessage: t, esc, confirmDialog, out, request } = view;
  return async function fonts() {
    const signal = view.beginManagerWatch();
    const live = managementRefresh(view, signal);
    const invalid = t("theServerReturnedAnInvalidResponse");
    const initial = await request("/system/status", {
      signal,
      retryInitialRead: true,
    });
    if (signal.aborted) return;
    const refresh =
      out.parentElement?.querySelector<HTMLButtonElement>("#refresh");
    if (!isSystemStatus(initial)) {
      if (refresh) refresh.hidden = false;
      throw new Error(t("systemStatusInvalid"));
    }
    if (refresh) refresh.hidden = true;
    let status = initial;
    let checking = false;
    const canWrite = () =>
      status.writeEnabled &&
      status.maintenance !== "lockdown" &&
      status.maintenance !== "read-only";
    const canReview = () => status.fontsourcePaused && canWrite();
    const review = document.createElement("div");
    review.id = "fontsource-review";
    out.replaceChildren(review);
    const label = (key: Parameters<typeof t>[0]) => esc(t(key));
    function showReview() {
      updates?.setFontsourcePaused(status.fontsourcePaused === true);
      const button = canReview()
        ? `<div class="actions"><button id="fontsource-preview" ${checking ? "disabled" : ""}>${label("fontCheckFiles")}</button></div>`
        : "";
      return updatePanel(
        review,
        status.fontsourcePaused
          ? `<div class="notice warning" data-icon="warning"><div>${label("fontsourcePaused")}${button}</div></div>`
          : "",
      );
    }
    review.onclick = (event) => {
      const button =
        event.target instanceof Element && event.target.closest("button");
      if (button) void reviewFontsource(button);
    };
    const policy = mountFontPolicy(view, signal, canWrite, (paused) => {
      updates?.refresh();
      if (paused && !status.fontsourcePaused) {
        status = { ...status, fontsourcePaused: true };
        showReview();
      }
    });
    const updates = watchFontUpdates(
      view,
      signal,
      canWrite,
      () => policy.deny(),
      csrf,
    );
    showReview();
    live.watch(
      "overview",
      [
        adminSource("/system/status", (value) => {
          const next = readResponseField(value, isSystemStatus, invalid);
          if (
            status.maintenance !== next.maintenance ||
            status.writeEnabled !== next.writeEnabled ||
            status.fontsourcePaused !== next.fontsourcePaused
          )
            invalidateDialog(view);
          status = next;
          policy.update();
          updates?.controls();
          return showReview();
        }),
      ],
      (state) => {
        updates?.connection(state);
        policy.update();
      },
      Date.now(),
    );
    async function reviewFontsource(button: HTMLButtonElement) {
      if (checking || !canReview()) return;
      checking = true;
      button.disabled = true;
      view.err.textContent = "";
      view.ok.textContent = "";
      const send = (path: string, body: object) =>
        request("/system/fontsource/" + path, {
          method: "POST",
          signal,
          ...view.jsonBody(body),
        });
      try {
        const preview = await send("preview", {});
        if (
          signal.aborted ||
          !button.isConnected ||
          !canReview() ||
          document.querySelector("dialog[open]")
        )
          return;
        if (
          !record(preview) ||
          !isString(preview.previewToken) ||
          !/^[a-f0-9]{64}$/.test(preview.previewToken)
        )
          throw new Error(invalid);
        const { previewToken } = preview;
        confirmDialog({
          title: t("fontsourceConfirm"),
          danger: true,
          summary: `<p>${label("fontsourceRisk")}</p>`,
          submitLabel: t("fontsourceConfirm"),
          successMessage: t("fontsourceConfirmed"),
          reload: false,
          afterSuccess: () => live.refresh(),
          onSubmit: async (_, dialog) => {
            live.assertCurrent(dialog);
            try {
              const result = await send("confirm", { previewToken });
              if (!record(result) || result.fontsourcePaused !== false)
                throw new Error(invalid);
              // The dialog may restore focus synchronously on close. Its
              // trigger is going away on the next verified status read.
              if (dialog.open) button.disabled = true;
            } catch (error) {
              blockDialog(dialog, t("fontsourceFailed"));
              live.refresh();
              throw error;
            }
          },
        });
      } catch {
        if (!signal.aborted) {
          view.err.textContent = t("fontsourceFailed");
          live.refresh();
        }
      } finally {
        checking = false;
        button.disabled = false;
      }
    }
  };
}
