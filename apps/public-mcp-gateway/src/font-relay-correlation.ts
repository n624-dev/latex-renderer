// Offline only. No tool registration, authority or transport of its own.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  rendererRelayRequestSchema,
  type RendererRelayOperation,
  type RendererRelayRequest,
} from "@latex-renderer/contracts";
import { fontRegistrationDeadline } from "./font-preparation-cancellation.js";

import {
  availability,
  agentAvailability,
  personalPreparation,
  fontRelaySuccess,
} from "@latex-renderer/contracts/font-preparation";
export {
  agentFontAvailability,
  fontRelayHeader,
  readFontRelayRequest,
} from "@latex-renderer/contracts/font-preparation";
const id = z.string().max(256).regex(/\S/);
const binding = z.strictObject({
  kind: z.enum(["https", "agent"]),
  id,
  instanceId: rendererRelayRequestSchema.shape.instanceId,
  profileId: id,
  transportId: id,
  localGrantId: id,
  connectionId: id,
  operationId: id,
});
export type FontRelayBinding = z.infer<typeof binding>;

// One operation. The caller supplies live, independently authenticated context,
// never identifiers from the reply. A disconnect or cancellation ends the signal.
export async function openFontRelay({
  request,
  current,
  probe,
  signal,
  clock,
  issuedAt,
  expiresAt,
}: {
  request: RendererRelayRequest;
  current: () => FontRelayBinding | undefined;
  probe: (
    operation: RendererRelayOperation,
    signal: AbortSignal,
  ) => Promise<{
    source: FontRelayBinding;
    reply: unknown;
  }>;
  signal: AbortSignal;
  clock: () => number;
  issuedAt: number;
  expiresAt: number;
}) {
  const base = structuredClone(rendererRelayRequestSchema.parse(request));
  if (!personalPreparation(base)) return undefined;
  const origin = binding.safeParse(current()).data;
  if (
    !origin ||
    origin.instanceId !== base.instanceId ||
    origin.localGrantId !== base.grant
  )
    return undefined;
  const { deadline } = fontRegistrationDeadline({ issuedAt, expiresAt });
  let last = issuedAt;
  let closed = false;
  function live() {
    if (closed) return false;
    closed = true;
    const now = clock();
    if (
      signal.aborted ||
      !Number.isSafeInteger(now) ||
      now < last ||
      now >= deadline ||
      !isDeepStrictEqual(origin, current())
    )
      return false;
    last = now;
    closed = false;
    return true;
  }
  if (!live()) return undefined;
  const report = await probe(
    {
      method: "tools/call",
      name: "check_renderer_availability",
      arguments: {},
    },
    signal,
  );
  if (!live() || !isDeepStrictEqual(origin, report.source)) return undefined;
  if (
    origin.kind === "https"
      ? !availability.safeParse(report.reply).success
      : agentAvailability.safeParse(report.reply).data?.agentFontRpc !==
        origin.connectionId
  )
    return undefined;

  let originalRpcId: string | undefined;
  let pending: string | undefined;
  const { operationId } = origin;
  return {
    origin: Object.freeze(origin),
    isPending(rpcId: string) {
      return pending === rpcId && live();
    },
    // Call at dispatch. End the outstanding attempt before any explicit retry.
    send() {
      if (!live() || pending !== undefined) return undefined;
      const fontRpcId = randomUUID();
      originalRpcId ??= fontRpcId;
      const first = originalRpcId;
      pending = fontRpcId;
      return {
        request: Object.freeze({ ...structuredClone(base), fontRpcId }),
        end() {
          if (pending === fontRpcId) pending = undefined;
        },
        accept(source: FontRelayBinding, reply: unknown) {
          if (
            pending !== fontRpcId ||
            !live() ||
            !isDeepStrictEqual(origin, source) ||
            fontRelaySuccess.safeParse(reply).data?.id !== fontRpcId
          )
            return undefined;
          pending = undefined;
          // Pass the intact reply on for separate receipt verification (849).
          return { operationId, originalRpcId: first, rpcId: fontRpcId, reply };
        },
      };
    },
  };
}
