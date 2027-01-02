import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dispatchServerIcon } from "@latex-renderer/renderer-core";
import type { AdminDependencies } from "../types.js";
import { z } from "zod";
import { adminMutationReasonSchema } from "@latex-renderer/contracts";
import { AppError, validServerName } from "@latex-renderer/shared";

export const brandingInput = z.union([
  z.strictObject({ reset: z.literal(true), reason: adminMutationReasonSchema }),
  z.strictObject({
    name: z
      .string()
      .refine(validServerName)
      .transform((value) => value.trim().normalize("NFC"))
      .refine(validServerName),
    icon: z.base64().min(4).max(60076).nullable().optional(),
    reason: adminMutationReasonSchema,
  }),
]);

export async function regenerateIcon(
  deps: AdminDependencies,
  userId: string,
  encoded: string,
  signal: AbortSignal,
) {
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > 45056)
    throw new AppError("INVALID_REQUEST", "Invalid server icon", 400);
  try {
    const { stdout } = await promisify(execFile)(
      "/usr/bin/id",
      ["-u", "latex-render-worker"],
      { timeout: 2000, encoding: "utf8" },
    );
    return await dispatchServerIcon(
      deps.storageRoot,
      userId,
      Number(stdout),
      deps.minFreeStorageBytes,
      bytes,
      signal,
    );
  } catch (error) {
    if (error instanceof AppError && error.code === "INVALID_REQUEST")
      throw error;
    throw new AppError(
      "WORKER_UNAVAILABLE",
      "Icon inspection unavailable",
      503,
    );
  }
}
