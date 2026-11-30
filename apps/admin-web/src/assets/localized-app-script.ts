import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { adminCatalog } from "../admin-messages.js";
import { appCatalog } from "../app-messages.js";
import { browserMessages, readBrowserAsset } from "../browser-assets.js";
import type { AppBrowserPage } from "../browser-pages.js";
import type { AppBrowserConfig } from "./app-script.js";

export function appBrowserConfig(locale: DisplayLocale) {
  const labels = adminCatalog(locale);
  return {
    messages: appCatalog(locale),
    jobDetails: labels.jobDetails,
    jobActions: {
      cancel: labels.cancelJob,
      cancelConfirmation: labels.ifTheJobIsRunningA,
      canceled: labels.cancellationRequested,
      delete: labels.deleteJob,
      deleteConfirmation: labels.theInputPdfLogsAndPreviews,
      retry: labels.runAgain,
      retriedFrom: labels.retriedFrom,
    },
  } satisfies Required<AppBrowserConfig>;
}

export function localizedAppScript(
  locale: DisplayLocale,
  page?: AppBrowserPage,
): string {
  const name = page === undefined ? "app" : (`app-${page}` as const);
  const appController = readBrowserAsset(name);
  const { messages, jobActions, jobDetails } = appBrowserConfig(locale);
  const config = JSON.stringify({
    messages: browserMessages(name, messages),
    ...(page === undefined || page === "history" ? { jobActions } : {}),
    ...(page === undefined || page === "render" ? { jobDetails } : {}),
  });
  return `(() => {
${appController}
void rendererAppController.installApp(${config});
})();\n`;
}
