import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { adminCatalog } from "../admin-messages.js";
import { appCatalog } from "../app-messages.js";
import { browserMessages, startBrowserAsset } from "../browser-assets.js";
import type { AppBrowserPage } from "../browser-pages.js";
import { uploadCatalog } from "../upload-catalog.js";
import type { AppBrowserConfig } from "../browser/app/messages.js";

import { icon } from "./icons.js";
import { adminRenderMessageKeys } from "./admin-render-messages.js";
function batch(labels: ReturnType<typeof adminCatalog>) {
  return Object.fromEntries(
    adminRenderMessageKeys.map((key) => [key, labels[key]]),
  ) as Required<AppBrowserConfig>["batch"];
}
function jobActions(labels: ReturnType<typeof adminCatalog>) {
  return {
    cancel: labels.cancelJob,
    cancelConfirmation: labels.ifTheJobIsRunningA,
    canceled: labels.cancellationRequested,
    delete: labels.deleteJob,
    deleteConfirmation: labels.theInputPdfLogsAndPreviews,
    retry: labels.runAgain,
    retriedFrom: labels.retriedFrom,
  };
}

export function appBrowserConfig(locale: DisplayLocale) {
  const labels = adminCatalog(locale);
  return {
    messages: appCatalog(locale),
    upload: uploadCatalog(locale),
    adminIcon: icon("administration"),
    batch: batch(labels),
    jobDetails: labels.jobDetails,
    jobActions: jobActions(labels),
  } satisfies Required<AppBrowserConfig>;
}

export function localizedAppScript(
  locale: DisplayLocale,
  page?: AppBrowserPage,
): string {
  const name = page === undefined ? "app" : (`app-${page}` as const);
  const labels = adminCatalog(locale);
  return startBrowserAsset(name, "rendererAppController.installApp", {
    messages: browserMessages(name, appCatalog(locale)),
    ...(page === undefined || page === "history"
      ? { jobActions: jobActions(labels) }
      : {}),
    ...(page === undefined || page === "render"
      ? {
          adminIcon: icon("administration"),
          batch: batch(labels),
          jobDetails: labels.jobDetails,
          upload: uploadCatalog(locale),
        }
      : {}),
  });
}
