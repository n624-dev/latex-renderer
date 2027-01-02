import { english } from "../../app-english.js";
import type { AppMessage } from "../../app-messages.js";
import type { AppBrowserPage } from "../../browser-pages.js";
import { fillMessage } from "../message-template.js";
import type { UploadCatalog } from "../upload-messages.js";

// Defined by esbuild for every served entry, see ../app.ts.
declare const __APP_BROWSER_PAGE__: AppBrowserPage | "all" | undefined;

export type AppMessageValues = Readonly<Record<string, string | number>>;
export interface AppBrowserConfig {
  messages: Readonly<Partial<Record<AppMessage, string>>>;
  upload?: UploadCatalog;
  jobDetails?: string;
  adminIcon?: string;
  batch?: Readonly<
    Record<
      import("../../assets/admin-render-messages.js").AdminRenderMessage,
      string
    >
  >;
  jobActions?: Readonly<{
    cancel: string;
    cancelConfirmation: string;
    canceled: string;
    delete: string;
    deleteConfirmation: string;
    retry: string;
    retriedFrom: string;
  }>;
}

// Each served entry receives its locale before it starts. Direct module callers
// can also use individual helpers with their English defaults.
let appMessages: AppBrowserConfig["messages"] =
  typeof __APP_BROWSER_PAGE__ === "undefined" ? english : {};

export function setAppMessages(messages: AppBrowserConfig["messages"]): void {
  appMessages = messages;
}

export function appMessage(
  key: AppMessage,
  values: AppMessageValues = {},
): string {
  const template = appMessages[key];
  if (template === undefined) throw new Error(`Missing App message ${key}`);
  return fillMessage(template, values);
}

export function appLanguage(): string {
  return typeof document === "undefined"
    ? "ja"
    : document.documentElement.lang || "en";
}
