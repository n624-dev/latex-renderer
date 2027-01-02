import { withMcpInputErrors } from "./mcp-input-error.js";
import { compactMcpInputJsonSchema } from "./mcp-output-json-schema.js";
import { z } from "zod";
import { fontCheckRequestSchema, fontToolScopes } from "./index.js";
import { fontToolName, localFontLookup } from "./font-preparation.js";
import { personalFontToolText } from "./renderer-mcp-messages.js";

export { fontToolName };
export { fontToolScopes, mayPrepareFonts } from "./renderer-mcp.js";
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

export const inputSchema = z.strictObject({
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
export function fontDefinition<T extends z.ZodType>(
  inputSchema: T,
  description: string,
  locale: Locale,
  local = false,
  diagnostic?: (message: string) => string,
) {
  const [title] = personalFontToolText[locale];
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
export function fontReply<T extends { status: string }>(
  locale: Locale,
  result: T,
) {
  const [title, , unknown, committed, cancelled, stopped] =
    personalFontToolText[locale];
  const text =
    result.status === "confirmation_required" ||
    result.status === "candidates" ||
    result.status === "choices"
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
