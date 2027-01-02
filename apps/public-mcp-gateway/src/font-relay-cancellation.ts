// One handle per operation. Only offline fixtures supply registration receipts.
import { isDeepStrictEqual } from "node:util";
import {
  matchFontRegistration,
  pinFontRegistration,
} from "@latex-renderer/contracts/font-preparation";
import {
  fontRegistrationDeadline,
  type FontCancellationEvidence,
  type FontRegistrationResult,
  type FontRelayStart,
} from "./font-preparation-cancellation.js";
import {
  openFontRelay,
  type FontRelayBinding,
} from "./font-relay-correlation.js";

export async function trackFontRelay({
  receiptExpiresAt,
  claimReference,
  ...options
}: Parameters<typeof openFontRelay>[0] & {
  receiptExpiresAt: number;
  claimReference?: (reference: string) => boolean;
}) {
  const window = { ...fontRegistrationDeadline(options), receiptExpiresAt };
  let forwarded = false;
  let start: FontRelayStart | undefined;
  const outcomes = new Set<FontRegistrationResult["outcome"]>();
  let last = window.issuedAt;
  function observeTime() {
    const now = options.clock();
    // Once observation closes, a wall clock rollback cannot reopen it.
    last = Number.isSafeInteger(now) && now >= last ? now : Infinity;
    return last;
  }

  const relay = await openFontRelay({ ...options, clock: observeTime });
  if (!relay) return undefined;
  const { origin } = relay;
  return {
    matchesRetry(rpcId: string, originalRpcId: string, reference: string) {
      return (
        start?.originalRpcId === originalRpcId &&
        start.reference === reference &&
        rpcId !== originalRpcId &&
        relay.isPending(rpcId)
      );
    },
    send() {
      // A lost or unrecognised original cannot be recovered by a fresh RPC.
      if (forwarded && !start) return undefined;
      const attempt = relay.send();
      if (!attempt) return undefined;
      forwarded = true;
      return {
        request: attempt.request,
        end: () => attempt.end(),
        accept(source: FontRelayBinding, reply: unknown) {
          const accepted = attempt.accept(source, reply);
          if (!accepted) return;
          const { originalRpcId, rpcId } = accepted;
          const now = last; // Sampled by the in-flight check above.
          if (rpcId === originalRpcId) {
            const first = pinFontRegistration(
              accepted.reply,
              { ...window, originalRpcId },
              now,
            );
            if (!first || (claimReference && !claimReference(first.reference)))
              return accepted;
            start = Object.freeze({
              ...origin,
              ...window,
              originalRpcId,
              reference: first.reference,
            });
            if (first.state !== "started") outcomes.add(first.state);
          } else if (start) {
            const state = matchFontRegistration(accepted.reply, start, now, [
              rpcId,
            ]);
            if (state && state !== "started") outcomes.add(state);
          }
          return accepted;
        },
      };
    },

    // Only an independently authenticated, operation-specific revocation
    // response can arrive here after disconnect. Never accept RPCs this way.
    revoked(source: FontRelayBinding, reply: unknown) {
      if (!start || !isDeepStrictEqual(source, origin)) return;
      const state = matchFontRegistration(reply, start, observeTime());
      if (state && state !== "started") outcomes.add(state);
    },
    unreachable() {
      if (start) outcomes.add("unreachable");
    },
    // Expiry limits new evidence. It cannot erase an observed start or decision.
    evidence(): Pick<FontCancellationEvidence, "attempts" | "results"> {
      const pinned = start;
      if (!pinned)
        return {
          attempts: forwarded
            ? [{ phase: "forwarded", destination: origin }]
            : [],
          results: [],
        };
      return {
        attempts: [{ phase: "started", destination: pinned }],
        results: Array.from(outcomes, (outcome) => ({
          start: pinned,
          outcome,
        })),
      };
    },
  };
}
