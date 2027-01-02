import {
  fontDefinition,
  fontReply,
  inputSchema,
  type FontToolRequest,
} from "./font-tool-contract.js";
import {
  fontPreparationViewSchema,
  personalFontCancelled,
  type FontPreparationView,
} from "./font-preparation.js";
import { personalFontToolText } from "./renderer-mcp-messages.js";
export {
  fontToolName,
  fontToolScopes,
  mayPrepareFonts,
  fontToolRequest,
  fontToolDenied,
  type FontToolRequest,
} from "./font-tool-contract.js";
type Locale = keyof typeof personalFontToolText;
export function fontToolDefinition(
  locale: Locale,
  local = false,
  diagnostic?: (message: string) => string,
) {
  return fontDefinition(
    inputSchema,
    personalFontToolText[locale][1],
    locale,
    local,
    diagnostic,
  );
}
// The authenticated review surface retains the exact displayed copy. Only a
// separate affirmative user action deposits a single-use decision there.
export interface OfflineFontReview {
  display(view: FontPreparationView): Promise<void>;
  take(reference: string): unknown;
}
export function privateFontView(value: unknown) {
  const view = fontPreparationViewSchema.parse(value);
  if (view.details.thirdPartyRender) throw new TypeError();
  return view;
}
export function fontToolReply(
  locale: Locale,
  action: FontToolRequest["action"],
  value: unknown,
) {
  const view =
    action === "preview"
      ? fontPreparationViewSchema.safeParse(value).data
      : undefined;
  const result =
    view && !view.details.thirdPartyRender
      ? view
      : action === "result" && value === "committed"
        ? { status: "committed" }
        : action === "cancel" && value === true
          ? personalFontCancelled.parse({ status: "cancellation_requested" })
          : action === "preview" || (action === "confirm" && value === false)
            ? { status: "stopped" }
            : { status: "unknown" };
  return fontReply(locale, result);
}
