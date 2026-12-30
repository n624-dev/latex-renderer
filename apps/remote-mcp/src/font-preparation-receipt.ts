// Offline only. Neither the binding nor the receipt confers authorization.
import { createHmac, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { RendererDatabase } from "@latex-renderer/database";
import {
  readRemotePreparationCommit,
  type RemoteRegistration,
} from "@latex-renderer/database/font-handoff";
import { z } from "zod";

import {
  fontRegistrationBinding as binding,
  fontRegistrationReceipt as receipt,
  pinFontRegistration,
  matchFontRegistration,
} from "@latex-renderer/contracts/font-preparation";
export type FontRegistrationBinding = z.infer<typeof binding>;

const record = z.strictObject({ binding, state: receipt.shape.state });
type Extension = { fontRegistration?: z.infer<typeof receipt> };

// One issuer per original API lifetime. Only pass an independently verified
// operation on an opted-in connection. Read one durable snapshot after COMMIT.
export function createFontRegistrationReplies(apiEpoch: string) {
  const key = randomBytes(32);
  return (
    current: FontRegistrationBinding | undefined,
    read: () => unknown,
    clock: () => number,
  ): Extension => {
    try {
      const owner = binding.safeParse(current).data;
      if (
        !owner ||
        owner.apiEpoch !== apiEpoch ||
        owner.deadline <= owner.issuedAt
      )
        return {};
      const row = record.safeParse(read()).data;
      if (!row || !isDeepStrictEqual(owner, row.binding)) return {};
      const now = clock();
      if (
        !Number.isSafeInteger(now) ||
        now < owner.issuedAt ||
        now >= owner.receiptExpiresAt
      )
        return {};
      // Stable across state transitions. No identifier or reusable credential
      // appears on the wire. The authenticated relay vouches for the state.
      const reference = createHmac("sha256", key)
        .update("font-registration-v1\0")
        .update(JSON.stringify(owner))
        .digest("base64url");
      return { fontRegistration: { version: 1, reference, state: row.state } };
    } catch {
      return {};
    }
  };
}

type Observation = {
  started: boolean;
  outcome: "unknown" | "committed" | "cancelled-before-commit";
};

// Gateway: retain JSON-RPC IDs at dispatch, independently of the response
// and the Renderer approval requestId. Only the original call can pin.
// Supply all subsequent replies for that operation, including duplicates.
export function observeFontRegistration(
  original: unknown,
  replies: readonly unknown[],
  window: Pick<FontRegistrationBinding, "issuedAt" | "receiptExpiresAt"> & {
    originalRpcId: string;
    retryRpcIds?: readonly string[];
  },
  now: number,
): Observation {
  const unknown: Observation = { started: false, outcome: "unknown" };
  const start = pinFontRegistration(original, window, now);
  if (!start) return unknown;
  unknown.started = true;
  let decision = start.state;
  const pinned = { ...window, reference: start.reference };
  const ids = [window.originalRpcId, ...(window.retryRpcIds ?? [])];
  for (const reply of replies) {
    const next =
      matchFontRegistration(reply, pinned, now, ids) ??
      matchFontRegistration(reply, pinned, now);
    if (!next) return unknown;
    if (next === "started") continue;
    if (decision !== "started" && decision !== next) return unknown;
    decision = next;
  }
  return decision === "started"
    ? unknown
    : { started: true, outcome: decision };
}

type Original = NonNullable<ReturnType<RemoteRegistration["current"]>>;

// Internal only. Only the original API knows whether a confirmed attempt
// started and whether explicit cancellation won under the write lock.
export function readRemoteRegistrationResult(
  db: RendererDatabase,
  original: Original,
  owner: Original,
  {
    started,
    settled,
    cancelled,
  }: { started: boolean; settled: boolean; cancelled: boolean },
) {
  try {
    if (!started || db.raw.isTransaction || !isDeepStrictEqual(owner, original))
      return;
    const {
      userId,
      securityVersion,
      issuedAt,
      receiptExpiresAt,
      apiId,
      apiEpoch,
    } = original;
    const commit = readRemotePreparationCommit(db, original);
    const user = db.users.get(userId);
    if (
      user?.status !== "active" ||
      user.security_version !== securityVersion ||
      !db.raw
        .prepare(
          "SELECT 1 FROM font_preparation_epochs WHERE api_id=? AND epoch=?",
        )
        .get(apiId, apiEpoch)
    )
      return;
    const now = Date.now();
    if (!Number.isSafeInteger(now) || now < issuedAt || now >= receiptExpiresAt)
      return;
    if (commit) return commit;
    if (!settled)
      return { binding: structuredClone(original), state: "started" as const };
    if (cancelled)
      return {
        binding: structuredClone(original),
        state: "cancelled-before-commit" as const,
      };
  } catch {
    return;
  }
}
