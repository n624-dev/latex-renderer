// Offline authenticated reply checks. No issuer credentials or API binding.
import { z } from "zod";

const time = z.int().nonnegative();
const state = z.enum(["started", "committed", "cancelled-before-commit"]);
export const fontRegistrationReceipt = z.strictObject({
  version: z.literal(1),
  // Canonical unpadded base64url for 32 bytes.
  reference: z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/),
  state,
});
const operation = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.uuid(),
  result: z.object({ isError: z.literal(false).optional() }),
  error: z.never().optional(),
  revoked: z.never().optional(),
  fontRegistration: fontRegistrationReceipt,
});
const revocation = z.strictObject({
  revoked: z.literal(true),
  fontRegistration: fontRegistrationReceipt,
});

interface ReceiptWindow {
  issuedAt: number;
  receiptExpiresAt: number;
}

function validAt(window: ReceiptWindow, now: number) {
  return (
    time.safeParse(now).success &&
    time.safeParse(window.issuedAt).success &&
    time.safeParse(window.receiptExpiresAt).success &&
    now >= window.issuedAt &&
    now < window.receiptExpiresAt
  );
}

export function pinFontRegistration(
  original: unknown,
  window: ReceiptWindow & { originalRpcId: string },
  now: number,
) {
  if (!validAt(window, now)) return undefined;
  const first = operation.safeParse(original).data;
  if (!first || first.id !== window.originalRpcId) return undefined;
  return first.fontRegistration;
}

// An absent RPC ID list permits only a revocation response.
export function matchFontRegistration(
  reply: unknown,
  window: ReceiptWindow & { reference: string },
  now: number,
  rpcIds?: readonly string[],
) {
  if (!validAt(window, now)) return undefined;
  const response = rpcIds
    ? operation.safeParse(reply).data
    : revocation.safeParse(reply).data;
  if (!response || ("id" in response && !rpcIds?.includes(response.id)))
    return undefined;
  const next = response.fontRegistration;
  return next.reference === window.reference ? next.state : undefined;
}
