import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import type { FontSupplyReview } from "@latex-renderer/contracts/font-supply";
import { fontUploadTimeoutMs } from "@latex-renderer/contracts/font-upload";
import { sha256Hex } from "@latex-renderer/shared";
import { requireFontsourceContinuity } from "./font-evidence.js";
import { unavailable } from "./font-inspection-result.js";
import {
  bindFontSupply,
  type CurrentFontSupply,
} from "./font-supply-handoff.js";
import type { RendererDatabase } from "./index.js";
import {
  assertRequestActive,
  lockdownGeneration,
  requestSignal,
} from "./maintenance.js";
import { idempotencyStorageDeadline } from "./repositories/security.js";
import { assertSourceWritable } from "./source-lifecycle.js";

type Approval = Pick<
  FontSupplyReview,
  "reviewSha256" | "observedAt" | "expiresAt" | "supply"
>;

// Restore neither lookup from a receipt or slot. Reauthenticate the operation,
// policy and lease and independently resolve the approved review on each call.
export interface FontSupplyOwner {
  current():
    | {
        operationId: string;
        userId: string;
        securityVersion: number;
        rendering: false;
        fromDocument: boolean;
        generation: string;
        deadline: number;
        selection: Approval;
        credential:
          | { type: "user"; sessionHash: string }
          | { type: "service_account"; id: string; apiKeyId: string };
      }
    | undefined;
  approved(): Approval | undefined;
}

// One global receipt per inspection operation, independent of actor and slot.
// Only the issuer generates UUIDs. No insert accepts a supplied UUID.
// This is the idempotency key namespace, not an audit principal.
const idempotencyActorType = "internal";
const namespace = {
  actorType: idempotencyActorType,
  actorId: "font-supply",
  operation: "font-supply.inspect",
};
const match = `actor_type=:actorType AND actor_id=:actorId AND operation=:operation
  AND key_hash=:keyHash AND request_hash=:requestHash`;

function requireLive(value: unknown): asserts value {
  if (!value) throw unavailable();
}

function standalone(db: RendererDatabase) {
  requireLive(!db.readOnly && !db.raw.isTransaction && db.raw.location());
}

// Capture once with the authenticated operation. Guided restore rotates the
// stop generation. A copy of a pending receipt also changes file identity.
export function fontSupplyGeneration(db: RendererDatabase) {
  const path = db.raw.location();
  const generation = lockdownGeneration(db);
  requireLive(path && generation !== undefined);
  const file = lstatSync(path, { bigint: true });
  requireLive(file.isFile() && file.nlink === 1n);
  return sha256Hex(
    JSON.stringify([
      generation,
      String(file.dev),
      String(file.ino),
      String(file.birthtimeNs),
    ]),
  );
}

type SupplyGrant = Omit<
  NonNullable<ReturnType<FontSupplyOwner["current"]>>,
  "operationId" | "selection" | "rendering"
>;

// The dispatch Worker authenticates a browser session by request binding.
// Keep the same account, database and operation limits on both paths.
export function fontSupplyPrincipal(
  db: RendererDatabase,
  grant: Omit<SupplyGrant, "credential">,
) {
  const { userId, securityVersion, generation, deadline } = grant;
  const now = Date.now();
  const user = db.users.get(userId);
  requireLive(
    user?.status === "active" &&
      user.id === userId &&
      typeof grant.fromDocument === "boolean" &&
      user.security_version === securityVersion &&
      fontSupplyGeneration(db) === generation &&
      Number.isSafeInteger(deadline) &&
      now < deadline &&
      deadline <= now + fontUploadTimeoutMs,
  );

  return { user, now };
}

