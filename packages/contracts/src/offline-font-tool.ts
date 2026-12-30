import { withMcpInputErrors } from "./mcp-input-error.js";
import { compactMcpInputJsonSchema } from "./mcp-output-json-schema.js";
import { z } from "zod";
import {
  fontCheckRequestSchema,
  hasRemoteMcpScope,
  prepareFontsScope,
} from "./index.js";
import {
  fontToolName,
  fontPreparationViewSchema,
  localFontLookup,
  personalFontCancelled,
  type FontPreparationView,
} from "./font-preparation.js";
import { personalFontToolText } from "./renderer-mcp-messages.js";

export { fontToolName };
export const fontToolScopes = [
  "mcp:read",
  "mcp:render",
  prepareFontsScope,
] as const;
export function mayPrepareFonts(scopes: readonly string[]) {
  return fontToolScopes.every((scope) => hasRemoteMcpScope(scopes, scope));
}
type Locale = keyof typeof personalFontToolText;
// List the two preview forms together so diagnosis and the object envelope
// appear once. The gateway replaces ID strings with connection references.
// The original union still checks the exact field sets and local ID formats.
const [source, revision] = fontCheckRequestSchema.options;
const previewInput = z
  .strictObject({
    ...source.shape,
    ...revision.shape,
    sourceId: z.string(),
    projectId: z.string(),
    revisionId: z.string(),
  })
  .partial()
  .refine((input) => fontCheckRequestSchema.safeParse(input).success);

const inputSchema = z.strictObject({
  action: z.enum(["preview", "confirm", "cancel", "result"]),
  input: previewInput.optional(),
  reference: localFontLookup.shape.reference.optional(),
  digest: localFontLookup.shape.digest.optional(),
});
export const fontToolRequest = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("preview"),
    input: fontCheckRequestSchema,
  }),
  localFontLookup.extend({ action: z.literal("confirm") }),
  localFontLookup.extend({ action: z.literal("cancel") }),
  localFontLookup.extend({ action: z.literal("result") }),
]);
export type FontToolRequest = z.infer<typeof fontToolRequest>;
export function fontToolDefinition(
  locale: Locale,
  local = false,
  diagnostic?: (message: string) => string,
) {
  const [title, description] = personalFontToolText[locale];
  return {
    title,
    description,
    inputSchema: withMcpInputErrors(
      compactMcpInputJsonSchema(inputSchema),
      diagnostic,
    ),
    annotations: {
      title,
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    ...(!local && {
      _meta: {
        securitySchemes: [{ type: "oauth2", scopes: [...fontToolScopes] }],
      },
    }),
  };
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
  const [title, , unknown, committed, cancelled, stopped] =
    personalFontToolText[locale];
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
  const text =
    result.status === "confirmation_required"
      ? title
      : result.status === "committed"
        ? committed
        : result.status === "cancellation_requested"
          ? cancelled
          : result.status === "stopped"
            ? stopped
            : unknown;
  return {
    content: [{ type: "text" as const, text }],
    structuredContent: { success: true, operation: fontToolName, result },
  };
}
export function fontToolDenied(message: string, code = "INSUFFICIENT_SCOPE") {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
    structuredContent: {
      success: false,
      operation: fontToolName,
      error: { code, message },
    },
  };
}
