import { z } from "zod";
import {
  fontCheckRequestSchema,
  renderEngineSchema,
  renderOutputsSchema,
} from "./index.js";
import {
  fontBlobSchema,
  fontCatalogueEntrySchema,
  fontSourceSchema,
} from "./font-supply.js";

// Local MCP schedules renewals. Only the originating API measures expiry.
export const localFontPreparationTiming = Object.freeze({
  renewEveryMs: 5_000,
  lifetimeMs: 15_000,
});

// Reviewed display names only. Reject unsafe labels instead of shortening
// them or silently merging two different names into the same display text.
function displayable(name: string) {
  return (
    name === name.trim() &&
    !/(?:^| )(?:Bearer|Basic) |\.\.|www\.|font_[0-9a-f]{32}|^[a-z]+:/i.test(
      name,
    )
  );
}
const label = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[\p{L}\p{M}\p{N} ()+._,'-]+$/u)
  .refine(displayable);
const version = fontSourceSchema.shape.version.refine(displayable);
const face = z.strictObject({
  index: z.int().min(0).max(31),
  family: label,
  style: label,
  weight: z.int().min(1).max(1000),
  requested: z.boolean(),
});
const file = z.strictObject({
  source: fontSourceSchema.shape.source.exclude(["fontsource"]),
  sourceVersion: version,
  filename: fontCatalogueEntrySchema.shape.filename.refine(displayable),
  version,
  faces: z.array(face).min(1).max(32),
  licenseName: label,
  unpack: z.boolean(),
  originalBytes: fontBlobSchema.shape.size,
  outputBytes: fontBlobSchema.shape.size,
  chargedBytes: z.int().positive(),
});

export const fontPreparationDetailsSchema = z.strictObject({
  engine: renderEngineSchema.extract(["lualatex", "xelatex"]),
  outputs: renderOutputsSchema.unwrap(),
  scope: z.literal("private"),
  thirdPartyRender: z.boolean(),
  server: z.literal(true),
  backup: z.literal(true),
  restore: z.literal(true),
  embedPdf: z.literal(true),
  subsetPdf: z.literal(true),
  files: z.array(file).min(1).max(16),
  selectedFiles: z.int().min(0).max(15),
  batchFaces: z.int().min(1).max(32),
  jobBytes: z
    .int()
    .positive()
    .max(64 * 1024 ** 2),
  chargedBytes: z.int().positive(),
});

export const fontPreparationViewSchema = z.strictObject({
  status: z.literal("confirmation_required"),
  reference: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  digest: fontBlobSchema.shape.sha256,
  expiresAt: z.int().positive(),
  details: fontPreparationDetailsSchema,
});
export type FontPreparationView = z.infer<typeof fontPreparationViewSchema>;

export const fontPreparationResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("stopped"),
    reason: z.enum([
      "manual",
      "unavailable",
      "load_limit",
      "incomplete",
      "cancelled",
      "rejected",
    ]),
  }),
  z.strictObject({
    status: z.literal("unknown"),
    reason: z.enum(["cancelled", "failed"]),
  }),
  z.strictObject({
    status: z.literal("attempted"),
    publication: z.literal("unpublished"),
  }),
]);
export type FontPreparationResult = z.infer<typeof fontPreparationResultSchema>;

export {
  fontRegistrationReceipt,
  pinFontRegistration,
  matchFontRegistration,
} from "./font-registration-receipt.js";

// Internal issuer binding. Never sent in the registration reply.
const id = z.string().max(256).regex(/\S/);
const time = z.int().nonnegative();
export const fontRegistrationBinding = z.strictObject({
  kind: z.enum(["https", "agent"]),
  instanceId: id,
  userId: id,
  securityVersion: z.int().positive(),
  connectionId: id,
  grantId: id,
  requestId: z.uuid(),
  operationId: id,
  apiId: id,
  apiEpoch: z.uuid(),
  planDigest: z.string().regex(/^[a-f0-9]{64}$/),
  issuedAt: time,
  deadline: time,
  receiptExpiresAt: time,
});

export const offlineRegistrationBinding = z.union([
  fontRegistrationBinding,
  fontRegistrationBinding.extend({ kind: z.literal("direct") }),
  fontRegistrationBinding
    .omit({ kind: true, instanceId: true, grantId: true })
    .extend({
      kind: z.literal("local"),
      referenceHash: fontPreparationViewSchema.shape.digest,
      serviceAccountId: id,
      serviceAccountSecurityVersion: z.int().positive(),
      apiKeyId: id,
    }),
]);

// Separate from MCP connections. The connection digest is specific to this
// operation and credential. Never persist a browser session hash here.
const personalBinding = fontRegistrationBinding
  .omit({ kind: true, instanceId: true, grantId: true })
  .extend({
    referenceHash: fontPreparationViewSchema.shape.digest,
    connectionId: fontPreparationViewSchema.shape.digest,
  });
export const personalRegistrationBinding = z.discriminatedUnion("kind", [
  personalBinding.extend({ kind: z.literal("web") }),
  personalBinding.extend({
    kind: z.literal("render"),
    serviceAccountId: id,
    serviceAccountSecurityVersion: z.int().positive(),
    apiKeyId: id,
  }),
]);

// Private offline HTTP envelope. The renewal ticket stays on the API.
const connectionId = fontPreparationViewSchema.shape.reference;
export const localFontLookup = fontPreparationViewSchema.pick({
  reference: true,
  digest: true,
});
const operation = localFontLookup.extend({ connectionId });
export const localFontRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("connect") }),
  z.strictObject({ action: z.literal("disconnect"), connectionId }),
  z.strictObject({
    action: z.literal("preview"),
    connectionId,
    input: fontCheckRequestSchema,
  }),
  operation.extend({ action: z.literal("delivered") }),
  operation.extend({
    action: z.literal("renew"),
    sequence: z.int().positive(),
  }),
  operation.extend({ action: z.literal("cancel") }),
  // A malformed view must still reach the single-use registry.
  operation.extend({ action: z.literal("confirm"), view: z.unknown() }),
  localFontLookup.extend({ action: z.literal("result") }),
]);
export const localFontConnection = z.strictObject({ connectionId });
export const localFontPreview = z.union([
  fontPreparationViewSchema,
  fontPreparationResultSchema.options[0],
]);

// Only a delivered result of the authenticated lookup for this operation
// establishes registration. The inspection response cannot establish it.
export function observeLocalFontPreparationResult(
  reply: "committed" | "unknown" | FontPreparationResult | undefined,
) {
  return reply === "committed" ? "committed" : "unknown";
}

export * from "./font-relay.js";

// Offline Web and ordinary render-key requests have no MCP connection ticket.
export const personalFontResult = z.enum(["committed", "unknown"]);
export const personalFontRequest = z.discriminatedUnion("action", [
  localFontLookup.extend({ action: z.literal("result") }),
  z.strictObject({
    action: z.literal("preview"),
    input: fontCheckRequestSchema,
  }),
  z.strictObject({
    action: z.literal("confirm"),
    reference: fontPreparationViewSchema.shape.reference,
    view: z.unknown(),
  }),
  z.strictObject({
    action: z.literal("cancel"),
    reference: fontPreparationViewSchema.shape.reference,
  }),
]);
export const personalFontCancelled = z.strictObject({
  status: z.literal("cancellation_requested"),
});