// Also fence the B11 preview and staging writes, outside the shorter
// lifetime of any individual inspection receipt.
export function fontSupplyIdentity(
  db: RendererDatabase,
  grant: SupplyGrant,
  fontsource: boolean,
  requiredScopes: readonly string[] = [],
) {
  const { userId, securityVersion, credential } = grant;
  const { user, now } = fontSupplyPrincipal(db, grant);
  const timestamp = new Date(now).toISOString();
  let identity;
  let credentialExpiry = Infinity;
  if (credential.type === "user") {
    const session = db.browserAuth.getSession(credential.sessionHash);
    requireLive(
      session &&
        session.user_id === userId &&
        session.user_security_version === securityVersion &&
        session.revoked_at === null &&
        Date.parse(session.idle_expires_at) > now &&
        Date.parse(session.absolute_expires_at) > now &&
        (!fontsource ||
          (!grant.fromDocument &&
            (user.role === "owner" || user.role === "admin"))),
    );
    credentialExpiry = Math.min(
      Date.parse(session.idle_expires_at),
      Date.parse(session.absolute_expires_at),
    );
    identity = [
      credential.type,
      session.token_hash,
      fontsource && requireFontsourceContinuity(db.raw),
    ];
  } else {
    requireLive(Object.is(credential.type, "service_account") && !fontsource);
    const actor = db.apiKeys.renderIdentity(credential.apiKeyId, timestamp);
    const key = db.apiKeys.get(credential.apiKeyId);
    requireLive(
      actor &&
        key &&
        actor.user_id === userId &&
        actor.service_account_id === credential.id &&
        (key.expires_at === null || Date.parse(key.expires_at) > now),
    );
    const scopes: unknown = JSON.parse(key.scopes_json);
    if (key.expires_at !== null) credentialExpiry = Date.parse(key.expires_at);
    requireLive(
      Array.isArray(scopes) &&
        scopes.includes("render:project:read") &&
        scopes.includes("render:fonts:read") &&
        scopes.includes("render:fonts:write") &&
        requiredScopes.every((scope) => scopes.includes(scope)),
    );
    identity = [
      credential.type,
      actor.service_account_id,
      actor.service_account_security_version,
      key.id,
      key.scopes_json,
      key.expires_at,
    ];
  }
  return { identity, user, timestamp, credentialExpiry };
}

function snapshot(
  db: RendererDatabase,
  owner: FontSupplyOwner,
  claimId: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const grant = owner.current();
  const approved = owner.approved();
  requireLive(
    grant && approved && isDeepStrictEqual(grant.selection, approved),
  );
  const { userId, operationId, generation, securityVersion, deadline } = grant;
  const { review } = bindFontSupply(() => ({
    ...approved,
    userId,
    operationId,
    claimId,
  }));
  assertRequestActive();
  assertSourceWritable(db);
  const { identity, user, timestamp } = fontSupplyIdentity(
    db,
    grant,
    review.supply.entry.source.source === "fontsource",
  );
  requireLive(
    Object.is(grant.rendering, false) &&
      deadline <= review.expiresAt &&
      !signal.aborted,
  );
  const binding = {
    ...namespace,
    keyHash: sha256Hex(JSON.stringify(operationId)),
    requestHash: sha256Hex(
      JSON.stringify([
        review,
        generation,
        deadline,
        grant.fromDocument,
        user.role,
        securityVersion,
        identity,
      ]),
    ),
  };
  return { binding, review, deadline, timestamp };
}

type Snapshot = ReturnType<typeof snapshot>;
const pending = "font-supply.pending";
const spent = "font-supply.spent";

// A NULL resource retires the receipt without freeing its unique operation key.
function transition(
  db: RendererDatabase,
  binding: Snapshot["binding"],
  expected: string | null,
  next: string | null,
) {
  return (
    db.raw
      .prepare(
        `UPDATE main.idempotency_records SET resource_id=:next WHERE ${match}
     AND (:expected IS NULL OR resource_id=:expected)`,
      )
      .run({ ...binding, expected, next }).changes === 1
  );
}

