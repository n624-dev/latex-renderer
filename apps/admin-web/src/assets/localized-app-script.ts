import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { adminCatalog } from "../admin-messages.js";
import { appCatalog } from "../app-messages.js";
import { browserMessages, readBrowserAsset } from "../browser-assets.js";
import type { AppBrowserPage } from "../browser-pages.js";
import { uploadCatalog } from "../upload-catalog.js";
import type { AppBrowserConfig } from "./app-script.js";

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
    jobDetails: labels.jobDetails,
    jobActions: jobActions(labels),
  } satisfies Required<AppBrowserConfig>;
}

export function localizedAppScript(
  locale: DisplayLocale,
  page?: AppBrowserPage,
): string {
  const name = page === undefined ? "app" : (`app-${page}` as const);
  const appController = readBrowserAsset(name);
  const labels = adminCatalog(locale);
  const config = JSON.stringify({
    messages: browserMessages(name, appCatalog(locale)),
    ...(page === undefined || page === "history"
      ? { jobActions: jobActions(labels) }
      : {}),
    ...(page === undefined || page === "render"
      ? { jobDetails: labels.jobDetails, upload: uploadCatalog(locale) }
      : {}),
  });
  return `(() => {
${appController}
void rendererAppController.installApp(${config});
})();\n`;
}
