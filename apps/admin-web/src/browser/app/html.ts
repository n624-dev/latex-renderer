import { escape } from "../html.js";
export { escape };
import { appMessage, type AppMessageValues } from "./messages.js";
import type { AppMessage } from "../../app-messages.js";

export function messageHtml(key: AppMessage, values: AppMessageValues = {}) {
  return escape(appMessage(key, values));
}

export function pageCountHtml(count: number) {
  return messageHtml(count === 1 ? "onePage" : "pagesCount", { count });
}