function state(db: RendererDatabase, { binding, timestamp }: Snapshot) {
  const row = db.security.idempotency(
    binding.actorType,
    binding.actorId,
    binding.operation,
    binding.keyHash,
    timestamp,
  );
  requireLive(row && row.request_hash === binding.requestHash);
  return row.resource_id;
}

// The issuer alone keeps the waiting side of the exchange. Expiry cleanup
// cannot reopen the original, shorter, immutable operation deadline.
export function issueFontSupply(
  db: RendererDatabase,
  owner: FontSupplyOwner,
  caller: AbortSignal,
) {
  standalone(db);
  const signal = requestSignal(caller);
  const claimId = randomUUID();
  const { binding, deadline } = db.transaction(() => {
    const initial = snapshot(db, owner, claimId, signal);
    db.security.insertIdempotency({
      ...initial.binding,
      resourceId: pending,
      responseCode: 202,
      createdAt: initial.timestamp,
      expiresAt: idempotencyStorageDeadline(
        namespace.operation,
        initial.timestamp,
      ),
    });
    return initial;
  });
  let closed = false;
  function revoke() {
    closed = true;
    stop.removeEventListener("abort", cancel);
    standalone(db);
    db.cleanupTransaction(() => transition(db, binding, null, null));
  }
  function cancel() {
    try {
      revoke();
    } catch {
      // Never throw from abort dispatch. The operation owner retries in finally.
    }
  }
  const stop = AbortSignal.any([
    signal,
    AbortSignal.timeout(Math.max(0, deadline - Date.now())),
  ]);
  stop.addEventListener("abort", cancel, { once: true });
  const current: CurrentFontSupply = () => {
    if (closed) return;
    try {
      standalone(db);
      return db.readSnapshot(() => {
        const live = snapshot(db, owner, claimId, stop);
        requireLive(binding.requestHash === live.binding.requestHash);
        const status = state(db, live);
        requireLive(status === pending || status === spent);
        return live.review;
      });
    } catch {
      cancel();
      return;
    }
  };
  function complete() {
    requireLive(!closed);
    standalone(db);
    db.transaction(() => {
      const live = snapshot(db, owner, claimId, stop);
      requireLive(
        live.binding.requestHash === binding.requestHash &&
          state(db, live) === spent,
      );
      requireLive(transition(db, binding, spent, null));
    });
    closed = true;
    stop.removeEventListener("abort", cancel);
  }
  return { claimId, current, signal: stop, deadline, revoke, complete };
}

// A fresh Worker handle must see a pending receipt. Only a successful commit
// changes this handle's view to running. A restart cannot recover that view.
export function fontSupplyAdmission(
  db: RendererDatabase,
  owner: FontSupplyOwner,
  claimId: string,
  signal: AbortSignal,
) {
  let won = false;
  let stopped = false;
  let bound: Snapshot["binding"] | undefined;
  function live() {
    const value = snapshot(db, owner, claimId, signal);
    requireLive(
      (!bound || value.binding.requestHash === bound.requestHash) &&
        state(db, value) === (won ? spent : pending),
    );
    bound = value.binding;
    return value;
  }
  function stop() {
    stopped = true;
    const binding = bound;
    if (!binding) return;
    try {
      // A losing contender must never withdraw the winner's running claim.
      standalone(db);
      db.cleanupTransaction(() =>
        transition(db, binding, won ? spent : pending, null),
      );
    } catch {
      // Keep this handle closed even if the connection was lost.
    }
  }
  const current: CurrentFontSupply = () => {
    if (stopped) return;
    try {
      standalone(db);
      return db.readSnapshot(live).review;
    } catch {
      stop();
      return;
    }
  };
  function claim(id: string) {
    if (id !== claimId || stopped || won) return false;
    try {
      standalone(db);
      db.transaction(() => {
        const { binding } = live();
        requireLive(transition(db, binding, pending, spent));
      });
      won = true;
      return !!current();
    } catch {
      stop();
      return false;
    }
  }
  return { current, claim, signal, db };
}
