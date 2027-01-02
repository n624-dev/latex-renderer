import { z } from "zod";
import { fontIdsSchema } from "./index.js";
import { localFontLookup } from "./font-preparation.js";
import {
  fontsourceMetadataSchema,
  releaseMetadataSchema,
} from "./font-supply.js";
import {
  fontDefinition,
  fontReply,
  fontToolRequest as legacy,
  inputSchema as envelope,
} from "./font-tool-contract.js";
import { personalFontToolDescriptions } from "./renderer-mcp-messages.js";
export {
  fontToolName,
  fontToolScopes,
  mayPrepareFonts,
  fontToolDenied,
} from "./font-tool-contract.js";

const source = z.enum(["google-fonts", "github-releases", "fontsource"]);
const subset = fontsourceMetadataSchema.shape.selection.shape.subset;
const search = z
  .strictObject({
    action: z.literal("search"),
    source,
    query: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => /^[^:\\?#\p{C}]+$/u.test(value)),
    offset: z.int().min(0).max(10000).optional(),
  })
  .refine((v) =>
    v.source === "github-releases"
      ? releaseMetadataSchema.shape.repository.safeParse(v.query).success
      : !!v.query.trim() && !v.query.includes("/"),
  );
const select = localFontLookup.extend({
  action: z.literal("select"),
  index: z.int().min(0).max(63),
  subset: subset.optional(),
});
export const personalFontToolRequest = z.discriminatedUnion("action", [
  ...legacy.options,
  search,
  select,
]);
export type PersonalFontToolRequest = z.infer<typeof personalFontToolRequest>;
const label = z.string().max(512);
const candidate = z.strictObject({
  name: label,
  license: label.optional(),
  variantCount: z.int().nonnegative().optional(),
  release: label.optional(),
  latest: z.boolean().optional(),
  subsets: z.array(subset).optional(),
});
export type FontCandidate = z.infer<typeof candidate>;
export const personalFontToolResult = z.discriminatedUnion("status", [
  localFontLookup.extend({
    status: z.literal("candidates"),
    source,
    total: z.int().nonnegative(),
    candidates: z.array(candidate).max(64),
  }),
  localFontLookup.extend({
    status: z.literal("choices"),
    source,
    choices: z
      .array(
        z.strictObject({
          names: z.array(label),
          fileCount: z.int().positive(),
        }),
      )
      .max(64),
  }),
  localFontLookup.extend({
    status: z.literal("confirmation_required"),
    source,
    names: z.array(label),
    licenses: z.array(label),
    fileCount: z.int().positive(),
  }),
  z.strictObject({
    status: z.literal("committed"),
    fontIds: fontIdsSchema.min(1),
  }),
  z.strictObject({ status: z.literal("cancellation_requested") }),
  z.strictObject({ status: z.literal("unknown") }),
  z.strictObject({ status: z.literal("stopped") }),
]);
export type PersonalFontToolResult = z.infer<typeof personalFontToolResult>;
type Locale = keyof typeof personalFontToolDescriptions;
export function personalFontToolDefinition(
  locale: Locale,
  local = false,
  diagnostic?: (message: string) => string,
) {
  const inputSchema = envelope
    .extend({
      action: z.enum([...envelope.shape.action.options, "search", "select"]),
      source: source.optional(),
      query: search.shape.query.optional(),
      offset: search.shape.offset,
      index: select.shape.index.optional(),
      subset: select.shape.subset,
    })
    .refine((input) => personalFontToolRequest.safeParse(input).success);
  return fontDefinition(
    inputSchema,
    personalFontToolDescriptions[locale],
    locale,
    local,
    diagnostic,
  );
}
export function personalFontToolReply(locale: Locale, value: unknown) {
  return fontReply(locale, personalFontToolResult.parse(value));
}
export {
  personalFontToolRequest as fontToolRequest,
  personalFontToolDefinition as fontToolDefinition,
  personalFontToolReply as fontToolReply,
};
