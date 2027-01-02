import { ApiKeyService } from "@latex-renderer/auth";
import { createApiKeySchema } from "@latex-renderer/contracts";
import {
  fontPreparationViewSchema,
  localFontLookup,
} from "@latex-renderer/contracts/font-preparation";
import type { RendererDatabase } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { z } from "zod";
import { authorizeLocalFontPreparation } from "./local-font-preparation.js";

const receipt = z.strictObject({
  referenceHash: fontPreparationViewSchema.shape.digest,
  digest: fontPreparationViewSchema.shape.digest,
  ownerUserId: z.string().min(1),
  serviceAccountId: z.string().min(1),
  apiKeyId: z.string().min(1),
  userSecurityVersion: z.int().positive(),
  serviceAccountSecurityVersion: z.int().positive(),
  scope: z.literal("private"),
  thirdParty: z.literal(false),
  state: z.literal("committed"),
  readableUntil: z.int().positive(),
});

export { observeLocalFontPreparationResult } from "@latex-renderer/contracts/font-preparation";

// Offline only. The server supplies a unique registration receipt from this
// snapshot. Never consult a preview, dispatch or renewal to fill in a gap.
export function readLocalFontPreparationResult({
  database,
  peppers,
  activePepperId,
  authorization,
  request,
  readReceipt,
}: {
  database: RendererDatabase;
  peppers: ReadonlyMap<string, Uint8Array>;
  activePepperId: string;
  authorization: string | undefined;
  request: unknown;
  readReceipt: (db: RendererDatabase, referenceHash: string) => unknown;
}): "committed" | "unknown" {
  try {
    if (!database.readOnly || database.raw.isTransaction) return "unknown";
    const { reference, digest } = localFontLookup.parse(request);
    const referenceHash = sha256Hex(reference);
    return database.readSnapshot(() => {
      const row = receipt.safeParse(readReceipt(database, referenceHash)).data;
      // Run the same authentication on a miss. Neither the reference nor a
      // replacement key for the same account grants access to the result.
      const key = authorizeLocalFontPreparation(
        new ApiKeyService(database, peppers, activePepperId),
        authorization,
        row ?? { ownerUserId: "", scope: "private", thirdParty: false },
        undefined,
        { recordUsage: false },
      );
      const expiry = createApiKeySchema.shape.expiresAt
        .unwrap()
        .parse(database.apiKeys.get(key.apiKeyId)?.expires_at);
      const now = Date.now();
      if (
        row &&
        row.referenceHash === referenceHash &&
        row.digest === digest &&
        row.apiKeyId === key.apiKeyId &&
        row.serviceAccountId === key.serviceAccountId &&
        row.userSecurityVersion === key.userSecurityVersion &&
        row.serviceAccountSecurityVersion ===
          key.serviceAccountSecurityVersion &&
        Number.isSafeInteger(now) &&
        now >= 0 &&
        now < row.readableUntil &&
        (expiry === null || now < Date.parse(expiry))
      )
        return "committed";
      return "unknown";
    });
  } catch {
    // Lost, unreadable and unauthorized results have one outward state.
  }
  return "unknown";
}
